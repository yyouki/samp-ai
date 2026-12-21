import {
  createCipheriv,
  createDecipheriv,
  randomBytes
} from "node:crypto";
import * as oidc from "openid-client";
import { SampAiError } from "../core/errors.js";
import {
  buildClearedHostAdminCsrfCookie,
  buildClearedHostAdminSessionCookie,
  buildHostAdminCsrfCookie,
  buildHostAdminSessionCookie,
  type CreatedHostAdminSession,
  type HostAdminSessionOptions,
  type PostgresHostAdminSessionStore
} from "./postgres-host-admin-sessions.js";

const DEFAULT_TRANSACTION_TTL_MS = 10 * 60 * 1000;
const MIN_TRANSACTION_TTL_MS = 60 * 1000;
const MAX_TRANSACTION_TTL_MS = 15 * 60 * 1000;
const DEFAULT_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const DEFAULT_TRANSACTION_COOKIE = "__Host-samp-ai-oidc-transaction";
const DEFAULT_SESSION_COOKIE = "__Host-samp-ai-session";
const DEFAULT_CSRF_COOKIE = "__Host-samp-ai-csrf";
const TRANSACTION_AAD = Buffer.from("samp-ai:host-admin:oidc-transaction:v1", "utf8");
const TOKEN_PART_PATTERN = /^[A-Za-z0-9_-]{16,512}$/;
const SUBJECT_MAX_LENGTH = 512;

export interface OidcCodeGrantChecks {
  readonly pkceCodeVerifier: string;
  readonly expectedState: string;
  readonly expectedNonce: string;
  readonly idTokenExpected: true;
}

export interface OidcCodeGrantResult {
  claims(): Readonly<Record<string, unknown>> | undefined;
}

/** Small port around openid-client, allowing the login service to be tested without a live IdP. */
export interface HostAdminOidcClient {
  randomState(): string;
  randomNonce(): string;
  randomPKCECodeVerifier(): string;
  calculatePKCECodeChallenge(verifier: string): Promise<string>;
  buildAuthorizationUrl(parameters: Record<string, string>): URL;
  authorizationCodeGrant(
    callbackUrl: URL,
    checks: OidcCodeGrantChecks
  ): Promise<OidcCodeGrantResult>;
}

export interface HostAdminOidcIdentity {
  /** Stable local actor subject returned only after verified IdP claims pass the host policy. */
  readonly subject: string;
}

export interface HostAdminOidcIdentityPolicy {
  authorizeVerifiedClaims(
    claims: Readonly<Record<string, unknown>>
  ): Promise<HostAdminOidcIdentity | undefined> | HostAdminOidcIdentity | undefined;
}

export interface HostAdminOidcLoginOptions {
  readonly issuer: string;
  readonly redirectUri: string;
  /** 32-byte AES-256-GCM key supplied by a secret manager; never hard-code it. */
  readonly transactionEncryptionKey: Uint8Array;
  readonly scope?: string;
  readonly postLoginPath?: string;
  readonly transactionTtlMs?: number;
  readonly sessionTtlMs?: number;
  readonly transactionCookieName?: string;
  readonly sessionCookieName?: string;
  readonly csrfCookieName?: string;
}

export interface HostAdminOidcDiscoveryOptions extends HostAdminOidcLoginOptions {
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface StartedHostAdminOidcLogin {
  readonly authorizationUrl: string;
  /** Complete Set-Cookie value; browser must keep this HttpOnly cookie for the callback. */
  readonly transactionCookie: string;
}

export interface CompletedHostAdminOidcLogin {
  readonly subject: string;
  readonly redirectPath: string;
  /** Apply every value as a separate Set-Cookie response header. */
  readonly setCookieHeaders: readonly string[];
}

interface OidcTransaction {
  readonly version: 1;
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
  readonly issuedAt: number;
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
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
    fail("The host OIDC identity policy returned an invalid subject.", "HOST_ADMIN_OIDC_SUBJECT_INVALID");
  }
}

function validateHttpsUrl(value: string, field: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail(field + " must be an absolute URL.", "HOST_ADMIN_OIDC_CONFIG_INVALID");
  }
  const localHttp = url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
  if (
    (url.protocol !== "https:" && !localHttp) ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.hash.length > 0
  ) {
    fail(field + " must use HTTPS (loopback HTTP is allowed only for local development).", "HOST_ADMIN_OIDC_CONFIG_INVALID");
  }
  return url;
}

