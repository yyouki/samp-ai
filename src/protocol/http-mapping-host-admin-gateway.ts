import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from "node:http";
import { SampAiError } from "../core/errors.js";
import type { MappingTemplateScope } from "../mapping/object-group-templates.js";
import type {
  MappingServerObjectStatus,
  ReconcileMappingServerObjectInput
} from "../mapping/server-object-inventory.js";
import type { TrustedRequestPrincipal } from "../security/execution-context-factory.js";
import type {
  ApprovalReviewStatusFilter
} from "../security/approval-review-query-service.js";
import type {
  HostAdminCreateTextDrawLayoutRevisionInput,
  MappingHostAdminOverviewOptions,
  TrustedMappingHostAdminService
} from "../security/mapping-host-admin-service.js";
import type { TextDrawLayout } from "../textdraw/layout.js";

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const OPERATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const APPROVAL_STATUSES = new Set<ApprovalReviewStatusFilter>([
  "pending",
  "approved",
  "rejected",
  "all"
]);
const OBJECT_STATUSES = new Set<MappingServerObjectStatus>([
  "create_pending",
  "active",
  "destroy_pending",
  "destroyed",
  "restore_pending",
  "outcome_unknown",
  "not_created",
  "missing_after_restart"
]);
const RESOLVED_STATUSES = new Set(["active", "destroyed", "not_created"]);
const DEFAULT_MAX_BODY_BYTES = 16 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const MAX_CONFIGURED_BODY_BYTES = 1024 * 1024;
const OIDC_START_PATH = "/auth/oidc/start";
const OIDC_SESSION_PATH = "/auth/session";
const OIDC_LOGOUT_PATH = "/auth/logout";
const OIDC_LOGOUT_ALL_PATH = "/auth/logout-all";

export type MappingHostAdminHttpService = Pick<
  TrustedMappingHostAdminService,
  | "getProjectOverview"
  | "listAccessibleProjects"
  | "listConversations"
  | "getConversation"
  | "listMappingRevisions"
  | "getMappingRevision"
  | "listTextDrawLayouts"
  | "getTextDrawLayout"
  | "listTextDrawLayoutRevisions"
  | "getTextDrawLayoutRevision"
  | "createTextDrawLayoutRevision"
  | "listMappingScenes"
  | "getMappingScene"
  | "listApprovalRequests"
  | "listApprovalDecisions"
  | "approveRequest"
  | "rejectRequest"
  | "listObjects"
  | "getObject"
  | "listObjectEvents"
  | "reconcileUnknownObject"
>;

export interface HostAdminAuthenticationContext {
  readonly method: string;
  readonly path: string;
  /** True for mutating routes; cookie-backed authenticators must enforce CSRF/origin checks. */
  readonly csrfRequired: boolean;
}

/**
 * Resolves a human/host user identity from the host's trusted authentication system.
 * This is intentionally separate from machine-to-machine adapter bearer authentication.
 */
export interface HostAdminAuthenticator {
  authenticate(
    request: IncomingMessage,
    context: HostAdminAuthenticationContext
  ): Promise<TrustedRequestPrincipal | undefined>;
}

/**
 * Framework-neutral OIDC login port. The callback URI and transaction cookie
 * name must match the values used by the login service.
 */
export interface HostAdminOidcLoginPort {
  readonly callbackUri: string;
  readonly transactionCookieName: string;
  readonly sessionCookieName: string;
  readonly csrfCookieName: string;
  startLogin(): Promise<{
    readonly authorizationUrl: string;
    readonly transactionCookie: string;
  }>;
  completeLogin(
    callbackUrl: URL,
    transactionCookieValue: string
  ): Promise<{
    readonly redirectPath: string;
    readonly setCookieHeaders: readonly string[];
  }>;
  logout(
    sessionToken: string,
    actorSubject: string
  ): Promise<{ readonly setCookieHeaders: readonly string[] }>;
  logoutAll(
    actorSubject: string
  ): Promise<{ readonly setCookieHeaders: readonly string[] }>;
}

export interface HttpMappingHostAdminGatewayOptions {
  readonly maxBodyBytes?: number;
  readonly requestTimeoutMs?: number;
  /** Optional browser OIDC routes mounted on this same HTTP gateway. */
  readonly oidcLogin?: HostAdminOidcLoginPort;
}

class HttpRequestError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code = "INVALID_REQUEST"
  ) {
    super(message);
  }
}

