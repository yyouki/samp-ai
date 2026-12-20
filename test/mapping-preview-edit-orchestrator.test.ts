import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AdapterActionRegistry,
  AdapterRegistry,
  AdapterTaskQueue,
  InMemoryMappingDraftRevisionStore,
  JsonSchemaValidator,
  MAPPING_APPLY_APPROVAL_TOOL_ID,
  MAPPING_RECREATE_APPROVAL_TOOL_ID,
  MappingPreviewEditOrchestrator,
  MockGameAdapter,
  MOCK_GAME_ADAPTER_CAPABILITIES,
  PermissionEngine,
  ProtocolValidator,
  createDefaultSchemaValidator,
  registerMockGameActions,
  registerMockGameAdapter,
  MappingDraftValidator,
  InMemoryMappingObjectCatalog
} from "../src/index.js";
import type {
  AdapterTaskWaiter,
  MappingDraftContent,
  MappingDraftRevision,
  MappingDraftValidatorPort,
  MappingServerObjectInventoryPort,
  MappingServerObjectInventoryRecord
} from "../src/index.js";
import type { ApprovalReceipt, ExecutionContext } from "../src/shared/contracts.js";

const SERVER_ID = "mapping-editor-server";
const ADAPTER_ID = "sampai-mock";
const PLAYER_ID = 7;
const SESSION_ID = "player-7-session-001";

function createHarness(
  editOutcome: "completed" | "cancelled" | "editing" | "not_found" = "completed",
  draftValidator?: MappingDraftValidatorPort,
  serverObjectInventory?: MappingServerObjectInventoryPort,
  loseCreateReceipt = false,
  loseRestoreReceipt = false
) {
  const adapters = new AdapterRegistry(
    new ProtocolValidator(createDefaultSchemaValidator())
  );
  registerMockGameAdapter(adapters, SERVER_ID, ADAPTER_ID);

  const actions = new AdapterActionRegistry();
  registerMockGameActions(actions);
  const queue = new AdapterTaskQueue(adapters, actions, new JsonSchemaValidator());
  const adapter = new MockGameAdapter(queue, SERVER_ID, ADAPTER_ID);

  adapter.setPlayerState({
    player_id: PLAYER_ID,
    session_id: SESSION_ID,
    position: { x: 100, y: 200, z: 5 },
    facing: 180,
    interior_id: 0,
    virtual_world_id: 0
  });

  // The editor must operate on an already-created private preview.
  queue.enqueue({
    serverInstanceId: SERVER_ID,
    adapterId: ADAPTER_ID,
    actionId: "mapping.preview_player_object",
    idempotencyKey: "seed-preview-task-0001",
    payload: {
      preview_id: "preview-hospital-wall-01",
      project_id: "hospital",
      player_id: PLAYER_ID,
      player_session_id: SESSION_ID,
      model_id: 19377,
      position: { x: 101, y: 201, z: 5 },
      rotation: { x: 0, y: 0, z: 90 }
    }
  });
  assert.equal(adapter.processNext()?.state, "succeeded");

  let waiterCalls = 0;
  const waiter: AdapterTaskWaiter = {
    async waitForTerminalTask(taskQueue, taskId, serverInstanceId) {
      waiterCalls += 1;
      const before = taskQueue.getTask(taskId, serverInstanceId);
      const processed = adapter.processNext();
      assert.ok(processed, "the mock adapter should process the queued task");
      if (processed.actionId === "mapping.create_object" && loseCreateReceipt) {
        throw new Error("simulated terminal receipt loss after the create side effect");
      }
      if (processed.actionId === "mapping.restore_object" && loseRestoreReceipt) {
        throw new Error("simulated terminal receipt loss after the restore side effect");
      }
      if (processed.actionId === "mapping.begin_player_preview_edit") {
        if (editOutcome === "completed" || editOutcome === "cancelled") {
          const accepted = adapter.finishPlayerPreviewEdit(
            PLAYER_ID,
            "preview-hospital-wall-01",
            SESSION_ID,
            {
              position: { x: 108.5, y: 204.25, z: 5.5 },
              rotation: { x: 0, y: 0, z: 92 }
            },
            editOutcome === "cancelled"
          );
          assert.equal(accepted, true);
        } else if (editOutcome === "not_found") {
          adapter.disconnectPlayer(PLAYER_ID);
        }
      }
      const after = taskQueue.getTask(taskId, serverInstanceId);
      assert.notEqual(before.state, "succeeded");
      return after;
    }
  };

  const revisionStore = new InMemoryMappingDraftRevisionStore();
  const approvalRequests: Array<{
    requestId: string;
    toolId: string;
    revisionId: string;
    draftHash: string;
    serverInstanceId: string;
    projectId: string;
    requestedBy: string;
  }> = [];
  const approvalPort = {
    async requestApproval(input: (typeof approvalRequests)[number]) {
      approvalRequests.push(input);
      return { approvalRequestId: "approval-request-0001" };
    }
  };

  const verifiedApprovals: ApprovalReceipt[] = [];
  const permissionEngine = new PermissionEngine({
    async verify(receipt, target) {
      verifiedApprovals.push(receipt);
      return (receipt.toolId === MAPPING_APPLY_APPROVAL_TOOL_ID ||
          receipt.toolId === MAPPING_RECREATE_APPROVAL_TOOL_ID) &&
        receipt.toolId === target.toolId &&
        receipt.draftHash === target.draftHash &&
        receipt.serverInstanceId === target.serverInstanceId &&
        receipt.projectId === target.projectId &&
        (receipt.revisionId === undefined || receipt.revisionId === target.revisionId);
    }
  });

  const orchestrator = new MappingPreviewEditOrchestrator(
    queue,
    actions,
    new JsonSchemaValidator(),
    permissionEngine,
    revisionStore,
    approvalPort,
    {
      pollIntervalMs: 0,
      maxPolls: 2,
      taskTimeoutMs: 1000,
      taskWaiter: waiter,
      ...(draftValidator ? { draftValidator } : {}),
      ...(serverObjectInventory ? { serverObjectInventory } : {})
    }
  );

  const context: ExecutionContext = {
    actor: {
      id: "admin-reviewer-01",
      permissions: ["mapping.edit", "mapping.apply", "mapping.objects.manage"]
    },
    serverInstanceId: SERVER_ID,
    projectId: "hospital",
    adapterCapabilities: [...MOCK_GAME_ADAPTER_CAPABILITIES],
    autonomy: "apply_with_approval"
  };

  const draft: MappingDraftContent = {
    draftId: "hospital-draft-01",
    projectId: "hospital",
    objectId: "hospital-wall-01",
    modelId: 19377,
    position: { x: 101, y: 201, z: 5 },
    rotation: { x: 0, y: 0, z: 90 },
    interiorId: 0,
    virtualWorldId: 0
  };

  return {
    adapter,
    queue,
    orchestrator,
    revisionStore,
    approvalRequests,
    verifiedApprovals,
    context,
    draft,
    get waiterCalls() { return waiterCalls; }
  };
}


