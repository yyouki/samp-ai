# HTTP Adapter Gateway

> **Language:** [English](ADAPTER_GATEWAY.md) | [Bahasa Indonesia](id/ADAPTER_GATEWAY.md) · [Documentation index](INDEX.md) · [Language options](LANGUAGES.md)

## Purpose

The gateway is a machine-to-machine transport for authenticated adapter registration, liveness, and execution of **pre-registered typed tasks**. It is not a public player API and it does not accept arbitrary code or arbitrary action names.

An AI Core service or trusted server-side orchestrator may enqueue a task through the internal `AdapterTaskQueue` API after its own permission and approval checks. Adapters only claim tasks addressed to their authenticated adapter/server identity.

## Endpoints

| Method | Path | Authentication | Purpose |
|---|---|---|---|
| GET | `/health` | None | Basic health response |
| POST | `/v1/adapters/hello` | Adapter bearer token | Validate and register `adapter.hello` |
| POST | `/v1/adapters/heartbeat` | Adapter bearer token | Refresh adapter liveness |
| GET | `/v1/adapters/me` | Adapter bearer token | Return the authenticated adapter record |
| DELETE | `/v1/adapters/me` | Adapter bearer token | Disconnect and unregister the authenticated adapter |
| GET | `/v1/adapters/tasks/next` | Adapter bearer token | Claim the next leased task for this adapter |
| POST | `/v1/adapters/tasks/{taskId}/renew` | Adapter bearer token + lease token | Renew a valid task lease |
| POST | `/v1/adapters/tasks/{taskId}/result` | Adapter bearer token + lease token | Submit a validated task result |
| POST | `/v1/adapters/operations/{taskId}/begin` | Adapter bearer token + lease token | Persist operation intent before a non-idempotent native action |
| POST | `/v1/adapters/operations/{taskId}/complete` | Adapter bearer token + lease token | Persist the native action result before task finalization |

The authenticated credential is bound server-side to one `adapterId` and one `serverInstanceId`. The gateway does not trust those identities from an arbitrary request body.

## Registration request

`POST /v1/adapters/hello` requires `Content-Type: application/json` and the versioned `adapter.hello` envelope.

```http
POST /v1/adapters/hello HTTP/1.1
Authorization: Bearer <server-adapter-token>
Content-Type: application/json
```

The JSON payload follows [the adapter handshake schema](../schemas/protocol/adapter-hello.schema.json). A successful response returns the registered runtime, protocol, capability snapshot, limits, and timestamps.

## Task lifecycle

The task queue is in-memory by default. A single-process local deployment can inject `FileAdapterTaskQueuePersistence` for atomic file-backed snapshots. The lifecycle is:

1. Trusted core code registers an `AdapterActionDefinition` in `AdapterActionRegistry`. It declares a stable action ID, payload/result JSON schemas, required capabilities, risk, effect, idempotency, and compensation.
2. Trusted orchestration code validates user permissions, draft approval, and autonomy before calling `AdapterTaskQueue.enqueue()`.
3. The queue verifies the target adapter is active and advertises every required capability, validates the payload schema, applies a queue limit, and records an idempotency key.
4. The adapter polls `GET /v1/adapters/tasks/next`. A claimed task includes an opaque lease token and expiry.
5. Before executing a non-idempotent action, the adapter calls `POST /operations/{taskId}/begin` with its current lease token and a worker-session ID unique to this process. The gateway validates the lease and writes the intent to PostgreSQL.
6. The adapter executes the typed action using its own allowlisted native implementation. It must not interpret task fields as source code or shell commands.
7. The adapter calls `POST /operations/{taskId}/complete` with the same worker-session ID and result. It submits `POST /tasks/{taskId}/result` only after the operation result is durably stored.
8. If a lease expires, an idempotent action may be requeued up to its attempt limit. A non-idempotent action is marked `TASK_OUTCOME_UNKNOWN` and is never blindly retried.

Example result payload:

```json
{
  "lease_token": "opaque-lease-token",
  "result": {
    "status": "succeeded",
    "output": {
      "object_id": "server-object-42"
    }
  }
}
```

A failed result must include `error.code` and `error.message`. Successful and partially successful results must satisfy the registered result schema.

**Important:** lease expiry cannot prove that an adapter did not perform the side effect. Configure `PostgresAdapterOperationLedger` on the gateway and make each worker call begin before native execution and complete before task finalization. For non-idempotent actions, a new worker session encountering an unfinished intent is told `outcome_unknown`; it must not execute the action again. This is at-most-once attempt protection, not exactly-once game execution. See [Durable Worker Operation Ledger](WORKER_OPERATION_LEDGER.md).

