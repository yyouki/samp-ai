# Project Context and Durable Handoff

Last reviewed: 2026-12-22

This file is the durable project memory for future development sessions and coding agents. Read it before making architectural changes. Keep it updated whenever behavior, boundaries, tests, or the next implementation step changes.

## Repository

- Canonical repository: https://github.com/yyouki/samp-ai
- Default branch: `main`
- Package: `samp-ai`, TypeScript ESM, Node.js 22+
- Product: language-independent AI assistant and extensible tool platform for SA-MP and open.mp server development.
- Current maturity: early core scaffold and reference integration; not production-ready.

## Architecture

The AI core must remain independent of Pawn. It communicates with game runtimes through versioned protocol messages and a typed adapter action registry. Each adapter advertises capabilities at handshake; the task queue rejects actions whose required capabilities are not advertised.

Core building blocks include:

- Protocol validators and JSON Schema validation.
- Adapter registry, typed action contracts, authenticated HTTP gateway, synchronous local task queue, asynchronous PostgreSQL task queue, and durable worker operation ledger.
- Task leases, idempotency keys, schema-validated results, and protection against automatic retry of non-idempotent tasks.
- Provider-neutral agent loop and model-provider interface.
- Tool registry, permission/autonomy gates, approval verification interfaces, and extension/skill lifecycle.
- Deterministic Mock Game Adapter for end-to-end tests without a live game server.

The synchronous queue remains in-memory by default and supports an optional atomic file snapshot backend for one core process. PostgresAdapterTaskQueue persists task state transactionally and supports concurrent workers using row locks and SKIP LOCKED. PostgresAdapterOperationLedger stores intent/results for non-idempotent worker actions and marks unfinished operations outcome_unknown when a different worker session takes over; this is at-most-once attempt protection, not exactly-once game execution. PostgresAdapterRegistry stores adapter metadata in shared PostgreSQL storage and evaluates heartbeat freshness using the database clock. PostgresBearerAdapterAuthenticator stores SHA-256 bearer-token digests only and supports revocation plus atomic token rotation across gateway instances. PostgresMappingDraftRevisionStore persists immutable server/project-scoped revisions with canonical content hashes and parent links. PostgresTextDrawLayoutRevisionStore persists normalized TextDraw layouts as append-only revisions scoped by server/project/layout, verifies SHA-256 content hashes on read, serializes writers with transaction advisory locks, and requires each new revision to extend the current head. PostgresMappingApprovalStore persists approval requests and externally-issued receipts; the Ed25519 authority signs/validates receipts, while TrustedMappingApprovalDecisionService authenticates rejection decisions through the host reviewer resolver. Migration 0005 adds one immutable approval-decision audit row per terminal request. The approval status transition and decision-audit insert execute in one PostgreSQL transaction, and listApprovalDecisions returns bounded project history. PostgresAuditSink continues to persist tool lifecycle events and should be used with restricted database privileges. These PostgreSQL components use the same injected pool interface and do not add a runtime PostgreSQL driver dependency to the core. Adapter metadata and token digests also retain optional local file snapshots for one-process deployments. The mock world and Pawn preview/editor state remain in memory. Optional PostgresAgentConversationStore persists messages scoped by server/actor/project/session, with transactional append batches, configurable per-conversation retention, exact-scope deletion, and PostgreSQL session advisory locks that serialize whole AgentRunner turns across workers. PostgresProviderUsageBudgetStore reserves token/cost ceilings before model calls and settles normalized provider usage before tool dispatch; it enforces per-request plus optional UTC daily/monthly limits per server/actor/project/provider/model. Missing usage metadata and unknown network outcomes are charged at the conservative reservation estimate. Model prices are host-configured, not fetched by the core. Production actor authentication, human approval UI, host orchestration for the full create/destroy/restore/recovery lifecycle, recovery after a full game-server restart, and a complete runnable backend/dashboard are still outstanding. The Pawn reference filterscript now includes manual destroy/restore primitives guarded by a process-local identity registry. Migration 0012 provides durable server-created object inventory, revision-bound transform snapshots, append-only lifecycle events, and an explicit outcome-unknown reconciliation path; tracked approved creation can optionally use this inventory through the orchestrator, while destroy/restore and re-adoption still require host-driven workflows. A host-side Ed25519 mapping approval issuer/verifier is now implemented, but it still depends on trusted host identity, reviewer resolution, protected signing-key custody, and the PostgreSQL approval store.

