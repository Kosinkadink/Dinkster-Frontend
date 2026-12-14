import {
  boundaryItems,
  buildGraphConnectivity,
  documentNodeResolver,
  effectiveOccurrenceTopology,
  elaborateInterface,
  elabInputsOf,
  elabOutputsOf,
  isPortEndpoint,
  jsonSameValue,
  occurrenceDynamicView,
  replayHistoryOps,
  resolveOccurrenceLinkEndpoint,
  type GraphDef,
  type HistorySnapshot,
  type HistorySnapshotRecord,
  type Json,
  type JsonObject,
  type NodeSchema,
  type LinkEndpoint,
  type NodeId,
  type PatchOp,
  type SchemaResolver,
  type WorkflowDocument,
} from "@dinkster/core";
import type {
  Adjustment,
  AdjustmentNotice,
  AdjustmentNoticeState,
} from "./app-state.js";

export interface AdjustmentNoticeInput {
  readonly document: WorkflowDocument;
  readonly history: HistorySnapshot;
  readonly notice: AdjustmentNotice;
  readonly revision: number;
  readonly schemas: ReadonlyMap<string, NodeSchema>;
  readonly authoritativeSchemas?: boolean;
  readonly editorRoles: ReadonlyMap<string, NodeSchema>;
  readonly schemasAvailable: boolean;
  readonly typeAcceptance: ReturnType<
    NonNullable<SchemaResolver["typeAcceptance"]>
  >;
}

/** Eligibility is advisory; Undo and Redo validate the live document again on click. */
export function adjustmentNoticeStatus(
  input: AdjustmentNoticeInput,
): AdjustmentNoticeState {
  if (input.notice.refusedAt === input.revision) return "refused";
  if (
    holdsRecorded(
      input.document,
      input.notice.undone?.redo ??
        input.notice.records.flatMap((record) => record.forward),
    )
  )
    return "undone";
  const replay = adjustmentUndoReplay(
    input.document,
    input.history,
    input.notice,
  );
  if (replay === undefined) return "refused";
  const resolve = Object.assign((type: string) => input.schemas.get(type), {
    typeAcceptance: () => input.typeAcceptance,
    forEditorRole: (role: string) => input.editorRoles.get(role),
  });
  try {
    return adjustmentWiresSurvive(
      input.document,
      input.notice,
      replay.restored,
      resolve,
      input.schemasAvailable,
    )
      ? "ready"
      : "refused";
  } catch {
    return "refused";
  }
}

export const holdsRecorded = (
  document: WorkflowDocument,
  ops: readonly PatchOp[],
): boolean => {
  try {
    return (
      replayHistoryOps(document, ops, { requireRecordedValues: true }).stale ===
      undefined
    );
  } catch {
    return false;
  }
};

export const pathsOverlap = (
  a: readonly (string | number)[],
  b: readonly (string | number)[],
): boolean =>
  a
    .slice(0, Math.min(a.length, b.length))
    .every((segment, index) => segment === b[index]);

/** The nodes a recorded op belongs to: the node itself, its view entry, or both ends of a link. */
const opNodeKeys = (op: PatchOp): readonly string[] => {
  const path = op.path;
  if (path[0] === "graphs" && path[2] === "nodes" && path.length >= 4)
    return [`${path[1]}/${path[3]}`];
  if (
    path[0] === "view" &&
    path[1] === "graphs" &&
    path[3] === "nodes" &&
    path.length >= 5
  )
    return [`${path[2]}/${path[4]}`];
  if (path[0] !== "graphs" || path[2] !== "links" || path.length < 4) return [];
  const ends = new Set<string>();
  const collect = (value: Json | undefined): void => {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      return;
    const object = value as JsonObject;
    if (typeof object["node"] === "string")
      ends.add(`${path[1]}/${object["node"]}`);
    collect(object["from"]);
    collect(object["to"]);
  };
  if (op.op !== "remove") collect(op.value);
  if (op.op !== "add") collect(op.oldValue);
  return [...ends];
};