function createTestInventory() {
  let current: MappingServerObjectInventoryRecord | undefined;
  const events: string[] = [];
  const approvalEvidence: Array<{ approvalRequestId: string; approvalId: string; approvedBy: string }> = [];
  const port = {
    async getObject(scope: { serverInstanceId: string; projectId: string }, objectId: string) {
      if (
        current?.serverInstanceId !== scope.serverInstanceId ||
        current?.projectId !== scope.projectId ||
        current?.objectId !== objectId
      ) return undefined;
      return current ? structuredClone(current) : undefined;
    },
    async requestCreate(input: Parameters<MappingServerObjectInventoryPort["requestCreate"]>[0]) {
      events.push("requestCreate");
      if (current) return structuredClone(current);
      const now = new Date().toISOString();
      current = {
        serverInstanceId: input.serverInstanceId,
        projectId: input.projectId,
        objectId: input.objectId,
        revisionId: input.revisionId,
        snapshot: structuredClone(input.snapshot),
        status: "create_pending",
        generation: 1,
        createdBy: input.actorId,
        createdAt: now,
        updatedBy: input.actorId,
        updatedAt: now,
        lastOperationId: input.operationId
      };
      return structuredClone(current);
    },
    async requestRecreateAfterRestart(
      input: Parameters<MappingServerObjectInventoryPort["requestRecreateAfterRestart"]>[0]
    ) {
      events.push("requestRecreateAfterRestart");
      if (!current || current.status !== "missing_after_restart") {
        throw new Error("requestRecreateAfterRestart requires missing_after_restart");
      }
      current = {
        ...current,
        status: "restore_pending",
        runtimeObjectId: undefined,
        updatedBy: input.actorId,
        updatedAt: new Date().toISOString(),
        lastOperationId: input.operationId
      };
      approvalEvidence.push({
        approvalRequestId: input.approvalRequestId,
        approvalId: input.approvalId,
        approvedBy: input.approvedBy
      });
      return structuredClone(current);
    },
    async recordRestored(input: Parameters<MappingServerObjectInventoryPort["recordRestored"]>[0]) {
      events.push("recordRestored");
      if (!current || current.status !== "restore_pending") {
        throw new Error("recordRestored requires restore_pending");
      }
      current = {
        ...current,
        status: "active",
        runtimeObjectId: input.runtimeObjectId,
        generation: current.generation + 1,
        updatedBy: input.actorId,
        updatedAt: new Date().toISOString(),
        lastOperationId: input.operationId
      };
      return structuredClone(current);
    },
    async recordCreated(input: Parameters<MappingServerObjectInventoryPort["recordCreated"]>[0]) {
      events.push("recordCreated");
      if (!current || current.status !== "create_pending") {
        throw new Error("recordCreated requires create_pending");
      }
      current = {
        ...current,
        status: "active",
        runtimeObjectId: input.runtimeObjectId,
        updatedBy: input.actorId,
        updatedAt: new Date().toISOString(),
        lastOperationId: input.operationId
      };
      return structuredClone(current);
    },
    async markOutcomeUnknown(input: Parameters<MappingServerObjectInventoryPort["markOutcomeUnknown"]>[0]) {
      events.push("markOutcomeUnknown");
      if (!current || (current.status !== "create_pending" && current.status !== "restore_pending")) {
        throw new Error("markOutcomeUnknown requires a pending create or restore");
      }
      const unknownFromStatus = current.status;
      current = {
        ...current,
        status: "outcome_unknown",
        unknownFromStatus,
        updatedBy: input.actorId,
        updatedAt: new Date().toISOString(),
        lastOperationId: input.operationId
      };
      return structuredClone(current);
    }
  };
  return {
    port: port as unknown as MappingServerObjectInventoryPort,
    events,
    approvalEvidence,
    setRecord(record: MappingServerObjectInventoryRecord) { current = structuredClone(record); },
    get record() { return current ? structuredClone(current) : undefined; }
  };
}

