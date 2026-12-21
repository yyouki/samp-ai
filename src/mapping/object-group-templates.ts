import { SampAiError } from "../core/errors.js";
import type { MappingDraftContent } from "./preview-edit-orchestrator.js";
import { resolveAnchorRelativePlacements } from "./layout-planner.js";
import type {
  MappingLayoutAnchor,
  MappingLayoutEntry,
  ResolveMappingLayoutOptions
} from "./layout-planner.js";
import type { MappingDraftValidatorPort } from "./draft-validator.js";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ENTRY_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const MAX_ENTRIES = 1000;
const MAX_CATALOG_SIZE = 10_000;
const MAX_LAYOUT_OBJECT_ID_LENGTH = 100;
const MAX_NAME_LENGTH = 160;
const MAX_DESCRIPTION_LENGTH = 2048;

export interface MappingTemplateVector3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface MappingObjectGroupTemplateEntry {
  readonly key: string;
  readonly modelId: number;
  /** Local offset: +X right, +Y forward, +Z up relative to the anchor. */
  readonly offset: MappingTemplateVector3;
  /** Optional Euler rotation offset relative to the anchor heading. */
  readonly rotationOffset?: MappingTemplateVector3;
}

export interface MappingTemplateSource {
  readonly name: string;
  readonly license: string;
  readonly uri?: string;
}

export interface MappingObjectGroupTemplate {
  readonly templateId: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly source: MappingTemplateSource;
  readonly entries: readonly MappingObjectGroupTemplateEntry[];
}

export interface MappingTemplateScope {
  readonly serverInstanceId: string;
  readonly projectId: string;
}

export interface MappingTemplateCatalog {
  getTemplate(
    templateId: string,
    scope?: MappingTemplateScope
  ): Promise<MappingObjectGroupTemplate | undefined>;
}

export type MappingTemplateLifecycleType = "revision_created" | "published" | "deprecated";

export interface MappingTemplateLifecycleEvent {
  readonly eventId: string;
  readonly templateId: string;
  readonly revisionId?: string;
  readonly type: MappingTemplateLifecycleType;
  readonly changedBy: string;
  readonly reason: string;
  readonly occurredAt: string;
}

export interface MappingTemplateExpansionInput {
  readonly serverInstanceId: string;
  readonly projectId: string;
  readonly draftId: string;
  readonly objectIdPrefix: string;
  readonly anchor: MappingLayoutAnchor;
  readonly layoutOptions?: ResolveMappingLayoutOptions;
}

export interface MappingTemplateExpansionResult {
  readonly templateId: string;
  readonly templateVersion: string;
  readonly templateName: string;
  readonly source: MappingTemplateSource;
  readonly drafts: readonly MappingDraftContent[];
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function assertOnlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  field: string
): void {
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(value).filter((key) => !allowedSet.has(key));
  if (unknown.length > 0) {
    fail(
      field + " contains unsupported fields: " + unknown.slice(0, 5).join(", "),
      "MAPPING_TEMPLATE_UNSUPPORTED_FIELD"
    );
  }
}

function assertIdentifier(value: unknown, field: string): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) {
    fail(field + " must be a safe identifier of 1-128 characters.", "MAPPING_TEMPLATE_INVALID");
  }
  return value;
}

function assertSafeText(value: unknown, field: string, maximum: number): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > maximum ||
    Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    fail(field + " must contain 1-" + maximum + " printable characters.", "MAPPING_TEMPLATE_INVALID");
  }
  return value;
}

function assertVector(value: unknown, field: string): MappingTemplateVector3 {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(field + " must be a vector object.", "MAPPING_TEMPLATE_INVALID");
  }
  const record = value as Record<string, unknown>;
  assertOnlyKeys(record, ["x", "y", "z"], field);
  for (const axis of ["x", "y", "z"] as const) {
    if (typeof record[axis] !== "number" || !Number.isFinite(record[axis])) {
      fail(field + "." + axis + " must be finite.", "MAPPING_TEMPLATE_INVALID");
    }
  }
  return Object.freeze({
    x: record.x as number,
    y: record.y as number,
    z: record.z as number
  });
}

