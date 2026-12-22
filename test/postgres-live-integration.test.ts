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
  PostgresAdapterRegistry,
  PostgresBearerAdapterAuthenticator,
  PostgresAdapterTaskQueue,
  PostgresMappingDraftRevisionStore,
  PostgresMappingApprovalStore,
  PostgresActorPermissionResolver,
  PostgresMappingHostAdminScopeDiscovery,
  PostgresActorPermissionGrantStore,
  PostgresApprovalReviewerResolver,
  PostgresAutonomyPolicyResolver,
  PostgresAuditSink,
  PostgresAgentConversationStore,
  PostgresProviderUsageBudgetStore,
  PostgresMappingTemplateStore,
  PostgresMappingServerObjectInventoryStore,
  PostgresHostAdminSessionStore,
  PostgresHostAdminSessionAuthenticator,
  PostgresTextDrawLayoutRevisionStore,
  ProtocolValidator,
  createDefaultSchemaValidator,
  type AdapterTaskResult,
  type MappingDraftContent,
  type ApprovalReceipt,
  type AuditEvent,
  type TextDrawLayout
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
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0003_adapter_registry_and_credentials.sql"), "utf8")
    );
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0004_mapping_revisions_approvals_audit.sql"), "utf8")
    );
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0005_mapping_approval_decision_audit.sql"), "utf8")
    );
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0006_scoped_actor_permissions.sql"), "utf8")
    );
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0007_scoped_autonomy_policies.sql"), "utf8")
    );
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0008_postgres_conversations.sql"), "utf8")
    );
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0009_provider_usage_budgets.sql"), "utf8")
    );
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0010_provider_usage_budget_policy_audit.sql"), "utf8")
    );
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0011_mapping_object_group_templates.sql"), "utf8")
    );
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0012_mapping_server_object_inventory.sql"), "utf8")
    );
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0013_mapping_server_restart_reconciliation.sql"), "utf8")
    );
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0014_mapping_server_object_recreation_approvals.sql"), "utf8")
    );
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0015_host_admin_sessions.sql"), "utf8")
    );
    await pool.query(
      readFileSync(resolve(process.cwd(), "migrations/0016_textdraw_layout_revisions.sql"), "utf8")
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
      [["samp_ai_adapter_tasks", "samp_ai_adapter_operations", "samp_ai_adapters", "samp_ai_adapter_credentials", "samp_ai_textdraw_layout_revisions", "samp_ai_mapping_draft_revisions", "samp_ai_mapping_approval_requests", "samp_ai_audit_events", "samp_ai_mapping_approval_decisions", "samp_ai_actor_permission_grants", "samp_ai_actor_permission_events", "samp_ai_autonomy_policies", "samp_ai_autonomy_policy_events", "samp_ai_provider_usage_policy_events", "samp_ai_mapping_templates", "samp_ai_mapping_template_revisions", "samp_ai_mapping_template_state", "samp_ai_mapping_template_events", "samp_ai_mapping_server_objects", "samp_ai_mapping_server_object_events", "samp_ai_mapping_server_restart_events"]]
    );
    assert.deepEqual(
      result.rows.map((row) => row.table_name).sort(),
      ["samp_ai_adapter_credentials", "samp_ai_adapter_operations", "samp_ai_adapter_tasks", "samp_ai_adapters", "samp_ai_textdraw_layout_revisions", "samp_ai_audit_events", "samp_ai_mapping_approval_decisions", "samp_ai_mapping_approval_requests", "samp_ai_mapping_draft_revisions", "samp_ai_actor_permission_events", "samp_ai_actor_permission_grants", "samp_ai_autonomy_policies", "samp_ai_autonomy_policy_events", "samp_ai_provider_usage_policy_events", "samp_ai_mapping_template_events", "samp_ai_mapping_template_revisions", "samp_ai_mapping_template_state", "samp_ai_mapping_templates", "samp_ai_mapping_server_object_events", "samp_ai_mapping_server_objects", "samp_ai_mapping_server_restart_events"].sort()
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


function createHelloMessage() {
  return {
    protocol: "sampai/0.1",
    message_id: "shared_registry_hello_" + randomUUID(),
    type: "event" as const,
    server_instance_id: identity.serverInstanceId,
    timestamp: new Date().toISOString(),
    event: "adapter.hello",
    payload: {
      adapter: {
        name: identity.adapterId,
        version: "0.2.0",
        runtime: "open.mp",
        runtime_version: "1.2.0"
      },
      capabilities: ["mapping.preview", "mapping.create"],
      limits: {
        max_operations_per_batch: 32,
        max_objects_per_project: 2500
      }
    }
  };
}

test("live PostgreSQL adapter registry is shared across instances and uses database heartbeat time", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const protocol = new ProtocolValidator(createDefaultSchemaValidator());
    const firstInstance = new PostgresAdapterRegistry(
      context.pool, protocol, ["sampai/0.1"], 2000
    );
    const secondInstance = new PostgresAdapterRegistry(
      context.pool, protocol, ["sampai/0.1"], 2000
    );

    const registered = await firstInstance.registerHello(createHelloMessage(), identity);
    assert.equal(registered.adapterId, identity.adapterId);
    assert.deepEqual(
      [...(await secondInstance.getServerCapabilities(identity.serverInstanceId))].sort(),
      ["mapping.create", "mapping.preview"]
    );

    const visibleFromSecond = await secondInstance.getAdapter(
      identity.serverInstanceId, identity.adapterId
    );
    assert.equal(visibleFromSecond.version, "0.2.0");

    const heartbeat = await secondInstance.touch(
      identity.serverInstanceId, identity.adapterId
    );
    const visibleFromFirst = await firstInstance.getAdapter(
      identity.serverInstanceId, identity.adapterId
    );
    assert.ok(Date.parse(visibleFromFirst.lastSeenAt) >= Date.parse(heartbeat.lastSeenAt));

    assert.equal(
      await secondInstance.unregister(identity.serverInstanceId, identity.adapterId),
      true
    );
    await assert.rejects(
      () => firstInstance.getAdapter(identity.serverInstanceId, identity.adapterId),
      hasErrorCode("ADAPTER_NOT_CONNECTED")
    );

    await firstInstance.registerHello(createHelloMessage(), identity);
    await context.pool.query(
      "UPDATE samp_ai_adapters SET last_seen_at = clock_timestamp() - INTERVAL '10 seconds' " +
      "WHERE server_instance_id = $1 AND adapter_id = $2",
      [identity.serverInstanceId, identity.adapterId]
    );

    await assert.rejects(
      () => secondInstance.getAdapter(identity.serverInstanceId, identity.adapterId),
      hasErrorCode("ADAPTER_STALE")
    );
    assert.equal((await firstInstance.list(identity.serverInstanceId)).length, 0);
    assert.equal((await firstInstance.list(identity.serverInstanceId, true)).length, 1);
    assert.equal(await secondInstance.pruneStale(), 1);
    assert.equal((await firstInstance.list(identity.serverInstanceId, true)).length, 0);
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL bearer credentials authenticate across instances and rotate atomically", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  const first = new PostgresBearerAdapterAuthenticator(context.pool);
  const second = new PostgresBearerAdapterAuthenticator(context.pool);
  const initialToken = "pg-adapter-token-initial-0123456789-abcdefgh";
  const replacementToken = "pg-adapter-token-rotated-0123456789-abcdef";
  try {
    const created = await first.addCredential(initialToken, identity, {
      label: "primary integration credential"
    });
    assert.match(created.credentialId, /^[0-9a-f-]{36}$/i);
    assert.deepEqual(
      await second.authenticate("Bearer " + initialToken),
      identity
    );

    const stored = await context.pool.query(
      "SELECT credential_id, token_digest, label, revoked_at " +
      "FROM samp_ai_adapter_credentials WHERE credential_id = $1::uuid",
      [created.credentialId]
    );
    assert.equal(stored.rows.length, 1);
    assert.equal(
      stored.rows[0]?.token_digest,
      createHash("sha256").update(initialToken, "utf8").digest("hex")
    );
    assert.equal(JSON.stringify(stored.rows).includes(initialToken), false);

    await second.rotateCredential(initialToken, replacementToken, {
      label: "rotated integration credential"
    });
    assert.equal(await first.authenticate("Bearer " + initialToken), undefined);
    assert.deepEqual(
      await first.authenticate("Bearer " + replacementToken),
      identity
    );

    assert.equal(await first.revokeCredential(replacementToken), true);
    assert.equal(await second.revokeCredential(replacementToken), false);
    assert.equal(await second.authenticate("Bearer " + replacementToken), undefined);

    await assert.rejects(
      () => first.rotateCredential(initialToken, "pg-adapter-token-never-registered-0123456789"),
      hasErrorCode("ADAPTER_CREDENTIAL_NOT_FOUND")
    );
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL HTTP gateways share adapter registration and credential revocation", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  const protocol = new ProtocolValidator(createDefaultSchemaValidator());
  const adaptersA = new PostgresAdapterRegistry(context.pool, protocol);
  const adaptersB = new PostgresAdapterRegistry(context.pool, protocol);
  const authenticatorA = new PostgresBearerAdapterAuthenticator(context.pool);
  const authenticatorB = new PostgresBearerAdapterAuthenticator(context.pool);
  const token = "pg-gateway-shared-token-0123456789-abcdefghijk";
  const gatewayA = new HttpAdapterGateway(adaptersA, authenticatorA);
  const gatewayB = new HttpAdapterGateway(adaptersB, authenticatorB);
  let addressA: { host: string; port: number } | undefined;
  let addressB: { host: string; port: number } | undefined;

  try {
    await authenticatorA.addCredential(token, identity);
    addressA = await gatewayA.listen(0, "127.0.0.1");
    addressB = await gatewayB.listen(0, "127.0.0.1");
    const baseA = "http://" + addressA.host + ":" + addressA.port;
    const baseB = "http://" + addressB.host + ":" + addressB.port;
    const headers = {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json"
    };

    const hello = await fetch(baseA + "/v1/adapters/hello", {
      method: "POST",
      headers,
      body: JSON.stringify(createHelloMessage())
    });
    assert.equal(hello.status, 201);

    const readFromOtherGateway = await fetch(baseB + "/v1/adapters/me", { headers });
    assert.equal(readFromOtherGateway.status, 200);

    const heartbeat = await fetch(baseB + "/v1/adapters/heartbeat", {
      method: "POST",
      headers
    });
    assert.equal(heartbeat.status, 200);

    assert.equal(await authenticatorB.revokeCredential(token), true);
    const afterRevocation = await fetch(baseA + "/v1/adapters/me", { headers });
    assert.equal(afterRevocation.status, 401);
  } finally {
    await gatewayA.close();
    await gatewayB.close();
    await context.dispose();
  }
});


test("live PostgreSQL task queue awaits the shared asynchronous adapter registry", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const registry = new PostgresAdapterRegistry(
      context.pool,
      new ProtocolValidator(createDefaultSchemaValidator())
    );
    const baseHello = createHelloMessage();
    await registry.registerHello({
      ...baseHello,
      payload: {
        ...baseHello.payload,
        capabilities: ["test.run"]
      }
    }, identity);

    // Both enqueue and worker claiming must await the async registry lookup.
    const queue = new PostgresAdapterTaskQueue(
      context.pool,
      registry,
      context.actions,
      context.schemas,
      { leaseMs: 5000 }
    );
    const queued = await queue.enqueue(
      enqueueInput("test.mutate", "live-shared-registry-queue-0001")
    );
    const leased = await queue.claimNext(identity.serverInstanceId, identity.adapterId);

    assert.ok(leased);
    assert.equal(leased.taskId, queued.taskId);
    assert.equal(leased.state, "leased");
  } finally {
    await context.dispose();
  }
});


const liveMappingDraft: MappingDraftContent = {
  draftId: "live-hospital-draft",
  projectId: "hospital",
  objectId: "hospital-wall-01",
  modelId: 19377,
  position: { x: 101, y: 202, z: 5 },
  rotation: { x: 0, y: 0, z: 90 },
  interiorId: 0,
  virtualWorldId: 0
};

