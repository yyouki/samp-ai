import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TrustedMappingHostAdminService,
  type TrustedMappingHostAdminPorts
} from "../src/security/mapping-host-admin-service.js";
import type { TrustedRequestPrincipal } from "../src/security/execution-context-factory.js";
import type {
  ApprovalReviewDecision,
  ApprovalReviewQueryOptions,
  ApprovalReviewRequest,
  ApprovalReviewSnapshot
} from "../src/security/approval-review-query-service.js";
import type { MappingTemplateScope } from "../src/mapping/object-group-templates.js";
import type { MappingDraftRevision } from "../src/mapping/preview-edit-orchestrator.js";
import type {
  MappingServerObjectInventoryEvent,
  MappingServerObjectInventoryRecord,
  MappingServerObjectStatus,
  ReconcileMappingServerObjectInput
} from "../src/mapping/server-object-inventory.js";

const scope = { serverInstanceId: "host-server", projectId: "hospital" };
const principal: TrustedRequestPrincipal = { subject: "reviewer-02" };
const approvalRequestId = "f73c5a20-a64a-46c1-bd80-35ac1f80f42e";
const revisionId = "cf8eb4a7-92e4-49c2-a71a-a4c3a6ad1d88";
const parentRevisionId = "8f8f56a1-3d17-4e9f-94b0-2f44e51e402a";

const parentRevision: MappingDraftRevision = {
  serverInstanceId: scope.serverInstanceId,
  projectId: scope.projectId,
  draftId: "hospital-draft",
  objectId: "hospital-wall-01",
  modelId: 19377,
  position: { x: 9, y: 20, z: 5 },
  rotation: { x: 0, y: 0, z: 45 },
  interiorId: 0,
  virtualWorldId: 0,
  revisionId: parentRevisionId,
  sourceRequestId: "hospital-source-0001",
  contentHash: "b".repeat(64),
  createdBy: "mapping-author",
  createdAt: "2026-12-20T00:00:00.000Z"
};

const mappingRevision: MappingDraftRevision = {
  ...parentRevision,
  position: { x: 10, y: 20, z: 5 },
  rotation: { x: 0, y: 0, z: 90 },
  revisionId,
  parentRevisionId,
  sourceRequestId: "hospital-source-0002",
  contentHash: "a".repeat(64),
  createdAt: "2026-12-21T00:00:00.000Z"
};

const secondParentRevisionId = "55b62f9f-8db7-42d4-9f08-a7f3d37db5b4";
const secondRevisionId = "dc8f26af-4e66-4e16-b5a4-11e0e5f2be9d";
const secondParentRevision: MappingDraftRevision = {
  ...parentRevision,
  objectId: "hospital-door-01",
  modelId: 19376,
  revisionId: secondParentRevisionId,
  sourceRequestId: "hospital-door-source-0001",
  position: { x: 12, y: 23, z: 5 }
};
const secondMappingRevision: MappingDraftRevision = {
  ...secondParentRevision,
  revisionId: secondRevisionId,
  parentRevisionId: secondParentRevisionId,
  sourceRequestId: "hospital-door-source-0002",
  position: { x: 13, y: 23, z: 5 },
  createdAt: "2026-12-21T00:02:00.000Z",
  contentHash: "c".repeat(64)
};
const sceneSummary = {
  draftId: "hospital-draft",
  objectCount: 2,
  updatedAt: "2026-12-21T00:02:00.000Z"
};

const approvalSnapshot: ApprovalReviewSnapshot = {
  requests: [],
  decisions: []
};

const receipt = {
  approvalId: "ea0b9b49-b0e0-4a40-9874-7cc9b6e134ec",
  approvalRequestId,
  revisionId: "cf8eb4a7-92e4-49c2-a71a-a4c3a6ad1d88",
  approvedBy: principal.subject,
  toolId: "mapping.apply_draft",
  draftHash: "a".repeat(64),
  serverInstanceId: scope.serverInstanceId,
  projectId: scope.projectId,
  issuedAt: "2026-12-20T00:00:00.000Z",
  expiresAt: "2026-12-20T00:05:00.000Z",
  keyId: "approval-key-01",
  signature: "signed-receipt-must-stay-in-host"
};

