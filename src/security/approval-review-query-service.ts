import { SampAiError } from "../core/errors.js";
import type { ApprovalReviewerResolver } from "./approval-authority.js";
import type { TrustedRequestPrincipal } from "./execution-context-factory.js";

const APPROVAL_PERMISSION = "mapping.approve";
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOOL_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/i;

export type ApprovalReviewStatus = "pending" | "approved" | "rejected";
export type ApprovalReviewStatusFilter = ApprovalReviewStatus | "all";

export interface ApprovalReviewRequest {
  readonly approvalRequestId: string;
  readonly requestId: string;
  readonly toolId: string;
  readonly revisionId: string;
  readonly draftHash: string;
  readonly serverInstanceId: string;
  readonly projectId: string;
  readonly requestedBy: string;
  readonly status: ApprovalReviewStatus;
  readonly createdAt: string;
  readonly resolvedAt?: string;
  readonly resolvedBy?: string;
  readonly rejectionReason?: string;
}

export interface ApprovalReviewDecision {
  readonly decisionId: string;
  readonly approvalRequestId: string;
  readonly serverInstanceId: string;
  readonly projectId: string;
  readonly toolId: string;
  readonly revisionId: string;
  readonly draftHash: string;
  readonly decision: "approved" | "rejected";
  readonly decidedBy: string;
  readonly decidedAt: string;
  readonly rejectionReason?: string;
  readonly approvalId?: string;
  readonly keyId?: string;
  readonly receiptIssuedAt?: string;
  readonly receiptExpiresAt?: string;
}

export interface ApprovalReviewQueryStore {
  listApprovalRequests(
    serverInstanceId: string,
    projectId: string,
    limit?: number,
    status?: ApprovalReviewStatus
  ): Promise<readonly ApprovalReviewRequest[]>;
  listApprovalDecisions(
    serverInstanceId: string,
    projectId: string,
    limit?: number
  ): Promise<readonly ApprovalReviewDecision[]>;
}

export interface ApprovalReviewQueryOptions {
  readonly limit?: number;
  /** Defaults to "pending"; use "all" to include every approval state. */
  readonly status?: ApprovalReviewStatusFilter;
}

export interface ApprovalReviewSnapshot {
  readonly requests: readonly ApprovalReviewRequest[];
  readonly decisions: readonly ApprovalReviewDecision[];
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function isSafeText(value: unknown, maxLength = 128): value is string {
  return typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maxLength &&
    !Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    });
}

function validateQuery(
  serverInstanceId: string,
  projectId: string,
  options: ApprovalReviewQueryOptions
): { readonly limit: number; readonly status?: ApprovalReviewStatus } {
  if (!IDENTIFIER_PATTERN.test(serverInstanceId) || !IDENTIFIER_PATTERN.test(projectId)) {
    fail("Approval review requires a valid server and project scope.", "APPROVAL_REVIEW_SCOPE_INVALID");
  }
  const limit = options.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    fail("Approval review limit must be between 1 and 500.", "APPROVAL_QUERY_INVALID");
  }
  const status = options.status ?? "pending";
  if (!["pending", "approved", "rejected", "all"].includes(status)) {
    fail("Approval review status filter is invalid.", "APPROVAL_QUERY_INVALID");
  }
  return {
    limit,
    ...(status === "all" ? {} : { status })
  };
}

function validateRequestRow(
  row: ApprovalReviewRequest,
  serverInstanceId: string,
  projectId: string
): void {
  if (
    !row ||
    !UUID_PATTERN.test(row.approvalRequestId) ||
    !IDENTIFIER_PATTERN.test(row.requestId) ||
    !TOOL_PATTERN.test(row.toolId) ||
    !UUID_PATTERN.test(row.revisionId) ||
    !HASH_PATTERN.test(row.draftHash) ||
    row.serverInstanceId !== serverInstanceId ||
    row.projectId !== projectId ||
    !isSafeText(row.requestedBy) ||
    !["pending", "approved", "rejected"].includes(row.status) ||
    !Number.isFinite(Date.parse(row.createdAt)) ||
    (row.resolvedAt !== undefined && !Number.isFinite(Date.parse(row.resolvedAt))) ||
    (row.resolvedBy !== undefined && !isSafeText(row.resolvedBy)) ||
    (row.rejectionReason !== undefined && !isSafeText(row.rejectionReason, 2048))
  ) {
    fail(
      "Approval storage returned a malformed or out-of-scope request.",
      "APPROVAL_REVIEW_ROW_INVALID"
    );
  }
}