async function createLiveMappingRevision(
  context: IntegrationContext,
  sourceRequestId = "live-mapping-revision-0001",
  content: MappingDraftContent = liveMappingDraft,
  parentRevisionId?: string
) {
  const store = new PostgresMappingDraftRevisionStore(context.pool);
  return store.createRevision({
    serverInstanceId: identity.serverInstanceId,
    sourceRequestId,
    createdBy: "live-mapping-author",
    ...(parentRevisionId ? { parentRevisionId } : {}),
    content
  });
}

test("live PostgreSQL mapping revisions are immutable, scoped, and idempotent", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const store = new PostgresMappingDraftRevisionStore(context.pool);
    const input = {
      serverInstanceId: identity.serverInstanceId,
      sourceRequestId: "live-mapping-revision-0001",
      createdBy: "live-mapping-author",
      content: liveMappingDraft
    };
    const [created, duplicate] = await Promise.all([
      store.createRevision(input),
      store.createRevision(input)
    ]);

    assert.equal(created.revisionId, duplicate.revisionId);
    assert.equal(created.serverInstanceId, identity.serverInstanceId);
    assert.match(created.contentHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(await store.getRevision(created.revisionId), created);

    await assert.rejects(
      () => store.createRevision({
        ...input,
        content: { ...liveMappingDraft, position: { x: 999, y: 202, z: 5 } }
      }),
      hasErrorCode("DRAFT_REVISION_IDEMPOTENCY_CONFLICT")
    );

    const child = await store.createRevision({
      ...input,
      sourceRequestId: "live-mapping-revision-child-0001",
      parentRevisionId: created.revisionId,
      content: {
        ...liveMappingDraft,
        position: { x: 102, y: 203, z: 5 }
      }
    });
    assert.equal(child.parentRevisionId, created.revisionId);
    assert.deepEqual(
      (await store.listRevisions(identity.serverInstanceId, "hospital", 10)).map((item) => item.revisionId).sort(),
      [created.revisionId, child.revisionId].sort()
    );
    assert.equal((await store.listRevisions("other-mapping-server", "hospital")).length, 0);

    const secondObject = await store.createRevision({
      ...input,
      sourceRequestId: "live-mapping-scene-object-0001",
      content: {
        ...liveMappingDraft,
        objectId: "hospital-door-01",
        modelId: 19376,
        position: { x: 111, y: 204, z: 5 }
      }
    });
    const sceneSummaries = await store.listDraftSummaries(identity.serverInstanceId, "hospital", 20);
    assert.deepEqual(sceneSummaries, [{
      draftId: liveMappingDraft.draftId,
      objectCount: 2,
      updatedAt: secondObject.createdAt
    }]);
    const sceneRevisions = await store.listLatestRevisions(
      identity.serverInstanceId,
      "hospital",
      liveMappingDraft.draftId,
      20
    );
    assert.equal(sceneRevisions.length, 2);
    assert.deepEqual(
      sceneRevisions.map((item) => item.objectId).sort(),
      ["hospital-door-01", liveMappingDraft.objectId].sort()
    );
    assert.equal(
      sceneRevisions.find((item) => item.objectId === liveMappingDraft.objectId)?.revisionId,
      child.revisionId
    );
    assert.equal(
      sceneRevisions.find((item) => item.objectId === "hospital-door-01")?.revisionId,
      secondObject.revisionId
    );

    const stored = await context.pool.query(
      "SELECT content_hash, content_data, parent_revision_id FROM samp_ai_mapping_draft_revisions " +
      "WHERE revision_id = $1::uuid",
      [child.revisionId]
    );
    assert.equal(stored.rows[0]?.parent_revision_id, created.revisionId);
    assert.equal(stored.rows[0]?.content_hash, child.contentHash);
    assert.deepEqual(stored.rows[0]?.content_data.position, { x: 102, y: 203, z: 5 });
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL approval requests bind to immutable revisions and persist human decisions", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const revision = await createLiveMappingRevision(context);
    const approvals = new PostgresMappingApprovalStore(context.pool);
    const request = {
      requestId: "live-mapping-approval-0001",
      toolId: "mapping.apply_draft",
      revisionId: revision.revisionId,
      draftHash: revision.contentHash,
      serverInstanceId: identity.serverInstanceId,
      projectId: revision.projectId,
      requestedBy: "live-mapping-requester"
    };
    const [created, replay] = await Promise.all([
      approvals.requestApproval(request),
      approvals.requestApproval(request)
    ]);
    assert.equal(created.approvalRequestId, replay.approvalRequestId);

    await assert.rejects(
      () => approvals.requestApproval({ ...request, draftHash: "0".repeat(64) }),
      hasErrorCode("APPROVAL_DRAFT_HASH_MISMATCH")
    );

    const pending = await approvals.getApprovalRequest(created.approvalRequestId);
    assert.equal(pending?.status, "pending");

    const receipt: ApprovalReceipt = {
      approvalId: "live-human-approval-0001",
      approvedBy: "live-authorized-reviewer",
      toolId: "mapping.apply_draft",
      draftHash: revision.contentHash,
      serverInstanceId: identity.serverInstanceId,
      projectId: revision.projectId,
      issuedAt: new Date().toISOString(),
      signature: "signed-receipt-from-external-approval-authority"
    };
    const approved = await approvals.recordApprovalReceipt(created.approvalRequestId, receipt);
    const approvedReplay = await approvals.recordApprovalReceipt(created.approvalRequestId, receipt);
    assert.equal(approved.status, "approved");
    assert.deepEqual(approved.receipt, receipt);
    assert.deepEqual(approvedReplay.receipt, receipt);

    await assert.rejects(
      () => approvals.recordApprovalReceipt(created.approvalRequestId, {
        ...receipt,
        draftHash: "f".repeat(64)
      }),
      hasErrorCode("APPROVAL_RECEIPT_SCOPE_MISMATCH")
    );

    const rejectedRequest = await approvals.requestApproval({
      ...request,
      requestId: "live-mapping-rejection-0001"
    });
    const rejected = await approvals.rejectRequest(
      rejectedRequest.approvalRequestId,
      "live-second-reviewer",
      "The preview needs another revision."
    );
    const rejectedReplay = await approvals.rejectRequest(
      rejectedRequest.approvalRequestId,
      "live-second-reviewer",
      "The preview needs another revision."
    );
    assert.equal(rejected.status, "rejected");
    assert.equal(rejectedReplay.status, "rejected");
    const decisions = await approvals.listApprovalDecisions(
      identity.serverInstanceId,
      revision.projectId,
      10
    );
    assert.equal(decisions.length, 2);
    assert.deepEqual(
      decisions.map((decision) => decision.decision).sort(),
      ["approved", "rejected"]
    );
    const approvedDecision = decisions.find((decision) => decision.decision === "approved");
    const rejectedDecision = decisions.find((decision) => decision.decision === "rejected");
    assert.equal(approvedDecision?.decidedBy, receipt.approvedBy);
    assert.equal(approvedDecision?.approvalId, receipt.approvalId);
    assert.equal(rejectedDecision?.decidedBy, "live-second-reviewer");
    assert.equal(rejectedDecision?.rejectionReason, "The preview needs another revision.");
    assert.equal(
      (await approvals.listApprovalRequests(identity.serverInstanceId, revision.projectId, 10, "pending")).length,
      0
    );
    assert.equal(
      (await approvals.listApprovalRequests(identity.serverInstanceId, revision.projectId, 10)).length,
      2
    );
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL approval decisions and audit rows commit atomically", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const revision = await createLiveMappingRevision(context, "live-approval-atomic-revision-0001");
    const approvals = new PostgresMappingApprovalStore(context.pool);
    const rejection = await approvals.requestApproval({
      requestId: "live-approval-atomic-reject-0001",
      toolId: "mapping.apply_draft",
      revisionId: revision.revisionId,
      draftHash: revision.contentHash,
      serverInstanceId: identity.serverInstanceId,
      projectId: revision.projectId,
      requestedBy: "atomic-requester"
    });
    const approval = await approvals.requestApproval({
      requestId: "live-approval-atomic-approve-0001",
      toolId: "mapping.apply_draft",
      revisionId: revision.revisionId,
      draftHash: revision.contentHash,
      serverInstanceId: identity.serverInstanceId,
      projectId: revision.projectId,
      requestedBy: "atomic-requester"
    });

    await context.pool.query(`
      CREATE FUNCTION fail_approval_decision_audit_insert()
      RETURNS trigger LANGUAGE plpgsql AS $function_body$
      BEGIN
        RAISE EXCEPTION 'injected approval audit failure';
      END;
      $function_body$;
      CREATE TRIGGER fail_approval_decision_audit_insert
      BEFORE INSERT ON samp_ai_mapping_approval_decisions
      FOR EACH ROW EXECUTE FUNCTION fail_approval_decision_audit_insert();
    `);

    await assert.rejects(
      () => approvals.rejectRequest(
        rejection.approvalRequestId,
        "atomic-reviewer",
        "Audit insert must be atomic."
      ),
      /injected approval audit failure/
    );
    const rejectedAfterRollback = await approvals.getApprovalRequest(rejection.approvalRequestId);
    assert.equal(rejectedAfterRollback?.status, "pending");

    const receipt: ApprovalReceipt = {
      approvalId: "atomic-approval-receipt-0001",
      approvedBy: "atomic-reviewer",
      toolId: "mapping.apply_draft",
      draftHash: revision.contentHash,
      serverInstanceId: identity.serverInstanceId,
      projectId: revision.projectId,
      issuedAt: new Date().toISOString(),
      signature: "signed-receipt-for-atomic-integration-test"
    };
    await assert.rejects(
      () => approvals.recordApprovalReceipt(approval.approvalRequestId, receipt),
      /injected approval audit failure/
    );
    const approvedAfterRollback = await approvals.getApprovalRequest(approval.approvalRequestId);
    assert.equal(approvedAfterRollback?.status, "pending");
    const decisionCount = await context.pool.query(
      "SELECT COUNT(*)::integer AS count FROM samp_ai_mapping_approval_decisions"
    );
    assert.equal(decisionCount.rows[0]?.count, 0);

    await context.pool.query("DROP TRIGGER fail_approval_decision_audit_insert ON samp_ai_mapping_approval_decisions");
    await context.pool.query("DROP FUNCTION fail_approval_decision_audit_insert()");
    const rejected = await approvals.rejectRequest(
      rejection.approvalRequestId,
      "atomic-reviewer",
      "Audit insert must be atomic."
    );
    assert.equal(rejected.status, "rejected");
    assert.equal(
      (await approvals.listApprovalDecisions(identity.serverInstanceId, revision.projectId, 10)).length,
      1
    );
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL actor permissions are scoped, idempotent, and revocable", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const grants = new PostgresActorPermissionGrantStore(context.pool);
    const actors = new PostgresActorPermissionResolver(context.pool);
    const reviewers = new PostgresApprovalReviewerResolver(actors);
    const scopeDiscovery = new PostgresMappingHostAdminScopeDiscovery(actors);
    const serverInstanceId = identity.serverInstanceId;
    const actorId = "live-mapping-reviewer";
    const operator = "live-permission-operator";

    const serverGrant = await grants.grantPermission({
      actorId,
      serverInstanceId,
      permission: "mapping.edit",
      grantedBy: operator,
      reason: "Server-wide editor access."
    });
    const hospitalInput = {
      actorId,
      serverInstanceId,
      projectId: "hospital",
      permission: "mapping.approve",
      grantedBy: operator,
      reason: "Hospital reviewer assignment."
    } as const;
    const hospitalGrant = await grants.grantPermission(hospitalInput);
    const hospitalInventoryGrant = await grants.grantPermission({
      ...hospitalInput,
      permission: "mapping.objects.manage",
      reason: "Hospital object inventory review access."
    });
    const [replayOne, replayTwo] = await Promise.all([
      grants.grantPermission(hospitalInput),
      grants.grantPermission(hospitalInput)
    ]);
    assert.equal(replayOne.grantId, hospitalGrant.grantId);
    assert.equal(replayTwo.grantId, hospitalGrant.grantId);
    const discoveredScopes = await scopeDiscovery.listAccessibleProjects(
      { subject: actorId },
      200
    );
    assert.deepEqual(discoveredScopes, [{
      serverInstanceId,
      projectId: "hospital"
    }]);
    await scopeDiscovery.assertCanAccessProject(
      { subject: actorId },
      { serverInstanceId, projectId: "hospital" }
    );
    await assert.rejects(
      () => scopeDiscovery.assertCanAccessProject(
        { subject: actorId },
        { serverInstanceId, projectId: "restricted-project" }
      ),
      { code: "HOST_ADMIN_SCOPE_PERMISSION_DENIED" }
    );
    assert.ok(hospitalInventoryGrant.grantId);

    const airportGrant = await grants.grantPermission({
      actorId,
      serverInstanceId,
      projectId: "airport",
      permission: "mapping.delete",
      grantedBy: operator,
      reason: "Airport cleanup assignment."
    });

    const hospitalActor = await actors.resolve(actorId, serverInstanceId, "hospital");
    assert.deepEqual(hospitalActor.permissions, ["mapping.approve", "mapping.edit", "mapping.objects.manage"]);
    const airportActor = await actors.resolve(actorId, serverInstanceId, "airport");
    assert.deepEqual(airportActor.permissions, ["mapping.delete", "mapping.edit"]);
    const unrelatedServerActor = await actors.resolve(actorId, "another-live-server", "hospital");
    assert.deepEqual(unrelatedServerActor.permissions, []);

    const reviewer = await reviewers.resolve(
      { subject: actorId },
      serverInstanceId,
      "hospital"
    );
    assert.deepEqual(reviewer.permissions, ["mapping.approve", "mapping.edit", "mapping.objects.manage"]);

    await assert.rejects(
      () => grants.revokePermission({
        grantId: hospitalGrant.grantId,
        serverInstanceId: "another-live-server",
        projectId: "hospital",
        revokedBy: operator,
        reason: "Wrong-scope revocation attempt."
      }),
      { code: "ACTOR_PERMISSION_SCOPE_MISMATCH" }
    );
    assert.deepEqual(
      (await actors.resolve(actorId, serverInstanceId, "hospital")).permissions,
      ["mapping.approve", "mapping.edit", "mapping.objects.manage"]
    );

    const revoked = await grants.revokePermission({
      grantId: hospitalGrant.grantId,
      serverInstanceId,
      projectId: "hospital",
      revokedBy: operator,
      reason: "Reviewer assignment ended."
    });
    const revokedReplay = await grants.revokePermission({
      grantId: hospitalGrant.grantId,
      serverInstanceId,
      projectId: "hospital",
      revokedBy: operator,
      reason: "Reviewer assignment ended."
    });
    assert.equal(revoked.revokedBy, operator);
    assert.deepEqual(revokedReplay, revoked);
    assert.deepEqual(
      (await actors.resolve(actorId, serverInstanceId, "hospital")).permissions,
      ["mapping.edit", "mapping.objects.manage"]
    );
    assert.deepEqual(
      await scopeDiscovery.listAccessibleProjects({ subject: actorId }, 200),
      []
    );
    assert.deepEqual(
      (await actors.resolve(actorId, serverInstanceId, "airport")).permissions,
      ["mapping.delete", "mapping.edit"]
    );

    const renewedGrant = await grants.grantPermission({
      ...hospitalInput,
      reason: "Reviewer access restored."
    });
    assert.notEqual(renewedGrant.grantId, hospitalGrant.grantId);
    assert.deepEqual(
      (await actors.resolve(actorId, serverInstanceId, "hospital")).permissions,
      ["mapping.approve", "mapping.edit", "mapping.objects.manage"]
    );
    assert.deepEqual(
      await scopeDiscovery.listAccessibleProjects({ subject: actorId }, 200),
      [{ serverInstanceId, projectId: "hospital" }]
    );

    await assert.rejects(
      () => actors.listProjectScopes(actorId, ["mapping.approve", "mapping.approve"]),
      { code: "ACTOR_PERMISSION_QUERY_INVALID" }
    );
    await assert.rejects(
      () => actors.listProjectScopes(actorId, ["mapping.approve"], 201),
      { code: "ACTOR_PERMISSION_QUERY_INVALID" }
    );

    const eventRows = await context.pool.query(
      "SELECT event_type, COUNT(*)::integer AS count FROM samp_ai_actor_permission_events " +
      "WHERE actor_id = $1 GROUP BY event_type ORDER BY event_type",
      [actorId]
    );
    assert.deepEqual(eventRows.rows, [
      { event_type: "granted", count: 5 },
      { event_type: "revoked", count: 1 }
    ]);
    assert.ok(serverGrant.grantId);
    assert.ok(airportGrant.grantId);
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL permission grant and revocation audit writes are atomic", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const grants = new PostgresActorPermissionGrantStore(context.pool);
    const actors = new PostgresActorPermissionResolver(context.pool);
    const input = {
      actorId: "live-atomic-permission-actor",
      serverInstanceId: identity.serverInstanceId,
      projectId: "hospital",
      permission: "mapping.approve",
      grantedBy: "live-permission-operator",
      reason: "Atomic audit failure injection."
    } as const;

    await context.pool.query(`
      CREATE FUNCTION fail_actor_permission_event_insert()
      RETURNS trigger LANGUAGE plpgsql AS $function_body$
      BEGIN
        RAISE EXCEPTION 'injected actor permission event failure';
      END;
      $function_body$;
      CREATE TRIGGER fail_actor_permission_event_insert
      BEFORE INSERT ON samp_ai_actor_permission_events
      FOR EACH ROW EXECUTE FUNCTION fail_actor_permission_event_insert();
    `);

    await assert.rejects(
      () => grants.grantPermission(input),
      /injected actor permission event failure/
    );
    const grantsAfterFailedInsert = await context.pool.query(
      "SELECT COUNT(*)::integer AS count FROM samp_ai_actor_permission_grants"
    );
    assert.equal(grantsAfterFailedInsert.rows[0]?.count, 0);

    await context.pool.query("DROP TRIGGER fail_actor_permission_event_insert ON samp_ai_actor_permission_events");
    await context.pool.query("DROP FUNCTION fail_actor_permission_event_insert()");
    const grant = await grants.grantPermission(input);

    await context.pool.query(`
      CREATE FUNCTION fail_actor_permission_event_insert()
      RETURNS trigger LANGUAGE plpgsql AS $function_body$
      BEGIN
        RAISE EXCEPTION 'injected actor permission event failure';
      END;
      $function_body$;
      CREATE TRIGGER fail_actor_permission_event_insert
      BEFORE INSERT ON samp_ai_actor_permission_events
      FOR EACH ROW EXECUTE FUNCTION fail_actor_permission_event_insert();
    `);

    await assert.rejects(
      () => grants.revokePermission({
        grantId: grant.grantId,
        serverInstanceId: input.serverInstanceId,
        projectId: input.projectId,
        revokedBy: "live-permission-operator",
        reason: "Revocation audit failure injection."
      }),
      /injected actor permission event failure/
    );
    assert.deepEqual(
      (await actors.resolve(input.actorId, input.serverInstanceId, input.projectId)).permissions,
      ["mapping.approve"]
    );

    await context.pool.query("DROP TRIGGER fail_actor_permission_event_insert ON samp_ai_actor_permission_events");
    await context.pool.query("DROP FUNCTION fail_actor_permission_event_insert()");
    const revoked = await grants.revokePermission({
      grantId: grant.grantId,
      serverInstanceId: input.serverInstanceId,
      projectId: input.projectId,
      revokedBy: "live-permission-operator",
      reason: "Revocation audit failure injection."
    });
    assert.ok(revoked.revokedAt);
    assert.deepEqual(
      (await actors.resolve(input.actorId, input.serverInstanceId, input.projectId)).permissions,
      []
    );
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL autonomy policies prefer project overrides and default safely", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const policies = new PostgresAutonomyPolicyResolver(context.pool);
    const serverInstanceId = "live-autonomy-policy-server";
    const defaultPolicy = await policies.resolve("autonomy-test-actor", serverInstanceId);
    assert.equal(defaultPolicy.mode, "draft_only");
    assert.deepEqual(defaultPolicy.autoAllowedToolIds, []);

    const serverPolicy = await policies.setPolicy({
      serverInstanceId,
      mode: "restricted_automation",
      autoAllowedToolIds: ["mapping.preview", "project.get_context"],
      updatedBy: "live-autonomy-admin",
      reason: "Enable bounded server-wide safe automation."
    });
    assert.equal(serverPolicy.mode, "restricted_automation");
    assert.deepEqual(serverPolicy.autoAllowedToolIds, ["mapping.preview", "project.get_context"]);
    assert.deepEqual(
      await policies.resolve("autonomy-test-actor", serverInstanceId),
      {
        mode: "restricted_automation",
        autoAllowedToolIds: ["mapping.preview", "project.get_context"]
      }
    );
    assert.deepEqual(
      await policies.resolve("autonomy-test-actor", serverInstanceId, "airport"),
      {
        mode: "restricted_automation",
        autoAllowedToolIds: ["mapping.preview", "project.get_context"]
      }
    );

    const projectPolicy = await policies.setPolicy({
      serverInstanceId,
      projectId: "hospital",
      mode: "apply_with_approval",
      autoAllowedToolIds: [],
      updatedBy: "live-autonomy-admin",
      reason: "Hospital changes require explicit approval."
    });
    assert.equal(projectPolicy.mode, "apply_with_approval");
    assert.deepEqual(
      await policies.resolve("autonomy-test-actor", serverInstanceId, "hospital"),
      { mode: "apply_with_approval", autoAllowedToolIds: [] }
    );
    assert.deepEqual(
      await policies.resolve("autonomy-test-actor", serverInstanceId, "airport"),
      {
        mode: "restricted_automation",
        autoAllowedToolIds: ["mapping.preview", "project.get_context"]
      }
    );

    const projectOverride = await policies.setPolicy({
      serverInstanceId,
      projectId: "hospital",
      mode: "observe",
      autoAllowedToolIds: [],
      updatedBy: "live-autonomy-admin",
      reason: "Temporarily pause hospital automation."
    });
    const replay = await policies.setPolicy({
      serverInstanceId,
      projectId: "hospital",
      mode: "observe",
      autoAllowedToolIds: [],
      updatedBy: "live-autonomy-admin",
      reason: "Temporarily pause hospital automation."
    });
    assert.equal(projectOverride.updatedAt, replay.updatedAt);
    assert.deepEqual(
      await policies.resolve("autonomy-test-actor", serverInstanceId, "hospital"),
      { mode: "observe", autoAllowedToolIds: [] }
    );

    const exactProjectPolicy = await policies.getPolicy(serverInstanceId, "hospital");
    const exactServerPolicy = await policies.getPolicy(serverInstanceId);
    assert.equal(exactProjectPolicy?.mode, "observe");
    assert.equal(exactServerPolicy?.mode, "restricted_automation");
    const events = await context.pool.query(
      "SELECT COUNT(*)::integer AS count FROM samp_ai_autonomy_policy_events " +
      "WHERE server_instance_id = $1",
      [serverInstanceId]
    );
    assert.equal(events.rows[0]?.count, 3);
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL autonomy policy changes roll back when audit insertion fails", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const policies = new PostgresAutonomyPolicyResolver(context.pool);
    const serverInstanceId = "live-autonomy-atomic-server";
    await policies.setPolicy({
      serverInstanceId,
      mode: "draft_only",
      autoAllowedToolIds: [],
      updatedBy: "live-autonomy-admin",
      reason: "Initial restrictive policy."
    });

    await context.pool.query(`
      CREATE FUNCTION fail_autonomy_policy_event_insert()
      RETURNS trigger LANGUAGE plpgsql AS $function_body$
      BEGIN
        RAISE EXCEPTION 'injected autonomy policy audit failure';
      END;
      $function_body$;
      CREATE TRIGGER fail_autonomy_policy_event_insert
      BEFORE INSERT ON samp_ai_autonomy_policy_events
      FOR EACH ROW EXECUTE FUNCTION fail_autonomy_policy_event_insert();
    `);

    await assert.rejects(
      () => policies.setPolicy({
        serverInstanceId,
        mode: "observe",
        autoAllowedToolIds: [],
        updatedBy: "live-autonomy-admin",
        reason: "This update must roll back."
      }),
      /injected autonomy policy audit failure/
    );
    assert.deepEqual(
      await policies.resolve("autonomy-test-actor", serverInstanceId),
      { mode: "draft_only", autoAllowedToolIds: [] }
    );
    const storedAfterRollback = await policies.getPolicy(serverInstanceId);
    assert.equal(storedAfterRollback?.reason, "Initial restrictive policy.");

    await context.pool.query("DROP TRIGGER fail_autonomy_policy_event_insert ON samp_ai_autonomy_policy_events");
    await context.pool.query("DROP FUNCTION fail_autonomy_policy_event_insert()");
    const updated = await policies.setPolicy({
      serverInstanceId,
      mode: "observe",
      autoAllowedToolIds: [],
      updatedBy: "live-autonomy-admin",
      reason: "This update is now audited."
    });
    assert.equal(updated.mode, "observe");
    assert.deepEqual(
      await policies.resolve("autonomy-test-actor", serverInstanceId),
      { mode: "observe", autoAllowedToolIds: [] }
    );
    const events = await context.pool.query(
      "SELECT COUNT(*)::integer AS count FROM samp_ai_autonomy_policy_events " +
      "WHERE server_instance_id = $1",
      [serverInstanceId]
    );
    assert.equal(events.rows[0]?.count, 2);
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL audit sink appends scoped tool events and bounds event payloads", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const audit = new PostgresAuditSink(context.pool);
    const started: AuditEvent = {
      event: "tool.started",
      toolId: "mapping.preview.begin_edit",
      actorId: "live-audit-admin",
      serverInstanceId: identity.serverInstanceId,
      projectId: "hospital",
      timestamp: new Date().toISOString(),
      details: { request_id: "live-audit-request-0001" }
    };
    const succeeded: AuditEvent = {
      ...started,
      event: "tool.succeeded",
      timestamp: new Date(Date.now() + 1).toISOString(),
      details: { result: "draft_created", revision_id: randomUUID() }
    };

    await audit.write(started);
    await audit.write(succeeded);

    const rows = await context.pool.query(
      "SELECT audit_id, event, tool_id, actor_id, server_instance_id, project_id, details, recorded_at " +
      "FROM samp_ai_audit_events WHERE server_instance_id = $1 AND project_id = $2 " +
      "ORDER BY event_at, audit_id",
      [identity.serverInstanceId, "hospital"]
    );
    assert.equal(rows.rows.length, 2);
    assert.deepEqual(rows.rows.map((row) => row.event), ["tool.started", "tool.succeeded"]);
    assert.ok(rows.rows.every((row) => typeof row.audit_id === "string"));
    assert.ok(rows.rows.every((row) => row.recorded_at instanceof Date));
    assert.deepEqual(rows.rows[0]?.details, { request_id: "live-audit-request-0001" });

    await assert.rejects(
      () => audit.write({ ...started, details: { oversized: "x".repeat(70 * 1024) } }),
      hasErrorCode("AUDIT_EVENT_TOO_LARGE")
    );
    const count = await context.pool.query("SELECT COUNT(*)::integer AS count FROM samp_ai_audit_events");
    assert.equal(count.rows[0]?.count, 2);
  } finally {
    await context.dispose();
  }
});


