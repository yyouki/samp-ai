import { SampAiError } from "../core/errors.js";
import type { MappingDraftContent } from "./preview-edit-orchestrator.js";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CATEGORY = /^[a-z][a-z0-9._-]{0,63}$/;
const MAX_MODEL_ID = 65_535;
const MAX_ROTATION_MAGNITUDE = 1_000_000;

export interface MappingObjectCatalogEntry {
  readonly modelId: number;
  readonly displayName: string;
  readonly category: string;
  readonly source: {
    readonly name: string;
    readonly uri?: string;
    readonly license: string;
  };
  readonly verifiedAt?: string;
}

export interface MappingObjectCatalog {
  getModel(modelId: number): Promise<MappingObjectCatalogEntry | undefined>;
}

export interface MappingDraftValidationScope {
  readonly serverInstanceId: string;
  readonly projectId: string;
}

export interface MappingDraftValidationPolicy {
  readonly maxObjectsPerDraft: number;
  readonly maxCoordinateMagnitude: number;
  readonly duplicatePositionTolerance: number;
}

export interface MappingDraftValidationIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export interface MappingDraftValidatorPort {
  validate(
    drafts: readonly MappingDraftContent[],
    scope: MappingDraftValidationScope
  ): Promise<readonly MappingDraftContent[]>;
}

export class MappingDraftValidationError extends SampAiError {
  constructor(readonly issues: readonly MappingDraftValidationIssue[]) {
    super(
      "Mapping draft validation failed: " +
        issues.slice(0, 5).map((issue) => issue.message).join(" "),
      "MAPPING_DRAFT_INVALID"
    );
  }
}

function addIssue(
  issues: MappingDraftValidationIssue[],
  code: string,
  path: string,
  message: string
): void {
  issues.push(Object.freeze({ code, path, message }));
}

function normalizeAngle(value: number): number {
  const normalized = ((value % 360) + 360) % 360;
  return Object.is(normalized, -0) || normalized === 360 ? 0 : normalized;
}

function assertCatalogEntry(
  entry: MappingObjectCatalogEntry,
  expectedModelId: number
): void {
  if (
    !entry ||
    entry.modelId !== expectedModelId ||
    !Number.isInteger(entry.modelId) ||
    entry.modelId < 1 ||
    entry.modelId > MAX_MODEL_ID ||
    typeof entry.displayName !== "string" ||
    entry.displayName.trim().length === 0 ||
    entry.displayName.length > 160 ||
    Array.from(entry.displayName).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    }) ||
    typeof entry.category !== "string" ||
    !CATEGORY.test(entry.category) ||
    !entry.source ||
    typeof entry.source.name !== "string" ||
    entry.source.name.trim().length === 0 ||
    entry.source.name.length > 160 ||
    Array.from(entry.source.name).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) ||
    typeof entry.source.license !== "string" ||
    entry.source.license.trim().length === 0 ||
    entry.source.license.length > 160 ||
    Array.from(entry.source.license).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  ) {
    throw new SampAiError(
      "The configured object catalog returned an invalid or incomplete entry for model " + expectedModelId + ".",
      "MAPPING_CATALOG_ENTRY_INVALID"
    );
  }

  if (entry.source.uri !== undefined) {
    let uri: URL;
    try {
      uri = new URL(entry.source.uri);
    } catch {
      throw new SampAiError("Catalog source URI must be a valid HTTPS URL.", "MAPPING_CATALOG_ENTRY_INVALID");
    }
    if (uri.protocol !== "https:") {
      throw new SampAiError("Catalog source URI must use HTTPS.", "MAPPING_CATALOG_ENTRY_INVALID");
    }
  }

  if (entry.verifiedAt !== undefined && !Number.isFinite(Date.parse(entry.verifiedAt))) {
    throw new SampAiError("Catalog verifiedAt must be a valid timestamp.", "MAPPING_CATALOG_ENTRY_INVALID");
  }
}

/** Immutable in-memory catalog for tests and small host-managed catalogs. */
export class InMemoryMappingObjectCatalog implements MappingObjectCatalog {
  private readonly entries = new Map<number, MappingObjectCatalogEntry>();

