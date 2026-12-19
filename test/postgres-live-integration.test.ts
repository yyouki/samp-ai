import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "pg";
import { test } from "node:test";
import {
  AdapterActionRegistry,
  AdapterRegistry,
  AdapterTaskQueue,
  HttpAdapterGateway,
  InMemoryBearerAdapterAuthenticator,
  JsonSchemaValidator,
  PostgresAdapterOperationLedger,
  PostgresAdapterTaskQueue,
  ProtocolValidator,
  createDefaultSchemaValidator,
  type AdapterTaskResult
} from "../src/index.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const identity = {
  adapterId: "samp-ai-live-integration",
  serverInstanceId: "samp-ai-live-postgres"
};

const payloadSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    object_key: { type: "string", minLength: 1, maxLength: 80 }
  },
  required: ["object_key"]
};

const resultSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    runtime_object_id: { type: "integer", minimum: 0 }
  },
  required: ["runtime_object_id"]
};

interface IntegrationContext {
  readonly pool: Pool;
  readonly adapters: AdapterRegistry;
  readonly actions: AdapterActionRegistry;
  readonly schemas: JsonSchemaValidator;
  readonly tasks: PostgresAdapterTaskQueue;
  readonly operations: PostgresAdapterOperationLedger;
  readonly dispose: () => Promise<void>;
}

async function createIntegrationContext(
  maxQueuePerAdapter = 100
): Promise<IntegrationContext> {
  if (!databaseUrl) {
    throw new Error("TEST_DATABASE_URL is required for live PostgreSQL integration tests.");
  }

  const adminPool = new Pool({ connectionString: databaseUrl, max: 2 });
  const schemaName = "samp_ai_it_" + randomUUID().replaceAll("-", "");
  let pool: Pool | undefined;

  try {
    await adminPool.query("CREATE SCHEMA " + schemaName);

    // Every pooled connection uses a dedicated throwaway schema for isolation.
    pool = new Pool({
      connectionString: databaseUrl,
      max: 8,
      options: "-c search_path=" + schemaName
    });

    const schemaResult = await pool.query("SELECT current_schema() AS schema_name");
    assert.equal(schemaResult.rows[0]?.schema_name, schemaName);

    // Apply the same checked-in migrations used by deployments.
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0001_adapter_task_queue.sql"), "utf8")
    );
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0002_adapter_operation_ledger.sql"), "utf8")
    );

    const adapters = new AdapterRegistry(
      new ProtocolValidator(createDefaultSchemaValidator())
    );
    adapters.registerHello({
      protocol: "sampai/0.1",
      message_id: "live_pg_hello_" + randomUUID(),
      type: "event",
      server_instance_id: identity.serverInstanceId,
      timestamp: new Date().toISOString(),
      event: "adapter.hello",
      payload: {
        adapter: {
          name: identity.adapterId,
          version: "0.1.0",
          runtime: "open.mp"
        },
        capabilities: ["test.run"],
        limits: {
          max_operations_per_batch: 20,
          max_objects_per_project: 1000
        }
      }
    }, identity);

    const actions = new AdapterActionRegistry();
    actions.register({
      id: "test.mutate",
      description: "Integration test non-idempotent mapping mutation.",
      requiredCapabilities: ["test.run"],
      effect: "mutate",
      risk: "medium",
      idempotent: false,
      compensation: "manual",
      payloadSchema,
      resultSchema
    });
    actions.register({
      id: "test.safe_mutate",
      description: "Integration test idempotent mutation.",
      requiredCapabilities: ["test.run"],
      effect: "mutate",
      risk: "low",
      idempotent: true,
      compensation: "none",
      payloadSchema,
      resultSchema
    });

    const schemas = new JsonSchemaValidator();
    const tasks = new PostgresAdapterTaskQueue(
      pool,
      adapters,
      actions,
      schemas,
      { leaseMs: 5000, maxQueuePerAdapter }
    );
    const operations = new PostgresAdapterOperationLedger(pool, actions, schemas);

    return {
      pool,
      adapters,
      actions,
      schemas,
      tasks,
      operations,
      dispose: async () => {
        await pool?.end();
        await adminPool.query("DROP SCHEMA IF EXISTS " + schemaName + " CASCADE");
        await adminPool.end();
      }
    };
  } catch (error) {
    await pool?.end().catch(() => undefined);
    await adminPool.query("DROP SCHEMA IF EXISTS " + schemaName + " CASCADE").catch(() => undefined);
    await adminPool.end().catch(() => undefined);
    throw error;
  }
}

