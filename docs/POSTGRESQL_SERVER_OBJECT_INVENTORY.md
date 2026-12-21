# PostgreSQL Server-Object Inventory and Lifecycle

> Language: English | Bahasa Indonesia (id/POSTGRESQL_SERVER_OBJECT_INVENTORY.md) · Documentation index (INDEX.md)

## Scope

`PostgresMappingServerObjectInventoryStore` persists the lifecycle of **server-created mapping objects**. Each inventory entry is scoped by server/project/object ID, linked to an immutable mapping draft revision, and stores a hash-checked model/transform snapshot.

Migration: `0012_mapping_server_object_inventory.sql`.

The store remains adapter-agnostic. When supplied through `MappingPreviewEditOrchestratorOptions.serverObjectInventory`, `enqueueApprovedApplyAndTrack` connects approved `mapping.create_object` execution to this lifecycle: it persists `create_pending` before enqueueing, records `active` only after a matching successful terminal result, and records `outcome_unknown` when dispatch or confirmation is ambiguous. The legacy `enqueueApprovedApply` remains queue-only.

## Lifecycle

The store supports these transitions:

```text
create_pending -> active -> destroy_pending -> destroyed
                                      destroyed -> restore_pending -> active
pending operation -> outcome_unknown -> explicit reconciliation
create_pending -> not_created
```

- `requestCreate` records intent and the immutable source snapshot **before** an adapter create request is dispatched.
- `recordCreated` records the runtime object ID only after the adapter confirms creation.
- `recordCreateNotApplied` records a confirmed non-creation result.
- `requestDestroy` records destroy intent while retaining the last known runtime ID.
- `recordDestroyed` clears the runtime ID only after the adapter confirms destruction.
- `requestRestore` marks a destroyed object as awaiting recreation from its saved snapshot.
- `recordRestored` records the new runtime ID and increments the object's generation.
- `markOutcomeUnknown` preserves the last known runtime ID and remembers which pending operation became uncertain.
- `reconcileUnknown` requires an explicit operator decision and a reason. The allowed resolution depends on the operation that became uncertain.

Invalid transitions are rejected. A failed or timed-out worker must not be assumed to have created/destroyed/restored an object. The inventory status remains `outcome_unknown` until a trusted host has inspected the runtime and explicitly reconciled it.

## Revisions, integrity, and idempotency

The initial object snapshot must match the exact server/project-scoped mapping revision content and its canonical SHA-256 hash. The stored snapshot has its own canonical hash, checked every time it is read.

Every lifecycle mutation uses an operation ID unique within the server; stores a payload hash, actor, reason, previous/next status, revision, transform snapshot, runtime ID, and generation; and updates the current inventory row plus appends its event in one PostgreSQL transaction. Replaying the same operation ID/payload does not apply a second transition. Reusing an operation ID with different data is rejected.

The event table is append-only by application policy. Restrict the application database role to INSERT/SELECT for events and the minimum read/write privileges for the current-state table.

## Host authorization and wiring

Use `TrustedMappingServerObjectInventoryService` for host-facing reads and writes. It derives the actor from a host-authenticated principal and requires `mapping.objects.manage` for the exact server/project scope.

```ts
import {
  PostgresActorPermissionResolver,
  PostgresMappingServerObjectInventoryStore,
  ScopedMappingServerObjectInventoryAuthorizer,
  TrustedMappingServerObjectInventoryService
} from "samp-ai";

const store = new PostgresMappingServerObjectInventoryStore(pool);
const authorizer = new ScopedMappingServerObjectInventoryAuthorizer(
  new PostgresActorPermissionResolver(pool)
);
const inventory = new TrustedMappingServerObjectInventoryService(store, authorizer);

// Persist intent before dispatching the adapter create operation.
await inventory.requestCreate(principal, {
  serverInstanceId: "roleplay-server",
  projectId: "hospital",
  objectId: "hospital-wall-01",
  operationId: "hospital-wall-create-request-01",
  reason: "Record approved server-object creation intent.",
  revisionId,
  snapshot: {
    objectId: "hospital-wall-01",
    modelId: 19377,
    position: { x: 101, y: 202, z: 5 },
    rotation: { x: 0, y: 0, z: 90 },
    interiorId: 0,
    virtualWorldId: 0
  }
});

// After a confirmed adapter result, record the runtime ID.
await inventory.recordCreated(principal, {
  serverInstanceId: "roleplay-server",
  projectId: "hospital",
  objectId: "hospital-wall-01",
  operationId: "hospital-wall-create-result-01",
  reason: "Adapter confirmed object creation.",
  runtimeObjectId
});
```

The principal must come from trusted host authentication. Do not accept `actorId`, server scope, permission claims, or runtime results from model output.

## Approved apply integration

`enqueueApprovedApplyAndTrack` requires a configured inventory port and the same trusted `ExecutionContext` and approval receipt as the queue-only method. It validates terminal task identity, result schema, object/project/model identity, global scope, runtime object ID, and transform against the immutable approved revision. An existing `active` entry is returned without redispatch; an existing `outcome_unknown` entry is also returned without automatic retry. Operators must inspect the runtime and explicitly reconcile uncertain results. This coordinator does not create an exactly-once guarantee across PostgreSQL and a game-server side effect; use a shared durable adapter queue for multi-worker deployments.

