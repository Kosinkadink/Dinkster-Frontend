# Widget compact controls and expanded editors

NUMBER descriptors with an INT socket and `display: color` show an RGB swatch
and open the color picker. The picker accepts six-digit `#rrggbb` colors and
commits the corresponding integer, retaining the INT socket and numeric saved
value. Numeric bounds still apply. App View retains its numeric input.

SAVE_TARGET opens a box under its row with a mount dropdown and a relative
filename prefix; the row shows them together as they would be stored. The
dropdown's first entry is Project default, stored as `{"prefix": ...}` with
no mount, so each project saves it to its own default output mount; the
other entries are this machine's ready writable mounts. An empty target opens
on Project default with the input's default name. Enter, Tab or a click
outside store mount and prefix as one value; Escape stores nothing. The
writer adds the descriptor's suffix and numbering; no host path is stored in
the graph. Empty, absolute, dot-segment and backslash prefixes cannot be
stored, nor can a target while the mounts load, when none is ready or
when they cannot be read. The closed row names the mount Project default
means here, the project's active output mount, in italics. A stored mount
this machine lacks is struck through on the closed row, followed by that
mount in italics, and stays stored until another entry or Use project
default is picked. Mount grants are checked again by the backend when it
writes.

Resolution Selector edits aspect ratio, megapixels and rounding multiple in
place. Its read-only Note follows those inputs with the computed pixel size,
or "Not known until a run" while an input is unknown.

CAMERA_ANGLE_VIEW opens a top-down orbit and side elevation preview with named
horizontal angle, vertical angle and zoom fields. Each field edits the row its
widget writes under that part name. Apply camera angle updates those rows as
one undoable edit; the presentation-only view string is unchanged. Blank,
fractional angle and out-of-range drafts cannot be applied. A field whose row
has a link, or that the widget does not name, is disabled and not written; the
other fields stay editable. A linked field shows the value its link carries
when that is a literal value, and otherwise shows Linked with no number, never
the stored value under the link. The preview needs all three numbers; when one
is missing, a line names it and the preview is not drawn. With no editable
field, Apply is not offered. Opening and Cancel write nothing, and outside
dismissal discards the draft.

IMAGECOMPARE opens a wipe comparison of the previews the executed node streams
under the rows its widget reads as `image_a` and `image_b`. The divider supports pointer and keyboard controls;
each side has an independent frame selector. A single connected side fills
the preview without a divider. Unequal image sizes fit without distortion.
The divider and frame choices are local display state, not graph values.
Successful untimed image batches remain browsable within the session's
existing preview-byte budget; timed animations release their frame rings at
completion. After eviction or reload, run the comparison again.

BOUNDING_BOX rows summarize X, Y, width and height in pixels. Opening the crop
region shows four named fields; Apply crop stores the complete region as one
undoable edit. Coordinates must be nonnegative whole pixels and dimensions
must be positive whole pixels. Cancel or outside dismissal discards the draft.
After running the image source of the row its widget reads as `image`, the
editor shows its first frame
with the selected crop outlined and the excluded area shaded. The outline
matches the backend's edge clamping. An unavailable or stale source leaves
the numeric controls usable without showing an unrelated image.

Crop and comparison previews accept encoded images up to 64 MiB and decoded
dimensions from 1 through 4096 pixels per side. Larger decoded images are
released without drawing or resizing the canvas. This preview limit does not
change the stored crop region or the backend's output dimensions.

Compact STRING and MARKDOWN views display non-string imported values using
the shared value formatter (for example, null displays as `null`). Rendering
does not replace them with schema defaults, mark them as empty placeholders,
or make them valid text values. Multiline strings keep their original lines.

ComfyUI subgraph `$$canvas-image-preview` promotions are presentation-only,
non-serialized widgets. Import retains their original proxy metadata but does
not create executable boundary inputs or consume positional widget values for
them. Real promoted widgets and after-generate controllers keep their order.

## Command acceptance

Shared value commits and scalar text splices keep the editor open until the
document command is accepted. Pending content is inert and duplicate commits
are ignored. A refusal keeps the exact draft and shows an inline error for
retry. Escape, outside dismissal and modal close dismiss only the editor;
they do not cancel a submitted command. A completed command cannot close a
replacement editor. Combo menu and branch-label edits and video edit batches
use the same acceptance path. Explicit refresh selection closes a multi-combo
only after acceptance. Single refresh does not request closure, but a document
change can still dismiss its stale canvas anchor.

Refresh-controller completion forwards the document command outcome, including
delayed acceptance or refusal. A transport rejection returns remote options to
their prior stale state without closing the editor or replacing its draft.

Pending remote choices remain valid when an unchanged editor moves from its
local workflow session to the equivalent shared workspace session. Initial
loads and explicit refreshes still publish their options without reopening
the editor; retired editors and superseded or unauthorized responses do not.

Output-descriptor Apply shows command refusals and transport errors above the
draft, separately from descriptor validation and metadata-probe errors. The
draft remains available for retry and closes only after command acceptance.

Native asset pickers stage validated references directly, without recording a
file list or waiting for cleanup checks. Apply commits the staged selection as
a document command; Cancel leaves the stored value unchanged. A changed
project, document, revision, backend or closed session prevents a stale
selection from being applied until the picker is reopened.

Missing model selections say "Not on disk" and explain that download is offered
when the workflow runs. The picker does not start downloads or show a disabled
download control. Download approval belongs to the pre-run approval dialog;
local matching, selection, Cancel and Undo retain their usual behavior.

The audio-recording editor uploads a saved recording and stages the returned
reference for playback. Use asset changes the document; Cancel does not. A
failed upload keeps the previous draft and the local clip for retry.

Selected-image and recorded-audio preview byte reads are cancelled when their
preview is replaced, removed or closed. Late results are ignored if a
transport completes after cancellation.
Closing Painter or Load3d also cancels pending saved-source byte reads,
including verified digests and granted local bindings. Load3d uses the same
signal for its primary model and named sidecars; stale results remain refused.
Model selection posters do not enter the renderer after a delayed viewer import
if the selection was replaced or closed. Already admitted shared poster work
continues independently; closing one selection does not cancel other borrowers.

## Descriptor fields

The AUDIO_RECORD input on Record Audio opens the recording editor. Recording
and applying a clip stores its audio asset on the node for the next run.
The LOAD_3D widget opens the 3D viewport on Load 3D, Load 3D Advanced, and the
advanced mesh, gaussian-splat and point-cloud preview/save nodes. It reads the
model, camera and model information, width and height from the rows its widget
names under `model_3d`, `model_file`, `camera_info`, `model_3d_info`, `width`
and `height`. Preview Point
Cloud and Save Point Cloud use point rendering rather than mesh surfaces.
Stored model inputs retain their concrete typed-literal envelopes when the
input accepts several file formats; the viewport reads the enclosed model.
Applying the viewport retains the node's camera and model state. A viewport
on an editor row writes that state to the row it writes as `state`; a viewport
widget on its own input also captures its image, mask and normal assets.

The WEBCAM row opens a camera capture dialog. Capture frame requests browser
camera permission, takes one PNG resized to the rows its widget reads as
`width` and `height`, stages
it on the node's native backend, and releases the camera tracks. A zero width
uses the camera's native dimensions for both axes. Use frame
commits the asset reference as an undoable input edit; Cancel or closing the
dialog leaves the stored value unchanged. Camera errors retain the browser's
named error (for example NotFoundError when no camera is available).
A captured frame is staged after its upload completes, without cleanup checks.
A failed upload leaves the prior draft unchanged. Closing the dialog revokes
its local preview URL.
With the row the widget reads as `capture_on_queue` enabled, queue captures and
saves a fresh frame for each included camera before submitting; a widget that
reads no such row never captures on queue. Disabled capture reuses the saved frame.
Changing the workflow or backend during capture refuses that queue attempt
without overwriting the input. Closing the tab cancels capture.
Connected image inputs retain their source instead of opening the camera.
Occurrences sharing a saved frame must use matching capture dimensions;
promote their image inputs separately to capture different sizes.

An unknown field on a known widget descriptor produces a
`schema.widget.unknownField` warning naming the node, input and field in the
Problems panel, prefixed with the backend name. Catalog refresh replaces these
warnings and disconnecting the backend clears them. The decoder ignores that
field and keeps the node and its supported widget settings. Missing required fields and mistyped known fields still reject the
node with a schema error. Unknown non-empty widget type names remain custom
pack descriptors, preserving their JSON parameters for widget-kind lookup.

A COMBO descriptor may opt into occurrence-authored choices with
`editableOptions: true`. Its schema option list may be empty or omitted;
remote and input-family option sources cannot coexist with this flag.
Mistyped flags and conflicting sources reject the schema. Ordinary COMBO
descriptors still require an option source. The schema's optional
`additionalInputs` type declares authority for extra occurrence inputs;
it cannot depend on tuple inputs or dynamic families. Neither declaration
changes a node's type identity or the schema wire version.

## Occurrence-authored choice data

An editable COMBO occurrence stores ordered scalar choices in
`dynamic[input].options`, separately from
the selected scalar in `values[input]`. Duplicate entries and a selected value
outside the menu are preserved. Ordinary COMBO descriptors remain closed lists.

`NodeData.additionalInputs` records extra input names only for schemas declaring
`additionalInputs`. The schema supplies their types; document values never
create ports implicitly. Extra names may be sparse and have no option-count
limit, but cannot replace declared inputs or claim a dynamic construct's
namespace. The normal interface budget still applies.

ComfyUI CustomCombo imports retain positional and keyed option entries in
authored order, including duplicate values, separately from the selection.
The serialized index is stored as an explicit INT typed literal; when it is
absent, no index is synthesized. Linked extra inputs become explicit members
before endpoint mapping. Unknown authoring fields remain in the import record,
not in executable inputs, and native save/reopen preserves both records.

`dynamic.setOptions` replaces an occurrence's ordered scalar menu without
rewriting its selected value, typed index or additional-input membership.
An empty menu and duplicate entries are valid. Nested edits require persisted
ancestor members; batch materialization with the edit for one undo step.
The command stores authoring state only: schemas without `editableOptions`
continue to use their declared menus.
Promoted editable menus follow their instance through chained subgraphs and
fan-out without changing the definition. A menu inside a group member is
stored at its flattened id (`items.item1.mode`); an explicit empty list
overrides inherited choices.
An instance without a menu override inherits its definition's authored choices.
Canvas menu targets carry the menu's flattened construct path separately from
the selected value's storage key.
Promoting a menu from a persisted group member keeps both menu and selected
value edits on the instance, not the shared definition.
The editable COMBO popover exposes the selected scalar and ordered menu as
separate JSON drafts. Apply menu preserves the selected value, index and extra
input membership; Apply selected value does not change the menu. Cancel or an
outside press discards unapplied drafts. Menu entries accept strings, finite
numbers and booleans, including duplicate entries and an empty array.