/** Split whole dynamic replacements so each removed choice can be restored alone. */
const splitDynamicOps = (ops: readonly PatchOp[]): readonly PatchOp[] =>
  ops.flatMap((op): readonly PatchOp[] => {
    const path = op.path;
    if (
      op.op !== "replace" ||
      path.length !== 5 ||
      path[0] !== "graphs" ||
      path[2] !== "nodes" ||
      path[4] !== "dynamic"
    )
      return [op];
    const isObject = (value: Json): value is JsonObject =>
      typeof value === "object" && value !== null && !Array.isArray(value);
    const before = op.oldValue;
    const after = op.value;
    if (!isObject(before) || !isObject(after)) return [op];
    return [
      ...new Set([...Object.keys(before), ...Object.keys(after)]),
    ].flatMap((key): readonly PatchOp[] => {
      const old = before[key];
      const value = after[key];
      const at = [...path, key];
      if (jsonSameValue(old, value)) return [];
      if (old === undefined) return [{ op: "add", path: at, value: value! }];
      if (value === undefined)
        return [{ op: "remove", path: at, oldValue: old }];
      return [{ op: "replace", path: at, value, oldValue: old }];
    });
  });

/** Corrected numbers and removed choices are restored per field; replaced nodes stay whole. */
export const adjustmentKeys = (
  op: PatchOp,
  kind: Adjustment["kind"],
): readonly string[] => {
  const path = op.path;
  if (
    kind === "numberOutsideLimits" &&
    path[0] === "graphs" &&
    path[2] === "nodes" &&
    path[4] === "values" &&
    path.length === 6
  )
    return [`${path[1]}/${path[3]}#values.${path[5]}`];
  if (
    kind === "removedChoice" &&
    path[0] === "graphs" &&
    path[2] === "nodes" &&
    path[4] === "dynamic" &&
    path.length >= 6
  )
    return [`${path[1]}/${path[3]}#${path[5]}`];
  return opNodeKeys(op);
};

interface CachedNoticeRecords {
  readonly inverseTemplate: readonly {
    readonly op: PatchOp;
    readonly keys: readonly string[];
  }[];
  readonly recorded: readonly PatchOp[];
  readonly matchesRecord: WeakMap<HistorySnapshotRecord, boolean>;
}
const cachedNoticeRecords = new WeakMap<
  AdjustmentNotice,
  CachedNoticeRecords
>();

function prepareNoticeRecords(notice: AdjustmentNotice): CachedNoticeRecords {
  const existing = cachedNoticeRecords.get(notice);
  if (existing !== undefined) return existing;
  const split = (ops: readonly PatchOp[], index: number) =>
    notice.recordKinds[index] === "removedChoice" ? splitDynamicOps(ops) : ops;
  const inverseTemplate = notice.records
    .map((record, index) =>
      split(record.inverse, index).map((op) => ({
        op,
        keys: adjustmentKeys(op, notice.recordKinds[index]!).map((key) =>
          notice.recordKinds[index] === "numberOutsideLimits"
            ? `${index}:${key}`
            : key,
        ),
      })),
    )
    .reverse()
    .flat();
  const recorded = notice.records.flatMap((record, index) => [
    ...record.forward,
    ...record.inverse,
    ...split(record.forward, index),
    ...split(record.inverse, index),
  ]);
  const prepared: CachedNoticeRecords = {
    inverseTemplate,
    recorded,
    matchesRecord: new WeakMap(),
  };
  cachedNoticeRecords.set(notice, prepared);
  return prepared;
}

