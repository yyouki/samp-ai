import {
  createPublicKey,
  randomUUID,
  sign as signEd25519,
  timingSafeEqual,
  verify as verifyEd25519,
  type KeyObject
} from "node:crypto";
import { SampAiError } from "../core/errors.js";
import type {
  ActorIdentity,
  ApprovalReceipt,
  ApprovalTarget,
  ApprovalVerifier
} from "../shared/contracts.js";
import type { TrustedRequestPrincipal } from "./execution-context-factory.js";

const APPROVAL_PERMISSION = "mapping.approve";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/i;
const TOOL_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/;
const KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;

export interface ApprovalAuthorityRequest {
  readonly approvalRequestId: string;
  readonly toolId: string;
  readonly revisionId: string;
  readonly draftHash: string;
  readonly serverInstanceId: string;
  readonly projectId: string;
  readonly requestedBy: string;
  readonly status: "pending" | "approved" | "rejected";
  readonly receipt?: ApprovalReceipt;
}

export interface ApprovalAuthorityStore {
  getApprovalRequest(approvalRequestId: string): Promise<ApprovalAuthorityRequest | undefined>;
  recordApprovalReceipt(
    approvalRequestId: string,
    receipt: ApprovalReceipt
  ): Promise<ApprovalAuthorityRequest>;
}

/** Resolves permissions from a session or identity provider trusted by the host. */
export interface ApprovalReviewerResolver {
  resolve(
    principal: TrustedRequestPrincipal,
    serverInstanceId: string,
    projectId: string
  ): Promise<ActorIdentity>;
}

export interface ApprovalSigningKey {
  readonly keyId: string;
  /** Keep this key in a secret manager or protected process memory; never in repository or database. */
  readonly privateKey: KeyObject;
}

export interface ApprovalSigningKeyProvider {
  getActiveSigningKey(): Promise<ApprovalSigningKey>;
}

export interface ApprovalVerificationKey {
  readonly publicKey: KeyObject;
  readonly revoked?: boolean;
}

/** Retain old public keys for verification; mark compromised or retired keys revoked as policy requires. */
export interface ApprovalVerificationKeyResolver {
  resolvePublicKey(keyId: string): Promise<ApprovalVerificationKey | undefined>;
}

export interface SignedApprovalReceipt extends ApprovalReceipt {
  readonly approvalRequestId: string;
  readonly revisionId: string;
  readonly keyId: string;
  readonly expiresAt: string;
}

export interface Ed25519ApprovalAuthorityOptions {
  /** Receipt lifetime. Defaults to five minutes. */
  readonly ttlMs?: number;
  /** Maximum accepted lifetime when verifying a receipt. Defaults to fifteen minutes. */
  readonly maxReceiptLifetimeMs?: number;
  /** Allowed clock difference for issuedAt. Defaults to thirty seconds. */
  readonly clockSkewMs?: number;
  /** Injectable clock for deterministic tests. */
  readonly clock?: () => Date;
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function isValidTimestamp(value: string): boolean {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function canonicalPayload(receipt: SignedApprovalReceipt): string {
  // Explicit field order makes the signed bytes deterministic across runtimes.
  return JSON.stringify({
    version: 1,
    keyId: receipt.keyId,
    approvalId: receipt.approvalId,
    approvalRequestId: receipt.approvalRequestId,
    revisionId: receipt.revisionId,
    approvedBy: receipt.approvedBy,
    toolId: receipt.toolId,
    draftHash: receipt.draftHash.toLowerCase(),
    serverInstanceId: receipt.serverInstanceId,
    projectId: receipt.projectId,
    issuedAt: receipt.issuedAt,
    expiresAt: receipt.expiresAt
  });
}

function sameReceipt(left: ApprovalReceipt, right: ApprovalReceipt): boolean {
  const a = left as Partial<SignedApprovalReceipt>;
  const b = right as Partial<SignedApprovalReceipt>;
  return a.approvalId === b.approvalId &&
    a.approvalRequestId === b.approvalRequestId &&
    a.revisionId === b.revisionId &&
    a.approvedBy === b.approvedBy &&
    a.toolId === b.toolId &&
    a.draftHash === b.draftHash &&
    a.serverInstanceId === b.serverInstanceId &&
    a.projectId === b.projectId &&
    a.issuedAt === b.issuedAt &&
    a.expiresAt === b.expiresAt &&
    a.keyId === b.keyId &&
    a.signature === b.signature;
}

function parseSignedReceipt(receipt: ApprovalReceipt): SignedApprovalReceipt | undefined {
  if (!receipt || typeof receipt !== "object") return undefined;
  const candidate = receipt as Partial<SignedApprovalReceipt>;
  if (
    typeof candidate.approvalId !== "string" || !UUID_PATTERN.test(candidate.approvalId) ||
    typeof candidate.approvalRequestId !== "string" || !UUID_PATTERN.test(candidate.approvalRequestId) ||
    typeof candidate.revisionId !== "string" || !UUID_PATTERN.test(candidate.revisionId) ||
    typeof candidate.approvedBy !== "string" || !isSafeActorId(candidate.approvedBy) ||
    typeof candidate.toolId !== "string" || !TOOL_PATTERN.test(candidate.toolId) ||
    typeof candidate.draftHash !== "string" || !HASH_PATTERN.test(candidate.draftHash) ||
    typeof candidate.serverInstanceId !== "string" || !IDENTIFIER_PATTERN.test(candidate.serverInstanceId) ||
    typeof candidate.projectId !== "string" || !IDENTIFIER_PATTERN.test(candidate.projectId) ||
    typeof candidate.keyId !== "string" || !KEY_ID_PATTERN.test(candidate.keyId) ||
    typeof candidate.issuedAt !== "string" || !isValidTimestamp(candidate.issuedAt) ||
    typeof candidate.expiresAt !== "string" || !isValidTimestamp(candidate.expiresAt) ||
    typeof candidate.signature !== "string" || !SIGNATURE_PATTERN.test(candidate.signature)
  ) {
    return undefined;
  }
  return candidate as SignedApprovalReceipt;
}

function isSafeActorId(value: unknown): value is string {
  return typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 128 &&
    !Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    });
}

