import type { CommandInvocation } from "./commands/contract.js";
import type {
  GroupMembership,
  JsonObject,
  WorkflowDocument,
} from "./format/document.js";
import { uncounted } from "./work-counts.js";

declare const __DINKSTER_COMPARE_INTERFACES__: boolean;
const comparing =
  typeof __DINKSTER_COMPARE_INTERFACES__ !== "undefined" &&
  __DINKSTER_COMPARE_INTERFACES__;

export interface GroupItemGeometry {
  readonly kind: keyof GroupMembership;
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface GroupGeometryRequest {
  readonly nodes?: ReadonlySet<string>;
  readonly reroutes?: ReadonlySet<string>;
  readonly boundary?: ReadonlySet<string>;
}

export type GroupGeometryResolver = (
  document: WorkflowDocument,
  graphId: string,
  only?: GroupGeometryRequest,
) => readonly GroupItemGeometry[];

const kinds = ["nodes", "reroutes", "groups", "boundary"] as const;
const empty = (): { [K in keyof GroupMembership]: Record<string, string> } => ({
  nodes: {},
  reroutes: {},
  groups: {},
  boundary: {},
});

function sameMembership(a: GroupMembership, b: GroupMembership): boolean {
  for (const kind of kinds) {
    const ka = Object.keys(a[kind]);
    const kb = Object.keys(b[kind]);
    if (ka.length !== kb.length) return false;
    for (const key of ka) {
      if (!Object.hasOwn(b[kind], key) || a[kind][key] !== b[kind][key])
        return false;
    }
  }
  return true;
}

/** Transfer only relationships whose item and immediate parent both survive. */
export function remapGroupMembership(
  membership: GroupMembership,
  ids: { readonly [K in keyof GroupMembership]: ReadonlyMap<string, string> },
): GroupMembership {
  const result = empty();
  for (const kind of kinds) {
    for (const [oldId, oldParent] of Object.entries(membership[kind])) {
      const id = ids[kind].get(oldId);
      const parent = ids.groups.get(oldParent);
      if (id !== undefined && parent !== undefined) result[kind][id] = parent;
    }
  }
  return result;
}

/** Whether an item descends from a group, including nested groups. */
export function belongsToGroup(
  membership: GroupMembership,
  kind: keyof GroupMembership,
  id: string,
  groupId: string,
): boolean {
  const seen = new Set<string>();
  let parent = membership[kind][id];
  while (parent !== undefined && !seen.has(parent)) {
    if (parent === groupId) return true;
    seen.add(parent);
    parent = membership.groups[parent];
  }
  return false;
}

export function containingGroup(
  item: GroupItemGeometry,
  geometry: readonly GroupItemGeometry[],
  membership: GroupMembership,
): string | undefined {
  for (let i = geometry.length - 1; i >= 0; i--) {
    const group = geometry[i]!;
    if (group.kind !== "groups") continue;
    if (
      item.kind === "groups" &&
      (item.id === group.id ||
        belongsToGroup(membership, "groups", group.id, item.id))
    )
      continue;
    if (
      item.x >= group.x &&
      item.y >= group.y &&
      item.x + item.width <= group.x + group.width &&
      item.y + item.height <= group.y + group.height
    ) {
      return group.id;
    }
  }
  return undefined;
}

interface GroupEnvelope {
  readonly minX: number;
  readonly minY: number;
  readonly maxRight: number;
  readonly maxBottom: number;
}

function groupEnvelopeOf(
  groups: readonly GroupItemGeometry[],
): GroupEnvelope | undefined {
  if (groups.length === 0) return undefined;
  let minX = Infinity;
  let minY = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;
  for (const g of groups) {
    if (g.x < minX) minX = g.x;
    if (g.y < minY) minY = g.y;
    const right = g.x + g.width;
    const bottom = g.y + g.height;
    if (right > maxRight) maxRight = right;
    if (bottom > maxBottom) maxBottom = bottom;
  }
  return { minX, minY, maxRight, maxBottom };
}

function pointCouldFitInGroups(
  x: number,
  y: number,
  groups: readonly GroupItemGeometry[],
  envelope: GroupEnvelope | undefined,
): boolean {
  if (envelope === undefined) return false;
  if (
    x < envelope.minX ||
    y < envelope.minY ||
    x > envelope.maxRight ||
    y > envelope.maxBottom
  )
    return false;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i]!;
    if (x >= g.x && y >= g.y && x <= g.x + g.width && y <= g.y + g.height)
      return true;
  }
  return false;
}

