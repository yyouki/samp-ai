import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assessTextDrawViewport,
  TextDrawLayoutValidationError,
  validateTextDrawLayout,
  type TextDrawLayout
} from "../src/index.js";

const baseLayout: TextDrawLayout = {
  layoutId: "hospital-hud",
  projectId: "hospital",
  scope: "player",
  elements: [
    {
      elementId: "background",
      role: "panel",
      rect: { x: 150, y: 20, width: 340, height: 64 },
      text: "",
      style: {
        font: 1,
        alignment: "left",
        letterSize: { width: 0.2, height: 1.1 },
        textColor: "#ffffffff",
        backgroundColor: "#000000ff",
        boxColor: "#182840ee",
        useBox: true,
        proportional: true,
        outline: 1,
        shadow: 0
      }
    },
    {
      elementId: "title",
      role: "text",
      rect: { x: 170, y: 32, width: 300, height: 34 },
      text: "Hospital Status",
      style: {
        font: 1,
        alignment: "left",
        letterSize: { width: 0.25, height: 1.4 },
        textColor: "#ffffffff",
        backgroundColor: "#000000ff",
        boxColor: "#00000000",
        useBox: false,
        proportional: true,
        outline: 1,
        shadow: 0
      }
    },
    {
      elementId: "status",
      role: "text",
      rect: { x: 18, y: 430, width: 220, height: 28 },
      text: "Power systems online",
      style: {
        font: 2,
        alignment: "left",
        letterSize: { width: 0.18, height: 0.9 },
        textColor: "#b6f1d0ff",
        backgroundColor: "#000000ff",
        boxColor: "#00000000",
        useBox: false,
        proportional: true,
        outline: 0,
        shadow: 1
      }
    }
  ]
};

test("TextDraw layout accepts valid 640x480 screen-space elements and returns immutable data", () => {
  const result = validateTextDrawLayout(baseLayout);
  assert.equal(result.layout.layoutId, baseLayout.layoutId);
  assert.equal(result.layout.elements.length, 3);
  assert.equal(result.warnings.length, 0);
  assert.equal(Object.isFrozen(result.layout), true);
  assert.equal(Object.isFrozen(result.layout.elements), true);
  assert.equal(Object.isFrozen(result.layout.elements[0]?.rect), true);
  assert.equal(result.layout.elements[0]?.style.boxColor, "#182840ee");
});

test("TextDraw layout reports partial overlaps but allows deliberate containment", () => {
  const overlapping: TextDrawLayout = {
    ...baseLayout,
    elements: [
      { ...baseLayout.elements[0]!, rect: { x: 150, y: 20, width: 450, height: 100 } },
      baseLayout.elements[1]!,
      {
        ...baseLayout.elements[2]!,
        elementId: "overlapping-status",
        rect: { x: 420, y: 50, width: 160, height: 34 }
      }
    ]
  };
  const result = validateTextDrawLayout(overlapping);
  assert.equal(result.warnings.length, 1);
  assert.equal(result.warnings[0]?.code, "PARTIAL_OVERLAP");
  assert.deepEqual(result.warnings[0]?.elementIds, ["title", "overlapping-status"]);
});

test("TextDraw layout can reject partial overlaps when policy requires it", () => {
  const overlapping: TextDrawLayout = {
    ...baseLayout,
    elements: [
      baseLayout.elements[0]!,
      baseLayout.elements[1]!,
      { ...baseLayout.elements[2]!, rect: { x: 420, y: 50, width: 160, height: 34 } }
    ]
  };
  assert.throws(
    () => validateTextDrawLayout(overlapping, { allowPartialOverlap: false }),
    (error: unknown) =>
      error instanceof TextDrawLayoutValidationError &&
      error.issues.some((item) => item.code === "PARTIAL_OVERLAP")
  );
});

test("TextDraw layout rejects out-of-bounds elements, unsupported sprite fonts, and invalid colors", () => {
  const invalid = {
    ...baseLayout,
    elements: [
      { ...baseLayout.elements[0]!, rect: { x: 630, y: 20, width: 30, height: 40 } },
      {
        ...baseLayout.elements[1]!,
        elementId: "sprite-font",
        style: { ...baseLayout.elements[1]!.style, font: 4 }
      },
      {
        ...baseLayout.elements[2]!,
        elementId: "bad-color",
        style: { ...baseLayout.elements[2]!.style, textColor: "red" }
      }
    ]
  };
  assert.throws(
    () => validateTextDrawLayout(invalid),
    (error: unknown) => {
      if (!(error instanceof TextDrawLayoutValidationError)) return false;
      const codes = new Set(error.issues.map((item) => item.code));
      return codes.has("BOUNDS_OUT_OF_RANGE") &&
        codes.has("UNSUPPORTED_FONT") &&
        codes.has("INVALID_COLOR");
    }
  );
});

test("TextDraw layout rejects duplicate IDs, empty text labels, and panels without boxes", () => {
  const invalid = {
    ...baseLayout,
    elements: [
      baseLayout.elements[1]!,
      { ...baseLayout.elements[2]!, elementId: "title", text: "  " },
      { ...baseLayout.elements[0]!, elementId: "panel-without-box", style: { ...baseLayout.elements[0]!.style, useBox: false } }
    ]
  };
  assert.throws(
    () => validateTextDrawLayout(invalid),
    (error: unknown) => {
      if (!(error instanceof TextDrawLayoutValidationError)) return false;
      const codes = new Set(error.issues.map((item) => item.code));
      return codes.has("DUPLICATE_ELEMENT_ID") &&
        codes.has("EMPTY_TEXT") &&
        codes.has("PANEL_REQUIRES_BOX");
    }
  );
});

test("TextDraw viewport assessment reports target scaling and aspect-ratio risk", () => {
  const reference = assessTextDrawViewport({ width: 640, height: 480 });
  assert.equal(reference.risk, "low");
  assert.equal(reference.containScale, 1);
  assert.equal(reference.letterboxX, 0);
  assert.equal(reference.letterboxY, 0);

  const wide = assessTextDrawViewport({ width: 1920, height: 1080 });
  assert.equal(wide.risk, "high");
  assert.ok(wide.aspectRatioDeltaPercent > 30);
  assert.equal(wide.letterboxY, 0);
  assert.ok(wide.letterboxX > 0);
});

test("TextDraw viewport assessment rejects invalid dimensions", () => {
  assert.throws(
    () => assessTextDrawViewport({ width: 0, height: 480 }),
    { code: "TEXTDRAW_VIEWPORT_INVALID" }
  );
});
