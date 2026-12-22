import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compileTextDrawLayout,
  textDrawRgbaToNativeColor,
  type TextDrawNativeAdapterCapabilities,
  type TextDrawNativeGeometryResolver,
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

const geometryResolver: TextDrawNativeGeometryResolver = {
  resolve(_layout, element) {
    // The adapter owns this conversion; these values are not copied from rect.
    return element.elementId === "panel"
      ? { createX: 105, createY: 46, textSizeX: 405, textSizeY: 126 }
      : { createX: 320, createY: 60, textSizeX: 18, textSizeY: 305 };
  }
};

test("native color conversion preserves Pawn RRGGBBAA byte order", () => {
  assert.equal(textDrawRgbaToNativeColor("#ff0000ff"), 0xff0000ff);
  assert.equal(textDrawRgbaToNativeColor("#000000ff"), 0x000000ff);
  assert.equal(textDrawRgbaToNativeColor("#11223344"), 0x11223344);
  assert.throws(
    () => textDrawRgbaToNativeColor("red"),
    { code: "TEXTDRAW_NATIVE_COLOR_INVALID" }
  );
});

test("compiler produces a frozen ordered native plan using adapter-resolved geometry", () => {
  const result = compileTextDrawLayout(layout, capabilities, geometryResolver);

  assert.equal(result.planVersion, 1);
  assert.equal(result.adapterId, "samp-reference");
  assert.equal(result.runtime, "samp");
  assert.equal(result.layoutId, "hospital-hud");
  assert.equal(result.scope, "player");
  assert.deepEqual(result.referenceViewport, { width: 640, height: 480 });
  assert.deepEqual(result.elements.map((item) => item.elementId), ["panel", "heading"]);
  assert.deepEqual(result.elements[0]?.geometry, {
    createX: 105,
    createY: 46,
    textSizeX: 405,
    textSizeY: 126
  });
  assert.deepEqual(result.elements[1]?.geometry, {
    createX: 320,
    createY: 60,
    textSizeX: 18,
    textSizeY: 305
  });
  assert.deepEqual(result.elements[0]?.style, {
    font: 1,
    alignment: 1,
    letterSize: { width: 0.2, height: 1.1 },
    textColor: 0xffffffff,
    backgroundColor: 0x00000000,
    boxColor: 0x11223380,
    useBox: true,
    proportional: true,
    outline: 0,
    shadow: 0
  });
  assert.equal(result.elements[1]?.style.alignment, 2);
  assert.equal(result.elements[1]?.style.textColor, 0xabcdefff);
  assert.equal(result.elements[1]?.style.backgroundColor, 0x10203040);
  assert.equal(result.elements[1]?.style.outline, 2);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.elements), true);
  assert.equal(Object.isFrozen(result.elements[0]?.geometry), true);
  assert.equal(Object.isFrozen(result.elements[1]?.style.letterSize), true);
});

test("compiler never copies editor visual rectangles into native geometry", () => {
  let calls = 0;
  const resolver: TextDrawNativeGeometryResolver = {
    resolve(_source, _element) {
      calls += 1;
      return { createX: 7, createY: 9, textSizeX: 11, textSizeY: 13 };
    }
  };
  const result = compileTextDrawLayout(layout, capabilities, resolver);
  assert.equal(calls, layout.elements.length);
  assert.equal(result.elements[0]?.geometry.createX, 7);
  assert.notEqual(result.elements[0]?.geometry.createX, layout.elements[0]?.rect.x);
  assert.notEqual(result.elements[0]?.geometry.textSizeX, layout.elements[0]?.rect.width);
});

test("compiler checks the selected scope limit rather than using the other scope's smaller limit", () => {
  const playerCapabilities = {
    ...capabilities,
    limits: { ...capabilities.limits, maxGlobalElements: 1, maxPlayerElements: 3 }
  };
  assert.doesNotThrow(() =>
    compileTextDrawLayout(layout, playerCapabilities, geometryResolver)
  );

  const globalLayout: TextDrawLayout = { ...layout, scope: "global" };
  assert.throws(
    () => compileTextDrawLayout(globalLayout, playerCapabilities, geometryResolver),
    { code: "TEXTDRAW_NATIVE_ELEMENT_LIMIT_EXCEEDED" }
  );
});

