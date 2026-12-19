import { SampAiError } from "../core/errors.js";
import type { TrustedRequestPrincipal } from "./execution-context-factory.js";
import type { ApprovalReviewerResolver } from "./approval-authority.js";

const APPROVAL_PERMISSION = "mapping.approve";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ApprovalDecisionRequest {
  readonly approvalRequestId: string;
  readonly requestedBy: string;
  readonly serverInstanceId: string;
  readonly projectId: string;
  readonly status: "pending" | "approved" | "rejected";
  readonly resolvedBy?: string;
  readonly rejectionReason?: string;
  readonly resolvedAt?: string;
}

export interface ApprovalDecisionResult extends ApprovalDecisionRequest {
  readonly status: "rejected";
  readonly resolvedBy?: string;
  readonly rejectionReason?: string;
  readonly resolvedAt?: string;
}

/** Storage must persist the rejection and its audit event in one transaction. */
export interface ApprovalDecisionStore {
  getApprovalRequest(approvalRequestId: string): Promise<ApprovalDecisionRequest | undefined>;
  rejectRequest(
    approvalRequestId: string,
    rejectedBy: string,
    reason: string
  ): Promise<ApprovalDecisionRequest>;
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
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

function normalizeReason(reason: string): string {
  if (typeof reason !== "string") {
    return fail("A rejection reason is required.", "APPROVAL_REJECTION_INVALID");
  }
  const normalized = reason.trim();
  if (
    normalized.length === 0 ||
    normalized.length > 2048 ||
    Array.from(normalized).some((character) => {
      const code = character.charCodeAt(0);
      return (code < 32 && code !== 9 && code !== 10) || code === 127;
    })
  ) {
    return fail(
      "Rejection reason must contain 1-2048 characters without invalid control characters.",
      "APPROVAL_REJECTION_INVALID"
    );
  }
  return normalized;
}

/** Authenticates the reviewer before a rejection can reach the persistence port. */
export class TrustedMappingApprovalDecisionService {
  constructor(
    private readonly store: ApprovalDecisionStore,
    private readonly reviewers: ApprovalReviewerResolver
  ) {}

  async reject(
    principal: TrustedRequestPrincipal,
    approvalRequestId: string,
    reason: string
  ): Promise<ApprovalDecisionResult> {
    if (
      !principal ||
      !isSafeActorId(principal.subject) ||
      !UUID_PATTERN.test(approvalRequestId)
    ) {
      fail(
        "An authenticated principal and valid approval request ID are required.",
        "APPROVAL_IDENTITY_REQUIRED"
      );
    }
    const normalizedReason = normalizeReason(reason);
    const request = await this.store.getApprovalRequest(approvalRequestId);
    if (!request) fail("Approval request was not found.", "APPROVAL_REQUEST_NOT_FOUND");
    if (
      request.approvalRequestId !== approvalRequestId ||
      !isSafeActorId(request.requestedBy) ||
      !isSafeActorId(request.serverInstanceId) ||
      !isSafeActorId(request.projectId) ||
      !["pending", "approved", "rejected"].includes(request.status)
    ) {
      fail("Approval storage returned a malformed request.", "APPROVAL_REQUEST_INVALID");
    }

    const reviewer = await this.reviewers.resolve(
      principal,
      request.serverInstanceId,
      request.projectId
    );
    if (!reviewer || reviewer.id !== principal.subject || !isSafeActorId(reviewer.id)) {
      fail(
        "Reviewer identity does not match the authenticated principal.",
        "APPROVAL_REVIEWER_IDENTITY_MISMATCH"
      );
    }
    if (!reviewer.permissions.includes(APPROVAL_PERMISSION)) {
      fail("Reviewer lacks the mapping.approve permission.", "APPROVAL_PERMISSION_DENIED");
    }
    if (reviewer.id === request.requestedBy) {
      fail(
        "A requester cannot decide their own mapping approval request.",
        "APPROVAL_SELF_DECISION_FORBIDDEN"
      );
    }

    // Exact retries are safe; conflicting or opposite decisions stay immutable.
    if (request.status === "rejected") {
      if (
        request.resolvedBy === reviewer.id &&
        request.rejectionReason === normalizedReason
      ) {
        if (typeof request.resolvedAt !== "string" || !Number.isFinite(Date.parse(request.resolvedAt))) {
          fail("Stored rejection is missing its resolution timestamp.", "APPROVAL_REQUEST_INVALID");
        }
        return request as ApprovalDecisionResult;
      }
      fail("Approval request already has a different final decision.", "APPROVAL_REQUEST_STATE_CONFLICT");
    }
    if (request.status !== "pending") {
      fail("Only pending approval requests can be rejected.", "APPROVAL_REQUEST_STATE_CONFLICT");
    }

    const result = await this.store.rejectRequest(
      approvalRequestId,
      reviewer.id,
      normalizedReason
    );
    if (
      result.status !== "rejected" ||
      result.approvalRequestId !== approvalRequestId ||
      result.resolvedBy !== reviewer.id ||
      result.rejectionReason !== normalizedReason ||
      typeof result.resolvedAt !== "string" ||
      !Number.isFinite(Date.parse(result.resolvedAt))
    ) {
      fail("Approval store did not persist the exact rejection decision.", "APPROVAL_DECISION_PERSISTENCE_FAILED");
    }
    return result as ApprovalDecisionResult;
  }
}