/** Legacy workflows acquire a single full-bounds parent per item on their first edit. */
export function initialGroupMembership(
  geometry: readonly GroupItemGeometry[],
): GroupMembership {
  const membership = empty();
  const groups = geometry.filter((item) => item.kind === "groups");
  const envelope = groupEnvelopeOf(groups);
  if (envelope === undefined) return membership;
  for (const item of groups) {
    const parent = containingGroup(item, groups, membership);
    if (parent !== undefined) membership.groups[item.id] = parent;
  }
  for (const item of geometry) {
    if (item.kind === "groups") continue;
    if (
      item.x < envelope.minX ||
      item.y < envelope.minY ||
      item.x + item.width > envelope.maxRight ||
      item.y + item.height > envelope.maxBottom
    )
      continue;
    const parent = containingGroup(item, groups, membership);
    if (parent !== undefined) membership[item.kind][item.id] = parent;
  }
  return membership;
}

function collectGroupEditCommands(
  invocation: CommandInvocation,
  graphId: string,
): {
  readonly moved: Record<keyof GroupMembership, Set<string>>;
  readonly drawsGroup: boolean;
} {
  const moved = Object.fromEntries(
    kinds.map((kind) => [kind, new Set<string>()]),
  ) as Record<keyof GroupMembership, Set<string>>;
  let drawsGroup = false;
  const collect = (command: CommandInvocation): void => {
    if (
      typeof command.params !== "object" ||
      command.params === null ||
      Array.isArray(command.params)
    )
      return;
    const p = command.params as JsonObject;
    if (command.command === "batch" && Array.isArray(p.invocations)) {
      for (const entry of p.invocations)
        collect(entry as unknown as CommandInvocation);
    }
    if (p.graphId !== graphId) return;
    if (command.command === "view.createGroup") drawsGroup = true;
    const add = (kind: keyof GroupMembership, value: unknown): void => {
      if (typeof value === "object" && value !== null && !Array.isArray(value))
        for (const id of Object.keys(value)) moved[kind].add(id);
    };
    if (command.command === "node.move") add("nodes", p.positions);
    if (command.command === "reroute.move") add("reroutes", p.positions);
    if (
      command.command === "view.moveBoundaryNode" &&
      typeof p.side === "string"
    )
      moved.boundary.add(p.side);
    if (command.command === "view.moveGroup" && typeof p.groupId === "string")
      moved.groups.add(p.groupId);
    if (command.command === "selection.move")
      for (const kind of kinds) add(kind, p[kind]);
  };
  collect(invocation);
  return { moved, drawsGroup };
}

