import { createHash } from "node:crypto";
import { SampAiError } from "../core/errors.js";
import {
  validateTextDrawLayout,
  type TextDrawLayout,
  type TextDrawLayoutElement,
  type TextDrawScope
} from "./layout.js";
import type {
  TextDrawNativeAdapterCapabilities,
  TextDrawNativeGeometry,
  TextDrawNativeGeometryResolver,
  TextDrawNativeRuntime
} from "./native-translation.js";

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const COORDINATE_SPACE = "textdraw-reference-640x480";
const MAX_BINDING_ELEMENTS = 1000;

export interface TextDrawNativeGeometryBinding {
  readonly elementId: string;
  /** Exact create-native X argument for TextDrawCreate or PlayerTextDrawCreate, selected by scope. */
  readonly createX: number;
  readonly createY: number;
  /** Exact size-native arguments for TextDrawTextSize or PlayerTextDrawTextSize; alignment semantics remain. */
  readonly textSizeX: number;
  readonly textSizeY: number;
}

/**
 * Sidecar geometry for one exact normalized layout snapshot and one trusted adapter profile.
 * This intentionally contains no editor-rect conversion rules.
 */
export interface TextDrawNativeGeometryBindingSet {
  readonly version: 1;
  readonly coordinateSpace: typeof COORDINATE_SPACE;
  readonly adapterId: string;
  readonly runtime: TextDrawNativeRuntime;
  readonly layoutId: string;
  readonly projectId: string;
  readonly scope: TextDrawScope;
  /** SHA-256 of the complete normalized TextDrawLayout, including text, style, and rects. */
  readonly layoutFingerprint: string;
  readonly elements: readonly TextDrawNativeGeometryBinding[];
}

function fail(message: string, code: string): never {
  throw new SampAiError(message, code);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = new Set(allowed);
  return Object.keys(value).every((key) => keys.has(key));
}

function isCoordinate(value: unknown, maximum: number): value is number {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= maximum;
}

/**
 * Return a stable SHA-256 fingerprint for a normalized layout snapshot.
 * Validation normalizes property order, so equivalent input objects produce the same hash.
 */
export function fingerprintTextDrawLayout(value: unknown): string {
  const validated = validateTextDrawLayout(value, {
    maxElements: MAX_BINDING_ELEMENTS,
    maxTextLength: 16_384,
    maxLetterSize: 100
  });
  return createHash("sha256")
    .update(JSON.stringify(validated.layout), "utf8")
    .digest("hex");
}

function normalizeBindingSet(value: unknown): TextDrawNativeGeometryBindingSet {
  if (!isRecord(value) || !hasOnlyKeys(value, [
    "version",
    "coordinateSpace",
    "adapterId",
    "runtime",
    "layoutId",
    "projectId",
    "scope",
    "layoutFingerprint",
    "elements"
  ])) {
    fail(
      "Native TextDraw geometry bindings must contain only the documented fields.",
      "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_INVALID"
    );
  }

  if (
    value.version !== 1 ||
    value.coordinateSpace !== COORDINATE_SPACE ||
    typeof value.adapterId !== "string" ||
    !IDENTIFIER_PATTERN.test(value.adapterId) ||
    (value.runtime !== "samp" && value.runtime !== "open.mp") ||
    typeof value.layoutId !== "string" ||
    !IDENTIFIER_PATTERN.test(value.layoutId) ||
    typeof value.projectId !== "string" ||
    !IDENTIFIER_PATTERN.test(value.projectId) ||
    (value.scope !== "global" && value.scope !== "player") ||
    typeof value.layoutFingerprint !== "string" ||
    !SHA256_PATTERN.test(value.layoutFingerprint) ||
    !Array.isArray(value.elements) ||
    value.elements.length < 1 ||
    value.elements.length > MAX_BINDING_ELEMENTS
  ) {
    fail(
      "Native TextDraw geometry binding metadata is invalid.",
      "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_INVALID"
    );
  }

  const seen = new Set<string>();
  const elements = value.elements.map((entry): TextDrawNativeGeometryBinding => {
    if (!isRecord(entry) || !hasOnlyKeys(entry, [
      "elementId", "createX", "createY", "textSizeX", "textSizeY"
    ])) {
      fail(
        "Each native TextDraw geometry entry must contain only the documented coordinates.",
        "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_INVALID"
      );
    }

    if (
      typeof entry.elementId !== "string" ||
      !IDENTIFIER_PATTERN.test(entry.elementId) ||
      seen.has(entry.elementId) ||
      !isCoordinate(entry.createX, 640) ||
      !isCoordinate(entry.textSizeX, 640) ||
      !isCoordinate(entry.createY, 480) ||
      !isCoordinate(entry.textSizeY, 480)
    ) {
      fail(
        "Native TextDraw geometry entries require unique IDs and finite coordinates within 640x480.",
        "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_INVALID"
      );
    }

    seen.add(entry.elementId);
    return Object.freeze({
      elementId: entry.elementId,
      createX: entry.createX,
      createY: entry.createY,
      textSizeX: entry.textSizeX,
      textSizeY: entry.textSizeY
    });
  });

  return Object.freeze({
    version: 1,
    coordinateSpace: COORDINATE_SPACE,
    adapterId: value.adapterId,
    runtime: value.runtime,
    layoutId: value.layoutId,
    projectId: value.projectId,
    scope: value.scope,
    layoutFingerprint: value.layoutFingerprint,
    elements: Object.freeze(elements)
  });
}

