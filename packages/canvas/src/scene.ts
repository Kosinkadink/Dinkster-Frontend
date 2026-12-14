/**
 * Scene building: document graph + schemas + layout -> a plain,
 * JSON-friendly scene the renderer draws and tests snapshot. Derived, never
 * stored: rebuild on document change (current scale; retained/incremental updates
 * are the optimization path, behind this same shape).
 */

import {
  atomNamesOf,
  asLinkId,
  asNodeId,
  asPortId,
  asRerouteId,
  belongsToGroup,
  initialGroupMembership,
  remapGroupMembership,
  type GroupMembership,
  type GroupItemGeometry,
  type GroupGeometryRequest,
  boundaryBindingKey,
  buildBypassCandidates,
  buildGraphConnectivity,
  buildRerouteIndex,
  canonicalTypeIdOf,
  cardinalityOf,
  combineListCountFacts,
  companionSourcesOf,
  constructRowOf,
  DINKSTER_REGION_PSEUDO_NODE,
  defaultBoundaryLabels,
  diagnosticBlocksExecution,
  documentResolver,
  documentNodeResolver,
  documentPrimitiveResolver,
  estimatedListCountValues,
  findUpstreamSetting,
  primitiveOf,
  effectiveOccurrenceTopology,
  elabInputsOf,
  elabOutputsOf,
  elaborateInterface,
  EMPTY_CONNECTIVITY,
  formatReadOnlyValue,
  type ElaborateOptions,
  hasPreviewSurface,
  innerConstructAddress,
  inputsOf,
  isMathExpressionGrammar,
  isOccurrenceKeyWithin,
  isPortEndpoint,
  isRerouteRef,
  isWidgetTapRef,
  matchBypassInput,
  netSinkKey,
  netViewPositions,
  normalizedComboOptions,
  occurrenceKey,
  occurrenceDynamicView,
  occurrenceTypeSolver,
  outerConstructAddress,
  portAddressKey,
  portRefKey,
  regionBoundaryLabels,
  repeatPinChoices,
  resolveBoundaryRoute,
  resolveOccurrenceLinkEndpoint,
  resolveWidgetRepresentation,
  rerouteInputTargets,
  outputsOf,
  allRowsOf,
  samePortRef,
  solveGraphTypes,
  subgraphDefIdOf,
  traceEndpoint,
  traceEndpointAll,
  typeExprFromTypeId,
  missingInputValue,
  valueKeyOf,
  type BoundaryItem,
  type BoundaryPositionResolver,
  type CommandInvocation,
  type Connectivity,
  type Diagnostic,
  type DynamicPortState,
  type ElaboratedInterface,
  type EffectiveLinkIdentity,
  type GraphDef,
  type GraphDefId,
  type Json,
  type LinkEndpoint,
  type ListCountFact,
  type LookupCallSpec,
  type MaterializeFrame,
  type NodeData,
  type NodeId,
  type NodeProgress,
  type NodeSchema,
  type OccurrenceLinkEndpoint,
  type OccurrenceRef,
  type OccurrenceSolveOptions,
  oncePerGraph,
  type DocumentPrimitiveResolver,
  type OuterSource,
  type SolveKeep,
  wireTouchedNodes,
  wireGroupsOf,
  type PortRef,
  type RegionContract,
  type RerouteTrace,
  type SchemaResolver,
  type UpstreamSetting,
  isUpstreamSpec,
  type TypeExpr,
  type VirtualNodeRenderModel,
  type WidgetSpec,
  type WorkflowDocument,
  noteWork,
  uncounted,
} from "@dinkster/core";
import {
  connectedPortKey,
  insetRowStack,
  layoutBoundaryNode,
  REGION_INDEX_SLOT,
  REGION_UNTIL_SLOT,
  TITLE_START,
  layoutNode,
  memberSpans,
  withCompactPreviewRegion,
  type BoundarySlotInfo,
  type LayoutRow,
  type NodeLayout,
  type PinLayout,
  type SizeOverride,
  type TextMeasurer,
  type WidgetMeasure,
} from "./layout.js";
import {
  IN_NODE_EDITORS,
  canvasPaintTokens,
  type DesignTokens,
} from "./tokens.js";
import { boundaryItems } from "@dinkster/core";
import { subgraphOccurrenceCounts, titleBadgeWidth } from "./badges.js";

interface PositionedSceneCacheEntry {
  readonly graph: GraphDef;
  readonly graphSnapshot: Readonly<Record<string, unknown>>;
  readonly graphs: WorkflowDocument["graphs"];
  readonly documentExt: WorkflowDocument["ext"];
  readonly view: WorkflowDocument["view"]["graphs"][string];
  readonly seedControllerEnabled: boolean | undefined;
  readonly buttonNoticeHeights: BuildSceneInput["buttonNoticeHeights"];
  readonly tokens: DesignTokens;
  readonly measure: TextMeasurer;
  readonly widgetMeasure: WidgetMeasure;
  readonly generation: unknown;
  readonly editorControls: BuildSceneInput["editorControls"];
  readonly fieldStatus: BuildSceneInput["fieldStatus"];
  readonly scene: Scene;
}

const positionedSceneCache = new WeakMap<GraphDef, PositionedSceneCacheEntry>();
const frameSceneInputs = new WeakMap<
  NonNullable<SceneNode["frame"]>,
  () => BuildSceneInput
>();
const replacementTypesByInterface = new WeakMap<
  ElaboratedInterface,
  (port: string, replaceBinding: boolean) => TypeExpr | undefined
>();

export const scopedSceneId = (
  frameId: string,
  kind: string,
  id: string,
): string => JSON.stringify(["frame", frameId, kind, id]);

/** Reattach host capabilities to frame geometry received from a worker. */
export function retainFrameSceneInput(
  scene: Scene,
  input: () => BuildSceneInput,
): void {
  for (const node of scene.nodes)
    if (node.frame !== undefined && node.source === undefined)
      frameSceneInputs.set(node.frame, input);
}

/** Moving a displayed frame preserves its boundary-growth capabilities. */
export function moveFrameOrigin(
  frame: NonNullable<SceneNode["frame"]>,
  dx: number,
  dy: number,
): NonNullable<SceneNode["frame"]> {
  const moved = {
    ...frame,
    offsetX: frame.offsetX + dx,
    offsetY: frame.offsetY + dy,
  };
  const input = frameSceneInputs.get(frame);
  if (input !== undefined) frameSceneInputs.set(moved, input);
  return moved;
}

/**
 * The socket stays occupied, but its current driver does not constrain the replacement wire.
 * Answered only where the scene was built: each answer can solve the graph again, so nothing
 * works these out ahead of the wire that needs one.
 */
export function replacementInputType(
  node: SceneNode,
  port: string,
  replaceBinding = false,
): TypeExpr | undefined {
  return (
    node.elaborated &&
    replacementTypesByInterface.get(node.elaborated)?.(port, replaceBinding)
  );
}

const snapshotGraph = (graph: GraphDef): Readonly<Record<string, unknown>> =>
  Object.fromEntries(
    Object.entries(graph).map(([key, value]) => [
      key,
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? { ...value }
        : value,
    ]),
  );

const graphMatchesSnapshot = (
  snapshot: Readonly<Record<string, unknown>>,
  graph: GraphDef,
): boolean => {
  const current = graph as unknown as Readonly<Record<string, unknown>>;
  const keys = Object.keys(current);
  if (Object.keys(snapshot).length !== keys.length) return false;
  return keys.every((key) => {
    const previous = snapshot[key];
    const next = current[key];
    if (
      typeof previous !== "object" ||
      previous === null ||
      Array.isArray(previous) ||
      typeof next !== "object" ||
      next === null ||
      Array.isArray(next)
    )
      return previous === next;
    const previousRecord = previous as Readonly<Record<string, unknown>>;
    const nextRecord = next as Readonly<Record<string, unknown>>;
    const nestedKeys = Object.keys(nextRecord);
    return (
      Object.keys(previousRecord).length === nestedKeys.length &&
      nestedKeys.every(
        (nestedKey) => previousRecord[nestedKey] === nextRecord[nestedKey],
      )
    );
  });
};

const onlyNodePositionsChanged = (
  previous: WorkflowDocument["view"]["graphs"][string],
  next: WorkflowDocument["view"]["graphs"][string],
): boolean => {
  if (
    previous === undefined ||
    next === undefined ||
    previous.reroutes !== next.reroutes ||
    previous.collapsedNets !== next.collapsedNets ||
    previous.guideNets !== next.guideNets ||
    previous.boundary !== next.boundary ||
    previous.inputsPanel !== next.inputsPanel ||
    previous.ext !== next.ext
  )
    return false;
  const previousIds = Object.keys(previous.nodes);
  const nextIds = Object.keys(next.nodes);
  if (
    previousIds.length !== nextIds.length ||
    previousIds.some((id) => next.nodes[id] === undefined)
  )
    return false;
  return previousIds.every((id) => {
    const before = previous.nodes[id]!;
    const after = next.nodes[id]!;
    return (
      before === after ||
      (before.size === after.size &&
        before.collapsed === after.collapsed &&
        before.views === after.views &&
        before.textLines === after.textLines &&
        before.previewFolded === after.previewFolded &&
        before.minimizedPreviewOpen === after.minimizedPreviewOpen &&
        before.sections === after.sections &&
        before.editors === after.editors &&
        before.pictureHeights === after.pictureHeights &&
        before.color === after.color &&
        before.ext === after.ext)
    );
  });
};

const repositionScene = (
  scene: Scene,
  graph: GraphDef,
  view: NonNullable<WorkflowDocument["view"]["graphs"][string]>,
): Scene => {
  let fallbackY = 0;
  const positions = new Map<string, { readonly x: number; readonly y: number }>(
    Object.values(graph.nodes).map((node) => {
      const position = view.nodes[node.id]?.position ?? {
        x: canvasPaintTokens.scene.nodeFallbackX,
        y: (fallbackY += canvasPaintTokens.scene.nodeFallbackStepY),
      };
      return [node.id, position] as const;
    }),
  );
  const deltas = new Map<string, { x: number; y: number }>();
  const nodes = scene.nodes.map((node) => {
    const position = positions.get(node.id);
    if (
      position === undefined ||
      (position.x === node.x && position.y === node.y)
    )
      return node;
    deltas.set(node.id, { x: position.x - node.x, y: position.y - node.y });
    return { ...node, x: position.x, y: position.y };
  });
  const groups: SceneGroup[] = Object.values(view.groups ?? {}).map((g) => ({
    id: g.id,
    title: g.title,
    x: g.bounds.x,
    y: g.bounds.y,
    width: g.bounds.width,
    height: g.bounds.height,
    ...(g.color !== undefined ? { color: g.color } : {}),
  }));
  const groupsChanged =
    groups.length !== scene.groups.length ||
    groups.some((group, index) => !structuralEqual(group, scene.groups[index]));
  const membershipChanged = scene.groupMembership !== view.groupMembership;
  if (deltas.size === 0 && !groupsChanged && !membershipChanged) return scene;
  const endDelta = (end: SceneLinkEnd) =>
    end.kind === "port" || end.kind === "widgetTap"
      ? deltas.get(end.node)
      : undefined;
  const links =
    deltas.size === 0
      ? scene.links
      : scene.links.map((link) => {
          const from = endDelta(link.from);
          const to = endDelta(link.to);
          return from === undefined && to === undefined
            ? link
            : {
                ...link,
                x1: link.x1 + (from?.x ?? 0),
                y1: link.y1 + (from?.y ?? 0),
                x2: link.x2 + (to?.x ?? 0),
                y2: link.y2 + (to?.y ?? 0),
              };
        });
  const netStubs =
    deltas.size === 0
      ? scene.netStubs
      : scene.netStubs.map((stub) => {
          const delta = deltas.get(stub.nodeId);
          if (delta === undefined) return stub;
          return {
            ...stub,
            pinX: stub.pinX + delta.x,
            pinY: stub.pinY + delta.y,
            x: stub.x + (stub.authoredAbsolute === true ? 0 : delta.x),
            y: stub.y + (stub.authoredAbsolute === true ? 0 : delta.y),
          };
        });
  const { groupMembership: _previousMembership, ...restScene } = scene;
  return {
    ...restScene,
    nodes,
    links,
    netStubs,
    groups: groupsChanged ? groups : scene.groups,
    ...(view.groupMembership === undefined
      ? {}
      : { groupMembership: view.groupMembership }),
  };
};

const matchVariableOf = (type: TypeExpr): string | undefined => {
  let element = type;
  while (
    element.kind === "list" ||
    element.kind === "asset" ||
    element.kind === "stream"
  )
    element = element.element;
  return element.kind === "variable" ? element.templateId : undefined;
};

const displayWithBindings = (
  type: TypeExpr,
  bindings: ReadonlyMap<string, TypeExpr>,
): TypeExpr => {
  if (type.kind === "variable") return bindings.get(type.templateId) ?? type;
  if (type.kind === "list" || type.kind === "asset" || type.kind === "stream") {
    const element = displayWithBindings(type.element, bindings);
    return element === type.element ? type : { ...type, element };
  }
  return type;
};

const matchConstraintOf = (type: TypeExpr): TypeExpr | undefined => {
  let element = type;
  while (
    element.kind === "list" ||
    element.kind === "asset" ||
    element.kind === "stream"
  )
    element = element.element;
  return element.kind === "variable" &&
    element.allowedTypes !== undefined &&
    element.allowedTypes.length > 0
    ? type
    : undefined;
};

const sameTypeExpr = (left: TypeExpr, right: TypeExpr): boolean => {
  if (left.kind !== right.kind) return false;
  switch (left.kind) {
    case "concrete":
      return left.name === (right as typeof left).name;
    case "record": {
      const other = right as typeof left;
      return (
        left.name === other.name &&
        left.displayName === other.displayName &&
        left.fields.length === other.fields.length &&
        left.fields.every((field, index) => {
          const found = other.fields[index]!;
          return (
            field.id === found.id &&
            field.name === found.name &&
            field.displayName === found.displayName &&
            field.optional === found.optional &&
            sameTypeExpr(field.type, found.type)
          );
        })
      );
    }
    case "record_field":
      return (
        left.input === (right as typeof left).input &&
        left.index === (right as typeof left).index
      );
    case "union": {
      const names = (right as typeof left).names;
      return (
        left.names.length === names.length &&
        left.names.every((name, index) => name === names[index])
      );
    }
    case "wildcard":
      return true;
    case "tuple":
      return (
        left.elements.length === (right as typeof left).elements.length &&
        left.elements.every((element, index) =>
          sameTypeExpr(element, (right as typeof left).elements[index]!),
        )
      );
    case "tuple_element": {
      const other = right as typeof left;
      return (
        left.input === other.input &&
        left.index === other.index &&
        (left.element === undefined
          ? other.element === undefined
          : other.element !== undefined &&
            sameTypeExpr(left.element, other.element))
      );
    }
    case "variable": {
      const other = right as typeof left;
      const leftAllowed = left.allowedTypes ?? [];
      const rightAllowed = other.allowedTypes ?? [];
      return (
        left.templateId === other.templateId &&
        leftAllowed.length === rightAllowed.length &&
        leftAllowed.every((type, index) =>
          sameTypeExpr(type, rightAllowed[index]!),
        )
      );
    }
    case "list":
    case "asset":
    case "stream":
      return sameTypeExpr(left.element, (right as typeof left).element);
  }
};

/** Whether a node's preview shows only its caption row. */
export function previewFoldedOf(node: SceneNode): boolean {
  return node.layout.minimized === true
    ? node.minimizedPreviewOpen !== true
    : node.previewFolded === true;
}

const paintOrders = new WeakMap<
  Scene,
  {
    nodes: readonly SceneNode[];
    ranks: ReadonlyMap<string, number>;
    hasFrames: boolean;
  }
>();

/** A frame's descendants paint immediately above it, before its next sibling. */
export function scenePaintOrder(scene: Scene): {
  nodes: readonly SceneNode[];
  ranks: ReadonlyMap<string, number>;
  hasFrames: boolean;
} {
  const cached = paintOrders.get(scene);
  if (cached !== undefined) return cached;
  const children = new Map<string | undefined, SceneNode[]>();
  for (const node of scene.nodes) {
    const owner = node.source?.frameId;
    const siblings = children.get(owner) ?? [];
    siblings.push(node);
    children.set(owner, siblings);
  }
  const nodes: SceneNode[] = [];
  const visit = (owner?: string): void => {
    for (const node of children.get(owner) ?? []) {
      nodes.push(node);
      if (node.frame !== undefined) visit(node.id);
    }
  };
  visit();
  const order = {
    nodes,
    ranks: new Map(nodes.map((node, index) => [node.id, index + 1])),
    hasFrames: nodes.some((node) => node.frame !== undefined),
  };
  paintOrders.set(scene, order);
  return order;
}

/** Opaque bodies above a frame hide its contents and pointer targets together. */
export function frameContentOccludedAt(
  scene: Scene,
  frameId: string | undefined,
  x: number,
  y: number,
): boolean {
  const order = scenePaintOrder(scene);
  if (!order.hasFrames) return false;
  const rank = frameId === undefined ? 0 : (order.ranks.get(frameId) ?? 0);
  return order.nodes.some(
    (node) =>
      (order.ranks.get(node.id) ?? 0) > rank &&
      (frameId !== undefined ||
        node.frame !== undefined ||
        node.source !== undefined) &&
      x >= node.x &&
      x <= node.x + node.layout.width &&
      y >= node.y &&
      y <= node.y + node.layout.height,
  );
}

/** Frame overlap uses the same sibling order as ordinary nodes. */
export function frameOccludedAt(
  scene: Scene,
  target: SceneNode,
  x: number,
  y: number,
): boolean {
  const order = scenePaintOrder(scene);
  if (!order.hasFrames || !order.ranks.has(target.id)) return false;
  const rank = order.ranks.get(target.id) ?? 0;
  return order.nodes.some(
    (node) =>
      (order.ranks.get(node.id) ?? 0) > rank &&
      (target.frame !== undefined ||
        target.source !== undefined ||
        node.frame !== undefined ||
        node.source !== undefined) &&
      x >= node.x &&
      x <= node.x + node.layout.width &&
      y >= node.y &&
      y <= node.y + node.layout.height,
  );
}

export interface SceneNode {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  /** An inner node's document address; the scene id distinguishes repeated uses. */
  readonly source?: {
    readonly graphId: string;
    readonly nodeId: string;
    readonly instancePath: readonly string[];
    readonly frameId: string;
    readonly offsetX: number;
    readonly offsetY: number;
  };
  /** An opened subgraph keeps its node identity and owns the projected body. */
  readonly frame?: {
    readonly graphId: string;
    readonly instancePath: readonly string[];
    readonly depth: number;
    readonly offsetX: number;
    readonly offsetY: number;
    readonly stripHeight: number;
    readonly occurrence?: Scene["occurrence"];
    readonly headerExtra?: number;
    readonly header?: {
      readonly x: number;
      readonly width: number;
      readonly stripWidth: number;
    };
    readonly wallPadding?: { readonly left: number; readonly right: number };
    readonly padding?: {
      readonly x: number;
      readonly y: number;
      readonly bottom?: number;
    };
  };
  readonly layout: NodeLayout;
  readonly node: NodeData;
  readonly virtual?: VirtualNodeRenderModel;
  /** Full effective interface, including inputs hidden by presentation state. */
  readonly elaborated?: ElaboratedInterface;
  /**
   * Every field row of a minimized node or of a node with a folded section,
   * laid out open with its sections unfolded, so a problem on a field the
   * node does not show still reaches its tab. Absent when layout shows them all.
   */
  readonly fieldRows?: readonly LayoutRow[];
  /** Schema declares live previews or an output intended for preview. */
  readonly previewCapable?: true;
  /** Resolved output kind, including a Preview node's connected type. */
  readonly previewType?: TypeExpr;
  /** The declared preview output can take more than one kind. */
  readonly previewKindInTitle?: true;
  /** A declared body editor is the open node's preview. */
  readonly previewInBody?: true;
  /** False forbids a separate Preview region, including minimized result strips. */
  readonly previewSection?: false;
  /** Declared final preview is sound rather than a picture. */
  readonly audioPreview?: true;
  /** A video player reserves room for its file field and transport. */
  readonly videoPreview?: true;
  /** Declared final preview is text rather than a picture. */
  readonly textPreview?: true;
  /** An expression result reserves one text row even before its value is known. */
  readonly textResultRow?: true;
  /** The open node's preview is folded to its caption row. */
  readonly previewFolded?: true;
  /** A minimized node's preview was opened by its caption; minimized previews start folded. */
  readonly minimizedPreviewOpen?: true;
  /** Optional user-selected identity color projected from node view state. */
  readonly color?: string;
  /** '#<defId>' instance nodes get the subgraph badge. */
  readonly isSubgraph: boolean;
  /** Presentation-only projection of an occurrence-local repetition contract. */
  readonly regionKind?: "map" | "fold" | "while" | "repeat";
  /** Set when the document resolver has no schema for the node type. */
  readonly unrecognized?: true;
  /** Set when the node's schema could not be resolved (rendered as an error shell). */
  readonly missingSchema?: boolean;
  /** Set instead of the two marks above while no node definitions are held yet. */
  readonly schemaPending?: true;
}

/**
 * A boundary pseudo-node: the node-like Inputs/Outputs panel shown while
 * editing a subgraph definition. DERIVED from GraphDef.boundary every build
 * (never NodeData, never stored); only its position persists, in
 * GraphViewState.boundary. Pin portId = boundary item id.
 */
export interface SceneBoundaryNode {
  readonly side: "inputs" | "outputs";
  readonly x: number;
  readonly y: number;
  readonly layout: NodeLayout;
  /**
   * Boundary panel with field rows: the values they show, keyed by boundary
   * item id as on the subgraph node outside. They are the values of the
   * subgraph node the editor came in through, or the defaults a new
   * subgraph node starts with when it came in through none. Each row's
   * `familyOwner` names the node and value key an edit writes.
   */
  readonly fields?: {
    readonly node: NodeData;
    readonly elaborated?: ElaboratedInterface;
    /** Rows wired outside the subgraph: dimmed and not editable, with the arriving value when the document fixes it. */
    readonly wired: Readonly<Record<string, { readonly value?: Json }>>;
    /** Boundary item id -> value key of its first row, the one its pin and wire belong to. */
    readonly heads: Readonly<Record<string, string>>;
  };
}

/** A boundary panel as a node face, so its field rows hit, paint and edit as a node's do. */
export function boundaryFieldNode(
  bnode: SceneBoundaryNode,
): SceneNode | undefined {
  if (bnode.fields === undefined) return undefined;
  return {
    id: boundarySceneId(bnode.side),
    x: bnode.x,
    y: bnode.y,
    layout: bnode.layout,
    node: bnode.fields.node,
    ...(bnode.fields.elaborated === undefined
      ? {}
      : { elaborated: bnode.fields.elaborated }),
    isSubgraph: true,
  };
}

/**
 * Tagged scene identity of a boundary pseudo-node for drag-offset maps.
 * Pseudo-nodes live in their own scene array (never scene.nodes), so this
 * id can NEVER collide with document node ids in hit paths; the offset map
 * is the only shared keyspace and the '@boundary:' tag keeps it distinct.
 */
export const boundarySceneId = (side: "inputs" | "outputs"): string =>
  `@boundary:${side}`;

/** One end of a scene noodle: a node port pin, a widget tap, a reroute junction, or a boundary pseudo-node pin. */
export type SceneLinkEnd =
  | {
      readonly kind: "port";
      readonly node: string;
      readonly port: string;
    }
  | { readonly kind: "reroute"; readonly reroute: string }
  | {
      readonly kind: "widgetTap";
      readonly node: string;
      readonly input: string;
    }
  /** A boundary pseudo-node pin; `item` is the boundary item id (opaque - never split). */
  | {
      readonly kind: "boundary";
      readonly side: "inputs" | "outputs";
      readonly item: string;
      readonly port?: string;
    };

export const netDeliveryLinkId = (netId: string, sinkIndex: number): string =>
  `${netId}:${sinkIndex}`;

/** The scene id a link end rides during drags (node, reroute, or boundary pseudo-node id). */
export const sceneEndId = (end: SceneLinkEnd): string =>
  end.kind === "port"
    ? end.node
    : end.kind === "reroute"
      ? end.reroute
      : end.kind === "widgetTap"
        ? end.node
        : boundarySceneId(end.side);

export interface SceneLink {
  readonly id: string;
  readonly source?: {
    readonly graphId: string;
    readonly id: string;
    readonly frameId: string;
    readonly offsetX: number;
    readonly offsetY: number;
  };
  readonly from: SceneLinkEnd;
  readonly to: SceneLinkEnd;
  /** Absolute endpoint coordinates (source pin -> target pin). */
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  /** Declared endpoint types, retained for link-splice search. */
  readonly fromType?: TypeExpr;
  readonly toType?: TypeExpr;
  /** Exact item count for a list wire; absent means unknown, not empty. */
  readonly listCount?: number;
  /** Count and provenance held by the host; estimates never become exact counts. */
  readonly listCountFact?: ListCountFact;
  /** Concrete type name driving link color, when statically known. */
  readonly typeName?: string;
  /**
   * The traced producer declares an optional output: this value may
   * deliberately not exist at runtime. Rendered distinctly (dashed), and
   * DISTINCT from error/conflict styling - maybe-absent is normal.
   */
  readonly maybeAbsent?: true;
  /** A retained endpoint cannot deliver: its wire stays dimmed and dashed. */
  readonly dimmed?: true;
  /** The traced producer is a muted node: the wire is drawn faded like that node. */
  readonly sourceMuted?: true;
  /**
   * Set when this noodle renders a named-net fan-out rather than a document
   * link. Its `id` is synthetic (`netId:index`); deletion must go through
   * net commands with the sink PortRef (its `to` is always a port), never
   * link commands.
   */
  readonly netId?: string;
  /**
   * The solver PROVED this edge's endpoint types incompatible. 'unknown'
   * verdicts (generic or wildcard endpoints) deliberately do not mark:
   * uncertainty is normal, only demonstrated conflict earns problem paint.
   */
  readonly mismatch?: true;
  /** Strongest problem attributed to a mismatching edge. */
  readonly mismatchKind?: "error" | "warning";
  /** Solver diagnostics attributed to this proven-mismatch noodle. */
  readonly diagnostics?: readonly Diagnostic[];
  /** The net's user-facing name (drawn as a midpoint label). */
  readonly netName?: string;
  /** Measured name geometry, shared by paint, hit testing and inline rename. */
  readonly netNameSize?: { readonly width: number; readonly height: number };
  /**
   * Collapsed-net noodle: the connection is real and participates in every
   * connectivity decision (pin styling, widget suppression, gestures,
   * occupancy), but it is never painted, hit-tested, or shown in the
   * minimap. Collapsing a net is purely visual.
   */
  readonly hidden?: true;
  /** A wireless boundary binding carries ownership, not a read-only wire. */
  readonly drivesValue?: false;
  /**
   * Set when this noodle renders a boundary BINDING rather than a document
   * link (its `id` is synthetic). Exposure edits go through boundary
   * commands, never link commands, so these are not link hit targets.
   */
  readonly boundary?: true;
  /** Authored attachment, retained when its visible anchor is a junction. */
  readonly boundaryBinding?: BoundaryItem["binds"];
  /** Whole boundary item owning a frame wire drawn at one of its member pins. */
  readonly boundaryItem?: string;
  /** Concrete target input -> Inputs panel row for this construct binding. */
  readonly boundaryFields?: Readonly<Record<string, string>>;
  /** Effective owner identity used by drilled occurrence gestures. */
  readonly effectiveIdentity?: EffectiveLinkIdentity;
  /** Every delivery represented by a coincident projected boundary alias. */
  readonly effectiveIdentities?: readonly EffectiveLinkIdentity[];
}

export function netNameRect(
  link: SceneLink,
  size = link.netNameSize,
): { x: number; y: number; width: number; height: number } | undefined {
  if (size === undefined) return undefined;
  const width = size.width + canvasPaintTokens.link.namePaddingX * 2;
  const height = size.height + canvasPaintTokens.link.namePaddingY * 2;
  return {
    x: (link.x1 + link.x2 - width) / 2,
    y: (link.y1 + link.y2 - height) / 2,
    width,
    height,
  };
}

export type OccurrenceLinkIntention =
  | {
      readonly kind: "connect";
      readonly owner: OccurrenceRef;
      readonly bodyGraph: GraphDefId;
      readonly from: OccurrenceLinkEndpoint;
      readonly to: OccurrenceLinkEndpoint;
    }
  | {
      readonly kind: "disconnect" | "restore";
      readonly owner: OccurrenceRef;
      readonly bodyGraph: GraphDefId;
      readonly link: EffectiveLinkIdentity;
    }
  | {
      readonly kind: "rewire";
      readonly owner: OccurrenceRef;
      readonly bodyGraph: GraphDefId;
      readonly link: EffectiveLinkIdentity;
      readonly to: OccurrenceLinkEndpoint;
    }
  | {
      readonly kind: "rewireSource";
      readonly owner: OccurrenceRef;
      readonly bodyGraph: GraphDefId;
      readonly links: readonly EffectiveLinkIdentity[];
      readonly from: OccurrenceLinkEndpoint;
    };

export interface OccurrenceMutationPlanner {
  planOccurrenceLinkMutation(
    document: WorkflowDocument,
    resolver: SchemaResolver,
    intention: OccurrenceLinkIntention,
  ):
    | { readonly ok: true; readonly invocation: CommandInvocation }
    | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };
}

/**
 * A reroute junction: a draggable dot noodles pass through. Topology lives in
 * the document (`GraphDef.reroutes` + link endpoints); this carries geometry
 * and the traced effective type for coloring.
 */
export interface SceneReroute {
  readonly id: string;
  readonly occurrenceOwner?: OccurrenceRef;
  readonly source?: {
    readonly graphId: string;
    readonly id: string;
    readonly frameId: string;
    readonly offsetX: number;
    readonly offsetY: number;
  };
  /** Center, world coords. */
  readonly x: number;
  readonly y: number;
  /** Concrete type traced from the driving output, when statically known. */
  readonly typeName?: string;
  /** The driving field or output is kept only for its existing wire. */
  readonly dimmed?: true;
  /** Every effective producer is muted, using the same trace as the wire. */
  readonly sourceMuted?: true;
}

/** Reroute dot radius (world units). A deliberately large junction: easy to grab, reads as a station on the noodle. */
export const REROUTE_RADIUS = canvasPaintTokens.reroute.radius;

/**
 * Ghost socket geometry for a HOVERED reroute: an input socket floats left
 * of the dot and an output socket right of it, advertising that links can
 * be pulled out of (or into) the junction without the undiscoverable
 * Alt+drag. One constant pair shared by renderer AND hit testing so the
 * painted circle and its grab region can never drift apart.
 */
export const REROUTE_SOCKET_OFFSET =
  REROUTE_RADIUS + canvasPaintTokens.reroute.socketGap;
export const REROUTE_SOCKET_RADIUS = canvasPaintTokens.reroute.socketRadius;

/**
 * A collapsed net's endpoint tag: drawn beside the pin instead of noodles.
 * Geometry is precomputed here (the scene has the measurer) so drawing and
 * hit-testing agree without re-measuring text.
 */
export interface SceneNetStub {
  readonly id: string;
  readonly netId: string;
  readonly name: string;
  readonly role: "source" | "sink";
  /** Solver-proven mismatch for this sink, or any sink for a source tag. */
  readonly mismatch?: true;
  readonly mismatchKind?: "error" | "warning";
  readonly nodeId: string;
  readonly portId: string;
  /** Pin center the tag points at, world coords. */
  readonly pinX: number;
  readonly pinY: number;
  /** Tag rect, world coords. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** True when x/y came from advisory dinkster.netViews geometry. */
  readonly authored?: true;
  /**
   * True when that geometry is the retired absolute form (owning node had no
   * stored position when it was written): the tag renders where it was saved
   * and does not follow the node. Offset-authored and unauthored tags follow.
   */
  readonly authoredAbsolute?: true;
  /** Concrete type name driving tag color, when statically known. */
  readonly typeName?: string;
}

/** Gap between a node edge and its net stub tags. */
export const NET_STUB_GAP = canvasPaintTokens.net.gap;
export const NET_STUB_HEIGHT = canvasPaintTokens.net.height;
export const NET_STUB_PAD_X = canvasPaintTokens.net.paddingX;

export const netStubId = (
  netId: string,
  role: "source" | "sink",
  ref: PortRef,
): string => JSON.stringify(["netView", netId, role, ref.node, ref.port]);

/** A visual group rectangle, separate from its persisted membership. */
export interface SceneGroup {
  readonly id: string;
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly color?: string;
  readonly source?: {
    readonly graphId: string;
    readonly id: string;
    readonly frameId: string;
    readonly offsetX: number;
    readonly offsetY: number;
  };
}

/** Height of a group's title band (world units): drag handle + hit target. */
export const GROUP_HEADER_HEIGHT = canvasPaintTokens.group.headerHeight;

export interface Scene {
  readonly graphId: string;
  /** The same pinned catalog authority used to validate this graph's wires. */
  readonly typeAcceptance?: import("@dinkster/core").TypeAcceptance;
  readonly nodes: readonly SceneNode[];
  readonly links: readonly SceneLink[];
  readonly reroutes: readonly SceneReroute[];
  readonly netStubs: readonly SceneNetStub[];
  readonly groups: readonly SceneGroup[];
  readonly groupMembership?: GroupMembership;
  /** Boundary pseudo-nodes (subgraph definitions only; empty elsewhere). */
  readonly boundaryNodes: readonly SceneBoundaryNode[];
  /**
   * Solver diagnostics for THIS graph (type mismatches, stale DynamicSlot
   * specializations, ...). Derived state, replaced wholesale on every scene
   * build - consumers must present it as live status, never append it to an
   * event log, or every rebuild would duplicate entries.
   */
  readonly diagnostics: readonly Diagnostic[];
  readonly occurrence?: {
    readonly owner: OccurrenceRef;
    readonly bodyGraph: GraphDefId;
    readonly parentGraph?: GraphDefId;
    readonly region?: RegionContract;
    readonly suppressedInputs?: readonly Extract<
      EffectiveLinkIdentity,
      { kind: "parentLeg" }
    >[];
  };
}

/** Full rendered bounds used when creating a group or explicitly dropping an item. */
export function groupItemGeometry(scene: Scene): GroupItemGeometry[] {
  return [
    ...scene.nodes.map((node) => ({
      kind: "nodes" as const,
      id: node.id,
      x: node.x,
      y: node.y,
      width: node.layout.width,
      height: node.layout.height,
    })),
    ...scene.reroutes.map((item) => ({
      kind: "reroutes" as const,
      id: item.id,
      x: item.x,
      y: item.y,
      width: 0,
      height: 0,
    })),
    ...scene.boundaryNodes.map((node) => ({
      kind: "boundary" as const,
      id: node.side,
      x: node.x,
      y: node.y,
      width: node.layout.width,
      height: node.layout.height,
    })),
    ...scene.groups.map((group) => ({ kind: "groups" as const, ...group })),
  ];
}

const membershipOf = (scene: Scene): GroupMembership =>
  scene.groupMembership ??
  (scene.groups.length === 0
    ? initialGroupMembership([])
    : initialGroupMembership(groupItemGeometry(scene)));

/** Persisted descendants, not nodes a moving group happens to cover. */
export function nodesInGroup(scene: Scene, group: SceneGroup): string[] {
  const membership = membershipOf(scene);
  return scene.nodes
    .filter((node) => belongsToGroup(membership, "nodes", node.id, group.id))
    .map((node) => node.id);
}

/** Persisted descendant reroutes. */
export function reroutesInGroup(scene: Scene, group: SceneGroup): string[] {
  const membership = membershipOf(scene);
  return scene.reroutes
    .filter((r) => belongsToGroup(membership, "reroutes", r.id, group.id))
    .map((r) => r.id);
}

export function groupsInGroup(scene: Scene, group: SceneGroup): string[] {
  const membership = membershipOf(scene);
  return scene.groups
    .filter((item) => belongsToGroup(membership, "groups", item.id, group.id))
    .map((item) => item.id);
}

/** Persisted descendant boundary panels. */
export function boundaryNodesInGroup(
  scene: Scene,
  group: SceneGroup,
): Array<"inputs" | "outputs"> {
  const membership = membershipOf(scene);
  return scene.boundaryNodes
    .filter((node) =>
      belongsToGroup(membership, "boundary", node.side, group.id),
    )
    .map((node) => node.side);
}

/** A field row whose stored value the host checks. */
export interface StoredValueRow {
  readonly nodeId: string;
  readonly inputId: string;
  readonly valueKey: string;
  readonly label?: string;
  readonly spec: WidgetSpec;
  readonly derivedValue?: Json;
}

