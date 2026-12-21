import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual
} from "node:crypto";
import type { IncomingMessage } from "node:http";
import { SampAiError } from "../core/errors.js";
import type {
  HostAdminAuthenticationContext,
  HostAdminAuthenticator
} from "../protocol/http-mapping-host-admin-gateway.js";
import type { TrustedRequestPrincipal } from "./execution-context-factory.js";
import type {
  PostgresClientLike,
  PostgresPoolLike
} from "../adapters/postgres-adapter-task-queue.js";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SUBJECT_MAX_LENGTH = 512;
const DEFAULT_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MIN_SESSION_TTL_MS = 5 * 60 * 1000;
const MAX_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const MIN_IDLE_TIMEOUT_MS = 60 * 1000;
const MAX_IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const DEFAULT_COOKIE_NAME = "__Host-samp-ai-session";
const DEFAULT_CSRF_HEADER_NAME = "x-samp-ai-csrf";

export interface HostAdminSessionOptions {
  /** Absolute session lifetime. Defaults to eight hours; bounded to 5 minutes–24 hours. */
  readonly ttlMs?: number;
}

export interface CreatedHostAdminSession {
  readonly sessionId: string;
  /** Opaque 256-bit token. Return to the host once and place only in an HttpOnly cookie. */
  readonly sessionToken: string;
  /** Opaque 256-bit CSRF token. Return once to the host app for its in-memory request header. */
  readonly csrfToken: string;
  readonly expiresAt: string;
}

export interface HostAdminSessionRecord {
  readonly sessionId: string;
  readonly subject: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly lastSeenAt: string;
  readonly revokedAt?: string;
}

export interface HostAdminSessionAuditEvent {
  readonly eventId: string;
  readonly sessionId: string;
  readonly subject: string;
  readonly eventType: "issued" | "revoked" | "rotated";
  readonly actorSubject: string;
  readonly relatedSessionId?: string;
  readonly reason?: string;
  readonly occurredAt: string;
}

export interface ActiveHostAdminSession {
  readonly sessionId: string;
  readonly subject: string;
  readonly csrfDigest: string;
  readonly expiresAt: string;
}

interface SessionRow {
  readonly session_id?: unknown;
  readonly subject?: unknown;
  readonly csrf_token_digest?: unknown;
  readonly created_at?: unknown;
  readonly expires_at?: unknown;
  readonly last_seen_at?: unknown;
  readonly revoked_at?: unknown;
  readonly event_id?: unknown;
  readonly event_type?: unknown;
  readonly actor_subject?: unknown;
  readonly related_session_id?: unknown;
  readonly reason?: unknown;
  readonly occurred_at?: unknown;
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

function assertSubject(subject: unknown): asserts subject is string {
  if (
    typeof subject !== "string" ||
    subject.length < 1 ||
    subject.length > SUBJECT_MAX_LENGTH ||
    subject.trim() !== subject ||
    Array.from(subject).some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || (code >= 0x7f && code <= 0x9f);
    })
  ) {
    fail("Host identity subject must be a non-empty string of at most 512 characters.", "HOST_ADMIN_SESSION_SUBJECT_INVALID");
  }
}

function assertReason(reason: unknown): asserts reason is string {
  if (
    typeof reason !== "string" ||
    reason.trim().length === 0 ||
    reason.length > 1024 ||
    /[\u0000-\u001f\u007f]/.test(reason)
  ) {
    fail("A non-empty session audit reason of at most 1024 characters is required.", "HOST_ADMIN_SESSION_REASON_INVALID");
  }
}

function assertSessionToken(token: unknown): asserts token is string {
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) {
    fail("Host admin session token is invalid.", "HOST_ADMIN_SESSION_TOKEN_INVALID");
  }
}

function assertSessionId(sessionId: unknown): asserts sessionId is string {
  if (typeof sessionId !== "string" || !UUID_PATTERN.test(sessionId)) {
    fail("Host admin session ID must be a UUID.", "HOST_ADMIN_SESSION_ID_INVALID");
  }
}

function validateTtl(ttlMs: number | undefined): number {
  const value = ttlMs ?? DEFAULT_SESSION_TTL_MS;
  if (!Number.isInteger(value) || value < MIN_SESSION_TTL_MS || value > MAX_SESSION_TTL_MS) {
    fail("Host admin session TTL must be between 5 minutes and 24 hours.", "HOST_ADMIN_SESSION_TTL_INVALID");
  }
  return value;
}