test("live PostgreSQL conversations isolate scopes and serialize append batches", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const store = new PostgresAgentConversationStore(context.pool);
    const key = JSON.stringify([identity.serverInstanceId, "mapper-live-01", "project-live-a", "session-live-01"]);
    const otherProject = JSON.stringify([identity.serverInstanceId, "mapper-live-01", "project-live-b", "session-live-01"]);
    const otherActor = JSON.stringify([identity.serverInstanceId, "mapper-live-02", "project-live-a", "session-live-01"]);
    const otherServer = JSON.stringify(["another-live-server", "mapper-live-01", "project-live-a", "session-live-01"]);

    await store.append(key, [
      { role: "user", content: "Initial request" },
      { role: "assistant", content: "Initial response" }
    ]);
    await Promise.all([
      store.append(key, [
        { role: "user", content: "Concurrent request A" },
        { role: "assistant", content: "Concurrent response A" }
      ]),
      store.append(key, [
        { role: "user", content: "Concurrent request B" },
        { role: "assistant", content: "Concurrent response B" }
      ])
    ]);
    await store.append(otherProject, [{ role: "user", content: "Other project request" }]);
    await store.append(otherActor, [{ role: "user", content: "Other actor request" }]);
    await store.append(otherServer, [{ role: "user", content: "Other server request" }]);

    const summaries = await store.listConversations(
      identity.serverInstanceId,
      "mapper-live-01",
      "project-live-a",
      10
    );
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0]?.sessionId, "session-live-01");
    assert.equal(summaries[0]?.title, "Initial request");
    assert.equal(summaries[0]?.messageCount, 6);
    assert.ok(
      summaries[0]?.preview === "Concurrent response A" ||
      summaries[0]?.preview === "Concurrent response B"
    );
    assert.equal(
      (await store.listConversations(identity.serverInstanceId, "mapper-live-01", "project-live-b")).length,
      1
    );
    assert.equal(
      (await store.listConversations(identity.serverInstanceId, "mapper-live-02", "project-live-a")).length,
      1
    );
    assert.equal(
      (await store.listConversations("another-live-server", "mapper-live-01", "project-live-a")).length,
      1
    );
    await assert.rejects(
      () => store.listConversations(identity.serverInstanceId, "mapper-live-01", "project-live-a", 101),
      { code: "CONVERSATION_QUERY_INVALID" }
    );

    const history = await store.load(key);
    assert.equal(history.length, 6);
    assert.deepEqual(history.slice(0, 2).map((message) => message.content), [
      "Initial request",
      "Initial response"
    ]);
    const tail = history.slice(2).map((message) => message.content);
    assert.ok(
      JSON.stringify(tail) === JSON.stringify([
        "Concurrent request A", "Concurrent response A",
        "Concurrent request B", "Concurrent response B"
      ]) ||
      JSON.stringify(tail) === JSON.stringify([
        "Concurrent request B", "Concurrent response B",
        "Concurrent request A", "Concurrent response A"
      ]),
      "concurrent append batches must remain contiguous"
    );

    assert.deepEqual(
      (await store.load(otherProject)).map((message) => message.content),
      ["Other project request"]
    );
    assert.deepEqual(
      (await store.load(otherActor)).map((message) => message.content),
      ["Other actor request"]
    );
    assert.deepEqual(
      (await store.load(otherServer)).map((message) => message.content),
      ["Other server request"]
    );
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL conversations enforce retention and exact-scope deletion", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const store = new PostgresAgentConversationStore(context.pool, { maxStoredMessages: 3 });
    const key = JSON.stringify([identity.serverInstanceId, "mapper-retention-01", "project-retention", "session-retention"]);
    const otherKey = JSON.stringify([identity.serverInstanceId, "mapper-retention-01", "project-retention-other", "session-retention"]);
    await store.append(key, [
      { role: "user", content: "old-1" },
      { role: "assistant", content: "old-2" },
      { role: "user", content: "keep-1" },
      { role: "assistant", content: "keep-2" }
    ]);
    await store.append(otherKey, [{ role: "user", content: "other-project" }]);

    assert.deepEqual(
      (await store.load(key)).map((message) => message.content),
      ["old-2", "keep-1", "keep-2"]
    );
    await store.clear(key);
    assert.deepEqual(await store.load(key), []);
    assert.deepEqual(
      (await store.load(otherKey)).map((message) => message.content),
      ["other-project"]
    );
  } finally {
    await context.dispose();
  }
});


