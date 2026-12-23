# Roadmap

This roadmap prioritizes a safe, testable end-to-end path before adding more adapters and autonomous behavior.

## Phase 0 — Project foundation
- [x] Create project overview and initial design documents.
- [ ] Choose a license.
- [x] Select TypeScript on Node.js 22+ for the standalone core; keep server adapters language-independent.
- [ ] Agree on protocol naming, versioning, and schema tooling.
- [ ] Set up contribution guidelines, code of conduct, and security reporting.

## Phase 1 — Protocol and test harness
- [ ] Define JSON Schemas for message envelopes, coordinates, capabilities, drafts, operations, approvals, execution results, and extension packages.
- [x] Add initial extension manifest, skill, and tool-binding schemas.
- [x] Add machine-readable schemas for protocol messages, adapter handshake, and coordinates.
- [x] Add TypeScript protocol validator and valid/invalid message tests.
- [x] Add CI workflow for TypeScript type-checking, unit tests, and build.
- [x] Add pinned-toolchain Pawn compilation for SA-MP/open.mp and tag-triggered GitHub Release packaging.
- [x] Add reusable JSON Schema validation for extension schemas.
- [x] Add an adapter registry that binds hello messages to authenticated identities, tracks capabilities, and expires stale registrations.
- [x] Add an initial authenticated HTTP gateway for adapter hello, heartbeat, inspection, and disconnect.
- [x] Add a typed adapter action registry and task queue with idempotency keys, leases, schema-validated results, non-idempotent retry protection, and optional single-process atomic file persistence.
- [x] Build a deterministic mock adapter that simulates player state, anchors, markers, server objects, native-world removal directives, and injected failures.
- [ ] Add contract tests so every adapter must pass the same protocol suite.
- [x] Add initial registry, permission, execution, and declarative extension-loader tests.
- [x] Add mock-adapter task execution tests for mapping CRUD, context, anchors, markers, native directives, replay, and failures.
- [x] Add Pawn action-contract tests for advertised capabilities, payload/result schemas, and non-idempotent mutation policy.

**Exit condition:** a mock server can connect, advertise capabilities, receive a validated draft, and return deterministic execution results.

## Phase 2 — Minimal AI Core
- [x] Define provider-neutral model and tool-call contracts.
- [x] Add a bounded agent loop with a conversation-store interface.
- [x] Add an optional OpenAI Responses API provider adapter with injected fetch for testing.
- [ ] Add another cloud or local model provider to verify provider portability.
- [x] Add optional PostgreSQL conversation/session storage with server/actor/project/session isolation, transactional append batches, bounded retention, and exact-scope deletion.
- [x] Serialize complete AgentRunner turns by conversation scope using FIFO in-memory locks and cross-process PostgreSQL session advisory locks.
- [x] Add an in-memory tool registry with capability metadata.
- [x] Add permission, autonomy, and approval-verifier gates for tool execution.
- [x] Add a trusted execution-context factory backed by actor/policy resolvers and adapter capabilities.
- [x] Add tool input/output validation, timeouts, and optional audit events.
- [x] Integrate provider-specific Responses API function-call and function-output mapping.
- [x] Add a host-side Ed25519 mapping approval issuer/verifier with trusted reviewer resolution, self-approval protection, expiry, exact revision binding, and key revocation checks. Production identity provider and reviewer UI remain host responsibilities.
- [x] Add a trusted rejection decision service and transactional PostgreSQL approval decision audit with bounded history lookup and migration backfill.
- [x] Add a trusted, read-only approval review query service for scoped request queues and decision history; keep reviewer identity host-resolved and omit raw signature bytes from query views.
- [x] Add PostgreSQL-scoped actor permission grants/resolution, host-authorized grant administration, and transactional append-only grant/revocation audit events.
- [x] Persist server/project autonomy modes and bounded tool allowlists with project override precedence, safe `draft_only` fallback, and transactional policy audit.
- [x] Add a PostgreSQL audit sink for tool lifecycle events.
- [x] Add in-memory skill lifecycle: candidate → maintainer review → server-owner enablement.
- [x] Enforce per-skill tool allowlists through a dedicated dispatcher.
- [x] Add bounded steps/tool calls, time budget, and cancellation propagation to tool handlers.
- [x] Add PostgreSQL provider/model token and cost budgets with pre-call reservations, provider usage settlement, UTC daily/monthly limits, and conservative handling for missing usage metadata.
- [x] Add host-authorized provider budget administration using scoped actor permission and append-only before/after policy audit in the same PostgreSQL transaction.