function toIso(value: unknown, field: string): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) {
    fail("PostgreSQL returned an invalid " + field + ".", "HOST_ADMIN_SESSION_ROW_INVALID");
  }
  return date.toISOString();
}

function mapSessionRow(row: SessionRow): HostAdminSessionRecord {
  if (
    typeof row.session_id !== "string" ||
    typeof row.subject !== "string"
  ) {
    fail("PostgreSQL returned a malformed host admin session.", "HOST_ADMIN_SESSION_ROW_INVALID");
  }
  return Object.freeze({
    sessionId: row.session_id,
    subject: row.subject,
    createdAt: toIso(row.created_at, "session creation timestamp"),
    expiresAt: toIso(row.expires_at, "session expiry timestamp"),
    lastSeenAt: toIso(row.last_seen_at, "session last-seen timestamp"),
    ...(row.revoked_at === null || row.revoked_at === undefined
      ? {}
      : { revokedAt: toIso(row.revoked_at, "session revocation timestamp") })
  });
}

function mapAuditEvent(row: SessionRow): HostAdminSessionAuditEvent {
  if (
    typeof row.event_id !== "string" ||
    typeof row.session_id !== "string" ||
    typeof row.subject !== "string" ||
    (row.event_type !== "issued" && row.event_type !== "revoked" && row.event_type !== "rotated") ||
    typeof row.actor_subject !== "string"
  ) {
    fail("PostgreSQL returned a malformed host admin session audit event.", "HOST_ADMIN_SESSION_EVENT_INVALID");
  }
  return Object.freeze({
    eventId: row.event_id,
    sessionId: row.session_id,
    subject: row.subject,
    eventType: row.event_type,
    actorSubject: row.actor_subject,
    ...(typeof row.related_session_id === "string"
      ? { relatedSessionId: row.related_session_id }
      : {}),
    ...(typeof row.reason === "string" ? { reason: row.reason } : {}),
    occurredAt: toIso(row.occurred_at, "session audit timestamp")
  });
}

/**
 * Durable host-admin sessions. Authentication tokens are never stored in plaintext.
 * Session issuance must only happen after a trusted external identity provider has
 * authenticated the human user.
 */
export class PostgresHostAdminSessionStore {
  constructor(private readonly pool: PostgresPoolLike) {}

  async issueSession(
    subject: string,
    options: HostAdminSessionOptions = {}
  ): Promise<CreatedHostAdminSession> {
    assertSubject(subject);
    const ttlMs = validateTtl(options.ttlMs);
    const credentials = this.newCredentials();

    return this.withTransaction(async (client) => {
      const session = await this.insertSession(client, subject, credentials, ttlMs);
      await this.insertEvent(client, {
        sessionId: credentials.sessionId,
        subject,
        eventType: "issued",
        actorSubject: subject
      });
      return Object.freeze({
        sessionId: credentials.sessionId,
        sessionToken: credentials.sessionToken,
        csrfToken: credentials.csrfToken,
        expiresAt: session.expiresAt
      });
    });
  }

  /**
   * Updates last_seen_at only when the token is active, not expired, and within
   * the configured idle window. The returned CSRF digest is used only for a
   * constant-time comparison by PostgresHostAdminSessionAuthenticator.
   */
  async resolveSession(
    sessionToken: string,
    idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS
  ): Promise<ActiveHostAdminSession | undefined> {
    assertSessionToken(sessionToken);
    this.assertIdleTimeout(idleTimeoutMs);

    return this.withClient(async (client) => {
      const result = await client.query(
        "UPDATE samp_ai_host_admin_sessions " +
        "SET last_seen_at = clock_timestamp() " +
        "WHERE session_token_digest = $1 AND revoked_at IS NULL " +
        "AND expires_at > clock_timestamp() " +
        "AND last_seen_at > clock_timestamp() - ($2::bigint * INTERVAL '1 millisecond') " +
        "RETURNING session_id::text, subject, csrf_token_digest, expires_at",
        [digest(sessionToken), idleTimeoutMs]
      );
      const row = result.rows[0] as SessionRow | undefined;
      if (!row) return undefined;
      if (
        typeof row.session_id !== "string" ||
        typeof row.subject !== "string" ||
        typeof row.csrf_token_digest !== "string" ||
        !DIGEST_PATTERN.test(row.csrf_token_digest)
      ) {
        fail("PostgreSQL returned a malformed active host admin session.", "HOST_ADMIN_SESSION_ROW_INVALID");
      }
      return Object.freeze({
        sessionId: row.session_id,
        subject: row.subject,
        csrfDigest: row.csrf_token_digest,
        expiresAt: toIso(row.expires_at, "session expiry timestamp")
      });
    });
  }