function validateSource(value: unknown): MappingTemplateSource {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail("Template source metadata must be an object.", "MAPPING_TEMPLATE_INVALID");
  }
  const source = value as Record<string, unknown>;
  assertOnlyKeys(source, ["name", "license", "uri"], "source");
  const name = assertSafeText(source.name, "source.name", MAX_NAME_LENGTH);
  const license = assertSafeText(source.license, "source.license", MAX_NAME_LENGTH);
  let uri: string | undefined;

  if (source.uri !== undefined) {
    if (typeof source.uri !== "string") {
      fail("Template source URI must be a string.", "MAPPING_TEMPLATE_INVALID");
    }
    let parsed: URL;
    try {
      parsed = new URL(source.uri);
    } catch {
      fail("Template source URI must be a valid HTTPS URL.", "MAPPING_TEMPLATE_INVALID");
    }
    if (parsed.protocol !== "https:") {
      fail("Template source URI must use HTTPS.", "MAPPING_TEMPLATE_INVALID");
    }
    uri = source.uri;
  }

  return Object.freeze({ name, license, ...(uri === undefined ? {} : { uri }) });
}

function validateTemplate(value: unknown): MappingObjectGroupTemplate {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail("Mapping template must be an object.", "MAPPING_TEMPLATE_INVALID");
  }
  const template = value as Record<string, unknown>;
  assertOnlyKeys(
    template,
    ["templateId", "name", "version", "description", "source", "entries"],
    "template"
  );

  const templateId = assertIdentifier(template.templateId, "templateId");
  const name = assertSafeText(template.name, "template.name", MAX_NAME_LENGTH);
  if (typeof template.version !== "string" || !SEMVER.test(template.version)) {
    fail("Template version must use MAJOR.MINOR.PATCH semantic version form.", "MAPPING_TEMPLATE_INVALID");
  }
  const description = template.description === undefined
    ? undefined
    : assertSafeText(template.description, "template.description", MAX_DESCRIPTION_LENGTH);
  const source = validateSource(template.source);

  if (
    !Array.isArray(template.entries) ||
    template.entries.length < 1 ||
    template.entries.length > MAX_ENTRIES
  ) {
    fail("A template must contain between 1 and 1000 entries.", "MAPPING_TEMPLATE_SIZE_INVALID");
  }

  const keys = new Set<string>();
  const entries = template.entries.map((rawEntry, index) => {
    if (typeof rawEntry !== "object" || rawEntry === null || Array.isArray(rawEntry)) {
      fail("Template entry " + index + " must be an object.", "MAPPING_TEMPLATE_INVALID");
    }
    const entry = rawEntry as Record<string, unknown>;
    assertOnlyKeys(entry, ["key", "modelId", "offset", "rotationOffset"], "entries[" + index + "]");

    if (typeof entry.key !== "string" || !ENTRY_KEY.test(entry.key)) {
      fail("Template entry keys must use a safe identifier format.", "MAPPING_TEMPLATE_INVALID");
    }
    if (keys.has(entry.key)) {
      fail("Template contains duplicate entry key " + entry.key + ".", "MAPPING_TEMPLATE_DUPLICATE_KEY");
    }
    keys.add(entry.key);

    if (
      !Number.isInteger(entry.modelId) ||
      (entry.modelId as number) < 1 ||
      (entry.modelId as number) > 65535
    ) {
      fail("Template model IDs must be integers from 1 to 65535.", "MAPPING_TEMPLATE_INVALID");
    }

    const offset = assertVector(entry.offset, "entries[" + index + "].offset");
    const rotationOffset = entry.rotationOffset === undefined
      ? undefined
      : assertVector(entry.rotationOffset, "entries[" + index + "].rotationOffset");

    return Object.freeze({
      key: entry.key,
      modelId: entry.modelId as number,
      offset,
      ...(rotationOffset === undefined ? {} : { rotationOffset })
    });
  });

  return Object.freeze({
    templateId,
    name,
    version: template.version,
    ...(description === undefined ? {} : { description }),
    source,
    entries: Object.freeze(entries)
  });
}