export interface BuildSceneInput {
  readonly document: WorkflowDocument;
  /**
   * Whether a field's stored value fails its widget's own check (the
   * host's widget kinds). A hidden row whose value fails shows, as a row
   * with a problem does.
   */
  readonly storedValueProblem?: (
    row: StoredValueRow,
    value: Json | undefined,
  ) => boolean;
  /** App capability controlling seed-controller UI construction. */
  readonly seedControllerEnabled?: boolean;
  /** What the editor holds for lookup calls; absent where lookups are off (frozen views, previews). */
  readonly lookupAnswers?: ElaborateOptions["lookupAnswers"];
  readonly fileFacts?: ElaborateOptions["fileFacts"];
  readonly listCountEstimateOf?: OccurrenceSolveOptions["estimateOf"];
  /**
   * Solvers made from this input's document and resolver: `types` with no
   * facts, `projection` with this input's `fileFacts` and
   * `listCountEstimateOf`. A caller that draws several graphs of one
   * workflow passes the same pair to each, so between them they solve each
   * occurrence, and find the fields primitives feed, once.
   */
  readonly solvers?: {
    readonly types: ReturnType<typeof occurrenceTypeSolver>;
    readonly projection: ReturnType<typeof occurrenceTypeSolver>;
  };
  readonly listCountFallback?: OccurrenceSolveOptions["fallbackCounts"];
  readonly listCountChoices?: import("@dinkster/core").ListCountChoices;
  readonly inputFacts?: (
    graphId: string,
    nodeId: string,
    path: string,
  ) => ReturnType<NonNullable<ElaborateOptions["fileFacts"]>>;
  /** Whether the facts `inputFacts` gave in the last picture still stand without asking or comparing. */
  readonly inputFactsStand?:
    | ((
        graphId: string,
        nodeId: string,
        path: string,
        answer: unknown,
      ) => boolean)
    | undefined;
  /** Ephemeral measured result boxes, by visible node and elaborated button id. */
  readonly buttonNoticeHeights?: Readonly<
    Record<string, Readonly<Record<string, number>>>
  >;
  /** Graph definition to render (the root, or a subgraph being edited). */
  readonly graphId: string;
  readonly resolve: SchemaResolver;
  /**
   * No node definitions are held yet, so a node that resolves to no schema
   * may still have one: it is marked `schemaPending`, not missing.
   */
  readonly schemasPending?: boolean;
  /** Presentation-only names for declarations the host cannot read. */
  readonly missingNodeTitles?: ReadonlyMap<string, string>;
  readonly renderVirtualNode?: (
    node: NodeData,
  ) => VirtualNodeRenderModel | undefined;
  readonly tokens: DesignTokens;
  readonly measure: TextMeasurer;
  readonly widgetMeasure: WidgetMeasure;
  /** Enables position-only root-scene reuse until rendering capabilities change. */
  readonly layoutGeneration?: unknown;
  /**
   * Names everything the caller's providers answer from that this input does
   * not show: fonts and widget sizes, locale, extensions. `buildSceneKept`
   * keeps a node only while this is the same string; absent keeps nothing.
   */
  readonly keepToken?: string;
  /** Measured editor controls, by scene node and value key. */
  readonly editorControls?: Readonly<
    Record<string, Readonly<Record<string, number>>>
  >;
  /** Host-owned status heights, by scene node and value key. */
  readonly fieldStatus?: Readonly<
    Record<string, Readonly<Record<string, number>>>
  >;
  /** Concrete drilled owner plus the integration capability gate. */
  readonly occurrence?: {
    readonly owner: OccurrenceRef;
    readonly plannerAvailable: boolean;
  };
  readonly occurrenceView?: {
    readonly dynamic: ReadonlyMap<
      string,
      Readonly<Record<string, DynamicPortState>>
    >;
    readonly values?: ReadonlyMap<string, Readonly<Record<string, Json>>>;
    readonly controllers?: import("@dinkster/core").OccurrenceDynamicView["controllers"];
    readonly valueOwners?: ReadonlyMap<
      string,
      ReadonlyMap<
        string,
        {
          readonly graphId: string;
          readonly nodeId: string;
          readonly valueKey: string;
        }
      >
    >;
  };
}

/** One answer a node's interface asked for from outside the node. */
interface KeptRead {
  readonly name:
    | "lookup"
    | "file"
    | "inputFacts"
    | "problem"
    | "listCount"
    | "cardinality"
    | "type"
    | "upstream";
  readonly args: readonly unknown[];
  readonly answer: unknown;
}

/** `far` marks a node that asked something only a full rebuild can answer again: another occurrence's list. */
interface KeptReads {
  readonly reads: KeptRead[];
  far: boolean;
  /** `reads` by name and first argument, so recording a read does not scan them all. */
  index?: Map<string, KeptRead[]>;
}

/** The picture now being built. A kept node's unread formula values ask it, never the picture that first built them. */
interface SceneLive {
  input: BuildSceneInput;
  solved: ReturnType<typeof solveGraphTypes>;
  connectivityOf: (nodeId: NodeId) => Connectivity;
  cardinalityFrom: (
    nodeId: string,
    path: string,
    source: OuterSource,
  ) => "list" | "scalar" | "unknown";
}

interface KeptNode {
  readonly node: NodeData;
  readonly view: unknown;
  /** Undefined for a node drawn without a declaration, from what the document holds of it. */
  readonly schema: NodeSchema | undefined;
  /** The title given to a node without a declaration when it has none of its own. */
  readonly missingTitle: string | undefined;
  /** For a primitive, the value field the fields it feeds give it; `schema` is then its catalog declaration. */
  readonly primitive:
    | { readonly effective: ReturnType<DocumentPrimitiveResolver> }
    | undefined;
  /** For a node that uses a graph, what it shows of that graph: its interface there, why it has none, the graph's name and how many nodes use it. */
  readonly definition:
    | {
        readonly shown: NodeSchema | undefined;
        readonly failure: readonly Diagnostic[];
        readonly name: string | undefined;
        readonly uses: number;
      }
    | undefined;
  /** For a node the host draws, what the host drew. */
  readonly virtual: VirtualNodeRenderModel | undefined;
  readonly scene: SceneNode;
  /** Pins as laid out, before the type solve colours them. */
  readonly rawPins: NodeLayout["pins"];
  readonly previewOutput:
    | { readonly id: string; readonly type: TypeExpr }
    | undefined;
  readonly asked: KeptReads;
  readonly problemPorts: ReadonlySet<string> | undefined;
  readonly countValues: Readonly<Record<string, number>> | undefined;
  readonly connected: ReadonlySet<string> | undefined;
  readonly wireless: ReadonlySet<string> | undefined;
  readonly presentation: readonly unknown[];
  readonly diagnostics: readonly Diagnostic[];
  readonly replaces: boolean;
}

/**
 * What one picture of a root graph remembers so the next can keep the nodes
 * an edit cannot have changed. Made by `buildSceneKept` and owned by its
 * caller; nodes are named by id.
 */
type KeptLinkSlot =
  | {
      readonly slot: number;
      readonly group: number | undefined;
      readonly kind: "link";
      readonly link: import("@dinkster/core").LinkData;
    }
  | {
      readonly slot: number;
      readonly group: number | undefined;
      readonly kind: "net";
      readonly net: import("@dinkster/core").NamedNetData;
      readonly sinkIndex: number;
    };

interface KeptRerouteSlot {
  readonly slot: number;
  readonly group: number | undefined;
  readonly reroute: import("@dinkster/core").RerouteData;
}

interface KeptGraphBlock {
  readonly nodeIds: readonly string[];
  readonly nodeIndexById: ReadonlyMap<string, number>;
  readonly viewNodes: Readonly<
    Record<string, import("@dinkster/core").NodeViewState>
  >;
  readonly collapsedNets: ReadonlySet<string>;
  readonly authoredNetViews: ReturnType<typeof netViewPositions>;
  readonly editorControls: BuildSceneInput["editorControls"];
  readonly fieldStatus: BuildSceneInput["fieldStatus"];
  readonly buttonNoticeHeights: BuildSceneInput["buttonNoticeHeights"];
  readonly connectedByNode: ReadonlyMap<string, Set<string>>;
  readonly wirelessByNode: ReadonlyMap<string, Set<string>>;
  readonly catalogSchemas: ReadonlyMap<string, NodeSchema | undefined>;
  readonly subgraphCounts: ReadonlyMap<string, number>;
  readonly hasFallbackNodePosition: boolean;
  readonly hasFallbackReroutePosition: boolean;
  readonly unkeptNodeIds: ReadonlySet<string>;
  readonly primitiveNodeIds: readonly string[];
  readonly primitiveNodeSet: ReadonlySet<string>;
  readonly subgraphNodeIds: ReadonlySet<string>;
  readonly repeatNodeIds: ReadonlySet<string>;
  readonly virtualNodeIds: ReadonlySet<string>;
  readonly externalReadNodeIds: ReadonlySet<string>;
  readonly wiredReadNodeIds: ReadonlySet<string>;
  readonly missingSchemaNodeIds: ReadonlySet<string>;
  readonly listCountNodeIds: ReadonlySet<string>;
  readonly problemPortNodeIds: ReadonlySet<string>;
  readonly diagnosticNodeIds: ReadonlySet<string>;
  readonly sceneNodes: readonly SceneNode[];
  readonly linkDefinitions: readonly KeptLinkSlot[];
  readonly groupLinkSlots: ReadonlyMap<number, readonly KeptLinkSlot[]>;
  readonly slotLinks: readonly (SceneLink | undefined)[];
  readonly hasMissingLinkSlot: boolean;
  readonly sceneLinks: readonly SceneLink[];
  readonly rerouteSlotById: ReadonlyMap<string, number>;
  readonly groupRerouteSlots: ReadonlyMap<number, readonly KeptRerouteSlot[]>;
  readonly sceneReroutes: readonly SceneReroute[];
  readonly sceneNetStubs: readonly SceneNetStub[];
  readonly solverDiagnostics: readonly Diagnostic[];
  readonly sceneDiagnostics: readonly Diagnostic[];
}

export interface SceneKeep {
  readonly graphId: string;
  readonly def: GraphDef;
  readonly document: WorkflowDocument;
  readonly live: SceneLive;
  readonly solve: SolveKeep | undefined;
  readonly nodes: ReadonlyMap<string, KeptNode>;
  /** Each wire as drawn, by scene id, with the connection it was drawn from. */
  readonly links: ReadonlyMap<string, KeptLink>;
  readonly viewReroutes: unknown;
  readonly keepToken: string;
  readonly provided: string;
  readonly typeAcceptance: unknown;
  readonly tokens: DesignTokens;
  readonly seedControllerEnabled: boolean | undefined;
  readonly schemasPending: boolean | undefined;
  readonly listCounts: readonly unknown[];
  readonly block?: KeptGraphBlock | undefined;
}

interface KeptLink {
  readonly connection: unknown;
  readonly link: SceneLink;
}

interface Keeping {
  readonly prior: SceneKeep | undefined;
  readonly out: (keep: SceneKeep) => void;
}

/** The answers that reach a node along its wires: from the solve, or from the nodes upstream. */
const WIRED_READS: ReadonlySet<KeptRead["name"]> = new Set([
  "listCount",
  "cardinality",
  "type",
  "upstream",
]);

const heldAnswer = (
  live: SceneLive,
  nodeId: string,
  name: KeptRead["name"],
  args: readonly unknown[],
): unknown => {
  switch (name) {
    case "lookup":
      return (
        live.input.lookupAnswers as ((...all: unknown[]) => unknown) | undefined
      )?.(...args);
    case "file":
      return (
        live.input.fileFacts as ((...all: unknown[]) => unknown) | undefined
      )?.(...args);
    // Worked out by the caller from the document and the files it knows, so the facts themselves are compared.
    case "inputFacts":
      return live.input.inputFacts?.(
        live.input.graphId,
        nodeId,
        args[0] as string,
      );
    case "problem":
      return (
        live.input.storedValueProblem as
          | ((...all: unknown[]) => unknown)
          | undefined
      )?.(...args);
    case "listCount":
      return live.solved.listCountOf(
        asNodeId(nodeId),
        "input",
        args[0] as string,
      );
    case "cardinality":
      return live.solved.incomingCardinalityOf(
        asNodeId(nodeId),
        args[0] as string,
      );
    case "type": {
      const type = live.solved.portTypeOf(
        asNodeId(nodeId),
        "input",
        args[0] as string,
      );
      return type === undefined ? undefined : canonicalTypeIdOf(type);
    }
    case "upstream":
      return findUpstreamSetting(
        live.input.document,
        live.input.resolve,
        live.input.graphId,
        nodeId,
        args[0] as string,
        args[1] as UpstreamSetting,
      );
  }
};

/**
 * What a node's interface may ask from outside the node. Made here, outside the build, so the interface
 * holds only `live`: a kept node must not keep the picture that first built it in memory.
 */
const nodeLookups = (
  live: SceneLive,
  nodeId: string,
  asked: KeptReads | undefined,
  listCountValues: Readonly<Record<string, number>> | undefined,
) => {
  const held = (name: KeptRead["name"], args: readonly unknown[]): unknown => {
    const answer = heldAnswer(live, nodeId, name, args);
    if (asked !== undefined) {
      const key = `${name} ${typeof args[0] === "string" ? args[0] : ""}`;
      const index = (asked.index ??= new Map());
      let known = index.get(key);
      if (known === undefined) index.set(key, (known = []));
      if (!known.some((read) => structuralEqual(read.args, args))) {
        const read = { name, args, answer };
        known.push(read);
        asked.reads.push(read);
      }
    }
    return answer;
  };
  const far = <T>(answer: T): T => {
    if (asked !== undefined) asked.far = true;
    return answer;
  };
  return {
    held,
    lookups: {
      ...(live.input.lookupAnswers === undefined
        ? {}
        : {
            lookupAnswers: ((...args: unknown[]) =>
              held("lookup", args)) as NonNullable<
              BuildSceneInput["lookupAnswers"]
            >,
          }),
      ...(live.input.fileFacts === undefined
        ? {}
        : {
            fileFacts: ((...args: unknown[]) =>
              held("file", args)) as NonNullable<BuildSceneInput["fileFacts"]>,
          }),
      listCountOf: (port: string) =>
        held("listCount", [port]) as ReturnType<
          SceneLive["solved"]["listCountOf"]
        >,
      ...(listCountValues === undefined ? {} : { listCountValues }),
      ...(live.input.inputFacts === undefined
        ? {}
        : {
            inputFacts: (path: string) =>
              held("inputFacts", [path]) as ReturnType<
                NonNullable<BuildSceneInput["inputFacts"]>
              >,
          }),
      incomingCardinality: (path: string, source?: OuterSource) =>
        source === undefined
          ? (held("cardinality", [path]) as ReturnType<
              SceneLive["solved"]["incomingCardinalityOf"]
            >)
          : far(live.cardinalityFrom(nodeId, path, source)),
      upstream: (port: string, setting: UpstreamSetting) =>
        held("upstream", [port, setting]) as ReturnType<
          typeof findUpstreamSetting
        >,
      // A row's formula may ask the kind wired into an input (linked_type).
      incomingType: (path: string) =>
        held("type", [path]) as string | undefined,
    },
  };
};

const liveReplacementTypes =
  (live: SceneLive, nodeId: NodeId) =>
  (port: string, replaceBinding: boolean): TypeExpr | undefined => {
    if (!replaceBinding && !live.connectivityOf(nodeId).isInputConnected(port))
      return undefined;
    return live.solved.replacementInputTypeOf(nodeId, port, replaceBinding);
  };

/** A node's wiring as the picture now being built has it. */
const liveConnectivity = (live: SceneLive, nodeId: NodeId): Connectivity => ({
  isWidgetTapConnected: (port) =>
    live.connectivityOf(nodeId).isWidgetTapConnected?.(port) ?? false,
  isInputBound: (port) =>
    live.connectivityOf(nodeId).isInputBound?.(port) ?? false,
  isInputConnected: (port) =>
    live.connectivityOf(nodeId).isInputConnected(port),
  isOutputConnected: (port, kind) =>
    live.connectivityOf(nodeId).isOutputConnected(port, kind),
  inputPorts: () => live.connectivityOf(nodeId).inputPorts?.() ?? [],
  outputPorts: () => live.connectivityOf(nodeId).outputPorts?.() ?? [],
});

const sameMembers = (
  left: ReadonlySet<string> | undefined,
  right: ReadonlySet<string> | undefined,
): boolean =>
  left === right ||
  ((left?.size ?? 0) === (right?.size ?? 0) &&
    [...(left ?? [])].every((member) => right!.has(member)));

function sameReferencesExcept(
  left: Readonly<Record<string, unknown>>,
  right: Readonly<Record<string, unknown>>,
  excluded: string,
): boolean {
  const leftKeys = Object.keys(left).filter((key) => key !== excluded);
  const rightKeys = Object.keys(right).filter((key) => key !== excluded);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) => Object.hasOwn(right, key) && left[key] === right[key],
    )
  );
}

function positionOnlyNodeViewChange(
  previous: WorkflowDocument,
  current: WorkflowDocument,
  graphId: string,
): boolean {
  if (
    !sameReferencesExcept(
      previous as unknown as Readonly<Record<string, unknown>>,
      current as unknown as Readonly<Record<string, unknown>>,
      "view",
    )
  )
    return false;
  if (
    !sameReferencesExcept(
      previous.view as unknown as Readonly<Record<string, unknown>>,
      current.view as unknown as Readonly<Record<string, unknown>>,
      "graphs",
    )
  )
    return false;
  if (!sameReferencesExcept(previous.view.graphs, current.view.graphs, graphId))
    return false;

  const previousGraph = previous.view.graphs[graphId];
  const currentGraph = current.view.graphs[graphId];
  if (previousGraph === undefined || currentGraph === undefined) return false;
  const { groupMembership: _previousMembership, ...previousGeometry } =
    previousGraph;
  const { groupMembership: _currentMembership, ...currentGeometry } =
    currentGraph;
  if (!sameReferencesExcept(previousGeometry, currentGeometry, "nodes"))
    return false;

  const nodeIds = new Set([
    ...Object.keys(previousGraph.nodes),
    ...Object.keys(currentGraph.nodes),
  ]);
  for (const nodeId of nodeIds) {
    const previousNode = previousGraph.nodes[nodeId];
    const currentNode = currentGraph.nodes[nodeId];
    if (previousNode === currentNode) continue;
    if (previousNode === undefined) {
      if (
        currentNode === undefined ||
        Object.keys(currentNode).some((key) => key !== "position")
      )
        return false;
      continue;
    }
    if (currentNode === undefined) {
      if (Object.keys(previousNode).some((key) => key !== "position"))
        return false;
      continue;
    }
    if (
      !sameReferencesExcept(
        previousNode as unknown as Readonly<Record<string, unknown>>,
        currentNode as unknown as Readonly<Record<string, unknown>>,
        "position",
      )
    )
      return false;
  }
  return true;
}

/** Reuse measured bounds only when immutable updates leave every size unchanged. */
export function updateGroupGeometryPositions(
  geometry: readonly GroupItemGeometry[],
  previous: WorkflowDocument,
  current: WorkflowDocument,
  graphId: string,
): readonly GroupItemGeometry[] | undefined {
  if (previous === current) return geometry;
  if (!positionOnlyNodeViewChange(previous, current, graphId)) return undefined;
  const view = current.view.graphs[graphId]!;
  if (
    current.graphs[graphId]?.boundary !== undefined &&
    (view.boundary?.inputs?.position === undefined ||
      view.boundary?.outputs?.position === undefined)
  )
    return undefined;
  if (Object.values(view.nodes).some((node) => node.frame?.open === true))
    return undefined;
  // Adding a stored position shifts the fallback positions of later nodes.
  if (
    Object.keys(current.graphs[graphId]?.nodes ?? {}).some(
      (id) =>
        previous.view.graphs[graphId]?.nodes[id]?.position === undefined ||
        view.nodes[id]?.position === undefined,
    )
  )
    return undefined;
  const moved = geometry.map((item) => {
    if (
      item.kind !== "nodes" ||
      previous.view.graphs[graphId]?.nodes[item.id]?.position ===
        view.nodes[item.id]?.position
    )
      return item;
    const position = view.nodes[item.id]?.position;
    return position === undefined
      ? undefined
      : { ...item, x: position.x, y: position.y };
  });
  return moved.some((item) => item === undefined)
    ? undefined
    : (moved as readonly GroupItemGeometry[]);
}

/**
 * Reproject an already-built scene when immutable document updates changed
 * only node positions and membership. Undefined requires a full build.
 */
export function updateSceneNodePositions(
  scene: Scene,
  previous: WorkflowDocument,
  current: WorkflowDocument,
  graphId: string,
): Scene | undefined {
  if (scene.nodes.some((node) => node.frame !== undefined)) return undefined;
  const def = current.graphs[graphId];
  if (
    scene.graphId !== graphId ||
    def === undefined ||
    !positionOnlyNodeViewChange(previous, current, graphId)
  )
    return undefined;

  const graphView = current.view.graphs[graphId];
  if (graphView === undefined) return undefined;
  if (
    def.boundary !== undefined &&
    (graphView.boundary?.inputs?.position === undefined ||
      graphView.boundary?.outputs?.position === undefined)
  )
    return undefined;

  const previousNodes = new Map(scene.nodes.map((node) => [node.id, node]));
  const deltas = new Map<string, { readonly x: number; readonly y: number }>();
  let fallbackY = 0;
  const nodes = Object.values(def.nodes).map((node) => {
    const existing = previousNodes.get(node.id);
    if (existing === undefined) return undefined;
    const position = graphView.nodes[node.id]?.position ?? {
      x: canvasPaintTokens.scene.nodeFallbackX,
      y: (fallbackY += canvasPaintTokens.scene.nodeFallbackStepY),
    };
    const delta = { x: position.x - existing.x, y: position.y - existing.y };
    if (delta.x === 0 && delta.y === 0) return existing;
    deltas.set(node.id, delta);
    return { ...existing, x: position.x, y: position.y };
  });
  if (
    nodes.some((node) => node === undefined) ||
    nodes.length !== scene.nodes.length
  )
    return undefined;
  if (deltas.size === 0 && scene.groupMembership === graphView.groupMembership)
    return scene;

  const links = scene.links.map((link) => {
    const from = deltas.get(sceneEndId(link.from));
    const to = deltas.get(sceneEndId(link.to));
    if (from === undefined && to === undefined) return link;
    return {
      ...link,
      x1: link.x1 + (from?.x ?? 0),
      y1: link.y1 + (from?.y ?? 0),
      x2: link.x2 + (to?.x ?? 0),
      y2: link.y2 + (to?.y ?? 0),
    };
  });
  const netStubs = scene.netStubs.map((stub) => {
    const delta = deltas.get(stub.nodeId);
    if (delta === undefined) return stub;
    return {
      ...stub,
      pinX: stub.pinX + delta.x,
      pinY: stub.pinY + delta.y,
      x: stub.x + (stub.authoredAbsolute === true ? 0 : delta.x),
      y: stub.y + (stub.authoredAbsolute === true ? 0 : delta.y),
    };
  });
  const { groupMembership: _previousMembership, ...restScene } = scene;
  return {
    ...restScene,
    nodes: nodes as SceneNode[],
    links,
    netStubs,
    ...(graphView.groupMembership === undefined
      ? {}
      : { groupMembership: graphView.groupMembership }),
  };
}

/** Use the rendered layout when persisting a definition's initial panel positions. */
export function boundaryPositions(
  input: BuildSceneInput,
): ReturnType<BoundaryPositionResolver> {
  const scene = buildScene(input, false);
  const position = (side: "inputs" | "outputs") => {
    const panel = scene.boundaryNodes.find((node) => node.side === side)!;
    return { position: { x: panel.x, y: panel.y }, width: panel.layout.width };
  };
  return { inputs: position("inputs"), outputs: position("outputs") };
}

export function buildScene(
  input: BuildSceneInput,
  projectFrames = true,
  keeping?: Keeping,
): Scene {
  noteWork("scenes");
  const typeSolver =
    input.solvers?.types ?? occurrenceTypeSolver(input.document, input.resolve);
  const projectionSolver =
    input.solvers?.projection ??
    (input.fileFacts === undefined && input.listCountEstimateOf === undefined
      ? typeSolver
      : occurrenceTypeSolver(input.document, input.resolve, {
          ...(input.fileFacts === undefined
            ? {}
            : { fileFacts: input.fileFacts }),
          ...(input.listCountEstimateOf === undefined
            ? {}
            : { estimateOf: input.listCountEstimateOf }),
        }));
  return buildSceneWithPrimitives(
    input,
    documentPrimitiveResolver(input.document, input.resolve, typeSolver),
    projectionSolver,
    projectFrames,
    keeping,
  );
}

declare const __DINKSTER_COMPARE_INTERFACES__: boolean;

/**
 * `buildScene`, keeping from `prior` every node the change since then cannot
 * have affected: the node, its view apart from position, its wires and every
 * answer it asked for are the same. The returned `keep` serves the next
 * picture of this graph. Test builds also build from nothing and fail on any
 * difference.
 */
export function buildSceneKept(
  input: BuildSceneInput,
  prior: SceneKeep | undefined,
  projectFrames = true,
  compare = typeof __DINKSTER_COMPARE_INTERFACES__ !== "undefined" &&
    __DINKSTER_COMPARE_INTERFACES__,
): { readonly scene: Scene; readonly keep: SceneKeep | undefined } {
  let keep: SceneKeep | undefined;
  const scene = buildScene(input, projectFrames, {
    prior,
    out: (made) => {
      keep = made;
    },
  });
  if (
    compare &&
    prior !== undefined &&
    !structuralEqual(
      scene,
      uncounted(() => buildScene(input, projectFrames)),
    )
  )
    throw new Error(`Kept picture differs for graph ${input.graphId}`);
  return { scene, keep };
}

/**
 * Measure rendered bounds only for the subset of items `only` requests when
 * their geometry does not depend on full-graph frame projection. Test builds
 * also measure via a full picture build and fail on any difference.
 */
export function measureGroupItemGeometry(
  input: BuildSceneInput,
  only: GroupGeometryRequest,
  build: (input: BuildSceneInput) => Scene = buildScene,
  compare = typeof __DINKSTER_COMPARE_INTERFACES__ !== "undefined" &&
    __DINKSTER_COMPARE_INTERFACES__,
): readonly GroupItemGeometry[] {
  const onlyNodes = only.nodes;
  const nodeCount = onlyNodes?.size ?? 0;
  const rerouteCount = only.reroutes?.size ?? 0;
  const boundaryCount = only.boundary?.size ?? 0;
  if (nodeCount === 0 && rerouteCount === 0 && boundaryCount === 0) return [];
  const def: GraphDef | undefined = input.document.graphs[input.graphId];
  if (!def) return [];
  const graphView = input.document.view.graphs[input.graphId];
  const viewNodes = graphView?.nodes ?? {};
  if (
    rerouteCount > 0 ||
    boundaryCount > 0 ||
    def.boundary !== undefined ||
    input.occurrence !== undefined ||
    input.fileFacts !== undefined ||
    input.listCountEstimateOf !== undefined ||
    input.listCountChoices !== undefined ||
    input.listCountFallback !== undefined
  ) {
    return groupItemGeometry(build(input));
  }
  let needsFallbackPos = false;
  let hasSubgraphNode = false;
  for (const id of onlyNodes!) {
    if (!Object.hasOwn(def.nodes, id)) continue;
    const node = def.nodes[id]!;
    const nv = viewNodes[id];
    if (
      (nv?.frame?.open === true && nv.collapsed !== true) ||
      node.region !== undefined ||
      node.virtual === true ||
      (node.dynamic?.slotTypes !== undefined &&
        Object.keys(node.dynamic.slotTypes).length > 0)
    ) {
      return groupItemGeometry(build(input));
    }
    if (nv?.position === undefined) needsFallbackPos = true;
    if (subgraphDefIdOf(node.type) !== undefined) hasSubgraphNode = true;
  }

  const fallbackPositions = new Map<
    string,
    { readonly x: number; readonly y: number }
  >();
  if (needsFallbackPos) {
    let fallbackY = 0;
    for (const id of Object.keys(def.nodes)) {
      const pos = viewNodes[id]?.position ?? {
        x: canvasPaintTokens.scene.nodeFallbackX,
        y: (fallbackY += canvasPaintTokens.scene.nodeFallbackStepY),
      };
      if (onlyNodes!.has(id)) fallbackPositions.set(id, pos);
    }
  }

  const sourcePath = input.graphId === input.document.root ? [] : undefined;
  const enclosingRuns = sourcePath !== undefined;
  const widths = new Map<string, number>();
  const measure: TextMeasurer = (text, role) => {
    const key = `${role}\u0000${text}`;
    let width = widths.get(key);
    if (width === undefined)
      widths.set(key, (width = input.measure(text, role)));
    return width;
  };

  const connectedByNode = new Map<string, Set<string>>();
  const markConnected = (
    nodeId: string,
    dir: "in" | "out",
    port: string,
  ): void => {
    if (!onlyNodes!.has(nodeId)) return;
    let set = connectedByNode.get(nodeId);
    if (set === undefined) connectedByNode.set(nodeId, (set = new Set()));
    set.add(connectedPortKey(dir, port));
  };
  for (const link of Object.values(def.links)) {
    if (isPortEndpoint(link.from))
      markConnected(link.from.node, "out", link.from.port);
    else if (isWidgetTapRef(link.from))
      markConnected(link.from.node, "out", link.from.tap);
    if (isPortEndpoint(link.to))
      markConnected(link.to.node, "in", link.to.port);
  }
  for (const net of Object.values(def.nets)) {
    markConnected(net.source.node, "out", net.source.port);
    for (const sink of net.sinks) markConnected(sink.node, "in", sink.port);
  }

  const occurrenceNodes =
    input.occurrenceView === undefined ||
    (input.occurrenceView.dynamic.size === 0 &&
      (input.occurrenceView.values?.size ?? 0) === 0)
      ? def.nodes
      : Object.fromEntries(
          Object.entries(def.nodes).map(([id, node]) => {
            const dynamic = input.occurrenceView?.dynamic.get(id);
            const values = input.occurrenceView?.values?.get(id);
            return [
              id,
              dynamic === undefined && values === undefined
                ? node
                : {
                    ...node,
                    ...(values !== undefined ? { values } : {}),
                    ...(dynamic !== undefined ? { dynamic } : {}),
                  },
            ];
          }),
        );
  const effectiveGraph: GraphDef =
    occurrenceNodes === def.nodes ? def : { ...def, nodes: occurrenceNodes };
  const connectivityOf = buildGraphConnectivity(effectiveGraph);

  let typeSolver: ReturnType<typeof occurrenceTypeSolver> | undefined;
  const getTypeSolver = () =>
    (typeSolver ??=
      input.solvers?.types ??
      occurrenceTypeSolver(input.document, input.resolve));
  let resolvePrimitiveRef:
    | ReturnType<typeof documentPrimitiveResolver>
    | undefined;
  const resolvePrimitive: ReturnType<typeof documentPrimitiveResolver> = (
    graphId,
    node,
    path,
  ) =>
    (resolvePrimitiveRef ??= documentPrimitiveResolver(
      input.document,
      input.resolve,
      getTypeSolver(),
    ))(graphId, node, path);
  const resolveNode = documentNodeResolver(
    input.document,
    input.resolve,
    resolvePrimitive,
  );

  let solvedTypes: ReturnType<typeof solveGraphTypes> | undefined;
  const getSolved = (): ReturnType<typeof solveGraphTypes> =>
    (solvedTypes ??= solveGraphTypes(effectiveGraph, input.resolve, {
      resolveNode: (n: NodeData) => resolveNode(input.graphId, n, sourcePath),
      connectivityOf,
    }));

  let countValues:
    | ReadonlyMap<string, Readonly<Record<string, number>>>
    | undefined;
  const getCountValues = (
    nodeId: string,
    schema: NodeSchema | undefined,
  ): Readonly<Record<string, number>> | undefined => {
    if (
      sourcePath === undefined ||
      schema === undefined ||
      !inputsOf(schema).some((f) => f.listCountOf !== undefined)
    )
      return undefined;
    countValues ??= estimatedListCountValues(
      input.document,
      input.resolve,
      input.graphId,
      sourcePath,
      {},
    );
    return countValues.get(nodeId);
  };

  const live: SceneLive = {
    input,
    get solved() {
      return getSolved();
    },
    connectivityOf,
    cardinalityFrom: (nodeId, path, source) =>
      getTypeSolver().incomingCardinalityOf(
        input.graphId,
        sourcePath ?? [],
        asNodeId(nodeId),
        path,
        source,
      ),
  };

  const subgraphCounts = hasSubgraphNode
    ? subgraphOccurrenceCounts(input.document)
    : undefined;
  const items: GroupItemGeometry[] = [];

  for (const id of onlyNodes!) {
    if (!Object.hasOwn(def.nodes, id)) continue;
    const node: NodeData = def.nodes[id]!;
    const view = viewNodes[id];
    const pos = view?.position ?? fallbackPositions.get(id)!;
    const sectionOverrides = view?.sections
      ? Object.fromEntries(
          Object.entries(view.sections).map(([secId, s]) => [
            secId,
            s.collapsed,
          ]),
        )
      : undefined;
    const lineFolds = view?.lines
      ? Object.fromEntries(
          Object.entries(view.lines).map(([lineId, line]) => [
            lineId,
            line.folded,
          ]),
        )
      : undefined;
    const occurrenceDynamic = input.occurrenceView?.dynamic.get(node.id);
    const occurrenceValues = input.occurrenceView?.values?.get(node.id);
    const occurrenceControllers = input.occurrenceView?.controllers?.get(
      node.id,
    );
    const occurrenceNode: NodeData =
      occurrenceDynamic === undefined &&
      occurrenceValues === undefined &&
      occurrenceControllers === undefined
        ? node
        : {
            ...node,
            ...(occurrenceValues !== undefined
              ? { values: occurrenceValues }
              : {}),
            ...(occurrenceDynamic !== undefined
              ? { dynamic: occurrenceDynamic }
              : {}),
            ...(occurrenceControllers !== undefined
              ? { controllers: occurrenceControllers }
              : {}),
          };
    const schema = resolveNode.displayOf(
      input.graphId,
      occurrenceNode,
      sourcePath,
    );
    const definitionId = subgraphDefIdOf(node.type);
    const definitionName =
      definitionId === undefined
        ? undefined
        : input.document.graphs[definitionId]?.name;
    const occurrences =
      definitionId === undefined ? 0 : (subgraphCounts?.get(definitionId) ?? 0);
    const mark = canvasPaintTokens.badge.mark;
    const titleEndInset =
      definitionId === undefined
        ? undefined
        : (input.tokens.headerHeight - mark.size) / 2 +
          canvasPaintTokens.node.titleBadgeGap +
          titleBadgeWidth(
            occurrences >= 2 ? occurrences : undefined,
            (text) =>
              (measure(text, "title") * input.tokens.badgeTab.fontSize) /
              input.tokens.titleFontSize,
          );
    const missingTitle =
      node.title ?? definitionName ?? input.missingNodeTitles?.get(node.type);

    let elaborated: ElaboratedInterface | undefined;
    if (schema !== undefined) {
      const problemRows = new Set<string>();
      const { held, lookups } = nodeLookups(
        live,
        node.id,
        undefined,
        getCountValues(node.id, schema),
      );
      const first = elaborateInterface(
        schema,
        occurrenceNode,
        liveConnectivity(live, node.id),
        lookups,
      );
      const check = input.storedValueProblem;
      const runs = enclosingRuns && (node.mode ?? "active") === "active";
      for (const item of elabInputsOf(first)) {
        if (item.spec.hidden !== true) continue;
        const valueKey = valueKeyOf(item);
        const stored = occurrenceNode.values[valueKey];
        if (
          runs &&
          item.hiddenByScope === true &&
          missingInputValue(item, stored)
        ) {
          problemRows.add(item.address.port);
          continue;
        }
        const widget = item.spec.widget;
        if (check === undefined || widget === undefined) continue;
        const spec = resolveWidgetRepresentation(
          widget,
          view?.views?.[valueKey],
        ).spec;
        if (
          held("problem", [
            {
              nodeId: node.id,
              inputId: item.spec.id,
              valueKey,
              label: item.spec.displayName ?? item.spec.id,
              spec,
            },
            stored,
          ])
        ) {
          problemRows.add(item.address.port);
        }
      }
      elaborated =
        problemRows.size > 0
          ? elaborateInterface(
              schema,
              occurrenceNode,
              liveConnectivity(live, node.id),
              { problemRows, ...lookups },
            )
          : first;
    }

    const baseLayout =
      schema !== undefined
        ? layoutNode(
            schema,
            occurrenceNode,
            input.tokens,
            measure,
            input.widgetMeasure,
            {
              ...(input.seedControllerEnabled !== undefined
                ? { seedControllerEnabled: input.seedControllerEnabled }
                : {}),
              ...(titleEndInset === undefined ? {} : { titleEndInset }),
              ...(view?.collapsed === true ? { minimized: true as const } : {}),
              ...(view?.size ? { size: view.size } : {}),
              ...(view?.previewHeight === undefined
                ? {}
                : { previewHeight: view.previewHeight }),
              ...(sectionOverrides ? { sectionOverrides } : {}),
              ...(lineFolds ? { lineFolds } : {}),
              ...(view?.views ? { widgetRepresentations: view.views } : {}),
              ...(view?.textLines ? { textBoxLines: view.textLines } : {}),
              ...(view?.editors
                ? {
                    editorUnfolded: Object.fromEntries(
                      Object.entries(view.editors).map(([key, e]) => [
                        key,
                        e.unfolded,
                      ]),
                    ),
                  }
                : {}),
              ...(view?.pictureHeights
                ? { pictureHeights: view.pictureHeights }
                : {}),
              ...(input.editorControls?.[node.id] === undefined
                ? {}
                : { editorControls: input.editorControls[node.id]! }),
              ...(input.fieldStatus?.[node.id] === undefined
                ? {}
                : { fieldStatus: input.fieldStatus[node.id]! }),
              ...(view?.histogramVisibility
                ? { histogramVisibility: view.histogramVisibility }
                : {}),
              ...(input.buttonNoticeHeights?.[node.id] === undefined
                ? {}
                : { buttonNoticeHeights: input.buttonNoticeHeights[node.id] }),
              ...(connectedByNode.has(node.id)
                ? { connectedPorts: connectedByNode.get(node.id)! }
                : {}),
              ...(elaborated !== undefined ? { elaborated } : {}),
            },
          )
        : missingLayout(
            missingTitle === undefined
              ? node
              : { ...node, title: missingTitle },
            input.tokens,
            measure,
            missingConnections(def, node.id),
            view?.size,
            view?.collapsed === true,
            input.schemasPending === true,
            input.document.environment?.nodes[node.type]?.inputLabels,
          );

    items.push({
      kind: "nodes",
      id: node.id,
      x: pos.x,
      y: pos.y,
      width: baseLayout.width,
      height: baseLayout.height,
    });
  }

  if (compare) {
    const full = uncounted(() => groupItemGeometry(build(input)));
    const fullNodes = new Map<string, GroupItemGeometry>();
    for (const item of full) {
      if (item.kind === "nodes") fullNodes.set(item.id, item);
    }
    for (const item of items) {
      const expected = fullNodes.get(item.id);
      if (
        expected === undefined ||
        expected.x !== item.x ||
        expected.y !== item.y ||
        expected.width !== item.width ||
        expected.height !== item.height
      ) {
        throw new Error(
          `Measured group node geometry differs for '${item.id}' in graph '${input.graphId}'`,
        );
      }
    }
  }
  return items;
}