## Idempotency and queue limits

- Idempotency keys are scoped by server instance and adapter.
- Reusing the same key with the same action and payload returns the original task.
- Reusing the same key with a different action or payload returns an idempotency conflict.
- The initial queue has configurable task TTL, lease duration, per-adapter queue limit, and attempt limit.
- The adapter registry remains in-memory by default; file snapshots are single-process only. Queue tasks can survive local process restarts with `FileAdapterTaskQueuePersistence`, or use `PostgresAdapterTaskQueue` for transactional task storage.
- The file backend is single-process only, rewrites a bounded snapshot synchronously, and does not provide transactional cross-process leasing.
- Multi-instance deployments need a PostgreSQL-backed adapter registry/credential service, operation ledger, dead-letter handling, and audit retention. The operation ledger is optional at gateway construction and must be configured for non-idempotent worker protection.

## Heartbeat and stale adapters

Send `POST /v1/adapters/heartbeat` approximately every 15 seconds. The initial registry default marks an adapter stale after 60 seconds without a successful heartbeat.

Stale adapters are excluded from capability lookup, cannot claim tasks, and must send a new hello to reconnect. The stale interval is configurable. A production service should periodically call `pruneStale()` or otherwise clean up stale entries.

## Adapter registry and credential persistence

The registry and authenticator remain in-memory by default. A single-process local deployment can inject separate file backends:

~~~ts
const registry = new AdapterRegistry(
  new ProtocolValidator(createDefaultSchemaValidator()),
  ["sampai/0.1"],
  60_000,
  new FileAdapterRegistryPersistence("./data/adapters.json")
);

const authenticator = new InMemoryBearerAdapterAuthenticator(
  new FileBearerAdapterCredentialPersistence("./data/adapter-credentials.json")
);
~~~

The registry snapshot preserves adapter metadata, but every restored adapter is marked stale and must send a new valid `adapter.hello` handshake. Heartbeat updates are kept in memory and do not rewrite the complete registry file. The credential snapshot stores SHA-256 digests and adapter/server identities only; it never stores the raw bearer token. Protect both files and their backups. These synchronous file backends do not coordinate multiple processes. See [Adapter Registry and Credential Storage](ADAPTER_STATE_STORAGE.md) for configuration and security limits.

## Local development

The gateway binds to `127.0.0.1` by default and can be started on an ephemeral port for tests.

The bearer authenticator stores only SHA-256 digests of configured tokens. It is in-memory by default and can optionally persist digests to a local file for one core process. This does not provide encryption at rest, shared credentials between processes, a credential administration API, or rotation/revocation audit.

## Production deployment requirements

- Keep the gateway on loopback or a private network by default.
- If adapters connect across machines, terminate TLS at a trusted HTTPS reverse proxy or provide an equivalent TLS transport.
- Never send bearer credentials over public plaintext HTTP.
- Issue a unique, high-entropy token per adapter/server pair.
- Keep tokens out of Pawn source, client files, logs, screenshots, and public repositories.
- Rotate or revoke credentials after compromise.
- Apply network firewall rules and request rate limits at the proxy/service boundary.
- Use a transactional database for shared adapter/task state and a protected secret manager or credential store for production credentials.
- Configure a heartbeat interval shorter than the stale timeout.
- Do not expose this adapter gateway directly to game clients.

See [Task Queue Storage](TASK_QUEUE_STORAGE.md) and [Adapter Registry and Credential Storage](ADAPTER_STATE_STORAGE.md) for file-backed persistence contracts and their single-process limitations.

## Current limitations

This stage provides adapter registration/liveness plus a typed task queue that is in-memory by default and can optionally persist local snapshots. It does not yet provide:
- a compiled and live-tested Pawn adapter; an initial reference filterscript exists for player-state reads, global object creation, and session-bound per-player previews, but it has not been validated against a real SA-MP/open.mp server and plugin combination;
- a live-tested PostgreSQL deployment; the current operation ledger is transaction-backed but the database migration and driver must be validated against the target PostgreSQL version;
- a player/admin authentication endpoint;
- a public/admin endpoint for enqueueing tasks;
- a full action dispatcher for all planned mapping/TextDraw/world operations;
- WebSocket streaming;
- built-in TLS termination;
- rate limiting and credential administration APIs;
- a transactional multi-instance adapter registry and centralized credential-management service.

These are explicit follow-on features, not hidden behavior.
