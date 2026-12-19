# PostgreSQL Adapter Registry and Credential Storage

> **Language:** [English](POSTGRESQL_ADAPTER_RUNTIME_STATE.md) | [Bahasa Indonesia](id/POSTGRESQL_ADAPTER_RUNTIME_STATE.md) · [Documentation index](INDEX.md) · [Language options](LANGUAGES.md)

## Scope

This optional asynchronous backend lets multiple SAMP.AI gateway processes share adapter presence and bearer credentials through one PostgreSQL database.

- `PostgresAdapterRegistry` stores adapter identity, protocol/runtime metadata, advertised capabilities, limits, and heartbeat timestamps.
- `PostgresBearerAdapterAuthenticator` authenticates tokens against SHA-256 digests and supports expiry, revocation, and transactional rotation.
- `HttpAdapterGateway` accepts the existing synchronous `AdapterRegistry` or the asynchronous PostgreSQL registry.
- `PostgresAdapterTaskQueue` accepts asynchronous adapter lookups, so queue capability checks can use the same shared registry.

The TypeScript core does not import a PostgreSQL driver at runtime. Supply a pool compatible with the exported `PostgresPoolLike` interface. A host application may use `pg` or another compatible driver.

## Migration

Apply all migrations in order:

1. `migrations/0001_adapter_task_queue.sql`
2. `migrations/0002_adapter_operation_ledger.sql`
3. `migrations/0003_adapter_registry_and_credentials.sql`

The third migration creates:

- `samp_ai_adapters`: one current registration per server-instance and adapter identity.
- `samp_ai_adapter_credentials`: issued-token metadata, SHA-256 digest, optional expiry, and revocation timestamp.

Use a restricted database role. These tables contain server identity and authentication digests, so access is security-sensitive.

## Wiring

~~~ts
import { randomBytes } from "node:crypto";
import {
  HttpAdapterGateway,
  PostgresAdapterRegistry,
  PostgresBearerAdapterAuthenticator,
  ProtocolValidator,
  createDefaultSchemaValidator
} from "samp-ai";

const protocol = new ProtocolValidator(createDefaultSchemaValidator());
const registry = new PostgresAdapterRegistry(pool, protocol);
const authenticator = new PostgresBearerAdapterAuthenticator(pool);

// Generate a cryptographically random, high-entropy token.
const adapterToken = randomBytes(32).toString("base64url");
await authenticator.addCredential(adapterToken, {
  serverInstanceId: "production-server-01",
  adapterId: "sampai-pawn"
}, { label: "production Pawn adapter" });

const gateway = new HttpAdapterGateway(registry, authenticator);
await gateway.listen(8787, "127.0.0.1");
~~~

The host must deliver the plaintext token to the adapter through a protected channel. The authenticator never returns or stores the raw token; only its SHA-256 digest is stored. Keep the token out of source control, logs, crash reports, and public configuration.

## Shared registry and liveness

The registry uses PostgreSQL `clock_timestamp()` for heartbeat timestamps and stale comparisons. The default stale interval is 60 seconds and can be changed through the fourth constructor argument. An adapter whose heartbeat has expired must send a new `adapter.hello` handshake before it can be touched or queried as active.

- `registerHello` creates a registration or updates its metadata and heartbeat.
- `touch` refreshes a non-stale registration.
- `getAdapter` rejects missing or stale registrations.
- `getServerCapabilities` unions capabilities from active adapters for one server.
- `list(serverInstanceId?, includeStale?)` queries the shared registrations.
- `pruneStale()` removes stale registration rows.
- `unregister` removes the registration but does not revoke credentials.

Gateway instances using the same database see the same registry and heartbeat state. Database time avoids disagreements caused by different gateway host clocks.

## Credential lifecycle

~~~ts
// Revoke a token that is no longer trusted.
await authenticator.revokeCredential(adapterToken);

// Atomically replace a token and revoke the previous one.
const replacementToken = randomBytes(32).toString("base64url");
await authenticator.rotateCredential(
  currentToken,
  replacementToken,
  { label: "rotated Pawn adapter credential" }
);
~~~

Credential rotation inserts the replacement and revokes the current token in one transaction. If either database operation fails, the transaction is rolled back. Expired or revoked tokens fail authentication. Revoked rows remain stored for lifecycle traceability; token digests are globally unique and cannot be reissued.

## Security boundaries and limitations

- Tokens must be cryptographically random, high-entropy secrets. SHA-256 is used because adapter tokens are random bearer secrets; it is not a password-hashing scheme.
- Protect database credentials, network transport, backups, and database access. Digest-only storage does not replace access controls or encryption policies.
- Adapter authentication identifies a server-side machine. It does not authenticate a human administrator and does not authorize mapping publication.
- There is no public HTTP endpoint for provisioning, rotating, or revoking credentials. Run those operations only from trusted host code or a protected administrative service.
- Durable mapping revisions, approval requests/receipts, production actor authentication, and audit events remain future work.
- Live PostgreSQL integration coverage for this feature is present on the PR #8 branch. Verify the current CI run before treating those tests as passed.

See [local adapter state snapshots](ADAPTER_STATE_STORAGE.md), [PostgreSQL task queue](POSTGRESQL_TASK_QUEUE.md), and [worker operation ledger](WORKER_OPERATION_LEDGER.md).