const objectRecord = {
  ...scope,
  objectId: "hospital-wall-01",
  revisionId: "cf8eb4a7-92e4-49c2-a71a-a4c3a6ad1d88",
  snapshot: {
    objectId: "hospital-wall-01",
    modelId: 19377,
    position: { x: 10, y: 20, z: 5 },
    rotation: { x: 0, y: 0, z: 90 },
    interiorId: 0,
    virtualWorldId: 0
  },
  status: "outcome_unknown" as const,
  generation: 1,
  createdBy: "mapping-author",
  createdAt: "2026-12-20T00:00:00.000Z",
  updatedBy: "host-admin",
  updatedAt: "2026-12-20T00:01:00.000Z",
  lastOperationId: "object-op-001"
} satisfies MappingServerObjectInventoryRecord;

function createHarness(options: {
  readonly denyConversationAccess?: boolean;
  readonly denyRevisionAccess?: boolean;
} = {}) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const ports: TrustedMappingHostAdminPorts = {
    scopeDiscovery: {
      async listAccessibleProjects(principalArg, limit) {
        calls.push({ method: "listAccessibleProjects", args: [principalArg, limit] });
        return [scope];
      },
      async assertCanAccessProject(principalArg, requestedScope) {
        calls.push({ method: "assertCanAccessProject", args: [principalArg, requestedScope] });
        if (options.denyConversationAccess || options.denyRevisionAccess) {
          throw Object.assign(new Error("Project scope denied."), { code: "HOST_ADMIN_SCOPE_PERMISSION_DENIED" });
        }
      }
    },
    revisionHistory: {
      async listRevisions(serverInstanceId, projectId, limit) {
        calls.push({ method: "listRevisions", args: [serverInstanceId, projectId, limit] });
        return [mappingRevision];
      },
      async listDraftSummaries(serverInstanceId, projectId, limit) {
        calls.push({ method: "listDraftSummaries", args: [serverInstanceId, projectId, limit] });
        return [sceneSummary];
      },
      async listLatestRevisions(serverInstanceId, projectId, draftId, limit) {
        calls.push({ method: "listLatestRevisions", args: [serverInstanceId, projectId, draftId, limit] });
        return [secondMappingRevision, mappingRevision];
      },
      async getRevision(id) {
        calls.push({ method: "getRevision", args: [id] });
        if (id === revisionId) return mappingRevision;
        if (id === parentRevisionId) return parentRevision;
        if (id === secondRevisionId) return secondMappingRevision;
        if (id === secondParentRevisionId) return secondParentRevision;
        return undefined;
      }
    },
    conversationHistory: {
      async listConversations(serverInstanceId, actorId, projectId, limit) {
        calls.push({ method: "listConversations", args: [serverInstanceId, actorId, projectId, limit] });
        return [{
          sessionId: "session-01",
          title: "Hospital entrance layout",
          preview: "Place the entrance signage...",
          messageCount: 4,
          updatedAt: "2026-12-21T10:00:00.000Z"
        }];
      },
      async load(conversationKey) {
        calls.push({ method: "loadConversation", args: [conversationKey] });
        return [
          { role: "user", content: "Review the hospital entrance layout." },
          { role: "assistant", content: "I can prepare a private preview." }
        ];
      }
    },
    approvalReview: {
      async getSnapshot(
        principalArg: TrustedRequestPrincipal,
        serverInstanceId: string,
        projectId: string,
        options?: ApprovalReviewQueryOptions
      ) {
        const args = [principalArg, serverInstanceId, projectId, options];
        calls.push({ method: "getSnapshot", args });
        return approvalSnapshot;
      },
      async listRequests(
        principalArg: TrustedRequestPrincipal,
        serverInstanceId: string,
        projectId: string,
        options?: ApprovalReviewQueryOptions
      ): Promise<readonly ApprovalReviewRequest[]> {
        calls.push({ method: "listRequests", args: [principalArg, serverInstanceId, projectId, options] });
        return [];
      },
      async listDecisions(
        principalArg: TrustedRequestPrincipal,
        serverInstanceId: string,
        projectId: string,
        limit?: number
      ): Promise<readonly ApprovalReviewDecision[]> {
        calls.push({ method: "listDecisions", args: [principalArg, serverInstanceId, projectId, limit] });
        return [];
      }
    } as unknown as TrustedMappingHostAdminPorts["approvalReview"],
    approvalAuthority: {
      async approve(principalArg: TrustedRequestPrincipal, requestId: string) {
        const args = [principalArg, requestId];
        calls.push({ method: "approve", args });
        return receipt;
      }
    } as unknown as TrustedMappingHostAdminPorts["approvalAuthority"],
    approvalDecisions: {
      async reject(principalArg: TrustedRequestPrincipal, requestId: string, reason: string) {
        const args = [principalArg, requestId, reason];
        calls.push({ method: "reject", args });
        return {
          approvalRequestId,
          requestedBy: "mapping-author",
          ...scope,
          status: "rejected" as const,
          resolvedBy: principal.subject,
          rejectionReason: "Needs another preview.",
          resolvedAt: "2026-12-20T00:02:00.000Z"
        };
      }
    } as unknown as TrustedMappingHostAdminPorts["approvalDecisions"],
    inventory: {
      async listObjects(
        principalArg: TrustedRequestPrincipal,
        requestedScope: MappingTemplateScope,
        status?: MappingServerObjectStatus,
        limit?: number
      ) {
        const args = [principalArg, requestedScope, status, limit];
        calls.push({ method: "listObjects", args });
        return [objectRecord];
      },
      async getObject(principalArg: TrustedRequestPrincipal, requestedScope: MappingTemplateScope, objectId: string) {
        const args = [principalArg, requestedScope, objectId];
        calls.push({ method: "getObject", args });
        return objectRecord;
      },
      async listEvents(principalArg: TrustedRequestPrincipal, requestedScope: MappingTemplateScope, objectId: string, limit?: number) {
        const args = [principalArg, requestedScope, objectId, limit];
        calls.push({ method: "listEvents", args });
        return [];
      },
      async reconcileUnknown(principalArg: TrustedRequestPrincipal, input: Omit<ReconcileMappingServerObjectInput, "actorId">) {
        const args = [principalArg, input];
        calls.push({ method: "reconcileUnknown", args });
        return { ...objectRecord, status: "active" as const, runtimeObjectId: 91 };
      }
    } as unknown as TrustedMappingHostAdminPorts["inventory"]
  };
  return { service: new TrustedMappingHostAdminService(ports), calls };
}

