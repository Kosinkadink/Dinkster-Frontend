# Node body

A node schema describes its node as one ordered tree of rows,
`NodeSchema.body` (`packages/core/src/schema/model.ts`). The Dinkster schema
wire is version 2 and carries the node body only: `parseDinksterSchema`
(`packages/core/src/schema/dinkster-wire.ts`) refuses another version and a
non-empty legacy `interface` list.

## Rows

- **Input**: a pin, a field, or both. A `pinFirst` field is shown as a pin
  until the user converts it, a `pin: false` field has no pin, and a hidden
  input is stored and sent to the run but never drawn.
- **Output**: an output pin.
- **State**: a stored value with no pin and no field. State that is part of
  the run is sent with the node's inputs; other state stays with the workflow
  only.
- **Section**: a titled box that holds rows and can start folded (wire
  `collapsed`). Layout only; it adds nothing to row ids.
- **Row**: two to four fields, notes or buttons on one line. The line takes
  the field inset once and leaves 4 px between cell faces. Fields, notes
  and worded buttons share the width equally; a declared-icon button beside
  a field is a field-high square. Member grips and remove crosses keep
  their space outside those equal shares.
- **Note**: one quiet text row with no field fill, pin or opener, kept even
  when empty. Line breaks read as spaces and long text ends in an ellipsis;
  pointing at the note gives the original text in its readout.