function createApproval(
  context: ExecutionContext,
  draftHash: string
): ApprovalReceipt {
  return {
    approvalId: "approval-receipt-0001",
    approvedBy: "second-admin-02",
    toolId: MAPPING_APPLY_APPROVAL_TOOL_ID,
    draftHash,
    serverInstanceId: context.serverInstanceId,
    ...(context.projectId ? { projectId: context.projectId } : {}),
    issuedAt: new Date().toISOString(),
    signature: "test-signature-from-approval-service"
  };
}

function createRecreationApproval(
  context: ExecutionContext,
  draftHash: string,
  revisionId: string,
  approvalRequestId: string
): ApprovalReceipt {
  return {
    approvalId: "d9999999-9999-4999-8999-999999999999",
    approvalRequestId,
    revisionId,
    keyId: "mapping-approval-key-01",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    approvedBy: "second-admin-02",
    toolId: MAPPING_RECREATE_APPROVAL_TOOL_ID,
    draftHash,
    serverInstanceId: context.serverInstanceId,
    ...(context.projectId ? { projectId: context.projectId } : {}),
    issuedAt: new Date().toISOString(),
    signature: "test-ed25519-recreation-receipt"
  };
}

function asMissingAfterRestartRecord(
  context: ExecutionContext,
  revision: MappingDraftRevision
): MappingServerObjectInventoryRecord {
  const now = new Date().toISOString();
  return {
    serverInstanceId: context.serverInstanceId,
    projectId: revision.projectId,
    objectId: revision.objectId,
    revisionId: revision.revisionId,
    snapshot: {
      objectId: revision.objectId,
      modelId: revision.modelId,
      position: structuredClone(revision.position),
      rotation: structuredClone(revision.rotation),
      interiorId: revision.interiorId,
      virtualWorldId: revision.virtualWorldId
    },
    status: "missing_after_restart",
    generation: 1,
    createdBy: "initial-mapper",
    createdAt: now,
    updatedBy: "restart-host",
    updatedAt: now,
    lastOperationId: "server-restart-event-0001"
  };
}

