import { createHash } from "node:crypto";
import { SampAiError } from "../core/errors.js";
import { AdapterActionRegistry } from "./adapter-action-registry.js";
import type { PostgresPoolLike, PostgresClientLike } from "./postgres-adapter-task-queue.js";
import type { AdapterTaskResult, LeasedAdapterTask } from "./adapter-task-queue.js";
import type { AuthenticatedAdapterIdentity } from "./adapter-registry.js";
import { JsonSchemaValidator } from "../validation/json-schema-validator.js";

export type AdapterOperationDisposition =
  | "execute"
  | "in_progress"
  | "replay"
  | "outcome_unknown"
  | "bypass";

export interface AdapterOperationBeginResult {
  readonly disposition: AdapterOperationDisposition;
  readonly tracked: boolean;
  readonly result?: AdapterTaskResult;
}

export interface AdapterOperationCompleteResult {
  readonly disposition: "completed" | "replay" | "bypass";
  readonly tracked: boolean;
  readonly result: AdapterTaskResult;
}

export interface AdapterOperationLedgerPort {
  begin(identity: AuthenticatedAdapterIdentity, task: LeasedAdapterTask, workerSessionId: string): Promise<AdapterOperationBeginResult>;
  complete(identity: AuthenticatedAdapterIdentity, task: LeasedAdapterTask, workerSessionId: string, result: AdapterTaskResult): Promise<AdapterOperationCompleteResult>;
}

interface StoredOperation extends Record<string, unknown> {
  operation_id: string;
  server_instance_id: string;
  adapter_id: string;
  action_id: string;
  payload_hash: string;
  worker_session_id: string;
  status: "started" | "completed" | "outcome_unknown";
  result_data: unknown;
  result_hash: string | null;
}

const TABLE = "samp_ai_adapter_operations";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new SampAiError("Operation payload must contain only finite JSON numbers.", "OPERATION_PAYLOAD_INVALID");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((entry) => canonicalJson(entry)).join(",") + "]";
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new SampAiError("Operation payload must contain plain JSON objects.", "OPERATION_PAYLOAD_INVALID");
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return "{" + keys.map((key) =>
      JSON.stringify(key) + ":" + canonicalJson(record[key])
    ).join(",") + "}";
  }
  throw new SampAiError("Operation payload must contain only JSON-compatible values.", "OPERATION_PAYLOAD_INVALID");
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function assertWorkerSessionId(value: string): void {
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(value)) {
    throw new SampAiError("Worker session ID must contain 8-128 safe characters.", "OPERATION_WORKER_SESSION_INVALID");
  }
}

function assertTaskIdentity(identity: AuthenticatedAdapterIdentity, task: LeasedAdapterTask): void {
  if (
    task.serverInstanceId !== identity.serverInstanceId ||
    task.adapterId !== identity.adapterId ||
    task.state !== "leased" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(task.taskId)
  ) {
    throw new SampAiError("Task identity or lease does not match the authenticated adapter.", "OPERATION_IDENTITY_MISMATCH");
  }
}

function validateResult(
  result: AdapterTaskResult,
  actionId: string,
  actions: AdapterActionRegistry,
  schemas: JsonSchemaValidator
): void {
  if (
    !result ||
    (result.status !== "succeeded" && result.status !== "partially_succeeded" && result.status !== "failed")
  ) {
    throw new SampAiError("Operation result status is invalid.", "OPERATION_RESULT_INVALID");
  }
  const action = actions.get(actionId);
  if (result.status === "failed") {
    if (
      typeof result.error?.code !== "string" ||
      result.error.code.length === 0 ||
      typeof result.error.message !== "string" ||
      result.error.message.length === 0
    ) {
      throw new SampAiError("Failed operation results require an error code and message.", "OPERATION_RESULT_INVALID");
    }
    return;
  }
  schemas.assert(action.resultSchema, result.output, "result for adapter operation " + action.id);
}

