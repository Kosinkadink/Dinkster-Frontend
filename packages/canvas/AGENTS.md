# Canvas invariants (`@dinkster/canvas`)

- **4.2 ms frame-work budget:** Measure application frame work in `CanvasRenderer.loop` (`onFrame` / `getFrameWork`), distinct from display refresh cadence.
- **ID-keyed retained structures:** Key retained scene/paint state by node and link IDs, never object identity (hold previous object references only to detect changes and rebuild).
- **Tile reuse during zoom and drag:** Interactive zoom (`interactiveZoom: true` / `animateViewport`) reuses existing tile bitmaps until scale settles. Dragging repaints only moving items and attached wires on the dynamic surface (`scheduleDragMove` / `scheduleBeforePaint`), holding gesture geometry until the accepted scene arrives without command-specific predictions.
- **Bounded text layout:** `wrapText` bounds measurement to visible rows + 1 overflow line and caches wraps until width or font metrics change.
- **On-demand occupied-socket `replacementInputTypes`:** Query replacement types only when a dragged wire reaches a node (plus on-screen ask-ahead ordered nearest-pointer-first, one query at a time, capped at `ASK_AHEAD_LIMIT = 24`), never precomputing across all sockets per scene.
