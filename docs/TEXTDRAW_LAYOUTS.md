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

## Not included yet

This change does not add TextDraw editing UI, persistence/revisions, adapter capability negotiation, native SA-MP/open.mp function calls, or approval/apply workflows. Those require adapter-specific mapping rules and tests before a layout can be sent to a live server.
