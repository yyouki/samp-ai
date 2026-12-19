import { SampAiError } from "../core/errors.js";
import { ProtocolValidator } from "../protocol/protocol-validator.js";
import type { AdapterRegistryPersistence } from "./adapter-runtime-state-persistence.js";

export interface AuthenticatedAdapterIdentity {
  readonly adapterId: string;
  readonly serverInstanceId: string;
}

export interface RegisteredAdapter {
  readonly adapterId: string;
  readonly serverInstanceId: string;
  readonly protocol: string;
  readonly name: string;
  readonly version: string;
  readonly runtime: string;
  readonly runtimeVersion?: string;
  readonly capabilities: readonly string[];
  readonly limits: {
    readonly maxOperationsPerBatch: number;
    readonly maxObjectsPerProject: number;
  };
  readonly connectedAt: string;
  readonly lastSeenAt: string;
}

export type AdapterRegistryMaybePromise<T> = T | Promise<T>;

export interface AdapterRegistryLookupPort {
  getAdapter(
    serverInstanceId: string,
    adapterId: string
  ): AdapterRegistryMaybePromise<RegisteredAdapter>;
}

export interface AdapterRegistryGatewayPort extends AdapterRegistryLookupPort {
  registerHello(
    input: unknown,
    authenticatedIdentity: AuthenticatedAdapterIdentity
  ): AdapterRegistryMaybePromise<RegisteredAdapter>;
  touch(
    serverInstanceId: string,
    adapterId: string
  ): AdapterRegistryMaybePromise<RegisteredAdapter>;
  unregister(
    serverInstanceId: string,
    adapterId: string
  ): AdapterRegistryMaybePromise<boolean>;
}

export class AdapterRegistry {
  private readonly adapters = new Map<string, RegisteredAdapter>();
  private readonly supportedProtocols: ReadonlySet<string>;

  constructor(
    private readonly protocol: ProtocolValidator,
    supportedProtocols: readonly string[] = ["sampai/0.1"],
    private readonly staleAfterMs = 60_000,
    private readonly persistence?: AdapterRegistryPersistence
  ) {
    if (!Number.isFinite(staleAfterMs) || staleAfterMs < 1000) {
      throw new Error("Adapter staleAfterMs must be at least 1000 milliseconds.");
    }
    this.supportedProtocols = new Set(supportedProtocols);

    const persisted = this.persistence?.load();
    if (persisted !== undefined) this.restore(persisted);
  }

  registerHello(
    input: unknown,
    authenticatedIdentity: AuthenticatedAdapterIdentity
  ): RegisteredAdapter {
    if (!authenticatedIdentity.adapterId.trim() || !authenticatedIdentity.serverInstanceId.trim()) {
      throw new SampAiError(
        "Authenticated adapter and server identifiers must be non-empty.",
        "ADAPTER_IDENTITY_INVALID"
      );
    }

    const hello = this.protocol.validateAdapterHello(input);

    if (hello.server_instance_id !== authenticatedIdentity.serverInstanceId) {
      throw new SampAiError(
        "Adapter hello server identity does not match its authenticated credential.",
        "ADAPTER_IDENTITY_MISMATCH"
      );
    }

    if (hello.payload.adapter.name !== authenticatedIdentity.adapterId) {
      throw new SampAiError(
        "Adapter name does not match its authenticated adapter identity.",
        "ADAPTER_IDENTITY_MISMATCH"
      );
    }

    if (!this.supportedProtocols.has(hello.protocol)) {
      throw new SampAiError(
        "Unsupported adapter protocol version: " + hello.protocol,
        "PROTOCOL_VERSION_UNSUPPORTED"
      );
    }

    const now = new Date().toISOString();
    const key = this.getKey(
      authenticatedIdentity.serverInstanceId,
      authenticatedIdentity.adapterId
    );
    const existing = this.adapters.get(key);

    const registered: RegisteredAdapter = Object.freeze({
      adapterId: authenticatedIdentity.adapterId,
      serverInstanceId: authenticatedIdentity.serverInstanceId,
      protocol: hello.protocol,
      name: hello.payload.adapter.name,
      version: hello.payload.adapter.version,
      runtime: hello.payload.adapter.runtime,
      ...(hello.payload.adapter.runtime_version
        ? { runtimeVersion: hello.payload.adapter.runtime_version }
        : {}),
      capabilities: Object.freeze([...hello.payload.capabilities]),
      limits: Object.freeze({
        maxOperationsPerBatch: hello.payload.limits.max_operations_per_batch,
        maxObjectsPerProject: hello.payload.limits.max_objects_per_project
      }),
      connectedAt: existing?.connectedAt ?? now,
      lastSeenAt: now
    });

    const records = [...this.adapters.entries()]
      .filter(([entryKey]) => entryKey !== key)
      .map(([, adapter]) => adapter);
    this.persistRecords([...records, registered]);
    this.adapters.set(key, registered);
    return registered;
  }