function validatePostLoginPath(value: string | undefined): string {
  const path = value ?? "/";
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(path)
  ) {
    fail("Post-login redirect must be a safe same-origin absolute path.", "HOST_ADMIN_OIDC_CONFIG_INVALID");
  }
  return path;
}

function validateTransactionTtl(value: number | undefined): number {
  const ttl = value ?? DEFAULT_TRANSACTION_TTL_MS;
  if (
    !Number.isInteger(ttl) ||
    ttl < MIN_TRANSACTION_TTL_MS ||
    ttl > MAX_TRANSACTION_TTL_MS
  ) {
    fail("OIDC transaction lifetime must be between 1 and 15 minutes.", "HOST_ADMIN_OIDC_CONFIG_INVALID");
  }
  return ttl;
}

function validateSessionTtl(value: number | undefined): number {
  const ttl = value ?? DEFAULT_SESSION_TTL_MS;
  if (!Number.isInteger(ttl) || ttl < 5 * 60 * 1000 || ttl > 24 * 60 * 60 * 1000) {
    fail("Host admin session lifetime must be between 5 minutes and 24 hours.", "HOST_ADMIN_OIDC_CONFIG_INVALID");
  }
  return ttl;
}

function validateCookieName(value: string, prefix: string): string {
  if (!value.startsWith(prefix) || !/^__Host-[A-Za-z0-9_-]{1,100}$/.test(value)) {
    fail("OIDC cookie names must use the __Host- prefix.", "HOST_ADMIN_OIDC_COOKIE_INVALID");
  }
  return value;
}

function validateOpaquePart(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || !TOKEN_PART_PATTERN.test(value)) {
    fail("OIDC transaction " + field + " is malformed.", "HOST_ADMIN_OIDC_TRANSACTION_INVALID");
  }
}

function encryptTransaction(
  transaction: OidcTransaction,
  key: Buffer
): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(TRANSACTION_AAD);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(transaction), "utf8"),
    cipher.final()
  ]);
  const tag = cipher.getAuthTag();
  return [
    "v1",
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url")
  ].join(".");
}

function decryptTransaction(
  value: string,
  key: Buffer,
  now: number,
  ttlMs: number
): OidcTransaction {
  if (value.length > 4096) {
    fail("OIDC transaction cookie is too large.", "HOST_ADMIN_OIDC_TRANSACTION_INVALID");
  }
  const parts = value.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") {
    fail("OIDC transaction cookie is malformed.", "HOST_ADMIN_OIDC_TRANSACTION_INVALID");
  }
  const ivValue = parts[1]!;
  const tagValue = parts[2]!;
  const ciphertextValue = parts[3]!;
  if (
    !/^[A-Za-z0-9_-]{16}$/.test(ivValue) ||
    !/^[A-Za-z0-9_-]{22}$/.test(tagValue) ||
    !/^[A-Za-z0-9_-]{1,3800}$/.test(ciphertextValue)
  ) {
    fail("OIDC transaction cookie encoding is invalid.", "HOST_ADMIN_OIDC_TRANSACTION_INVALID");
  }

  let decoded: unknown;
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(ivValue, "base64url")
    );
    decipher.setAAD(TRANSACTION_AAD);
    decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(ciphertextValue, "base64url")),
      decipher.final()
    ]).toString("utf8");
    decoded = JSON.parse(plaintext) as unknown;
  } catch {
    fail("OIDC transaction cookie authentication failed.", "HOST_ADMIN_OIDC_TRANSACTION_INVALID");
  }

  if (
    typeof decoded !== "object" ||
    decoded === null ||
    Array.isArray(decoded)
  ) {
    fail("OIDC transaction payload is malformed.", "HOST_ADMIN_OIDC_TRANSACTION_INVALID");
  }
  const record = decoded as Record<string, unknown>;
  if (record.version !== 1 || typeof record.issuedAt !== "number" || !Number.isSafeInteger(record.issuedAt)) {
    fail("OIDC transaction payload version is unsupported.", "HOST_ADMIN_OIDC_TRANSACTION_INVALID");
  }
  validateOpaquePart(record.state, "state");
  validateOpaquePart(record.nonce, "nonce");
  validateOpaquePart(record.codeVerifier, "code verifier");
  if (record.codeVerifier.length < 43 || record.codeVerifier.length > 128) {
    fail("OIDC PKCE code verifier length is invalid.", "HOST_ADMIN_OIDC_TRANSACTION_INVALID");
  }
  if (record.issuedAt > now + 30_000 || now - record.issuedAt > ttlMs) {
    fail("OIDC transaction has expired.", "HOST_ADMIN_OIDC_TRANSACTION_EXPIRED");
  }

  return Object.freeze({
    version: 1,
    state: record.state,
    nonce: record.nonce,
    codeVerifier: record.codeVerifier,
    issuedAt: record.issuedAt
  });
}

