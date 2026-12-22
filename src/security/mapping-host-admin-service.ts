import { SampAiError } from "../core/errors.js";
import type { AgentMessage } from "../agent/contracts.js";
import type { AgentConversationSummary } from "../agent/postgres-conversation-store.js";
import type { MappingTemplateScope } from "../mapping/object-group-templates.js";
import type {
  MappingDraftRevision,
  MappingDraftSceneSummary
} from "../mapping/preview-edit-orchestrator.js";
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
import { validateTextDrawLayout, type TextDrawLayout } from "../textdraw/layout.js";
import type {
  CreateTextDrawLayoutRevisionInput,
  TextDrawLayoutRevision
} from "../textdraw/postgres-layout-revision-store.js";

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
  assertCanAccessProject(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope
  ): Promise<void>;
}

export interface HostAdminConversationHistory {
  listConversations(
    serverInstanceId: string,
    actorId: string,
    projectId: string,
    limit: number
  ): Promise<readonly AgentConversationSummary[]>;
  load(conversationKey: string, limit: number): Promise<readonly AgentMessage[]>;
}

export interface HostAdminMappingRevisionHistory {
  listRevisions(
    serverInstanceId: string,
    projectId: string,
    limit: number
  ): Promise<readonly MappingDraftRevision[]>;
  listDraftSummaries(
    serverInstanceId: string,
    projectId: string,
    limit: number
  ): Promise<readonly MappingDraftSceneSummary[]>;
  listLatestRevisions(
    serverInstanceId: string,
    projectId: string,
    draftId: string,
    limit: number
  ): Promise<readonly MappingDraftRevision[]>;
  getRevision(revisionId: string): Promise<MappingDraftRevision | undefined>;
}

export interface HostAdminTextDrawLayoutHistory {
  createRevision(input: CreateTextDrawLayoutRevisionInput): Promise<TextDrawLayoutRevision>;
  getRevision(
    serverInstanceId: string,
    projectId: string,
    revisionId: string
  ): Promise<TextDrawLayoutRevision | undefined>;
  getLatestRevision(
    serverInstanceId: string,
    projectId: string,
    layoutId: string
  ): Promise<TextDrawLayoutRevision | undefined>;
  listRevisions(
    serverInstanceId: string,
    projectId: string,
    layoutId: string,
    limit: number
  ): Promise<readonly TextDrawLayoutRevision[]>;
  listLatestLayouts(
    serverInstanceId: string,
    projectId: string,
    limit: number
  ): Promise<readonly TextDrawLayoutRevision[]>;
}

export interface HostAdminTextDrawAuthorizer {
  assertCanManage(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope
  ): Promise<void>;
}

export interface HostAdminCreateTextDrawLayoutRevisionInput {
  readonly sourceRequestId: string;
  readonly parentRevisionId?: string;
  readonly layout: TextDrawLayout;
}

export interface HostAdminMappingSceneObject {
  readonly revision: MappingDraftRevision;
  readonly parentRevision: MappingDraftRevision | null;
}