test("live PostgreSQL provider budgets reserve atomically across concurrent requests and settle usage", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const budgets = new PostgresProviderUsageBudgetStore(context.pool);
    const scope = {
      serverInstanceId: identity.serverInstanceId,
      actorId: "usage-budget-actor",
      projectId: "usage-budget-project",
      providerId: "openai",
      modelId: "budget-test-model"
    };
    await budgets.setPolicy({
      ...scope,
      maxInputTokensPerRequest: 100,
      maxOutputTokensPerRequest: 50,
      dailyTokenLimit: 100,
      monthlyTokenLimit: 150,
      inputCostMicrosPerMillionTokens: 1_000_000,
      cachedInputCostMicrosPerMillionTokens: 500_000,
      outputCostMicrosPerMillionTokens: 2_000_000,
      dailyCostLimitMicros: 1000,
      monthlyCostLimitMicros: 2000,
      updatedBy: "usage-admin",
      reason: "Integration test budget."
    });

    const requests = await Promise.allSettled([
      budgets.reserve({
        ...scope,
        requestId: randomUUID(),
        estimatedInputTokens: 80,
        maxOutputTokens: 20
      }),
      budgets.reserve({
        ...scope,
        requestId: randomUUID(),
        estimatedInputTokens: 80,
        maxOutputTokens: 20
      })
    ]);
    const successful = requests.filter((item) => item.status === "fulfilled");
    const rejected = requests.filter((item) => item.status === "rejected");
    assert.equal(successful.length, 1, "one concurrent reservation should fit the 100-token daily cap");
    assert.equal(rejected.length, 1, "the concurrent reservation should observe the locked daily cap");
    if (rejected[0]?.status === "rejected") {
      assert.equal(
        (rejected[0].reason as { code?: string }).code,
        "PROVIDER_USAGE_TOKEN_BUDGET_EXCEEDED"
      );
    }

    const reservation = successful[0];
    assert.ok(reservation && reservation.status === "fulfilled");
    const settled = await budgets.settle(reservation.value.reservationId, {
      inputTokens: 20,
      outputTokens: 10,
      cachedInputTokens: 5
    });
    assert.equal(settled.usageReported, true);
    assert.equal(settled.exceededReservation, false);
    assert.equal(settled.costMicros, 38);

    const usage = await budgets.getUsage(scope);
    const daily = usage.find((period) => period.period === "day");
    const monthly = usage.find((period) => period.period === "month");
    assert.ok(daily);
    assert.ok(monthly);
    assert.equal(daily.inputTokensUsed, 20);
    assert.equal(daily.outputTokensUsed, 10);
    assert.equal(daily.tokensReserved, 0);
    assert.equal(daily.costMicrosUsed, 38);
    assert.equal(daily.costMicrosReserved, 0);
    assert.deepEqual(
      [monthly.inputTokensUsed, monthly.outputTokensUsed, monthly.tokensReserved],
      [20, 10, 0]
    );

    const released = await budgets.reserve({
      ...scope,
      requestId: randomUUID(),
      estimatedInputTokens: 20,
      maxOutputTokens: 10
    });
    await budgets.release(released.reservationId);
    const afterRelease = await budgets.getUsage(scope);
    assert.equal(afterRelease.find((period) => period.period === "day")?.tokensReserved, 0);

    const isolatedScope = { ...scope, projectId: "usage-budget-other-project" };
    await budgets.setPolicy({
      ...isolatedScope,
      maxInputTokensPerRequest: 20,
      maxOutputTokensPerRequest: 10,
      dailyTokenLimit: 30,
      inputCostMicrosPerMillionTokens: 0,
      cachedInputCostMicrosPerMillionTokens: 0,
      outputCostMicrosPerMillionTokens: 0,
      updatedBy: "usage-admin",
      reason: "Separate project budget."
    });
    const isolatedReservation = await budgets.reserve({
      ...isolatedScope,
      requestId: randomUUID(),
      estimatedInputTokens: 20,
      maxOutputTokens: 10
    });
    await budgets.release(isolatedReservation.reservationId);
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL provider budgets charge the full reservation when usage metadata is unavailable", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const budgets = new PostgresProviderUsageBudgetStore(context.pool);
    const scope = {
      serverInstanceId: identity.serverInstanceId,
      actorId: "usage-fallback-actor",
      projectId: "usage-fallback-project",
      providerId: "local-provider",
      modelId: "local-model"
    };
    await budgets.setPolicy({
      ...scope,
      maxInputTokensPerRequest: 100,
      maxOutputTokensPerRequest: 50,
      dailyTokenLimit: 100,
      inputCostMicrosPerMillionTokens: 1_000_000,
      cachedInputCostMicrosPerMillionTokens: 1_000_000,
      outputCostMicrosPerMillionTokens: 2_000_000,
      updatedBy: "usage-admin",
      reason: "Fallback accounting test."
    });
    const reservation = await budgets.reserve({
      ...scope,
      requestId: randomUUID(),
      estimatedInputTokens: 30,
      maxOutputTokens: 10
    });
    const settlement = await budgets.settle(reservation.reservationId);
    assert.equal(settlement.inputTokens, 30);
    assert.equal(settlement.outputTokens, 10);
    assert.equal(settlement.costMicros, 50);
    assert.equal(settlement.usageReported, false);

    const replay = await budgets.settle(reservation.reservationId);
    assert.deepEqual(replay, settlement);
    await assert.rejects(
      () => budgets.release(reservation.reservationId),
      hasErrorCode("PROVIDER_USAGE_RESERVATION_FINALIZED")
    );

    const usage = await budgets.getUsage(scope);
    const daily = usage.find((period) => period.period === "day");
    assert.ok(daily);
    assert.equal(daily.inputTokensUsed, 30);
    assert.equal(daily.outputTokensUsed, 10);
    assert.equal(daily.costMicrosUsed, 50);
    assert.equal(daily.tokensReserved, 0);
  } finally {
    await context.dispose();
  }
});