function buildSceneWithPrimitives(
  input: BuildSceneInput,
  resolvePrimitive: ReturnType<typeof documentPrimitiveResolver>,
  projectionSolver: ReturnType<typeof occurrenceTypeSolver>,
  projectFrames = true,
  keeping?: Keeping,
): Scene {
  const def: GraphDef | undefined = input.document.graphs[input.graphId];
  const typeAcceptance = input.resolve.typeAcceptance?.();
  let typeSolver =
    input.fileFacts === undefined && input.listCountEstimateOf === undefined
      ? projectionSolver
      : undefined;
  /**
   * A node's interface as drawn. A row hidden by its `visible` shows while it
   * has a problem: a solver problem on its port, a stored value its
   * widget's own check refuses, or nothing stored where a run needs a value
   * (`compile.input.missing`).
   */
  const elaborateShown = (
    schema: NodeSchema,
    node: NodeData,
    connectivity: Connectivity,
    nodeId: string,
    solverProblems: ReadonlySet<string> | undefined,
    representations: Readonly<Record<string, string>> | undefined,
    runs: boolean,
    asked?: KeptReads,
  ): ElaboratedInterface => {
    const problemRows = new Set(solverProblems);
    // Formula values are read late, so these ask whichever picture is current then.
    const { held, lookups } = nodeLookups(
      live,
      nodeId,
      asked,
      countValues.get(nodeId),
    );
    const elaborated = elaborateInterface(
      schema,
      node,
      connectivity,
      problemRows.size > 0 ? { problemRows, ...lookups } : lookups,
    );
    const check = input.storedValueProblem;
    for (const item of elabInputsOf(elaborated)) {
      if (item.spec.hidden !== true) continue;
      const valueKey = valueKeyOf(item);
      const stored = node.values[valueKey];
      // A row with a wire already shows, so a hidden row here has none.
      if (
        runs &&
        item.hiddenByScope === true &&
        missingInputValue(item, stored)
      ) {
        problemRows.add(item.address.port);
        continue;
      }
      const widget = item.spec.widget;
      if (check === undefined || widget === undefined) continue;
      const spec = resolveWidgetRepresentation(
        widget,
        representations?.[valueKey],
      ).spec;
      if (
        held("problem", [
          {
            nodeId,
            inputId: item.spec.id,
            valueKey,
            label: item.spec.displayName ?? item.spec.id,
            spec,
          },
          stored,
        ])
      )
        problemRows.add(item.address.port);
    }
    const shown =
      problemRows.size > (solverProblems?.size ?? 0)
        ? elaborateInterface(schema, node, connectivity, {
            problemRows,
            ...lookups,
          })
        : elaborated;
    const fields = elabInputsOf(shown);
    const countedGroups = new Map<string, number | undefined>();
    for (const [path, conditions] of Object.entries(
      shown.countPathConditions ?? {},
    )) {
      const condition = conditions.at(-1);
      if (condition === undefined) continue;
      const fieldPath = condition.context.paths.get(condition.formula);
      const field = fields.find((item) => item.address.port === fieldPath);
      if (field?.spec.listCountOf === undefined) continue;
      const source = condition.context.paths.get(field.spec.listCountOf);
      countedGroups.set(
        path,
        source === undefined ? undefined : lookups.listCountOf(source),
      );
    }
    // Known positions draw as present; declaration and run optionality stay unchanged.
    return {
      ...shown,
      items: shown.items.map((item) => {
        if (
          item.kind !== "output" ||
          item.kept !== undefined ||
          item.spec.optional !== true
        )
          return item;
        const counted =
          item.ancestry?.filter((member) =>
            countedGroups.has(member.construct),
          ) ?? [];
        return counted.length > 0 &&
          counted.every((member) => {
            const count = countedGroups.get(member.construct);
            return count !== undefined && member.ordinal < count;
          })
          ? { ...item, spec: { ...item.spec, optional: false } }
          : item;
      }),
    };
  };
  let live!: SceneLive;
  if (!def)
    return {
      graphId: input.graphId,
      nodes: [],
      links: [],
      reroutes: [],
      netStubs: [],
      groups: [],
      boundaryNodes: [],
      diagnostics: [],
    };
  const sourcePath =
    input.occurrence === undefined
      ? input.graphId === input.document.root
        ? []
        : undefined
      : [...input.occurrence.owner.instancePath, input.occurrence.owner.node];
  // Compile reports a missing value only on a node that runs: it skips a
  // muted or bypassed node and everything inside one.
  let enclosingRuns = sourcePath !== undefined;
  let enclosing: GraphDef | undefined =
    input.document.graphs[input.document.root];
  for (const id of sourcePath ?? []) {
    const owner = enclosing?.nodes[id];
    if (owner === undefined || (owner.mode ?? "active") !== "active") {
      enclosingRuns = false;
      break;
    }
    const body = subgraphDefIdOf(owner.type);
    enclosing = body === undefined ? undefined : input.document.graphs[body];
  }
  const resolveNode = documentNodeResolver(
    input.document,
    input.resolve,
    resolvePrimitive,
  );
  const view = input.document.view.graphs[input.graphId];
  // Held providers can change their answers without changing layout generation or identity.
  if (
    input.fileFacts !== undefined ||
    input.listCountEstimateOf !== undefined ||
    input.listCountChoices !== undefined ||
    input.listCountFallback !== undefined
  )
    positionedSceneCache.delete(def);
  const positioned = positionedSceneCache.get(def);
  if (
    view !== undefined &&
    input.layoutGeneration !== undefined &&
    input.occurrence === undefined &&
    input.occurrenceView === undefined &&
    !Object.values(view.nodes).some((node) => node.frame?.open === true) &&
    positioned?.graph === def &&
    graphMatchesSnapshot(positioned.graphSnapshot, def) &&
    positioned.graphs === input.document.graphs &&
    positioned.documentExt === input.document.ext &&
    positioned.scene.typeAcceptance === typeAcceptance &&
    positioned.seedControllerEnabled === input.seedControllerEnabled &&
    positioned.buttonNoticeHeights === input.buttonNoticeHeights &&
    positioned.tokens === input.tokens &&
    positioned.measure === input.measure &&
    positioned.widgetMeasure === input.widgetMeasure &&
    positioned.generation === input.layoutGeneration &&
    positioned.editorControls === input.editorControls &&
    positioned.fieldStatus === input.fieldStatus &&
    onlyNodePositionsChanged(positioned.view, view)
  ) {
    const scene = repositionScene(positioned.scene, def, view);
    positionedSceneCache.set(def, { ...positioned, view, scene });
    return scene;
  }
  const widths = new Map<string, number>();
  const measure: TextMeasurer = (text, role) => {
    const key = `${role}\u0000${text}`;
    let width = widths.get(key);
    if (width === undefined)
      widths.set(key, (width = input.measure(text, role)));
    return width;
  };
  const effective =
    input.occurrence === undefined
      ? undefined
      : effectiveOccurrenceTopology(
          input.document,
          input.resolve,
          input.occurrence.owner,
        );
  const rerouteGraph: GraphDef =
    effective === undefined
      ? def
      : {
          ...effective.bodyGraph,
          nets: {},
          links: Object.fromEntries(
            effective.links.map((link, index) => [
              String(index),
              {
                id: asLinkId(String(index)),
                from: link.from.endpoint,
                to: link.to.endpoint,
              },
            ]),
          ),
        };
  // One ephemeral reroute index per scene build; per-trace link scans are O(R x L).
  const rerouteIndex = buildRerouteIndex(rerouteGraph);
  const graphView = input.document.view.graphs[input.graphId];
  const viewNodes = graphView?.nodes ?? {};
  const collapsedNets = new Set(graphView?.collapsedNets ?? []);
  const authoredNetViews = netViewPositions(input.document, input.graphId);
  // A keep is made and used for a root picture only; subgraph pictures are built from nothing.
  const keepable =
    keeping !== undefined &&
    input.keepToken !== undefined &&
    input.occurrence === undefined &&
    sourcePath?.length === 0 &&
    (input.occurrenceView === undefined ||
      [
        input.occurrenceView.dynamic,
        input.occurrenceView.values,
        input.occurrenceView.controllers,
        input.occurrenceView.valueOwners,
      ].every((entries) => (entries?.size ?? 0) === 0));
  const provided = JSON.stringify(
    [
      input.lookupAnswers,
      input.fileFacts,
      input.inputFacts,
      input.storedValueProblem,
      input.renderVirtualNode,
      input.listCountEstimateOf,
    ].map((provider) => provider !== undefined),
  );
  const listCounts = [input.listCountChoices, input.listCountFallback];
  const candidate = keepable ? keeping.prior : undefined;
  const prior =
    candidate !== undefined &&
    candidate.graphId === input.graphId &&
    candidate.keepToken === input.keepToken &&
    candidate.provided === provided &&
    candidate.typeAcceptance === typeAcceptance &&
    sameReferencesExcept(
      candidate.tokens as unknown as Readonly<Record<string, unknown>>,
      input.tokens as unknown as Readonly<Record<string, unknown>>,
      "",
    ) &&
    candidate.seedControllerEnabled === input.seedControllerEnabled &&
    candidate.schemasPending === input.schemasPending &&
    structuralEqual(candidate.listCounts, listCounts) &&
    candidate.document.environment === input.document.environment &&
    candidate.document.occurrenceTopologies ===
      input.document.occurrenceTopologies &&
    candidate.document.occurrenceListCounts ===
      input.document.occurrenceListCounts &&
    candidate.def.nets === def.nets &&
    candidate.def.boundary === def.boundary &&
    candidate.def.reroutes === def.reroutes
      ? candidate
      : undefined;
  // Nodes at either end of a wire that changed. A changed wire that runs through a reroute point rebuilds every node.
  const { all: rewiredAll, nodes: rewired } =
    prior === undefined
      ? { all: false, nodes: new Set<string>() }
      : wireTouchedNodes(prior.def, def);

  // Connected ports by node id (links + named nets), keyed by flattened id:
  // collapsed sections keep pins for these so their noodles never dangle.
  let connectedByNode: ReadonlyMap<string, Set<string>>;
  let wirelessByNode: ReadonlyMap<string, Set<string>>;
  if (
    effective === undefined &&
    prior?.block !== undefined &&
    !rewiredAll &&
    rewired.size === 0
  ) {
    connectedByNode = prior.block.connectedByNode;
    wirelessByNode = prior.block.wirelessByNode;
  } else {
    const nextConnected = new Map<string, Set<string>>();
    const markConnected = (ref: PortRef, direction: "in" | "out"): void => {
      let set = nextConnected.get(ref.node);
      if (!set) nextConnected.set(ref.node, (set = new Set()));
      set.add(connectedPortKey(direction, ref.port));
    };
    const structuralLinks =
      effective === undefined
        ? Object.values(def.links).map((link) => ({
            from: { endpoint: link.from },
            to: { endpoint: link.to },
          }))
        : [...effective.links, ...effective.projectedParentLinks];
    for (const link of structuralLinks) {
      const fromEndpoint =
        "endpoint" in link.from ? link.from.endpoint : link.from;
      const toEndpoint = "endpoint" in link.to ? link.to.endpoint : link.to;
      if (isPortEndpoint(fromEndpoint)) markConnected(fromEndpoint, "out");
      // A widget tap is a producer connection too: the tap's input must keep
      // its right-edge anchor inside a collapsed section.
      else if (isWidgetTapRef(fromEndpoint)) {
        let set = nextConnected.get(fromEndpoint.node);
        if (!set) nextConnected.set(fromEndpoint.node, (set = new Set()));
        set.add(connectedPortKey("out", fromEndpoint.tap));
      }
      if (isPortEndpoint(toEndpoint)) markConnected(toEndpoint, "in");
    }
    for (const net of Object.values(def.nets)) {
      // A definition net's source tag remains a connection even in an
      // occurrence with no effective sink deliveries.
      markConnected(net.source, "out");
      if (effective === undefined)
        for (const sink of net.sinks) markConnected(sink, "in");
    }
    // Boundary bindings are connections too: a bound port inside a collapsed
    // section must keep its pin so the boundary noodle never dangles. Family
    // forwarding has no single pin; its noodle anchors dynamically below.
    // Concrete occurrences use only their unsuppressed effective deliveries.
    const nextWireless = new Map<string, Set<string>>();
    for (const item of def.boundary
      ? boundaryItems(def.boundary, "inputs")
      : []) {
      if (item.wireHidden !== true) continue;
      for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
        if (binding.kind !== "port") continue;
        let ports = nextWireless.get(binding.node);
        if (!ports) nextWireless.set(binding.node, (ports = new Set()));
        ports.add(binding.port);
      }
    }
    if (def.boundary && effective === undefined) {
      for (const item of boundaryItems(def.boundary, "inputs")) {
        for (const b of [item.binds, ...(item.alsoBinds ?? [])]) {
          if (b.kind === "port")
            markConnected({ node: b.node, port: b.port }, "in");
        }
      }
      for (const item of boundaryItems(def.boundary, "outputs")) {
        if (item.binds.kind === "port")
          markConnected(
            { node: item.binds.node, port: item.binds.port },
            "out",
          );
        else if (item.binds.kind === "widgetTap") {
          let set = nextConnected.get(item.binds.node);
          if (!set) nextConnected.set(item.binds.node, (set = new Set()));
          set.add(connectedPortKey("out", item.binds.tap));
        }
      }
    }
    connectedByNode = nextConnected;
    wirelessByNode = nextWireless;
  }

  // Structural connectivity for elaboration: ghost promotion and future
  // connection-sensitive dynamic kinds see links AND nets (hazard N3).
  const solverLinkId = new Map<
    EffectiveLinkIdentity,
    import("@dinkster/core").LinkId
  >();
  // The graph's own nodes when the occurrence changes none, so the wiring tables built for the graph serve this picture.
  const occurrenceNodes =
    input.occurrenceView === undefined ||
    (input.occurrenceView.dynamic.size === 0 &&
      (input.occurrenceView.values?.size ?? 0) === 0)
      ? def.nodes
      : Object.fromEntries(
          Object.entries(def.nodes).map(([id, node]) => {
            const dynamic = input.occurrenceView?.dynamic.get(id);
            const values = input.occurrenceView?.values?.get(id);
            return [
              id,
              dynamic === undefined && values === undefined
                ? node
                : {
                    ...node,
                    ...(values !== undefined ? { values } : {}),
                    ...(dynamic !== undefined ? { dynamic } : {}),
                  },
            ];
          }),
        );
  const effectiveGraph: GraphDef =
    effective === undefined
      ? occurrenceNodes === def.nodes
        ? def
        : { ...def, nodes: occurrenceNodes }
      : (() => {
          const occupied = new Set([
            ...Object.keys(def.nodes),
            ...Object.keys(def.reroutes),
          ]);
          const links = Object.fromEntries(
            effective.links
              .filter(
                (link) =>
                  !(
                    isPortEndpoint(link.from.endpoint) &&
                    link.from.endpoint.node === DINKSTER_REGION_PSEUDO_NODE
                  ),
              )
              .map((link, index) => {
                let id =
                  link.identity.kind === "definition"
                    ? (link.identity.linkId as string)
                    : `__occurrence_scene_${index}`;
                while (occupied.has(id)) id += "_";
                occupied.add(id);
                const linkId = id as import("@dinkster/core").LinkId;
                solverLinkId.set(link.identity, linkId);
                return [
                  id,
                  {
                    id: linkId,
                    from: link.from.endpoint,
                    to: link.to.endpoint,
                  },
                ];
              }),
          ) as GraphDef["links"];
          return {
            ...def,
            nodes: occurrenceNodes,
            links,
            nets: {},
          };
        })();
  const baseConnectivityOf = buildGraphConnectivity(effectiveGraph);
  const projectedInputs = new Map<string, Set<string>>();
  const projectedInputPorts = new Map<string, Set<string>>();
  const projectedOutputs = new Map<string, Set<string>>();
  for (const link of effective?.projectedParentLinks ?? []) {
    if (link.from.graphId === def.id && isPortEndpoint(link.from.endpoint)) {
      const set =
        projectedOutputs.get(link.from.endpoint.node) ?? new Set<string>();
      set.add(link.from.endpoint.port);
      projectedOutputs.set(link.from.endpoint.node, set);
    }
    if (link.to.graphId === def.id && isPortEndpoint(link.to.endpoint)) {
      const set =
        projectedInputs.get(link.to.endpoint.node) ?? new Set<string>();
      set.add(link.to.endpoint.port);
      projectedInputs.set(link.to.endpoint.node, set);
      const ports =
        projectedInputPorts.get(link.to.endpoint.node) ?? new Set<string>();
      ports.add(link.to.endpoint.port);
      projectedInputPorts.set(link.to.endpoint.node, ports);
    }
  }
  const connectivityOf = (nodeId: import("@dinkster/core").NodeId) => {
    const base = baseConnectivityOf(nodeId);
    return {
      isWidgetTapConnected: (port: string) =>
        base.isWidgetTapConnected?.(port) ?? false,
      isInputBound: (port: string) => base.isInputBound?.(port) ?? false,
      isInputConnected: (port: string) =>
        projectedInputs.get(nodeId)?.has(port) || base.isInputConnected(port),
      isOutputConnected: (port: string, kind?: "port" | "tap") =>
        (kind !== "tap" && projectedOutputs.get(nodeId)?.has(port)) ||
        base.isOutputConnected(port, kind),
      inputPorts: () => [
        ...new Set([
          ...(base.inputPorts?.() ?? []),
          ...(projectedInputPorts.get(nodeId) ?? []),
        ]),
      ],
      outputPorts: () => [
        ...new Set([
          ...(base.outputPorts?.() ?? []),
          ...(projectedOutputs.get(nodeId) ?? []),
        ]),
      ],
    };
  };

  // Solving is deliberately downstream from elaboration in core. Scene
  // layout still uses the elaborated interface for its structure, then each
  // visible pin receives the solver's display type. Keeping this substitution
  // here (rather than teaching layout about graph constraints) preserves the
  // document -> elaboration -> solving -> rendering dependency direction.
  const {
    constraints: parentConstraints,
    types: parentInputTypes,
    boundaryTypes,
    outputListCountOf,
    outputListCountEstimateOf,
    outputListCountFilesOf,
    outputListCountEstimateReadOf,
  } = projectionSolver.parentTypesOf(
    effective,
    input.graphId,
    input.occurrence?.owner,
  );
  typeSolver ??= occurrenceTypeSolver(input.document, input.resolve);
  let solveKeep: SolveKeep | undefined;
  const solveOptions = {
    resolveNode: (node: NodeData) =>
      resolveNode(input.graphId, node, sourcePath),
    connectivityOf,
    projectedInputs: parentConstraints,
    boundaryTypes,
    ...(input.fileFacts === undefined ? {} : { fileFacts: input.fileFacts }),
    // The solver keeps the port tables of the nodes this picture keeps.
    ...(keepable
      ? {
          kept: {
            prior: prior?.solve,
            touched: (node: NodeId) => rewiredAll || rewired.has(node),
            touchedNodes: { all: rewiredAll, nodes: rewired },
            standardResolveNode: true,
            graphsStand:
              prior !== undefined &&
              prior.document.graphs === input.document.graphs &&
              prior.document.root === input.document.root,
            out: (keep: SolveKeep) => {
              solveKeep = keep;
            },
          },
        }
      : {}),
    ...(outputListCountOf === undefined ? {} : { outputListCountOf }),
    ...(outputListCountEstimateOf === undefined
      ? {}
      : { outputListCountEstimateOf }),
    ...(outputListCountFilesOf === undefined ? {} : { outputListCountFilesOf }),
    ...(outputListCountEstimateReadOf === undefined
      ? {}
      : { outputListCountEstimateReadOf }),
  };
  const solvedTypes = solveGraphTypes(
    effectiveGraph,
    input.resolve,
    solveOptions,
  );
  // A retained output has no live path through the node. Its outside wire
  // can still supply a display colour without entering the type solve.
  // Worked out when a pin first asks, as a kept picture may ask for none.
  let outputConsumers: Map<string, Set<string>> | undefined;
  const outputConsumerTypes = (
    key: string,
  ): ReadonlySet<string> | undefined => {
    if (outputConsumers === undefined) {
      outputConsumers = new Map();
      for (const link of Object.values(rerouteGraph.links)) {
        if (isPortEndpoint(link.to))
          rememberConsumer(outputConsumers, link.from, link.to);
      }
      for (const net of Object.values(rerouteGraph.nets)) {
        for (const sink of net.sinks)
          rememberConsumer(outputConsumers, net.source, sink);
      }
    }
    return outputConsumers.get(key);
  };
  const rememberConsumer = (
    into: Map<string, Set<string>>,
    from: LinkEndpoint,
    to: PortRef,
  ): void => {
    const type = solvedTypes.portTypeOf(to.node, "input", to.port);
    const name = type === undefined ? undefined : canonicalTypeIdOf(type);
    if (name === undefined) return;
    for (const trace of traceEndpointAll(rerouteGraph, from, rerouteIndex)) {
      if (trace.kind !== "output") continue;
      const key = portRefKey(trace.ref);
      let names = into.get(key);
      if (names === undefined) into.set(key, (names = new Set()));
      names.add(name);
    }
  };
  parentConstraints.forEach((constraint, index) => {
    const type = solvedTypes.projectedInputTypeOf(index);
    if (type !== undefined) parentInputTypes.set(constraint.identity, type);
  });
  const replacementInputType = (
    node: NodeId,
    port: string,
    replaceBinding: boolean,
  ): TypeExpr | undefined => {
    if (
      !replaceBinding &&
      (projectedInputs.get(node)?.has(port) ||
        !baseConnectivityOf(node).isInputConnected(port))
    )
      return undefined;
    return solvedTypes.replacementInputTypeOf(node, port, replaceBinding);
  };
  // Definition-owned identities (the shown body graph's own links and net
  // sinks) keep their ordinary scene ids so every selection/gesture seam
  // stays on the prior definition command paths; only occurrence-owned
  // identities (parent, parentNetSink, parentLeg, occurrence) are routed
  // through the occurrence planner seam.
  const definitionNetSinkSceneId = (
    identity: Extract<EffectiveLinkIdentity, { kind: "definitionNetSink" }>,
  ): string | undefined => {
    const index = def.nets[identity.netId]?.sinks.findIndex(
      (sink) => portRefKey(sink) === portRefKey(identity.to),
    );
    return index === undefined || index < 0
      ? undefined
      : netDeliveryLinkId(identity.netId, index);
  };
  const occurrenceOwnedIdentity = (identity: EffectiveLinkIdentity): boolean =>
    identity.kind !== "definition" && identity.kind !== "definitionNetSink";
  const effectiveSceneId = (identity: EffectiveLinkIdentity): string =>
    identity.kind === "definition"
      ? identity.linkId
      : identity.kind === "definitionNetSink"
        ? (definitionNetSinkSceneId(identity) ??
          `@effective:${JSON.stringify(identity)}`)
        : `@effective:${JSON.stringify(identity)}`;
  const solverToScene = new Map(
    [...solverLinkId].map(([identity, id]) => [
      id as string,
      effectiveSceneId(identity),
    ]),
  );
  const renderSolverLabels = (text: string): string => {
    let rendered = text;
    for (const [solverId, sceneId] of solverToScene)
      rendered = rendered.replaceAll(`link '${solverId}'`, `link '${sceneId}'`);
    return rendered;
  };
  const priorBlock =
    keepable &&
    def.boundary === undefined &&
    effective === undefined &&
    !rewiredAll &&
    rewired.size === 0 &&
    prior?.block !== undefined &&
    !prior.block.hasFallbackNodePosition &&
    !prior.block.hasFallbackReroutePosition &&
    prior.viewReroutes === graphView?.reroutes &&
    sameMembers(prior.block.collapsedNets, collapsedNets) &&
    structuralEqual(prior.block.authoredNetViews, authoredNetViews) &&
    [...prior.block.catalogSchemas].every(
      ([type, schema]) => input.resolve(type) === schema,
    )
      ? prior.block
      : undefined;

  const changedDefNodeIds: string[] = [];
  let canBlockReuse = priorBlock !== undefined;
  if (canBlockReuse && prior!.def.nodes !== def.nodes) {
    const keys = Object.keys(def.nodes);
    if (keys.length !== priorBlock!.nodeIds.length) {
      canBlockReuse = false;
    } else {
      for (let i = 0; i < keys.length; i++) {
        const id = keys[i]!;
        if (id !== priorBlock!.nodeIds[i]) {
          canBlockReuse = false;
          break;
        }
        if (prior!.def.nodes[id] !== def.nodes[id]) changedDefNodeIds.push(id);
      }
    }
  }
  const changedViewNodeIds: string[] = [];
  if (canBlockReuse && priorBlock!.viewNodes !== viewNodes) {
    for (const id of priorBlock!.nodeIds) {
      if (priorBlock!.viewNodes[id] !== viewNodes[id]) {
        if (viewNodes[id]?.position === undefined) {
          canBlockReuse = false;
          break;
        }
        changedViewNodeIds.push(id);
      }
    }
  }

  let nextCatalogSchemas: Map<string, NodeSchema | undefined> | undefined;
  let nextPrimitiveNodeSet: Set<string> | undefined;
  let nextPrimitiveNodeIds: readonly string[] | undefined;
  let nextSubgraphNodeIds: Set<string> | undefined;
  let nextRepeatNodeIds: Set<string> | undefined;
  let nextVirtualNodeIds: Set<string> | undefined;
  let nextListCountNodeIds: Set<string> | undefined;

  if (canBlockReuse) {
    nextPrimitiveNodeIds = priorBlock!.primitiveNodeIds;
    if (changedDefNodeIds.length > 0) {
      let primitiveSetChanged = false;
      for (const id of changedDefNodeIds) {
        const node: NodeData = def.nodes[id]!;
        const isSub = subgraphDefIdOf(node.type) !== undefined;
        const declared = isSub ? undefined : input.resolve(node.type);
        if (!isSub && !priorBlock!.catalogSchemas.has(node.type)) {
          nextCatalogSchemas ??= new Map(priorBlock!.catalogSchemas);
          nextCatalogSchemas.set(node.type, declared);
        }
        const isPrim =
          declared !== undefined && primitiveOf(declared) !== undefined;
        if (isPrim !== priorBlock!.primitiveNodeSet.has(id)) {
          nextPrimitiveNodeSet ??= new Set(priorBlock!.primitiveNodeSet);
          if (isPrim) nextPrimitiveNodeSet.add(id);
          else nextPrimitiveNodeSet.delete(id);
          primitiveSetChanged = true;
        }
        if (isSub !== priorBlock!.subgraphNodeIds.has(id)) {
          nextSubgraphNodeIds ??= new Set(priorBlock!.subgraphNodeIds);
          if (isSub) nextSubgraphNodeIds.add(id);
          else nextSubgraphNodeIds.delete(id);
        }
        const isRepeat = node.region?.kind === "repeat";
        if (isRepeat !== priorBlock!.repeatNodeIds.has(id)) {
          nextRepeatNodeIds ??= new Set(priorBlock!.repeatNodeIds);
          if (isRepeat) nextRepeatNodeIds.add(id);
          else nextRepeatNodeIds.delete(id);
        }
        const isVirt = node.virtual === true;
        if (isVirt !== priorBlock!.virtualNodeIds.has(id)) {
          nextVirtualNodeIds ??= new Set(priorBlock!.virtualNodeIds);
          if (isVirt) nextVirtualNodeIds.add(id);
          else nextVirtualNodeIds.delete(id);
        }
        const resolvedForCounts = input.resolve(node.type);
        const hasListCount =
          resolvedForCounts !== undefined &&
          inputsOf(resolvedForCounts).some((f) => f.listCountOf !== undefined);
        if (hasListCount !== priorBlock!.listCountNodeIds.has(id)) {
          nextListCountNodeIds ??= new Set(priorBlock!.listCountNodeIds);
          if (hasListCount) nextListCountNodeIds.add(id);
          else nextListCountNodeIds.delete(id);
        }
      }
      if (primitiveSetChanged) {
        const activePrim = nextPrimitiveNodeSet!;
        nextPrimitiveNodeIds = priorBlock!.nodeIds.filter((id) =>
          activePrim.has(id),
        );
      }
    }
    if (prior!.document.graphs !== input.document.graphs) {
      const activeSubs = nextSubgraphNodeIds ?? priorBlock!.subgraphNodeIds;
      for (const id of activeSubs) {
        const node: NodeData = def.nodes[id]!;
        const resolvedForCounts = input.resolve(node.type);
        const hasListCount =
          resolvedForCounts !== undefined &&
          inputsOf(resolvedForCounts).some((f) => f.listCountOf !== undefined);
        if (
          hasListCount !==
          (nextListCountNodeIds ?? priorBlock!.listCountNodeIds).has(id)
        ) {
          nextListCountNodeIds ??= new Set(priorBlock!.listCountNodeIds);
          if (hasListCount) nextListCountNodeIds.add(id);
          else nextListCountNodeIds.delete(id);
        }
      }
    }
  }

  const wireGroupsForReuse = canBlockReuse
    ? wireGroupsOf(rerouteGraph)
    : undefined;
  // A primitive whose fed fields share no value shows the problem on its
  // value pin and on each wire it sends here; the value and wires stay.
  const primitiveDiagnostics: Diagnostic[] = [];
  if (canBlockReuse) {
    const skipPrimDiag =
      prior!.document.graphs === input.document.graphs &&
      prior!.document.root === input.document.root &&
      priorBlock!.solverDiagnostics.length === 0;
    if (!skipPrimDiag)
      for (const id of nextPrimitiveNodeIds!) {
        const node: NodeData = def.nodes[id]!;
        const base = input.resolve(node.type);
        const shape = base && primitiveOf(base);
        if (!shape) continue;
        const diags = resolvePrimitive(
          input.graphId,
          node,
          sourcePath,
        )?.diagnostics;
        if (!diags?.length) continue;
        const group = wireGroupsForReuse!.groupOf.get(node.id);
        const candidateLinks =
          group === undefined ? [] : wireGroupsForReuse!.groups[group]!.links;
        for (const diagnostic of diags) {
          primitiveDiagnostics.push({
            ...diagnostic,
            anchor: { port: { node: node.id, port: asPortId(shape.value.id) } },
          });
          for (const link of candidateLinks) {
            if (
              isPortEndpoint(link.from) &&
              link.from.node === node.id &&
              link.from.port === shape.output.id
            )
              primitiveDiagnostics.push({
                ...diagnostic,
                anchor: { link: link.id },
              });
          }
        }
      }
  } else {
    for (const node of Object.values(def.nodes)) {
      const base = input.resolve(node.type);
      const shape = base && primitiveOf(base);
      if (!shape) continue;
      for (const diagnostic of resolvePrimitive(input.graphId, node, sourcePath)
        ?.diagnostics ?? []) {
        primitiveDiagnostics.push({
          ...diagnostic,
          anchor: { port: { node: node.id, port: asPortId(shape.value.id) } },
        });
        for (const link of Object.values(def.links)) {
          if (
            isPortEndpoint(link.from) &&
            link.from.node === node.id &&
            link.from.port === shape.output.id
          )
            primitiveDiagnostics.push({
              ...diagnostic,
              anchor: { link: link.id },
            });
        }
      }
    }
  }
  const solverDiagnostics = [
    ...solvedTypes.diagnostics.map((diagnostic): Diagnostic => {
      const link = diagnostic.anchor?.link;
      const renderedLink =
        link === undefined ? undefined : solverToScene.get(link);
      const edges = diagnostic.data?.["edges"];
      const renderedEdges = Array.isArray(edges)
        ? edges.map((edge) =>
            typeof edge === "string" ? renderSolverLabels(edge) : edge,
          )
        : undefined;
      const renderedMessage = renderSolverLabels(diagnostic.message);
      if (
        renderedLink === undefined &&
        renderedEdges === undefined &&
        renderedMessage === diagnostic.message
      )
        return diagnostic;
      return {
        ...diagnostic,
        message: renderedMessage,
        ...(renderedLink === undefined
          ? {}
          : {
              anchor: {
                ...diagnostic.anchor,
                link: renderedLink as import("@dinkster/core").LinkId,
              },
            }),
        ...(renderedEdges === undefined
          ? {}
          : { data: { ...diagnostic.data, edges: renderedEdges } }),
      };
    }),
    ...primitiveDiagnostics,
  ];

  /** Ports with a solver error or warning, by node: rows with a problem show even when hidden. */
  const problemPorts = new Map<string, Set<string>>();
  for (const d of solverDiagnostics) {
    const ref = d.anchor?.port;
    if (ref === undefined) continue;
    if (d.severity === "info") continue;
    let ports = problemPorts.get(ref.node);
    if (!ports) problemPorts.set(ref.node, (ports = new Set()));
    ports.add(ref.port);
  }
  /** Solver problems by the scene link they name, in their order, so each wire finds its own without a scan. */
  const linkDiagnostics = new Map<string, Diagnostic[]>();
  for (const diagnostic of solverDiagnostics) {
    const named = new Set<string>();
    if (diagnostic.anchor?.link !== undefined)
      named.add(diagnostic.anchor.link);
    const edges = diagnostic.data?.["edges"];
    if (diagnostic.code === "solve.varConflict" && Array.isArray(edges)) {
      for (const edge of edges)
        if (
          typeof edge === "string" &&
          edge.length >= 7 &&
          edge.startsWith("link '") &&
          edge.endsWith("'")
        )
          named.add(edge.slice(6, -1));
    }
    for (const id of named) {
      let listed = linkDiagnostics.get(id);
      if (listed === undefined) linkDiagnostics.set(id, (listed = []));
      listed.push(diagnostic);
    }
  }

  const activeListCountNodes = canBlockReuse
    ? (nextListCountNodeIds ?? priorBlock!.listCountNodeIds)
    : undefined;
  const countValues =
    sourcePath === undefined ||
    (activeListCountNodes !== undefined && activeListCountNodes.size === 0)
      ? new Map<string, Readonly<Record<string, number>>>()
      : estimatedListCountValues(
          input.document,
          input.resolve,
          input.graphId,
          sourcePath,
          {
            ...(input.fileFacts === undefined
              ? {}
              : { fileFacts: input.fileFacts }),
            ...(input.listCountEstimateOf === undefined
              ? {}
              : { estimateOf: input.listCountEstimateOf }),
            ...(input.listCountFallback === undefined
              ? {}
              : { fallbackCounts: input.listCountFallback }),
          },
          input.listCountChoices,
        );
  const subgraphCounts =
    canBlockReuse &&
    prior!.document.graphs === input.document.graphs &&
    prior!.document.root === input.document.root
      ? priorBlock!.subgraphCounts
      : subgraphOccurrenceCounts(input.document);
  // Declared field warnings also belong in Problems, where picking one
  // moves to its field. Several projected ports can share one selection.
  const fieldDiagnostics = new Map<string, Diagnostic>();
  const cardinalityFrom: SceneLive["cardinalityFrom"] = (
    nodeId,
    path,
    source,
  ) => {
    typeSolver ??= occurrenceTypeSolver(input.document, input.resolve);
    return typeSolver.incomingCardinalityOf(
      input.graphId,
      sourcePath ?? [],
      asNodeId(nodeId),
      path,
      source,
    );
  };
  live = prior?.live ?? {
    input,
    solved: solvedTypes,
    connectivityOf,
    cardinalityFrom,
  };
  live.input = input;
  live.solved = solvedTypes;
  live.connectivityOf = connectivityOf;
  live.cardinalityFrom = cardinalityFrom;

  let nodes: SceneNode[] = [];
  const byId = new Map<string, SceneNode>();
  let nodeIndexById: ReadonlyMap<string, number> | undefined = canBlockReuse
    ? priorBlock!.nodeIndexById
    : undefined;
  const nodeById = (id: string): SceneNode | undefined => {
    const direct = byId.get(id);
    if (direct !== undefined) return direct;
    const idx = nodeIndexById?.get(id);
    return idx === undefined ? undefined : nodes[idx];
  };
  let keptNodes:
    | Map<string, KeptNode>
    | ReadonlyMap<string, KeptNode>
    | undefined = keepable ? new Map<string, KeptNode>() : undefined;
  let ownDiagnostics: Diagnostic[] = [];
  const noteField = (diagnostic: Diagnostic, recordGlobal = true): void => {
    if (recordGlobal)
      fieldDiagnostics.set(JSON.stringify(diagnostic), diagnostic);
    ownDiagnostics.push(diagnostic);
  };
  let fallbackY = 0;
  const buildOrKeepNode = (
    node: NodeData,
    pos: { readonly x: number; readonly y: number },
    recordGlobalDiagnostics: boolean,
  ): { sceneNode: SceneNode; keptEntry: KeptNode | undefined } => {
    const view = viewNodes[node.id];
    ownDiagnostics = [];
    /** A laid-out pin with the type and list count the solve gives it. */
    const solvedPin = (
      elaborated: ElaboratedInterface | undefined,
      definitionId: string | undefined,
    ) => {
      const unwiredBindings = new Map<string, TypeExpr>();
      for (const item of elaborated === undefined
        ? []
        : elabInputsOf(elaborated)) {
        const origin = item.origin;
        if (
          origin.kind !== "slot" ||
          origin.typeTemplateId === undefined ||
          connectedByNode
            .get(node.id)
            ?.has(connectedPortKey("in", item.address.port))
        )
          continue;
        const names = [
          ...new Set(
            origin.variants?.flatMap(
              (variant) => atomNamesOf(variant.type) ?? [],
            ),
          ),
        ];
        if (names.length > 1)
          unwiredBindings.set(origin.typeTemplateId, { kind: "union", names });
      }
      return (pin: NodeLayout["pins"][number]) => {
        const fileRow =
          elaborated &&
          elabInputsOf(elaborated).find(
            (item) =>
              item.spec.fileReader !== undefined &&
              item.address.port === pin.address.port,
          );
        const disconnected =
          pin.direction === "in" &&
          !connectedByNode
            .get(node.id)
            ?.has(connectedPortKey("in", pin.portId));
        const accepted =
          disconnected && pin.dynamicSlot !== undefined
            ? [
                ...new Set(
                  pin.dynamicSlot.variants.flatMap(
                    (variant) => atomNamesOf(variant.type) ?? [],
                  ),
                ),
              ]
            : [];
        const declared =
          accepted.length > 1
            ? { kind: "union" as const, names: accepted }
            : pin.type;
        const outputType =
          pin.direction === "out" &&
          pin.widgetTap !== true &&
          !connectedByNode
            .get(node.id)
            ?.has(connectedPortKey("out", pin.portId))
            ? displayWithBindings(pin.type, unwiredBindings)
            : pin.type;
        let type =
          pin.widgetTap === true ||
          (pin.direction === "in" && fileRow !== undefined) ||
          (disconnected && (atomNamesOf(declared)?.length ?? 0) > 1)
            ? declared
            : outputType !== pin.type
              ? outputType
              : (solvedTypes.portTypeOf(
                  asNodeId(node.id),
                  pin.direction === "in" ? "input" : "output",
                  pin.portId,
                ) ?? pin.type);
        if (
          pin.direction === "out" &&
          pin.widgetTap !== true &&
          pin.kept !== undefined &&
          matchVariableOf(pin.type) !== undefined
        ) {
          const names = [
            ...(outputConsumerTypes(
              portRefKey({ node: node.id, port: asPortId(pin.portId) }),
            ) ?? []),
          ];
          if (names.length === 1) type = typeExprFromTypeId(names[0]!);
          else if (names.length > 1) type = { kind: "union", names };
        }
        if (
          node.region?.kind === "repeat" &&
          pin.direction === "out" &&
          pin.widgetTap !== true &&
          sourcePath !== undefined
        ) {
          const body =
            definitionId === undefined
              ? undefined
              : input.document.graphs[definitionId];
          const item = boundaryItems(body?.boundary, "outputs").find(
            (item) => item.id === pin.portId,
          );
          const owner = { instancePath: sourcePath, node: asNodeId(node.id) };
          const source =
            item === undefined || body === undefined
              ? undefined
              : resolveOccurrenceLinkEndpoint(
                  input.document,
                  input.resolve,
                  owner,
                  {
                    kind: "boundary",
                    occurrence: owner,
                    address: { port: asPortId(item.id) },
                    route: [
                      {
                        graph: body.id,
                        boundaryId: item.id,
                        binding: item.binds,
                      },
                    ],
                  },
                  "from",
                ).endpoint;
          const solved =
            source === undefined
              ? undefined
              : typeSolver!.solve(source.graphId, source.instancePath);
          const trace =
            source === undefined || solved === undefined
              ? undefined
              : traceEndpoint(
                  solved.graph,
                  source.endpoint,
                  buildRerouteIndex(solved.graph),
                );
          const bodyType =
            trace?.kind === "output"
              ? solved?.result.portTypeOf(
                  trace.ref.node,
                  "output",
                  trace.ref.port,
                )
              : trace?.kind === "tapValue"
                ? solved?.result.portTypeOf(trace.node, "input", trace.input)
                : undefined;
          const role = node.region.outputRoles?.[pin.portId]?.kind ?? "gather";
          // Definition inference cannot retain U = list<V>; occurrence inputs can resolve the body's output.
          if (
            bodyType !== undefined &&
            (canonicalTypeIdOf(bodyType) !== undefined ||
              canonicalTypeIdOf(type) === undefined)
          ) {
            if (role === "gather" || role === "compact")
              type = { kind: "list", element: bodyType };
            else if (role === "flatten" || role === "last") type = bodyType;
          }
        }
        const listCountFact = solvedTypes.listCountFactOf(
          asNodeId(node.id),
          pin.direction === "in" || pin.widgetTap === true ? "input" : "output",
          pin.portId,
        );
        const matchVariable =
          pin.type.kind === "variable"
            ? pin.type.templateId
            : pin.type.kind === "list" ||
                pin.type.kind === "asset" ||
                pin.type.kind === "stream"
              ? matchVariableOf(pin.type)
              : undefined;
        const matchConstraint = matchConstraintOf(pin.type);
        if (matchVariable === undefined) {
          return {
            ...pin,
            type,
            ...(listCountFact === undefined ? {} : { listCountFact }),
          };
        }
        return {
          ...pin,
          type,
          ...(listCountFact === undefined ? {} : { listCountFact }),
          matchVariable,
          ...(matchConstraint !== undefined ? { matchConstraint } : {}),
          ...(!sameTypeExpr(type, pin.type) ? { inferred: true as const } : {}),
        };
      };
    };
    const kept = rewiredAll ? undefined : prior?.nodes.get(node.id);
    // Nothing a wire brings this node can differ while the solve kept its group of wired nodes.
    const settled =
      kept !== undefined && solveKeep?.solvedAgain?.has(node.id) === false;
    if (
      kept !== undefined &&
      kept.node === node &&
      !kept.asked.far &&
      !rewired.has(node.id) &&
      (kept.view === view ||
        sameReferencesExcept(
          (kept.view ?? {}) as Readonly<Record<string, unknown>>,
          (view ?? {}) as Readonly<Record<string, unknown>>,
          "position",
        )) &&
      input.resolve(node.type) === kept.schema &&
      sameMembers(kept.problemPorts, problemPorts.get(node.id)) &&
      (kept.primitive === undefined ||
        structuralEqual(
          kept.primitive.effective,
          resolvePrimitive(input.graphId, node, sourcePath),
        )) &&
      (kept.definition === undefined ||
        (kept.definition.shown ===
          resolveNode.displayOf(input.graphId, node, sourcePath) &&
          structuralEqual(
            kept.definition.failure,
            resolveNode.failureOf(input.graphId, node, sourcePath),
          ) &&
          kept.definition.name ===
            input.document.graphs[subgraphDefIdOf(node.type)!]?.name &&
          kept.definition.uses ===
            (subgraphCounts.get(subgraphDefIdOf(node.type)!) ?? 0))) &&
      (node.virtual !== true ||
        structuralEqual(kept.virtual, input.renderVirtualNode?.(node))) &&
      sameMembers(kept.connected, connectedByNode.get(node.id)) &&
      sameMembers(kept.wireless, wirelessByNode.get(node.id)) &&
      structuralEqual(kept.countValues, countValues.get(node.id)) &&
      structuralEqual(kept.presentation, [
        input.editorControls?.[node.id],
        input.fieldStatus?.[node.id],
        input.buttonNoticeHeights?.[node.id],
      ]) &&
      kept.asked.reads.every(
        (read) =>
          (settled && WIRED_READS.has(read.name)) ||
          (read.name === "inputFacts" &&
            input.inputFactsStand?.(
              input.graphId,
              node.id,
              read.args[0] as string,
              read.answer,
            ) === true) ||
          structuralEqual(
            read.answer,
            heldAnswer(live, node.id, read.name, read.args),
          ),
      ) &&
      (kept.schema === undefined
        ? kept.missingTitle === input.missingNodeTitles?.get(node.type)
        : settled ||
          structuralEqual(
            kept.scene.layout.pins,
            kept.rawPins.map(solvedPin(kept.scene.elaborated, undefined)),
          )) &&
      (settled ||
        structuralEqual(
          kept.scene.previewType,
          kept.previewOutput === undefined
            ? undefined
            : (solvedTypes.portTypeOf(
                asNodeId(node.id),
                "output",
                kept.previewOutput.id,
              ) ?? kept.previewOutput.type),
        ))
    ) {
      for (const diagnostic of kept.diagnostics)
        noteField(diagnostic, recordGlobalDiagnostics);
      const sceneNode =
        kept.scene.x === pos.x && kept.scene.y === pos.y
          ? kept.scene
          : { ...kept.scene, x: pos.x, y: pos.y };
      const keptEntry = !keepable
        ? undefined
        : sceneNode === kept.scene && view === kept.view
          ? kept
          : { ...kept, scene: sceneNode, view };
      return { sceneNode, keptEntry };
    }
    const asked: KeptReads = { reads: [], far: false };
    const sectionOverrides = view?.sections
      ? Object.fromEntries(
          Object.entries(view.sections).map(([id, s]) => [id, s.collapsed]),
        )
      : undefined;
    const lineFolds = view?.lines
      ? Object.fromEntries(
          Object.entries(view.lines).map(([id, line]) => [id, line.folded]),
        )
      : undefined;
    const occurrenceDynamic = input.occurrenceView?.dynamic.get(node.id);
    const occurrenceValues = input.occurrenceView?.values?.get(node.id);
    const occurrenceControllers = input.occurrenceView?.controllers?.get(
      node.id,
    );
    const occurrenceNode =
      occurrenceDynamic === undefined &&
      occurrenceValues === undefined &&
      occurrenceControllers === undefined
        ? node
        : {
            ...node,
            ...(occurrenceValues !== undefined
              ? { values: occurrenceValues }
              : {}),
            ...(occurrenceDynamic !== undefined
              ? { dynamic: occurrenceDynamic }
              : {}),
            ...(occurrenceControllers !== undefined
              ? { controllers: occurrenceControllers }
              : {}),
          };
    const schema = resolveNode.displayOf(
      input.graphId,
      occurrenceNode,
      sourcePath,
    );
    // A subgraph whose own interface cannot be worked out has a known reason:
    // it is this node's error, and the node is not drawn as unrecognized.
    const failure = resolveNode.failureOf(
      input.graphId,
      occurrenceNode,
      sourcePath,
    );
    for (const diagnostic of failure) {
      const anchored = {
        ...diagnostic,
        origin: "compile" as const,
        refs: [{ graphId: input.graphId, nodeId: node.id }],
      };
      noteField(anchored, recordGlobalDiagnostics);
    }
    // A subgraph drawn without its interface is still titled by its name.
    const definitionId = subgraphDefIdOf(node.type);
    const definitionName =
      definitionId === undefined
        ? undefined
        : input.document.graphs[definitionId]?.name;
    const occurrences =
      definitionId === undefined ? 0 : (subgraphCounts.get(definitionId) ?? 0);
    const mark = canvasPaintTokens.badge.mark;
    const titleEndInset =
      definitionId === undefined
        ? undefined
        : (input.tokens.headerHeight - mark.size) / 2 +
          canvasPaintTokens.node.titleBadgeGap +
          titleBadgeWidth(
            occurrences >= 2 ? occurrences : undefined,
            (text) =>
              (measure(text, "title") * input.tokens.badgeTab.fontSize) /
              input.tokens.titleFontSize,
          ) +
          (node.region?.kind === "repeat"
            ? mark.size + canvasPaintTokens.badge.tab.gap
            : 0);
    const missingTitle =
      node.title ?? definitionName ?? input.missingNodeTitles?.get(node.type);
    const elaborated = schema
      ? elaborateShown(
          schema,
          occurrenceNode,
          liveConnectivity(live, node.id),
          node.id,
          problemPorts.get(node.id),
          view?.views,
          enclosingRuns && (node.mode ?? "active") === "active",
          asked,
        )
      : undefined;
    for (const diagnostic of elaborated?.diagnostics ?? []) {
      if (diagnostic.code === "elab.group.retainedOutputs") {
        const anchored = {
          ...diagnostic,
          refs: [{ graphId: input.graphId, nodeId: node.id }],
          ...(sourcePath === undefined
            ? {}
            : {
                anchor: {
                  occurrence: {
                    instancePath: sourcePath,
                    node: asNodeId(node.id),
                  },
                },
              }),
        };
        noteField(anchored, recordGlobalDiagnostics);
        continue;
      }
      const boundaryRef = diagnostic.refs?.find(
        (ref) => ref.portId !== undefined && ref.direction !== undefined,
      );
      if (
        diagnostic.code.startsWith("boundary.") &&
        boundaryRef?.portId !== undefined
      ) {
        const connectivity = connectivityOf(node.id);
        const forwardedConstruct = [
          ...boundaryItems(def.boundary, "inputs"),
          ...boundaryItems(def.boundary, "outputs"),
        ].some((item) =>
          [item.binds, ...(item.alsoBinds ?? [])].some(
            (binds) =>
              binds.kind === "construct" &&
              binds.node === node.id &&
              (binds.port === boundaryRef.portId ||
                boundaryRef.portId!.startsWith(`${binds.port}.`)),
          ),
        );
        if (
          diagnostic.code === "boundary.danglingNode" &&
          !forwardedConstruct &&
          !connectivity.isInputConnected(boundaryRef.portId) &&
          !connectivity.isOutputConnected(boundaryRef.portId)
        )
          continue;
        const anchored = {
          ...diagnostic,
          origin: "compile" as const,
          anchor: {
            port: {
              node: asNodeId(node.id),
              port: asPortId(boundaryRef.portId),
            },
            ...(sourcePath === undefined
              ? {}
              : {
                  occurrence: {
                    instancePath: sourcePath,
                    node: asNodeId(node.id),
                  },
                }),
          },
          refs: [{ ...boundaryRef, graphId: input.graphId, nodeId: node.id }],
        };
        noteField(anchored, recordGlobalDiagnostics);
      }
      const port = diagnostic.data?.["input"];
      if (
        (diagnostic.code !== "automatic.default" &&
          diagnostic.code !== "record-field-removed") ||
        typeof port !== "string"
      )
        continue;
      const selection =
        diagnostic.code === "record-field-removed"
          ? elabInputsOf(elaborated!).find((item) => item.spec.id === port)
              ?.recordSelectionRows
          : undefined;
      const valueKey =
        selection !== undefined && selection.length > 1
          ? `$record/${port}/${selection.length - 1}`
          : port;
      const anchored = {
        ...diagnostic,
        anchor: { port: { node: asNodeId(node.id), port: asPortId(port) } },
        refs: [
          {
            graphId: input.graphId,
            nodeId: node.id,
            portId: port,
            valueKey,
            direction: "input" as const,
          },
        ],
      };
      noteField(anchored, recordGlobalDiagnostics);
    }
    const baseLayout = schema
      ? layoutNode(
          schema,
          occurrenceNode,
          input.tokens,
          measure,
          input.widgetMeasure,
          {
            ...(input.seedControllerEnabled !== undefined
              ? { seedControllerEnabled: input.seedControllerEnabled }
              : {}),
            ...(titleEndInset === undefined ? {} : { titleEndInset }),
            ...(view?.collapsed === true ? { minimized: true as const } : {}),
            ...(view?.size ? { size: view.size } : {}),
            ...(view?.previewHeight === undefined
              ? {}
              : { previewHeight: view.previewHeight }),
            ...(sectionOverrides ? { sectionOverrides } : {}),
            ...(lineFolds ? { lineFolds } : {}),
            ...(view?.views ? { widgetRepresentations: view.views } : {}),
            ...(view?.textLines ? { textBoxLines: view.textLines } : {}),
            ...(view?.editors
              ? {
                  editorUnfolded: Object.fromEntries(
                    Object.entries(view.editors).map(([key, e]) => [
                      key,
                      e.unfolded,
                    ]),
                  ),
                }
              : {}),
            ...(view?.pictureHeights
              ? { pictureHeights: view.pictureHeights }
              : {}),
            ...(input.editorControls?.[node.id] === undefined
              ? {}
              : { editorControls: input.editorControls[node.id]! }),
            ...(input.fieldStatus?.[node.id] === undefined
              ? {}
              : { fieldStatus: input.fieldStatus[node.id]! }),
            ...(view?.histogramVisibility
              ? { histogramVisibility: view.histogramVisibility }
              : {}),
            ...(input.buttonNoticeHeights?.[node.id] === undefined
              ? {}
              : { buttonNoticeHeights: input.buttonNoticeHeights[node.id] }),
            ...(connectedByNode.has(node.id)
              ? { connectedPorts: connectedByNode.get(node.id)! }
              : {}),
            ...(wirelessByNode.has(node.id)
              ? { wirelessInputs: wirelessByNode.get(node.id)! }
              : {}),
            ...(elaborated !== undefined ? { elaborated } : {}),
          },
        )
      : {
          ...missingLayout(
            missingTitle === undefined
              ? node
              : { ...node, title: missingTitle },
            input.tokens,
            measure,
            missingConnections(def, node.id),
            view?.size,
            view?.collapsed === true,
            input.schemasPending === true,
            input.document.environment?.nodes[node.type]?.inputLabels,
          ),
          ...(node.title === undefined && definitionName !== undefined
            ? { titleRenamed: false }
            : {}),
        };
    // Promoted fields retain their owning instance for value and menu
    // routing; the bound inner row displays the value without editing it.
    const optionsOwnerFor = (
      row: Extract<(typeof baseLayout.rows)[number], { kind: "widget" }>,
    ) => {
      if (row.optionsTarget === undefined) return undefined;
      const owner = input.occurrenceView?.valueOwners
        ?.get(node.id)
        ?.get(row.valueKey);
      if (owner === undefined) return undefined;
      const target = input.document.graphs[owner.graphId]?.nodes[owner.nodeId];
      const targetSchema = target && resolveNode(owner.graphId, target);
      if (!targetSchema) return undefined;
      // Value owners project only static promoted ports, so this is the
      // boundary's document id, not an elaborated member key.
      const route = resolveBoundaryRoute(
        targetSchema,
        {
          kind: "port",
          node: asNodeId(owner.nodeId),
          port: asPortId(owner.valueKey),
        },
        "input",
      );
      if (!route.ok) return undefined;
      return {
        owner: {
          graphId: owner.graphId,
          nodeId: owner.nodeId,
          construct: owner.valueKey,
        },
        ...(row.materialize === undefined
          ? {}
          : { materialize: row.materialize }),
      };
    };
    const rawLayout =
      schema && input.occurrenceView
        ? {
            ...baseLayout,
            pins: baseLayout.pins.map((pin) => {
              const slot = pin.dynamicSlot;
              const owner =
                slot &&
                input
                  .occurrenceView!.valueOwners?.get(node.id)
                  ?.get(slot.construct);
              return owner === undefined
                ? pin
                : {
                    ...pin,
                    dynamicSlot: {
                      ...slot!,
                      construct: owner.valueKey,
                      owner: { graphId: owner.graphId, nodeId: owner.nodeId },
                    },
                  };
            }),
            rows: baseLayout.rows.map((row) => {
              if (row.kind !== "widget") return row;
              const optionsOwner = optionsOwnerFor(row);
              const menuRow =
                optionsOwner === undefined
                  ? row
                  : {
                      ...row,
                      optionsTarget: { ...row.optionsTarget!, ...optionsOwner },
                    };
              const valueOwner = input
                .occurrenceView!.valueOwners?.get(node.id)
                ?.get(row.recordSelection?.inputId ?? row.valueKey);
              return valueOwner === undefined
                ? menuRow
                : {
                    ...menuRow,
                    familyOwner: {
                      graphId: valueOwner.graphId,
                      nodeId: valueOwner.nodeId,
                      construct: row.recordSelection?.inputId ?? row.valueKey,
                      valueKey: valueOwner.valueKey,
                    },
                  };
            }),
          }
        : baseLayout;
    const layoutWithPorts = schema
      ? {
          ...rawLayout,
          rows: rawLayout.rows.map((row) =>
            row.kind !== "widget" ||
            row.recordSelection === undefined ||
            row.familyOwner !== undefined
              ? row
              : {
                  ...row,
                  familyOwner: {
                    graphId: def.id,
                    nodeId: node.id,
                    construct: row.recordSelection.inputId,
                    valueKey: row.recordSelection.inputId,
                  },
                },
          ),
          pins: rawLayout.pins.map(solvedPin(elaborated, definitionId)),
        }
      : rawLayout;
    const virtual =
      node.virtual === true
        ? input.renderVirtualNode?.(occurrenceNode)
        : undefined;
    const layout =
      virtual === undefined
        ? layoutWithPorts
        : { ...layoutWithPorts, pins: [] };
    const foldedSections =
      elaborated?.items
        .filter((item) => item.kind === "section")
        .map((item) => item.spec.id) ?? [];
    const hidesFields =
      view?.collapsed === true ||
      baseLayout.rows.some((row) => row.kind === "section" && row.collapsed);
    const fieldRows =
      schema && hidesFields
        ? layoutNode(
            schema,
            occurrenceNode,
            input.tokens,
            measure,
            input.widgetMeasure,
            {
              ...(input.seedControllerEnabled !== undefined
                ? { seedControllerEnabled: input.seedControllerEnabled }
                : {}),
              sectionOverrides: Object.fromEntries(
                foldedSections.map((id) => [id, false]),
              ),
              ...(view?.views ? { widgetRepresentations: view.views } : {}),
              ...(elaborated !== undefined ? { elaborated } : {}),
            },
          ).rows.filter((row) => row.kind === "widget")
        : undefined;
    const replaces =
      elaborated !== undefined &&
      layout.pins.some(
        (pin) =>
          pin.direction === "in" &&
          (pin.matchVariable !== undefined || pin.dynamicSlot !== undefined),
      );
    if (replaces) {
      replacementTypesByInterface.set(
        elaborated,
        keepable
          ? liveReplacementTypes(live, node.id)
          : (port, replaceBinding) =>
              replacementInputType(node.id, port, replaceBinding),
      );
    }
    const previewOutputs =
      elaborated === undefined
        ? []
        : elabOutputsOf(elaborated)
            .filter(
              (item) =>
                item.kept === undefined &&
                item.wireable !== false &&
                item.spec.preview === true,
            )
            .map((item) => item.spec);
    const previewOutput =
      previewOutputs.find((output) => output.type.kind === "variable") ??
      (previewOutputs.length === 1 ? previewOutputs[0] : undefined);
    const previewType =
      previewOutput === undefined
        ? undefined
        : (solvedTypes.portTypeOf(
            asNodeId(node.id),
            "output",
            previewOutput.id,
          ) ?? previewOutput.type);
    const sceneNode: SceneNode = {
      id: node.id,
      x: pos.x,
      y: pos.y,
      layout,
      node: occurrenceNode,
      ...(virtual !== undefined ? { virtual } : {}),
      ...(elaborated !== undefined ? { elaborated } : {}),
      ...(fieldRows !== undefined ? { fieldRows } : {}),
      ...(schema !== undefined && hasPreviewSurface(schema)
        ? { previewCapable: true as const }
        : {}),
      ...(previewType === undefined ? {} : { previewType }),
      ...(previewOutput !== undefined &&
      canonicalTypeIdOf(previewOutput.type) === undefined
        ? { previewKindInTitle: true as const }
        : {}),
      ...(schema?.previewSection === false
        ? { previewSection: false as const }
        : {}),
      ...(elaborated?.items.some(
        (item) =>
          item.kind === "editor" && item.widget.options["preview"] === true,
      )
        ? { previewInBody: true as const }
        : {}),
      ...(canonicalTypeIdOf(previewType ?? { kind: "wildcard" }) === "AUDIO"
        ? { audioPreview: true as const }
        : {}),
      ...(canonicalTypeIdOf(previewType ?? { kind: "wildcard" }) === "VIDEO"
        ? { videoPreview: true as const }
        : {}),
      ...(previewOutputs.some(
        (output) =>
          output.type.kind === "concrete" && output.type.name === "STRING",
      )
        ? { textPreview: true as const }
        : {}),
      ...(schema?.mirror?.kind === "expression" &&
      isMathExpressionGrammar(schema.mirror.grammarVersion)
        ? { textResultRow: true as const }
        : {}),
      ...((view?.previewFolded ??
      layout.rows.some(
        (row) =>
          row.kind === "widget" &&
          IN_NODE_EDITORS[row.viewId]?.picture !== undefined,
      ))
        ? { previewFolded: true as const }
        : {}),
      ...(view?.collapsed === true && view.minimizedPreviewOpen === true
        ? { minimizedPreviewOpen: true as const }
        : {}),
      ...(view?.color !== undefined ? { color: view.color } : {}),
      isSubgraph: subgraphDefIdOf(node.type) !== undefined,
      ...(node.region !== undefined ? { regionKind: node.region.kind } : {}),
      ...(schema || failure.length > 0
        ? {}
        : input.schemasPending === true
          ? { schemaPending: true }
          : { unrecognized: true, missingSchema: true }),
    };
    const declared = input.resolve(node.type);
    const primitive =
      declared !== undefined && primitiveOf(declared) !== undefined;
    const keptEntry: KeptNode | undefined =
      keepable &&
      occurrenceNode === node &&
      node.region === undefined &&
      (schema === undefined
        ? failure.length === 0 &&
          declared === undefined &&
          definitionId === undefined
        : elaborated !== undefined &&
          (primitive || declared === schema || definitionId !== undefined))
        ? {
            node,
            view,
            schema: declared,
            missingTitle: input.missingNodeTitles?.get(node.type),
            primitive: primitive
              ? { effective: resolvePrimitive(input.graphId, node, sourcePath) }
              : undefined,
            definition:
              definitionId === undefined
                ? undefined
                : {
                    shown: schema,
                    failure,
                    name: definitionName,
                    uses: occurrences,
                  },
            virtual,
            scene: sceneNode,
            rawPins: rawLayout.pins,
            asked,
            replaces,
            diagnostics: ownDiagnostics,
            previewOutput:
              previewOutput === undefined
                ? undefined
                : { id: previewOutput.id, type: previewOutput.type },
            problemPorts: problemPorts.get(node.id),
            countValues: countValues.get(node.id),
            connected: connectedByNode.get(node.id),
            wireless: wirelessByNode.get(node.id),
            presentation: [
              input.editorControls?.[node.id],
              input.fieldStatus?.[node.id],
              input.buttonNoticeHeights?.[node.id],
            ],
          }
        : undefined;
    return { sceneNode, keptEntry };
  };

  let dirtyNodes: Set<string> | undefined;
  let dirtyGroups: Set<number> | undefined;
  let nextUnkeptNodeIds: Set<string> | undefined;
  let nextExternalReadNodeIds: Set<string> | undefined;
  let nextWiredReadNodeIds: Set<string> | undefined;
  let nextMissingSchemaNodeIds: Set<string> | undefined;
  let nextDiagnosticNodeIds: Set<string> | undefined;

  if (canBlockReuse) {
    dirtyNodes = new Set<string>();
    for (const id of priorBlock!.unkeptNodeIds) dirtyNodes.add(id);
    for (const id of changedDefNodeIds) dirtyNodes.add(id);
    for (const id of changedViewNodeIds) dirtyNodes.add(id);
    for (const id of solveKeep?.solvedAgain ?? [])
      if (Object.hasOwn(def.nodes, id)) dirtyNodes.add(id);
    for (const id of priorBlock!.problemPortNodeIds) {
      if (
        !sameMembers(prior!.nodes.get(id)?.problemPorts, problemPorts.get(id))
      )
        dirtyNodes.add(id);
    }
    for (const [id, ports] of problemPorts) {
      if (
        Object.hasOwn(def.nodes, id) &&
        !sameMembers(prior!.nodes.get(id)?.problemPorts, ports)
      )
        dirtyNodes.add(id);
    }
    if (prior!.document.graphs !== input.document.graphs) {
      for (const id of nextPrimitiveNodeIds!) {
        if (dirtyNodes.has(id)) continue;
        const kept = prior!.nodes.get(id);
        if (
          kept?.primitive === undefined ||
          !structuralEqual(
            kept.primitive.effective,
            resolvePrimitive(input.graphId, def.nodes[id]!, sourcePath),
          )
        ) {
          dirtyNodes.add(id);
        }
      }
    }
    if (
      prior!.document.graphs !== input.document.graphs ||
      prior!.document.root !== input.document.root
    ) {
      for (const id of nextSubgraphNodeIds ?? priorBlock!.subgraphNodeIds) {
        if (dirtyNodes.has(id)) continue;
        const kept = prior!.nodes.get(id);
        const node: NodeData = def.nodes[id]!;
        const defId = subgraphDefIdOf(node.type)!;
        if (
          kept?.definition === undefined ||
          kept.definition.shown !==
            resolveNode.displayOf(input.graphId, node, sourcePath) ||
          !structuralEqual(
            kept.definition.failure,
            resolveNode.failureOf(input.graphId, node, sourcePath),
          ) ||
          kept.definition.name !== input.document.graphs[defId]?.name ||
          kept.definition.uses !== (subgraphCounts.get(defId) ?? 0)
        ) {
          dirtyNodes.add(id);
        }
      }
    }
    for (const id of nextVirtualNodeIds ?? priorBlock!.virtualNodeIds) {
      const rendered = input.renderVirtualNode?.(def.nodes[id]!);
      if (!dirtyNodes.has(id)) {
        const kept = prior!.nodes.get(id);
        if (kept === undefined || !structuralEqual(kept.virtual, rendered))
          dirtyNodes.add(id);
      }
    }
    for (const id of priorBlock!.externalReadNodeIds) {
      const kept = prior!.nodes.get(id);
      if (kept === undefined) {
        dirtyNodes.add(id);
        continue;
      }
      for (const read of kept.asked.reads) {
        if (WIRED_READS.has(read.name)) continue;
        const stands =
          read.name === "inputFacts" &&
          input.inputFactsStand?.(
            input.graphId,
            id,
            read.args[0] as string,
            read.answer,
          ) === true
            ? true
            : structuralEqual(
                read.answer,
                heldAnswer(live, id, read.name, read.args),
              );
        if (!stands) dirtyNodes.add(id);
      }
    }
    for (const id of priorBlock!.missingSchemaNodeIds) {
      if (dirtyNodes.has(id)) continue;
      const kept = prior!.nodes.get(id);
      if (
        kept === undefined ||
        kept.missingTitle !== input.missingNodeTitles?.get(def.nodes[id]!.type)
      )
        dirtyNodes.add(id);
    }
    for (const [prevMap, currMap] of [
      [priorBlock!.editorControls, input.editorControls],
      [priorBlock!.fieldStatus, input.fieldStatus],
      [priorBlock!.buttonNoticeHeights, input.buttonNoticeHeights],
    ] as const) {
      if (prevMap === currMap) continue;
      for (const id of new Set([
        ...Object.keys(prevMap ?? {}),
        ...Object.keys(currMap ?? {}),
      ])) {
        if (
          Object.hasOwn(def.nodes, id) &&
          !structuralEqual(prevMap?.[id], currMap?.[id])
        )
          dirtyNodes.add(id);
      }
    }
    if ((activeListCountNodes?.size ?? 0) > 0) {
      for (const id of activeListCountNodes!) {
        if (
          !dirtyNodes.has(id) &&
          !structuralEqual(
            prior!.nodes.get(id)?.countValues,
            countValues.get(id),
          )
        )
          dirtyNodes.add(id);
      }
    }

    dirtyGroups = new Set<number>();
    for (const id of dirtyNodes) {
      const g = wireGroupsForReuse!.groupOf.get(id);
      if (g !== undefined) dirtyGroups.add(g);
    }
    if (dirtyGroups.size > 0 && priorBlock!.wiredReadNodeIds.size > 0) {
      for (const id of priorBlock!.wiredReadNodeIds) {
        const g = wireGroupsForReuse!.groupOf.get(id);
        if (g !== undefined && dirtyGroups.has(g)) dirtyNodes.add(id);
      }
    }

    if (dirtyNodes.size === 0) {
      nodes = priorBlock!.sceneNodes as SceneNode[];
      keptNodes = prior!.nodes;
    } else {
      nodes = priorBlock!.sceneNodes.slice();
      const nextKept = new Map(prior!.nodes);
      for (const id of dirtyNodes) {
        const node: NodeData = def.nodes[id]!;
        const pos = viewNodes[id]!.position!;
        const { sceneNode, keptEntry } = buildOrKeepNode(node, pos, false);
        nodes[priorBlock!.nodeIndexById.get(id)!] = sceneNode;
        if (keptEntry === undefined) nextKept.delete(id);
        else nextKept.set(id, keptEntry);

        const isUnkept = keptEntry === undefined || keptEntry.asked.far;
        if (isUnkept !== priorBlock!.unkeptNodeIds.has(id)) {
          nextUnkeptNodeIds ??= new Set(priorBlock!.unkeptNodeIds);
          if (isUnkept) nextUnkeptNodeIds.add(id);
          else nextUnkeptNodeIds.delete(id);
        }
        const hasExt =
          keptEntry !== undefined &&
          keptEntry.asked.reads.some((r) => !WIRED_READS.has(r.name));
        if (hasExt !== priorBlock!.externalReadNodeIds.has(id)) {
          nextExternalReadNodeIds ??= new Set(priorBlock!.externalReadNodeIds);
          if (hasExt) nextExternalReadNodeIds.add(id);
          else nextExternalReadNodeIds.delete(id);
        }
        const hasWired =
          keptEntry !== undefined &&
          keptEntry.asked.reads.some((r) => WIRED_READS.has(r.name));
        if (hasWired !== priorBlock!.wiredReadNodeIds.has(id)) {
          nextWiredReadNodeIds ??= new Set(priorBlock!.wiredReadNodeIds);
          if (hasWired) nextWiredReadNodeIds.add(id);
          else nextWiredReadNodeIds.delete(id);
        }
        const isMissing =
          keptEntry !== undefined && keptEntry.schema === undefined;
        if (isMissing !== priorBlock!.missingSchemaNodeIds.has(id)) {
          nextMissingSchemaNodeIds ??= new Set(
            priorBlock!.missingSchemaNodeIds,
          );
          if (isMissing) nextMissingSchemaNodeIds.add(id);
          else nextMissingSchemaNodeIds.delete(id);
        }
        const hasDiag =
          (keptEntry?.diagnostics.length ?? ownDiagnostics.length) > 0;
        if (hasDiag !== priorBlock!.diagnosticNodeIds.has(id)) {
          nextDiagnosticNodeIds ??= new Set(priorBlock!.diagnosticNodeIds);
          if (hasDiag) nextDiagnosticNodeIds.add(id);
          else nextDiagnosticNodeIds.delete(id);
        }
        if (!hasDiag && keptEntry === undefined && ownDiagnostics.length > 0) {
          // Handled below via temporary unkept diagnostics map if needed.
        }
      }
      keptNodes = nextKept;
    }
  } else {
    const mutableKept = keptNodes as Map<string, KeptNode> | undefined;
    for (const node of Object.values(def.nodes)) {
      const view = viewNodes[node.id];
      const pos = view?.position ?? {
        x: canvasPaintTokens.scene.nodeFallbackX,
        y: (fallbackY += canvasPaintTokens.scene.nodeFallbackStepY),
      };
      const { sceneNode, keptEntry } = buildOrKeepNode(node, pos, true);
      if (mutableKept !== undefined && keptEntry !== undefined)
        mutableKept.set(node.id, keptEntry);
      nodes.push(sceneNode);
      byId.set(node.id, sceneNode);
    }
  }

  // The subgraph node the editor came in through, and the graph it sits in.
  let ownerNode: NodeData | undefined;
  let ownerGraph: GraphDef | undefined;
  if (input.occurrence !== undefined) {
    ownerGraph = input.document.graphs[input.document.root];
    for (const hop of input.occurrence.owner.instancePath) {
      const hopNode = ownerGraph?.nodes[hop];
      ownerGraph = hopNode?.type.startsWith("#")
        ? input.document.graphs[hopNode.type.slice(1)]
        : undefined;
    }
    ownerNode = ownerGraph?.nodes[input.occurrence.owner.node];
  }
  // Reroute junctions: geometry from view state (fallback stack for imports
  // that lost positions), effective type traced through the chain to the
  // driving output so every segment of a chain shares one color.
  const localReroutes =
    input.occurrence === undefined
      ? undefined
      : input.document.occurrenceTopologies?.[
          occurrenceKey(input.occurrence.owner)
        ]?.reroutes;
  const viewReroutes = {
    ...graphView?.reroutes,
    ...(input.occurrence === undefined
      ? {}
      : input.document.view.occurrenceReroutes?.[
          occurrenceKey(input.occurrence.owner)
        ]),
  };
  let reroutes: SceneReroute[] = [];
  const rerouteById = new Map<string, SceneReroute>();
  const rerouteSlotById: ReadonlyMap<string, number> | undefined = canBlockReuse
    ? priorBlock!.rerouteSlotById
    : undefined;
  const rerouteOf = (id: string): SceneReroute | undefined => {
    const direct = rerouteById.get(id);
    if (direct !== undefined) return direct;
    const slot = rerouteSlotById?.get(id);
    return slot === undefined ? undefined : reroutes[slot];
  };
  let rerouteFallbackY = 0;
  const outputType = (ref: PortRef): TypeExpr | undefined => {
    if (ref.node === DINKSTER_REGION_PSEUDO_NODE && ref.port === "index")
      return { kind: "concrete", name: "INT" };
    const producer = nodeById(ref.node);
    const key = ref.port;
    // Real output only: a widget tap shares its input's port id on the 'out'
    // side, so an unguarded lookup would color off the widget row.
    const pin = producer?.layout.pins.find(
      (p) => p.direction === "out" && p.portId === key && p.widgetTap !== true,
    );
    return pin?.type;
  };
  const widgetTapType = (
    nodeId: string,
    inputId: string,
  ): TypeExpr | undefined => {
    const node = nodeById(nodeId);
    const pin = node?.layout.pins.find(
      (p) => p.widgetTap === true && p.address.port === inputId,
    );
    return pin?.type;
  };
  const parentRerouteTypes = new Map<string, TypeExpr>();
  const boundarySchema =
    def.boundary === undefined ? undefined : input.resolve(`#${def.id}`);
  const boundaryInputs =
    boundarySchema === undefined ? [] : inputsOf(boundarySchema);
  for (const item of boundaryItems(def.boundary, "inputs")) {
    const type = boundaryInputs.find((input) => input.id === item.id)?.type;
    if (type === undefined) continue;
    for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
      if (binding.viaReroute !== undefined)
        parentRerouteTypes.set(binding.viaReroute, type);
    }
  }
  for (const link of effective?.projectedParentLinks ?? []) {
    if (link.to.graphId !== def.id || !isRerouteRef(link.to.endpoint)) continue;
    const type = parentInputTypes.get(link.identity);
    if (type !== undefined)
      parentRerouteTypes.set(link.to.endpoint.reroute, type);
  }
  const tracedType = (from: LinkEndpoint): TypeExpr | undefined => {
    if (isWidgetTapRef(from)) {
      return widgetTapType(from.node, from.tap);
    }
    const trace = traceEndpoint(rerouteGraph, from, rerouteIndex);
    if (trace.kind === "tapValue")
      return widgetTapType(trace.node, trace.input);
    if (trace.kind === "undriven") return parentRerouteTypes.get(trace.reroute);
    if (trace.kind !== "output") return undefined;
    return outputType(trace.ref);
  };
  const tracedTypeName = (from: LinkEndpoint): string | undefined => {
    const type = tracedType(from);
    return type === undefined ? undefined : canonicalTypeIdOf(type);
  };
  const countReroutes =
    effectiveGraph === rerouteGraph
      ? rerouteIndex
      : buildRerouteIndex(effectiveGraph);
  const tracedListCountFact = (
    from: LinkEndpoint,
  ): ListCountFact | undefined => {
    if (isWidgetTapRef(from)) {
      const count = solvedTypes.listCountFactOf(from.node, "input", from.tap);
      if (count !== undefined) return count;
    }
    const counts = traceEndpointAll(
      effectiveGraph,
      from,
      countReroutes,
    ).flatMap((trace): (ListCountFact | undefined)[] => {
      if (trace.kind === "output")
        return [
          solvedTypes.listCountFactOf(trace.ref.node, "output", trace.ref.port),
        ];
      if (trace.kind === "tapValue")
        return [solvedTypes.listCountFactOf(trace.node, "input", trace.input)];
      if (trace.kind !== "undriven") return [undefined];
      const targets = rerouteInputTargets(effectiveGraph, trace.reroute) ?? [];
      const arrivals = parentConstraints.filter((input) =>
        targets.some((target) => samePortRef(target, input.to)),
      );
      return arrivals.length === 0
        ? [undefined]
        : arrivals.map((input) =>
            cardinalityOf(input.type) !== "list"
              ? undefined
              : input.itemCount === undefined
                ? input.itemCountEstimate
                : { kind: "known", count: input.itemCount },
          );
    });
    return combineListCountFacts(counts);
  };
  const bypassInput = (ref: PortRef, consumerType?: TypeExpr) => {
    const node = nodeById(ref.node);
    const elab = node?.elaborated;
    if (node?.node.mode !== "bypassed" || elab === undefined) return undefined;
    const outputs = elabOutputsOf(elab).filter(
      (output) => output.wireable !== false,
    );
    const index = outputs.findIndex(
      (output) => output.address.port === ref.port,
    );
    const output = outputs[index];
    if (output === undefined) return undefined;
    const candidates = buildBypassCandidates(elabInputsOf(elab), (input) => {
      const key = portRefKey({
        node: ref.node,
        port: asPortId(input.address.port),
      });
      const from =
        rerouteIndex.inputDriverOf.get(key)?.from ??
        rerouteIndex.netSourceOf.get(key);
      return from === undefined ? undefined : { input, from };
    });
    return matchBypassInput(
      { index, type: consumerType ?? output.spec.type },
      candidates,
    )?.driver;
  };
  const passedOn = (
    ref: PortRef,
    consumerType?: TypeExpr,
  ): LinkEndpoint | undefined => {
    const node = nodeById(ref.node);
    const elab = node?.elaborated;
    if (node === undefined || elab === undefined || node.node.mode === "muted")
      return undefined;
    if (node.node.mode === "bypassed")
      return bypassInput(ref, consumerType)?.from;
    const address = portAddressKey(ref.port);
    const outputs = elabOutputsOf(elab);
    const output = outputs.find(
      (candidate) => portAddressKey(candidate.address.port) === address,
    );
    if (output === undefined) return undefined;
    const driverOf = (port: string): LinkEndpoint | undefined => {
      const key = portRefKey({ node: ref.node, port: asPortId(port) });
      return (
        rerouteIndex.inputDriverOf.get(key)?.from ??
        rerouteIndex.netSourceOf.get(key)
      );
    };
    const known = output.spec.knownValue;
    if (known === undefined) return undefined;
    const input = elabInputsOf(elab).find(
      (candidate) => candidate.spec.id === known.input,
    );
    return input === undefined ? undefined : driverOf(input.address.port);
  };
  /** Real producers behind bypass and knownValue routes; a muted node stops the walk. */
  const tracedProducers = (
    from: LinkEndpoint,
    consumerType?: TypeExpr,
    seen = new Set<string>(),
  ): RerouteTrace[] =>
    traceEndpointAll(rerouteGraph, from, rerouteIndex).flatMap((t) => {
      if (t.kind !== "output") return [t];
      const key = portRefKey(t.ref);
      if (seen.has(key)) return [];
      seen.add(key);
      const next = passedOn(t.ref, consumerType);
      return next === undefined
        ? [t]
        : tracedProducers(next, consumerType, seen);
    });
  const tracedMaybeAbsent = (
    from: LinkEndpoint,
    consumerType?: TypeExpr,
  ): boolean => {
    for (const t of tracedProducers(from, consumerType)) {
      if (t.kind !== "output") continue;
      const producer = nodeById(t.ref.node);
      const key = t.ref.port;
      if (
        producer?.layout.pins.some(
          (p) =>
            p.direction === "out" && p.portId === key && p.maybeAbsent === true,
        )
      )
        return true;
    }
    return false;
  };
  /**
   * True when every real producer behind `from` is an output of a muted
   * node, traced like {@link tracedMaybeAbsent}.
   */
  const tracedSourceMuted = (
    from: LinkEndpoint,
    consumerType?: TypeExpr,
  ): boolean => {
    const traces = tracedProducers(from, consumerType);
    return (
      traces.length > 0 &&
      traces.every(
        (t) =>
          t.kind === "output" && nodeById(t.ref.node)?.node.mode === "muted",
      )
    );
  };

  // A link end's anchor point: pin center for ports, dot center for reroutes.
  const endPoint = (
    end: LinkEndpoint,
    direction: "in" | "out",
  ):
    | { x: number; y: number; end: SceneLinkEnd; type?: TypeExpr; kept?: true }
    | undefined => {
    if (isRerouteRef(end)) {
      const r = rerouteOf(end.reroute);
      const type = tracedType(end);
      return r
        ? {
            x: r.x,
            y: r.y,
            end: { kind: "reroute", reroute: r.id },
            ...(type === undefined ? {} : { type }),
            ...(r.dimmed ? { kept: true as const } : {}),
          }
        : undefined;
    }
    if (isWidgetTapRef(end)) {
      const node = nodeById(end.node);
      const pin = node?.layout.pins.find(
        (p) => p.widgetTap === true && p.address.port === end.tap,
      );
      return node && pin
        ? {
            x: node.x + node.layout.width,
            y: node.y + pin.y,
            end: { kind: "widgetTap", node: end.node, input: end.tap },
            type: pin.type,
            ...(pin.kept !== undefined ? { kept: true as const } : {}),
          }
        : undefined;
    }
    const node = nodeById(end.node);
    const key = end.port;
    // Real port only: a widget tap shares its input's port id on the 'out'
    // side, so an unguarded lookup would anchor the noodle on the widget row
    // when a real output uses the same id (LoadImage 'image').
    const pin = node?.layout.pins.find(
      (p) =>
        p.direction === direction && p.portId === key && p.widgetTap !== true,
    );
    if (!node || !pin) return undefined;
    return {
      x: direction === "out" ? node.x + node.layout.width : node.x,
      y: node.y + pin.y,
      end: {
        kind: "port",
        node: end.node,
        port: end.port,
      },
      type: pin.type,
      ...(pin.kept !== undefined ? { kept: true as const } : {}),
    };
  };

  type ConnectionSpec = {
    id: string;
    from: LinkEndpoint;
    to: LinkEndpoint;
    netId?: string;
    netName?: string;
    mismatch?: boolean;
    inactive?: boolean;
    diagnostics?: readonly Diagnostic[];
    effectiveIdentity?: EffectiveLinkIdentity;
    hidden?: true;
  };
  const connectionForSlot = (slotDef: KeptLinkSlot): ConnectionSpec => {
    if (slotDef.kind === "link") {
      const link = slotDef.link;
      const id = link.id;
      return {
        id,
        from: link.from,
        to: link.to,
        mismatch: solvedTypes.linkVerdicts.get(link.id) === "mismatch",
        inactive:
          isPortEndpoint(link.to) &&
          solvedTypes.inputIsInactive(link.to.node, link.to.port),
        diagnostics: linkDiagnostics.get(id) ?? [],
      };
    }
    const { net, sinkIndex } = slotDef;
    const sink = net.sinks[sinkIndex]!;
    return {
      id: netDeliveryLinkId(net.id, sinkIndex),
      from: net.source,
      to: sink,
      netId: net.id,
      netName: net.name,
      ...(collapsedNets.has(net.id) ? { hidden: true as const } : {}),
      mismatch:
        solvedTypes.netSinkVerdicts.get(netSinkKey(net.id, sinkIndex)) ===
        "mismatch",
      inactive: solvedTypes.inputIsInactive(sink.node, sink.port),
      diagnostics: solvedTypes.diagnostics.filter(
        (diagnostic) =>
          diagnostic.anchor?.net === net.id ||
          (diagnostic.anchor?.port !== undefined &&
            samePortRef(diagnostic.anchor.port, sink)) ||
          (diagnostic.code === "solve.varConflict" &&
            Array.isArray(diagnostic.data?.["edges"]) &&
            diagnostic.data["edges"].includes(
              `net '${net.id}' sink ${sinkIndex}`,
            )),
      ),
    };
  };
  const isSuppressedConnection = (connection: ConnectionSpec): boolean => {
    if (sourcePath === undefined || !isPortEndpoint(connection.from))
      return false;
    const owner = { instancePath: sourcePath, node: connection.from.node };
    const topology =
      input.document.occurrenceTopologies?.[occurrenceKey(owner)];
    if (topology === undefined) return false;
    const body = input.document.graphs[topology.bodyGraph];
    return (
      topology.suppressedDeliveries?.some((entry) => {
        if (entry.kind !== "projectedLeg") return false;
        const delivery = entry.delivery;
        const leg = entry.route.at(-1);
        return (
          delivery.graph === def.id &&
          (delivery.kind === "link"
            ? connection.netId === undefined &&
              delivery.linkId === connection.id
            : delivery.netId === connection.netId &&
              isPortEndpoint(connection.to) &&
              samePortRef(delivery.to, connection.to)) &&
          leg !== undefined &&
          leg.graph === body?.id &&
          boundaryItems(body?.boundary, "outputs").some(
            (item) =>
              item.id === leg.boundaryId &&
              boundaryBindingKey(item.binds) ===
                boundaryBindingKey(leg.binding),
          )
        );
      }) === true
    );
  };
  const endpointKey = (end: LinkEndpoint): string =>
    isRerouteRef(end)
      ? `reroute:${end.reroute}`
      : isPortEndpoint(end)
        ? `port:${portRefKey(end)}`
        : `tap:${end.node}:${end.tap}`;
  const successors = new Map<string, LinkEndpoint[]>();
  const consumerTypes = (
    end: LinkEndpoint,
    path = new Set<string>(),
  ): (TypeExpr | undefined)[] => {
    const key = endpointKey(end);
    if (path.has(key)) return [];
    const nextPath = new Set([...path, key]);
    if (isRerouteRef(end)) {
      return (successors.get(key) ?? []).flatMap((to) =>
        consumerTypes(to, nextPath),
      );
    }
    if (!isPortEndpoint(end)) return [];
    const node = nodeById(end.node);
    const elab = node?.elaborated;
    if (node === undefined || elab === undefined) return [];
    if (node.node.mode !== "bypassed") {
      return [
        elabInputsOf(elab).find((input) => input.address.port === end.port)
          ?.spec.type,
      ];
    }
    return elabOutputsOf(elab).flatMap((output) => {
      const ref = { node: end.node, port: asPortId(output.address.port) };
      return (successors.get(endpointKey(ref)) ?? []).flatMap((to) =>
        consumerTypes(to, nextPath).filter(
          (type) => bypassInput(ref, type)?.input.address.port === end.port,
        ),
      );
    });
  };
  const buildBaseReroute = (
    reroute: import("@dinkster/core").RerouteData,
    pos: { readonly x: number; readonly y: number },
  ): SceneReroute => {
    const typeName = tracedTypeName({ reroute: reroute.id });
    const sources = traceEndpointAll(
      rerouteGraph,
      { reroute: reroute.id },
      rerouteIndex,
    );
    const dimmed =
      sources.length > 0 &&
      sources.every((source) => {
        if (source.kind === "tapValue")
          return (
            nodeById(source.node)?.layout.pins.some(
              (pin) =>
                pin.widgetTap === true &&
                pin.address.port === source.input &&
                pin.kept !== undefined,
            ) === true
          );
        if (source.kind === "output")
          return (
            nodeById(source.ref.node)?.layout.pins.some(
              (pin) =>
                pin.direction === "out" &&
                pin.widgetTap !== true &&
                pin.portId === source.ref.port &&
                pin.kept !== undefined,
            ) === true
          );
        return false;
      });
    return {
      id: reroute.id,
      ...(localReroutes?.[reroute.id] === undefined
        ? {}
        : { occurrenceOwner: input.occurrence!.owner }),
      x: pos.x,
      y: pos.y,
      ...(typeName !== undefined ? { typeName } : {}),
      ...(dimmed ? { dimmed: true as const } : {}),
    };
  };
  const withRerouteMuted = (sceneReroute: SceneReroute): SceneReroute => {
    const end = { reroute: asRerouteId(sceneReroute.id) };
    const types = consumerTypes(end);
    if (types.length === 0) types.push(undefined);
    return types.every((type) => tracedSourceMuted(end, type))
      ? { ...sceneReroute, sourceMuted: true }
      : sceneReroute;
  };
  const buildSceneLink = (c: ConnectionSpec): SceneLink | undefined => {
    const from = endPoint(c.from, "out");
    const to = endPoint(c.to, "in");
    if (!from || !to) return undefined;
    const typeName = tracedTypeName(c.from);
    const listCountFact = tracedListCountFact(c.from);
    const types = consumerTypes(c.to);
    if (types.length === 0) types.push(undefined);
    return {
      id: c.id,
      from: from.end,
      to: to.end,
      x1: from.x,
      y1: from.y,
      x2: to.x,
      y2: to.y,
      ...(from.type !== undefined
        ? { fromType: from.type }
        : typeName !== undefined
          ? { fromType: typeExprFromTypeId(typeName) }
          : {}),
      ...(to.type !== undefined
        ? { toType: to.type }
        : typeName !== undefined
          ? { toType: typeExprFromTypeId(typeName) }
          : {}),
      ...(typeName !== undefined ? { typeName } : {}),
      ...(listCountFact === undefined ? {} : { listCountFact }),
      ...(listCountFact?.kind === "known"
        ? { listCount: listCountFact.count }
        : {}),
      ...(types.every((type) => tracedMaybeAbsent(c.from, type))
        ? { maybeAbsent: true as const }
        : {}),
      ...(types.every((type) => tracedSourceMuted(c.from, type))
        ? { sourceMuted: true as const }
        : {}),
      ...(from.kept === true || to.kept === true || c.inactive === true
        ? { dimmed: true as const, drivesValue: false as const }
        : {}),
      ...(c.mismatch === true
        ? {
            mismatch: true as const,
            mismatchKind: c.diagnostics?.some(diagnosticBlocksExecution)
              ? ("error" as const)
              : ("warning" as const),
          }
        : {}),
      ...(c.diagnostics !== undefined && c.diagnostics.length > 0
        ? { diagnostics: c.diagnostics }
        : {}),
      ...(c.netId !== undefined ? { netId: c.netId } : {}),
      ...(c.netName !== undefined
        ? {
            netName: c.netName,
            netNameSize: {
              width: measure(c.netName, "label"),
              height: input.tokens.fontSize,
            },
          }
        : {}),
      ...(c.hidden === true ? { hidden: true as const } : {}),
      ...(c.effectiveIdentity !== undefined
        ? { effectiveIdentity: c.effectiveIdentity }
        : {}),
    };
  };
  const buildNetStubs = (
    currentLinks: readonly SceneLink[],
  ): SceneNetStub[] => {
    const built: SceneNetStub[] = [];
    if (Object.keys(def.nets).length === 0) return built;
    const mismatchedNetSinks = new Map(
      currentLinks
        .filter((link) => link.netId !== undefined && link.mismatch === true)
        .map((link) => [link.id, link.mismatchKind!]),
    );
    for (const net of Object.values(def.nets)) {
      const sinkMismatches = net.sinks.map((_, i) =>
        mismatchedNetSinks.get(netDeliveryLinkId(net.id, i)),
      );
      const push = (
        role: "source" | "sink",
        ref: PortRef,
        mismatchKind: "error" | "warning" | undefined,
      ): void => {
        const node = nodeById(ref.node);
        if (!node) return;
        const direction = role === "source" ? "out" : "in";
        const key = ref.port;
        // Real port only (nets never source from widget taps; see pin lookup
        // guards elsewhere for the same-id tap/output collision).
        const pin = node.layout.pins.find(
          (p) =>
            p.direction === direction &&
            p.portId === key &&
            p.widgetTap !== true,
        );
        if (!pin) return;
        const pinX = role === "source" ? node.x + node.layout.width : node.x;
        const pinY = node.y + pin.y;
        const width = measure(net.name, "label") + NET_STUB_PAD_X * 2;
        const authored = authoredNetViews.find(
          (view) =>
            view.netId === net.id &&
            view.role === role &&
            (role === "source" ||
              (view.role === "sink" && samePortRef(view.to, ref))),
        );
        const fallbackX =
          role === "source" ? pinX + NET_STUB_GAP : pinX - NET_STUB_GAP - width;
        const fallbackY = pinY - NET_STUB_HEIGHT / 2;
        // Offset geometry anchors to the node's top-left, so the tag keeps its
        // user-chosen offset across node moves; absolute geometry renders as-is.
        const geometry = authored?.geometry;
        built.push({
          id: netStubId(net.id, role, ref),
          netId: net.id,
          name: net.name,
          role,
          ...(mismatchKind === undefined
            ? {}
            : { mismatch: true as const, mismatchKind }),
          nodeId: ref.node,
          portId: ref.port,
          pinX,
          pinY,
          x:
            geometry === undefined
              ? fallbackX
              : geometry.kind === "offset"
                ? node.x + geometry.x
                : geometry.x,
          y:
            geometry === undefined
              ? fallbackY
              : geometry.kind === "offset"
                ? node.y + geometry.y
                : geometry.y,
          width,
          height: NET_STUB_HEIGHT,
          ...(authored === undefined ? {} : { authored: true as const }),
          ...(geometry?.kind === "absolute"
            ? { authoredAbsolute: true as const }
            : {}),
          ...(canonicalTypeIdOf(pin.type) !== undefined
            ? { typeName: canonicalTypeIdOf(pin.type)! }
            : {}),
        });
      };
      push(
        "source",
        net.source,
        sinkMismatches.includes("error")
          ? "error"
          : sinkMismatches.includes("warning")
            ? "warning"
            : undefined,
      );
      for (const [i, sink] of net.sinks.entries())
        push("sink", sink, sinkMismatches[i]!);
    }
    return built;
  };

  let links: SceneLink[] = [];
  let connections: ConnectionSpec[] = [];
  let keptLinks:
    | Map<string, KeptLink>
    | ReadonlyMap<string, KeptLink>
    | undefined = keepable ? new Map<string, KeptLink>() : undefined;
  let netStubs: SceneNetStub[] = [];
  let nextSlotLinks: readonly (SceneLink | undefined)[] | undefined;
  let nextHasMissingLinkSlot = false;
  let nextBlockOut: KeptGraphBlock | undefined;

  if (canBlockReuse) {
    if (dirtyGroups!.size === 0) {
      reroutes = priorBlock!.sceneReroutes as SceneReroute[];
      links = priorBlock!.sceneLinks as SceneLink[];
      keptLinks = prior!.links;
      netStubs = priorBlock!.sceneNetStubs as SceneNetStub[];
      nextSlotLinks = priorBlock!.slotLinks;
      nextHasMissingLinkSlot = priorBlock!.hasMissingLinkSlot;
    } else {
      const dirtyConnections = new Map<number, ConnectionSpec>();
      for (const g of dirtyGroups!) {
        for (const slotDef of priorBlock!.groupLinkSlots.get(g) ?? []) {
          const conn = connectionForSlot(slotDef);
          if (isSuppressedConnection(conn)) continue;
          dirtyConnections.set(slotDef.slot, conn);
          const key = endpointKey(conn.from);
          let next = successors.get(key);
          if (next === undefined) successors.set(key, (next = []));
          next.push(conn.to);
        }
      }
      reroutes = priorBlock!.sceneReroutes.slice();
      for (const g of dirtyGroups!) {
        for (const rSlot of priorBlock!.groupRerouteSlots.get(g) ?? []) {
          const pos = viewReroutes[rSlot.reroute.id]!.position!;
          reroutes[rSlot.slot] = withRerouteMuted(
            buildBaseReroute(rSlot.reroute, pos),
          );
        }
      }
      const mutableSlots = priorBlock!.slotLinks.slice();
      const mutableKeptLinks = new Map(prior!.links);
      let missingAdded = false;
      for (const g of dirtyGroups!) {
        for (const slotDef of priorBlock!.groupLinkSlots.get(g) ?? []) {
          const conn = dirtyConnections.get(slotDef.slot);
          if (conn === undefined) {
            const oldId =
              slotDef.kind === "link"
                ? slotDef.link.id
                : netDeliveryLinkId(slotDef.net.id, slotDef.sinkIndex);
            mutableSlots[slotDef.slot] = undefined;
            mutableKeptLinks.delete(oldId);
            missingAdded = true;
            continue;
          }
          const builtLink = buildSceneLink(conn);
          mutableSlots[slotDef.slot] = builtLink;
          if (builtLink === undefined) {
            mutableKeptLinks.delete(conn.id);
            missingAdded = true;
          } else {
            mutableKeptLinks.set(conn.id, {
              connection: conn,
              link: builtLink,
            });
          }
        }
      }
      nextSlotLinks = mutableSlots;
      nextHasMissingLinkSlot =
        priorBlock!.hasMissingLinkSlot || missingAdded
          ? mutableSlots.some((item) => item === undefined)
          : false;
      links = nextHasMissingLinkSlot
        ? mutableSlots.filter((item): item is SceneLink => item !== undefined)
        : (mutableSlots as SceneLink[]);
      keptLinks = mutableKeptLinks;
      netStubs = Object.keys(def.nets).length === 0 ? [] : buildNetStubs(links);
    }

    const finalDiagnosticsSet =
      nextDiagnosticNodeIds ?? priorBlock!.diagnosticNodeIds;
    const unkeptSet = nextUnkeptNodeIds ?? priorBlock!.unkeptNodeIds;
    let sceneDiagnostics: readonly Diagnostic[];
    if (
      dirtyNodes!.size === 0 &&
      solverDiagnostics.length === 0 &&
      priorBlock!.solverDiagnostics.length === 0
    ) {
      sceneDiagnostics = priorBlock!.sceneDiagnostics;
    } else if (
      dirtyNodes!.size === 0 &&
      structuralEqual(solverDiagnostics, priorBlock!.solverDiagnostics)
    ) {
      sceneDiagnostics = priorBlock!.sceneDiagnostics;
    } else {
      if (finalDiagnosticsSet.size > 0 || unkeptSet.size > 0) {
        const candidates = [
          ...new Set([...finalDiagnosticsSet, ...unkeptSet]),
        ].sort(
          (a, b) =>
            priorBlock!.nodeIndexById.get(a)! -
            priorBlock!.nodeIndexById.get(b)!,
        );
        for (const id of candidates) {
          const kept = keptNodes!.get(id);
          if (kept !== undefined) {
            for (const d of kept.diagnostics)
              fieldDiagnostics.set(JSON.stringify(d), d);
          } else if (Object.hasOwn(def.nodes, id)) {
            buildOrKeepNode(def.nodes[id]!, viewNodes[id]!.position!, true);
          }
        }
      }
      sceneDiagnostics = [...solverDiagnostics, ...fieldDiagnostics.values()];
    }

    nextBlockOut = {
      nodeIds: priorBlock!.nodeIds,
      nodeIndexById: priorBlock!.nodeIndexById,
      viewNodes,
      collapsedNets,
      authoredNetViews,
      editorControls: input.editorControls,
      fieldStatus: input.fieldStatus,
      buttonNoticeHeights: input.buttonNoticeHeights,
      connectedByNode,
      wirelessByNode,
      catalogSchemas: nextCatalogSchemas ?? priorBlock!.catalogSchemas,
      subgraphCounts,
      hasFallbackNodePosition: false,
      hasFallbackReroutePosition: false,
      unkeptNodeIds: unkeptSet,
      primitiveNodeIds: nextPrimitiveNodeIds!,
      primitiveNodeSet: nextPrimitiveNodeSet ?? priorBlock!.primitiveNodeSet,
      subgraphNodeIds: nextSubgraphNodeIds ?? priorBlock!.subgraphNodeIds,
      repeatNodeIds: nextRepeatNodeIds ?? priorBlock!.repeatNodeIds,
      virtualNodeIds: nextVirtualNodeIds ?? priorBlock!.virtualNodeIds,
      externalReadNodeIds:
        nextExternalReadNodeIds ?? priorBlock!.externalReadNodeIds,
      wiredReadNodeIds: nextWiredReadNodeIds ?? priorBlock!.wiredReadNodeIds,
      missingSchemaNodeIds:
        nextMissingSchemaNodeIds ?? priorBlock!.missingSchemaNodeIds,
      listCountNodeIds: activeListCountNodes!,
      problemPortNodeIds:
        problemPorts.size === 0 && priorBlock!.problemPortNodeIds.size === 0
          ? priorBlock!.problemPortNodeIds
          : new Set(problemPorts.keys()),
      diagnosticNodeIds: finalDiagnosticsSet,
      sceneNodes: nodes,
      linkDefinitions: priorBlock!.linkDefinitions,
      groupLinkSlots: priorBlock!.groupLinkSlots,
      slotLinks: nextSlotLinks,
      hasMissingLinkSlot: nextHasMissingLinkSlot,
      sceneLinks: links,
      rerouteSlotById: priorBlock!.rerouteSlotById,
      groupRerouteSlots: priorBlock!.groupRerouteSlots,
      sceneReroutes: reroutes,
      sceneNetStubs: netStubs,
      solverDiagnostics,
      sceneDiagnostics,
    };
  } else {
    for (const reroute of Object.values(rerouteGraph.reroutes)) {
      const pos = viewReroutes[reroute.id]?.position ?? {
        x: 0,
        y: (rerouteFallbackY += canvasPaintTokens.scene.rerouteFallbackStepY),
      };
      const sceneReroute = buildBaseReroute(reroute, pos);
      reroutes.push(sceneReroute);
      rerouteById.set(reroute.id, sceneReroute);
    }
    const rawConnections: ConnectionSpec[] = [
      ...(
        effective?.links ??
        Object.values(def.links).map((link) => ({
          identity: {
            kind: "definition" as const,
            graphId: def.id,
            linkId: link.id,
          },
          from: { endpoint: link.from },
          to: { endpoint: link.to },
        }))
      ).map((link) => {
        const identity = link.identity;
        const id = effectiveSceneId(identity);
        const solverId =
          solverLinkId.get(identity) ??
          (identity.kind === "definition" ? identity.linkId : undefined);
        return {
          id,
          from: link.from.endpoint,
          to: link.to.endpoint,
          mismatch:
            solverId !== undefined &&
            solvedTypes.linkVerdicts.get(solverId) === "mismatch",
          inactive:
            isPortEndpoint(link.to.endpoint) &&
            solvedTypes.inputIsInactive(
              link.to.endpoint.node,
              link.to.endpoint.port,
            ),
          diagnostics: linkDiagnostics.get(id) ?? [],
          ...(occurrenceOwnedIdentity(identity)
            ? { effectiveIdentity: identity }
            : {}),
          ...(identity.kind === "definitionNetSink"
            ? {
                netId: identity.netId,
                ...(def.nets[identity.netId]?.name !== undefined
                  ? { netName: def.nets[identity.netId]!.name }
                  : {}),
                ...(collapsedNets.has(identity.netId)
                  ? { hidden: true as const }
                  : {}),
              }
            : {}),
        };
      }),
      // Named nets are always scene links; a collapsed net's links carry
      // `hidden` (endpoint tags render instead of noodles) so connectivity
      // consumers treat the sink exactly like a link-driven input.
      ...(effective === undefined ? Object.values(def.nets) : []).flatMap(
        (net) =>
          net.sinks.map((sink, i) => ({
            id: netDeliveryLinkId(net.id, i),
            from: net.source,
            to: sink,
            netId: net.id,
            netName: net.name,
            ...(collapsedNets.has(net.id) ? { hidden: true as const } : {}),
            mismatch:
              solvedTypes.netSinkVerdicts.get(netSinkKey(net.id, i)) ===
              "mismatch",
            inactive: solvedTypes.inputIsInactive(sink.node, sink.port),
            diagnostics: solvedTypes.diagnostics.filter(
              (diagnostic) =>
                diagnostic.anchor?.net === net.id ||
                (diagnostic.anchor?.port !== undefined &&
                  samePortRef(diagnostic.anchor.port, sink)) ||
                (diagnostic.code === "solve.varConflict" &&
                  Array.isArray(diagnostic.data?.["edges"]) &&
                  diagnostic.data["edges"].includes(
                    `net '${net.id}' sink ${i}`,
                  )),
            ),
          })),
      ),
    ];
    const suppressedIds = new Set<string>();
    connections = rawConnections.filter((connection) => {
      if (isSuppressedConnection(connection)) {
        suppressedIds.add(connection.id);
        return false;
      }
      return true;
    });
    for (const c of connections) {
      const key = endpointKey(c.from);
      let next = successors.get(key);
      if (next === undefined) successors.set(key, (next = []));
      next.push(c.to);
    }
    for (const [index, reroute] of reroutes.entries()) {
      const muted = withRerouteMuted(reroute);
      if (muted !== reroute) {
        reroutes[index] = muted;
        rerouteById.set(reroute.id, muted);
      }
    }
    // A wire's picture reads only its own group of wired nodes: the types the solve gave
    // them, their pins and places, and the wires between them. While the graph's wiring
    // and reroute points are unchanged and every node of its group is kept and was not
    // solved again, the last picture's wire stands.
    const mutableKeptLinks = keptLinks as Map<string, KeptLink> | undefined;
    const settledGroups = (() => {
      if (
        prior === undefined ||
        effective !== undefined ||
        rewiredAll ||
        rewired.size > 0 ||
        solveKeep?.solvedAgain === undefined ||
        prior.viewReroutes !== graphView?.reroutes
      )
        return undefined;
      const { groupOf } = wireGroupsOf(rerouteGraph);
      const unsettled = new Set<number>();
      for (const node of solveKeep.solvedAgain) {
        const group = groupOf.get(node);
        if (group !== undefined) unsettled.add(group);
      }
      for (const [id, node] of byId) {
        if (prior.nodes.get(id)?.scene === node) continue;
        const group = groupOf.get(id);
        if (group !== undefined) unsettled.add(group);
      }
      return { groupOf, unsettled };
    })();
    const builtByConnectionId = new Map<string, SceneLink>();
    for (const c of connections) {
      const node = isRerouteRef(c.from)
        ? isRerouteRef(c.to)
          ? undefined
          : c.to.node
        : c.from.node;
      const group =
        node === undefined ? undefined : settledGroups?.groupOf.get(node);
      const before =
        group === undefined || settledGroups!.unsettled.has(group)
          ? undefined
          : prior!.links.get(c.id);
      if (before !== undefined && structuralEqual(before.connection, c)) {
        links.push(before.link);
        mutableKeptLinks?.set(c.id, before);
        builtByConnectionId.set(c.id, before.link);
        continue;
      }
      const link = buildSceneLink(c);
      if (!link) continue;
      links.push(link);
      mutableKeptLinks?.set(c.id, { connection: c, link });
      builtByConnectionId.set(c.id, link);
    }
    netStubs = buildNetStubs(links);

    if (keepable && def.boundary === undefined && effective === undefined) {
      const wg = wireGroupsOf(rerouteGraph);
      const groupOfLinkId = new Map<string, number>();
      const groupOfRerouteId = new Map<string, number>();
      for (let g = 0; g < wg.groups.length; g++) {
        for (const l of wg.groups[g]!.links) groupOfLinkId.set(l.id, g);
        for (const r of wg.groups[g]!.reroutes) groupOfRerouteId.set(r.id, g);
      }
      const nodeIds = Object.keys(def.nodes);
      const idxById = new Map<string, number>();
      const catalogSchemas = new Map<string, NodeSchema | undefined>();
      const unkeptIds = new Set<string>();
      const primIds: string[] = [];
      const primSet = new Set<string>();
      const subIds = new Set<string>();
      const repIds = new Set<string>();
      const virtIds = new Set<string>();
      const extReadIds = new Set<string>();
      const wiredReadIds = new Set<string>();
      const missingIds = new Set<string>();
      const listCountIds = new Set<string>();
      const diagIds = new Set<string>();
      let hasFallbackNodePos = false;
      for (let i = 0; i < nodeIds.length; i++) {
        const id = nodeIds[i]!;
        idxById.set(id, i);
        const node: NodeData = def.nodes[id]!;
        if (viewNodes[id]?.position === undefined) hasFallbackNodePos = true;
        const isSub = subgraphDefIdOf(node.type) !== undefined;
        const declared = isSub ? undefined : input.resolve(node.type);
        if (!isSub && !catalogSchemas.has(node.type))
          catalogSchemas.set(node.type, declared);
        if (declared !== undefined && primitiveOf(declared) !== undefined) {
          primIds.push(id);
          primSet.add(id);
        }
        if (isSub) subIds.add(id);
        if (node.region?.kind === "repeat") repIds.add(id);
        if (node.virtual === true) virtIds.add(id);
        const resolvedForCounts = input.resolve(node.type);
        if (
          resolvedForCounts !== undefined &&
          inputsOf(resolvedForCounts).some((f) => f.listCountOf !== undefined)
        )
          listCountIds.add(id);
        const kept = keptNodes!.get(id);
        if (kept === undefined || kept.asked.far) unkeptIds.add(id);
        if (kept !== undefined) {
          if (kept.asked.reads.some((r) => !WIRED_READS.has(r.name)))
            extReadIds.add(id);
          if (kept.asked.reads.some((r) => WIRED_READS.has(r.name)))
            wiredReadIds.add(id);
          if (kept.schema === undefined) missingIds.add(id);
          if (kept.diagnostics.length > 0) diagIds.add(id);
        }
      }
      const hasFallbackReroutePos = Object.keys(def.reroutes).some(
        (id) => viewReroutes[id]?.position === undefined,
      );
      const linkDefs: KeptLinkSlot[] = [];
      const grpLinkSlots = new Map<number, KeptLinkSlot[]>();
      const sLinks: (SceneLink | undefined)[] = [];
      let hasMissing = false;
      const pushSlot = (entry: KeptLinkSlot, id: string): void => {
        linkDefs.push(entry);
        const built = suppressedIds.has(id)
          ? undefined
          : builtByConnectionId.get(id);
        if (built === undefined) hasMissing = true;
        sLinks.push(built);
        if (entry.group !== undefined) {
          let list = grpLinkSlots.get(entry.group);
          if (list === undefined) grpLinkSlots.set(entry.group, (list = []));
          list.push(entry);
        }
      };
      for (const link of Object.values(def.links)) {
        const slot = linkDefs.length;
        pushSlot(
          { slot, group: groupOfLinkId.get(link.id), kind: "link", link },
          link.id,
        );
      }
      for (const net of Object.values(def.nets)) {
        const group = wg.groupOf.get(net.source.node);
        for (let i = 0; i < net.sinks.length; i++) {
          const slot = linkDefs.length;
          pushSlot(
            { slot, group, kind: "net", net, sinkIndex: i },
            netDeliveryLinkId(net.id, i),
          );
        }
      }
      const rSlotById = new Map<string, number>();
      const grpRerouteSlots = new Map<number, KeptRerouteSlot[]>();
      const rerouteValues = Object.values(rerouteGraph.reroutes);
      for (let i = 0; i < rerouteValues.length; i++) {
        const r = rerouteValues[i]!;
        rSlotById.set(r.id, i);
        const group = groupOfRerouteId.get(r.id);
        if (group !== undefined) {
          let list = grpRerouteSlots.get(group);
          if (list === undefined) grpRerouteSlots.set(group, (list = []));
          list.push({ slot: i, group, reroute: r });
        }
      }
      const sceneDiagnostics = [
        ...solverDiagnostics,
        ...fieldDiagnostics.values(),
      ];
      nextBlockOut = {
        nodeIds,
        nodeIndexById: idxById,
        viewNodes,
        collapsedNets,
        authoredNetViews,
        editorControls: input.editorControls,
        fieldStatus: input.fieldStatus,
        buttonNoticeHeights: input.buttonNoticeHeights,
        connectedByNode,
        wirelessByNode,
        catalogSchemas,
        subgraphCounts,
        hasFallbackNodePosition: hasFallbackNodePos,
        hasFallbackReroutePosition: hasFallbackReroutePos,
        unkeptNodeIds: unkeptIds,
        primitiveNodeIds: primIds,
        primitiveNodeSet: primSet,
        subgraphNodeIds: subIds,
        repeatNodeIds: repIds,
        virtualNodeIds: virtIds,
        externalReadNodeIds: extReadIds,
        wiredReadNodeIds: wiredReadIds,
        missingSchemaNodeIds: missingIds,
        listCountNodeIds: listCountIds,
        problemPortNodeIds: new Set(problemPorts.keys()),
        diagnosticNodeIds: diagIds,
        sceneNodes: nodes,
        linkDefinitions: linkDefs,
        groupLinkSlots: grpLinkSlots,
        slotLinks: sLinks,
        hasMissingLinkSlot: hasMissing,
        sceneLinks: links,
        rerouteSlotById: rSlotById,
        groupRerouteSlots: grpRerouteSlots,
        sceneReroutes: reroutes,
        sceneNetStubs: netStubs,
        solverDiagnostics,
        sceneDiagnostics,
      };
    }
  }

  // Groups: view rectangles passed through in map insertion order (stable
  // draw order for a given document history; groups rarely overlap and only
  // background fills stack, so key order is not sorted).
  const groups: SceneGroup[] = Object.values(graphView?.groups ?? {}).map(
    (g) => ({
      id: g.id,
      title: g.title,
      x: g.bounds.x,
      y: g.bounds.y,
      width: g.bounds.width,
      height: g.bounds.height,
      ...(g.color !== undefined ? { color: g.color } : {}),
    }),
  );

  // Boundary pseudo-nodes: node-like Inputs/Outputs panels, derived from
  // def.boundary every build. Types mirror the derived instance schema (the
  // same resolver instances use), so inside and outside always agree. Their
  // noodles render the BINDINGS - there are no boundary links in the
  // document, so these are synthetic and excluded from link hit-testing.
  const boundaryNodes: SceneBoundaryNode[] = [];
  if (def.boundary) {
    const derived = input.resolve(`#${def.id}`);
    const derivedInputs = derived ? inputsOf(derived) : [];
    const derivedOutputs = derived ? outputsOf(derived) : [];
    const enteringChoice = (
      port: string,
      type: TypeExpr | undefined,
    ): PinLayout["repeatChoice"] => {
      if (ownerNode?.region?.kind !== "repeat") return undefined;
      const incoming =
        ownerGraph === undefined || input.occurrence === undefined
          ? undefined
          : projectionSolver.incomingCardinalityOf(
              ownerGraph.id,
              input.occurrence.owner.instancePath,
              ownerNode.id,
              port,
            );
      const repeatType: TypeExpr | undefined =
        incoming === "list"
          ? { kind: "list", element: type ?? { kind: "wildcard" } }
          : incoming === "scalar"
            ? undefined
            : type;
      return repeatPinChoices(ownerNode.region, "in", port, repeatType);
    };

    // Field rows: each input the subgraph node outside shows as a field
    // shows as the same field here. Its value is the one the inner node
    // receives in this occurrence (the entered node's value, else the
    // default), and an edit writes where that value is owned: the entered
    // node (or the outer node that owns its value), or with no node entered
    // the inner node's stored value, which is the default.
    const fieldValues: Record<string, Json> = {};
    const fieldControllers: Record<
      string,
      NonNullable<NodeData["controllers"]>[string]
    > = {};
    const fieldOwners = new Map<
      string,
      {
        readonly graphId: string;
        readonly nodeId: string;
        readonly valueKey: string;
      }
    >();
    for (const item of boundaryItems(def.boundary, "inputs")) {
      const binds = item.binds;
      if (binds.kind !== "port" || item.promoted !== true) continue;
      const inner = def.nodes[binds.node];
      if (inner === undefined) continue;
      const port = binds.port as string;
      const values =
        input.occurrenceView?.values?.get(inner.id) ?? inner.values;
      const controllers =
        input.occurrenceView?.controllers?.get(inner.id) ?? inner.controllers;
      const owner = input.occurrenceView?.valueOwners?.get(inner.id)?.get(port);
      // Without the occurrence's owner the entered node's own value is shown,
      // because that node is where an edit is written.
      const entered =
        owner === undefined &&
        ownerNode !== undefined &&
        Object.hasOwn(ownerNode.values, item.id);
      if (entered) fieldValues[item.id] = ownerNode!.values[item.id]!;
      else if (Object.hasOwn(values, port))
        fieldValues[item.id] = values[port]!;
      if (controllers !== undefined && Object.hasOwn(controllers, port))
        fieldControllers[item.id] = controllers[port]!;
      fieldOwners.set(
        item.id,
        owner ??
          (ownerNode !== undefined && ownerGraph !== undefined
            ? {
                graphId: ownerGraph.id,
                nodeId: ownerNode.id,
                valueKey: item.id,
              }
            : { graphId: def.id, nodeId: inner.id, valueKey: port }),
      );
    }
    const fieldNode: NodeData = {
      id: asNodeId(boundarySceneId("inputs")),
      type: `#${def.id}`,
      values: fieldValues,
      controllers: fieldControllers,
    };
    const outsideRows = new Map<
      string,
      Extract<LayoutRow, { kind: "widget" }>[]
    >();
    const outsideSpaces = new Map<
      string,
      NonNullable<BoundarySlotInfo["editorSpaces"]>
    >();
    const outsideTrees = new Map<string, NodeLayout>();
    const panelView = graphView?.inputsPanel;
    let fieldElaborated: ElaboratedInterface | undefined;
    if (derived !== undefined && fieldOwners.size > 0) {
      // A nested promotion can own its value and chosen view farther out
      // than the immediately entered node.
      const fieldRepresentations: Record<string, string> = {};
      for (const [id, owner] of fieldOwners) {
        const chosen =
          input.document.view.graphs[owner.graphId]?.nodes[owner.nodeId]
            ?.views?.[owner.valueKey];
        if (chosen !== undefined) fieldRepresentations[id] = chosen;
      }
      const ownerView =
        ownerNode !== undefined && ownerGraph !== undefined
          ? input.document.view.graphs[ownerGraph.id]?.nodes[ownerNode.id]
          : undefined;
      // The fields as the subgraph node outside draws them, so a primitive's
      // value has the range the fields it feeds inside give it.
      const fieldSchema =
        (ownerNode !== undefined && ownerGraph !== undefined
          ? resolveNode(
              ownerGraph.id,
              ownerNode,
              input.occurrence!.owner.instancePath,
            )
          : resolveNode(def.id, fieldNode)) ?? derived;
      const ownerDynamic =
        ownerNode === undefined
          ? undefined
          : (occurrenceDynamicView(
              input.document,
              input.resolve,
              input.occurrence!.owner.instancePath,
            ).dynamic.get(ownerNode.id) ?? ownerNode.dynamic);
      const flatSchema = {
        ...fieldSchema,
        body: inputsOf(fieldSchema).filter((item) => fieldOwners.has(item.id)),
      };
      fieldElaborated = elaborateShown(
        flatSchema,
        {
          ...fieldNode,
          ...(ownerDynamic !== undefined ? { dynamic: ownerDynamic } : {}),
        },
        EMPTY_CONNECTIVITY,
        fieldNode.id,
        undefined,
        fieldRepresentations,
        false,
      );
      const outside = layoutNode(
        fieldSchema,
        fieldNode,
        input.tokens,
        measure,
        input.widgetMeasure,
        {
          elaborated: fieldElaborated,
          ...(input.seedControllerEnabled !== undefined
            ? { seedControllerEnabled: input.seedControllerEnabled }
            : {}),
          widgetRepresentations: fieldRepresentations,
          ...(ownerView?.textLines !== undefined
            ? { textBoxLines: ownerView.textLines }
            : {}),
          // The panel's own folds, not the subgraph node's outside; each starts folded.
          editorsStartFolded: true,
          ...(panelView?.editors !== undefined
            ? {
                editorUnfolded: Object.fromEntries(
                  Object.entries(panelView.editors).map(([key, e]) => [
                    key,
                    e.unfolded,
                  ]),
                ),
              }
            : {}),
          ...(panelView?.pictureHeights !== undefined
            ? { pictureHeights: panelView.pictureHeights }
            : {}),
          ...(input.editorControls?.[boundarySceneId("inputs")] === undefined
            ? {}
            : {
                editorControls:
                  input.editorControls[boundarySceneId("inputs")]!,
              }),
        },
      );
      for (const row of outside.rows) {
        if (row.kind === "editorSpace" && fieldOwners.has(row.inputId)) {
          const {
            kind: _kind,
            y: _y,
            inset: _inset,
            width: _width,
            rowAbove: _rowAbove,
            ...space
          } = row;
          outsideSpaces.set(row.inputId, {
            ...outsideSpaces.get(row.inputId),
            [row.valueKey]: space,
          });
          continue;
        }
        if (row.kind !== "widget") continue;
        const inputId = row.recordSelection?.inputId ?? row.inputId;
        const owner = fieldOwners.get(inputId);
        // Rows whose options are edited on the node (editable choices)
        // stay pins: those edits target the node itself.
        if (
          owner === undefined ||
          row.selector !== undefined ||
          row.optionsTarget !== undefined
        )
          continue;
        outsideRows.set(inputId, [
          ...(outsideRows.get(inputId) ?? []),
          {
            ...row,
            familyOwner: {
              graphId: owner.graphId,
              nodeId: owner.nodeId,
              construct: row.recordSelection?.inputId ?? row.valueKey,
              valueKey: owner.valueKey,
            },
          },
        ]);
      }
      // Whole constructs below use their inner occurrence's elaboration,
      // not this flat field node's definition-default dynamic state.
      fieldElaborated = {
        ...fieldElaborated,
        items: elabInputsOf(fieldElaborated).filter((item) =>
          outsideRows.has(item.spec.id),
        ),
      };
    }
    for (const item of boundaryItems(def.boundary, "inputs")) {
      const binding = item.binds;
      if (binding.kind !== "construct") continue;
      const inner = nodes.find((candidate) => candidate.id === binding.node);
      if (inner === undefined) continue;
      const schema = resolveNode(def.id, inner.node, sourcePath);
      if (schema === undefined) continue;
      const route = resolveBoundaryRoute(
        schema,
        binding,
        "input",
        inner.node.values,
        inner.node.dynamic,
      );
      const construct = route.ok ? constructRowOf(route.route) : undefined;
      const linkGroup =
        construct?.kind === "group" && construct.grows === "link";
      const under = (key: string): boolean =>
        key === binding.port || key.startsWith(`${binding.port}.`);
      const resolve = (node: NodeData) => resolveNode(def.id, node, sourcePath);
      const panelKey = (key: string): string =>
        (linkGroup
          ? outerConstructAddress(def, binding, item.id, key, resolve)
          : undefined) ?? `${item.id}${key.slice(binding.port.length)}`;
      const rekey = (key: string, from: string, to: string): string => {
        const prefix = key.match(/^(group|member|option):/)?.[0] ?? "";
        const address = key.slice(prefix.length);
        return address === from || address.startsWith(`${from}.`)
          ? `${prefix}${to}${address.slice(from.length)}`
          : key;
      };
      // A link-grown wall excludes definition-local members. Keep the inner
      // fields, but take the exposed membership and labels from the outside.
      const exteriorSchema =
        linkGroup && ownerNode !== undefined && ownerGraph !== undefined
          ? resolveNode(
              ownerGraph.id,
              ownerNode,
              input.occurrence!.owner.instancePath,
            )
          : derived;
      const exteriorNode =
        !linkGroup || ownerNode === undefined
          ? fieldNode
          : {
              ...ownerNode,
              dynamic:
                occurrenceDynamicView(
                  input.document,
                  input.resolve,
                  input.occurrence!.owner.instancePath,
                ).dynamic.get(ownerNode.id) ??
                ownerNode.dynamic ??
                {},
            };
      const exterior =
        !linkGroup || exteriorSchema === undefined
          ? undefined
          : elaborateInterface(
              exteriorSchema,
              exteriorNode,
              ownerGraph === undefined
                ? EMPTY_CONNECTIVITY
                : buildGraphConnectivity(ownerGraph)(exteriorNode.id),
            );
      const itemPath = (row: ElaboratedInterface["items"][number]): string =>
        row.kind === "input" || row.kind === "output"
          ? row.address.port
          : row.kind === "box"
            ? row.box === "member"
              ? `${row.construct}.${row.member}`
              : row.construct
            : row.kind === "growth"
              ? row.construct
              : row.kind === "section"
                ? row.spec.id
                : row.id;
      const exteriorItems = new Map(
        exterior?.items.map((row) => [`${row.kind}:${itemPath(row)}`, row]),
      );
      const panelElaborated =
        !linkGroup || inner.elaborated === undefined
          ? inner.elaborated
          : {
              ...inner.elaborated,
              items: inner.elaborated.items.flatMap(
                (row): ElaboratedInterface["items"] => {
                  const path = itemPath(row);
                  if (!under(path)) return [row];
                  const outer = outerConstructAddress(
                    def,
                    binding,
                    item.id,
                    path,
                    resolve,
                  );
                  if (outer === undefined) return [];
                  const outside = exteriorItems.get(`${row.kind}:${outer}`);
                  if (
                    row.kind === "input" &&
                    outside?.kind === "input" &&
                    outside.spec.displayName !== undefined
                  )
                    return [
                      {
                        ...row,
                        spec: {
                          ...row.spec,
                          displayName: outside.spec.displayName,
                        },
                      },
                    ];
                  if (row.kind === "box" && outside?.kind === "box")
                    return [
                      {
                        ...row,
                        label: outside.label,
                        ...(outside.members === undefined
                          ? {}
                          : { members: outside.members }),
                      },
                    ];
                  return [row];
                },
              ),
            };
      const innerView = viewNodes[inner.id];
      const source = layoutNode(
        schema,
        inner.node,
        input.tokens,
        measure,
        input.widgetMeasure,
        {
          ...(panelElaborated !== undefined
            ? { elaborated: panelElaborated }
            : {}),
          fieldStatus: Object.fromEntries(
            Object.entries(input.fieldStatus?.[boundarySceneId("inputs")] ?? {})
              .filter(
                ([key]) => key === item.id || key.startsWith(`${item.id}.`),
              )
              .map(([key, height]) => [
                rekey(key, item.id, binding.port),
                height,
              ]),
          ),
          ...(innerView?.views !== undefined
            ? { widgetRepresentations: innerView.views }
            : {}),
          ...(innerView?.textLines !== undefined
            ? { textBoxLines: innerView.textLines }
            : {}),
          sectionOverrides: Object.fromEntries(
            Object.entries(panelView?.sections ?? {}).map(([key, state]) => [
              rekey(key, item.id, binding.port),
              state.collapsed,
            ]),
          ),
          editorsStartFolded: true,
          editorUnfolded: Object.fromEntries(
            Object.entries(panelView?.editors ?? {}).map(([key, state]) => [
              rekey(key, item.id, binding.port),
              state.unfolded,
            ]),
          ),
        },
      );
      const belongs = (row: LayoutRow): boolean => {
        switch (row.kind) {
          case "widget":
          case "editorSpace":
            return under(row.inputId);
          case "fieldStatus":
            return under(row.valueKey);
          case "section":
            return under(row.sectionId.replace(/^(group|member|option):/, ""));
          case "growth":
          case "member":
            return under(row.construct);
          case "ports":
            return (
              under(row.input?.portId ?? "") || under(row.output?.portId ?? "")
            );
          case "note":
            return under(row.noteId);
          case "button":
            return under(row.buttonId);
          case "fallback":
            return false;
        }
      };
      const first = source.rows.findIndex(belongs);
      const last = source.rows.reduce(
        (found, row, index) => (belongs(row) ? index : found),
        -1,
      );
      const structural = Object.entries(
        inner.elaborated?.rowLookupDependencies ?? {},
      ).flatMap(([key, sites]) =>
        under(key)
          ? sites.map((site) => ({
              ...site,
              call: {
                ...site.call,
                nodeType: site.call.nodeType ?? inner.node.type,
              },
            }))
          : [],
      );
      if (structural.length > 0) {
        const retained: ElaboratedInterface = fieldElaborated ?? {
          items: [],
          formulaValues: {},
          submissionValues: [],
          constructs: [],
          groups: [],
          diagnostics: [],
        };
        fieldElaborated = {
          ...retained,
          lookupDependencies: [
            ...(retained.lookupDependencies ?? []),
            ...structural,
          ],
        };
      }
      if (first < 0) continue;
      const owners = input.occurrenceView?.valueOwners?.get(inner.id);
      const ownerOf = (key: string) => {
        const exact = owners?.get(key);
        if (exact !== undefined) return exact;
        const path =
          input.occurrence === undefined
            ? []
            : [
                ...input.occurrence.owner.instancePath,
                input.occurrence.owner.node,
              ];
        let graph = input.document.graphs[input.document.root]!;
        const ancestors = path.flatMap((id) => {
          const node = graph.nodes[id];
          const child = node?.type.startsWith("#")
            ? input.document.graphs[node.type.slice(1)]
            : undefined;
          if (node === undefined || child === undefined) return [];
          const step = { graph, node, child };
          graph = child;
          return [step];
        });
        let owner = { graphId: def.id, nodeId: inner.id, valueKey: key };
        // Offered members do not yet have a projected value owner. Resolve
        // their stable keys through the same crossing map as stored members.
        for (const step of ancestors.reverse()) {
          const exposure = boundaryItems(step.child.boundary, "inputs").flatMap(
            (candidate) =>
              [candidate.binds, ...(candidate.alsoBinds ?? [])].flatMap(
                (binding) =>
                  binding.kind === "construct" &&
                  binding.node === owner.nodeId &&
                  (owner.valueKey === binding.port ||
                    owner.valueKey.startsWith(`${binding.port}.`))
                    ? [{ item: candidate, binding }]
                    : [],
              ),
          )[0];
          if (exposure === undefined) break;
          const mapped = outerConstructAddress(
            step.child,
            exposure.binding,
            exposure.item.id,
            owner.valueKey,
            (node) => resolveNode(step.child.id, node),
          );
          if (mapped === undefined) break;
          owner = {
            graphId: step.graph.id,
            nodeId: step.node.id,
            valueKey: mapped,
          };
        }
        return owner;
      };
      const ownedFrames = (
        frames: readonly MaterializeFrame[],
      ): readonly MaterializeFrame[] =>
        frames.map((frame) => {
          const target = ownerOf(frame.construct);
          return {
            ...frame,
            construct: target.valueKey,
            members: frame.members.map((member) => {
              const key = ownerOf(`${frame.construct}.${member}`).valueKey;
              return key.slice(target.valueKey.length + 1);
            }),
          };
        });
      const boxes = (source.boxes ?? []).filter(
        (box) => box.first >= first && box.last <= last,
      );
      const top = Math.min(source.rows[first]!.y, ...boxes.map((box) => box.y));
      const bottom = Math.max(
        ...source.rows.slice(first, last + 1).map((row) => row.y + row.height),
        ...boxes.map((box) => box.y + box.height),
      );
      const rows = source.rows.slice(first, last + 1).map((row): LayoutRow => {
        const grip = "reorder" in row ? row.reorder : undefined;
        const gripOwner =
          grip === undefined ? undefined : ownerOf(grip.construct);
        const memberOwner =
          grip === undefined
            ? undefined
            : ownerOf(`${grip.construct}.${grip.member}`);
        const reorder =
          grip === undefined
            ? {}
            : memberOwner?.nodeId === gripOwner?.nodeId &&
                memberOwner?.graphId === gripOwner?.graphId
              ? {
                  reorder: {
                    ...grip,
                    owner: {
                      graphId: gripOwner!.graphId,
                      nodeId: gripOwner!.nodeId,
                      construct: gripOwner!.valueKey,
                    },
                    ownerMember: memberOwner!.valueKey.slice(
                      gripOwner!.valueKey.length + 1,
                    ),
                    ownerOffset: memberSpans(
                      inner.layout,
                      grip.construct,
                    ).filter((span) => {
                      const owner = ownerOf(`${grip.construct}.${span.member}`);
                      return (
                        owner.nodeId !== gripOwner!.nodeId ||
                        owner.graphId !== gripOwner!.graphId
                      );
                    }).length,
                  },
                }
              : { reorder: { ...grip, alone: true as const } };
        const moved = {
          ...row,
          ...reorder,
          y: row.y - top,
          ...("top" in row ? { top: row.top - top } : {}),
        };
        if (row.kind === "widget") {
          const owner = ownerOf(row.valueKey);
          const key = panelKey(row.valueKey);
          if (Object.hasOwn(inner.node.values, row.valueKey))
            fieldValues[key] = inner.node.values[row.valueKey]!;
          if (inner.node.controllers?.[row.valueKey] !== undefined)
            fieldControllers[key] = inner.node.controllers[row.valueKey]!;
          return {
            ...row,
            ...reorder,
            y: row.y - top,
            inputId: panelKey(row.inputId),
            valueKey: key,
            familyOwner: {
              graphId: owner.graphId,
              nodeId: owner.nodeId,
              construct: row.valueKey,
              valueKey: owner.valueKey,
            },
            ...(row.materialize === undefined
              ? {}
              : { materialize: ownedFrames(row.materialize) }),
            ...(row.optionsTarget === undefined
              ? {}
              : {
                  optionsTarget: {
                    ...row.optionsTarget,
                    construct: ownerOf(row.optionsTarget.construct).valueKey,
                    owner: {
                      graphId: owner.graphId,
                      nodeId: owner.nodeId,
                      construct: ownerOf(row.optionsTarget.construct).valueKey,
                    },
                    ...(row.optionsTarget.materialize === undefined
                      ? {}
                      : {
                          materialize: ownedFrames(
                            row.optionsTarget.materialize,
                          ),
                        }),
                  },
                }),
          };
        }
        if (row.kind === "growth") {
          const owner = ownerOf(row.construct);
          return {
            ...row,
            y: row.y - top,
            editOwner: {
              graphId: owner.graphId,
              nodeId: owner.nodeId,
              construct: owner.valueKey,
            },
            frames: ownedFrames(row.frames),
          };
        }
        if (row.kind === "section")
          return {
            ...row,
            y: row.y - top,
            top: row.top - top,
            sectionId: rekey(row.sectionId, binding.port, item.id),
          };
        if (row.kind === "editorSpace")
          return {
            ...row,
            y: row.y - top,
            inputId: panelKey(row.inputId),
            valueKey: panelKey(row.valueKey),
          };
        if (row.kind === "fieldStatus")
          return { ...row, y: row.y - top, valueKey: panelKey(row.valueKey) };
        if (row.kind === "ports")
          return {
            ...row,
            ...reorder,
            y: row.y - top,
            editOwner: {
              graphId: def.id,
              nodeId: inner.id,
              construct: binding.port,
            },
            ...(row.input !== undefined
              ? { input: { ...row.input, portId: panelKey(row.input.portId) } }
              : {}),
            ...(row.output !== undefined
              ? {
                  output: {
                    ...row.output,
                    portId: panelKey(row.output.portId),
                  },
                }
              : {}),
          };
        return moved;
      });
      outsideTrees.set(item.id, {
        ...source,
        headerHeight: 0,
        height: bottom - top,
        rows,
        pins: source.pins
          .filter(
            (pin) =>
              pin.direction === "in" && pin.familyMember && under(pin.portId),
          )
          .map((pin) => {
            const { repeatChoice: _innerChoice, ...member } = pin;
            const repeatChoice = enteringChoice(
              panelKey(pin.address.port),
              pin.type,
            );
            return {
              ...member,
              portId: item.id,
              address: { port: panelKey(pin.address.port) },
              direction: "out" as const,
              y: pin.y - top,
              ...(repeatChoice === undefined ? {} : { repeatChoice }),
            };
          }),
        boxes: boxes.map((box) => ({
          ...box,
          y: box.y - top,
          first: box.first - first,
          last: box.last - first,
        })),
      });
      outsideRows.set(
        item.id,
        rows.filter(
          (row): row is Extract<LayoutRow, { kind: "widget" }> =>
            row.kind === "widget",
        ),
      );
      if (inner.elaborated !== undefined) {
        const drawn = new Set(
          rows.flatMap((row) => (row.kind === "widget" ? [row.inputId] : [])),
        );
        const nativeCall = (call: LookupCallSpec): LookupCallSpec => ({
          ...call,
          nodeType: call.nodeType ?? inner.node.type,
        });
        const fields = elabInputsOf(inner.elaborated)
          .filter(
            (field) =>
              under(field.address.port) &&
              drawn.has(panelKey(field.address.port)),
          )
          .map((field) => ({
            ...field,
            address: { port: panelKey(field.address.port) },
            spec: { ...field.spec, id: panelKey(field.spec.id) },
            ...(field.looked === undefined
              ? {}
              : {
                  looked: Object.fromEntries(
                    Object.entries(field.looked).map(([key, state]) => [
                      key,
                      "call" in state && state.call !== undefined
                        ? { ...state, call: nativeCall(state.call) }
                        : state,
                    ]),
                  ),
                }),
            ...(field.automatic?.call === undefined
              ? {}
              : {
                  automatic: {
                    ...field.automatic,
                    call: nativeCall(field.automatic.call),
                  },
                }),
            ...(field.automaticIfEmptied?.call === undefined
              ? {}
              : {
                  automaticIfEmptied: {
                    ...field.automaticIfEmptied,
                    call: nativeCall(field.automaticIfEmptied.call),
                  },
                }),
            ...(field.automaticIfEmptiedLookups === undefined
              ? {}
              : {
                  automaticIfEmptiedLookups:
                    field.automaticIfEmptiedLookups.map((site) => ({
                      ...site,
                      call: nativeCall(site.call),
                    })),
                }),
            ...(field.lookupDependencies === undefined
              ? {}
              : {
                  lookupDependencies: field.lookupDependencies.map((site) => ({
                    ...site,
                    call: nativeCall(site.call),
                  })),
                }),
          }));
        const retained: ElaboratedInterface = fieldElaborated ?? {
          items: [],
          formulaValues: {},
          submissionValues: [],
          constructs: [],
          groups: [],
          diagnostics: [],
        };
        fieldElaborated = {
          ...retained,
          items: [...retained.items, ...fields],
          lookupDependencies: [
            ...(retained.lookupDependencies ?? []),
            ...fields.flatMap((field) => field.lookupDependencies ?? []),
          ],
        };
      }
    }
    // A value the owner receives by a wire outside the subgraph is not
    // edited here; a document literal on that wire is shown instead.
    const wiredFields: Record<string, { value?: Json }> = {};
    const receivingSources =
      input.occurrence === undefined
        ? undefined
        : companionSourcesOf(def, undefined, undefined, input.resolve, {
            document: input.document,
            instancePath: [
              ...input.occurrence.owner.instancePath,
              input.occurrence.owner.node,
            ],
          });
    const drivenByGraph = new Map<
      string,
      ReturnType<typeof companionSourcesOf>
    >();
    for (const row of [...outsideRows.values()].flat()) {
      const receiving = boundaryItems(def.boundary, "inputs").flatMap(
        (item) => {
          const binding = item.binds;
          if (binding.kind !== "construct" && binding.kind !== "port")
            return [];
          const port =
            binding.kind === "construct"
              ? row.valueKey.startsWith(`${item.id}.`)
                ? row.familyOwner?.construct
                : undefined
              : binding.kind === "port" && row.valueKey === item.id
                ? binding.port
                : undefined;
          if (
            binding.kind === "construct" &&
            row.familyOwner?.graphId !== def.id &&
            port !== undefined &&
            baseConnectivityOf(binding.node).isInputConnected(port)
          )
            return [];
          const source =
            port === undefined
              ? undefined
              : receivingSources?.get(binding.node)?.get(port);
          return source === undefined ? [] : [source];
        },
      )[0];
      if (receiving !== undefined) {
        wiredFields[row.valueKey] =
          receiving.kind === "literal" ? { value: receiving.value } : {};
        continue;
      }
      const owner = row.familyOwner;
      const graph =
        owner === undefined ? undefined : input.document.graphs[owner.graphId];
      if (
        owner === undefined ||
        graph === undefined ||
        owner.valueKey === undefined
      )
        continue;
      if (owner.graphId === def.id) {
        const value = fieldValues[row.valueKey];
        if (
          ownerNode !== undefined &&
          [...outsideTrees.values()].some((tree) => tree.rows.includes(row))
        )
          wiredFields[row.valueKey] = value !== undefined ? { value } : {};
        continue;
      }
      if (!drivenByGraph.has(graph.id))
        drivenByGraph.set(
          graph.id,
          companionSourcesOf(graph, undefined, undefined, input.resolve),
        );
      const driven = drivenByGraph
        .get(graph.id)!
        .get(owner.nodeId)
        ?.get(owner.valueKey);
      if (driven !== undefined)
        wiredFields[row.valueKey] =
          driven.kind === "literal" ? { value: driven.value } : {};
    }
    const boundarySubtitle = `of ${def.name}`;

    const boundaryLabel = (
      item: BoundaryItem,
      derivedLabel: string | undefined,
      defaults: ReadonlyMap<string, string>,
      roles: ReadonlyMap<string, string> | undefined,
    ): string => {
      if (item.displayName !== undefined) return item.displayName;
      if (roles !== undefined) return roles.get(item.id) ?? "Boundary";
      if (derivedLabel !== undefined) return derivedLabel;
      return defaults.get(item.id) ?? "Boundary";
    };

    // Inputs drawn without their wire, by boundary item id: the name each
    // has on the subgraph node, for the mark on its fields.
    const markLabels = new Map<string, string>();
    const slotsOf = (
      items: readonly BoundaryItem[],
      side: "inputs" | "outputs",
    ): BoundarySlotInfo[] => {
      const defaults = defaultBoundaryLabels(items);
      const roles =
        ownerNode?.region === undefined || ownerNode.region.kind === "repeat"
          ? undefined
          : regionBoundaryLabels(items, ownerNode.region, side);
      return items.map((item) => {
        const spec =
          side === "inputs"
            ? derivedInputs.find((s) => s.id === item.id)
            : derivedOutputs.find((s) => s.id === item.id);
        const binding = item.binds;
        let innerType =
          side === "outputs" && binding.viaReroute !== undefined
            ? tracedType({ reroute: binding.viaReroute })
            : side === "outputs" &&
                binding.kind === "unbound" &&
                binding.fromInput !== undefined
              ? inputsLayout.pins.find(
                  (pin) => pin.portId === binding.fromInput,
                )?.type
              : binding.kind === "port" &&
                  !(
                    side === "inputs" &&
                    baseConnectivityOf(binding.node).isInputConnected(
                      binding.port,
                    ) &&
                    binding.viaReroute === undefined
                  )
                ? solvedTypes.portTypeOf(
                    binding.node,
                    side === "inputs" ? "input" : "output",
                    binding.port,
                  )
                : binding.kind === "widgetTap"
                  ? tracedType(binding)
                  : undefined;
        if (
          side === "inputs" &&
          item.alsoBinds?.length &&
          (innerType === undefined ||
            canonicalTypeIdOf(innerType) === undefined)
        ) {
          const liveTypes = [binding, ...item.alsoBinds].flatMap((target) => {
            if (
              target.kind !== "port" ||
              (target.viaReroute === undefined &&
                baseConnectivityOf(target.node).isInputConnected(target.port))
            )
              return [];
            const pin = nodes
              .find((node) => node.id === target.node)
              ?.layout.pins.find(
                (pin) =>
                  pin.direction === "in" &&
                  pin.portId === target.port &&
                  pin.kept === undefined,
              );
            return pin === undefined ? [] : [pin.type];
          });
          innerType =
            liveTypes.find((type) => canonicalTypeIdOf(type) !== undefined) ??
            innerType;
        }
        const type =
          innerType !== undefined &&
          (!item.alsoBinds?.length ||
            canonicalTypeIdOf(innerType) !== undefined)
            ? innerType
            : spec?.type;
        const fields = side === "inputs" ? outsideRows.get(item.id) : undefined;
        const tree = side === "inputs" ? outsideTrees.get(item.id) : undefined;
        const constructHead = tree?.rows.find(
          (row) =>
            (row.kind === "section" && row.sectionId === `group:${item.id}`) ||
            (row.kind === "widget" && row.inputId === item.id),
        );
        const inheritedLabel =
          constructHead !== undefined && "label" in constructHead
            ? constructHead.label
            : undefined;
        const label = boundaryLabel(
          item,
          (tree === undefined ? fields?.[0]?.label : undefined) ??
            spec?.displayName ??
            inheritedLabel,
          defaults,
          roles,
        );
        const editorSpaces =
          fields === undefined ? undefined : outsideSpaces.get(item.id);
        const fieldStatus =
          fields === undefined
            ? undefined
            : input.fieldStatus?.[boundarySceneId("inputs")];
        const pinless = side === "inputs" && item.wireHidden === true;
        if (pinless) markLabels.set(item.id, label);
        return {
          id: item.id,
          label,
          ...(type === undefined ? {} : { type }),
          ...(ownerNode?.region?.kind === "repeat"
            ? {
                repeatChoice:
                  side === "inputs"
                    ? enteringChoice(item.id, type)
                    : repeatPinChoices(ownerNode.region, "out", item.id, type),
              }
            : {}),
          ...(spec?.kind === "input" && spec.acceptsList
            ? { acceptsList: spec.acceptsList }
            : {}),
          ...(fields !== undefined
            ? {
                fields: pinless
                  ? fields.map((field, index) =>
                      index === 0
                        ? { ...field, subgraphMark: { item: item.id, label } }
                        : field,
                    )
                  : fields,
              }
            : {}),
          ...(tree !== undefined
            ? {
                tree: {
                  ...tree,
                  rows: tree.rows.map((row) =>
                    (row.kind === "section" &&
                      row.sectionId === `group:${item.id}`) ||
                    (row.kind === "widget" && row.inputId === item.id)
                      ? {
                          ...row,
                          label,
                          ...(pinless
                            ? { subgraphMark: { item: item.id, label } }
                            : {}),
                        }
                      : row,
                  ),
                },
              }
            : {}),
          ...(editorSpaces !== undefined ? { editorSpaces } : {}),
          ...(fieldStatus !== undefined ? { fieldStatus } : {}),
          ...(pinless ? { pinless: true as const } : {}),
        };
      });
    };

    const hasCounter = connections.some(
      (connection) =>
        isPortEndpoint(connection.from) &&
        connection.from.node === DINKSTER_REGION_PSEUDO_NODE &&
        connection.from.port === "index",
    );
    const regionIndexSlots: BoundarySlotInfo[] =
      ownerNode?.region === undefined && !hasCounter
        ? []
        : [
            {
              id: REGION_INDEX_SLOT,
              label:
                ownerNode?.region === undefined ||
                ownerNode.region.kind === "repeat"
                  ? "counter"
                  : "round",
              type: { kind: "concrete", name: "INT" },
              regionIndex: true,
            },
          ];
    const inputsLayout = layoutBoundaryNode(
      "inputs",
      [
        ...slotsOf(boundaryItems(def.boundary, "inputs"), "inputs"),
        ...regionIndexSlots,
      ],
      input.tokens,
      measure,
      boundarySubtitle,
    );
    const untilSlots: BoundarySlotInfo[] =
      ownerNode?.region?.kind !== "repeat"
        ? []
        : [
            {
              id: REGION_UNTIL_SLOT,
              label: "until",
              type: { kind: "concrete", name: "BOOLEAN" },
              regionUntil: true,
            },
          ];
    const outputsLayout = layoutBoundaryNode(
      "outputs",
      [
        ...slotsOf(boundaryItems(def.boundary, "outputs"), "outputs"),
        ...untilSlots,
      ],
      input.tokens,
      measure,
      boundarySubtitle,
    );

    // Persisted panels stay put unless a retained bend would sit inside them.
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x);
      maxX = Math.max(maxX, n.x + n.layout.width);
      minY = Math.min(minY, n.y);
    }
    for (const r of reroutes) {
      minX = Math.min(minX, r.x);
      maxX = Math.max(maxX, r.x);
      minY = Math.min(minY, r.y);
    }
    if (!Number.isFinite(minX)) {
      minX = 0;
      maxX = canvasPaintTokens.scene.emptyGraphWidth;
      minY = 0;
    }
    const BOUNDARY_GAP = canvasPaintTokens.scene.boundaryGap;
    const viewBoundary = graphView?.boundary;
    const inputsPos = {
      ...(viewBoundary?.inputs?.position ?? {
        x: minX - BOUNDARY_GAP - inputsLayout.width,
        y: minY,
      }),
    };
    const outputsPos = {
      ...(viewBoundary?.outputs?.position ?? {
        x: maxX + BOUNDARY_GAP,
        y: minY,
      }),
    };
    if (viewBoundary?.inputs?.width !== undefined)
      inputsPos.x += viewBoundary.inputs.width - inputsLayout.width;
    for (const [position, layout, side] of [
      [inputsPos, inputsLayout, "inputs"],
      [outputsPos, outputsLayout, "outputs"],
    ] as const) {
      const nearby = reroutes.filter(
        (point) =>
          point.y >= position.y - REROUTE_RADIUS &&
          point.y <= position.y + layout.height + REROUTE_RADIUS,
      );
      if (
        nearby.some(
          (point) =>
            point.x >= position.x - REROUTE_RADIUS &&
            point.x <= position.x + layout.width + REROUTE_RADIUS,
        )
      ) {
        position.x =
          side === "inputs"
            ? Math.min(...nearby.map((point) => point.x)) -
              layout.width -
              BOUNDARY_GAP
            : Math.max(...nearby.map((point) => point.x)) + BOUNDARY_GAP;
      }
    }
    const inputsNode: SceneBoundaryNode = {
      side: "inputs",
      x: inputsPos.x,
      y: inputsPos.y,
      layout: {
        ...inputsLayout,
        rows: inputsLayout.rows.map((row) =>
          row.kind === "widget" &&
          row.repeatPin !== undefined &&
          ownerGraph !== undefined &&
          ownerNode !== undefined
            ? {
                ...row,
                familyOwner: {
                  graphId: ownerGraph.id,
                  nodeId: ownerNode.id,
                  construct: row.valueKey,
                  valueKey: row.valueKey,
                },
              }
            : row,
        ),
      },
      ...(outsideRows.size > 0 ||
      inputsLayout.rows.some(
        (row) => row.kind === "widget" && row.repeatPin !== undefined,
      ) ||
      fieldElaborated !== undefined
        ? {
            fields: {
              node: fieldNode,
              wired: wiredFields,
              ...(fieldElaborated === undefined
                ? {}
                : {
                    elaborated: {
                      ...fieldElaborated,
                      lookupDependencies: [
                        ...new Map(
                          (fieldElaborated.lookupDependencies ?? []).map(
                            (site) => [
                              JSON.stringify([
                                site.call.nodeType,
                                site.call.lookup,
                                site.call.args,
                              ]),
                              site,
                            ],
                          ),
                        ).values(),
                      ],
                    },
                  }),
              heads: Object.fromEntries(
                [...outsideRows].flatMap(([itemId, rows]) =>
                  rows[0] === undefined ? [] : [[itemId, rows[0].valueKey]],
                ),
              ),
            },
          }
        : {}),
    };
    const outputsNode: SceneBoundaryNode = {
      side: "outputs",
      x: outputsPos.x,
      y: outputsPos.y,
      layout: {
        ...outputsLayout,
        rows: outputsLayout.rows.map((row) =>
          row.kind === "widget" &&
          row.repeatPin !== undefined &&
          ownerGraph !== undefined &&
          ownerNode !== undefined
            ? {
                ...row,
                familyOwner: {
                  graphId: ownerGraph.id,
                  nodeId: ownerNode.id,
                  construct: row.valueKey,
                  valueKey: row.valueKey,
                },
              }
            : row,
        ),
      },
      ...(outputsLayout.rows.some((row) => row.kind === "widget")
        ? { fields: { node: fieldNode, wired: {}, heads: {} } }
        : {}),
    };
    boundaryNodes.push(inputsNode, outputsNode);

    const regionIndexPin = inputsLayout.pins.find(
      (pin) => pin.regionIndex === true,
    );
    if (regionIndexPin !== undefined) {
      for (const c of connections) {
        if (
          !isPortEndpoint(c.from) ||
          c.from.node !== DINKSTER_REGION_PSEUDO_NODE ||
          c.from.port !== "index"
        )
          continue;
        const to = endPoint(c.to, "in");
        if (!to) continue;
        links.push({
          id: c.id,
          from: { kind: "boundary", side: "inputs", item: REGION_INDEX_SLOT },
          to: to.end,
          x1: inputsNode.x + inputsLayout.width,
          y1: inputsNode.y + regionIndexPin.y,
          x2: to.x,
          y2: to.y,
          fromType: regionIndexPin.type,
          ...(to.type !== undefined ? { toType: to.type } : {}),
          typeName: "INT",
          ...(c.effectiveIdentity !== undefined
            ? { effectiveIdentity: c.effectiveIdentity }
            : {}),
        });
      }
    }

    const untilPin = outputsLayout.pins.find((pin) => pin.regionUntil === true);
    if (untilPin !== undefined) {
      for (const c of connections) {
        if (
          !isPortEndpoint(c.to) ||
          c.to.node !== DINKSTER_REGION_PSEUDO_NODE ||
          c.to.port !== "until"
        )
          continue;
        const from = endPoint(c.from, "out");
        if (!from) continue;
        links.push({
          id: c.id,
          from: from.end,
          to: { kind: "boundary", side: "outputs", item: REGION_UNTIL_SLOT },
          x1: from.x,
          y1: from.y,
          x2: outputsNode.x,
          y2: outputsNode.y + untilPin.y,
          ...(from.type === undefined ? {} : { fromType: from.type }),
          toType: untilPin.type,
          typeName: "BOOLEAN",
          ...(c.effectiveIdentity === undefined
            ? {}
            : { effectiveIdentity: c.effectiveIdentity }),
        });
      }
    }

    // Junction attachments bind at the retained dot, not their schema authority.
    // Other 'port' and 'widgetTap' bindings bind at the exact inner pin.
    const innerAnchor = (
      binds: BoundaryItem["binds"],
      direction: "in" | "out",
    ):
      | { x: number; y: number; kept?: boolean; end: SceneLinkEnd }
      | undefined => {
      if (binds.viaReroute !== undefined) {
        const reroute = rerouteById.get(binds.viaReroute);
        return (
          reroute && {
            x: reroute.x,
            y: reroute.y,
            end: { kind: "reroute", reroute: reroute.id },
          }
        );
      }
      if (binds.kind === "unbound") {
        if (direction !== "out" || binds.fromInput === undefined)
          return undefined;
        const point = boundaryPin(inputsNode, binds.fromInput);
        return point === undefined
          ? undefined
          : {
              ...point,
              end: { kind: "boundary", side: "inputs", item: binds.fromInput },
            };
      }
      const node = byId.get(binds.node);
      if (!node) return undefined;
      const edgeX = direction === "out" ? node.x + node.layout.width : node.x;
      if (binds.kind === "widgetTap") {
        if (direction !== "out") return undefined;
        const pin = node.layout.pins.find(
          (candidate) =>
            candidate.widgetTap === true &&
            candidate.address.port === binds.tap,
        );
        return pin === undefined
          ? undefined
          : {
              x: node.x + node.layout.width,
              y: node.y + pin.y,
              end: { kind: "widgetTap", node: binds.node, input: binds.tap },
            };
      }
      const end: Extract<SceneLinkEnd, { kind: "port" }> = {
        kind: "port",
        node: binds.node,
        port: binds.port,
      };
      const key = binds.port;
      // Real port only: excludes the same-id widget tap pin (see the
      // endpoint resolver above).
      const pin = node.layout.pins.find(
        (p) =>
          p.direction === direction && p.portId === key && p.widgetTap !== true,
      );
      if (!pin) {
        if (binds.kind !== "construct") return undefined;
        const row = node.layout.rows.find((row) =>
          row.kind === "section"
            ? row.sectionId === `group:${key}`
            : row.kind === "widget" && row.inputId === key,
        );
        return row === undefined
          ? undefined
          : { x: edgeX, y: node.y + row.y + row.height / 2, end };
      }
      return {
        x: edgeX,
        y: node.y + pin.y,
        end,
        ...(pin.kept === undefined ? {} : { kept: true }),
      };
    };

    const boundaryPin = (
      bnode: SceneBoundaryNode,
      itemId: string,
    ): { x: number; y: number } | undefined => {
      const pin = bnode.layout.pins.find((p) => p.portId === itemId);
      if (!pin) return undefined;
      return {
        x: bnode.side === "inputs" ? bnode.x + bnode.layout.width : bnode.x,
        y: bnode.y + pin.y,
      };
    };

    const projectedAnchors = (
      direction: "in" | "out",
      item: BoundaryItem,
      binding: BoundaryItem["binds"],
    ): readonly {
      readonly anchor: NonNullable<ReturnType<typeof endPoint>> & {
        readonly end: Extract<
          SceneLinkEnd,
          { kind: "port" | "widgetTap" | "reroute" }
        >;
      };
      readonly identities: readonly EffectiveLinkIdentity[];
    }[] => {
      const grouped = new Map<
        string,
        { endpoint: LinkEndpoint; identities: EffectiveLinkIdentity[] }
      >();
      for (const projected of effective?.projectedParentLinks ?? []) {
        if (projected.identity.kind !== "parentLeg") continue;
        const leg = projected.identity.route.at(-1);
        const resolved = direction === "in" ? projected.to : projected.from;
        if (
          leg?.boundaryId !== item.id ||
          boundaryBindingKey(leg.binding) !== boundaryBindingKey(binding) ||
          resolved.graphId !== def.id ||
          (direction === "in" &&
            !isPortEndpoint(resolved.endpoint) &&
            !isRerouteRef(resolved.endpoint)) ||
          (direction === "out" &&
            !isPortEndpoint(resolved.endpoint) &&
            !isWidgetTapRef(resolved.endpoint))
        )
          continue;
        const key = JSON.stringify(resolved.endpoint);
        const group = grouped.get(key) ?? {
          endpoint: resolved.endpoint,
          identities: [],
        };
        group.identities.push(projected.identity);
        grouped.set(key, group);
      }
      return [...grouped.values()].flatMap((group) => {
        const anchor = endPoint(group.endpoint, direction);
        return anchor?.end.kind === "port" ||
          anchor?.end.kind === "widgetTap" ||
          anchor?.end.kind === "reroute"
          ? [
              {
                anchor: { ...anchor, end: anchor.end },
                identities: group.identities,
              },
            ]
          : [];
      });
    };

    // Wireless bindings retain ownership and hidden pin geometry. Only a
    // real wire arriving at their occurrence makes the inner row read-only.
    const pinlessRowAnchor = (
      itemId: string,
    ): { x: number; y: number } | undefined => {
      const head = inputsNode.fields?.heads[itemId];
      const row = inputsNode.layout.rows.find((candidate) =>
        candidate.kind === "widget"
          ? head !== undefined && candidate.valueKey === head
          : candidate.kind === "section"
            ? candidate.sectionId === `group:${itemId}`
            : candidate.kind === "ports" &&
              (candidate.output?.portId === itemId ||
                candidate.input?.portId === itemId),
      );
      return row === undefined
        ? undefined
        : {
            x: inputsNode.x + inputsNode.layout.width,
            y: inputsNode.y + row.y + input.tokens.rowHeight / 2,
          };
    };
    for (const item of boundaryItems(def.boundary, "inputs")) {
      const from =
        item.wireHidden === true
          ? pinlessRowAnchor(item.id)
          : boundaryPin(inputsNode, item.id);
      if (!from) continue;
      const pinType = inputsNode.layout.pins.find(
        (p) => p.portId === item.id,
      )?.type;
      // One noodle per binding: fan-out targets render exactly like the
      // primary (the boundary pin fans out to every bound inner input).
      const bindings = [item.binds, ...(item.alsoBinds ?? [])];
      bindings.forEach((b, i) => {
        const boundaryFields: Record<string, string> | undefined =
          b.kind === "construct" ? {} : undefined;
        if (
          boundaryFields !== undefined &&
          b.kind === "construct" &&
          item.binds.kind === "construct"
        ) {
          const primary = item.binds;
          const resolve = (node: NodeData) =>
            resolveNode(def.id, node, sourcePath);
          for (const row of byId.get(b.node)?.layout.rows ?? []) {
            if (row.kind !== "widget") continue;
            if (baseConnectivityOf(b.node).isInputConnected(row.address.port))
              continue;
            const outer = outerConstructAddress(
              def,
              b,
              item.id,
              row.valueKey,
              resolve,
            );
            const port =
              outer === undefined
                ? b === primary
                  ? row.valueKey
                  : undefined
                : innerConstructAddress(def, primary, item.id, outer, resolve);
            if (
              port === undefined ||
              !(port === primary.port || port.startsWith(`${primary.port}.`))
            )
              continue;
            boundaryFields[`${b.node}\u0000${row.inputId}`] =
              `${item.id}${port.slice(primary.port.length)}`;
          }
        }
        const projected = projectedAnchors("in", item, b);
        const fallback = innerAnchor(b, "in");
        // A local driver replaces the boundary value in this occurrence.
        // Its declaration binding is not a second delivery to draw.
        const locallyDriven =
          effective?.links.some((link) => {
            if (link.to.graphId !== def.id || fallback === undefined)
              return false;
            const to = link.to.endpoint;
            return fallback.end.kind === "reroute"
              ? isRerouteRef(to) && to.reroute === fallback.end.reroute
              : fallback.end.kind === "port" &&
                  isPortEndpoint(to) &&
                  to.node === fallback.end.node &&
                  to.port === fallback.end.port;
          }) === true;
        const suppressed =
          input.occurrence !== undefined &&
          input.document.occurrenceTopologies?.[
            occurrenceKey(input.occurrence.owner)
          ]?.suppressedDeliveries?.some((delivery) => {
            const leg =
              delivery.kind === "projectedLeg"
                ? delivery.route.at(-1)
                : undefined;
            return (
              leg?.graph === def.id &&
              leg.boundaryId === item.id &&
              boundaryBindingKey(leg.binding) === boundaryBindingKey(b)
            );
          }) === true;
        const targets =
          projected.length > 0
            ? projected
            : fallback === undefined || locallyDriven || suppressed
              ? []
              : [{ anchor: fallback, identities: [] }];
        targets.forEach(({ anchor: to, identities }, aliasIndex) => {
          const type =
            identities
              .map((identity) => parentInputTypes.get(identity))
              .find((value) => value !== undefined) ?? pinType;
          const typeName =
            type === undefined ? undefined : canonicalTypeIdOf(type);
          const listCountFact =
            to.end.kind === "port"
              ? solvedTypes.listCountFactOf(
                  asNodeId(to.end.node),
                  "input",
                  to.end.port,
                )
              : to.end.kind === "reroute"
                ? tracedListCountFact({
                    reroute: to.end
                      .reroute as import("@dinkster/core").RerouteId,
                  })
                : undefined;
          const port =
            b.kind === "construct" && to.end.kind === "port"
              ? outerConstructAddress(def, b, item.id, to.end.port, (node) =>
                  resolveNode(def.id, node, sourcePath),
                )
              : undefined;
          const row =
            port === undefined
              ? undefined
              : inputsNode.layout.rows.find((row) =>
                  row.kind === "ports"
                    ? row.input?.portId === port || row.output?.portId === port
                    : row.kind === "widget" && row.valueKey === port,
                );
          links.push({
            id: `${i === 0 ? `boundary:inputs:${item.id}` : `boundary:inputs:${item.id}:${i}`}${aliasIndex === 0 ? "" : `:alias:${aliasIndex}`}`,
            from: {
              kind: "boundary",
              side: "inputs",
              item: item.id,
              ...(port === undefined ? {} : { port }),
            },
            to: to.end,
            x1: from.x,
            y1:
              row === undefined
                ? from.y
                : inputsNode.y + row.y + row.height / 2,
            x2: to.x,
            y2: to.y,
            ...(type === undefined ? {} : { fromType: type }),
            ...(typeName !== undefined ? { typeName } : {}),
            ...(listCountFact === undefined ? {} : { listCountFact }),
            ...(listCountFact?.kind === "known"
              ? { listCount: listCountFact.count }
              : {}),
            boundary: true,
            boundaryBinding: b,
            ...(to.kept === true ||
            (to.end.kind === "port" &&
              solvedTypes.inputIsInactive(asNodeId(to.end.node), to.end.port))
              ? { dimmed: true as const, drivesValue: false as const }
              : {}),
            ...(boundaryFields === undefined ? {} : { boundaryFields }),
            ...(item.wireHidden === true ? { hidden: true as const } : {}),
            ...(item.wireHidden === true && !Object.hasOwn(wiredFields, item.id)
              ? { drivesValue: false as const }
              : {}),
            ...(identities.length === 1
              ? { effectiveIdentity: identities[0] }
              : {}),
            ...(identities.length > 0
              ? { effectiveIdentities: identities }
              : {}),
          });
        });
      });
    }
    // Retained fields show their occurrence value without making an active
    // delivery. Inputs drawn without their wire also carry the mark.
    for (const item of boundaryItems(def.boundary, "inputs")) {
      const label = markLabels.get(item.id);
      if (
        label === undefined &&
        item.binds.kind !== "construct" &&
        item.promoted !== true
      )
        continue;
      for (const b of [item.binds, ...(item.alsoBinds ?? [])]) {
        if (b.kind !== "port" && b.kind !== "construct") continue;
        const index = nodes.findIndex((candidate) => candidate.id === b.node);
        const target = nodes[index];
        if (target === undefined) continue;
        const rows = target.layout.rows.map((row): LayoutRow => {
          if (
            b.kind === "construct" &&
            "reorder" in row &&
            row.reorder !== undefined &&
            (row.reorder.construct === b.port ||
              row.reorder.construct.startsWith(`${b.port}.`)) &&
            !def.nodes[b.node]?.dynamic?.[
              row.reorder.construct
            ]?.members?.includes(row.reorder.member)
          )
            row = { ...row, reorder: { ...row.reorder, alone: true } };
          if (
            row.kind === "section" &&
            b.kind === "construct" &&
            row.sectionId === `group:${b.port}`
          )
            return {
              ...row,
              ...(label !== undefined
                ? { subgraphMark: { item: item.id, label } }
                : {}),
            };
          if (
            row.kind !== "widget" ||
            !(
              row.address.port === b.port ||
              (b.kind === "construct" &&
                row.address.port.startsWith(`${b.port}.`))
            )
          )
            return row;
          return {
            ...row,
            ...((b.kind === "port" && item.promoted === true) ||
            (b.kind === "construct" &&
              row.selector === undefined &&
              row.familyOwner === undefined)
              ? { readOnly: true as const, boundaryOwned: true as const }
              : {}),
            ...(b.kind === "port" &&
            row.kept !== undefined &&
            row.derivedValue === undefined &&
            Object.hasOwn(fieldValues, item.id)
              ? { derivedValue: fieldValues[item.id]! }
              : {}),
            ...(label !== undefined &&
            (b.kind === "port" || row.inputId === b.port)
              ? { subgraphMark: { item: item.id, label } }
              : {}),
          };
        });
        nodes[index] = { ...target, layout: { ...target.layout, rows } };
      }
    }
    for (const item of boundaryItems(def.boundary, "outputs")) {
      const to = boundaryPin(outputsNode, item.id);
      if (!to) continue;
      const pinType = outputsNode.layout.pins.find(
        (p) => p.portId === item.id,
      )?.type;
      const type =
        item.binds.kind === "port" || item.binds.kind === "widgetTap"
          ? (tracedType(item.binds) ?? pinType)
          : pinType;
      const typeName = type === undefined ? undefined : canonicalTypeIdOf(type);
      const listCountFact =
        item.binds.kind === "port"
          ? tracedListCountFact({
              node: item.binds.node,
              port: item.binds.port,
            })
          : item.binds.kind === "widgetTap"
            ? tracedListCountFact({
                node: item.binds.node,
                tap: item.binds.tap,
              })
            : undefined;
      const maybeAbsent =
        item.binds.kind === "port" &&
        tracedMaybeAbsent({ node: item.binds.node, port: item.binds.port });
      const sourceMuted =
        item.binds.kind === "port" &&
        tracedSourceMuted({ node: item.binds.node, port: item.binds.port });
      const projected = projectedAnchors("out", item, item.binds);
      const fallback = innerAnchor(item.binds, "out");
      const suppressed =
        input.occurrence !== undefined &&
        input.document.occurrenceTopologies?.[
          occurrenceKey(input.occurrence.owner)
        ]?.suppressedDeliveries?.some((delivery) => {
          const leg =
            delivery.kind === "projectedLeg"
              ? delivery.route.at(-1)
              : undefined;
          return (
            leg?.graph === def.id &&
            leg.boundaryId === item.id &&
            boundaryBindingKey(leg.binding) === boundaryBindingKey(item.binds)
          );
        }) === true;
      const sources =
        projected.length > 0
          ? projected
          : fallback === undefined || suppressed
            ? []
            : [{ anchor: fallback, identities: [] }];
      sources.forEach(({ anchor: from, identities }, aliasIndex) => {
        links.push({
          id: `boundary:outputs:${item.id}${aliasIndex === 0 ? "" : `:${aliasIndex}`}`,
          from: from.end,
          to: { kind: "boundary", side: "outputs", item: item.id },
          x1: from.x,
          y1: from.y,
          x2: to.x,
          y2: to.y,
          ...(type === undefined ? {} : { fromType: type }),
          ...(typeName !== undefined ? { typeName } : {}),
          ...(listCountFact === undefined ? {} : { listCountFact }),
          ...(listCountFact?.kind === "known"
            ? { listCount: listCountFact.count }
            : {}),
          ...(maybeAbsent ? { maybeAbsent: true as const } : {}),
          ...(sourceMuted ? { sourceMuted: true as const } : {}),
          boundary: true,
          boundaryBinding: item.binds,
          ...(from.kept === true ? { dimmed: true as const } : {}),
          ...(identities.length === 1
            ? { effectiveIdentity: identities[0] }
            : {}),
          ...(identities.length > 0 ? { effectiveIdentities: identities } : {}),
        });
      });
    }
  }

  const result: Scene = {
    graphId: input.graphId,
    nodes,
    links,
    reroutes,
    netStubs,
    groups,
    boundaryNodes,
    ...(typeAcceptance === undefined ? {} : { typeAcceptance }),
    ...(graphView?.groupMembership === undefined
      ? {}
      : { groupMembership: graphView.groupMembership }),
    diagnostics:
      nextBlockOut !== undefined
        ? (nextBlockOut.sceneDiagnostics as Diagnostic[])
        : [
            ...solverDiagnostics,
            ...(effective?.diagnostics ?? []),
            ...fieldDiagnostics.values(),
          ],
    ...(input.occurrence !== undefined
      ? {
          occurrence: {
            owner: input.occurrence.owner,
            bodyGraph: def.id,
            ...(ownerGraph === undefined ? {} : { parentGraph: ownerGraph.id }),
            ...(ownerNode?.region === undefined
              ? {}
              : { region: ownerNode.region }),
            suppressedInputs: (
              input.document.occurrenceTopologies?.[
                occurrenceKey(input.occurrence.owner)
              ]?.suppressedDeliveries ?? []
            ).flatMap((entry) => {
              const leg =
                entry.kind === "projectedLeg" ? entry.route.at(-1) : undefined;
              return entry.kind === "projectedLeg" &&
                leg?.graph === def.id &&
                boundaryItems(def.boundary, "inputs").some(
                  (item) => item.id === leg.boundaryId,
                )
                ? [
                    {
                      kind: "parentLeg" as const,
                      delivery: entry.delivery,
                      route: entry.route,
                    },
                  ]
                : [];
            }),
          },
        }
      : {}),
  };
  if (keptNodes !== undefined)
    keeping!.out({
      graphId: input.graphId,
      def,
      document: input.document,
      live,
      solve: solveKeep,
      nodes: keptNodes,
      links: keptLinks!,
      viewReroutes: graphView?.reroutes,
      keepToken: input.keepToken!,
      provided,
      typeAcceptance,
      tokens: input.tokens,
      seedControllerEnabled: input.seedControllerEnabled,
      schemasPending: input.schemasPending,
      listCounts,
      block: nextBlockOut,
    });
  if (
    input.layoutGeneration !== undefined &&
    input.occurrence === undefined &&
    input.occurrenceView === undefined &&
    view !== undefined &&
    input.fileFacts === undefined &&
    input.listCountEstimateOf === undefined &&
    input.listCountChoices === undefined &&
    input.listCountFallback === undefined
  ) {
    positionedSceneCache.set(def, {
      graph: def,
      graphSnapshot: snapshotGraph(def),
      graphs: input.document.graphs,
      documentExt: input.document.ext,
      view: {
        ...view,
        nodes: Object.fromEntries(
          Object.entries(view.nodes).map(([id, node]) => [id, { ...node }]),
        ),
      },
      seedControllerEnabled: input.seedControllerEnabled,
      buttonNoticeHeights: input.buttonNoticeHeights,
      tokens: input.tokens,
      measure: input.measure,
      widgetMeasure: input.widgetMeasure,
      generation: input.layoutGeneration,
      editorControls: input.editorControls,
      fieldStatus: input.fieldStatus,
      scene: result,
    });
  }
  // Entered boundary panels belong to this graph; projected child frames never alter them.
  if (!projectFrames) return result;
  if (nextBlockOut !== undefined && nextBlockOut.repeatNodeIds.size === 0) {
    let anyOpen = false;
    for (const id of nextBlockOut.subgraphNodeIds) {
      const nv = viewNodes[id];
      if (nv?.frame?.open === true && nv.collapsed !== true) {
        anyOpen = true;
        break;
      }
    }
    if (!anyOpen) return result;
  }
  return projectSubgraphFrames(
    input,
    result,
    resolvePrimitive,
    projectionSolver,
  );
}