- **Button**: a full-width raised row (the face an editor's opener row has,
  a lit top edge and a dark line under it), its label centered and an
  optional icon from the engine's list, on its own line or as a cell of a
  Row. A Row of only buttons splits evenly; beside a field, a button with an
  icon is a small square. A button too narrow for its label shows the icon
  alone and its label as a tooltip. Pointed at, the face lightens; held
  down, it sinks; turned off, it fades. Clicking it runs its steps; see
  [Buttons](#buttons).
- **Editor**: a custom or compositor widget with no value of its own; it
  must name at least one row it writes or reads. The canvas draws it as a
  widget line with no label and no pin, and opening it opens its widget's
  editor, titled by the node.

A custom or compositor widget, on an editor row or on an input, may carry
`writes` and `reads`: its own part names mapped to row names of its scope.
Elaboration resolves each name as a formula does, to the flattened id of that
row; a name under an unchosen option, or one that names no row, is absent.
The widget's editor reads and writes the resolved rows instead of fixed row
names. An editor row whose widget writes exactly one row shows and edits that
row's value. The editor never changes a written row that has a link.
- **Group**, **Choice**, **Type choice** and **Described**: the rows below.

## Formulas the editor works out

Elaboration works out these formulas from the node's stored values and wires
each time it runs, so they follow every edit. Each has an answer for when its
formula is unknown (it names a row under an option that is not chosen) or
fails:

| Property | Unknown or failed |
| --- | --- |
| `visible` on a row or a box | The row shows |
| A label on an input, output, section, choice or type choice; a choice's tooltip | The id |
| A note's `text` | Its `unknown` text, dimmed |
| An input's `readOnly`, `disabled` and `disabledReason` | Neither flag is set, with no reason |
| A button's `enabled`, `disabledReason` and `tooltip` | Enabled, with no reason |
| A rule's `check` in the node's `validate` | The rule passes |
| The node's `titleSuffix` | No suffix |

A row whose `visible` is false is not drawn and is still stored and sent to
the run; with nothing stored it is sent what it would be sent if shown, so
showing or hiding a row never changes what a run receives. A box whose
`visible` is false hides every row in it. A row with a wire on its pin or
its field's output shows anyway, and so does a box that holds one at any
depth. A row with a problem shows the same way, and hides again once the
problem is gone: an error or a warning that elaboration or the type solver
finds on it, a failed rule that reads only that field, a stored value its
widget refuses, such as a number out of range, or nothing stored where a run
needs a value it cannot be given, such as a required image
(`compile.input.missing`). A note whose text is a lookup shows its `unknown`
text. A group's `memberLabel`, a group's `count` and a choice's `leader` are
worked out as the rows above describe.

A rule whose `check` is false is one problem, with the rule's message: an
error when the rule has no `fix`, which stops the run, and a warning when it
has one. It names the fields its check reads. With exactly one, it is that
field's problem and outlines its row; otherwise it is a problem of the
whole node. It is listed in Problems and marks the node as the user edits,
and it leaves when the check passes again. The editor does not offer or run
the fix.

The `titleSuffix` is drawn one space after the title, in the row names' dim
regular type, also after a renamed title and on a minimized node, and not
while the title is being renamed. It is at most 64 characters, a line break
reads as a space, and an extension's title suffix follows it. It never widens
the node: when the title bar is too narrow it is cut first, and dropped when
fewer than three of its characters would show.

## Elaboration and flattened ids

Elaboration (`packages/core/src/schema/elaborate.ts`) reads the body against
one node's stored values, stored dynamic state and link existence, and
produces the rows the node draws and the run receives. It never reads solved
types. Every row gets a flattened id:

| Row | Flattened id |
| --- | --- |
| member of a group of values | `<group>.<key>` |
| row of a member of a group of records | `<group>.<key>.<row>` |
| row of a choice's chosen option | `<choice>.<row>` |
| row a type choice reveals | `<typeChoice>.<row>` |
| entry of a described row | `<described>.<entry id>` |

The option or variant key is not part of the path, so rows of different
options with the same id share one stored value, and switching options keeps
the other options' values stored. The flattened id is the stored value key,
the link port and the input name the run receives. The node's dynamic state
is keyed by flattened id as well: a group's `members`, `seq` and member
labels, and the `selected` key of a choice or type choice.

A body nests at most 16 boxes, a group holds at most 512 members, and a node
has at most 1024 flattened rows; exceeding a limit stops elaboration with one
error.

## Groups

A group repeats its member rows. A group of values has one input or output
per member; a group of records repeats a list of rows per member. Member keys
come from the group's naming rule: numbered (prefix, start number and padding)
or a fixed list of names. A key is never reused after its member is removed.

How a group grows:

- `link` and `filled`: once every stored member holds a value or a wire, the
  node shows one spare member.
- `button`: the node shows an add control after the members.
- `count`: a formula over stored values gives the number of members, within
  the group's bounds. These members are not stored and there is no spare.
  A formula or lookup argument that reads the size or the members of such a
  group from outside a member (`len(g)`, `sum(g.s)`), a count reading its own
  group included, is refused at load as not built yet; a member's formulas
  may read its own rows.
- `followList` is refused with `elab.group.followList`.

A count or leader formula that names a row under an option that is not
chosen, from outside the choice or from another of its options, reads it as
unknown, and `linked()` is false for it; so does a group's size or a list
across its members under such an option. An unknown count gives the group's
`minMembers`; an unknown leader gives the choice's first option. A formula
reads a choice's key the same whether the choice is declared before or after
it, including a led choice or one with nothing stored yet. A field with
nothing stored reads what the run is sent for it, also under the chosen
option, in a stored member, or where a `Use` gives it another default: its
default, or for a required field with none, its widget's start value (the
minimum or 0, an empty text, the first option), with looked-up limits and
stored options applied. A field the run is sent nothing for reads its default,
or None without one: an optional field or a member past an optional minimum
with no default, a field declared hidden, or a choice whose options all come
from the server. A formula that runs before the node's rows are all laid out, such as
a count, reads a row it has not reached yet from its declaration.

A group that grows by link, filled field or button has its first
`minMembers` members stored whenever it is part of the node: on a new node,
and at the moments a required choice's start key is stored (below). Members
already stored keep their order and the missing ones follow with the keys Add
would give. The spare member the node shows is drawn and never compiled;
connecting or editing it stores it in the same undo step
(`dynamic.materialize`). A run refuses a group with required rows and fewer
stored members than its minimum (`elab.autogrow.underMin`); such a document
still opens and can be edited. With `optionalAfterMinimum`, member rows past
the minimum are optional.

Disconnecting, rewiring away, deleting a link or deleting its source removes
members the user no longer uses, in the same undo step (`dynamic.compact`).
Paste does the same. **Clear unused slots** in the node context menu
compacts on demand. A member is in use when it holds a value, a link, a
boundary binding, an optional choice's key, a required choice's key other
than its start key, or a nested member in use. A group that grows by hand
keeps its first unused members up to its minimum. Everything stored under a
removed member goes with it, nested `seq` too; the group's own `seq` stays so
a removed key is never handed out again.