test("live PostgreSQL provider budget policy changes create append-only snapshots atomically", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const budgets = new PostgresProviderUsageBudgetStore(context.pool);
    const scope = {
      serverInstanceId: identity.serverInstanceId,
      actorId: "usage-admin-audit-actor",
      projectId: "usage-admin-audit-project",
      providerId: "openai",
      modelId: "audit-test-model"
    };
    const initialInput = {
      ...scope,
      maxInputTokensPerRequest: 100,
      maxOutputTokensPerRequest: 40,
      dailyTokenLimit: 1000,
      inputCostMicrosPerMillionTokens: 1_000_000,
      cachedInputCostMicrosPerMillionTokens: 500_000,
      outputCostMicrosPerMillionTokens: 2_000_000,
      updatedBy: "trusted-budget-admin",
      reason: "Initial budget configuration."
    };
    const first = await budgets.setPolicy(initialInput);
    let events = await budgets.listPolicyEvents(scope, 20);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.previousPolicy, undefined);
    assert.equal(events[0]?.nextPolicy.maxInputTokensPerRequest, 100);
    assert.equal(events[0]?.changedBy, "trusted-budget-admin");

    const replay = await budgets.setPolicy(initialInput);
    assert.equal(replay.policyId, first.policyId);
    assert.equal((await budgets.listPolicyEvents(scope, 20)).length, 1, "unchanged policy must not append a duplicate event");

    const updateInput = {
      ...initialInput,
      maxInputTokensPerRequest: 80,
      dailyTokenLimit: 800,
      reason: "Reduce the daily provider budget."
    };
    await budgets.setPolicy(updateInput);
    events = await budgets.listPolicyEvents(scope, 20);
    assert.equal(events.length, 2);
    const updateEvent = events[0];
    assert.ok(updateEvent);
    assert.equal(updateEvent.previousPolicy?.maxInputTokensPerRequest, 100);
    assert.equal(updateEvent.previousPolicy?.dailyTokenLimit, 1000);
    assert.equal(updateEvent.nextPolicy.maxInputTokensPerRequest, 80);
    assert.equal(updateEvent.nextPolicy.dailyTokenLimit, 800);

    await context.pool.query(`
      CREATE FUNCTION fail_provider_budget_policy_event_insert()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'injected provider budget policy audit failure';
      END;
      $$
    `);
    await context.pool.query(`
      CREATE TRIGGER fail_provider_budget_policy_event_insert
      BEFORE INSERT ON samp_ai_provider_usage_policy_events
      FOR EACH ROW EXECUTE FUNCTION fail_provider_budget_policy_event_insert();
    `);

    await assert.rejects(
      () => budgets.setPolicy({
        ...updateInput,
        maxInputTokensPerRequest: 60,
        reason: "This write must roll back with the failed audit insert."
      }),
      /injected provider budget policy audit failure/
    );
    const afterFailure = await budgets.getPolicy(scope);
    assert.ok(afterFailure);
    assert.equal(afterFailure.maxInputTokensPerRequest, 80);
    assert.equal((await budgets.listPolicyEvents(scope, 20)).length, 2);

    await context.pool.query(
      "DROP TRIGGER fail_provider_budget_policy_event_insert ON samp_ai_provider_usage_policy_events"
    );
    await context.pool.query("DROP FUNCTION fail_provider_budget_policy_event_insert()");
  } finally {
    await context.dispose();
  }
});


test("live PostgreSQL conversation turn locks coordinate separate store instances and support cancellation", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const firstStore = new PostgresAgentConversationStore(context.pool);
    const secondStore = new PostgresAgentConversationStore(context.pool);
    const key = JSON.stringify([identity.serverInstanceId, "turn-lock-actor", "turn-lock-project", "turn-lock-session"]);

    const first = await firstStore.acquireTurn(key);
    let secondAcquired = false;
    const secondPromise = secondStore.acquireTurn(key).then((lock) => {
      secondAcquired = true;
      return lock;
    });

    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(secondAcquired, false, "a second store instance must wait for the same conversation lock");
    await first.release();
    const second = await secondPromise;
    assert.equal(secondAcquired, true);
    await second.release();

    const held = await firstStore.acquireTurn(key);
    const controller = new AbortController();
    const waiting = secondStore.acquireTurn(key, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 50));
    controller.abort();
    await assert.rejects(
      waiting,
      (error: unknown) =>
        error instanceof Error &&
        "code" in error &&
        error.code === "CONVERSATION_TURN_LOCK_CANCELLED"
    );
    await held.release();

    // The cancelled waiter must not retain the connection or poison the next lock acquisition.
    const afterAbort = await secondStore.acquireTurn(key);
    await afterAbort.release();
  } finally {
    await context.dispose();
  }
});


test("live PostgreSQL mapping templates enforce scoped immutable revisions, publication, and deprecation", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const store = new PostgresMappingTemplateStore(context.pool);
    const scope = {
      serverInstanceId: identity.serverInstanceId,
      projectId: "template-project"
    };
    const template = {
      templateId: "hospital-entry",
      name: "Hospital Entry",
      version: "1.0.0",
      description: "Original entrance group.",
      source: {
        name: "Server mapping team",
        license: "Project-owned template"
      },
      entries: [
        {
          key: "left-pillar",
          modelId: 19377,
          offset: { x: -1, y: 0, z: 0 }
        },
        {
          key: "right-pillar",
          modelId: 19378,
          offset: { x: 1, y: 0, z: 0 }
        }
      ]
    };

    const first = await store.createRevision({
      ...scope,
      template,
      sourceRequestId: "template-create-live-0001",
      createdBy: "template-admin",
      reason: "Initial template submission."
    });
    const replay = await store.createRevision({
      ...scope,
      template,
      sourceRequestId: "template-create-live-0001",
      createdBy: "template-admin",
      reason: "Initial template submission."
    });
    assert.equal(replay.revisionId, first.revisionId);
    assert.equal(replay.contentHash, first.contentHash);
    await assert.rejects(
      () => store.createRevision({
        ...scope,
        template: { ...template, description: "Conflicting content for the same source request." },
        sourceRequestId: "template-create-live-0001",
        createdBy: "template-admin",
        reason: "Conflicting replay."
      }),
      hasErrorCode("MAPPING_TEMPLATE_IDEMPOTENCY_CONFLICT")
    );
    await assert.rejects(
      () => store.getTemplate("hospital-entry"),
      hasErrorCode("MAPPING_TEMPLATE_SCOPE_REQUIRED")
    );
    await assert.rejects(
      () => store.createRevision({
        ...scope,
        template: { ...template, templateId: "unrelated-template" },
        parentRevisionId: first.revisionId,
        sourceRequestId: "template-cross-scope-parent-0001",
        createdBy: "template-admin",
        reason: "Cross-template parent must be rejected."
      }),
      hasErrorCode("MAPPING_TEMPLATE_PARENT_NOT_FOUND")
    );
    assert.equal(await store.getTemplate("hospital-entry", scope), undefined, "unpublished templates must not be visible to the runtime catalog");

    const second = await store.createRevision({
      ...scope,
      template: {
        ...template,
        version: "1.1.0",
        description: "Revised entrance group."
      },
      parentRevisionId: first.revisionId,
      sourceRequestId: "template-create-live-0002",
      createdBy: "template-admin",
      reason: "Add revised layout."
    });
    assert.equal(second.parentRevisionId, first.revisionId);
    assert.notEqual(second.contentHash, first.contentHash);

    const wrongProject = await store.getTemplate("hospital-entry", {
      ...scope,
      projectId: "another-project"
    });
    assert.equal(wrongProject, undefined, "template lookup must isolate project scope");

    await store.publishRevision(
      scope,
      "hospital-entry",
      first.revisionId,
      "template-admin",
      "Publish initial reviewed version."
    );
    const publishedFirst = await store.getTemplate("hospital-entry", scope);
    assert.equal(publishedFirst?.version, "1.0.0");

    await store.publishRevision(
      scope,
      "hospital-entry",
      second.revisionId,
      "template-admin",
      "Publish revised reviewed version."
    );
    const publishedSecond = await store.getTemplate("hospital-entry", scope);
    assert.equal(publishedSecond?.version, "1.1.0");

    // Replaying the current publication is idempotent and creates no extra event.
    await store.publishRevision(
      scope,
      "hospital-entry",
      second.revisionId,
      "template-admin",
      "Publish revised reviewed version."
    );
    assert.equal((await store.listEvents(scope, "hospital-entry", 20)).length, 4);

    const history = await store.listRevisions(scope, "hospital-entry", 20);
    assert.deepEqual(history.map((item) => item.version), ["1.1.0", "1.0.0"]);
    assert.equal((await store.getRevision(scope, "hospital-entry", first.revisionId))?.template.name, "Hospital Entry");

    await store.deprecateTemplate(
      scope,
      "hospital-entry",
      "template-admin",
      "Retire this template."
    );
    assert.equal(await store.getTemplate("hospital-entry", scope), undefined);
    assert.equal((await store.listRevisions(scope, "hospital-entry", 20)).length, 2);

    // Deprecation replay is a no-op; it must not add another audit event.
    await store.deprecateTemplate(
      scope,
      "hospital-entry",
      "template-admin",
      "Retire this template."
    );
    const events = await store.listEvents(scope, "hospital-entry", 20);
    assert.equal(events.length, 5);
    assert.deepEqual(
      events.map((event) => event.type),
      ["deprecated", "published", "published", "revision_created", "revision_created"]
    );
    assert.ok(events.every((event) => event.changedBy === "template-admin"));

    // The content hash detects tampering even if a privileged database user edits the JSONB column.
    await context.pool.query(
      "UPDATE samp_ai_mapping_template_revisions " +
      "SET template_data = jsonb_set(template_data, '{description}', '\"tampered\"'::jsonb) " +
      "WHERE revision_id = $1::uuid",
      [first.revisionId]
    );
    await assert.rejects(
      () => store.getRevision(scope, "hospital-entry", first.revisionId),
      hasErrorCode("MAPPING_TEMPLATE_HASH_MISMATCH")
    );
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL template revision creation and audit insertion roll back atomically", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const store = new PostgresMappingTemplateStore(context.pool);
    const template = {
      templateId: "rollback-template",
      name: "Rollback Template",
      version: "1.0.0",
      source: { name: "Test", license: "Test-only" },
      entries: [{
        key: "object",
        modelId: 19377,
        offset: { x: 0, y: 1, z: 0 }
      }]
    };

    await context.pool.query(`
      CREATE FUNCTION fail_mapping_template_event_insert()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'injected mapping template audit failure';
      END;
      $$
    `);
    await context.pool.query(`
      CREATE TRIGGER fail_mapping_template_event_insert
      BEFORE INSERT ON samp_ai_mapping_template_events
      FOR EACH ROW EXECUTE FUNCTION fail_mapping_template_event_insert();
    `);

    await assert.rejects(
      () => store.createRevision({
        serverInstanceId: identity.serverInstanceId,
        projectId: "template-rollback-project",
        template,
        sourceRequestId: "template-create-rollback-0001",
        createdBy: "template-admin",
        reason: "This creation must roll back."
      }),
      /injected mapping template audit failure/
    );

    const series = await context.pool.query(
      "SELECT 1 FROM samp_ai_mapping_templates WHERE server_instance_id = $1 AND project_id = $2 AND template_key = $3",
      [identity.serverInstanceId, "template-rollback-project", "rollback-template"]
    );
    assert.equal(series.rows.length, 0, "template series must roll back with the failed audit insert");

    await context.pool.query(
      "DROP TRIGGER fail_mapping_template_event_insert ON samp_ai_mapping_template_events"
    );
    await context.pool.query("DROP FUNCTION fail_mapping_template_event_insert()");
  } finally {
    await context.dispose();
  }
});


