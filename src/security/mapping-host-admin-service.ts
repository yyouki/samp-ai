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

const HOST_ADMIN_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export interface HostAdminAccessibleProjectScope {
  readonly serverInstanceId: string;
  readonly projectId: string;
}

export interface HostAdminProjectScopeDiscovery {
  listAccessibleProjects(
    principal: TrustedRequestPrincipal,
    limit: number
  ): Promise<readonly HostAdminAccessibleProjectScope[]>;
}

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
  /** Optional exact-project discovery backed by the authenticated actor's grants. */
  readonly scopeDiscovery?: HostAdminProjectScopeDiscovery;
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

  async listAccessibleProjects(
    principal: TrustedRequestPrincipal,
    limit = 200
  ): Promise<readonly HostAdminAccessibleProjectScope[]> {
    if (
      !principal ||
      typeof principal.subject !== "string" ||
      principal.subject.trim().length === 0 ||
      principal.subject.length > 512 ||
      Array.from(principal.subject).some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || (code >= 0x7f && code <= 0x9f);
      })
    ) {
      fail("An authenticated host principal is required for project discovery.", "HOST_ADMIN_SCOPE_IDENTITY_REQUIRED");
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      fail("Project discovery limit must be between 1 and 200.", "HOST_ADMIN_SCOPE_QUERY_INVALID");
    }
    if (!this.ports.scopeDiscovery) {
      fail("Project scope discovery is not configured on this host.", "HOST_ADMIN_SCOPE_DISCOVERY_UNAVAILABLE");
    }

    const scopes = await this.ports.scopeDiscovery.listAccessibleProjects(principal, limit);
    if (!Array.isArray(scopes) || scopes.length > limit) {
      fail("Project scope discovery returned an invalid result.", "HOST_ADMIN_SCOPE_RESULT_INVALID");
    }
    const seen = new Set<string>();
    return Object.freeze(scopes.map((scope) => {
      if (
        !scope ||
        typeof scope.serverInstanceId !== "string" ||
        !HOST_ADMIN_IDENTIFIER_PATTERN.test(scope.serverInstanceId) ||
        typeof scope.projectId !== "string" ||
        !HOST_ADMIN_IDENTIFIER_PATTERN.test(scope.projectId)
      ) {
        fail("Project scope discovery returned a malformed scope.", "HOST_ADMIN_SCOPE_RESULT_INVALID");
      }
      const key = JSON.stringify([scope.serverInstanceId, scope.projectId]);
      if (seen.has(key)) {
        fail("Project scope discovery returned duplicate scopes.", "HOST_ADMIN_SCOPE_RESULT_INVALID");
      }
      seen.add(key);
      return Object.freeze({
        serverInstanceId: scope.serverInstanceId,
        projectId: scope.projectId
      });
    }));
  }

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