function validateDecisionRow(
  row: ApprovalReviewDecision,
  serverInstanceId: string,
  projectId: string
): void {
  if (
    !row ||
    !UUID_PATTERN.test(row.decisionId) ||
    !UUID_PATTERN.test(row.approvalRequestId) ||
    row.serverInstanceId !== serverInstanceId ||
    row.projectId !== projectId ||
    !TOOL_PATTERN.test(row.toolId) ||
    !UUID_PATTERN.test(row.revisionId) ||
    !HASH_PATTERN.test(row.draftHash) ||
    !["approved", "rejected"].includes(row.decision) ||
    !isSafeText(row.decidedBy) ||
    !Number.isFinite(Date.parse(row.decidedAt)) ||
    (row.decision === "approved" && !isSafeText(row.approvalId)) ||
    (row.decision === "rejected" && !isSafeText(row.rejectionReason, 2048)) ||
    (row.keyId !== undefined && !IDENTIFIER_PATTERN.test(row.keyId)) ||
    (row.receiptIssuedAt !== undefined && !Number.isFinite(Date.parse(row.receiptIssuedAt))) ||
    (row.receiptExpiresAt !== undefined && !Number.isFinite(Date.parse(row.receiptExpiresAt))) ||
    (row.receiptIssuedAt !== undefined && row.receiptExpiresAt !== undefined &&
      Date.parse(row.receiptExpiresAt) <= Date.parse(row.receiptIssuedAt))
  ) {
    fail(
      "Approval storage returned a malformed or out-of-scope decision.",
      "APPROVAL_REVIEW_ROW_INVALID"
    );
  }
}

/** Read-only approval review access guarded by a trusted reviewer identity and exact scope permissions. */
export class TrustedMappingApprovalReviewService {
  constructor(
    private readonly store: ApprovalReviewQueryStore,
    private readonly reviewers: ApprovalReviewerResolver
  ) {}

  async listRequests(
    principal: TrustedRequestPrincipal,
    serverInstanceId: string,
    projectId: string,
    options: ApprovalReviewQueryOptions = {}
  ): Promise<readonly ApprovalReviewRequest[]> {
    const query = validateQuery(serverInstanceId, projectId, options);
    await this.assertReviewer(principal, serverInstanceId, projectId);
    const rows = await this.store.listApprovalRequests(
      serverInstanceId,
      projectId,
      query.limit,
      query.status
    );
    if (rows.length > query.limit) {
      fail("Approval storage exceeded the requested query limit.", "APPROVAL_REVIEW_ROW_INVALID");
    }
    const seen = new Set<string>();
    for (const row of rows) {
      validateRequestRow(row, serverInstanceId, projectId);
      if (seen.has(row.approvalRequestId)) {
        fail("Approval storage returned duplicate review requests.", "APPROVAL_REVIEW_ROW_INVALID");
      }
      seen.add(row.approvalRequestId);
      if (query.status && row.status !== query.status) {
        fail("Approval storage ignored the requested status filter.", "APPROVAL_REVIEW_ROW_INVALID");
      }
    }
    // Return an immutable, signature-free view; the signed receipt stays in the approval authority.
    return Object.freeze(rows.map((row) => Object.freeze({
      approvalRequestId: row.approvalRequestId,
      requestId: row.requestId,
      toolId: row.toolId,
      revisionId: row.revisionId,
      draftHash: row.draftHash,
      serverInstanceId: row.serverInstanceId,
      projectId: row.projectId,
      requestedBy: row.requestedBy,
      status: row.status,
      createdAt: row.createdAt,
      ...(row.resolvedAt ? { resolvedAt: row.resolvedAt } : {}),
      ...(row.resolvedBy ? { resolvedBy: row.resolvedBy } : {}),
      ...(row.rejectionReason ? { rejectionReason: row.rejectionReason } : {})
    })));
  }

  async listDecisions(
    principal: TrustedRequestPrincipal,
    serverInstanceId: string,
    projectId: string,
    limit = 100
  ): Promise<readonly ApprovalReviewDecision[]> {
    const query = validateQuery(serverInstanceId, projectId, { limit, status: "all" });
    await this.assertReviewer(principal, serverInstanceId, projectId);
    const rows = await this.store.listApprovalDecisions(
      serverInstanceId,
      projectId,
      query.limit
    );
    if (rows.length > query.limit) {
      fail("Approval storage exceeded the requested query limit.", "APPROVAL_REVIEW_ROW_INVALID");
    }
    const seen = new Set<string>();
    for (const row of rows) {
      validateDecisionRow(row, serverInstanceId, projectId);
      if (seen.has(row.decisionId) || seen.has("request:" + row.approvalRequestId)) {
        fail("Approval storage returned duplicate decision audit rows.", "APPROVAL_REVIEW_ROW_INVALID");
      }
      seen.add(row.decisionId);
      seen.add("request:" + row.approvalRequestId);
    }
    return Object.freeze(rows.map((row) => this.toDecisionView(row)));
  }