  /** Revokes one session and appends its audit event in the same transaction. */
  async revokeSession(
    sessionId: string,
    revokedBy: string,
    reason: string
  ): Promise<boolean> {
    assertSessionId(sessionId);
    assertSubject(revokedBy);
    assertReason(reason);

    return this.withTransaction(async (client) => {
      const result = await client.query(
        "UPDATE samp_ai_host_admin_sessions SET revoked_at = clock_timestamp() " +
        "WHERE session_id = $1::uuid AND revoked_at IS NULL " +
        "RETURNING subject",
        [sessionId]
      );
      const row = result.rows[0];
      if (!row || typeof row.subject !== "string") return false;
      await this.insertEvent(client, {
        sessionId,
        subject: row.subject,
        eventType: "revoked",
        actorSubject: revokedBy,
        reason
      });
      return true;
    });
  }

  /**
   * Revokes the session identified by its opaque browser token, matching only its owner.
   * The token is SHA-256 hashed before lookup and never appears in SQL or audit data.
   */
  async revokeSessionByToken(
    sessionToken: string,
    revokedBy: string,
    reason: string
  ): Promise<boolean> {
    assertSessionToken(sessionToken);
    assertSubject(revokedBy);
    assertReason(reason);

    return this.withTransaction(async (client) => {
      const result = await client.query(
        "UPDATE samp_ai_host_admin_sessions SET revoked_at = clock_timestamp() " +
        "WHERE session_token_digest = $1 AND subject = $2 AND revoked_at IS NULL " +
        "RETURNING session_id::text, subject",
        [digest(sessionToken), revokedBy]
      );
      const row = result.rows[0];
      if (!row || typeof row.session_id !== "string" || typeof row.subject !== "string") {
        return false;
      }
      assertSessionId(row.session_id);
      assertSubject(row.subject);
      await this.insertEvent(client, {
        sessionId: row.session_id,
        subject: row.subject,
        eventType: "revoked",
        actorSubject: revokedBy,
        reason
      });
      return true;
    });
  }

  /** Revokes every active session for a subject, e.g. after an external IdP account disable. */
  async revokeAllSessionsForSubject(
    subject: string,
    revokedBy: string,
    reason: string
  ): Promise<number> {
    assertSubject(subject);
    assertSubject(revokedBy);
    assertReason(reason);

    return this.withTransaction(async (client) => {
      const result = await client.query(
        "UPDATE samp_ai_host_admin_sessions SET revoked_at = clock_timestamp() " +
        "WHERE subject = $1 AND revoked_at IS NULL RETURNING session_id::text",
        [subject]
      );
      for (const row of result.rows) {
        if (typeof row.session_id !== "string") {
          fail("PostgreSQL returned a malformed revoked session ID.", "HOST_ADMIN_SESSION_ROW_INVALID");
        }
        await this.insertEvent(client, {
          sessionId: row.session_id,
          subject,
          eventType: "revoked",
          actorSubject: revokedBy,
          reason
        });
      }
      return result.rows.length;
    });
  }