/** Grow edited frames around moving children without translating their other contents. */
export function frameBoundsForMoves(
  scene: Scene,
  moves: ReadonlyMap<string, { readonly dx: number; readonly dy: number }>,
  paddings: ReadonlyMap<
    string,
    {
      readonly x: number;
      readonly y: number;
      readonly bottom?: number;
      readonly left?: number;
      readonly right?: number;
    }
  > = new Map(),
): ReadonlyMap<
  string,
  {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }
> {
  const bounds = new Map<
    string,
    { x: number; y: number; width: number; height: number }
  >();
  const items = [
    ...scene.nodes.map((node) => ({
      ...node,
      width: node.layout.width,
      height: node.layout.height,
    })),
    ...scene.groups,
    ...scene.reroutes.map((dot) => ({
      ...dot,
      width: REROUTE_RADIUS * 2,
      height: REROUTE_RADIUS * 2,
    })),
  ];
  const frames = scene.nodes
    .filter((node) => node.frame !== undefined)
    .sort((a, b) => b.frame!.depth - a.frame!.depth);
  for (const frame of frames) {
    if (moves.has(frame.id)) continue;
    const children = items.filter((item) => item.source?.frameId === frame.id);
    if (
      !paddings.has(frame.id) &&
      !children.some((node) => moves.has(node.id) || bounds.has(node.id))
    )
      continue;
    const changedPadding = paddings.get(frame.id);
    const padding = changedPadding ?? frame.frame!.padding!;
    const leftPadding = changedPadding?.left ?? padding.x;
    const rightPadding = changedPadding?.right ?? padding.x;
    const dy = Math.max(0, padding.y - frame.frame!.padding!.y);
    const bottomPadding = padding.bottom ?? padding.y;
    const bottomGrowth = Math.max(
      0,
      bottomPadding - (frame.frame!.padding!.bottom ?? frame.frame!.padding!.y),
    );
    const geometry = children.map((node) => {
      const grown = bounds.get(node.id);
      const move = moves.get(node.id);
      return (
        grown ?? {
          x: node.x + (move?.dx ?? 0),
          y: node.y + (move?.dy ?? 0),
          width: node.width,
          height: node.height,
        }
      );
    });
    const fits =
      frame.frame!.offsetX - padding.x >= frame.x &&
      geometry.every(
        (item) =>
          item.x - padding.x >= frame.x &&
          item.x + item.width + padding.x <= frame.x + frame.layout.width,
      );
    const dx =
      fits ||
      changedPadding?.left !== undefined ||
      changedPadding?.right !== undefined
        ? 0
        : Math.max(0, padding.x - frame.frame!.padding!.x);
    const x = Math.min(
      frame.x - dx,
      ...(changedPadding?.left === undefined
        ? []
        : [frame.frame!.offsetX - leftPadding]),
      ...geometry.map((item) => item.x - leftPadding),
    );
    const y = Math.min(
      frame.y - dy,
      ...geometry.map(
        (item) =>
          item.y -
          padding.y -
          frame.layout.headerHeight -
          frame.frame!.stripHeight,
      ),
    );
    const right = Math.max(
      frame.x + frame.layout.width + dx,
      ...geometry.map((item) => item.x + item.width + rightPadding),
    );
    const bottom = Math.max(
      frame.y + frame.layout.height + bottomGrowth,
      ...geometry.map((item) => item.y + item.height + bottomPadding),
    );
    bounds.set(frame.id, { x, y, width: right - x, height: bottom - y });
  }
  return bounds;
}