test("preview editor creates a revised draft, requests approval, and only then queues global apply", async () => {
  const harness = createHarness();
  const result = await harness.orchestrator.editPreview({
    context: harness.context,
    adapterId: ADAPTER_ID,
    requestId: "preview-edit-request-0001",
    previewId: "preview-hospital-wall-01",
    playerId: PLAYER_ID,
    playerSessionId: SESSION_ID,
    draft: harness.draft,
    parentRevisionId: "hospital-revision-0001"
  });

  assert.equal(result.status, "awaiting_approval");
  if (result.status !== "awaiting_approval") return;
  assert.deepEqual(result.revision.position, { x: 108.5, y: 204.25, z: 5.5 });
  assert.deepEqual(result.revision.rotation, { x: 0, y: 0, z: 92 });
  assert.equal(result.revision.parentRevisionId, "hospital-revision-0001");
  assert.equal(result.approvalRequestId, "approval-request-0001");
  assert.equal(harness.approvalRequests.length, 1);
  assert.equal(harness.approvalRequests[0]?.draftHash, result.revision.contentHash);

  // A completed preview edit is not automatically applied to the global world.
  assert.equal(harness.adapter.getObjects("hospital").length, 0);

  const applyTask = await harness.orchestrator.enqueueApprovedApply({
    context: harness.context,
    adapterId: ADAPTER_ID,
    revisionId: result.revision.revisionId,
    approval: createApproval(harness.context, result.revision.contentHash),
    operationId: "hospital-wall-apply-op-0001",
    idempotencyKey: "hospital-wall-apply-key-0001"
  });
  assert.equal(applyTask.state, "queued");
  assert.equal(harness.adapter.getObjects("hospital").length, 0);

  const applied = harness.adapter.processNext();
  assert.equal(applied?.state, "succeeded");
  assert.deepEqual(
    harness.adapter.getObjects("hospital")[0]?.position,
    { x: 108.5, y: 204.25, z: 5.5 }
  );
  assert.equal(harness.verifiedApprovals.length, 1);
});


test("tracked approved apply records create intent before dispatch and activates only a matching terminal result", async () => {
  const inventory = createTestInventory();
  const harness = createHarness("completed", undefined, inventory.port);
  const revision = await harness.revisionStore.createRevision({
    serverInstanceId: harness.context.serverInstanceId,
    sourceRequestId: "tracked-apply-revision-0001",
    createdBy: harness.context.actor.id,
    content: harness.draft
  });

  const result = await harness.orchestrator.enqueueApprovedApplyAndTrack({
    context: harness.context,
    adapterId: ADAPTER_ID,
    revisionId: revision.revisionId,
    approval: createApproval(harness.context, revision.contentHash),
    operationId: "tracked-hospital-create-op-0001",
    idempotencyKey: "tracked-hospital-create-key-0001"
  });

  assert.equal(result.status, "active");
  assert.equal(result.runtimeObjectId, 1);
  assert.deepEqual(inventory.events, ["requestCreate", "recordCreated"]);
  assert.equal(harness.adapter.getObjects("hospital").length, 1);
});

test("lost terminal receipt marks the create outcome unknown and replay never dispatches a second create", async () => {
  const inventory = createTestInventory();
  const harness = createHarness("completed", undefined, inventory.port, true);
  const revision = await harness.revisionStore.createRevision({
    serverInstanceId: harness.context.serverInstanceId,
    sourceRequestId: "tracked-apply-lost-receipt-0001",
    createdBy: harness.context.actor.id,
    content: harness.draft
  });
  const input = {
    context: harness.context,
    adapterId: ADAPTER_ID,
    revisionId: revision.revisionId,
    approval: createApproval(harness.context, revision.contentHash),
    operationId: "tracked-hospital-unknown-op-0001",
    idempotencyKey: "tracked-hospital-unknown-key-0001"
  };

  const first = await harness.orchestrator.enqueueApprovedApplyAndTrack(input);
  assert.equal(first.status, "outcome_unknown");
  assert.equal(first.unknownFromStatus, "create_pending");
  assert.equal(harness.adapter.getObjects("hospital").length, 1);

  const replay = await harness.orchestrator.enqueueApprovedApplyAndTrack(input);
  assert.equal(replay.status, "outcome_unknown");
  assert.equal(harness.adapter.getObjects("hospital").length, 1);
  assert.deepEqual(inventory.events, ["requestCreate", "markOutcomeUnknown"]);
});

