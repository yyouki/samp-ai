import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { SampAiError } from "../core/errors.js";
import { AdapterActionRegistry } from "./adapter-action-registry.js";
import type { AdapterRegistryLookupPort } from "./adapter-registry.js";
import { JsonSchemaValidator } from "../validation/json-schema-validator.js";
import type { AdapterActionDefinition } from "./adapter-action-registry.js";
import type {
  AdapterTaskResult,
  AdapterTaskSnapshot,
  EnqueueAdapterTaskInput,
  LeasedAdapterTask
} from "./adapter-task-queue.js";

/** Structural subset implemented by node-postgres PoolClient. */
export interface PostgresQueryResult {
  readonly rows: readonly Record<string, unknown>[];
  readonly rowCount: number | null;
}

export interface PostgresClientLike {
  query(sql: string, values?: unknown[]): Promise<PostgresQueryResult>;
  /** Passing an error discards a broken client from the pool. */
  release(error?: Error): void;
}

export interface PostgresPoolLike {
  connect(): Promise<PostgresClientLike>;
}

export interface PostgresAdapterTaskQueueOptions {
  readonly leaseMs?: number;
  readonly defaultTtlMs?: number;
  readonly maxQueuePerAdapter?: number;
  readonly defaultMaxAttempts?: number;
}

const TABLE = "samp_ai_adapter_tasks";
const TERMINAL_STATES = ["succeeded", "partially_succeeded", "failed", "expired"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new SampAiError("Task payload must contain only finite JSON numbers.", "TASK_PAYLOAD_INVALID");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((entry) => canonicalJson(entry)).join(",") + "]";
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new SampAiError("Task payload must contain plain JSON objects.", "TASK_PAYLOAD_INVALID");
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return "{" + keys.map((key) =>
      JSON.stringify(key) + ":" + canonicalJson(record[key])
    ).join(",") + "}";
  }
  throw new SampAiError("Task payload must contain only JSON-compatible values.", "TASK_PAYLOAD_INVALID");
}

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function parseTimestamp(value: unknown, field: string): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) {
    throw new SampAiError("PostgreSQL task field " + field + " is not a valid timestamp.", "TASK_STORAGE_ROW_INVALID");
  }
  return date.toISOString();
}

function parseJsonValue(value: unknown, field: string): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch (error) {
    throw new SampAiError("PostgreSQL task field " + field + " contains invalid JSON.", "TASK_STORAGE_ROW_INVALID");
  }
}

function validateState(value: string): AdapterTaskSnapshot["state"] {
  if (
    value === "queued" || value === "leased" || value === "succeeded" ||
    value === "partially_succeeded" || value === "failed" || value === "expired"
  ) {
    return value;
  }
  throw new SampAiError("PostgreSQL task state is not supported: " + value, "TASK_STORAGE_ROW_INVALID");
}

function mapTaskRow(row: Record<string, unknown>): AdapterTaskSnapshot {
  const state = validateState(String(row.state));
  const capabilities = row.required_capabilities;
  if (
    typeof row.task_id !== "string" ||
    typeof row.server_instance_id !== "string" ||
    typeof row.adapter_id !== "string" ||
    typeof row.action_id !== "string" ||
    typeof row.idempotency_key !== "string" ||
    !Array.isArray(capabilities) ||
    !capabilities.every((entry) => typeof entry === "string") ||
    !Number.isInteger(row.attempts) ||
    !Number.isInteger(row.max_attempts)
  ) {
    throw new SampAiError("PostgreSQL returned a malformed task record.", "TASK_STORAGE_ROW_INVALID");
  }

  const payload = parseJsonValue(row.payload, "payload");
  const resultValue = row.result_data === null || row.result_data === undefined
    ? undefined
    : parseJsonValue(row.result_data, "result_data");

  let result: AdapterTaskResult | undefined;
  if (resultValue !== undefined) {
    if (
      !isRecord(resultValue) ||
      (resultValue.status !== "succeeded" &&
        resultValue.status !== "partially_succeeded" &&
        resultValue.status !== "failed")
    ) {
      throw new SampAiError("PostgreSQL returned a malformed task result.", "TASK_STORAGE_ROW_INVALID");
    }
    if (resultValue.status === "failed") {
      if (
        !isRecord(resultValue.error) ||
        typeof resultValue.error.code !== "string" ||
        typeof resultValue.error.message !== "string"
      ) {
        throw new SampAiError("PostgreSQL returned malformed task failure details.", "TASK_STORAGE_ROW_INVALID");
      }
      result = {
        status: "failed",
        error: { code: resultValue.error.code, message: resultValue.error.message }
      };
    } else {
      result = { status: resultValue.status, output: resultValue.output };
    }
  }

  return Object.freeze({
    taskId: row.task_id,
    serverInstanceId: row.server_instance_id,
    adapterId: row.adapter_id,
    actionId: row.action_id,
    payload: structuredClone(payload),
    requiredCapabilities: Object.freeze([...capabilities]),
    idempotencyKey: row.idempotency_key,
    createdAt: parseTimestamp(row.created_at, "created_at"),
    expiresAt: parseTimestamp(row.expires_at, "expires_at"),
    attempts: row.attempts as number,
    maxAttempts: row.max_attempts as number,
    state,
    ...(result ? { result: structuredClone(result) } : {})
  });
}