  constructor(entries: readonly MappingObjectCatalogEntry[]) {
    if (!Array.isArray(entries) || entries.length > 100_000) {
      throw new SampAiError("Object catalog must contain at most 100000 entries.", "MAPPING_CATALOG_INVALID");
    }
    for (const entry of entries) {
      assertCatalogEntry(entry, entry?.modelId);
      if (this.entries.has(entry.modelId)) {
        throw new SampAiError(
          "Object catalog contains duplicate model ID " + entry.modelId + ".",
          "MAPPING_CATALOG_DUPLICATE_MODEL"
        );
      }
      this.entries.set(entry.modelId, Object.freeze(structuredClone(entry)));
    }
  }

  async getModel(modelId: number): Promise<MappingObjectCatalogEntry | undefined> {
    const entry = this.entries.get(modelId);
    return entry ? structuredClone(entry) : undefined;
  }
}

export interface MappingDraftValidatorOptions {
  readonly maxObjectsPerDraft?: number;
  readonly maxCoordinateMagnitude?: number;
  readonly duplicatePositionTolerance?: number;
}

/**
 * Validates draft placements against host-supplied catalog provenance and
 * bounded geometry rules. It never embeds or invents model catalog entries.
 */
export class MappingDraftValidator implements MappingDraftValidatorPort {
  private readonly policy: MappingDraftValidationPolicy;

  constructor(
    private readonly catalog: MappingObjectCatalog,
    options: MappingDraftValidatorOptions = {}
  ) {
    this.policy = Object.freeze({
      maxObjectsPerDraft: options.maxObjectsPerDraft ?? 1000,
      maxCoordinateMagnitude: options.maxCoordinateMagnitude ?? 100_000,
      duplicatePositionTolerance: options.duplicatePositionTolerance ?? 0.001
    });
    if (
      !Number.isInteger(this.policy.maxObjectsPerDraft) ||
      this.policy.maxObjectsPerDraft < 1 ||
      this.policy.maxObjectsPerDraft > 10_000 ||
      !Number.isFinite(this.policy.maxCoordinateMagnitude) ||
      this.policy.maxCoordinateMagnitude <= 0 ||
      this.policy.maxCoordinateMagnitude > 1_000_000 ||
      !Number.isFinite(this.policy.duplicatePositionTolerance) ||
      this.policy.duplicatePositionTolerance <= 0 ||
      this.policy.duplicatePositionTolerance > 1
    ) {
      throw new Error("Mapping draft validation policy is outside its supported bounds.");
    }
  }

