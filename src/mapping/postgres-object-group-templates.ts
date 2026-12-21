import { createHash, randomUUID } from "node:crypto";
import { SampAiError } from "../core/errors.js";
import type {
  PostgresClientLike,
  PostgresPoolLike
} from "../adapters/postgres-adapter-task-queue.js";
import {
  InMemoryMappingTemplateCatalog
} from "./object-group-templates.js";
import type {
  MappingObjectGroupTemplate,
  MappingTemplateCatalog,
  MappingTemplateLifecycleEvent,
  MappingTemplateScope,
  MappingTemplateLifecycleType
} from "./object-group-templates.js";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;
const MAX_LIST_LIMIT = 200;

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      fail("Template persistence requires finite numeric values.", "MAPPING_TEMPLATE_STORAGE_INVALID");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalJson).join(",") + "]";
  }
  if (typeof value === "object" && value !== null) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      fail("Template persistence requires plain JSON objects.", "MAPPING_TEMPLATE_STORAGE_INVALID");
    }
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).sort().map((key) =>
      JSON.stringify(key) + ":" + canonicalJson(record[key])
    ).join(",") + "}";
  }
  return fail("Template persistence only accepts JSON-compatible data.", "MAPPING_TEMPLATE_STORAGE_INVALID");
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function assertIdentifier(value: unknown, field: string): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) {
    fail(field + " must be a safe identifier of 1-128 characters.", "MAPPING_TEMPLATE_STORAGE_INVALID");
  }
  return value;
}

function assertRequestId(value: unknown): string {
  if (typeof value !== "string" || !REQUEST_ID.test(value)) {
    fail("sourceRequestId must be a safe identifier of 8-128 characters.", "MAPPING_TEMPLATE_STORAGE_INVALID");
  }
  return value;
}

function assertUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID.test(value)) {
    fail(field + " must be a UUID.", "MAPPING_TEMPLATE_STORAGE_INVALID");
  }
  return value;
}

function assertText(value: unknown, field: string, maxLength = 128): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > maxLength ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    fail(field + " must be non-empty text without control characters.", "MAPPING_TEMPLATE_STORAGE_INVALID");
  }
  return value;
}

function assertReason(value: unknown): string {
  return assertText(value, "reason", 2048);
}

function assertScope(value: MappingTemplateScope): MappingTemplateScope {
  if (!value || typeof value !== "object") {
    fail("Template server/project scope is required.", "MAPPING_TEMPLATE_SCOPE_INVALID");
  }
  return Object.freeze({
    serverInstanceId: assertIdentifier(value.serverInstanceId, "serverInstanceId"),
    projectId: assertIdentifier(value.projectId, "projectId")
  });
}

function parseJsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    fail("PostgreSQL returned malformed template JSON.", "MAPPING_TEMPLATE_STORAGE_ROW_INVALID");
  }
}