test("conversation list requires project permission and filters by the authenticated actor", async () => {
  const harness = createHarness();
  const result = await harness.service.listConversations(principal, scope, 25);

  assert.deepEqual(result, [{
    sessionId: "session-01",
    title: "Hospital entrance layout",
    preview: "Place the entrance signage...",
    messageCount: 4,
    updatedAt: "2026-12-21T10:00:00.000Z"
  }]);
  assert.deepEqual(harness.calls.slice(0, 2), [
    { method: "assertCanAccessProject", args: [principal, scope] },
    { method: "listConversations", args: [scope.serverInstanceId, principal.subject, scope.projectId, 25] }
  ]);
});

test("conversation details derive the actor and exact scope from the authenticated principal", async () => {
  const harness = createHarness();
  const result = await harness.service.getConversation(principal, scope, "session-01", 10);

  assert.deepEqual(result, {
    sessionId: "session-01",
    messages: [
      { role: "user", content: "Review the hospital entrance layout." },
      { role: "assistant", content: "I can prepare a private preview." }
    ]
  });
  assert.deepEqual(harness.calls[0], { method: "assertCanAccessProject", args: [principal, scope] });
  assert.deepEqual(harness.calls[1], {
    method: "loadConversation",
    args: [JSON.stringify([scope.serverInstanceId, principal.subject, scope.projectId, "session-01"])]
  });
});

