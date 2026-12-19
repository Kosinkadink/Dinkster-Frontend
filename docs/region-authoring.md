# Region authoring

A Repeat region runs a subgraph more than once. It runs a fixed number of
rounds, or one round per item of the lists it repeats over, and can carry
state from one round into the next. Repeat is the only region kind; a document
whose region names any other kind fails to open with `doc.shape.invalid`.

The region contract belongs to the subgraph occurrence, not to its shared
definition. Two occurrences of one definition can therefore repeat differently.

## Make and edit a Repeat

Select one subgraph node and choose **Repeat** in its toolbox to turn
repetition on or off; with any other selection, **Repeat** first wraps the
selection in a subgraph. List-typed wires into the node become per-item
inputs, and without them the node repeats a count it shows on itself.

Marks on the node's pins set each boundary's role. An input gives one item of
its list per round or reaches every round whole; `binding` pairs several lists
by `zip` or `cross`. An output gathers one value per round (**Gather**), drops
rounds that gave nothing (**Compact**), joins list results (**Flatten**), or
keeps only the final round's value (**Last**). A state output names the input
it feeds in the next round. An until output stops the repetition when it is
true.

Gather and Compact both expose the same outer `list<T>` type, and a compact
region with no present outputs emits a typed empty list. Body execution
failures still fail the execution; Compact does not convert failures into
absence.

## Use the round index

The body's Inputs node includes a derived, read-only **Index** source. Connect
it to an `INT` input like any other canvas output. The connection is local to
that occurrence and compiles to the immediate round's zero-based
`$region.index`; it does not add a workflow input or alter the shared
definition boundary. Nested region bodies read their own index. Ordinary
subgraphs and the root graph do not show this source.

## Execution

Reachable Repeat occurrences compile to native region wire entries and submit
through the normal job API when the backend advertises the `regions` graph
feature. A backend without that capability refuses with
`compile.region.backendUnsupported`. A muted Repeat is skipped as a whole; a
bypassed one refuses with `compile.region.bypassUnsupported` because its list
outputs have no positional passthrough.

Repeat uses the backend's generic value transport, so it works with images,
latents, conditioning, masks, audio, video, assets, scalar values, and
pack-defined concrete types. Rounds without state can run concurrently, and
gathered results stay in round order. Rounds that carry state run in order.

Declared output nodes inside a region, including nested regions containing
output nodes, run in every round. A body that only saves values needs no
exported output. A region with neither an exported output nor a declared
output node is invalid.

Run details lists one row per round as soon as the round count is known; rows
move from waiting to running to completed on the backend's round events. Runs
keeps each image's runtime round, including nested paths, in its Details and
viewer.
