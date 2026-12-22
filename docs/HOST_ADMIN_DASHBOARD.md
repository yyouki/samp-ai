# Host-Admin Reviewer Dashboard

> **Language:** [English](HOST_ADMIN_DASHBOARD.md) | [Bahasa Indonesia](id/HOST_ADMIN_DASHBOARD.md) · [Documentation index](INDEX.md)

## Scope

The first reviewer workspace is a dependency-free browser application in `dashboard/`. It uses the existing host-admin HTTP API and provides:

- authenticated session bootstrap and local sign-out;
- explicit server-instance and project scope selection;
- pending approval queue with approve/reject actions;
- approval decision history;
- server-object inventory and read-only object/lifecycle inspection;
- read-only conversation list and transcript for the authenticated actor in the selected project;
- immutable mapping revision history with an isometric schematic and parent-revision comparison;
- multi-object scene groups with a combined isometric view and per-object parent comparisons.

This is an initial reviewer workspace, not the complete SAMP.AI dashboard. Conversation history and mapping revision previews are available when the host wires their PostgreSQL stores. The authenticated TextDraw host-admin API and browser editor now support save/load/history, parent comparison, restore-as-new-revision, and explicit stale-head rebase; native adapter translation and a unified audit explorer remain future work. The dashboard discovers exact project scopes through `GET /v1/host-admin/scopes?limit=200`. A scope appears only when the authenticated actor has both `mapping.approve` and `mapping.objects.manage` for that project. Server-wide grants are not expanded because the current service has no authoritative project directory; manual server/project entry remains available for those deployments.

## Same-origin deployment

Serve the `dashboard/` directory at `/dashboard/` from the same HTTPS origin as the host-admin gateway. Reverse-proxy `/auth/*` and `/v1/host-admin/*` to the gateway. Do not expose the gateway on a different browser origin or attempt to solve this with permissive CORS; the cookie session and CSRF design expects same-origin requests.

Configure the OIDC login service with:

~~~ts
const loginOptions = {
  ...existingOidcOptions,
  postLoginPath: "/dashboard/"
};
// Pass loginOptions to the existing OIDC login-service factory/constructor.
~~~

The snippet shows only the dashboard-specific setting; retain the required OIDC and session options from [OIDC Host-Admin Login](OIDC_HOST_ADMIN_LOGIN.md). The OIDC callback redirects to the configured `postLoginPath`, and `/auth/oidc/start` accepts no caller-controlled return URL.

The dashboard expects these browser endpoints on the same origin:

- `GET /auth/session` — authenticated subject only;
- `POST /auth/logout` — local session revocation;
- `GET /v1/host-admin/scopes?limit=200` — exact project scopes allowed to the authenticated actor;
- `GET /v1/host-admin/servers/{server}/projects/{project}/conversations?limit=50` — list the authenticated actor's conversations;
- `GET /v1/host-admin/servers/{server}/projects/{project}/conversations?sessionId={id}&limit=100` — read one transcript;
- `GET /v1/host-admin/servers/{server}/projects/{project}/revisions?limit=100` — list immutable mapping revisions;
- `GET /v1/host-admin/servers/{server}/projects/{project}/revisions/{revisionId}` — read a revision and its same-object parent;
- `GET /v1/host-admin/servers/{server}/projects/{project}/scenes?limit=50` — list draft groups and distinct object counts;
- `GET /v1/host-admin/servers/{server}/projects/{project}/scenes/{draftId}?limit=200` — read the latest revision for each object and its parent;
- `GET /v1/host-admin/servers/{server}/projects/{project}/textdraw/layouts?limit=100` — list the latest immutable revision of each TextDraw layout;
- `GET /v1/host-admin/servers/{server}/projects/{project}/textdraw/layouts/{layoutId}` — read the latest revision of one layout;
- `GET /v1/host-admin/servers/{server}/projects/{project}/textdraw/layouts/{layoutId}/revisions?limit=100` — list its revision history;
- `GET /v1/host-admin/servers/{server}/projects/{project}/textdraw/revisions/{revisionId}` — read a revision with its parent;
- `POST /v1/host-admin/servers/{server}/projects/{project}/textdraw/layouts/{layoutId}/revisions` — append a new revision using the current head as its parent;
- `/v1/host-admin/servers/{server}/projects/{project}/...` — scoped reviewer API.

A reverse proxy must preserve the request `Origin` seen by the session authenticator and must not remove the CSRF header. The default dashboard metadata uses cookie `__Host-samp-ai-csrf` and header `x-samp-ai-csrf`. If the host configures different names, change the `samp-ai-csrf-cookie` and `samp-ai-csrf-header` meta values in `dashboard/index.html` to match the host's OIDC/session configuration. The session cookie remains HttpOnly; JavaScript reads only the separate CSRF cookie and copies it into the configured request header.

Use HTTPS in production. Keep the dashboard assets and API behind the same trusted origin, and consider a restrictive Content Security Policy such as `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'`.

## Reviewer behavior and safety

The browser does not submit a reviewer subject or permission claim. It bootstraps the current subject from `/auth/session`; every mapping API request is independently authenticated and authorized by the host. Approve and reject requests include the CSRF header, and the host authenticator must continue checking the exact `Origin` and the authenticated reviewer's scoped permissions.

Approving a request issues and records a signed approval receipt for that exact request/revision. It does **not** automatically apply the draft to the game server. Applying remains a separate trusted operation that must validate the receipt, revision hash, server/project scope, and `mapping.apply` permission. Rejection requires a reason. Object inspection, conversation history, mapping revision previews, and multi-object scenes are read-only. Conversation queries require both `mapping.approve` and `mapping.objects.manage` for the effective project scope, and always filter by the authenticated actor subject; another user's transcript is never returned. Revision and scene history perform the same project permission check before each read and verify stored server/project scope. TextDraw routes use a separate `textdraw.manage` permission on the exact server/project; POST writes use the host authenticator's CSRF enforcement and derive `createdBy` from the authenticated principal. They append a revision only and do not call native TextDraw functions or mutate the live server. The TextDraw panel loads server layouts and revision history through these routes. Saving appends a new immutable revision, restores append historical content as a new revision, and HTTP 409 preserves the local draft until the reviewer explicitly rebases it. These UI actions do not call native TextDraw functions or mutate the live server. The scene endpoint groups by `draftId`, selects the latest revision per object, and caps a scene at 200 objects. Parent transforms are per-object history links, not an atomic scene snapshot. All isometric previews are schematic only: model IDs are labels and no GTA mesh or live-world state is loaded. Reconciliation and other object mutations are intentionally not exposed by this dashboard.

All untrusted API values are rendered as text, not HTML. API requests use same-origin credentials and `no-store`. The dashboard never receives the session token or the ID token.

## Validation

Run:

~~~sh
npm run dashboard:check
~~~

This checks the browser module syntax and the dashboard asset/security invariants without adding a frontend framework or runtime dependency.