When a count shrinks, what its later members stored stays and returns when
the count grows. Those members are not part of the node or a run, and
retention reads their stored state as it reads an option that is not chosen,
for any key the group's naming can make up to its limit.
Connected member sockets keep a hollow center (see
[Optional outputs](optional-outputs.md)).

Member labels come from the group's `memberLabel`, else the name, else the
prefix and the member's position counted from 1. Rows of a record member are
labelled with the member label first.

The members of a `reorderable` group that grows by link, filled field or
button can be moved (`dynamic.moveMember`, one undo step). A move changes
only the stored order: keys, values, labels a user typed, wires and boundary
bindings stay with their member, while the shown number and the order a run
receives follow the new position. A count group, a group that is not
`reorderable`, and a node whose schema is not loaded refuse the move
(`dynamic.notReorderable`). The canvas has no gesture for it yet.

## Choices

A choice holds a list of options, each with its own rows, and rows several
options share. An option places a shared row with a `Use`, directly or inside
one of its sections, and may override the row's label, tooltip, field,
default or whether it is required; an overriding field is checked against the
shared row's type. Shared rows hold values: a Section, Row, Note, Button or
Editor there is refused at load. Different options may each hold a section,
note, button or editor with one id, since only one option shows. Without a
leader it draws a dropdown of its options, or the on/off switch when it is
required and its two options are exactly `off` and `on`; changing it stores
the new key (`dynamic.selectOption`) as one undo step. A choice with a leader formula has
no dropdown: the formula over stored values and link state gives the key.

A required choice always has a stored key. A new node stores its start key
(its `default`, else its first option), and the editor stores it, with the
minimum members of groups the node now holds, when a command touches the
node or when an opened document meets its schemas (`dynamic.storeStartState`).
A run never makes one up: a required choice without a stored key is refused
(`prompt.missing_dynamic_choice`), and a document holding one still opens,
with incomplete retained ownership until the key is stored. An optional
choice starts on none, which shows no option's rows, and may not declare a
default.
A hidden choice shows neither its dropdown nor its chosen option's rows; its
stored key still selects those rows, and they are still stored and run.

A stored key that names an option the pack no longer has is treated as no
pick when the document opens: a required choice goes to its start key, an
optional choice and an optional type choice go to none, and a required type
choice has nothing selected, so the document opens and a run is refused until
a variant is picked. Opening stores that change in one undoable edit; the old
values stay in the document. Stored state for a removed group or choice also
stays in the document but contributes no live rows. Malformed state is still
refused when opening the file. Problems lists one warning per adjusted node
under "Upgraded on open"; selecting it moves the canvas to the node, and
undoing the edit restores the old key without dismissing the warning.

A shared choice has one stored key, and each `Use` of it may offer fewer of
its options with `only`. When retention, flattening or a replacement reads an
option that is not chosen, a stored key that place leaves out is not a
problem. The place reads as its start key: its default when it offers it,
otherwise its first offered option. Nothing is stored or changed. A stored key
that no option of the shared choice declares, or that the chosen option leaves
out, is treated as an option the pack no longer has, and is reported once for
the choice.

## Type choices

A type choice is led by the type plugged into its pin. Connecting a producer
of a concrete type stores the one variant that accepts it, in the same undo
step, when no variant is stored yet; the pin's context menu chooses or clears
a variant. While the pin has a value or a link, the chosen variant's rows and
the rows every variant has appear under it. Disconnecting hides those rows
without deleting the stored variant or values, and sends neither the variant
key nor its rows to a run. Rows with an output wire remain drawn but inactive.
A type choice without variants also reveals its rows only while the pin has
a value or a link. A connected type choice without a valid stored variant
is refused at compile (`compile.slot.missingVariant`). A `typeVariable` binds
a node-level type variable to the chosen variant's whole type, including a
list wrapper. A required type choice may declare a `default` variant: it is
used when no selection is stored, and while the pin has neither a value nor
a link. It supplies the output type, not a value for the required input.
Without a declared default, disconnecting preserves the selected type.

## Described rows

