# App View

App View is experimental and off by default. To opt in, open Settings and
enable **Enable App View (experimental)** under **Features App View**
(`features.appView.enabled`). This persisted boolean setting applies
immediately across the shell.

While disabled, the App selector, toggle command, shortcut, widget and preview
promotion menus, and the App inputs lens are hidden. Persisted `app` tabs open
in Graph View. Disabling also returns open App View tabs to Graph View;
it does not change `dinkster.exposed`, `dinkster.exposedPreviews`, or
`dinkster.appLayout`. Re-enabling restores access to the authored content;
select App View again to use it.

App View is the `app` editor kind. It presents selected workflow inputs,
previews, instructions, and groups without the node canvas while retaining the
same document, command store, schema registry, execution store, undo history,
and collaboration session as Graph View. Authors can place multiple queue
buttons that each run a selected part of the workflow.

Use the top-bar **App** selector or **Alt+V** (`view.toggleAppView`) to switch
the active tab. The selected editor kind persists with the tab. App View shows
the workflow title and description, an **Arrange** toggle, and the same queue
action used by the workflow toolbar.

Switching views while a workflow's shared workspace is opening preserves its
local input edits, exposed controls, undo history, and selected view. Both
views continue the same document session rather than opening a competing one.

## Modes

**Use mode** is the default presentation. It shows only authored content,
controls, previews, and queue actions. Input edits dispatch the same
`node.setValue` commands as Graph View.

**Arrange mode** adds placement, labeling, grouping, reorder, and removal
controls. Arrange state belongs to the tab UI, survives an editor-kind switch,
and is not document data or persisted across reloads. Frozen tabs cannot enter
Arrange mode.

Parameter and preview label renames wait for final command acceptance before
closing. Pending fields stay read only and ignore repeated Enter. A refusal
keeps the exact draft with an inline notice for retry. Escape or blur dismisses
the field without cancelling a submitted command. Leaving Arrange mode,
switching tabs or replacing the document session discards transient rename UI;
old completion cannot close a newer rename. Empty labels still clear overrides.

Authored text, group titles and queue labels also await final edit outcomes.
Pending fields stay read only, with formatting/style and queue target choices
disabled for the affected placement. Refusal preserves exact drafts with an
inline notice; submit again to retry. Accepted titles and queue labels are
trimmed. Changing mode, tab or document session invalidates old completion
notices without cancelling submitted commands. Text markup remains in the draft
after refusal, so retry with Ctrl+Enter rather than applying formatting again.

Inline text and primitive-list fields also wait for final acceptance. Enter
submits a single line; Ctrl+Enter or Cmd+Enter submits a multiline or list
draft. Change and blur submit new edits, but retrying an unchanged refused draft
requires the submit shortcut. Pending fields are read only and ignore duplicate
submissions. Refusal preserves the exact text for retry,
including list formatting; only accepted list values become stored arrays.
Unaccepted text/list/number drafts defer the desktop/mobile presentation switch so
resizing does not discard them.
Escape restores the stored value and clears the local notice without cancelling
an already submitted command. Old completion cannot alter a reverted or
unmounted field.

Inline numbers use final command acceptance for typed and stepped values.
While pending, the field is read only and steppers are disabled. Refusal retains
the exact typed text or proposed step; Enter retries it and Escape restores the
stored number and clears its notice. Blur does not retry an unchanged refused
number. Integer stepping stays exact beyond JavaScript's safe-integer range.

Boolean toggles are disabled while their command is pending and display only
the stored value. Combo menus remain open during pending selection and refusal;
the stored selection changes only after acceptance. Duplicate selections are
ignored while pending. Escape, Tab or an outside click dismisses the menu
without cancelling a submitted command, and an old completion cannot close a
newer menu or show a stale refusal.

The Arrange group selector also waits for final command acceptance. Its menu
stays open while creating an automatic placement or moving an existing one;
refusal leaves the stored parent unchanged and shows the layout notice above
the Arrange controls. Retry the active option with Enter. Dismissing the menu
invalidates its completion notices without cancelling the submitted command.