## Full game-server restart observation

A full game-server process restart invalidates every native runtime object handle from the previous process. A trusted host can record the new process incarnation through `TrustedMappingServerObjectInventoryService.recordServerRestart`. The host must generate a fresh UUID for that process incarnation and call this only after independently confirming that the new process is running. Never accept a restart ID or restart claim from model output or an adapter task result.

The operation is scoped to one server/project and requires the host-authenticated actor's `mapping.objects.manage` permission. PostgreSQL records one idempotent restart marker and per-object lifecycle events in a single transaction:

- `active` objects become `missing_after_restart`; old runtime IDs are cleared from current state and retained only in audit history.
- Pending `create_pending`, `destroy_pending`, and `restore_pending` operations become `outcome_unknown`.
- Existing `outcome_unknown` records remain uncertain and have any stale runtime ID cleared. The original pending operation type is preserved.
- Already `destroyed`, `not_created`, or `missing_after_restart` objects remain unchanged.

The inventory scope is locked while restart reconciliation runs, preventing concurrent lifecycle transitions from racing the snapshot. Replaying the same runtime-instance UUID and metadata is idempotent; reusing it with different actor/reason data is rejected. The operation does not recreate objects or automatically enqueue restore actions. A separate host-reviewed and approved recreation workflow remains necessary for `missing_after_restart` objects. Do not automatically retry operations marked `outcome_unknown`.

Migration: `0013_mapping_server_restart_reconciliation.sql`.

## Approved recreation after a full server restart

An object marked `missing_after_restart` can be recreated only through a separate, explicit two-person approval flow. It is not eligible for the ordinary `requestRestore` path, which remains restricted to objects previously marked `destroyed`.

1. The trusted caller invokes `MappingPreviewEditOrchestrator.requestRecreationApproval` for one inventory object. The coordinator reloads the immutable revision, verifies exact server/project scope and snapshot identity, requires `mapping.apply` and `mapping.objects.manage`, and creates an approval request with tool ID `mapping.recreate_after_restart`, revision ID, content hash, scope, and requester identity.
2. A distinct reviewer approves through the trusted `Ed25519ApprovalAuthority`. The signed receipt is tied to that approval request, revision, content hash, server, project, and recreation tool. `PermissionEngine` and the approval authority verify the stored approved decision, reviewer separation, signature, key trust/revocation state, and receipt expiry before any inventory transition or adapter task is created.
3. `enqueueApprovedRecreationAndTrack` persists a `recreation_approved` inventory event and changes `missing_after_restart` to `restore_pending` before dispatch. The event stores the approval request ID, receipt ID, and reviewer identity. The Pawn reference adapter recreates only global objects (interior 0 / virtual world 0).
4. The record becomes `active` only after a matching successful terminal adapter receipt confirms the object ID, project, model, transform, global scope, and new runtime object ID.

The PostgreSQL transition is idempotent and only accepts `missing_after_restart`; it cannot be used to recreate an active, destroyed, or uncertain object. A replay with conflicting approval evidence is rejected. If dispatch or its terminal receipt is ambiguous, the record moves to `outcome_unknown`; the coordinator never automatically retries a potentially completed native restore. An operator must inspect the live server and explicitly reconcile the result before another action.

Migration: `0014_mapping_server_object_recreation_approvals.sql`.

This flow records approval evidence and enforces reviewer separation, but it does not claim exactly-once execution across PostgreSQL and the game server. No production reviewer UI or public administration endpoint is included.

## Current limitations

- The Pawn reference adapter exposes `mapping.create_object`, `mapping.adopt_object`, `mapping.destroy_object`, and `mapping.restore_object`. Create/destroy/restore are non-idempotent with manual compensation; adoption is an explicit idempotent registry operation after runtime ID/model/transform checks against the durable snapshot. Destroy/restore still require host orchestration around inventory lifecycle transitions.
- Tracked approved apply is optional and requires a configured inventory store. It does not provide exactly-once native execution; ambiguous results require manual runtime inspection and reconciliation.
- A runtime object ID is adapter-specific and can become invalid after a filterscript reload or game-server restart. After a filterscript reload, the Pawn reference adapter now supports explicit `mapping.adopt_object` requests from a trusted host using the durable snapshot; it verifies runtime ID, model, position, and rotation before rebuilding its process-local registry. This is a guarded consistency check, not proof of ownership if another script creates an indistinguishable object with a reused handle. A full game-server restart removes native objects and requires a separate host-reviewed recreation workflow; old numeric IDs must not be reused automatically.
- This inventory is for server-created objects. Native GTA world removals via `RemoveBuildingForPlayer` remain player/session scoped and are not exactly restorable; see [Native GTA World Objects](NATIVE_WORLD_OBJECTS.md).
- No public HTTP API, dashboard, production identity provider, or automatic compensation executor is included.
