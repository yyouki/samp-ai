import { createHash, randomUUID } from "node:crypto";
import { SampAiError } from "../core/errors.js";
import type { PostgresClientLike, PostgresPoolLike } from "../adapters/postgres-adapter-task-queue.js";
import { validateTextDrawLayout, type TextDrawLayout } from "./layout.js";

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

export interface TextDrawLayoutRevision {
  readonly layout: TextDrawLayout;
  readonly serverInstanceId: string;
  readonly revisionId: string;
  readonly parentRevisionId?: string;
  readonly sourceRequestId: string;
  readonly contentHash: string;
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface CreateTextDrawLayoutRevisionInput {
  readonly serverInstanceId: string;
  readonly sourceRequestId: string;
  readonly createdBy: string;
  readonly layout: TextDrawLayout;
  readonly parentRevisionId?: string;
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
      throw new SampAiError("TextDraw layout data must contain finite numbers.", "TEXTDRAW_STORAGE_CONTENT_INVALID");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((entry) => canonicalJson(entry)).join(",") + "]";
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new SampAiError("TextDraw layout data must contain plain JSON objects.", "TEXTDRAW_STORAGE_CONTENT_INVALID");
    }
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).sort().map((key) =>
      JSON.stringify(key) + ":" + canonicalJson(record[key])
    ).join(",") + "}";
  }
  throw new SampAiError("TextDraw layout data must be JSON-compatible.", "TEXTDRAW_STORAGE_CONTENT_INVALID");
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function assertIdentifier(value: string, field: string): void {
  if (typeof value !== "string" || !IDENTIFIER_PATTERN.test(value)) {
    throw new SampAiError(field + " must be a safe identifier of 1-128 characters.", "TEXTDRAW_STORAGE_IDENTIFIER_INVALID");
  }
}

function assertText(value: string, field: string, maxLength = 128): void {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > maxLength ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new SampAiError(field + " must be non-empty text without control characters.", "TEXTDRAW_STORAGE_IDENTIFIER_INVALID");
  }
}

function parseJsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new SampAiError("PostgreSQL returned invalid JSON for a TextDraw revision.", "TEXTDRAW_STORAGE_ROW_INVALID");
  }
}