test("live PostgreSQL server object inventory tracks create, destroy, restore, and unknown outcomes", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const revision = await createLiveMappingRevision(
      context,
      "inventory-mapping-revision-0001",
      liveMappingDraft
    );
    const inventory = new PostgresMappingServerObjectInventoryStore(context.pool);
    const scope = {
      serverInstanceId: identity.serverInstanceId,
      projectId: liveMappingDraft.projectId
    };
    const createRequest = {
      ...scope,
      objectId: liveMappingDraft.objectId,
      operationId: "inventory-create-request-0001",
      actorId: "inventory-admin",
      reason: "Persist object intent before adapter dispatch.",
      revisionId: revision.revisionId,
      snapshot: {
        objectId: liveMappingDraft.objectId,
        modelId: liveMappingDraft.modelId,
        position: liveMappingDraft.position,
        rotation: liveMappingDraft.rotation,
        interiorId: liveMappingDraft.interiorId,
        virtualWorldId: liveMappingDraft.virtualWorldId
      }
    };

    const pending = await inventory.requestCreate(createRequest);
    assert.equal(pending.status, "create_pending");
    assert.equal(pending.runtimeObjectId, undefined);
    assert.equal(pending.revisionId, revision.revisionId);

    const replay = await inventory.requestCreate(createRequest);
    assert.equal(replay.status, "create_pending");
    assert.equal((await inventory.listEvents(scope, liveMappingDraft.objectId, 20)).length, 1);

    await assert.rejects(
      () => inventory.requestCreate({
        ...createRequest,
        snapshot: {
          ...createRequest.snapshot,
          position: { x: 999, y: 202, z: 5 }
        }
      }),
      hasErrorCode("MAPPING_OBJECT_INVENTORY_IDEMPOTENCY_CONFLICT")
    );

    const active = await inventory.recordCreated({
      ...scope,
      objectId: liveMappingDraft.objectId,
      operationId: "inventory-create-result-0001",
      actorId: "inventory-worker",
      reason: "Adapter confirmed CreateObject.",
      runtimeObjectId: 75
    });
    assert.equal(active.status, "active");
    assert.equal(active.runtimeObjectId, 75);
    assert.equal(active.generation, 0);

    const destroyPending = await inventory.requestDestroy({
      ...scope,
      objectId: liveMappingDraft.objectId,
      operationId: "inventory-destroy-request-0001",
      actorId: "inventory-admin",
      reason: "Request server object removal."
    });
    assert.equal(destroyPending.status, "destroy_pending");
    assert.equal(destroyPending.runtimeObjectId, 75);

    const uncertain = await inventory.markOutcomeUnknown({
      ...scope,
      objectId: liveMappingDraft.objectId,
      operationId: "inventory-destroy-unknown-0001",
      actorId: "inventory-worker",
      reason: "Worker lease expired after dispatch; native outcome is unknown."
    });
    assert.equal(uncertain.status, "outcome_unknown");
    assert.equal(uncertain.unknownFromStatus, "destroy_pending");
    assert.equal(uncertain.runtimeObjectId, 75, "unknown destroy must retain the last known runtime ID");

    await assert.rejects(
      () => inventory.recordDestroyed({
        ...scope,
        objectId: liveMappingDraft.objectId,
        operationId: "inventory-premature-destroyed-0001",
        actorId: "inventory-worker",
        reason: "This transition must not skip reconciliation."
      }),
      hasErrorCode("MAPPING_OBJECT_INVENTORY_TRANSITION_INVALID")
    );

    const reconciled = await inventory.reconcileUnknown({
      ...scope,
      objectId: liveMappingDraft.objectId,
      operationId: "inventory-reconcile-active-0001",
      actorId: "inventory-reviewer",
      reason: "Runtime inspection confirmed the object still exists.",
      resolvedStatus: "active",
      runtimeObjectId: 75
    });
    assert.equal(reconciled.status, "active");
    assert.equal(reconciled.runtimeObjectId, 75);

    const secondDestroyRequest = await inventory.requestDestroy({
      ...scope,
      objectId: liveMappingDraft.objectId,
      operationId: "inventory-destroy-request-0002",
      actorId: "inventory-admin",
      reason: "Retry removal after reconciliation."
    });
    assert.equal(secondDestroyRequest.status, "destroy_pending");
    const destroyed = await inventory.recordDestroyed({
      ...scope,
      objectId: liveMappingDraft.objectId,
      operationId: "inventory-destroyed-0001",
      actorId: "inventory-worker",
      reason: "Adapter confirmed DestroyObject."
    });
    assert.equal(destroyed.status, "destroyed");
    assert.equal(destroyed.runtimeObjectId, undefined);

    const restorePending = await inventory.requestRestore({
      ...scope,
      objectId: liveMappingDraft.objectId,
      operationId: "inventory-restore-request-0001",
      actorId: "inventory-admin",
      reason: "Recreate object from its immutable revision snapshot."
    });
    assert.equal(restorePending.status, "restore_pending");

    const restored = await inventory.recordRestored({
      ...scope,
      objectId: liveMappingDraft.objectId,
      operationId: "inventory-restored-0001",
      actorId: "inventory-worker",
      reason: "Adapter confirmed recreation from snapshot.",
      runtimeObjectId: 101
    });
    assert.equal(restored.status, "active");
    assert.equal(restored.runtimeObjectId, 101);
    assert.equal(restored.generation, 1);
    assert.deepEqual(restored.snapshot, createRequest.snapshot);

    const otherProject = await inventory.getObject({
      ...scope,
      projectId: "another-project"
    }, liveMappingDraft.objectId);
    assert.equal(otherProject, undefined);
    assert.equal((await inventory.listObjects(scope, "active", 10)).length, 1);

    const events = await inventory.listEvents(scope, liveMappingDraft.objectId, 30);
    assert.deepEqual(events.map((event) => event.operationKind), [
      "restored",
      "restore_requested",
      "destroyed",
      "destroy_requested",
      "reconciled",
      "outcome_unknown",
      "destroy_requested",
      "created",
      "create_requested"
    ]);
    assert.ok(events.every((event) => event.revisionId === revision.revisionId));
    assert.ok(events.every((event) => event.snapshot.objectId === liveMappingDraft.objectId));

    // Snapshot hashes detect privileged edits to the inventory JSONB record.
    await context.pool.query(
      "UPDATE samp_ai_mapping_server_objects " +
      "SET snapshot_data = jsonb_set(snapshot_data, '{position,x}', '777'::jsonb) " +
      "WHERE server_instance_id = $1 AND project_id = $2 AND object_id = $3",
      [scope.serverInstanceId, scope.projectId, liveMappingDraft.objectId]
    );
    await assert.rejects(
      () => inventory.getObject(scope, liveMappingDraft.objectId),
      hasErrorCode("MAPPING_OBJECT_INVENTORY_HASH_MISMATCH")
    );
  } finally {
    await context.dispose();
  }
});


test("live PostgreSQL restart observation invalidates runtime handles and fences pending operations", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const inventory = new PostgresMappingServerObjectInventoryStore(context.pool);
    const scope = {
      serverInstanceId: identity.serverInstanceId,
      projectId: liveMappingDraft.projectId
    };
    const makeRevisionContent = (objectId: string): MappingDraftContent => ({ ...liveMappingDraft, objectId });
    const makeSnapshot = (objectId: string) => ({
      objectId,
      modelId: liveMappingDraft.modelId,
      position: liveMappingDraft.position,
      rotation: liveMappingDraft.rotation,
      interiorId: liveMappingDraft.interiorId,
      virtualWorldId: liveMappingDraft.virtualWorldId
    });
    const activeSnapshot = makeSnapshot("restart-active-object");
    const pendingSnapshot = makeSnapshot("restart-create-pending-object");
    const destroyingSnapshot = makeSnapshot("restart-destroy-pending-object");
    const unknownSnapshot = makeSnapshot("restart-already-unknown-object");

    const activeRevision = await createLiveMappingRevision(context, "restart-active-revision-0001", makeRevisionContent(activeSnapshot.objectId));
    const pendingRevision = await createLiveMappingRevision(context, "restart-create-pending-revision-0001", makeRevisionContent(pendingSnapshot.objectId));
    const destroyingRevision = await createLiveMappingRevision(context, "restart-destroy-pending-revision-0001", makeRevisionContent(destroyingSnapshot.objectId));
    const unknownRevision = await createLiveMappingRevision(context, "restart-already-unknown-revision-0001", makeRevisionContent(unknownSnapshot.objectId));

    await inventory.requestCreate({
      ...scope, objectId: activeSnapshot.objectId, operationId: "restart-active-create-0001",
      actorId: "restart-admin", reason: "Create active inventory fixture.",
      revisionId: activeRevision.revisionId, snapshot: activeSnapshot
    });
    await inventory.recordCreated({
      ...scope, objectId: activeSnapshot.objectId, operationId: "restart-active-result-0001",
      actorId: "restart-worker", reason: "Adapter confirmed native creation.", runtimeObjectId: 75
    });

    await inventory.requestCreate({
      ...scope, objectId: pendingSnapshot.objectId, operationId: "restart-pending-create-0001",
      actorId: "restart-admin", reason: "Create pending inventory fixture.",
      revisionId: pendingRevision.revisionId, snapshot: pendingSnapshot
    });

    await inventory.requestCreate({
      ...scope, objectId: destroyingSnapshot.objectId, operationId: "restart-destroying-create-0001",
      actorId: "restart-admin", reason: "Create object for destroy-pending fixture.",
      revisionId: destroyingRevision.revisionId, snapshot: destroyingSnapshot
    });
    await inventory.recordCreated({
      ...scope, objectId: destroyingSnapshot.objectId, operationId: "restart-destroying-result-0001",
      actorId: "restart-worker", reason: "Adapter confirmed native creation.", runtimeObjectId: 91
    });
    await inventory.requestDestroy({
      ...scope, objectId: destroyingSnapshot.objectId, operationId: "restart-destroying-request-0001",
      actorId: "restart-admin", reason: "Begin destroy operation before simulated restart."
    });

    await inventory.requestCreate({
      ...scope, objectId: unknownSnapshot.objectId, operationId: "restart-unknown-create-0001",
      actorId: "restart-admin", reason: "Create object for already-unknown fixture.",
      revisionId: unknownRevision.revisionId, snapshot: unknownSnapshot
    });
    await inventory.recordCreated({
      ...scope, objectId: unknownSnapshot.objectId, operationId: "restart-unknown-created-0001",
      actorId: "restart-worker", reason: "Adapter confirmed native creation.", runtimeObjectId: 110
    });
    await inventory.requestDestroy({
      ...scope, objectId: unknownSnapshot.objectId, operationId: "restart-unknown-destroy-0001",
      actorId: "restart-admin", reason: "Start removal before making result unknown."
    });
    await inventory.markOutcomeUnknown({
      ...scope, objectId: unknownSnapshot.objectId, operationId: "restart-unknown-mark-0001",
      actorId: "restart-worker", reason: "Destroy outcome could not be confirmed."
    });

    const restartInput = {
      ...scope,
      runtimeInstanceId: "7b3b0dc6-5370-4c09-aab3-4d88a05b4f90",
      actorId: "restart-reviewer",
      reason: "Host verified a new game-server process incarnation."
    };
    const observed = await inventory.recordServerRestart(restartInput);
    assert.equal(observed.replayed, false);
    assert.deepEqual(observed.missingObjectIds, ["restart-active-object"]);
    assert.deepEqual(observed.uncertainObjectIds, [
      "restart-already-unknown-object",
      "restart-create-pending-object",
      "restart-destroy-pending-object"
    ]);

    const activeAfterRestart = await inventory.getObject(scope, activeSnapshot.objectId);
    assert.equal(activeAfterRestart?.status, "missing_after_restart");
    assert.equal(activeAfterRestart?.runtimeObjectId, undefined);

    const pendingAfterRestart = await inventory.getObject(scope, pendingSnapshot.objectId);
    assert.equal(pendingAfterRestart?.status, "outcome_unknown");
    assert.equal(pendingAfterRestart?.unknownFromStatus, "create_pending");
    assert.equal(pendingAfterRestart?.runtimeObjectId, undefined);

    const destroyingAfterRestart = await inventory.getObject(scope, destroyingSnapshot.objectId);
    assert.equal(destroyingAfterRestart?.status, "outcome_unknown");
    assert.equal(destroyingAfterRestart?.unknownFromStatus, "destroy_pending");
    assert.equal(destroyingAfterRestart?.runtimeObjectId, undefined);

    const unknownAfterRestart = await inventory.getObject(scope, unknownSnapshot.objectId);
    assert.equal(unknownAfterRestart?.status, "outcome_unknown");
    assert.equal(unknownAfterRestart?.unknownFromStatus, "destroy_pending");
    assert.equal(unknownAfterRestart?.runtimeObjectId, undefined);

    const activeEvents = await inventory.listEvents(scope, activeSnapshot.objectId, 10);
    assert.equal(activeEvents[0]?.operationKind, "server_restart_observed");
    assert.equal(activeEvents[0]?.previousStatus, "active");
    assert.equal(activeEvents[0]?.nextStatus, "missing_after_restart");
    assert.equal(activeEvents[0]?.runtimeObjectId, 75,
      "the old handle is retained only in immutable audit history");
    const unknownEvents = await inventory.listEvents(scope, unknownSnapshot.objectId, 10);
    assert.equal(unknownEvents[0]?.operationKind, "server_restart_observed");
    assert.equal(unknownEvents[0]?.runtimeObjectId, 110);

    const replay = await inventory.recordServerRestart(restartInput);
    assert.equal(replay.replayed, true);
    assert.deepEqual(replay.missingObjectIds, observed.missingObjectIds);
    assert.deepEqual(replay.uncertainObjectIds, observed.uncertainObjectIds);
    await assert.rejects(
      () => inventory.recordServerRestart({ ...restartInput, reason: "Changed metadata for the same boot ID." }),
      hasErrorCode("MAPPING_OBJECT_INVENTORY_RESTART_IDEMPOTENCY_CONFLICT")
    );

    // A fresh active row proves a failed restart audit insert rolls back current state changes.
    const rollbackSnapshot = makeSnapshot("restart-rollback-object");
    const rollbackRevision = await createLiveMappingRevision(context, "restart-rollback-revision-0001", makeRevisionContent(rollbackSnapshot.objectId));
    await inventory.requestCreate({
      ...scope, objectId: rollbackSnapshot.objectId, operationId: "restart-rollback-create-0001",
      actorId: "restart-admin", reason: "Create rollback test object.",
      revisionId: rollbackRevision.revisionId, snapshot: rollbackSnapshot
    });
    await inventory.recordCreated({
      ...scope, objectId: rollbackSnapshot.objectId, operationId: "restart-rollback-result-0001",
      actorId: "restart-worker", reason: "Adapter confirmed native creation.", runtimeObjectId: 150
    });

    await context.pool.query(`
      CREATE FUNCTION fail_mapping_restart_audit_insert()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.operation_kind = 'server_restart_observed' THEN
          RAISE EXCEPTION 'injected server restart audit failure';
        END IF;
        RETURN NEW;
      END;
      $$;
    `);
    await context.pool.query(`
      CREATE TRIGGER fail_mapping_restart_audit_insert
      BEFORE INSERT ON samp_ai_mapping_server_object_events
      FOR EACH ROW EXECUTE FUNCTION fail_mapping_restart_audit_insert();
    `);
    const failedRuntimeId = "adf85c64-a24d-4d57-9be7-cf8c4c788fc9";
    await assert.rejects(
      () => inventory.recordServerRestart({
        ...scope, runtimeInstanceId: failedRuntimeId,
        actorId: "restart-reviewer", reason: "This simulated restart must roll back atomically."
      }),
      /injected server restart audit failure/
    );
    const rollbackState = await inventory.getObject(scope, rollbackSnapshot.objectId);
    assert.equal(rollbackState?.status, "active");
    assert.equal(rollbackState?.runtimeObjectId, 150);
    assert.equal((await context.pool.query(
      "SELECT 1 FROM samp_ai_mapping_server_restart_events WHERE runtime_instance_id = $1::uuid",
      [failedRuntimeId]
    )).rows.length, 0);
    await context.pool.query("DROP TRIGGER fail_mapping_restart_audit_insert ON samp_ai_mapping_server_object_events");
    await context.pool.query("DROP FUNCTION fail_mapping_restart_audit_insert()");
  } finally {
    await context.dispose();
  }
});


