import { randomUUID } from "node:crypto";
import { SampAiError } from "../core/errors.js";
import type { AutonomyMode, AutonomyPolicy } from "./execution-context-factory.js";
import type { AutonomyPolicyResolver } from "./execution-context-factory.js";
import type { PostgresClientLike, PostgresPoolLike } from "../adapters/postgres-adapter-task-queue.js";

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const TOOL_ID_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/;
const AUTONOMY_MODES = new Set<AutonomyMode>([
  "observe",
  "suggest",
  "draft_only",
  "apply_with_approval",
  "restricted_automation"
]);
const MAX_AUTO_ALLOWED_TOOLS = 200;

export interface SetAutonomyPolicyInput {
  readonly serverInstanceId: string;
  readonly projectId?: string;
  readonly mode: AutonomyMode;
  readonly autoAllowedToolIds: readonly string[];
  readonly updatedBy: string;
  readonly reason: string;
}

export interface StoredAutonomyPolicy extends AutonomyPolicy {
  readonly policyId: string;
  readonly serverInstanceId: string;
  readonly projectId?: string;
  readonly updatedBy: string;
  readonly reason: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AutonomyPolicyStore {
  setPolicy(input: SetAutonomyPolicyInput): Promise<StoredAutonomyPolicy>;
}

interface AutonomyPolicyRow extends Record<string, unknown> {
  policy_id: string;
  server_instance_id: string;
  project_id: string | null;
  mode: AutonomyMode;
  auto_allowed_tool_ids: unknown;
  updated_by: string;
  change_reason: string;
  created_at: Date | string;
  updated_at: Date | string;
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function assertIdentifier(value: string, field: string): void {
  if (typeof value !== "string" || !IDENTIFIER_PATTERN.test(value)) {
    fail(field + " must be a safe identifier of 1-128 characters.", "AUTONOMY_POLICY_INPUT_INVALID");
  }
}

function normalizeAllowedToolIds(value: readonly string[], mode: AutonomyMode): readonly string[] {
  if (!Array.isArray(value) || value.length > MAX_AUTO_ALLOWED_TOOLS) {
    fail("Autonomy allowlist must contain at most 200 tool IDs.", "AUTONOMY_POLICY_INPUT_INVALID");
  }
  const toolIds = value.map((toolId) => {
    if (typeof toolId !== "string" || toolId.length > 128 || !TOOL_ID_PATTERN.test(toolId)) {
      fail("Autonomy allowlist contains an invalid tool ID.", "AUTONOMY_POLICY_INPUT_INVALID");
    }
    return toolId;
  });
  if (new Set(toolIds).size !== toolIds.length) {
    fail("Autonomy allowlist cannot contain duplicate tool IDs.", "AUTONOMY_POLICY_INPUT_INVALID");
  }
  if (mode !== "restricted_automation" && toolIds.length > 0) {
    fail("Tool allowlists are only valid for restricted_automation mode.", "AUTONOMY_POLICY_INPUT_INVALID");
  }
  return Object.freeze([...toolIds].sort());
}

function assertReason(value: string): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > 2048 ||
    Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    fail("Autonomy policy reason must contain 1-2048 characters without control characters.", "AUTONOMY_POLICY_INPUT_INVALID");
  }
  return value.trim();
}

function parseTimestamp(value: unknown, field: string): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) {
    fail("PostgreSQL returned an invalid " + field + " timestamp.", "AUTONOMY_POLICY_ROW_INVALID");
  }
  return date.toISOString();
}

function parseToolIdArray(value: unknown): readonly string[] {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      fail("PostgreSQL returned malformed autonomy tool allowlist JSON.", "AUTONOMY_POLICY_ROW_INVALID");
    }
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_AUTO_ALLOWED_TOOLS) {
    fail("PostgreSQL returned an invalid autonomy tool allowlist.", "AUTONOMY_POLICY_ROW_INVALID");
  }
  const ids = parsed.map((toolId: unknown) => {
    if (typeof toolId !== "string" || !TOOL_ID_PATTERN.test(toolId)) {
      fail("PostgreSQL returned an invalid autonomy tool ID.", "AUTONOMY_POLICY_ROW_INVALID");
    }
    return toolId;
  });
  if (new Set(ids).size !== ids.length || [...ids].sort().some((id, index) => id !== ids[index])) {
    fail("PostgreSQL returned a non-canonical autonomy tool allowlist.", "AUTONOMY_POLICY_ROW_INVALID");
  }
  return Object.freeze(ids);
}

