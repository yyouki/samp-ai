import { createHash, randomBytes, randomUUID } from "node:crypto";
import { SampAiError } from "../core/errors.js";
import { AdapterActionRegistry } from "./adapter-action-registry.js";
import { AdapterRegistry } from "./adapter-registry.js";
import { JsonSchemaValidator } from "../validation/json-schema-validator.js";
import type { AdapterActionDefinition } from "./adapter-action-registry.js";
import type { AdapterTaskQueuePersistence } from "./adapter-task-queue-persistence.js";

export type AdapterTaskState =
  | "queued"
  | "leased"
  | "succeeded"
  | "partially_succeeded"
  | "failed"
  | "expired";

export interface AdapterTaskResult {
  readonly status: "succeeded" | "partially_succeeded" | "failed";
  readonly output?: unknown;
  readonly error?: {
    readonly code: string;
    readonly message: string;
  };
}

export interface EnqueueAdapterTaskInput {
  readonly serverInstanceId: string;
  readonly adapterId: string;
  readonly actionId: string;
  readonly payload: unknown;
  readonly idempotencyKey: string;
  readonly ttlMs?: number;
  readonly maxAttempts?: number;
}

export interface AdapterTaskSnapshot {
  readonly taskId: string;
  readonly serverInstanceId: string;
  readonly adapterId: string;
  readonly actionId: string;
  readonly payload: unknown;
  readonly requiredCapabilities: readonly string[];
  readonly idempotencyKey: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly state: AdapterTaskState;
  readonly result?: AdapterTaskResult;
}

export interface LeasedAdapterTask extends AdapterTaskSnapshot {
  readonly leaseToken: string;
  readonly leaseExpiresAt: string;
}

export interface AdapterTaskQueuePersistedTask {
  readonly taskId: string;
  readonly serverInstanceId: string;
  readonly adapterId: string;
  readonly actionId: string;
  readonly payload: unknown;
  readonly idempotencyKey: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly state: AdapterTaskState;
  readonly result?: AdapterTaskResult;
}

export interface AdapterTaskQueuePersistedSnapshot {
  readonly version: 1;
  readonly tasks: readonly AdapterTaskQueuePersistedTask[];
}

export interface AdapterTaskQueueOptions {
  readonly leaseMs?: number;
  readonly defaultTtlMs?: number;
  readonly maxQueuePerAdapter?: number;
  readonly defaultMaxAttempts?: number;
  /** Optional single-process durable storage. Omit it for an in-memory queue. */
  readonly persistence?: AdapterTaskQueuePersistence;
}

interface TaskRecord {
  readonly taskId: string;
  readonly serverInstanceId: string;
  readonly adapterId: string;
  readonly actionId: string;
  readonly payload: unknown;
  readonly payloadHash: string;
  readonly requiredCapabilities: readonly string[];
  readonly idempotencyKey: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly maxAttempts: number;
  attempts: number;
  state: AdapterTaskState;
  leaseToken?: string;
  leaseExpiresAt?: string;
  result?: AdapterTaskResult;
}


function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || value.length < 1 || value.length > maxLength) {
    throw new SampAiError(
      "Persisted task field " + field + " is invalid.",
      "TASK_PERSISTENCE_FORMAT_INVALID"
    );
  }
  return value;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" ||
      typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return "[" + value.map((entry) => canonicalJson(entry)).join(",") + "]";
  }

  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return "{" + keys.map((key) =>
      JSON.stringify(key) + ":" + canonicalJson(record[key])
    ).join(",") + "}";
  }

  throw new SampAiError(
    "Task payload must contain only JSON-compatible values.",
    "TASK_PAYLOAD_INVALID"
  );
}

export class AdapterTaskQueue {
  private readonly tasks = new Map<string, TaskRecord>();
  private readonly idempotency = new Map<string, string>();
  private readonly leaseMs: number;
  private readonly defaultTtlMs: number;
  private readonly maxQueuePerAdapter: number;
  private readonly defaultMaxAttempts: number;
  private readonly persistence: AdapterTaskQueuePersistence | undefined;