function assertRequestRecord(request: ApprovalAuthorityRequest): void {
  if (
    !request ||
    !UUID_PATTERN.test(request.approvalRequestId) ||
    !UUID_PATTERN.test(request.revisionId) ||
    !TOOL_PATTERN.test(request.toolId) ||
    !HASH_PATTERN.test(request.draftHash) ||
    !IDENTIFIER_PATTERN.test(request.serverInstanceId) ||
    !IDENTIFIER_PATTERN.test(request.projectId) ||
    !isSafeActorId(request.requestedBy) ||
    !["pending", "approved", "rejected"].includes(request.status)
  ) {
    fail("Approval storage returned a malformed request.", "APPROVAL_REQUEST_INVALID");
  }
}

export class Ed25519ApprovalAuthority implements ApprovalVerifier {
  private readonly ttlMs: number;
  private readonly maxReceiptLifetimeMs: number;
  private readonly clockSkewMs: number;
  private readonly clock: () => Date;

  constructor(
    private readonly store: ApprovalAuthorityStore,
    private readonly reviewers: ApprovalReviewerResolver,
    private readonly signingKeys: ApprovalSigningKeyProvider,
    private readonly verificationKeys: ApprovalVerificationKeyResolver,
    options: Ed25519ApprovalAuthorityOptions = {}
  ) {
    this.ttlMs = options.ttlMs ?? 5 * 60_000;
    this.maxReceiptLifetimeMs = options.maxReceiptLifetimeMs ?? 15 * 60_000;
    this.clockSkewMs = options.clockSkewMs ?? 30_000;
    this.clock = options.clock ?? (() => new Date());

    if (
      !Number.isInteger(this.ttlMs) || this.ttlMs < 30_000 ||
      !Number.isInteger(this.maxReceiptLifetimeMs) ||
      this.maxReceiptLifetimeMs < this.ttlMs || this.maxReceiptLifetimeMs > 60 * 60_000 ||
      !Number.isInteger(this.clockSkewMs) || this.clockSkewMs < 0 || this.clockSkewMs > 60_000
    ) {
      throw new Error("Approval receipt lifetime or clock-skew configuration is outside supported bounds.");
    }
  }