function buildOidcTransactionCookie(
  cookieName: string,
  value: string,
  maxAgeSeconds: number
): string {
  return cookieName + "=" + value +
    "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + maxAgeSeconds;
}

function buildClearedOidcTransactionCookie(cookieName: string): string {
  return cookieName + "=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0";
}

/**
 * OIDC Authorization Code + PKCE login service. The host supplies the verified
 * identity policy; this class never grants reviewer access to every IdP account.
 * The short-lived transaction (state, nonce, PKCE verifier) is encrypted in a
 * Secure HttpOnly __Host- cookie, so it is not stored in plaintext in PostgreSQL.
 */
export class OidcHostAdminLoginService {
  private readonly issuer: URL;
  private readonly redirectUri: URL;
  private readonly encryptionKey: Buffer;
  private readonly scope: string;
  private readonly postLoginPath: string;
  private readonly transactionTtlMs: number;
  private readonly sessionTtlMs: number;
  private readonly transactionCookieNameValue: string;
  private readonly sessionCookieNameValue: string;
  private readonly csrfCookieNameValue: string;

  constructor(
    private readonly client: HostAdminOidcClient,
    private readonly sessions: Pick<PostgresHostAdminSessionStore, "issueSession" | "revokeSessionByToken" | "revokeAllSessionsForSubject">,
    private readonly identityPolicy: HostAdminOidcIdentityPolicy,
    options: HostAdminOidcLoginOptions
  ) {
    this.issuer = validateHttpsUrl(options.issuer, "OIDC issuer");
    this.redirectUri = validateHttpsUrl(options.redirectUri, "OIDC redirect URI");
    if (
      this.redirectUri.search.length > 0 ||
      this.redirectUri.hash.length > 0 ||
      this.redirectUri.pathname === "/"
    ) {
      fail("OIDC redirect URI must be a registered HTTPS callback URL with an explicit path.", "HOST_ADMIN_OIDC_CONFIG_INVALID");
    }
    if (options.transactionEncryptionKey.byteLength !== 32) {
      fail("OIDC transaction encryption key must contain exactly 32 bytes.", "HOST_ADMIN_OIDC_ENCRYPTION_KEY_INVALID");
    }

    this.encryptionKey = Buffer.from(options.transactionEncryptionKey);
    this.scope = options.scope ?? "openid profile email";
    if (
      this.scope.length > 256 ||
      !this.scope.split(/\s+/).includes("openid")
    ) {
      fail("OIDC scope must include openid and be at most 256 characters.", "HOST_ADMIN_OIDC_CONFIG_INVALID");
    }
    this.postLoginPath = validatePostLoginPath(options.postLoginPath);
    this.transactionTtlMs = validateTransactionTtl(options.transactionTtlMs);
    this.sessionTtlMs = validateSessionTtl(options.sessionTtlMs);
    this.transactionCookieNameValue = validateCookieName(
      options.transactionCookieName ?? DEFAULT_TRANSACTION_COOKIE,
      "__Host-"
    );
    this.sessionCookieNameValue = validateCookieName(
      options.sessionCookieName ?? DEFAULT_SESSION_COOKIE,
      "__Host-"
    );
    this.csrfCookieNameValue = validateCookieName(
      options.csrfCookieName ?? DEFAULT_CSRF_COOKIE,
      "__Host-"
    );
  }

  /** Exact registered callback URI; the HTTP gateway uses it instead of request Host data. */
  get callbackUri(): string {
    return this.redirectUri.href;
  }

  /** Cookie name the browser must return on the registered callback route. */
  get transactionCookieName(): string {
    return this.transactionCookieNameValue;
  }

  /** Cookie name used for the HttpOnly host-admin session. */
  get sessionCookieName(): string {
    return this.sessionCookieNameValue;
  }

  /** Cookie name used for the browser-readable CSRF token. */
  get csrfCookieName(): string {
    return this.csrfCookieNameValue;
  }

