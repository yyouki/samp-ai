import { SampAiError } from "../core/errors.js";
import {
  TEXTDRAW_REFERENCE_HEIGHT,
  TEXTDRAW_REFERENCE_WIDTH,
  validateTextDrawLayout,
  type TextDrawAlignment,
  type TextDrawElementRole,
  type TextDrawLayout,
  type TextDrawLayoutElement,
  type TextDrawScope,
  type TextDrawValidationIssue
} from "./layout.js";

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const RGBA_PATTERN = /^#[0-9a-f]{8}$/i;
const ALIGNMENT_VALUE: Readonly<Record<TextDrawAlignment, 1 | 2 | 3>> = Object.freeze({
  left: 1,
  center: 2,
  right: 3
});

export type TextDrawNativeRuntime = "samp" | "open.mp";
export type TextDrawNativeFont = 0 | 1 | 2 | 3;
export type TextDrawNativeAlignment = 1 | 2 | 3;

/** Exact per-adapter limits and features, supplied by a trusted host-side adapter profile. */
export interface TextDrawNativeAdapterCapabilities {
  readonly adapterId: string;
  readonly runtime: TextDrawNativeRuntime;
  readonly supportedScopes: readonly TextDrawScope[];
  readonly supportedFonts: readonly TextDrawNativeFont[];
  readonly limits: {
    readonly maxGlobalElements: number;
    readonly maxPlayerElements: number;
    readonly maxTextLength: number;
    readonly maxLetterSize: number;
  };
  readonly features: {
    readonly boxes: boolean;
    readonly backgroundColor: boolean;
    readonly proportionalText: boolean;
    readonly maxOutline: number;
    readonly maxShadow: number;
  };
}

/**
 * The caller must resolve visual editor bounds into native TextDraw coordinates.
 * This is intentionally an injected function because rect is an estimated visual
 * box, not a portable encoding of TextDrawCreate plus TextDrawTextSize.
 */
export interface TextDrawNativeGeometryResolver {
  /** Optional one-time context check before any element geometry is resolved. */
  assertCompatible?(
    layout: TextDrawLayout,
    capabilities: TextDrawNativeAdapterCapabilities
  ): void;
  resolve(
    layout: TextDrawLayout,
    element: TextDrawLayoutElement
  ): TextDrawNativeGeometry;
}

export interface TextDrawNativeGeometry {
  readonly createX: number;
  readonly createY: number;
  readonly textSizeX: number;
  readonly textSizeY: number;
}

export interface NativeTextDrawElementPlan {
  readonly elementId: string;
  readonly role: TextDrawElementRole;
  readonly text: string;
  readonly geometry: TextDrawNativeGeometry;
  readonly style: {
    readonly font: TextDrawNativeFont;
    readonly alignment: TextDrawNativeAlignment;
    readonly letterSize: {
      readonly width: number;
      readonly height: number;
    };
    /** Unsigned 0xRRGGBBAA value, matching the source #RRGGBBAA bytes. */
    readonly textColor: number;
    readonly backgroundColor: number;
    readonly boxColor: number;
    readonly useBox: boolean;
    readonly proportional: boolean;
    readonly outline: number;
    readonly shadow: number;
  };
}