test("conversation reads stop before storage when project permission is denied", async () => {
  const harness = createHarness({ denyConversationAccess: true });
  await assert.rejects(
    () => harness.service.listConversations(principal, scope, 25),
    { code: "HOST_ADMIN_SCOPE_PERMISSION_DENIED" }
  );
  assert.deepEqual(harness.calls.map((call) => call.method), ["assertCanAccessProject"]);
});

test("conversation query limits and session IDs are validated before storage", async () => {
  const harness = createHarness();
  await assert.rejects(
    () => harness.service.listConversations(principal, scope, 101),
    { code: "MAPPING_HOST_ADMIN_QUERY_INVALID" }
  );
  await assert.rejects(
    () => harness.service.getConversation(principal, scope, "bad\nidentifier", 10),
    { code: "MAPPING_HOST_ADMIN_QUERY_INVALID" }
  );
  assert.equal(harness.calls.length, 0);
});

test("mapping revision list checks project permission before a bounded exact-scope read", async () => {
  const harness = createHarness();
  const result = await harness.service.listMappingRevisions(principal, scope, 25);

  assert.deepEqual(result, [mappingRevision]);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result[0]?.position), true);
  assert.deepEqual(harness.calls.slice(0, 2), [
    { method: "assertCanAccessProject", args: [principal, scope] },
    { method: "listRevisions", args: [scope.serverInstanceId, scope.projectId, 25] }
  ]);
});

test("mapping revision detail returns only same-scope parent revisions", async () => {
  const harness = createHarness();
  const result = await harness.service.getMappingRevision(principal, scope, revisionId);

  assert.deepEqual(result, {
    revision: mappingRevision,
    parentRevision
  });
  assert.deepEqual(harness.calls, [
    { method: "assertCanAccessProject", args: [principal, scope] },
    { method: "getRevision", args: [revisionId] },
    { method: "getRevision", args: [parentRevisionId] }
  ]);
});

test("mapping scene list groups object revisions by draft and checks project access", async () => {
  const harness = createHarness();
  const result = await harness.service.listMappingScenes(principal, scope, 20);

  assert.deepEqual(result, [sceneSummary]);
  assert.equal(Object.isFrozen(result), true);
  assert.deepEqual(harness.calls.slice(0, 2), [
    { method: "assertCanAccessProject", args: [principal, scope] },
    { method: "listDraftSummaries", args: [scope.serverInstanceId, scope.projectId, 20] }
  ]);
});

test("mapping scene detail includes latest revisions for each object and per-object parents", async () => {
  const harness = createHarness();
  const result = await harness.service.getMappingScene(principal, scope, "hospital-draft", 100);

  assert.deepEqual(result, {
    draftId: "hospital-draft",
    objectCount: 2,
    truncated: false,
    objects: [
      { revision: secondMappingRevision, parentRevision: secondParentRevision },
      { revision: mappingRevision, parentRevision }
    ]
  });
  assert.equal(Object.isFrozen(result?.objects), true);
  assert.deepEqual(harness.calls.map((call) => call.method), [
    "assertCanAccessProject",
    "listDraftSummaries",
    "listLatestRevisions",
    "getRevision",
    "getRevision"
  ]);
});

test("mapping scene reads stop before storage when project permission is denied", async () => {
  const harness = createHarness({ denyRevisionAccess: true });
  await assert.rejects(
    () => harness.service.listMappingScenes(principal, scope, 10),
    { code: "HOST_ADMIN_SCOPE_PERMISSION_DENIED" }
  );
  await assert.rejects(
    () => harness.service.getMappingScene(principal, scope, "hospital-draft", 10),
    { code: "HOST_ADMIN_SCOPE_PERMISSION_DENIED" }
  );
  assert.deepEqual(harness.calls.map((call) => call.method), [
    "assertCanAccessProject",
    "assertCanAccessProject"
  ]);
});

