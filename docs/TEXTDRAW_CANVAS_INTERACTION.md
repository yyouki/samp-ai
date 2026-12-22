# TextDraw Canvas Interaction

> **Language:** [English](TEXTDRAW_CANVAS_INTERACTION.md) | [Bahasa Indonesia](id/TEXTDRAW_CANVAS_INTERACTION.md) · [Documentation index](INDEX.md)

## Controls

The local TextDraw editor supports direct interaction on the 640 × 480 reference canvas:

- Click an element to select it. Overlapping elements are hit-tested from top to bottom, matching visual draw order.
- Drag inside the selected element to move it.
- Drag any of the eight edge/corner handles to resize the element.
- Focus the canvas and use an arrow key to move the selected element by one design unit. Hold **Shift** to move by ten units.

Movement is clamped so the estimated visual rectangle remains inside the canvas. Resizing keeps a minimum width and height of one design unit. The selected rectangle and handles are drawn as editor guides; they are not native TextDraw primitives.

## Interaction behavior

Pointer coordinates are mapped from the responsive canvas CSS box into the fixed 640 × 480 design coordinate space. Each drag is computed from its initial immutable layout, so small pointer movements do not accumulate floating-point drift. Releasing the pointer commits the result to the current in-memory editor state and JSON text area. Pointer cancellation restores the layout from before that gesture.

The existing property inspector remains available for exact numeric edits. The browser continues to validate every resulting layout and report partial overlaps; it does not prevent intentional visual layering.

## Scope

Canvas interactions are local only. They do not write to persistent storage, upload JSON, create a server revision, call an adapter, invoke native TextDraw functions, request approval, or modify a running server. Export the JSON and validate its native conversion in the target adapter before deployment.

The renderer remains approximate and uses browser font metrics, not the SA-MP/open.mp client renderer.
