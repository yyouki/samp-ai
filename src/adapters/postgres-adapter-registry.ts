import { SampAiError } from "../core/errors.js";
import { ProtocolValidator, type AdapterHelloMessage } from "../protocol/protocol-validator.js";
import type {
  AuthenticatedAdapterIdentity,
  RegisteredAdapter
} from "./adapter-registry.js";
import type {
  PostgresClientLike,
  PostgresPoolLike
} from "./postgres-adapter-task-queue.js";

interface StoredAdapterRow extends Record<string, unknown> {
  server_instance_id: string;
  adapter_id: string;
  protocol: string;
  name: string;
  version: string;
  runtime: string;
  runtime_version: string | null;
  capabilities: string[];
  limits: unknown;
  connected_at: Date | string;
  last_seen_at: Date | string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parseTimestamp(value: unknown, field: string): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) {
    throw new SampAiError(
      "PostgreSQL adapter field " + field + " is not a valid timestamp.",
      "ADAPTER_STORAGE_ROW_INVALID"
    );
  }
  return date.toISOString();
}

function mapAdapterRow(row: Record<string, unknown>): RegisteredAdapter {
  const capabilities = row.capabilities;
  let limits: unknown = row.limits;
  if (typeof limits === "string") {
    try {
      limits = JSON.parse(limits) as unknown;
    } catch {
      throw new SampAiError("PostgreSQL adapter limits contain invalid JSON.", "ADAPTER_STORAGE_ROW_INVALID");
    }
  }

  if (
    !isNonEmptyString(row.adapter_id) ||
    !isNonEmptyString(row.server_instance_id) ||
    !isNonEmptyString(row.protocol) ||
    !isNonEmptyString(row.name) ||
    !isNonEmptyString(row.version) ||
    !isNonEmptyString(row.runtime) ||
    (row.runtime_version !== null && row.runtime_version !== undefined &&
      !isNonEmptyString(row.runtime_version)) ||
    !Array.isArray(capabilities) ||
    !capabilities.every(isNonEmptyString) ||
    !isRecord(limits) ||
    !Number.isSafeInteger(limits.maxOperationsPerBatch) ||
    !Number.isSafeInteger(limits.maxObjectsPerProject)
  ) {
    throw new SampAiError("PostgreSQL returned a malformed adapter record.", "ADAPTER_STORAGE_ROW_INVALID");
  }

  return Object.freeze({
    adapterId: row.adapter_id,
    serverInstanceId: row.server_instance_id,
    protocol: row.protocol,
    name: row.name,
    version: row.version,
    runtime: row.runtime,
    ...(row.runtime_version ? { runtimeVersion: row.runtime_version } : {}),
    capabilities: Object.freeze([...capabilities]),
    limits: Object.freeze({
      maxOperationsPerBatch: limits.maxOperationsPerBatch as number,
      maxObjectsPerProject: limits.maxObjectsPerProject as number
    }),
    connectedAt: parseTimestamp(row.connected_at, "connected_at"),
    lastSeenAt: parseTimestamp(row.last_seen_at, "last_seen_at")
  });
}

/**
 * Shared adapter registry backed by PostgreSQL.
 *
 * All liveness comparisons use the database clock so separate gateway
 * processes agree on whether an adapter heartbeat is stale.
 */
export class PostgresAdapterRegistry {
  private readonly supportedProtocols: ReadonlySet<string>;

  constructor(
    private readonly pool: PostgresPoolLike,
    private readonly protocol: ProtocolValidator,
    supportedProtocols: readonly string[] = ["sampai/0.1"],
    private readonly staleAfterMs = 60_000
  ) {
    if (!Number.isFinite(staleAfterMs) || staleAfterMs < 1000) {
      throw new Error("Adapter staleAfterMs must be at least 1000 milliseconds.");
    }
    this.supportedProtocols = new Set(supportedProtocols);
  }