function parseStoredResult(value: unknown): AdapterTaskResult {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      throw new SampAiError("Stored adapter operation result contains invalid JSON.", "OPERATION_STORAGE_ROW_INVALID");
    }
  }
  if (
    !isRecord(parsed) ||
    (parsed.status !== "succeeded" && parsed.status !== "partially_succeeded" && parsed.status !== "failed")
  ) {
    throw new SampAiError("Stored adapter operation result is malformed.", "OPERATION_STORAGE_ROW_INVALID");
  }
  if (parsed.status === "failed") {
    if (!isRecord(parsed.error) ||
        typeof parsed.error.code !== "string" ||
        typeof parsed.error.message !== "string") {
      throw new SampAiError("Stored adapter operation failure is malformed.", "OPERATION_STORAGE_ROW_INVALID");
    }
    return {
      status: "failed",
      error: { code: parsed.error.code, message: parsed.error.message }
    };
  }
  return { status: parsed.status, output: parsed.output };
}

/**
 * Durable at-most-once operation intent/result ledger.
 *
 * A started row is never automatically re-executed after the worker session
 * changes. The intent becomes outcome_unknown because the native side effect
 * may have happened before the worker stopped. This favors safety over
 * automatic recovery; it is not an exactly-once execution mechanism.
 */
export class PostgresAdapterOperationLedger implements AdapterOperationLedgerPort {
  constructor(
    private readonly pool: PostgresPoolLike,
    private readonly actions: AdapterActionRegistry,
    private readonly schemas: JsonSchemaValidator
  ) {}

  async begin(
    identity: AuthenticatedAdapterIdentity,
    task: LeasedAdapterTask,
    workerSessionId: string
  ): Promise<AdapterOperationBeginResult> {
    assertTaskIdentity(identity, task);
    assertWorkerSessionId(workerSessionId);
    const action = this.actions.get(task.actionId);
    this.schemas.assert(action.payloadSchema, task.payload, "payload for adapter operation " + action.id);

    // Reads and declared idempotent actions do not need the conservative mutation ledger.
    if (action.effect === "read" || action.idempotent) {
      return { disposition: "bypass", tracked: false };
    }

    const payloadHash = sha256(canonicalJson(task.payload));
    return this.withTransaction(async (client) => {
      const inserted = await client.query(
        "INSERT INTO " + TABLE + " (" +
          "operation_id, server_instance_id, adapter_id, action_id, payload_hash, worker_session_id, status" +
        ") VALUES ($1::uuid, $2, $3, $4, $5, $6, 'started') " +
        "ON CONFLICT (server_instance_id, adapter_id, operation_id) DO NOTHING RETURNING operation_id",
        [task.taskId, identity.serverInstanceId, identity.adapterId, task.actionId, payloadHash, workerSessionId]
      );

      if (inserted.rows[0]) {
        return { disposition: "execute", tracked: true };
      }

      const selected = await client.query(
        "SELECT * FROM " + TABLE +
        " WHERE server_instance_id = $1 AND adapter_id = $2 AND operation_id = $3::uuid FOR UPDATE",
        [identity.serverInstanceId, identity.adapterId, task.taskId]
      );
      const existing = selected.rows[0] as StoredOperation | undefined;
      if (!existing) {
        throw new SampAiError("Operation row disappeared during deduplication.", "OPERATION_STORAGE_ROW_INVALID");
      }

      if (existing.action_id !== task.actionId || existing.payload_hash !== payloadHash) {
        throw new SampAiError("Operation ID was already used for a different action or payload.", "OPERATION_ID_CONFLICT");
      }

      if (existing.status === "completed") {
        const result = parseStoredResult(existing.result_data);
        validateResult(result, task.actionId, this.actions, this.schemas);
        return { disposition: "replay", tracked: true, result };
      }
      if (existing.status === "outcome_unknown") {
        return { disposition: "outcome_unknown", tracked: true };
      }
      if (existing.status === "started" && existing.worker_session_id === workerSessionId) {
        // A repeated begin from the same process must not run the native call again.
        return { disposition: "in_progress", tracked: true };
      }
      if (existing.status === "started") {
        // A new worker session cannot know whether the previous process completed the native side effect.
        await client.query(
          "UPDATE " + TABLE +
          " SET status = 'outcome_unknown', outcome_unknown_at = clock_timestamp()" +
          " WHERE server_instance_id = $1 AND adapter_id = $2 AND operation_id = $3::uuid AND status = 'started'",
          [identity.serverInstanceId, identity.adapterId, task.taskId]
        );
        return { disposition: "outcome_unknown", tracked: true };
      }
      throw new SampAiError("Stored adapter operation has an unsupported state.", "OPERATION_STORAGE_ROW_INVALID");
    });
  }