**Exit condition:** AI can discuss a request, ask clarifying questions, produce a structured plan, and cannot apply it without approval.

## Phase 3 — First open.mp adapter (Pawn)
- [x] Add authenticated HTTP task claim, lease renewal, and result submission routes.
- [x] Add optional atomic file-backed task snapshots and conservative restart recovery for leased tasks (single core process only).
- [x] Add optional atomic file snapshots for adapter metadata and SHA-256 bearer-token digests; restored adapters must reconnect (single core process only).
- [x] Add an optional PostgreSQL-backed asynchronous task queue with transactional enqueue, idempotency constraints, concurrent claims, lease renewal, and result completion.
- [x] Add a PostgreSQL worker operation ledger that persists non-idempotent operation intent/results and fences unfinished operations by worker session (at-most-once attempt; uncertain outcomes require manual inspection).
- [x] Add live PostgreSQL integration tests and a PostgreSQL 16 CI service job for task/ledger migrations, idempotency, advisory-lock capacity, concurrent claims, lease recovery, and gateway flow.
- [x] Implement a shared PostgreSQL adapter registry with database-clock heartbeat checks and multi-instance visibility.
- [x] Implement PostgreSQL bearer credential storage with digest-only persistence, revocation, and transactional token rotation.
- [x] Verify the shared registry/credential live integration tests on the PR #8 CI run.
- [x] Add PostgreSQL storage for immutable mapping revisions, scoped approval requests/decisions, external receipt persistence, and tool audit events.
- [x] Verify migration 0004 and mapping/approval/audit live integration tests on the PR #9 CI run (15/15 PostgreSQL live tests passed on run #50517701819).
- [x] Add a Pawn reference filterscript for authenticated hello, task polling, heartbeat, result submission, player-state reads, global object creation, session-bound per-player previews, and interactive preview editing (runtime compilation/live validation remains open).
- [ ] Compile and connect the Pawn reference adapter to a real SA-MP/open.mp server with the documented HTTPS/JSON dependencies.
- [x] Report server/runtime metadata and the six implemented Pawn capabilities in the handshake.
- [x] Capture online player position, facing direction, interior, virtual-world context, and connection-session ID in the Pawn reference adapter.
- [x] Capture interior and virtual-world context where available.
- [x] Create and clean up one private per-player preview object, guarded by player connection-session and preview IDs.
- [x] Start the native player-object editor without blocking the task queue; capture completed/cancelled edit state and transforms through a separate read action.
- [ ] Implement production-grade bounded object creation / deletion queues.
- [x] Add a first bounded Pawn global-object create action for interior 0 / virtual world 0.
- [ ] Implement per-player native-world removal directives with session deduplication.
- [ ] Return per-operation and per-player-session results.

**Exit condition:** an admin can mark an anchor, request a small mapping draft, preview it, approve it, and apply it without blocking the server tick. A native-world removal request must clearly disclose its player scope and undo limitations.

