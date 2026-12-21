import { createHash, randomUUID } from "node:crypto";
import { SampAiError } from "../core/errors.js";
import type {
  ApprovalRequestInput,
  ApprovalRequestResult,
  MappingApprovalRequestPort,
  MappingDraftContent,
  MappingDraftRevision,
  MappingDraftSceneSummary,
  MappingDraftRevisionStore,
  CreateMappingDraftRevisionInput
} from "./preview-edit-orchestrator.js";
import type {
  ApprovalReceipt,
  AuditEvent,
  AuditSink
} from "../shared/contracts.js";
import type { ApprovalDecisionStore } from "../security/approval-decision-service.js";
import type {
  PostgresClientLike,
  PostgresPoolLike
} from "../adapters/postgres-adapter-task-queue.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new SampAiError("Persistent mapping data must contain finite numbers.", "MAPPING_STORAGE_VALUE_INVALID");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalJson).join(",") + "]";
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new SampAiError("Persistent mapping data must contain plain JSON objects.", "MAPPING_STORAGE_VALUE_INVALID");
    }
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).sort().map((key) =>
      JSON.stringify(key) + ":" + canonicalJson(record[key])
    ).join(",") + "}";
  }
  throw new SampAiError("Persistent mapping data must be JSON-compatible.", "MAPPING_STORAGE_VALUE_INVALID");
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function assertIdentifier(value: string, field: string): void {
  if (!IDENTIFIER_PATTERN.test(value)) {
    throw new SampAiError(field + " must be a non-empty safe identifier of at most 128 characters.", "MAPPING_STORAGE_IDENTIFIER_INVALID");
  }
}

function assertRequestId(value: string, field: string): void {
  if (!REQUEST_ID_PATTERN.test(value)) {
    throw new SampAiError(field + " must contain 8-128 safe characters.", "MAPPING_STORAGE_IDENTIFIER_INVALID");
  }
}

function assertText(value: string, field: string, maxLength = 128): void {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > maxLength ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new SampAiError(field + " must be non-empty text without control characters.", "MAPPING_STORAGE_IDENTIFIER_INVALID");
  }
}

function assertUuid(value: string, field: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new SampAiError(field + " must be a UUID.", "MAPPING_STORAGE_IDENTIFIER_INVALID");
  }
}

function assertVector(value: unknown, field: string): void {
  if (!isRecord(value) ||
      !Number.isFinite(value.x) ||
      !Number.isFinite(value.y) ||
      !Number.isFinite(value.z) ||
      Math.abs(value.x as number) > 100_000 ||
      Math.abs(value.y as number) > 100_000 ||
      Math.abs(value.z as number) > 100_000 ||
      Object.keys(value).some((key) => !["x", "y", "z"].includes(key))) {
    throw new SampAiError(field + " must contain finite x/y/z values within the supported range.", "MAPPING_STORAGE_CONTENT_INVALID");
  }
}

function assertMappingDraftContent(value: unknown): asserts value is MappingDraftContent {
  if (!isRecord(value) ||
      typeof value.draftId !== "string" ||
      !IDENTIFIER_PATTERN.test(value.draftId) ||
      typeof value.projectId !== "string" ||
      !IDENTIFIER_PATTERN.test(value.projectId) ||
      typeof value.objectId !== "string" ||
      !IDENTIFIER_PATTERN.test(value.objectId) ||
      !Number.isInteger(value.modelId) ||
      (value.modelId as number) < 1 ||
      (value.modelId as number) > 65_535 ||
      !Number.isInteger(value.interiorId) ||
      (value.interiorId as number) < 0 ||
      (value.interiorId as number) > 255 ||
      !Number.isInteger(value.virtualWorldId) ||
      (value.virtualWorldId as number) < 0 ||
      (value.virtualWorldId as number) > 2_147_483_647 ||
      Object.keys(value).some((key) => ![
        "draftId", "projectId", "objectId", "modelId",
        "position", "rotation", "interiorId", "virtualWorldId"
      ].includes(key))) {
    throw new SampAiError("Mapping draft content is malformed or outside supported ranges.", "MAPPING_STORAGE_CONTENT_INVALID");
  }
  assertVector(value.position, "Mapping position");
  assertVector(value.rotation, "Mapping rotation");
}

function parseJsonValue(value: unknown, field: string): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch (error) {
    throw new SampAiError("PostgreSQL field " + field + " contains invalid JSON.", "MAPPING_STORAGE_ROW_INVALID");
  }
}