  /** Issues a receipt only for a pending request and an independently authorized reviewer. */
  async approve(
    principal: TrustedRequestPrincipal,
    approvalRequestId: string
  ): Promise<SignedApprovalReceipt> {
    if (
      !principal ||
      typeof principal.subject !== "string" ||
      !isSafeActorId(principal.subject) ||
      !UUID_PATTERN.test(approvalRequestId)
    ) {
      fail("An authenticated principal and valid approval request ID are required.", "APPROVAL_IDENTITY_REQUIRED");
    }

    const request = await this.store.getApprovalRequest(approvalRequestId);
    if (!request) fail("Approval request was not found.", "APPROVAL_REQUEST_NOT_FOUND");
    assertRequestRecord(request);
    if (request.status !== "pending") {
      fail("Only pending approval requests can receive a new decision.", "APPROVAL_REQUEST_STATE_CONFLICT");
    }

    const reviewer = await this.reviewers.resolve(
      principal,
      request.serverInstanceId,
      request.projectId
    );
    if (
      !reviewer ||
      reviewer.id !== principal.subject ||
      !isSafeActorId(reviewer.id)
    ) {
      fail("Reviewer identity does not match the authenticated principal.", "APPROVAL_REVIEWER_IDENTITY_MISMATCH");
    }
    if (!reviewer.permissions.includes(APPROVAL_PERMISSION)) {
      fail("Reviewer lacks the mapping.approve permission.", "APPROVAL_PERMISSION_DENIED");
    }
    if (reviewer.id === request.requestedBy) {
      fail("A requester cannot approve their own mapping request.", "APPROVAL_SELF_APPROVAL_FORBIDDEN");
    }

    const key = await this.signingKeys.getActiveSigningKey();
    if (
      !key ||
      !KEY_ID_PATTERN.test(key.keyId) ||
      key.privateKey.type !== "private" ||
      key.privateKey.asymmetricKeyType !== "ed25519"
    ) {
      fail("The active approval signing key is missing or is not an Ed25519 private key.", "APPROVAL_SIGNING_KEY_INVALID");
    }

    // Refuse to issue receipts with a key that the configured verifier does not trust.
    const trustedKey = await this.verificationKeys.resolvePublicKey(key.keyId);
    if (
      !trustedKey ||
      trustedKey.revoked === true ||
      trustedKey.publicKey.type !== "public" ||
      trustedKey.publicKey.asymmetricKeyType !== "ed25519"
    ) {
      fail("The active approval key has no trusted, non-revoked Ed25519 public key.", "APPROVAL_SIGNING_KEY_UNTRUSTED");
    }
    const derivedPublic = createPublicKey(key.privateKey).export({ type: "spki", format: "der" });
    const configuredPublic = trustedKey.publicKey.export({ type: "spki", format: "der" });
    const derivedBytes = Buffer.from(derivedPublic);
    const configuredBytes = Buffer.from(configuredPublic);
    if (
      derivedBytes.length !== configuredBytes.length ||
      !timingSafeEqual(derivedBytes, configuredBytes)
    ) {
      fail("The active private key does not match the trusted public key for its key ID.", "APPROVAL_SIGNING_KEY_MISMATCH");
    }

    const now = this.clock();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
      fail("Approval authority clock returned an invalid date.", "APPROVAL_CLOCK_INVALID");
    }
    const issuedAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + this.ttlMs).toISOString();
    const unsigned: SignedApprovalReceipt = {
      approvalId: randomUUID(),
      approvalRequestId: request.approvalRequestId,
      revisionId: request.revisionId,
      approvedBy: reviewer.id,
      toolId: request.toolId,
      draftHash: request.draftHash.toLowerCase(),
      serverInstanceId: request.serverInstanceId,
      projectId: request.projectId,
      issuedAt,
      expiresAt,
      keyId: key.keyId,
      signature: ""
    };
    const signature = signEd25519(
      null,
      Buffer.from(canonicalPayload(unsigned), "utf8"),
      key.privateKey
    ).toString("base64url");
    const receipt: SignedApprovalReceipt = Object.freeze({ ...unsigned, signature });

    const stored = await this.store.recordApprovalReceipt(request.approvalRequestId, receipt);
    if (
      stored.status !== "approved" ||
      !stored.receipt ||
      !sameReceipt(stored.receipt, receipt)
    ) {
      fail("Approval storage did not persist the exact signed receipt.", "APPROVAL_RECEIPT_PERSISTENCE_FAILED");
    }
    return receipt;
  }

  /** Verifies signature, current key status, stored decision, reviewer separation, and exact revision scope. */
  async verify(receipt: ApprovalReceipt, target: ApprovalTarget): Promise<boolean> {
    const signed = parseSignedReceipt(receipt);
    if (!signed) return false;

    const now = this.clock();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return false;
    const issuedAt = Date.parse(signed.issuedAt);
    const expiresAt = Date.parse(signed.expiresAt);
    if (
      issuedAt > now.getTime() + this.clockSkewMs ||
      expiresAt <= now.getTime() ||
      expiresAt <= issuedAt ||
      expiresAt - issuedAt > this.maxReceiptLifetimeMs
    ) {
      return false;
    }

    if (
      target.toolId !== signed.toolId ||
      target.draftHash.toLowerCase() !== signed.draftHash.toLowerCase() ||
      target.serverInstanceId !== signed.serverInstanceId ||
      target.projectId !== signed.projectId ||
      target.revisionId !== signed.revisionId
    ) {
      return false;
    }

    const request = await this.store.getApprovalRequest(signed.approvalRequestId);
    if (!request) return false;
    assertRequestRecord(request);
    if (
      request.status !== "approved" ||
      request.approvalRequestId !== signed.approvalRequestId ||
      request.revisionId !== signed.revisionId ||
      request.toolId !== signed.toolId ||
      request.draftHash.toLowerCase() !== signed.draftHash.toLowerCase() ||
      request.serverInstanceId !== signed.serverInstanceId ||
      request.projectId !== signed.projectId ||
      request.requestedBy === signed.approvedBy ||
      !request.receipt ||
      !sameReceipt(request.receipt, signed)
    ) {
      return false;
    }

    const key = await this.verificationKeys.resolvePublicKey(signed.keyId);
    if (
      !key ||
      key.revoked === true ||
      key.publicKey.type !== "public" ||
      key.publicKey.asymmetricKeyType !== "ed25519"
    ) {
      return false;
    }

    return verifyEd25519(
      null,
      Buffer.from(canonicalPayload(signed), "utf8"),
      key.publicKey,
      Buffer.from(signed.signature, "base64url")
    );
  }
}