## Current Pawn reference adapter

Source files:

- Pawn filterscript: `adapters/pawn/samp_ai_adapter.pwn`
- Action contracts: `src/adapters/pawn/register-pawn-actions.ts`
- Core editor orchestration: `src/mapping/preview-edit-orchestrator.ts`
- Orchestration tests: `test/mapping-preview-edit-orchestrator.test.ts`
- Contract tests: `test/pawn-adapter.test.ts`
- Integration guide: `docs/PAWN_ADAPTER.md`

The filterscript advertises nine capabilities/actions:

1. `context.get_player_state` — reads player position, facing, interior, virtual world, and current connection-session ID.
2. `mapping.create_object` — creates one global `CreateObject`; the native does not isolate an object by interior or virtual world. The reference contract accepts only context IDs 0/0 and reports `scope: "global"`.
3. `mapping.adopt_object` — explicitly re-adopts an existing global native object into the current filterscript registry after a trusted host supplies its durable identity/snapshot; the adapter verifies runtime ID, model, position, and rotation before registering it.
4. `mapping.destroy_object` — destroys only an object whose logical/project/runtime identity and current native model/transform match the current filterscript process-local registry; an uncertain or reused handle is rejected.
5. `mapping.restore_object` — recreates a destroyed object from its snapshot in global context 0/0 and returns a new runtime object ID.
6. `mapping.preview_player_object` — creates/replaces one private `CreatePlayerObject` preview per player.
7. `mapping.clear_player_preview` — clears only a matching preview for the matching player connection session.
8. `mapping.begin_player_preview_edit` — starts the native editor for the exact active private preview and returns without waiting for the UI interaction.
9. `mapping.get_player_preview_edit_result` — reads the transient edit state and last accepted position/rotation.

### Preview editor state machine

- Initial preview state is `ready`.
- Starting edit changes it to `editing`. Duplicate begin requests while it is already editing are a no-op and return `started: false`.
- Native `OnPlayerEditObject` final response stores the returned transform and sets `completed`.
- Native cancel response restores the prior accepted transform and sets `cancelled`.
- A result read reports one of `ready`, `editing`, `completed`, `cancelled`, or `not_found`.
- The edit callback is deliberately decoupled from the HTTP task lifecycle. The begin task completes promptly; the core enqueues a separate read task to inspect the eventual result.
- Only a `completed` transform is a candidate for the next draft revision. It is not approval and it does not create a global object.

## Core preview-edit orchestration

`MappingPreviewEditOrchestrator` receives a trusted `ExecutionContext`, an adapter task queue/action registry, a permission engine, a draft revision store, and an approval-request port. It authorizes `mapping.edit`, starts the adapter editor, waits for short-lived tasks, polls edit state using bounded cadence/attempts, and creates a new revision only when status is `completed`. `cancelled`, `not_found`, and `timed_out` return without a revision or approval request.

Applying remains a distinct approved operation. The legacy `enqueueApprovedApply` API is queue-only; optional `enqueueApprovedApplyAndTrack` uses a configured `serverObjectInventory` port to persist `create_pending` before dispatch and record either `active` after a matching successful terminal result or `outcome_unknown` when the result is ambiguous. Unknown outcomes are never automatically retried and require host inspection/reconciliation. Neither path offers exactly-once guarantees for native game-server side effects. The tracked API still requires the same approval checks as the queue-only API. It requires `mapping.apply`, a verified approval receipt bound to tool ID `mapping.apply_draft`, the exact revision content hash, server, and project. It also refuses interior/virtual-world values other than 0/0 for the current Pawn global `CreateObject` action. The queue-only method returns the queued task without waiting; the tracked method waits for a terminal task and returns the inventory record.

The provided `InMemoryMappingDraftRevisionStore` is a reference/test implementation. `MappingDraftRevisionStore` and `MappingApprovalRequestPort` are interfaces that a real application must implement with durable storage and a user-facing approval workflow. Request deduplication in the orchestrator is process-local.
- Re-preview, clear, disconnect, or filterscript unload invalidates the transient edit state. Player IDs are not sufficient identity; always pair them with the current `session_id` and logical `preview_id`.

## Non-negotiable safety and correctness invariants

