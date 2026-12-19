# Anchor-relative Mapping Layout Planner

> **Language:** [English](MAPPING_LAYOUT_PLANNER.md) | [Bahasa Indonesia](id/MAPPING_LAYOUT_PLANNER.md) · [Documentation index](INDEX.md) · [Language options](LANGUAGES.md)

## Purpose

The layout planner converts object offsets measured from an anchor into world-space placements. It also generates evenly spaced line and grid layouts. It is a deterministic geometry utility: it does not choose model IDs, inspect collision geometry, create game objects, or apply a draft.

## GTA:SA heading convention

SA-MP/open.mp player headings use the GTA:SA counter-clockwise convention:

| Heading | Direction |
|---:|---|
| 0° / 360° | North |
| 90° | West |
| 180° | South |
| 270° | East |

See the open.mp documentation for [GetPlayerFacingAngle](https://open.mp/docs/scripting/functions/GetPlayerFacingAngle) and [floatsin](https://open.mp/docs/scripting/functions/floatsin). Do not interpret a GTA heading as a conventional clockwise compass bearing.

The anchor-local axes are:

- +x: right of the anchor's facing direction;
- +y: forward from the anchor;
- +z: upward.

For heading h, local right offset r, and local forward offset f:

~~~text
worldX = anchorX + r * cos(h) - f * sin(h)
worldY = anchorY + r * sin(h) + f * cos(h)
worldZ = anchorZ + localUp
~~~

This means a forward offset at heading 90° moves toward negative world X (west), while a right offset moves toward positive world Y (north).

## API

The module exports:

- createLinearMappingLayout(items, options) — linearly spaces items along the anchor's local right or forward axis.
- createGridMappingLayout(items, options) — arranges items row-major in the local right/forward plane.
- resolveAnchorRelativePlacements(anchor, entries, options) — rotates local offsets by the anchor heading and returns world positions, rotations, and interior/virtual-world context.

Example:

~~~ts
import {
  createLinearMappingLayout,
  resolveAnchorRelativePlacements
} from "samp-ai";

const items = [
  { objectId: "lamp-01", modelId: streetLampModelId },
  { objectId: "lamp-02", modelId: streetLampModelId },
  { objectId: "lamp-03", modelId: streetLampModelId }
];

const entries = createLinearMappingLayout(items, {
  axis: "forward",
  spacing: 4,
  centered: true
});

const placements = resolveAnchorRelativePlacements({
  anchorId: "road-origin",
  position: { x: 100, y: 200, z: 10 },
  headingDegrees: 90,
  interiorId: 0,
  virtualWorldId: 0
}, entries, {
  gridSize: 0.5,
  coordinatePrecision: 3,
  anglePrecision: 2
});
~~~

Replace streetLampModelId with a model ID supplied by a trusted object catalog or explicitly selected by the user. The planner does not define a model catalog.

### Linear layout

spacing must be positive. Centering is enabled by default. For five items with spacing 2, the generated offsets along the selected axis are -4, -2, 0, 2, 4. Set centered to false to begin at originOffset.

### Grid layout

columns, columnSpacing, and rowSpacing are required. Items are assigned row-major: left-to-right columns, then forward rows. Centering is enabled by default. A partially filled final row uses the leftmost configured columns so columns remain aligned across rows.

### Grid snapping and precision

gridSize snaps local X/Y/Z offsets to the nearest grid multiple before the anchor transform. Snapping therefore follows the anchor's local axes rather than the global world axes. It must be at least 0.01.

Coordinates are rounded to three decimal places by default (configurable from 0 to 6). Rotations are normalized to the range [0, 360) and rounded to two decimal places by default (configurable from 0 to 3).

## Validation and limitations

The planner rejects duplicate/invalid object IDs, model IDs outside 1–65535, invalid vectors, non-finite values, unsupported interior/virtual-world context, and resolved coordinates outside ±100000. A single layout is limited to 1000 objects.

The anchor's interior and virtual-world IDs are copied to every resolved placement. The planner does not silently convert between interiors or virtual worlds.

Rotation is represented as component-wise Euler offsets: X/Y come from the item rotation offset, and Z is the anchor heading plus the item's Z rotation offset. This is not quaternion composition for pitched or rolled anchors.

The result is only a placement calculation. It does not prove that an object fits, rests on the ground, avoids collisions, or is valid for a particular server runtime. A later validation and preview stage must still inspect the generated draft. The planner never creates or publishes game objects.
