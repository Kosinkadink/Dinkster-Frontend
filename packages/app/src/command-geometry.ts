import {
  boundaryPositions,
  buildScene,
  canvasPaintTokens,
  CanvasRenderer,
  defaultTokens,
  frameBoundaryGrowthCommands,
  groupItemGeometry,
  measureGroupItemGeometry,
  nodeBadgeBounds,
  PROBLEM_WARNING_BADGE,
  updateGroupGeometryPositions,
  type BuildSceneInput,
  type Scene,
  type WidgetMeasure,
} from "@dinkster/canvas";
import {
  atomNamesOf,
  coreCommandRegistry,
  createTransactionBuilder,
  executeCommand,
  isPortEndpoint,
  jsonSameValue,
  subgraphDefIdOf,
  type BoundaryPositionResolver,
  type CommandInvocation,
  type Diagnostic,
  type GroupGeometryResolver,
  type Json,
  type JsonObject,
  type NodeHeightResolver,
  type WorkflowDocument,
} from "@dinkster/core";

/** Imported replacements and their helpers clear the rendered bodies of fixed source nodes. */
export function importedHelperGeometry(
  document: WorkflowDocument,
  groups: readonly {
    readonly graphId: string;
    readonly nodeId: string;
    readonly nodes: readonly string[];
  }[],
  scene: Scene,
  widgetMeasure?: WidgetMeasure,
  diagnostics: readonly Diagnostic[] = [],
  movePrimaries = false,
): WorkflowDocument {
  const tx = createTransactionBuilder(document);
  const graphId = scene.graphId;
  const helpers = new Set(
    groups
      .filter((group) => group.graphId === graphId)
      .flatMap((group) => group.nodes),
  );
  // Preview captions expand after execution; keep that room without moving nodes during a run.
  const expanded = CanvasRenderer.sceneWithBodyRegions(
    scene,
    undefined,
    defaultTokens,
    Object.fromEntries(
      scene.nodes
        .filter(
          (node) =>
            node.previewCapable ||
            node.layout.pins.some(
              (pin) =>
                pin.direction === "out" &&
                atomNamesOf(pin.type)?.some((name) =>
                  /(?:^|[.<])(?:image|mask|audio|video|model3d|splat)>*$/i.test(
                    name,
                  ),
                ),
            ),
        )
        .map((node) => [node.id, { reservePanel: true as const }]),
    ),
  );
  const problemNodes = new Set<string>();
  for (const diagnostic of scene.diagnostics) {
    if (diagnostic.severity === "info") continue;
    for (const ref of diagnostic.refs ?? []) {
      if (
        (ref.graphId === undefined || ref.graphId === graphId) &&
        ref.nodeId !== undefined
      )
        problemNodes.add(ref.nodeId);
    }
  }
  for (const diagnostic of diagnostics) {
    if (diagnostic.severity === "info") continue;
    for (const ref of diagnostic.refs ?? []) {
      if (
        (ref.graphId === undefined || ref.graphId === graphId) &&
        ref.nodeId !== undefined
      )
        problemNodes.add(ref.nodeId);
    }
  }
  const nodes = expanded.nodes
    .filter((node) => node.source === undefined)
    .map((node) => {
      const unavailable = node.elaborated?.items.some((item) => {
        const widget =
          item.kind === "editor"
            ? item.widget
            : item.kind === "input" &&
                item.spec.hidden !== true &&
                item.spec.forceInput !== true
              ? item.spec.widget
              : undefined;
        return (
          widget !== undefined && widgetMeasure?.unavailable?.(widget) === true
        );
      });
      const problem =
        unavailable ||
        problemNodes.has(node.id) ||
        (node.elaborated?.diagnostics ?? []).some(
          (diagnostic) =>
            diagnostic.severity !== "info" &&
            diagnostic.refs?.some(
              (ref) =>
                (ref.graphId === undefined || ref.graphId === graphId) &&
                ref.nodeId === node.id,
            ),
        );
      // Bottom problem tabs share one lane, even when several causes are counted.
      const bounds = nodeBadgeBounds(
        node,
        problem ? [PROBLEM_WARNING_BADGE] : [],
        {
          tokens: defaultTokens,
          outset: canvasPaintTokens.node.outline.strong / 2,
        },
      );
      return {
        ...node,
        layout: { ...node.layout, height: bounds.y + bounds.height - node.y },
      };
    });
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const gap = defaultTokens.padX * 3;
  const owners = new Map(
    groups
      .filter((group) => group.graphId === graphId)
      .flatMap((group) => group.nodes.map((id) => [id, group.nodeId] as const)),
  );
  const rootCache = new Map<string, string>();
  const rootOf = (id: string): string => {
    const cached = rootCache.get(id);
    if (cached !== undefined) return cached;
    const resolved = owners.has(id) ? rootOf(owners.get(id)!) : id;
    rootCache.set(id, resolved);
    return resolved;
  };
  const roots = new Set(
    groups
      .filter((group) => group.graphId === graphId)
      .map((group) => rootOf(group.nodeId)),
  );
  const obstacles = nodes.filter(
    (node) => !helpers.has(node.id) && !(movePrimaries && roots.has(node.id)),
  );
  if (movePrimaries)
    for (const root of roots) {
      const primary = nodeById.get(root);
      if (primary === undefined) continue;
      // Compare four straight escapes so a taller replacement need not jump below an entire column.
      const positions = [
        [0, -1],
        [0, 1],
        [-1, 0],
        [1, 0],
      ]
        .map(([dx = 0, dy = 0]) => {
          let { x, y } = primary;
          let other: typeof primary | undefined;
          while (
            (other = obstacles.find(
              (node) =>
                x < node.x + node.layout.width &&
                x + primary.layout.width > node.x &&
                y < node.y + node.layout.height &&
                y + primary.layout.height > node.y,
            )) !== undefined
          ) {
            if (dx < 0) x = other.x - primary.layout.width - gap;
            if (dx > 0) x = other.x + other.layout.width + gap;
            if (dy < 0) y = other.y - primary.layout.height - gap;
            if (dy > 0) y = other.y + other.layout.height + gap;
          }
          return { x, y };
        })
        .sort(
          (a, b) =>
            Math.hypot(a.x - primary.x, a.y - primary.y) -
            Math.hypot(b.x - primary.x, b.y - primary.y),
        );
      const position = positions[0]!;
      tx.set(["view", "graphs", graphId, "nodes", root, "position"], position);
      Object.assign(primary, position);
      obstacles.push(primary);
    }
  const membersByRoot = new Map<string, typeof nodes>();
  for (const node of nodes) {
    if (!helpers.has(node.id)) continue;
    const root = rootOf(node.id);
    const list = membersByRoot.get(root);
    if (list === undefined) membersByRoot.set(root, [node]);
    else list.push(node);
  }
  const links =
    membersByRoot.size === 0
      ? []
      : Object.values(document.graphs[graphId]!.links).filter(
          (link) => isPortEndpoint(link.from) && isPortEndpoint(link.to),
        );
  for (const root of roots) {
    const primary = nodeById.get(root);
    if (primary === undefined) continue;
    const members = membersByRoot.get(root);
    if (members === undefined || members.length === 0) continue;
    const ids = new Set([root, ...members.map((node) => node.id)]);
    const edges = links.filter(
      (link) =>
        isPortEndpoint(link.from) &&
        isPortEndpoint(link.to) &&
        ids.has(link.from.node) &&
        ids.has(link.to.node),
    );
    const distances = [
      new Map<string, number | undefined>(),
      new Map<string, number | undefined>(),
    ];
    const visiting = new Set<string>();
    const distance = (id: string, upstream: boolean): number | undefined => {
      if (id === root) return 0;
      const cache = distances[upstream ? 0 : 1]!;
      if (cache.has(id)) return cache.get(id);
      // An imported external wire can close a cycle through the replacement.
      if (visiting.has(id)) return undefined;
      visiting.add(id);
      const paths = edges.flatMap((link) => {
        if (!isPortEndpoint(link.from) || !isPortEndpoint(link.to)) return [];
        const from = upstream ? link.from.node : link.to.node;
        const to = upstream ? link.to.node : link.from.node;
        if (from !== id) return [];
        const next = distance(to, upstream);
        return next === undefined ? [] : [next + 1];
      });
      visiting.delete(id);
      const result = paths.length === 0 ? undefined : Math.max(...paths);
      cache.set(id, result);
      return result;
    };
    const layers = new Map<number, typeof members>();
    for (const node of members) {
      const upstream = distance(node.id, true);
      const layer =
        upstream === undefined ? (distance(node.id, false) ?? 1) : -upstream;
      layers.set(layer, [...(layers.get(layer) ?? []), node]);
    }
    for (const side of [-1, 1]) {
      let edge = side < 0 ? primary.x : primary.x + primary.layout.width;
      for (const [layer, column] of [...layers]
        .filter(([layer]) => Math.sign(layer) === side)
        .sort(([a], [b]) => Math.abs(a) - Math.abs(b))) {
        const width = Math.max(...column.map((node) => node.layout.width));
        const x =
          side < 0
            ? Math.min(edge - width - gap, primary.x + layer * 320)
            : Math.max(edge + gap, primary.x + layer * 320);
        let bottom = primary.y;
        for (const node of column) {
          let y = bottom;
          for (const other of obstacles.sort((a, b) => a.y - b.y)) {
            if (
              x >= other.x + other.layout.width + gap ||
              x + node.layout.width + gap <= other.x ||
              y >= other.y + other.layout.height + gap ||
              y + node.layout.height + gap <= other.y
            )
              continue;
            y = other.y + other.layout.height + gap;
          }
          tx.set(["view", "graphs", graphId, "nodes", node.id, "position"], {
            x,
            y,
          });
          obstacles.push({ ...node, x, y });
          bottom = y + node.layout.height + gap;
        }
        edge = side < 0 ? x : x + width;
      }
    }
  }
  return tx.current;
}

