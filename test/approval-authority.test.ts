import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import {
  Ed25519ApprovalAuthority,
  type ApprovalAuthorityRequest,
  type ApprovalAuthorityStore,
  type ApprovalVerificationKey
} from "../src/security/approval-authority.js";
import type { ApprovalReceipt } from "../src/shared/contracts.js";

const APPROVAL_REQUEST_ID = "2a9af3b4-445d-4f4c-9ea9-3fbb7265d05c";
const REVISION_ID = "cf8eb4a7-92e4-49c2-a71a-a4c3a6ad1d88";
const SERVER_ID = "samp-ai-server-01";
const PROJECT_ID = "hospital";
const DRAFT_HASH = "a".repeat(64);

function createHarness(options: {
  readonly requestedBy?: string;
  readonly permissions?: readonly string[];
  readonly ttlMs?: number;
} = {}) {
  const pair = generateKeyPairSync("ed25519");
  const signingKey = { keyId: "approval-key-2026-01", privateKey: pair.privateKey };
  let revoked = false;
  let now = new Date("2026-12-20T00:00:00.000Z");
  let record: ApprovalAuthorityRequest = {
    approvalRequestId: APPROVAL_REQUEST_ID,
    toolId: "mapping.apply_draft",
    revisionId: REVISION_ID,
    draftHash: DRAFT_HASH,
    serverInstanceId: SERVER_ID,
    projectId: PROJECT_ID,
    requestedBy: options.requestedBy ?? "mapping-author-01",
    status: "pending"
  };

  const store: ApprovalAuthorityStore = {
    async getApprovalRequest(id) {
      return id === record.approvalRequestId ? structuredClone(record) : undefined;
    },
    async recordApprovalReceipt(id, receipt) {
      assert.equal(id, record.approvalRequestId);
      assert.equal(record.status, "pending");
      record = { ...record, status: "approved", receipt: structuredClone(receipt) };
      return structuredClone(record);
    }
  };

  const reviewerResolver = {
    async resolve(principal: { readonly subject: string }) {
      return {
        id: principal.subject,
        permissions: options.permissions ?? ["mapping.approve"]
      };
    }
  };
  const signingProvider = { async getActiveSigningKey() { return signingKey; } };
  const keyResolver = {
    async resolvePublicKey(_keyId: string): Promise<ApprovalVerificationKey | undefined> {
      return { publicKey: pair.publicKey, revoked };
    }
  };
  const authority = new Ed25519ApprovalAuthority(
    store,
    reviewerResolver,
    signingProvider,
    keyResolver,
    {
      ttlMs: options.ttlMs ?? 60_000,
      maxReceiptLifetimeMs: 5 * 60_000,
      clock: () => new Date(now)
    }
  );

  return {
    authority,
    setNow(value: string) { now = new Date(value); },
    revokeKey() { revoked = true; },
    replaceStoredReceipt(receipt: ApprovalReceipt) {
      record = { ...record, receipt: structuredClone(receipt) };
    },
    getRecord() { return structuredClone(record); }
  };
}

const target = {
  toolId: "mapping.apply_draft",
  draftHash: DRAFT_HASH,
  serverInstanceId: SERVER_ID,
  projectId: PROJECT_ID,
  revisionId: REVISION_ID
};

test("Ed25519 authority issues and verifies a receipt bound to the approved revision", async () => {
  const harness = createHarness();
  const receipt = await harness.authority.approve(
    { subject: "reviewer-02" },
    APPROVAL_REQUEST_ID
  );

  assert.equal(receipt.approvalRequestId, APPROVAL_REQUEST_ID);
  assert.equal(receipt.revisionId, REVISION_ID);
  assert.equal(receipt.approvedBy, "reviewer-02");
  assert.equal(harness.getRecord().status, "approved");
  assert.equal(await harness.authority.verify(receipt, target), true);
  assert.equal(await harness.authority.verify(receipt, { ...target, revisionId: "de8e2b12-0ed2-4a60-9db8-a8cb14be2a3f" }), false);
});

test("authority refuses self-approval", async () => {
  const harness = createHarness({ requestedBy: "reviewer-02" });
  await assert.rejects(
    harness.authority.approve({ subject: "reviewer-02" }, APPROVAL_REQUEST_ID),
    { code: "APPROVAL_SELF_APPROVAL_FORBIDDEN" }
  );
  assert.equal(harness.getRecord().status, "pending");
});

test("authority requires the mapping.approve permission", async () => {
  const harness = createHarness({ permissions: ["mapping.edit"] });
  await assert.rejects(
    harness.authority.approve({ subject: "reviewer-02" }, APPROVAL_REQUEST_ID),
    { code: "APPROVAL_PERMISSION_DENIED" }
  );
  assert.equal(harness.getRecord().status, "pending");
});

test("verifier rejects a modified receipt and a revoked signing key", async () => {
  const harness = createHarness();
  const receipt = await harness.authority.approve({ subject: "reviewer-02" }, APPROVAL_REQUEST_ID);
  const tampered = { ...receipt, draftHash: "b".repeat(64) } as ApprovalReceipt;

  assert.equal(await harness.authority.verify(tampered, target), false);
  harness.revokeKey();
  assert.equal(await harness.authority.verify(receipt, target), false);
});

test("verifier rejects an expired receipt", async () => {
  const harness = createHarness({ ttlMs: 30_000 });
  const receipt = await harness.authority.approve({ subject: "reviewer-02" }, APPROVAL_REQUEST_ID);
  harness.setNow("2026-12-20T00:00:31.000Z");

  assert.equal(await harness.authority.verify(receipt, target), false);
});

test("verifier rejects a forged signature even when the stored receipt is modified to match", async () => {
  const harness = createHarness();
  const receipt = await harness.authority.approve({ subject: "reviewer-02" }, APPROVAL_REQUEST_ID);
  const forged = { ...receipt, signature: "A".repeat(86) };
  harness.replaceStoredReceipt(forged);

  assert.equal(await harness.authority.verify(forged, target), false);
});