test("approved recreation requests approval for the exact missing revision and restores only after a bound receipt", async () => {
  const inventory = createTestInventory();
  const harness = createHarness("completed", undefined, inventory.port);
  const revision = await harness.revisionStore.createRevision({
    serverInstanceId: harness.context.serverInstanceId,
    sourceRequestId: "recreation-approved-revision-0001",
    createdBy: harness.context.actor.id,
    content: harness.draft
  });
  inventory.setRecord(asMissingAfterRestartRecord(harness.context, revision));

  const request = await harness.orchestrator.requestRecreationApproval({
    context: harness.context,
    objectId: revision.objectId,
    requestId: "recreation-approval-request-0001"
  });
  assert.equal(request.status, "awaiting_approval");
  assert.equal(request.revision.revisionId, revision.revisionId);
  assert.equal(request.approvalRequestId, "approval-request-0001");
  assert.equal(harness.approvalRequests.length, 1);
  assert.equal(harness.approvalRequests[0]?.toolId, MAPPING_RECREATE_APPROVAL_TOOL_ID);
  assert.equal(harness.approvalRequests[0]?.revisionId, revision.revisionId);
  assert.equal(harness.approvalRequests[0]?.draftHash, revision.contentHash);
  assert.equal(harness.approvalRequests[0]?.serverInstanceId, harness.context.serverInstanceId);
  assert.equal(harness.approvalRequests[0]?.projectId, revision.projectId);
  assert.equal(harness.approvalRequests[0]?.requestedBy, harness.context.actor.id);

  const restored = await harness.orchestrator.enqueueApprovedRecreationAndTrack({
    context: harness.context,
    adapterId: ADAPTER_ID,
    revisionId: revision.revisionId,
    approval: createRecreationApproval(
      harness.context, revision.contentHash, revision.revisionId, request.approvalRequestId
    ),
    operationId: "recreation-approved-operation-0001",
    idempotencyKey: "recreation-approved-task-key-0001"
  });
  assert.equal(restored.status, "active");
  assert.equal(restored.generation, 2);
  assert.equal(restored.runtimeObjectId, 1);
  assert.deepEqual(inventory.events, ["requestRecreateAfterRestart", "recordRestored"]);
  assert.deepEqual(inventory.approvalEvidence, [{
    approvalRequestId: request.approvalRequestId,
    approvalId: "d9999999-9999-4999-8999-999999999999",
    approvedBy: "second-admin-02"
  }]);
  assert.equal(harness.adapter.getObjects("hospital").length, 1);
  assert.equal(harness.verifiedApprovals.length, 1);
});

test("ordinary apply receipts cannot authorize restart recreation", async () => {
  const inventory = createTestInventory();
  const harness = createHarness("completed", undefined, inventory.port);
  const revision = await harness.revisionStore.createRevision({
    serverInstanceId: harness.context.serverInstanceId,
    sourceRequestId: "recreation-wrong-tool-revision-0001",
    createdBy: harness.context.actor.id,
    content: harness.draft
  });
  inventory.setRecord(asMissingAfterRestartRecord(harness.context, revision));
  await assert.rejects(
    harness.orchestrator.enqueueApprovedRecreationAndTrack({
      context: harness.context,
      adapterId: ADAPTER_ID,
      revisionId: revision.revisionId,
      approval: createApproval(harness.context, revision.contentHash),
      operationId: "recreation-wrong-tool-operation-0001",
      idempotencyKey: "recreation-wrong-tool-key-0001"
    }),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "APPROVAL_INVALID"
  );
  assert.deepEqual(inventory.events, []);
  assert.equal(harness.adapter.getObjects("hospital").length, 0);
});