function parseTimestamp(value: unknown, field: string): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) {
    throw new SampAiError("PostgreSQL field " + field + " is not a valid timestamp.", "MAPPING_STORAGE_ROW_INVALID");
  }
  return date.toISOString();
}

async function withClient<T>(
  pool: PostgresPoolLike,
  operation: (client: PostgresClientLike) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    return await operation(client);
  } finally {
    client.release();
  }
}

async function withTransaction<T>(
  pool: PostgresPoolLike,
  operation: (client: PostgresClientLike) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  let started = false;
  try {
    await client.query("BEGIN");
    started = true;
    const value = await operation(client);
    await client.query("COMMIT");
    started = false;
    return value;
  } catch (error) {
    if (started) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original storage or transaction error.
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

interface MappingRevisionRow extends Record<string, unknown> {
  revision_id: string;
  server_instance_id: string;
  project_id: string;
  draft_id: string;
  object_id: string;
  model_id: number;
  parent_revision_id: string | null;
  source_request_id: string;
  content_data: unknown;
  content_hash: string;
  created_by: string;
  created_at: Date | string;
}

function mapRevisionRow(row: MappingRevisionRow): MappingDraftRevision {
  const content = parseJsonValue(row.content_data, "content_data");
  assertMappingDraftContent(content);
  const contentHash = String(row.content_hash).trim().toLowerCase();
  if (sha256(canonicalJson(content)) !== contentHash) {
    throw new SampAiError("Stored mapping content does not match its immutable content hash.", "MAPPING_STORAGE_HASH_MISMATCH");
  }
  if (
    !UUID_PATTERN.test(row.revision_id) ||
    !IDENTIFIER_PATTERN.test(row.server_instance_id) ||
    !IDENTIFIER_PATTERN.test(row.project_id) ||
    content.projectId !== row.project_id ||
    content.draftId !== row.draft_id ||
    content.objectId !== row.object_id ||
    content.modelId !== row.model_id ||
    !REQUEST_ID_PATTERN.test(row.source_request_id) ||
    typeof row.created_by !== "string" ||
    row.created_by.length === 0 ||
    row.created_by.length > 128
  ) {
    throw new SampAiError("PostgreSQL returned a malformed mapping revision.", "MAPPING_STORAGE_ROW_INVALID");
  }

  return Object.freeze({
    ...structuredClone(content),
    serverInstanceId: row.server_instance_id,
    revisionId: row.revision_id,
    ...(row.parent_revision_id ? { parentRevisionId: row.parent_revision_id } : {}),
    sourceRequestId: row.source_request_id,
    contentHash,
    createdBy: row.created_by,
    createdAt: parseTimestamp(row.created_at, "created_at")
  });
}

/**
 * Durable, tenant-scoped mapping draft revisions.
 *
 * The source request key is unique per server and project. A retry with the
 * same content returns the original revision; reusing that key for different
 * content or ancestry fails instead of silently overwriting history.
 */
export class PostgresMappingDraftRevisionStore implements MappingDraftRevisionStore {
  constructor(private readonly pool: PostgresPoolLike) {}

  async createRevision(input: CreateMappingDraftRevisionInput): Promise<MappingDraftRevision> {
    assertIdentifier(input.serverInstanceId, "serverInstanceId");
    assertRequestId(input.sourceRequestId, "sourceRequestId");
    assertText(input.createdBy, "createdBy");
    assertMappingDraftContent(input.content);
    if (input.parentRevisionId !== undefined) {
      assertUuid(input.parentRevisionId, "parentRevisionId");
    }

    const content = structuredClone(input.content);
    const contentJson = canonicalJson(content);
    const contentHash = sha256(contentJson);
    const revisionId = randomUUID();

    return withTransaction(this.pool, async (client) => {
      const inserted = await client.query(
        "INSERT INTO samp_ai_mapping_draft_revisions (" +
          "revision_id, server_instance_id, project_id, draft_id, object_id, model_id, " +
          "parent_revision_id, source_request_id, content_data, content_hash, created_by" +
        ") VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::uuid, $8, $9::jsonb, $10, $11) " +
        "ON CONFLICT (server_instance_id, project_id, source_request_id) DO NOTHING " +
        "RETURNING *",
        [
          revisionId,
          input.serverInstanceId,
          content.projectId,
          content.draftId,
          content.objectId,
          content.modelId,
          input.parentRevisionId ?? null,
          input.sourceRequestId,
          contentJson,
          contentHash,
          input.createdBy
        ]
      );
      if (inserted.rows[0]) {
        return mapRevisionRow(inserted.rows[0] as MappingRevisionRow);
      }

      const existingResult = await client.query(
        "SELECT * FROM samp_ai_mapping_draft_revisions " +
        "WHERE server_instance_id = $1 AND project_id = $2 AND source_request_id = $3 FOR UPDATE",
        [input.serverInstanceId, content.projectId, input.sourceRequestId]
      );
      const existing = existingResult.rows[0] as MappingRevisionRow | undefined;
      if (!existing) {
        throw new SampAiError("Mapping revision disappeared during idempotency lookup.", "MAPPING_STORAGE_ROW_INVALID");
      }

      if (
        String(existing.content_hash).trim().toLowerCase() !== contentHash ||
        existing.created_by !== input.createdBy ||
        (existing.parent_revision_id ?? null) !== (input.parentRevisionId ?? null)
      ) {
        throw new SampAiError(
          "The source request ID is already bound to a different mapping revision.",
          "DRAFT_REVISION_IDEMPOTENCY_CONFLICT"
        );
      }
      return mapRevisionRow(existing);
    });
  }

  async getRevision(revisionId: string): Promise<MappingDraftRevision | undefined> {
    if (!UUID_PATTERN.test(revisionId)) return undefined;
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT * FROM samp_ai_mapping_draft_revisions WHERE revision_id = $1::uuid",
        [revisionId]
      );
      const row = result.rows[0] as MappingRevisionRow | undefined;
      return row ? mapRevisionRow(row) : undefined;
    });
  }

  async listDraftSummaries(
    serverInstanceId: string,
    projectId: string,
    limit = 100
  ): Promise<readonly MappingDraftSceneSummary[]> {
    assertIdentifier(serverInstanceId, "serverInstanceId");
    assertIdentifier(projectId, "projectId");
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new SampAiError("Mapping scene summary limit must be between 1 and 100.", "MAPPING_STORAGE_QUERY_INVALID");
    }
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT draft_id, COUNT(DISTINCT object_id)::int AS object_count, " +
        "MAX(created_at) AS updated_at " +
        "FROM samp_ai_mapping_draft_revisions " +
        "WHERE server_instance_id = $1 AND project_id = $2 " +
        "GROUP BY draft_id ORDER BY MAX(created_at) DESC, draft_id ASC LIMIT $3",
        [serverInstanceId, projectId, limit]
      );
      return Object.freeze(result.rows.map((row) => {
        const draftId = String(row.draft_id);
        const objectCount = Number(row.object_count);
        if (!IDENTIFIER_PATTERN.test(draftId) || !Number.isInteger(objectCount) || objectCount < 1) {
          throw new SampAiError("PostgreSQL returned an invalid mapping scene summary.", "MAPPING_STORAGE_ROW_INVALID");
        }
        return Object.freeze({
          draftId,
          objectCount,
          updatedAt: parseTimestamp(row.updated_at, "updated_at")
        });
      }));
    });
  }

  async listLatestRevisions(
    serverInstanceId: string,
    projectId: string,
    draftId: string,
    limit = 100
  ): Promise<readonly MappingDraftRevision[]> {
    assertIdentifier(serverInstanceId, "serverInstanceId");
    assertIdentifier(projectId, "projectId");
    assertIdentifier(draftId, "draftId");
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new SampAiError("Mapping scene object limit must be between 1 and 200.", "MAPPING_STORAGE_QUERY_INVALID");
    }
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "WITH latest_per_object AS (" +
          "SELECT DISTINCT ON (object_id) * FROM samp_ai_mapping_draft_revisions " +
          "WHERE server_instance_id = $1 AND project_id = $2 AND draft_id = $3 " +
          "ORDER BY object_id, created_at DESC, revision_id DESC" +
        ") SELECT * FROM latest_per_object " +
        "ORDER BY created_at DESC, revision_id DESC LIMIT $4",
        [serverInstanceId, projectId, draftId, limit]
      );
      return Object.freeze(result.rows.map((row) => mapRevisionRow(row as MappingRevisionRow)));
    });
  }

  async listRevisions(
    serverInstanceId: string,
    projectId: string,
    limit = 100
  ): Promise<readonly MappingDraftRevision[]> {
    assertIdentifier(serverInstanceId, "serverInstanceId");
    assertIdentifier(projectId, "projectId");
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new SampAiError("Revision list limit must be between 1 and 500.", "MAPPING_STORAGE_QUERY_INVALID");
    }
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT * FROM samp_ai_mapping_draft_revisions " +
        "WHERE server_instance_id = $1 AND project_id = $2 " +
        "ORDER BY created_at DESC, revision_id DESC LIMIT $3",
        [serverInstanceId, projectId, limit]
      );
      return Object.freeze(result.rows.map((row) => mapRevisionRow(row as MappingRevisionRow)));
    });
  }
}