A described row lists rows from a stored description, kept under the row's
own id as JSON `{"entries": [...]}`. Each entry has an `id`, a `label` and a
`kind` naming one of the row's declared input or output kinds, and becomes
that input or output under `<described>.<id>`; input entries may also carry a
`default` and widget option fields. The description holds at most 1 MiB and
512 entries within the row's own bounds; ids are row ids, ids and labels are
unique, and labels are non-blank, at most 256 characters, without NUL. With
`fixedIds`, each entry id equals its kind id. A linked description is refused
(`elab.outputDescriptors.linkedSource`) and an invalid one reports
`elab.outputDescriptors.invalid`.

## Boxes: sections, groups and choices

A section, a group and the chosen option of a choice are drawn as boxes
(`packages/canvas/src/layout.ts`, painted by `renderer.ts`). Each item of the
elaborated interface carries `boxes`, the keys of the boxes around it,
outermost first: a section's flattened id, `group:<path>`,
`member:<path>.<key>` and `option:<path>`. A box is layout only: ids, stored
values and pin positions are the same with or without it.

- The outline sits past the pins: its inner side lines up with a field
  outside any box, and a field in one box sits 3 px inside it, so it is
  3 px narrower on each side. Each box inside a box steps in 7 px more. A pin row inside a box keeps its pin on
  the node's edge; only its name moves in. The node's least width grows with
  the nesting.
- A section or group box opens from its own header row: an arrow, the name,
  and for a group its member count. Closed, the box is one row at the same
  place, so opening or closing it moves neither its name nor any row above
  it. The closed row shows how many rows stand directly inside it (an inner
  box counts one; for a group, how many members) and a dot when a value
  inside is not its default. The whole row opens or closes the box and
  highlights under the pointer; the right-click menu does the same.
- A box declared with `openName: false` shows no header while open, only a
  small tab on its top edge; closed, it is an ordinary closed row.
- Closing a box hides its rows and unconnected pins. Connected pins gather
  at the closed row, inputs on the left edge and outputs on the right. The
  open or closed state is view state (`view.setSectionCollapsed`, keyed by
  the box key) over the schema's start state; groups start open.
- A wire dropped on a closed row takes the first port inside that fits, in
  declared order, a free input before a wired one, and the box stays
  closed. While the wire is held there, the row names that field in place
  of its count. If nothing inside fits, the drop is an ordinary drop on the
  node.
- A member of a group of records that draws more than one row gets its own
  box, headed by its grip when the group can be reordered, its label and a
  remove cross. In a group that grows by hand, a member that is one row has
  no box: the row ends in the remove cross and its field stops short of it.
  In a group that can be reordered, a stored member that is one row starts
  with its grip, and its field or name, and the spare member's, start after
  the grip's room. Dragging a grip moves the member (`dynamic.moveMember`). The cross
  does not remove the member by itself; unused members go with **Remove
  unused dynamic inputs**. A group that grows by hand ends in a raised
  Add row. Like a declared button, it changes face on hover and loses its
  lit edge and shadow while pressed. A group that grows by
  plugging in shows its spare member last with a hollow pin and a dimmed
  name.
- A choice's dropdown reaches its box's outline and has its own outline; the
  chosen option's rows sit in a box joined to its underside. An option with
  no rows draws no box, and neither does a choice led by a formula.
- Outputs pair only with rows inside the same boxes. A node's own outputs
  left without a row get rows of their own after every row, but before the
  boxes that end the node and hold only outputs. A top-level section with
  id `advanced` stays below every other row.

## Buttons

A press runs the button's steps in order (`packages/core/src/actions/runner.ts`,
wired up in `packages/app/src/button-presses.ts`). Later steps read the values
earlier steps staged. Every workflow change of one press is committed together
as one undo step, after its last step; a step that fails, a list or form that
is closed, or Cancel stores nothing. Copy, Download, Queue, Interrupt, Open
link and a called file run after the commit; their failure is reported and
does not take the commit back. Redo replays the committed values and calls
nothing again. In Desktop a file opens its Save As dialog; closing it without
saving is reported at the button and keeps the changes. In a browser a file
is an ordinary download.