export interface NativeTextDrawCompilationPlan {
  readonly planVersion: 1;
  readonly adapterId: string;
  readonly runtime: TextDrawNativeRuntime;
  readonly layoutId: string;
  readonly projectId: string;
  readonly scope: TextDrawScope;
  readonly referenceViewport: {
    readonly width: 640;
    readonly height: 480;
  };
  /** Element order is preserved; earlier entries are behind later entries. */
  readonly elements: readonly NativeTextDrawElementPlan[];
  readonly warnings: readonly TextDrawValidationIssue[];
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

function isIntegerInRange(value: unknown, minimum: number, maximum: number): value is number {
  return Number.isInteger(value) && (value as number) >= minimum && (value as number) <= maximum;
}

function assertCapabilities(value: unknown): TextDrawNativeAdapterCapabilities {
  if (!isRecord(value) || !hasOnlyKeys(value, [
    "adapterId", "runtime", "supportedScopes", "supportedFonts", "limits", "features"
  ])) {
    fail("Native TextDraw capability profile must contain only the documented fields.", "TEXTDRAW_NATIVE_CAPABILITY_PROFILE_INVALID");
  }

  if (
    typeof value.adapterId !== "string" ||
    !IDENTIFIER_PATTERN.test(value.adapterId) ||
    (value.runtime !== "samp" && value.runtime !== "open.mp") ||
    !Array.isArray(value.supportedScopes) ||
    value.supportedScopes.length < 1 ||
    value.supportedScopes.some((scope) => scope !== "global" && scope !== "player") ||
    new Set(value.supportedScopes).size !== value.supportedScopes.length ||
    !Array.isArray(value.supportedFonts) ||
    value.supportedFonts.length < 1 ||
    value.supportedFonts.some((font) => !isIntegerInRange(font, 0, 3)) ||
    new Set(value.supportedFonts).size !== value.supportedFonts.length ||
    !isRecord(value.limits) ||
    !hasOnlyKeys(value.limits, [
      "maxGlobalElements", "maxPlayerElements", "maxTextLength", "maxLetterSize"
    ]) ||
    !isIntegerInRange(value.limits.maxGlobalElements, 1, 1000) ||
    !isIntegerInRange(value.limits.maxPlayerElements, 1, 1000) ||
    !isIntegerInRange(value.limits.maxTextLength, 1, 16_384) ||
    typeof value.limits.maxLetterSize !== "number" ||
    !Number.isFinite(value.limits.maxLetterSize) ||
    value.limits.maxLetterSize <= 0 ||
    value.limits.maxLetterSize > 100 ||
    !isRecord(value.features) ||
    !hasOnlyKeys(value.features, [
      "boxes", "backgroundColor", "proportionalText", "maxOutline", "maxShadow"
    ]) ||
    typeof value.features.boxes !== "boolean" ||
    typeof value.features.backgroundColor !== "boolean" ||
    typeof value.features.proportionalText !== "boolean" ||
    !isIntegerInRange(value.features.maxOutline, 0, 5) ||
    !isIntegerInRange(value.features.maxShadow, 0, 5)
  ) {
    fail("Native TextDraw capability profile contains invalid limits, scopes, fonts, or feature flags.", "TEXTDRAW_NATIVE_CAPABILITY_PROFILE_INVALID");
  }

  return Object.freeze({
    adapterId: value.adapterId,
    runtime: value.runtime,
    supportedScopes: Object.freeze([...value.supportedScopes]) as readonly TextDrawScope[],
    supportedFonts: Object.freeze([...value.supportedFonts]) as readonly TextDrawNativeFont[],
    limits: Object.freeze({
      maxGlobalElements: value.limits.maxGlobalElements,
      maxPlayerElements: value.limits.maxPlayerElements,
      maxTextLength: value.limits.maxTextLength,
      maxLetterSize: value.limits.maxLetterSize
    }),
    features: Object.freeze({
      boxes: value.features.boxes,
      backgroundColor: value.features.backgroundColor,
      proportionalText: value.features.proportionalText,
      maxOutline: value.features.maxOutline,
      maxShadow: value.features.maxShadow
    })
  });
}

/** Convert CSS-style #RRGGBBAA into the unsigned integer consumed by Pawn color natives. */
export function textDrawRgbaToNativeColor(value: string): number {
  if (typeof value !== "string" || !RGBA_PATTERN.test(value)) {
    fail("TextDraw colors must use #RRGGBBAA hexadecimal notation.", "TEXTDRAW_NATIVE_COLOR_INVALID");
  }
  return Number.parseInt(value.slice(1), 16) >>> 0;
}

function resolveGeometry(
  resolver: TextDrawNativeGeometryResolver,
  layout: TextDrawLayout,
  element: TextDrawLayoutElement
): TextDrawNativeGeometry {
  let value: unknown;
  try {
    value = resolver.resolve(layout, element);
  } catch {
    fail("The adapter geometry resolver failed for element " + element.elementId + ".", "TEXTDRAW_NATIVE_GEOMETRY_RESOLUTION_FAILED");
  }

  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["createX", "createY", "textSizeX", "textSizeY"]) ||
    typeof value.createX !== "number" ||
    !Number.isFinite(value.createX) ||
    value.createX < 0 ||
    value.createX > TEXTDRAW_REFERENCE_WIDTH ||
    typeof value.createY !== "number" ||
    !Number.isFinite(value.createY) ||
    value.createY < 0 ||
    value.createY > TEXTDRAW_REFERENCE_HEIGHT ||
    typeof value.textSizeX !== "number" ||
    !Number.isFinite(value.textSizeX) ||
    value.textSizeX < 0 ||
    value.textSizeX > TEXTDRAW_REFERENCE_WIDTH ||
    typeof value.textSizeY !== "number" ||
    !Number.isFinite(value.textSizeY) ||
    value.textSizeY < 0 ||
    value.textSizeY > TEXTDRAW_REFERENCE_HEIGHT
  ) {
    fail(
      "The adapter geometry resolver returned invalid native coordinates for element " + element.elementId + ".",
      "TEXTDRAW_NATIVE_GEOMETRY_INVALID"
    );
  }

  return Object.freeze({
    createX: value.createX,
    createY: value.createY,
    textSizeX: value.textSizeX,
    textSizeY: value.textSizeY
  });
}