export interface HostAdminMappingScene {
  readonly draftId: string;
  readonly objectCount: number;
  readonly truncated: boolean;
  readonly objects: readonly HostAdminMappingSceneObject[];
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
  /** Optional project discovery and permission checks backed by actor grants. */
  readonly scopeDiscovery?: HostAdminProjectScopeDiscovery;
  /** Optional read-only history store; host methods always derive actor ID from the principal. */
  readonly conversationHistory?: HostAdminConversationHistory;
  /** Optional immutable mapping revision history, normally backed by PostgresMappingDraftRevisionStore. */
  readonly revisionHistory?: HostAdminMappingRevisionHistory;
  /** Optional append-only TextDraw history, normally backed by PostgresTextDrawLayoutRevisionStore. */
  readonly textDrawHistory?: HostAdminTextDrawLayoutHistory;
  /** Must enforce the dedicated textdraw.manage permission for the exact project scope. */
  readonly textDrawAuthorizer?: HostAdminTextDrawAuthorizer;
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

const MAPPING_REVISION_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function freezeMappingRevision(
  revision: MappingDraftRevision,
  scope: MappingTemplateScope
): MappingDraftRevision {
  if (
    !revision ||
    revision.serverInstanceId !== scope.serverInstanceId ||
    revision.projectId !== scope.projectId ||
    !MAPPING_REVISION_UUID_PATTERN.test(revision.revisionId) ||
    !HOST_ADMIN_IDENTIFIER_PATTERN.test(revision.draftId) ||
    !HOST_ADMIN_IDENTIFIER_PATTERN.test(revision.objectId) ||
    !Number.isInteger(revision.modelId) ||
    revision.modelId < 1 ||
    revision.modelId > 65_535 ||
    !revision.position ||
    ![revision.position.x, revision.position.y, revision.position.z].every(Number.isFinite) ||
    !revision.rotation ||
    ![revision.rotation.x, revision.rotation.y, revision.rotation.z].every(Number.isFinite) ||
    !Number.isInteger(revision.interiorId) ||
    revision.interiorId < 0 ||
    revision.interiorId > 255 ||
    !Number.isInteger(revision.virtualWorldId) ||
    revision.virtualWorldId < 0 ||
    revision.virtualWorldId > 2_147_483_647 ||
    !/^[0-9a-f]{64}$/i.test(revision.contentHash) ||
    typeof revision.createdBy !== "string" ||
    revision.createdBy.length === 0 ||
    revision.createdBy.length > 512 ||
    Array.from(revision.createdBy).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || (code >= 0x7f && code <= 0x9f);
    }) ||
    !Number.isFinite(Date.parse(revision.createdAt))
  ) {
    fail("Mapping revision history returned a malformed or out-of-scope revision.", "HOST_ADMIN_MAPPING_REVISION_RESULT_INVALID");
  }

  if (
    revision.parentRevisionId !== undefined &&
    !MAPPING_REVISION_UUID_PATTERN.test(revision.parentRevisionId)
  ) {
    fail("Mapping revision history returned an invalid parent revision ID.", "HOST_ADMIN_MAPPING_REVISION_RESULT_INVALID");
  }

  const snapshot = structuredClone(revision);
  Object.freeze(snapshot.position);
  Object.freeze(snapshot.rotation);
  return Object.freeze(snapshot);
}

const TEXTDRAW_REVISION_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TEXTDRAW_SOURCE_REQUEST_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