type HostAdminRoute =
  | { readonly kind: "health" }
  | { readonly kind: "scopes" }
  | { readonly kind: "overview"; readonly scope: MappingTemplateScope }
  | { readonly kind: "conversations"; readonly scope: MappingTemplateScope }
  | { readonly kind: "revisions"; readonly scope: MappingTemplateScope }
  | { readonly kind: "revision"; readonly scope: MappingTemplateScope; readonly revisionId: string }
  | { readonly kind: "textDrawLayouts"; readonly scope: MappingTemplateScope }
  | { readonly kind: "textDrawLayout"; readonly scope: MappingTemplateScope; readonly layoutId: string }
  | { readonly kind: "textDrawLayoutRevisions"; readonly scope: MappingTemplateScope; readonly layoutId: string }
  | { readonly kind: "textDrawRevision"; readonly scope: MappingTemplateScope; readonly revisionId: string }
  | { readonly kind: "scenes"; readonly scope: MappingTemplateScope }
  | { readonly kind: "scene"; readonly scope: MappingTemplateScope; readonly draftId: string }
  | { readonly kind: "approvals"; readonly scope: MappingTemplateScope }
  | { readonly kind: "decisions"; readonly scope: MappingTemplateScope }
  | { readonly kind: "approve"; readonly scope: MappingTemplateScope; readonly approvalRequestId: string }
  | { readonly kind: "reject"; readonly scope: MappingTemplateScope; readonly approvalRequestId: string }
  | { readonly kind: "objects"; readonly scope: MappingTemplateScope }
  | { readonly kind: "object"; readonly scope: MappingTemplateScope; readonly objectId: string }
  | { readonly kind: "events"; readonly scope: MappingTemplateScope; readonly objectId: string }
  | { readonly kind: "reconcile"; readonly scope: MappingTemplateScope; readonly objectId: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeIdentifier(value: string): string | undefined {
  try {
    const decoded = decodeURIComponent(value);
    return IDENTIFIER_PATTERN.test(decoded) ? decoded : undefined;
  } catch {
    return undefined;
  }
}

function parseRoute(pathname: string): HostAdminRoute | undefined {
  if (pathname === "/health") return { kind: "health" };
  if (pathname === "/v1/host-admin/scopes") return { kind: "scopes" };

  const segments = pathname.split("/");
  if (
    segments.length < 8 ||
    segments[0] !== "" ||
    segments[1] !== "v1" ||
    segments[2] !== "host-admin" ||
    segments[3] !== "servers" ||
    segments[5] !== "projects"
  ) {
    return undefined;
  }

  const serverInstanceId = decodeIdentifier(segments[4] ?? "");
  const projectId = decodeIdentifier(segments[6] ?? "");
  if (!serverInstanceId || !projectId) return undefined;

  const scope: MappingTemplateScope = { serverInstanceId, projectId };
  const tail = segments.slice(7);
  if (tail.some((segment) => segment.length === 0)) return undefined;

  if (tail.length === 1 && tail[0] === "overview") {
    return { kind: "overview", scope };
  }
  if (tail.length === 1 && tail[0] === "conversations") {
    return { kind: "conversations", scope };
  }
  if (tail.length === 1 && tail[0] === "revisions") {
    return { kind: "revisions", scope };
  }
  if (tail.length === 2 && tail[0] === "textdraw" && tail[1] === "layouts") {
    return { kind: "textDrawLayouts", scope };
  }
  const textDrawRevisionId = tail.length === 3 && tail[0] === "textdraw" && tail[1] === "revisions"
    ? tail[2]
    : undefined;
  if (textDrawRevisionId && UUID_PATTERN.test(textDrawRevisionId)) {
    return { kind: "textDrawRevision", scope, revisionId: textDrawRevisionId };
  }
  const textDrawLayoutId = tail.length >= 3 && tail[0] === "textdraw" && tail[1] === "layouts"
    ? decodeIdentifier(tail[2] ?? "")
    : undefined;
  if (textDrawLayoutId && tail.length === 3) {
    return { kind: "textDrawLayout", scope, layoutId: textDrawLayoutId };
  }
  if (textDrawLayoutId && tail.length === 4 && tail[3] === "revisions") {
    return { kind: "textDrawLayoutRevisions", scope, layoutId: textDrawLayoutId };
  }
  if (tail.length === 1 && tail[0] === "scenes") {
    return { kind: "scenes", scope };
  }
  const draftId = tail.length === 2 && tail[0] === "scenes"
    ? decodeIdentifier(tail[1] ?? "")
    : undefined;
  if (draftId) return { kind: "scene", scope, draftId };
  const revisionId = tail[1];
  if (tail.length === 2 && tail[0] === "revisions" && revisionId && UUID_PATTERN.test(revisionId)) {
    return { kind: "revision", scope, revisionId };
  }
  if (tail.length === 1 && tail[0] === "approvals") {
    return { kind: "approvals", scope };
  }
  if (tail.length === 2 && tail[0] === "approvals" && tail[1] === "decisions") {
    return { kind: "decisions", scope };
  }
  if (tail.length === 3 && tail[0] === "approvals") {
    const approvalRequestId = tail[1] ?? "";
    if (!UUID_PATTERN.test(approvalRequestId)) return undefined;
    if (tail[2] === "approve") {
      return { kind: "approve", scope, approvalRequestId };
    }
    if (tail[2] === "reject") {
      return { kind: "reject", scope, approvalRequestId };
    }
    return undefined;
  }
  if (tail.length === 1 && tail[0] === "objects") {
    return { kind: "objects", scope };
  }
  if (tail.length === 2 && tail[0] === "objects") {
    const objectId = decodeIdentifier(tail[1] ?? "");
    return objectId ? { kind: "object", scope, objectId } : undefined;
  }
  if (tail.length === 3 && tail[0] === "objects") {
    const objectId = decodeIdentifier(tail[1] ?? "");
    if (!objectId) return undefined;
    if (tail[2] === "events") return { kind: "events", scope, objectId };
    if (tail[2] === "reconcile") return { kind: "reconcile", scope, objectId };
  }

  return undefined;
}

function assertAllowedQuery(url: URL, allowed: readonly string[]): void {
  const accepted = new Set(allowed);
  for (const key of url.searchParams.keys()) {
    if (!accepted.has(key)) {
      throw new HttpRequestError("An unsupported query parameter was supplied.", 400);
    }
    if (url.searchParams.getAll(key).length !== 1) {
      throw new HttpRequestError("Query parameters must not be repeated.", 400);
    }
  }
}

function isLoopbackHttp(url: URL): boolean {
  return url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
}

function readSingleCookieValue(header: string | undefined, cookieName: string): string {
  const matches: string[] = [];
  for (const part of (header ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === cookieName) {
      matches.push(part.slice(separator + 1).trim());
    }
  }
  const value = matches[0];
  if (
    matches.length !== 1 ||
    typeof value !== "string" ||
    !/^[A-Za-z0-9._-]{1,4096}$/.test(value)
  ) {
    throw new HttpRequestError(
      "A single valid OIDC transaction cookie is required.",
      400,
      "OIDC_TRANSACTION_COOKIE_INVALID"
    );
  }
  return value;
}

function inspectHostCookie(header: string): {
  readonly name: string;
  readonly value: string;
  readonly attributes: ReadonlySet<string>;
} {
  if (header.length > 8192 || /[\r\n]/.test(header)) {
    throw new Error("OIDC cookie header is invalid.");
  }
  const parts = header.split(";");
  const pair = parts.shift()?.trim() ?? "";
  const separator = pair.indexOf("=");
  if (separator < 1) throw new Error("OIDC cookie pair is invalid.");
  const name = pair.slice(0, separator);
  const value = pair.slice(separator + 1);
  if (
    !/^__Host-[A-Za-z0-9_-]{1,100}$/.test(name) ||
    (value !== "" && !/^[A-Za-z0-9._~-]{1,4096}$/.test(value))
  ) {
    throw new Error("OIDC cookie pair is invalid.");
  }
  const attributes = new Set(parts.map((part) => part.trim().toLowerCase()));
  if (
    !attributes.has("path=/") ||
    !attributes.has("secure") ||
    Array.from(attributes).some((attribute) => attribute.startsWith("domain="))
  ) {
    throw new Error("OIDC cookie attributes are invalid.");
  }
  return { name, value, attributes };
}

function assertTransactionSetCookie(header: string, expectedName: string): void {
  const cookie = inspectHostCookie(header);
  if (
    cookie.name !== expectedName ||
    !cookie.value.startsWith("v1.") ||
    !cookie.attributes.has("httponly") ||
    !cookie.attributes.has("samesite=lax")
  ) {
    throw new Error("OIDC transaction cookie is invalid.");
  }
}

function assertCompletedSetCookies(
  headers: readonly string[],
  transactionCookieName: string
): string[] {
  if (!Array.isArray(headers) || headers.length !== 3) {
    throw new Error("OIDC session cookie result is invalid.");
  }
  const cookies = headers.map(inspectHostCookie);
  const names = new Set(cookies.map((cookie) => cookie.name));
  if (names.size !== cookies.length) throw new Error("OIDC cookie names must be unique.");
  const transactionCookie = cookies.find((cookie) => cookie.name === transactionCookieName);
  const applicationCookies = cookies.filter((cookie) => cookie.name !== transactionCookieName);
  if (
    !transactionCookie ||
    transactionCookie.value !== "" ||
    !transactionCookie.attributes.has("httponly") ||
    !transactionCookie.attributes.has("samesite=lax") ||
    !transactionCookie.attributes.has("max-age=0") ||
    applicationCookies.length !== 2 ||
    applicationCookies.filter((cookie) => cookie.attributes.has("httponly")).length !== 1 ||
    applicationCookies.some((cookie) =>
      !cookie.attributes.has("samesite=strict") ||
      cookie.attributes.has("max-age=0")
    )
  ) {
    throw new Error("OIDC session and transaction cookies are invalid.");
  }
  return [...headers];
}

function assertLogoutSetCookies(
  headers: readonly string[],
  sessionCookieName: string,
  csrfCookieName: string
): string[] {
  if (!Array.isArray(headers) || headers.length !== 2) {
    throw new Error("Host-admin logout cookie result is invalid.");
  }
  const cookies = headers.map(inspectHostCookie);
  if (new Set(cookies.map((cookie) => cookie.name)).size !== 2) {
    throw new Error("Host-admin logout cookie names must be unique.");
  }
  const sessionCookie = cookies.find((cookie) => cookie.name === sessionCookieName);
  const csrfCookie = cookies.find((cookie) => cookie.name === csrfCookieName);
  if (
    !sessionCookie ||
    !csrfCookie ||
    sessionCookie.value !== "" ||
    csrfCookie.value !== "" ||
    !sessionCookie.attributes.has("httponly") ||
    csrfCookie.attributes.has("httponly") ||
    !sessionCookie.attributes.has("samesite=strict") ||
    !csrfCookie.attributes.has("samesite=strict") ||
    !sessionCookie.attributes.has("max-age=0") ||
    !csrfCookie.attributes.has("max-age=0")
  ) {
    throw new Error("Host-admin logout cookies are invalid.");
  }
  return [...headers];
}

function safeAuthorizationUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("OIDC authorization URL is invalid.");
  }
  if (
    (url.protocol !== "https:" && !isLoopbackHttp(url)) ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.hash.length > 0
  ) {
    throw new Error("OIDC authorization URL is not safe.");
  }
  return url.href;
}

