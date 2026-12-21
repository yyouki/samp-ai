import { SampAiError } from "../core/errors.js";
import type { MappingTemplateScope } from "../mapping/object-group-templates.js";
import type {
  MappingServerObjectInventoryEvent,
  MappingServerObjectInventoryRecord,
  MappingServerObjectStatus,
  ReconcileMappingServerObjectInput
} from "../mapping/server-object-inventory.js";
import type { TrustedRequestPrincipal } from "./execution-context-factory.js";
import type {
  ApprovalDecisionResult,
  TrustedMappingApprovalDecisionService
} from "./approval-decision-service.js";
import type {
  Ed25519ApprovalAuthority,
  SignedApprovalReceipt
} from "./approval-authority.js";
import type {
  ApprovalReviewDecision,
  ApprovalReviewQueryOptions,
  ApprovalReviewRequest,
  ApprovalReviewSnapshot,
  TrustedMappingApprovalReviewService
} from "./approval-review-query-service.js";
import type { TrustedMappingServerObjectInventoryService } from "./mapping-server-object-inventory-service.js";

const OBJECT_STATUSES = new Set<MappingServerObjectStatus>([
  "create_pending",
  "active",
  "destroy_pending",
  "destroyed",
  "restore_pending",
  "outcome_unknown",
  "not_created",
  "missing_after_restart"
]);

export type ApprovalReceiptMetadata = Omit<SignedApprovalReceipt, "signature">;

export interface MappingHostAdminOverviewOptions {
  readonly approvals?: ApprovalReviewQueryOptions;
  readonly objectStatus?: MappingServerObjectStatus;
  readonly objectLimit?: number;
}

/** Read-only, non-transactional overview for a single server/project scope. */
export interface MappingHostAdminOverview {
  readonly approvals: ApprovalReviewSnapshot;
  readonly objects: readonly MappingServerObjectInventoryRecord[];
}

export interface TrustedMappingHostAdminPorts {
  readonly approvalReview: Pick<
    TrustedMappingApprovalReviewService,
    "getSnapshot" | "listRequests" | "listDecisions"
  >;
  readonly approvalAuthority: Pick<Ed25519ApprovalAuthority, "approve">;
  readonly approvalDecisions: Pick<TrustedMappingApprovalDecisionService, "reject">;
  readonly inventory: Pick<
    TrustedMappingServerObjectInventoryService,
    "getObject" | "listObjects" | "listEvents" | "reconcileUnknown"
  >;
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function validateObjectQuery(
  status: MappingServerObjectStatus | undefined,
  limit: number
): void {
  if (status !== undefined && !OBJECT_STATUSES.has(status)) {
    fail("Mapping object inventory status filter is invalid.", "MAPPING_HOST_ADMIN_QUERY_INVALID");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    fail("Mapping object inventory limit must be between 1 and 500.", "MAPPING_HOST_ADMIN_QUERY_INVALID");
  }
}

/**
 * Stable application-service boundary for a host admin/reviewer UI.
 *
 * Every delegated operation retains the lower-level service's independent
 * reviewer or inventory permission check. This class is not an HTTP server
 * and never authenticates a principal itself.
 */
export class TrustedMappingHostAdminService {
  constructor(private readonly ports: TrustedMappingHostAdminPorts) {}

  async listApprovalRequests(
    principal: TrustedRequestPrincipal,
    serverInstanceId: string,
    projectId: string,
    options: ApprovalReviewQueryOptions = {}
  ): Promise<readonly ApprovalReviewRequest[]> {
    return this.ports.approvalReview.listRequests(
      principal,
      serverInstanceId,
      projectId,
      options
    );
  }

  async listApprovalDecisions(
    principal: TrustedRequestPrincipal,
    serverInstanceId: string,
    projectId: string,
    limit = 100
  ): Promise<readonly ApprovalReviewDecision[]> {
    return this.ports.approvalReview.listDecisions(
      principal,
      serverInstanceId,
      projectId,
      limit
    );
  }
  async getProjectOverview(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope,
    options: MappingHostAdminOverviewOptions = {}
  ): Promise<MappingHostAdminOverview> {
    const objectLimit = options.objectLimit ?? 100;
    validateObjectQuery(options.objectStatus, objectLimit);

    // The two guarded reads are independent and are not a database transaction.
    const [approvals, objects] = await Promise.all([
      this.ports.approvalReview.getSnapshot(
        principal,
        scope.serverInstanceId,
        scope.projectId,
        options.approvals
      ),
      this.ports.inventory.listObjects(
        principal,
        scope,
        options.objectStatus,
        objectLimit
      )
    ]);

    return Object.freeze({
      approvals,
      objects: Object.freeze([...objects])
    });
  }

  async approveRequest(
    principal: TrustedRequestPrincipal,
    approvalRequestId: string
  ): Promise<ApprovalReceiptMetadata> {
    const receipt = await this.ports.approvalAuthority.approve(principal, approvalRequestId);
    // Keep the signed receipt inside the trusted host; UI callers receive metadata only.
    const { signature, ...metadata } = receipt;
    void signature;
    return Object.freeze(metadata);
  }

  async rejectRequest(
    principal: TrustedRequestPrincipal,
    approvalRequestId: string,
    reason: string
  ): Promise<ApprovalDecisionResult> {
    return this.ports.approvalDecisions.reject(principal, approvalRequestId, reason);
  }

  async listObjects(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope,
    status?: MappingServerObjectStatus,
    limit = 100
  ): Promise<readonly MappingServerObjectInventoryRecord[]> {
    validateObjectQuery(status, limit);
    return this.ports.inventory.listObjects(principal, scope, status, limit);
  }

  async getObject(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope,
    objectId: string
  ): Promise<MappingServerObjectInventoryRecord | undefined> {
    return this.ports.inventory.getObject(principal, scope, objectId);
  }

  async listObjectEvents(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope,
    objectId: string,
    limit = 100
  ): Promise<readonly MappingServerObjectInventoryEvent[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      fail("Mapping object event limit must be between 1 and 500.", "MAPPING_HOST_ADMIN_QUERY_INVALID");
    }
    return this.ports.inventory.listEvents(principal, scope, objectId, limit);
  }

  async reconcileUnknownObject(
    principal: TrustedRequestPrincipal,
    input: Omit<ReconcileMappingServerObjectInput, "actorId">
  ): Promise<MappingServerObjectInventoryRecord> {
    // The inventory service derives actorId from the trusted principal and audits the transition.
    return this.ports.inventory.reconcileUnknown(principal, input);
  }
}
