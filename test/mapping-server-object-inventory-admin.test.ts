import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ScopedMappingServerObjectInventoryAuthorizer,
  TrustedMappingServerObjectInventoryService
} from "../src/security/mapping-server-object-inventory-service.js";
import type {
  MappingServerObjectInventoryAuthorizer
} from "../src/security/mapping-server-object-inventory-service.js";
import type {
  MappingServerObjectInventoryPort,
  MappingServerObjectInventoryRecord,
  RequestMappingServerObjectCreateInput,
  RecordMappingServerRestartInput
} from "../src/mapping/server-object-inventory.js";
import type { ActorPermissionResolver } from "../src/security/execution-context-factory.js";

const scope = {
  serverInstanceId: "mapping-server",
  projectId: "hospital"
};

const record: MappingServerObjectInventoryRecord = {
  ...scope,
  objectId: "hospital-wall-01",
  revisionId: "fd8e2bf1-ef25-4cad-9c5e-0c2f77e5f0f2",
  snapshot: {
    objectId: "hospital-wall-01",
    modelId: 19377,
    position: { x: 10, y: 20, z: 5 },
    rotation: { x: 0, y: 0, z: 90 },
    interiorId: 0,
    virtualWorldId: 0
  },
  status: "create_pending",
  generation: 0,
  createdBy: "object-admin",
  createdAt: "2026-12-20T00:00:00.000Z",
  updatedBy: "object-admin",
  updatedAt: "2026-12-20T00:00:00.000Z",
  lastOperationId: "object-create-request-0001"
};

function createHarness(allowed = true) {
  const calls: Array<{ method: string; actorId?: string }> = [];
  const store = {
    async requestCreate(input: RequestMappingServerObjectCreateInput) {
      calls.push({ method: "requestCreate", actorId: input.actorId });
      return record;
    },
    async recordServerRestart(input: RecordMappingServerRestartInput) {
      calls.push({ method: "recordServerRestart", actorId: input.actorId });
      return {
        runtimeInstanceId: input.runtimeInstanceId,
        missingObjectIds: ["hospital-wall-01"],
        uncertainObjectIds: [],
        observedAt: "2026-12-20T00:00:00.000Z",
        replayed: false
      };
    }
  } as unknown as MappingServerObjectInventoryPort;

  const authorizer: MappingServerObjectInventoryAuthorizer = {
    async assertCanManage(principal, requestedScope) {
      assert.equal(principal.subject, "object-admin");
      assert.deepEqual(requestedScope, scope);
      if (!allowed) {
        throw Object.assign(new Error("Object inventory administration denied."), {
          code: "MAPPING_OBJECT_INVENTORY_ADMIN_DENIED"
        });
      }
    }
  };

  return {
    service: new TrustedMappingServerObjectInventoryService(store, authorizer),
    calls
  };
}

const input: Omit<RequestMappingServerObjectCreateInput, "actorId"> = {
  ...scope,
  objectId: "hospital-wall-01",
  operationId: "object-create-request-0001",
  reason: "Persist object intent before adapter dispatch.",
  revisionId: "fd8e2bf1-ef25-4cad-9c5e-0c2f77e5f0f2",
  snapshot: record.snapshot
};

test("trusted object inventory service derives actor identity and checks scoped authorization", async () => {
  const harness = createHarness();
  const result = await harness.service.requestCreate({ subject: "object-admin" }, input);
  assert.equal(result.status, "create_pending");
  assert.deepEqual(harness.calls, [{
    method: "requestCreate",
    actorId: "object-admin"
  }]);
});

test("object inventory administration denial happens before storage mutation", async () => {
  const harness = createHarness(false);
  await assert.rejects(
    harness.service.requestCreate({ subject: "object-admin" }, input),
    { code: "MAPPING_OBJECT_INVENTORY_ADMIN_DENIED" }
  );
  assert.deepEqual(harness.calls, []);
});

test("object inventory administration rejects untrusted identity and invalid project scope", async () => {
  const harness = createHarness();
  await assert.rejects(
    harness.service.requestCreate({ subject: "../root" }, input),
    { code: "MAPPING_OBJECT_INVENTORY_ADMIN_IDENTITY_INVALID" }
  );
  await assert.rejects(
    harness.service.requestCreate(
      { subject: "object-admin" },
      { ...input, projectId: "../other" }
    ),
    { code: "MAPPING_OBJECT_INVENTORY_ADMIN_SCOPE_INVALID" }
  );
  assert.deepEqual(harness.calls, []);
});


test("trusted restart observation derives actor identity and checks exact scope authorization", async () => {
  const harness = createHarness();
  const result = await harness.service.recordServerRestart(
    { subject: "object-admin" },
    {
      ...scope,
      runtimeInstanceId: "7b3b0dc6-5370-4c09-aab3-4d88a05b4f90",
      reason: "Verified full game-server process restart."
    }
  );
  assert.deepEqual(result.missingObjectIds, ["hospital-wall-01"]);
  assert.equal(result.replayed, false);
  assert.deepEqual(harness.calls, [{ method: "recordServerRestart", actorId: "object-admin" }]);
});

test("restart observation is refused before storage when host authorization is denied", async () => {
  const harness = createHarness(false);
  await assert.rejects(
    harness.service.recordServerRestart(
      { subject: "object-admin" },
      {
        ...scope,
        runtimeInstanceId: "7b3b0dc6-5370-4c09-aab3-4d88a05b4f90",
        reason: "Untrusted restart notice."
      }
    ),
    { code: "MAPPING_OBJECT_INVENTORY_ADMIN_DENIED" }
  );
  assert.deepEqual(harness.calls, []);
});

test("scoped object inventory authorizer requires exact permission and actor identity", async () => {
  const seen: Array<{ actorId: string; serverInstanceId: string; projectId?: string }> = [];
  const actors: ActorPermissionResolver = {
    async resolve(actorId, serverInstanceId, projectId) {
      seen.push({
        actorId,
        serverInstanceId,
        ...(projectId === undefined ? {} : { projectId })
      });
      return { id: actorId, permissions: ["mapping.view", "mapping.objects.manage"] };
    }
  };
  const authorizer = new ScopedMappingServerObjectInventoryAuthorizer(actors);
  await authorizer.assertCanManage({ subject: "object-admin" }, scope);
  assert.deepEqual(seen[0], {
    actorId: "object-admin",
    serverInstanceId: scope.serverInstanceId,
    projectId: scope.projectId
  });

  const denied = new ScopedMappingServerObjectInventoryAuthorizer({
    resolve: async (actorId) => ({ id: actorId, permissions: ["mapping.view"] })
  });
  await assert.rejects(
    denied.assertCanManage({ subject: "object-admin" }, scope),
    { code: "MAPPING_OBJECT_INVENTORY_ADMIN_DENIED" }
  );

  const mismatched = new ScopedMappingServerObjectInventoryAuthorizer({
    resolve: async () => ({ id: "other-actor", permissions: ["mapping.objects.manage"] })
  });
  await assert.rejects(
    mismatched.assertCanManage({ subject: "object-admin" }, scope),
    { code: "MAPPING_OBJECT_INVENTORY_ADMIN_IDENTITY_MISMATCH" }
  );
});