/** Project body geometry, never copy its nodes into the parent definition. */
function projectSubgraphFrames(
  input: BuildSceneInput,
  scene: Scene,
  resolvePrimitive: ReturnType<typeof documentPrimitiveResolver>,
  projectionSolver: ReturnType<typeof occurrenceTypeSolver>,
): Scene {
  if (scene.nodes.some((node) => node.node.region?.kind === "repeat"))
    scene = {
      ...scene,
      nodes: scene.nodes.map((node) => {
        const region = node.node.region;
        if (region?.kind !== "repeat") return node;
        return {
          ...node,
          layout: {
            ...node.layout,
            rows: node.layout.rows.map((row) =>
              row.kind === "widget" && row.inputId === "$lists"
                ? {
                    ...row,
                    repeatBinding: true as const,
                    derivedValue: region.binding ?? "zip",
                  }
                : row,
            ),
            pins: node.layout.pins.map((pin) => {
              if (pin.widgetTap) return pin;
              const role = region.outputRoles?.[pin.portId]?.kind ?? "gather";
              const entering = scene.links.find(
                (link) =>
                  link.drivesValue !== false &&
                  link.to.kind === "port" &&
                  link.to.node === node.id &&
                  link.to.port === pin.portId,
              )?.fromType;
              const type =
                pin.direction === "in"
                  ? (entering ?? pin.type)
                  : (role === "gather" || role === "compact") &&
                      pin.type.kind === "list"
                    ? pin.type.element
                    : pin.type;
              return {
                ...pin,
                repeatChoice: repeatPinChoices(
                  region,
                  pin.direction,
                  pin.portId,
                  type,
                ),
              };
            }),
          },
        };
      }),
    };
  const open = scene.nodes.filter(
    (node) =>
      node.isSubgraph &&
      input.document.view.graphs[input.graphId]?.nodes[node.id]?.frame?.open ===
        true &&
      input.document.view.graphs[input.graphId]?.nodes[node.id]?.collapsed !==
        true,
  );
  if (open.length === 0) return scene;
  const path =
    input.occurrence === undefined
      ? []
      : [...input.occurrence.owner.instancePath, input.occurrence.owner.node];
  const nodes: SceneNode[] = [];
  const links: SceneLink[] = [...scene.links];
  const reroutes = [...scene.reroutes];
  const groups = [...scene.groups];
  const netStubs = [...scene.netStubs];
  const membership = membershipOf(scene);
  const groupMembership = {
    nodes: { ...membership.nodes },
    reroutes: { ...membership.reroutes },
    groups: { ...membership.groups },
    boundary: { ...membership.boundary },
  };
  const frames = new Map<string, SceneNode>();
  for (const node of scene.nodes) {
    if (!open.includes(node)) {
      nodes.push(node);
      continue;
    }
    const graphId = subgraphDefIdOf(node.node.type)!;
    const instancePath = [...path, node.id];
    const owner = { instancePath: path.map(asNodeId), node: asNodeId(node.id) };
    const body = buildSceneWithPrimitives(
      {
        ...input,
        graphId,
        layoutGeneration: undefined,
        occurrence: {
          owner,
          plannerAvailable: input.occurrence?.plannerAvailable ?? false,
        },
        occurrenceView: occurrenceDynamicView(
          input.document,
          input.resolve,
          instancePath,
          path.length === 0 ? input.graphId : input.document.root,
        ),
      },
      resolvePrimitive,
      projectionSolver,
    );
    const countPort =
      node.node.region?.kind === "repeat"
        ? node.node.region.countPort
        : undefined;
    const wallWidth =
      node.regionKind === "repeat" ? canvasPaintTokens.region.wallWidth : 0;
    const wallPadding = (direction?: "in" | "out"): number =>
      wallWidth +
      Math.max(
        input.tokens.padX * 2,
        ...node.layout.pins
          .filter(
            (pin) =>
              pin.portId !== countPort &&
              (direction === undefined ||
                (pin.widgetTap !== true && pin.direction === direction)),
          )
          .map(
            (pin) =>
              Math.min(
                input.tokens.nodeMinWidth,
                input.measure(pin.label ?? "", "label"),
              ) +
              input.tokens.padX * 2,
          ),
      );
    const leftPad = wallPadding("in");
    const rightPad = wallPadding("out");
    const edgePad = wallPadding();
    const geometry = [
      ...body.nodes.map((child) => {
        // Start at the caption floor; painted Preview content grows the frame.
        const layout =
          child.frame === undefined &&
          child.previewSection !== false &&
          child.previewInBody !== true &&
          child.layout.minimized !== true &&
          (child.previewCapable === true || previewFoldedOf(child))
            ? withCompactPreviewRegion(child.layout, input.tokens)
            : child.layout;
        return {
          x: child.x,
          y: child.y,
          width: layout.width,
          height: layout.height,
        };
      }),
      ...body.groups,
      ...body.reroutes.map((r) => ({
        ...r,
        width: REROUTE_RADIUS * 2,
        height: REROUTE_RADIUS * 2,
      })),
    ];
    // A kept unconnected wall pin stays at its saved body height.
    const keptHeights = input.document.view.graphs[graphId]?.boundaryPinHeights;
    const keptPins = (["inputs", "outputs"] as const).flatMap((side) =>
      boundaryItems(input.document.graphs[graphId]!.boundary, side).flatMap(
        (item) => {
          const y = keptHeights?.[side]?.[item.id];
          return item.binds.kind === "unbound" && y !== undefined
            ? [{ side, id: item.id, y }]
            : [];
        },
      ),
    );
    // The frame wraps the body where it sits; an imported body keeps its authored
    // coordinates, which can be thousands of units from zero.
    const heights = [
      ...geometry.flatMap((item) => [item.y, item.y + item.height]),
      ...keptPins.map((pin) => pin.y),
    ];
    const left =
      geometry.length === 0 ? 0 : Math.min(...geometry.map((item) => item.x));
    const top = heights.length === 0 ? 0 : Math.min(...heights);
    const right =
      geometry.length === 0
        ? 0
        : Math.max(...geometry.map((item) => item.x + item.width));
    const bottom = heights.length === 0 ? 0 : Math.max(...heights);
    const verticalPad = input.tokens.padX * 2;
    const stripRow = node.layout.rows.find(
      (row) =>
        row.kind === "widget" &&
        (row.inputId === countPort || row.repeatBinding === true),
    );
    const stripHeight =
      stripRow?.kind === "widget"
        ? stripRow.height +
          stripRow.inset -
          input.tokens.rowGeometry.fieldInsetY
        : 0;
    const repeatInset =
      node.regionKind === "repeat" ? canvasPaintTokens.region.inset : 0;
    const headerExtra = repeatInset * 2;
    const headerHeight = node.layout.headerHeight + headerExtra;
    const view =
      input.document.view.graphs[input.graphId]?.nodes[node.id]?.frame;
    const header = node.regionKind === "repeat" ? undefined : view?.header;
    const stripWidth =
      header?.stripWidth ??
      (stripRow?.kind !== "widget"
        ? 0
        : stripRow.repeatBinding === true
          ? input.measure(stripRow.label, "label") +
            canvasPaintTokens.widget.labelWidthPadding +
            Math.max(
              ...normalizedComboOptions(stripRow.spec).map((choice) =>
                input.measure(choice.label, "value"),
              ),
            ) +
            canvasPaintTokens.widget.textPadding * 2 +
            input.tokens.rowGeometry.stepperZone
          : node.layout.minWidth - stripRow.inset * 2);
    const origin = {
      x: Math.max(
        view?.origin?.x ?? -Infinity,
        (view?.header === undefined ? edgePad : leftPad) - left,
      ),
      y: Math.max(
        view?.origin?.y ?? -Infinity,
        node.layout.headerHeight + verticalPad - top,
      ),
    };
    const offsetX = node.x + origin.x;
    const offsetY = node.y + origin.y;
    const minWidth = Math.max(
      node.layout.minWidth,
      stripWidth + (stripRow?.kind === "widget" ? stripRow.inset * 2 : 0),
      origin.x + right + (view?.header === undefined ? edgePad : rightPad),
    );
    const carriedPairs =
      node.regionKind === "repeat"
        ? Object.values(node.node.region?.outputRoles ?? {}).filter(
            (role) => role.kind === "state",
          ).length
        : 0;
    const returnRoom =
      carriedPairs === 0
        ? 0
        : canvasPaintTokens.region.returnLine.inset +
          carriedPairs * canvasPaintTokens.region.returnLine.trackGap;
    const minHeight = origin.y + bottom + verticalPad + returnRoom;
    const width = Math.max(minWidth, view?.width ?? 0);
    const height = Math.max(minHeight, view?.height ?? 0);
    const scopedId = (kind: string, id: string): string =>
      scopedSceneId(node.id, kind, id);
    const scopedEnd = (end: SceneLinkEnd): SceneLinkEnd =>
      end.kind === "boundary"
        ? { kind: "port", node: node.id, port: end.port ?? end.item }
        : end.kind === "reroute"
          ? { ...end, reroute: scopedId("reroute", end.reroute) }
          : { ...end, node: scopedId("node", end.node) };
    const pinY = new Map<string, number>();
    for (const link of body.links) {
      if (link.hidden) continue;
      if (link.from.kind === "boundary") {
        const key = `in:${link.from.port ?? link.from.item}`;
        pinY.set(
          key,
          Math.min(pinY.get(key) ?? Infinity, link.y2 + offsetY - node.y),
        );
      }
      if (link.to.kind === "boundary")
        pinY.set(`out:${link.to.item}`, link.y1 + offsetY - node.y);
    }
    for (const identity of body.occurrence?.suppressedInputs ?? []) {
      const leg = identity.route.at(-1);
      if (leg === undefined || leg.binding.kind !== "port") continue;
      const target = body.nodes.find((child) => child.id === leg.binding.node);
      const pin = target?.layout.pins.find(
        (pin) => pin.direction === "in" && pin.portId === leg.binding.port,
      );
      const reroute =
        leg.binding.viaReroute === undefined
          ? undefined
          : body.reroutes.find((dot) => dot.id === leg.binding.viaReroute);
      const y =
        reroute?.y ??
        (target !== undefined && pin !== undefined
          ? target.y + pin.y
          : undefined);
      if (y === undefined) continue;
      const key = `in:${leg.boundaryId}`;
      pinY.set(key, Math.min(pinY.get(key) ?? Infinity, y + offsetY - node.y));
    }
    const child = input.document.graphs[graphId]!;
    for (const item of boundaryItems(child.boundary, "inputs")) {
      const binding = item.binds;
      if (binding.kind !== "construct") continue;
      const target = body.nodes.find(
        (candidate) => candidate.id === binding.node,
      );
      if (target === undefined) continue;
      for (const pin of node.layout.pins) {
        if (
          pin.direction !== "in" ||
          !pin.familyMember ||
          pinY.has(`in:${pin.portId}`)
        )
          continue;
        const port = innerConstructAddress(
          child,
          binding,
          item.id,
          pin.portId,
          (inner) => input.resolve(inner.type),
        );
        const inner =
          port === undefined
            ? undefined
            : target.layout.pins.find(
                (candidate) =>
                  candidate.direction === "in" && candidate.portId === port,
              );
        if (inner !== undefined)
          pinY.set(`in:${pin.portId}`, target.y + inner.y + offsetY - node.y);
      }
    }
    // A disconnected span does not move the existing declared wall pin.
    for (const item of boundaryItems(
      input.document.graphs[graphId]!.boundary,
      "outputs",
    )) {
      const key = `out:${item.id}`;
      if (pinY.has(key)) continue;
      const binding = item.binds;
      const source =
        binding.kind === "unbound"
          ? undefined
          : body.nodes.find((child) => child.id === binding.node);
      const pin = source?.layout.pins.find((candidate) =>
        binding.kind === "widgetTap"
          ? candidate.widgetTap === true &&
            candidate.address.port === binding.tap
          : binding.kind !== "unbound" &&
            candidate.direction === "out" &&
            candidate.widgetTap !== true &&
            candidate.portId === binding.port,
      );
      const row =
        binding.kind === "construct"
          ? source?.layout.rows.find((row) =>
              row.kind === "section"
                ? row.sectionId === `group:${binding.port}`
                : row.kind === "widget" && row.inputId === binding.port,
            )
          : undefined;
      const reroute =
        binding.viaReroute === undefined
          ? undefined
          : body.reroutes.find((dot) => dot.id === binding.viaReroute);
      const y =
        reroute?.y ??
        (source === undefined
          ? undefined
          : pin !== undefined
            ? source.y + pin.y
            : row === undefined
              ? undefined
              : source.y + row.y + row.height / 2);
      if (y !== undefined) pinY.set(key, y + offsetY - node.y);
    }
    for (const pin of keptPins)
      pinY.set(
        `${pin.side === "inputs" ? "in" : "out"}:${pin.id}`,
        pin.y + offsetY - node.y,
      );
    const carriedInputs = new Set(
      node.node.region?.kind === "repeat"
        ? (node.node.region.statePorts ?? [])
        : [],
    );
    const wireless = new Set(
      boundaryItems(input.document.graphs[graphId]!.boundary, "inputs")
        .filter(
          (item) =>
            item.wireHidden === true &&
            !carriedInputs.has(item.id) &&
            !scene.links.some(
              (link) =>
                link.drivesValue !== false &&
                link.to.kind === "port" &&
                link.to.node === node.id &&
                link.to.port === item.id,
            ),
        )
        .map((item) => item.id as string),
    );
    const region = node.node.region;
    const bodyOutputs = body.boundaryNodes.find(
      (panel) => panel.side === "outputs",
    )?.layout.pins;
    const wallSockets = (
      pin: PinLayout,
    ): Pick<PinLayout, "innerX" | "innerType" | "wallType"> => {
      const innerType =
        body.boundaryNodes
          .find(
            (panel) =>
              panel.side === (pin.direction === "in" ? "inputs" : "outputs"),
          )
          ?.layout.pins.find((inner) => inner.portId === pin.portId)?.type ??
        pin.type;
      // The wire through the wall shows the type either side knows, as the
      // entered subgraph's wires do.
      const crossing =
        pin.direction === "in"
          ? scene.links.find(
              (link) =>
                link.drivesValue !== false &&
                link.to.kind === "port" &&
                link.to.node === node.id &&
                link.to.port === pin.portId,
            )?.fromType
          : body.links.find(
              (link) =>
                link.to.kind === "boundary" && link.to.item === pin.portId,
            )?.fromType;
      const round =
        crossing?.kind === "list" &&
        pin.direction === "in" &&
        region?.kind === "repeat" &&
        region.elementPorts?.includes(pin.portId) === true
          ? crossing.element
          : crossing;
      return {
        innerX: pin.direction === "in" ? wallWidth : width - wallWidth,
        innerType,
        wallType:
          [round, innerType, pin.type].find(
            (type) =>
              type !== undefined && canonicalTypeIdOf(type) !== undefined,
          ) ?? innerType,
      };
    };
    const frame: SceneNode = {
      ...node,
      y: node.y - stripHeight - headerExtra,
      frame: {
        graphId,
        instancePath,
        depth: 0,
        offsetX,
        offsetY,
        stripHeight,
        headerExtra,
        header: header ?? { x: 0, width, stripWidth },
        wallPadding: { left: leftPad, right: rightPad },
        ...(body.occurrence === undefined
          ? {}
          : { occurrence: body.occurrence }),
        padding: {
          x: edgePad,
          y: verticalPad,
          bottom: verticalPad + returnRoom,
        },
      },
      layout: {
        ...node.layout,
        headerHeight,
        width,
        height: height + stripHeight + headerExtra,
        minWidth,
        minHeight: minHeight + stripHeight + headerExtra,
        rows: [],
        boxes: [],
        lines: [],
        pins: node.layout.pins
          .filter(
            (pin) =>
              pin.widgetTap !== true &&
              !(pin.direction === "in" && wireless.has(pin.portId)),
          )
          .map((pin) => ({
            ...pin,
            ...(region === undefined &&
            pin.direction === "out" &&
            pin.kept === undefined
              ? {
                  type:
                    bodyOutputs?.find((output) => output.portId === pin.portId)
                      ?.type ?? pin.type,
                }
              : {}),
            ...(wallWidth === 0
              ? {}
              : {
                  x: pin.direction === "in" ? 0 : width,
                  ...(pin.direction === "in" && pin.portId === countPort
                    ? {}
                    : wallSockets(pin)),
                }),
            y:
              pin.direction === "in" && pin.portId === countPort
                ? headerHeight + (stripRow?.height ?? 0) / 2
                : (pinY.get(`${pin.direction}:${pin.portId}`) ??
                    Math.max(node.layout.headerHeight + verticalPad, pin.y)) +
                  stripHeight +
                  headerExtra,
          })),
      },
    };
    frameSceneInputs.set(frame.frame!, () => input);
    // Closed-node previews and minimization do not occupy the opened body.
    const layout = { ...frame.layout };
    if (node.node.region?.kind === "repeat")
      layout.pins = [
        ...layout.pins,
        {
          portId: REGION_INDEX_SLOT,
          address: { port: REGION_INDEX_SLOT },
          label: "counter",
          direction: "out",
          repeatControl: "round",
          x: frame.frame!.header!.x + wallWidth,
          y: headerHeight + stripHeight + verticalPad,
          type: { kind: "concrete", name: "INT" },
        },
        {
          portId: REGION_UNTIL_SLOT,
          address: { port: REGION_UNTIL_SLOT },
          label: "until",
          direction: "in",
          repeatControl: "until",
          x: frame.frame!.header!.x + frame.frame!.header!.width - wallWidth,
          y: headerHeight + stripHeight + verticalPad,
          type: { kind: "concrete", name: "BOOLEAN" },
        },
      ];
    const occupied = { in: [] as number[], out: [] as number[] };
    for (const pin of layout.pins.filter(
      (pin) => pin.repeatControl !== undefined,
    )) {
      occupied[pin.repeatControl === "round" ? "in" : "out"].push(pin.y);
    }
    layout.pins = layout.pins.map((pin) => {
      if (pin.repeatControl !== undefined || pin.portId === countPort)
        return pin;
      const places = occupied[pin.direction];
      let y = pin.y;
      // Keep earlier pins in place; another pin at the same inner socket fans
      // down to the next name line on this wall.
      for (const other of [...places].sort((a, b) => a - b)) {
        if (Math.abs(y - other) < input.tokens.rowHeight)
          y = other + input.tokens.rowHeight;
      }
      places.push(y);
      return { ...pin, y };
    });
    layout.minHeight = Math.max(
      layout.minHeight,
      ...layout.pins.map((pin) => pin.y + verticalPad + returnRoom),
    );
    layout.height = Math.max(layout.height, layout.minHeight);
    layout.rows = layout.pins.flatMap((pin): LayoutRow[] => {
      if (pin.repeatChoice === undefined || pin.repeatChoice.choices.length < 2)
        return [];
      const width = wallWidth - canvasPaintTokens.region.markInset * 2;
      const key = `$repeat:${pin.direction}:${pin.portId}`;
      return [
        {
          kind: "widget",
          inputId: key,
          valueKey: key,
          address: pin.address,
          label: "",
          rows: 1,
          repeatPin: { side: pin.direction, port: pin.portId },
          y: pin.y - canvasPaintTokens.region.markHeight / 2,
          height: canvasPaintTokens.region.markHeight,
          width,
          inset:
            pin.direction === "in"
              ? canvasPaintTokens.region.markInset
              : frame.layout.width -
                wallWidth +
                canvasPaintTokens.region.markInset,
          type: { kind: "concrete", name: "COMBO" },
          viewId: "core.select",
          socketless: true,
          unsent: true,
          derivedValue: pin.repeatChoice.value,
          spec: {
            widgetType: "COMBO",
            default: pin.repeatChoice.choices[0]!.value,
            options: {
              options: pin.repeatChoice.choices.map((choice) => ({
                ...choice,
              })),
            },
          },
        },
      ];
    });
    if (stripRow?.kind === "widget")
      layout.rows = [
        {
          ...stripRow,
          y: headerHeight,
          inset: stripRow.inset + (header?.x ?? 0),
          width: stripWidth,
        },
        ...layout.rows,
      ];
    delete layout.preview;
    delete layout.textOutput;
    delete layout.minimized;
    frames.set(node.id, { ...frame, layout });
    nodes.push(
      { ...frame, layout },
      ...body.nodes.map(
        (child): SceneNode => ({
          ...child,
          id: scopedId("node", child.id),
          x: child.x + offsetX,
          y: child.y + offsetY,
          layout: {
            ...child.layout,
            rows: child.layout.rows.map((row) =>
              row.kind !== "widget" || row.familyOwner !== undefined
                ? row
                : {
                    ...row,
                    familyOwner: {
                      graphId: child.source?.graphId ?? graphId,
                      nodeId: child.source?.nodeId ?? child.id,
                      construct: row.selector?.construct ?? row.valueKey,
                      valueKey: row.selector?.construct ?? row.valueKey,
                    },
                  },
            ),
          },
          source:
            child.source === undefined
              ? {
                  graphId,
                  nodeId: child.id,
                  instancePath,
                  frameId: node.id,
                  offsetX,
                  offsetY,
                }
              : {
                  ...child.source,
                  frameId: scopedId("node", child.source.frameId),
                  offsetX: child.source.offsetX + offsetX,
                  offsetY: child.source.offsetY + offsetY,
                },
          ...(child.frame === undefined
            ? {}
            : {
                frame: {
                  ...child.frame,
                  depth: child.frame.depth + 1,
                  offsetX: child.frame.offsetX + offsetX,
                  offsetY: child.frame.offsetY + offsetY,
                },
              }),
        }),
      ),
    );
    for (const link of body.links) {
      const { from, to } = link;
      const fromPin =
        from.kind === "boundary"
          ? layout.pins.find(
              (pin) =>
                pin.portId === (from.port ?? from.item) &&
                (pin.direction === "in" || pin.repeatControl === "round"),
            )
          : undefined;
      const toPin =
        to.kind === "boundary"
          ? layout.pins.find(
              (pin) =>
                pin.portId === to.item &&
                (pin.direction === "out" || pin.repeatControl === "until"),
            )
          : undefined;
      links.push({
        ...link,
        id: scopedId("link", link.id),
        from: scopedEnd(link.from),
        to: scopedEnd(link.to),
        // Keep ownership metadata, but never paint an entered-panel anchor where no frame socket exists.
        ...((from.kind === "boundary" && fromPin === undefined) ||
        (to.kind === "boundary" && toPin === undefined)
          ? { hidden: true as const }
          : {}),
        source: {
          graphId: link.source?.graphId ?? graphId,
          id: link.source?.id ?? link.id,
          frameId:
            link.source === undefined
              ? node.id
              : scopedId("node", link.source.frameId),
          offsetX: (link.source?.offsetX ?? 0) + offsetX,
          offsetY: (link.source?.offsetY ?? 0) + offsetY,
        },
        x1: fromPin
          ? frame.x + (fromPin.innerX ?? fromPin.x ?? 0)
          : link.x1 + offsetX,
        y1: fromPin ? frame.y + fromPin.y : link.y1 + offsetY,
        x2: toPin
          ? frame.x + (toPin.innerX ?? toPin.x ?? width)
          : link.x2 + offsetX,
        y2: toPin ? frame.y + toPin.y : link.y2 + offsetY,
      });
    }
    for (const side of ["inputs", "outputs"] as const) {
      const direction = side === "inputs" ? "in" : "out";
      for (const item of boundaryItems(child.boundary, side)) {
        for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
          if (binding.kind !== "construct" || binding.viaReroute !== undefined)
            continue;
          const target = body.nodes.find(
            (candidate) => candidate.id === binding.node,
          );
          const guide = body.links.find(
            (link) =>
              link.boundary &&
              link.boundaryBinding !== undefined &&
              boundaryBindingKey(link.boundaryBinding) ===
                boundaryBindingKey(binding) &&
              (side === "inputs"
                ? link.from.kind === "boundary" && link.from.item === item.id
                : link.to.kind === "boundary" && link.to.item === item.id),
          );
          if (target === undefined || guide === undefined || guide.hidden)
            continue;
          for (const wall of layout.pins) {
            if (
              wall.ghost ||
              wall.direction !== direction ||
              wall.portId === item.id
            )
              continue;
            const port = innerConstructAddress(
              child,
              binding,
              item.id,
              wall.portId,
              (inner) => input.resolve(inner.type),
            );
            const pin =
              port === undefined
                ? undefined
                : target.layout.pins.find(
                    (candidate) =>
                      candidate.direction === direction &&
                      !candidate.widgetTap &&
                      candidate.portId === port,
                  );
            if (pin === undefined || pin.ghost) continue;
            const innerEnd: SceneLinkEnd = {
              kind: "port",
              node: scopedId("node", target.id),
              port: pin.portId,
            };
            const wallEnd: SceneLinkEnd = {
              kind: "port",
              node: node.id,
              port: wall.portId,
            };
            if (
              links.some((link) =>
                direction === "in"
                  ? link.to.kind === "port" &&
                    link.to.node === innerEnd.node &&
                    link.to.port === pin.portId
                  : link.from.kind === "port" &&
                    link.from.node === innerEnd.node &&
                    link.from.port === pin.portId &&
                    link.to.kind === "port" &&
                    link.to.node === node.id &&
                    link.to.port === wall.portId,
              )
            )
              continue;
            const wallX =
              frame.x +
              (wall.innerX ?? wall.x ?? (direction === "in" ? 0 : width));
            const wallY = frame.y + wall.y;
            const innerX =
              target.x +
              offsetX +
              (pin.x ?? (direction === "in" ? 0 : target.layout.width));
            const innerY = target.y + offsetY + pin.y;
            const typeName = canonicalTypeIdOf(pin.type);
            links.push({
              id: scopedId("link", `${guide.id}:member:${wall.portId}`),
              source: {
                graphId,
                id: guide.id,
                frameId: node.id,
                offsetX,
                offsetY,
              },
              from: direction === "in" ? wallEnd : innerEnd,
              to: direction === "in" ? innerEnd : wallEnd,
              x1: direction === "in" ? wallX : innerX,
              y1: direction === "in" ? wallY : innerY,
              x2: direction === "in" ? innerX : wallX,
              y2: direction === "in" ? innerY : wallY,
              fromType: pin.type,
              toType: pin.type,
              ...(typeName === undefined ? {} : { typeName }),
              boundary: true,
              boundaryBinding: binding,
              boundaryItem: item.id,
              ...(pin.kept
                ? { dimmed: true as const, drivesValue: false as const }
                : {}),
            });
          }
        }
      }
    }
    reroutes.push(
      ...body.reroutes.map((r) => ({
        ...r,
        id: scopedId("reroute", r.id),
        x: r.x + offsetX,
        y: r.y + offsetY,
        source: {
          graphId: r.source?.graphId ?? graphId,
          id: r.source?.id ?? r.id,
          frameId:
            r.source === undefined
              ? node.id
              : scopedId("node", r.source.frameId),
          offsetX: (r.source?.offsetX ?? 0) + offsetX,
          offsetY: (r.source?.offsetY ?? 0) + offsetY,
        },
      })),
    );
    groups.push(
      ...body.groups.map((g) => ({
        ...g,
        id: scopedId("group", g.id),
        x: g.x + offsetX,
        y: g.y + offsetY,
        source: {
          graphId: g.source?.graphId ?? graphId,
          id: g.source?.id ?? g.id,
          frameId:
            g.source === undefined
              ? node.id
              : scopedId("node", g.source.frameId),
          offsetX: (g.source?.offsetX ?? 0) + offsetX,
          offsetY: (g.source?.offsetY ?? 0) + offsetY,
        },
      })),
    );
    const projectedMembership = remapGroupMembership(membershipOf(body), {
      nodes: new Map(
        body.nodes.map((item) => [item.id, scopedId("node", item.id)]),
      ),
      reroutes: new Map(
        body.reroutes.map((item) => [item.id, scopedId("reroute", item.id)]),
      ),
      groups: new Map(
        body.groups.map((item) => [item.id, scopedId("group", item.id)]),
      ),
      boundary: new Map(),
    });
    for (const kind of ["nodes", "reroutes", "groups"] as const)
      Object.assign(groupMembership[kind], projectedMembership[kind]);
    netStubs.push(
      ...body.netStubs.map((stub) => ({
        ...stub,
        id: scopedId("netView", stub.id),
        nodeId: scopedId("node", stub.nodeId),
        pinX: stub.pinX + offsetX,
        pinY: stub.pinY + offsetY,
        x: stub.x + offsetX,
        y: stub.y + offsetY,
      })),
    );
  }
  return {
    ...scene,
    nodes,
    reroutes,
    groups,
    groupMembership,
    netStubs,
    links: links.map((link) => {
      const { from: fromEnd, to: toEnd } = link;
      const from =
        fromEnd.kind === "port" ? frames.get(fromEnd.node) : undefined;
      const to = toEnd.kind === "port" ? frames.get(toEnd.node) : undefined;
      const outPin =
        fromEnd.kind === "port" &&
        from?.layout.pins.find(
          (pin) => pin.direction === "out" && pin.portId === fromEnd.port,
        );
      const inPin =
        toEnd.kind === "port" &&
        to?.layout.pins.find(
          (pin) => pin.direction === "in" && pin.portId === toEnd.port,
        );
      return {
        ...link,
        ...(outPin && from
          ? {
              x1: from.x + (outPin.x ?? from.layout.width),
              y1: from.y + outPin.y,
            }
          : {}),
        ...(inPin && to
          ? { x2: to.x + (inPin.x ?? 0), y2: to.y + inPin.y }
          : {}),
      };
    }),
  };
}

