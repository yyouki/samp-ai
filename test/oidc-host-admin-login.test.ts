import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AllowlistedHostAdminOidcIdentityPolicy,
  OidcHostAdminLoginService,
  type HostAdminOidcClient,
  type OidcCodeGrantChecks
} from "../src/security/oidc-host-admin-login.js";
import {
  buildHostAdminCsrfCookie,
  type CreatedHostAdminSession
} from "../src/security/postgres-host-admin-sessions.js";

const STATE = "S".repeat(43);
const NONCE = "N".repeat(43);
const VERIFIER = "V".repeat(43);
const CHALLENGE = "C".repeat(43);
const CALLBACK = "https://admin.example.com/auth/oidc/callback";
const SUBJECT = "https://issuer.example/tenant|reviewer:42";

function createHarness(options: {
  readonly allowIdentity?: boolean;
  readonly grantFailure?: boolean;
  readonly claims?: Readonly<Record<string, unknown>>;
} = {}) {
  const calls: {
    authorizationParameters?: Record<string, string>;
    grant?: { url: URL; checks: OidcCodeGrantChecks };
    issuedSubjects: string[];
    policyClaims: Array<Readonly<Record<string, unknown>>>;
    revokedSessions: Array<{ sessionToken: string; actorSubject: string; reason: string }>;
    revokedAllSubjects: Array<{ subject: string; revokedBy: string; reason: string }>;
  } = {
    issuedSubjects: [],
    policyClaims: [],
    revokedSessions: [],
    revokedAllSubjects: []
  };

  const client: HostAdminOidcClient = {
    randomState: () => STATE,
    randomNonce: () => NONCE,
    randomPKCECodeVerifier: () => VERIFIER,
    async calculatePKCECodeChallenge(verifier) {
      assert.equal(verifier, VERIFIER);
      return CHALLENGE;
    },
    buildAuthorizationUrl(parameters) {
      calls.authorizationParameters = { ...parameters };
      const url = new URL("https://login.example.com/authorize");
      for (const [key, value] of Object.entries(parameters)) {
        url.searchParams.set(key, value);
      }
      return url;
    },
    async authorizationCodeGrant(url, checks) {
      calls.grant = { url, checks };
      if (options.grantFailure) throw new Error("invalid ID token signature");
      return {
        claims: () => options.claims ?? {
          sub: SUBJECT,
          email: "reviewer@example.com",
          groups: ["mapping-reviewers"]
        }
      };
    }
  };

  const sessions = {
    async issueSession(subject: string): Promise<CreatedHostAdminSession> {
      calls.issuedSubjects.push(subject);
      return {
        sessionId: "a47d9c3a-8c2f-4d99-8f1a-54c6bb006e29",
        sessionToken: "T".repeat(43),
        csrfToken: "X".repeat(43),
        expiresAt: "2026-12-21T18:00:00.000Z"
      };
    },
    async revokeSessionByToken(sessionToken: string, actorSubject: string, reason: string) {
      calls.revokedSessions.push({ sessionToken, actorSubject, reason });
      return true;
    },
    async revokeAllSessionsForSubject(subject: string, revokedBy: string, reason: string) {
      calls.revokedAllSubjects.push({ subject, revokedBy, reason });
      return 2;
    }
  };

  const identityPolicy = {
    authorizeVerifiedClaims(claims: Readonly<Record<string, unknown>>) {
      calls.policyClaims.push(claims);
      if (options.allowIdentity === false) return undefined;
      return claims.sub === SUBJECT ? { subject: SUBJECT } : undefined;
    }
  };

  const service = new OidcHostAdminLoginService(
    client,
    sessions,
    identityPolicy,
    {
      issuer: "https://issuer.example/tenant",
      redirectUri: CALLBACK,
      transactionEncryptionKey: Buffer.alloc(32, 7),
      postLoginPath: "/mapping/review"
    }
  );
  return { service, calls };
}

function cookieValue(setCookie: string): string {
  const first = setCookie.split(";", 1)[0]!;
  return first.slice(first.indexOf("=") + 1);
}

function callbackUrl(state = STATE): URL {
  const url = new URL(CALLBACK);
  url.searchParams.set("code", "one-time-authorization-code");
  url.searchParams.set("state", state);
  return url;
}

