import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TrustedMappingApprovalDecisionService,
  type ApprovalDecisionRequest,
  type ApprovalDecisionResult,
  type ApprovalDecisionStore
} from "../src/security/approval-decision-service.js";

const REQUEST_ID = "f73c5a20-a64a-46c1-bd80-35ac1f80f42e";

function createHarness(options: {
  readonly permissions?: readonly string[];
  readonly requestedBy?: string;
} = {}) {
  let record: ApprovalDecisionRequest = {
    approvalRequestId: REQUEST_ID,
    requestedBy: options.requestedBy ?? "mapping-author",
    serverInstanceId: "samp-ai-server",
    projectId: "hospital",
    status: "pending"
  };
  let writes = 0;
  const store: ApprovalDecisionStore = {
    async getApprovalRequest(id) {
      return id === REQUEST_ID ? structuredClone(record) : undefined;
    },
    async rejectRequest(id, rejectedBy, reason) {
      assert.equal(id, REQUEST_ID);
      if (record.status !== "pending") {
        throw Object.assign(new Error("Already decided."), { code: "APPROVAL_REQUEST_STATE_CONFLICT" });
      }
      writes += 1;
      const result: ApprovalDecisionResult = {
        ...record,
        status: "rejected",
        resolvedBy: rejectedBy,
        rejectionReason: reason,
        resolvedAt: "2026-12-20T00:00:00.000Z"
      };
      record = result;
      return structuredClone(result);
    }
  };
  const reviewers = {
    async resolve(principal: { readonly subject: string }) {
      return {
        id: principal.subject,
        permissions: options.permissions ?? ["mapping.approve"]
      };
    }
  };
  const service = new TrustedMappingApprovalDecisionService(store, reviewers);
  return {
    service,
    getRecord: () => structuredClone(record),
    getWrites: () => writes
  };
}

test("authenticated authorized reviewer can reject and repeat the exact decision", async () => {
  const harness = createHarness();
  const first = await harness.service.reject(
    { subject: "reviewer-01" },
    REQUEST_ID,
    "  Needs another preview.  "
  );
  const replay = await harness.service.reject(
    { subject: "reviewer-01" },
    REQUEST_ID,
    "Needs another preview."
  );

  assert.equal(first.status, "rejected");
  assert.equal(first.resolvedBy, "reviewer-01");
  assert.equal(first.rejectionReason, "Needs another preview.");
  assert.deepEqual(replay, first);
  assert.equal(harness.getWrites(), 1);
});

test("rejection requires mapping.approve permission", async () => {
  const harness = createHarness({ permissions: ["mapping.edit"] });
  await assert.rejects(
    harness.service.reject({ subject: "reviewer-02" }, REQUEST_ID, "Reject"),
    { code: "APPROVAL_PERMISSION_DENIED" }
  );
  assert.equal(harness.getRecord().status, "pending");
  assert.equal(harness.getWrites(), 0);
});

test("requester cannot decide their own approval request", async () => {
  const harness = createHarness({ requestedBy: "reviewer-03" });
  await assert.rejects(
    harness.service.reject({ subject: "reviewer-03" }, REQUEST_ID, "Reject"),
    { code: "APPROVAL_SELF_DECISION_FORBIDDEN" }
  );
  assert.equal(harness.getRecord().status, "pending");
  assert.equal(harness.getWrites(), 0);
});

test("reject refuses missing identity, malformed request ID, and empty reason", async () => {
  const harness = createHarness();
  await assert.rejects(
    harness.service.reject({ subject: "" }, REQUEST_ID, "Reject"),
    { code: "APPROVAL_IDENTITY_REQUIRED" }
  );
  await assert.rejects(
    harness.service.reject({ subject: "reviewer-01" }, "not-a-uuid", "Reject"),
    { code: "APPROVAL_IDENTITY_REQUIRED" }
  );
  await assert.rejects(
    harness.service.reject({ subject: "reviewer-01" }, REQUEST_ID, "   "),
    { code: "APPROVAL_REJECTION_INVALID" }
  );
  assert.equal(harness.getWrites(), 0);
});

test("a rejected request cannot be changed by a different reviewer or reason", async () => {
  const harness = createHarness();
  await harness.service.reject({ subject: "reviewer-01" }, REQUEST_ID, "No");
  await assert.rejects(
    harness.service.reject({ subject: "reviewer-02" }, REQUEST_ID, "Different reason"),
    { code: "APPROVAL_REQUEST_STATE_CONFLICT" }
  );
  assert.equal(harness.getWrites(), 1);
});