  /** Rotates an active session atomically; the old token is invalidated before commit. */
  async rotateSession(
    currentSessionToken: string,
    options: HostAdminSessionOptions = {},
    idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS
  ): Promise<CreatedHostAdminSession> {
    assertSessionToken(currentSessionToken);
    const ttlMs = validateTtl(options.ttlMs);
    this.assertIdleTimeout(idleTimeoutMs);
    const next = this.newCredentials();

    return this.withTransaction(async (client) => {
      const current = await client.query(
        "SELECT session_id::text, subject FROM samp_ai_host_admin_sessions " +
        "WHERE session_token_digest = $1 AND revoked_at IS NULL " +
        "AND expires_at > clock_timestamp() " +
        "AND last_seen_at > clock_timestamp() - ($2::bigint * INTERVAL '1 millisecond') " +
        "FOR UPDATE",
        [digest(currentSessionToken), idleTimeoutMs]
      );
      const prior = current.rows[0];
      if (!prior || typeof prior.session_id !== "string" || typeof prior.subject !== "string") {
        fail("The current host admin session is not active.", "HOST_ADMIN_SESSION_NOT_ACTIVE");
      }

      const inserted = await this.insertSession(client, prior.subject, next, ttlMs);
      const revoked = await client.query(
        "UPDATE samp_ai_host_admin_sessions SET revoked_at = clock_timestamp() " +
        "WHERE session_id = $1::uuid AND revoked_at IS NULL RETURNING session_id::text",
        [prior.session_id]
      );
      if (!revoked.rows[0]) {
        fail("The host admin session changed during rotation.", "HOST_ADMIN_SESSION_CONFLICT");
      }

      await this.insertEvent(client, {
        sessionId: prior.session_id,
        subject: prior.subject,
        eventType: "rotated",
        actorSubject: prior.subject,
        relatedSessionId: next.sessionId,
        reason: "Session rotated."
      });
      await this.insertEvent(client, {
        sessionId: next.sessionId,
        subject: prior.subject,
        eventType: "issued",
        actorSubject: prior.subject,
        relatedSessionId: prior.session_id,
        reason: "Replacement session issued."
      });

      return Object.freeze({
        sessionId: next.sessionId,
        sessionToken: next.sessionToken,
        csrfToken: next.csrfToken,
        expiresAt: inserted.expiresAt
      });
    });
  }

  async getSession(sessionId: string): Promise<HostAdminSessionRecord | undefined> {
    assertSessionId(sessionId);
    return this.withClient(async (client) => {
      const result = await client.query(
        "SELECT session_id::text, subject, created_at, expires_at, last_seen_at, revoked_at " +
        "FROM samp_ai_host_admin_sessions WHERE session_id = $1::uuid",
        [sessionId]
      );
      const row = result.rows[0] as SessionRow | undefined;
      return row ? mapSessionRow(row) : undefined;
    });
  }

  async listAuditEvents(
    subject: string,
    limit = 100
  ): Promise<readonly HostAdminSessionAuditEvent[]> {
    assertSubject(subject);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      fail("Host admin session audit limit must be between 1 and 500.", "HOST_ADMIN_SESSION_QUERY_INVALID");
    }
    return this.withClient(async (client) => {
      const result = await client.query(
        "SELECT event_id::text, session_id::text, subject, event_type, actor_subject, " +
        "related_session_id::text, reason, occurred_at " +
        "FROM samp_ai_host_admin_session_events WHERE subject = $1 " +
        "ORDER BY occurred_at DESC, event_id DESC LIMIT $2",
        [subject, limit]
      );
      return Object.freeze(result.rows.map((row) => mapAuditEvent(row as SessionRow)));
    });
  }

  private newCredentials(): {
    readonly sessionId: string;
    readonly sessionToken: string;
    readonly csrfToken: string;
  } {
    return Object.freeze({
      sessionId: randomUUID(),
      sessionToken: newToken(),
      csrfToken: newToken()
    });
  }

  private async insertSession(
    client: PostgresClientLike,
    subject: string,
    credentials: ReturnType<PostgresHostAdminSessionStore["newCredentials"]>,
    ttlMs: number
  ): Promise<{ readonly expiresAt: string }> {
    const result = await client.query(
      "INSERT INTO samp_ai_host_admin_sessions (" +
        "session_id, subject, session_token_digest, csrf_token_digest, expires_at" +
      ") VALUES ($1::uuid, $2, $3, $4, clock_timestamp() + ($5::bigint * INTERVAL '1 millisecond')) " +
      "RETURNING expires_at",
      [
        credentials.sessionId,
        subject,
        digest(credentials.sessionToken),
        digest(credentials.csrfToken),
        ttlMs
      ]
    );
    const row = result.rows[0];
    if (!row) fail("PostgreSQL did not return the created host admin session.", "HOST_ADMIN_SESSION_STORAGE_FAILED");
    return { expiresAt: toIso(row.expires_at, "session expiry timestamp") };
  }

  private async insertEvent(
    client: PostgresClientLike,
    input: {
      readonly sessionId: string;
      readonly subject: string;
      readonly eventType: "issued" | "revoked" | "rotated";
      readonly actorSubject: string;
      readonly relatedSessionId?: string;
      readonly reason?: string;
    }
  ): Promise<void> {
    await client.query(
      "INSERT INTO samp_ai_host_admin_session_events (" +
        "event_id, session_id, subject, event_type, actor_subject, related_session_id, reason" +
      ") VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $7)",
      [
        randomUUID(),
        input.sessionId,
        input.subject,
        input.eventType,
        input.actorSubject,
        input.relatedSessionId ?? null,
        input.reason ?? null
      ]
    );
  }

  private assertIdleTimeout(idleTimeoutMs: number): void {
    if (
      !Number.isInteger(idleTimeoutMs) ||
      idleTimeoutMs < MIN_IDLE_TIMEOUT_MS ||
      idleTimeoutMs > MAX_IDLE_TIMEOUT_MS
    ) {
      fail("Host admin idle timeout must be between 1 minute and 24 hours.", "HOST_ADMIN_SESSION_IDLE_TIMEOUT_INVALID");
    }
  }

  private async withClient<T>(operation: (client: PostgresClientLike) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      return await operation(client);
    } finally {
      client.release();
    }
  }

  private async withTransaction<T>(operation: (client: PostgresClientLike) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let started = false;
    try {
      await client.query("BEGIN");
      started = true;
      const result = await operation(client);
      await client.query("COMMIT");
      started = false;
      return result;
    } catch (error) {
      if (started) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // Preserve the original database error.
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }
}

