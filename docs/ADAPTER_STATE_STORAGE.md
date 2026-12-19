# Adapter Registry and Credential Storage

> **Language:** [English](ADAPTER_STATE_STORAGE.md) | [Bahasa Indonesia](id/ADAPTER_STATE_STORAGE.md) · [Documentation index](INDEX.md)

## Available modes

The adapter registry and bearer authenticator are in-memory by default. Both accept an optional synchronous persistence implementation:

- FileAdapterRegistryPersistence stores registered adapter metadata.
- FileBearerAdapterCredentialPersistence stores SHA-256 token digests and their authenticated adapter identities.

These backends are intended for a single core process using a local filesystem. They are not a substitute for a transactional database or a production secret manager.

## Configuration

~~~ts
import {
  AdapterRegistry,
  createDefaultSchemaValidator,
  FileAdapterRegistryPersistence,
  FileBearerAdapterCredentialPersistence,
  InMemoryBearerAdapterAuthenticator,
  ProtocolValidator
} from "samp-ai";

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

Keep both files outside the public web root. Use separate paths for registry metadata and credential digests. Back up the data directory using the server's protected backup policy.

## Atomic write behavior

Each backend writes a versioned JSON snapshot. It creates a unique temporary file in the same directory, opens it with owner-only permissions, writes and fsyncs the contents, and atomically renames it over the destination file. Newly created data directories request owner-only permissions.

The registry snapshot is limited to 16 MiB. The credential snapshot is limited to 8 MiB. Existing paths are rejected when they are symlinks or are not regular files. Unsupported snapshot versions and malformed records cause startup to fail closed rather than silently discarding state.

The implementations are synchronous and do not coordinate multiple processes. Never point two core processes at the same state file.

## Adapter restart behavior

Adapter metadata survives a restart, but an old heartbeat is not proof that the game server is still connected. On load, every restored adapter is marked stale. It is excluded from active capability lookup until it sends a new valid adapter.hello handshake.

registerHello, unregister, and pruneStale persist registry changes. touch updates in-memory liveness only; heartbeat traffic does not rewrite the entire file. If the core crashes, adapters must reconnect before they are considered active.

## Credential handling

The authenticator hashes each configured bearer token with SHA-256 and persists only its 64-character hexadecimal digest plus the adapter/server identity. The raw token is never written to the credential snapshot. Tokens are compared with timingSafeEqual.

SHA-256 is not a password hashing scheme. This design relies on adapter tokens being generated with a cryptographically secure random source and having high entropy. Protect the credential file and its backups as sensitive authentication data. File permissions do not encrypt the contents.

Credentials can be added and revoked through trusted host code using addCredential and revokeCredential. A storage failure is reported before the corresponding in-memory mutation is applied.

## Operational limits and production path

- **Single process only:** there is no inter-process lock, compare-and-swap, or transactional coordination.
- **Synchronous I/O:** mutations can block the Node.js event loop while a full snapshot is written.
- **No distributed consistency:** separate core instances do not share live adapter registration or credential changes.
- **No encryption at rest:** use protected filesystem access and encrypted backups.
- **No credential administration API:** provisioning and rotation must be performed by trusted host code.

For multi-instance deployments, the optional asynchronous PostgreSQL implementations are documented in [PostgreSQL Adapter Registry and Credential Storage](POSTGRESQL_ADAPTER_RUNTIME_STATE.md). They share adapter metadata across gateway processes and store bearer-token digests with revocation and atomic rotation. The local file classes remain synchronous and single-process only. Production deployments still need protected database access, secure secret delivery, trusted human/actor authorization, and an administrative provisioning workflow.
