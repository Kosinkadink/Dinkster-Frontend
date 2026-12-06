# Match types and lists

## Built-in type vocabulary

Primitive socket ids are `INT`, `FLOAT`, `STRING`, `BOOLEAN`, and `COMBO`.
They are exact, case-sensitive identities, not aliases for `core.*` names.
NUMBER widgets bind to `INT` or `FLOAT`; STRING widgets bind to `STRING`.
COLOR widgets bind to `COLOR` or `STRING`, preserving the declared socket id
and exact string value. BOOLEAN and COMBO widgets bind to their respective socket ids.
MULTI_COMBO binds to `list<COMBO>`. Widget descriptors configure presentation
without changing the socket identity. Integer sockets preserve exact decimal
constraints outside JavaScript's safe-integer range; float constraints remain
JSON numbers. A widget on the wrong socket type is refused during registry
decoding rather than silently dropping the node's editor.

Other built-in socket ids also use bare uppercase names, including `ASSET`,
`SAVE_TARGET`, `REGION`, `CURVE`, `DETECTION`, `RESOURCE`, `VIDEO_DOCUMENT`,
`LAYERS`, `COMPOSITOR`, `MODEL3D`, and `SPLAT`. The backend's canonical
`builtin_types.py` module defines their spelling. Old `dinkster.*` type ids
are not aliases. Node ids retain their existing pack namespaces.

## Pin shapes

Dinkster distinguishes fixed types, match types, and `Any` directly on canvas:

| Pin | Meaning |
| --- | --- |
| Circle | Definite scalar value |
| Diamond | Definite list value |
| Diamond behind a smaller circle | Input that accepts either a scalar or a whole list: an unresolved match input, or any input declared with `accepts_list` whatever its matched type, including a subgraph input whose inner inputs all accept a list (on the subgraph node and in its Inputs panel) |
| Multi-color wedges | Every accepted member of a finite union or constrained match type |
| Solid dark ring | Standard border for fixed and match-type ports |
| Dashed dark ring | `Any`; the port accepts independently and never determines another port |

Finite unions paint one wedge for every member. Constrained match types use
the same member colors and standard dark border. Hovering a match pin,
or focusing it in the canvas scene navigator, enlarges every visible pin on
that node that shares its identity.

The circle is tangent to the square at all four side midpoints, so the combined
shape cannot be confused with a list diamond. Match-type outputs never use the
combined input shape. An unresolved output
shows its match identity; after inference it uses one definite circle or
diamond. Their tooltips name both the resolved type and the original accepted
set. A bare
match type stays neutral and is labelled by its identity; only true `Any`
uses the dashed wildcard ring.

Create List, Repeat Item, Select Value, Route Switch, and Route Gate use an
unconstrained match type for their generic value inputs. Connecting any port
can infer the shared type in either direction, including values connected from
widget output sockets. Disconnecting the determining link returns the ports to
their unresolved presentation. An unresolved graph remains editable;
incompatible connected constraints are reported instead of being coerced.

## List operations

- **Create List** joins scalars and lists of one matched type into a flat
  `list<T>`. Mixed kinds are refused, including after ComfyUI import.
- **Create Nested List** collects each supplied item as one element. A list
  supplied as an item stays nested.
- **Append to List** takes `list<T>` plus an ordered variadic family of `T`
  items and appends every supplied item as one element. List-valued items stay
  nested.
- **Concat Lists** explicitly concatenates lists by one level.

There is no implicit scalar-to-list promotion, list-to-scalar extraction, or
flattening. Use Create List, List Element, Append to List, or Concat Lists to
make the intended cardinality change visible in the graph.

Workflow import preserves generated map outputs across subgraph boundaries and
maps downstream scalar consumers explicitly, including save nodes. Dynamic
selectors remain owned by the mapped body rather than becoming element inputs.

## Positional tuples

Create Tuple preserves independently typed positions as one scalar value.
Tuple socket labels show each zero-based position and its type. Tuple Item
selects a position with a stored integer index; negative indices count from
the end. Connected indices, nonintegers and out-of-range positions are errors.
A tuple crossing a region or loop remains one value, not an execution list.

Workflow import retains native CreateList and GetItemFromList identities;
it does not turn a mixed ComfyUI CreateList into a tuple or wildcard list.
The official `video_wan_animate2.json` template carries an IMAGE and an INT
frame offset together through CreateList, so it cannot compile unchanged.
This is an [intentional compatibility difference](https://github.com/Kosinkadink/comfy-vibe-station/issues/1896#issuecomment-7417356118),
not a claim that the engine cannot transport independently typed list children.