export interface HostAdminSessionResolver {
  resolveSession(sessionToken: string, idleTimeoutMs?: number): Promise<ActiveHostAdminSession | undefined>;
}

export interface PostgresHostAdminSessionAuthenticatorOptions {
  /** Exact allowed browser origins. Use HTTPS origins except loopback HTTP in local development. */
  readonly allowedOrigins: readonly string[];
  readonly cookieName?: string;
  readonly csrfHeaderName?: string;
  readonly idleTimeoutMs?: number;
}

function validateOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail("Allowed host admin origins must be absolute origins.", "HOST_ADMIN_AUTH_ORIGIN_INVALID");
  }
  const isLocalHttp = url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
  if (
    url.origin !== value ||
    (url.protocol !== "https:" && !isLocalHttp) ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.pathname !== "/" ||
    url.search.length > 0 ||
    url.hash.length > 0
  ) {
    fail("Allowed host admin origins must be exact HTTPS origins (or loopback HTTP for development).", "HOST_ADMIN_AUTH_ORIGIN_INVALID");
  }
  return value;
}

function cookieToken(header: string | undefined, cookieName: string): string | undefined {
  if (!header || header.length > 8192) return undefined;
  let found: string | undefined;
  for (const part of header.split(";")) {
    const item = part.trim();
    const separator = item.indexOf("=");
    if (separator <= 0) continue;
    const name = item.slice(0, separator).trim();
    if (name !== cookieName) continue;
    if (found !== undefined) return undefined;
    const value = item.slice(separator + 1).trim();
    if (!TOKEN_PATTERN.test(value)) return undefined;
    found = value;
  }
  return found;
}

function csrfMatches(expectedDigest: string, providedToken: string | undefined): boolean {
  if (!providedToken || !TOKEN_PATTERN.test(providedToken) || !DIGEST_PATTERN.test(expectedDigest)) {
    return false;
  }
  const expected = Buffer.from(expectedDigest, "hex");
  const provided = Buffer.from(digest(providedToken), "hex");
  return timingSafeEqual(expected, provided);
}

/**
 * Cookie-backed human session authenticator for the host admin gateway.
 * Mutations require an exact Origin allowlist match, non-cross-site Fetch Metadata,
 * and a constant-time double-submit of the secret CSRF request header.
 */
export class PostgresHostAdminSessionAuthenticator implements HostAdminAuthenticator {
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly cookieName: string;
  private readonly csrfHeaderName: string;
  private readonly idleTimeoutMs: number;

  constructor(
    private readonly sessions: HostAdminSessionResolver,
    options: PostgresHostAdminSessionAuthenticatorOptions
  ) {
    if (!Array.isArray(options.allowedOrigins) || options.allowedOrigins.length === 0) {
      fail("At least one exact host admin Origin must be configured.", "HOST_ADMIN_AUTH_ORIGIN_INVALID");
    }
    this.allowedOrigins = new Set(options.allowedOrigins.map(validateOrigin));
    this.cookieName = options.cookieName ?? DEFAULT_COOKIE_NAME;
    if (!/^__Host-[A-Za-z0-9_-]{1,100}$/.test(this.cookieName)) {
      fail("Host admin session cookie name must use the __Host- prefix.", "HOST_ADMIN_AUTH_COOKIE_INVALID");
    }
    this.csrfHeaderName = options.csrfHeaderName ?? DEFAULT_CSRF_HEADER_NAME;
    if (!/^[a-z0-9-]{1,64}$/.test(this.csrfHeaderName)) {
      fail("Host admin CSRF header name is invalid.", "HOST_ADMIN_AUTH_CSRF_HEADER_INVALID");
    }
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    if (
      !Number.isInteger(this.idleTimeoutMs) ||
      this.idleTimeoutMs < MIN_IDLE_TIMEOUT_MS ||
      this.idleTimeoutMs > MAX_IDLE_TIMEOUT_MS
    ) {
      fail("Host admin idle timeout must be between 1 minute and 24 hours.", "HOST_ADMIN_SESSION_IDLE_TIMEOUT_INVALID");
    }
  }

