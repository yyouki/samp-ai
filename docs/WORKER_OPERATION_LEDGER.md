# Durable Worker Operation Ledger

> **Language:** [English](WORKER_OPERATION_LEDGER.md) | [Bahasa Indonesia](id/WORKER_OPERATION_LEDGER.md) · [Documentation index](INDEX.md)

## Purpose

The task queue protects task delivery and leases. It cannot, by itself, prevent a game adapter from executing a native side effect twice when a request is repeated or an HTTP result is lost. The durable worker operation ledger records an operation intent before the worker executes a non-idempotent action and stores its result before the task is finalized.

The operation ID is the stable task UUID. The database also binds it to the authenticated server/adapter identity, action ID, canonical payload hash, and worker process session ID.

## Database setup

Apply migrations in order:

~~~sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0001_adapter_task_queue.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0002_adapter_operation_ledger.sql
~~~

The operation table has a unique key on (server_instance_id, adapter_id, operation_id). It stores the result as JSONB and its canonical SHA-256 digest. It does not store the lease token.

## Configuration

The backend host supplies one PostgreSQL pool to both the task queue and operation ledger. HttpAdapterGateway accepts synchronous local queues and the asynchronous PostgreSQL queue through the same queue port.

~~~ts
import { Pool } from "pg";
import {
  AdapterActionRegistry,
  AdapterRegistry,
  HttpAdapterGateway,
  InMemoryBearerAdapterAuthenticator,
  JsonSchemaValidator,
  PostgresAdapterOperationLedger,
  PostgresAdapterTaskQueue,
  ProtocolValidator,
  createDefaultSchemaValidator,
  registerPawnAdapterActions
} from "samp-ai";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  ssl: { rejectUnauthorized: true }
});

const schemas = new JsonSchemaValidator();
const actions = new AdapterActionRegistry();
registerPawnAdapterActions(actions);

const adapters = new AdapterRegistry(
  new ProtocolValidator(createDefaultSchemaValidator())
);
const tasks = new PostgresAdapterTaskQueue(pool, adapters, actions, schemas);
const operations = new PostgresAdapterOperationLedger(pool, actions, schemas);
const authenticator = new InMemoryBearerAdapterAuthenticator();

const gateway = new HttpAdapterGateway(
  adapters,
  authenticator,
  {},
  tasks,
  operations
);
~~~

The example authenticator is in-memory unless its file persistence option is configured. Production deployments still need shared database-backed or secret-manager-backed credentials and an adapter registry shared across gateway processes.

## Worker protocol

Before executing a task, the adapter calls:

POST /v1/adapters/operations/{taskId}/begin

~~~json
{
  "lease_token": "the-current-task-lease-token",
  "worker_session_id": "unique-id-created-on-worker-start"
}
~~~

The gateway validates the lease by renewing it, loads the task from the configured queue, and calls the operation ledger with the trusted authenticated adapter identity and server-side task payload. The adapter cannot replace the action ID or payload in this request.

The begin response has one of these dispositions:

| Disposition | Worker behavior |
|---|---|
| execute | The operation intent was durably inserted. Execute the native action once. |
| bypass | The action is read-only or declared idempotent. Execute according to its action contract. |
| replay | A completed result already exists. Do not execute; submit the stored result as the task result. |
| in_progress | This worker session already began the operation. Do not execute it again; keep the task paused for reconciliation. |
| outcome_unknown | A different worker session previously began the operation without storing a result. Do not execute; report TASK_OUTCOME_UNKNOWN and inspect game state. |

After execution, the adapter calls:

POST /v1/adapters/operations/{taskId}/complete

with the same lease token and worker session ID plus the task result:

~~~json
{
  "lease_token": "the-current-task-lease-token",
  "worker_session_id": "unique-id-created-on-worker-start",
  "result": {
    "status": "succeeded",
    "output": {
      "runtime_object_id": 42
    }
  }
}
~~~

The ledger validates and stores the result transactionally. Only after this endpoint returns success should the adapter submit the same result to POST /v1/adapters/tasks/{taskId}/result.

A repeated complete request with the same result returns replay. A different result for an already completed operation is rejected.

## State machine

~~~text
                 begin (new operation)
                         |
                         v
                     started
                    /   |   \
       same session /    |    \ different worker session
                   v     |     v
              in_progress | outcome_unknown
                         |
            complete(valid result)
                         |
                         v
                     completed
                         |
                begin / complete retry
                         |
                         v
                       replay
~~~

An operation with a started record is never automatically re-executed. When a different worker session sees that record, the ledger changes it to outcome_unknown. Completed records can replay the stored result.

## Safety and limits

- **At-most-once attempt, not exactly-once effect:** a native action can succeed and the worker can stop before recording its result. The ledger then reports outcome_unknown; it cannot infer what happened inside the game server.
- **Conservative false unknown:** the worker can also stop after the intent was committed but before calling the native. The operation becomes outcome_unknown even though no game effect occurred. This avoids duplicate side effects at the cost of possible manual recovery.
- **No automatic recovery of unknown effects:** inspect the game server and object inventory before deciding whether a fresh task is safe.
- **Only non-idempotent actions are tracked:** read actions and actions declared idempotent bypass the ledger. Action definitions must accurately describe the actual native behavior.
- **Stable task identity:** retries must use the same task UUID. A new task UUID is a new operation and is not deduplicated against the old task.
- **Worker session identity:** each worker process must create a new high-uniqueness session ID on startup and reuse it only for that process lifetime. It is not an authentication credential.
- **Retention:** this initial implementation does not automatically prune operation records. Retain them at least as long as task/idempotency history and export audit data before any manual cleanup.
- **Database scope:** operation records are stored in PostgreSQL. The game server's native object pool is not part of the database transaction.

The Pawn reference filterscript uses its task UUID as the operation ID, calls begin before the native dispatcher, persists the result through complete, and only then submits the task result. The Pawn reference remains subject to the documented live-runtime validation requirements.