## Painter

A PAINTER editor row shows Paint mask and opens an RGBA canvas over the background color its widget
reads as `bg_color`, or over the current first frame of the image it reads as
`image`. The widget type alone selects this editor; asset rows, including the
mask row it writes, keep the ordinary asset picker. A connected source must have
a completed, unchanged native execution; stale, unavailable or ambiguous
sources require another run before painting. The editor scrolls on small screens
while Cancel and Apply stay visible. Connected images set the canvas
dimensions; otherwise it uses the rows it reads as `width` and `height`. Connected IMAGE
decoding and drawing borrow the exact descriptor's admitted value reader;
connection changes refuse drawing even after rendition bytes arrived. The bitmap
closes before that read settles, without releasing its retained owner. Brush color and
size, erasing, clearing and opening an image edit only the draft layer.
The displayed base is never included in the uploaded paint layer. Transparent
pixels preserve the node's background or connected image; the layer's alpha
supplies the MASK output. Existing granted
paint files reopen on the canvas, including local files addressed by an
engine-issued binding rather than a portable digest. Saved digest-backed masks
wait for the captured document's retained-asset acknowledgment before fetching
bytes or decoding the bitmap. Closing, editing or an observed connection change
refuses late mask publication; bitmap cleanup finishes without releasing the
retained owner. Apply uploads a PNG
through the tab's native media authority and stores the returned ASSET
reference in the row it writes as `mask`, in one undoable edit.
The shared upload destination picker selects a granted mount and subfolder;
remembered destinations are scoped to the backend and project.
Cancel and close discard the draft. Missing files, failed uploads or a changed
document, project or backend never replace the stored reference.

## Authored 3D viewport

LOAD_3D edits the selected model file through an orbit viewport. Projection,
field of view, position, rotation quaternion and scale remain drafts until Apply.
Apply stays unavailable, with the status "Nothing changed yet", until the first
pointer action or key in the viewport or the first use of a control after the
editor opened, so opening and applying does not store new captures and an undo
step for nothing.
Quaternion components are normalized to a unit rotation. Apply uploads
scene, mask and normal PNG captures at the node's width and height and writes
their granted file references with camera and model-transform metadata in one
undoable widget value. The mask carries alpha: its consuming MASK is 1-alpha,
not grayscale RGB. Optional viewport recording uses the authored width and height,
keeps that resolution during dock resizing, and uses the media upload route.
Stopping or closing the editor releases the recording stream and restores the
viewport size. Orthographic rendering, captures and recordings retain the vertical
frustum and center, adjusting horizontal extent for the current viewport or output
aspect ratio. Backend quaternion cameras retain their roll without requiring a
separate custom-up vector; explicit custom-up vectors still take precedence.
Projection changes are locked until recording stops.
Failed recordings are not uploaded.
Cancel leaves the stored value unchanged; reopening restores its camera and
transform. Missing model files and failed uploads do not replace the value.
Connected file inputs use their resolved source, not the dormant stored file.
An unresolved connection leaves the viewport unavailable.
Producer inputs use the tab's bound completed execution and exact navigated
instance. Their current compiled upstream recipes must still match that run.
FILE_3D sources and camera/model metadata require advertised JSON renditions;
ASSET producers use their declared file-reference metadata and existing byte
authority. Linked capture dimensions use bounded integer output values. Multiple runtime
occurrences must agree on type and fingerprint. A stale recipe, unknown instance,
foreign backend or refused value leaves the editor unavailable. Closing or
changing the document, execution or backend invalidates pending producer reads.
Changing backend also invalidates stored and literal file reads and prevents
pending captures or uploads from committing references from the previous server.
Advanced and preview `viewport_state` slots save metadata without uploading
captures or replacing existing empty/null capture fields. Non-null camera
and model metadata inputs override the stored viewport state on opening.
Preview FILE_3D values load their primary `source` and declared `resources`
through asset authority. GLTF sidecars resolve only to these granted resources,
never arbitrary external URLs or filesystem paths.
An explicitly empty format selects the container from the granted primary bytes,
not its name or MIME declaration. Explicit formats keep precedence. Unsupported
bytes leave the editor unavailable without changing the authored manifest.
Text detection accepts GLTF JSON after leading whitespace and OBJ vertices after
leading comments or material declarations, without a fixed prefix-length limit.
Unverified sources and sidecars use the granting server's local-binding byte
route, with browser caching disabled. They never enter digest lookup or acquire
a synthetic digest. A revoked or changed binding leaves the viewport unavailable.
Malformed FILE_3D manifests leave the viewport unavailable without reading a
dormant model file. Resource names must be contained relative paths.
Mesh loading selects GLB, GLTF, OBJ, FBX, STL or USDZ from the original file
format; point-cloud PLY uses geometry rather than gaussian-splat decoding.
Splat PLY, SPLAT, SPZ and KSPLAT use the splat renderer. Captures wait for
splat sorting, including earlier in-flight sorts, before encoding a capture.
Closing cancels that wait. A stalled sort closes the viewport after 30 seconds
instead of leaving capture active; reopen the editor to try again.
Splat normal captures use facing normals in camera coordinates rather than
the scene's original colors. Animated GLTF/FBX
models expose clip selection, play/pause, time seeking and playback speed.
Animation poses remain viewport drafts; capture freezes one pose across all
three passes without changing the authored model placement.

## Button actions

BUTTON is stateless, with a null default and the `core.button` view. Its
`display_name` labels the compact row and expanded ProductButton. Set
`options.command` to a registered host command. Activation passes the current
`value` and input `target` to that command without replacing the stored widget
value. Executable callbacks are not document data. A missing, unavailable or
disabled command cannot run; `options.disabled` also disables activation.

## FLOAT slider display

FLOAT keeps its numeric value kind. A finite, increasing min/max range with
`display: slider` defaults to `core.slider`; the row's representation menu
offers Number and Slider without changing its stored value. Explicit schema
representation sets remain authoritative. Missing, equal, inverted, or
overflowing bounds use the ordinary number view instead.

The expanded slider uses ProductSlider with the schema step (default 0.1),
plus the full-precision text field. Pointer drag, arrow keys, Home/End, and
PageUp/PageDown update only the draft. Commit/Enter uses the normal validated,
undoable value command; Cancel/Escape discards the draft. Moving focus alone
does not commit. Clicking away keeps the existing valid-changed-text commit.

FLOAT `round` follows the reference NumberWidget callback: multiply
`Math.round(value / round)` by a positive finite round, then apply explicit
`precision` or `max(0, -floor(log10(round)))` decimal places, then clamp to
bounds. Thus 1.24 with round 0.25 becomes 1.3 without precision, but 1.25 with
precision 2. False or absent round preserves parsed precision; step affects
slider movement, not typed-text rounding. Display precision never changes the
stored value. The native NUMBER descriptor currently carries round but not
precision; explicit precision is honored when supplied by a WidgetSpec.
The reference is ComfyUI_frontend `2dde8ae00c36b43e0ec84bc6f3a60caad5119303`,
`useFloatWidget.ts`'s `onFloatValueChange` callback, used by NumberWidget.
`widget-commit.test.ts` states independent expected values, including negative
half-step ties toward positive infinity and explicit zero precision.

## Numeric union inputs

A NUMBER descriptor on an INT|FLOAT socket uses the existing FLOAT editor,
constraints and precision rules. The socket remains a union, regardless of
member order; importing a workflow preserves integer and fractional values.
Named numeric representations use the same binding. Mixed nonnumeric unions
and list-of-union widgets are not numeric editor domains. Concrete INT inputs
retain their exact-integer editor and decimal-string precision handling.

COLOR widgets accept concrete COLOR or STRING inputs without rewriting the
socket or stored hexadecimal value. Named representations obey the same rules.

## Source-named asset selections

An ASSET descriptor with `selection: true` preserves source option names for
exact kinds `model/vae`, `model/diffusers`, `directory/input`, and
`directory/dataset`. Its socket stays scalar COMBO, or the VAE-only
COMBO/ASSET union. Upload is not allowed in this mode. Ordinary ASSET
descriptors keep their existing file-reference contract.

The editing connection reads current names and shapes from
`GET /api/assets/selections?kind=...`. Responses contain no host roots.
Import retains these strings rather than matching a pair, directory, or
file-free option to a catalog file. Compilation stamps the selected union
arm as COMBO for a source name or ASSET for an existing file descriptor;
directory COMBO values stay unchanged. The server revalidates current grants
at execution.

The selection dialog uses the shared searchable CollectionPanel and stages
one original source name. Its right rail distinguishes files, same-root
pairs, read-only directories, and file-free literals. Refresh re-reads current
grants; an unavailable staged name cannot be applied. Cancel preserves the
stored value. VAE's Browse files action opens the existing model-file picker
for an explicit file descriptor, and reopening a stored descriptor keeps that
file picker. This action requires the COMBO/ASSET union; scalar COMBO sockets
offer source names only. Switching picker modes preserves each mode's staged
choice without committing it. No upload or arbitrary-path entry is offered
for source options.

## Primitive list inputs

One-level list<STRING>, list<INT>, and list<FLOAT> inputs retain their array
value and present the schema's scalar widget constraints per element. The
canvas popover edits an exact JSON array; use Ctrl+Enter or Commit. It rejects
scalars, nested lists, and mismatched element types without changing the
document. INT values outside JavaScript's safe numeric range use quoted
canonical decimal integers. The exposed AppView field displays items joined
by newlines and commits one typed item per line on blur, retaining the draft
and stored value when a line cannot be read as the declared item type. Empty
lists are valid. FLOAT precision applies per element; `round: false`
preserves the entered numbers.

List inputs do not turn scalars into singleton lists or flatten nested output
payloads. Without an explicit list default, the displayed and submitted
default is an empty list. Existing scalar inputs keep their scalar controls.

## Floating interaction surfaces