  async authenticate(
    request: IncomingMessage,
    context: HostAdminAuthenticationContext
  ): Promise<TrustedRequestPrincipal | undefined> {
    if (context.csrfRequired) {
      const origin = request.headers.origin;
      if (typeof origin !== "string" || !this.allowedOrigins.has(origin)) return undefined;
      const fetchSite = request.headers["sec-fetch-site"];
      if (fetchSite === "cross-site") return undefined;
    }

    const token = cookieToken(request.headers.cookie, this.cookieName);
    if (!token) return undefined;
    const session = await this.sessions.resolveSession(token, this.idleTimeoutMs);
    if (!session) return undefined;

    if (
      context.csrfRequired &&
      !csrfMatches(session.csrfDigest, this.readCsrfHeader(request))
    ) {
      return undefined;
    }

    return Object.freeze({ subject: session.subject });
  }

  private readCsrfHeader(request: IncomingMessage): string | undefined {
    const value = request.headers[this.csrfHeaderName];
    return typeof value === "string" ? value : undefined;
  }
}

/** Formats the session cookie with browser-enforced __Host-, HttpOnly, Secure, and SameSite protections. */
export function buildHostAdminSessionCookie(
  sessionToken: string,
  maxAgeSeconds: number,
  cookieName = DEFAULT_COOKIE_NAME
): string {
  assertSessionToken(sessionToken);
  if (
    !/^__Host-[A-Za-z0-9_-]{1,100}$/.test(cookieName) ||
    !Number.isInteger(maxAgeSeconds) ||
    maxAgeSeconds < 1 ||
    maxAgeSeconds > 24 * 60 * 60
  ) {
    fail("Host admin session cookie settings are invalid.", "HOST_ADMIN_AUTH_COOKIE_INVALID");
  }
  return cookieName + "=" + sessionToken +
    "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" + maxAgeSeconds;
}

/** Builds the browser-readable double-submit CSRF cookie used to populate x-samp-ai-csrf. */
export function buildHostAdminCsrfCookie(
  csrfToken: string,
  maxAgeSeconds: number,
  cookieName = "__Host-samp-ai-csrf"
): string {
  assertSessionToken(csrfToken);
  if (!/^__Host-[A-Za-z0-9_-]{1,100}$/.test(cookieName) || !Number.isInteger(maxAgeSeconds) || maxAgeSeconds < 1 || maxAgeSeconds > 24 * 60 * 60) {
    fail("Host admin CSRF cookie settings are invalid.", "HOST_ADMIN_AUTH_CSRF_COOKIE_INVALID");
  }
  // Browser JavaScript must copy this value into x-samp-ai-csrf; it is not a session credential.
  return cookieName + "=" + csrfToken + "; Path=/; Secure; SameSite=Strict; Max-Age=" + maxAgeSeconds;
}

/** Clears the browser-readable CSRF cookie. */
export function buildClearedHostAdminCsrfCookie(cookieName = "__Host-samp-ai-csrf"): string {
  if (!/^__Host-[A-Za-z0-9_-]{1,100}$/.test(cookieName)) {
    fail("Host admin CSRF cookie name must use the __Host- prefix.", "HOST_ADMIN_AUTH_CSRF_COOKIE_INVALID");
  }
  return cookieName + "=; Path=/; Secure; SameSite=Strict; Max-Age=0";
}
/** Clears the matching __Host- session cookie. */
export function buildClearedHostAdminSessionCookie(
  cookieName = DEFAULT_COOKIE_NAME
): string {
  if (!/^__Host-[A-Za-z0-9_-]{1,100}$/.test(cookieName)) {
    fail("Host admin session cookie name must use the __Host- prefix.", "HOST_ADMIN_AUTH_COOKIE_INVALID");
  }
  return cookieName + "=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0";
}
