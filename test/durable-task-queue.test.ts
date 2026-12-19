import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  AdapterActionRegistry,
  AdapterRegistry,
  AdapterTaskQueue,
  FileAdapterTaskQueuePersistence,
  JsonSchemaValidator,
  ProtocolValidator,
  createDefaultSchemaValidator,
  registerPawnAdapterActions,
  type AdapterTaskQueuePersistence as PersistencePort
} from "../src/index.js";

const adapterCapabilities = [
  "context.player_state",
  "mapping.create_object",
  "mapping.preview_player_object",
  "mapping.clear_player_preview",
  "mapping.begin_player_preview_edit",
  "mapping.get_player_preview_edit_result"
];

function createQueue(persistence?: PersistencePort): AdapterTaskQueue {
  const adapters = new AdapterRegistry(
    new ProtocolValidator(createDefaultSchemaValidator())
  );

  adapters.registerHello({
    protocol: "sampai/0.1",
    message_id: "durable_store_hello_001",
    type: "event",
    server_instance_id: "durable-store-server",
    timestamp: "2026-12-19T00:00:00Z",
    event: "adapter.hello",
    payload: {
      adapter: {
        name: "durable-store-pawn",
        version: "0.1.0",
        runtime: "open.mp"
      },
      capabilities: adapterCapabilities,
      limits: {
        max_operations_per_batch: 1,
        max_objects_per_project: 400
      }
    }
  }, {
    adapterId: "durable-store-pawn",
    serverInstanceId: "durable-store-server"
  });

  const actions = new AdapterActionRegistry();
  registerPawnAdapterActions(actions);

  const options = persistence ? { persistence } : {};
  return new AdapterTaskQueue(
    adapters,
    actions,
    new JsonSchemaValidator(),
    options
  );
}

function playerStateTask() {
  return {
    serverInstanceId: "durable-store-server",
    adapterId: "durable-store-pawn",
    actionId: "context.get_player_state",
    idempotencyKey: "player-state-restart-001",
    payload: { player_id: 7 }
  } as const;
}

function createObjectTask() {
  return {
    serverInstanceId: "durable-store-server",
    adapterId: "durable-store-pawn",
    actionId: "mapping.create_object",
    idempotencyKey: "global-object-restart-001",
    payload: {
      operation_id: "restart-object-op-001",
      object_id: "restart-object-001",
      project_id: "restart-project",
      model_id: 19377,
      position: { x: 100, y: 200, z: 5 },
      rotation: { x: 0, y: 0, z: 90 },
      interior_id: 0,
      virtual_world_id: 0
    }
  } as const;
}