  constructor(
    private readonly adapters: AdapterRegistry,
    private readonly actions: AdapterActionRegistry,
    private readonly schemas: JsonSchemaValidator,
    options: AdapterTaskQueueOptions = {}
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
    if (!Number.isInteger(this.defaultMaxAttempts) || this.defaultMaxAttempts < 1 ||
        this.defaultMaxAttempts > 10) {
      throw new Error("Task attempts must be between 1 and 10.");
    }

    this.persistence = options.persistence;
    if (this.persistence) {
      this.restorePersistedState(this.persistence.load());
    }
  }

  enqueue(input: EnqueueAdapterTaskInput): AdapterTaskSnapshot {
    this.refreshExpired();

    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(input.idempotencyKey)) {
      throw new SampAiError(
        "Idempotency key must be 8-128 safe characters.",
        "IDEMPOTENCY_KEY_INVALID"
      );
    }

    const action = this.actions.get(input.actionId);
    const adapter = this.adapters.getAdapter(
      input.serverInstanceId,
      input.adapterId
    );

    const missingCapabilities = action.requiredCapabilities.filter(
      (capability) => !adapter.capabilities.includes(capability)
    );

    if (missingCapabilities.length > 0) {
      throw new SampAiError(
        "Target adapter does not provide: " + missingCapabilities.join(", "),
        "CAPABILITY_UNAVAILABLE"
      );
    }

    this.schemas.assert(
      action.payloadSchema,
      input.payload,
      "payload for adapter action " + action.id
    );

    const payload = structuredClone(input.payload);
    const payloadHash = createHash("sha256")
      .update(canonicalJson(payload), "utf8")
      .digest("hex");
    const idempotencyKey = this.getIdempotencyKey(
      input.serverInstanceId,
      input.adapterId,
      input.idempotencyKey
    );
    const priorTaskId = this.idempotency.get(idempotencyKey);

    if (priorTaskId) {
      const prior = this.tasks.get(priorTaskId);
      if (prior && prior.payloadHash === payloadHash && prior.actionId === action.id) {
        return this.snapshot(prior);
      }

      throw new SampAiError(
        "Idempotency key was already used for a different task payload or action.",
        "IDEMPOTENCY_CONFLICT"
      );
    }

    const activeQueueCount = [...this.tasks.values()].filter(
      (task) =>
        task.serverInstanceId === input.serverInstanceId &&
        task.adapterId === input.adapterId &&
        (task.state === "queued" || task.state === "leased")
    ).length;

    if (activeQueueCount >= this.maxQueuePerAdapter) {
      throw new SampAiError(
        "Adapter task queue is full.",
        "TASK_QUEUE_FULL"
      );
    }

    const ttlMs = input.ttlMs ?? this.defaultTtlMs;
    const maxAttempts = input.maxAttempts ?? this.defaultMaxAttempts;