function safePostLoginLocation(path: string, origin: string): string {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(path)
  ) {
    throw new Error("OIDC post-login path is invalid.");
  }
  const target = new URL(path, origin);
  if (
    target.origin !== origin ||
    target.username.length > 0 ||
    target.password.length > 0 ||
    target.hash.length > 0
  ) {
    throw new Error("OIDC post-login path must be same-origin.");
  }
  return target.href;
}

function clearedOidcTransactionCookie(cookieName: string): string {
  return cookieName + "=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0";
}

function getLimit(url: URL, name: string, fallback = 100, maximum = 500): number {
  const value = url.searchParams.get(name);
  if (value === null) return fallback;
  if (!/^[1-9][0-9]{0,2}$/.test(value)) {
    throw new HttpRequestError(name + " must be an integer between 1 and 500.", 400);
  }
  const limit = Number(value);
  if (limit > maximum) {
    throw new HttpRequestError(name + " must be an integer between 1 and " + maximum + ".", 400);
  }
  return limit;
}

function getApprovalStatus(url: URL, name: string): ApprovalReviewStatusFilter | undefined {
  const value = url.searchParams.get(name);
  if (value === null) return undefined;
  if (!APPROVAL_STATUSES.has(value as ApprovalReviewStatusFilter)) {
    throw new HttpRequestError("Approval status filter is invalid.", 400);
  }
  return value as ApprovalReviewStatusFilter;
}