1. Model output is untrusted. Validate every action payload, result, identifier, numeric range, operation count, and adapter capability.
2. Adapter authentication identifies a server-side machine, not the human actor. The application must authorize the admin/reviewer and project scope before queuing editor or mutation actions.
3. Editing a player preview is non-publishing. Never turn an editor callback directly into a global create/update/delete without project validation and the relevant explicit approval.
4. Bind every player-targeted task to the current `player_session_id`; never cache it across reconnects. Check both session ID and logical preview ID before editing, reading, or clearing.
5. A Pawn preview is private to one player and only one preview is tracked per player. It is volatile and is cleaned on disconnect and filterscript unload.
6. `CreateObject` is global. The current Pawn action is not per-interior or per-virtual-world despite accepting only 0/0 requested context values.
7. Non-idempotent mutations must not be blindly retried after an unknown outcome. File-backed queue recovery marks a non-idempotent task that was leased during restart as `TASK_OUTCOME_UNKNOWN`; this does not provide durable game-side operation deduplication.
8. Never claim exact undo for native GTA world-object removal. The mock records a simulated directive only.
9. Never execute arbitrary model-generated Pawn, C++, shell, or database code on a server.

## Important files

- `src/adapters/adapter-action-registry.ts` — typed action definitions and contract registry.
- `src/adapters/adapter-task-queue.ts` — enqueue/claim/lease/complete lifecycle and restart recovery.\n- `src/adapters/adapter-task-queue-persistence.ts` — persistence port and atomic local-file backend.
- `src/adapters/postgres-adapter-task-queue.ts` — asynchronous PostgreSQL transactions and concurrent claims.
- `migrations/0001_adapter_task_queue.sql` — PostgreSQL task schema and indexes.
- `migrations/0002_adapter_operation_ledger.sql` — durable worker operation intent/result schema.
- `migrations/0003_adapter_registry_and_credentials.sql` — shared adapter metadata and bearer credential schema.
- `src/adapters/postgres-adapter-registry.ts` — database-backed async registry and heartbeat lifecycle.
- `src/adapters/postgres-bearer-adapter-authenticator.ts` — database-backed bearer authentication, revocation, and rotation.
- `src/mapping/postgres-mapping-persistence.ts` — PostgreSQL revision store, approval request/receipt store, decision audit reader/writer, and tool audit sink.
- `src/mapping/draft-validator.ts` — host-supplied catalog membership/provenance, geometry, scope, and duplicate-placement validator; wired into preview and approved-apply checks.
- `src/mapping/server-object-inventory.ts` — server-created object inventory contract and explicit lifecycle state machine.
- `src/mapping/postgres-server-object-inventory.ts` — transactional PostgreSQL inventory, revision-bound snapshots, operation idempotency, and lifecycle events.
- `src/security/mapping-server-object-inventory-service.ts` — host-authenticated `mapping.objects.manage` permission boundary.
- `src/security/mapping-host-admin-service.ts` — framework-independent control-plane facade composing approval review/decisions and scoped object-inventory reads/reconciliation.
- `src/protocol/http-mapping-host-admin-gateway.ts` — separate human/host admin HTTP gateway with injected host authenticator, bounded request handling, strict allowlists, and CSRF enforcement context; it does not use adapter bearer credentials.
- `src/security/postgres-host-admin-sessions.ts` — PostgreSQL-backed opaque host-admin sessions, SHA-256 token/CSRF digests, idle/absolute expiry, transactional rotation/revocation audit, and cookie authenticator enforcing exact Origin and CSRF checks.
- `src/security/oidc-host-admin-login.ts` — OpenID Connect Authorization Code + PKCE login, AES-256-GCM encrypted short-lived transaction cookie, state/nonce validation through `openid-client`, and mandatory host identity allowlist/policy before session issuance.
- `migrations/0015_host_admin_sessions.sql` — durable host-admin session rows and append-only lifecycle audit events.
- `migrations/0012_mapping_server_object_inventory.sql` — current server-object inventory and append-only lifecycle events.
- `src/mapping/postgres-object-group-templates.ts` — scoped immutable template revisions, published-version lookup, lifecycle audit, and deprecation.
- `src/security/mapping-template-admin-service.ts` — host-authenticated `mapping.template.manage` permission boundary for template revision/publish/deprecate operations.
- `migrations/0011_mapping_object_group_templates.sql` — template series, immutable revisions, publication state, and lifecycle events.
- `src/mapping/object-group-templates.ts` — declarative, versioned object-group catalog and anchor-relative expansion through the host model validator.
- `src/agent/postgres-conversation-store.ts` — durable PostgreSQL conversation history by server/actor/project/session.
- `ConversationStore.acquireTurn()` — exclusive full-turn lock; PostgreSQL uses session advisory locks across workers, while the in-memory store uses a process-local FIFO mutex.
- `src/agent/provider-usage-budget.ts` — provider usage limits, reservations, and PostgreSQL accounting.
- `src/security/provider-usage-budget-admin-service.ts` — host-authorized `provider.budget.manage` administration and scoped usage/audit queries.
- `migrations/0010_provider_usage_budget_policy_audit.sql` — immutable before/after provider budget policy events.
- `migrations/0008_postgres_conversations.sql` — durable conversation tables.
- `migrations/0009_provider_usage_budgets.sql` — provider/model budgets, usage periods, and reservations.
- `src/security/approval-authority.ts` — trusted Ed25519 approval receipt issuer/verifier.
- `src/security/approval-decision-service.ts` — authenticated reviewer rejection service.
- `src/security/approval-review-query-service.ts` — read-only, reviewer-authorized approval queue and decision-history queries.
- `src/security/postgres-actor-permissions.ts` — PostgreSQL actor permission resolver, reviewer adapter, and transactional grant store.
- `src/security/actor-permission-admin-service.ts` — host-authorized permission grant/revocation orchestration.
- `migrations/0006_scoped_actor_permissions.sql` — scoped grant storage and append-only grant/revocation events.
- `src/security/postgres-autonomy-policy.ts` — PostgreSQL autonomy policy resolver/store with project override and safe fallback.
- `src/security/autonomy-policy-admin-service.ts` — host-authorized autonomy policy configuration.
- `migrations/0007_scoped_autonomy_policies.sql` — server/project autonomy policies and append-only change events.
- `migrations/0004_mapping_revisions_approvals_audit.sql` — mapping, approval, and tool audit tables.
- `migrations/0005_mapping_approval_decision_audit.sql` — immutable approval decision audit table and legacy decision backfill.
- `test/postgres-live-integration.test.ts` — real PostgreSQL migration, concurrency, lease, ledger, and gateway integration suite.
- `src/protocol/http-adapter-gateway.ts` — authenticated adapter HTTP routes.
- `src/protocol/http-mapping-host-admin-gateway.ts` — authenticated host administration HTTP routes; never reuse adapter machine credentials as human reviewer identity.
- `src/adapters/pawn/register-pawn-actions.ts` — Pawn-specific allowlisted action schemas and policies.
- `adapters/pawn/samp_ai_adapter.pwn` — reference filterscript and native dispatch.
- `src/adapters/mock/mock-game-adapter.ts` — deterministic runtime simulator.
- `test/` — protocol, core, adapter, provider, and extension tests.
- `docs/ROADMAP.md` — implementation phases and exit conditions.
- `docs/PAWN_ADAPTER.md` — Pawn runtime dependencies and action workflow.
- `docs/ADAPTER_GATEWAY.md` — gateway protocol and authentication boundaries.

