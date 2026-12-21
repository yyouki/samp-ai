import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { test } from "node:test";
import {
  PostgresHostAdminSessionAuthenticator,
  buildClearedHostAdminSessionCookie,
  buildHostAdminSessionCookie,
  type ActiveHostAdminSession,
  type HostAdminSessionResolver,
  type PostgresHostAdminSessionAuthenticatorOptions
} from "../src/security/postgres-host-admin-sessions.js";

const SESSION_TOKEN = "A".repeat(43);
const CSRF_TOKEN = "B".repeat(43);
const SUBJECT = "https://issuer.example/tenant|reviewer:42";
const ORIGIN = "https://admin.example";
const COOKIE = "__Host-samp-ai-session";
const CSRF_HEADER = "x-samp-ai-csrf";

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function request(headers: Record<string, string> = {}): IncomingMessage {
  return { headers } as IncomingMessage;
}

function context(csrfRequired: boolean) {
  return {
    method: csrfRequired ? "POST" : "GET",
    path: "/v1/host-admin/servers/server/projects/project/approvals",
    csrfRequired
  };
}

function createAuthenticator(
  options: Partial<PostgresHostAdminSessionAuthenticatorOptions> = {},
  resolverOverride?: HostAdminSessionResolver
) {
  const activeSession: ActiveHostAdminSession = {
    sessionId: "a47d9c3a-8c2f-4d99-8f1a-54c6bb006e29",
    subject: SUBJECT,
    csrfDigest: hash(CSRF_TOKEN),
    expiresAt: "2026-12-21T10:00:00.000Z"
  };
  const calls: Array<{ token: string; idleTimeoutMs: number | undefined }> = [];
  const resolver: HostAdminSessionResolver = resolverOverride ?? {
    async resolveSession(token, idleTimeoutMs) {
      calls.push({ token, idleTimeoutMs });
      return token === SESSION_TOKEN ? activeSession : undefined;
    }
  };
  const authenticator = new PostgresHostAdminSessionAuthenticator(resolver, {
    allowedOrigins: [ORIGIN],
    ...options
  });
  return { authenticator, calls, activeSession };
}

test("read requests authenticate from the HttpOnly session cookie without requiring CSRF headers", async () => {
  const harness = createAuthenticator();
  const principal = await harness.authenticator.authenticate(
    request({ cookie: COOKIE + "=" + SESSION_TOKEN }),
    context(false)
  );

  assert.deepEqual(principal, { subject: SUBJECT });
  assert.deepEqual(harness.calls, [{ token: SESSION_TOKEN, idleTimeoutMs: 30 * 60 * 1000 }]);
});

test("mutations require an allowed exact Origin and a valid CSRF header", async () => {
  const harness = createAuthenticator();
  const valid = request({
    cookie: COOKIE + "=" + SESSION_TOKEN,
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
    [CSRF_HEADER]: CSRF_TOKEN
  });

  assert.deepEqual(
    await harness.authenticator.authenticate(valid, context(true)),
    { subject: SUBJECT }
  );

  const missingCsrf = request({
    cookie: COOKIE + "=" + SESSION_TOKEN,
    origin: ORIGIN,
    "sec-fetch-site": "same-origin"
  });
  assert.equal(await harness.authenticator.authenticate(missingCsrf, context(true)), undefined);

  const wrongCsrf = request({
    cookie: COOKIE + "=" + SESSION_TOKEN,
    origin: ORIGIN,
    [CSRF_HEADER]: "C".repeat(43)
  });
  assert.equal(await harness.authenticator.authenticate(wrongCsrf, context(true)), undefined);

  const wrongOrigin = request({
    cookie: COOKIE + "=" + SESSION_TOKEN,
    origin: "https://evil.example",
    [CSRF_HEADER]: CSRF_TOKEN
  });
  assert.equal(await harness.authenticator.authenticate(wrongOrigin, context(true)), undefined);

  const crossSite = request({
    cookie: COOKIE + "=" + SESSION_TOKEN,
    origin: ORIGIN,
    "sec-fetch-site": "cross-site",
    [CSRF_HEADER]: CSRF_TOKEN
  });
  assert.equal(await harness.authenticator.authenticate(crossSite, context(true)), undefined);
});

test("adapter bearer credentials are not accepted as host reviewer sessions", async () => {
  const harness = createAuthenticator();
  const principal = await harness.authenticator.authenticate(
    request({ authorization: "Bearer " + SESSION_TOKEN }),
    context(false)
  );

  assert.equal(principal, undefined);
  assert.equal(harness.calls.length, 0);
});

test("duplicate, malformed, missing, and oversized session cookies fail closed", async () => {
  const harness = createAuthenticator();
  const cases = [
    COOKIE + "=" + SESSION_TOKEN + "; " + COOKIE + "=" + SESSION_TOKEN,
    COOKIE + "=short",
    "other-cookie=value",
    COOKIE + "=" + SESSION_TOKEN + "; padding=" + "x".repeat(8200)
  ];

  for (const cookie of cases) {
    const principal = await harness.authenticator.authenticate(
      request({ cookie }),
      context(false)
    );
    assert.equal(principal, undefined);
  }
  assert.equal(harness.calls.length, 0);
});

test("host authenticator enforces configured idle timeout and accepts external identity subjects", async () => {
  const harness = createAuthenticator({ idleTimeoutMs: 15 * 60 * 1000 });
  const principal = await harness.authenticator.authenticate(
    request({ cookie: COOKIE + "=" + SESSION_TOKEN }),
    context(false)
  );
  assert.deepEqual(principal, { subject: SUBJECT });
  assert.equal(harness.calls[0]?.idleTimeoutMs, 15 * 60 * 1000);
});

test("invalid Origin configuration and insecure non-loopback origins are rejected", () => {
  assert.throws(
    () => new PostgresHostAdminSessionAuthenticator(
      {} as HostAdminSessionResolver,
      { allowedOrigins: [] }
    ),
    { code: "HOST_ADMIN_AUTH_ORIGIN_INVALID" }
  );
  assert.throws(
    () => new PostgresHostAdminSessionAuthenticator(
      {} as HostAdminSessionResolver,
      { allowedOrigins: ["http://admin.example"] }
    ),
    { code: "HOST_ADMIN_AUTH_ORIGIN_INVALID" }
  );
  assert.throws(
    () => new PostgresHostAdminSessionAuthenticator(
      {} as HostAdminSessionResolver,
      { allowedOrigins: [ORIGIN], cookieName: "samp-ai-session" }
    ),
    { code: "HOST_ADMIN_AUTH_COOKIE_INVALID" }
  );
  assert.doesNotThrow(
    () => new PostgresHostAdminSessionAuthenticator(
      {} as HostAdminSessionResolver,
      { allowedOrigins: ["http://127.0.0.1:8788"] }
    )
  );
});

test("session cookie helpers enforce the __Host-, Secure, HttpOnly, and SameSite protections", () => {
  const cookie = buildHostAdminSessionCookie(SESSION_TOKEN, 3600);
  assert.equal(
    cookie,
    COOKIE + "=" + SESSION_TOKEN + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=3600"
  );
  assert.equal(
    buildClearedHostAdminSessionCookie(),
    COOKIE + "=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0"
  );

  assert.throws(
    () => buildHostAdminSessionCookie("not-a-token", 3600),
    { code: "HOST_ADMIN_SESSION_TOKEN_INVALID" }
  );
  assert.throws(
    () => buildHostAdminSessionCookie(SESSION_TOKEN, 90_000),
    { code: "HOST_ADMIN_AUTH_COOKIE_INVALID" }
  );
});