function groupMembershipAfterFull(
  before: WorkflowDocument,
  after: WorkflowDocument,
  graphId: string,
  invocation: CommandInvocation,
  geometryFor: (
    document: WorkflowDocument,
    graphId: string,
  ) => readonly GroupItemGeometry[],
): GroupMembership {
  if (Object.keys(after.view.graphs[graphId]?.groups ?? {}).length === 0)
    return empty();
  const { moved, drawsGroup } = collectGroupEditCommands(invocation, graphId);

  const authored =
    after.view.graphs[graphId]?.groupMembership !== undefined &&
    after.view.graphs[graphId]?.groupMembership !==
      before.view.graphs[graphId]?.groupMembership;
  const beforeDef = before.graphs[graphId];
  const afterDef = after.graphs[graphId];
  const beforeView = before.view.graphs[graphId];
  const afterView = after.view.graphs[graphId];
  const geometryInGraph = (
    document: WorkflowDocument,
  ): readonly GroupItemGeometry[] => {
    const def = document.graphs[graphId];
    const view = document.view.graphs[graphId];
    return geometryFor(document, graphId).filter((item) => {
      if (item.kind === "nodes")
        return Object.hasOwn(def?.nodes ?? {}, item.id);
      if (item.kind === "reroutes")
        return Object.hasOwn(def?.reroutes ?? {}, item.id);
      if (item.kind === "groups")
        return Object.hasOwn(view?.groups ?? {}, item.id);
      return (
        def?.boundary !== undefined &&
        (item.id === "inputs" || item.id === "outputs")
      );
    });
  };
  const canInspectGraphDirectly =
    (beforeView?.groupMembership !== undefined || !authored) &&
    beforeDef !== undefined &&
    afterDef !== undefined;

  let oldIds: Set<string>;
  let geometry: readonly GroupItemGeometry[];
  let previous: GroupMembership;

  if (canInspectGraphDirectly) {
    const directIds = (
      def: NonNullable<typeof beforeDef>,
      view: WorkflowDocument["view"]["graphs"][string] | undefined,
    ): Record<keyof GroupMembership, Set<string>> => ({
      nodes: new Set(Object.keys(def.nodes)),
      reroutes: new Set(Object.keys(def.reroutes)),
      groups: new Set(Object.keys(view?.groups ?? {})),
      boundary: new Set(def.boundary ? ["inputs", "outputs"] : []),
    });
    const oldLive = directIds(beforeDef, beforeView);
    const live = directIds(afterDef, afterView);
    previous =
      afterView?.groupMembership ??
      beforeView?.groupMembership ??
      initialGroupMembership(geometryInGraph(before));
    const anyCreated =
      !authored &&
      kinds.some((kind) =>
        [...live[kind]].some((id) => !oldLive[kind].has(id)),
      );
    const anyMoved = kinds.some((kind) => moved[kind].size > 0);
    if (!anyCreated && !drawsGroup && !anyMoved) {
      const membership = empty();
      for (const kind of kinds) {
        for (const [id, parent] of Object.entries(previous[kind])) {
          if (live[kind].has(id) && live.groups.has(parent))
            membership[kind][id] = parent;
        }
      }
      return membership;
    }
    oldIds = new Set(
      kinds.flatMap((kind) => [...oldLive[kind]].map((id) => `${kind}:${id}`)),
    );
    const reroutesPositioned = [...moved.reroutes].every(
      (id) => afterView?.reroutes?.[id]?.position !== undefined,
    );
    if (
      !anyCreated &&
      !drawsGroup &&
      moved.nodes.size === 0 &&
      moved.boundary.size === 0 &&
      reroutesPositioned
    ) {
      geometry = [
        ...[...live.nodes].map((id) => ({
          kind: "nodes" as const,
          id,
          x: 0,
          y: 0,
          width: 0,
          height: 0,
        })),
        ...[...live.reroutes].map((id) => {
          const pos = afterView?.reroutes?.[id]?.position ?? { x: 0, y: 0 };
          return {
            kind: "reroutes" as const,
            id,
            x: pos.x,
            y: pos.y,
            width: 0,
            height: 0,
          };
        }),
        ...[...live.boundary].map((id) => ({
          kind: "boundary" as const,
          id,
          x: 0,
          y: 0,
          width: 0,
          height: 0,
        })),
        ...Object.entries(afterView?.groups ?? {}).map(([id, group]) => ({
          kind: "groups" as const,
          id,
          x: group.bounds.x,
          y: group.bounds.y,
          width: group.bounds.width,
          height: group.bounds.height,
        })),
      ];
    } else {
      geometry = geometryInGraph(after);
    }
  } else {
    const oldGeometry = geometryInGraph(before);
    geometry = geometryInGraph(after);
    const baseline =
      before.view.graphs[graphId]?.groupMembership ??
      initialGroupMembership(oldGeometry);
    const supplied = after.view.graphs[graphId]?.groupMembership;
    previous =
      supplied === undefined
        ? baseline
        : before.view.graphs[graphId]?.groupMembership !== undefined
          ? supplied
          : {
              nodes: { ...baseline.nodes, ...supplied.nodes },
              reroutes: { ...baseline.reroutes, ...supplied.reroutes },
              groups: { ...baseline.groups, ...supplied.groups },
              boundary: { ...baseline.boundary, ...supplied.boundary },
            };
    oldIds = new Set(oldGeometry.map((item) => `${item.kind}:${item.id}`));
  }

  const membership = empty();
  const live = Object.fromEntries(
    kinds.map((kind) => [
      kind,
      new Set(
        geometry.filter((item) => item.kind === kind).map((item) => item.id),
      ),
    ]),
  ) as Record<keyof GroupMembership, Set<string>>;
  for (const kind of kinds) {
    for (const [id, parent] of Object.entries(previous[kind])) {
      if (live[kind].has(id) && live.groups.has(parent))
        membership[kind][id] = parent;
    }
  }
  const createdGroups = geometry.filter(
    (item) => item.kind === "groups" && !oldIds.has(`groups:${item.id}`),
  );
  for (const item of [...geometry].sort(
    (a, b) => Number(b.kind === "groups") - Number(a.kind === "groups"),
  )) {
    const created = !authored && !oldIds.has(`${item.kind}:${item.id}`);
    const carried = [...moved.groups].some((group) =>
      belongsToGroup(previous, item.kind, item.id, group),
    );
    if (!created && !moved[item.kind].has(item.id)) {
      if (!authored && drawsGroup) {
        const wrapper = containingGroup(item, createdGroups, membership);
        const parent = membership[item.kind][item.id];
        if (
          wrapper !== undefined &&
          !(
            parent !== undefined &&
            belongsToGroup(membership, "groups", parent, wrapper)
          )
        )
          membership[item.kind][item.id] = wrapper;
      }
      continue;
    }
    if (carried) continue;
    delete membership[item.kind][item.id];
    const parent = containingGroup(item, geometry, membership);
    if (parent !== undefined) membership[item.kind][item.id] = parent;
  }
  return membership;
}

