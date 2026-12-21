import { SampAiError } from "../core/errors.js";

export const TEXTDRAW_REFERENCE_WIDTH = 640;
export const TEXTDRAW_REFERENCE_HEIGHT = 480;

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const RGBA_PATTERN = /^#[0-9a-f]{8}$/i;
const MAX_STYLE_LEVEL = 5;

export type TextDrawScope = "global" | "player";
export type TextDrawAlignment = "left" | "center" | "right";
export type TextDrawElementRole = "text" | "panel";

export interface TextDrawRect {
  /** Editor-estimated visual bounds in the 640x480 reference space. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface TextDrawLetterSize {
  readonly width: number;
  readonly height: number;
}

export interface TextDrawElementStyle {
  /** This first contract supports text fonts 0-3, not sprite/model-preview fonts. */
  readonly font: 0 | 1 | 2 | 3;
  readonly alignment: TextDrawAlignment;
  readonly letterSize: TextDrawLetterSize;
  /** Browser-preview colors in CSS #RRGGBBAA form; adapters translate native color packing. */
  readonly textColor: string;
  readonly backgroundColor: string;
  readonly boxColor: string;
  readonly useBox: boolean;
  readonly proportional: boolean;
  readonly outline: number;
  readonly shadow: number;
}

export interface TextDrawLayoutElement {
  readonly elementId: string;
  readonly role: TextDrawElementRole;
  /**
   * Visual design bounds used by the editor preview and layout checks.
   * They are not a direct encoding of native TextDrawTextSize coordinates.
   */
  readonly rect: TextDrawRect;
  readonly text: string;
  readonly style: TextDrawElementStyle;
}

export interface TextDrawLayout {
  readonly layoutId: string;
  readonly projectId: string;
  readonly scope: TextDrawScope;
  /** Earlier elements are behind later elements in the design preview. */
  readonly elements: readonly TextDrawLayoutElement[];
}

export interface TextDrawValidationIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
  readonly elementIds?: readonly string[];
}

export interface TextDrawLayoutValidationResult {
  readonly layout: TextDrawLayout;
  readonly warnings: readonly TextDrawValidationIssue[];
}

export interface TextDrawLayoutValidationOptions {
  readonly maxElements?: number;
  readonly maxTextLength?: number;
  readonly maxLetterSize?: number;
  /** When false, partial overlaps are errors instead of warnings. */
  readonly allowPartialOverlap?: boolean;
}

export interface TextDrawViewport {
  readonly width: number;
  readonly height: number;
}

export interface TextDrawViewportAssessment {
  readonly viewport: TextDrawViewport;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly containScale: number;
  readonly letterboxX: number;
  readonly letterboxY: number;
  readonly aspectRatioDeltaPercent: number;
  readonly risk: "low" | "moderate" | "high";
}

export class TextDrawLayoutValidationError extends SampAiError {
  constructor(readonly issues: readonly TextDrawValidationIssue[]) {
    super(
      "TextDraw layout validation failed: " +
        issues.slice(0, 5).map((item) => item.message).join(" "),
      "TEXTDRAW_LAYOUT_INVALID"
    );
  }
}