test("compiler fails closed when a scope or font is not advertised", () => {
  assert.throws(
    () => compileTextDrawLayout(
      layout,
      { ...capabilities, supportedScopes: ["global"] },
      geometryResolver
    ),
    { code: "TEXTDRAW_NATIVE_SCOPE_UNSUPPORTED" }
  );

  assert.throws(
    () => compileTextDrawLayout(
      layout,
      { ...capabilities, supportedFonts: [0, 1] },
      geometryResolver
    ),
    { code: "TEXTDRAW_NATIVE_FONT_UNSUPPORTED" }
  );
});

test("compiler rejects unsupported boxes, backgrounds, proportional text, outline, and shadow", () => {
  const cases: Array<{
    profile: TextDrawNativeAdapterCapabilities;
    expectedCode: string;
    source: TextDrawLayout;
  }> = [
    {
      profile: { ...capabilities, features: { ...capabilities.features, boxes: false } },
      expectedCode: "TEXTDRAW_NATIVE_FEATURE_UNSUPPORTED",
      source: layout
    },
    {
      profile: { ...capabilities, features: { ...capabilities.features, backgroundColor: false } },
      expectedCode: "TEXTDRAW_NATIVE_FEATURE_UNSUPPORTED",
      source: {
        ...layout,
        elements: [layout.elements[0]!, {
          ...layout.elements[1]!,
          style: { ...layout.elements[1]!.style, backgroundColor: "#102030ff" }
        }]
      }
    },
    {
      profile: { ...capabilities, features: { ...capabilities.features, proportionalText: false } },
      expectedCode: "TEXTDRAW_NATIVE_FEATURE_UNSUPPORTED",
      source: layout
    },
    {
      profile: { ...capabilities, features: { ...capabilities.features, maxOutline: 1 } },
      expectedCode: "TEXTDRAW_NATIVE_FEATURE_UNSUPPORTED",
      source: layout
    },
    {
      profile: { ...capabilities, features: { ...capabilities.features, maxShadow: 0 } },
      expectedCode: "TEXTDRAW_NATIVE_FEATURE_UNSUPPORTED",
      source: layout
    }
  ];

  for (const item of cases) {
    assert.throws(
      () => compileTextDrawLayout(item.source, item.profile, geometryResolver),
      { code: item.expectedCode }
    );
  }
});

test("compiler validates capability profiles and requires a synchronous geometry resolver", () => {
  assert.throws(
    () => compileTextDrawLayout(layout, { ...capabilities, adapterId: "bad id" }, geometryResolver),
    { code: "TEXTDRAW_NATIVE_CAPABILITY_PROFILE_INVALID" }
  );
  assert.throws(
    () => compileTextDrawLayout(layout, capabilities, undefined as never),
    { code: "TEXTDRAW_NATIVE_GEOMETRY_RESOLVER_REQUIRED" }
  );
  assert.throws(
    () => compileTextDrawLayout(layout, capabilities, {
      resolve: () => ({ createX: 1, createY: 2, textSizeX: 3, textSizeY: 4, guessed: true } as never)
    }),
    { code: "TEXTDRAW_NATIVE_GEOMETRY_INVALID" }
  );
  assert.throws(
    () => compileTextDrawLayout(layout, capabilities, {
      resolve: () => ({ createX: Number.NaN, createY: 2, textSizeX: 3, textSizeY: 4 })
    }),
    { code: "TEXTDRAW_NATIVE_GEOMETRY_INVALID" }
  );
  assert.throws(
    () => compileTextDrawLayout(layout, capabilities, {
      resolve: () => { throw new Error("adapter conversion failed"); }
    }),
    { code: "TEXTDRAW_NATIVE_GEOMETRY_RESOLUTION_FAILED" }
  );
});

test("compiler enforces per-adapter text and letter-size limits", () => {
  assert.throws(
    () => compileTextDrawLayout(
      layout,
      { ...capabilities, limits: { ...capabilities.limits, maxTextLength: 5 } },
      geometryResolver
    ),
    { code: "TEXTDRAW_LAYOUT_INVALID" }
  );
  assert.throws(
    () => compileTextDrawLayout(
      layout,
      { ...capabilities, limits: { ...capabilities.limits, maxLetterSize: 1 } },
      geometryResolver
    ),
    { code: "TEXTDRAW_LAYOUT_INVALID" }
  );
});

test("compiler rejects malformed source layouts before calling the adapter resolver", () => {
  let called = false;
  const invalid = { ...layout, elements: [] };
  assert.throws(
    () => compileTextDrawLayout(invalid, capabilities, {
      resolve() {
        called = true;
        return { createX: 0, createY: 0, textSizeX: 0, textSizeY: 0 };
      }
    }),
    { code: "TEXTDRAW_LAYOUT_INVALID" }
  );
  assert.equal(called, false);
});