function withTemporaryDirectory(run: (directory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), "samp-ai-task-store-"));
  try {
    run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("file-backed task queue preserves queued tasks and idempotency after restart", () => {
  withTemporaryDirectory((directory) => {
    const filePath = join(directory, "queue.json");
    const firstQueue = createQueue(new FileAdapterTaskQueuePersistence(filePath));
    const created = firstQueue.enqueue(playerStateTask());

    const restartedQueue = createQueue(new FileAdapterTaskQueuePersistence(filePath));
    const repeated = restartedQueue.enqueue(playerStateTask());

    assert.equal(repeated.taskId, created.taskId);
    assert.equal(repeated.state, "queued");
    assert.equal(restartedQueue.claimNext("durable-store-server", "durable-store-pawn")?.taskId, created.taskId);
  });
});

test("idempotent leased tasks are safely requeued after restart", () => {
  withTemporaryDirectory((directory) => {
    const filePath = join(directory, "queue.json");
    const firstQueue = createQueue(new FileAdapterTaskQueuePersistence(filePath));
    const task = firstQueue.enqueue(playerStateTask());
    const firstLease = firstQueue.claimNext("durable-store-server", "durable-store-pawn");

    assert.ok(firstLease);
    assert.equal(firstLease.taskId, task.taskId);
    assert.equal(firstLease.attempts, 1);

    // Lease tokens are process-local secrets and must not be written to disk.
    const storedFile = readFileSync(filePath, "utf8");
    assert.equal(storedFile.includes(firstLease.leaseToken), false);
    assert.equal(storedFile.includes("leaseToken"), false);

    const restartedQueue = createQueue(new FileAdapterTaskQueuePersistence(filePath));
    const recovered = restartedQueue.getTask(task.taskId, "durable-store-server");

    assert.equal(recovered.state, "queued");
    assert.equal(recovered.attempts, 1);

    const secondLease = restartedQueue.claimNext("durable-store-server", "durable-store-pawn");
    assert.ok(secondLease);
    assert.equal(secondLease.taskId, task.taskId);
    assert.equal(secondLease.attempts, 2);
  });
});

test("non-idempotent leased tasks become outcome-unknown after restart and are not redelivered", () => {
  withTemporaryDirectory((directory) => {
    const filePath = join(directory, "queue.json");
    const firstQueue = createQueue(new FileAdapterTaskQueuePersistence(filePath));
    const task = firstQueue.enqueue(createObjectTask());
    const lease = firstQueue.claimNext("durable-store-server", "durable-store-pawn");

    assert.ok(lease);
    assert.equal(lease.taskId, task.taskId);

    const restartedQueue = createQueue(new FileAdapterTaskQueuePersistence(filePath));
    const recovered = restartedQueue.getTask(task.taskId, "durable-store-server");

    assert.equal(recovered.state, "failed");
    assert.equal(recovered.result?.status, "failed");
    assert.equal(recovered.result?.error?.code, "TASK_OUTCOME_UNKNOWN");
    assert.equal(restartedQueue.claimNext("durable-store-server", "durable-store-pawn"), undefined);

    // Reusing the original idempotency key returns the uncertain task, not a duplicate.
    const duplicate = restartedQueue.enqueue(createObjectTask());
    assert.equal(duplicate.taskId, task.taskId);
    assert.equal(duplicate.state, "failed");
  });
});

test("completed task results remain available after restart", () => {
  withTemporaryDirectory((directory) => {
    const filePath = join(directory, "queue.json");
    const firstQueue = createQueue(new FileAdapterTaskQueuePersistence(filePath));
    const task = firstQueue.enqueue(playerStateTask());
    const lease = firstQueue.claimNext("durable-store-server", "durable-store-pawn");

    assert.ok(lease);
    firstQueue.complete(
      "durable-store-server",
      "durable-store-pawn",
      lease.taskId,
      lease.leaseToken,
      {
        status: "succeeded",
        output: {
          player_id: 7,
          found: true,
          session_id: "player-seven-session"
        }
      }
    );

    const restartedQueue = createQueue(new FileAdapterTaskQueuePersistence(filePath));
    const restored = restartedQueue.getTask(task.taskId, "durable-store-server");

    assert.equal(restored.state, "succeeded");
    assert.deepEqual(restored.result?.output, {
      player_id: 7,
      found: true,
      session_id: "player-seven-session"
    });
  });
});

test("failed persistence writes roll back queue mutations before returning", () => {
  let shouldFail = true;
  const persistence: PersistencePort = {
    load: () => undefined,
    save: () => {
      if (shouldFail) throw new Error("simulated disk failure");
    }
  };
  const queue = createQueue(persistence);

  assert.throws(
    () => queue.enqueue(playerStateTask()),
    /simulated disk failure/
  );

  // Once storage recovers, the same idempotency key can be committed normally.
  shouldFail = false;
  const created = queue.enqueue(playerStateTask());
  assert.equal(created.state, "queued");
  assert.ok(queue.claimNext("durable-store-server", "durable-store-pawn"));
});

test("file-backed persistence rejects corrupted snapshots", () => {
  withTemporaryDirectory((directory) => {
    const filePath = join(directory, "queue.json");
    writeFileSync(filePath, "{not-json", "utf8");

    assert.throws(
      () => createQueue(new FileAdapterTaskQueuePersistence(filePath)),
      /Task persistence file contains invalid JSON/
    );
  });
});

test("file-backed persistence rejects unsupported snapshot versions", () => {
  withTemporaryDirectory((directory) => {
    const filePath = join(directory, "queue.json");
    writeFileSync(filePath, JSON.stringify({ version: 99, tasks: [] }), "utf8");

    assert.throws(
      () => createQueue(new FileAdapterTaskQueuePersistence(filePath)),
      /unsupported format/
    );
  });
});