Text-style selection also keeps its menu open until acceptance. Pending choices
are not repeated; refusal preserves the stored role and shows a notice above
the text controls. Retry an option without reopening the menu. Escape, Tab or
an outside click dismisses it without cancelling the command or allowing its
late refusal to appear in a newer menu. Other text edits disable style changes
while pending, but a pending style choice still permits keyboard dismissal.

Grid move/resize gestures and mobile reorder gestures/buttons wait for final
command acceptance. While a gesture command is pending, further gestures are
ignored and mobile reorder buttons are disabled. Stored positions and order
remain unchanged on refusal, with a notice above the Arrange controls; repeat
the gesture to retry. Keyboard focus is restored only after acceptance in the
same tab, document session and Arrange breakpoint. Changing that scope clears
the notice without cancelling a submitted command.

App View uses the shared Product button, text, number, checkbox and select
controls in both modes. Group and text-style selectors support the same
combobox keyboard navigation and focus restoration as shell settings.

The Arrange toggle exposes its current state with `aria-pressed`.
The Desktop and Mobile layout preview buttons are another pressed-button group;
that selection changes only the authoring preview. Use mode always follows the
editor container width.

## Exposure model

Controls are promoted from a widget context menu or the Graph View Exposure
lens. Their ordered registry is stored in:

```text
doc.ext['dinkster.exposed']
```

Each entry is identified by `{ graphId, nodeId, inputId }` and may have a
`label`. `inputId` is the elaborated input id. Forwarded-family rows record the
owning node identity, while synthetic rows that have no document value cannot
be exposed.

Node previews are promoted from the preview context menu or App inputs lens.
Their ordered registry is stored in:

```text
doc.ext['dinkster.exposedPreviews']
```

Each preview entry is identified by `{ graphId, nodeId }` and may have a
`label`. A schema-declared preview-capable node offers **Promote to App View**
from its compact preview row before execution; the action does not require
preview content to exist. Preview exposure is per node rather than per output.

Both registries are tolerant reads. Malformed entries and duplicate identities
are skipped without invalidating the workflow. The next valid write rewrites
the affected registry in canonical form. Stale entries remain removable in
Arrange mode.

Exposure writes use serializable commands:

| Command             | Purpose                                           |
| ------------------- | ------------------------------------------------- |
| `params.expose`     | Add a control identity and optional label.        |
| `params.unexpose`   | Remove a control identity, including a stale one. |
| `params.setLabel`   | Set or clear a control label.                     |
| `params.move`       | Reorder the exposed control registry.             |
| `previews.expose`   | Add a preview identity and optional label.        |
| `previews.unexpose` | Remove a preview identity, including a stale one. |
| `previews.setLabel` | Set or clear a preview label.                     |
| `previews.move`     | Reorder the exposed preview registry.             |

## Layout model

Authored layout is optional document data stored at:

```text
doc.ext['dinkster.appLayout']
```

The supported shape is version 1:

```json
{
  "version": 1,
  "desktop": {
    "items": [
      {
        "id": "intro",
        "kind": "text",
        "role": "heading",
        "text": "**Portrait** controls",
        "x": 0,
        "y": 0,
        "w": 12,
        "h": 2
      },
      {
        "id": "settings",
        "kind": "group",
        "title": "Settings",
        "children": ["steps"],
        "x": 0,
        "y": 2,
        "w": 6,
        "h": 3
      },
      {
        "id": "steps",
        "kind": "control",
        "ref": { "graphId": "root", "nodeId": "sampler", "inputId": "steps" }
      },
      {
        "id": "result",
        "kind": "preview",
        "ref": { "graphId": "root", "nodeId": "preview" }
      },
      {
        "id": "generate-base",
        "kind": "queue",
        "label": "Generate base",
        "targets": [{ "graphId": "base", "nodeId": "save" }]
      }
    ]
  },
  "mobile": {
    "customized": true,
    "items": [],
    "order": ["result", "intro", "settings"]
  }
}
```

Every item has a stable string id. Version 1 supports:

- `control`: a reference into `dinkster.exposed`.
- `preview`: a reference into `dinkster.exposedPreviews`.
- `queue`: a labeled partial-run action with one or more definition-based
  `{ graphId, nodeId }` targets.