let measuringCanvas: HTMLCanvasElement | undefined;

/** Frame navigation and boundary edits carry their complete geometry together. */
export function frameEditGeometry(
  before: WorkflowDocument,
  after: WorkflowDocument,
  invocation: CommandInvocation,
  input: (document: WorkflowDocument, graphId: string) => BuildSceneInput,
  moveNeighbours = false,
  build: (input: BuildSceneInput) => Scene = buildScene,
): CommandInvocation[] {
  const room: CommandInvocation[] = [];
  const requested = new Set<string>();
  const visit = (edit: CommandInvocation): void => {
    const params = edit.params as JsonObject | undefined;
    if (
      edit.command === "view.setSubgraphFrame" &&
      typeof params?.graphId === "string" &&
      typeof params.nodeId === "string" &&
      (before.view.graphs[params.graphId]?.nodes[params.nodeId]?.frame?.open ===
        true) !==
        params.open
    )
      requested.add(JSON.stringify([params.graphId, params.nodeId]));
    if (edit.command === "batch" && Array.isArray(params?.invocations))
      (params.invocations as unknown as CommandInvocation[]).forEach(visit);
  };
  visit(invocation);
  // Inner room-making can enlarge a parent's body too, so measure parents last.
  const graphOrder: string[] = [];
  const visited = new Set<string>();
  const orderGraph = (graphId: string): void => {
    if (visited.has(graphId)) return;
    visited.add(graphId);
    for (const node of Object.values(after.graphs[graphId]?.nodes ?? {})) {
      const body = subgraphDefIdOf(node.type);
      if (body !== undefined) orderGraph(body);
    }
    graphOrder.push(graphId);
  };
  if (
    requested.size > 0 ||
    Object.entries(after.view.graphs).some(
      ([graphId, view]) =>
        before.graphs[graphId] === undefined &&
        Object.values(view.nodes).some((node) => node.frame?.open === true),
    )
  )
    Object.keys(after.view.graphs).forEach(orderGraph);
  const commands = coreCommandRegistry();
  const sceneOf = (document: WorkflowDocument, graphId: string) => {
    const sceneInput = input(document, graphId);
    // Measure with text, as the painted scene does, so cleared neighbours stay clear of preview captions.
    measuringCanvas ??=
      globalThis.document?.createElement("canvas") ??
      (typeof OffscreenCanvas === "undefined"
        ? undefined
        : (new OffscreenCanvas(1, 1) as unknown as HTMLCanvasElement));
    return CanvasRenderer.sceneWithBodyRegions(
      build(sceneInput),
      measuringCanvas,
      sceneInput.tokens,
    );
  };
  let working = after;
  const append = (command: CommandInvocation): void => {
    room.push(command);
    const tx = createTransactionBuilder(working);
    executeCommand(
      commands.get(command.command)!,
      working,
      command.params,
      tx,
      { kind: "initial" },
    );
    working = tx.current;
  };
  for (const graphId of graphOrder) {
    const previousScene = sceneOf(before, graphId);
    // New extracted boundaries may clear carried frames without moving outside nodes.
    const frames =
      !moveNeighbours && before.graphs[graphId] !== undefined
        ? []
        : sceneOf(working, graphId).nodes.filter(
            (node) => node.frame !== undefined && node.source === undefined,
          );
    for (const candidate of frames) {
      const id = candidate.id;
      const old = previousScene.nodes.find((node) => node.id === id);
      if (
        !requested.has(JSON.stringify([graphId, id])) &&
        old?.frame !== undefined &&
        old.layout.width === candidate.layout.width &&
        old.layout.height === candidate.layout.height
      )
        continue;
      const stored = working.view.graphs[graphId]?.nodes[id]?.frame;
      // Reconcile an ancestor from its original placements when its body grows or shrinks.
      const original = createTransactionBuilder(working);
      for (const [nodeId, displacement] of Object.entries(
        stored?.neighbours ?? {},
      )) {
        if (!working.graphs[graphId]?.nodes[nodeId]) continue;
        const path = ["view", "graphs", graphId, "nodes", nodeId, "position"];
        if (displacement.before === undefined) original.remove(path);
        else original.set(path, displacement.before);
      }
      for (const [side, displacement] of Object.entries(
        stored?.boundaryNeighbours ?? {},
      )) {
        const path = ["view", "graphs", graphId, "boundary", side];
        if (displacement.before === undefined) original.remove(path);
        else original.set([...path, "position"], displacement.before);
      }
      const scene = sceneOf(original.current, graphId);
      const frame = scene.nodes.find(
        (node) => node.id === id && node.source === undefined,
      );
      if (frame?.frame === undefined) continue;
      const gap = input(working, graphId).tokens.padX * 2;
      const distances = { left: 0, right: 0, top: 0, bottom: 0 };
      const candidates = [
        ...scene.nodes
          .filter((node) => node.id !== id && node.source === undefined)
          .map((node) => ({
            ...node,
            boundary: undefined,
            headerOffset:
              (node.frame?.stripHeight ?? 0) + (node.frame?.headerExtra ?? 0),
          })),
        ...scene.boundaryNodes.map((node) => ({
          ...node,
          id: node.side,
          boundary: node.side,
          headerOffset: 0,
        })),
      ];
      const uncovered = candidates.filter(
        (node) =>
          node.x >= frame.x + frame.layout.width ||
          node.x + node.layout.width <= frame.x ||
          node.y >= frame.y + frame.layout.height ||
          node.y + node.layout.height <= frame.y,
      );
      const displaced: {
        node: (typeof candidates)[number];
        side: keyof typeof distances;
      }[] = [];
      const placed = (
        { node, side }: (typeof displaced)[number],
        distance = distances[side],
      ) => ({
        x:
          side === "top" || side === "bottom"
            ? node.boundary === "outputs"
              ? Math.max(node.x, frame.x + frame.layout.width + gap)
              : node.boundary === "inputs"
                ? Math.min(node.x, frame.x - node.layout.width - gap)
                : node.x
            : node.x + (side === "left" ? -distance : distance),
        y:
          node.y +
          (side === "top" ? -distance : side === "bottom" ? distance : 0),
        layout: node.layout,
      });
      for (const node of candidates) {
        if (uncovered.includes(node)) continue;
        const choices = [
          {
            side: "left" as const,
            distance: node.x + node.layout.width - frame.x + gap,
          },
          {
            side: "right" as const,
            distance: frame.x + frame.layout.width - node.x + gap,
          },
          {
            side: "top" as const,
            distance: node.y + node.layout.height - frame.y + gap,
          },
          {
            side: "bottom" as const,
            distance: frame.y + frame.layout.height - node.y + gap,
          },
        ]
          .map((choice) => {
            const group = [
              ...displaced.filter((entry) => entry.side === choice.side),
              { node, side: choice.side },
            ];
            const obstacles = [
              ...uncovered,
              ...displaced
                .filter((entry) => entry.side !== choice.side)
                .map((entry) => placed(entry)),
            ];
            const minimum = Math.max(choice.distance, distances[choice.side]);
            let distance = minimum;
            let clear = false;
            // A larger shared shift can meet another obstacle; recheck the whole side.
            while (!clear) {
              clear = true;
              for (const entry of group)
                for (const other of obstacles) {
                  const position = placed(entry, distance);
                  if (
                    position.x >= other.x + other.layout.width ||
                    position.x + entry.node.layout.width <= other.x ||
                    position.y >= other.y + other.layout.height ||
                    position.y + entry.node.layout.height <= other.y
                  )
                    continue;
                  distance =
                    choice.side === "left"
                      ? entry.node.x + entry.node.layout.width - other.x + gap
                      : choice.side === "right"
                        ? other.x + other.layout.width - entry.node.x + gap
                        : choice.side === "top"
                          ? entry.node.y +
                            entry.node.layout.height -
                            other.y +
                            gap
                          : other.y + other.layout.height - entry.node.y + gap;
                  clear = false;
                }
            }
            // Joining a side retains its arrangement; compare the new node's own clearance cost.
            const target = placed({ node, side: choice.side }, distance);
            return {
              ...choice,
              distance,
              cost: Math.hypot(target.x - node.x, target.y - node.y),
            };
          })
          .sort((a, b) => a.cost - b.cost);
        const { side, distance } = choices[0]!;
        distances[side] = distance;
        displaced.push({ node, side });
      }
      // Each side keeps its arrangement rather than packing individual nodes.
      const position = (entry: (typeof displaced)[number]) => {
        const { x, y } = placed(entry);
        return { x, y: y + entry.node.headerOffset };
      };
      const neighbours = Object.fromEntries([
        ...scene.nodes
          .filter(
            (node) =>
              node.source === undefined &&
              stored?.neighbours?.[node.id] !== undefined,
          )
          .map((node) => [
            node.id,
            {
              x: node.x,
              y:
                node.y +
                (node.frame?.stripHeight ?? 0) +
                (node.frame?.headerExtra ?? 0),
            },
          ]),
        ...displaced
          .filter(({ node }) => node.boundary === undefined)
          .map((entry) => [entry.node.id, position(entry)]),
      ]);
      const boundaryNeighbours = Object.fromEntries([
        ...scene.boundaryNodes
          .filter(
            (node) => stored?.boundaryNeighbours?.[node.side] !== undefined,
          )
          .map((node) => [node.side, { x: node.x, y: node.y }]),
        ...displaced
          .filter(({ node }) => node.boundary !== undefined)
          .map((entry) => [entry.node.boundary!, position(entry)]),
      ]);
      if (
        Object.keys(neighbours).length === 0 &&
        Object.keys(boundaryNeighbours).length === 0
      )
        continue;
      // A new graph has no persisted automatic position yet for Close to restore.
      if (before.graphs[graphId] === undefined)
        for (const { node } of displaced) {
          if (node.boundary !== undefined)
            append({
              command: "view.moveBoundaryNode",
              params: {
                graphId,
                side: node.boundary,
                position: { x: node.x, y: node.y },
              },
            });
        }
      const command: CommandInvocation = {
        command: "view.setSubgraphFrame",
        params: {
          graphId,
          nodeId: id,
          open: true,
          neighbours,
          ...(Object.keys(boundaryNeighbours).length === 0
            ? {}
            : { boundaryNeighbours }),
        },
      };
      append(command);
    }
    // A vacated original spot may have acquired a peer while the frame was open.
    // Keep that displacement just like a deliberate move.
    for (const view of Object.values(
      before.view.graphs[graphId]?.nodes ?? {},
    )) {
      for (const boundary of [false, true]) {
        const records = boundary
          ? view.frame?.boundaryNeighbours
          : view.frame?.neighbours;
        for (const [id, displacement] of Object.entries(records ?? {})) {
          const previous = boundary
            ? before.view.graphs[graphId]?.boundary?.[
                id as "inputs" | "outputs"
              ]?.position
            : before.view.graphs[graphId]?.nodes[id]?.position;
          if (
            previous?.x !== displacement.after.x ||
            previous.y !== displacement.after.y
          )
            continue;
          const restored = createTransactionBuilder(working);
          const path = [
            "view",
            "graphs",
            graphId,
            boundary ? "boundary" : "nodes",
            id,
          ];
          if (displacement.before !== undefined)
            restored.set([...path, "position"], displacement.before);
          else if (
            boundary
              ? working.view.graphs[graphId]?.boundary?.[
                  id as "inputs" | "outputs"
                ] !== undefined
              : working.view.graphs[graphId]?.nodes[id]?.position !== undefined
          )
            restored.remove(boundary ? path : [...path, "position"]);
          const items = (document: WorkflowDocument) =>
            groupItemGeometry(sceneOf(document, graphId)).filter(
              (item) =>
                item.kind === "boundary" ||
                (item.kind === "nodes" &&
                  document.graphs[graphId]?.nodes[item.id] !== undefined),
            );
          const kind = boundary ? "boundary" : "nodes";
          const original = items(restored.current).find(
            (item) => item.kind === kind && item.id === id,
          );
          const currentItems = items(working);
          const current = currentItems.find(
            (item) => item.kind === kind && item.id === id,
          );
          if (
            !original ||
            !current ||
            current.x !== original.x ||
            current.y !== original.y ||
            !currentItems.some(
              (other) =>
                other !== current &&
                current.x < other.x + other.width &&
                current.x + current.width > other.x &&
                current.y < other.y + other.height &&
                current.y + current.height > other.y,
            )
          )
            continue;
          append(
            boundary
              ? {
                  command: "view.moveBoundaryNode",
                  params: { graphId, side: id, position: { ...previous } },
                }
              : {
                  command: "node.move",
                  params: { graphId, positions: { [id]: { ...previous } } },
                },
          );
        }
      }
    }
  }
  const editsBoundary = (edit: CommandInvocation): boolean =>
    edit.command.startsWith("boundary.") ||
    (edit.command === "batch" &&
      Array.isArray((edit.params as JsonObject)?.invocations) &&
      (
        (edit.params as JsonObject)
          .invocations as unknown as CommandInvocation[]
      ).some(editsBoundary));
  if (!editsBoundary(invocation)) return room;
  const changed = new Set<string>(
    Object.values(before.graphs)
      .filter(
        (graph) =>
          !jsonSameValue(
            graph.boundary as unknown as Json,
            after.graphs[graph.id]?.boundary as unknown as Json,
          ),
      )
      .map((graph) => graph.id),
  );
  if (changed.size === 0) return room;
  // Crossing gestures already carry their compensating geometry.
  const unmeasured = new Set(
    Object.entries(before.view.graphs).flatMap(([graphId, view]) =>
      Object.entries(view.nodes).flatMap(([nodeId, node]) => {
        const body = subgraphDefIdOf(
          before.graphs[graphId]?.nodes[nodeId]?.type ?? "",
        );
        return node.frame?.open === true &&
          body !== undefined &&
          changed.has(body) &&
          jsonSameValue(
            node as unknown as Json,
            after.view.graphs[graphId]?.nodes[nodeId] as unknown as Json,
          )
          ? [JSON.stringify([graphId, nodeId])]
          : [];
      }),
    ),
  );
  if (unmeasured.size === 0) return room;
  const growth = new Map<string, CommandInvocation>();
  for (const [graphId, view] of Object.entries(before.view.graphs)) {
    if (!Object.values(view.nodes).some((node) => node.frame?.open === true))
      continue;
    const scene = build(input(before, graphId));
    const frames = new Set(
      scene.nodes
        .filter((node) => {
          if (node.frame === undefined) return false;
          const sourceGraph = node.source?.graphId ?? graphId;
          const sourceId = node.source?.nodeId ?? node.id;
          return unmeasured.has(JSON.stringify([sourceGraph, sourceId]));
        })
        .map((node) => node.id),
    );
    for (const command of frameBoundaryGrowthCommands(scene, after, frames)) {
      const params = command.params as JsonObject;
      growth.set(JSON.stringify([params.graphId, params.nodeId]), command);
    }
  }
  return [...room, ...growth.values()];
}