test("mapping scene draft IDs and object limits are validated before storage", async () => {
  const harness = createHarness();
  await assert.rejects(
    () => harness.service.listMappingScenes(principal, scope, 101),
    { code: "MAPPING_HOST_ADMIN_QUERY_INVALID" }
  );
  await assert.rejects(
    () => harness.service.getMappingScene(principal, scope, "../other", 10),
    { code: "MAPPING_HOST_ADMIN_QUERY_INVALID" }
  );
  await assert.rejects(
    () => harness.service.getMappingScene(principal, scope, "hospital-draft", 201),
    { code: "MAPPING_HOST_ADMIN_QUERY_INVALID" }
  );
  assert.equal(harness.calls.length, 0);
});

test("mapping scene rejects objects that do not belong to the selected draft", async () => {
  const harness = createHarness();
  const history = (harness.service as unknown as { ports: { revisionHistory: { listLatestRevisions(...args: unknown[]): Promise<readonly MappingDraftRevision[]> } } }).ports.revisionHistory;
  history.listLatestRevisions = async () => [{ ...mappingRevision, draftId: "other-draft" }];
  await assert.rejects(
    () => harness.service.getMappingScene(principal, scope, "hospital-draft", 10),
    { code: "HOST_ADMIN_MAPPING_REVISION_RESULT_INVALID" }
  );
});

test("mapping revision reads stop before storage when project permission is denied", async () => {
  const harness = createHarness({ denyRevisionAccess: true });
  await assert.rejects(
    () => harness.service.listMappingRevisions(principal, scope, 10),
    { code: "HOST_ADMIN_SCOPE_PERMISSION_DENIED" }
  );
  assert.deepEqual(harness.calls.map((call) => call.method), ["assertCanAccessProject"]);
});

test("mapping revision IDs and limits are validated before permission or storage reads", async () => {
  const harness = createHarness();
  await assert.rejects(
    () => harness.service.listMappingRevisions(principal, scope, 101),
    { code: "MAPPING_HOST_ADMIN_QUERY_INVALID" }
  );
  await assert.rejects(
    () => harness.service.getMappingRevision(principal, scope, "not-a-uuid"),
    { code: "MAPPING_HOST_ADMIN_QUERY_INVALID" }
  );
  assert.equal(harness.calls.length, 0);
});

test("a revision owned by another project is indistinguishable from a missing revision", async () => {
  const harness = createHarness();
  const history = (harness.service as unknown as { ports: { revisionHistory: { getRevision(id: string): Promise<MappingDraftRevision | undefined> } } }).ports.revisionHistory;
  const original = history.getRevision.bind(history);
  history.getRevision = async (id) => {
    harness.calls.push({ method: "getRevision", args: [id] });
    return id === revisionId
      ? { ...mappingRevision, projectId: "another-project" }
      : original(id);
  };

  const result = await harness.service.getMappingRevision(principal, scope, revisionId);
  assert.equal(result, undefined);
  assert.deepEqual(harness.calls.slice(0, 2).map((call) => call.method), ["assertCanAccessProject", "getRevision"]);
});

test("approval queue and decision history can be queried without inventory access", async () => {
  const harness = createHarness();
  const requests = await harness.service.listApprovalRequests(
    principal,
    scope.serverInstanceId,
    scope.projectId,
    { status: "pending", limit: 15 }
  );
  const decisions = await harness.service.listApprovalDecisions(
    principal,
    scope.serverInstanceId,
    scope.projectId,
    20
  );

  assert.deepEqual(requests, []);
  assert.deepEqual(decisions, []);
  assert.deepEqual(harness.calls.map((call) => call.method), ["listRequests", "listDecisions"]);
  assert.deepEqual(harness.calls[0]?.args, [principal, scope.serverInstanceId, scope.projectId, { status: "pending", limit: 15 }]);
  assert.deepEqual(harness.calls[1]?.args, [principal, scope.serverInstanceId, scope.projectId, 20]);
});
test("project overview combines scoped approval and inventory reads", async () => {
  const harness = createHarness();
  const overview = await harness.service.getProjectOverview(principal, scope, {
    approvals: { status: "all", limit: 25 },
    objectStatus: "outcome_unknown",
    objectLimit: 40
  });

  assert.equal(overview.approvals, approvalSnapshot);
  assert.equal(overview.objects[0]?.objectId, "hospital-wall-01");
  assert.equal(Object.isFrozen(overview.objects), true);
  const reviewCall = harness.calls.find((call) => call.method === "getSnapshot");
  const inventoryCall = harness.calls.find((call) => call.method === "listObjects");
  assert.deepEqual(reviewCall?.args, [principal, scope.serverInstanceId, scope.projectId, { status: "all", limit: 25 }]);
  assert.deepEqual(inventoryCall?.args, [principal, scope, "outcome_unknown", 40]);
});