test("recreation approval is unavailable for active or destroyed inventory entries", async () => {
  const inventory = createTestInventory();
  const harness = createHarness("completed", undefined, inventory.port);
  const revision = await harness.revisionStore.createRevision({
    serverInstanceId: harness.context.serverInstanceId,
    sourceRequestId: "recreation-active-revision-0001",
    createdBy: harness.context.actor.id,
    content: harness.draft
  });
  const missing = asMissingAfterRestartRecord(harness.context, revision);
  inventory.setRecord({ ...missing, status: "active", runtimeObjectId: 33 });
  await assert.rejects(
    harness.orchestrator.requestRecreationApproval({
      context: harness.context, objectId: revision.objectId, requestId: "recreation-active-request-0001"
    }),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "MAPPING_OBJECT_INVENTORY_STATE_CONFLICT"
  );
  inventory.setRecord({ ...missing, status: "destroyed" });
  await assert.rejects(
    harness.orchestrator.requestRecreationApproval({
      context: harness.context, objectId: revision.objectId, requestId: "recreation-destroyed-request-0001"
    }),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "MAPPING_OBJECT_INVENTORY_STATE_CONFLICT"
  );
  assert.equal(harness.approvalRequests.length, 0);
});

test("lost restore terminal receipt fences the object as unknown and replay never dispatches a second restore", async () => {
  const inventory = createTestInventory();
  const harness = createHarness("completed", undefined, inventory.port, false, true);
  const revision = await harness.revisionStore.createRevision({
    serverInstanceId: harness.context.serverInstanceId,
    sourceRequestId: "recreation-lost-receipt-revision-0001",
    createdBy: harness.context.actor.id,
    content: harness.draft
  });
  inventory.setRecord(asMissingAfterRestartRecord(harness.context, revision));
  const request = await harness.orchestrator.requestRecreationApproval({
    context: harness.context,
    objectId: revision.objectId,
    requestId: "recreation-lost-receipt-approval-0001"
  });
  const input = {
    context: harness.context,
    adapterId: ADAPTER_ID,
    revisionId: revision.revisionId,
    approval: createRecreationApproval(
      harness.context, revision.contentHash, revision.revisionId, request.approvalRequestId
    ),
    operationId: "recreation-lost-receipt-operation-0001",
    idempotencyKey: "recreation-lost-receipt-task-key-0001"
  };
  const first = await harness.orchestrator.enqueueApprovedRecreationAndTrack(input);
  assert.equal(first.status, "outcome_unknown");
  assert.equal(first.unknownFromStatus, "restore_pending");
  assert.equal(harness.adapter.getObjects("hospital").length, 1);

  const replay = await harness.orchestrator.enqueueApprovedRecreationAndTrack(input);
  assert.equal(replay.status, "outcome_unknown");
  assert.equal(harness.adapter.getObjects("hospital").length, 1);
  assert.deepEqual(inventory.events, ["requestRecreateAfterRestart", "markOutcomeUnknown"]);
  assert.equal(harness.verifiedApprovals.length, 2);
});

test("cancelled preview edits never create a draft revision or approval request", async () => {
  const harness = createHarness("cancelled");
  const result = await harness.orchestrator.editPreview({
    context: harness.context,
    adapterId: ADAPTER_ID,
    requestId: "preview-edit-cancel-0001",
    previewId: "preview-hospital-wall-01",
    playerId: PLAYER_ID,
    playerSessionId: SESSION_ID,
    draft: harness.draft
  });

  assert.equal(result.status, "cancelled");
  assert.equal(harness.approvalRequests.length, 0);
  assert.equal(harness.adapter.getObjects("hospital").length, 0);
});

test("preview edit polling is bounded and timeout cannot create a revision", async () => {
  const harness = createHarness("editing");
  const result = await harness.orchestrator.editPreview({
    context: harness.context,
    adapterId: ADAPTER_ID,
    requestId: "preview-edit-timeout-0001",
    previewId: "preview-hospital-wall-01",
    playerId: PLAYER_ID,
    playerSessionId: SESSION_ID,
    draft: harness.draft
  });

  assert.equal(result.status, "timed_out");
  if (result.status === "timed_out") assert.equal(result.polls, 2);
  assert.equal(harness.approvalRequests.length, 0);
  assert.equal(harness.adapter.getObjects("hospital").length, 0);
});