    if (!Number.isInteger(ttlMs) || ttlMs < 1000 || ttlMs > 60 * 60_000) {
      throw new SampAiError(
        "Task TTL must be between 1000ms and 3600000ms.",
        "TASK_TTL_INVALID"
      );
    }

    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
      throw new SampAiError(
        "Task maxAttempts must be between 1 and 10.",
        "TASK_ATTEMPTS_INVALID"
      );
    }

    const now = Date.now();
    const task: TaskRecord = {
      taskId: randomUUID(),
      serverInstanceId: input.serverInstanceId,
      adapterId: input.adapterId,
      actionId: action.id,
      payload,
      payloadHash,
      requiredCapabilities: Object.freeze([...action.requiredCapabilities]),
      idempotencyKey: input.idempotencyKey,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
      maxAttempts,
      attempts: 0,
      state: "queued"
    };

    return this.commitMutation(() => {
      this.tasks.set(task.taskId, task);
      this.idempotency.set(idempotencyKey, task.taskId);
      return this.snapshot(task);
    });
  }

  claimNext(
    serverInstanceId: string,
    adapterId: string
  ): LeasedAdapterTask | undefined {
    this.refreshExpired();
    const adapter = this.adapters.getAdapter(serverInstanceId, adapterId);

    const task = [...this.tasks.values()]
      .filter((item) =>
        item.serverInstanceId === serverInstanceId &&
        item.adapterId === adapterId &&
        item.state === "queued" &&
        item.requiredCapabilities.every((capability) =>
          adapter.capabilities.includes(capability)
        )
      )
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))[0];

    if (!task) return undefined;

    const now = Date.now();
    const leaseUntil = Math.min(now + this.leaseMs, Date.parse(task.expiresAt));
    if (leaseUntil <= now) {
      throw new SampAiError("Task has expired.", "TASK_EXPIRED");
    }

    return this.commitMutation(() => {
      task.state = "leased";
      task.attempts += 1;
      task.leaseToken = randomBytes(32).toString("base64url");
      task.leaseExpiresAt = new Date(leaseUntil).toISOString();

      return Object.freeze({
        ...this.snapshot(task),
        leaseToken: task.leaseToken,
        leaseExpiresAt: task.leaseExpiresAt
      });
    });
  }

  renewLease(
    serverInstanceId: string,
    adapterId: string,
    taskId: string,
    leaseToken: string
  ): LeasedAdapterTask {
    this.refreshExpired();
    const task = this.getOwnedTask(serverInstanceId, adapterId, taskId);
    this.assertValidLease(task, leaseToken);

    const leaseUntil = Math.min(
      Date.now() + this.leaseMs,
      Date.parse(task.expiresAt)
    );
    if (leaseUntil <= Date.now()) {
      throw new SampAiError("Task has expired.", "TASK_EXPIRED");
    }
    return this.commitMutation(() => {
      task.leaseExpiresAt = new Date(leaseUntil).toISOString();

      return Object.freeze({
        ...this.snapshot(task),
        leaseToken: task.leaseToken!,
        leaseExpiresAt: task.leaseExpiresAt
      });
    });
  }

  complete(
    serverInstanceId: string,
    adapterId: string,
    taskId: string,
    leaseToken: string,
    result: AdapterTaskResult
  ): AdapterTaskSnapshot {
    this.refreshExpired();
    const task = this.getOwnedTask(serverInstanceId, adapterId, taskId);
    this.assertValidLease(task, leaseToken);

    const action: AdapterActionDefinition = this.actions.get(task.actionId);

    if (result.status === "failed") {
      if (!result.error?.code || !result.error.message) {
        throw new SampAiError(
          "Failed task results must include an error code and message.",
          "TASK_RESULT_INVALID"
        );
      }
    } else {
      this.schemas.assert(
        action.resultSchema,
        result.output,
        "result for adapter action " + action.id
      );
    }

    return this.commitMutation(() => {
      task.state = result.status;
      task.result = Object.freeze(structuredClone(result));
      delete task.leaseToken;
      delete task.leaseExpiresAt;
      return this.snapshot(task);
    });
  }

  getTask(taskId: string, serverInstanceId: string): AdapterTaskSnapshot {
    this.refreshExpired();
    const task = this.tasks.get(taskId);

    if (!task || task.serverInstanceId !== serverInstanceId) {
      throw new SampAiError("Adapter task was not found.", "TASK_NOT_FOUND");
    }

    return this.snapshot(task);
  }

  pruneCompleted(retentionMs = 60 * 60_000): number {
    if (!Number.isInteger(retentionMs) || retentionMs < 0) {
      throw new Error("Task retention must be a non-negative integer.");
    }

    const cutoff = Date.now() - retentionMs;
    const taskIds = [...this.tasks.values()]
      .filter((task) => {
        const finalState = task.state === "succeeded" ||
          task.state === "partially_succeeded" ||
          task.state === "failed" ||
          task.state === "expired";
        return finalState && Date.parse(task.createdAt) < cutoff;
      })
      .map((task) => task.taskId);

    if (taskIds.length === 0) return 0;

    return this.commitMutation(() => {
      for (const taskId of taskIds) {
        const task = this.tasks.get(taskId);
        if (!task) continue;
        this.tasks.delete(taskId);
        this.idempotency.delete(
          this.getIdempotencyKey(
            task.serverInstanceId,
            task.adapterId,
            task.idempotencyKey
          )
        );
      }
      return taskIds.length;
    });
  }

  private getOwnedTask(
    serverInstanceId: string,
    adapterId: string,
    taskId: string
  ): TaskRecord {
    const task = this.tasks.get(taskId);

    if (!task ||
        task.serverInstanceId !== serverInstanceId ||
        task.adapterId !== adapterId) {
      throw new SampAiError("Adapter task was not found.", "TASK_NOT_FOUND");
    }

    return task;
  }

  private assertValidLease(task: TaskRecord, leaseToken: string): void {
    if (
      Date.parse(task.expiresAt) <= Date.now() ||
      task.state !== "leased" ||
      !task.leaseToken ||
      !task.leaseExpiresAt ||
      task.leaseToken !== leaseToken ||
      Date.parse(task.leaseExpiresAt) <= Date.now()
    ) {
      throw new SampAiError(
        "Task lease is missing, expired, or does not belong to this adapter.",
        "TASK_LEASE_INVALID"
      );
    }
  }

  private refreshExpired(): void {
    const now = Date.now();
    const previous = this.persistence ? this.captureRuntimeState() : undefined;
    let changed = false;

    try {
      for (const task of this.tasks.values()) {
        const terminal =
          task.state === "succeeded" ||
          task.state === "partially_succeeded" ||
          task.state === "failed" ||
          task.state === "expired";

        if (terminal) continue;

        // Absolute task TTL applies even while an adapter holds a lease.
        if (Date.parse(task.expiresAt) <= now) {
          task.state = "expired";
          delete task.leaseToken;
          delete task.leaseExpiresAt;
          changed = true;
          continue;
        }

        if (
          task.state === "leased" &&
          task.leaseExpiresAt &&
          Date.parse(task.leaseExpiresAt) <= now
        ) {
          delete task.leaseToken;
          delete task.leaseExpiresAt;

          const action = this.actions.get(task.actionId);

          if (!action.idempotent) {
            // A non-idempotent action may have completed before the adapter lost its result.
            // Never dispatch it again automatically.
            task.state = "failed";
            task.result = {
              status: "failed",
              error: {
                code: "TASK_OUTCOME_UNKNOWN",
                message: "The adapter lease expired for a non-idempotent action. Inspect server state before retrying."
              }
            };
          } else if (task.attempts >= task.maxAttempts) {
            task.state = "failed";
            task.result = {
              status: "failed",
              error: {
                code: "TASK_LEASE_EXHAUSTED",
                message: "Adapter did not complete the task before the lease expired."
              }
            };
          } else {
            task.state = "queued";
          }
          changed = true;
        }
      }

      if (changed) this.persistSnapshot();
    } catch (error) {
      if (previous) this.restoreRuntimeState(previous);
      throw error;
    }
  }

  private snapshot(task: TaskRecord): AdapterTaskSnapshot {
    return Object.freeze({
      taskId: task.taskId,
      serverInstanceId: task.serverInstanceId,
      adapterId: task.adapterId,
      actionId: task.actionId,
      payload: structuredClone(task.payload),
      requiredCapabilities: Object.freeze([...task.requiredCapabilities]),
      idempotencyKey: task.idempotencyKey,
      createdAt: task.createdAt,
      expiresAt: task.expiresAt,
      attempts: task.attempts,
      maxAttempts: task.maxAttempts,
      state: task.state,
      ...(task.result ? { result: structuredClone(task.result) } : {})
    });
  }

  private commitMutation<T>(mutation: () => T): T {
    if (!this.persistence) return mutation();

    const previous = this.captureRuntimeState();
    try {
      const result = mutation();
      this.persistSnapshot();
      return result;
    } catch (error) {
      this.restoreRuntimeState(previous);
      throw error;
    }
  }

  private captureRuntimeState(): {
    readonly tasks: readonly (readonly [string, TaskRecord])[];
    readonly idempotency: ReadonlyMap<string, string>;
  } {
    return {
      tasks: structuredClone([...this.tasks.entries()]),
      idempotency: new Map(this.idempotency)
    };
  }

  private restoreRuntimeState(state: {
    readonly tasks: readonly (readonly [string, TaskRecord])[];
    readonly idempotency: ReadonlyMap<string, string>;
  }): void {
    this.tasks.clear();
    for (const [taskId, task] of state.tasks) this.tasks.set(taskId, task);
    this.idempotency.clear();
    for (const [key, taskId] of state.idempotency) this.idempotency.set(key, taskId);
  }

  private persistSnapshot(): void {
    if (!this.persistence) return;
    if (this.tasks.size > 100_000) {
      throw new SampAiError(
        "Task queue exceeds the 100000 task persistence safety limit.",
        "TASK_PERSISTENCE_LIMIT_EXCEEDED"
      );
    }

    const snapshot: AdapterTaskQueuePersistedSnapshot = {
      version: 1,
      tasks: [...this.tasks.values()].map((task) => ({
        taskId: task.taskId,
        serverInstanceId: task.serverInstanceId,
        adapterId: task.adapterId,
        actionId: task.actionId,
        payload: structuredClone(task.payload),
        idempotencyKey: task.idempotencyKey,
        createdAt: task.createdAt,
        expiresAt: task.expiresAt,
        attempts: task.attempts,
        maxAttempts: task.maxAttempts,
        state: task.state,
        ...(task.result ? { result: structuredClone(task.result) } : {})
      }))
    };
    this.persistence.save(snapshot);
  }

  private restorePersistedState(value: unknown): void {
    if (value === undefined) return;
    if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.tasks)) {
      throw new SampAiError(
        "Task persistence snapshot has an unsupported format.",
        "TASK_PERSISTENCE_FORMAT_INVALID"
      );
    }
    if (value.tasks.length > 100_000) {
      throw new SampAiError(
        "Task persistence snapshot exceeds the 100000 task safety limit.",
        "TASK_PERSISTENCE_LIMIT_EXCEEDED"
      );
    }

    const now = Date.now();
    let recovered = false;

    for (const stored of value.tasks) {
      if (!isRecord(stored)) {
        throw new SampAiError("Persisted task record must be an object.", "TASK_PERSISTENCE_FORMAT_INVALID");
      }

      const taskId = readString(stored.taskId, "taskId", 36);
      const serverInstanceId = readString(stored.serverInstanceId, "serverInstanceId", 128);
      const adapterId = readString(stored.adapterId, "adapterId", 128);
      const actionId = readString(stored.actionId, "actionId", 128);
      const idempotencyKey = readString(stored.idempotencyKey, "idempotencyKey", 128);
      const createdAt = readString(stored.createdAt, "createdAt", 40);
      const expiresAt = readString(stored.expiresAt, "expiresAt", 40);

      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(taskId)) {
        throw new SampAiError("Persisted task ID is invalid.", "TASK_PERSISTENCE_FORMAT_INVALID");
      }
      if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
        throw new SampAiError("Persisted idempotency key is invalid.", "TASK_PERSISTENCE_FORMAT_INVALID");
      }
      if (!Number.isFinite(Date.parse(createdAt)) ||
          !Number.isFinite(Date.parse(expiresAt)) ||
          Date.parse(expiresAt) <= Date.parse(createdAt)) {
        throw new SampAiError("Persisted task timestamps are invalid.", "TASK_PERSISTENCE_FORMAT_INVALID");
      }
      if (typeof stored.attempts !== "number" || !Number.isInteger(stored.attempts) ||
          stored.attempts < 0 || stored.attempts > 10 ||
          typeof stored.maxAttempts !== "number" || !Number.isInteger(stored.maxAttempts) ||
          stored.maxAttempts < 1 || stored.maxAttempts > 10 ||
          stored.attempts > stored.maxAttempts) {
        throw new SampAiError("Persisted task attempt counters are invalid.", "TASK_PERSISTENCE_FORMAT_INVALID");
      }

      const allowedStates: readonly string[] = [
        "queued", "leased", "succeeded", "partially_succeeded", "failed", "expired"
      ];
      if (typeof stored.state !== "string" || !allowedStates.includes(stored.state)) {
        throw new SampAiError("Persisted task state is invalid.", "TASK_PERSISTENCE_FORMAT_INVALID");
      }

      const action = this.actions.get(actionId);
      this.schemas.assert(action.payloadSchema, stored.payload, "persisted payload for " + actionId);
      const payload = structuredClone(stored.payload);
      const payloadHash = createHash("sha256")
        .update(canonicalJson(payload), "utf8")
        .digest("hex");

      let result: AdapterTaskResult | undefined;
      if (stored.result !== undefined) {
        if (!isRecord(stored.result) ||
            (stored.result.status !== "succeeded" &&
             stored.result.status !== "partially_succeeded" &&
             stored.result.status !== "failed")) {
          throw new SampAiError("Persisted task result is invalid.", "TASK_PERSISTENCE_FORMAT_INVALID");
        }

        if (stored.result.status === "failed") {
          if (!isRecord(stored.result.error) ||
              typeof stored.result.error.code !== "string" ||
              stored.result.error.code.length === 0 ||
              typeof stored.result.error.message !== "string" ||
              stored.result.error.message.length === 0) {
            throw new SampAiError("Persisted task failure details are invalid.", "TASK_PERSISTENCE_FORMAT_INVALID");
          }
          result = {
            status: "failed",
            error: {
              code: stored.result.error.code,
              message: stored.result.error.message
            }
          };
        } else {
          this.schemas.assert(
            action.resultSchema,
            stored.result.output,
            "persisted result for " + actionId
          );
          result = {
            status: stored.result.status,
            output: structuredClone(stored.result.output)
          };
        }
      }

      const state = stored.state as AdapterTaskState;
      if ((state === "succeeded" && result?.status !== "succeeded") ||
          (state === "partially_succeeded" && result?.status !== "partially_succeeded") ||
          (state === "failed" && result?.status !== "failed") ||
          ((state === "queued" || state === "leased" || state === "expired") && result !== undefined)) {
        throw new SampAiError("Persisted task state and result do not match.", "TASK_PERSISTENCE_FORMAT_INVALID");
      }

      const task: TaskRecord = {
        taskId,
        serverInstanceId,
        adapterId,
        actionId,
        payload,
        payloadHash,
        requiredCapabilities: Object.freeze([...action.requiredCapabilities]),
        idempotencyKey,
        createdAt,
        expiresAt,
        attempts: stored.attempts as number,
        maxAttempts: stored.maxAttempts as number,
        state,
        ...(result ? { result } : {})
      };

      // A lease cannot be resumed safely without its in-memory token.
      if (task.state === "leased") {
        if (!action.idempotent) {
          task.state = "failed";
          task.result = {
            status: "failed",
            error: {
              code: "TASK_OUTCOME_UNKNOWN",
              message: "The core restarted while this non-idempotent task was leased. Inspect server state before retrying."
            }
          };
        } else if (Date.parse(task.expiresAt) <= now) {
          task.state = "expired";
        } else if (task.attempts >= task.maxAttempts) {
          task.state = "failed";
          task.result = {
            status: "failed",
            error: {
              code: "TASK_LEASE_EXHAUSTED",
              message: "The core restarted after the task used its maximum lease attempts."
            }
          };
        } else {
          task.state = "queued";
        }
        recovered = true;
      } else if (task.state === "queued" && Date.parse(task.expiresAt) <= now) {
        task.state = "expired";
        recovered = true;
      }

      if (this.tasks.has(taskId)) {
        throw new SampAiError("Persisted task IDs must be unique.", "TASK_PERSISTENCE_FORMAT_INVALID");
      }

      const indexKey = this.getIdempotencyKey(serverInstanceId, adapterId, idempotencyKey);
      if (this.idempotency.has(indexKey)) {
        throw new SampAiError("Persisted idempotency keys must be unique per adapter.", "TASK_PERSISTENCE_FORMAT_INVALID");
      }

      this.tasks.set(taskId, task);
      this.idempotency.set(indexKey, taskId);
    }

    if (recovered) this.persistSnapshot();
  }

  private getIdempotencyKey(
    serverInstanceId: string,
    adapterId: string,
    idempotencyKey: string
  ): string {
    return JSON.stringify([serverInstanceId, adapterId, idempotencyKey]);
  }
}