## Validation status and limitations

- CI validates TypeScript type-checking, unit tests, and TypeScript build, and includes a pinned-toolchain Pawn compile job for SA-MP/open.mp plus a tag-triggered release job.
- Latest verified editor-orchestration CI: [run #45640155561](https://github.com/yyouki/samp-ai/actions/runs/45640155561), commit `8942d4e34ecb73eb19bf8620ea14f9d43024d567` — type-check succeeded, 65 tests passed / 0 failed, and build succeeded.
- Latest verified CI for the interactive preview-editor implementation: [run #45623852494](https://github.com/yyouki/SAMP.AI/actions/runs/45623852494), commit `bf3064878975e370de89f8ffddb09372268e926a` — type-check succeeded, 57 tests passed / 0 failed, and build succeeded.
- Pawn contract tests validate the TypeScript schemas and task queue behavior; they do not compile Pawn.
- The Pawn filterscript has **not** been compiled against a real SA-MP/open.mp server include set or live-tested with `https_samp` and `pawn-json-parser`. Treat it as a reference implementation only.
- The file-backed task queue, adapter registry, and bearer credential snapshots are single-process only and perform synchronous full-snapshot writes. Adapter records are restored as stale; credentials are stored as SHA-256 digests only.
- The PostgreSQL queue, operation ledger, shared adapter registry, bearer credential store, mapping revision store, approval store, approval decision audit, and tool audit sink have passed live PostgreSQL CI coverage. PR #8 run [#50514003690](https://github.com/yyouki/samp-ai/actions/runs/50514003690) verified shared registry/credentials on PostgreSQL 16. PR #9 run [#50517701819](https://github.com/yyouki/samp-ai/actions/runs/50517701819), head `f93d404dd47013a4fab8d6574ab64f70b106e72f`, passed typecheck, 112 unit tests / 0 failed, build, Markdown links across 58 files, all 15 PostgreSQL live tests / 0 failed, and SA-MP/open.mp Pawn compilation. This verification applies to that exact PR head. None of these stores makes game-side execution exactly-once.
- No production actor authenticator, human approval UI, recoverable object index, packaged installer, or complete runnable AI/dashboard host application is complete. Provider budget policies are managed through `TrustedProviderUsageBudgetAdministrationService`, which checks `provider.budget.manage` for the exact server/project scope. Policy changes and immutable before/after audit events share one PostgreSQL transaction. The underlying storage class remains a non-public adapter, not an HTTP admin endpoint. Optional PostgreSQL conversation persistence is available through migration 0008. PostgreSQL mapping templates are stored by server/project scope in migration 0011, with immutable content hashes, explicit publication, deprecation, and append-only lifecycle audit. Runtime catalog lookup returns only the current published version; template administration requires the scoped `mapping.template.manage` permission. The host must authorize history deletion and serialize full agent turns for the same scope. The core includes an Ed25519 mapping receipt issuer/verifier and trusted rejection service; deployment still requires a production identity provider, reviewer UI, protected key management, and host integration. The core also exposes read-only approval queue/history queries that require a host-established principal and `mapping.approve` permission for the exact server/project scope; review views omit stored signature bytes. `TrustedMappingHostAdminService` now composes approval reads/decisions and inventory operations behind one framework-independent host control-plane API. It keeps signature bytes out of reviewer-facing metadata and delegates authorization to the lower-level trusted services. It is not an HTTP endpoint, identity provider, or reviewer UI; host authentication middleware, CSRF defenses, protected routes, rate limiting, and UI remain external responsibilities. Project overview reads are separately authorized, not one atomic snapshot. The Node.js `HttpMappingHostAdminGateway` exposes bounded approval and object inventory routes through a separate `HostAdminAuthenticator`; it derives identity and resource scope from the authenticated principal/path, rejects actor/scope fields in mutation bodies, and signals `csrfRequired` for POST. The gateway does not implement a production identity provider or CSRF itself: host middleware must enforce session validity, CSRF/origin checks, TLS/proxy trust, and rate limits. Adapter bearer authentication remains machine-only. `PostgresHostAdminSessionStore` issues sessions only after the host has authenticated a user with an external identity provider; it stores token digests, enforces absolute/idle expiry, supports atomic rotation and targeted/all-subject revocation, and writes session lifecycle audit events transactionally. `PostgresHostAdminSessionAuthenticator` authenticates only the `__Host-` cookie, requires an exact configured Origin and constant-time CSRF digest match for mutations, and never accepts adapter bearer credentials. OIDC Authorization Code login is now available through `OidcHostAdminLoginService`, which uses `openid-client` discovery and ID-token verification, encrypted transaction cookies, PKCE, state, nonce, and a mandatory host policy before issuing a session. The host must still mount start/callback HTTP routes, provide client credentials and the AES transaction key from a secret manager, configure provider-side MFA/account policy, handle logout/account lifecycle, and build the reviewer UI. SAML, account provisioning, and rate limiting remain host responsibilities. `PostgresActorPermissionResolver` resolves active server-wide and exact-project grants, while `PostgresApprovalReviewerResolver` adapts the same permission source for reviewer services. Permission changes require an injected host authorizer and are persisted with matching audit events in a single transaction. `PostgresAutonomyPolicyResolver` chooses an exact project policy before the server default and returns `draft_only` with no allowlist when neither exists. Policy changes and their previous/next audit snapshots share one transaction. The PostgreSQL approval store persists externally-issued receipt data after scope matching; cryptographic signature verification and reviewer authorization remain the host approval service's responsibility.
- `InMemoryMappingDraftRevisionStore` remains a reference implementation. Optional PostgreSQL stores now implement revision, approval-request/decision, receipt persistence, and audit interfaces. Receipts are only stored after their scope fields match the request; cryptographic signature verification and human reviewer authorization remain the host approval service's responsibility. There is no public admin endpoint for enqueueing tasks or managing approval decisions.
- Verify the latest Actions run and repository head before reporting a test result. Do not reuse an old CI result after changing code.

## Full server restart inventory reconciliation

The PostgreSQL server-object inventory supports host-authorized restart observation through `TrustedMappingServerObjectInventoryService.recordServerRestart`. The host supplies a fresh UUID for a verified game-server process incarnation. In one PostgreSQL transaction, active objects move to `missing_after_restart` and their old runtime handles are cleared; pending operations move to `outcome_unknown`; pre-existing unknown rows also have stale runtime handles cleared. Per-object audit events and an idempotent scoped restart marker are committed together. All inventory transitions share the server/project advisory lock to prevent restart observation racing object lifecycle changes. This does not recreate objects or make runtime handles durable. The separate host-reviewed and approved recreation workflow remains outstanding.

## Approved recreation after full server restart

The PostgreSQL server-object inventory now has an explicit recreation path for `missing_after_restart` records. `MappingPreviewEditOrchestrator.requestRecreationApproval` reloads and validates the immutable revision, exact server/project scope, and snapshot before requesting approval under tool ID `mapping.recreate_after_restart`. The requester must hold `mapping.apply` and `mapping.objects.manage`; the reviewer must be a different actor. `enqueueApprovedRecreationAndTrack` requires an Ed25519 receipt with approval request ID, receipt ID, revision ID, key ID, and expiry, then passes it through `PermissionEngine`/the trusted approval verifier before writing inventory state or dispatching. The PostgreSQL transition only accepts `missing_after_restart`, stores approval request ID, receipt ID, and `approved_by` on a `recreation_approved` lifecycle event, and moves the record to `restore_pending` before dispatch. A matching terminal adapter result moves it to `active` and increments generation. Ambiguous restore results are fenced as `outcome_unknown` and never automatically retried. The Pawn reference restore action currently supports global objects only (interior 0 / virtual world 0). This is not exactly-once execution and does not add a production reviewer UI or public admin API.

## Host-admin project scope discovery

The host-admin gateway exposes `GET /v1/host-admin/scopes?limit=200`. It derives the actor only from the authenticated host principal and returns exact project scopes for which the actor has both `mapping.approve` and `mapping.objects.manage`. The query reads active project-specific PostgreSQL permission grants; it does not expose grantor/reason/audit metadata and never expands server-wide grants into project IDs. The dashboard can select discovered scopes or keep manual ID entry for server-wide access. This is discovery convenience only: downstream reviewer and inventory services independently enforce permissions on every request.

## Host-admin conversation workspace

The reviewer dashboard exposes read-only conversation list and transcript routes under the exact server/project URL scope. `PostgresAgentConversationStore.listConversations` filters by server, actor, and project and returns bounded summaries with truncated title/preview text. Detail reads use the exact JSON conversation key `[serverInstanceId, authenticatedPrincipal.subject, projectId, sessionId]`. `PostgresMappingHostAdminScopeDiscovery.assertCanAccessProject` rechecks both `mapping.approve` and `mapping.objects.manage`, including inherited server-wide grants, for every list/detail request. Browser clients cannot provide actor IDs; only the authenticated actor's own transcripts are exposed. Details are limited to 100 messages and there are no conversation mutation/delete/search/export routes. Host wiring injects the existing `PostgresAgentConversationStore` as `conversationHistory` and permission-backed scope discovery as `scopeDiscovery`.

## Working conventions for future sessions

1. Start by reading this file, `README.md`, `docs/ROADMAP.md`, and the relevant action/runtime guide.
2. Fetch the current `main` head before editing; never assume the branch SHA from an earlier conversation.
3. Keep core behavior language-neutral. Put Pawn native calls in the Pawn adapter and expose them through typed capabilities/actions.
4. Every new action needs payload/result schemas, capability advertisement, authorization notes, failure behavior, tests, and user-facing documentation.
5. Keep runtime callbacks short. Do not hold an HTTP task lease while waiting for a player GUI or other human interaction; expose asynchronous state through separate read/event contracts.
6. Update the roadmap and this handoff document in the same change as meaningful behavior updates.
7. After committing, wait for the current CI run to complete and inspect the actual job summary/log before claiming success.
8. If a native API or version boundary is uncertain, verify the official SA-MP/open.mp documentation and record the compatibility requirement.

## Next recommended work

1. Extend the dashboard with a TextDraw editor and an authorized audit explorer; the provider-neutral TextDraw layout contract/validator is now present, while native adapter translation, persistence, revisions, and approval remain open work.
2. Compile the Pawn reference filterscript against the exact target SA-MP/open.mp compiler, includes, and plugin binaries; then live-test connection lifecycle, preview replacement, edit final/cancel, unload, and uncertain HTTP results.
2. Build a runnable backend host and secure admin interface that wires the AI agent, trusted actor resolver, task queue, editor orchestrator, and approval request/verification ports.
3. Integrate the Ed25519 approval authority and trusted rejection service with a production identity provider, protected secret manager, reviewer UI, and operational audit workflow; add production actor authentication and a durable server-object inventory. Retain conservative operation-ledger behavior and require manual reconciliation for unknown native outcomes. A future Rust storage service remains optional, not required for the TypeScript core.
4. Add production credentials, signed approval receipts, operational approval/budget dashboards, and a recoverable server-object inventory. Provider budget administration now has a host authorizer interface and transactional policy-change audit; production identity and HTTP host wiring remain external responsibilities.
5. Continue Mapping MVP with catalog provenance, bounded object batches, undo/restore for server-created objects, and compensation.
6. Keep English and Indonesian Markdown pages synchronized through docs/INDEX.md and docs/id/INDEX.md.



## Host-admin mapping revision preview

The reviewer dashboard includes a read-only mapping revision browser. Host wiring injects `PostgresMappingDraftRevisionStore` as `revisionHistory` and retains the permission-backed `scopeDiscovery`. The host-admin service rechecks project permission before list/detail reads, validates exact server/project ownership, and returns only a same-project/same-object parent revision for comparison. The API caps the history list at 100 entries. The browser draws an isometric schematic from position/rotation values; model IDs are labels only because no GTA geometry is stored in the model catalog. The preview never creates adapter tasks or mutates live world state.


## Host-admin multi-object scene preview

The dashboard exposes scene summary/detail routes for immutable mapping drafts. A scene is a group of object revisions sharing `draftId`; PostgreSQL returns the latest revision per `objectId` within that group. The service rechecks project permissions before each read and caps details at 200 objects. Each object is compared with its own parent revision. This is not an atomic multi-object scene snapshot because the current storage schema has no scene-level commit record. The isometric canvas remains schematic (model IDs only) and read-only; no adapter task or live-world mutation is performed.


## TextDraw layout contract

The core now exports a provider-neutral TextDraw layout model and validator in `src/textdraw/layout.ts`. Designs use a 640x480 screen-space reference canvas, an explicit global/player scope, ordered text/panel elements, editor-estimated visual bounds, and basic font/alignment/letter-size/color/box/outline/shadow style. The validator bounds element count and text length, rejects invalid IDs/styles/out-of-canvas rectangles, reports partial overlaps, permits intentional containment, and returns immutable normalized layouts. A viewport assessment reports approximate aspect-ratio/scaling risks.

Important boundary: editor `rect` bounds are not native `TextDrawTextSize` values. Native alignment anchors, box origin, color packing, version-specific limits, and server capabilities must be translated and verified by a future adapter. The provider-neutral contract itself does not perform TextDraw calls or live-server mutations. Browser editing and PostgreSQL revision storage are integrated through authenticated host-admin routes using the dedicated `textdraw.manage` permission. The dashboard can list/load layouts, append immutable revisions, inspect bounded history, compare a revision with its parent, and restore an older snapshot as a new revision. A stale head returns HTTP 409; the local draft is preserved until the user explicitly rebases it on the latest server revision. This still does not create native TextDraw calls or mutate a live game server. See [TextDraw Layout Contract](TEXTDRAW_LAYOUTS.md) and [PostgreSQL TextDraw Layout Revisions](POSTGRESQL_TEXTDRAW_REVISIONS.md).


## Local TextDraw visual editor

The TextDraw preview tab now includes a browser-local element editor. Authorized users can add text/panel elements, select elements, edit text, visual bounds, fonts 0-3, alignment, letter size, RGBA preview colors, box/proportional flags, outline, and shadow. Edits are validated on input and committed to the in-memory layout only after a valid save; invalid intermediate values do not replace the last valid layout. Users can remove an element while retaining at least one element, and export the current layout as JSON. This is browser memory only: it does not persist drafts, create revisions, upload content, call adapters/native TextDraw functions, or apply/approve server changes. Browser rendering remains approximate rather than a native client emulator.


## TextDraw canvas interaction

The browser-local TextDraw editor now supports direct manipulation on the reference canvas: reverse-order hit testing selects the top-most overlapping element, pointer dragging moves it, eight edge/corner handles resize it, and arrow keys nudge the selected item by one design unit (Shift + arrow uses ten). Move/resize operations clamp bounds to the 640x480 reference canvas, keep a one-unit minimum size, and preserve immutable source layouts. Pointer cancellation restores the starting layout. These operations remain local and are not persisted or applied to a server.


## TextDraw undo/redo history

The browser editor keeps a bounded timeline of up to 100 immutable snapshots by default (configurable up to 500). Successful saved property edits, element additions/removals, pointer drag/resize completions, and keyboard nudges are recorded; invalid intermediate form values and live pointer previews are not. Undo/redo restores both layout content and selected element, recording after undo truncates the redo branch, duplicate snapshots are skipped, and importing a new layout resets history. Ctrl/Cmd+Z undoes, Ctrl+Y or Ctrl/Cmd+Shift+Z redoes when focus is outside editable form controls and the TextDraw panel is active. The timeline is memory-only and is cleared by reload or a new import; no localStorage or server persistence is used.


## PostgreSQL TextDraw layout revisions

Migration 0016 and PostgresTextDrawLayoutRevisionStore provide append-only TextDraw layout persistence. Each revision is scoped to an exact server instance, project, and layout ID; the normalized JSONB snapshot receives a canonical SHA-256 hash checked whenever a row is read. The database trigger rejects UPDATE, DELETE, and TRUNCATE. Source request IDs are idempotent, and transaction advisory locks serialize concurrent writes per layout. Every new revision must extend the current head; restoring an older design appends a new revision containing the restored layout rather than changing history. Reads include exact revision lookup, latest revision, bounded per-layout history, and latest revision per layout in a project.

This store is exposed through the authenticated host-admin gateway. Each route rechecks a host-injected authorizer for the exact scope and dedicated `textdraw.manage` permission. POST accepts only source request ID, optional parent revision ID, and layout; server instance is taken from the URL and `createdBy` is derived from the authenticated principal. Writes are CSRF-protected by the existing host-authentication contract. The browser panel now wires these endpoints to load/save/history/compare/restore operations. Restore appends selected historical content against the latest head. If the head changes, the API returns HTTP 409 and the dashboard keeps the user's local draft until an explicit rebase. No native SA-MP/open.mp conversion, adapter capability negotiation, approval-gated apply, or live-server TextDraw mutation is included.

## TextDraw native compilation plan

The core exports `compileTextDrawLayout` and a strict `TextDrawNativeAdapterCapabilities` profile. It verifies the requested global/player scope, per-scope count limits, font set, text/letter-size bounds, box/background/proportional support, and outline/shadow maximums. The output is an immutable plan with ordered elements, alignment values 1/2/3, and Pawn RGBA `0xRRGGBBAA` colors. The compiler does not execute native calls.

Native coordinates are never guessed from the editor's visual `rect`. Every adapter must inject a synchronous geometry resolver for `TextDrawCreate` and `TextDrawTextSize` values because `TextDrawTextSize` has alignment-dependent coordinate semantics. Resolver outputs are range-checked. The current Pawn reference adapter does not yet implement or advertise TextDraw capability.

## Next TextDraw integration step

Implement and verify a separate geometry resolver for each supported runtime, starting with exact SA-MP/open.mp scripting semantics. Add conformance coverage for alignment anchors, box origin, global/player lifetime and limits, and client-version differences. Only after those adapters are proven should a separate approval-gated worker execute native create/update/destroy operations and audit every live change.