  /** Discovers a configured OIDC issuer once during host startup. */
  static async discover(
    options: HostAdminOidcDiscoveryOptions,
    sessions: Pick<PostgresHostAdminSessionStore, "issueSession" | "revokeSessionByToken" | "revokeAllSessionsForSubject">,
    identityPolicy: HostAdminOidcIdentityPolicy
  ): Promise<OidcHostAdminLoginService> {
    const issuer = validateHttpsUrl(options.issuer, "OIDC issuer");
    if (
      typeof options.clientId !== "string" ||
      options.clientId.trim().length === 0 ||
      options.clientId.length > 512 ||
      typeof options.clientSecret !== "string" ||
      options.clientSecret.length < 1 ||
      options.clientSecret.length > 4096
    ) {
      fail("OIDC client credentials are invalid.", "HOST_ADMIN_OIDC_CONFIG_INVALID");
    }

    const configuration = await oidc.discovery(
      issuer,
      options.clientId,
      options.clientSecret
    );
    const client: HostAdminOidcClient = {
      randomState: () => oidc.randomState(),
      randomNonce: () => oidc.randomNonce(),
      randomPKCECodeVerifier: () => oidc.randomPKCECodeVerifier(),
      calculatePKCECodeChallenge: (verifier) => oidc.calculatePKCECodeChallenge(verifier),
      buildAuthorizationUrl: (parameters) => oidc.buildAuthorizationUrl(configuration, parameters),
      authorizationCodeGrant: (callbackUrl, checks) =>
        oidc.authorizationCodeGrant(configuration, callbackUrl, checks)
    };
    return new OidcHostAdminLoginService(client, sessions, identityPolicy, options);
  }

  async startLogin(): Promise<StartedHostAdminOidcLogin> {
    const state = this.client.randomState();
    const nonce = this.client.randomNonce();
    const codeVerifier = this.client.randomPKCECodeVerifier();
    validateOpaquePart(state, "state");
    validateOpaquePart(nonce, "nonce");
    validateOpaquePart(codeVerifier, "code verifier");
    if (codeVerifier.length < 43 || codeVerifier.length > 128) {
      fail("OIDC client generated an invalid PKCE verifier.", "HOST_ADMIN_OIDC_CLIENT_INVALID");
    }

    const codeChallenge = await this.client.calculatePKCECodeChallenge(codeVerifier);
    validateOpaquePart(codeChallenge, "code challenge");
    const authorizationUrl = this.client.buildAuthorizationUrl({
      response_type: "code",
      redirect_uri: this.redirectUri.href,
      scope: this.scope,
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: "S256"
    });

    if (authorizationUrl.protocol !== "https:" && !(
      authorizationUrl.protocol === "http:" &&
      (authorizationUrl.hostname === "localhost" || authorizationUrl.hostname === "127.0.0.1" || authorizationUrl.hostname === "[::1]")
    )) {
      fail("OIDC authorization endpoint must use HTTPS.", "HOST_ADMIN_OIDC_METADATA_INVALID");
    }

    const transaction: OidcTransaction = {
      version: 1,
      state,
      nonce,
      codeVerifier,
      issuedAt: Date.now()
    };
    const encrypted = encryptTransaction(transaction, this.encryptionKey);
    return Object.freeze({
      authorizationUrl: authorizationUrl.href,
      transactionCookie: buildOidcTransactionCookie(
        this.transactionCookieNameValue,
        encrypted,
        Math.ceil(this.transactionTtlMs / 1000)
      )
    });
  }

