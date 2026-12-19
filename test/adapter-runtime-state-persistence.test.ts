import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  AdapterRegistry,
  createDefaultSchemaValidator,
  FileAdapterRegistryPersistence,
  FileBearerAdapterCredentialPersistence,
  InMemoryBearerAdapterAuthenticator,
  ProtocolValidator,
  type AdapterRegistryPersistence,
  type BearerAdapterCredentialPersistence
} from "../src/index.js";

const identity = {
  adapterId: "sampai-pawn",
  serverInstanceId: "server-persistence-test"
};

const token = "adapter-persistence-token-12345678901234567890";

function createHello(messageId: string) {
  return {
    protocol: "sampai/0.1",
    message_id: messageId,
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
      capabilities: ["mapping.inspect"],
      limits: {
        max_operations_per_batch: 20,
        max_objects_per_project: 1000
      }
    }
  };
}

function createRegistry(persistence?: AdapterRegistryPersistence): AdapterRegistry {
  return new AdapterRegistry(
    new ProtocolValidator(createDefaultSchemaValidator()),
    ["sampai/0.1"],
    60_000,
    persistence
  );
}

function createTempDirectory(): string {
  return mkdtempSync(join(tmpdir(), "samp-ai-adapter-state-"));
}

test("adapter registry persists metadata and requires a fresh hello after restart", () => {
  const directory = createTempDirectory();
  const path = join(directory, "adapters.json");

  try {
    const persistence = new FileAdapterRegistryPersistence(path);
    const registry = createRegistry(persistence);
    const original = registry.registerHello(createHello("hello_persist_001"), identity);

    const restarted = createRegistry(persistence);
    assert.equal(restarted.list().length, 0);
    assert.equal(restarted.list(undefined, true).length, 1);
    assert.throws(
      () => restarted.getAdapter(identity.serverInstanceId, identity.adapterId),
      /heartbeat expired/
    );

    const reconnected = restarted.registerHello(
      createHello("hello_persist_002"),
      identity
    );
    assert.equal(reconnected.runtime, original.runtime);
    assert.ok(
      restarted.getServerCapabilities(identity.serverInstanceId).includes("mapping.inspect")
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("adapter unregister is persisted before the record is removed", () => {
  const directory = createTempDirectory();
  const path = join(directory, "adapters.json");

  try {
    const persistence = new FileAdapterRegistryPersistence(path);
    const registry = createRegistry(persistence);
    registry.registerHello(createHello("hello_persist_003"), identity);

    assert.equal(
      registry.unregister(identity.serverInstanceId, identity.adapterId),
      true
    );

    const restarted = createRegistry(persistence);
    assert.equal(restarted.list(undefined, true).length, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("bearer credentials survive restart as digests and remain revocable", async () => {
  const directory = createTempDirectory();
  const path = join(directory, "credentials.json");

  try {
    const persistence = new FileBearerAdapterCredentialPersistence(path);
    const authenticator = new InMemoryBearerAdapterAuthenticator(persistence);
    authenticator.addCredential(token, identity);

    const stored = readFileSync(path, "utf8");
    assert.equal(stored.includes(token), false);
    assert.match(stored, /"digest":"[0-9a-f]{64}"/);

    const restarted = new InMemoryBearerAdapterAuthenticator(persistence);
    assert.deepEqual(
      await restarted.authenticate("Bearer " + token),
      identity
    );

    assert.equal(restarted.revokeCredential(token), true);

    const afterRevoke = new InMemoryBearerAdapterAuthenticator(persistence);
    assert.equal(await afterRevoke.authenticate("Bearer " + token), undefined);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("failed persistence writes do not mutate registry or credential memory state", async () => {
  const failingRegistryPersistence: AdapterRegistryPersistence = {
    load: () => undefined,
    save: () => {
      throw new Error("disk unavailable");
    }
  };
  const registry = createRegistry(failingRegistryPersistence);

  assert.throws(
    () => registry.registerHello(createHello("hello_persist_004"), identity),
    /disk unavailable/
  );
  assert.equal(registry.list(undefined, true).length, 0);

  const failingCredentialPersistence: BearerAdapterCredentialPersistence = {
    load: () => undefined,
    save: () => {
      throw new Error("disk unavailable");
    }
  };
  const authenticator = new InMemoryBearerAdapterAuthenticator(
    failingCredentialPersistence
  );

  assert.throws(
    () => authenticator.addCredential(token, identity),
    /disk unavailable/
  );
  assert.equal(
    await authenticator.authenticate("Bearer " + token),
    undefined
  );
});

test("unsupported adapter and credential snapshot versions fail closed", () => {
  const directory = createTempDirectory();
  const registryPath = join(directory, "adapters.json");
  const credentialPath = join(directory, "credentials.json");

  try {
    writeFileSync(registryPath, JSON.stringify({ version: 99, adapters: [] }));
    assert.throws(
      () => createRegistry(new FileAdapterRegistryPersistence(registryPath)),
      /invalid or unsupported/
    );

    writeFileSync(
      credentialPath,
      JSON.stringify({ version: 99, credentials: [] })
    );
    assert.throws(
      () =>
        new InMemoryBearerAdapterAuthenticator(
          new FileBearerAdapterCredentialPersistence(credentialPath)
        ),
      /invalid or unsupported/
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("corrupt adapter state JSON is rejected instead of silently reset", () => {
  const directory = createTempDirectory();
  const path = join(directory, "credentials.json");

  try {
    writeFileSync(path, "{not valid json");
    assert.throws(
      () => new FileBearerAdapterCredentialPersistence(path).load(),
      /invalid JSON/
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