Product listboxes, cascading context menus, suggestion lists,
seed-controller menus, and ordinary expanded widget editors share one
semantic floating-surface chrome. Product listboxes, cascading menus, and
suggestion lists, plus ordinary widget popovers, also use one placement
primitive for anchored block, inline, and point placement. It flips toward
available space and returns bounded width and height limits. Each owner keeps
its existing ARIA, focus, keyboard, commit, and dismissal behavior rather than
delegating interaction semantics to the placement layer.

Product listboxes and fixed menus stay inside the viewport. Canvas widget
popovers stay inside the canvas stage, falling back to the viewport only when
the narrow shell intentionally hides that stage. Long labels wrap, overflowing
panels scroll internally, and keyboard-active product options scroll fully
into view. On a viewport too narrow for two cascading panels side by side, a
submenu may cover part of its parent instead of leaving the viewport; ArrowLeft
closes the child and returns to the parent tier.

## Product combobox and listbox

Product select fields share one dependency-free combobox/listbox surface.
The button retains its associated label, selected text, disabled state, and
focus-visible treatment without native select chrome. Opening the control
creates an anchored listbox in the owning dialog when present, otherwise in
the document body. The listbox uses the shared floating-surface placement,
semantic colors, spacing, and hit targets.

Tab reaches and leaves the trigger normally. ArrowUp, ArrowDown, Home, End,
and printable-character typeahead move only the active option; navigation
does not update a draft, setting, or document. Enter, Space, or deliberate
option activation selects once. Escape and outside activation close without
selecting, and closure restores focus to the trigger when focus was in the
popup. Disabled controls do not open and disabled options remain visible but
cannot become the committed selection.

The trigger exposes the combobox name, expanded state, popup relationship,
and active descendant. The popup and rows expose listbox and option roles,
selected state, and disabled state. Callers may synthesize a disabled current
option when a stored value is outside the available vocabulary. AppView keeps
typed COMBO values mapped by option index; string, boolean, and finite-number
choices commit their original scalar rather than their displayed label.
Integer `8` and string `"8"`, or boolean `true` and integer `1`, remain distinct.
Remote lists, dynamic branch keys, and MULTI_COMBO selections remain strings.
Runtime settings keep changes in
their Apply draft; MOUNT stages a writable mount until Apply; registry
settings write immediately; and CollectionPanel preserves asynchronous,
open-vocabulary source and filter values while resetting paging on a source
change.

Refreshing backend schemas replaces the options shown by COMBO widgets in root
and subgraph scenes. Stored selections remain document values, including a
selection that the refreshed vocabulary no longer lists, or an empty refreshed
list. This follows the same reference's `app.ts` `refreshComboInNodes` and
`reloadNodeDefs`: replace option vocabulary without assigning widget values.
`backends.test.ts` asserts both scene vocabularies and an unchanged document.

## Number, text and seed rows edited in their row

INT, FLOAT (slider included), seed and single-line STRING rows are edited in
the row itself; no card opens. A click on the row makes the row the field, at
the row's own size, with a side part beside the node (or on its left, or under
the field when zoomed out) holding what Enter would store or a problem, the
limits, a `default` link that stores the declared default, and the help text.
A Single line row holding line breaks shows its first line with an ellipsis
when closed. It opens a one-row textarea without scrollbars; arrows and the
wheel move through its lines. Its side part shows the line count above Display.
Opening and leaving unchanged, or changing Display, preserves the stored text.
A seed's side part also holds its four after-run modes as one group of icons
and a `new seed` link; the closed row shows the mode as an icon before the
value. A slider's fill follows the typed text while it is in range.
Clicking into a row moves nothing drawn in it: the label, the value, a seed's
mode icon and the steppers stay on the pixels the canvas drew them on, and
only the outline and the cursor appear.

The side part stays whole on the visible canvas, which ends at the status
bar, a docked panel or the on-screen keyboard; it is drawn over the canvas's
floating tools, and the canvas never moves for it. It takes the first of
these places that holds it whole: beside the node on the right, then on the
left, sliding up or down just far enough and still touching the field's row;
under the node; over the node; under the field, over the node's lower rows;
over the field. Zoomed out, only the last two. When no place holds it whole,
it goes under or over the field, whichever has more room, takes the room
there is and scrolls with its first lines in view. It never covers its field
and never runs past an edge of the visible canvas.

- Enter stores and keeps the keyboard on the row; Escape cancels and keeps it
  there too. Ctrl+Enter stores, then runs the workflow.
- Tab and Shift+Tab store, then move to the next or previous row of the node,
  wrapping, skipping rows a wire drives, and panning a partly hidden row into
  view. Tab does nothing at overview zoom or in a frozen tab.
- Up and Down, like the minus and plus, step what is typed without storing it;
  Shift makes it ten steps.
- A click on another row stores the open field and opens the other row. A
  click inside the field stays in it. While a store is pending the field is
  read-only, and a refusal becomes the side part's first line.
- Number text is selected when the field opens. Text opened by a click puts the
  cursor where it was clicked; text opened by Tab is selected. Text holding a
  line break opens in the multiline editor instead. The suggestion list of a
  text row sits under the row; its first Tab picks and its first Escape closes
  only the list.
- The draft survives document changes while its row keeps the same contract
  and box, and closes when its own stored value changes elsewhere.

When the keyboard is on a row and nothing is open (after Enter or Escape in a
field, or when Tab reaches a toggle, a choice or a row that opens an editor),
the row shows the open field's outline with a side part holding its default
and help. Enter or Space then acts on the row: a toggle flips and keeps the
focus, any other row opens. Tab moves on and Escape leaves the row. The outline
shows only when the keyboard put it there; a pointer press clears it.

The field is named by the row's label with the widget type as its description,
and its problem line is its error message. The canvas scene navigator lists
each widget row with its value, and it and the wired-row buttons stay
available while a row is edited in place. The `widgetEditing` design token
selects this (`in-row`, the default) or the earlier card (`card`).

## Choice rows: a list in the row

A single static COMBO and a DynamicCombo selector open one filtered list in
their row; a list filled by a declared lookup uses the same list. The row's
value area becomes the filter, which starts empty; the list hangs under the row
at its width, or above it when there is no room below, inside the
same outline, with the side part beside them. It never moves or resizes the node
and scrolls inside after eight entries. Opening, typing, moving the highlight,
refreshing and leaving with Tab never store; only Enter or a click on an entry
stores it, once, as one undo step, and the keyboard stays on the row. The check
marks the stored entry, the grey highlight the candidate; the highlight starts on
the stored entry, else the first.

- Enter on a folder opens it; Backspace in an empty filter or the Back entry
  returns. A query searches every entry across folders, in source order.
- Tab and Shift+Tab keep the stored value and move to the next or previous row.
  Escape closes and keeps the keyboard on the row. Ctrl+Enter closes and runs
  with the stored value. Composition keys pick nothing.
- Alt+Down walks each action the list shows in screen order, then the side
  part's `default` link, then the filter; Alt+Up walks back. Enter runs the one
  reached. The `default` link stores the declared default through the normal
  checks, even when the current options lack it.
- A stored value missing from the options is kept and named in the side part
  ("Not in the current list. Kept until you choose another."), never added as an
  entry. Entries with one label and nothing else to tell them apart show their
  values; a highlighted name the list cuts short is written out in the side part.
- Lists over 300 entries render a window around the highlight with "N earlier
  options" and "N more options" rows; filtering and the keyboard reach every
  entry.
- While a pick is stored the list is frozen and says so; a refusal keeps the list
  open with the refusal as the side part's first line.
- Choices whose options can be edited keep their editor behind an `Edit options`
  action. Remote choices and MULTI_COMBO keep their popover, and ASSET and model
  rows keep the ASSET editor.

A list fed by a declared lookup takes its state from the host and calls nothing
itself: waiting for an input, loading, ready (also while an old answer is
refreshed), unavailable with Try again, paused, or off in a preview. Refresh and
Try again ask the host once; a result never changes the stored value. After a
failure, Try again stands in Refresh's place.
While the list has options, a status line (refreshing, could not refresh,
paused, storing) sits on the footer line under them, so the options never
move; with no options it stands in their place. A status is a few words that
fit one line of the list at the node's smallest width; longer explanations go
in the side part.

## Color rows edited in their row

COLOR rows and integer color rows (INT with `display: color`) are edited in
the row the same way, as a draft. The closed row draws a square of the stored
color directly before its code. Open, the field holds the code, selected, with
a live square of the draft before it; while the draft differs from the stored
color, the side part lists it as a `saved` link that puts it back in the field. A picker hangs under the field
inside the same outline: a saturation and value square, a hue strip, an
opacity strip on a field that has opacity, and up to eight swatches. The
square marks the chosen point with a 10 px ring; each strip marks its value
with an upright bar the strip's full height. Rings and bars are light with a
dark rim and stay wholly inside their control. Every color square, in the
row, the field, the side part and the swatches, has a one-pixel edge inside
it, so white, black and colors near the background still show. When there is not room
below, the picker goes above the field; when neither side holds it, it takes
the larger room and scrolls with the field in view.

- Typed text may be hex with or without `#` in three, six or eight digits, a
  CSS named color, `rgb(r, g, b)`, `rgba(r, g, b, a)` or a bare `r, g, b`.
  Leaving stores the lower-case `#rrggbb` code, or `#rrggbbaa` on a field with
  opacity that is not fully opaque. An integer color stores the whole number.
  Another spelling of the stored color stores nothing.
- Text that is not a color shows "Not a color." first in the side part. The
  live square, the ring and the bars hold the last valid color of the edit, and
  leaving keeps the stored color.
- A field without opacity that is given a color with opacity takes the color,
  drops the opacity and says so in the side part.
- The picker, the swatches and the side part's `saved` and `default` links change only the
  draft. Enter, Tab, Ctrl+Enter and a click elsewhere store it as one undo
  step, as for a number; Escape keeps the stored color.
- The swatches are the field's default, then the colors stored in the
  workflow's color fields, most used first and ties in code order. They are
  read when the field opens and do not move during the edit.
- Alt+Down moves the keyboard from the text to the square, then the hue, the
  opacity, the swatches, the `saved` and `default` links, and back to the text; Alt+Up
  goes the other way. Arrows change the focused control by one step and Shift
  by ten; in the swatches Left and Right choose one. Enter on a picker control
  returns to the text without storing; on a swatch or a link it
  first puts that color in the field. Tab always moves between the node's rows.

