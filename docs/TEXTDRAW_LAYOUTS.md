# TextDraw Layout Contract

> **Language:** [English](TEXTDRAW_LAYOUTS.md) | [Bahasa Indonesia](id/TEXTDRAW_LAYOUTS.md) · [Documentation index](INDEX.md)

## Scope

This package introduces a provider-neutral, read-only design contract for TextDraw layouts. It describes layout intent and catches obvious geometry/style mistakes before a future server adapter translates the design into native TextDraw calls.

The reference canvas is **640 × 480**. open.mp documents that `TextDrawCreate` positions use this canvas irrespective of the user's screen resolution. Right-aligned TextDraws use a different anchor point. `TextDrawTextSize` also uses the 640 × 480 grid, but its coordinate meaning changes with alignment. See the official [TextDrawCreate reference](https://open.mp/docs/scripting/functions/TextDrawCreate) and [TextDrawTextSize reference](https://open.mp/docs/scripting/functions/TextDrawTextSize).

## Contract

`TextDrawLayout` contains:

- a stable `layoutId` and `projectId`;
- a `scope` of `global` or `player`;
- ordered elements with unique `elementId` values;
- an editor-owned visual `rect`, text content, and basic style.

The rect is an estimated visual bounding box for editor layout, overlap checks, and browser previews. It is **not** a direct encoding of `TextDrawCreate(x, y)` plus `TextDrawTextSize(width, height)`. A native adapter must translate the chosen alignment, box origin, and sizing rules correctly before generating server calls.

The initial contract supports text fonts 0–3, left/center/right alignment, letter size, RGBA preview colors, proportional text, outline, shadow, and optional boxes. Sprite and model-preview fonts are intentionally excluded until the adapter can validate their distinct sizing semantics.

Colors use browser-preview `#RRGGBBAA` strings. Native Pawn color packing is an adapter responsibility; the core does not assume that CSS color order can be passed directly to a native function.

## Validation

`validateTextDrawLayout(value, options)` checks:

- safe layout/project/element identifiers and unique element IDs;
- a bounded element count (default 256);
- finite, positive visual dimensions and bounds within 640 × 480;
- non-empty text for text elements and no text payload on panel-only elements;
- supported font/alignment values, letter-size bounds, RGBA colors, boolean flags, and outline/shadow ranges;
- panel elements must enable their box.

Partial rectangle overlaps are warnings by default. Set `allowPartialOverlap: false` to make them validation errors. Full containment is permitted, which allows text to sit intentionally inside a panel. Fractional visual coordinates produce a warning because integer positions can be easier to tune consistently across clients.

The validator returns an immutable normalized copy. It does not modify the input and does not send any adapter task.

## Viewport assessment

`assessTextDrawViewport({ width, height })` compares a target viewport's aspect ratio with the 640 × 480 reference canvas and returns estimated X/Y scales, a contain scale, letterbox offsets, and a simple risk level:

- `low`: aspect-ratio difference up to 1%;
- `moderate`: difference above 1% and up to 8%;
- `high`: difference above 8%.

This is an approximate design warning, not an emulator of the game's text rasterizer, safe-area behavior, proportional text rules, or per-version native limits.

## Example

See [hospital-hud-layout.json](../examples/textdraw/hospital-hud-layout.json). It contains one background panel, a title, and one status label.

## Capability-aware native compilation plan

`compileTextDrawLayout(layout, capabilities, geometryResolver)` creates a deterministic, immutable `NativeTextDrawCompilationPlan`. It checks the selected global/player scope, per-scope element limits, text and letter-size limits, font availability, box/background/proportional features, and outline/shadow limits against the supplied adapter profile. Unsupported requirements fail explicitly; the compiler does not silently drop style or layout elements.

Alignment maps to native values left = 1, center = 2, right = 3. RGBA preview colors in `#RRGGBBAA` are converted to unsigned Pawn `0xRRGGBBAA` numbers. See the official [TextDrawAlignment](https://open.mp/docs/scripting/functions/TextDrawAlignment), [TextDrawColor](https://open.mp/docs/scripting/functions/TextDrawColor), and [color representation](https://open.mp/docs/scripting/resources/colorslist) references.

**Native geometry is deliberately injected.** The editor's `rect` is only an estimated visual rectangle; it is never copied into `TextDrawCreate` or `TextDrawTextSize`. The meaning of `TextDrawTextSize` coordinates changes with alignment (including the centered case), so each runtime adapter must supply a synchronous `geometryResolver.resolve(layout, element)` that returns `createX`, `createY`, `textSizeX`, and `textSizeY`. The compiler validates those values against the reference canvas and preserves element order. See the open.mp [TextDrawTextSize](https://open.mp/docs/scripting/functions/TextDrawTextSize) reference.

The profile is trusted host/adapter metadata, not something a browser or AI request may assert. This PR adds the contract and plan builder only. It does not call Pawn natives, advertise TextDraw capability from the current Pawn reference adapter, submit adapter tasks, request approval, or mutate a live server. Runtime-specific geometry resolvers, native create/update/destroy operations, and conformance tests remain separate work.

## Explicit native geometry binding sets

`createTextDrawNativeGeometryResolver(bindings)` builds a resolver from a trusted, adapter-authored sidecar. A binding set identifies the adapter, runtime, layout, project, scope, the fixed 640 × 480 coordinate space, and one entry per `elementId`. Every entry contains the exact `createX`, `createY`, `textSizeX`, and `textSizeY` arguments. For global scope these target `TextDrawCreate` and `TextDrawTextSize`; for player scope they target `PlayerTextDrawCreate` and `PlayerTextDrawTextSize`. Values are passed through unchanged; the helper does not estimate them from editor rectangles.

`fingerprintTextDrawLayout(layout)` returns the SHA-256 fingerprint of the complete normalized layout snapshot. The resolver checks this fingerprint, adapter ID, runtime, layout/project IDs, scope, and exact element-ID set before resolving any geometry. A text, style, or editor-rect change therefore requires a new binding set. The fingerprint is a stale-snapshot guard, not an authorization credential; binding data must come from trusted host/adapter configuration.

The helper is a generic explicit-binding mechanism, not a verified automatic SA-MP or open.mp geometry algorithm. In particular, it does not calculate alignment-dependent TextDrawTextSize semantics or infer box origins. Adapter maintainers must provide and test the four native arguments for every element. No Pawn native is called and no live server is changed.


## Native probe

The standalone probe filterscript is documented in [Pawn Adapter](PAWN_ADAPTER.md). It is a test utility only: CI compiles it, but live server/client rendering still requires manual validation.


## Runtime conformance evidence

Use the [Pawn runtime evidence workflow](PAWN_ADAPTER.md#run-correlated-runtime-evidence-reports) after loading the standalone probe. The report validator checks the six global/player alignment cases against the exact server-log run, validates artifact hashes, and records manual visual verdicts. It deliberately does not derive a runtime geometry resolver from the probe's sample coordinates.


## Measured geometry calibration

The [runtime evidence guide](TEXTDRAW_EVIDENCE_GENERATOR.md#measure-and-analyze-runtime-geometry) explains how to measure all six probe cases and fit diagnostic native-coordinate transforms. The output is bound to one exact report/build/client and is not a production resolver.