/** Keep body origins fixed when a crossing adds names to an edge. */
export function frameBoundaryGrowthCommands(
  scene: Scene,
  document: WorkflowDocument,
  changedFrames: ReadonlySet<string>,
  measured?: Scene,
): CommandInvocation[] {
  const rootFrame = scene.nodes.find(
    (node) => node.frame !== undefined && node.source === undefined,
  )?.frame;
  const input =
    rootFrame === undefined ? undefined : frameSceneInputs.get(rootFrame)?.();
  if (input === undefined || changedFrames.size === 0) return [];
  const next =
    measured ??
    buildScene({
      ...input,
      document,
      resolve: documentResolver(document, input.resolve),
      layoutGeneration: undefined,
    });
  const additions = new Set<string>();
  const paddings = new Map(
    next.nodes
      .filter((node) => changedFrames.has(node.id))
      .map((node) => {
        const before = scene.nodes.find((item) => item.id === node.id)!;
        const graphId = node.frame!.graphId;
        const added = (side: "inputs" | "outputs"): boolean =>
          boundaryItems(document.graphs[graphId]?.boundary, side).some(
            (item) =>
              !boundaryItems(
                input.document.graphs[graphId]?.boundary,
                side,
              ).some((old) => old.id === item.id),
          );
        const left = added("inputs");
        const right = added("outputs");
        if (left || right) additions.add(node.id);
        const symmetricGrowth =
          !left && !right && node.frame!.padding!.x > before.frame!.padding!.x;
        return [
          node.id,
          {
            ...node.frame!.padding!,
            ...(!symmetricGrowth
              ? {
                  left: node.frame!.wallPadding!.left,
                  right: node.frame!.wallPadding!.right,
                }
              : {}),
          },
        ] as const;
      }),
  );
  const bounds = frameBoundsForMoves(scene, new Map(), paddings);
  const commands: CommandInvocation[] = [];
  for (const [id, grown] of bounds) {
    const node = scene.nodes.find((node) => node.id === id)!;
    const frame = node.frame!;
    const topOffset = frame.stripHeight + (frame.headerExtra ?? 0);
    const header = frame.header!;
    const stored =
      input.document.view.graphs[node.source?.graphId ?? scene.graphId]?.nodes[
        node.source?.nodeId ?? node.id
      ]?.frame;
    commands.push({
      command: "view.setNodeSize",
      params: {
        graphId: node.source?.graphId ?? scene.graphId,
        nodeId: node.source?.nodeId ?? node.id,
        position: {
          x: grown.x - (node.source?.offsetX ?? 0),
          y: grown.y - (node.source?.offsetY ?? 0) + topOffset,
        },
        size: { width: grown.width, height: grown.height - topOffset },
        origin: {
          x: frame.offsetX - grown.x,
          y: frame.offsetY - grown.y - topOffset,
        },
        ...(additions.has(id) || stored?.header !== undefined
          ? {
              header: { ...header, x: header.x + node.x - grown.x },
            }
          : {}),
      },
    });
  }
  return commands;
}