/** Replay only recorded changes, preserving later personal edits and refusing foreign edits. */
export function adjustmentUndoReplay(
  document: WorkflowDocument,
  history: HistorySnapshot,
  notice: AdjustmentNotice,
):
  | {
      readonly ops: readonly PatchOp[];
      readonly kept: number;
      readonly restored: WorkflowDocument;
    }
  | undefined {
  const prepared = prepareNoticeRecords(notice);
  const inverse = [...prepared.inverseTemplate];
  // Compare whole forward records: a user's edit can equal a later correction's inverse.
  const isNoticeRecord = (record: HistorySnapshotRecord): boolean => {
    const cached = prepared.matchesRecord.get(record);
    if (cached !== undefined) return cached;
    const matched = notice.records.some(
      (candidate) =>
        record.forward === candidate.forward ||
        jsonSameValue(
          record.forward as unknown as Json,
          candidate.forward as unknown as Json,
        ),
    );
    prepared.matchesRecord.set(record, matched);
    return matched;
  };
  const numericOwn = history.undo
    .filter((record) => !isNoticeRecord(record))
    .flatMap((record) => record.forward);
  const own = numericOwn.filter(
    (op) =>
      !prepared.recorded.some((candidate) =>
        jsonSameValue(op as unknown as Json, candidate as unknown as Json),
      ),
  );
  const kept = new Set<string>();
  for (;;) {
    const ops = inverse
      .filter((entry) => !entry.keys.some((key) => kept.has(key)))
      .map((entry) => entry.op);
    let replay: ReturnType<typeof replayHistoryOps>;
    try {
      replay = replayHistoryOps(document, ops, { requireRecordedValues: true });
    } catch {
      return undefined;
    }
    const stale = replay.stale;
    if (stale === undefined)
      return ops.length === 0 && kept.size === 0
        ? undefined
        : {
            ops,
            restored: replay.doc,
            kept: [...kept].filter((key) =>
              notice.adjustments.some((adjustment) =>
                adjustment.kind === "numberOutsideLimits"
                  ? key.endsWith(
                      `:${adjustment.numberCauses![0]!.owner.graphId}/${adjustment.numberCauses![0]!.owner.nodeId}#values.${adjustment.numberCauses![0]!.owner.valueKey}`,
                    )
                  : key === `${adjustment.graphId}/${adjustment.nodeId}`
                    ? adjustment.kind === "replaced"
                    : key.startsWith(
                        `${adjustment.graphId}/${adjustment.nodeId}#`,
                      ),
              ),
            ).length,
          };
    const keys = inverse.find((entry) => entry.op === stale)?.keys ?? [];
    const edits = keys.some((key) => key.includes("#values."))
      ? numericOwn
      : own;
    if (
      keys.length === 0 ||
      keys.every((key) => kept.has(key)) ||
      !edits.some((op) => pathsOverlap(op.path, stale.path))
    )
      return undefined;
    // A later move keeps the person's position without keeping the replacement itself.
    if (stale.path[0] === "view" && stale.path[5] === "position") {
      inverse.splice(
        inverse.findIndex((entry) => entry.op === stale),
        1,
      );
      continue;
    }
    for (const key of keys) kept.add(key);
  }
}

/** Connected addresses, keeping input ports, output ports and widget taps distinct. */
type Attachments = ReadonlyMap<
  string,
  readonly [NodeId, string, "input" | "output" | "tap" | "construct"]
>;
const attachmentsByGraph = new WeakMap<GraphDef, Attachments>();
const graphAttachments = (graph: GraphDef): Attachments => {
  const known = attachmentsByGraph.get(graph);
  if (known !== undefined) return known;
  const ends = new Map<
    string,
    readonly [NodeId, string, "input" | "output" | "tap" | "construct"]
  >();
  const add = (
    node: NodeId,
    port: string,
    kind: "input" | "output" | "tap" | "construct",
  ): void => {
    const end = [node, port, kind] as const;
    ends.set(JSON.stringify(end), end);
  };
  const endpoint = (end: LinkEndpoint, side: "input" | "output"): void => {
    if ("node" in end)
      add(
        end.node,
        "tap" in end ? end.tap : end.port,
        "tap" in end ? "tap" : side,
      );
  };
  for (const link of Object.values(graph.links)) {
    endpoint(link.from, "output");
    endpoint(link.to, "input");
  }
  for (const net of Object.values(graph.nets)) {
    endpoint(net.source, "output");
    for (const sink of net.sinks) endpoint(sink, "input");
  }
  for (const side of ["inputs", "outputs"] as const)
    for (const item of boundaryItems(graph.boundary, side)) {
      for (const binding of [item.binds, ...(item.alsoBinds ?? [])]) {
        if (binding.kind === "widgetTap") add(binding.node, binding.tap, "tap");
        else if (binding.kind === "construct")
          add(binding.node, binding.port, "construct");
        else if (binding.kind === "port")
          add(
            binding.node,
            binding.port,
            side === "inputs" ? "input" : "output",
          );
      }
    }
  attachmentsByGraph.set(graph, ends);
  return ends;
};