function validateTaskResult(
  action: AdapterActionDefinition,
  schemas: JsonSchemaValidator,
  result: AdapterTaskResult
): void {
  if (
    !result ||
    (result.status !== "succeeded" &&
      result.status !== "partially_succeeded" &&
      result.status !== "failed")
  ) {
    throw new SampAiError("Task result status is invalid.", "TASK_RESULT_INVALID");
  }
  if (result.status === "failed") {
    if (
      typeof result.error?.code !== "string" ||
      result.error.code.length === 0 ||
      typeof result.error.message !== "string" ||
      result.error.message.length === 0
    ) {
      throw new SampAiError("Failed task results must include an error code and message.", "TASK_RESULT_INVALID");
    }
  } else {
    schemas.assert(action.resultSchema, result.output, "result for adapter action " + action.id);
  }
}

/**
 * Transactional PostgreSQL queue.
 *
 * Pass a node-postgres Pool or a compatible pool wrapper. This class exposes
 * async methods without changing the synchronous local AdapterTaskQueue.
 */
export class PostgresAdapterTaskQueue {
  private readonly leaseMs: number;
  private readonly defaultTtlMs: number;
  private readonly maxQueuePerAdapter: number;
  private readonly defaultMaxAttempts: number;

  constructor(
    private readonly pool: PostgresPoolLike,
    private readonly adapters: AdapterRegistryLookupPort,
    private readonly actions: AdapterActionRegistry,
    private readonly schemas: JsonSchemaValidator,
    options: PostgresAdapterTaskQueueOptions = {}
  ) {
    this.leaseMs = options.leaseMs ?? 90_000;
    this.defaultTtlMs = options.defaultTtlMs ?? 5 * 60_000;
    this.maxQueuePerAdapter = options.maxQueuePerAdapter ?? 100;
    this.defaultMaxAttempts = options.defaultMaxAttempts ?? 3;

    if (!Number.isInteger(this.leaseMs) || this.leaseMs < 1000) {
      throw new Error("Task lease must be at least 1000 milliseconds.");
    }
    if (!Number.isInteger(this.defaultTtlMs) || this.defaultTtlMs < 1000) {
      throw new Error("Task TTL must be at least 1000 milliseconds.");
    }
    if (!Number.isInteger(this.maxQueuePerAdapter) || this.maxQueuePerAdapter < 1) {
      throw new Error("Queue capacity must be a positive integer.");
    }
    if (!Number.isInteger(this.defaultMaxAttempts) || this.defaultMaxAttempts < 1 || this.defaultMaxAttempts > 10) {
      throw new Error("Task attempts must be between 1 and 10.");
    }
  }

  async enqueue(input: EnqueueAdapterTaskInput): Promise<AdapterTaskSnapshot> {
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(input.idempotencyKey)) {
      throw new SampAiError("Idempotency key must be 8-128 safe characters.", "IDEMPOTENCY_KEY_INVALID");
    }

    const action = this.actions.get(input.actionId);
    const adapter = await this.adapters.getAdapter(input.serverInstanceId, input.adapterId);
    const missingCapabilities = action.requiredCapabilities.filter(
      (capability) => !adapter.capabilities.includes(capability)
    );
    if (missingCapabilities.length > 0) {
      throw new SampAiError("Target adapter does not provide: " + missingCapabilities.join(", "), "CAPABILITY_UNAVAILABLE");
    }