  async getSnapshot(
    principal: TrustedRequestPrincipal,
    serverInstanceId: string,
    projectId: string,
    options: ApprovalReviewQueryOptions = {}
  ): Promise<ApprovalReviewSnapshot> {
    const query = validateQuery(serverInstanceId, projectId, options);
    await this.assertReviewer(principal, serverInstanceId, projectId);
    const [requests, decisions] = await Promise.all([
      this.store.listApprovalRequests(serverInstanceId, projectId, query.limit, query.status),
      this.store.listApprovalDecisions(serverInstanceId, projectId, query.limit)
    ]);
    if (requests.length > query.limit || decisions.length > query.limit) {
      fail("Approval storage exceeded the requested query limit.", "APPROVAL_REVIEW_ROW_INVALID");
    }
    const requestIds = new Set<string>();
    for (const row of requests) {
      validateRequestRow(row, serverInstanceId, projectId);
      if (requestIds.has(row.approvalRequestId) || (query.status && row.status !== query.status)) {
        fail("Approval storage returned duplicate or incorrectly filtered requests.", "APPROVAL_REVIEW_ROW_INVALID");
      }
      requestIds.add(row.approvalRequestId);
    }
    const decisionIds = new Set<string>();
    const decidedRequests = new Set<string>();
    for (const row of decisions) {
      validateDecisionRow(row, serverInstanceId, projectId);
      if (decisionIds.has(row.decisionId) || decidedRequests.has(row.approvalRequestId)) {
        fail("Approval storage returned duplicate decision audit rows.", "APPROVAL_REVIEW_ROW_INVALID");
      }
      decisionIds.add(row.decisionId);
      decidedRequests.add(row.approvalRequestId);
    }
    return Object.freeze({
      requests: Object.freeze(requests.map((row) => Object.freeze({
        approvalRequestId: row.approvalRequestId,
        requestId: row.requestId,
        toolId: row.toolId,
        revisionId: row.revisionId,
        draftHash: row.draftHash,
        serverInstanceId: row.serverInstanceId,
        projectId: row.projectId,
        requestedBy: row.requestedBy,
        status: row.status,
        createdAt: row.createdAt,
        ...(row.resolvedAt ? { resolvedAt: row.resolvedAt } : {}),
        ...(row.resolvedBy ? { resolvedBy: row.resolvedBy } : {}),
        ...(row.rejectionReason ? { rejectionReason: row.rejectionReason } : {})
      }))),
      decisions: Object.freeze(decisions.map((row) => this.toDecisionView(row)))
    });
  }

  private toDecisionView(row: ApprovalReviewDecision): ApprovalReviewDecision {
    // Construct an explicit allowlist so accidental extra storage fields, including signatures, never leak.
    return Object.freeze({
      decisionId: row.decisionId,
      approvalRequestId: row.approvalRequestId,
      serverInstanceId: row.serverInstanceId,
      projectId: row.projectId,
      toolId: row.toolId,
      revisionId: row.revisionId,
      draftHash: row.draftHash,
      decision: row.decision,
      decidedBy: row.decidedBy,
      decidedAt: row.decidedAt,
      ...(row.rejectionReason ? { rejectionReason: row.rejectionReason } : {}),
      ...(row.approvalId ? { approvalId: row.approvalId } : {}),
      ...(row.keyId ? { keyId: row.keyId } : {}),
      ...(row.receiptIssuedAt ? { receiptIssuedAt: row.receiptIssuedAt } : {}),
      ...(row.receiptExpiresAt ? { receiptExpiresAt: row.receiptExpiresAt } : {})
    });
  }

  private async assertReviewer(
    principal: TrustedRequestPrincipal,
    serverInstanceId: string,
    projectId: string
  ): Promise<void> {
    if (!principal || !isSafeText(principal.subject)) {
      fail("An authenticated principal is required for approval review.", "APPROVAL_IDENTITY_REQUIRED");
    }
    const reviewer = await this.reviewers.resolve(principal, serverInstanceId, projectId);
    if (!reviewer || reviewer.id !== principal.subject || !isSafeText(reviewer.id)) {
      fail(
        "Reviewer identity does not match the authenticated principal.",
        "APPROVAL_REVIEWER_IDENTITY_MISMATCH"
      );
    }
    if (!reviewer.permissions.includes(APPROVAL_PERMISSION)) {
      fail("Reviewer lacks the mapping.approve permission.", "APPROVAL_PERMISSION_DENIED");
    }
  }
}