export type MappingApprovalStatus = "pending" | "approved" | "rejected";

export interface StoredMappingApprovalRequest {
  readonly approvalRequestId: string;
  readonly requestId: string;
  readonly toolId: string;
  readonly revisionId: string;
  readonly draftHash: string;
  readonly serverInstanceId: string;
  readonly projectId: string;
  readonly requestedBy: string;
  readonly status: MappingApprovalStatus;
  readonly createdAt: string;
  readonly resolvedAt?: string;
  readonly resolvedBy?: string;
  readonly rejectionReason?: string;
  readonly receipt?: ApprovalReceipt;
}

export interface StoredMappingApprovalDecision {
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

interface ApprovalDecisionRow extends Record<string, unknown> {
  decision_id: string;
  approval_request_id: string;
  server_instance_id: string;
  project_id: string;
  tool_id: string;
  revision_id: string;
  draft_hash: string;
  decision: "approved" | "rejected";
  decided_by: string;
  decided_at: Date | string;
  rejection_reason: string | null;
  approval_id: string | null;
  key_id: string | null;
  receipt_issued_at: Date | string | null;
  receipt_expires_at: Date | string | null;
}

function mapApprovalDecisionRow(row: ApprovalDecisionRow): StoredMappingApprovalDecision {
  if (
    !UUID_PATTERN.test(row.decision_id) ||
    !UUID_PATTERN.test(row.approval_request_id) ||
    !UUID_PATTERN.test(row.revision_id) ||
    !IDENTIFIER_PATTERN.test(row.server_instance_id) ||
    !IDENTIFIER_PATTERN.test(row.project_id) ||
    !/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/.test(row.tool_id) ||
    !HASH_PATTERN.test(String(row.draft_hash).trim()) ||
    !["approved", "rejected"].includes(row.decision) ||
    typeof row.decided_by !== "string" ||
    row.decided_by.trim().length === 0 ||
    row.decided_by.length > 128
  ) {
    throw new SampAiError("PostgreSQL returned a malformed approval decision audit row.", "APPROVAL_DECISION_AUDIT_ROW_INVALID");
  }
  if (
    (row.decision === "approved" && (!row.approval_id || row.rejection_reason !== null)) ||
    (row.decision === "rejected" && (!row.rejection_reason || row.approval_id !== null))
  ) {
    throw new SampAiError("PostgreSQL returned an inconsistent approval decision audit row.", "APPROVAL_DECISION_AUDIT_ROW_INVALID");
  }
  return Object.freeze({
    decisionId: row.decision_id,
    approvalRequestId: row.approval_request_id,
    serverInstanceId: row.server_instance_id,
    projectId: row.project_id,
    toolId: row.tool_id,
    revisionId: row.revision_id,
    draftHash: String(row.draft_hash).trim().toLowerCase(),
    decision: row.decision,
    decidedBy: row.decided_by,
    decidedAt: parseTimestamp(row.decided_at, "decided_at"),
    ...(row.rejection_reason ? { rejectionReason: row.rejection_reason } : {}),
    ...(row.approval_id ? { approvalId: row.approval_id } : {}),
    ...(row.key_id ? { keyId: row.key_id } : {}),
    ...(row.receipt_issued_at ? { receiptIssuedAt: parseTimestamp(row.receipt_issued_at, "receipt_issued_at") } : {}),
    ...(row.receipt_expires_at ? { receiptExpiresAt: parseTimestamp(row.receipt_expires_at, "receipt_expires_at") } : {})
  });
}

interface ApprovalRequestRow extends Record<string, unknown> {
  approval_request_id: string;
  request_id: string;
  tool_id: string;
  revision_id: string;
  draft_hash: string;
  server_instance_id: string;
  project_id: string;
  requested_by: string;
  status: MappingApprovalStatus;
  created_at: Date | string;
  resolved_at: Date | string | null;
  resolved_by: string | null;
  rejection_reason: string | null;
  receipt_data: unknown;
}

function mapApprovalRequestRow(row: ApprovalRequestRow): StoredMappingApprovalRequest {
  if (
    !UUID_PATTERN.test(row.approval_request_id) ||
    !UUID_PATTERN.test(row.revision_id) ||
    !["pending", "approved", "rejected"].includes(row.status) ||
    !HASH_PATTERN.test(String(row.draft_hash).trim())
  ) {
    throw new SampAiError("PostgreSQL returned a malformed mapping approval request.", "APPROVAL_STORAGE_ROW_INVALID");
  }
  const receiptValue = row.receipt_data === null || row.receipt_data === undefined
    ? undefined
    : parseJsonValue(row.receipt_data, "receipt_data");
  if (receiptValue !== undefined && !isRecord(receiptValue)) {
    throw new SampAiError("Stored approval receipt is malformed.", "APPROVAL_STORAGE_ROW_INVALID");
  }

  return Object.freeze({
    approvalRequestId: row.approval_request_id,
    requestId: row.request_id,
    toolId: row.tool_id,
    revisionId: row.revision_id,
    draftHash: String(row.draft_hash).trim().toLowerCase(),
    serverInstanceId: row.server_instance_id,
    projectId: row.project_id,
    requestedBy: row.requested_by,
    status: row.status,
    createdAt: parseTimestamp(row.created_at, "created_at"),
    ...(row.resolved_at ? { resolvedAt: parseTimestamp(row.resolved_at, "resolved_at") } : {}),
    ...(row.resolved_by ? { resolvedBy: row.resolved_by } : {}),
    ...(row.rejection_reason ? { rejectionReason: row.rejection_reason } : {}),
    ...(receiptValue ? { receipt: structuredClone(receiptValue) as unknown as ApprovalReceipt } : {})
  });
}

/**
 * Durable approval request lifecycle.
 *
 * This store records requests and externally-issued signed receipts. It does
 * not sign receipts or replace ApprovalVerifier; the host must validate the
 * signature and approver permissions before allowing a publish operation.
 */
export class PostgresMappingApprovalStore implements MappingApprovalRequestPort, ApprovalDecisionStore {
  constructor(private readonly pool: PostgresPoolLike) {}