function mapPolicyRow(row: AutonomyPolicyRow): StoredAutonomyPolicy {
  if (
    typeof row.policy_id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(row.policy_id) ||
    !IDENTIFIER_PATTERN.test(row.server_instance_id) ||
    (row.project_id !== null && !IDENTIFIER_PATTERN.test(row.project_id)) ||
    !AUTONOMY_MODES.has(row.mode) ||
    typeof row.updated_by !== "string" ||
    !IDENTIFIER_PATTERN.test(row.updated_by) ||
    typeof row.change_reason !== "string" ||
    row.change_reason.trim().length === 0 ||
    row.change_reason.length > 2048
  ) {
    fail("PostgreSQL returned a malformed autonomy policy row.", "AUTONOMY_POLICY_ROW_INVALID");
  }
  const autoAllowedToolIds = parseToolIdArray(row.auto_allowed_tool_ids);
  if (row.mode !== "restricted_automation" && autoAllowedToolIds.length > 0) {
    fail("Stored allowlist is inconsistent with the autonomy mode.", "AUTONOMY_POLICY_ROW_INVALID");
  }
  return Object.freeze({
    policyId: row.policy_id,
    serverInstanceId: row.server_instance_id,
    ...(row.project_id ? { projectId: row.project_id } : {}),
    mode: row.mode,
    autoAllowedToolIds,
    updatedBy: row.updated_by,
    reason: row.change_reason,
    createdAt: parseTimestamp(row.created_at, "created_at"),
    updatedAt: parseTimestamp(row.updated_at, "updated_at")
  });
}