/**
 * Connections the DOCUMENT proves a node has, used when its schema cannot be
 * resolved: every link/net/boundary endpoint touching the node yields a port
 * (or widget tap) so the unresolved node keeps its pins and every visible
 * noodle stays attached. Keyed/deduped by flattened port id, document order.
 */
type MissingConnections = {
  inputs: PortRef[];
  outputs: PortRef[];
  taps: string[];
};

function allMissingConnections(def: GraphDef): Map<string, MissingConnections> {
  const found = new Map<
    string,
    {
      readonly ins: Map<string, PortRef>;
      readonly outs: Map<string, PortRef>;
      readonly taps: Set<string>;
    }
  >();
  const of = (nodeId: string) => {
    let entry = found.get(nodeId);
    if (entry === undefined)
      found.set(
        nodeId,
        (entry = { ins: new Map(), outs: new Map(), taps: new Set() }),
      );
    return entry;
  };
  const mark = (side: "ins" | "outs", ref: PortRef): void => {
    const map = of(ref.node)[side];
    if (!map.has(ref.port)) map.set(ref.port, ref);
  };
  for (const link of Object.values(def.links)) {
    if (isPortEndpoint(link.from)) mark("outs", link.from);
    else if (isWidgetTapRef(link.from))
      of(link.from.node).taps.add(link.from.tap);
    if (isPortEndpoint(link.to)) mark("ins", link.to);
  }
  for (const net of Object.values(def.nets)) {
    mark("outs", net.source);
    for (const sink of net.sinks) mark("ins", sink);
  }
  if (def.boundary) {
    for (const item of boundaryItems(def.boundary, "inputs")) {
      for (const b of [item.binds, ...(item.alsoBinds ?? [])]) {
        if (b.kind === "port") mark("ins", { node: b.node, port: b.port });
      }
    }
    for (const item of boundaryItems(def.boundary, "outputs")) {
      const b = item.binds;
      if (b.kind === "port") mark("outs", { node: b.node, port: b.port });
      else if (b.kind === "widgetTap") of(b.node).taps.add(b.tap);
    }
  }
  return new Map(
    [...found].map(([nodeId, entry]) => [
      nodeId,
      {
        inputs: [...entry.ins.values()],
        outputs: [...entry.outs.values()],
        taps: [...entry.taps],
      },
    ]),
  );
}