- `text`: restricted Markdown with a `heading`, `body`, or `caption` role.
- `group`: a titled card with an ordered list of child item ids.

Groups do not nest. A group child is rendered only inside its group and cannot
have grid coordinates. Items that are not referenced by a group remain at the
top level.

Queue targets use graph-definition identity, matching App View controls and
previews. At activation, each target expands to every reachable occurrence of
that definition node and the result is submitted through the existing
occurrence-qualified partial execution scope. This means one button can run the
same stage in two instances of a shared subgraph definition. Stale targets stay
visible and removable in Arrange mode; available targets on the same button
remain runnable. A button with no available target is disabled.

Arrange mode adds queue buttons from the content palette. Each placement has an
editable label and a checkbox target picker. Use mode shows Ready, Submitting,
Queued, Running, Completed, Failed, or No available targets beside the action.
When a document has no valid queue placement, App View retains the fixed full
workflow Queue button. The fixed action is omitted as soon as the document has
an authored queue placement.

### Desktop flow and grid

Top-level items without grid coordinates render in flow order below the grid.
An item enters the grid only when all of `x`, `y`, `w`, and `h` are valid safe
integers. The grid has 12 columns, 64 px rows, and 12 px gaps:

- `x` is 0 through 11.
- `y` is non-negative.
- `w` is 1 through 12 and `x + w` cannot exceed 12.
- `h` is at least 1.

Placement collision resolution keeps the edited item fixed, pushes colliding
items down, and compacts unaffected items upward. Resolution is deterministic
and overlap-free. A null grid returns an item to flow. Moving an item into a
group also clears its grid placement.

Grid DOM order is row-major by `y` and then `x`, not storage order. Flow items
follow in authored order. Group children follow their child-id order. This
makes reading, focus, and visual order agree.

### Mobile ordering

Use mode switches to a single full-width column below 640 px of App View
editor-container width. The rule is container-based, so a narrow split,
workflow pop-out, and narrow browser use the same presentation.

Before customization, mobile order is derived on every read: desktop grid
items in row-major order, followed by desktop flow items. The first mobile move
stores `customized: true` and an id-only `order`. Content stays in
`desktop.items`; mobile does not duplicate text, titles, refs, labels, or grid
coordinates. Resetting resumes automatic desktop-derived order. The `items: []`
field remains in version 1 writes for compatibility.

Unknown and duplicate mobile ids are skipped. Current top-level ids missing
from a customized order are appended in automatic order. A missing or malformed
mobile container falls back to automatic order without invalidating desktop
layout.

### Text and stale placements

Text supports only `**bold**`, `*italic*`, and HTTP or HTTPS links. Rendering
builds text and anchor nodes directly; raw HTML is not accepted. Unsupported
markup remains literal, and non-HTTP links remain plain text.

Promoted controls and previews without explicit layout items append after the
authored layout in registry order. A layout reference that no longer resolves
is skipped in Use mode and shown as an inert status row with its reason and a
remove action in Arrange mode. Malformed items, duplicate item ids, partial or
invalid coordinates, unknown fields, and unsupported item kinds are skipped or
degraded to flow without making the workflow invalid.

Subgraph localization updates control and preview references. Definition
cleanup removes placements owned by deleted definitions and prunes their mobile
ids.

## Layout commands

Every authoring gesture is one serializable command and one undo step:

| Command                    | Purpose                                                      |
| -------------------------- | ------------------------------------------------------------ |
| `app.layout.add`           | Add a text, group, control, or preview placement.            |
| `app.layout.remove`        | Remove a placement and its group/mobile references.          |
| `app.layout.move`          | Reorder or move a placement into or out of a group.          |
| `app.layout.setGrid`       | Set or clear a top-level grid rectangle.                     |
| `app.layout.setText`       | Change text content or its semantic role.                    |
| `app.layout.setGroupTitle` | Rename a group.                                              |
| `app.layout.setQueue`      | Relabel a queue placement or replace its definition targets. |
| `app.layout.moveMobile`    | Customize or change mobile order.                            |
| `app.layout.resetMobile`   | Resume automatic mobile order.                               |

