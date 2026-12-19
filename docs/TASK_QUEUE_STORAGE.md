# Adapter Task Queue Storage

> **Language:** [English](TASK_QUEUE_STORAGE.md) | [Bahasa Indonesia](id/TASK_QUEUE_STORAGE.md) · [Documentation index](INDEX.md)

## Available modes

AdapterTaskQueue remains in-memory by default for unit tests and deterministic local simulation. A persistence implementation can be injected through AdapterTaskQueueOptions.persistence.

The first built-in backend is FileAdapterTaskQueuePersistence. It is intended for a single core process on a local filesystem, not for a distributed production deployment.

## Configuration

~~~ts
import {
  AdapterActionRegistry,
  AdapterRegistry,
  AdapterTaskQueue,
  FileAdapterTaskQueuePersistence,
  JsonSchemaValidator
} from "samp-ai";

const queue = new AdapterTaskQueue(
  adapterRegistry,
  actionRegistry,
  new JsonSchemaValidator(),
  {
    persistence: new FileAdapterTaskQueuePersistence(
      "./data/adapter-tasks.json"
    )
  }
);
~~~

Keep the data directory outside the public web root and include it in the server's protected backup policy.

## Write and recovery behavior

The file backend serializes a versioned full-queue snapshot. For each committed mutation it creates a unique temporary file in the same directory, writes and fsyncs that file, then atomically renames it over the configured snapshot file. The temporary file is created with owner-only permissions.

A mutation is not returned as successful until the persistence call completes. If a write fails before replacement, the in-memory mutation is rolled back.

The snapshot is limited to 32 MiB and 100,000 task records. The backend rejects symlink and non-regular-file paths when loading an existing file. Lease tokens are never written to disk.

When the core starts again:

| Persisted state | Recovery |
|---|---|
| queued, not expired | Remains queued. |
| queued, expired | Becomes expired. |
| leased, idempotent action, TTL valid and attempts remain | Returns to queued; the next claim increments attempts and issues a new lease token. |
| leased, non-idempotent action | Becomes failed with TASK_OUTCOME_UNKNOWN. Inspect the game server before deciding whether a new operation is safe. |
| leased, idempotent action but attempts exhausted | Becomes failed with TASK_LEASE_EXHAUSTED. |
| Terminal task | Remains terminal with its result. |

A task's idempotency key is restored with it. Reusing the same key and identical action/payload returns that task, including a TASK_OUTCOME_UNKNOWN result. The idempotency entry is removed only when the task is pruned.

## Operational limits

- **One writer process:** never point two SAMP.AI core processes at the same file. This backend does not implement cross-process locks or transactional claims.
- **Local filesystem:** do not use a shared network filesystem as a substitute for a transactional database.
- **Synchronous I/O:** each mutation rewrites the full snapshot on the Node.js event loop. This is suitable for small, low-throughput deployments and development, not a high-volume queue.
- **Separate state:** adapter registrations, bearer credentials, conversations, mapping revisions, approvals, and the mock runtime are not persisted by this backend.
- **No worker exactly-once guarantee:** a game-side effect can happen before a result is stored. A non-idempotent leased task is therefore never automatically redispatched after restart.

For multi-process or multi-server task dispatch, use the optional asynchronous `PostgresAdapterTaskQueue` with the migration and transaction behavior documented in [PostgreSQL Task Queue](POSTGRESQL_TASK_QUEUE.md). It remains separate from this synchronous file-backed class. Worker-side operation deduplication and persistent adapter registry, credentials, revisions, approvals, and audit events are still separate requirements.

## Pruning

pruneCompleted(retentionMs) removes terminal task records and their idempotency entries. Choose a retention period longer than the operational investigation window for failed or unknown outcomes. Export or audit records before pruning when permanent history is required.

## Security

The task file can contain action payloads and results. Protect it like server data: restrict filesystem access, keep it out of source control and public directories, and include it in encrypted backups where appropriate. Adapter bearer credentials and lease tokens are not stored in this file.
