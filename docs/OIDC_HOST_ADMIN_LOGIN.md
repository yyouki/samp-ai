# OIDC Host-Admin Login

> **Language:** [English](OIDC_HOST_ADMIN_LOGIN.md) | [Bahasa Indonesia](id/OIDC_HOST_ADMIN_LOGIN.md) · [Documentation index](INDEX.md)

## Purpose

`OidcHostAdminLoginService` implements the host-side OpenID Connect Authorization Code flow with PKCE. It uses the maintained `openid-client` relying-party library for provider discovery and ID-token validation. The host still chooses the identity provider and decides which verified accounts may administer the server.

This is not a password login system and it does not grant reviewer access to every account that can sign in at the identity provider.

## Security flow

1. The host discovers a fixed HTTPS issuer and configures a confidential OIDC client.
2. `startLogin()` creates independent state, nonce, and PKCE verifier values and returns an authorization URL.
3. State, nonce, and the PKCE verifier are encrypted with AES-256-GCM into a short-lived `__Host-` transaction cookie. The cookie is Secure, HttpOnly, SameSite=Lax, and expires after ten minutes by default.
4. The identity provider returns the browser to the exact registered callback URI.
5. `completeLogin()` verifies the callback origin/path and state, then delegates code exchange, PKCE, ID-token signature/issuer/audience/expiry validation, and nonce validation to `openid-client`.
6. Only after the injected `HostAdminOidcIdentityPolicy` authorizes the verified claims does the service create a PostgreSQL host-admin session.
7. The result contains Set-Cookie values for the HttpOnly session, browser-readable CSRF token, and cleared OIDC transaction cookie. The host redirects to the configured same-origin post-login path.

The transaction cookie contains encrypted, short-lived protocol material; it is not stored as plaintext in PostgreSQL. Keep the AES-256-GCM key in a secret manager and share it across host instances that handle the same callback.

## Wiring

~~~ts
import {
  AllowlistedHostAdminOidcIdentityPolicy,
  OidcHostAdminLoginService,
  PostgresHostAdminSessionStore
} from "samp-ai";

const sessions = new PostgresHostAdminSessionStore(pool);
const identityPolicy = new AllowlistedHostAdminOidcIdentityPolicy(
  process.env.HOST_ADMIN_ALLOWED_SUBJECTS!.split(",")
);

const login = await OidcHostAdminLoginService.discover(
  {
    issuer: "https://identity.example.com",
    clientId: process.env.OIDC_CLIENT_ID!,
    clientSecret: process.env.OIDC_CLIENT_SECRET!,
    redirectUri: "https://admin.example.com/auth/oidc/callback",
    transactionEncryptionKey: Buffer.from(
      process.env.OIDC_TRANSACTION_KEY_BASE64!,
      "base64"
    ),
    postLoginPath: "/mapping/review"
  },
  sessions,
  identityPolicy
);

// GET /auth/oidc/start:
const started = await login.startLogin();
// Redirect the browser to started.authorizationUrl and set started.transactionCookie.

// GET /auth/oidc/callback:
const completed = await login.completeLogin(
  new URL(request.url!, "https://admin.example.com"),
  oidcTransactionCookieValue
);
// Apply each completed.setCookieHeaders item as a separate Set-Cookie header,
// then redirect to completed.redirectPath.
~~~

Use a 32-byte random transaction-encryption key from a secret manager. The sample environment lookups are illustrative; do not commit real credentials or keys.

## HTTP gateway integration

Pass the configured login service to the existing host-admin gateway; a second HTTP server is not required:

~~~ts
const gateway = new HttpMappingHostAdminGateway(
  hostAdmin,
  hostAdminSessionAuthenticator,
  { oidcLogin: login }
);
await gateway.listen(8788);
~~~

This mounts `GET /auth/oidc/start`, the callback path from the service's exact `redirectUri`, `GET /auth/session`, and the `POST /auth/logout` and `POST /auth/logout-all` endpoints. The gateway sets the transaction cookie on the start redirect, validates the callback against the configured callback origin/path (not the request's `Host` header), applies each session/CSRF/transaction-clearing cookie separately, and redirects to the configured same-origin `postLoginPath`. It rejects repeated callback parameters and duplicate transaction cookies. Do not add a user-controlled `returnTo` query parameter.

`GET /auth/session` provides a minimal browser bootstrap response containing only the authenticated subject. The session authenticator remains responsible for validating the issued session on subsequent mapping API requests and enforcing Origin/CSRF checks for mutations. Local logout requires that same session cookie, an allowed Origin, and the CSRF header; the store revokes by SHA-256 token digest and writes the revocation audit event atomically before both browser cookies are cleared. This ends the samp-ai browser session, not the user's separate identity-provider SSO session. `POST /auth/logout-all` is the self-service sign-out-everywhere action: it revokes all active PostgreSQL sessions for the authenticated subject and uses that same subject for audit attribution.

## Identity authorization

The default helper `AllowlistedHostAdminOidcIdentityPolicy` admits only exact OIDC `sub` values supplied by the host. For organizations using group/role claims, implement `HostAdminOidcIdentityPolicy` and inspect only claims returned by the successfully validated ID token. Map the approved identity to a stable local subject. Do not trust email addresses alone as durable identities.

The policy is mandatory. If it denies an account, no host-admin session is issued. Application permissions such as `mapping.approve` and `mapping.objects.manage` are still checked by the existing authorization services after login.

## Cookies and deployment

- OIDC transaction cookie: `HttpOnly; Secure; SameSite=Lax; Path=/` so it is sent on the top-level GET callback from the identity provider.
- Session cookie: `HttpOnly; Secure; SameSite=Strict; Path=/`.
- CSRF cookie: browser-readable, but Secure and SameSite=Strict; the browser copies it into `x-samp-ai-csrf`. Never use it as the session credential.
- Use exact HTTPS issuer, callback, and post-login configuration in production. Loopback HTTP is accepted only for local development.
- Register the exact callback URI at the provider, protect client secrets and transaction-encryption keys, and rate-limit login start/callback at the host proxy.
- The host must apply the returned Set-Cookie headers and perform the final redirect. This service does not start an HTTP listener or serve a login page.

## Limits

The existing `HttpMappingHostAdminGateway` can mount login start, callback, and local session logout routes when `oidcLogin` is supplied. It does not implement a reviewer dashboard, account provisioning, group synchronization, provider-side MFA policy, provider-specific user management, identity-provider SSO logout/end-session, or rate limiting. The host supplies the identity policy, secure configuration, session authenticator, and account lifecycle integration. Use the identity provider's own MFA and conditional-access controls.
