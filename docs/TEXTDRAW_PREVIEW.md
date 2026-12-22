# TextDraw Visual Preview

> **Language:** [English](TEXTDRAW_PREVIEW.md) | [Bahasa Indonesia](id/TEXTDRAW_PREVIEW.md) · [Documentation index](INDEX.md)

## Purpose

The reviewer dashboard includes a browser-only, read-only visual preview for layouts that follow the provider-neutral contract in [TextDraw Layouts](TEXTDRAW_LAYOUTS.md). It renders editor-estimated rectangles and basic styles on a 640 × 480 reference canvas, lists elements, and shows the selected element's properties.

## Use

1. Sign in to the same-origin host-admin reviewer dashboard and select the authorized server/project scope.
2. Open the **TextDraw preview** tab.
3. Paste a layout JSON document or choose a local JSON file. Files larger than 256 KiB are rejected.
4. Select **Validate and preview**. The browser checks the bounded layout contract, draws the preview, and reports fractional-coordinate or partial-overlap warnings.
5. Select an element in the list to highlight its estimated visual bounds and inspect its text/style fields.
6. Choose a target viewport preset to see the estimated aspect-ratio difference and risk level.

The target viewport frame uses letterboxing around the fixed 4:3 design canvas when the selected viewport is wider. The underlying design coordinates remain 640 × 480. This is a visual aid, not a simulation of the game's complete viewport behavior.

## Privacy and safety

The imported JSON is parsed and rendered locally by the browser module. The preview panel does not upload the JSON, call a game adapter, create a task, persist a draft, or change live server state. The dashboard still requires its normal authenticated host-admin session to load.

## Rendering limitations

Canvas text is drawn with browser fonts and approximate sizing. It is not an exact SA-MP/open.mp renderer and does not reproduce native glyph metrics, font rasterization, proportional text behavior, alignment-anchor conversion, TextDrawTextSize semantics, box origin, native color packing, or version-specific capability limits. The layout contract's rectangles are editor-estimated visual bounds, not native TextDrawTextSize values.

The browser feature now includes local element creation/deletion, property editing, direct canvas move/resize, keyboard nudging, bounded undo/redo, and JSON export. These changes remain in browser memory and are cleared by reload or a new import. The PostgreSQL core now separately provides immutable server/project/layout-scoped revision storage through PostgresTextDrawLayoutRevisionStore; see [PostgreSQL TextDraw Layout Revisions](POSTGRESQL_TEXTDRAW_REVISIONS.md). The current dashboard does not yet connect its local editor to that store, expose save/load/history routes, or provide approval/apply/rollback against a live server. Native conversion and capability negotiation remain adapter work.