Layout commands patch individual placements so independent collaboration edits
can rebase without replacing the complete layout. Exposure and layout data
persist through save, reload, pop-out, and shared sessions.

## Interaction and accessibility

Every Arrange affordance is reachable without a pointer. Flow rows, groups,
text placements, stale placements, previews, and mobile placements expose
named buttons and form controls. Lists and list items describe placement
relationships without changing the visual chrome.

Grid placements support pointer drag and resize plus keyboard operation:

- Arrow keys move a placement one cell.
- Shift+Arrow keys resize the placement.
- Dedicated move and edge/corner handles expose the applicable shortcuts.
- Repeated keydowns form one gesture and commit once on keyup.
- Escape cancels an uncommitted move or resize and restores the prior grid.

Mobile placements support pointer drag, named move buttons, and focused
ArrowUp/ArrowDown gestures. Repeated keys commit once on keyup, and Escape
cancels the gesture. Focus remains on the operated placement after a commit or
cancel.

Grid and mobile keyboard gestures announce their pending placement through
polite live regions. Preview surfaces are labelled regions with polite live
updates, rate-limit streaming-frame announcements to one every two seconds,
and announce each settled preview source immediately. Preview media has a
content label. Stale placement list items include the reason in their
accessible name, and stale rows expose status text.
Responsive presentation changes wait for a focused placement draft to commit
or blur, preventing focus loss and discarded input.

## Controls and previews

Controls resolve against the live document and schema registry. INT, FLOAT,
STRING, BOOLEAN, COLOR, and static or remote COMBO inputs use product controls
and validate through the widget registry before dispatching `node.setValue`.
Connection-driven inputs, selector-derived values, and kinds without an inline
App View editor are read-only with an explanation. Missing graph, node, schema,
or input identities render as stale rows.

Registered `WidgetView` implementations may add their literal `drawCompact`
presentation. App View retains its inline form as the editing surface and does
not host `WidgetView.editorUi`.

Preview rows use the same source precedence and cache as in-node previews:
live sampling frame, executed image output, marked rendition, producer peek,
selected asset, then recorded string. Image and video previews render a
caption bar below the media - never overlaid on it - with the pixel
dimensions when known and the multi-output pager count. Execution-store
changes update visible
previews in place. A promoted preview with no content says that its preview
will appear after execution. Missing nodes or unavailable preview capabilities
render as stale rows in Arrange mode.

## Coverage map

- `core/test/exposed-params.test.ts` and
  `core/test/exposed-previews.test.ts`: tolerant reads, canonical command
  writes, identity, labels, ordering, stale removal, and undo patches.
- `core/test/app-layout.test.ts`: versioned tolerant reads, grid validation,
  collision resolution, flow/groups/text, automatic and customized mobile
  order, command inverses, localization, and definition cleanup.
- `app/test/app-view-rows.test.ts`, `app/test/app-view-text.test.ts`, and
  `app/test/AppWidgetPreview.dom.test.tsx`: live row resolution, restricted
  Markdown, preview resolution, stale states, remote options, and compact
  widget drawing.
- `app/test/editors.test.ts`: editor switching and transient Arrange state.
- `app/test/collab.test.ts`: two shared App State clients receive a complete
  App View layout and preserve concurrent text and group-title edits through an
  exact-base stale rebase.
- `e2e/tests/app-view.spec.ts` and `e2e/tests/app-view-previews.spec.ts`:
  exposure, input editing, preview updates, Use/Arrange behavior, labels,
  reordering, and stale recovery.
- `e2e/tests/app-view-layout.spec.ts`: text, groups, grid pointer and keyboard
  gestures, collision handling, responsive mobile presentation, mobile
  reordering, pop-out, reload, and stale layout recovery.
- `e2e/tests/app-view-accessibility.spec.ts`: DOM/reading order, names, pressed
  states, live regions, keyboard reachability, focus retention, and Escape
  cancellation across desktop and mobile presentations.
- `e2e/tests/app-view-journey.spec.ts`: complete exposure, authoring, grid and
  mobile layout, Use mode, narrow browser sizing, full-document reload persistence, and
  screenshot evidence.