  async registerHello(
    input: unknown,
    authenticatedIdentity: AuthenticatedAdapterIdentity
  ): Promise<RegisteredAdapter> {
    this.assertIdentity(authenticatedIdentity);
    const hello = this.protocol.validateAdapterHello(input);
    this.assertHelloIdentity(hello, authenticatedIdentity);

    if (!this.supportedProtocols.has(hello.protocol)) {
      throw new SampAiError(
        "Unsupported adapter protocol version: " + hello.protocol,
        "PROTOCOL_VERSION_UNSUPPORTED"
      );
    }

    return this.withClient(async (client) => {
      const result = await client.query(
        "INSERT INTO samp_ai_adapters (" +
          "server_instance_id, adapter_id, protocol, name, version, runtime, runtime_version, " +
          "capabilities, limits" +
        ") VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9::jsonb) " +
        "ON CONFLICT (server_instance_id, adapter_id) DO UPDATE SET " +
          "protocol = EXCLUDED.protocol, name = EXCLUDED.name, version = EXCLUDED.version, " +
          "runtime = EXCLUDED.runtime, runtime_version = EXCLUDED.runtime_version, " +
          "capabilities = EXCLUDED.capabilities, limits = EXCLUDED.limits, " +
          "connected_at = CASE WHEN samp_ai_adapters.last_seen_at < " +
            "clock_timestamp() - ($10::double precision * interval '1 millisecond') " +
            "THEN clock_timestamp() ELSE samp_ai_adapters.connected_at END, " +
          "last_seen_at = clock_timestamp() " +
        "RETURNING *",
        [
          authenticatedIdentity.serverInstanceId,
          authenticatedIdentity.adapterId,
          hello.protocol,
          hello.payload.adapter.name,
          hello.payload.adapter.version,
          hello.payload.adapter.runtime,
          hello.payload.adapter.runtime_version ?? null,
          [...hello.payload.capabilities],
          JSON.stringify({
            maxOperationsPerBatch: hello.payload.limits.max_operations_per_batch,
            maxObjectsPerProject: hello.payload.limits.max_objects_per_project
          }),
          this.staleAfterMs
        ]
      );

      const row = result.rows[0];
      if (!row) {
        throw new SampAiError("PostgreSQL did not return the registered adapter.", "ADAPTER_STORAGE_ROW_INVALID");
      }
      return mapAdapterRow(row);
    });
  }

  async getAdapter(
    serverInstanceId: string,
    adapterId: string
  ): Promise<RegisteredAdapter> {
    return this.withClient(async (client) => {
      const result = await client.query(
        "SELECT *, (last_seen_at >= clock_timestamp() - " +
          "($3::double precision * interval '1 millisecond')) AS is_fresh " +
        "FROM samp_ai_adapters WHERE server_instance_id = $1 AND adapter_id = $2",
        [serverInstanceId, adapterId, this.staleAfterMs]
      );
      const row = result.rows[0];
      if (!row) {
        throw new SampAiError("Adapter is not registered: " + adapterId, "ADAPTER_NOT_CONNECTED");
      }
      if (row.is_fresh !== true) {
        throw new SampAiError(
          "Adapter heartbeat expired; the adapter must reconnect with a new hello.",
          "ADAPTER_STALE"
        );
      }
      return mapAdapterRow(row);
    });
  }

  async touch(serverInstanceId: string, adapterId: string): Promise<RegisteredAdapter> {
    return this.withClient(async (client) => {
      const updated = await client.query(
        "UPDATE samp_ai_adapters SET last_seen_at = clock_timestamp() " +
        "WHERE server_instance_id = $1 AND adapter_id = $2 " +
        "AND last_seen_at >= clock_timestamp() - " +
          "($3::double precision * interval '1 millisecond') RETURNING *",
        [serverInstanceId, adapterId, this.staleAfterMs]
      );
      if (updated.rows[0]) return mapAdapterRow(updated.rows[0]);

      const existing = await client.query(
        "SELECT adapter_id FROM samp_ai_adapters WHERE server_instance_id = $1 AND adapter_id = $2",
        [serverInstanceId, adapterId]
      );
      if (existing.rows[0]) {
        throw new SampAiError(
          "Adapter heartbeat expired; send a new hello to reconnect.",
          "ADAPTER_STALE"
        );
      }
      throw new SampAiError("Adapter is not registered: " + adapterId, "ADAPTER_NOT_CONNECTED");
    });
  }

