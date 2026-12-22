# PostgreSQL TextDraw Layout Revisions

> **Language:** [English](POSTGRESQL_TEXTDRAW_REVISIONS.md) | [Bahasa Indonesia](id/POSTGRESQL_TEXTDRAW_REVISIONS.md) · [Documentation index](INDEX.md)

## Scope

Migration 0016 adds append-only TextDraw layout revision storage. The TypeScript core exports PostgresTextDrawLayoutRevisionStore and accepts the same injected PostgresPoolLike interface used by the other PostgreSQL stores; it does not add a PostgreSQL driver dependency.

Each revision is isolated by the exact server instance, project, and layout ID. The JSONB snapshot stores the normalized provider-neutral layout, including its global/player scope and ordered elements. A canonical JSON SHA-256 digest is verified on every read. The migration also blocks UPDATE, DELETE, and TRUNCATE at the database layer.

## Migration

Apply migrations 0001 through 0016 in numeric order. Back up the database before applying schema changes in a deployment.

## Store API

```ts
import {
  PostgresTextDrawLayoutRevisionStore,
  validateTextDrawLayout
} from "samp-ai";

const history = new PostgresTextDrawLayoutRevisionStore(pool);
const initialLayout = validateTextDrawLayout(rawLayout).layout;

const first = await history.createRevision({
  serverInstanceId: "server-eu-1",
  sourceRequestId: "textdraw-create-0001",
  createdBy: "reviewer-42",
  layout: initialLayout
});

const editedLayout = {
  ...first.layout,
  elements: first.layout.elements.map((element) =>
    element.elementId === "status"
      ? { ...element, text: "Systems online" }
      : element
  )
};

const second = await history.createRevision({
  serverInstanceId: "server-eu-1",
  sourceRequestId: "textdraw-edit-0002",
  createdBy: "reviewer-42",
  layout: editedLayout,
  parentRevisionId: first.revisionId
});

const latest = await history.getLatestRevision(
  "server-eu-1",
  "hospital",
  "hospital-hud"
);
const revisions = await history.listRevisions(
  "server-eu-1",
  "hospital",
  "hospital-hud",
  100
);
```

The first revision has no parent. Every later write must name the current head as parent. Writes are serialized with a PostgreSQL transaction advisory lock per server/project/layout, so concurrent edits from the same old head cannot both become the next revision. The losing caller must reload the current head and resolve the conflict.

The source request ID is idempotent within its server/project/layout scope. Repeating the same request, normalized content, author, and parent returns the original revision. Reusing the key with different content or ancestry fails with an explicit conflict.

## Restore and comparison

Revision rows are never overwritten or deleted. To restore an older design, load its layout and append a new revision using that layout content and the current head as parent. This preserves the full sequence and makes the restore itself auditable. Use getRevision for an exact revision, getLatestRevision for the current head, listRevisions for bounded history, and listLatestLayouts for the latest revision of each layout in one project.

## Security and integration boundary

The store enforces data shape, project/layout consistency, exact server/project query scope, content integrity, idempotency, and linear parent progression. The host must still authenticate the human actor and authorize access to the requested server/project before calling it. createdBy is audit metadata supplied by that trusted host; it is not an authentication mechanism.

## Permission-checked host-admin API

The host-admin service now exposes authenticated, exact-scope routes over this store. Wire the store and a dedicated permission authorizer into the existing `TrustedMappingHostAdminService` composition:

~~~ts
import {
  PostgresActorPermissionResolver,
  PostgresTextDrawLayoutRevisionStore,
  ScopedMappingTemplatePermissionAuthorizer,
  TrustedMappingHostAdminService
} from "samp-ai";

const actorPermissions = new PostgresActorPermissionResolver(pool);
const textDrawHistory = new PostgresTextDrawLayoutRevisionStore(pool);
const textDrawAuthorizer = new ScopedMappingTemplatePermissionAuthorizer(
  actorPermissions,
  "textdraw.manage"
);

const hostAdminService = new TrustedMappingHostAdminService({
  ...existingHostAdminPorts,
  textDrawHistory,
  textDrawAuthorizer
});
~~~

The built-in scoped authorizer expects `principal.subject` to be the stable actor ID used by the permission store. When an identity provider uses a different external subject, inject a `HostAdminTextDrawAuthorizer` that resolves that subject to the server's stable actor ID before checking the exact server/project grants.

Available routes:

- `GET /v1/host-admin/servers/{server}/projects/{project}/textdraw/layouts?limit=100` — latest revision for each layout.
- `GET .../textdraw/layouts/{layoutId}` — latest revision for one layout.
- `GET .../textdraw/layouts/{layoutId}/revisions?limit=100` — bounded immutable history.
- `GET .../textdraw/revisions/{revisionId}` — exact revision and its parent.
- `POST .../textdraw/layouts/{layoutId}/revisions` — append a new revision.

The POST body accepts only `sourceRequestId`, optional `parentRevisionId`, and `layout`. The layout ID must match the route and its project ID must match the URL scope. The server instance and `createdBy` are derived from the authenticated route/principal; the browser cannot set either value. The host authenticator receives `csrfRequired: true` for the POST route and must enforce its configured same-origin/CSRF policy. Every route rechecks the dedicated `textdraw.manage` grant for the exact project. A stale parent produces a conflict response (HTTP 409); reload the current head before retrying.

The dashboard TextDraw panel now uses these routes to list and load saved layouts, append revisions, inspect bounded history, compare a selected revision with its parent, and restore old content as a new revision against the current head. A stale parent returns HTTP 409; the local draft is preserved and can only be saved after an explicit rebase action. This API and UI still do not create native SA-MP/open.mp TextDraw elements, negotiate adapter capabilities, request apply approval, or mutate a live server.
