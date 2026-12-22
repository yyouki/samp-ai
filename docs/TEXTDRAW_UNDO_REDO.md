# TextDraw Undo and Redo

> **Language:** [English](TEXTDRAW_UNDO_REDO.md) | [Bahasa Indonesia](id/TEXTDRAW_UNDO_REDO.md) · [Documentation index](INDEX.md)

## Controls

The TextDraw editor maintains a bounded local history with up to 100 snapshots by default.

- Select **Undo** or press **Ctrl+Z** (macOS: **Cmd+Z**) to restore the previous saved layout.
- Select **Redo**, press **Ctrl+Y**, or use **Ctrl+Shift+Z** (macOS: **Cmd+Shift+Z**) to restore the next snapshot.
- Shortcuts work only while the TextDraw editor panel is open and focus is outside text, number, and select form controls.

## Recorded changes

A snapshot is recorded after a valid property edit is saved, a text/panel element is added or removed, a canvas drag/resize gesture completes, or a keyboard nudge changes an element. Snapshots include both layout content and the selected element.

Invalid intermediate form values, live pointer movement before release, export, element selection alone, and viewport preset changes do not create history entries. Importing a new layout starts fresh history. Identical consecutive snapshots are skipped; recording after undo clears the redo branch. The helper defaults to 100 snapshots and supports a configured maximum between 2 and 500.

## Boundaries

History exists only in browser memory. Reloading the page or importing another layout clears the previous history. It does not use localStorage, upload data, create revisions, invoke adapters, or modify a live server. JSON export remains the way to keep a local copy outside the current page session.