function freezeTextDrawRevision(
  revision: TextDrawLayoutRevision,
  scope: MappingTemplateScope,
  expectedLayoutId?: string
): TextDrawLayoutRevision {
  if (!revision || typeof revision !== "object") {
    fail("TextDraw revision history returned a missing revision.", "HOST_ADMIN_TEXTDRAW_RESULT_INVALID");
  }
  const layout = validateTextDrawLayout(revision.layout).layout;
  if (
    revision.serverInstanceId !== scope.serverInstanceId ||
    layout.projectId !== scope.projectId ||
    (expectedLayoutId !== undefined && layout.layoutId !== expectedLayoutId) ||
    !TEXTDRAW_REVISION_UUID_PATTERN.test(revision.revisionId) ||
    (revision.parentRevisionId !== undefined &&
      !TEXTDRAW_REVISION_UUID_PATTERN.test(revision.parentRevisionId)) ||
    !TEXTDRAW_SOURCE_REQUEST_PATTERN.test(revision.sourceRequestId) ||
    !/^[0-9a-f]{64}$/i.test(revision.contentHash) ||
    typeof revision.createdBy !== "string" ||
    revision.createdBy.length < 1 ||
    revision.createdBy.length > 512 ||
    Array.from(revision.createdBy).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || (code >= 0x7f && code <= 0x9f);
    }) ||
    !Number.isFinite(Date.parse(revision.createdAt))
  ) {
    fail("TextDraw revision history returned a malformed or out-of-scope revision.", "HOST_ADMIN_TEXTDRAW_RESULT_INVALID");
  }

  return Object.freeze({
    ...revision,
    layout,
    createdAt: new Date(revision.createdAt).toISOString()
  });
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

  private async assertConversationAccess(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope
  ): Promise<HostAdminConversationHistory> {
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
      fail("An authenticated host principal is required for conversation history.", "HOST_ADMIN_SCOPE_IDENTITY_REQUIRED");
    }
    if (!this.ports.scopeDiscovery) {
      fail("Project permission checks are not configured on this host.", "HOST_ADMIN_SCOPE_DISCOVERY_UNAVAILABLE");
    }
    if (!this.ports.conversationHistory) {
      fail("Conversation history is not configured on this host.", "HOST_ADMIN_CONVERSATION_HISTORY_UNAVAILABLE");
    }
    await this.ports.scopeDiscovery.assertCanAccessProject(principal, scope);
    return this.ports.conversationHistory;
  }

  async listConversations(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope,
    limit = 50
  ): Promise<readonly AgentConversationSummary[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      fail("Conversation list limit must be between 1 and 100.", "MAPPING_HOST_ADMIN_QUERY_INVALID");
    }
    const history = await this.assertConversationAccess(principal, scope);
    const conversations = await history.listConversations(
      scope.serverInstanceId,
      principal.subject,
      scope.projectId,
      limit
    );
    if (!Array.isArray(conversations) || conversations.length > limit) {
      fail("Conversation history returned an invalid list.", "HOST_ADMIN_CONVERSATION_RESULT_INVALID");
    }
    return Object.freeze([...conversations]);
  }

  async getConversation(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope,
    sessionId: string,
    limit = 100
  ): Promise<{ readonly sessionId: string; readonly messages: readonly AgentMessage[] }> {
    if (
      typeof sessionId !== "string" ||
      sessionId.trim().length === 0 ||
      sessionId.length > 128 ||
      Array.from(sessionId).some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127;
      })
    ) {
      fail("Conversation session ID is invalid.", "MAPPING_HOST_ADMIN_QUERY_INVALID");
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      fail("Conversation message limit must be between 1 and 100.", "MAPPING_HOST_ADMIN_QUERY_INVALID");
    }
    const history = await this.assertConversationAccess(principal, scope);
    // The actor component is always taken from the authenticated principal, never the URL/body.
    const conversationKey = JSON.stringify([
      scope.serverInstanceId,
      principal.subject,
      scope.projectId,
      sessionId
    ]);
    const messages = await history.load(conversationKey, limit);
    if (messages.length === 0) {
      fail("Conversation was not found in this actor and project scope.", "CONVERSATION_NOT_FOUND");
    }
    return Object.freeze({
      sessionId,
      messages: Object.freeze(messages.slice(-limit))
    });
  }

  private async assertMappingRevisionAccess(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope
  ): Promise<HostAdminMappingRevisionHistory> {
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
      fail("An authenticated host principal is required for mapping revision history.", "HOST_ADMIN_SCOPE_IDENTITY_REQUIRED");
    }
    if (!this.ports.scopeDiscovery) {
      fail("Project permission checks are not configured on this host.", "HOST_ADMIN_SCOPE_DISCOVERY_UNAVAILABLE");
    }
    if (!this.ports.revisionHistory) {
      fail("Mapping revision history is not configured on this host.", "HOST_ADMIN_MAPPING_REVISION_HISTORY_UNAVAILABLE");
    }
    await this.ports.scopeDiscovery.assertCanAccessProject(principal, scope);
    return this.ports.revisionHistory;
  }

  async listMappingRevisions(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope,
    limit = 50
  ): Promise<readonly MappingDraftRevision[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      fail("Mapping revision list limit must be between 1 and 100.", "MAPPING_HOST_ADMIN_QUERY_INVALID");
    }
    const history = await this.assertMappingRevisionAccess(principal, scope);
    const revisions = await history.listRevisions(scope.serverInstanceId, scope.projectId, limit);
    if (!Array.isArray(revisions) || revisions.length > limit) {
      fail("Mapping revision history returned an invalid list.", "HOST_ADMIN_MAPPING_REVISION_RESULT_INVALID");
    }

    const seen = new Set<string>();
    return Object.freeze(revisions.map((revision) => {
      const snapshot = freezeMappingRevision(revision, scope);
      if (seen.has(snapshot.revisionId)) {
        fail("Mapping revision history returned duplicate revision IDs.", "HOST_ADMIN_MAPPING_REVISION_RESULT_INVALID");
      }
      seen.add(snapshot.revisionId);
      return snapshot;
    }));
  }

  async listMappingScenes(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope,
    limit = 50
  ): Promise<readonly MappingDraftSceneSummary[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      fail("Mapping scene list limit must be between 1 and 100.", "MAPPING_HOST_ADMIN_QUERY_INVALID");
    }
    const history = await this.assertMappingRevisionAccess(principal, scope);
    const summaries = await history.listDraftSummaries(scope.serverInstanceId, scope.projectId, limit);
    if (!Array.isArray(summaries) || summaries.length > limit) {
      fail("Mapping scene history returned an invalid list.", "HOST_ADMIN_MAPPING_REVISION_RESULT_INVALID");
    }
    const seen = new Set<string>();
    return Object.freeze(summaries.map((summary) => {
      if (
        !summary ||
        typeof summary.draftId !== "string" ||
        !HOST_ADMIN_IDENTIFIER_PATTERN.test(summary.draftId) ||
        !Number.isInteger(summary.objectCount) ||
        summary.objectCount < 1 ||
        !Number.isFinite(Date.parse(summary.updatedAt))
      ) {
        fail("Mapping scene history returned a malformed summary.", "HOST_ADMIN_MAPPING_REVISION_RESULT_INVALID");
      }
      if (seen.has(summary.draftId)) {
        fail("Mapping scene history returned duplicate draft IDs.", "HOST_ADMIN_MAPPING_REVISION_RESULT_INVALID");
      }
      seen.add(summary.draftId);
      return Object.freeze({
        draftId: summary.draftId,
        objectCount: summary.objectCount,
        updatedAt: new Date(summary.updatedAt).toISOString()
      });
    }));
  }

  async getMappingScene(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope,
    draftId: string,
    limit = 100
  ): Promise<HostAdminMappingScene | undefined> {
    if (
      typeof draftId !== "string" ||
      !HOST_ADMIN_IDENTIFIER_PATTERN.test(draftId) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 200
    ) {
      fail("Mapping scene ID or object limit is invalid.", "MAPPING_HOST_ADMIN_QUERY_INVALID");
    }
    const history = await this.assertMappingRevisionAccess(principal, scope);
    const summaries = await history.listDraftSummaries(scope.serverInstanceId, scope.projectId, 100);
    if (!Array.isArray(summaries) || summaries.length > 100) {
      fail("Mapping scene history returned an invalid draft summary list.", "HOST_ADMIN_MAPPING_REVISION_RESULT_INVALID");
    }
    const summary = summaries.find((item) => item.draftId === draftId);
    if (!summary) return undefined;
    if (!Number.isInteger(summary.objectCount) || summary.objectCount < 1 || !Number.isFinite(Date.parse(summary.updatedAt))) {
      fail("Mapping scene history returned an invalid object count or timestamp.", "HOST_ADMIN_MAPPING_REVISION_RESULT_INVALID");
    }

    const revisions = await history.listLatestRevisions(
      scope.serverInstanceId,
      scope.projectId,
      draftId,
      limit
    );
    if (!Array.isArray(revisions) || revisions.length > limit) {
      fail("Mapping scene history returned an invalid object list.", "HOST_ADMIN_MAPPING_REVISION_RESULT_INVALID");
    }
    if (summary.objectCount > 0 && revisions.length === 0) {
      fail("Mapping scene summary and object history are inconsistent.", "HOST_ADMIN_MAPPING_REVISION_RESULT_INVALID");
    }

    const objectIds = new Set<string>();
    const snapshots = revisions.map((revision) => {
      const snapshot = freezeMappingRevision(revision, scope);
      if (snapshot.draftId !== draftId || objectIds.has(snapshot.objectId)) {
        fail("Mapping scene contains an out-of-draft or duplicate object revision.", "HOST_ADMIN_MAPPING_REVISION_RESULT_INVALID");
      }
      objectIds.add(snapshot.objectId);
      return snapshot;
    });

    const objects = await Promise.all(snapshots.map(async (revision) => {
      let parentRevision: MappingDraftRevision | null = null;
      if (revision.parentRevisionId) {
        const parent = await history.getRevision(revision.parentRevisionId);
        if (parent) {
          if (
            parent.serverInstanceId !== scope.serverInstanceId ||
            parent.projectId !== scope.projectId ||
            parent.objectId !== revision.objectId
          ) {
            fail("Mapping scene parent does not match its immutable project/object scope.", "HOST_ADMIN_MAPPING_REVISION_RESULT_INVALID");
          }
          parentRevision = freezeMappingRevision(parent, scope);
        }
      }
      return Object.freeze({ revision, parentRevision });
    }));

    return Object.freeze({
      draftId,
      objectCount: summary.objectCount,
      truncated: snapshots.length < summary.objectCount,
      objects: Object.freeze(objects)
    });
  }

  async getMappingRevision(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope,
    revisionId: string
  ): Promise<{
    readonly revision: MappingDraftRevision;
    readonly parentRevision: MappingDraftRevision | null;
  } | undefined> {
    if (typeof revisionId !== "string" || !MAPPING_REVISION_UUID_PATTERN.test(revisionId)) {
      fail("Mapping revision ID must be a UUID.", "MAPPING_HOST_ADMIN_QUERY_INVALID");
    }
    const history = await this.assertMappingRevisionAccess(principal, scope);
    const revision = await history.getRevision(revisionId);
    if (
      !revision ||
      revision.serverInstanceId !== scope.serverInstanceId ||
      revision.projectId !== scope.projectId
    ) {
      // A globally unique revision ID must not reveal whether another project owns it.
      return undefined;
    }

    const snapshot = freezeMappingRevision(revision, scope);
    let parentRevision: MappingDraftRevision | null = null;
    if (snapshot.parentRevisionId) {
      const parent = await history.getRevision(snapshot.parentRevisionId);
      if (parent) {
        if (
          parent.serverInstanceId !== scope.serverInstanceId ||
          parent.projectId !== scope.projectId ||
          parent.objectId !== snapshot.objectId
        ) {
          fail("Mapping revision parent does not match its immutable project/object scope.", "HOST_ADMIN_MAPPING_REVISION_RESULT_INVALID");
        }
        parentRevision = freezeMappingRevision(parent, scope);
      }
    }

    return Object.freeze({ revision: snapshot, parentRevision });
  }

  private async assertTextDrawAccess(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope
  ): Promise<HostAdminTextDrawLayoutHistory> {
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
      fail("An authenticated host principal is required for TextDraw administration.", "HOST_ADMIN_SCOPE_IDENTITY_REQUIRED");
    }
    if (
      !scope ||
      typeof scope.serverInstanceId !== "string" ||
      !HOST_ADMIN_IDENTIFIER_PATTERN.test(scope.serverInstanceId) ||
      typeof scope.projectId !== "string" ||
      !HOST_ADMIN_IDENTIFIER_PATTERN.test(scope.projectId)
    ) {
      fail("TextDraw administration requires an exact valid server/project scope.", "HOST_ADMIN_TEXTDRAW_QUERY_INVALID");
    }
    if (!this.ports.textDrawHistory) {
      fail("TextDraw layout history is not configured on this host.", "HOST_ADMIN_TEXTDRAW_HISTORY_UNAVAILABLE");
    }
    if (!this.ports.textDrawAuthorizer) {
      fail("TextDraw project authorization is not configured on this host.", "HOST_ADMIN_TEXTDRAW_AUTHORIZER_UNAVAILABLE");
    }

    // TextDraw access uses its own permission, not the mapping reviewer/inventory pair.
    await this.ports.textDrawAuthorizer.assertCanManage(principal, scope);
    return this.ports.textDrawHistory;
  }

  async listTextDrawLayouts(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope,
    limit = 100
  ): Promise<readonly TextDrawLayoutRevision[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      fail("TextDraw layout list limit must be between 1 and 200.", "HOST_ADMIN_TEXTDRAW_QUERY_INVALID");
    }
    const history = await this.assertTextDrawAccess(principal, scope);
    const revisions = await history.listLatestLayouts(scope.serverInstanceId, scope.projectId, limit);
    if (!Array.isArray(revisions) || revisions.length > limit) {
      fail("TextDraw layout history returned an invalid list.", "HOST_ADMIN_TEXTDRAW_RESULT_INVALID");
    }

    const seen = new Set<string>();
    return Object.freeze(revisions.map((revision) => {
      const snapshot = freezeTextDrawRevision(revision, scope);
      if (seen.has(snapshot.layout.layoutId)) {
        fail("TextDraw layout history returned duplicate layout IDs.", "HOST_ADMIN_TEXTDRAW_RESULT_INVALID");
      }
      seen.add(snapshot.layout.layoutId);
      return snapshot;
    }));
  }

  async getTextDrawLayout(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope,
    layoutId: string
  ): Promise<TextDrawLayoutRevision | undefined> {
    if (typeof layoutId !== "string" || !HOST_ADMIN_IDENTIFIER_PATTERN.test(layoutId)) {
      fail("TextDraw layout ID is invalid.", "HOST_ADMIN_TEXTDRAW_QUERY_INVALID");
    }
    const history = await this.assertTextDrawAccess(principal, scope);
    const revision = await history.getLatestRevision(scope.serverInstanceId, scope.projectId, layoutId);
    return revision ? freezeTextDrawRevision(revision, scope, layoutId) : undefined;
  }

  async listTextDrawLayoutRevisions(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope,
    layoutId: string,
    limit = 100
  ): Promise<readonly TextDrawLayoutRevision[]> {
    if (
      typeof layoutId !== "string" ||
      !HOST_ADMIN_IDENTIFIER_PATTERN.test(layoutId) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 500
    ) {
      fail("TextDraw layout ID or revision limit is invalid.", "HOST_ADMIN_TEXTDRAW_QUERY_INVALID");
    }
    const history = await this.assertTextDrawAccess(principal, scope);
    const revisions = await history.listRevisions(
      scope.serverInstanceId,
      scope.projectId,
      layoutId,
      limit
    );
    if (!Array.isArray(revisions) || revisions.length > limit) {
      fail("TextDraw revision history returned an invalid list.", "HOST_ADMIN_TEXTDRAW_RESULT_INVALID");
    }

    const seen = new Set<string>();
    return Object.freeze(revisions.map((revision) => {
      const snapshot = freezeTextDrawRevision(revision, scope, layoutId);
      if (seen.has(snapshot.revisionId)) {
        fail("TextDraw revision history returned duplicate revision IDs.", "HOST_ADMIN_TEXTDRAW_RESULT_INVALID");
      }
      seen.add(snapshot.revisionId);
      return snapshot;
    }));
  }

  async getTextDrawLayoutRevision(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope,
    revisionId: string
  ): Promise<{
    readonly revision: TextDrawLayoutRevision;
    readonly parentRevision: TextDrawLayoutRevision | null;
  } | undefined> {
    if (typeof revisionId !== "string" || !TEXTDRAW_REVISION_UUID_PATTERN.test(revisionId)) {
      fail("TextDraw revision ID must be a UUID.", "HOST_ADMIN_TEXTDRAW_QUERY_INVALID");
    }
    const history = await this.assertTextDrawAccess(principal, scope);
    const revision = await history.getRevision(scope.serverInstanceId, scope.projectId, revisionId);
    if (!revision) return undefined;

    const snapshot = freezeTextDrawRevision(revision, scope);
    let parentRevision: TextDrawLayoutRevision | null = null;
    if (snapshot.parentRevisionId) {
      const parent = await history.getRevision(
        scope.serverInstanceId,
        scope.projectId,
        snapshot.parentRevisionId
      );
      if (parent) {
        parentRevision = freezeTextDrawRevision(parent, scope, snapshot.layout.layoutId);
      }
    }
    return Object.freeze({ revision: snapshot, parentRevision });
  }

  async createTextDrawLayoutRevision(
    principal: TrustedRequestPrincipal,
    scope: MappingTemplateScope,
    layoutId: string,
    input: HostAdminCreateTextDrawLayoutRevisionInput
  ): Promise<TextDrawLayoutRevision> {
    if (
      typeof layoutId !== "string" ||
      !HOST_ADMIN_IDENTIFIER_PATTERN.test(layoutId) ||
      !input ||
      typeof input.sourceRequestId !== "string" ||
      !TEXTDRAW_SOURCE_REQUEST_PATTERN.test(input.sourceRequestId) ||
      (input.parentRevisionId !== undefined &&
        (typeof input.parentRevisionId !== "string" ||
          !TEXTDRAW_REVISION_UUID_PATTERN.test(input.parentRevisionId)))
    ) {
      fail("TextDraw revision input is invalid.", "HOST_ADMIN_TEXTDRAW_QUERY_INVALID");
    }
    let layout: TextDrawLayout;
    try {
      layout = validateTextDrawLayout(input.layout).layout;
    } catch (error) {
      if (error instanceof SampAiError && error.code === "TEXTDRAW_LAYOUT_INVALID") {
        fail(error.message, "HOST_ADMIN_TEXTDRAW_QUERY_INVALID");
      }
      throw error;
    }
    if (layout.layoutId !== layoutId || layout.projectId !== scope.projectId) {
      fail("TextDraw layout ID and project must match the authenticated route scope.", "HOST_ADMIN_TEXTDRAW_SCOPE_MISMATCH");
    }

    const history = await this.assertTextDrawAccess(principal, scope);
    const revision = await history.createRevision({
      serverInstanceId: scope.serverInstanceId,
      sourceRequestId: input.sourceRequestId,
      createdBy: principal.subject,
      layout,
      ...(input.parentRevisionId === undefined ? {} : { parentRevisionId: input.parentRevisionId })
    });
    const snapshot = freezeTextDrawRevision(revision, scope, layoutId);
    if (snapshot.createdBy !== principal.subject) {
      fail("TextDraw storage returned a revision with a different creator.", "HOST_ADMIN_TEXTDRAW_RESULT_INVALID");
    }
    return snapshot;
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