/**
 * Create a fail-closed resolver from explicit native arguments.
 *
 * The resolver validates adapter/runtime identity and the complete layout fingerprint
 * before any coordinate can be read. It never derives coordinates from element.rect.
 */
export function createTextDrawNativeGeometryResolver(
  input: unknown
): TextDrawNativeGeometryResolver {
  const bindingSet = normalizeBindingSet(input);
  const bindingsByElementId = new Map<string, TextDrawNativeGeometry>(
    bindingSet.elements.map((entry) => [entry.elementId, Object.freeze({
      createX: entry.createX,
      createY: entry.createY,
      textSizeX: entry.textSizeX,
      textSizeY: entry.textSizeY
    })] as const)
  );
  const verifiedLayouts = new WeakSet<object>();

  return Object.freeze({
    assertCompatible(layout: TextDrawLayout, capabilities: TextDrawNativeAdapterCapabilities): void {
      if (
        bindingSet.adapterId !== capabilities.adapterId ||
        bindingSet.runtime !== capabilities.runtime ||
        bindingSet.layoutId !== layout.layoutId ||
        bindingSet.projectId !== layout.projectId ||
        bindingSet.scope !== layout.scope
      ) {
        fail(
          "Native TextDraw geometry bindings do not match the selected adapter, runtime, layout, project, or scope.",
          "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_CONTEXT_MISMATCH"
        );
      }

      const fingerprint = fingerprintTextDrawLayout(layout);
      if (fingerprint !== bindingSet.layoutFingerprint) {
        fail(
          "Native TextDraw geometry bindings are stale for this layout snapshot.",
          "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_STALE"
        );
      }

      const expectedIds = new Set(layout.elements.map((element) => element.elementId));
      const boundIds = new Set(bindingSet.elements.map((entry) => entry.elementId));
      const missing = [...expectedIds].filter((elementId) => !boundIds.has(elementId));
      const unexpected = [...boundIds].filter((elementId) => !expectedIds.has(elementId));

      if (missing.length > 0 || unexpected.length > 0) {
        fail(
          "Native TextDraw geometry bindings must cover exactly the layout's element IDs.",
          "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_ELEMENT_SET_MISMATCH"
        );
      }

      verifiedLayouts.add(layout);
    },

    resolve(layout: TextDrawLayout, element: TextDrawLayoutElement): TextDrawNativeGeometry {
      if (!verifiedLayouts.has(layout)) {
        fail(
          "Native TextDraw geometry bindings must pass compatibility validation before resolution.",
          "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_NOT_VERIFIED"
        );
      }

      const geometry = bindingsByElementId.get(element.elementId);
      if (!geometry) {
        fail(
          "No native TextDraw geometry binding exists for element " + element.elementId + ".",
          "TEXTDRAW_NATIVE_GEOMETRY_BINDING_MISSING"
        );
      }

      return geometry;
    }
  });
}