  async requestApproval(input: ApprovalRequestInput): Promise<ApprovalRequestResult> {
    assertRequestId(input.requestId, "requestId");
    assertIdentifier(input.serverInstanceId, "serverInstanceId");
    assertIdentifier(input.projectId, "projectId");
    assertText(input.requestedBy, "requestedBy");
    assertUuid(input.revisionId, "revisionId");
    if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/.test(input.toolId)) {
      throw new SampAiError("Approval toolId is invalid.", "APPROVAL_REQUEST_INVALID");
    }
    if (!HASH_PATTERN.test(input.draftHash)) {
      throw new SampAiError("Approval draft hash must be a SHA-256 hex digest.", "APPROVAL_REQUEST_INVALID");
    }

    return withTransaction(this.pool, async (client) => {
      const revisionResult = await client.query(
        "SELECT content_hash FROM samp_ai_mapping_draft_revisions " +
        "WHERE revision_id = $1::uuid AND server_instance_id = $2 AND project_id = $3 FOR SHARE",
        [input.revisionId, input.serverInstanceId, input.projectId]
      );
      const revision = revisionResult.rows[0];
      if (!revision) {
        throw new SampAiError("The mapping revision does not exist in the requested server/project scope.", "DRAFT_REVISION_NOT_FOUND");
      }
      if (String(revision.content_hash).trim().toLowerCase() !== input.draftHash.toLowerCase()) {
        throw new SampAiError("Approval request hash does not match the immutable mapping revision.", "APPROVAL_DRAFT_HASH_MISMATCH");
      }

      const inserted = await client.query(
        "INSERT INTO samp_ai_mapping_approval_requests (" +
          "approval_request_id, server_instance_id, project_id, request_id, tool_id, " +
          "revision_id, draft_hash, requested_by" +
        ") VALUES ($1::uuid, $2, $3, $4, $5, $6::uuid, $7, $8) " +
        "ON CONFLICT (server_instance_id, request_id) DO NOTHING " +
        "RETURNING approval_request_id",
        [
          randomUUID(),
          input.serverInstanceId,
          input.projectId,
          input.requestId,
          input.toolId,
          input.revisionId,
          input.draftHash.toLowerCase(),
          input.requestedBy
        ]
      );
      if (inserted.rows[0] && typeof inserted.rows[0].approval_request_id === "string") {
        return Object.freeze({ approvalRequestId: inserted.rows[0].approval_request_id });
      }

      const existingResult = await client.query(
        "SELECT * FROM samp_ai_mapping_approval_requests " +
        "WHERE server_instance_id = $1 AND request_id = $2 FOR UPDATE",
        [input.serverInstanceId, input.requestId]
      );
      const existing = existingResult.rows[0] as ApprovalRequestRow | undefined;
      if (!existing) {
        throw new SampAiError("Approval request disappeared during idempotency lookup.", "APPROVAL_STORAGE_ROW_INVALID");
      }
      if (
        existing.project_id !== input.projectId ||
        existing.tool_id !== input.toolId ||
        existing.revision_id !== input.revisionId ||
        String(existing.draft_hash).trim().toLowerCase() !== input.draftHash.toLowerCase() ||
        existing.requested_by !== input.requestedBy
      ) {
        throw new SampAiError(
          "The approval request ID is already bound to different revision or approval data.",
          "APPROVAL_REQUEST_IDEMPOTENCY_CONFLICT"
        );
      }
      return Object.freeze({ approvalRequestId: existing.approval_request_id });
    });
  }

