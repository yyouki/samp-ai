import assert from "node:assert/strict";
import { test } from "node:test";
import {
  InMemoryMappingObjectCatalog,
  InMemoryMappingTemplateCatalog,
  MappingDraftValidator,
  MappingTemplateExpansionService
} from "../src/index.js";
import type {
  MappingObjectGroupTemplate,
  MappingTemplateExpansionInput
} from "../src/index.js";

const template: MappingObjectGroupTemplate = {
  templateId: "hospital-entry",
  name: "Hospital Entry Group",
  version: "1.0.0",
  description: "Reusable entrance pillars.",
  source: {
    name: "Hospital mapping team",
    license: "Project-owned template"
  },
  entries: [
    {
      key: "left-pillar",
      modelId: 19377,
      offset: { x: -1, y: 0, z: 0 },
      rotationOffset: { x: 0, y: 0, z: 10 }
    },
    {
      key: "right-pillar",
      modelId: 19378,
      offset: { x: 1, y: 0, z: 0 },
      rotationOffset: { x: 0, y: 0, z: 20 }
    }
  ]
};

function createService(allowedModelIds: readonly number[] = [19377, 19378]) {
  const modelCatalog = new InMemoryMappingObjectCatalog(
    allowedModelIds.map((modelId) => ({
      modelId,
      displayName: "Pillar " + modelId,
      category: "building.pillar",
      source: {
        name: "Host-curated model catalog",
        license: "Host-managed metadata"
      }
    }))
  );
  return new MappingTemplateExpansionService(
    new InMemoryMappingTemplateCatalog([template]),
    new MappingDraftValidator(modelCatalog)
  );
}

function input(overrides: Partial<MappingTemplateExpansionInput> = {}): MappingTemplateExpansionInput {
  return {
    serverInstanceId: "mapping-server",
    projectId: "hospital",
    draftId: "hospital-draft-01",
    objectIdPrefix: "hospital-entry-a",
    anchor: {
      anchorId: "hospital-anchor",
      position: { x: 100, y: 200, z: 5 },
      headingDegrees: 0,
      interiorId: 0,
      virtualWorldId: 7
    },
    ...overrides
  };
}

test("mapping template expansion creates reusable drafts relative to the selected anchor", async () => {
  const service = createService();
  const first = await service.expand("hospital-entry", input());
  const second = await service.expand("hospital-entry", input({
    draftId: "hospital-draft-02",
    objectIdPrefix: "hospital-entry-b",
    anchor: {
      anchorId: "hospital-anchor-west",
      position: { x: 500, y: 600, z: 8 },
      headingDegrees: 90,
      interiorId: 1,
      virtualWorldId: 9
    }
  }));

  assert.equal(first.templateId, "hospital-entry");
  assert.equal(first.templateVersion, "1.0.0");
  assert.equal(first.source.name, "Hospital mapping team");
  assert.deepEqual(first.drafts.map((draft) => draft.objectId), [
    "hospital-entry-a.left-pillar",
    "hospital-entry-a.right-pillar"
  ]);
  assert.deepEqual(first.drafts.map((draft) => draft.position), [
    { x: 99, y: 200, z: 5 },
    { x: 101, y: 200, z: 5 }
  ]);
  assert.deepEqual(first.drafts.map((draft) => draft.rotation.z), [10, 20]);
  assert.equal(first.drafts[0]?.projectId, "hospital");
  assert.equal(first.drafts[0]?.draftId, "hospital-draft-01");
  assert.equal(first.drafts[0]?.virtualWorldId, 7);
  assert.deepEqual(second.drafts.map((draft) => draft.objectId), [
    "hospital-entry-b.left-pillar",
    "hospital-entry-b.right-pillar"
  ]);
  assert.deepEqual(second.drafts.map((draft) => draft.position), [
    { x: 500, y: 599, z: 8 },
    { x: 500, y: 601, z: 8 }
  ]);
  assert.equal(second.drafts[0]?.interiorId, 1);
  assert.equal(second.drafts[0]?.virtualWorldId, 9);
  assert.ok(Object.isFrozen(first.drafts));
});

test("mapping template expansion rejects a model not allowed by the host catalog", async () => {
  await assert.rejects(
    () => createService([19377]).expand("hospital-entry", input()),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "MAPPING_DRAFT_INVALID"
  );
});

test("mapping template catalog rejects duplicate IDs and duplicate entry keys", () => {
  assert.throws(
    () => new InMemoryMappingTemplateCatalog([template, template]),
    { code: "MAPPING_TEMPLATE_DUPLICATE_ID" }
  );
  assert.throws(
    () => new InMemoryMappingTemplateCatalog([{
      ...template,
      entries: [template.entries[0]!, { ...template.entries[0]! }]
    }]),
    { code: "MAPPING_TEMPLATE_DUPLICATE_KEY" }
  );
});

test("mapping template catalog rejects executable fields and unsafe source URLs", () => {
  assert.throws(
    () => new InMemoryMappingTemplateCatalog([{
      ...template,
      script: "return process.env"
    } as MappingObjectGroupTemplate & { script: string }]),
    { code: "MAPPING_TEMPLATE_UNSUPPORTED_FIELD" }
  );
  assert.throws(
    () => new InMemoryMappingTemplateCatalog([{
      ...template,
      source: {
        name: "External template",
        license: "unknown",
        uri: "javascript:alert(1)"
      }
    }]),
    { code: "MAPPING_TEMPLATE_INVALID" }
  );
  assert.throws(
    () => new InMemoryMappingTemplateCatalog([{
      ...template,
      entries: [{
        ...template.entries[0]!,
        offset: { x: Number.NaN, y: 0, z: 0 }
      }]
    }]),
    { code: "MAPPING_TEMPLATE_INVALID" }
  );
});

test("mapping template expansion rejects unknown templates and unsafe object IDs", async () => {
  const service = createService();
  await assert.rejects(
    () => service.expand("unknown-template", input()),
    { code: "MAPPING_TEMPLATE_NOT_FOUND" }
  );
  await assert.rejects(
    () => service.expand("hospital-entry", input({ objectIdPrefix: "../escape" })),
    { code: "MAPPING_TEMPLATE_INVALID" }
  );
  await assert.rejects(
    () => service.expand("hospital-entry", input({
      objectIdPrefix: "a".repeat(100)
    })),
    { code: "MAPPING_TEMPLATE_INVALID" }
  );
});
