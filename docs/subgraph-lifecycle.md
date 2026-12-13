# Subgraph lifecycle actions

Dinkster exposes actions on the canvas to create an empty subgraph, create a
subgraph from a selection, and flatten a subgraph.
They use the same serializable lifecycle commands as undo, redo, and shared
sessions.

## Create an empty subgraph

Use **Create empty subgraph** from the canvas context menu or universal
search. Dinkster creates an empty definition and occurrence as one undoable
operation, then opens the new definition.

Drill-in waits for the final creation result. Refusal leaves navigation
unchanged. A delayed success does not move a tab that was closed, reopened,
retargeted to another session, or navigated elsewhere while creation was
pending. Switching tabs and returning also preserves the user's navigation.
Creation uses ordinary application dispatch, which selects retained admission
when its candidate requires it.

## Create a subgraph from a selection

Use **Create subgraph** in the selection toolbox when two or more nodes are
selected, or in a node, group, or reroute context menu, find **Create
subgraph from selection** in universal search, or press **Ctrl+Shift+E**.
Element-row menus such as widgets, pins, sections, nets, and links stay scoped to that element.
Extraction submits without a naming prompt. The definition uses
the shared collision-safe default (`New Subgraph`, then `New Subgraph 2`, and
so on). The created occurrence remains renameable later through the normal
node **Rename** action.

The gesture snapshots selected nodes, reroutes, and groups. A selected group includes every supported item spatially inside
the group at gesture time. Selecting the contents without selecting the
group does not move the group.

Selection waits for the final extraction result. After success, the new
occurrence is selected only if the original canvas, tab, session and
navigation are still current. Switching tabs and returning invalidates that
selection update. Refusal leaves the selection unchanged.

An input boundary attached to a reroute moves with that junction and its
complete selected fanout. Extraction remaps the boundary attachment while
retaining every internal link and relative position. A selection that splits
the junction from its schema-authority node or cuts a reroute link refuses
without changing the document. One-level flatten retains junctions and their
fanout, redirects incoming links to the copied dots, and copies promoted
values to every downstream consumer. Named-net deliveries to junctions become
ordinary links because named-net sinks are ports; other net sinks remain nets.
Enclosing input boundaries retain their remapped junction attachments.

The `boundary.addItem` and `boundary.setBinding` commands accept an explicit
`viaReroute` on input-side port bindings. It identifies the attachment while
`node` and `port` identify schema authority. Rebinding keeps the authored
reroute links untouched; repeating the same binding is a no-op. Junction
attachments cannot be output bindings, widget taps, or conditional forwarding.
An input may fan out to both direct ports and retained junctions through
`alsoBinds`, in authored order. Each junction keeps its own links and schema
authority; suppressing one occurrence delivery does not suppress the other
bindings or other occurrences.

## Flatten a subgraph

Select exactly one subgraph occurrence. Use **Flatten subgraph** in its
selection toolbox or context menu, which show it only for one selected
subgraph node, find **Flatten selected subgraph** in universal search, or
press **Ctrl+Shift+F**. Element-row menus such as widgets, pins, sections,
nets, and links stay scoped to that element. Dinkster removes that occurrence
and splices one copy of its body into the parent as one undoable operation.
Nested occurrences remain nested. Selection waits for final acceptance;
after success, the newly spliced body nodes are selected only in the
original current canvas, tab, session and navigation, using the same
ownership checks as extraction. Refusal leaves the selection unchanged. Extraction and flattening remap each concrete instance's stored list counts with the moved nodes and nested instances, leaving sibling counts and shared definition defaults independent. Flattening a counted node into the root writes its concrete count into that node's values. A count change invalidates a pending plan for the affected selection; undo and redo restore the corresponding count owners.

A promoted literal input transfers this occurrence's stored
value and controller mode to the fresh source, preserving explicit null. A
group, choice or type choice the occurrence shows whole moves onto the inner
node: the definition's members, then the occurrence's own, its pick and its
values, with wires following each member.
Missing overrides retain the definition's source state. Shared definitions
and sibling occurrences are unchanged. A connected input forwards its driver
to the source's consumers and output passthroughs; the copied literal remains
as dormant state, never as the target of an incoming link. Enclosing outputs
and named nets retain the driver where their endpoint model can represent it;
an unrepresentable structural producer refuses atomically.

Creating a subgraph and flattening are unavailable while execution owns the
tab. Creating a subgraph is unavailable for an empty semantic selection. Flatten is unavailable unless
the selection is exactly one resolvable subgraph occurrence.

## Refusals

Lifecycle operations fail closed. A refusal changes nothing and appears in
Problems with its stable code, human-readable message, and node or port
anchor when supplied. Codes such as `subgraph.flatten.regionUnsupported` are
not translated or renamed. Select the anchored Problems entry to navigate to
the affected node.

Region occurrences intentionally refuse one-level flatten because ordinary
nodes cannot preserve map, fold, or while semantics, and bypassed occurrences
refuse it because ordinary nodes have no equivalent passthrough. A muted
occurrence flattens to muted nodes.

## Remove unused definitions

Use **Manage subgraph definitions** from the application menu or universal
search. The dialog separates definitions reachable from the workflow root
from unreachable definitions left behind by flattening or deleting their last
occurrence. Each row exposes the definition name and exact ID, a text-labelled
reachability state, body-node and occurrence counts, related saved-item count,
and the names and IDs of direct nested definitions. Retained definitions stay
available in a separate disclosure for comparison.

The unreachable and retained lists are keyboard-focusable scroll regions with
selectable, wrapping text. The layout collapses its facts vertically at narrow
widths and keeps the dialog contained at high zoom. Sets larger than two rows
announce that every row is available by scrolling. Empty and unavailable states
are explicit. Planning is local and synchronous, so this surface has no loading
or disconnected state.

Confirmed cleanup removes the complete unreachable set in one undoable and
redoable command. It also removes the definitions' views, bookmarks, exposed
app controls, saved net positions, and mode-panel bindings. A checksum binds
the action to the reviewed dependency set; concurrent changes refuse as
`subgraph.cleanup.stalePlan` instead of deleting a newly used definition.
Definitions are never removed automatically during save.

When a selected node's widget-output tap feeds outside consumers, extraction
creates one typed subgraph output for that exact tap and rewrites the complete
fan-out through it. The binding survives save/load, nesting, flattening,
undo/redo, and boundary editing. The Boundary panel labels these endpoints as
**Widget output**.

Only static widget-backed inputs can supply this endpoint. Missing, ambiguous,
dynamic, or non-widget tap targets fail closed. Reroute output cuts remain
unsupported rather than being encoded as fake
ports.

## Browser proof status

`packages/e2e/tests/subgraph-lifecycle.spec.ts` covers create-empty, mixed node
and group extraction, extract and flatten undo/redo, nested drill-in,
post-success selection, region-flatten refusal, dependency-aware cleanup,
cleanup undo/redo, semantic reachability and impact rows, keyboard and text
selection, long-content overflow, wide/narrow/high-zoom containment, reduced
motion, widget-output boundary extraction, and the post-cleanup empty state.