  async getApprovalRequest(approvalRequestId: string): Promise<StoredMappingApprovalRequest | undefined> {
    if (!UUID_PATTERN.test(approvalRequestId)) return undefined;
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT * FROM samp_ai_mapping_approval_requests WHERE approval_request_id = $1::uuid",
        [approvalRequestId]
      );
      const row = result.rows[0] as ApprovalRequestRow | undefined;
      return row ? mapApprovalRequestRow(row) : undefined;
    });
  }

  async listApprovalRequests(
    serverInstanceId: string,
    projectId: string,
    limit = 100,
    status?: MappingApprovalStatus
  ): Promise<readonly StoredMappingApprovalRequest[]> {
    assertIdentifier(serverInstanceId, "serverInstanceId");
    assertIdentifier(projectId, "projectId");
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new SampAiError("Approval request list limit must be between 1 and 500.", "APPROVAL_QUERY_INVALID");
    }
    if (status !== undefined && !["pending", "approved", "rejected"].includes(status)) {
      throw new SampAiError("Approval status filter is invalid.", "APPROVAL_QUERY_INVALID");
    }
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT * FROM samp_ai_mapping_approval_requests " +
        "WHERE server_instance_id = $1 AND project_id = $2 " +
        "AND ($3::text IS NULL OR status = $3) " +
        "ORDER BY created_at DESC, approval_request_id DESC LIMIT $4",
        [serverInstanceId, projectId, status ?? null, limit]
      );
      return Object.freeze(result.rows.map((row) => mapApprovalRequestRow(row as ApprovalRequestRow)));
    });
  }

  async listApprovalDecisions(
    serverInstanceId: string,
    projectId: string,
    limit = 100
  ): Promise<readonly StoredMappingApprovalDecision[]> {
    assertIdentifier(serverInstanceId, "serverInstanceId");
    assertIdentifier(projectId, "projectId");
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new SampAiError("Approval decision audit limit must be between 1 and 500.", "APPROVAL_QUERY_INVALID");
    }
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT * FROM samp_ai_mapping_approval_decisions " +
        "WHERE server_instance_id = $1 AND project_id = $2 " +
        "ORDER BY decided_at DESC, decision_id DESC LIMIT $3",
        [serverInstanceId, projectId, limit]
      );
      return Object.freeze(result.rows.map((row) => mapApprovalDecisionRow(row as ApprovalDecisionRow)));
    });
  }

  async recordApprovalReceipt(
    approvalRequestId: string,
    receipt: ApprovalReceipt
  ): Promise<StoredMappingApprovalRequest> {
    assertUuid(approvalRequestId, "approvalRequestId");
    this.assertReceipt(receipt);

    return withTransaction(this.pool, async (client) => {
      const selected = await client.query(
        "SELECT * FROM samp_ai_mapping_approval_requests WHERE approval_request_id = $1::uuid FOR UPDATE",
        [approvalRequestId]
      );
      const existing = selected.rows[0] as ApprovalRequestRow | undefined;
      if (!existing) {
        throw new SampAiError("Approval request was not found.", "APPROVAL_REQUEST_NOT_FOUND");
      }
      this.assertReceiptBinding(receipt, existing);

      if (existing.status === "approved") {
        const stored = mapApprovalRequestRow(existing);
        if (stored.receipt && canonicalJson(stored.receipt) === canonicalJson(receipt)) {
          return stored;
        }
        throw new SampAiError("An approved request cannot be overwritten with another receipt.", "APPROVAL_RECEIPT_CONFLICT");
      }
      if (existing.status !== "pending") {
        throw new SampAiError("Only pending approval requests can be approved.", "APPROVAL_REQUEST_STATE_CONFLICT");
      }

      const updated = await client.query(
        "UPDATE samp_ai_mapping_approval_requests SET status = 'approved', " +
          "resolved_at = clock_timestamp(), resolved_by = $2, approval_id = $3, receipt_data = $4::jsonb " +
        "WHERE approval_request_id = $1::uuid AND status = 'pending' RETURNING *",
        [approvalRequestId, receipt.approvedBy, receipt.approvalId, JSON.stringify(receipt)]
      );
      const row = updated.rows[0] as ApprovalRequestRow | undefined;
      if (!row) {
        throw new SampAiError("Approval request changed while recording the receipt.", "APPROVAL_REQUEST_STATE_CONFLICT");
      }
      // Decision state and its audit record commit or roll back together.
      await client.query(
        "INSERT INTO samp_ai_mapping_approval_decisions (" +
          "decision_id, approval_request_id, server_instance_id, project_id, tool_id, " +
          "revision_id, draft_hash, decision, decided_by, decided_at, approval_id, key_id, " +
          "receipt_issued_at, receipt_expires_at" +
        ") VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $7, 'approved', $8, $9, $10, $11, $12::timestamptz, $13::timestamptz)",
        [
          randomUUID(),
          row.approval_request_id,
          row.server_instance_id,
          row.project_id,
          row.tool_id,
          row.revision_id,
          String(row.draft_hash).trim().toLowerCase(),
          receipt.approvedBy,
          row.resolved_at,
          receipt.approvalId,
          receipt.keyId ?? null,
          receipt.issuedAt,
          receipt.expiresAt ?? null
        ]
      );
      return mapApprovalRequestRow(row);
    });
  }

  async rejectRequest(
    approvalRequestId: string,
    rejectedBy: string,
    reason: string
  ): Promise<StoredMappingApprovalRequest> {
    assertUuid(approvalRequestId, "approvalRequestId");
    assertText(rejectedBy, "rejectedBy");
    if (
      typeof reason !== "string" ||
      reason.trim().length === 0 ||
      reason.length > 2048 ||
      Array.from(reason).some((character) => {
        const code = character.charCodeAt(0);
        return (code < 32 && code !== 9 && code !== 10) || code === 127;
      })
    ) {
      throw new SampAiError("Approval rejection reason must contain 1-2048 characters without invalid control characters.", "APPROVAL_REJECTION_INVALID");
    }
    const normalizedReason = reason.trim();

    return withTransaction(this.pool, async (client) => {
      const selected = await client.query(
        "SELECT * FROM samp_ai_mapping_approval_requests WHERE approval_request_id = $1::uuid FOR UPDATE",
        [approvalRequestId]
      );
      const existing = selected.rows[0] as ApprovalRequestRow | undefined;
      if (!existing) {
        throw new SampAiError("Approval request was not found.", "APPROVAL_REQUEST_NOT_FOUND");
      }
      if (existing.status === "rejected") {
        if (existing.resolved_by === rejectedBy && existing.rejection_reason === normalizedReason) {
          return mapApprovalRequestRow(existing);
        }
        throw new SampAiError("A rejected request cannot be overwritten with another decision.", "APPROVAL_REQUEST_STATE_CONFLICT");
      }
      if (existing.status !== "pending") {
        throw new SampAiError("Only pending approval requests can be rejected.", "APPROVAL_REQUEST_STATE_CONFLICT");
      }

      const updated = await client.query(
        "UPDATE samp_ai_mapping_approval_requests SET status = 'rejected', " +
          "resolved_at = clock_timestamp(), resolved_by = $2, rejection_reason = $3 " +
        "WHERE approval_request_id = $1::uuid AND status = 'pending' RETURNING *",
        [approvalRequestId, rejectedBy, normalizedReason]
      );
      const row = updated.rows[0] as ApprovalRequestRow | undefined;
      if (!row) {
        throw new SampAiError("Approval request changed while recording rejection.", "APPROVAL_REQUEST_STATE_CONFLICT");
      }
      // Keep rejection and audit atomic so a missing audit row cannot be hidden.
      await client.query(
        "INSERT INTO samp_ai_mapping_approval_decisions (" +
          "decision_id, approval_request_id, server_instance_id, project_id, tool_id, " +
          "revision_id, draft_hash, decision, decided_by, decided_at, rejection_reason" +
        ") VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $7, 'rejected', $8, $9, $10)",
        [
          randomUUID(),
          row.approval_request_id,
          row.server_instance_id,
          row.project_id,
          row.tool_id,
          row.revision_id,
          String(row.draft_hash).trim().toLowerCase(),
          rejectedBy,
          row.resolved_at,
          normalizedReason
        ]
      );
      return mapApprovalRequestRow(row);
    });
  }

  private assertReceipt(receipt: ApprovalReceipt): void {
    if (
      !receipt ||
      typeof receipt.approvalId !== "string" || receipt.approvalId.trim().length === 0 || receipt.approvalId.length > 128 ||
      typeof receipt.approvedBy !== "string" || receipt.approvedBy.trim().length === 0 || receipt.approvedBy.length > 128 ||
      !/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/.test(receipt.toolId) ||
      !HASH_PATTERN.test(receipt.draftHash) ||
      !IDENTIFIER_PATTERN.test(receipt.serverInstanceId) ||
      !IDENTIFIER_PATTERN.test(receipt.projectId ?? "") ||
      typeof receipt.signature !== "string" ||
      receipt.signature.length < 16 ||
      receipt.signature.length > 16_384 ||
      !Number.isFinite(Date.parse(receipt.issuedAt))
    ) {
      throw new SampAiError("Approval receipt fields are malformed.", "APPROVAL_RECEIPT_INVALID");
    }
  }

  private assertReceiptBinding(receipt: ApprovalReceipt, request: ApprovalRequestRow): void {
    if (
      receipt.toolId !== request.tool_id ||
      receipt.draftHash.toLowerCase() !== String(request.draft_hash).trim().toLowerCase() ||
      receipt.serverInstanceId !== request.server_instance_id ||
      receipt.projectId !== request.project_id ||
      (receipt.approvalRequestId !== undefined && receipt.approvalRequestId !== request.approval_request_id) ||
      (receipt.revisionId !== undefined && receipt.revisionId !== request.revision_id)
    ) {
      throw new SampAiError(
        "Approval receipt does not match the requested tool, immutable revision hash, server, and project.",
        "APPROVAL_RECEIPT_SCOPE_MISMATCH"
      );
    }
  }
}