  getAdapter(serverInstanceId: string, adapterId: string): RegisteredAdapter {
    const adapter = this.adapters.get(this.getKey(serverInstanceId, adapterId));

    if (!adapter) {
      throw new SampAiError(
        "Adapter is not registered: " + adapterId,
        "ADAPTER_NOT_CONNECTED"
      );
    }

    if (!this.isFresh(adapter)) {
      throw new SampAiError(
        "Adapter heartbeat expired; the adapter must reconnect with a new hello.",
        "ADAPTER_STALE"
      );
    }

    return adapter;
  }

  getServerCapabilities(serverInstanceId: string): readonly string[] {
    const connected = [...this.adapters.values()].filter(
      (adapter) =>
        adapter.serverInstanceId === serverInstanceId &&
        this.isFresh(adapter)
    );

    if (connected.length === 0) {
      throw new SampAiError(
        "No active authenticated adapter is connected for server: " + serverInstanceId,
        "ADAPTER_NOT_CONNECTED"
      );
    }

    return Object.freeze([
      ...new Set(connected.flatMap((adapter) => adapter.capabilities))
    ]);
  }

  assertCapabilities(
    serverInstanceId: string,
    requiredCapabilities: readonly string[]
  ): void {
    const available = new Set(this.getServerCapabilities(serverInstanceId));
    const missing = requiredCapabilities.filter(
      (capability) => !available.has(capability)
    );

    if (missing.length > 0) {
      throw new SampAiError(
        "Server adapters do not provide: " + missing.join(", "),
        "CAPABILITY_UNAVAILABLE"
      );
    }
  }

  touch(serverInstanceId: string, adapterId: string): RegisteredAdapter {
    const key = this.getKey(serverInstanceId, adapterId);
    const current = this.adapters.get(key);

    if (!current) {
      throw new SampAiError(
        "Adapter is not registered: " + adapterId,
        "ADAPTER_NOT_CONNECTED"
      );
    }

    if (!this.isFresh(current)) {
      throw new SampAiError(
        "Adapter heartbeat expired; send a new hello to reconnect.",
        "ADAPTER_STALE"
      );
    }

    const updated = Object.freeze({
      ...current,
      lastSeenAt: new Date().toISOString()
    });
    this.adapters.set(key, updated);
    return updated;
  }

  unregister(serverInstanceId: string, adapterId: string): boolean {
    const key = this.getKey(serverInstanceId, adapterId);
    if (!this.adapters.has(key)) return false;

    const records = [...this.adapters.entries()]
      .filter(([entryKey]) => entryKey !== key)
      .map(([, adapter]) => adapter);
    this.persistRecords(records);
    return this.adapters.delete(key);
  }

