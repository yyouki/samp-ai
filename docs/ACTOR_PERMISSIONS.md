# PostgreSQL Scoped Actor Permissions

> **Language:** [English](ACTOR_PERMISSIONS.md) | [Bahasa Indonesia](id/ACTOR_PERMISSIONS.md) · [Documentation index](INDEX.md)

## Scope

This module connects a host-authenticated actor principal to permissions granted for an exact server and optionally one project:

- `PostgresActorPermissionResolver` implements `ActorPermissionResolver` and resolves only active grants for the actor/server.
- `listProjectScopes(actorId, requiredPermissions, limit)` returns only exact project scopes containing every requested active permission; it never expands server-wide grants into guessed project IDs.
- Server-level grants (`project_id IS NULL`) apply to projects on that server. Project-specific grants apply only to that exact project.
- `PostgresApprovalReviewerResolver` adapts the trusted principal contract used by the Ed25519 authority and reviewer services.
- `PostgresActorPermissionGrantStore` persists grants/revocations and writes matching audit events in the same transaction.
- `TrustedActorPermissionAdministrationService` requires a host-provided administration authorizer before it changes grants and prohibits self-grant.

No password, access token, browser session, or model-supplied permission is stored or trusted here. The host must authenticate users and establish `TrustedRequestPrincipal`; this module resolves authorization data only.

## Migrations

Apply `migrations/0006_scoped_actor_permissions.sql` after migrations 0001–0005. It creates:

- `samp_ai_actor_permission_grants`: active/revoked permission grants, server/project scope, grantor, reason, and timestamps.
- `samp_ai_actor_permission_events`: one immutable `granted` and optional `revoked` event for each grant.

A partial unique index allows only one active grant for an actor, server, optional project, and permission. Revoking a grant does not delete history; a later re-grant creates a new grant ID.

## Wiring

~~~ts
import {
  PostgresActorPermissionGrantStore,
  PostgresActorPermissionResolver,
  PostgresApprovalReviewerResolver,
  TrustedActorPermissionAdministrationService
} from "samp-ai";

const actors = new PostgresActorPermissionResolver(pool);
const reviewers = new PostgresApprovalReviewerResolver(actors);
const grants = new PostgresActorPermissionGrantStore(pool);

// The host authorizer must independently authenticate and authorize permission administrators.
const permissionAdmin = new TrustedActorPermissionAdministrationService(
  grants,
  trustedPermissionAdminAuthorizer
);

// Wire `actors` into ExecutionContextFactory and `reviewers` into the approval services.
const actor = await actors.resolve(principal.subject, serverInstanceId, projectId);
~~~

The host authorizer is intentionally injected. Do not implement permission management as a public route until host authentication, session protection, CSRF controls for cookie sessions, rate limiting, and an audited administrator workflow exist.

## Host-admin project discovery wiring

Pass `PostgresMappingHostAdminScopeDiscovery` into `TrustedMappingHostAdminService` to enable the dashboard project picker:

~~~ts
const scopeDiscovery = new PostgresMappingHostAdminScopeDiscovery(actors);
const hostAdmin = new TrustedMappingHostAdminService({
  approvalReview,
  approvalAuthority,
  approvalDecisions,
  inventory,
  scopeDiscovery
});
~~~

The adapter uses only the authenticated principal's active project grants and requires both `mapping.approve` and `mapping.objects.manage`. Server-wide grants remain supported by manual server/project entry because this permission store is not a project directory.

## Bootstrap and database privileges

The first permission administrator must be bootstrapped through a separate trusted deployment process or a restricted operator. Do not provide a self-service endpoint that grants `mapping.permissions.manage`.

For tamper resistance, the application runtime role should have SELECT on the grant table and only the required INSERT/UPDATE/SELECT privileges for grant administration. It should have INSERT/SELECT, but not UPDATE/DELETE/TRUNCATE, on the event table. Keep schema-owner credentials outside the application runtime.

## Limits

- This is not an identity provider, OIDC implementation, session manager, or user directory.
- It does not trust actor IDs, role lists, or permission arrays from AI output, adapter payloads, or browser request bodies.
- The resolver returns an empty permission list when no active grant exists. Project discovery validates a bounded list of required permission IDs and returns at most 200 exact project scopes.
- This does not change the separate approval receipt, audit decision, or game-side operation-ledger guarantees.
