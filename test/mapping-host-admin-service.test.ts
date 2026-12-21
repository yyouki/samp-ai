import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TrustedMappingHostAdminService,
  type TrustedMappingHostAdminPorts
} from "../src/security/mapping-host-admin-service.js";
import type { TrustedRequestPrincipal } from "../src/security/execution-context-factory.js";
import type {
  ApprovalReviewSnapshot
} from "../src/security/approval-review-query-service.js";
import type {
  MappingServerObjectInventoryEvent,
  MappingServerObjectInventoryRecord,
  ReconcileMappingServerObjectInput
} from "../src/mapping/server-object-inventory.js";

const scope = { serverInstanceId: "host-server", projectId: "hospital" };
const principal: TrustedRequestPrincipal = { subject: "reviewer-02" };
const approvalRequestId = "f73c5a20-a64a-46c1-bd80-35ac1f80f42e";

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

function createHarness() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const ports: TrustedMappingHostAdminPorts = {
    approvalReview: {
      async getSnapshot(...args) {
        calls.push({ method: "getSnapshot", args });
        return approvalSnapshot;
      }
    } as unknown as TrustedMappingHostAdminPorts["approvalReview"],
    approvalAuthority: {
      async approve(...args) {
        calls.push({ method: "approve", args });
        return receipt;
      }
    } as unknown as TrustedMappingHostAdminPorts["approvalAuthority"],
    approvalDecisions: {
      async reject(...args) {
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
      async listObjects(...args) {
        calls.push({ method: "listObjects", args });
        return [objectRecord];
      },
      async getObject(...args) {
        calls.push({ method: "getObject", args });
        return objectRecord;
      },
      async listEvents(...args) {
        calls.push({ method: "listEvents", args });
        return [];
      },
      async reconcileUnknown(...args) {
        calls.push({ method: "reconcileUnknown", args });
        return { ...objectRecord, status: "active" as const, runtimeObjectId: 91 };
      }
    } as unknown as TrustedMappingHostAdminPorts["inventory"]
  };
  return { service: new TrustedMappingHostAdminService(ports), calls };
}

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
  const harness = createHarness();
  const restricted = new TrustedMappingHostAdminService({
    ...({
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
    } as unknown as TrustedMappingHostAdminPorts)
  });

  await assert.rejects(
    restricted.getProjectOverview(principal, scope),
    { code: "APPROVAL_PERMISSION_DENIED" }
  );
  assert.equal(harness.calls.length, 0);
});