  async unregister(serverInstanceId: string, adapterId: string): Promise<boolean> {
    return this.withClient(async (client) => {
      const result = await client.query(
        "DELETE FROM samp_ai_adapters WHERE server_instance_id = $1 AND adapter_id = $2 RETURNING adapter_id",
        [serverInstanceId, adapterId]
      );
      return result.rows.length > 0;
    });
  }

  async getServerCapabilities(serverInstanceId: string): Promise<readonly string[]> {
    return this.withClient(async (client) => {
      const result = await client.query(
        "SELECT DISTINCT capability.value AS capability FROM samp_ai_adapters " +
        "CROSS JOIN LATERAL unnest(capabilities) AS capability(value) " +
        "WHERE server_instance_id = $1 AND last_seen_at >= clock_timestamp() - " +
          "($2::double precision * interval '1 millisecond') ORDER BY capability",
        [serverInstanceId, this.staleAfterMs]
      );
      const capabilities = result.rows.map((row) => row.capability);
      if (capabilities.length === 0) {
        throw new SampAiError(
          "No active authenticated adapter is connected for server: " + serverInstanceId,
          "ADAPTER_NOT_CONNECTED"
        );
      }
      return Object.freeze(capabilities as string[]);
    });
  }

  async assertCapabilities(
    serverInstanceId: string,
    requiredCapabilities: readonly string[]
  ): Promise<void> {
    const available = new Set(await this.getServerCapabilities(serverInstanceId));
    const missing = requiredCapabilities.filter((capability) => !available.has(capability));
    if (missing.length > 0) {
      throw new SampAiError(
        "Server adapters do not provide: " + missing.join(", "),
        "CAPABILITY_UNAVAILABLE"
      );
    }
  }

  async list(
    serverInstanceId?: string,
    includeStale = false
  ): Promise<readonly RegisteredAdapter[]> {
    return this.withClient(async (client) => {
      const result = await client.query(
        "SELECT * FROM samp_ai_adapters " +
        "WHERE ($1::text IS NULL OR server_instance_id = $1) " +
        "AND ($2::boolean OR last_seen_at >= clock_timestamp() - " +
          "($3::double precision * interval '1 millisecond')) " +
        "ORDER BY server_instance_id, adapter_id",
        [serverInstanceId ?? null, includeStale, this.staleAfterMs]
      );
      return Object.freeze(result.rows.map(mapAdapterRow));
    });
  }

  async pruneStale(): Promise<number> {
    return this.withClient(async (client) => {
      const result = await client.query(
        "DELETE FROM samp_ai_adapters WHERE last_seen_at < clock_timestamp() - " +
        "($1::double precision * interval '1 millisecond') RETURNING adapter_id",
        [this.staleAfterMs]
      );
      return result.rowCount ?? result.rows.length;
    });
  }

  private assertIdentity(identity: AuthenticatedAdapterIdentity): void {
    if (
      !isNonEmptyString(identity.adapterId) ||
      identity.adapterId.length > 128 ||
      !isNonEmptyString(identity.serverInstanceId) ||
      identity.serverInstanceId.length > 128
    ) {
      throw new SampAiError(
        "Authenticated adapter and server identifiers must be non-empty and at most 128 characters.",
        "ADAPTER_IDENTITY_INVALID"
      );
    }
  }

  private assertHelloIdentity(
    hello: AdapterHelloMessage,
    identity: AuthenticatedAdapterIdentity
  ): void {
    if (hello.server_instance_id !== identity.serverInstanceId) {
      throw new SampAiError(
        "Adapter hello server identity does not match its authenticated credential.",
        "ADAPTER_IDENTITY_MISMATCH"
      );
    }
    if (hello.payload.adapter.name !== identity.adapterId) {
      throw new SampAiError(
        "Adapter name does not match its authenticated adapter identity.",
        "ADAPTER_IDENTITY_MISMATCH"
      );
    }
  }

  private async withClient<T>(operation: (client: PostgresClientLike) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      return await operation(client);
    } finally {
      client.release();
    }
  }
}