  async validate(
    drafts: readonly MappingDraftContent[],
    scope: MappingDraftValidationScope
  ): Promise<readonly MappingDraftContent[]> {
    const issues: MappingDraftValidationIssue[] = [];
    if (
      !scope ||
      typeof scope.serverInstanceId !== "string" ||
      !IDENTIFIER.test(scope.serverInstanceId) ||
      typeof scope.projectId !== "string" ||
      !IDENTIFIER.test(scope.projectId)
    ) {
      throw new MappingDraftValidationError([{
        code: "INVALID_SCOPE",
        path: "scope",
        message: "Server and project scope must use safe identifiers."
      }]);
    }

    if (!Array.isArray(drafts) || drafts.length === 0 || drafts.length > this.policy.maxObjectsPerDraft) {
      throw new MappingDraftValidationError([{
        code: "OBJECT_COUNT_OUT_OF_RANGE",
        path: "drafts",
        message: "Draft must contain between 1 and " + this.policy.maxObjectsPerDraft + " objects."
      }]);
    }

    const objectIds = new Set<string>();
    const placements: Array<{
    modelId: number;
    position: MappingDraftContent["position"];
    interiorId: number;
    virtualWorldId: number;
  }> = [];
    let sharedDraftId: string | undefined;
    const validated: MappingDraftContent[] = [];

    for (let index = 0; index < drafts.length; index += 1) {
      const draft = drafts[index];
      const prefix = "drafts[" + index + "]";
      if (!draft || typeof draft !== "object") {
        addIssue(issues, "INVALID_DRAFT", prefix, "Draft entry must be an object.");
        continue;
      }

      if (
        typeof draft.draftId !== "string" ||
        !IDENTIFIER.test(draft.draftId) ||
        typeof draft.objectId !== "string" ||
        !IDENTIFIER.test(draft.objectId)
      ) {
        addIssue(issues, "INVALID_IDENTIFIER", prefix, "Draft and object IDs must use safe identifiers.");
      }
      if (draft.projectId !== scope.projectId) {
        addIssue(issues, "PROJECT_SCOPE_MISMATCH", prefix + ".projectId", "Object draft belongs to a different project.");
      }
      if (sharedDraftId === undefined) sharedDraftId = draft.draftId;
      else if (draft.draftId !== sharedDraftId) {
        addIssue(issues, "DRAFT_ID_MISMATCH", prefix + ".draftId", "All objects in a scene batch must share one draft ID.");
      }

      if (typeof draft.objectId === "string") {
        if (objectIds.has(draft.objectId)) {
          addIssue(issues, "DUPLICATE_OBJECT_ID", prefix + ".objectId", "Object ID is repeated within the same draft.");
        }
        objectIds.add(draft.objectId);
      }

      if (!Number.isInteger(draft.modelId) || draft.modelId < 1 || draft.modelId > MAX_MODEL_ID) {
        addIssue(issues, "INVALID_MODEL_ID", prefix + ".modelId", "Model ID must be an integer between 1 and 65535.");
      } else {
        const catalogEntry = await this.catalog.getModel(draft.modelId);
        if (!catalogEntry) {
          addIssue(
            issues,
            "MODEL_NOT_IN_CATALOG",
            prefix + ".modelId",
            "Model " + draft.modelId + " is not present in the configured trusted object catalog."
          );
        } else {
          assertCatalogEntry(catalogEntry, draft.modelId);
        }
      }

      const positionValues = [draft.position?.x, draft.position?.y, draft.position?.z];
      const positionValid = positionValues.every(
        (value) =>
          typeof value === "number" &&
          Number.isFinite(value) &&
          Math.abs(value) <= this.policy.maxCoordinateMagnitude
      );
      if (!positionValid) {
        addIssue(
          issues,
          "POSITION_OUT_OF_RANGE",
          prefix + ".position",
          "Position coordinates must be finite and within ±" + this.policy.maxCoordinateMagnitude + "."
        );
      }

      const rotationValues = [draft.rotation?.x, draft.rotation?.y, draft.rotation?.z];
      const rotationValid = rotationValues.every(
        (value) =>
          typeof value === "number" &&
          Number.isFinite(value) &&
          Math.abs(value) <= MAX_ROTATION_MAGNITUDE
      );
      if (!rotationValid) {
        addIssue(
          issues,
          "ROTATION_INVALID",
          prefix + ".rotation",
          "Rotation values must be finite and no larger than " + MAX_ROTATION_MAGNITUDE + " degrees in magnitude."
        );
      }

      if (!Number.isInteger(draft.interiorId) || draft.interiorId < 0 || draft.interiorId > 255) {
        addIssue(issues, "INTERIOR_INVALID", prefix + ".interiorId", "Interior ID must be an integer between 0 and 255.");
      }
      if (!Number.isInteger(draft.virtualWorldId) || draft.virtualWorldId < 0 || draft.virtualWorldId > 2_147_483_647) {
        addIssue(issues, "VIRTUAL_WORLD_INVALID", prefix + ".virtualWorldId", "Virtual world ID must be a non-negative 32-bit integer.");
      }

      if (positionValid && Number.isInteger(draft.modelId)) {
        const tolerance = this.policy.duplicatePositionTolerance;
        const duplicate = placements.some((prior) =>
          prior.modelId === draft.modelId &&
          prior.interiorId === draft.interiorId &&
          prior.virtualWorldId === draft.virtualWorldId &&
          Math.abs(prior.position.x - draft.position.x) <= tolerance &&
          Math.abs(prior.position.y - draft.position.y) <= tolerance &&
          Math.abs(prior.position.z - draft.position.z) <= tolerance
        );
        if (duplicate) {
          addIssue(
            issues,
            "DUPLICATE_PLACEMENT",
            prefix,
            "The same model is placed at an effectively identical position and world scope more than once."
          );
        }
        placements.push({
          modelId: draft.modelId,
          position: draft.position,
          interiorId: draft.interiorId,
          virtualWorldId: draft.virtualWorldId
        });
      }

      if (positionValid && rotationValid) {
        validated.push(Object.freeze({
          ...structuredClone(draft),
          rotation: Object.freeze({
            x: normalizeAngle(draft.rotation.x),
            y: normalizeAngle(draft.rotation.y),
            z: normalizeAngle(draft.rotation.z)
          })
        }));
      }
    }

    if (issues.length > 0) {
      throw new MappingDraftValidationError(Object.freeze(issues));
    }
    return Object.freeze(validated);
  }
}