    this.schemas.assert(action.payloadSchema, input.payload, "payload for adapter action " + action.id);
    const payload = structuredClone(input.payload);
    const payloadHash = hash(canonicalJson(payload));
    const ttlMs = input.ttlMs ?? this.defaultTtlMs;
    const maxAttempts = input.maxAttempts ?? this.defaultMaxAttempts;

    if (!Number.isInteger(ttlMs) || ttlMs < 1000 || ttlMs > 60 * 60_000) {
      throw new SampAiError("Task TTL must be between 1000ms and 3600000ms.", "TASK_TTL_INVALID");
    }
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
      throw new SampAiError("Task maxAttempts must be between 1 and 10.", "TASK_ATTEMPTS_INVALID");
    }

    return this.withTransaction(async (client) => {
      await this.reconcileExpiredTasks(client);
      // Serialize enqueue operations for an adapter so its active-task cap is race-safe.
      const lockKey = JSON.stringify([input.serverInstanceId, input.adapterId]);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [lockKey]
      );

      const existing = await client.query(
        "SELECT * FROM " + TABLE +
        " WHERE server_instance_id = $1 AND adapter_id = $2 AND idempotency_key = $3 FOR UPDATE",
        [input.serverInstanceId, input.adapterId, input.idempotencyKey]
      );
      if (existing.rows[0]) {
        const prior = existing.rows[0];
        if (prior.action_id === action.id && prior.payload_hash === payloadHash) {
          return this.mapSnapshot(prior);
        }
        throw new SampAiError(
          "Idempotency key was already used for a different task payload or action.",
          "IDEMPOTENCY_CONFLICT"
        );
      }

      const countResult = await client.query(
        "SELECT COUNT(*)::integer AS active_count FROM " + TABLE +
        " WHERE server_instance_id = $1 AND adapter_id = $2 AND state IN ('queued', 'leased')",
        [input.serverInstanceId, input.adapterId]
      );
      const activeCount = Number(countResult.rows[0]?.active_count ?? 0);
      if (!Number.isSafeInteger(activeCount) || activeCount < 0) {
        throw new SampAiError("PostgreSQL returned an invalid active task count.", "TASK_STORAGE_ROW_INVALID");
      }
      if (activeCount >= this.maxQueuePerAdapter) {
        throw new SampAiError("Adapter task queue is full.", "TASK_QUEUE_FULL");
      }

      const inserted = await client.query(
        "INSERT INTO " + TABLE + " (" +
          "task_id, server_instance_id, adapter_id, action_id, payload, payload_hash, " +
          "required_capabilities, idempotency_key, expires_at, attempts, max_attempts, state, is_idempotent" +
        ") VALUES (" +
          "$1, $2, $3, $4, $5::jsonb, $6, $7::text[], $8, " +
          "clock_timestamp() + ($9::double precision * INTERVAL '1 millisecond'), 0, $10, 'queued', $11" +
        ") RETURNING *",
        [
          randomUUID(),
          input.serverInstanceId,
          input.adapterId,
          action.id,
          JSON.stringify(payload),
          payloadHash,
          [...action.requiredCapabilities],
          input.idempotencyKey,
          ttlMs,
          maxAttempts,
          action.idempotent
        ]
      );

      if (!inserted.rows[0]) {
        throw new SampAiError("PostgreSQL did not return the inserted task.", "TASK_STORAGE_ROW_INVALID");
      }
      return this.mapSnapshot(inserted.rows[0]);
    });
  }

  async claimNext(serverInstanceId: string, adapterId: string): Promise<LeasedAdapterTask | undefined> {
    const adapter = await this.adapters.getAdapter(serverInstanceId, adapterId);
    const leaseToken = randomBytes(32).toString("base64url");
    const leaseTokenHash = hash(leaseToken);

    return this.withTransaction(async (client) => {
      await this.reconcileExpiredTasks(client);
      const claimed = await client.query(
        "WITH next_task AS (" +
          "SELECT task_id FROM " + TABLE +
          " WHERE server_instance_id = $1 AND adapter_id = $2 AND state = 'queued' " +
          " AND expires_at > clock_timestamp() AND required_capabilities <@ $3::text[] " +
          " ORDER BY created_at ASC, task_id ASC LIMIT 1 FOR UPDATE SKIP LOCKED" +
        ") UPDATE " + TABLE + " AS task SET state = 'leased', attempts = task.attempts + 1, " +
          "lease_token_hash = $4, lease_expires_at = LEAST(" +
          "clock_timestamp() + ($5::double precision * INTERVAL '1 millisecond'), task.expires_at) " +
        "FROM next_task WHERE task.task_id = next_task.task_id RETURNING task.*",
        [serverInstanceId, adapterId, [...adapter.capabilities], leaseTokenHash, this.leaseMs]
      );

      const row = claimed.rows[0];
      if (!row) return undefined;
      return Object.freeze({
        ...this.mapSnapshot(row),
        leaseToken,
        leaseExpiresAt: parseTimestamp(row.lease_expires_at, "lease_expires_at")
      });
    });
  }

  async renewLease(
    serverInstanceId: string,
    adapterId: string,
    taskId: string,
    leaseToken: string
  ): Promise<LeasedAdapterTask> {
    const leaseTokenHash = hash(leaseToken);
    return this.withTransaction(async (client) => {
      await this.reconcileExpiredTasks(client);
      const task = await this.getOwnedTaskForUpdate(client, serverInstanceId, adapterId, taskId);
      this.assertValidLease(task, leaseTokenHash);

      const updated = await client.query(
        "UPDATE " + TABLE +
        " SET lease_expires_at = LEAST(clock_timestamp() + ($5::double precision * INTERVAL '1 millisecond'), expires_at)" +
        " WHERE task_id = $1 AND server_instance_id = $2 AND adapter_id = $3" +
        " AND lease_token_hash = $4 AND expires_at > clock_timestamp()" +
        " AND lease_expires_at > clock_timestamp() RETURNING *",
        [taskId, serverInstanceId, adapterId, leaseTokenHash, this.leaseMs]
      );
      if (!updated.rows[0]) {
        throw new SampAiError("Task lease is missing, expired, or does not belong to this adapter.", "TASK_LEASE_INVALID");
      }
      const row = updated.rows[0];
      return Object.freeze({
        ...this.mapSnapshot(row),
        leaseToken,
        leaseExpiresAt: parseTimestamp(row.lease_expires_at, "lease_expires_at")
      });
    });
  }

  async complete(
    serverInstanceId: string,
    adapterId: string,
    taskId: string,
    leaseToken: string,
    result: AdapterTaskResult
  ): Promise<AdapterTaskSnapshot> {
    const leaseTokenHash = hash(leaseToken);
    return this.withTransaction(async (client) => {
      await this.reconcileExpiredTasks(client);
      const task = await this.getOwnedTaskForUpdate(client, serverInstanceId, adapterId, taskId);
      this.assertValidLease(task, leaseTokenHash);
      const action = this.actions.get(String(task.action_id));
      validateTaskResult(action, this.schemas, result);

      const completed = await client.query(
        "UPDATE " + TABLE +
        " SET state = $5, result_data = $6::jsonb, lease_token_hash = NULL, lease_expires_at = NULL" +
        " WHERE task_id = $1 AND server_instance_id = $2 AND adapter_id = $3" +
        " AND lease_token_hash = $4 AND expires_at > clock_timestamp()" +
        " AND lease_expires_at > clock_timestamp() RETURNING *",
        [taskId, serverInstanceId, adapterId, leaseTokenHash, result.status, JSON.stringify(result)]
      );
      if (!completed.rows[0]) {
        throw new SampAiError("Task lease is missing, expired, or does not belong to this adapter.", "TASK_LEASE_INVALID");
      }
      return this.mapSnapshot(completed.rows[0]);
    });
  }

  async getTask(taskId: string, serverInstanceId: string): Promise<AdapterTaskSnapshot> {
    return this.withTransaction(async (client) => {
      await this.reconcileExpiredTasks(client);
      const result = await client.query(
        "SELECT * FROM " + TABLE + " WHERE task_id = $1 AND server_instance_id = $2",
        [taskId, serverInstanceId]
      );
      if (!result.rows[0]) {
        throw new SampAiError("Adapter task was not found.", "TASK_NOT_FOUND");
      }
      return this.mapSnapshot(result.rows[0]);
    });
  }

  async pruneCompleted(retentionMs = 60 * 60_000): Promise<number> {
    if (!Number.isInteger(retentionMs) || retentionMs < 0) {
      throw new Error("Task retention must be a non-negative integer.");
    }
    return this.withTransaction(async (client) => {
      await this.reconcileExpiredTasks(client);
      const deleted = await client.query(
        "DELETE FROM " + TABLE +
        " WHERE state = ANY($2::text[]) " +
        " AND created_at < clock_timestamp() - ($1::double precision * INTERVAL '1 millisecond') RETURNING task_id",
        [retentionMs, [...TERMINAL_STATES]]
      );
      return deleted.rowCount ?? deleted.rows.length;
    });
  }

  private mapSnapshot(row: Record<string, unknown>): AdapterTaskSnapshot {
    const snapshot = mapTaskRow(row);
    const action = this.actions.get(snapshot.actionId);
    this.schemas.assert(
      action.payloadSchema,
      snapshot.payload,
      "persisted payload for adapter action " + action.id
    );
    if (snapshot.result && snapshot.result.status !== "failed") {
      this.schemas.assert(
        action.resultSchema,
        snapshot.result.output,
        "persisted result for adapter action " + action.id
      );
    }
    return snapshot;
  }

  private async getOwnedTaskForUpdate(
    client: PostgresClientLike,
    serverInstanceId: string,
    adapterId: string,
    taskId: string
  ): Promise<Record<string, unknown>> {
    const result = await client.query(
      "SELECT *, (expires_at > clock_timestamp() AND lease_expires_at > clock_timestamp()) AS lease_current" +
      " FROM " + TABLE +
      " WHERE task_id = $1 AND server_instance_id = $2 AND adapter_id = $3 FOR UPDATE",
      [taskId, serverInstanceId, adapterId]
    );
    if (!result.rows[0]) {
      throw new SampAiError("Adapter task was not found.", "TASK_NOT_FOUND");
    }
    return result.rows[0];
  }

  private assertValidLease(task: Record<string, unknown>, expectedTokenHash: string): void {
    const expected = Buffer.from(expectedTokenHash, "hex");
    const stored = typeof task.lease_token_hash === "string"
      ? Buffer.from(task.lease_token_hash, "hex")
      : Buffer.alloc(0);

    if (
      task.state !== "leased" ||
      task.lease_current !== true ||
      stored.length !== expected.length ||
      !timingSafeEqual(stored, expected)
    ) {
      throw new SampAiError(
        "Task lease is missing, expired, or does not belong to this adapter.",
        "TASK_LEASE_INVALID"
      );
    }
  }

  private async reconcileExpiredTasks(client: PostgresClientLike): Promise<void> {
    // Absolute task TTL takes precedence over lease expiry.
    await client.query(
      "UPDATE " + TABLE +
      " SET state = 'expired', lease_token_hash = NULL, lease_expires_at = NULL" +
      " WHERE state IN ('queued', 'leased') AND expires_at <= clock_timestamp()"
    );

    // Lost non-idempotent outcomes are terminal; only idempotent tasks may be requeued.
    await client.query(
      "UPDATE " + TABLE +
      " SET state = CASE WHEN is_idempotent AND attempts < max_attempts THEN 'queued' ELSE 'failed' END," +
      " result_data = CASE" +
      " WHEN NOT is_idempotent THEN " +
      "'{\"status\":\"failed\",\"error\":{\"code\":\"TASK_OUTCOME_UNKNOWN\",\"message\":\"The adapter lease expired for a non-idempotent action. Inspect server state before retrying.\"}}'::jsonb" +
      " WHEN attempts >= max_attempts THEN " +
      "'{\"status\":\"failed\",\"error\":{\"code\":\"TASK_LEASE_EXHAUSTED\",\"message\":\"Adapter did not complete the task before the lease expired.\"}}'::jsonb" +
      " ELSE NULL END, lease_token_hash = NULL, lease_expires_at = NULL" +
      " WHERE state = 'leased' AND lease_expires_at <= clock_timestamp()" +
      " AND expires_at > clock_timestamp()"
    );
  }

  private async withTransaction<T>(operation: (client: PostgresClientLike) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let transactionStarted = false;
    try {
      await client.query("BEGIN");
      transactionStarted = true;
      const result = await operation(client);
      await client.query("COMMIT");
      transactionStarted = false;
      return result;
    } catch (error) {
      if (transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // Preserve the original database or operation error.
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