  async complete(
    identity: AuthenticatedAdapterIdentity,
    task: LeasedAdapterTask,
    workerSessionId: string,
    result: AdapterTaskResult
  ): Promise<AdapterOperationCompleteResult> {
    assertTaskIdentity(identity, task);
    assertWorkerSessionId(workerSessionId);
    const action = this.actions.get(task.actionId);
    validateResult(result, task.actionId, this.actions, this.schemas);

    if (action.effect === "read" || action.idempotent) {
      return { disposition: "bypass", tracked: false, result };
    }

    const payloadHash = sha256(canonicalJson(task.payload));
    const resultHash = sha256(canonicalJson(result));
    return this.withTransaction(async (client) => {
      const selected = await client.query(
        "SELECT * FROM " + TABLE +
        " WHERE server_instance_id = $1 AND adapter_id = $2 AND operation_id = $3::uuid FOR UPDATE",
        [identity.serverInstanceId, identity.adapterId, task.taskId]
      );
      const existing = selected.rows[0] as StoredOperation | undefined;
      if (!existing) {
        throw new SampAiError("Operation intent must be persisted before its result.", "OPERATION_NOT_FOUND");
      }
      if (existing.action_id !== task.actionId || existing.payload_hash !== payloadHash) {
        throw new SampAiError("Operation ID was already used for a different action or payload.", "OPERATION_ID_CONFLICT");
      }
      if (existing.status === "outcome_unknown") {
        throw new SampAiError("Operation outcome is unknown; inspect game state before taking further action.", "OPERATION_OUTCOME_UNKNOWN");
      }
      if (existing.status === "completed") {
        if (existing.result_hash !== resultHash) {
          throw new SampAiError("A completed operation cannot be overwritten with a different result.", "OPERATION_RESULT_CONFLICT");
        }
        const storedResult = parseStoredResult(existing.result_data);
        validateResult(storedResult, task.actionId, this.actions, this.schemas);
        return { disposition: "replay", tracked: true, result: storedResult };
      }
      if (existing.status !== "started" || existing.worker_session_id !== workerSessionId) {
        throw new SampAiError("Operation was started by another worker session.", "OPERATION_WORKER_SESSION_MISMATCH");
      }

      const updated = await client.query(
        "UPDATE " + TABLE +
        " SET status = 'completed', result_data = $4::jsonb, result_hash = $5, completed_at = clock_timestamp()" +
        " WHERE server_instance_id = $1 AND adapter_id = $2 AND operation_id = $3::uuid" +
        " AND status = 'started' AND worker_session_id = $6 RETURNING operation_id",
        [identity.serverInstanceId, identity.adapterId, task.taskId, JSON.stringify(result), resultHash, workerSessionId]
      );
      if (!updated.rows[0]) {
        throw new SampAiError("Operation result could not be committed.", "OPERATION_COMMIT_CONFLICT");
      }
      return { disposition: "completed", tracked: true, result };
    });
  }

  private async withTransaction<T>(
    operation: (client: PostgresClientLike) => Promise<T>
  ): Promise<T> {
    const client = await this.pool.connect();
    let transactionStarted = false;
    try {
      await client.query("BEGIN");
      transactionStarted = true;
      const value = await operation(client);
      await client.query("COMMIT");
      transactionStarted = false;
      return value;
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