A color row a wire drives opens no field. When the wire brings a color with
opacity to a field without it, the row paints the color the field uses, and a
click on the row shows a neutral side part, with no cyan outline, saying what the
wire brings and what is used. The next press anywhere, a second click on the
row, or Escape closes it; Enter does not open the row, and Tab moves on as
from the row. A wired color row with nothing to explain opens nothing. Any row
that cannot be edited can show such a side part through the canvas host's
`showRowNote`, which takes the row and the lines to show.

A field has opacity only when its declaration says so (`alpha: true` in the
widget's options); no engine declaration provides it yet. The fixed states
are on the gallery's "Color in the row" page.

## Product number, slider, and color controls

ProductNumberInput renders a text-entry spinbutton with product-owned minus
and plus targets. It accepts decimal or numeric input hints without invoking
native number chrome. The control exposes declared minimum, maximum, current
value, and mid-edit text to assistive technology. Arrow keys step once,
PageUp and PageDown step ten times, and Home or End use only declared bounds.
An unconstrained step uses one for gestures while leaving typed input
unconstrained. INT commits require canonical base-10 integer text; fractions,
exponents, and leading zeroes are rejected rather than rounded. Escape restores
the last committed text.

Commit-on-change callers keep typing local until Enter, blur, or one stepper
gesture. Continuous callers receive every valid typed or stepped value. This
preserves AppView and region one-command edits, runtime Apply drafts, and
immediate registry settings without introducing coercion at the primitive.

ProductSlider renders a focusable product track and thumb with a 32px hit
height. Pointer click and drag emit stepped values continuously. Arrow keys,
PageUp and PageDown, Home, and End provide the equivalent keyboard path. Its
minimum and maximum are reactive, including runtime device budget bounds.
Pointer gestures stop at the slider so canvas editors and media overlays stay
open while scrubbing.

AppView COLOR uses a product swatch trigger and an anchored popup mounted in
the owning dialog when present. The popup accepts exact six-digit hex text and
offers 32px preset swatches. Apply and presets wait for final command acceptance;
pending submissions cannot duplicate the write, and a refusal keeps the exact
color draft open with a retry notice. Invalid text does not commit. Escape discards the
draft, closes the popup, and restores trigger focus. A non-color stored value
displays white without writing that fallback into the document.

On the compact canvas row, a connection-driven input normally shows its
propagated value in neutral-grey italic companion style. Expected values,
recipe-proven retained values, and frozen exact values all keep that neutral
full-opacity treatment. Only an existing stale/unproven companion uses the
semantic light-blue `companionUnproven` token plus a dotted underline; the
underline communicates the state without relying on color, and full text
opacity preserves contrast. This token is separate from selection, progress,
and data-type blues. An unstored widget-tap source resolves through the same
schema default used by compact paint and execution, so storing an equivalent
`0`, empty string, or other dormant local value never changes the presentation
mode. A primitive identity output can name its same-typed
integer, float, string, or boolean input. The frontend then follows that input
generically and presents an exact literal before execution; connected inputs
retain their upstream executed, cached, stale, or estimated provenance. Known
literals are not local estimates or execution results. If no propagated value
is available, the dormant stored value remains
readable but is dimmed and crossed out. Mouse hover and the pointer-inert
keyboard mirror expose the same `Stale/unproven value` wording without editing
or storing anything.

Background overlay refreshes preserve focus and the open tooltip on an
unchanged widget mirror. Its label and activation use the current overlay
data, and its open tooltip follows execution value and provenance updates.
Refreshing does not reopen a dismissed tooltip. Document or graph navigation
replaces the control rather than carrying focus to an unrelated widget with
the same node and input ids.

Compact rows are the primary workflow. INT and FLOAT edge steppers paint a
minus on the left and a plus on the right. They remain independent controls
that immediately write one undoable schema-aware step and never open the
editor. When both declared bounds are finite and `max > min`, the value zone
also carries a low-contrast background fill for the clamped
`(value - min) / (max - min)` fraction. Missing, partial, infinite, or equal
bounds paint no fill. The glyph and fill do not change the existing bump-zone
hit rectangles. They
resolve unstored values through the same intrinsic default the row paints,
then apply the shared min/max/step clamp and decimal quantization. BOOLEAN
toggles immediately and pairs its existing on/off text with a small
state-bearing track and thumb. COMBO retains its selected value and reserves a
12px right-edge down chevron; the caret and numeric +/- glyphs share a 3px
half-extent around centers 6px inside the true row edge. Controller chips leave
6px before the unchanged trailing stepper zone, while chip paint, text rails,
and hit testing derive from the same rectangle. Companion-driven rows keep the
shared read-only companion treatment and omit the chevron. Every row keeps its
compact value preview. Compact rows preserve a short complete value by shrinking and
ellipsizing the label first; values too long to fit beside the 44px label floor
retain proportional sharing. An empty row's text ("Choose image", "Choose model")
uses muted italic type. The row's label keeps its whole width while it fits and
the empty text takes what is left, cut with an ellipsis and down to nothing on
a narrow node; the label is cut only when it alone does not fit. Long asset
names retain the ordinary proportional split and ellipsize within the row. Activating the
row body opens optional expanded controls only when
more deliberate editing is useful. INT, FLOAT and single-line STRING are
edited in the row itself (see above), and single choices open a list in the
row; COLOR, remote COMBO, MULTI_COMBO, and MOUNT use a small
non-modal popover anchored to that row. A
node-input multiline STRING in the `core.text` representation is edited
directly in its painted rectangle instead. The popovers are non-draggable,
non-resizable, canvas-stage-clamped, and close through Escape, Cancel, a
committed selection, or an outside click. Native ASSET source selections use
the searchable product dialog with backend-provided names from
`/api/assets/selections`, scoped to the editing tab and project. Use selection writes
the exact selected name; unavailable stored names remain visible but cannot
be applied. Cancel preserves the stored value, including a VAE asset reference.
Ordinary ASSET strings remain unresolved filenames, not source selections.
Ordinary ASSET uses the native product dialog because browsing, previewing, selecting, and uploading need a large
focus-contained surface. BOOLEAN is complete inline and deliberately has no
fake expanded surface. User dismissal and commit paths restore keyboard focus
to the graph canvas.

Popover fields never commit merely because focus moves. Numeric and single-line
text commit on Enter or Commit, raw JSON on Ctrl+Enter or Commit, COLOR on Enter or Commit, COMBO on a deliberate option
activation, and MOUNT on Apply. An outside pointer commits a changed,
valid INT, FLOAT, single-line STRING, COLOR, or raw-JSON field
through that same command path and then closes; unchanged or invalid text
closes without a write. COMBO still commits only a deliberately activated
option.
Cancel and Escape discard uncommitted state. The in-node
multiline editor continues to commit changed text on Ctrl+Enter (which then
also runs the workflow) or click-away/blur, cancel on Escape, and close without a write when unchanged.
Its local draft remains open across document updates. On commit, the editor
maps its character-range change over text that arrived after the editor opened,
so non-overlapping concurrent edits are retained. If the stored value is no
longer text, the editor falls back to the ordinary whole-value write.
In the `card` look, INT and FLOAT popovers focus and select
their complete value when opened, so typing replaces the old value immediately.
That behavior belongs only to INT and FLOAT; every other editor's existing
focus and selection behavior is unchanged. Single-line STRING, multiline text,
and raw JSON retain ordinary focus without select-all. COLOR continues its
pre-existing select-all behavior because hex values are normally replaced
whole; audit-N does not change it. Native arrow, Home, and End behavior
remains untouched for frictionless caret placement; `widget-editors.spec.ts`
proves that ArrowLeft and ArrowRight collapse a numeric selection to the start
and end respectively. The numeric popover intentionally has no second pair of
+/- buttons: compact edge steppers remain the direct stepping control, while
the popover supplies exact text entry and an accessible constraint summary.
Declared minimum, maximum, and step values are shown; absent bounds say
`unbounded`, and an absent step names its effective default. ASSET retains its
immediate single-pick and staged multi-select rules described below.

Ordinary expanded editors share the product field and action-footer language.
The scalar, color, combo-search, and mount controls expose visible labels;
invalid scalar and color drafts are linked to inline alerts without
changing their existing commit rules. Footer actions wrap together and stack at
narrow widths. Loading, empty, and failure data remains in semantic notices,
while each editor retains ownership of its draft, validation, and command.

A registered `WidgetView.editorUi` takes precedence over the built-in editor
for that view. CanvasHost supplies an immutable, bounded JSON snapshot of the
value, widget type/options, and document target. The provider returns only the
strictly decoded host-UI tree; actions name registered commands and carry JSON
payloads. The host owns elements, semantic styling, preferred-size clamping,
focus, Escape and outside dismissal, canvas-stage placement, diagnostics, and
cleanup. Provider code receives no DOM, theme, store, socket, or network
authority. A provider failure stays inside the editor and appears through the
ordinary Problems ownership path.

An editor provider can return the root-only `asset-editor` presentation node
when it needs the shared Asset Editor shell. The bounded descriptor supplies a
responsive viewport state, display fields, authored origin labels, capability
labels, validation notices, fact groups, tool slots, and generic command
states. The host renders Inspector and Editor regions with the product field,
tab, notice, and action primitives. Known fields are display-only; an editable
capability can expose a separate registered command. Unknown field or
capability kinds render an unsupported notice without exposing their value or
action.

Asset Editor command slots invoke registered commands without a payload. The
descriptor carries already-authored labels and states only: it does not define
field precedence, transform values, operation order, output-fact meaning,
progress protocol, draft/apply/cancel behavior, gesture meaning, canonical
command identifiers, or backend routes. Displayed origin is an open
presentation label rather than a frontend semantic enum. These constraints let
backend-owned adapters supply future semantics without changing the host shell
or giving providers DOM, CSS, network, store, or raw route access.

## AUDIO_RECORD editor

AUDIO_RECORD stores one server-authored audio AssetRef or an unset value, not a
blob URL. `core.audioRecord` shows the filename or an empty recording prompt.
The registered editor reuses AudioRecorder: capture starts only on explicit
Record with browser permission; Stop, discard and close release the microphone.
Save recording uploads through the editing tab's native `media/audio` route
and stages the returned descriptor. Use asset commits one undoable change;
Cancel, Escape and close discard the draft and abort any pending upload.
Failed uploads retain the clip for explicit retry. Existing audio can play
through AudioTransport without changing the graph value. A stored recording's
preview waits for its captured document's retained-asset acknowledgment before
fetching bytes. Newly recorded drafts use their acknowledged picker reader for
preview bytes and playback, bound to the document and connection that admitted
the upload. The same reader admits native playback and stays pending until
the transport resets its source on removal or close. Stale document or connection
state refuses late bytes and new playback; closing does not release the retained
owner. A native backend is
required for upload. Browser codec, duration and byte limits are the same as
the existing ASSET audio recorder.

## MARKDOWN editor

MARKDOWN stores a plain string and uses `core.markdown` for a compact first-line
source summary. Opening it shows formatted headings, emphasis, lists, links and
code through the same constrained Markdown renderer as node help. Raw HTML is
not injected, unsafe link schemes are refused, and images or videos are not
fetched from workflow text. This is not a full HTML or remote-media renderer.

Edit source (or double-click the preview) opens a ProductTextArea. Markdown
preview switches back to the formatted draft without writing the document.
Commit or Ctrl/Cmd+Enter saves one undoable string change; Cancel, Escape and
outside dismissal discard the draft. `options.read_only: true` keeps the preview
available but removes source editing and commit. The compact summary and
preview never change the stored source. Its ProductButton, ProductField and
ProductActionFooter match the ordinary STRING editor's control language.

## Text completions

Node-input `core.line` and `core.text` editors expose the same typed,
disposable completion provider seam. A provider receives graph, node, input,
node-type, and WidgetSpec context plus the current draft, caret, trigger text,
and an AbortSignal. It returns labels, optional detail text, and replacement
ranges only. Providers never receive the input element, document store, or
command dispatcher.

The schema lets backend and custom-node authors declare static completion
items on any STRING widget. Each item supplies a matching value, visible label,
inserted text, optional detail, and either identifier or operator token
semantics. Matching replaces only the identifier or operator token at the
caret. Math Expression declares its grammar vocabulary through this contract.

Typing or moving the caret starts a new request and aborts the previous one.
Late results are ignored after another edit, suggestion closure, editor unmount, or
provider disposal. A provider failure is logged and isolated so successful
sibling results still appear in stable registration order. The generic
host-owned suggestion surface supplies semantic listbox markup, active
descendant and status announcements, long-content containment, active-option
scrolling, and canvas-bounded placement that follows the textarea, flips at an
edge, and does not cover adjacent shell panels. ArrowUp and ArrowDown move the active result, Tab or Enter inserts it
into the local draft, and Escape closes the surface and restores textarea focus
without changing the draft or closing the editor. These keys do not reach
ordinary editor handling while suggestions are open. IME-composing key events
remain untouched. The host request session accepts the typed inventory handle
directly: loading appears immediately, ready items use normalized filter text
and stable source order, authoritative empty and provider error states remain
bounded to the same status surface, and cancelled or changed-scope results
dismiss without flashing a false state. After insertion, a single-line
popover commits with Enter, Commit, or click-away; an in-node multiline editor
commits with Ctrl+Enter or blur. The surface never dispatches a document
command itself.

The built-in embedding and LoRA inventory supports both text views and scans a
token backward from the caret to whitespace,
newline, or the start of the draft. `embedding:ca` can offer `embedding:cats`;
`<lora:po` can offer `<lora:portrait-style:1.0>`. It uses a typed choice source restricted to
`/api/choices/comfy.files.embeddings` and `/api/choices/comfy.files.loras`.
A lazy request immediately exposes an immutable loading state, then settles
to immutable ready, empty, or error data. Query and candidate filter text use
the same NFKC/locale-invariant lowercase normalization; candidates also include
stable source order and exact replacement ranges. The provider
forwards AbortSignal and explicit refresh, and refuses cancelled, superseded,
or changed-scope results. AppState captures the active live tab and its
selected backend's scoped client for each request, so tab or backend changes
cannot publish or accept foreign inventory. This seam has no DOM, store, or
command-dispatch authority. The app passes its handle directly to the generic
host suggestion surface; static extension providers remain available for
other completion sources.

FLOAT compact text uses explicit nonnegative integer precision when present;
otherwise it derives fixed precision from the effective schema step
and shows at least one fractional digit (`step: 1` and `step: 0.1` show
`0.0`; `step: 0.01` shows `0.00`). Scientific-notation steps are normalized
deterministically, trailing zeros remain visible, and formatting never changes
the stored number. INT remains integer-formatted.

The type pill uses the same `typeColor` resolver and design tokens as canvas
pins and noodles, including namespaced ids such as `comfy.IMAGE`. Its text is
black or white according to the resolved color's relative luminance.
MOUNT is a scalar STRING presentation, not a combined filename destination.
Its value is a mount id or null; filename_prefix remains a separate input.
A Row in the node body places the mount next to its sibling field without
changing interface or execution argument order.

The transparent popover layer is not hit-testable outside the solid editor.
CanvasHost asks the editor to commit-or-close during capture without preventing
or stopping the pointerdown, so that same click can open a second widget, select
another node, activate toolbar chrome, or begin a canvas pan instead of
requiring a second gesture. A successful change is one document command and
one undo step. Invalid typed text is dropped on click-away without changing the
stored value or opening a new error surface. Explicit Cancel and Escape remain
discard paths. The ASSET native backdrop owns the modal equivalent and its
upload lock still consumes outside interaction.

## In-node multiline editing

Compact views communicate these paint-only affordances through the existing
renderer-neutral `SceneBuilder` style records. Rect roles
`toggleAffordance`, `comboChevron`, and `numericRangeFill` carry boolean state
or fill fraction to the registry painter; `reserveRight` on the value text run
keeps glyphs from overlapping text. The roles are widget-view semantics, not
node-name checks. Canvas colors come from `widgetAffordance`,
`widgetAffordanceActive`, and `widgetRangeFill` design tokens.

A multiline node input is a large text surface, not a compact value picker.
Its 12px label floats in an additive 18px label band at the top of the field,
while prompt content uses the width below it after one permanent 8px scrollbar
gutter (6px scrollbar plus 2px rounded-edge inset). An empty canonical
value remains empty in the document but paints the input display name as a
muted italic placeholder. Populated values paint verbatim with 14px type, 20px
leading, and 6px content padding. These additive multiline tokens do not alter
the shared compact-row rhythm (12px type, 26px rows holding a 24px field) used
by single-line and scalar widgets.

Opening the field replaces the painted multiline surface with a DOM textarea
over the exact widget rectangle rather than detaching the text into a popover.
This preserves the node's spatial context and removes the visual jump between
reading and editing. The raw JSON fallback remains a popover; all other
widget families retain their dispositions above.

The overlay derives its position from the widget's world rectangle and the
renderer viewport signal. Camera pan and zoom update its screen position and
dimensions while it remains open. Its 18px label band, 14px content font, 20px
line height, 6px padding, 8px reserved gutter, and corner radius scale with
zoom and match the Canvas2D field. The editor covers the same field box the
canvas paints, inset by the `fieldInsetY` token, has no resize handle or
browser outline, and uses a
6px product-themed scrollbar with bounded vertical scrolling. Generic widget
field rules exclude Product fields without raising selector specificity, so
the in-node borderless geometry overrides ordinary popover field chrome.
The scrollbar
starts at the content-box top, not below it. Overflowing painted content uses
the same gutter and paints a proportional scrollbar indicator inside the
rounded chrome. The painted indicator is deliberately non-interactive because
canvas rows have no scroll interaction; the open editor scrolls. The box never
grows while typing.

Clicking into a text box moves no pixel of its label or text: only the box's
outline and the cursor appear. The canvas places its bitmap and its text
baselines on whole device pixels, while DOM layout rounds font metrics and
centering its own way, so a computed offset lands a pixel off at some zooms.
The editor therefore places itself on the canvas's device pixel grid, measures
where the browser lays out the label's and the first line's baselines, and
moves each onto the row the canvas painted it on
(`canvasBaselineRow` and `domFirstBaseline` in
`packages/app/src/widget-editor-position.ts`). It measures again when the
camera moves while the box is open.

The open box also keeps everything else the canvas paints in it, so nothing
appears or disappears except the outline, the cursor and a selection. It
opens scrolled to its top, as the canvas paints it, with the cursor where the
click landed. It keeps the bar near the bottom edge, and it masks the top and
bottom padding so scrolled text is clipped where the canvas clips it. Its
scrollbar is drawn with the canvas's track and thumb formula and follows the
scroll; the browser's scrollbar stays over it, unseen, so it can still be
dragged. `packages/e2e/tests/in-row-field-still.spec.ts` compares the ink of
the label, each line, the bar and the scrollbar closed and open at 100, 150
and 200 percent, for a default box, a box made taller and a box that scrolls.

### Text box height

A text box's text starts at the same x as the label over it (both at 6); the
open editor uses the same inset.

Each multiline text box has its own height, in whole lines, from 2 to 16. A
new node starts at the height the widget declares. A short bar in the middle
of the box's bottom edge sizes it: dragging the edge changes the height one
line at a time with a live preview and stores it on release; the bar takes the
accent color and widens under the pointer, while dragged, and while focused.
Pressing the bar focuses it, and Arrow Up and Arrow Down then step one line
until Escape or a press elsewhere. Double-clicking the bar fits the box to its
wrapped text within the limits; double-clicking again returns it to the
height it had before.

The height is view state, stored per node and value key in the node's
`textLines` through `view.setTextBoxLines`: it changes no value, wire, run, or
cache key, and undo treats it like any other layout change. Group members,
sections, and subgraph instances each keep their own height, and switching a
field's representation away and back keeps it. Other rows, the preview, and
the text output keep their heights when one box changes; on a node with a
manual size, the stored height moves by the same amount in the same undo step.

The node's own bottom edge sizes its preview when it has one. On a node
without a preview it sizes only the last text box; every other box keeps its
height.

Ctrl+Enter commits through the existing widget command path.
Escape cancels. An outside pointer explicitly blurs the field before the same
pointer continues to its target, so click-away commits changed text even though
the canvas is not a normal focus target. A text left unchanged, in this box or
in a popover and however it is left (click away, Enter, Tab, Ctrl+Enter or
Commit), does not create a revision, undo step, or ghost materialization.
Unchanged means the field still shows what it showed when it opened, so text a
field cannot show exactly (a one-line field drops line breaks; a text box
shows "\r\n" as "\n") is stored as it was.

Controller-enabled INT/FLOAT and remote COMBO rows expose their controller only
through the compact canvas chip and its detailed menu. Expanded editors do not
duplicate or cycle controller state. The menu routes fixed, increment,
decrement, randomize-after-run, and randomize-after-refresh choices through the
owner-routed `node.setController` command. Selecting randomize does not change
the current value immediately; it advances only after the named successful run
or refresh event. The menu closes only after its mode change is accepted.
Pending choices are disabled; refusal preserves the menu and current mode for
retry and shows an inline error. Escape or clicking outside dismisses the menu, not a submitted command;
an older completion cannot close a newly opened menu.
The chip does not move as the value gains digits. Wide rows
reserve 128px for value text (enough for a full JavaScript safe integer), while
narrow rows retain a 44px label floor and clip at one stable threshold. Hovering
the value zone exposes the complete effective value in the widget tooltip, so a
clipped seed remains discoverable without overlapping the chip or edge stepper.

Literal sources inherit the initial mode from the consumer supplying their
controller slot, including when promoted as a subgraph input. An explicit
source or occurrence mode takes precedence. Declaring a different controller
slot does not inherit the original slot's initial mode.

Compact widget hover uses a neutral wash clipped to the exact visible rounded
widget chrome, and an anchored widget diagnostic uses the same rounded path as
a red outline. Both keep the chrome's 2px top/bottom breathing room and 4px
corner radius. Flexible multiline rows derive that path from their current full
layout height, so the highlight follows live node resizing without changing the
larger row hit target. Numeric minus/plus glyphs and controller chips remain
painted above these states with their existing geometry.

On the canvas, COLOR and integer color rows are edited in their row (see
"Color rows edited in their row"). The earlier COLOR card remains where a
field is not edited in its row, such as with the `card` value of the
`widgetEditing` design token. It contains an inline saturation/value square, a
hue strip and the hex text field. Pointer drags update valid RGB hex text live.
When the field holds `#rrggbbaa`, picker changes keep the final alpha pair
verbatim. The card accepts `#rgb`, `#rrggbb` and `#rrggbbaa`; invalid text stays
visible with an error and is never committed. Its footer has the only Cancel and
Commit actions.

## Schema-selected widget representations

The schema can declare a finite `REPRESENTATIONS` set around one canonical
widget value/socket. Each alternative has a stable id, display name, and closed
widget descriptor. The schema's declared default chooses the initial compact
and expanded presentation. If and only if the schema sets `userSwitchable`,
the widget row context menu exposes a **Display** submenu with the
current choice checked. For example, CLIP Text Encode defaults to Multiline and
also offers Single line.

An ordinary STRING without an explicit representation set receives compatible
Single line and Multiline views automatically. Its `multiline` hint chooses the
default, not the only available editor. A whole number declared with
`display: color` likewise offers Color, its default, and Number, the ordinary
number row with steppers. These integer alternatives come from the registered
`WidgetKind.representations(spec)` hook; FLOAT and STRING retain their automatic
choices. An explicit representation set remains
authoritative: omitting an alternative restricts it, and setting
`userSwitchable` to `false` locks the declared default. Switchable rows expose
their choices through the **Display** control at the end of the open
row's side part and the **Display** submenu in the right-click context
menu. Frozen run views do not offer the side-part control.

The `core.text` compact representation has a two-line natural minimum made of
one 18px floating-label band, two 20px content lines, and 6px top/bottom content
padding plus the shared 2px top/bottom chrome inset (74px total). Canonical
empty and trailing lines remain preserved, and
measured wrapping creates additional visual lines. An empty value paints the
field display name as a presentation-only muted italic placeholder.
The canvas clips those lines to the allocated widget height instead of
flattening them into a first-line summary. Manually increasing the node height
assigns the extra vertical space to active `core.text` rows, revealing more
text. During a pointer resize this distribution is projected on every preview
frame, including following rows, pins, and link endpoints; document geometry
changes only when the gesture commits. With multiple active multiline rows,
each receives an equal whole-pixel share in schema order and the final row
receives any remainder. Manual shrinking still clamps at the natural two-slot
minimum.

This flexible-height behavior belongs only to the effective `core.text` view.
Switching to `core.line`, selecting another representation, or rendering any
numeric, combo, asset, or other compact view restores its ordinary fixed row
height; unused manual node space remains empty. Width changes fit and clip each
canonical line using measured word and overlong-token wrapping. The direct
multiline editor presents the same canonical value and text rhythm; stored text,
serialization, compilation, and submitted job value remain unchanged.

The selected id is client-owned editor state under the node view, not a node
input value. Switching is undoable and survives document save/reopen and
schema refresh, but it never changes the canonical value, TypeExpr, links,
compiled literal, job payload, semantic hash, or execution identity. A stale
stored id is retained for a possible later schema refresh while rendering falls
back to the current schema default; it is never fabricated as a valid menu
choice. Non-switchable sets retain their singular/default widget behavior.

The native picker exposes `dinkster.utilities.primitive_string` (Text) and
`dinkster.utilities.primitive_string_multiline` (Text (Multiline)). Both use the
`value` STRING input and `STRING` output. Their schema widgets default to
single-line and multiline editing respectively; neither is a legacy alias.
The text representation rules above apply to both primitives.

## Registered widget inventory and expanded disposition

The current schema includes NUMBER display, MULTI_COMBO, structured combo
choices, and exact decimal integer bounds without losing options or rounding
seed bounds. Invalid descriptors keep their diagnostics.

NUMBER constraint exactness follows the socket type. FLOAT accepts finite
numeric bounds and positive steps, including whole-valued doubles beyond the
safe integer range, but never decimal strings. INT requires safe numeric
integers or canonical exact decimal strings for bounds and positive steps.
FLOAT `round` is independent of step: a positive finite precision quantizes
committed text, while explicit `false` preserves its parsed value unchanged.
Absent `round` also leaves commits unquantized. INT rejects `round`; zero,
negative or nonfinite precisions, `true`, strings and explicit null are invalid.

This table inventories every family registered by `registerCoreWidgets`. The
schema column names only metadata currently carried by `WidgetSpec`; absence is
intentional and the UI must not infer backend behavior or synthetic limits.

| Registry family | Compact renderer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Expanded path and disposition                                                                                                                                                                                                                                                                                                                                            | Schema-owned constraints and metadata                                                                                                                                                                                                                                                                                                  | Primary regression proof                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INT`           | `core.number`: right-aligned exact integer, finite-bounds range fill for safe numeric ranges, independent immediate edge steppers, and optional controller chip/menu                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Anchored exact-text popover with visible min/max/step summary, validation, and commit/cancel; no duplicate +/- or controller controls                                                                                                                                                                                                                                    | `default`, exact `min`, `max`, and positive `step` from signed 64-bit minimum through unsigned 64-bit maximum, display name, after-generate controller and initial mode                                                                                                                                                                | `core/test/dinkster-wire33.golden.test.ts`, `core/test/numeric-step.test.ts`, `widgets/test/widgets.test.ts`, `canvas/test/interaction.test.ts`, `app/test/ProductNumberInput.dom.test.tsx`, `app/test/widget-commit.test.ts`, `app/test/controller-advancement.test.ts`, `e2e/widget-editors.spec.ts`, `e2e/seed-controller.spec.ts`                                                                                                                                                                                                              |
| `FLOAT`         | `core.number` or bounded `core.slider`: precision-formatted text, slider range fill, and independent immediate edge steppers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Anchored full-precision text popover; slider view adds ProductSlider draft editing, with shared validation and Commit/Cancel                                                                                                                                                                                                                                             | `default`, `min`, `max`, positive `step`, `display`, `round`, optional WidgetSpec `precision`, display name, after-generate controller and initial mode                                                                                                                                                                                | `widgets/test/widgets.test.ts`, `widgets/test/widget-matrix.test.ts`, `canvas/test/registry-painter-label.test.ts`, `canvas/test/interaction.test.ts`, `app/test/ModalSurface.dom.test.tsx`, `app/test/combo-search.dom.test.tsx`, `e2e/widget-editors.spec.ts`                                                                                                                                                                                                                                                                                    |
| `STRING`        | Fixed-height `core.line` or vertically flexible multiline `core.text`; ordinary strings synthesize both views and use `multiline` only as the default hint. `core.text` floats its label in an 18px band above a 14px/20px/6px-padded content strip with a permanent 8px scrollbar gutter, paints the display name as a muted italic placeholder only when the canonical value is empty, and supports measured wrapping plus live preview-height growth. Overflow hover paints a non-interactive scrollbar indicator inside the chrome. Explicit representation sets can restrict or lock the choices; switchable rows use only the context-menu submenu | `core.line` uses the standard anchored single-line popover. Node-input `core.text` uses a live camera-tracked textarea with matching floating-label, gutter, and content metrics, bounded vertical overflow, no native resize/outline chrome, and a zoom-scaled 6px product scrollbar. Both use the same completion path. Raw JSON remains a popover | `default`, `multiline`, display name; optional stable representation ids/default/userSwitchable; optional completion items and dynamic input-family sources; no schema max-length constraint exists                                                                                                                                    | `widgets/test/widgets.test.ts`, `widgets/test/widget-matrix.test.ts`, `widgets/test/text-editor-extension.test.ts`, `canvas/test/layout.test.ts`, `canvas/test/interaction.test.ts`, `canvas/test/registry-painter-label.test.ts`, `canvas/test/renderer-paint.test.ts`, `core/test/dinkster-wire17.golden.test.ts`, `core/test/dinkster-wire36.golden.test.ts`, `app/test/menu-target.test.ts`, `app/test/text-completion.dom.test.tsx`, `e2e/widget-editors.spec.ts`, `e2e/widget-representations-wire17.spec.ts`, `e2e/text-completion.spec.ts` |
| `BOOLEAN`       | `core.toggle` with a state-bearing track/thumb and optional true/false labels                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Undoable inline toggle; explicit **no-modal** disposition because there is no additional complete control to present                                                                                                                                                                                                                                                     | `default`, `labelOn`, `labelOff`, display name                                                                                                                                                                                                                                                                                         | `widgets/test/widgets.test.ts`, `widgets/test/widget-matrix.test.ts`, `canvas/test/registry-painter-label.test.ts`, `e2e/widget-editors.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                   |
| `COLOR`         | `core.color`: filled square swatch and exact hex value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Edited in its row: typed code, saturation/value square, hue strip, opacity strip on a field declaring `alpha: true`, workflow swatches; the anchored card remains outside in-row editing                                                                                                                                                                                 | `default`, display name; typed hex, CSS names and `rgb()`/`rgba()` are stored as lower-case `#rrggbb`, or `#rrggbbaa` on a field declaring `alpha: true`; no backend color-space semantics exist                                                                                                                                       | `widgets/test/widget-matrix.test.ts`, `app/test/ModalSurface.dom.test.tsx`, `canvas/test/registry-painter-label.test.ts`, `e2e/widget-editors.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                             |
| `COMPOSITOR`    | `core.compositor`: saved command count, or a run-first prompt                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | No expanded editor                                                                                                                                                                                                                                                                                                                                                       | Exact fieldless descriptor on concrete `COMPOSITOR`; version 2 commands bound to the runtime document digest and at most 50 layers                                                                                                                                                                                                     | `core/test/compositor.test.ts`, `core/test/dinkster-wire41.golden.test.ts`, `widgets/test/widgets.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `COMBO`         | `core.select`: selected static or remote label, shared-edge-centered down chevron with a separate 12px text reserve, and optional refresh-controller chip/menu                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Anchored searchable option popover for filtering, keyboard and folder navigation, per-option info, refresh, and errors; no duplicate controller control                                                                                                                                                                                                                  | typed static `options` with exact value plus optional label/info/folder presentation; optional remote route, refresh button, refresh controller metadata, retry/timeout/refresh hints; display name                                                                                                                                    | `widgets/test/widgets.test.ts`, `widgets/test/widget-matrix.test.ts`, `core/test/dinkster-wire23.golden.test.ts`, `canvas/test/registry-painter-label.test.ts`, `app/test/ModalSurface.dom.test.tsx`, `app/test/combo-search.dom.test.tsx`, `e2e/widget-editors.spec.ts`, `e2e/dynamic-combo.spec.ts`, `e2e/seed-controller.spec.ts`, `e2e/widget-trailing-actions.spec.ts`                                                                                                                                                                        |
| `ASSET`         | `core.asset`: selected name, `N assets`, or `no asset`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Native product dialog with shared `CollectionPanel`, upload for non-model kinds, image/video preview, details, a right-side selection panel with a staged-selection Remove action, Cancel, and a primary Use-asset commit; modal warranted: yes, for a focus-contained browser                                                                                           | declared type determines single/list/merge selection; top-level semantic `kind`; MIME `accept`; `default`; display name; AssetRef digest/name/size/media type/virtual path; classified image uploads are limited to 256 MiB, audio/video and latent uploads to 1 GiB, and generic uploads to 16 MiB per file; model upload is disabled | `widgets/test/widget-matrix.test.ts`, `app/test/ModalSurface.dom.test.tsx`, `app/test/asset-browser.test.ts`, `app/test/LogicalModelCollection.dom.test.tsx`, `e2e/asset-widget.spec.ts`, `e2e/asset-browser.spec.ts`, `e2e/logical-model-picker.spec.ts`, `e2e/w9-f8-media-upload.spec.ts`                                                                                                                                                                                                                                                        |
| `MOUNT`         | `core.mount`: selected mount id or snapshot-default placeholder                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Anchored writable-mount selection popover; filename prefix stays a separate STRING input                                                                                                                                                                                                                                                                                 | Concrete STRING, fieldless MOUNT descriptor, null intrinsic default, writable mount index, presentation-only Row placement                                                                                                                                                                                                               | `widgets/test/widget-matrix.test.ts`, `app/test/ModalSurface.dom.test.tsx`, `e2e/save-mount.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                               |

Unavailable widget kinds use the raw JSON fallback; registered views without
`editorUi` use the generic shared text popover. A registered `editorUi` uses
the host-decoded path above; it never executes provider DOM. An
unavailable-kind draft
survives scene refreshes while its document and declared row contract remain
unchanged; document, schema, target, or extension changes still invalidate it.

## COMBO editor

The COMBO editor keeps its search field focused while ArrowUp, ArrowDown,
Home, End, and typeahead filtering move the highlighted option. Keyboard
and programmatic highlight changes (including the initial value and options
arriving from a remote source) scroll the active option into the nearest
visible position. Pointer hover still updates the highlight, but never
auto-scrolls the list. This source distinction prevents a stationary pointer
near the list edge from creating a mouseenter -> scroll -> mouseenter feedback
loop while ensuring selected values are revealed.
If a remote refresh shrinks the result set, the highlight moves to the last
surviving row instead of resetting to the stored value or temporarily leaving
the list without an active option. This applies with or without a search query,
and COMBO and MULTI_COMBO use the same repair.

The option list renders at most 300 rows at a time. Filtering, keyboard
navigation, Enter commit, and folder navigation always operate on the full
filtered list, but oversized lists put only a highlight-anchored window of
rows in the DOM, so a multi-thousand-entry option list cannot freeze the
editor. The window is sticky: arrow keys and pointer hover reuse the existing
rows for as long as the highlight stays inside the window, so rows never
shift under a stationary pointer, and movement that leaves the window
re-anchors it in half-cap blocks. A deep initial value is visible on open
because the window follows the highlight. Clickable
status rows above and below the window report how many options are hidden
("N earlier options", "N more options - type to narrow") and jump the
highlight across the boundary. Lists at or under the cap render fully with
no status rows. Both COMBO and MULTI_COMBO share this windowing.

Static COMBO and MULTI_COMBO choices may carry a display label, explanatory
info text, and an explicit slash-separated folder path. The stored and
submitted value remains the exact schema value; labels and folders never
become aliases. Info appears below the label, and search matches labels, info,
folders, and exact values across the whole choice tree. With an empty search,
folders open as navigable list rows; Backspace or the Back control returns to
the parent. Folder paths are schema-authored presentation and are never
inferred by splitting a value or label. Remote choice routes continue to
supply flat string lists.

A choice's dropdown uses the same editor, but its value is the choice's stored
key and controls which option's rows exist (see [Node body](node-body.md)).
A new node stores the choice's start key: its declared default, else its first
option. A document that lacks the key of a required choice gets the start key
stored when the document meets its schemas. Pointer or keyboard changes store
the new key with `dynamic.selectOption`, one undo step. Imported or restored
valid keys are preserved. An unknown stored key remains a visible problem and
never silently falls back. Values of other options remain stored while another
option is active and return when their option is chosen again.

## ASSET editor

The ASSET editor is a non-draggable, non-resizable native product dialog. The
dialog has an accessible name and description, native focus containment,
Escape and explicit-close operation, opener-focus restoration, and a bounded
body that scrolls internally on narrow or short viewports. A compact context
row reports actual selection cardinality, semantic kind, MIME accept
constraints, and the applicable upload limit. A distinct current-selection
region presents staged names and available media without displacing the
search-first browse region. The shared CollectionPanel keeps search primary,
shows filters only when active or requested, and owns source, folder, paging,
selection, cancellation, and stale-response behavior. Media adapters and the
logical-model adapter supply the same collection entry and pick contracts;
the shell does not own their data shapes. Loading, empty,
no-match, source-error, and unavailable-source states use the shared search
and notice vocabulary. Classified image fields report a 256 MiB limit; audio
and video fields report the backend-aligned 1 GiB limit; `data/latent` fields
use latent-specific browse, empty, search, upload, and dialog language with
the same 1 GiB limit. Generic asset fields retain their 16 MiB limit. Model
upload is disabled, so model dialogs do not advertise an upload limit.

Non-latent file and media uploads offer an import destination and relative
subfolder, and name the owning backend machine. The default omits the mount
parameter so the server chooses its standard imports folder. The selector
offers only ready writable mounts that remain members of the current
project; configured-only changes are not treated as active before restart.
The standard destination displays the active root identified by the server's
importMount, never the output folder or a guessed imports grant. A missing,
revoked or unadvertised standard destination shows a warning instead.
Operator roots appear only in this local control, never in the stored AssetRef.
If operator location access is unavailable, the control says so rather than
guessing a physical path. The server still enforces import permissions.

Remember for this project changes the backend/project preference only after a
successful import. An unchecked one-off destination leaves the previous
remembered default unchanged. To remember the standard destination again,
select Standard imports folder and check Remember. Cancelled choices and failed
uploads do not persist a new preference. Each completed picker batch reloads
that accepted default instead of silently remembering the last upload. Named
uploads adopt the server's complete collision-safe AssetRef and show its final
virtual path with the backend label; anonymous workflow saves retain their
separate vault route. Latent uploads retain their classified vault behavior.

The browse list keeps its content height with or without a staged selection.
The editor scrolls to reach destination controls and actions rather than
shrinking the folder rows underneath them. Picking a mounted file stages its
existing reference without an upload; Cancel preserves the previous value.

The shared action footer presents upload status separately from Upload,
Cancel, and the primary commit button (`Use asset`, or a staged count under
multi-select). Removing the whole staged selection is a `Remove` action inside
the selection panel; like every pick it only stages until the footer commit.
Pending upload state disables competing
writes while Cancel remains available to abort the request. The visible Upload
file action is a product-owned button with keyboard,
focus-visible, disabled, accessible-name, and 32px-target behavior. It opens an
invisible native file input and restores focus after selection or cancellation.
The native input remains only because browser security permits the OS file
chooser and trusted FileList acquisition through that browser-owned control;
application UI cannot replace or synthesize that privileged seam. The input is
cleared after every selection so choosing the same file again still fires.
The widget's MIME `accept` list gates both the hidden file input and pick
compatibility, and the widget's semantic `kind` (a top-level field on the
decoded widget spec, e.g. `media/image`) seeds the panel's kind filter and the
pick predicate. Assets are not only images; the editor's labels and previews
treat non-image assets as first-class. Selected images retain their image
preview. A failed image decode becomes a labelled image-unavailable surface
with a direct download link rather than broken-media chrome. Selected videos
use the owning backend's asset URL in a host-owned
`<video controls preload="metadata">`; a failed video decode uses the same
semantic fallback pattern. Collection entries without previews use
kind-specific host icons for folder, image, video, audio, model, and generic
asset rows. Temporary image and video upload previews use object URLs that are
revoked when replaced or when the editor closes. Audio assets retain their
existing non-visual editor behavior. Selected canvas AssetRefs dispatch their
exact MIME channel through the shared PreviewRenderer registry. Matching
image/video renderer metadata qualifies the host-owned selected-asset
presentation; compact drawing and `viewerUi` do not render that surface.
Broad built-in MIME renderers are fallbacks, so a matching extension renderer
retains registry precedence.

Model kinds (`model/*`) use a logical-model data adapter inside the same
CollectionPanel as media kinds. The existing kind-scoped ready mount catalog is
scanned through its current client path, canonicalized by digest, and ingested
by the logical-model merge core. Single-variant models are plain rows;
multi-variant models alone receive a group header. Rows contain only name,
size, and availability. Aliases, digest, mount/provider provenance, known model
facts, conflicts, and download state appear only in the right selection
panel's Details disclosure. Unknown facts are not invented.

Models default to list mode; media defaults to grid mode. Both use the shared
primary SearchInput, listbox semantics, selected-row ring, staging contract,
and footer commit. Choosing an installed variant stages its exact five-field
AssetRef through the same path as a media row. Multi-select continues to stage
those exact refs for one Apply command. Refresh replaces the grouped result and
is idempotent. Model upload is disabled. Download remains disabled with the
missing-acquisition-contract explanation.

### Unresolved imported model names

An imported ASSET value can remain a plain string when no local asset matches
the foreign workflow's model path. This is a distinct
`widget.ASSET.unresolvedImport` error, not the generic malformed-value warning.
The Problems entry and existing canvas error treatment identify the node and
widget row. The message names the original path, its final basename, and the
schema's expected model kind. Save and reopen preserve the original string
until the user explicitly maps it.

Opening that row shows the original path verbatim, normalized basename,
expected kind, and MIME accepts above the existing kind-scoped local picker.
A picker choice commits one complete AssetRef through the ordinary
`node.setValue` command. Retry matching makes the read-only
`POST /api/assets/guess` query and lists only candidates complete enough to
form the five-field AssetRef; nothing is auto-applied. Cancel, close, and Escape
leave the string untouched. Transport failures remain inline and do not close
the editor.

The Download section is deliberately disabled. The backend exposes no asset
acquisition contract: there is no provider metadata with license/size/digest,
writable destination mount selection, or approve/execute/progress endpoints.
Workflow-provided URLs are neither linked nor fetched. The existing guess route
matches names and paths only; it cannot recover a renamed asset by digest
because the unresolved import supplies no digest query.

Desktop file selection and canvas image ingress first ask the optional
`resolveDroppedFile(backendUrl, File)` bridge on a capability-confirmed managed
connection with `fileCapabilities(backendUrl).resolvePath === true`; folder
choice is a separate capability. A resolved mounted reference is used unchanged, reports the machine
and location with "no copy made", and does not change destination preferences.
Explicit refusal or a missing bridge permits the normal upload controls;
canvas copying still requires destination confirmation. Native resolution
errors remain visible without silently uploading. Cancelled or stale editor,
tab, graph, backend and project results cannot insert or start a copy. The
renderer never supplies or receives a native path through this operation.

Upload preserves the selected File as the request body: the editor passes that
exact object to `DinksterConnection.uploadAsset`, waits for success, and only then
commits a five-field AssetRef whose name, size, and mediaType come from the
File. Component and client tests pin object identity, bytes, metadata, and the
absence of a document write before upload success. The separate native browser
arm in `packages/e2e/tests/image-upload-byte-proof.spec.ts` uses a deterministic
valid PNG larger than 256 KiB and proves POST, vault GET, graph, export/reopen,
and Load Image -> Preview Image execution. The backend drains request chunks
to EOF and verifies stored content against its digest on reads and execution.
A single request-stream read does not guarantee EOF. No frontend truncation
workaround is part of this contract.

A typed ASSET whose semantic or MIME-derived browse kind is exactly
`media/image`, `media/audio`, or `media/video` uses the bounded media-ingest
route. This includes native `asset<VIDEO>` inputs without a
`sourceFilename` binding. `sourceFilename` declarations remain the
legacy classifier. The editor posts the original File bytes to
`/api/assets/media` with that media kind and a bounded display basename, then
adopts the returned canonical AssetRef verbatim. Model kinds and opaque assets
stay on generic `/api/assets` with a default 16 MiB limit. Browser File metadata does
not define stored metadata or a path. MIME constraints support exact media
types and wildcard families such as `image/*` and `video/*`; browse rows use
the same matching rules. Default upload caps are 256 MiB for images and 1 GiB
for audio and video. Browser tabs follow the running engine's advertised caps;
a top-level trusted editor that proves access to the engine's private loopback
listener omits default caps and limit wording. Saved per-kind caps still apply,
including to Desktop's authorized native copy. If proof fails, normal browser
caps apply. An operator can also enable No upload size limit. Only a missing native path or an
explicit unsupported-file/backend refusal permits byte fallback, which is
checked against the cap before sending. A size refusal names the file's size,
the kind's cap and the operator setting. `DinksterConnection`
passes the browser File directly to the browser transport as the request body,
using XMLHttpRequest for upload progress or fetch otherwise, without base64
conversion or a JavaScript byte copy; the browser owns request streaming. The
frontend does not add a resumable or chunk protocol. Legacy source-filename
`list<ASSET>` inputs upload sequentially and preserve selection order and
duplicate server refs. Cancel and mere dialog navigation do not commit.
`e2e/tests/w9-f8-media-upload.spec.ts` proves these rules with an isolated
route-mocked server.

A `data/latent` ASSET uses the existing classified `/api/assets/latent` route,
passes the selected File and owned AbortSignal, and adopts the returned
five-field AssetRef verbatim. It does not construct a latent reference from
browser metadata or use the generic digest-only upload path. Because browsers
do not reliably type `.latent` and `.safetensors` files, that classified route
validates their bytes instead of relying on the browser MIME value. The
surrounding picker changes presentation vocabulary only; `data/latent`,
`asset<comfy.LATENT>`, and the backend response remain the authority for kind,
compatibility, and stored identity.

Completed jobs may retain host-validated saved files as execution
artifacts. The client accepts at most 1024 exact
`{nodeId,digest,name,size,mediaType,virtualPath}` rows, each no larger than 1
GiB, and ignores the entire optional artifact field when any row is malformed.
A run stays in progress until the backend finishes publishing its results and
reports a terminal job state. Engine execution finishing alone does not make
recorded output values available. The persisted `job_state completed`
notification triggers one job read after a normal live run. The execution tracks
unknown artifact state separately from an authoritative empty list, and reconnect reconciliation retries completed
runs that have not received a valid artifacts field. Artifacts remain separate
from graph output descriptors, are associated with their runtime node ID, and
use that execution's backend asset URL. Saved images, videos, and audio then
enter the same in-node preview renderer as ordinary execution media. A
completed node's saved media takes precedence over its pass-through graph
output, and multiple saved files use the shared preview pager.

Grid mode uses browse-sized cards with a 4:3 thumbnail above a two-line asset
name and badges. Hovering the name reveals the complete name and virtual path.
When a mount omits `kind`, the browser derives a display kind from common
image, video, audio, and model filename extensions; unrecognized extensions
show no kind badge rather than an `unknown` placeholder. Image, audio, and video
MIME types also supply their unambiguous `media/*` compatibility family, so a
mounted image row without backend `kind` metadata remains visible and pickable
under a schema-declared `media/image` filter. The source, kind, and search
controls wrap as space narrows, while the grid has its own scroll region and the
paging, upload, cancel, and commit actions remain outside it.
On narrow dialogs the bounded collection content owns overflow, preventing a
tall asset tile from extending beneath the collection footer.

Selection arity follows the input's DECLARED type (typed-assets joint pin,
mirrored in `docs/promises.md`):

- `list<asset<T>>` or `list<ASSET>`: the editor multi-selects. Picks and
  uploads stage into a chip list (each chip has a labeled remove control);
  nothing commits until the footer commit button commits the staged selection
  as ONE array of AssetRef descriptors - N selections are N descriptors in a
  list literal, no new server surface. Cancel discards staged changes.
  Reopening the editor restores the committed selection.
- Every other declaration stays single-select with the same staging rule: a
  pick or a finished upload stages one descriptor into the selection panel
  (a new pick replaces it), and the footer commit button commits it and
  closes the dialog. Nothing commits from the list itself.
- `asset<list<T>>` deliberately stays single-select: its multi-ness comes from
  the decoder (one file producing many values), not from selection.
- The scalar merge arm of the pin (scalar `T` whose type is listed in the
  registry's `mergeableTypes`) multi-selects and stamps the asset list for the
  backend's registered terminal merge provider. Absent capability data never
  guesses mergeability and remains single-select.

The stored value for a multi-select input is an array of AssetRefs; the
compact canvas row shows the single name or an `N assets` count. The value
schema accepts arrays regardless of the declaration so a document always
loads; a cardinality mismatch surfaces as the backend's structural refusal at
submit, never a silently vanished value.

The selection panel's Remove action follows the same staging rule under both
arities: it stages an empty selection, and the footer commit then commits `[]`
under a list declaration or `null` under a scalar or scalar-merge declaration.
Cancel restores the stored value either way.

Multi-file uploads run sequentially and stop at the FIRST failed or refused
file - the error stays visible and later files never reach the server. The
editor is always a native modal; while a batch runs it additionally advertises
`data-dismiss-blocked`, prevents native Escape/close dismissal, and retains the
canvas host's capture guards as defense in depth. Global Escape is consumed;
outside pointerdowns, clicks, auxclicks (middle-click), double-clicks, and
contextmenus are swallowed entirely (they must not activate anything
underneath - clicking another widget would replace the editor with a fresh
mount and orphan the running batch, a lens switch would rebuild the scene
and close it, a middle-click would close the tab under it); keys whose event
path is outside the dialog are consumed too, so outside-focused shortcuts
(Delete, undo, the lens toggle) cannot change the document or scene behind
the block - EXCEPT that an outside Tab is not merely eaten: it pulls focus
back onto the first enabled control inside the blocked dialog, so a
keyboard-only user whose focus dropped to the body (the upload trigger disables
when the batch starts) can still reach Cancel; the footer commit and
selection-panel Remove controls plus the picker's own staging paths (click,
Enter) are
refused. Presses inside the dialog stay usable, and Cancel stays ENABLED as
the lock's escape hatch: it aborts the pending batch (the upload fetch
carries an AbortSignal), then closes with staging discarded and the stored
value untouched - so a server that never answers can never wedge the UI.
Editor unmount (a document/schema/scene rebuild tearing the dialog down) also
aborts the owned pending upload, not only Cancel - a stalled POST never
outlives its editor.
Everything unblocks when the batch settles. Without the host-level check the
guard would be dead code: the host sees those events before any editor-local
handler.