function parseTimestamp(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) {
    fail("PostgreSQL returned an invalid template timestamp.", "MAPPING_TEMPLATE_STORAGE_ROW_INVALID");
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
    const result = await operation(client);
    await client.query("COMMIT");
    started = false;
    return result;
  } catch (error) {
    if (started) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original persistence error.
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

async function normalizeTemplate(value: unknown): Promise<MappingObjectGroupTemplate> {
  if (!isRecord(value) || typeof value.templateId !== "string") {
    fail("Mapping template is malformed.", "MAPPING_TEMPLATE_INVALID");
  }
  // Reuse the public catalog validator so in-memory and persisted template rules stay identical.
  const catalog = new InMemoryMappingTemplateCatalog([value as unknown as MappingObjectGroupTemplate]);
  const normalized = await catalog.getTemplate(value.templateId);
  if (!normalized) {
    fail("Mapping template could not be normalized.", "MAPPING_TEMPLATE_INVALID");
  }
  return normalized;
}

interface TemplateRevisionRow extends Record<string, unknown> {
  revision_id: string;
  template_uuid: string;
  server_instance_id: string;
  project_id: string;
  template_key: string;
  version: string;
  template_data: unknown;
  content_hash: string;
  parent_revision_id: string | null;
  source_request_id: string;
  created_by: string;
  created_at: Date | string;
}

export interface CreateMappingTemplateRevisionInput extends MappingTemplateScope {
  readonly template: MappingObjectGroupTemplate;
  readonly sourceRequestId: string;
  readonly createdBy: string;
  readonly reason: string;
  readonly parentRevisionId?: string;
}

export interface StoredMappingTemplateRevision extends MappingTemplateScope {
  readonly revisionId: string;
  readonly templateId: string;
  readonly version: string;
  readonly template: MappingObjectGroupTemplate;
  readonly contentHash: string;
  readonly parentRevisionId?: string;
  readonly sourceRequestId: string;
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface MappingTemplateRevisionStore {
  createRevision(input: CreateMappingTemplateRevisionInput): Promise<StoredMappingTemplateRevision>;
  getRevision(
    scope: MappingTemplateScope,
    templateId: string,
    revisionId: string
  ): Promise<StoredMappingTemplateRevision | undefined>;
  listRevisions(
    scope: MappingTemplateScope,
    templateId: string,
    limit?: number
  ): Promise<readonly StoredMappingTemplateRevision[]>;
  publishRevision(
    scope: MappingTemplateScope,
    templateId: string,
    revisionId: string,
    changedBy: string,
    reason: string
  ): Promise<StoredMappingTemplateRevision>;
  deprecateTemplate(
    scope: MappingTemplateScope,
    templateId: string,
    changedBy: string,
    reason: string
  ): Promise<void>;
  listEvents(
    scope: MappingTemplateScope,
    templateId: string,
    limit?: number
  ): Promise<readonly MappingTemplateLifecycleEvent[]>;
}

async function mapRevisionRow(row: TemplateRevisionRow): Promise<StoredMappingTemplateRevision> {
  const template = await normalizeTemplate(parseJsonValue(row.template_data));
  const contentHash = String(row.content_hash).trim().toLowerCase();
  if (!HASH.test(contentHash) || sha256(canonicalJson(template)) !== contentHash) {
    fail("Stored template content does not match its immutable hash.", "MAPPING_TEMPLATE_HASH_MISMATCH");
  }
  const revisionId = assertUuid(row.revision_id, "revisionId");
  assertUuid(row.template_uuid, "templateUuid");
  const serverInstanceId = assertIdentifier(row.server_instance_id, "serverInstanceId");
  const projectId = assertIdentifier(row.project_id, "projectId");
  const templateId = assertIdentifier(row.template_key, "templateId");
  if (template.templateId !== templateId || template.version !== row.version) {
    fail("Stored template identity/version does not match its revision row.", "MAPPING_TEMPLATE_STORAGE_ROW_INVALID");
  }
  const createdBy = assertIdentifier(row.created_by, "createdBy");
  const sourceRequestId = assertRequestId(row.source_request_id);
  const parentRevisionId = row.parent_revision_id === null
    ? undefined
    : assertUuid(row.parent_revision_id, "parentRevisionId");
  return Object.freeze({
    revisionId,
    serverInstanceId,
    projectId,
    templateId,
    version: template.version,
    template,
    contentHash,
    ...(parentRevisionId === undefined ? {} : { parentRevisionId }),
    sourceRequestId,
    createdBy,
    createdAt: parseTimestamp(row.created_at)
  });
}

interface TemplateSeriesRow extends Record<string, unknown> {
  template_uuid: string;
  template_key: string;
}

interface TemplateStateRow extends Record<string, unknown> {
  published_revision_id: string | null;
  is_deprecated: boolean;
}

export class PostgresMappingTemplateStore implements MappingTemplateCatalog, MappingTemplateRevisionStore {
  constructor(private readonly pool: PostgresPoolLike) {}

  async createRevision(input: CreateMappingTemplateRevisionInput): Promise<StoredMappingTemplateRevision> {
    const scope = assertScope(input);
    const template = await normalizeTemplate(input.template);
    const templateId = template.templateId;
    const createdBy = assertIdentifier(input.createdBy, "createdBy");
    const sourceRequestId = assertRequestId(input.sourceRequestId);
    const reason = assertReason(input.reason);
    const parentRevisionId = input.parentRevisionId === undefined
      ? undefined
      : assertUuid(input.parentRevisionId, "parentRevisionId");
    const serialized = canonicalJson(template);
    const contentHash = sha256(serialized);

    try {
      return await withTransaction(this.pool, async (client) => {
        await client.query(
          "INSERT INTO samp_ai_mapping_templates (" +
            "template_uuid, server_instance_id, project_id, template_key, created_by" +
          ") VALUES ($1::uuid, $2, $3, $4, $5) " +
          "ON CONFLICT (server_instance_id, project_id, template_key) DO NOTHING",
          [randomUUID(), scope.serverInstanceId, scope.projectId, templateId, createdBy]
        );
        const seriesResult = await client.query(
          "SELECT template_uuid, template_key FROM samp_ai_mapping_templates " +
          "WHERE server_instance_id = $1 AND project_id = $2 AND template_key = $3 FOR UPDATE",
          [scope.serverInstanceId, scope.projectId, templateId]
        );
        const series = seriesResult.rows[0] as TemplateSeriesRow | undefined;
        if (!series) {
          fail("PostgreSQL did not return the mapping template series.", "MAPPING_TEMPLATE_STORAGE_FAILED");
        }
        const templateUuid = assertUuid(series.template_uuid, "templateUuid");

        const existingRequest = await client.query(
          "SELECT * FROM samp_ai_mapping_template_revisions " +
          "WHERE template_uuid = $1::uuid AND source_request_id = $2",
          [templateUuid, sourceRequestId]
        );
        const existingRow = existingRequest.rows[0] as TemplateRevisionRow | undefined;
        if (existingRow) {
          const existing = await mapRevisionRow({
            ...existingRow,
            server_instance_id: scope.serverInstanceId,
            project_id: scope.projectId,
            template_key: templateId
          });
          if (
            existing.contentHash !== contentHash ||
            existing.version !== template.version ||
            existing.createdBy !== createdBy ||
            existing.parentRevisionId !== parentRevisionId
          ) {
            fail(
              "Template source request ID was already used with different content or ancestry.",
              "MAPPING_TEMPLATE_IDEMPOTENCY_CONFLICT"
            );
          }
          return existing;
        }

        if (parentRevisionId !== undefined) {
          const parent = await client.query(
            "SELECT 1 FROM samp_ai_mapping_template_revisions " +
            "WHERE template_uuid = $1::uuid AND revision_id = $2::uuid",
            [templateUuid, parentRevisionId]
          );
          if (!parent.rows[0]) {
            fail("Parent template revision does not exist in this template scope.", "MAPPING_TEMPLATE_PARENT_NOT_FOUND");
          }
        }

        const inserted = await client.query(
          "INSERT INTO samp_ai_mapping_template_revisions (" +
            "revision_id, template_uuid, version, template_data, content_hash, " +
            "parent_revision_id, source_request_id, created_by" +
          ") VALUES ($1::uuid, $2::uuid, $3, $4::jsonb, $5, $6::uuid, $7, $8) " +
          "RETURNING revision_id",
          [
            randomUUID(), templateUuid, template.version, serialized, contentHash,
            parentRevisionId ?? null, sourceRequestId, createdBy
          ]
        );
        const revisionId = inserted.rows[0]?.revision_id;
        if (typeof revisionId !== "string") {
          fail("PostgreSQL did not return the inserted mapping template revision.", "MAPPING_TEMPLATE_STORAGE_FAILED");
        }
        await client.query(
          "INSERT INTO samp_ai_mapping_template_events (" +
            "event_id, template_uuid, revision_id, event_type, changed_by, change_reason" +
          ") VALUES ($1::uuid, $2::uuid, $3::uuid, 'revision_created', $4, $5)",
          [randomUUID(), templateUuid, revisionId, createdBy, reason]
        );
        const result = await client.query(
          "SELECT r.*, t.server_instance_id, t.project_id, t.template_key " +
          "FROM samp_ai_mapping_template_revisions r " +
          "JOIN samp_ai_mapping_templates t ON t.template_uuid = r.template_uuid " +
          "WHERE r.revision_id = $1::uuid",
          [revisionId]
        );
        const row = result.rows[0] as TemplateRevisionRow | undefined;
        if (!row) {
          fail("PostgreSQL did not return the stored mapping template revision.", "MAPPING_TEMPLATE_STORAGE_FAILED");
        }
        return mapRevisionRow(row);
      });
    } catch (error) {
      if (
        isRecord(error) &&
        error.code === "23505"
      ) {
        fail(
          "A template revision with this version or source request already exists.",
          "MAPPING_TEMPLATE_REVISION_CONFLICT"
        );
      }
      throw error;
    }
  }

  async getRevision(
    scopeInput: MappingTemplateScope,
    templateIdInput: string,
    revisionIdInput: string
  ): Promise<StoredMappingTemplateRevision | undefined> {
    const scope = assertScope(scopeInput);
    const templateId = assertIdentifier(templateIdInput, "templateId");
    const revisionId = assertUuid(revisionIdInput, "revisionId");
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT r.*, t.server_instance_id, t.project_id, t.template_key " +
        "FROM samp_ai_mapping_template_revisions r " +
        "JOIN samp_ai_mapping_templates t ON t.template_uuid = r.template_uuid " +
        "WHERE t.server_instance_id = $1 AND t.project_id = $2 AND t.template_key = $3 " +
        "AND r.revision_id = $4::uuid",
        [scope.serverInstanceId, scope.projectId, templateId, revisionId]
      );
      const row = result.rows[0] as TemplateRevisionRow | undefined;
      return row ? mapRevisionRow(row) : undefined;
    });
  }

  async listRevisions(
    scopeInput: MappingTemplateScope,
    templateIdInput: string,
    limit = 50
  ): Promise<readonly StoredMappingTemplateRevision[]> {
    const scope = assertScope(scopeInput);
    const templateId = assertIdentifier(templateIdInput, "templateId");
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
      fail("Template revision list limit must be between 1 and 200.", "MAPPING_TEMPLATE_INPUT_INVALID");
    }
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT r.*, t.server_instance_id, t.project_id, t.template_key " +
        "FROM samp_ai_mapping_template_revisions r " +
        "JOIN samp_ai_mapping_templates t ON t.template_uuid = r.template_uuid " +
        "WHERE t.server_instance_id = $1 AND t.project_id = $2 AND t.template_key = $3 " +
        "ORDER BY r.created_at DESC, r.revision_id DESC LIMIT $4",
        [scope.serverInstanceId, scope.projectId, templateId, limit]
      );
      const rows = await Promise.all(result.rows.map((row) => mapRevisionRow(row as TemplateRevisionRow)));
      return Object.freeze(rows);
    });
  }

  async getTemplate(
    templateIdInput: string,
    scopeInput?: MappingTemplateScope
  ): Promise<MappingObjectGroupTemplate | undefined> {
    const templateId = assertIdentifier(templateIdInput, "templateId");
    if (!scopeInput) {
      fail("A server/project scope is required to read a persistent mapping template.", "MAPPING_TEMPLATE_SCOPE_REQUIRED");
    }
    const scope = assertScope(scopeInput);
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT r.*, t.server_instance_id, t.project_id, t.template_key " +
        "FROM samp_ai_mapping_templates t " +
        "JOIN samp_ai_mapping_template_state s ON s.template_uuid = t.template_uuid " +
        "JOIN samp_ai_mapping_template_revisions r " +
          "ON r.template_uuid = t.template_uuid AND r.revision_id = s.published_revision_id " +
        "WHERE t.server_instance_id = $1 AND t.project_id = $2 AND t.template_key = $3 " +
        "AND s.is_deprecated = FALSE",
        [scope.serverInstanceId, scope.projectId, templateId]
      );
      const row = result.rows[0] as TemplateRevisionRow | undefined;
      if (!row) return undefined;
      return (await mapRevisionRow(row)).template;
    });
  }

  async publishRevision(
    scopeInput: MappingTemplateScope,
    templateIdInput: string,
    revisionIdInput: string,
    changedByInput: string,
    reasonInput: string
  ): Promise<StoredMappingTemplateRevision> {
    const scope = assertScope(scopeInput);
    const templateId = assertIdentifier(templateIdInput, "templateId");
    const revisionId = assertUuid(revisionIdInput, "revisionId");
    const changedBy = assertIdentifier(changedByInput, "changedBy");
    const reason = assertReason(reasonInput);

    return withTransaction(this.pool, async (client) => {
      const seriesResult = await client.query(
        "SELECT template_uuid FROM samp_ai_mapping_templates " +
        "WHERE server_instance_id = $1 AND project_id = $2 AND template_key = $3 FOR UPDATE",
        [scope.serverInstanceId, scope.projectId, templateId]
      );
      const templateUuid = seriesResult.rows[0]?.template_uuid;
      if (typeof templateUuid !== "string") {
        fail("Mapping template does not exist in this server/project scope.", "MAPPING_TEMPLATE_NOT_FOUND");
      }
      const revisionResult = await client.query(
        "SELECT r.*, t.server_instance_id, t.project_id, t.template_key " +
        "FROM samp_ai_mapping_template_revisions r " +
        "JOIN samp_ai_mapping_templates t ON t.template_uuid = r.template_uuid " +
        "WHERE r.template_uuid = $1::uuid AND r.revision_id = $2::uuid",
        [templateUuid, revisionId]
      );
      const revisionRow = revisionResult.rows[0] as TemplateRevisionRow | undefined;
      if (!revisionRow) {
        fail("Template revision does not exist in this template scope.", "MAPPING_TEMPLATE_REVISION_NOT_FOUND");
      }
      const revision = await mapRevisionRow(revisionRow);
      const stateResult = await client.query(
        "SELECT published_revision_id, is_deprecated FROM samp_ai_mapping_template_state " +
        "WHERE template_uuid = $1::uuid FOR UPDATE",
        [templateUuid]
      );
      const state = stateResult.rows[0] as TemplateStateRow | undefined;
      if (state?.published_revision_id === revisionId && state.is_deprecated === false) {
        return revision;
      }

      await client.query(
        "INSERT INTO samp_ai_mapping_template_state (" +
          "template_uuid, published_revision_id, is_deprecated, updated_by, change_reason" +
        ") VALUES ($1::uuid, $2::uuid, FALSE, $3, $4) " +
        "ON CONFLICT (template_uuid) DO UPDATE SET " +
          "published_revision_id = EXCLUDED.published_revision_id, " +
          "is_deprecated = FALSE, updated_by = EXCLUDED.updated_by, " +
          "change_reason = EXCLUDED.change_reason, updated_at = clock_timestamp()",
        [templateUuid, revisionId, changedBy, reason]
      );
      await client.query(
        "INSERT INTO samp_ai_mapping_template_events (" +
          "event_id, template_uuid, revision_id, event_type, changed_by, change_reason" +
        ") VALUES ($1::uuid, $2::uuid, $3::uuid, 'published', $4, $5)",
        [randomUUID(), templateUuid, revisionId, changedBy, reason]
      );
      return revision;
    });
  }

  async deprecateTemplate(
    scopeInput: MappingTemplateScope,
    templateIdInput: string,
    changedByInput: string,
    reasonInput: string
  ): Promise<void> {
    const scope = assertScope(scopeInput);
    const templateId = assertIdentifier(templateIdInput, "templateId");
    const changedBy = assertIdentifier(changedByInput, "changedBy");
    const reason = assertReason(reasonInput);

    await withTransaction(this.pool, async (client) => {
      const seriesResult = await client.query(
        "SELECT template_uuid FROM samp_ai_mapping_templates " +
        "WHERE server_instance_id = $1 AND project_id = $2 AND template_key = $3 FOR UPDATE",
        [scope.serverInstanceId, scope.projectId, templateId]
      );
      const templateUuid = seriesResult.rows[0]?.template_uuid;
      if (typeof templateUuid !== "string") {
        fail("Mapping template does not exist in this server/project scope.", "MAPPING_TEMPLATE_NOT_FOUND");
      }
      const stateResult = await client.query(
        "SELECT published_revision_id, is_deprecated FROM samp_ai_mapping_template_state " +
        "WHERE template_uuid = $1::uuid FOR UPDATE",
        [templateUuid]
      );
      const state = stateResult.rows[0] as TemplateStateRow | undefined;
      if (state?.is_deprecated === true) return;
      const publishedRevisionId = state?.published_revision_id ?? null;

      await client.query(
        "INSERT INTO samp_ai_mapping_template_state (" +
          "template_uuid, published_revision_id, is_deprecated, updated_by, change_reason" +
        ") VALUES ($1::uuid, NULL, TRUE, $2, $3) " +
        "ON CONFLICT (template_uuid) DO UPDATE SET " +
          "published_revision_id = NULL, is_deprecated = TRUE, " +
          "updated_by = EXCLUDED.updated_by, change_reason = EXCLUDED.change_reason, " +
          "updated_at = clock_timestamp()",
        [templateUuid, changedBy, reason]
      );
      await client.query(
        "INSERT INTO samp_ai_mapping_template_events (" +
          "event_id, template_uuid, revision_id, event_type, changed_by, change_reason" +
        ") VALUES ($1::uuid, $2::uuid, $3::uuid, 'deprecated', $4, $5)",
        [randomUUID(), templateUuid, publishedRevisionId, changedBy, reason]
      );
    });
  }

  async listEvents(
    scopeInput: MappingTemplateScope,
    templateIdInput: string,
    limit = 50
  ): Promise<readonly MappingTemplateLifecycleEvent[]> {
    const scope = assertScope(scopeInput);
    const templateId = assertIdentifier(templateIdInput, "templateId");
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
      fail("Template event list limit must be between 1 and 200.", "MAPPING_TEMPLATE_INPUT_INVALID");
    }
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT e.*, t.template_key FROM samp_ai_mapping_template_events e " +
        "JOIN samp_ai_mapping_templates t ON t.template_uuid = e.template_uuid " +
        "WHERE t.server_instance_id = $1 AND t.project_id = $2 AND t.template_key = $3 " +
        "ORDER BY e.occurred_at DESC, e.event_id DESC LIMIT $4",
        [scope.serverInstanceId, scope.projectId, templateId, limit]
      );
      return Object.freeze(result.rows.map((row) => mapLifecycleEvent(row)));
    });
  }
}

function mapLifecycleEvent(row: Record<string, unknown>): MappingTemplateLifecycleEvent {
  const eventId = assertUuid(row.event_id, "eventId");
  const templateId = assertIdentifier(row.template_key, "templateId");
  const revisionId = row.revision_id === null
    ? undefined
    : assertUuid(row.revision_id, "revisionId");
  const eventType = row.event_type;
  if (!["revision_created", "published", "deprecated"].includes(String(eventType))) {
    fail("PostgreSQL returned an unknown template lifecycle event.", "MAPPING_TEMPLATE_STORAGE_ROW_INVALID");
  }
  const changedBy = assertIdentifier(row.changed_by, "changedBy");
  return Object.freeze({
    eventId,
    templateId,
    ...(revisionId === undefined ? {} : { revisionId }),
    type: eventType as MappingTemplateLifecycleType,
    changedBy,
    reason: assertReason(row.change_reason),
    occurredAt: parseTimestamp(row.occurred_at)
  });
}