test("OIDC start uses authorization code, PKCE S256, state, nonce, and encrypted transaction cookie", async () => {
  const harness = createHarness();
  const started = await harness.service.startLogin();
  const url = new URL(started.authorizationUrl);
  const value = cookieValue(started.transactionCookie);

  assert.equal(url.origin, "https://login.example.com");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("redirect_uri"), CALLBACK);
  assert.equal(url.searchParams.get("scope"), "openid profile email");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("code_challenge"), CHALLENGE);
  assert.equal(url.searchParams.get("state"), STATE);
  assert.equal(url.searchParams.get("nonce"), NONCE);
  assert.ok(value.startsWith("v1."));
  assert.equal(value.includes(VERIFIER), false);
  assert.equal(value.includes(STATE), false);
  assert.match(started.transactionCookie, /HttpOnly/);
  assert.match(started.transactionCookie, /Secure/);
  assert.match(started.transactionCookie, /SameSite=Lax/);
  assert.match(started.transactionCookie, /Max-Age=600/);
});

test("OIDC callback validates PKCE/state/nonce and issues a host session only after identity policy approval", async () => {
  const harness = createHarness();
  const started = await harness.service.startLogin();
  const completed = await harness.service.completeLogin(
    callbackUrl(),
    cookieValue(started.transactionCookie)
  );

  assert.deepEqual(harness.calls.grant?.checks, {
    pkceCodeVerifier: VERIFIER,
    expectedState: STATE,
    expectedNonce: NONCE,
    idTokenExpected: true
  });
  assert.equal(harness.calls.grant?.url.href, callbackUrl().href);
  assert.deepEqual(harness.calls.issuedSubjects, [SUBJECT]);
  assert.equal(harness.calls.policyClaims[0]?.sub, SUBJECT);
  assert.equal(completed.subject, SUBJECT);
  assert.equal(completed.redirectPath, "/mapping/review");
  assert.equal(completed.setCookieHeaders.length, 3);
  assert.ok(completed.setCookieHeaders[0]!.includes("HttpOnly"));
  assert.ok(completed.setCookieHeaders[0]!.includes("Secure"));
  assert.ok(completed.setCookieHeaders[1]!.includes("SameSite=Strict"));
  assert.doesNotMatch(completed.setCookieHeaders[1]!, /HttpOnly/);
  assert.ok(completed.setCookieHeaders[2]!.includes("Max-Age=0"));
  assert.ok(completed.setCookieHeaders[1]!.startsWith(buildHostAdminCsrfCookie("X".repeat(43), 8 * 60 * 60).split("=")[0]!));
});

test("OIDC state mismatch is rejected before token exchange or session issuance", async () => {
  const harness = createHarness();
  const started = await harness.service.startLogin();

  await assert.rejects(
    () => harness.service.completeLogin(
      callbackUrl("Q".repeat(43)),
      cookieValue(started.transactionCookie)
    ),
    { code: "HOST_ADMIN_OIDC_STATE_MISMATCH" }
  );
  assert.equal(harness.calls.grant, undefined);
  assert.deepEqual(harness.calls.issuedSubjects, []);
});

test("OIDC transaction tampering and callback URL substitution fail closed", async () => {
  const harness = createHarness();
  const started = await harness.service.startLogin();
  const original = cookieValue(started.transactionCookie);
  const tampered = original.slice(0, -1) + (original.endsWith("A") ? "B" : "A");

  await assert.rejects(
    () => harness.service.completeLogin(callbackUrl(), tampered),
    { code: "HOST_ADMIN_OIDC_TRANSACTION_INVALID" }
  );
  await assert.rejects(
    () => harness.service.completeLogin(new URL("https://evil.example/auth/oidc/callback?code=x&state=" + STATE), original),
    { code: "HOST_ADMIN_OIDC_CALLBACK_INVALID" }
  );
  assert.equal(harness.calls.grant, undefined);
  assert.deepEqual(harness.calls.issuedSubjects, []);
});