function assertElementCapabilities(
  capabilities: TextDrawNativeAdapterCapabilities,
  element: TextDrawLayoutElement
): void {
  const style = element.style;
  if (!capabilities.supportedFonts.includes(style.font)) {
    fail(
      "Adapter " + capabilities.adapterId + " does not support font " + style.font + " required by " + element.elementId + ".",
      "TEXTDRAW_NATIVE_FONT_UNSUPPORTED"
    );
  }
  if ((element.role === "panel" || style.useBox) && !capabilities.features.boxes) {
    fail(
      "Adapter " + capabilities.adapterId + " cannot render the box required by " + element.elementId + ".",
      "TEXTDRAW_NATIVE_FEATURE_UNSUPPORTED"
    );
  }
  // Transparent background is a no-op; non-transparent values must be preserved or rejected.
  if (style.backgroundColor.slice(-2) !== "00" && !capabilities.features.backgroundColor) {
    fail(
      "Adapter " + capabilities.adapterId + " cannot preserve the background color for " + element.elementId + ".",
      "TEXTDRAW_NATIVE_FEATURE_UNSUPPORTED"
    );
  }
  if (style.proportional && !capabilities.features.proportionalText) {
    fail(
      "Adapter " + capabilities.adapterId + " cannot preserve proportional text for " + element.elementId + ".",
      "TEXTDRAW_NATIVE_FEATURE_UNSUPPORTED"
    );
  }
  if (style.outline > capabilities.features.maxOutline) {
    fail(
      "Element " + element.elementId + " requests outline " + style.outline +
        " but adapter " + capabilities.adapterId + " supports at most " + capabilities.features.maxOutline + ".",
      "TEXTDRAW_NATIVE_FEATURE_UNSUPPORTED"
    );
  }
  if (style.shadow > capabilities.features.maxShadow) {
    fail(
      "Element " + element.elementId + " requests shadow " + style.shadow +
        " but adapter " + capabilities.adapterId + " supports at most " + capabilities.features.maxShadow + ".",
      "TEXTDRAW_NATIVE_FEATURE_UNSUPPORTED"
    );
  }
}

/**
 * Compile a provider-neutral layout into a deterministic native-call plan.
 * The caller must inject a per-adapter geometry resolver; visual rect values
 * are never guessed or copied into TextDrawCreate/TextDrawTextSize coordinates.
 *
 * This function performs no network, Pawn, SA-MP, open.mp, or live-server calls.
 */
export function compileTextDrawLayout(
  value: unknown,
  capabilityInput: unknown,
  geometryResolver: TextDrawNativeGeometryResolver
): NativeTextDrawCompilationPlan {
  const capabilities = assertCapabilities(capabilityInput);
  if (!geometryResolver || typeof geometryResolver.resolve !== "function") {
    fail("A synchronous adapter-specific TextDraw geometry resolver is required.", "TEXTDRAW_NATIVE_GEOMETRY_RESOLVER_REQUIRED");
  }

  const allowedElementLimits = capabilities.supportedScopes.map((scope) =>
    scope === "global"
      ? capabilities.limits.maxGlobalElements
      : capabilities.limits.maxPlayerElements
  );
  const maxElements = Math.max(...allowedElementLimits);
  const validated = validateTextDrawLayout(value, {
    maxElements,
    maxTextLength: capabilities.limits.maxTextLength,
    maxLetterSize: capabilities.limits.maxLetterSize
  });
  const layout = validated.layout;

  if (!capabilities.supportedScopes.includes(layout.scope)) {
    fail(
      "Adapter " + capabilities.adapterId + " does not support " + layout.scope + " TextDraw layouts.",
      "TEXTDRAW_NATIVE_SCOPE_UNSUPPORTED"
    );
  }

  const scopeLimit = layout.scope === "global"
    ? capabilities.limits.maxGlobalElements
    : capabilities.limits.maxPlayerElements;
  if (layout.elements.length > scopeLimit) {
    fail(
      "Layout contains " + layout.elements.length + " elements; adapter " +
        capabilities.adapterId + " allows " + scopeLimit + " for " + layout.scope + " layouts.",
      "TEXTDRAW_NATIVE_ELEMENT_LIMIT_EXCEEDED"
    );
  }

  geometryResolver.assertCompatible?.(layout, capabilities);

  const elements = layout.elements.map((element): NativeTextDrawElementPlan => {
    assertElementCapabilities(capabilities, element);
    const style = element.style;
    const geometry = resolveGeometry(geometryResolver, layout, element);

    return Object.freeze({
      elementId: element.elementId,
      role: element.role,
      text: element.text,
      geometry,
      style: Object.freeze({
        font: style.font,
        alignment: ALIGNMENT_VALUE[style.alignment],
        letterSize: Object.freeze({
          width: style.letterSize.width,
          height: style.letterSize.height
        }),
        textColor: textDrawRgbaToNativeColor(style.textColor),
        backgroundColor: textDrawRgbaToNativeColor(style.backgroundColor),
        boxColor: textDrawRgbaToNativeColor(style.boxColor),
        useBox: style.useBox,
        proportional: style.proportional,
        outline: style.outline,
        shadow: style.shadow
      })
    });
  });

  return Object.freeze({
    planVersion: 1,
    adapterId: capabilities.adapterId,
    runtime: capabilities.runtime,
    layoutId: layout.layoutId,
    projectId: layout.projectId,
    scope: layout.scope,
    referenceViewport: Object.freeze({
      width: TEXTDRAW_REFERENCE_WIDTH,
      height: TEXTDRAW_REFERENCE_HEIGHT
    }),
    elements: Object.freeze(elements),
    warnings: validated.warnings
  });
}