/** A new connection must still have its address after restoring the old node. */
export function adjustmentWiresSurvive(
  document: WorkflowDocument,
  notice: AdjustmentNotice,
  restored: WorkflowDocument,
  rawResolve: SchemaResolver,
  schemasAvailable: boolean,
): boolean {
  const resolve = schemasAvailable
    ? documentNodeResolver(restored, rawResolve)
    : undefined;
  for (const graph of Object.values(restored.graphs)) {
    const current = document.graphs[graph.id];
    if (current === undefined || current === graph) continue;
    const currentEnds = graphAttachments(current);
    const connected = buildGraphConnectivity(graph);
    for (const [key, [id, port, kind]] of graphAttachments(graph)) {
      const node = graph.nodes[id];
      if (node === current.nodes[id] || !currentEnds.has(key)) continue;
      if (node === undefined) return false;
      const schema = resolve?.(graph.id, node);
      if (schema === undefined) {
        // An unavailable old schema can only vouch for addresses already
        // connected before the first adjustment to this node.
        const before = notice.records.find((record) =>
          record.forward.some(
            (op) =>
              op.path[0] === "graphs" &&
              op.path[1] === graph.id &&
              op.path[2] === "nodes" &&
              op.path[3] === id,
          ),
        )?.before.graphs[graph.id];
        if (before === undefined || !graphAttachments(before).has(key))
          return false;
        continue;
      }
      const elaborated = elaborateInterface(schema, node, connected(id));
      const supported =
        kind === "construct"
          ? elaborated.constructs.includes(port)
          : kind === "output"
            ? elabOutputsOf(elaborated).some((row) => row.address.port === port)
            : elabInputsOf(elaborated).some(
                (row) =>
                  row.address.port === port &&
                  (kind !== "tap" || row.spec.widget !== undefined),
              );
      if (!supported) return false;
    }
  }
  for (const [key, topology] of Object.entries(
    restored.occurrenceTopologies ?? {},
  )) {
    const current = document.occurrenceTopologies?.[key];
    if (current === undefined) continue;
    const effective = effectiveOccurrenceTopology(
      restored,
      rawResolve,
      topology.owner,
    );
    for (const [id, link] of Object.entries(topology.links))
      for (const side of ["from", "to"] as const) {
        const previous = current.links[id]?.[side];
        if (
          previous === undefined ||
          !jsonSameValue(
            previous as unknown as Json,
            link[side] as unknown as Json,
          )
        )
          continue;
        const oldEnd = resolveOccurrenceLinkEndpoint(
          document,
          rawResolve,
          current.owner,
          previous,
          side,
        ).endpoint;
        if (oldEnd === undefined) continue;
        const end = resolveOccurrenceLinkEndpoint(
          restored,
          rawResolve,
          topology.owner,
          link[side],
          side,
        ).endpoint;
        // A surviving authored route must still reach the same address.
        if (
          end === undefined ||
          end.graphId !== oldEnd.graphId ||
          JSON.stringify(end.instancePath) !==
            JSON.stringify(oldEnd.instancePath) ||
          !jsonSameValue(
            end.endpoint as unknown as Json,
            oldEnd.endpoint as unknown as Json,
          )
        )
          return false;
        if (!("node" in end.endpoint)) continue;
        const graph = restored.graphs[end.graphId];
        const node = graph?.nodes[end.endpoint.node];
        if (
          node === undefined &&
          document.graphs[end.graphId]?.nodes[end.endpoint.node] === undefined
        )
          continue;
        if (graph === undefined || node === undefined) return false;
        const view = occurrenceDynamicView(
          restored,
          rawResolve,
          end.instancePath,
        );
        const oldView = occurrenceDynamicView(
          document,
          rawResolve,
          oldEnd.instancePath,
        );
        if (
          node === document.graphs[graph.id]?.nodes[node.id] &&
          jsonSameValue(
            (view.dynamic.get(node.id) ?? node.dynamic ?? {}) as Json,
            (oldView.dynamic.get(node.id) ?? node.dynamic ?? {}) as Json,
          ) &&
          jsonSameValue(
            (view.values.get(node.id) ?? node.values) as Json,
            (oldView.values.get(node.id) ?? node.values) as Json,
          )
        )
          continue;
        const schema = resolve?.(graph.id, node);
        if (schema === undefined) {
          const before = notice.records.find((record) =>
            record.forward.some(
              (op) =>
                op.path[0] === "graphs" &&
                op.path[1] === graph.id &&
                op.path[2] === "nodes" &&
                op.path[3] === node.id,
            ),
          )?.before;
          const original =
            before &&
            Object.values(before.occurrenceTopologies?.[key]?.links ?? {}).some(
              (candidate) => {
                const originalEnd = resolveOccurrenceLinkEndpoint(
                  before,
                  rawResolve,
                  topology.owner,
                  candidate[side],
                  side,
                ).endpoint;
                return (
                  originalEnd !== undefined &&
                  originalEnd.graphId === end.graphId &&
                  JSON.stringify(originalEnd.instancePath) ===
                    JSON.stringify(end.instancePath) &&
                  jsonSameValue(
                    originalEnd.endpoint as unknown as Json,
                    end.endpoint as unknown as Json,
                  )
                );
              },
            );
          if (!original) return false;
          continue;
        }
        const inputs = new Set(view.inputPorts.get(node.id) ?? []);
        const outputs = new Set<string>();
        for (const candidate of [
          ...effective.links,
          ...effective.projectedParentLinks,
        ]) {
          if (
            candidate.to.graphId === graph.id &&
            isPortEndpoint(candidate.to.endpoint) &&
            candidate.to.endpoint.node === node.id
          )
            inputs.add(candidate.to.endpoint.port);
          if (
            candidate.from.graphId === graph.id &&
            "node" in candidate.from.endpoint &&
            candidate.from.endpoint.node === node.id
          )
            outputs.add(
              "tap" in candidate.from.endpoint
                ? candidate.from.endpoint.tap
                : candidate.from.endpoint.port,
            );
        }
        const elaborated = elaborateInterface(
          schema,
          {
            ...node,
            ...(view.dynamic.has(node.id)
              ? { dynamic: view.dynamic.get(node.id)! }
              : {}),
            values: view.values.get(node.id) ?? node.values,
          },
          {
            isInputConnected: (port) => inputs.has(port),
            isOutputConnected: (port) => outputs.has(port),
            inputPorts: () => [...inputs],
            outputPorts: () => [...outputs],
          },
          { promoteGhosts: false, nodeId: node.id },
        );
        const endpoint = end.endpoint;
        const supported =
          "tap" in endpoint
            ? elabInputsOf(elaborated).some(
                (row) =>
                  row.address.port === endpoint.tap &&
                  row.spec.widget !== undefined,
              )
            : side === "from"
              ? elabOutputsOf(elaborated).some(
                  (row) => row.address.port === endpoint.port,
                )
              : elabInputsOf(elaborated).some(
                  (row) =>
                    row.address.port === endpoint.port &&
                    row.spec.socketless !== true,
                );
        if (!supported) return false;
      }
  }
  return true;
}