  async completeLogin(
    callbackUrl: URL,
    transactionCookieValue: string
  ): Promise<CompletedHostAdminOidcLogin> {
    this.assertCallbackUrl(callbackUrl);
    const transaction = decryptTransaction(
      transactionCookieValue,
      this.encryptionKey,
      Date.now(),
      this.transactionTtlMs
    );
    const returnedState = callbackUrl.searchParams.get("state");
    if (!returnedState || returnedState !== transaction.state) {
      fail("OIDC callback state does not match the login transaction.", "HOST_ADMIN_OIDC_STATE_MISMATCH");
    }
    if (callbackUrl.searchParams.has("error")) {
      fail("The identity provider returned an unsuccessful login response.", "HOST_ADMIN_OIDC_CALLBACK_REJECTED");
    }

    let claims: Readonly<Record<string, unknown>> | undefined;
    try {
      const tokens = await this.client.authorizationCodeGrant(callbackUrl, {
        pkceCodeVerifier: transaction.codeVerifier,
        expectedState: transaction.state,
        expectedNonce: transaction.nonce,
        idTokenExpected: true
      });
      claims = tokens.claims();
    } catch {
      fail("OIDC authorization response could not be validated.", "HOST_ADMIN_OIDC_CALLBACK_INVALID");
    }

    if (!claims || typeof claims.sub !== "string") {
      fail("OIDC ID token did not contain a subject claim.", "HOST_ADMIN_OIDC_CLAIMS_INVALID");
    }

    let identity: HostAdminOidcIdentity | undefined;
    try {
      identity = await this.identityPolicy.authorizeVerifiedClaims(claims);
    } catch {
      fail("The authenticated identity could not be authorized for host administration.", "HOST_ADMIN_OIDC_IDENTITY_DENIED");
    }
    if (!identity) {
      fail("This identity is not authorized for host administration.", "HOST_ADMIN_OIDC_IDENTITY_DENIED");
    }
    assertSubject(identity.subject);

    const sessionOptions: HostAdminSessionOptions = { ttlMs: this.sessionTtlMs };
    const session = await this.sessions.issueSession(identity.subject, sessionOptions);
    const maxAgeSeconds = Math.ceil(this.sessionTtlMs / 1000);
    return Object.freeze({
      subject: identity.subject,
      redirectPath: this.postLoginPath,
      setCookieHeaders: Object.freeze([
        buildHostAdminSessionCookie(
          session.sessionToken,
          maxAgeSeconds,
          this.sessionCookieNameValue
        ),
        buildHostAdminCsrfCookie(session.csrfToken, maxAgeSeconds, this.csrfCookieNameValue),
        buildClearedOidcTransactionCookie(this.transactionCookieNameValue)
      ])
    });
  }

  /**
   * Revokes only the authenticated browser session, matching its token digest and
   * owner subject in PostgreSQL before clearing the browser's two auth cookies.
   */
  async logout(
    sessionToken: string,
    actorSubject: string
  ): Promise<{ readonly setCookieHeaders: readonly string[] }> {
    await this.sessions.revokeSessionByToken(
      sessionToken,
      actorSubject,
      "Browser logout."
    );
    return Object.freeze({
      setCookieHeaders: Object.freeze([
        buildClearedHostAdminSessionCookie(this.sessionCookieNameValue),
        buildClearedHostAdminCsrfCookie(this.csrfCookieNameValue)
      ])
    });
  }

  /**
   * Revokes every active browser session belonging to the authenticated subject.
   * The subject must come from the host authenticator, never from request data.
   */
  async logoutAll(
    actorSubject: string
  ): Promise<{ readonly setCookieHeaders: readonly string[] }> {
    await this.sessions.revokeAllSessionsForSubject(
      actorSubject,
      actorSubject,
      "Browser logout from all devices."
    );
    return Object.freeze({
      setCookieHeaders: Object.freeze([
        buildClearedHostAdminSessionCookie(this.sessionCookieNameValue),
        buildClearedHostAdminCsrfCookie(this.csrfCookieNameValue)
      ])
    });
  }

  private assertCallbackUrl(callbackUrl: URL): void {
    if (
      callbackUrl.origin !== this.redirectUri.origin ||
      callbackUrl.pathname !== this.redirectUri.pathname ||
      callbackUrl.username.length > 0 ||
      callbackUrl.password.length > 0 ||
      callbackUrl.hash.length > 0 ||
      !callbackUrl.searchParams.has("code")
    ) {
      fail("OIDC callback URL does not match the registered redirect URI.", "HOST_ADMIN_OIDC_CALLBACK_INVALID");
    }
  }
}

/**
 * Explicit allowlist policy suitable for small installations. Larger deployments
 * can implement HostAdminOidcIdentityPolicy using verified group/role claims.
 */
export class AllowlistedHostAdminOidcIdentityPolicy implements HostAdminOidcIdentityPolicy {
  private readonly allowedSubjects: ReadonlySet<string>;

  constructor(allowedSubjects: readonly string[]) {
    if (
      allowedSubjects.length === 0 ||
      allowedSubjects.some((subject) =>
        typeof subject !== "string" ||
        subject.length < 1 ||
        subject.length > SUBJECT_MAX_LENGTH ||
        subject.trim() !== subject
      )
    ) {
      fail("OIDC subject allowlist must contain valid identities.", "HOST_ADMIN_OIDC_ALLOWLIST_INVALID");
    }
    this.allowedSubjects = new Set(allowedSubjects);
  }

  authorizeVerifiedClaims(
    claims: Readonly<Record<string, unknown>>
  ): HostAdminOidcIdentity | undefined {
    const subject = claims.sub;
    return typeof subject === "string" && this.allowedSubjects.has(subject)
      ? Object.freeze({ subject })
      : undefined;
  }
}
