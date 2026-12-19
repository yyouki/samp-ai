import { SampAiError } from "../core/errors.js";

const MAX_LAYOUT_ITEMS = 1000;
const MAX_WORLD_COORDINATE = 100000;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

export interface MappingLayoutVector3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface MappingLayoutAnchor {
  readonly anchorId: string;
  readonly position: MappingLayoutVector3;
  /** GTA:SA heading: 0=north, 90=west, 180=south, 270=east. */
  readonly headingDegrees: number;
  readonly interiorId: number;
  readonly virtualWorldId: number;
}

export interface MappingLayoutItem {
  readonly objectId: string;
  readonly modelId: number;
  /** Euler rotation offset relative to the anchor heading. */
  readonly rotationOffset?: MappingLayoutVector3;
}

export interface MappingLayoutEntry {
  readonly item: MappingLayoutItem;
  /** Local offset: +x=right, +y=forward, +z=up. */
  readonly offset: MappingLayoutVector3;
}

export interface LinearMappingLayoutOptions {
  readonly spacing: number;
  readonly axis: "right" | "forward";
  readonly centered?: boolean;
  readonly originOffset?: MappingLayoutVector3;
}

export interface GridMappingLayoutOptions {
  readonly columns: number;
  readonly columnSpacing: number;
  readonly rowSpacing: number;
  readonly centered?: boolean;
  readonly originOffset?: MappingLayoutVector3;
}

export interface ResolveMappingLayoutOptions {
  /** Snap local offsets to this grid size before applying the anchor transform. */
  readonly gridSize?: number;
  readonly coordinatePrecision?: number;
  readonly anglePrecision?: number;
}

export interface ResolvedMappingPlacement {
  readonly objectId: string;
  readonly modelId: number;
  readonly position: MappingLayoutVector3;
  readonly rotation: MappingLayoutVector3;
  readonly interiorId: number;
  readonly virtualWorldId: number;
}

function invalid(message: string): never {
  throw new SampAiError(message, "MAPPING_LAYOUT_INVALID");
}

function assertIdentifier(value: string, field: string): void {
  if (typeof value !== "string" || !SAFE_ID.test(value)) {
    invalid(field + " must be a safe identifier of 1-100 characters.");
  }
}

function assertVector(value: MappingLayoutVector3, field: string): void {
  if (!value || typeof value !== "object") {
    invalid(field + " must be a three-dimensional vector.");
  }

  for (const axis of ["x", "y", "z"] as const) {
    const component = value[axis];
    if (
      typeof component !== "number" ||
      !Number.isFinite(component) ||
      Math.abs(component) > MAX_WORLD_COORDINATE
    ) {
      invalid(field + "." + axis + " must be finite and within +/-100000.");
    }
  }
}

function assertPositiveNumber(value: number, field: string): void {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value <= 0 ||
    value > MAX_WORLD_COORDINATE
  ) {
    invalid(field + " must be a finite number greater than 0 and at most 100000.");
  }
}

function assertPrecision(value: number, field: string, max: number): void {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    invalid(field + " must be an integer between 0 and " + max + ".");
  }
}

function roundToPrecision(value: number, precision: number): number {
  const rounded = Number(value.toFixed(precision));
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Normalize an angle using the counter-clockwise GTA:SA convention. */
function normalizeGtaAngle(value: number, precision: number): number {
  const normalized = ((value % 360) + 360) % 360;
  const rounded = roundToPrecision(normalized, precision);
  return rounded >= 360 ? 0 : rounded;
}

function assertItems(items: readonly MappingLayoutItem[]): void {
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_LAYOUT_ITEMS) {
    invalid("A layout must contain between 1 and 1000 objects.");
  }

  const objectIds = new Set<string>();
  for (const item of items) {
    if (!item || typeof item !== "object") {
      invalid("Every layout item must be an object.");
    }
    assertIdentifier(item.objectId, "objectId");
    if (objectIds.has(item.objectId)) {
      invalid("objectId values must be unique within one layout.");
    }
    objectIds.add(item.objectId);

    if (!Number.isInteger(item.modelId) || item.modelId < 1 || item.modelId > 65535) {
      invalid("modelId must be an integer between 1 and 65535.");
    }
    if (item.rotationOffset !== undefined) {
      assertVector(item.rotationOffset, "rotationOffset");
    }
  }
}

function assertAnchor(anchor: MappingLayoutAnchor): void {
  if (!anchor || typeof anchor !== "object") {
    invalid("anchor is required.");
  }
  assertIdentifier(anchor.anchorId, "anchorId");
  assertVector(anchor.position, "anchor.position");

  if (typeof anchor.headingDegrees !== "number" || !Number.isFinite(anchor.headingDegrees)) {
    invalid("anchor.headingDegrees must be finite.");
  }
  if (!Number.isInteger(anchor.interiorId) || anchor.interiorId < 0 || anchor.interiorId > 255) {
    invalid("anchor.interiorId must be an integer between 0 and 255.");
  }
  if (
    !Number.isInteger(anchor.virtualWorldId) ||
    anchor.virtualWorldId < 0 ||
    anchor.virtualWorldId > 2147483647
  ) {
    invalid("anchor.virtualWorldId must be a non-negative 32-bit integer.");
  }
}

function normalizedOriginOffset(offset: MappingLayoutVector3 | undefined): MappingLayoutVector3 {
  const value = offset ?? { x: 0, y: 0, z: 0 };
  assertVector(value, "originOffset");
  return { x: value.x, y: value.y, z: value.z };
}

/**
 * Build evenly spaced offsets along the anchor's local right or forward axis.
 * The default centers the complete line around originOffset.
 */