test("live PostgreSQL approved recreation only transitions missing-after-restart objects and persists receipt evidence", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const inventory = new PostgresMappingServerObjectInventoryStore(context.pool);
    const scope = {
      serverInstanceId: identity.serverInstanceId,
      projectId: liveMappingDraft.projectId
    };
    const snapshot = {
      objectId: "approved-recreation-live-object",
      modelId: liveMappingDraft.modelId,
      position: liveMappingDraft.position,
      rotation: liveMappingDraft.rotation,
      interiorId: 0,
      virtualWorldId: 0
    };
    const revision = await createLiveMappingRevision(
      context,
      "approved-recreation-live-revision-0001",
      { ...liveMappingDraft, objectId: snapshot.objectId }
    );
    await inventory.requestCreate({
      ...scope, objectId: snapshot.objectId, operationId: "approved-recreation-create-0001",
      actorId: "recreation-admin", reason: "Create recreation integration fixture.",
      revisionId: revision.revisionId, snapshot
    });
    await inventory.recordCreated({
      ...scope, objectId: snapshot.objectId, operationId: "approved-recreation-created-0001",
      actorId: "recreation-worker", reason: "Adapter confirmed original object creation.",
      runtimeObjectId: 71
    });
    await inventory.recordServerRestart({
      ...scope,
      runtimeInstanceId: "4a0c0b98-8d42-4bd2-923f-7e3e3ef19dc5",
      actorId: "recreation-host",
      reason: "Host verified a new full game-server process."
    });
    assert.equal((await inventory.getObject(scope, snapshot.objectId))?.status, "missing_after_restart");

    const recreateInput = {
      ...scope,
      objectId: snapshot.objectId,
      operationId: "approved-recreation-request-0001",
      actorId: "recreation-reviewer",
      reason: "Recreate the approved object after full server restart.",
      approvalRequestId: "c8888888-8888-4888-8888-888888888888",
      approvalId: "d9999999-9999-4999-8999-999999999999",
      approvedBy: "second-reviewer"
    };
    const pending = await inventory.requestRecreateAfterRestart(recreateInput);
    assert.equal(pending.status, "restore_pending");
    assert.equal(pending.runtimeObjectId, undefined);

    const events = await inventory.listEvents(scope, snapshot.objectId, 20);
    const approvalEvent = events.find((event) => event.operationId === recreateInput.operationId);
    assert.equal(approvalEvent?.operationKind, "recreation_approved");
    assert.equal(approvalEvent?.previousStatus, "missing_after_restart");
    assert.equal(approvalEvent?.nextStatus, "restore_pending");
    assert.equal(approvalEvent?.approvalRequestId, recreateInput.approvalRequestId);
    assert.equal(approvalEvent?.approvalId, recreateInput.approvalId);
    assert.equal(approvalEvent?.approvedBy, recreateInput.approvedBy);

    const replay = await inventory.requestRecreateAfterRestart(recreateInput);
    assert.equal(replay.status, "restore_pending");
    const replayEvents = await inventory.listEvents(scope, snapshot.objectId, 20);
    assert.equal(replayEvents.filter((event) => event.operationId === recreateInput.operationId).length, 1);

    await assert.rejects(
      () => inventory.requestRecreateAfterRestart({
        ...recreateInput,
        approvalId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
      }),
      hasErrorCode("MAPPING_OBJECT_INVENTORY_IDEMPOTENCY_CONFLICT")
    );
    await assert.rejects(
      () => inventory.requestRecreateAfterRestart({
        ...recreateInput,
        operationId: "approved-recreation-request-invalid-0001",
        approvalRequestId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        approvalId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
      }),
      hasErrorCode("MAPPING_OBJECT_INVENTORY_TRANSITION_INVALID")
    );

    const restored = await inventory.recordRestored({
      ...scope,
      objectId: snapshot.objectId,
      operationId: "approved-recreation-result-0001",
      actorId: "recreation-worker",
      reason: "Adapter confirmed recreation.",
      runtimeObjectId: 220
    });
    assert.equal(restored.status, "active");
    assert.equal(restored.runtimeObjectId, 220);
    assert.equal(restored.generation, 1);
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL object inventory binds snapshots to revisions and rolls back failed audit inserts", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const revision = await createLiveMappingRevision(
      context,
      "inventory-rollback-revision-0001",
      liveMappingDraft
    );
    const inventory = new PostgresMappingServerObjectInventoryStore(context.pool);
    const scope = {
      serverInstanceId: identity.serverInstanceId,
      projectId: liveMappingDraft.projectId
    };
    const input = {
      ...scope,
      objectId: liveMappingDraft.objectId,
      operationId: "inventory-rollback-create-0001",
      actorId: "inventory-admin",
      reason: "Test atomic create lifecycle.",
      revisionId: revision.revisionId,
      snapshot: {
        objectId: liveMappingDraft.objectId,
        modelId: liveMappingDraft.modelId,
        position: liveMappingDraft.position,
        rotation: liveMappingDraft.rotation,
        interiorId: liveMappingDraft.interiorId,
        virtualWorldId: liveMappingDraft.virtualWorldId
      }
    };

    await assert.rejects(
      () => inventory.requestCreate({
        ...input,
        snapshot: { ...input.snapshot, modelId: 19378 }
      }),
      hasErrorCode("MAPPING_OBJECT_INVENTORY_REVISION_MISMATCH")
    );

    await context.pool.query(`
      CREATE FUNCTION fail_mapping_server_object_event_insert()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'injected server object inventory audit failure';
      END;
      $$
    `);
    await context.pool.query(`
      CREATE TRIGGER fail_mapping_server_object_event_insert
      BEFORE INSERT ON samp_ai_mapping_server_object_events
      FOR EACH ROW EXECUTE FUNCTION fail_mapping_server_object_event_insert();
    `);

    await assert.rejects(
      () => inventory.requestCreate(input),
      /injected server object inventory audit failure/
    );
    assert.equal(await inventory.getObject(scope, liveMappingDraft.objectId), undefined);

    await context.pool.query(
      "DROP TRIGGER fail_mapping_server_object_event_insert ON samp_ai_mapping_server_object_events"
    );
    await context.pool.query("DROP FUNCTION fail_mapping_server_object_event_insert()");
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL host-admin sessions hash credentials, enforce expiry/idle/CSRF, rotate, revoke, and audit", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const subject = "https://issuer.example/tenant|reviewer:session-test";
    const otherSubject = "other-reviewer";
    const store = new PostgresHostAdminSessionStore(context.pool);
    const authenticator = new PostgresHostAdminSessionAuthenticator(store, {
      allowedOrigins: ["https://admin.example"],
      idleTimeoutMs: 30 * 60 * 1000
    });
    const makeRequest = (headers: Record<string, string>) =>
      ({ headers }) as unknown as import("node:http").IncomingMessage;
    const readContext = {
      method: "GET",
      path: "/v1/host-admin/servers/server/projects/project/approvals",
      csrfRequired: false
    };
    const mutationContext = { ...readContext, method: "POST", csrfRequired: true };

    const first = await store.issueSession(subject);
    assert.match(first.sessionToken, /^[A-Za-z0-9_-]{43}$/);
    assert.match(first.csrfToken, /^[A-Za-z0-9_-]{43}$/);
    const persisted = await context.pool.query(
      "SELECT session_token_digest, csrf_token_digest FROM samp_ai_host_admin_sessions WHERE session_id = $1::uuid",
      [first.sessionId]
    );
    const persistedRow = persisted.rows[0]!;
    assert.equal(persistedRow.session_token_digest, createHash("sha256").update(first.sessionToken).digest("hex"));
    assert.equal(persistedRow.csrf_token_digest, createHash("sha256").update(first.csrfToken).digest("hex"));
    assert.notEqual(persistedRow.session_token_digest, first.sessionToken);
    assert.notEqual(persistedRow.csrf_token_digest, first.csrfToken);

    const readPrincipal = await authenticator.authenticate(
      makeRequest({ cookie: "__Host-samp-ai-session=" + first.sessionToken }),
      readContext
    );
    assert.deepEqual(readPrincipal, { subject });

    const csrfPrincipal = await authenticator.authenticate(
      makeRequest({
        cookie: "__Host-samp-ai-session=" + first.sessionToken,
        origin: "https://admin.example",
        "sec-fetch-site": "same-origin",
        "x-samp-ai-csrf": first.csrfToken
      }),
      mutationContext
    );
    assert.deepEqual(csrfPrincipal, { subject });
    assert.equal(await authenticator.authenticate(
      makeRequest({
        cookie: "__Host-samp-ai-session=" + first.sessionToken,
        origin: "https://evil.example",
        "x-samp-ai-csrf": first.csrfToken
      }),
      mutationContext
    ), undefined);
    assert.equal(await authenticator.authenticate(
      makeRequest({
        cookie: "__Host-samp-ai-session=" + first.sessionToken,
        origin: "https://admin.example",
        "x-samp-ai-csrf": "Z".repeat(43)
      }),
      mutationContext
    ), undefined);

    const rotated = await store.rotateSession(first.sessionToken);
    assert.notEqual(rotated.sessionToken, first.sessionToken);
    assert.equal(await authenticator.authenticate(
      makeRequest({ cookie: "__Host-samp-ai-session=" + first.sessionToken }),
      readContext
    ), undefined);
    assert.deepEqual(await authenticator.authenticate(
      makeRequest({ cookie: "__Host-samp-ai-session=" + rotated.sessionToken }),
      readContext
    ), { subject });

    assert.equal(await store.revokeSession(rotated.sessionId, subject, "User signed out."), true);
    assert.equal(await store.revokeSession(rotated.sessionId, subject, "Repeated sign out."), false);
    assert.equal(await authenticator.authenticate(
      makeRequest({ cookie: "__Host-samp-ai-session=" + rotated.sessionToken }),
      readContext
    ), undefined);

    const logoutSession = await store.issueSession(subject);
    assert.equal(
      await store.revokeSessionByToken(logoutSession.sessionToken, otherSubject, "Forged logout."),
      false
    );
    assert.ok(await store.resolveSession(logoutSession.sessionToken));
    assert.equal(
      await store.revokeSessionByToken(logoutSession.sessionToken, subject, "Browser logout."),
      true
    );
    assert.equal(
      await store.revokeSessionByToken(logoutSession.sessionToken, subject, "Repeated browser logout."),
      false
    );
    assert.equal(await store.resolveSession(logoutSession.sessionToken), undefined);

    const idle = await store.issueSession(subject);
    await context.pool.query(
      "UPDATE samp_ai_host_admin_sessions SET last_seen_at = clock_timestamp() - INTERVAL '31 minutes' WHERE session_id = $1::uuid",
      [idle.sessionId]
    );
    assert.equal(await authenticator.authenticate(
      makeRequest({ cookie: "__Host-samp-ai-session=" + idle.sessionToken }),
      readContext
    ), undefined);

    const expiring = await store.issueSession(subject);
    await context.pool.query(
      "UPDATE samp_ai_host_admin_sessions SET expires_at = clock_timestamp() + INTERVAL '1 millisecond' WHERE session_id = $1::uuid",
      [expiring.sessionId]
    );
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 15));
    assert.equal(await store.resolveSession(expiring.sessionToken), undefined);

    const accountSession1 = await store.issueSession(subject);
    const accountSession2 = await store.issueSession(subject);
    const anotherUserSession = await store.issueSession(otherSubject);
    assert.equal(
      await store.revokeAllSessionsForSubject(subject, "security-admin", "External IdP account disabled."),
      4
    );
    assert.equal(await store.resolveSession(accountSession1.sessionToken), undefined);
    assert.equal(await store.resolveSession(accountSession2.sessionToken), undefined);
    assert.ok(await store.resolveSession(anotherUserSession.sessionToken));

    const events = await store.listAuditEvents(subject, 100);
    assert.ok(events.some((event) => event.eventType === "issued"));
    assert.ok(events.some((event) => event.eventType === "rotated"));
    assert.ok(events.some((event) => event.eventType === "revoked" && event.actorSubject === "security-admin"));
    assert.ok(events.some((event) =>
      event.eventType === "revoked" &&
      event.actorSubject === subject &&
      event.reason === "Browser logout."
    ));
    const rotationEvent = events.find((event) => event.eventType === "rotated");
    assert.ok(rotationEvent?.relatedSessionId);
  } finally {
    await context.dispose();
  }
});