function getObjectStatus(url: URL, name: string): MappingServerObjectStatus | undefined {
  const value = url.searchParams.get(name);
  if (value === null) return undefined;
  if (!OBJECT_STATUSES.has(value as MappingServerObjectStatus)) {
    throw new HttpRequestError("Object inventory status filter is invalid.", 400);
  }
  return value as MappingServerObjectStatus;
}

function assertOnlyBodyKeys(body: Record<string, unknown>, allowed: readonly string[]): void {
  const accepted = new Set(allowed);
  for (const key of Object.keys(body)) {
    if (
      ["actorid", "actor_id", "serverinstanceid", "server_instance_id", "projectid",
        "project_id", "objectid", "object_id", "subject", "permissions"].includes(key.toLowerCase())
    ) {
      throw new HttpRequestError(
        "Actor identity and resource scope must come from the authenticated route context.",
        400,
        "HOST_ADMIN_IDENTITY_FIELD_FORBIDDEN"
      );
    }
    if (!accepted.has(key)) {
      throw new HttpRequestError("Request body contains an unsupported field.", 400);
    }
  }
}

function parseResolvedStatus(value: unknown): "active" | "destroyed" | "not_created" {
  if (typeof value !== "string" || !RESOLVED_STATUSES.has(value)) {
    throw new HttpRequestError("resolvedStatus must be active, destroyed, or not_created.", 400);
  }
  return value as "active" | "destroyed" | "not_created";
}

function isSafePrincipal(principal: TrustedRequestPrincipal | undefined): principal is TrustedRequestPrincipal {
  if (
    !principal ||
    typeof principal.subject !== "string" ||
    principal.subject.length === 0 ||
    principal.subject.length > 512 ||
    principal.subject.trim() !== principal.subject
  ) return false;

  // OIDC subjects may contain URI and provider separators; reject controls, not ordinary punctuation.
  return !Array.from(principal.subject).some((character) => {
    const code = character.charCodeAt(0);
    return code < 0x20 || (code >= 0x7f && code <= 0x9f);
  });
}

function statusForDomainError(error: SampAiError): number {
  const code = error.code;
  if (
    code.includes("PERMISSION_DENIED") ||
    code.includes("ADMIN_DENIED") ||
    code.includes("IDENTITY_MISMATCH") ||
    code.includes("SELF_APPROVAL_FORBIDDEN") ||
    code.includes("SELF_DECISION_FORBIDDEN") ||
    code.endsWith("_FORBIDDEN")
  ) return 403;

  if (code.endsWith("_NOT_FOUND")) return 404;

  if (
    code.includes("STATE_CONFLICT") ||
    code.includes("TRANSITION_INVALID") ||
    code.includes("IDEMPOTENCY_CONFLICT") ||
    code.includes("PARENT_CONFLICT") ||
    code.includes("ALREADY_EXISTS")
  ) return 409;

  if ([
    "APPROVAL_REVIEW_SCOPE_INVALID",
    "APPROVAL_QUERY_INVALID",
    "APPROVAL_REJECTION_INVALID",
    "MAPPING_HOST_ADMIN_QUERY_INVALID",
    "HOST_ADMIN_TEXTDRAW_QUERY_INVALID",
    "HOST_ADMIN_TEXTDRAW_SCOPE_MISMATCH",
    "TEXTDRAW_STORAGE_IDENTIFIER_INVALID",
    "TEXTDRAW_STORAGE_CONTENT_INVALID",
    "TEXTDRAW_STORAGE_QUERY_INVALID",
    "MAPPING_OBJECT_INVENTORY_INVALID",
    "MAPPING_OBJECT_INVENTORY_SCOPE_INVALID",
    "MAPPING_OBJECT_INVENTORY_INPUT_INVALID"
  ].includes(code)) return 400;

  if (code === "APPROVAL_IDENTITY_REQUIRED" || code === "TRUSTED_IDENTITY_REQUIRED") return 401;
  return 500;
}

export class HttpMappingHostAdminGateway {
  private server: Server | undefined;
  private readonly maxBodyBytes: number;
  private readonly requestTimeoutMs: number;
  private readonly oidcLogin: HostAdminOidcLoginPort | undefined;
  private readonly oidcCallbackUri: URL | undefined;