export function createLinearMappingLayout(
  items: readonly MappingLayoutItem[],
  options: LinearMappingLayoutOptions
): readonly MappingLayoutEntry[] {
  assertItems(items);
  assertPositiveNumber(options.spacing, "spacing");
  if (options.axis !== "right" && options.axis !== "forward") {
    invalid('axis must be "right" or "forward".');
  }

  const origin = normalizedOriginOffset(options.originOffset);
  const centered = options.centered ?? true;
  const firstStep = centered ? -((items.length - 1) * options.spacing) / 2 : 0;

  return items.map((item, index) => {
    const distance = firstStep + index * options.spacing;
    const offset = {
      x: origin.x + (options.axis === "right" ? distance : 0),
      y: origin.y + (options.axis === "forward" ? distance : 0),
      z: origin.z
    };
    assertVector(offset, "generated offset");
    return { item: { ...item }, offset };
  });
}

/**
 * Build a row-major grid in the anchor's local right/forward plane.
 * A partially filled final row uses the leftmost configured columns.
 */
export function createGridMappingLayout(
  items: readonly MappingLayoutItem[],
  options: GridMappingLayoutOptions
): readonly MappingLayoutEntry[] {
  assertItems(items);
  if (!Number.isInteger(options.columns) || options.columns < 1 || options.columns > items.length) {
    invalid("columns must be an integer between 1 and the number of objects.");
  }
  assertPositiveNumber(options.columnSpacing, "columnSpacing");
  assertPositiveNumber(options.rowSpacing, "rowSpacing");

  const origin = normalizedOriginOffset(options.originOffset);
  const centered = options.centered ?? true;
  const rowCount = Math.ceil(items.length / options.columns);

  return items.map((item, index) => {
    const column = index % options.columns;
    const row = Math.floor(index / options.columns);
    const right = centered
      ? (column - (options.columns - 1) / 2) * options.columnSpacing
      : column * options.columnSpacing;
    const forward = centered
      ? (row - (rowCount - 1) / 2) * options.rowSpacing
      : row * options.rowSpacing;

    const offset = {
      x: origin.x + right,
      y: origin.y + forward,
      z: origin.z
    };
    assertVector(offset, "generated offset");
    return { item: { ...item }, offset };
  });
}

/**
 * Convert local layout offsets into world positions and world rotations.
 * GTA:SA heading is counter-clockwise: 90 degrees faces west, not east.
 */
export function resolveAnchorRelativePlacements(
  anchor: MappingLayoutAnchor,
  entries: readonly MappingLayoutEntry[],
  options: ResolveMappingLayoutOptions = {}
): readonly ResolvedMappingPlacement[] {
  assertAnchor(anchor);
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > MAX_LAYOUT_ITEMS) {
    invalid("A layout must contain between 1 and 1000 entries.");
  }

  const items = entries.map((entry) => {
    if (!entry || typeof entry !== "object" || !entry.item) {
      invalid("Every layout entry must contain an item and offset.");
    }
    return entry.item;
  });
  assertItems(items);

  const coordinatePrecision = options.coordinatePrecision ?? 3;
  const anglePrecision = options.anglePrecision ?? 2;
  assertPrecision(coordinatePrecision, "coordinatePrecision", 6);
  assertPrecision(anglePrecision, "anglePrecision", 3);

  const gridSize = options.gridSize;
  if (gridSize !== undefined) {
    assertPositiveNumber(gridSize, "gridSize");
    if (gridSize < 0.01) {
      invalid("gridSize must be at least 0.01.");
    }
  }

  const heading = normalizeGtaAngle(anchor.headingDegrees, 6) * Math.PI / 180;
  const cosine = Math.cos(heading);
  const sine = Math.sin(heading);

  return entries.map((entry) => {
    assertVector(entry.offset, "offset");
    const offset = gridSize === undefined
      ? entry.offset
      : {
          // Snap in the anchor's local frame so right/forward spacing stays consistent.
          x: Math.round(entry.offset.x / gridSize) * gridSize,
          y: Math.round(entry.offset.y / gridSize) * gridSize,
          z: Math.round(entry.offset.z / gridSize) * gridSize
        };

    // GTA heading 0 faces north (+Y); local +X is right and local +Y is forward.
    const worldX = anchor.position.x + offset.x * cosine - offset.y * sine;
    const worldY = anchor.position.y + offset.x * sine + offset.y * cosine;
    const worldZ = anchor.position.z + offset.z;

    for (const [axis, coordinate] of Object.entries({ x: worldX, y: worldY, z: worldZ })) {
      if (!Number.isFinite(coordinate) || Math.abs(coordinate) > MAX_WORLD_COORDINATE) {
        invalid("Resolved world coordinate " + axis + " exceeds +/-100000.");
      }
    }

    const rotationOffset = entry.item.rotationOffset ?? { x: 0, y: 0, z: 0 };
    return {
      objectId: entry.item.objectId,
      modelId: entry.item.modelId,
      position: {
        x: roundToPrecision(worldX, coordinatePrecision),
        y: roundToPrecision(worldY, coordinatePrecision),
        z: roundToPrecision(worldZ, coordinatePrecision)
      },
      rotation: {
        x: normalizeGtaAngle(rotationOffset.x, anglePrecision),
        y: normalizeGtaAngle(rotationOffset.y, anglePrecision),
        z: normalizeGtaAngle(anchor.headingDegrees + rotationOffset.z, anglePrecision)
      },
      interiorId: anchor.interiorId,
      virtualWorldId: anchor.virtualWorldId
    };
  });
}
