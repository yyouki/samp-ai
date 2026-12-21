# PostgreSQL Host-Admin Sessions

> **Language:** [English](POSTGRESQL_HOST_ADMIN_SESSIONS.md) | [Bahasa Indonesia](id/POSTGRESQL_HOST_ADMIN_SESSIONS.md) · [Documentation index](INDEX.md)

## Purpose

This module supplies durable browser sessions for the host administration gateway. It does not implement login, passwords, OIDC, or an identity provider. A host must first authenticate a human with its trusted identity provider, then call `PostgresHostAdminSessionStore.issueSession(subject)`.

Session and CSRF credentials are 256-bit random opaque tokens. PostgreSQL stores only SHA-256 digests. The plaintext values are returned once to the host so it can set the browser cookie and provide the CSRF token to its authenticated application shell.

## Wiring

~~~ts
import {
  PostgresHostAdminSessionStore,
  PostgresHostAdminSessionAuthenticator,
  HttpMappingHostAdminGateway,
  buildHostAdminSessionCookie
} from "samp-ai";

const sessions = new PostgresHostAdminSessionStore(pool);
const authenticator = new PostgresHostAdminSessionAuthenticator(sessions, {
  allowedOrigins: ["https://admin.example.com"],
  idleTimeoutMs: 30 * 60 * 1000
});
const gateway = new HttpMappingHostAdminGateway(hostAdminService, authenticator);

await gateway.listen(8788);

 // Call only after the external identity provider has validated the user.
const issued = await sessions.issueSession(verifiedIdentity.subject);
const setCookie = buildHostAdminSessionCookie(issued.sessionToken, 8 * 60 * 60);
~~~

Set the returned cookie on the host's HTTPS response. The helper applies `__Host-`, `Path=/`, `HttpOnly`, `Secure`, and `SameSite=Strict`. Do not return the session token in JSON, HTML, browser storage, URLs, or logs. Deliver the CSRF token separately to the authenticated application shell and keep it in memory; send it as `x-samp-ai-csrf` on every mutating request.

## Lifetime and revocation

- Absolute TTL defaults to eight hours and is bounded to 5 minutes–24 hours.
- Idle timeout defaults to 30 minutes and is bounded to 1 minute–24 hours. Each successful authentication refreshes `last_seen_at` using the database clock.
- `rotateSession` locks and revokes the current session and creates its replacement plus both audit events in one PostgreSQL transaction.
- `revokeSession` revokes one session by its internal UUID. `revokeSessionByToken` hashes an opaque browser token, matches both its owner subject and active state, and revokes it without exposing a session ID to the browser. `revokeAllSessionsForSubject` revokes every active session for an identity, such as after an account disable or security incident. The optional OIDC gateway exposes this as `POST /auth/logout-all`, always deriving the subject from the authenticated request principal.
- Issue, rotation, and revocation events are persisted with the session transition in the same transaction.

Migration `0015_host_admin_sessions.sql` creates the session and append-only audit-event tables. Apply migrations in order after `0014_mapping_server_object_recreation_approvals.sql`.

## CSRF and browser boundary

Mutating requests require all of the following:

1. A valid active session cookie.
2. An exact `Origin` match against the configured allowlist.
3. A `Sec-Fetch-Site` value other than `cross-site`, when the browser sends that header.
4. A valid `x-samp-ai-csrf` token matching the digest stored for that session, compared in constant time.

Read-only GET requests require a valid session but do not require a CSRF header. The authenticator rejects duplicate session cookies and does not accept Authorization bearer tokens. Adapter credentials remain machine-only.

Use exact HTTPS origins in production. Loopback HTTP origins are accepted only for local development. Keep the gateway on loopback/private networks and terminate remote TLS at a trusted reverse proxy.

## External identity-provider responsibilities

The host remains responsible for authenticating users and mapping identity-provider subjects to application actors. Call `issueSession` only after login/MFA/identity-provider checks succeed. Revoke sessions when the identity provider reports account disablement, logout-all, or a security incident. The subject must be stable, unique to the identity provider's namespace, and never copied from request JSON.

The session-store module does not itself provide HTTP login/logout routes, MFA, account provisioning, password storage, session cleanup scheduling, rate limiting, or browser UI. The host-admin gateway can mount the optional OIDC and local logout routes; identity-provider SSO logout remains a host responsibility. Configure appropriate retention and backup for the session audit table. This is a session store and authenticator, not a complete production identity platform.