function enqueueInput(
  actionId: "test.mutate" | "test.safe_mutate",
  idempotencyKey: string,
  objectKey = "object-001"
) {
  return {
    serverInstanceId: identity.serverInstanceId,
    adapterId: identity.adapterId,
    actionId,
    payload: { object_key: objectKey },
    idempotencyKey
  } as const;
}

function hasErrorCode(expectedCode: string) {
  return (error: unknown): boolean =>
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === expectedCode;
}

test("live PostgreSQL migrations create the task and worker-operation tables", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const result = await context.pool.query(
      "SELECT table_name FROM information_schema.tables " +
      "WHERE table_schema = current_schema() AND table_name = ANY($1::text[])",
      [["samp_ai_adapter_tasks", "samp_ai_adapter_operations"]]
    );
    assert.deepEqual(
      result.rows.map((row) => row.table_name).sort(),
      ["samp_ai_adapter_operations", "samp_ai_adapter_tasks"]
    );
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL enqueue persists the task and enforces idempotency", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const created = await context.tasks.enqueue(
      enqueueInput("test.mutate", "live-idempotency-0001")
    );
    const replay = await context.tasks.enqueue(
      enqueueInput("test.mutate", "live-idempotency-0001")
    );

    assert.equal(created.taskId, replay.taskId);
    assert.equal(replay.state, "queued");

    await assert.rejects(
      () => context.tasks.enqueue(
        enqueueInput("test.mutate", "live-idempotency-0001", "different-payload")
      ),
      hasErrorCode("IDEMPOTENCY_CONFLICT")
    );

    const persisted = await context.pool.query(
      "SELECT payload_hash, state FROM samp_ai_adapter_tasks WHERE task_id = $1::uuid",
      [created.taskId]
    );
    assert.equal(persisted.rows[0]?.state, "queued");
    assert.match(String(persisted.rows[0]?.payload_hash), /^[0-9a-f]{64}$/);
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL advisory locking enforces per-adapter queue capacity", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext(1);
  try {
    const outcomes = await Promise.allSettled([
      context.tasks.enqueue(enqueueInput("test.mutate", "live-capacity-0001", "first")),
      context.tasks.enqueue(enqueueInput("test.mutate", "live-capacity-0002", "second"))
    ]);

    const succeeded = outcomes.filter((item) => item.status === "fulfilled");
    const rejected = outcomes.filter((item) => item.status === "rejected");
    assert.equal(succeeded.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(
      (rejected[0] as PromiseRejectedResult).reason?.code,
      "TASK_QUEUE_FULL"
    );

    const count = await context.pool.query(
      "SELECT COUNT(*)::integer AS active_count FROM samp_ai_adapter_tasks " +
      "WHERE server_instance_id = $1 AND adapter_id = $2 AND state IN ('queued', 'leased')",
      [identity.serverInstanceId, identity.adapterId]
    );
    assert.equal(count.rows[0]?.active_count, 1);
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL workers claim distinct tasks and persist lease-token digests", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const first = await context.tasks.enqueue(
      enqueueInput("test.mutate", "live-claim-0001", "first")
    );
    const second = await context.tasks.enqueue(
      enqueueInput("test.mutate", "live-claim-0002", "second")
    );

    // Two independent pool clients race for tasks using FOR UPDATE SKIP LOCKED.
    const [leaseA, leaseB] = await Promise.all([
      context.tasks.claimNext(identity.serverInstanceId, identity.adapterId),
      context.tasks.claimNext(identity.serverInstanceId, identity.adapterId)
    ]);

    assert.ok(leaseA);
    assert.ok(leaseB);
    assert.notEqual(leaseA.taskId, leaseB.taskId);
    assert.deepEqual(
      new Set([leaseA.taskId, leaseB.taskId]),
      new Set([first.taskId, second.taskId])
    );

    const stored = await context.pool.query(
      "SELECT lease_token_hash FROM samp_ai_adapter_tasks WHERE task_id = ANY($1::uuid[])",
      [[leaseA.taskId, leaseB.taskId]]
    );
    const digests = stored.rows.map((row) => String(row.lease_token_hash));
    assert.equal(digests.length, 2);
    assert.ok(digests.every((digest) => /^[0-9a-f]{64}$/.test(digest)));
    assert.ok(!digests.includes(leaseA.leaseToken));
    assert.ok(!digests.includes(leaseB.leaseToken));

    const renewed = await context.tasks.renewLease(
      identity.serverInstanceId,
      identity.adapterId,
      leaseA.taskId,
      leaseA.leaseToken
    );
    assert.equal(renewed.state, "leased");

    const completed = await context.tasks.complete(
      identity.serverInstanceId,
      identity.adapterId,
      leaseA.taskId,
      leaseA.leaseToken,
      { status: "succeeded", output: { runtime_object_id: 77 } }
    );
    assert.equal(completed.state, "succeeded");

    const clearedLease = await context.pool.query(
      "SELECT lease_token_hash, lease_expires_at FROM samp_ai_adapter_tasks WHERE task_id = $1::uuid",
      [leaseA.taskId]
    );
    assert.equal(clearedLease.rows[0]?.lease_token_hash, null);
    assert.equal(clearedLease.rows[0]?.lease_expires_at, null);
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL lease recovery requeues only idempotent tasks", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const safeTask = await context.tasks.enqueue(
      enqueueInput("test.safe_mutate", "live-recovery-safe-0001")
    );
    const safeLease = await context.tasks.claimNext(
      identity.serverInstanceId,
      identity.adapterId
    );
    assert.ok(safeLease);
    assert.equal(safeLease.taskId, safeTask.taskId);

    await context.pool.query(
      "UPDATE samp_ai_adapter_tasks SET lease_expires_at = clock_timestamp() - INTERVAL '1 second' " +
      "WHERE task_id = $1::uuid",
      [safeTask.taskId]
    );

    const reclaimed = await context.tasks.claimNext(
      identity.serverInstanceId,
      identity.adapterId
    );
    assert.ok(reclaimed);
    assert.equal(reclaimed.taskId, safeTask.taskId);
    assert.equal(reclaimed.attempts, 2);

    const unsafeTask = await context.tasks.enqueue(
      enqueueInput("test.mutate", "live-recovery-unsafe-0001")
    );
    const unsafeLease = await context.tasks.claimNext(
      identity.serverInstanceId,
      identity.adapterId
    );
    assert.ok(unsafeLease);
    assert.equal(unsafeLease.taskId, unsafeTask.taskId);

    await context.pool.query(
      "UPDATE samp_ai_adapter_tasks SET lease_expires_at = clock_timestamp() - INTERVAL '1 second' " +
      "WHERE task_id = $1::uuid",
      [unsafeTask.taskId]
    );

    const noUnsafeRetry = await context.tasks.claimNext(
      identity.serverInstanceId,
      identity.adapterId
    );
    assert.equal(noUnsafeRetry, undefined);

    const recoveredUnsafe = await context.tasks.getTask(
      unsafeTask.taskId,
      identity.serverInstanceId
    );
    assert.equal(recoveredUnsafe.state, "failed");
    assert.equal(recoveredUnsafe.result?.error?.code, "TASK_OUTCOME_UNKNOWN");
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL operation ledger persists intent, fences workers, and replays results", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const task = await context.tasks.enqueue(
      enqueueInput("test.mutate", "live-operation-replay-0001")
    );
    const lease = await context.tasks.claimNext(
      identity.serverInstanceId,
      identity.adapterId
    );
    assert.ok(lease);
    assert.equal(lease.taskId, task.taskId);

    const begin = await context.operations.begin(identity, lease, "live-worker-session-A");
    assert.equal(begin.disposition, "execute");

    const repeatedBegin = await context.operations.begin(
      identity,
      lease,
      "live-worker-session-A"
    );
    assert.equal(repeatedBegin.disposition, "in_progress");

    const result: AdapterTaskResult = {
      status: "succeeded",
      output: { runtime_object_id: 88 }
    };
    const completed = await context.operations.complete(
      identity,
      lease,
      "live-worker-session-A",
      result
    );
    assert.equal(completed.disposition, "completed");

    const replay = await context.operations.begin(
      identity,
      lease,
      "live-worker-session-B"
    );
    assert.equal(replay.disposition, "replay");
    assert.deepEqual(replay.result, result);

    const persisted = await context.pool.query(
      "SELECT status, result_hash, result_data FROM samp_ai_adapter_operations " +
      "WHERE operation_id = $1::uuid",
      [task.taskId]
    );
    assert.equal(persisted.rows[0]?.status, "completed");
    assert.match(String(persisted.rows[0]?.result_hash), /^[0-9a-f]{64}$/);
    assert.deepEqual(persisted.rows[0]?.result_data, result);
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL operation ledger marks a prior worker's unfinished intent unknown", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const task = await context.tasks.enqueue(
      enqueueInput("test.mutate", "live-operation-unknown-0001")
    );
    const lease = await context.tasks.claimNext(
      identity.serverInstanceId,
      identity.adapterId
    );
    assert.ok(lease);

    const first = await context.operations.begin(identity, lease, "live-worker-old-0001");
    assert.equal(first.disposition, "execute");

    const takeover = await context.operations.begin(identity, lease, "live-worker-new-0002");
    assert.equal(takeover.disposition, "outcome_unknown");

    const persisted = await context.pool.query(
      "SELECT status, outcome_unknown_at FROM samp_ai_adapter_operations WHERE operation_id = $1::uuid",
      [task.taskId]
    );
    assert.equal(persisted.rows[0]?.status, "outcome_unknown");
    assert.ok(persisted.rows[0]?.outcome_unknown_at instanceof Date);
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL HTTP gateway runs the durable begin-complete-result sequence", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  const authenticator = new InMemoryBearerAdapterAuthenticator();
  const bearerToken = "live-postgres-gateway-token-12345678901234567890";
  authenticator.addCredential(bearerToken, identity);

  const gateway = new HttpAdapterGateway(
    context.adapters,
    authenticator,
    {},
    context.tasks,
    context.operations
  );
  const address = await gateway.listen(0, "127.0.0.1");
  const baseUrl = "http://" + address.host + ":" + address.port;
  const headers = {
    Authorization: "Bearer " + bearerToken,
    "Content-Type": "application/json"
  };

  try {
    const hello = await fetch(baseUrl + "/v1/adapters/hello", {
      method: "POST",
      headers,
      body: JSON.stringify({
        protocol: "sampai/0.1",
        message_id: "live_gateway_hello_" + randomUUID(),
        type: "event",
        server_instance_id: identity.serverInstanceId,
        timestamp: new Date().toISOString(),
        event: "adapter.hello",
        payload: {
          adapter: {
            name: identity.adapterId,
            version: "0.1.0",
            runtime: "open.mp"
          },
          capabilities: ["test.run"],
          limits: {
            max_operations_per_batch: 20,
            max_objects_per_project: 1000
          }
        }
      })
    });
    assert.equal(hello.status, 201);

    const task = await context.tasks.enqueue(
      enqueueInput("test.mutate", "live-gateway-operation-0001")
    );
    const claim = await fetch(baseUrl + "/v1/adapters/tasks/next", { headers });
    assert.equal(claim.status, 200);
    const claimBody = await claim.json() as {
      task: { taskId: string; leaseToken: string };
    };
    assert.equal(claimBody.task.taskId, task.taskId);

    const operationUrl = baseUrl + "/v1/adapters/operations/" + task.taskId;
    const workerSessionId = "live-gateway-worker-session";
    const begin = await fetch(operationUrl + "/begin", {
      method: "POST",
      headers,
      body: JSON.stringify({
        lease_token: claimBody.task.leaseToken,
        worker_session_id: workerSessionId
      })
    });
    assert.equal(begin.status, 200);
    const beginBody = await begin.json() as { disposition: string };
    assert.equal(beginBody.disposition, "execute");

    const result: AdapterTaskResult = {
      status: "succeeded",
      output: { runtime_object_id: 99 }
    };
    const operationComplete = await fetch(operationUrl + "/complete", {
      method: "POST",
      headers,
      body: JSON.stringify({
        lease_token: claimBody.task.leaseToken,
        worker_session_id: workerSessionId,
        result
      })
    });
    assert.equal(operationComplete.status, 200);
    assert.equal(
      (await operationComplete.json() as { disposition: string }).disposition,
      "completed"
    );

    const taskResult = await fetch(
      baseUrl + "/v1/adapters/tasks/" + task.taskId + "/result",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          lease_token: claimBody.task.leaseToken,
          result
        })
      }
    );
    assert.equal(taskResult.status, 200);
    const taskResultBody = await taskResult.json() as {
      task: { state: string; result: AdapterTaskResult };
    };
    assert.equal(taskResultBody.task.state, "succeeded");
    assert.deepEqual(taskResultBody.task.result, result);
  } finally {
    await gateway.close();
    await context.dispose();
  }
});