  constructor(
    private readonly service: MappingHostAdminHttpService,
    private readonly authenticator: HostAdminAuthenticator,
    options: HttpMappingHostAdminGatewayOptions = {}
  ) {
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.oidcLogin = options.oidcLogin;
    if (this.oidcLogin) {
      let callbackUri: URL;
      try {
        callbackUri = new URL(this.oidcLogin.callbackUri);
      } catch {
        throw new Error("OIDC callback URI must be an absolute URL.");
      }
      if (
        (callbackUri.protocol !== "https:" && !isLoopbackHttp(callbackUri)) ||
        callbackUri.username.length > 0 ||
        callbackUri.password.length > 0 ||
        callbackUri.search.length > 0 ||
        callbackUri.hash.length > 0 ||
        callbackUri.pathname === "/" ||
        callbackUri.pathname === OIDC_START_PATH ||
        callbackUri.pathname === OIDC_SESSION_PATH ||
        callbackUri.pathname === OIDC_LOGOUT_PATH ||
        callbackUri.pathname === OIDC_LOGOUT_ALL_PATH ||
        callbackUri.pathname === "/health" ||
        callbackUri.pathname.startsWith("/v1/host-admin/") ||
        new Set([
          this.oidcLogin.transactionCookieName,
          this.oidcLogin.sessionCookieName,
          this.oidcLogin.csrfCookieName
        ]).size !== 3 ||
        [
          this.oidcLogin.transactionCookieName,
          this.oidcLogin.sessionCookieName,
          this.oidcLogin.csrfCookieName
        ].some((name) => !/^__Host-[A-Za-z0-9_-]{1,100}$/.test(name))
      ) {
        throw new Error("OIDC callback route or transaction cookie configuration is invalid.");
      }
      this.oidcCallbackUri = callbackUri;
    }

    if (
      !Number.isInteger(this.maxBodyBytes) ||
      this.maxBodyBytes < 1 ||
      this.maxBodyBytes > MAX_CONFIGURED_BODY_BYTES ||
      !Number.isInteger(this.requestTimeoutMs) ||
      this.requestTimeoutMs < 1_000 ||
      this.requestTimeoutMs > 120_000
    ) {
      throw new Error("Host admin HTTP gateway limits are outside supported bounds.");
    }
  }

