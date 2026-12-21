import assert from "node:assert/strict";
import { test } from "node:test";
import {
  InMemoryMappingObjectCatalog,
  MappingDraftValidationError,
  MappingDraftValidator
} from "../src/index.js";
import type { MappingDraftContent, MappingObjectCatalogEntry } from "../src/index.js";

const scope = {
  serverInstanceId: "mapping-server",
  projectId: "hospital"
};

const entries: readonly MappingObjectCatalogEntry[] = [
  {
    modelId: 19377,
    displayName: "Hospital Wall",
    category: "building.wall",
    source: {
      name: "Host-curated object catalog",
      uri: "https://catalog.example.org/objects/19377",
      license: "Host-managed metadata"
    },
    verifiedAt: "2026-12-20T00:00:00.000Z"
  },
  {
    modelId: 19378,
    displayName: "Hospital Door",
    category: "building.door",
    source: {
      name: "Host-curated object catalog",
      uri: "https://catalog.example.org/objects/19378",
      license: "Host-managed metadata"
    }
  }
];

const firstDraft: MappingDraftContent = {
  draftId: "hospital-draft-01",
  projectId: "hospital",
  objectId: "hospital-wall-01",
  modelId: 19377,
  position: { x: 100, y: 200, z: 5 },
  rotation: { x: -90, y: 360, z: 450 },
  interiorId: 0,
  virtualWorldId: 0
};

test("mapping draft validator checks host catalog provenance and normalizes rotations", async () => {
  const catalog = new InMemoryMappingObjectCatalog(entries);
  const validator = new MappingDraftValidator(catalog);
  const secondDraft: MappingDraftContent = {
    ...firstDraft,
    objectId: "hospital-door-01",
    modelId: 19378,
    position: { x: 101, y: 200, z: 5 },
    rotation: { x: 0, y: 0, z: 0 }
  };

  const validated = await validator.validate([firstDraft, secondDraft], scope);
  assert.equal(validated.length, 2);
  assert.deepEqual(validated[0]?.rotation, { x: 270, y: 0, z: 90 });
  assert.deepEqual(validated[0]?.position, firstDraft.position);
  assert.ok(Object.isFrozen(validated));
  assert.equal((await catalog.getModel(19377))?.source.license, "Host-managed metadata");
});

test("mapping draft validator rejects models absent from the curated catalog", async () => {
  const validator = new MappingDraftValidator(new InMemoryMappingObjectCatalog(entries));
  await assert.rejects(
    () => validator.validate([{ ...firstDraft, modelId: 19379 }], scope),
    (error: unknown) =>
      error instanceof MappingDraftValidationError &&
      error.issues.some((issue) => issue.code === "MODEL_NOT_IN_CATALOG")
  );
});

test("mapping draft validator rejects invalid geometry, wrong scope, and duplicate placements", async () => {
  const validator = new MappingDraftValidator(new InMemoryMappingObjectCatalog(entries), {
    maxCoordinateMagnitude: 500
  });
  const duplicate = {
    ...firstDraft,
    objectId: "hospital-wall-02",
    position: { x: 100.0001, y: 200, z: 5 }
  };
  const invalid = {
    ...firstDraft,
    objectId: "hospital-wall-03",
    projectId: "another-project",
    position: { x: Number.NaN, y: 200, z: 5 },
    rotation: { x: 0, y: 1_000_001, z: 0 },
    interiorId: 256,
    virtualWorldId: -1
  };

  await assert.rejects(
    () => validator.validate([firstDraft, duplicate, invalid], scope),
    (error: unknown) => {
      if (!(error instanceof MappingDraftValidationError)) return false;
      const codes = new Set(error.issues.map((issue) => issue.code));
      return (
        codes.has("DUPLICATE_PLACEMENT") &&
        codes.has("PROJECT_SCOPE_MISMATCH") &&
        codes.has("POSITION_OUT_OF_RANGE") &&
        codes.has("ROTATION_INVALID") &&
        codes.has("INTERIOR_INVALID") &&
        codes.has("VIRTUAL_WORLD_INVALID")
      );
    }
  );
});

test("mapping draft validator rejects duplicate object IDs and malformed catalog provenance", async () => {
  const validator = new MappingDraftValidator(new InMemoryMappingObjectCatalog(entries));
  const duplicateId = {
    ...firstDraft,
    position: { x: 110, y: 200, z: 5 }
  };
  await assert.rejects(
    () => validator.validate([firstDraft, duplicateId], scope),
    (error: unknown) =>
      error instanceof MappingDraftValidationError &&
      error.issues.some((issue) => issue.code === "DUPLICATE_OBJECT_ID")
  );

  assert.throws(
    () => new InMemoryMappingObjectCatalog([
      {
        ...entries[0]!,
        source: {
          name: "Invalid source",
          uri: "javascript:alert(1)",
          license: "unknown"
        }
      }
    ]),
    { code: "MAPPING_CATALOG_ENTRY_INVALID" }
  );
  assert.throws(
    () => new InMemoryMappingObjectCatalog([entries[0]!, entries[0]!]),
    { code: "MAPPING_CATALOG_DUPLICATE_MODEL" }
  );
});