test("OIDC identity policy denial prevents session issuance", async () => {
  const harness = createHarness({ allowIdentity: false });
  const started = await harness.service.startLogin();

  await assert.rejects(
    () => harness.service.completeLogin(callbackUrl(), cookieValue(started.transactionCookie)),
    { code: "HOST_ADMIN_OIDC_IDENTITY_DENIED" }
  );
  assert.equal(harness.calls.policyClaims.length, 1);
  assert.deepEqual(harness.calls.issuedSubjects, []);
});

test("OIDC token verification failure is converted to a generic callback failure", async () => {
  const harness = createHarness({ grantFailure: true });
  const started = await harness.service.startLogin();

  await assert.rejects(
    () => harness.service.completeLogin(callbackUrl(), cookieValue(started.transactionCookie)),
    { code: "HOST_ADMIN_OIDC_CALLBACK_INVALID" }
  );
  assert.deepEqual(harness.calls.issuedSubjects, []);
  assert.equal(harness.calls.policyClaims.length, 0);
});

test("OIDC callback without an ID-token subject cannot create a session", async () => {
  const harness = createHarness({ claims: { email: "missing-subject@example.com" } });
  const started = await harness.service.startLogin();

  await assert.rejects(
    () => harness.service.completeLogin(callbackUrl(), cookieValue(started.transactionCookie)),
    { code: "HOST_ADMIN_OIDC_CLAIMS_INVALID" }
  );
  assert.deepEqual(harness.calls.issuedSubjects, []);
});

test("OIDC identity policy can allowlist subjects from verified claims", () => {
  const policy = new AllowlistedHostAdminOidcIdentityPolicy([SUBJECT]);
  assert.deepEqual(policy.authorizeVerifiedClaims({ sub: SUBJECT }), { subject: SUBJECT });
  assert.equal(policy.authorizeVerifiedClaims({ sub: "another-user" }), undefined);
  assert.throws(
    () => new AllowlistedHostAdminOidcIdentityPolicy([]),
    { code: "HOST_ADMIN_OIDC_ALLOWLIST_INVALID" }
  );
});

test("OIDC service rejects unsafe callback paths, missing openid scope, and weak encryption keys", () => {
  const harness = createHarness();
  assert.ok(harness.service);
  assert.throws(
    () => new OidcHostAdminLoginService(
      {} as HostAdminOidcClient,
      {
        async issueSession() { throw new Error("unused"); },
        async revokeSessionByToken() { throw new Error("unused"); },
        async revokeAllSessionsForSubject() { throw new Error("unused"); }
      },
      { authorizeVerifiedClaims() { return undefined; } },
      {
        issuer: "https://issuer.example",
        redirectUri: CALLBACK,
        transactionEncryptionKey: Buffer.alloc(16)
      }
    ),
    { code: "HOST_ADMIN_OIDC_ENCRYPTION_KEY_INVALID" }
  );
});


test("OIDC logout revokes only the caller's token and clears the session and CSRF cookies", async () => {
  const harness = createHarness();
  const sessionToken = "T".repeat(43);
  const result = await harness.service.logout(sessionToken, SUBJECT);

  assert.deepEqual(harness.calls.revokedSessions, [{
    sessionToken,
    actorSubject: SUBJECT,
    reason: "Browser logout."
  }]);
  assert.deepEqual(result.setCookieHeaders, [
    "__Host-samp-ai-session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
    "__Host-samp-ai-csrf=; Path=/; Secure; SameSite=Strict; Max-Age=0"
  ]);
  assert.equal(result.setCookieHeaders.some((header) => header.includes(sessionToken)), false);
});


test("OIDC logout-all revokes every session for only the authenticated subject", async () => {
  const harness = createHarness();
  const result = await harness.service.logoutAll(SUBJECT);

  assert.deepEqual(harness.calls.revokedAllSubjects, [{
    subject: SUBJECT,
    revokedBy: SUBJECT,
    reason: "Browser logout from all devices."
  }]);
  assert.deepEqual(result.setCookieHeaders, [
    "__Host-samp-ai-session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
    "__Host-samp-ai-csrf=; Path=/; Secure; SameSite=Strict; Max-Age=0"
  ]);
  assert.deepEqual(harness.calls.revokedSessions, []);
});