/** Apply creation/drop intentions without adopting items covered by container movement. */
export function groupMembershipAfter(
  before: WorkflowDocument,
  after: WorkflowDocument,
  graphId: string,
  invocation: CommandInvocation,
  geometryFor: GroupGeometryResolver,
): GroupMembership {
  const afterView = after.view.graphs[graphId];
  const afterGroups = afterView?.groups ?? {};
  const afterGroupEntries = Object.entries(afterGroups);
  // No surviving container can own an item, regardless of its measured bounds.
  if (afterGroupEntries.length === 0) return empty();

  const beforeDef = before.graphs[graphId];
  const afterDef = after.graphs[graphId];
  const beforeView = before.view.graphs[graphId];
  const authored =
    afterView?.groupMembership !== undefined &&
    afterView.groupMembership !== beforeView?.groupMembership;
  const canInspectGraphDirectly =
    (beforeView?.groupMembership !== undefined || !authored) &&
    beforeDef !== undefined &&
    afterDef !== undefined;

  if (!canInspectGraphDirectly) {
    return groupMembershipAfterFull(
      before,
      after,
      graphId,
      invocation,
      (doc, id) => geometryFor(doc, id),
    );
  }

  const spyFullCache =
    comparing && geometryFor.length < 3
      ? new Map<WorkflowDocument, readonly GroupItemGeometry[]>()
      : undefined;
  const askGeometry = (
    document: WorkflowDocument,
    only: GroupGeometryRequest,
  ): ReadonlyMap<string, GroupItemGeometry> => {
    const def = document.graphs[graphId];
    const view = document.view.graphs[graphId];
    const items = geometryFor(document, graphId, only);
    spyFullCache?.set(document, items);
    const byKey = new Map<string, GroupItemGeometry>();
    for (const item of items) {
      if (item.kind === "nodes") {
        if (
          only.nodes?.has(item.id) &&
          Object.hasOwn(def?.nodes ?? {}, item.id)
        )
          byKey.set(`nodes:${item.id}`, item);
      } else if (item.kind === "reroutes") {
        if (
          only.reroutes?.has(item.id) &&
          Object.hasOwn(def?.reroutes ?? {}, item.id)
        )
          byKey.set(`reroutes:${item.id}`, item);
      } else if (item.kind === "boundary") {
        if (
          only.boundary?.has(item.id) &&
          def?.boundary !== undefined &&
          (item.id === "inputs" || item.id === "outputs")
        ) {
          byKey.set(`boundary:${item.id}`, item);
        }
      } else if (Object.hasOwn(view?.groups ?? {}, item.id)) {
        byKey.set(`groups:${item.id}`, item);
      }
    }
    return byKey;
  };

  const { moved, drawsGroup } = collectGroupEditCommands(invocation, graphId);
  const beforeGroups = beforeView?.groups ?? {};

  let previous: GroupMembership;
  if (afterView?.groupMembership !== undefined) {
    previous = afterView.groupMembership;
  } else if (beforeView?.groupMembership !== undefined) {
    previous = beforeView.groupMembership;
  } else {
    const beforeGroupEntries = Object.entries(beforeGroups);
    if (beforeGroupEntries.length === 0) {
      previous = empty();
    } else {
      const beforeGroupGeometries: GroupItemGeometry[] = beforeGroupEntries.map(
        ([id, group]) => ({
          kind: "groups",
          id,
          x: group.bounds.x,
          y: group.bounds.y,
          width: group.bounds.width,
          height: group.bounds.height,
        }),
      );
      const beforeEnvelope = groupEnvelopeOf(beforeGroupGeometries);
      const neededNodes = new Set<string>();
      const beforeViewNodes = beforeView?.nodes ?? {};
      for (const id of Object.keys(beforeDef.nodes)) {
        const nv = beforeViewNodes[id];
        const pos = nv?.position;
        if (
          pos === undefined ||
          (nv?.frame?.open === true && nv.collapsed !== true) ||
          pointCouldFitInGroups(
            pos.x,
            pos.y,
            beforeGroupGeometries,
            beforeEnvelope,
          )
        ) {
          neededNodes.add(id);
        }
      }
      const positionedReroutes: GroupItemGeometry[] = [];
      const neededReroutes = new Set<string>();
      const beforeViewReroutes = beforeView?.reroutes ?? {};
      for (const id of Object.keys(beforeDef.reroutes)) {
        const pos = beforeViewReroutes[id]?.position;
        if (pos !== undefined) {
          if (
            pointCouldFitInGroups(
              pos.x,
              pos.y,
              beforeGroupGeometries,
              beforeEnvelope,
            )
          ) {
            positionedReroutes.push({
              kind: "reroutes",
              id,
              x: pos.x,
              y: pos.y,
              width: 0,
              height: 0,
            });
          }
        } else {
          neededReroutes.add(id);
        }
      }
      const neededBoundary = new Set<string>();
      if (beforeDef.boundary !== undefined) {
        neededBoundary.add("inputs");
        neededBoundary.add("outputs");
      }
      const measuredBefore =
        neededNodes.size > 0 ||
        neededReroutes.size > 0 ||
        neededBoundary.size > 0
          ? askGeometry(before, {
              nodes: neededNodes,
              reroutes: neededReroutes,
              boundary: neededBoundary,
            })
          : undefined;
      const items: GroupItemGeometry[] = [
        ...beforeGroupGeometries,
        ...positionedReroutes,
      ];
      if (measuredBefore !== undefined) {
        for (const id of neededNodes) {
          const item = measuredBefore.get(`nodes:${id}`);
          if (item !== undefined) items.push(item);
        }
        for (const id of neededReroutes) {
          const item = measuredBefore.get(`reroutes:${id}`);
          if (item !== undefined) items.push(item);
        }
        for (const id of neededBoundary) {
          const item = measuredBefore.get(`boundary:${id}`);
          if (item !== undefined) items.push(item);
        }
      }
      previous = initialGroupMembership(items);
    }
  }

  const hasInAfter = (kind: keyof GroupMembership, id: string): boolean => {
    if (kind === "nodes") return Object.hasOwn(afterDef.nodes, id);
    if (kind === "reroutes") return Object.hasOwn(afterDef.reroutes, id);
    if (kind === "groups") return Object.hasOwn(afterGroups, id);
    return (
      afterDef.boundary !== undefined && (id === "inputs" || id === "outputs")
    );
  };

  const createdNodes: string[] = [];
  if (!authored && afterDef.nodes !== beforeDef.nodes) {
    for (const id of Object.keys(afterDef.nodes)) {
      if (!Object.hasOwn(beforeDef.nodes, id)) createdNodes.push(id);
    }
  }
  const createdReroutes: string[] = [];
  if (!authored && afterDef.reroutes !== beforeDef.reroutes) {
    for (const id of Object.keys(afterDef.reroutes)) {
      if (!Object.hasOwn(beforeDef.reroutes, id)) createdReroutes.push(id);
    }
  }
  const newGroupIds: string[] = [];
  if (afterGroups !== beforeGroups) {
    for (const [id] of afterGroupEntries) {
      if (!Object.hasOwn(beforeGroups, id)) newGroupIds.push(id);
    }
  }
  const createdBoundary: string[] = [];
  if (
    !authored &&
    afterDef.boundary !== undefined &&
    beforeDef.boundary === undefined
  ) {
    createdBoundary.push("inputs", "outputs");
  }

  const anyCreated =
    !authored &&
    (createdNodes.length > 0 ||
      createdReroutes.length > 0 ||
      newGroupIds.length > 0 ||
      createdBoundary.length > 0);
  const anyMoved = kinds.some((kind) => moved[kind].size > 0);

  const membership = empty();
  for (const kind of kinds) {
    for (const [id, parent] of Object.entries(previous[kind])) {
      if (hasInAfter(kind, id) && Object.hasOwn(afterGroups, parent))
        membership[kind][id] = parent;
    }
  }

  const verifyAndReturn = (result: GroupMembership): GroupMembership => {
    if (comparing) {
      const full = uncounted(() =>
        groupMembershipAfterFull(
          before,
          after,
          graphId,
          invocation,
          (doc, id) => spyFullCache?.get(doc) ?? geometryFor(doc, id),
        ),
      );
      if (!sameMembership(result, full)) {
        throw new Error(
          `Incremental group membership differs for graph '${graphId}'`,
        );
      }
    }
    return result;
  };

  if (!anyCreated && !drawsGroup && !anyMoved)
    return verifyAndReturn(membership);

  const afterGroupGeometries: GroupItemGeometry[] = afterGroupEntries.map(
    ([id, group]) => ({
      kind: "groups",
      id,
      x: group.bounds.x,
      y: group.bounds.y,
      width: group.bounds.width,
      height: group.bounds.height,
    }),
  );
  const afterEnvelope = groupEnvelopeOf(afterGroupGeometries);
  const newGroupSet = new Set(newGroupIds);
  const createdGroupGeometries =
    newGroupIds.length === 0
      ? []
      : afterGroupGeometries.filter((g) => newGroupSet.has(g.id));
  const createdEnvelope = groupEnvelopeOf(createdGroupGeometries);

  const isCarried = (kind: keyof GroupMembership, id: string): boolean =>
    moved.groups.size > 0 &&
    [...moved.groups].some((group) =>
      belongsToGroup(previous, kind, id, group),
    );

  for (const item of afterGroupGeometries) {
    const created = !authored && newGroupSet.has(item.id);
    const carried = isCarried("groups", item.id);
    if (!created && !moved.groups.has(item.id)) {
      if (!authored && drawsGroup && createdGroupGeometries.length > 0) {
        const wrapper = containingGroup(
          item,
          createdGroupGeometries,
          membership,
        );
        const parent = membership.groups[item.id];
        // A wrapper around a group keeps that group's children beneath it.
        if (
          wrapper !== undefined &&
          !(
            parent !== undefined &&
            belongsToGroup(membership, "groups", parent, wrapper)
          )
        )
          membership.groups[item.id] = wrapper;
      }
      continue;
    }
    if (carried) continue;
    delete membership.groups[item.id];
    const parent = containingGroup(item, afterGroupGeometries, membership);
    if (parent !== undefined) membership.groups[item.id] = parent;
  }

  const afterViewNodes = afterView?.nodes ?? {};
  const afterViewReroutes = afterView?.reroutes ?? {};
  const neededNodes = new Set<string>();
  const neededReroutes = new Set<string>();
  const neededBoundary = new Set<string>();

  const changedNodeSet = new Set<string>(createdNodes);
  for (const id of moved.nodes)
    if (Object.hasOwn(afterDef.nodes, id)) changedNodeSet.add(id);
  const recomputeNodes: string[] = [];
  for (const id of changedNodeSet) {
    if (isCarried("nodes", id)) continue;
    recomputeNodes.push(id);
    const nv = afterViewNodes[id];
    const pos = nv?.position;
    if (
      pos === undefined ||
      (nv?.frame?.open === true && nv.collapsed !== true) ||
      pointCouldFitInGroups(pos.x, pos.y, afterGroupGeometries, afterEnvelope)
    ) {
      neededNodes.add(id);
    }
  }

  const changedRerouteSet = new Set<string>(createdReroutes);
  for (const id of moved.reroutes)
    if (Object.hasOwn(afterDef.reroutes, id)) changedRerouteSet.add(id);
  const recomputeReroutes: string[] = [];
  for (const id of changedRerouteSet) {
    if (isCarried("reroutes", id)) continue;
    recomputeReroutes.push(id);
    if (afterViewReroutes[id]?.position === undefined) neededReroutes.add(id);
  }

  const changedBoundarySet = new Set<string>(createdBoundary);
  for (const id of moved.boundary)
    if (hasInAfter("boundary", id)) changedBoundarySet.add(id);
  const recomputeBoundary: string[] = [];
  for (const id of changedBoundarySet) {
    if (isCarried("boundary", id)) continue;
    recomputeBoundary.push(id);
    neededBoundary.add(id);
  }

  const wrapNodes: string[] = [];
  const wrapPositionedReroutes: GroupItemGeometry[] = [];
  const wrapUnpositionedReroutes: string[] = [];
  const wrapBoundary: string[] = [];
  if (!authored && drawsGroup && createdGroupGeometries.length > 0) {
    for (const id of Object.keys(afterDef.nodes)) {
      if (changedNodeSet.has(id)) continue;
      const nv = afterViewNodes[id];
      const pos = nv?.position;
      if (
        pos === undefined ||
        (nv?.frame?.open === true && nv.collapsed !== true) ||
        pointCouldFitInGroups(
          pos.x,
          pos.y,
          createdGroupGeometries,
          createdEnvelope,
        )
      ) {
        wrapNodes.push(id);
        neededNodes.add(id);
      }
    }
    for (const id of Object.keys(afterDef.reroutes)) {
      if (changedRerouteSet.has(id)) continue;
      const pos = afterViewReroutes[id]?.position;
      if (pos !== undefined) {
        if (
          pointCouldFitInGroups(
            pos.x,
            pos.y,
            createdGroupGeometries,
            createdEnvelope,
          )
        ) {
          wrapPositionedReroutes.push({
            kind: "reroutes",
            id,
            x: pos.x,
            y: pos.y,
            width: 0,
            height: 0,
          });
        }
      } else {
        wrapUnpositionedReroutes.push(id);
        neededReroutes.add(id);
      }
    }
    if (afterDef.boundary !== undefined) {
      for (const side of ["inputs", "outputs"] as const) {
        if (changedBoundarySet.has(side)) continue;
        wrapBoundary.push(side);
        neededBoundary.add(side);
      }
    }
  }

  const measuredAfter =
    neededNodes.size > 0 || neededReroutes.size > 0 || neededBoundary.size > 0
      ? askGeometry(after, {
          nodes: neededNodes,
          reroutes: neededReroutes,
          boundary: neededBoundary,
        })
      : undefined;

  for (const id of recomputeNodes) {
    delete membership.nodes[id];
    const item = measuredAfter?.get(`nodes:${id}`);
    if (item === undefined) continue;
    const parent = containingGroup(item, afterGroupGeometries, membership);
    if (parent !== undefined) membership.nodes[id] = parent;
  }

  for (const id of recomputeReroutes) {
    delete membership.reroutes[id];
    const pos = afterViewReroutes[id]?.position;
    const item: GroupItemGeometry | undefined =
      pos !== undefined
        ? { kind: "reroutes", id, x: pos.x, y: pos.y, width: 0, height: 0 }
        : measuredAfter?.get(`reroutes:${id}`);
    if (item === undefined) continue;
    const parent = containingGroup(item, afterGroupGeometries, membership);
    if (parent !== undefined) membership.reroutes[id] = parent;
  }

  for (const id of recomputeBoundary) {
    delete membership.boundary[id];
    const item = measuredAfter?.get(`boundary:${id}`);
    if (item === undefined) continue;
    const parent = containingGroup(item, afterGroupGeometries, membership);
    if (parent !== undefined) membership.boundary[id] = parent;
  }

  if (!authored && drawsGroup && createdGroupGeometries.length > 0) {
    const applyWrap = (item: GroupItemGeometry | undefined): void => {
      if (item === undefined) return;
      const wrapper = containingGroup(item, createdGroupGeometries, membership);
      const parent = membership[item.kind][item.id];
      if (
        wrapper !== undefined &&
        !(
          parent !== undefined &&
          belongsToGroup(membership, "groups", parent, wrapper)
        )
      )
        membership[item.kind][item.id] = wrapper;
    };
    for (const id of wrapNodes) applyWrap(measuredAfter?.get(`nodes:${id}`));
    for (const item of wrapPositionedReroutes) applyWrap(item);
    for (const id of wrapUnpositionedReroutes)
      applyWrap(measuredAfter?.get(`reroutes:${id}`));
    for (const id of wrapBoundary)
      applyWrap(measuredAfter?.get(`boundary:${id}`));
  }

  return verifyAndReturn(membership);
}
