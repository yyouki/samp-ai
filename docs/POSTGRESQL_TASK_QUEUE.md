# PostgreSQL Task Queue

> **Language:** [English](POSTGRESQL_TASK_QUEUE.md) | [Bahasa Indonesia](id/POSTGRESQL_TASK_QUEUE.md) · [Documentation index](INDEX.md)

## Scope

PostgresAdapterTaskQueue is an asynchronous PostgreSQL-backed queue for deployments that need multiple core processes or adapter workers. It is separate from the synchronous in-memory / local-file AdapterTaskQueue, so existing local use does not change.

The implementation accepts a small pool/client interface compatible with node-postgres. It does not bundle a PostgreSQL driver or manage the application's connection pool. Install and configure a PostgreSQL driver in the backend host, then inject its pool.

## Database setup

Apply the migration before creating the queue:

~~~sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0001_adapter_task_queue.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0002_adapter_operation_ledger.sql
~~~

Migration 0001 creates samp_ai_adapter_tasks, a unique idempotency constraint, and partial indexes for claiming, lease expiry, task TTL, and terminal retention. Migration 0002 creates the worker operation intent/result ledger; see [Durable Worker Operation Ledger](WORKER_OPERATION_LEDGER.md).

## Configuration

A backend host can inject a pg Pool through the structural PostgresPoolLike interface:

~~~ts
import { Pool } from "pg";
import {
  PostgresAdapterTaskQueue,
  JsonSchemaValidator
} from "samp-ai";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  ssl: process.env.NODE_ENV === "production"
    ? { rejectUnauthorized: true }
    : undefined
});

const queue = new PostgresAdapterTaskQueue(
  pool,
  adapterRegistry,
  actionRegistry,
  new JsonSchemaValidator(),
  {
    leaseMs: 90_000,
    defaultTtlMs: 300_000,
    maxQueuePerAdapter: 100,
    defaultMaxAttempts: 3
  }
);

// Queue lifecycle methods are asynchronous.
const task = await queue.enqueue({
  serverInstanceId,
  adapterId,
  actionId: "context.get_player_state",
  payload: { player_id: 7 },
  idempotencyKey: "player-state-read-0001"
});

const leased = await queue.claimNext(serverInstanceId, adapterId);
~~~

The caller owns pool lifecycle and should close it during host shutdown. The queue does not manage migrations, connection retries, TLS policy, or database credentials.

## Transaction and concurrency guarantees

- Every queue mutation runs inside a database transaction on a checked-out client.
- Enqueue takes a transaction-scoped advisory lock for the server/adapter pair before checking the active queue limit. This serializes concurrent enqueues for that adapter.
- Idempotency is protected by a database unique constraint on (server_instance_id, adapter_id, idempotency_key). The same key and same action/payload returns the existing task; a different action or payload raises IDEMPOTENCY_CONFLICT.
- Claiming is one UPDATE ... RETURNING statement whose candidate CTE uses FOR UPDATE SKIP LOCKED. Competing workers can claim different tasks without waiting on one queue-wide lock.
- Lease renewal and completion lock the owned task row, validate adapter identity and the lease-token digest, then update within the same transaction.
- The database clock (clock_timestamp()) is used for TTL and lease comparisons to avoid relying on time synchronization between core workers.
- Lease tokens are generated for the adapter response, but only their SHA-256 digests are stored in PostgreSQL.

## Recovery behavior

Before claiming or processing a task, the queue reconciles expired records:

| Condition | State transition |
|---|---|
| Queued or leased task reaches absolute TTL | expired |
| Leased, idempotent task loses its lease and attempts remain | Requeued |
| Leased, idempotent task reaches the attempt limit | failed with TASK_LEASE_EXHAUSTED |
| Leased, non-idempotent task loses its lease | failed with TASK_OUTCOME_UNKNOWN |

The queue never automatically redispatches an uncertain non-idempotent action. Operators must inspect the game server before deciding whether a new operation is safe.

## Important boundaries

- This is task-queue persistence, not the full production persistence layer. Adapter registry state, credentials, conversation history, mapping revisions, approvals, and audit events are not stored by this class. Each gateway process still needs a valid adapter-liveness view; this queue does not synchronize registrations or credential changes between processes.
- This queue implementation does not create exactly-once game effects. Configure `PostgresAdapterOperationLedger` on `HttpAdapterGateway` and require adapters to call operations/begin before non-idempotent native actions and operations/complete before task result submission. The ledger prevents automatic re-execution of unfinished operations across worker sessions, but uncertain effects still require manual inspection.
- A PostgreSQL transaction cannot roll back an external SA-MP/open.mp native call. Mutating adapters must keep their own operation ledger and report uncertain outcomes conservatively.
- The queue has no built-in database migration runner, pool shutdown, connection health endpoint, or metrics exporter.
- Use least-privilege database credentials, TLS, backups, statement/connection timeouts, and operational monitoring.

The existing AdapterTaskQueue and file persistence remain useful for single-process development. Do not point multiple processes at the same JSON snapshot.

## Validation

Unit tests use scripted fake PostgreSQL pools to verify queue and operation-ledger transaction boundaries, idempotency, active queue locking, SKIP LOCKED claim SQL, digest-only lease storage, worker-session transitions, result replay, lease validation, and rollback behavior.

A separate GitHub Actions job starts PostgreSQL 16 and runs the suite using the checked-in migrations and `node-postgres` driver. The integration suite creates an isolated temporary schema for each case and covers migrations, idempotency, advisory-lock queue limits, concurrent claims, lease recovery, operation-ledger state transitions, and the HTTP gateway begin/complete/result sequence. Run it locally with `TEST_DATABASE_URL=postgresql://user:password@localhost:5432/database npm run test:postgres`. The regular `npm test` command skips live cases unless `TEST_DATABASE_URL` is configured.