/** Immutable, host-managed in-memory catalog for tests and small installations. */
export class InMemoryMappingTemplateCatalog implements MappingTemplateCatalog {
  private readonly templates = new Map<string, MappingObjectGroupTemplate>();

  constructor(templates: readonly MappingObjectGroupTemplate[]) {
    if (!Array.isArray(templates) || templates.length > MAX_CATALOG_SIZE) {
      fail("Template catalog must contain at most 10000 templates.", "MAPPING_TEMPLATE_CATALOG_INVALID");
    }

    for (const raw of templates) {
      const template = validateTemplate(raw);
      if (this.templates.has(template.templateId)) {
        fail(
          "Template catalog contains duplicate ID " + template.templateId + ".",
          "MAPPING_TEMPLATE_DUPLICATE_ID"
        );
      }
      this.templates.set(template.templateId, template);
    }
  }

  async getTemplate(
    templateId: string,
    _scope?: MappingTemplateScope
  ): Promise<MappingObjectGroupTemplate | undefined> {
    const safeId = assertIdentifier(templateId, "templateId");
    const template = this.templates.get(safeId);
    return template ? structuredClone(template) : undefined;
  }
}

/** Expands declarative groups at an anchor, then validates every object against the host model catalog. */
export class MappingTemplateExpansionService {
  constructor(
    private readonly templates: MappingTemplateCatalog,
    private readonly validator: MappingDraftValidatorPort
  ) {}

  async expand(
    templateId: string,
    input: MappingTemplateExpansionInput
  ): Promise<MappingTemplateExpansionResult> {
    const safeTemplateId = assertIdentifier(templateId, "templateId");
    const serverInstanceId = assertIdentifier(input.serverInstanceId, "serverInstanceId");
    const projectId = assertIdentifier(input.projectId, "projectId");
    const draftId = assertIdentifier(input.draftId, "draftId");
    const objectIdPrefix = assertIdentifier(input.objectIdPrefix, "objectIdPrefix");
    const template = await this.templates.getTemplate(safeTemplateId, {
      serverInstanceId,
      projectId
    });
    if (!template) {
      fail("Mapping template was not found: " + safeTemplateId, "MAPPING_TEMPLATE_NOT_FOUND");
    }

    const entries: MappingLayoutEntry[] = template.entries.map((entry) => {
      const objectId = objectIdPrefix + "." + entry.key;
      // The existing layout planner has a stricter 100-character object ID bound.
      if (objectId.length > MAX_LAYOUT_OBJECT_ID_LENGTH || !IDENTIFIER.test(objectId)) {
        fail("Expanded template object ID is not supported: " + objectId, "MAPPING_TEMPLATE_INVALID");
      }
      return {
        item: {
          objectId,
          modelId: entry.modelId,
          ...(entry.rotationOffset === undefined ? {} : { rotationOffset: entry.rotationOffset })
        },
        offset: entry.offset
      };
    });

    const placements = resolveAnchorRelativePlacements(
      input.anchor,
      entries,
      input.layoutOptions
    );
    const drafts: MappingDraftContent[] = placements.map((placement) => ({
      draftId,
      projectId,
      objectId: placement.objectId,
      modelId: placement.modelId,
      position: Object.freeze({ ...placement.position }),
      rotation: Object.freeze({ ...placement.rotation }),
      interiorId: placement.interiorId,
      virtualWorldId: placement.virtualWorldId
    }));

    const validatedDrafts = await this.validator.validate(drafts, {
      serverInstanceId,
      projectId
    });

    return Object.freeze({
      templateId: template.templateId,
      templateVersion: template.version,
      templateName: template.name,
      source: Object.freeze({ ...template.source }),
      drafts: Object.freeze([...validatedDrafts])
    });
  }
}
