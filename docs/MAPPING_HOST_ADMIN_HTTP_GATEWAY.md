# Trusted Mapping Host Administration HTTP Gateway

> **Language:** [English](MAPPING_HOST_ADMIN_HTTP_GATEWAY.md) | [Bahasa Indonesia](id/MAPPING_HOST_ADMIN_HTTP_GATEWAY.md) · [Documentation index](INDEX.md)

## Purpose

`HttpMappingHostAdminGateway` exposes the trusted mapping host control-plane service over a small Node.js HTTP API. It is separate from `HttpAdapterGateway`: adapter bearer tokens authenticate machine runtimes, not human reviewers.

The gateway accepts a `HostAdminAuthenticator` supplied by the application host. That authenticator must validate a real human/host session and return a `TrustedRequestPrincipal`; it must not derive identity from request JSON, AI output, a Pawn client, or an adapter bearer token.

## Endpoints

The login-start and registered OIDC callback routes are enabled only when the `oidcLogin` option is supplied. They run before an admin session exists. All mapping administration routes except `GET /health` still require the injected host authenticator.

| Method | Path | Purpose |
|---|---|---|
| GET | `/auth/oidc/start` | Start OIDC Authorization Code + PKCE login; set transaction cookie and redirect to the provider |
| GET | The exact path configured in the OIDC `redirectUri` (for example, `/auth/oidc/callback`) | Validate the OIDC callback, set host-admin session/CSRF cookies, and redirect to the configured post-login path |
| GET | `/auth/session` | Return the authenticated subject for browser session bootstrap; never return session or CSRF secrets |
| GET | `/v1/host-admin/scopes?limit=200` | List exact project scopes where the authenticated actor has both `mapping.approve` and `mapping.objects.manage` |
| POST | `/auth/logout` | Revoke the caller's active browser session and clear session/CSRF cookies (requires session authentication, exact Origin, and CSRF) |
| POST | `/auth/logout-all` | Revoke every active browser session for the authenticated subject, then clear session/CSRF cookies (requires session authentication, exact Origin, and CSRF) |
| GET | `/v1/host-admin/servers/{server}/projects/{project}/overview` | Bounded approval and object overview |
| GET | `.../approvals?status=pending&limit=100` | Approval queue |
| GET | `.../approvals/decisions?limit=100` | Decision history |
| POST | `.../approvals/{approvalRequestId}/approve` | Issue an approval receipt; request body must be `{}` |
| POST | `.../approvals/{approvalRequestId}/reject` | Reject with `{ "reason": "..." }` |
| GET | `.../objects?status=outcome_unknown&limit=100` | Object inventory |
| GET | `.../objects/{objectId}` | One object record |
| GET | `.../objects/{objectId}/events?limit=100` | Lifecycle event history |
| POST | `.../objects/{objectId}/reconcile` | Explicit operator reconciliation |

Project-scope discovery returns only project-specific grants that satisfy every required permission; the initial dashboard requires both `mapping.approve` and `mapping.objects.manage`. It does not expand server-wide grants because no authoritative project directory exists in this service. Reviewers with server-wide access can still enter exact server/project IDs manually. The discovery limit is bounded to 1–200. Approval query limits are bounded to 1–500. Object and event inventory query limits are bounded to 1–200 to match the PostgreSQL inventory store. Request bodies are JSON objects, default maximum size is 16 KiB, and compressed bodies are not accepted. Mutating bodies accept only their documented fields. Actor identity and resource scope always come from the authenticated principal and route path.

## Wiring

~~~ts
import {
  HttpMappingHostAdminGateway,
  TrustedMappingHostAdminService
} from "samp-ai";

const hostAdmin = new TrustedMappingHostAdminService({
  approvalReview,
  approvalAuthority,
  approvalDecisions,
  inventory
});

const gateway = new HttpMappingHostAdminGateway(
  hostAdmin,
  hostAdminSessionAuthenticator,
  { oidcLogin } // Optional: mounts the OIDC start and configured callback routes.
);

// Binds to loopback by default. Supply an authenticated host authenticator.
await gateway.listen(8788);
~~~

The host authenticator receives the incoming request and an authentication context. For mutating requests, `csrfRequired` is true. If browser cookies are used, the authenticator or trusted upstream middleware must enforce CSRF tokens and origin checks before returning a principal. The gateway fails closed when authentication throws, returns no principal, or returns an invalid subject.

When `oidcLogin` is configured, `GET /auth/oidc/start` creates the encrypted short-lived transaction cookie and redirects to the provider. `GET /auth/session` validates the same host-admin session and returns only its authenticated subject, making it suitable for a dashboard bootstrap check; it is a no-store read and does not disclose the session token, CSRF token, cookie value, or ID token. `POST /auth/logout` authenticates with `csrfRequired: true`, revokes only the session whose token digest matches the authenticated subject, writes its audit event in the same PostgreSQL transaction, and clears both session and CSRF cookies only after revocation succeeds. `POST /auth/logout-all` uses the same CSRF-protected authentication context and revokes every active session for the principal's subject; it never accepts a subject from the request body. The callback path is taken from the login service's exact configured `redirectUri`; the gateway builds the callback URL from that trusted configuration rather than the incoming `Host` or forwarded-host headers. The callback accepts only a narrow set of OIDC parameters, rejects repeated parameters/cookies, applies every returned `Set-Cookie` header separately, and redirects only to the configured same-origin post-login path. Failed callbacks return a generic error and clear the transaction cookie. The start route accepts no query parameters, so callers cannot supply an arbitrary `returnTo` destination.

The OIDC routes do not authenticate mapping API requests themselves. After a successful callback, the injected `HostAdminAuthenticator` must validate the issued session cookie (for example, with `PostgresHostAdminSessionAuthenticator`) and continue enforcing Origin/CSRF checks for mutations.

## Security requirements

- Use an actual host identity provider/session middleware. The repository does not ship a production login system or session store.
- Keep reviewer authentication separate from adapter bearer authentication. Adapter credentials prove a server-side machine identity only.
- Never populate `TrustedRequestPrincipal` from body/query parameters or model/adapter payloads.
- Enforce CSRF/origin checks for cookie-backed POST requests inside the injected authentication boundary.
- Terminate TLS at a trusted reverse proxy for remote access; keep the gateway on loopback/private networks.
- Apply rate limits, account lockout/session revocation, trusted proxy configuration, and audit monitoring at the host/proxy boundary.
- Protect the Ed25519 signing key and all session secrets with a secret manager.
- The gateway sends `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and restrictive frame/referrer policy headers. It does not enable CORS.

## Error handling and guarantees

Authentication failure returns 401; authorization failures return 403; missing records return 404; state conflicts return 409; malformed requests return 4xx responses. Unexpected exceptions return a generic 500 without stack traces.

This is a transport adapter, not an identity provider or a reviewer UI. Approval receipt metadata is returned without signature bytes. Manual reconciliation is an operator assertion after checking the live game server. Unknown native effects are not automatically retried and are not exactly-once.

## Limitations

- No built-in user registration, password handling, account provisioning, provider-side MFA policy, logout integration, or reviewer dashboard.
- No reviewer dashboard, browser UI, CORS policy, rate limiter, or TLS termination.
- The injected session authenticator owns session validation and CSRF/origin enforcement. The optional OIDC login service performs provider login and session issuance, but account lifecycle and logout remain host responsibilities.
- The combined project overview is not an atomic cross-store snapshot.
