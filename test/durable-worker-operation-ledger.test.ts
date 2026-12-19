import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AdapterActionRegistry,
  AdapterRegistry,
  AdapterTaskQueue,
  HttpAdapterGateway,
  InMemoryBearerAdapterAuthenticator,
  JsonSchemaValidator,
  PostgresAdapterOperationLedger,
  ProtocolValidator,
  createDefaultSchemaValidator,
  type AdapterOperationLedgerPort,
  type AdapterTaskResult,
  type AuthenticatedAdapterIdentity,
  type LeasedAdapterTask,
  type PostgresClientLike,
  type PostgresPoolLike,
  type PostgresQueryResult
} from "../src/index.js";

const identity = {
  adapterId: "samp-ai-ledger-adapter",
  serverInstanceId: "samp-ai-ledger-server"
} satisfies AuthenticatedAdapterIdentity;

const workerA = "pawn-runtime-session-A";
const workerB = "pawn-runtime-session-B";
const token = "operation-ledger-test-token-1234567890";

type StoredRow = Record<string, unknown>;

class MemoryPostgresPool implements PostgresPoolLike {
  readonly queries: Array<{ sql: string; values: unknown[] }> = [];
  readonly rows = new Map<string, StoredRow>();
  releases = 0;

  async connect(): Promise<PostgresClientLike> {
    return {
      query: async (sql, values = []) => {
        this.queries.push({ sql, values });

        if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
          return { rows: [], rowCount: 0 };
        }

        if (sql.startsWith("INSERT INTO samp_ai_adapter_operations")) {
          const key = this.key(String(values[1]), String(values[2]), String(values[0]));
          if (this.rows.has(key)) return { rows: [], rowCount: 0 };

          this.rows.set(key, {
            operation_id: values[0],
            server_instance_id: values[1],
            adapter_id: values[2],
            action_id: values[3],
            payload_hash: values[4],
            worker_session_id: values[5],
            status: "started",
            result_data: null,
            result_hash: null
          });
          return { rows: [{ operation_id: values[0] }], rowCount: 1 };
        }

        if (sql.startsWith("SELECT * FROM samp_ai_adapter_operations")) {
          const key = this.key(String(values[0]), String(values[1]), String(values[2]));
          const row = this.rows.get(key);
          return { rows: row ? [structuredClone(row)] : [], rowCount: row ? 1 : 0 };
        }

        if (sql.startsWith("UPDATE samp_ai_adapter_operations") &&
            sql.includes("status = 'outcome_unknown'")) {
          const key = this.key(String(values[0]), String(values[1]), String(values[2]));
          const row = this.rows.get(key);
          if (row?.status === "started") {
            row.status = "outcome_unknown";
            return { rows: [{ operation_id: row.operation_id }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        }

        if (sql.startsWith("UPDATE samp_ai_adapter_operations") &&
            sql.includes("status = 'completed'")) {
          const key = this.key(String(values[0]), String(values[1]), String(values[2]));
          const row = this.rows.get(key);
          if (row?.status === "started" && row.worker_session_id === values[5]) {
            row.status = "completed";
            row.result_data = JSON.parse(String(values[3])) as unknown;
            row.result_hash = values[4];
            return { rows: [{ operation_id: row.operation_id }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        }

        throw new Error("Unexpected SQL in fake database: " + sql);
      },
      release: () => {
        this.releases += 1;
      }
    };
  }

  private key(serverId: string, adapterId: string, operationId: string): string {
    return serverId + ":" + adapterId + ":" + operationId;
  }
}

function createActionRegistry(idempotent = false): AdapterActionRegistry {
  const actions = new AdapterActionRegistry();
  actions.register({
    id: "mapping.create_object",
    description: "Create one global mapping object.",
    requiredCapabilities: ["mapping.create_object"],
    effect: "mutate",
    risk: "medium",
    idempotent,
    compensation: "manual",
    payloadSchema: {
      type: "object",
      additionalProperties: false,
      properties: { object_id: { type: "string", minLength: 1 } },
      required: ["object_id"]
    },
    resultSchema: {
      type: "object",
      additionalProperties: false,
      properties: { runtime_object_id: { type: "integer", minimum: 0 } },
      required: ["runtime_object_id"]
    }
  });
  return actions;
}

function createTask(overrides: Partial<LeasedAdapterTask> = {}): LeasedAdapterTask {
  return {
    taskId: "8b67de1a-1bd0-4212-9085-becf284b1b91",
    serverInstanceId: identity.serverInstanceId,
    adapterId: identity.adapterId,
    actionId: "mapping.create_object",
    payload: { object_id: "object-ledger-01" },
    requiredCapabilities: ["mapping.create_object"],
    idempotencyKey: "create-object-ledger-001",
    createdAt: "2026-12-19T00:00:00.000Z",
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    attempts: 1,
    maxAttempts: 3,
    state: "leased",
    leaseToken: "lease-token-for-operation-ledger",
    leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
    ...overrides
  };
}

function createLedger(
  pool: MemoryPostgresPool,
  actions = createActionRegistry()
): PostgresAdapterOperationLedger {
  return new PostgresAdapterOperationLedger(pool, actions, new JsonSchemaValidator());
}

test("new non-idempotent operation is durably recorded before worker execution", async () => {
  const pool = new MemoryPostgresPool();
  const ledger = createLedger(pool);

  const begun = await ledger.begin(identity, createTask(), workerA);

  assert.deepEqual(begun, { disposition: "execute", tracked: true });
  const row = [...pool.rows.values()][0];
  assert.equal(row?.status, "started");
  assert.equal(row?.worker_session_id, workerA);
  assert.ok(pool.queries.some((query) => query.sql === "COMMIT"));
  assert.equal(pool.releases, 1);
});

test("repeated begin from the same worker session never authorizes a second execution", async () => {
  const pool = new MemoryPostgresPool();
  const ledger = createLedger(pool);
  const task = createTask();

  assert.equal((await ledger.begin(identity, task, workerA)).disposition, "execute");
  assert.equal((await ledger.begin(identity, task, workerA)).disposition, "in_progress");
  assert.equal([...pool.rows.values()][0]?.status, "started");
});

test("a new worker session turns an unfinished operation into outcome_unknown", async () => {
  const pool = new MemoryPostgresPool();
  const ledger = createLedger(pool);
  const task = createTask();

  assert.equal((await ledger.begin(identity, task, workerA)).disposition, "execute");
  const afterRestart = await ledger.begin(identity, task, workerB);

  assert.deepEqual(afterRestart, {
    disposition: "outcome_unknown",
    tracked: true
  });
  assert.equal([...pool.rows.values()][0]?.status, "outcome_unknown");
  assert.equal((await ledger.begin(identity, task, workerB)).disposition, "outcome_unknown");
});

test("completed operations replay the stored result without executing again", async () => {
  const pool = new MemoryPostgresPool();
  const ledger = createLedger(pool);
  const task = createTask();
  const result: AdapterTaskResult = {
    status: "succeeded",
    output: { runtime_object_id: 42 }
  };

  assert.equal((await ledger.begin(identity, task, workerA)).disposition, "execute");
  assert.deepEqual(await ledger.complete(identity, task, workerA, result), {
    disposition: "completed",
    tracked: true,
    result
  });

  const replay = await ledger.begin(identity, task, workerB);
  assert.deepEqual(replay, {
    disposition: "replay",
    tracked: true,
    result
  });

  const repeatedComplete = await ledger.complete(identity, task, workerA, result);
  assert.deepEqual(repeatedComplete, {
    disposition: "replay",
    tracked: true,
    result
  });
});

test("operation IDs cannot be reused with a different payload", async () => {
  const pool = new MemoryPostgresPool();
  const ledger = createLedger(pool);
  const task = createTask();

  await ledger.begin(identity, task, workerA);
  await assert.rejects(
    () => ledger.begin(identity, createTask({ payload: { object_id: "different-object" } }), workerA),
    (error: unknown) =>
      typeof error === "object" && error !== null &&
      "code" in error && error.code === "OPERATION_ID_CONFLICT"
  );
});

test("completed result cannot be overwritten with a different result", async () => {
  const pool = new MemoryPostgresPool();
  const ledger = createLedger(pool);
  const task = createTask();
  await ledger.begin(identity, task, workerA);
  await ledger.complete(identity, task, workerA, {
    status: "succeeded",
    output: { runtime_object_id: 42 }
  });

  await assert.rejects(
    () => ledger.complete(identity, task, workerA, {
      status: "succeeded",
      output: { runtime_object_id: 43 }
    }),
    (error: unknown) =>
      typeof error === "object" && error !== null &&
      "code" in error && error.code === "OPERATION_RESULT_CONFLICT"
  );
});

test("invalid task identity or invalid result schema is rejected", async () => {
  const pool = new MemoryPostgresPool();
  const ledger = createLedger(pool);

  await assert.rejects(
    () => ledger.begin(identity, createTask({ serverInstanceId: "other-server" }), workerA),
    /identity or lease/
  );

  await ledger.begin(identity, createTask(), workerA);
  await assert.rejects(
    () => ledger.complete(identity, createTask(), workerA, {
      status: "succeeded",
      output: { runtime_object_id: "not-an-integer" }
    }),
    /Invalid result/
  );
});

test("read and idempotent actions bypass the conservative operation ledger", async () => {
  const pool = new MemoryPostgresPool();
  const ledger = createLedger(pool, createActionRegistry(true));

  const begun = await ledger.begin(identity, createTask(), workerA);
  const completed = await ledger.complete(identity, createTask(), workerA, {
    status: "succeeded",
    output: { runtime_object_id: 42 }
  });

  assert.equal(begun.disposition, "bypass");
  assert.equal(completed.disposition, "bypass");
  assert.equal(pool.queries.length, 0);
});

test("HTTP gateway exposes begin and complete only to the authenticated task owner", async () => {
  const pool = new MemoryPostgresPool();
  const actions = createActionRegistry();
  const adapters = new AdapterRegistry(
    new ProtocolValidator(createDefaultSchemaValidator())
  );
  const validator = new JsonSchemaValidator();
  const queue = new AdapterTaskQueue(adapters, actions, validator);
  const authenticator = new InMemoryBearerAdapterAuthenticator();
  authenticator.addCredential(token, identity);
  const ledger: AdapterOperationLedgerPort = createLedger(pool, actions);
  const gateway = new HttpAdapterGateway(adapters, authenticator, {}, queue, ledger);
  const address = await gateway.listen(0, "127.0.0.1");
  const baseUrl = "http://" + address.host + ":" + address.port;
  const headers = {
    Authorization: "Bearer " + token,
    "Content-Type": "application/json"
  };

  try {
    const hello = await fetch(baseUrl + "/v1/adapters/hello", {
      method: "POST",
      headers,
      body: JSON.stringify({
        protocol: "sampai/0.1",
        message_id: "ledger_hello_001",
        type: "event",
        server_instance_id: identity.serverInstanceId,
        timestamp: new Date().toISOString(),
        event: "adapter.hello",
        payload: {
          adapter: { name: identity.adapterId, version: "0.1.0", runtime: "open.mp" },
          capabilities: ["mapping.create_object"],
          limits: { max_operations_per_batch: 1, max_objects_per_project: 100 }
        }
      })
    });
    assert.equal(hello.status, 201);

    const queued = queue.enqueue({
      serverInstanceId: identity.serverInstanceId,
      adapterId: identity.adapterId,
      actionId: "mapping.create_object",
      payload: { object_id: "gateway-ledger-object" },
      idempotencyKey: "gateway-ledger-idem-01"
    });
    const claimed = await fetch(baseUrl + "/v1/adapters/tasks/next", { headers });
    assert.equal(claimed.status, 200);
    const claimedBody = await claimed.json() as {
      task: { taskId: string; leaseToken: string };
    };
    assert.equal(claimedBody.task.taskId, queued.taskId);

    const operationUrl = baseUrl + "/v1/adapters/operations/" + queued.taskId;
    const beginBody = JSON.stringify({
      lease_token: claimedBody.task.leaseToken,
      worker_session_id: workerA
    });
    const begin = await fetch(operationUrl + "/begin", {
      method: "POST", headers, body: beginBody
    });
    assert.equal(begin.status, 200);
    const beginResult = await begin.json() as { disposition: string; tracked: boolean };
    assert.deepEqual(beginResult, {
      ok: true,
      operation_id: queued.taskId,
      disposition: "execute",
      tracked: true
    });

    const completed = await fetch(operationUrl + "/complete", {
      method: "POST",
      headers,
      body: JSON.stringify({
        lease_token: claimedBody.task.leaseToken,
        worker_session_id: workerA,
        result: { status: "succeeded", output: { runtime_object_id: 777 } }
      })
    });
    assert.equal(completed.status, 200);
    const completeResult = await completed.json() as { disposition: string; result: AdapterTaskResult };
    assert.equal(completeResult.disposition, "completed");
    assert.deepEqual(completeResult.result, {
      status: "succeeded",
      output: { runtime_object_id: 777 }
    });

    const replay = await fetch(operationUrl + "/begin", {
      method: "POST", headers, body: beginBody
    });
    assert.equal(replay.status, 200);
    const replayBody = await replay.json() as { disposition: string; result: AdapterTaskResult };
    assert.equal(replayBody.disposition, "replay");
    assert.deepEqual(replayBody.result, {
      status: "succeeded",
      output: { runtime_object_id: 777 }
    });
  } finally {
    await gateway.close();
  }
});