test("live PostgreSQL host-admin session issuance rolls back when its audit event fails", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const store = new PostgresHostAdminSessionStore(context.pool);
    await context.pool.query(
      "CREATE FUNCTION fail_host_admin_session_event_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected host admin session audit failure'; END; $$"
    );
    await context.pool.query(
      "CREATE TRIGGER fail_host_admin_session_event_insert BEFORE INSERT ON samp_ai_host_admin_session_events FOR EACH ROW EXECUTE FUNCTION fail_host_admin_session_event_insert()"
    );
    const subject = "rollback-session-audit-reviewer";
    await assert.rejects(
      () => store.issueSession(subject),
      /injected host admin session audit failure/
    );
    const count = await context.pool.query(
      "SELECT count(*)::int AS count FROM samp_ai_host_admin_sessions WHERE subject = $1",
      [subject]
    );
    assert.equal(count.rows[0]?.count, 0);
    await context.pool.query("DROP TRIGGER fail_host_admin_session_event_insert ON samp_ai_host_admin_session_events");
    await context.pool.query("DROP FUNCTION fail_host_admin_session_event_insert()");
  } finally {
    await context.dispose();
  }
});


test("live PostgreSQL token-based logout rolls back revocation when its audit insert fails", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const store = new PostgresHostAdminSessionStore(context.pool);
    const session = await store.issueSession("rollback-token-logout-reviewer");

    await context.pool.query(
      "CREATE FUNCTION fail_host_admin_session_event_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected host admin session audit failure'; END; $$"
    );
    await context.pool.query(
      "CREATE TRIGGER fail_host_admin_session_event_insert BEFORE INSERT ON samp_ai_host_admin_session_events FOR EACH ROW EXECUTE FUNCTION fail_host_admin_session_event_insert()"
    );

    await assert.rejects(
      () => store.revokeSessionByToken(
        session.sessionToken,
        "rollback-token-logout-reviewer",
        "Browser logout."
      ),
      /injected host admin session audit failure/
    );

    const row = await context.pool.query(
      "SELECT revoked_at FROM samp_ai_host_admin_sessions WHERE session_id = $1::uuid",
      [session.sessionId]
    );
    assert.equal(row.rows[0]?.revoked_at, null);
    assert.ok(await store.resolveSession(session.sessionToken));

    await context.pool.query(
      "DROP TRIGGER fail_host_admin_session_event_insert ON samp_ai_host_admin_session_events"
    );
    await context.pool.query("DROP FUNCTION fail_host_admin_session_event_insert()");
  } finally {
    await context.dispose();
  }
});



function makeTextDrawLayout(text: string): TextDrawLayout {
  return {
    layoutId: "hospital-hud",
    projectId: "hospital",
    scope: "player",
    elements: [{
      elementId: "status",
      role: "text",
      rect: { x: 10, y: 10, width: 160, height: 28 },
      text,
      style: {
        font: 1,
        alignment: "left",
        letterSize: { width: 0.2, height: 1 },
        textColor: "#ffffffff",
        backgroundColor: "#000000ff",
        boxColor: "#00000000",
        useBox: false,
        proportional: true,
        outline: 0,
        shadow: 0
      }
    }]
  };
}

test("live PostgreSQL TextDraw revisions preserve scope, integrity, idempotency, and linear history", {
  skip: !databaseUrl
}, async () => {
  const context = await createIntegrationContext();
  try {
    const store = new PostgresTextDrawLayoutRevisionStore(context.pool);
    const first = await store.createRevision({
      serverInstanceId: "textdraw-live-server",
      sourceRequestId: "textdraw-create-0001",
      createdBy: "reviewer-1",
      layout: makeTextDrawLayout("Power systems online")
    });

    assert.equal(first.layout.layoutId, "hospital-hud");
    assert.equal(first.layout.projectId, "hospital");
    assert.match(first.contentHash, /^[0-9a-f]{64}$/);
    assert.equal(first.parentRevisionId, undefined);
    assert.ok(Object.isFrozen(first.layout));
    assert.equal((await store.createRevision({
      serverInstanceId: "textdraw-live-server",
      sourceRequestId: "textdraw-create-0001",
      createdBy: "reviewer-1",
      layout: makeTextDrawLayout("Power systems online")
    })).revisionId, first.revisionId);

    await assert.rejects(
      () => store.createRevision({
        serverInstanceId: "textdraw-live-server",
        sourceRequestId: "textdraw-create-0001",
        createdBy: "reviewer-1",
        layout: makeTextDrawLayout("Different content")
      }),
      hasErrorCode("TEXTDRAW_REVISION_IDEMPOTENCY_CONFLICT")
    );

    const second = await store.createRevision({
      serverInstanceId: "textdraw-live-server",
      sourceRequestId: "textdraw-edit-0002",
      createdBy: "reviewer-1",
      layout: makeTextDrawLayout("Systems online"),
      parentRevisionId: first.revisionId
    });
    assert.equal(second.parentRevisionId, first.revisionId);

    await assert.rejects(
      () => store.createRevision({
        serverInstanceId: "textdraw-live-server",
        sourceRequestId: "textdraw-stale-parent-0003",
        createdBy: "reviewer-1",
        layout: makeTextDrawLayout("Stale branch"),
        parentRevisionId: first.revisionId
      }),
      hasErrorCode("TEXTDRAW_STORAGE_PARENT_CONFLICT")
    );

    const competing = await Promise.allSettled([
      store.createRevision({
        serverInstanceId: "textdraw-live-server",
        sourceRequestId: "textdraw-concurrent-a-0004",
        createdBy: "reviewer-a",
        layout: makeTextDrawLayout("Concurrent A"),
        parentRevisionId: second.revisionId
      }),
      store.createRevision({
        serverInstanceId: "textdraw-live-server",
        sourceRequestId: "textdraw-concurrent-b-0005",
        createdBy: "reviewer-b",
        layout: makeTextDrawLayout("Concurrent B"),
        parentRevisionId: second.revisionId
      })
    ]);
    const winners = competing.filter((result) => result.status === "fulfilled");
    assert.equal(winners.length, 1);
    assert.equal(competing.filter((result) => result.status === "rejected").length, 1);
    const winner = (winners[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof store.createRevision>>>).value;

    const restored = await store.createRevision({
      serverInstanceId: "textdraw-live-server",
      sourceRequestId: "textdraw-restore-0006",
      createdBy: "reviewer-1",
      layout: first.layout,
      parentRevisionId: winner.revisionId
    });
    assert.notEqual(restored.revisionId, first.revisionId);
    assert.equal(restored.layout.elements[0]?.text, "Power systems online");
    assert.equal(restored.parentRevisionId, winner.revisionId);

    assert.equal((await store.getRevision("textdraw-live-server", "hospital", first.revisionId))?.revisionId, first.revisionId);
    assert.equal(await store.getRevision("other-server", "hospital", first.revisionId), undefined);
    assert.equal(await store.getRevision("textdraw-live-server", "other-project", first.revisionId), undefined);
    assert.equal((await store.getLatestRevision("textdraw-live-server", "hospital", "hospital-hud"))?.revisionId, restored.revisionId);
    assert.equal((await store.listLatestLayouts("textdraw-live-server", "hospital")).length, 1);
    assert.equal((await store.listRevisions("textdraw-live-server", "hospital", "hospital-hud", 100)).length, 4);

    await assert.rejects(
      () => context.pool.query(
        "UPDATE samp_ai_textdraw_layout_revisions SET created_by = 'tampered' WHERE revision_id = $1::uuid",
        [first.revisionId]
      ),
      /TextDraw layout revisions are immutable/
    );
    await assert.rejects(
      () => context.pool.query(
        "DELETE FROM samp_ai_textdraw_layout_revisions WHERE revision_id = $1::uuid",
        [first.revisionId]
      ),
      /TextDraw layout revisions are immutable/
    );
    await assert.rejects(
      () => context.pool.query("TRUNCATE samp_ai_textdraw_layout_revisions"),
      /TextDraw layout revisions are immutable/
    );
  } finally {
    await context.dispose();
  }
});