test("stale player sessions return not_found and do not request approval", async () => {
  const harness = createHarness("not_found");
  const result = await harness.orchestrator.editPreview({
    context: harness.context,
    adapterId: ADAPTER_ID,
    requestId: "preview-edit-stale-0001",
    previewId: "preview-hospital-wall-01",
    playerId: PLAYER_ID,
    playerSessionId: SESSION_ID,
    draft: harness.draft
  });

  assert.equal(result.status, "not_found");
  assert.equal(harness.approvalRequests.length, 0);
});

test("preview editing requires a trusted mapping.edit permission before enqueue", async () => {
  const harness = createHarness();
  const deniedContext: ExecutionContext = {
    ...harness.context,
    actor: { id: "readonly-user", permissions: ["mapping.view"] }
  };

  await assert.rejects(
    harness.orchestrator.editPreview({
      context: deniedContext,
      adapterId: ADAPTER_ID,
      requestId: "preview-edit-denied-0001",
      previewId: "preview-hospital-wall-01",
      playerId: PLAYER_ID,
      playerSessionId: SESSION_ID,
      draft: harness.draft
    }),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "PERMISSION_DENIED"
  );
  assert.equal(harness.approvalRequests.length, 0);
});

test("global apply rejects an approval receipt bound to another draft hash", async () => {
  const harness = createHarness();
  const result = await harness.orchestrator.editPreview({
    context: harness.context,
    adapterId: ADAPTER_ID,
    requestId: "preview-edit-bad-approval-0001",
    previewId: "preview-hospital-wall-01",
    playerId: PLAYER_ID,
    playerSessionId: SESSION_ID,
    draft: harness.draft
  });
  assert.equal(result.status, "awaiting_approval");
  if (result.status !== "awaiting_approval") return;

  await assert.rejects(
    harness.orchestrator.enqueueApprovedApply({
      context: harness.context,
      adapterId: ADAPTER_ID,
      revisionId: result.revision.revisionId,
      approval: createApproval(harness.context, "different-draft-hash"),
      operationId: "hospital-wall-invalid-apply-0001",
      idempotencyKey: "hospital-wall-invalid-apply-key-0001"
    }),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "APPROVAL_INVALID"
  );
  assert.equal(harness.adapter.getObjects("hospital").length, 0);
});

test("Pawn global apply refuses a revision that requires non-default world scoping", async () => {
  const harness = createHarness();
  const scopedDraft: MappingDraftContent = {
    ...harness.draft,
    interiorId: 3,
    virtualWorldId: 42
  };
  const result = await harness.orchestrator.editPreview({
    context: harness.context,
    adapterId: ADAPTER_ID,
    requestId: "preview-edit-scoped-draft-0001",
    previewId: "preview-hospital-wall-01",
    playerId: PLAYER_ID,
    playerSessionId: SESSION_ID,
    draft: scopedDraft
  });
  assert.equal(result.status, "awaiting_approval");
  if (result.status !== "awaiting_approval") return;

  await assert.rejects(
    harness.orchestrator.enqueueApprovedApply({
      context: harness.context,
      adapterId: ADAPTER_ID,
      revisionId: result.revision.revisionId,
      approval: createApproval(harness.context, result.revision.contentHash),
      operationId: "hospital-wall-interior-apply-0001",
      idempotencyKey: "hospital-wall-interior-apply-key-0001"
    }),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "MAPPING_SCOPE_UNSUPPORTED"
  );
  assert.equal(harness.adapter.getObjects("hospital").length, 0);
});

test("editor request IDs cannot be reused for a different payload", async () => {
  const harness = createHarness();
  const input = {
    context: harness.context,
    adapterId: ADAPTER_ID,
    requestId: "preview-edit-idempotency-0001",
    previewId: "preview-hospital-wall-01",
    playerId: PLAYER_ID,
    playerSessionId: SESSION_ID,
    draft: harness.draft
  };
  const first = await harness.orchestrator.editPreview(input);
  assert.equal(first.status, "awaiting_approval");

  await assert.rejects(
    harness.orchestrator.editPreview({
      ...input,
      draft: { ...harness.draft, modelId: 19378 }
    }),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "ORCHESTRATION_IDEMPOTENCY_CONFLICT"
  );
});