function policySnapshot(policy: AutonomyPolicy): Record<string, unknown> {
  return {
    mode: policy.mode,
    autoAllowedToolIds: [...policy.autoAllowedToolIds]
  };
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
        // Preserve the original policy-storage failure.
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

/** Resolves project overrides first, then server defaults, and fails closed to draft_only. */
export class PostgresAutonomyPolicyResolver implements AutonomyPolicyResolver, AutonomyPolicyStore {
  constructor(private readonly pool: PostgresPoolLike) {}

  async resolve(
    _actorId: string,
    serverInstanceId: string,
    projectId?: string
  ): Promise<AutonomyPolicy> {
    assertIdentifier(serverInstanceId, "serverInstanceId");
    if (projectId !== undefined) assertIdentifier(projectId, "projectId");
    const row = await withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT * FROM samp_ai_autonomy_policies " +
        "WHERE server_instance_id = $1 " +
        "AND (project_id IS NULL OR ($2::text IS NOT NULL AND project_id = $2)) " +
        "ORDER BY (project_id IS NOT NULL) DESC LIMIT 1",
        [serverInstanceId, projectId ?? null]
      );
      return result.rows[0] as AutonomyPolicyRow | undefined;
    });
    if (!row) {
      return Object.freeze({
        mode: "draft_only",
        autoAllowedToolIds: Object.freeze([])
      });
    }
    const policy = mapPolicyRow(row);
    return Object.freeze({
      mode: policy.mode,
      autoAllowedToolIds: policy.autoAllowedToolIds
    });
  }

  async getPolicy(
    serverInstanceId: string,
    projectId?: string
  ): Promise<StoredAutonomyPolicy | undefined> {
    assertIdentifier(serverInstanceId, "serverInstanceId");
    if (projectId !== undefined) assertIdentifier(projectId, "projectId");
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT * FROM samp_ai_autonomy_policies " +
        "WHERE server_instance_id = $1 AND project_id IS NOT DISTINCT FROM $2::text",
        [serverInstanceId, projectId ?? null]
      );
      const row = result.rows[0] as AutonomyPolicyRow | undefined;
      return row ? mapPolicyRow(row) : undefined;
    });
  }

  async setPolicy(input: SetAutonomyPolicyInput): Promise<StoredAutonomyPolicy> {
    assertIdentifier(input.serverInstanceId, "serverInstanceId");
    if (input.projectId !== undefined) assertIdentifier(input.projectId, "projectId");
    assertIdentifier(input.updatedBy, "updatedBy");
    if (!AUTONOMY_MODES.has(input.mode)) {
      fail("Autonomy mode is not supported.", "AUTONOMY_POLICY_INPUT_INVALID");
    }
    const autoAllowedToolIds = normalizeAllowedToolIds(input.autoAllowedToolIds, input.mode);
    const reason = assertReason(input.reason);
    const policyId = randomUUID();

    return withTransaction(this.pool, async (client) => {
      // Serialize policy updates for one server/project scope without embedding NUL bytes.
      const scopeLock = JSON.stringify([input.serverInstanceId, input.projectId ?? null]);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [scopeLock]
      );
      const selected = await client.query(
        "SELECT * FROM samp_ai_autonomy_policies " +
        "WHERE server_instance_id = $1 AND project_id IS NOT DISTINCT FROM $2::text FOR UPDATE",
        [input.serverInstanceId, input.projectId ?? null]
      );
      const existingRow = selected.rows[0] as AutonomyPolicyRow | undefined;
      const previous = existingRow ? mapPolicyRow(existingRow) : undefined;
      if (
        previous &&
        previous.mode === input.mode &&
        JSON.stringify(previous.autoAllowedToolIds) === JSON.stringify(autoAllowedToolIds) &&
        previous.updatedBy === input.updatedBy &&
        previous.reason === reason
      ) {
        return previous;
      }

      const next = policySnapshot({
        mode: input.mode,
        autoAllowedToolIds
      });
      let row: AutonomyPolicyRow | undefined;
      if (existingRow) {
        const updatedResult = await client.query(
          "UPDATE samp_ai_autonomy_policies SET mode = $2, auto_allowed_tool_ids = $3::jsonb, " +
          "updated_by = $4, change_reason = $5, updated_at = clock_timestamp() " +
          "WHERE policy_id = $1::uuid RETURNING *",
          [
            existingRow.policy_id,
            input.mode,
            JSON.stringify(autoAllowedToolIds),
            input.updatedBy,
            reason
          ]
        );
        row = updatedResult.rows[0] as AutonomyPolicyRow | undefined;
      } else {
        const insertedResult = await client.query(
          "INSERT INTO samp_ai_autonomy_policies (" +
            "policy_id, server_instance_id, project_id, mode, auto_allowed_tool_ids, updated_by, change_reason" +
          ") VALUES ($1::uuid, $2, $3, $4, $5::jsonb, $6, $7) RETURNING *",
          [
            policyId,
            input.serverInstanceId,
            input.projectId ?? null,
            input.mode,
            JSON.stringify(autoAllowedToolIds),
            input.updatedBy,
            reason
          ]
        );
        row = insertedResult.rows[0] as AutonomyPolicyRow | undefined;
      }
      if (!row) fail("PostgreSQL did not return the saved autonomy policy.", "AUTONOMY_POLICY_STORAGE_FAILED");
      const stored = mapPolicyRow(row);

      await client.query(
        "INSERT INTO samp_ai_autonomy_policy_events (" +
          "event_id, policy_id, server_instance_id, project_id, previous_policy, next_policy, changed_by, reason" +
        ") VALUES ($1::uuid, $2::uuid, $3, $4, $5::jsonb, $6::jsonb, $7, $8)",
        [
          randomUUID(),
          stored.policyId,
          stored.serverInstanceId,
          stored.projectId ?? null,
          previous ? JSON.stringify(policySnapshot(previous)) : null,
          JSON.stringify(next),
          input.updatedBy,
          reason
        ]
      );
      return stored;
    });
  }
}