  pruneStale(): number {
    const staleKeys = [...this.adapters.entries()]
      .filter(([, adapter]) => !this.isFresh(adapter))
      .map(([key]) => key);

    if (staleKeys.length === 0) return 0;

    const stale = new Set(staleKeys);
    const records = [...this.adapters.entries()]
      .filter(([key]) => !stale.has(key))
      .map(([, adapter]) => adapter);
    this.persistRecords(records);

    for (const key of staleKeys) this.adapters.delete(key);
    return staleKeys.length;
  }

  list(
    serverInstanceId?: string,
    includeStale = false
  ): readonly RegisteredAdapter[] {
    const records = [...this.adapters.values()].filter(
      (adapter) =>
        (serverInstanceId === undefined ||
          adapter.serverInstanceId === serverInstanceId) &&
        (includeStale || this.isFresh(adapter))
    );

    return Object.freeze(records);
  }

  private persistRecords(records: readonly RegisteredAdapter[]): void {
    this.persistence?.save({ version: 1, adapters: records });
  }

  private restore(snapshot: unknown): void {
    if (
      !isRecord(snapshot) ||
      snapshot.version !== 1 ||
      !Array.isArray(snapshot.adapters) ||
      snapshot.adapters.length > 10_000
    ) {
      throw new Error("Persisted adapter registry snapshot is invalid or unsupported.");
    }

    const staleTimestamp = new Date(0).toISOString();

    for (const value of snapshot.adapters) {
      if (!isRecord(value)) {
        throw new Error("Persisted adapter registry contains an invalid record.");
      }

      const adapterId = value.adapterId;
      const serverInstanceId = value.serverInstanceId;
      const protocol = value.protocol;
      const name = value.name;
      const version = value.version;
      const runtime = value.runtime;
      const runtimeVersion = value.runtimeVersion;
      const capabilities = value.capabilities;
      const limits = value.limits;
      const connectedAt = value.connectedAt;
      const lastSeenAt = value.lastSeenAt;

      if (
        !isNonEmptyString(adapterId) ||
        !isNonEmptyString(serverInstanceId) ||
        !isNonEmptyString(protocol) ||
        !isNonEmptyString(name) ||
        !isNonEmptyString(version) ||
        !isNonEmptyString(runtime) ||
        (runtimeVersion !== undefined && !isNonEmptyString(runtimeVersion)) ||
        !Array.isArray(capabilities) ||
        !capabilities.every(isNonEmptyString) ||
        !isRecord(limits) ||
        !isNonNegativeSafeInteger(limits.maxOperationsPerBatch) ||
        !isNonNegativeSafeInteger(limits.maxObjectsPerProject) ||
        !isValidTimestamp(connectedAt) ||
        !isValidTimestamp(lastSeenAt)
      ) {
        throw new Error("Persisted adapter registry contains an invalid record.");
      }

      const adapter: RegisteredAdapter = Object.freeze({
        adapterId,
        serverInstanceId,
        protocol,
        name,
        version,
        runtime,
        ...(runtimeVersion === undefined ? {} : { runtimeVersion }),
        capabilities: Object.freeze([...capabilities]),
        limits: Object.freeze({
          maxOperationsPerBatch: limits.maxOperationsPerBatch,
          maxObjectsPerProject: limits.maxObjectsPerProject
        }),
        connectedAt,
        // A prior process cannot prove that the adapter is still connected.
        lastSeenAt: staleTimestamp
      });

      const key = this.getKey(serverInstanceId, adapterId);
      if (this.adapters.has(key)) {
        throw new Error("Persisted adapter registry contains a duplicate identity.");
      }

      this.adapters.set(key, adapter);
    }
  }

  private isFresh(adapter: RegisteredAdapter): boolean {
    const lastSeen = Date.parse(adapter.lastSeenAt);
    return Number.isFinite(lastSeen) &&
      Date.now() - lastSeen <= this.staleAfterMs;
  }

  private getKey(serverInstanceId: string, adapterId: string): string {
    return serverInstanceId + "::" + adapterId;
  }
}


function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