function parseTimestamp(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) {
    throw new SampAiError("PostgreSQL returned an invalid TextDraw revision timestamp.", "TEXTDRAW_STORAGE_ROW_INVALID");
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
        // Keep the original transaction failure.
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

interface TextDrawRevisionRow extends Record<string, unknown> {
  revision_id: string;
  server_instance_id: string;
  project_id: string;
  layout_id: string;
  parent_revision_id: string | null;
  source_request_id: string;
  layout_data: unknown;
  content_hash: string;
  created_by: string;
  created_at: Date | string;
}

function mapRevisionRow(row: TextDrawRevisionRow): TextDrawLayoutRevision {
  let layout: TextDrawLayout;
  try {
    layout = validateTextDrawLayout(parseJsonValue(row.layout_data)).layout;
  } catch {
    throw new SampAiError("PostgreSQL returned an invalid TextDraw layout revision.", "TEXTDRAW_STORAGE_ROW_INVALID");
  }

  const contentHash = String(row.content_hash).trim().toLowerCase();
  if (!HASH_PATTERN.test(contentHash) || sha256(canonicalJson(layout)) !== contentHash) {
    throw new SampAiError("Stored TextDraw layout does not match its immutable content hash.", "TEXTDRAW_STORAGE_HASH_MISMATCH");
  }

  if (
    !UUID_PATTERN.test(row.revision_id) ||
    !IDENTIFIER_PATTERN.test(row.server_instance_id) ||
    !IDENTIFIER_PATTERN.test(row.project_id) ||
    !IDENTIFIER_PATTERN.test(row.layout_id) ||
    layout.layoutId !== row.layout_id ||
    layout.projectId !== row.project_id ||
    (row.parent_revision_id !== null && !UUID_PATTERN.test(row.parent_revision_id)) ||
    !REQUEST_ID_PATTERN.test(row.source_request_id) ||
    typeof row.created_by !== "string" ||
    row.created_by.trim().length === 0 ||
    row.created_by.length > 128 ||
    /[\u0000-\u001f\u007f]/.test(row.created_by)
  ) {
    throw new SampAiError("PostgreSQL returned a malformed TextDraw revision row.", "TEXTDRAW_STORAGE_ROW_INVALID");
  }

  return Object.freeze({
    layout,
    serverInstanceId: row.server_instance_id,
    revisionId: row.revision_id,
    ...(row.parent_revision_id ? { parentRevisionId: row.parent_revision_id } : {}),
    sourceRequestId: row.source_request_id,
    contentHash,
    createdBy: row.created_by,
    createdAt: parseTimestamp(row.created_at)
  });
}

/**
 * Append-only TextDraw layout history, isolated by exact server/project/layout.
 * Writes are serialized per layout and must extend the current head revision.
 */
export class PostgresTextDrawLayoutRevisionStore {
  constructor(private readonly pool: PostgresPoolLike) {}

  async createRevision(input: CreateTextDrawLayoutRevisionInput): Promise<TextDrawLayoutRevision> {
    assertIdentifier(input.serverInstanceId, "serverInstanceId");
    assertText(input.createdBy, "createdBy");
    if (typeof input.sourceRequestId !== "string" || !REQUEST_ID_PATTERN.test(input.sourceRequestId)) {
      throw new SampAiError("sourceRequestId must contain 8-128 safe characters.", "TEXTDRAW_STORAGE_IDENTIFIER_INVALID");
    }
    if (input.parentRevisionId !== undefined && !UUID_PATTERN.test(input.parentRevisionId)) {
      throw new SampAiError("parentRevisionId must be a UUID.", "TEXTDRAW_STORAGE_IDENTIFIER_INVALID");
    }

    const layout = validateTextDrawLayout(input.layout).layout;
    const parentRevisionId = input.parentRevisionId?.toLowerCase();
    const contentJson = canonicalJson(layout);
    const contentHash = sha256(contentJson);
    const revisionId = randomUUID();
    const lockKey = JSON.stringify([input.serverInstanceId, layout.projectId, layout.layoutId]);

    return withTransaction(this.pool, async (client) => {
      // Hashing the exact scope key serializes concurrent writers, including first revisions.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [lockKey]
      );

      const existingResult = await client.query(
        "SELECT * FROM samp_ai_textdraw_layout_revisions " +
          "WHERE server_instance_id = $1 AND project_id = $2 AND layout_id = $3 AND source_request_id = $4 FOR UPDATE",
        [input.serverInstanceId, layout.projectId, layout.layoutId, input.sourceRequestId]
      );
      const existing = existingResult.rows[0] as TextDrawRevisionRow | undefined;
      if (existing) {
        if (
          String(existing.content_hash).trim().toLowerCase() !== contentHash ||
          existing.created_by !== input.createdBy ||
          (existing.parent_revision_id ?? null) !== (parentRevisionId ?? null)
        ) {
          throw new SampAiError(
            "The source request ID is already bound to a different TextDraw revision.",
            "TEXTDRAW_REVISION_IDEMPOTENCY_CONFLICT"
          );
        }
        return mapRevisionRow(existing);
      }

      const headResult = await client.query(
        "SELECT revision_id FROM samp_ai_textdraw_layout_revisions " +
          "WHERE server_instance_id = $1 AND project_id = $2 AND layout_id = $3 " +
          "ORDER BY created_at DESC, revision_id DESC LIMIT 1 FOR UPDATE",
        [input.serverInstanceId, layout.projectId, layout.layoutId]
      );
      const head = headResult.rows[0];
      const currentHeadId = typeof head?.revision_id === "string" ? head.revision_id : undefined;
      if ((currentHeadId ?? undefined) !== (parentRevisionId ?? undefined)) {
        throw new SampAiError(
          "A new TextDraw revision must extend the current layout head; reload the latest revision and retry.",
          "TEXTDRAW_STORAGE_PARENT_CONFLICT"
        );
      }

      const inserted = await client.query(
        "INSERT INTO samp_ai_textdraw_layout_revisions (" +
          "revision_id, server_instance_id, project_id, layout_id, parent_revision_id, " +
          "source_request_id, layout_data, content_hash, created_by" +
        ") VALUES ($1::uuid, $2, $3, $4, $5::uuid, $6, $7::jsonb, $8, $9) RETURNING *",
        [
          revisionId,
          input.serverInstanceId,
          layout.projectId,
          layout.layoutId,
          parentRevisionId ?? null,
          input.sourceRequestId,
          contentJson,
          contentHash,
          input.createdBy
        ]
      );
      const row = inserted.rows[0] as TextDrawRevisionRow | undefined;
      if (!row) {
        throw new SampAiError("PostgreSQL did not return the created TextDraw revision.", "TEXTDRAW_STORAGE_ROW_INVALID");
      }
      return mapRevisionRow(row);
    });
  }

  async getRevision(
    serverInstanceId: string,
    projectId: string,
    revisionId: string
  ): Promise<TextDrawLayoutRevision | undefined> {
    assertIdentifier(serverInstanceId, "serverInstanceId");
    assertIdentifier(projectId, "projectId");
    if (!UUID_PATTERN.test(revisionId)) return undefined;
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT * FROM samp_ai_textdraw_layout_revisions " +
          "WHERE server_instance_id = $1 AND project_id = $2 AND revision_id = $3::uuid",
        [serverInstanceId, projectId, revisionId]
      );
      const row = result.rows[0] as TextDrawRevisionRow | undefined;
      return row ? mapRevisionRow(row) : undefined;
    });
  }

  async getLatestRevision(
    serverInstanceId: string,
    projectId: string,
    layoutId: string
  ): Promise<TextDrawLayoutRevision | undefined> {
    assertIdentifier(serverInstanceId, "serverInstanceId");
    assertIdentifier(projectId, "projectId");
    assertIdentifier(layoutId, "layoutId");
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT * FROM samp_ai_textdraw_layout_revisions " +
          "WHERE server_instance_id = $1 AND project_id = $2 AND layout_id = $3 " +
          "ORDER BY created_at DESC, revision_id DESC LIMIT 1",
        [serverInstanceId, projectId, layoutId]
      );
      const row = result.rows[0] as TextDrawRevisionRow | undefined;
      return row ? mapRevisionRow(row) : undefined;
    });
  }

  async listRevisions(
    serverInstanceId: string,
    projectId: string,
    layoutId: string,
    limit = 100
  ): Promise<readonly TextDrawLayoutRevision[]> {
    assertIdentifier(serverInstanceId, "serverInstanceId");
    assertIdentifier(projectId, "projectId");
    assertIdentifier(layoutId, "layoutId");
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new SampAiError("TextDraw revision list limit must be between 1 and 500.", "TEXTDRAW_STORAGE_QUERY_INVALID");
    }
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT * FROM samp_ai_textdraw_layout_revisions " +
          "WHERE server_instance_id = $1 AND project_id = $2 AND layout_id = $3 " +
          "ORDER BY created_at DESC, revision_id DESC LIMIT $4",
        [serverInstanceId, projectId, layoutId, limit]
      );
      return Object.freeze(result.rows.map((row) => mapRevisionRow(row as TextDrawRevisionRow)));
    });
  }

  async listLatestLayouts(
    serverInstanceId: string,
    projectId: string,
    limit = 100
  ): Promise<readonly TextDrawLayoutRevision[]> {
    assertIdentifier(serverInstanceId, "serverInstanceId");
    assertIdentifier(projectId, "projectId");
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new SampAiError("TextDraw latest layout limit must be between 1 and 200.", "TEXTDRAW_STORAGE_QUERY_INVALID");
    }
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT * FROM (" +
          "SELECT DISTINCT ON (layout_id) * FROM samp_ai_textdraw_layout_revisions " +
          "WHERE server_instance_id = $1 AND project_id = $2 " +
          "ORDER BY layout_id, created_at DESC, revision_id DESC" +
        ") AS latest_layouts ORDER BY created_at DESC, revision_id DESC LIMIT $3",
        [serverInstanceId, projectId, limit]
      );
      return Object.freeze(result.rows.map((row) => mapRevisionRow(row as TextDrawRevisionRow)));
    });
  }
}
