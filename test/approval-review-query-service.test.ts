import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TrustedMappingApprovalReviewService,
  type ApprovalReviewDecision,
  type ApprovalReviewRequest,
  type ApprovalReviewQueryStore
} from "../src/security/approval-review-query-service.js";

const SERVER_ID = "review-server-01";
const PROJECT_ID = "hospital";
const REQUEST_ID = "f73c5a20-a64a-46c1-bd80-35ac1f80f42e";
const DECISION_ID = "ea0b9b49-b0e0-4a40-9874-7cc9b6e134ec";
const REVISION_ID = "cf8eb4a7-92e4-49c2-a71a-a4c3a6ad1d88";

const pending: ApprovalReviewRequest = {
  approvalRequestId: REQUEST_ID,
  requestId: "review-approval-request-0001",
  toolId: "mapping.apply_draft",
  revisionId: REVISION_ID,
  draftHash: "a".repeat(64),
  serverInstanceId: SERVER_ID,
  projectId: PROJECT_ID,
  requestedBy: "mapping-author",
  status: "pending",
  createdAt: "2026-12-20T00:00:00.000Z"
};

const approvedDecision: ApprovalReviewDecision = {
  decisionId: DECISION_ID,
  approvalRequestId: REQUEST_ID,
  serverInstanceId: SERVER_ID,
  projectId: PROJECT_ID,
  toolId: "mapping.apply_draft",
  revisionId: REVISION_ID,
  draftHash: "a".repeat(64),
  decision: "approved",
  decidedBy: "reviewer-01",
  decidedAt: "2026-12-20T00:01:00.000Z",
  approvalId: "approval-01",
  keyId: "ed25519-key-01",
  receiptIssuedAt: "2026-12-20T00:01:00.000Z",
  receiptExpiresAt: "2026-12-20T00:06:00.000Z"
};

function createHarness(options: {
  readonly permissions?: readonly string[];
  readonly principalId?: string;
  readonly requests?: readonly ApprovalReviewRequest[];
  readonly decisions?: readonly ApprovalReviewDecision[];
} = {}) {
  const calls: Array<{ method: string; server: string; project: string; limit: number; status?: string }> = [];
  const store: ApprovalReviewQueryStore = {
    async listApprovalRequests(server, project, limit = 100, status) {
      calls.push({ method: "requests", server, project, limit, ...(status ? { status } : {}) });
      return structuredClone((options.requests ?? [pending]).filter((row) => !status || row.status === status));
    },
    async listApprovalDecisions(server, project, limit = 100) {
      calls.push({ method: "decisions", server, project, limit });
      return structuredClone(options.decisions ?? [approvedDecision]);
    }
  };
  const reviewers = {
    async resolve(principal: { readonly subject: string }, server: string, project: string) {
      assert.equal(server, SERVER_ID);
      assert.equal(project, PROJECT_ID);
      return {
        id: options.principalId ?? principal.subject,
        permissions: options.permissions ?? ["mapping.approve"]
      };
    }
  };
  return {
    service: new TrustedMappingApprovalReviewService(store, reviewers),
    calls
  };
}

test("review snapshot returns scoped requests and signature-free decision metadata", async () => {
  const harness = createHarness();
  const snapshot = await harness.service.getSnapshot(
    { subject: "reviewer-01" },
    SERVER_ID,
    PROJECT_ID
  );

  assert.equal(snapshot.requests.length, 1);
  assert.equal(snapshot.requests[0]?.approvalRequestId, REQUEST_ID);
  assert.equal(snapshot.decisions.length, 1);
  assert.equal(snapshot.decisions[0]?.keyId, "ed25519-key-01");
  assert.equal("signature" in (snapshot.decisions[0] ?? {}), false);
  assert.deepEqual(harness.calls.map((call) => call.method).sort(), ["decisions", "requests"]);
});

test("review queue defaults to pending and supports an explicit status and bounded limit", async () => {
  const approved: ApprovalReviewRequest = { ...pending, approvalRequestId: "d23c83cc-9ce1-4e54-9ac2-c6d18f8cc31a", status: "approved" };
  const harness = createHarness({ requests: [pending, approved] });
  const defaults = await harness.service.listRequests(
    { subject: "reviewer-01" },
    SERVER_ID,
    PROJECT_ID
  );
  assert.equal(defaults.length, 1);
  assert.equal(harness.calls.at(-1)?.status, "pending");

  const all = await harness.service.listRequests(
    { subject: "reviewer-01" },
    SERVER_ID,
    PROJECT_ID,
    { limit: 20, status: "all" }
  );
  assert.equal(all.length, 2);
  assert.equal(harness.calls.at(-1)?.limit, 20);
  assert.equal(harness.calls.at(-1)?.status, undefined);
});

test("review reads require mapping.approve permission before touching storage", async () => {
  const harness = createHarness({ permissions: ["mapping.edit"] });
  await assert.rejects(
    harness.service.listRequests({ subject: "reviewer-01" }, SERVER_ID, PROJECT_ID),
    { code: "APPROVAL_PERMISSION_DENIED" }
  );
  assert.equal(harness.calls.length, 0);
});

test("decision query strips unexpected signature fields from storage records", async () => {
  const rowWithSecret = {
    ...approvedDecision,
    signature: "must-never-reach-reviewer"
  } as ApprovalReviewDecision;
  const harness = createHarness({ decisions: [rowWithSecret] });
  const rows = await harness.service.listDecisions(
    { subject: "reviewer-01" },
    SERVER_ID,
    PROJECT_ID
  );

  assert.equal(rows.length, 1);
  assert.equal("signature" in (rows[0] ?? {}), false);
});

test("reviewer resolver must return the authenticated principal", async () => {
  const harness = createHarness({ principalId: "someone-else" });
  await assert.rejects(
    harness.service.listDecisions({ subject: "reviewer-01" }, SERVER_ID, PROJECT_ID),
    { code: "APPROVAL_REVIEWER_IDENTITY_MISMATCH" }
  );
  assert.equal(harness.calls.length, 0);
});

test("review query rejects invalid scope, status, and limits before storage access", async () => {
  const harness = createHarness();
  await assert.rejects(
    harness.service.listRequests({ subject: "reviewer-01" }, "../other", PROJECT_ID),
    { code: "APPROVAL_REVIEW_SCOPE_INVALID" }
  );
  await assert.rejects(
    harness.service.listRequests({ subject: "reviewer-01" }, SERVER_ID, PROJECT_ID, { limit: 501 }),
    { code: "APPROVAL_QUERY_INVALID" }
  );
  await assert.rejects(
    harness.service.listRequests({ subject: "reviewer-01" }, SERVER_ID, PROJECT_ID, { status: "bad" as "all" }),
    { code: "APPROVAL_QUERY_INVALID" }
  );
  assert.equal(harness.calls.length, 0);
});

test("review service rejects rows returned outside the requested project scope", async () => {
  const leaked = { ...pending, projectId: "other-project" };
  const harness = createHarness({ requests: [leaked] });
  await assert.rejects(
    harness.service.listRequests({ subject: "reviewer-01" }, SERVER_ID, PROJECT_ID),
    { code: "APPROVAL_REVIEW_ROW_INVALID" }
  );
});