// One pass over a graph's wires serves every node drawn without a declaration.
const missingConnectionsOf = oncePerGraph(
  allMissingConnections,
  (table) =>
    (nodeId: string): MissingConnections =>
      table.get(nodeId) ?? { inputs: [], outputs: [], taps: [] },
);

function missingConnections(def: GraphDef, nodeId: string): MissingConnections {
  return missingConnectionsOf(def)(nodeId);
}

/** Bounded read-only text for stored values whose schema is missing. */
function fallbackValueText(value: Json | undefined): string {
  const s = value === undefined ? "" : formatReadOnlyValue(value);
  const limit = canvasPaintTokens.scene.fallbackValueMaxCharacters;
  return s.length > limit ? `${s.slice(0, limit - 1)}...` : s;
}

/**
 * Best-effort layout for unknown node types: the schema is gone, but the
 * DOCUMENT still knows the node's title, size, stored values, and saved
 * inputs - so render all of that instead of an empty shell. Rows:
 * saved ports (labels = stored names or ids) then read-only fallback value
 * rows. The error itself is the renderer's red outline, not lost content.
 */
function missingLayout(
  node: NodeData,
  tokens: DesignTokens,
  measure: TextMeasurer,
  connections: {
    inputs: readonly PortRef[];
    outputs: readonly PortRef[];
    taps: readonly string[];
  },
  sizeOverride?: SizeOverride,
  minimized = false,
  pending = false,
  inputLabels: Readonly<Record<string, string>> = {},
): NodeLayout {
  const titleRenamed = node.title !== undefined && node.title !== node.type;
  // A node waiting for definitions shows its type id without the pack part,
  // as written. A missing node keeps the whole id: the pack part says what to
  // install.
  const lastDot = node.type.lastIndexOf(".");
  const shortType =
    pending && lastDot >= 0 && lastDot < node.type.length - 1
      ? node.type.slice(lastDot + 1)
      : node.type;
  const title = node.title ?? shortType;
  const unknownType = { kind: "wildcard" } as const;
  const rows: LayoutRow[] = [];
  const pins: PinLayout[] = [];
  let y = tokens.headerHeight;
  let contentWidth =
    measure(title, titleRenamed ? "renamedTitle" : "title") +
    TITLE_START +
    tokens.padX +
    canvasPaintTokens.node.titleWidthPadding;
  const imported = node.ext?.["importer.inputs"];
  const importedLabels =
    imported !== null &&
    typeof imported === "object" &&
    !Array.isArray(imported) &&
    "type" in imported &&
    imported["type"] === node.type &&
    "labels" in imported
      ? imported["labels"]
      : undefined;
  const savedLabels = {
    ...(importedLabels !== null &&
    typeof importedLabels === "object" &&
    !Array.isArray(importedLabels)
      ? Object.fromEntries(
          Object.entries(importedLabels).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : {}),
    ...inputLabels,
  };
  const inputKeys = [
    ...new Set([
      ...Object.keys(node.values ?? {}),
      ...connections.inputs.map((ref) => ref.port),
      ...Object.keys(savedLabels),
      ...(node.additionalInputs ?? []),
    ]),
  ];
  const labels = Object.fromEntries(
    inputKeys.map((key, index) => [
      key,
      savedLabels[key] ??
        (/^field_[0-9a-f]+$/.test(key) ? `Field ${index + 1}` : key),
    ]),
  );
  // Stored values own their input pin on the read-only value row.
  const inputPorts = inputKeys.filter(
    (key) => !Object.hasOwn(node.values ?? {}, key),
  );
  const pairs = Math.max(inputPorts.length, connections.outputs.length);
  for (let i = 0; i < pairs; i++) {
    const inPort = inputPorts[i];
    const outRef = connections.outputs[i];
    const height = tokens.rowHeight;
    const input =
      inPort === undefined
        ? undefined
        : {
            portId: asPortId(inPort),
            label: labels[inPort]!,
            type: unknownType,
            address: { port: inPort },
          };
    const output =
      outRef === undefined
        ? undefined
        : {
            portId: outRef.port,
            label: outRef.port,
            type: unknownType,
            address: { port: outRef.port },
            index: i,
          };
    rows.push({
      kind: "ports",
      y,
      height,
      ...(input !== undefined ? { input } : {}),
      ...(output !== undefined ? { output } : {}),
    });
    if (input !== undefined)
      pins.push({
        portId: input.portId,
        label: input.label,
        direction: "in",
        y: y + height / 2,
        type: unknownType,
        address: input.address,
      });
    if (output !== undefined)
      pins.push({
        portId: output.portId,
        label: output.label,
        direction: "out",
        y: y + height / 2,
        type: unknownType,
        address: output.address,
      });
    contentWidth = Math.max(
      contentWidth,
      tokens.padX * 2 +
        (input !== undefined
          ? measure(input.label, "label") +
            tokens.pinRadius +
            canvasPaintTokens.node.missing.portLabelPadding
          : 0) +
        (output !== undefined
          ? measure(output.label, "label") +
            tokens.pinRadius +
            canvasPaintTokens.node.missing.portLabelPadding
          : 0) +
        canvasPaintTokens.node.missing.pairedPortGap,
    );
    y += height;
  }
  // Widget taps stay producers: their own row anchors the right-edge tap pin
  // so tap links never dangle. The stored value (if any) shows on the row.
  for (const tap of connections.taps) {
    const height = tokens.rowHeight;
    const address = { port: asPortId(tap) };
    rows.push({
      kind: "ports",
      y,
      height,
      output: {
        portId: tap,
        label: tap,
        type: unknownType,
        address,
        index: pairs + rows.length,
      },
    });
    pins.push({
      portId: tap,
      label: tap,
      direction: "out",
      y: y + height / 2,
      type: unknownType,
      address,
      widgetTap: true,
    });
    contentWidth = Math.max(
      contentWidth,
      tokens.padX * 2 +
        measure(tap, "label") +
        tokens.pinRadius +
        canvasPaintTokens.node.missing.tapLabelPadding,
    );
    y += height;
  }
  for (const [key, value] of Object.entries(node.values ?? {})) {
    const text = fallbackValueText(value);
    const label = labels[key]!;
    const lines = text.split("\n");
    const height = tokens.rowHeight * lines.length;
    rows.push({ kind: "fallback", y, height, valueKey: key, label, text });
    pins.push({
      portId: asPortId(key),
      label,
      direction: "in",
      y: y + tokens.rowHeight / 2,
      type: unknownType,
      address: { port: key },
    });
    contentWidth = Math.max(
      contentWidth,
      tokens.padX * 2 +
        canvasPaintTokens.widget.fallback.textInset * 2 +
        measure(label, "label") +
        canvasPaintTokens.widget.labelWidthPadding +
        Math.max(...lines.map((line) => measure(line, "value"))) +
        canvasPaintTokens.widget.fallbackValueWidthPadding,
    );
    y += height;
  }

  // Rows never compress: manual sizes clamp to the natural row stack.
  const stackInsets = insetRowStack(rows, pins, tokens);
  const minHeight = Math.max(
    tokens.headerHeight + tokens.rowHeight + tokens.padBottom,
    y + stackInsets.top + stackInsets.bottom,
  );
  const naturalWidth = Math.min(
    tokens.nodeMaxAutoWidth,
    Math.max(tokens.nodeMinWidth, contentWidth),
  );
  const width = sizeOverride
    ? Math.max(tokens.nodeMinWidth, sizeOverride.width)
    : naturalWidth;
  if (minimized) {
    // Minimizing only hides the body: the node keeps its open width.
    const height = tokens.headerHeight + tokens.padBottom;
    return {
      width,
      height,
      minWidth: tokens.nodeMinWidth,
      minHeight: height,
      headerHeight: tokens.headerHeight,
      title,
      titleRenamed,
      rows: [],
      pins: pins.map((pin) => ({
        ...pin,
        y: tokens.headerHeight / 2,
        minimized: true as const,
      })),
      minimized: true,
    };
  }
  return {
    width,
    height: sizeOverride ? Math.max(minHeight, sizeOverride.height) : minHeight,
    minWidth: tokens.nodeMinWidth,
    minHeight,
    headerHeight: tokens.headerHeight,
    title,
    titleRenamed,
    rows,
    pins,
  };
}

/** Severity-first aggregation over several occurrences' progress states. */
function aggregateProgress(
  progresses: readonly NodeProgress[],
): NodeProgress | undefined {
  const stateOrder = [
    "error",
    "running",
    "pending",
    "skipped",
    "cached",
    "done",
  ] as const;
  for (const s of stateOrder) {
    if (progresses.some((p) => p.state === s)) {
      // Only RUNNING children contribute to the aggregate bar: finished
      // occurrences may keep their final value (comfy-v1 does), and mixing
      // those in would freeze the bar near 100% while work is still going.
      // Values are injected external data: a NaN/Infinity child must not
      // poison the whole average.
      const running = progresses.filter(
        (p) => p.state === "running" && Number.isFinite(p.value),
      );
      return {
        state: s,
        ...(s === "running" && running.length > 0
          ? {
              value: running.reduce((a, p) => a + p.value!, 0) / running.length,
            }
          : {}),
      };
    }
  }
  return undefined;
}

/**
 * Map per-execution runtime node states onto scene nodes of ONE graph.
 * Runtime ids are occurrence keys; a subgraph instance aggregates the states
 * of all inner occurrences beneath it (collapsed-progress UX lands in execution UX implementation;
 * the aggregation rule lives here from the start).
 *
 * `resolveRuntimeIds` (view-occurrence mapping, core/occurrences.ts) makes
 * the function depth-aware: it names the runtime ids each scene node owns
 * in the CURRENT view, so nested views map exactly and never rely on bare
 * inner ids colliding with root runtime ids. A single resolved id keeps its
 * direct progress (value included); several aggregate severity-first.
 * Without a resolver the historical root-view behavior applies.
 */
export function nodeStatesForGraph(
  states: Readonly<Record<string, NodeProgress>>,
  scene: Scene,
  resolveRuntimeIds?: (
    sceneNodeId: string,
    isSubgraph: boolean,
  ) => readonly string[],
): Readonly<Record<string, NodeProgress>> {
  const out: Record<string, NodeProgress> = {};
  for (const sceneNode of scene.nodes) {
    if (resolveRuntimeIds) {
      const ids = resolveRuntimeIds(sceneNode.id, sceneNode.isSubgraph);
      const progresses = ids
        .map((id) => states[id])
        .filter((p): p is NodeProgress => p !== undefined);
      if (progresses.length === 0) continue;
      if (progresses.length === 1 && !sceneNode.isSubgraph) {
        out[sceneNode.id] = progresses[0]!;
        continue;
      }
      const agg = aggregateProgress(progresses);
      if (agg) out[sceneNode.id] = agg;
      continue;
    }
    if (!sceneNode.isSubgraph) {
      const direct = states[sceneNode.id];
      if (direct) out[sceneNode.id] = direct;
      continue;
    }
    // Aggregate occurrences nested inside this instance (core owns the
    // occurrence-key separator/escaping - never string-match here).
    const inner = Object.entries(states)
      .filter(([k]) => isOccurrenceKeyWithin(k, asNodeId(sceneNode.id)))
      .map(([, p]) => p);
    if (inner.length === 0) continue;
    const agg = aggregateProgress(inner);
    if (agg) out[sceneNode.id] = agg;
  }
  return out;
}

/**
 * Structural equality over two built scenes. A host that rebuilds on every
 * document tick can receive a scene identical to the one already installed
 * (a workspace-session swap re-reads an equal document; an edit in another
 * graph leaves this one untouched). Replacing the renderer scene anyway
 * fires scene-replacement listeners, which cancel in-flight link drags and
 * hide tooltips - so hosts compare first and keep the installed scene when
 * nothing changed.
 *
 * Scenes contain acyclic data, including Maps and Sets in formula contexts.
 * Undefined-valued keys compare as absent, matching conditional spreads.
 */
export function scenesEqual(a: Scene, b: Scene): boolean {
  return structuralEqual(a, b);
}

export function structuralEqual(a: unknown, b: unknown): boolean {
  if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return true;
  // Exposed rows share entire formula scopes. Compare each shared pair once,
  // without keeping scene objects or equality answers beyond this call.
  const compared = new WeakMap<object, WeakSet<object>>();
  const equal = (a: unknown, b: unknown): boolean => {
    if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return true;
    if (
      typeof a !== "object" ||
      typeof b !== "object" ||
      a === null ||
      b === null
    )
      return false;
    let matches = compared.get(a);
    if (matches?.has(b)) return true;
    if (!compareStructures(a, b, equal)) return false;
    if (matches === undefined) compared.set(a, (matches = new WeakSet()));
    matches.add(b);
    return true;
  };
  return equal(a, b);
}

function compareStructures(
  a: object,
  b: object,
  equal: (a: unknown, b: unknown) => boolean,
): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
      return false;
    for (let i = 0; i < a.length; i++) {
      if (!equal(a[i], b[i])) return false;
    }
    return true;
  }
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size)
      return false;
    for (const [key, value] of a) {
      if (!b.has(key) || !equal(value, b.get(key))) return false;
    }
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size)
      return false;
    for (const value of a) if (!b.has(value)) return false;
    return true;
  }
  // Unknown widget values can hold Dates or class instances without enumerable
  // keys. Keep distinct instances unequal rather than overlooking their state.
  const protoA = Object.getPrototypeOf(a) as unknown;
  const protoB = Object.getPrototypeOf(b) as unknown;
  if (
    (protoA !== Object.prototype && protoA !== null) ||
    (protoB !== Object.prototype && protoB !== null)
  ) {
    return false;
  }
  const recordA = a as Record<string, unknown>;
  const recordB = b as Record<string, unknown>;
  const keysA = Object.keys(recordA).filter((k) => recordA[k] !== undefined);
  const keysB = Object.keys(recordB).filter((k) => recordB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!equal(recordA[key], recordB[key])) return false;
  }
  return true;
}