/** Live and background commands use the same natural and persisted geometry. */
export function commandGeometry(
  input: (document: WorkflowDocument, graphId: string) => BuildSceneInput,
  measured?: {
    readonly document: WorkflowDocument;
    readonly graphId: string;
    readonly items: ReturnType<GroupGeometryResolver>;
  },
  build: (input: BuildSceneInput) => Scene = buildScene,
): {
  boundaryPositionsFor: BoundaryPositionResolver;
  nodeHeightFor: NodeHeightResolver;
  groupGeometryFor: GroupGeometryResolver;
  boundaryFrameCommands: (
    document: WorkflowDocument,
    definition: string,
  ) => readonly CommandInvocation[];
} {
  return {
    boundaryPositionsFor: (document, graphId) =>
      boundaryPositions(input(document, graphId)),
    groupGeometryFor: (document, graphId, only) =>
      (measured?.graphId === graphId
        ? updateGroupGeometryPositions(
            measured.items,
            measured.document,
            document,
            graphId,
          )
        : undefined) ??
      (only === undefined
        ? groupItemGeometry(build(input(document, graphId)))
        : measureGroupItemGeometry(input(document, graphId), only, build)),
    boundaryFrameCommands: (document, definition) =>
      Object.values(document.graphs).flatMap((graph) => {
        const frames = new Set(
          Object.values(graph.nodes)
            .filter(
              (node) =>
                subgraphDefIdOf(node.type) === definition &&
                document.view.graphs[graph.id]?.nodes[node.id]?.frame?.open ===
                  true &&
                document.view.graphs[graph.id]?.nodes[node.id]?.collapsed !==
                  true,
            )
            .map((node) => node.id as string),
        );
        if (frames.size === 0) return [];
        const scene = build(input(document, graph.id));
        // Keep the painted origin before shorter wall labels can reduce its fallback.
        return frameBoundaryGrowthCommands(scene, document, frames);
      }),
    nodeHeightFor: (document, graphId, nodeId) => {
      const graph = document.view.graphs[graphId];
      const view = graph?.nodes[nodeId];
      // Measure the expanded body even when the whole node is minimized.
      const expanded = view?.collapsed
        ? {
            ...document,
            view: {
              ...document.view,
              graphs: {
                ...document.view.graphs,
                [graphId]: {
                  ...graph!,
                  nodes: {
                    ...graph!.nodes,
                    [nodeId]: { ...view, collapsed: false },
                  },
                },
              },
            },
          }
        : document;
      return build(input(expanded, graphId)).nodes.find(
        (node) => node.id === nodeId,
      )?.layout.minHeight;
    },
  };
}