test("global apply rejects a revision persisted for another server instance", async () => {
  const harness = createHarness();
  const foreignRevision = await harness.revisionStore.createRevision({
    serverInstanceId: "another-mapping-server",
    sourceRequestId: "foreign-server-revision-0001",
    createdBy: harness.context.actor.id,
    content: harness.draft
  });

  await assert.rejects(
    harness.orchestrator.enqueueApprovedApply({
      context: harness.context,
      adapterId: ADAPTER_ID,
      revisionId: foreignRevision.revisionId,
      approval: createApproval(harness.context, foreignRevision.contentHash),
      operationId: "foreign-server-apply-op-0001",
      idempotencyKey: "foreign-server-apply-key-0001"
    }),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "ORCHESTRATION_SCOPE_MISMATCH"
  );
  assert.equal(harness.adapter.getObjects("hospital").length, 0);
});


test("preview editor validates the initial model against the host catalog before queueing tasks", async () => {
  const catalog = new InMemoryMappingObjectCatalog([{
    modelId: 19377,
    displayName: "Hospital Wall",
    category: "building.wall",
    source: {
      name: "Host-curated SA model catalog",
      uri: "https://example.org/catalog/objects",
      license: "Host-managed metadata"
    }
  }]);
  const validator = new MappingDraftValidator(catalog);
  const harness = createHarness("completed", validator);

  await assert.rejects(
    () => harness.orchestrator.editPreview({
      context: harness.context,
      adapterId: ADAPTER_ID,
      requestId: "preview-edit-unknown-model-0001",
      previewId: "preview-hospital-wall-01",
      playerId: PLAYER_ID,
      playerSessionId: SESSION_ID,
      draft: { ...harness.draft, modelId: 19378 }
    }),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "MAPPING_DRAFT_INVALID"
  );

  assert.equal(harness.waiterCalls, 0, "invalid catalog models must be rejected before adapter queueing");
  assert.equal(harness.approvalRequests.length, 0);
});

test("preview editor validates the edited transform again before creating a revision", async () => {
  const catalog = new InMemoryMappingObjectCatalog([{
    modelId: 19377,
    displayName: "Hospital Wall",
    category: "building.wall",
    source: {
      name: "Host-curated SA model catalog",
      uri: "https://example.org/catalog/objects",
      license: "Host-managed metadata"
    }
  }]);
  const validator = new MappingDraftValidator(catalog, { maxCoordinateMagnitude: 202 });
  const harness = createHarness("completed", validator);

  await assert.rejects(
    () => harness.orchestrator.editPreview({
      context: harness.context,
      adapterId: ADAPTER_ID,
      requestId: "preview-edit-out-of-range-0001",
      previewId: "preview-hospital-wall-01",
      playerId: PLAYER_ID,
      playerSessionId: SESSION_ID,
      draft: harness.draft
    }),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "MAPPING_DRAFT_INVALID"
  );

  assert.equal(harness.waiterCalls, 2, "begin and result tasks complete before the edited transform is rejected");
  assert.equal(harness.approvalRequests.length, 0);
  assert.deepEqual(await harness.revisionStore.getRevision("nonexistent"), undefined);
});


test("approved apply revalidates immutable revisions against the current host catalog", async () => {
  const validator = new MappingDraftValidator(new InMemoryMappingObjectCatalog([{
    modelId: 19378,
    displayName: "Hospital Door",
    category: "building.door",
    source: {
      name: "Host-curated SA model catalog",
      uri: "https://example.org/catalog/objects",
      license: "Host-managed metadata"
    }
  }]));
  const harness = createHarness("completed", validator);
  const revision = await harness.revisionStore.createRevision({
    serverInstanceId: SERVER_ID,
    sourceRequestId: "catalog-revoked-model-0001",
    createdBy: harness.context.actor.id,
    content: harness.draft
  });

  await assert.rejects(
    () => harness.orchestrator.enqueueApprovedApply({
      context: harness.context,
      adapterId: ADAPTER_ID,
      revisionId: revision.revisionId,
      approval: createApproval(harness.context, revision.contentHash),
      operationId: "catalog-revoked-apply-op-0001",
      idempotencyKey: "catalog-revoked-apply-key-0001"
    }),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "MAPPING_DRAFT_INVALID"
  );

  assert.equal(harness.adapter.getObjects("hospital").length, 0);
});
