import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  AdapterActionRegistry,
  AdapterRegistry,
  createDefaultSchemaValidator,
  JsonSchemaValidator,
  PostgresAdapterTaskQueue,
  ProtocolValidator,
  type PostgresClientLike,
  type PostgresPoolLike,
  type PostgresQueryResult
} from "../src/index.js";

const serverInstanceId = "postgres-queue-server";
const adapterId = "samp-ai-test-adapter";
const idempotencyKey = "postgres-queue-test-0001";
const taskId = "6c9e2f1a-7415-4b85-8f71-0b4e5a8c1001";
const payload = { object_id: 42 };

type QueryHandler = (sql: string, values: unknown[]) => PostgresQueryResult;

class FakePostgresPool implements PostgresPoolLike {
  readonly queries: Array<{ sql: string; values: unknown[] }> = [];
  releases = 0;

  constructor(private readonly handler: QueryHandler) {}

  async connect(): Promise<PostgresClientLike> {
    return {
      query: async (sql, values = []) => {
        this.queries.push({ sql, values });
        return this.handler(sql, values);
      },
      release: () => {
        this.releases += 1;
      }
    };
  }
}

function result(rows: Record<string, unknown>[] = [], rowCount = rows.length): PostgresQueryResult {
  return { rows, rowCount };
}

function createRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    task_id: taskId,
    server_instance_id: serverInstanceId,
    adapter_id: adapterId,
    action_id: "mapping.inspect",
    payload,
    payload_hash: hashJson(payload),
    required_capabilities: ["mapping.inspect"],
    idempotency_key: idempotencyKey,
    created_at: new Date("2026-12-19T10:00:00.000Z"),
    expires_at: new Date(Date.now() + 300_000),
    attempts: 0,
    max_attempts: 3,
    state: "queued",
    is_idempotent: true,
    lease_token_hash: null,
    lease_expires_at: null,
    result_data: null,
    ...overrides
  };
}