## Phase 4 — Mapping MVP
- [ ] Build a curated object catalog with provenance, including a native-map object index where licensing and source data permit.
- [x] Add a host-supplied mapping catalog port and catalog-backed draft validator; keep actual model entries and provenance host-curated.
- [x] Support anchor-relative linear/grid layouts, local offsets, heading-aware rotation, spacing, and grid snapping.
- [x] Support declarative object groups and reusable templates with anchor-relative expansion and catalog-validated draft output.
- [x] Persist mapping template revisions by server/project scope in PostgreSQL; require explicit publication and support audited deprecation.
- [x] Validate model IDs against a host-supplied catalog, coordinate ranges, transforms, object limits, scopes, and duplicate placements.
- [x] Add a first per-player preview/ghost-object path supported by the Pawn adapter.
- [x] Let an authorized reviewer move/rotate a private preview using the native object editor; keep the edited transform as a draft until a separate approval step.
- [x] Add core orchestration with bounded edit-result polling, session/preview binding, draft revision creation on completion only, and an explicit approval gate before global apply.
- [x] Add PostgreSQL server-created object inventory, revision-bound snapshots, lifecycle events, operation idempotency, and explicit outcome-unknown reconciliation.
- [x] Add guarded Pawn reference `mapping.destroy_object` / `mapping.restore_object` primitives with logical/project/runtime identity checks, snapshot verification, and explicit uncertain-outcome failures.
- [x] Wire inventory lifecycle to approved adapter execution through tracked approved apply; ambiguous outcomes remain `outcome_unknown` and are not retried automatically.
- [x] Add explicit host-driven re-adoption of existing global objects after a filterscript reload, guarded by runtime ID, model, position, and rotation checks.
- [x] Add host-authorized full-server restart observation: invalidate old runtime handles, preserve per-object audit events, and fence pending operations as outcome_unknown.
- [x] Add a two-person, Ed25519-verified recreation workflow for `missing_after_restart` objects, with reviewer evidence stored in PostgreSQL and ambiguous restore outcomes fenced as `outcome_unknown`.
- [x] Add a framework-independent trusted host control-plane service that composes approval review/decisions and server-object inventory operations.
- [x] Add a Node.js host-admin HTTP gateway with an injected human-authentication principal, strict route/body allowlists, and an explicit CSRF enforcement contract; production identity provider, session middleware, CSRF implementation, rate limiting, and reviewer UI remain host responsibilities.
- [x] Add a PostgreSQL host-admin session store with hashed opaque credentials, expiry/idle timeout, revocation/rotation audit, cookie authenticator, and Origin/CSRF checks.
- [x] Add a provider-neutral OIDC Authorization Code + PKCE login service with encrypted one-time transaction cookies, validated ID-token claims, and a mandatory host account policy.
- [x] Mount OIDC login-start and registered callback routes into the existing host-admin HTTP gateway; enforce configured callback origin/path, transaction-cookie uniqueness, separate Set-Cookie headers, and a same-origin post-login redirect.
- [x] Add CSRF-protected local host-admin logout that revokes the caller's token digest, enforces subject ownership, audits atomically, and clears session/CSRF cookies.
- [x] Add CSRF-protected sign-out-everywhere for the authenticated subject using transactional session revocation and per-session audit events.
- [x] Add a no-store host-admin session bootstrap endpoint that returns only the authenticated subject and exposes no browser credentials.
- [ ] Add provider-specific deployment examples, identity-provider account lifecycle/SSO logout integration, and a production reviewer dashboard; keep MFA and account policy in the identity provider/host.
- [ ] Add explicit native-world removal history and reconnect/proxy compensation workflows; never claim exact native restore without runtime support.

**Exit condition:** a small scene can be created, inspected, revised, approved, applied, and rolled back. Native-world operations expose their actual recovery status.

## Phase 5 — TextDraw MVP
- [x] Define a provider-neutral TextDraw screen-space contract on the documented 640x480 reference canvas, separately from world coordinates.
- [ ] Support global and player TextDraw capabilities exposed by the adapter.
- [ ] Generate HUD/menu layouts.
- [x] Add a read-only browser preview on the 640x480 canvas with selectable viewport aspect-ratio risk assessment.
- [x] Validate design-layer element bounds, overlap warnings, and bounded element counts in the provider-neutral core.
- [x] Define a capability-aware native compilation plan with strict scope/style limits and an injected adapter geometry resolver; do not infer native TextDrawSize coordinates from editor rectangles.
- [x] Add explicit adapter-authored native geometry binding sets, SHA-256 layout snapshot fingerprints, and exact adapter/runtime/scope/element-set checks; never infer native coordinates from editor rectangles.
- [x] Add a separate RCON-gated Pawn TextDraw probe for global/player create, left/center/right alignment, explicit TextSize calls, bounded display, log output, and deterministic cleanup; compile it for both CI targets.
- [x] Add run-scoped probe log correlation, a versioned evidence-report JSON Schema/template, and a verifier that checks the six global/player alignment cases, native argument/handle log matches, show requests, artifact SHA-256 hashes, and cleanup events.
- [x] Bind new runtime evidence reports to CI build provenance: source commit/hash, Pawn compiler version, exact generated compiler input, final AMX artifact, and hashed build manifest; preserve legacy report compatibility.
- [x] Add a log-derived evidence-report draft generator that reads one actual probe run, hashes existing screenshots/logs, validates report metadata, and leaves all visual verdicts for human review.
- [x] Add a six-case manual pixel-measurement schema and affine geometry calibration analyzer with screenshot/report binding, fit diagnostics, visual-review gating, and no production resolver activation.
- [ ] Run the probe on real SA-MP and open.mp servers and clients, capture screenshots, complete the human visual review fields, and verify box origin/alignment behavior before implementing production native operations.
- [ ] Implement verified runtime-specific SA-MP/open.mp geometry conversion plus approval-gated native TextDraw create/show/update/destroy operations, with conformance coverage for global/player limits and client-version behavior.
- [x] Add PostgreSQL-scoped immutable layout revisions with canonical hashes, idempotency, parent-chain checks, and append-only restore.

