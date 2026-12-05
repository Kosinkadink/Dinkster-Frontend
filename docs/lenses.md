# Canvas lenses

A lens is a named canvas presentation and interaction preset. The active lens
is consulted while rendering the canvas and choosing tooltip detail. Lens
selection is per-tab view state: it is never written to the workflow document
and does not change execution semantics.

## Registry and integration seams

`packages/app/src/lenses.ts` defines `LensDefinition` and `LensRegistry`. A
definition registered with `register()` has an `id`, user-visible `label`,
menu `icon`, and optional `shortcut`. It may also declare these consumed
capabilities:

- `nodeBodyContent(node, context)`: returns output rows that the node's body
  shows in place of its fields, or `null` to leave it unchanged.
- `nodeResult(node, context)`: returns the mark a node's header shows for how
  it took part in the run.
- `widgetRowAffordance` and `previewSurfaceAffordance`: put a tick box on
  each field and preview that can be shown in App view.

The registry rejects duplicate ids and resolves an unknown or absent choice to
the registered default, `standard`. `AppState.lenses` is the single per-tab
active-lens signal. `CanvasHost` resolves that id through the registry and
hands its capabilities to the renderer. The renderer only receives
declarative capabilities or bounded content functions and never receives or
branches on a lens id.

## Shipped lenses

- **Standard** (`standard`): the normal graph editing presentation.
- **Results** (`data`): shows what the bound execution did. A node that took
  part in the run gets one mark at the right end of its header: a tick for
  ran, a ring for reused from cache, a dash for skipped and a cross for
  failed, with the run count beside it ("x24") when it ran more than once. A
  failure in any occurrence marks the node failed; a mix of other states marks
  it ran. The title gets its room first: the mark's words ("cached",
  "skipped: no input") follow the title only when they fit after it, and the
  mark's tooltip always has them. The body shows the node's pin names in
  place of its fields, and an output's result on its pin's line when there is
  something to read: a number, a text, or a list's count. Disagreeing
  occurrences read `varies`. A value from an earlier run carries a clock;
  frozen-run values are exact. A node that did not run, or whose occurrences
  are unknown, shows no mark and no results, and subgraph instance nodes show
  results only when the run records their own region outputs. Layout, hit
  testing, and editing semantics are unchanged.
- **App inputs** (`exposure`): a tick box at the right end of every field and
  on every preview that App view can show. A chosen one has a filled accent
  tick and an accent bar at the row's left edge (an accent outline on a
  preview); one not chosen has an empty box. A field that cannot be shown has
  no box. The whole row is the target, since fields are not edited in this
  lens, and the lens button counts what is chosen.

## UI and shortcut

The canvas top-left holds one horizontal control cluster: **Views** followed
by **Lenses**. Views names the active editor projection and offers Graph and
App view through the tab's ordinary editor-kind state. Lenses names the active
graph presentation and its menu lists every registered lens, an icon and a
name each, under a Lenses heading; editor modes do not appear in that menu. A subgraph breadcrumb moves
the cluster below itself. Press Escape or pointer down outside either menu to
dismiss it; the outside gesture is consumed instead of reaching the canvas.
Both controls opt into the shell's delegated tooltip system. The stable shell
stage owns the cluster, so it remains available and names App while the App
projection replaces CanvasHost.

The Views menu also holds a **Named nets** section with three set-all
actions (`net-display-all-noodle`, `net-display-all-tags`,
`net-display-all-guide`) that put every net in the current definition into
one display mode: full noodles, endpoint tags only, or tags plus a solid
Set-to-Get guide curve. Each net also has its own mutually exclusive mode in
its context menu (`core.net.display` submenu, backed by `view.setNetDisplay`;
set-all dispatches `view.setAllNetsDisplay`). The mode is document view state
(`collapsedNets`/`guideNets`), so it persists with the workflow and every
change is one undoable step. Guide curves ride the same drag offsets as the
endpoint tags and use screen-aware dashed strokes over a background casing so
they stay readable at any zoom and over ordinary noodles.

Press **D** while focus is outside an input field to select Results. Press
**D** again to return to Standard. There are no other lens shortcuts.

## Adding a lens

1. Add a `LensDefinition` registration in `createCoreLensRegistry()` with a
   stable lowercase id, label, and icon. The registry is an app-internal
   catalog, not a third-party contribution API.
2. Implement only an existing bounded capability. The host-owned Results rows
   and marks and the App inputs tick boxes are the current visual seams. A new
   canvas adornment shape requires its own reviewed descriptor, culling,
   ordering, and hit budget; arbitrary paint callbacks are not accepted.
3. If the lens has a shortcut, call `AppState.setLens()` or `toggleLens()` so
   the registry-backed per-tab signal remains the only activation state.
4. Add focused registry/rendering tests and browser coverage for the switcher
   or shortcut, then update this active document in the same change.