  async listen(
    port = 8788,
    host = "127.0.0.1"
  ): Promise<{ readonly host: string; readonly port: number }> {
    if (this.server) throw new Error("Host admin HTTP gateway is already listening.");

    const server = createServer((request, response) => {
      void this.handleRequest(request, response).catch(() => {
        this.sendJson(response, 500, {
          error: {
            code: "INTERNAL_ERROR",
            message: "The host administration request could not be processed."
          }
        });
      });
    });
    server.requestTimeout = this.requestTimeoutMs;
    server.headersTimeout = Math.min(this.requestTimeoutMs, 10_000);
    server.keepAliveTimeout = 5_000;

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });

    this.server = server;
    const address = server.address();
    if (!address || typeof address === "string") {
      await this.close();
      throw new Error("Host admin HTTP gateway could not determine its bound address.");
    }
    return { host, port: address.port };
  }

  async close(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  private async handleRequest(
    request: IncomingMessage,
    response: ServerResponse
  ): Promise<void> {
    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://localhost");
    } catch {
      this.sendError(response, new HttpRequestError("Request URL is invalid.", 400));
      return;
    }

    if (
      this.oidcLogin &&
      this.oidcCallbackUri &&
      (
        url.pathname === OIDC_START_PATH ||
        url.pathname === OIDC_SESSION_PATH ||
        url.pathname === OIDC_LOGOUT_PATH ||
        url.pathname === OIDC_LOGOUT_ALL_PATH ||
        url.pathname === this.oidcCallbackUri.pathname
      )
    ) {
      await this.handleOidcRequest(request, response, url);
      return;
    }

    const route = parseRoute(url.pathname);
    if (!route) {
      this.sendJson(response, 404, {
        error: { code: "NOT_FOUND", message: "Route not found." }
      });
      return;
    }

    if (route.kind === "health" && request.method === "GET") {
      this.sendJson(response, 200, { ok: true, service: "samp-ai-host-admin" });
      return;
    }

    const allowedMethods = route.kind === "approve" ||
      route.kind === "reject" ||
      route.kind === "reconcile" ? ["POST"] :
      route.kind === "textDrawLayoutRevisions" ? ["GET", "POST"] :
      ["GET"];
    if (!allowedMethods.includes(request.method ?? "")) {
      this.sendJson(response, 405, {
        error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed." }
      });
      return;
    }

    let principal: TrustedRequestPrincipal | undefined;
    try {
      principal = await this.authenticator.authenticate(request, {
        method: request.method ?? "GET",
        path: url.pathname,
        csrfRequired: request.method !== "GET"
      });
    } catch {
      principal = undefined;
    }
    if (!isSafePrincipal(principal)) {
      this.sendJson(response, 401, {
        error: {
          code: "AUTHENTICATION_REQUIRED",
          message: "An authenticated host user is required."
        }
      });
      return;
    }

    try {
      const scope = "scope" in route ? route.scope : undefined;

      if (route.kind === "scopes") {
        assertAllowedQuery(url, ["limit"]);
        const data = await this.service.listAccessibleProjects(
          principal,
          getLimit(url, "limit", 200, 200)
        );
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "conversations" && scope) {
        assertAllowedQuery(url, ["limit", "sessionId"]);
        const sessionId = url.searchParams.get("sessionId");
        const limit = getLimit(url, "limit", sessionId === null ? 50 : 100, 100);
        const data = sessionId === null
          ? await this.service.listConversations(principal, scope, limit)
          : await this.service.getConversation(principal, scope, sessionId, limit);
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "revisions" && scope) {
        assertAllowedQuery(url, ["limit"]);
        const data = await this.service.listMappingRevisions(
          principal,
          scope,
          getLimit(url, "limit", 50, 100)
        );
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "revision" && scope) {
        assertAllowedQuery(url, []);
        const data = await this.service.getMappingRevision(principal, scope, route.revisionId);
        if (!data) {
          this.sendJson(response, 404, {
            error: { code: "MAPPING_REVISION_NOT_FOUND", message: "Mapping revision was not found in this project." }
          });
          return;
        }
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "textDrawLayouts" && scope) {
        assertAllowedQuery(url, ["limit"]);
        const data = await this.service.listTextDrawLayouts(
          principal,
          scope,
          getLimit(url, "limit", 100, 200)
        );
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "textDrawLayout" && scope) {
        assertAllowedQuery(url, []);
        const data = await this.service.getTextDrawLayout(principal, scope, route.layoutId);
        if (!data) {
          this.sendJson(response, 404, {
            error: { code: "TEXTDRAW_LAYOUT_NOT_FOUND", message: "TextDraw layout was not found in this project." }
          });
          return;
        }
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "textDrawLayoutRevisions" && scope) {
        if (request.method === "GET") {
          assertAllowedQuery(url, ["limit"]);
          const data = await this.service.listTextDrawLayoutRevisions(
            principal,
            scope,
            route.layoutId,
            getLimit(url, "limit", 100, 500)
          );
          this.sendJson(response, 200, { ok: true, data });
          return;
        }

        assertAllowedQuery(url, []);
        this.assertJsonContentType(request);
        const body = await this.readJsonBody(request);
        assertOnlyBodyKeys(body, ["sourceRequestId", "parentRevisionId", "layout"]);
        if (
          typeof body.sourceRequestId !== "string" ||
          !OPERATION_ID_PATTERN.test(body.sourceRequestId) ||
          (body.parentRevisionId !== undefined &&
            (typeof body.parentRevisionId !== "string" || !UUID_PATTERN.test(body.parentRevisionId))) ||
          !isRecord(body.layout) ||
          body.layout.layoutId !== route.layoutId ||
          body.layout.projectId !== scope.projectId
        ) {
          throw new HttpRequestError(
            "A valid sourceRequestId and a layout matching the route's layout/project scope are required.",
            400,
            "HOST_ADMIN_TEXTDRAW_INPUT_INVALID"
          );
        }
        const input: HostAdminCreateTextDrawLayoutRevisionInput = {
          sourceRequestId: body.sourceRequestId,
          ...(body.parentRevisionId === undefined ? {} : { parentRevisionId: body.parentRevisionId }),
          layout: body.layout as unknown as TextDrawLayout
        };
        const data = await this.service.createTextDrawLayoutRevision(
          principal,
          scope,
          route.layoutId,
          input
        );
        this.sendJson(response, 201, { ok: true, data });
        return;
      }

      if (route.kind === "textDrawRevision" && scope) {
        assertAllowedQuery(url, []);
        const data = await this.service.getTextDrawLayoutRevision(principal, scope, route.revisionId);
        if (!data) {
          this.sendJson(response, 404, {
            error: { code: "TEXTDRAW_REVISION_NOT_FOUND", message: "TextDraw revision was not found in this project." }
          });
          return;
        }
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "scenes" && scope) {
        assertAllowedQuery(url, ["limit"]);
        const data = await this.service.listMappingScenes(
          principal,
          scope,
          getLimit(url, "limit", 50, 100)
        );
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "scene" && scope) {
        assertAllowedQuery(url, ["limit"]);
        const data = await this.service.getMappingScene(
          principal,
          scope,
          route.draftId,
          getLimit(url, "limit", 100, 200)
        );
        if (!data) {
          this.sendJson(response, 404, {
            error: { code: "MAPPING_SCENE_NOT_FOUND", message: "Mapping scene was not found in this project." }
          });
          return;
        }
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "overview" && scope) {
        assertAllowedQuery(url, ["approvalStatus", "approvalLimit", "objectStatus", "objectLimit"]);
        const approvalStatus = getApprovalStatus(url, "approvalStatus");
        const approvalLimit = getLimit(url, "approvalLimit");
        const objectStatus = getObjectStatus(url, "objectStatus");
        const objectLimit = getLimit(url, "objectLimit", 100, 200);
        const options: MappingHostAdminOverviewOptions = {
          approvals: {
            ...(approvalStatus === undefined ? {} : { status: approvalStatus }),
            limit: approvalLimit
          },
          ...(objectStatus === undefined ? {} : { objectStatus }),
          objectLimit
        };
        const data = await this.service.getProjectOverview(principal, scope, options);
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "approvals" && scope) {
        assertAllowedQuery(url, ["status", "limit"]);
        const status = getApprovalStatus(url, "status");
        const limit = getLimit(url, "limit");
        const data = await this.service.listApprovalRequests(
          principal,
          scope.serverInstanceId,
          scope.projectId,
          { ...(status === undefined ? {} : { status }), limit }
        );
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "decisions" && scope) {
        assertAllowedQuery(url, ["limit"]);
        const data = await this.service.listApprovalDecisions(
          principal,
          scope.serverInstanceId,
          scope.projectId,
          getLimit(url, "limit")
        );
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "approve") {
        assertAllowedQuery(url, []);
        this.assertJsonContentType(request);
        const body = await this.readJsonBody(request);
        assertOnlyBodyKeys(body, []);
        const data = await this.service.approveRequest(principal, route.approvalRequestId);
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "reject") {
        assertAllowedQuery(url, []);
        this.assertJsonContentType(request);
        const body = await this.readJsonBody(request);
        assertOnlyBodyKeys(body, ["reason"]);
        if (typeof body.reason !== "string") {
          throw new HttpRequestError("A rejection reason is required.", 400);
        }
        const data = await this.service.rejectRequest(
          principal,
          route.approvalRequestId,
          body.reason
        );
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "objects" && scope) {
        assertAllowedQuery(url, ["status", "limit"]);
        const data = await this.service.listObjects(
          principal,
          scope,
          getObjectStatus(url, "status"),
          getLimit(url, "limit", 100, 200)
        );
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "object" && scope) {
        assertAllowedQuery(url, []);
        const data = await this.service.getObject(principal, scope, route.objectId);
        if (!data) {
          this.sendJson(response, 404, {
            error: { code: "MAPPING_OBJECT_INVENTORY_NOT_FOUND", message: "Mapping object was not found." }
          });
          return;
        }
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "events" && scope) {
        assertAllowedQuery(url, ["limit"]);
        const data = await this.service.listObjectEvents(
          principal,
          scope,
          route.objectId,
          getLimit(url, "limit", 100, 200)
        );
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      if (route.kind === "reconcile" && scope) {
        assertAllowedQuery(url, []);
        this.assertJsonContentType(request);
        const body = await this.readJsonBody(request);
        assertOnlyBodyKeys(body, ["operationId", "reason", "resolvedStatus", "runtimeObjectId"]);
        const resolvedStatus = parseResolvedStatus(body.resolvedStatus);
        if (
          typeof body.operationId !== "string" ||
          !OPERATION_ID_PATTERN.test(body.operationId) ||
          typeof body.reason !== "string" ||
          body.reason.trim().length === 0 ||
          body.reason.length > 2048
        ) {
          throw new HttpRequestError("Reconciliation requires a valid operationId and reason.", 400);
        }

        let runtimeObjectId: number | undefined;
        if (resolvedStatus === "active") {
          if (
            typeof body.runtimeObjectId !== "number" ||
            !Number.isInteger(body.runtimeObjectId) ||
            body.runtimeObjectId < 0 ||
            body.runtimeObjectId > 2_147_483_647
          ) {
            throw new HttpRequestError("Reconciliation to active requires a valid runtimeObjectId.", 400);
          }
          runtimeObjectId = body.runtimeObjectId;
        } else if (body.runtimeObjectId !== undefined) {
          throw new HttpRequestError("runtimeObjectId is only valid when resolvedStatus is active.", 400);
        }

        const input: Omit<ReconcileMappingServerObjectInput, "actorId"> = {
          ...scope,
          objectId: route.objectId,
          operationId: body.operationId,
          reason: body.reason,
          resolvedStatus,
          ...(runtimeObjectId === undefined ? {} : { runtimeObjectId })
        };
        const data = await this.service.reconcileUnknownObject(principal, input);
        this.sendJson(response, 200, { ok: true, data });
        return;
      }

      this.sendJson(response, 404, {
        error: { code: "NOT_FOUND", message: "Route not found." }
      });
    } catch (error) {
      this.sendError(response, error);
    }
  }

  private async handleOidcRequest(
    request: IncomingMessage,
    response: ServerResponse,
    requestUrl: URL
  ): Promise<void> {
    const login = this.oidcLogin;
    const callbackUri = this.oidcCallbackUri;
    if (!login || !callbackUri) return;

    if (requestUrl.pathname === OIDC_SESSION_PATH) {
      await this.handleOidcSession(request, response, requestUrl);
      return;
    }

    if (
      requestUrl.pathname === OIDC_LOGOUT_PATH ||
      requestUrl.pathname === OIDC_LOGOUT_ALL_PATH
    ) {
      await this.handleOidcLogout(
        request,
        response,
        requestUrl,
        login,
        requestUrl.pathname === OIDC_LOGOUT_ALL_PATH
      );
      return;
    }

    if (request.method !== "GET") {
      this.sendJson(response, 405, {
        error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed." }
      });
      return;
    }

    if (requestUrl.pathname === OIDC_START_PATH) {
      try {
        assertAllowedQuery(requestUrl, []);
        const started = await login.startLogin();
        const authorizationUrl = safeAuthorizationUrl(started.authorizationUrl);
        assertTransactionSetCookie(started.transactionCookie, login.transactionCookieName);
        this.sendRedirect(response, authorizationUrl, [started.transactionCookie]);
      } catch (error) {
        if (error instanceof HttpRequestError) {
          this.sendError(response, error);
        } else {
          this.sendJson(response, 503, {
            error: {
              code: "OIDC_LOGIN_UNAVAILABLE",
              message: "Host-admin sign-in is temporarily unavailable."
            }
          });
        }
      }
      return;
    }

    try {
      assertAllowedQuery(requestUrl, [
        "code",
        "state",
        "iss",
        "error",
        "error_description",
        "error_uri"
      ]);
      if (!requestUrl.searchParams.has("state")) {
        throw new HttpRequestError("OIDC callback state is required.", 400);
      }

      // Build the callback from trusted configuration; never use the request Host header.
      const callbackUrl = new URL(callbackUri.href);
      callbackUrl.search = requestUrl.search;
      const transactionCookie = readSingleCookieValue(
        request.headers.cookie,
        login.transactionCookieName
      );
      const completed = await login.completeLogin(callbackUrl, transactionCookie);
      const setCookieHeaders = assertCompletedSetCookies(
        completed.setCookieHeaders,
        login.transactionCookieName
      );
      const location = safePostLoginLocation(completed.redirectPath, callbackUri.origin);
      this.sendRedirect(response, location, setCookieHeaders);
    } catch {
      this.sendJson(
        response,
        401,
        {
          error: {
            code: "OIDC_LOGIN_FAILED",
            message: "Sign-in could not be completed. Start a new sign-in attempt."
          }
        },
        [clearedOidcTransactionCookie(login.transactionCookieName)]
      );
    }
  }

  private async handleOidcSession(
    request: IncomingMessage,
    response: ServerResponse,
    requestUrl: URL
  ): Promise<void> {
    if (request.method !== "GET") {
      this.sendJson(response, 405, {
        error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed." }
      });
      return;
    }

    try {
      assertAllowedQuery(requestUrl, []);
      // Return only the authenticated subject; never expose session or CSRF secrets.
      const principal = await this.authenticator.authenticate(request, {
        method: "GET",
        path: OIDC_SESSION_PATH,
        csrfRequired: false
      });
      if (!isSafePrincipal(principal)) {
        this.sendJson(response, 401, {
          error: {
            code: "AUTHENTICATION_REQUIRED",
            message: "An authenticated host user is required."
          }
        });
        return;
      }
      this.sendJson(response, 200, {
        ok: true,
        data: { subject: principal.subject }
      });
    } catch (error) {
      this.sendError(response, error);
    }
  }

  private async handleOidcLogout(
    request: IncomingMessage,
    response: ServerResponse,
    requestUrl: URL,
    login: HostAdminOidcLoginPort,
    allSessions = false
  ): Promise<void> {
    if (request.method !== "POST") {
      this.sendJson(response, 405, {
        error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed." }
      });
      return;
    }

    try {
      assertAllowedQuery(requestUrl, []);

      // Require the host session, exact Origin, and CSRF double-submit before logout.
      let principal: TrustedRequestPrincipal | undefined;
      try {
        principal = await this.authenticator.authenticate(request, {
          method: "POST",
          path: allSessions ? OIDC_LOGOUT_ALL_PATH : OIDC_LOGOUT_PATH,
          csrfRequired: true
        });
      } catch {
        principal = undefined;
      }
      if (!isSafePrincipal(principal)) {
        this.sendJson(response, 401, {
          error: {
            code: "AUTHENTICATION_REQUIRED",
            message: "An authenticated host user is required to sign out."
          }
        });
        return;
      }

      const contentLength = request.headers["content-length"];
      if (
        (contentLength !== undefined && contentLength !== "0") ||
        request.headers["transfer-encoding"] !== undefined
      ) {
        throw new HttpRequestError("Logout does not accept a request body.", 400);
      }

      const result = allSessions
        ? await login.logoutAll(principal.subject)
        : await login.logout(
            readSingleCookieValue(request.headers.cookie, login.sessionCookieName),
            principal.subject
          );
      const setCookies = assertLogoutSetCookies(
        result.setCookieHeaders,
        login.sessionCookieName,
        login.csrfCookieName
      );
      this.sendNoContent(response, 204, setCookies);
    } catch (error) {
      if (error instanceof HttpRequestError) {
        this.sendError(response, error);
      } else {
        this.sendJson(response, 503, {
          error: {
            code: "LOGOUT_UNAVAILABLE",
            message: "Sign-out could not be completed. Please retry."
          }
        });
      }
    }
  }

  private sendNoContent(
    response: ServerResponse,
    statusCode: number,
    setCookieHeaders: readonly string[]
  ): void {
    if (response.headersSent || response.destroyed) return;
    response.writeHead(statusCode, {
      "Set-Cookie": [...setCookieHeaders],
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'"
    });
    response.end();
  }

  private sendRedirect(
    response: ServerResponse,
    location: string,
    setCookieHeaders: readonly string[]
  ): void {
    if (response.headersSent || response.destroyed) return;
    response.writeHead(302, {
      Location: location,
      "Set-Cookie": [...setCookieHeaders],
      "Content-Length": "0",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'"
    });
    response.end();
  }

  private assertJsonContentType(request: IncomingMessage): void {
    const contentType = request.headers["content-type"] ?? "";
    if (
      typeof contentType !== "string" ||
      !/^application\/json(?:\s*;|$)/i.test(contentType)
    ) {
      throw new HttpRequestError("Content-Type must be application/json.", 415, "UNSUPPORTED_MEDIA_TYPE");
    }
    const contentEncoding = request.headers["content-encoding"];
    if (contentEncoding && contentEncoding !== "identity") {
      throw new HttpRequestError("Compressed request bodies are not supported.", 415, "UNSUPPORTED_MEDIA_TYPE");
    }
  }

  private async readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
    const declaredLength = request.headers["content-length"];
    if (declaredLength !== undefined) {
      if (typeof declaredLength !== "string" || !/^[0-9]+$/.test(declaredLength)) {
        throw new HttpRequestError("Content-Length is invalid.", 400);
      }
      if (Number(declaredLength) > this.maxBodyBytes) {
        throw new HttpRequestError("Request body is too large.", 413, "BODY_TOO_LARGE");
      }
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buffer.byteLength;
      if (totalBytes > this.maxBodyBytes) {
        throw new HttpRequestError("Request body is too large.", 413, "BODY_TOO_LARGE");
      }
      chunks.push(buffer);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    } catch {
      throw new HttpRequestError("Request body must contain valid JSON.", 400);
    }
    if (!isRecord(parsed)) {
      throw new HttpRequestError("Request body must be a JSON object.", 400);
    }
    return parsed;
  }

  private sendError(response: ServerResponse, error: unknown): void {
    if (error instanceof HttpRequestError) {
      this.sendJson(response, error.statusCode, {
        error: { code: error.code, message: error.message }
      });
      return;
    }
    if (error instanceof SampAiError) {
      const statusCode = statusForDomainError(error);
      this.sendJson(response, statusCode, {
        error: {
          code: statusCode === 500 ? "INTERNAL_ERROR" : error.code,
          message: statusCode === 500
            ? "The host administration request could not be processed."
            : error.message
        }
      });
      return;
    }
    this.sendJson(response, 500, {
      error: {
        code: "INTERNAL_ERROR",
        message: "The host administration request could not be processed."
      }
    });
  }

  private sendJson(
    response: ServerResponse,
    statusCode: number,
    body: Record<string, unknown>,
    setCookieHeaders: readonly string[] = []
  ): void {
    if (response.headersSent || response.destroyed) return;
    const serialized = JSON.stringify(body);
    response.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(serialized),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      ...(setCookieHeaders.length === 0 ? {} : { "Set-Cookie": [...setCookieHeaders] })
    });
    response.end(serialized);
  }
}
