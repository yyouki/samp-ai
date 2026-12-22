import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compileTextDrawLayout,
  createTextDrawNativeGeometryResolver,
  fingerprintTextDrawLayout,
  type TextDrawNativeAdapterCapabilities,
  type TextDrawLayout
} from "../src/index.js";

const layout: TextDrawLayout = {
  layoutId: "hospital-hud",
  projectId: "hospital",
  scope: "player",
  elements: [
    {
      elementId: "panel",
      role: "panel",
      rect: { x: 100, y: 40, width: 300, height: 70 },
      text: "",
      style: {
        font: 1,
        alignment: "left",
        letterSize: { width: 0.2, height: 1.1 },
        textColor: "#ffffffff",
        backgroundColor: "#00000000",
        boxColor: "#11223380",
        useBox: true,
        proportional: true,
        outline: 0,
        shadow: 0
      }
    },
    {
      elementId: "heading",
      role: "text",
      rect: { x: 120, y: 55, width: 260, height: 28 },
      text: "Hospital Status",
      style: {
        font: 2,
        alignment: "center",
        letterSize: { width: 0.25, height: 1.3 },
        textColor: "#abcdefFF",
        backgroundColor: "#10203040",
        boxColor: "#00000000",
        useBox: false,
        proportional: false,
        outline: 2,
        shadow: 1
      }
    }
  ]
};

const capabilities: TextDrawNativeAdapterCapabilities = {
  adapterId: "samp-reference",
  runtime: "samp",
  supportedScopes: ["global", "player"],
  supportedFonts: [0, 1, 2, 3],
  limits: {
    maxGlobalElements: 64,
    maxPlayerElements: 256,
    maxTextLength: 2048,
    maxLetterSize: 20
  },
  features: {
    boxes: true,
    backgroundColor: true,
    proportionalText: true,
    maxOutline: 5,
    maxShadow: 5
  }
};

function bindingSet(source: TextDrawLayout = layout) {
  return {
    version: 1,
    coordinateSpace: "textdraw-reference-640x480",
    adapterId: "samp-reference",
    runtime: "samp",
    layoutId: source.layoutId,
    projectId: source.projectId,
    scope: source.scope,
    layoutFingerprint: fingerprintTextDrawLayout(source),
    elements: [
      { elementId: "panel", createX: 105, createY: 46, textSizeX: 405, textSizeY: 126 },
      { elementId: "heading", createX: 320, createY: 60, textSizeX: 18, textSizeY: 305 }
    ]
  } as const;
}

test("fingerprint is stable for normalized layout data and changes with snapshot content", () => {
  const first = fingerprintTextDrawLayout(layout);
  const reorderedProperties = {
    scope: layout.scope,
    projectId: layout.projectId,
    layoutId: layout.layoutId,
    elements: layout.elements
  };
  assert.equal(fingerprintTextDrawLayout(reorderedProperties), first);

  const edited = {
    ...layout,
    elements: layout.elements.map((element) =>
      element.elementId === "heading" ? { ...element, text: "Emergency Status" } : element
    )
  };
  assert.notEqual(fingerprintTextDrawLayout(edited), first);
});

test("explicit geometry bindings compile only for the exact snapshot and adapter", () => {
  const resolver = createTextDrawNativeGeometryResolver(bindingSet());
  const result = compileTextDrawLayout(layout, capabilities, resolver);

  assert.deepEqual(result.elements.map((element) => element.geometry), [
    { createX: 105, createY: 46, textSizeX: 405, textSizeY: 126 },
    { createX: 320, createY: 60, textSizeX: 18, textSizeY: 305 }
  ]);
  assert.deepEqual(result.elements.map((element) => element.elementId), ["panel", "heading"]);
});

test("binding resolution rejects a changed revision even when identity and element IDs are unchanged", () => {
  const resolver = createTextDrawNativeGeometryResolver(bindingSet());
  const edited = {
    ...layout,
    elements: layout.elements.map((element) =>
      element.elementId === "heading" ? { ...element, text: "Emergency Status" } : element
    )
  };

  assert.throws(
    () => compileTextDrawLayout(edited, capabilities, resolver),
    { code: "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_STALE" }
  );
});

test("binding resolution rejects a different adapter or runtime", () => {
  const resolver = createTextDrawNativeGeometryResolver(bindingSet());

  assert.throws(
    () => compileTextDrawLayout(layout, { ...capabilities, adapterId: "other-adapter" }, resolver),
    { code: "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_CONTEXT_MISMATCH" }
  );
  assert.throws(
    () => compileTextDrawLayout(layout, { ...capabilities, runtime: "open.mp" }, resolver),
    { code: "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_CONTEXT_MISMATCH" }
  );
});

test("binding resolution requires an exact element-ID set", () => {
  const incomplete = bindingSet();
  const resolver = createTextDrawNativeGeometryResolver({
    ...incomplete,
    elements: incomplete.elements.slice(0, 1)
  });

  assert.throws(
    () => compileTextDrawLayout(layout, capabilities, resolver),
    { code: "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_ELEMENT_SET_MISMATCH" }
  );
});

test("binding factory rejects duplicate IDs, unknown fields, and out-of-range coordinates", () => {
  const valid = bindingSet();

  assert.throws(
    () => createTextDrawNativeGeometryResolver({
      ...valid,
      elements: [...valid.elements, valid.elements[0]]
    }),
    { code: "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_INVALID" }
  );
  assert.throws(
    () => createTextDrawNativeGeometryResolver({
      ...valid,
      unexpected: true
    }),
    { code: "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_INVALID" }
  );
  assert.throws(
    () => createTextDrawNativeGeometryResolver({
      ...valid,
      elements: [{ ...valid.elements[0], createX: 641 }, valid.elements[1]]
    }),
    { code: "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_INVALID" }
  );
});

test("resolver cannot return coordinates before compatibility validation", () => {
  const resolver = createTextDrawNativeGeometryResolver(bindingSet());

  assert.throws(
    () => resolver.resolve(layout, layout.elements[0]!),
    { code: "TEXTDRAW_NATIVE_GEOMETRY_BINDINGS_NOT_VERIFIED" }
  );
});

test("binding coordinates are explicit native arguments, never inferred from editor rect", () => {
  const resolver = createTextDrawNativeGeometryResolver(bindingSet());
  const result = compileTextDrawLayout(layout, capabilities, resolver);

  assert.notEqual(result.elements[0]?.geometry.createX, layout.elements[0]?.rect.x);
  assert.notEqual(result.elements[0]?.geometry.textSizeX, layout.elements[0]?.rect.width);
});