**Exit condition:** a TextDraw draft can be previewed privately, approved, applied, and restored.

## Phase 6 — Project memory and proactive assistant
- [ ] Store structured project requirements and approved decisions.
- [ ] Store anchor/object/UI relationships and revision summaries.
- [ ] Add event-driven suggestions.
- [ ] Add quiet hours, notification budgets, mute, and snooze.
- [ ] Add scheduled deterministic checks before using model calls.
- [ ] Add user-facing memory inspection and deletion controls.

**Exit condition:** the AI can resume a project accurately and make useful, non-repetitive suggestions without changing content on its own.

## Phase 7 — Additional adapters
- [ ] C++ adapter.
- [ ] TypeScript / JavaScript adapter.
- [ ] Rust adapter.
- [ ] Community adapter guide and compatibility test suite.

The protocol and conformance tests should lead; additional adapters should not introduce language-specific behavior into the core.

## Phase 8 — Dashboard and ecosystem
- [x] Initial same-origin reviewer workspace for the approval queue, decision history, project scope, and read-only server-object inspection.
- [x] Discover exact server/project scopes from active actor grants requiring both reviewer and object-inventory permissions; retain manual entry for server-wide grants.
- [x] Add a read-only conversation list and transcript for the authenticated actor, rechecking reviewer/inventory permissions on every request.
- [x] Add a read-only isometric mapping revision preview with immutable parent-revision comparison.
- [x] Add multi-object scene grouping by draft ID, latest-per-object selection, and per-object parent comparison.
- [x] Add a browser-only TextDraw visual preview with element inspection and overlap warnings.
- [x] Add a local-only TextDraw element editor for geometry/style, real-time validation, add/remove controls, and JSON export.
- [x] Add direct canvas selection, drag movement, eight-handle resizing, and keyboard nudging on the 640x480 design plane.
- [x] Add a bounded local undo/redo timeline for geometry, text/style edits, and element add/remove operations.
- [x] Persist layouts as immutable PostgreSQL revisions with bounded history reads and append-only restore.
- [x] Add authenticated host-admin TextDraw layout save/load/history routes with exact-scope `textdraw.manage` authorization, CSRF-protected writes, principal-derived creator identity, and stale-parent conflict responses.
- [x] Wire the browser TextDraw editor to host-admin save/load/history, revision comparison, restore-as-new-revision, and explicit conflict rebase.
- [x] Add the pure TypeScript native compilation-plan contract and capability validation; no native calls are made by the plan builder.
- [ ] Add adapter-specific geometry and native operation implementations with conformance tests; keep live apply approval-gated and auditable. Add unified audit exploration as a separate control-plane step.
- [ ] Dynamic skill and typed-tool registry that is not limited to mapping/TextDraw.
- [ ] AI-generated declarative skill candidates, mock evaluation runner, package diff, and maintainer review flow.
- [ ] Extension manager and manifest format for community skills, tools, adapters, providers, catalogs, and UI components.
- [ ] Per-extension permission, dependency, compatibility, and data-access review.
- [ ] Provider configuration UI.
- [ ] Template library for mapping and TextDraw.
- [ ] Import/export tools for supported mapping formats.
- [ ] Additional domain skills such as diagnostics, project/code assistance, database planning, gameplay design, testing, documentation.

## Long-term scope

Mapping and TextDraw are the first end-to-end use cases, not permanent limits on the assistant. The extension system should make it possible to add new domains without rewriting the AI core. See [Extensibility and AI Autonomy](EXTENSIBILITY_AND_AUTONOMY.md) and [Self-Expanding Skills](SELF_EXPANDING_SKILLS.md).

## Non-goals for the first MVP

- Arbitrary Pawn/C++ source generation followed by automatic execution.
- Unrestricted shell, filesystem, or production database access.
- Autonomous publishing or destructive changes without approval.
- Promising exact world surface placement when an adapter cannot measure a surface hit.
- Promising immediate exact undo for native-world removal through an API that does not provide a restore operation.
- Supporting every language before one end-to-end adapter is reliable.

## Definition of done for a feature

A feature is not complete until it has:
1. protocol/schema documentation;
2. authorization and validation rules;
3. adapter capability behavior and graceful fallback;
4. tests, including failure cases;
5. user-facing documentation;
6. clear preview / audit behavior for mutating actions.

## Documentation languages

- [x] Add English and Bahasa Indonesia documentation indexes and language selector.
- [x] Link localized Markdown pages with their counterpart and documentation index.
- [ ] Add further languages when translations are reviewed and maintained.