test("approval issuance returns metadata but never the signed receipt", async () => {
  const harness = createHarness();
  const result = await harness.service.approveRequest(principal, approvalRequestId);

  assert.equal(result.approvalId, receipt.approvalId);
  assert.equal(result.approvedBy, principal.subject);
  assert.equal("signature" in result, false);
  assert.deepEqual(harness.calls[0], {
    method: "approve",
    args: [principal, approvalRequestId]
  });
});

test("rejection uses the authenticated principal rather than a caller-supplied actor ID", async () => {
  const harness = createHarness();
  const result = await harness.service.rejectRequest(
    principal,
    approvalRequestId,
    "Needs another preview."
  );

  assert.equal(result.resolvedBy, principal.subject);
  assert.equal(result.status, "rejected");
});

test("inventory reads and event history retain the requested scope and principal", async () => {
  const harness = createHarness();
  const object = await harness.service.getObject(principal, scope, "hospital-wall-01");
  const events: readonly MappingServerObjectInventoryEvent[] =
    await harness.service.listObjectEvents(principal, scope, "hospital-wall-01", 25);

  assert.equal(object?.status, "outcome_unknown");
  assert.deepEqual(events, []);
  assert.deepEqual(harness.calls[0], {
    method: "getObject",
    args: [principal, scope, "hospital-wall-01"]
  });
  assert.deepEqual(harness.calls[1], {
    method: "listEvents",
    args: [principal, scope, "hospital-wall-01", 25]
  });
});

test("manual reconciliation delegates a reasoned operation without accepting actor identity", async () => {
  const harness = createHarness();
  const input: Omit<ReconcileMappingServerObjectInput, "actorId"> = {
    ...scope,
    objectId: "hospital-wall-01",
    operationId: "reconcile-op-001",
    reason: "Verified the native object in the live server.",
    resolvedStatus: "active",
    runtimeObjectId: 91
  };
  const result = await harness.service.reconcileUnknownObject(principal, input);

  assert.equal(result.status, "active");
  assert.deepEqual(harness.calls[0], {
    method: "reconcileUnknown",
    args: [principal, input]
  });
});

test("invalid inventory filters and limits fail before delegated storage reads", async () => {
  const harness = createHarness();
  await assert.rejects(
    harness.service.listObjects(principal, scope, "unknown" as never, 10),
    { code: "MAPPING_HOST_ADMIN_QUERY_INVALID" }
  );
  await assert.rejects(
    harness.service.listObjectEvents(principal, scope, "hospital-wall-01", 501),
    { code: "MAPPING_HOST_ADMIN_QUERY_INVALID" }
  );
  await assert.rejects(
    harness.service.getProjectOverview(principal, scope, { objectLimit: 0 }),
    { code: "MAPPING_HOST_ADMIN_QUERY_INVALID" }
  );
  assert.equal(harness.calls.length, 0);
});

test("lower-level authorization failures are not swallowed by the control-plane facade", async () => {
  const restricted = new TrustedMappingHostAdminService({
      approvalReview: {
        async getSnapshot() {
          throw Object.assign(new Error("review denied"), { code: "APPROVAL_PERMISSION_DENIED" });
        }
      },
      approvalAuthority: { async approve() { return receipt; } },
      approvalDecisions: { async reject() { throw new Error("unused"); } },
      inventory: {
        async getObject() { return undefined; },
        async listObjects() { return []; },
        async listEvents() { return []; },
        async reconcileUnknown() { return objectRecord; }
      }
    } as unknown as TrustedMappingHostAdminPorts);

  await assert.rejects(
    restricted.getProjectOverview(principal, scope),
    { code: "APPROVAL_PERMISSION_DENIED" }
  );
});