function issue(
  code: string,
  path: string,
  message: string,
  elementIds?: readonly string[]
): TextDrawValidationIssue {
  return Object.freeze({
    code,
    path,
    message,
    ...(elementIds ? { elementIds: Object.freeze([...elementIds]) } : {})
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const accepted = new Set(allowed);
  return Object.keys(value).every((key) => accepted.has(key));
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function hasControlCharacters(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 32 || (code >= 127 && code <= 159);
  });
}

function isContained(a: TextDrawRect, b: TextDrawRect): boolean {
  return a.x <= b.x &&
    a.y <= b.y &&
    a.x + a.width >= b.x + b.width &&
    a.y + a.height >= b.y + b.height;
}

function partiallyOverlaps(a: TextDrawRect, b: TextDrawRect): boolean {
  const overlapWidth = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const overlapHeight = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (overlapWidth <= 0 || overlapHeight <= 0) return false;
  // Text inside a panel is deliberate containment, not an overlap warning.
  return !isContained(a, b) && !isContained(b, a);
}

function freezeLayout(layout: TextDrawLayout): TextDrawLayout {
  const elements = layout.elements.map((element) => Object.freeze({
    ...element,
    rect: Object.freeze({ ...element.rect }),
    style: Object.freeze({
      ...element.style,
      letterSize: Object.freeze({ ...element.style.letterSize }),
      textColor: element.style.textColor.toLowerCase(),
      backgroundColor: element.style.backgroundColor.toLowerCase(),
      boxColor: element.style.boxColor.toLowerCase()
    })
  }));
  return Object.freeze({
    ...layout,
    elements: Object.freeze(elements)
  });
}

/**
 * Validates a provider-neutral TextDraw layout in open.mp's fixed 640x480
 * reference coordinate space. rect is an editor-owned visual estimate, not
 * the native TextDrawTextSize pair. Native alignment/box semantics are
 * converted later by a game adapter.
 */
export function validateTextDrawLayout(
  value: unknown,
  options: TextDrawLayoutValidationOptions = {}
): TextDrawLayoutValidationResult {
  const maxElements = options.maxElements ?? 256;
  const maxTextLength = options.maxTextLength ?? 2048;
  const maxLetterSize = options.maxLetterSize ?? 20;
  const allowPartialOverlap = options.allowPartialOverlap ?? true;

  if (
    !Number.isInteger(maxElements) || maxElements < 1 || maxElements > 1000 ||
    !Number.isInteger(maxTextLength) || maxTextLength < 1 || maxTextLength > 16_384 ||
    !Number.isFinite(maxLetterSize) || maxLetterSize <= 0 || maxLetterSize > 100 ||
    typeof allowPartialOverlap !== "boolean"
  ) {
    throw new Error("TextDraw layout validation policy is outside its supported bounds.");
  }

  const errors: TextDrawValidationIssue[] = [];
  const warnings: TextDrawValidationIssue[] = [];

  if (!isRecord(value) || !hasOnlyKeys(value, ["layoutId", "projectId", "scope", "elements"])) {
    throw new TextDrawLayoutValidationError([
      issue("INVALID_LAYOUT", "layout", "Layout must be a JSON object with only supported fields.")
    ]);
  }

  if (typeof value.layoutId !== "string" || !IDENTIFIER_PATTERN.test(value.layoutId)) {
    errors.push(issue("INVALID_LAYOUT_ID", "layoutId", "Layout ID must be a safe identifier of 1-128 characters."));
  }
  if (typeof value.projectId !== "string" || !IDENTIFIER_PATTERN.test(value.projectId)) {
    errors.push(issue("INVALID_PROJECT_ID", "projectId", "Project ID must be a safe identifier of 1-128 characters."));
  }
  if (value.scope !== "global" && value.scope !== "player") {
    errors.push(issue("INVALID_SCOPE", "scope", "TextDraw scope must be global or player."));
  }
  if (!Array.isArray(value.elements) || value.elements.length < 1 || value.elements.length > maxElements) {
    errors.push(issue(
      "ELEMENT_COUNT_OUT_OF_RANGE",
      "elements",
      "Layout must contain between 1 and " + maxElements + " elements."
    ));
  }
  if (errors.length > 0) throw new TextDrawLayoutValidationError(Object.freeze(errors));

  const inputElements = value.elements as unknown[];
  const ids = new Set<string>();
  const normalized: TextDrawLayoutElement[] = [];

  for (let index = 0; index < inputElements.length; index += 1) {
    const candidate = inputElements[index];
    const path = "elements[" + index + "]";
    if (!isRecord(candidate) || !hasOnlyKeys(candidate, ["elementId", "role", "rect", "text", "style"])) {
      errors.push(issue("INVALID_ELEMENT", path, "TextDraw element must be an object with only supported fields."));
      continue;
    }

    if (typeof candidate.elementId !== "string" || !IDENTIFIER_PATTERN.test(candidate.elementId)) {
      errors.push(issue("INVALID_ELEMENT_ID", path + ".elementId", "Element ID must be a safe identifier."));
    } else if (ids.has(candidate.elementId)) {
      errors.push(issue("DUPLICATE_ELEMENT_ID", path + ".elementId", "Element IDs must be unique within a layout."));
    } else {
      ids.add(candidate.elementId);
    }

    if (candidate.role !== "text" && candidate.role !== "panel") {
      errors.push(issue("INVALID_ELEMENT_ROLE", path + ".role", "Element role must be text or panel."));
    }

    let textValue: string | undefined;
    if (typeof candidate.text !== "string") {
      errors.push(issue("INVALID_TEXT", path + ".text", "Text must be a string."));
    } else {
      textValue = candidate.text;
      if (textValue.length > maxTextLength || hasControlCharacters(textValue)) {
        errors.push(issue(
          "INVALID_TEXT",
          path + ".text",
          "Text must not contain control characters and must stay within the configured length."
        ));
      } else if (candidate.role === "text" && textValue.trim().length === 0) {
        errors.push(issue("EMPTY_TEXT", path + ".text", "Text elements must contain visible text."));
      } else if (candidate.role === "panel" && textValue.length > 0) {
        errors.push(issue("PANEL_TEXT_NOT_SUPPORTED", path + ".text", "Panel elements use a box only; place text in a separate text element."));
      }
    }

    let rectValid = false;
    if (
      isRecord(candidate.rect) &&
      hasOnlyKeys(candidate.rect, ["x", "y", "width", "height"]) &&
      Number.isFinite(candidate.rect.x) &&
      Number.isFinite(candidate.rect.y) &&
      isFinitePositive(candidate.rect.width) &&
      isFinitePositive(candidate.rect.height)
    ) {
      rectValid = true;
      const rect = candidate.rect as unknown as TextDrawRect;
      if (
        rect.x < 0 || rect.y < 0 ||
        rect.x + rect.width > TEXTDRAW_REFERENCE_WIDTH ||
        rect.y + rect.height > TEXTDRAW_REFERENCE_HEIGHT
      ) {
        errors.push(issue(
          "BOUNDS_OUT_OF_RANGE",
          path + ".rect",
          "Visual bounds must stay inside the 640x480 TextDraw reference canvas."
        ));
      }
      if (![rect.x, rect.y, rect.width, rect.height].every(Number.isInteger)) {
        warnings.push(issue(
          "FRACTIONAL_BOUNDS",
          path + ".rect",
          "Fractional visual coordinates may be harder to tune consistently across client resolutions."
        ));
      }
    } else {
      errors.push(issue("INVALID_RECT", path + ".rect", "Visual bounds require finite x/y and positive width/height values."));
    }

    let styleValid = false;
    if (isRecord(candidate.style) && hasOnlyKeys(candidate.style, [
      "font", "alignment", "letterSize", "textColor", "backgroundColor", "boxColor",
      "useBox", "proportional", "outline", "shadow"
    ])) {
      const style = candidate.style;
      styleValid = true;
      if (!Number.isInteger(style.font) || (style.font as number) < 0 || (style.font as number) > 3) {
        styleValid = false;
        errors.push(issue("UNSUPPORTED_FONT", path + ".style.font", "The first TextDraw contract supports text fonts 0-3 only."));
      }
      if (!["left", "center", "right"].includes(String(style.alignment))) {
        styleValid = false;
        errors.push(issue("INVALID_ALIGNMENT", path + ".style.alignment", "Alignment must be left, center, or right."));
      }
      if (
        !isRecord(style.letterSize) ||
        !hasOnlyKeys(style.letterSize, ["width", "height"]) ||
        !isFinitePositive(style.letterSize.width) ||
        !isFinitePositive(style.letterSize.height) ||
        style.letterSize.width > maxLetterSize ||
        style.letterSize.height > maxLetterSize
      ) {
        styleValid = false;
        errors.push(issue(
          "INVALID_LETTER_SIZE",
          path + ".style.letterSize",
          "Letter width and height must be positive finite values no larger than " + maxLetterSize + "."
        ));
      }
      for (const field of ["textColor", "backgroundColor", "boxColor"] as const) {
        if (typeof style[field] !== "string" || !RGBA_PATTERN.test(style[field] as string)) {
          styleValid = false;
          errors.push(issue("INVALID_COLOR", path + ".style." + field, field + " must use #RRGGBBAA hexadecimal notation."));
        }
      }
      if (typeof style.useBox !== "boolean" || typeof style.proportional !== "boolean") {
        styleValid = false;
        errors.push(issue("INVALID_STYLE_FLAG", path + ".style", "useBox and proportional must be boolean values."));
      }
      if (!Number.isInteger(style.outline) || (style.outline as number) < 0 || (style.outline as number) > MAX_STYLE_LEVEL) {
        styleValid = false;
        errors.push(issue("INVALID_OUTLINE", path + ".style.outline", "Outline thickness must be an integer from 0 to 5."));
      }
      if (!Number.isInteger(style.shadow) || (style.shadow as number) < 0 || (style.shadow as number) > MAX_STYLE_LEVEL) {
        styleValid = false;
        errors.push(issue("INVALID_SHADOW", path + ".style.shadow", "Shadow size must be an integer from 0 to 5."));
      }
      if (candidate.role === "panel" && style.useBox !== true) {
        styleValid = false;
        errors.push(issue("PANEL_REQUIRES_BOX", path + ".style.useBox", "Panel elements must enable the TextDraw box."));
      }
    } else {
      errors.push(issue("INVALID_STYLE", path + ".style", "TextDraw style must contain only supported fields."));
    }

    if (
      typeof candidate.elementId === "string" &&
      IDENTIFIER_PATTERN.test(candidate.elementId) &&
      (candidate.role === "text" || candidate.role === "panel") &&
      typeof textValue === "string" &&
      rectValid &&
      styleValid
    ) {
      normalized.push({
        elementId: candidate.elementId,
        role: candidate.role,
        rect: candidate.rect as unknown as TextDrawRect,
        text: textValue,
        style: candidate.style as unknown as TextDrawElementStyle
      });
    }
  }

  if (normalized.length === inputElements.length) {
    for (let left = 0; left < normalized.length; left += 1) {
      for (let right = left + 1; right < normalized.length; right += 1) {
        const a = normalized[left]!;
        const b = normalized[right]!;
        if (partiallyOverlaps(a.rect, b.rect)) {
          const overlap = issue(
            "PARTIAL_OVERLAP",
            "elements",
            "Elements " + a.elementId + " and " + b.elementId + " partially overlap; review their visual layering.",
            [a.elementId, b.elementId]
          );
          if (allowPartialOverlap) warnings.push(overlap);
          else errors.push(overlap);
        }
      }
    }
  }

  if (errors.length > 0) throw new TextDrawLayoutValidationError(Object.freeze(errors));

  const layout = freezeLayout({
    layoutId: value.layoutId as string,
    projectId: value.projectId as string,
    scope: value.scope as TextDrawScope,
    elements: normalized
  });
  return Object.freeze({
    layout,
    warnings: Object.freeze(warnings)
  });
}

/**
 * Estimates how a 640x480 design maps to a target viewport. This is a
 * geometric warning aid, not a promise of exact glyph scaling on every client.
 */
export function assessTextDrawViewport(viewport: TextDrawViewport): TextDrawViewportAssessment {
  if (
    !viewport ||
    !Number.isInteger(viewport.width) ||
    !Number.isInteger(viewport.height) ||
    viewport.width < 320 || viewport.width > 16_384 ||
    viewport.height < 240 || viewport.height > 16_384
  ) {
    throw new SampAiError(
      "Viewport dimensions must be integers within 320x240 and 16384x16384.",
      "TEXTDRAW_VIEWPORT_INVALID"
    );
  }

  const scaleX = viewport.width / TEXTDRAW_REFERENCE_WIDTH;
  const scaleY = viewport.height / TEXTDRAW_REFERENCE_HEIGHT;
  const containScale = Math.min(scaleX, scaleY);
  const aspectRatioDeltaPercent = Math.abs(
    (viewport.width / viewport.height) /
    (TEXTDRAW_REFERENCE_WIDTH / TEXTDRAW_REFERENCE_HEIGHT) - 1
  ) * 100;
  const risk = aspectRatioDeltaPercent <= 1
    ? "low"
    : aspectRatioDeltaPercent <= 8
      ? "moderate"
      : "high";

  return Object.freeze({
    viewport: Object.freeze({ ...viewport }),
    scaleX,
    scaleY,
    containScale,
    letterboxX: (viewport.width - TEXTDRAW_REFERENCE_WIDTH * containScale) / 2,
    letterboxY: (viewport.height - TEXTDRAW_REFERENCE_HEIGHT * containScale) / 2,
    aspectRatioDeltaPercent,
    risk
  });
}