const AUDIT_EVENTS = new Set<AuditEvent["event"]>([
  "tool.denied",
  "tool.started",
  "tool.succeeded",
  "tool.failed"
]);

/**
 * Append-only application interface for PostgreSQL audit events.
 *
 * Use database privileges that permit INSERT/SELECT but deny UPDATE/DELETE
 * to the application role where tamper resistance is required.
 */
export class PostgresAuditSink implements AuditSink {
  constructor(private readonly pool: PostgresPoolLike) {}

  async write(event: AuditEvent): Promise<void> {
    if (
      !event ||
      !AUDIT_EVENTS.has(event.event) ||
      !/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/.test(event.toolId) ||
      typeof event.actorId !== "string" || event.actorId.trim().length === 0 || event.actorId.length > 128 ||
      !IDENTIFIER_PATTERN.test(event.serverInstanceId) ||
      (event.projectId !== undefined && !IDENTIFIER_PATTERN.test(event.projectId)) ||
      !Number.isFinite(Date.parse(event.timestamp))
    ) {
      throw new SampAiError("Audit event fields are invalid.", "AUDIT_EVENT_INVALID");
    }

    let detailsJson: string | null = null;
    if (event.details !== undefined) {
      if (!isRecord(event.details)) {
        throw new SampAiError("Audit event details must be a JSON object.", "AUDIT_EVENT_INVALID");
      }
      detailsJson = canonicalJson(event.details);
      if (Buffer.byteLength(detailsJson, "utf8") > 64 * 1024) {
        throw new SampAiError("Audit event details exceed 64 KiB.", "AUDIT_EVENT_TOO_LARGE");
      }
    }

    await withClient(this.pool, async (client) => {
      await client.query(
        "INSERT INTO samp_ai_audit_events (" +
          "audit_id, event, tool_id, actor_id, server_instance_id, project_id, event_at, details" +
        ") VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::timestamptz, $8::jsonb)",
        [
          randomUUID(),
          event.event,
          event.toolId,
          event.actorId,
          event.serverInstanceId,
          event.projectId ?? null,
          new Date(event.timestamp).toISOString(),
          detailsJson
        ]
      );
    });
  }
}