Steps that are not a button's, such as a rule's fix, run through `runSteps`
in the same file. It takes parts, each a node, a scope and its steps, and runs
them in order on one scratch copy, so a later part sees what an earlier one
set; every change is stored as one undo step, or nothing. Its options make a
run fail and store nothing when two parts set one field to different values,
when the caller's `unchanged` check fails at the start or before storing, or,
with `strict`, when the user changed a field it sets meanwhile. `insideOnly`
refuses, before anything runs, steps that ask the user or act outside the
workflow, and `noWait` also refuses pack functions and lookups. `lead` stores
commands, such as the user's own edit that led to a fix, first in the same
undo step.

- **Off.** A button is drawn dimmed and does not run when the pack turns it
  off, when a field it needs arrives on a wire, when every field it sets has a
  wire, when a step opens an editor that does not exist yet, and in a run's
  read-only view. Pointing at it shows why, in the same box its results use.
- **Working.** While it waits on a pack function or a lookup it shows a
  spinner, the words the function reports with three dots, and Cancel at its
  right end. A working button is not pressed a second time.
- **Result.** A press that skipped something, left a note or failed leaves a
  box under the button's line until the next click, with a circled i or, for a
  failure, a warning triangle. It takes space inside the node and moves later
  rows and pins down; a menu button's box stays under the node. The same line
  goes in the activity log. A press where every step did its work leaves no box.
- **Waits.** A field the user edits while the press waits keeps the user's
  value and is reported; a target that gained a wire is skipped and reported.
  A needed member, group or option that is gone fails the whole press, even
  when removing it also deleted a saved value. A press whose node or
  document is gone writes nowhere.
- **Pick** opens the ordinary choice list at the button. A lookup's stale
  list can be picked from, with Try again; a failed or empty one offers
  nothing. **Ask** opens a form beside the node with the ordinary field
  controls, Cancel and Apply. **Open picker**, **Open editor** and **Paste
  image** open the field's own editor and hand its value to the press.
- **Menu buttons** (`NodeSchema.menu`) come first in the node's context menu
  and run the same way; an off one is dimmed with its reason beside it.
- **Open link** shows an address built from fields before it opens the tab.
- **Subgraphs.** A button writes a field where a hand edit writes it.
  Promoted fields belong to that use; other fields belong to the shared
  subgraph and change in every use. With two uses, the result says
  `Also changed in the other use of "<subgraph name>".` With more, it says
  `Also changed in the other N uses of "<subgraph name>".`, counting only the
  other uses; with one use or no shared value left changed, it says nothing.
  AddNode adds its node and wires to the shared definition, so every use
  gets the same insertion. It skips a field whose effective driver in the
  pressing use is not a definition wire. It never makes an instance unique.
  With two uses, its result says `Also added in the other use of "<subgraph name>".`
  With more, it says `Also added in the other N uses of "<subgraph name>".`,
  counting only the other uses; with one use, it says nothing.
  When a press does both, the AddNode sentence comes first.
  A subgraph node does not show its inner buttons yet: a shown
  button needs a place among the node's rows, which the boundary's ordered
  body will give it (comfy-vibe-station#1229 comment 7094212597).

Calls go to the backend's `/api/node-functions/call` route, counted against
the press budget; lookups go through the backend's lookup client
(`DinksterConnection.lookups`), so a press and the fields share its answers.

## Run submission

Compile (`packages/core/src/compile/compile.ts`) sends each node's inputs
under their flattened ids. Members the node does not store, a choice's
dropdown and rows of options that are not chosen are not sent. The graph wire
carries, per node:

- `slotVariants`: the key of every choice and type choice that takes part in
  the run, by flattened id.
- `outputMembers`: the stored member keys of each grown group, in order.
- `outputIds`: the node's wireable outputs in elaborated order.

## Subgraph boundaries

A boundary forwards one inner input or output by its flattened id, such as
`loras.lora0.strength`. The member must be stored on the inner node
(`boundary.memberMissing`), except in a group grown to a count; a row under a
choice or type choice must belong to the chosen option or variant
(`boundary.branchInactive`). A `construct` binding shows a whole group,
choice, type choice or described row instead: each subgraph node owns its
members, pick and values under the item's id, after the definition's own
members. A `port` binding that names a construct is refused
(`boundary.familyBind`). See [Boundary editor](boundary-editor.md).