function hashJson(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function createRuntime(): {
  adapters: AdapterRegistry;
  actions: AdapterActionRegistry;
  schemas: JsonSchemaValidator;
} {
  const adapters = new AdapterRegistry(
    new ProtocolValidator(createDefaultSchemaValidator())
  );
  adapters.registerHello({
    protocol: "sampai/0.1",
    message_id: "postgres_queue_hello_001",
    type: "event",
    server_instance_id: serverInstanceId,
    timestamp: "2026-12-19T00:00:00Z",
    event: "adapter.hello",
    payload: {
      adapter: { name: adapterId, version: "0.1.0", runtime: "open.mp" },
      capabilities: ["mapping.inspect"],
      limits: { max_operations_per_batch: 10, max_objects_per_project: 500 }
    }
  }, { adapterId, serverInstanceId });

  const actions = new AdapterActionRegistry();
  actions.register({
    id: "mapping.inspect",
    description: "Read a test mapping object.",
    requiredCapabilities: ["mapping.inspect"],
    effect: "read",
    risk: "low",
    idempotent: true,
    compensation: "none",
    payloadSchema: {
      type: "object",
      additionalProperties: false,
      properties: { object_id: { type: "integer", minimum: 1 } },
      required: ["object_id"]
    },
    resultSchema: {
      type: "object",
      additionalProperties: false,
      properties: { found: { type: "boolean" } },
      required: ["found"]
    }
  });

  return { adapters, actions, schemas: new JsonSchemaValidator() };
}

function createQueue(
  pool: PostgresPoolLike,
  options: { maxQueuePerAdapter?: number } = {}
): PostgresAdapterTaskQueue {
  const runtime = createRuntime();
  return new PostgresAdapterTaskQueue(
    pool,
    runtime.adapters,
    runtime.actions,
    runtime.schemas,
    options
  );
}

function enqueueInput() {
  return {
    serverInstanceId,
    adapterId,
    actionId: "mapping.inspect",
    payload,
    idempotencyKey
  } as const;
}

test("PostgreSQL queue wraps enqueue in a transaction and persists a validated task", async () => {
  let insertedRow: Record<string, unknown> | undefined;
  const pool = new FakePostgresPool((sql, values) => {
    if (sql.includes("SELECT * FROM samp_ai_adapter_tasks")) return result([]);
    if (sql.includes("COUNT(*)::integer")) return result([{ active_count: 0 }]);
    if (sql.startsWith("INSERT INTO samp_ai_adapter_tasks")) {
      insertedRow = createRow({
        task_id: values[0],
        server_instance_id: values[1],
        adapter_id: values[2],
        action_id: values[3],
        payload: JSON.parse(String(values[4])) as unknown,
        payload_hash: values[5],
        required_capabilities: values[6],
        idempotency_key: values[7],
        expires_at: new Date(Date.now() + Number(values[8])),
        attempts: 0,
        max_attempts: values[9],
        is_idempotent: values[10]
      });
      return result([insertedRow]);
    }
    return result([]);
  });

  const task = await createQueue(pool).enqueue(enqueueInput());

  assert.equal(task.state, "queued");
  const expirySweepIndex = pool.queries.findIndex((query) =>
    query.sql.startsWith("UPDATE samp_ai_adapter_tasks")
  );
  const idempotencyReadIndex = pool.queries.findIndex((query) =>
    query.sql.includes("idempotency_key = $3")
  );
  assert.ok(expirySweepIndex >= 0 && expirySweepIndex < idempotencyReadIndex);
  assert.equal(task.actionId, "mapping.inspect");
  assert.equal(task.serverInstanceId, serverInstanceId);
  assert.equal(task.adapterId, adapterId);
  assert.deepEqual(task.payload, payload);
  assert.ok(pool.queries[0]?.sql.includes("BEGIN"));
  assert.ok(pool.queries.some((query) => query.sql.includes("pg_advisory_xact_lock")));
  assert.ok(pool.queries.some((query) => query.sql.includes("UNIQUE") || query.sql.includes("idempotency_key")));
  assert.ok(pool.queries.at(-1)?.sql.includes("COMMIT"));
  assert.equal(pool.releases, 1);
  assert.ok(insertedRow);
});

test("PostgreSQL queue returns an existing task for an identical idempotency key", async () => {
  const existing = createRow();
  const pool = new FakePostgresPool((sql) => {
    if (sql.includes("SELECT * FROM samp_ai_adapter_tasks")) return result([existing]);
    return result([]);
  });

  const task = await createQueue(pool).enqueue(enqueueInput());

  assert.equal(task.taskId, taskId);
  assert.equal(task.state, "queued");
  assert.equal(pool.queries.some((query) => query.sql.startsWith("INSERT")), false);
  assert.ok(pool.queries.some((query) => query.sql.includes("COMMIT")));
});

test("PostgreSQL queue rejects idempotency-key reuse for different payloads", async () => {
  const existing = createRow({ payload_hash: "f".repeat(64) });
  const pool = new FakePostgresPool((sql) => {
    if (sql.includes("SELECT * FROM samp_ai_adapter_tasks")) return result([existing]);
    return result([]);
  });

  await assert.rejects(
    () => createQueue(pool).enqueue(enqueueInput()),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "IDEMPOTENCY_CONFLICT"
  );
  assert.ok(pool.queries.some((query) => query.sql.includes("ROLLBACK")));
  assert.equal(pool.releases, 1);
});

test("PostgreSQL active queue cap is checked under the adapter advisory lock", async () => {
  const pool = new FakePostgresPool((sql) => {
    if (sql.includes("SELECT * FROM samp_ai_adapter_tasks")) return result([]);
    if (sql.includes("COUNT(*)::integer")) return result([{ active_count: 1 }]);
    return result([]);
  });

  await assert.rejects(
    () => createQueue(pool, { maxQueuePerAdapter: 1 }).enqueue(enqueueInput()),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "TASK_QUEUE_FULL"
  );
  const lockIndex = pool.queries.findIndex((query) => query.sql.includes("pg_advisory_xact_lock"));
  const countIndex = pool.queries.findIndex((query) => query.sql.includes("COUNT(*)::integer"));
  assert.ok(lockIndex >= 0 && lockIndex < countIndex);
  assert.ok(pool.queries.some((query) => query.sql.includes("ROLLBACK")));
});

test("PostgreSQL claim uses SKIP LOCKED and stores only a lease-token digest", async () => {
  let leaseHash = "";
  const pool = new FakePostgresPool((sql, values) => {
    if (sql.includes("WITH next_task AS")) {
      leaseHash = String(values[3]);
      return result([createRow({
        state: "leased",
        attempts: 1,
        lease_token_hash: leaseHash,
        lease_expires_at: new Date(Date.now() + 60_000)
      })]);
    }
    return result([]);
  });

  const lease = await createQueue(pool).claimNext(serverInstanceId, adapterId);

  assert.ok(lease);
  assert.equal(lease.state, "leased");
  assert.match(lease.leaseToken, /^[A-Za-z0-9_-]{40,}$/);
  assert.equal(leaseHash, hash(lease.leaseToken));
  assert.equal(
    pool.queries.some((query) => query.values.includes(lease.leaseToken)),
    false
  );
  const claimSql = pool.queries.find((query) => query.sql.includes("WITH next_task AS"))?.sql ?? "";
  assert.match(claimSql, /FOR UPDATE SKIP LOCKED/);
  assert.ok(pool.queries.some((query) => query.sql.includes("COMMIT")));
});

function hash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

test("PostgreSQL queue rolls back and releases the connection when a query fails", async () => {
  const pool = new FakePostgresPool((sql) => {
    if (sql.startsWith("INSERT INTO samp_ai_adapter_tasks")) {
      throw new Error("database unavailable");
    }
    if (sql.includes("COUNT(*)::integer")) return result([{ active_count: 0 }]);
    return result([]);
  });

  await assert.rejects(
    () => createQueue(pool).enqueue(enqueueInput()),
    /database unavailable/
  );
  assert.ok(pool.queries.some((query) => query.sql.includes("ROLLBACK")));
  assert.equal(pool.releases, 1);
});


test("PostgreSQL queue renews a lease only when the token digest matches", async () => {
  const token = "lease-token-for-postgres-test-0123456789";
  const row = createRow({
    state: "leased",
    attempts: 1,
    lease_token_hash: hash(token),
    lease_expires_at: new Date(Date.now() + 60_000),
    lease_current: true
  });
  const pool = new FakePostgresPool((sql) => {
    if (sql.includes("SELECT *, (expires_at")) return result([row]);
    if (sql.includes("SET lease_expires_at = LEAST")) {
      return result([{
        ...row,
        lease_expires_at: new Date(Date.now() + 90_000)
      }]);
    }
    return result([]);
  });

  const renewed = await createQueue(pool).renewLease(
    serverInstanceId,
    adapterId,
    taskId,
    token
  );

  assert.equal(renewed.state, "leased");
  assert.equal(renewed.leaseToken, token);
  assert.ok(Date.parse(renewed.leaseExpiresAt) > Date.now());
});

test("PostgreSQL queue rejects a wrong lease token and rolls back", async () => {
  const token = "lease-token-for-postgres-test-0123456789";
  const row = createRow({
    state: "leased",
    attempts: 1,
    lease_token_hash: hash(token),
    lease_expires_at: new Date(Date.now() + 60_000),
    lease_current: true
  });
  const pool = new FakePostgresPool((sql) => {
    if (sql.includes("SELECT *, (expires_at")) return result([row]);
    return result([]);
  });

  await assert.rejects(
    () => createQueue(pool).renewLease(
      serverInstanceId,
      adapterId,
      taskId,
      "wrong-lease-token-for-postgres-test-012345"
    ),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "TASK_LEASE_INVALID"
  );
  assert.ok(pool.queries.some((query) => query.sql.includes("ROLLBACK")));
});

test("PostgreSQL queue validates and commits a successful task result", async () => {
  const token = "lease-token-for-postgres-test-0123456789";
  const row = createRow({
    state: "leased",
    attempts: 1,
    lease_token_hash: hash(token),
    lease_expires_at: new Date(Date.now() + 60_000),
    lease_current: true
  });
  const pool = new FakePostgresPool((sql) => {
    if (sql.includes("SELECT *, (expires_at")) return result([row]);
    if (sql.includes("SET state = $5, result_data")) {
      return result([{
        ...row,
        state: "succeeded",
        result_data: { status: "succeeded", output: { found: true } },
        lease_token_hash: null,
        lease_expires_at: null
      }]);
    }
    return result([]);
  });

  const completed = await createQueue(pool).complete(
    serverInstanceId,
    adapterId,
    taskId,
    token,
    { status: "succeeded", output: { found: true } }
  );

  assert.equal(completed.state, "succeeded");
  assert.deepEqual(completed.result?.output, { found: true });
  assert.ok(pool.queries.some((query) => query.sql.includes("COMMIT")));
});
