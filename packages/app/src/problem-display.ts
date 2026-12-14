import {
  asNodeId,
  boundaryItems,
  buildGraphConnectivity,
  documentResolver,
  diag,
  diagnosticBlocksExecution,
  inputsOf,
  outputsOf,
  parseOccurrenceKey,
  messageName,
  messagePlainText,
  nameList,
  subgraphDefIdOf,
  t,
  tNames,
  type Diagnostic,
  type DiagnosticRef,
  type JsonObject,
  type MessageParts,
  type NodeSchema,
  type Occurrence,
  type WorkflowDocument,
} from "@dinkster/core";
import {
  boundarySceneId,
  outputRowKey,
  structuralEqual,
  type ProblemKind,
  type RowProblemMap,
} from "@dinkster/canvas";
import type { ExecutionState } from "@dinkster/client";

export interface ProblemSchemaRegistry {
  readonly resolve: (type: string) => NodeSchema | undefined;
}

export type NodeProblemKind = ProblemKind;

/** One cause of a problem on a node: one line in its box and one count on its tab. */
export interface NodeProblemLine {
  readonly kind: NodeProblemKind;
  readonly diagnostic: Diagnostic;
  /**
   * The row the problem belongs to: its stored value key, the input's port id
   * when the input has no field, or outputRowKey for an output. Absent for a
   * problem about the node as a whole.
   */
  readonly row?: string;
}

/** Problem lines per node, strongest first; the host orders rows top to bottom. */
export type NodeProblemMap = Readonly<
  Record<string, readonly NodeProblemLine[]>
>;

export { isRepeatOutputTypeProblem } from "./availability-problems.js";

/** An outer wire and its bound inner input can report the same mismatch. */
function hasOuterInputProblem(
  diagnostic: Diagnostic,
  diagnostics: readonly Diagnostic[],
  document: WorkflowDocument,
): boolean {
  const occurrence = diagnostic.anchor?.occurrence;
  const port = diagnostic.anchor?.port?.port;
  if (
    diagnostic.code !== "solve.linkMismatch" ||
    occurrence === undefined ||
    port === undefined ||
    occurrence.instancePath.length === 0 ||
    diagnostic.anchor?.link !== undefined ||
    diagnostic.data?.["sourceNode"] !== occurrence.node ||
    diagnostic.data?.["sourcePort"] !== port
  )
    return false;
  const ownerNode = occurrence.instancePath.at(-1)!;
  const ownerPath = occurrence.instancePath.slice(0, -1);
  const owner = resolveNodeOccurrence(document, {
    instancePath: ownerPath,
    node: ownerNode,
  });
  const child =
    owner === undefined
      ? undefined
      : subgraphDefIdOf(
          document.graphs[owner.graphId]?.nodes[ownerNode]?.type ?? "",
        );
  return boundaryItems(
    child === undefined ? undefined : document.graphs[child]?.boundary,
    "inputs",
  ).some(
    (input) =>
      [input.binds, ...(input.alsoBinds ?? [])].some(
        (binding) =>
          binding?.kind === "port" &&
          binding.node === occurrence.node &&
          binding.port === port,
      ) &&
      diagnostics.some(
        (outer) =>
          outer.code === diagnostic.code &&
          outer.anchor?.port?.node === ownerNode &&
          outer.anchor.port.port === input.id &&
          outer.anchor.occurrence?.instancePath.length === ownerPath.length &&
          outer.anchor.occurrence.instancePath.every(
            (id, index) => id === ownerPath[index],
          ),
      ),
  );
}

export interface ProblemProjection {
  readonly nodes: NodeProblemMap;
  readonly rows: RowProblemMap;
}

/** Obsolete display data is cleaned on open and needs no user action. */
export function isObsoleteLayoutDiagnostic(diagnostic: Diagnostic): boolean {
  return (
    diagnostic.origin === "invariant" &&
    [
      "doc.view.danglingGraph",
      "doc.view.danglingNode",
      "doc.view.danglingReroute",
      "doc.view.danglingNet",
      "doc.view.guideNotCollapsed",
      "doc.view.danglingGroupMember",
    ].includes(diagnostic.code)
  );
}

const cachedExecutionDiagnostics = new WeakMap<
  ExecutionState,
  {
    readonly errors: ExecutionState["errors"];
    readonly warnings: ExecutionState["warnings"];
    readonly diagnostics: readonly Diagnostic[];
  }
>();

/** Run problems share occurrence attribution without making a warning a failed run. */
export function executionProblemDiagnostics(
  execution: ExecutionState,
): readonly Diagnostic[] {
  const cached = cachedExecutionDiagnostics.get(execution);
  if (
    cached !== undefined &&
    cached.errors === execution.errors &&
    cached.warnings === execution.warnings
  ) {
    return cached.diagnostics;
  }
  const diagnostics: readonly Diagnostic[] = [
    ...execution.errors,
    ...(execution.warnings ?? []).flatMap((entry) => {
      if (entry.runtimeNodeId === undefined || entry.code === undefined)
        return [];
      const source =
        execution.artifact?.provenance.toSource[entry.runtimeNodeId];
      return [
        diag("warning", "runtime", `runtime.${entry.code}`, entry.message, {
          anchor: {
            execution: execution.ref,
            ...(source === undefined
              ? {}
              : { occurrence: parseOccurrenceKey(source) }),
          },
          data: { runtimeId: entry.runtimeNodeId },
        }),
      ];
    }),
  ];
  cachedExecutionDiagnostics.set(execution, {
    errors: execution.errors,
    warnings: execution.warnings,
    diagnostics,
  });
  return diagnostics;
}

/** Editing and Run checks share a cause, not necessarily a diagnostic code or display sentence. */
export function uniqueProblemDiagnostics(
  diagnostics: readonly Diagnostic[],
  document?: WorkflowDocument,
): readonly Diagnostic[] {
  const boundaryCause = (d: Diagnostic): string | undefined => {
    if (!d.code.startsWith("boundary.")) return undefined;
    const ref = d.refs?.find(
      (entry) =>
        entry.graphId !== undefined &&
        entry.nodeId !== undefined &&
        entry.portId !== undefined,
    );
    return ref === undefined
      ? undefined
      : JSON.stringify([
          ref.graphId,
          ref.nodeId,
          ref.portId,
          d.code,
          d.data?.["compilerMessage"] ?? d.message,
        ]);
  };
  const blockingBoundaries = new Set(
    diagnostics
      .filter((d) => d.severity === "error")
      .map(boundaryCause)
      .filter((key) => key !== undefined),
  );
  const missingPorts = new Set(
    diagnostics.flatMap((diagnostic) => {
      const direction =
        diagnostic.code === "compile.port.unknownInput"
          ? "input"
          : diagnostic.code === "compile.port.unknownOutput"
            ? "output"
            : undefined;
      const port =
        direction === undefined ? undefined : diagnostic.data?.[direction];
      if (typeof port !== "string") return [];
      return diagnosticNodeTargets(diagnostic, document)
        .filter((target) => target.graphId !== undefined)
        .flatMap((target) => [
          JSON.stringify([target.graphId, target.nodeId, direction, port]),
          JSON.stringify([
            target.graphId,
            target.nodeId,
            direction,
            port,
            target.instancePath,
          ]),
        ]);
    }),
  );
  // The engine repeats graph checks the editor and Run already made; a node
  // the app already reports as unable to run keeps that row, not the engine's.
  const occurrenceKey = (target: DiagnosticNodeTarget): string | undefined =>
    target.instancePath === undefined
      ? undefined
      : JSON.stringify([target.nodeId, target.instancePath]);
  const engineCheck = (d: Diagnostic): boolean =>
    d.origin === "validation" &&
    d.code.startsWith("validation.") &&
    d.anchor?.occurrence !== undefined;
  const blockedNodes = new Set(
    diagnostics
      .filter((d) => d.severity === "error" || diagnosticBlocksExecution(d))
      .filter((d) => !engineCheck(d))
      .flatMap((d) =>
        diagnosticNodeTargets(d, document)
          .map(occurrenceKey)
          .filter((key) => key !== undefined),
      ),
  );
  const boundTwice = diagnostics.some(
    (d) => d.code === "boundary.duplicateBind",
  );
  const notInstalled = new Set(
    diagnostics
      .filter((d) => d.code === "compile.schema.unknown")
      .map((d) => d.data?.["nodeType"]),
  );
  const unconverted = new Set(
    diagnostics
      .filter((d) => d.data?.["conversionDecline"] !== undefined)
      .flatMap((d) =>
        diagnosticNodeTargets(d, document).map((target) =>
          JSON.stringify([target.graphId, target.nodeId]),
        ),
      ),
  );
  const seen = new Set<string>();
  return diagnostics.filter((diagnostic) => {
    if (isObsoleteLayoutDiagnostic(diagnostic)) return false;
    // Run snapshots retain missing-node warnings after Undo restores the node.
    const source =
      diagnostic.code === "boundary.danglingNode" ||
      diagnostic.code === "compile.input.skipped"
        ? diagnostic.data?.["boundarySource"]
        : undefined;
    if (
      document !== undefined &&
      source !== null &&
      typeof source === "object" &&
      !Array.isArray(source) &&
      "graphId" in source &&
      typeof source.graphId === "string" &&
      "nodeId" in source &&
      typeof source.nodeId === "string" &&
      document.graphs[source.graphId]?.nodes[source.nodeId] !== undefined
    )
      return false;
    if (
      engineCheck(diagnostic) &&
      diagnosticNodeTargets(diagnostic, document).some((target) =>
        blockedNodes.has(occurrenceKey(target) ?? ""),
      )
    )
      return false;
    if (
      diagnostic.code === "schema.unresolvedType" &&
      diagnostic.data?.["conversionDecline"] === undefined &&
      notInstalled.has(diagnostic.data?.["nodeType"])
    )
      return false;
    if (
      [
        "compile.schema.unknown",
        "validation.unknown-node-type",
        "import.schema.missing",
        "import.registry.unreachable",
        "import.translation.unmarkedWidgets",
        "import.translation.ambiguous",
      ].includes(diagnostic.code) &&
      diagnosticNodeTargets(diagnostic, document).some((target) =>
        unconverted.has(JSON.stringify([target.graphId, target.nodeId])),
      )
    )
      return false;
    // Only a subgraph row bound twice to the same place makes a route ambiguous; that row says so.
    if (diagnostic.code === "occurrence.topology.routeAmbiguous" && boundTwice)
      return false;
    const boundary = boundaryCause(diagnostic);
    if (
      diagnostic.severity === "warning" &&
      boundary !== undefined &&
      blockingBoundaries.has(boundary)
    )
      return false;
    if (
      diagnostic.code === "solve.portMissing" &&
      diagnostic.refs?.some((ref) =>
        missingPorts.has(
          JSON.stringify([
            ref.graphId,
            ref.nodeId,
            ref.direction,
            ref.portId,
            ...(diagnostic.anchor?.occurrence === undefined
              ? []
              : [diagnostic.anchor.occurrence.instancePath]),
          ]),
        ),
      )
    )
      return false;
    if (diagnostic.code === "solve.portMissing") {
      const key = JSON.stringify([
        diagnostic.code,
        diagnostic.refs,
        diagnostic.anchor?.occurrence,
      ]);
      if (seen.has(key)) return false;
      seen.add(key);
    }
    const missingPort =
      diagnostic.code === "compile.port.unknownInput"
        ? diagnostic.data?.["input"]
        : diagnostic.code === "compile.port.unknownOutput"
          ? diagnostic.data?.["output"]
          : undefined;
    if (
      typeof missingPort === "string" &&
      diagnostic.anchor?.occurrence !== undefined
    ) {
      const { instancePath, node } = diagnostic.anchor.occurrence;
      const key = JSON.stringify([
        "missing-port",
        diagnostic.code,
        instancePath,
        node,
        missingPort,
      ]);
      if (seen.has(key)) return false;
      seen.add(key);
    }
    const typeConflict =
      diagnostic.code === "solve.varConflict" ||
      diagnostic.code === "compile.typeVariableConflict";
    const wireMismatch =
      diagnostic.code === "solve.linkMismatch" ||
      diagnostic.code === "compile.inputTypeMismatch" ||
      diagnostic.code === "solve.listIntoScalar" ||
      diagnostic.code === "solve.scalarIntoList";
    const rule =
      diagnostic.code === "node.rule.failed"
        ? diagnostic.data?.["rule"]
        : undefined;
    const retained =
      diagnostic.code === "elab.group.retainedOutputs"
        ? diagnostic.data?.["construct"]
        : undefined;
    if (
      !typeConflict &&
      !wireMismatch &&
      rule === undefined &&
      retained === undefined
    )
      return true;
    const occurrence = diagnostic.anchor?.occurrence;
    const ref = diagnostic.refs?.find((entry) => entry.nodeId !== undefined);
    const resolved =
      occurrence === undefined || document === undefined
        ? undefined
        : resolveNodeOccurrence(document, occurrence);
    const node = occurrence?.node ?? ref?.nodeId;
    const graph = resolved?.graphId ?? ref?.graphId;
    if (node === undefined || graph === undefined) return true;
    const key = JSON.stringify([
      graph,
      occurrence?.instancePath ?? [],
      node,
      diagnostic.severity,
      ...(typeConflict || wireMismatch
        ? [
            typeConflict
              ? "type-conflict"
              : diagnostic.code === "compile.inputTypeMismatch"
                ? "solve.linkMismatch"
                : diagnostic.code,
            diagnostic.anchor?.port?.port ?? ref?.portId,
            ...(wireMismatch
              ? [
                  diagnostic.data?.["sourceNode"],
                  diagnostic.data?.["sourcePort"],
                ]
              : []),
            diagnostic.data?.["nodeMessage"] ?? diagnostic.message,
          ]
        : retained !== undefined
          ? ["retained-outputs", retained]
          : ["rule", rule]),
    ]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Preserve every active diagnostic source before graph projection. */
export function composeCanvasProblemDiagnostics(args: {
  readonly owned: readonly Diagnostic[];
  readonly scene: readonly Diagnostic[];
  readonly artifact?: readonly Diagnostic[];
  readonly execution?: readonly Diagnostic[];
}): readonly Diagnostic[] {
  const others = [
    ...args.owned,
    ...(args.artifact ?? []),
    ...(args.execution ?? []),
  ];
  return [
    ...args.owned,
    ...withoutPassedOnDefaults(args.scene, others),
    ...(args.artifact ?? []),
    ...(args.execution ?? []),
  ];
}

/**
 * The editor's own warnings without a field's "Using the default" when
 * `others` say that default was passed on to another node: the field is
 * listed once, by the warning that names that node.
 */
export function withoutPassedOnDefaults(
  own: readonly Diagnostic[],
  others: readonly Diagnostic[],
): readonly Diagnostic[] {
  const field = (d: Diagnostic): string =>
    JSON.stringify([d.anchor?.port?.node, d.data?.["input"]]);
  const passedOn = new Set(
    others.filter((d) => d.code === "automatic.tapDefault").map(field),
  );
  return passedOn.size === 0
    ? own
    : own.filter(
        (d) => d.code !== "automatic.default" || !passedOn.has(field(d)),
      );
}

interface DiagnosticNodeTarget {
  readonly nodeId: string;
  readonly graphId?: string;
  readonly instancePath?: readonly string[];
  readonly source: "ref" | "occurrence" | "port";
}

export interface ResolvedNodeOccurrence {
  readonly graphId: string;
  readonly graphStack: readonly string[];
  readonly instancePath: readonly string[];
  readonly nodeId: string;
}

/** Resolve an occurrence-qualified node through subgraph instances. */
export function resolveNodeOccurrence(
  document: WorkflowDocument,
  occurrence: Occurrence,
): ResolvedNodeOccurrence | undefined {
  const graphStack: string[] = [document.root];
  let graphId: string = document.root;
  for (const instanceId of occurrence.instancePath) {
    const node = document.graphs[graphId]?.nodes[instanceId];
    const child = node ? subgraphDefIdOf(node.type) : undefined;
    if (!child || !document.graphs[child]) return undefined;
    graphStack.push(child);
    graphId = child;
  }
  if (!document.graphs[graphId]?.nodes[occurrence.node]) return undefined;
  return {
    graphId,
    graphStack,
    instancePath: [...occurrence.instancePath],
    nodeId: occurrence.node,
  };
}

/**
 * Collect presentation node identities in priority order. Structured refs
 * remain primary; occurrence and port anchors cover compiler/runtime rows.
 */
function diagnosticNodeTargets(
  diagnostic: Diagnostic,
  document: WorkflowDocument | undefined,
): readonly DiagnosticNodeTarget[] {
  const targets: DiagnosticNodeTarget[] = [];
  const occurrence = diagnostic.anchor?.occurrence;
  const resolved =
    occurrence === undefined || document === undefined
      ? undefined
      : resolveNodeOccurrence(document, occurrence);
  for (const ref of diagnostic.refs ?? []) {
    if (ref.nodeId !== undefined)
      targets.push({
        nodeId: ref.nodeId,
        ...(ref.graphId === undefined ? {} : { graphId: ref.graphId }),
        ...(occurrence?.node === ref.nodeId &&
        (document === undefined || resolved?.graphId === ref.graphId)
          ? { instancePath: occurrence.instancePath }
          : {}),
        source: "ref",
      });
  }
  if (
    occurrence !== undefined &&
    (document === undefined || resolved !== undefined)
  ) {
    targets.push({
      nodeId: occurrence.node,
      ...(resolved === undefined ? {} : { graphId: resolved.graphId }),
      instancePath: occurrence.instancePath,
      source: "occurrence",
    });
  } else if (
    diagnostic.anchor?.port !== undefined &&
    !targets.some(
      (target) =>
        target.nodeId === diagnostic.anchor?.port?.node &&
        target.graphId !== undefined,
    )
  ) {
    targets.push({ nodeId: diagnostic.anchor.port.node, source: "port" });
  }
  return targets;
}

/** A problem that stops a run is an error; every other problem is a warning. */
export const problemKindOf = (diagnostic: Diagnostic): NodeProblemKind =>
  diagnosticBlocksExecution(diagnostic) ? "error" : "warning";

/** Which side of a node a port id names, when the view knows it. */
export type PortSideOf = (
  nodeId: string,
  port: string,
) => "input" | "output" | undefined;

function missingBoundarySource(diagnostic: Diagnostic): string | undefined {
  if (diagnostic.code !== "boundary.danglingNode") return undefined;
  const source = diagnostic.data?.["boundarySource"] as
    | DiagnosticRef
    | undefined;
  return source?.graphId === undefined || source.nodeId === undefined
    ? undefined
    : JSON.stringify([
        source.graphId,
        source.nodeId,
        source.portId,
        source.direction,
      ]);
}

function missingBoundaryUsed(
  document: WorkflowDocument,
  diagnostic: Diagnostic,
  graphId: string,
  nodeId: string,
  path: readonly string[] | undefined,
): boolean {
  const ref = diagnostic.refs?.find(
    (ref) =>
      ref.nodeId === nodeId &&
      ref.direction !== undefined &&
      ref.portId !== undefined,
  );
  if (ref?.portId === undefined || path === undefined) return true;
  const direction = ref.direction;
  const used = (
    graphId: string,
    nodeId: string,
    port: string,
    path: readonly string[],
    construct = false,
  ): boolean => {
    const graph = document.graphs[graphId];
    if (graph === undefined) return false;
    const connectivity = buildGraphConnectivity({
      ...graph,
      boundary: { body: [] },
    })(asNodeId(nodeId));
    if (
      direction === "input"
        ? connectivity.isInputConnected(port)
        : connectivity.isOutputConnected(port)
    )
      return true;
    if (
      construct &&
      ((connectivity.inputPorts?.() ?? []).some(
        (p) => p === port || p.startsWith(`${port}.`),
      ) ||
        (connectivity.outputPorts?.() ?? []).some(
          (p) => p === port || p.startsWith(`${port}.`),
        ))
    )
      return true;
    const ownerId = path.at(-1);
    const owner =
      ownerId === undefined
        ? undefined
        : resolveNodeOccurrence(document, {
            node: asNodeId(ownerId),
            instancePath: path.slice(0, -1).map(asNodeId),
          });
    if (owner === undefined) return false;
    const items =
      direction === "input"
        ? boundaryItems(graph.boundary, "inputs")
        : [
            ...boundaryItems(graph.boundary, "outputs"),
            ...boundaryItems(graph.boundary, "inputs").filter(
              (item) => item.binds.kind === "construct",
            ),
          ];
    return items.some((item) =>
      [item.binds, ...(item.alsoBinds ?? [])].some((binds) => {
        if (
          binds.kind === "port" &&
          binds.node === nodeId &&
          binds.port === port
        ) {
          return used(
            owner.graphId,
            owner.nodeId,
            item.id,
            owner.instancePath,
            false,
          );
        }
        if (
          binds.kind === "construct" &&
          binds.node === nodeId &&
          (binds.port === port || port.startsWith(`${binds.port}.`))
        ) {
          const nextPort = port.startsWith(`${binds.port}.`)
            ? `${item.id}${port.slice(binds.port.length)}`
            : item.id;
          return used(
            owner.graphId,
            owner.nodeId,
            nextPort,
            owner.instancePath,
            !port.startsWith(`${binds.port}.`),
          );
        }
        return false;
      }),
    );
  };
  return used(graphId, nodeId, ref.portId, path);
}

/** The row of one node a diagnostic is about, if any. */
function diagnosticRow(
  diagnostic: Diagnostic,
  nodeId: string,
  portSideOf: PortSideOf | undefined,
): string | undefined {
  const field = diagnostic.refs?.find(
    (ref) =>
      ref.nodeId === nodeId &&
      ref.direction !== "output" &&
      ref.valueKey !== undefined,
  );
  if (field !== undefined) return field.valueKey;
  const port = diagnostic.anchor?.port;
  if (port !== undefined && port.node === nodeId) {
    // A field can have a companion output but no input pin. Its declared
    // input identity takes precedence over the visible pin's direction.
    if (diagnostic.data?.["input"] === port.port) return port.port;
    const direction =
      diagnostic.refs?.find(
        (ref) => ref.nodeId === nodeId && ref.portId === port.port,
      )?.direction ?? portSideOf?.(nodeId, port.port);
    return direction === "output" ? outputRowKey(port.port) : port.port;
  }
  for (const ref of diagnostic.refs ?? []) {
    if (ref.nodeId !== nodeId) continue;
    if (ref.portId === undefined) continue;
    const direction =
      ref.direction ??
      (diagnostic.data?.["input"] === ref.portId
        ? "input"
        : portSideOf?.(nodeId, ref.portId));
    return direction === "output" ? outputRowKey(ref.portId) : ref.portId;
  }
  return undefined;
}

/** A stale selection explains the same row/source mismatch more precisely. Keep both solver findings, but show one cause. */
function withoutSupersededTypeProblems(
  diagnostics: readonly Diagnostic[],
): readonly Diagnostic[] {
  const key = (diagnostic: Diagnostic): string | undefined => {
    const data = diagnostic.data;
    if (
      diagnostic.severity !== "warning" ||
      typeof data?.["nodeMessage"] !== "string" ||
      typeof data["sourceNode"] !== "string" ||
      typeof data["sourcePort"] !== "string"
    )
      return undefined;
    return JSON.stringify([
      diagnostic.refs,
      diagnostic.anchor?.port,
      diagnostic.anchor?.occurrence,
      data["sourceNode"],
      data["sourcePort"],
    ]);
  };
  const selected = new Set(
    diagnostics
      .filter(
        (diagnostic) => diagnostic.code === "solve.slot.staleSpecialization",
      )
      .map(key)
      .filter((value) => value !== undefined),
  );
  return diagnostics.filter((diagnostic) => {
    const cause =
      diagnostic.code === "solve.linkMismatch" ? key(diagnostic) : undefined;
    return cause === undefined || !selected.has(cause);
  });
}

/**
 * Project diagnostics onto a visible graph and its inline body nodes: one
 * line per cause, so a cause reported by several sources counts once. Info is
 * omitted. Refs are preferred; occurrence anchors cover compiler diagnostics.
 */
export function deriveProblemProjection(args: {
  readonly diagnostics: readonly Diagnostic[];
  readonly document?: WorkflowDocument;
  readonly graphId: string;
  readonly instancePath: readonly string[] | undefined;
  readonly visibleNodes?: readonly {
    readonly id: string;
    readonly source?: {
      readonly graphId: string;
      readonly nodeId: string;
      readonly instancePath: readonly string[];
    };
  }[];
  /** Tells an anchored output port from an input; anchors default to inputs. */
  readonly portSideOf?: PortSideOf;
}): ProblemProjection {
  const lines: Record<string, NodeProblemLine[]> = {};
  const rows: Record<string, Record<string, NodeProblemKind>> = {};
  const ownerId = args.instancePath?.at(-1);
  const ownerPath = args.instancePath?.slice(0, -1) ?? [];
  const owner =
    args.document === undefined || ownerId === undefined
      ? undefined
      : resolveNodeOccurrence(args.document, {
          node: asNodeId(ownerId),
          instancePath: ownerPath.map(asNodeId),
        });
  const boundary = args.document?.graphs[args.graphId]?.boundary;
  const seen = new Set<string>();
  const groups =
    args.document === undefined
      ? []
      : groupNodeProblems(
          args.diagnostics,
          args.document,
          args.graphId,
          args.instancePath,
          false,
        );
  // One pass over the picture's nodes and the groups' lines, so each diagnostic finds its places without walking them again.
  const visibleById = new Map<
    string,
    NonNullable<typeof args.visibleNodes>[number]
  >();
  const visibleBySource = new Map<
    string,
    NonNullable<typeof args.visibleNodes>[number][]
  >();
  for (const node of args.visibleNodes ?? []) {
    if (!visibleById.has(node.id)) visibleById.set(node.id, node);
    if (node.source === undefined) continue;
    const key = JSON.stringify([node.source.graphId, node.source.nodeId]);
    if (!visibleBySource.has(key)) visibleBySource.set(key, []);
    visibleBySource.get(key)!.push(node);
  }
  const sourced = (args.visibleNodes ?? []).filter(
    (node) => node.source !== undefined,
  );
  const groupLines = new Map<
    Diagnostic,
    { readonly group: NodeProblemGroup; readonly line: NodeProblemLine }[]
  >();
  for (const group of groups)
    for (const line of group.lines) {
      if (!groupLines.has(line.diagnostic)) groupLines.set(line.diagnostic, []);
      groupLines.get(line.diagnostic)!.push({ group, line });
    }
  for (const diagnostic of uniqueProblemDiagnostics(
    withoutSupersededTypeProblems(args.diagnostics),
    args.document,
  )) {
    if (diagnostic.severity === "info") continue;
    const nodeIds = new Map<
      string,
      { readonly graphId: string; readonly nodeId: string }
    >();
    const targets = diagnosticNodeTargets(diagnostic, args.document);
    for (const target of targets) {
      if (target.source === "ref") {
        // Node ids are graph-local. A graph-less ref remains useful to
        // problemDisplay, but cannot soundly select a node in this view.
        if (
          target.graphId === args.graphId &&
          (target.instancePath === undefined ||
            (args.instancePath !== undefined &&
              target.instancePath.length === args.instancePath.length &&
              target.instancePath.every(
                (id, index) => id === args.instancePath![index],
              )))
        ) {
          nodeIds.set(target.nodeId, {
            graphId: args.graphId,
            nodeId: target.nodeId,
          });
        }
      } else if (
        target.source === "occurrence" &&
        args.instancePath !== undefined &&
        (args.document === undefined || target.graphId === args.graphId) &&
        target.instancePath?.length === args.instancePath.length &&
        target.instancePath.every(
          (id, index) => id === args.instancePath![index],
        )
      ) {
        nodeIds.set(target.nodeId, {
          graphId: target.graphId ?? args.graphId,
          nodeId: target.nodeId,
        });
      } else if (
        target.source === "port" &&
        args.instancePath !== undefined &&
        args.document?.graphs[args.graphId]?.nodes[target.nodeId] !== undefined
      ) {
        // A port-only anchor has no graph identity. Qualify it only against
        // the active graph instead of scanning graph-local node ids.
        nodeIds.set(target.nodeId, {
          graphId: args.graphId,
          nodeId: target.nodeId,
        });
      }
      for (const node of visibleBySource.get(
        JSON.stringify([target.graphId, target.nodeId]),
      ) ?? []) {
        const source = node.source!;
        if (
          target.instancePath === undefined
            ? target.source !== "ref"
            : target.instancePath.length !== source.instancePath.length ||
              !target.instancePath.every(
                (id, index) => id === source.instancePath[index],
              )
        )
          continue;
        nodeIds.set(node.id, {
          graphId: source.graphId,
          nodeId: source.nodeId,
        });
      }
    }
    const ancestorTargets: {
      readonly sceneId: string;
      readonly graphId: string;
      readonly nodeId: string;
      readonly row: string | undefined;
    }[] = [];
    if (
      args.document !== undefined &&
      args.instancePath !== undefined &&
      !hasOuterInputProblem(diagnostic, args.diagnostics, args.document)
    ) {
      for (const { group, line } of groupLines.get(diagnostic) ?? []) {
        const path = group.instancePath;
        if (path === undefined) continue;
        const visible = sourced.filter((node) => {
          const source = node.source;
          return (
            source !== undefined &&
            path.length > source.instancePath.length &&
            source.instancePath.every((id, index) => id === path[index]) &&
            path[source.instancePath.length] === source.nodeId &&
            resolveNodeOccurrence(args.document!, {
              instancePath: source.instancePath.map(asNodeId),
              node: asNodeId(source.nodeId),
            })?.graphId === source.graphId
          );
        });
        for (const node of visible) {
          ancestorTargets.push({
            sceneId: node.id,
            graphId: group.graphId,
            nodeId: group.nodeId ?? group.key,
            row: line.row,
          });
        }
        if (
          path.length > args.instancePath.length &&
          args.instancePath.every((id, index) => id === path[index])
        ) {
          const nodeId = path[args.instancePath.length]!;
          if (
            args.document.graphs[args.graphId]?.nodes[nodeId] !== undefined &&
            !visible.some(
              (node) =>
                node.source!.graphId === args.graphId &&
                node.source!.instancePath.length === args.instancePath!.length,
            )
          ) {
            ancestorTargets.push({
              sceneId: nodeId,
              graphId: group.graphId,
              nodeId: group.nodeId ?? group.key,
              row: line.row,
            });
          }
        }
      }
    }
    const kind = problemKindOf(diagnostic);
    if (
      owner !== undefined &&
      ownerId !== undefined &&
      subgraphDefIdOf(
        args.document!.graphs[owner.graphId]!.nodes[ownerId]!.type,
      ) === args.graphId &&
      targets.some(
        (target) =>
          target.nodeId === ownerId &&
          target.graphId === owner.graphId &&
          (target.instancePath === undefined ||
            (target.instancePath.length === ownerPath.length &&
              target.instancePath.every(
                (id, index) => id === ownerPath[index],
              ))),
      )
    ) {
      const row = diagnosticRow(diagnostic, ownerId, (_node, port) =>
        boundaryItems(boundary, "inputs").some((item) => item.id === port)
          ? "input"
          : boundaryItems(boundary, "outputs").some((item) => item.id === port)
            ? "output"
            : undefined,
      );
      for (const side of ["inputs", "outputs"] as const) {
        for (const item of boundaryItems(boundary, side)) {
          const key = side === "inputs" ? item.id : outputRowKey(item.id);
          if (row !== key) continue;
          const marks = (rows[boundarySceneId(side)] ??= {});
          if (marks[key] !== "error") marks[key] = kind;
        }
      }
    }
    // Use the same cause identity as groupNodeProblems so each node's badge
    // and problem box count the problems Problems lists for it.
    const rule =
      diagnostic.code === "node.rule.failed"
        ? diagnostic.data?.["rule"]
        : undefined;
    const source = missingBoundarySource(diagnostic);
    const causeMessage =
      diagnostic.data?.["nodeMessage"] ??
      diagnostic.data?.["compilerMessage"] ??
      diagnostic.message;
    const addLine = (
      sceneId: string,
      graphId: string,
      nodeId: string,
      causeRow: string | undefined,
      lineRow: string | undefined,
    ): void => {
      if (source !== undefined && lineRow !== undefined) {
        const marks = (rows[sceneId] ??= {});
        if (marks[lineRow] !== "error") marks[lineRow] = kind;
      }
      const causeKey = JSON.stringify(
        source === undefined
          ? [
              sceneId,
              graphId,
              nodeId,
              causeRow ?? null,
              kind,
              diagnostic.code,
              causeMessage,
            ]
          : [sceneId, source, kind],
      );
      const ruleKey =
        rule === undefined
          ? undefined
          : JSON.stringify([
              sceneId,
              graphId,
              nodeId,
              causeRow ?? null,
              kind,
              diagnostic.code,
              "rule",
              rule,
            ]);
      if (seen.has(causeKey) || (ruleKey !== undefined && seen.has(ruleKey)))
        return;
      seen.add(causeKey);
      if (ruleKey !== undefined) seen.add(ruleKey);
      (lines[sceneId] ??= []).push({
        kind,
        diagnostic,
        ...(lineRow === undefined ? {} : { row: lineRow }),
      });
    };
    for (const [sceneId, target] of nodeIds) {
      const visible = visibleById.get(sceneId)?.source;
      if (
        source !== undefined &&
        args.document !== undefined &&
        !missingBoundaryUsed(
          args.document,
          diagnostic,
          target.graphId,
          target.nodeId,
          visible?.instancePath ?? args.instancePath,
        )
      )
        continue;
      const row = diagnosticRow(diagnostic, target.nodeId, (_node, port) =>
        args.portSideOf?.(sceneId, port),
      );
      addLine(sceneId, target.graphId, target.nodeId, row, row);
    }
    for (const ancestor of ancestorTargets) {
      addLine(
        ancestor.sceneId,
        ancestor.graphId,
        ancestor.nodeId,
        ancestor.row,
        undefined,
      );
    }
  }
  const nodes: Record<string, readonly NodeProblemLine[]> = {};
  for (const [nodeId, nodeLines] of Object.entries(lines)) {
    nodes[nodeId] = [
      ...nodeLines.filter((line) => line.kind === "error"),
      ...nodeLines.filter((line) => line.kind === "warning"),
    ];
    for (const line of nodeLines) {
      if (line.row === undefined) continue;
      const nodeRows = (rows[nodeId] ??= {});
      if (nodeRows[line.row] !== "error") nodeRows[line.row] = line.kind;
    }
  }
  return { nodes, rows };
}

export interface VisibleProjectionNode {
  readonly id: string;
  readonly source?: {
    readonly graphId: string;
    readonly nodeId: string;
    readonly instancePath: readonly string[];
  };
}

export interface KeptProblemProjection {
  readonly graphId: string;
  readonly instancePathKey: string;
  readonly locale: string;
  readonly document: WorkflowDocument | undefined;
  readonly visibleNodeById: ReadonlyMap<string, VisibleProjectionNode>;
  readonly hasSourcedNodes: boolean;
  readonly diagnosticsList: readonly Diagnostic[];
  readonly diagnosticsSet: ReadonlySet<Diagnostic>;
  readonly sceneIdsByDiagnostic: ReadonlyMap<Diagnostic, readonly string[]>;
  readonly rollupSceneIds: ReadonlySet<string>;
  readonly boundTwice: boolean;
  readonly notInstalledKey: string;
  readonly projection: ProblemProjection;
}

function globalSuppressionFlags(diagnostics: readonly Diagnostic[]): {
  readonly boundTwice: boolean;
  readonly notInstalledKey: string;
} {
  let boundTwice = false;
  let notInstalled: Set<string> | undefined;
  for (const d of diagnostics) {
    if (d.code === "boundary.duplicateBind") boundTwice = true;
    else if (d.code === "compile.schema.unknown") {
      notInstalled ??= new Set();
      notInstalled.add(String(d.data?.["nodeType"]));
    }
  }
  const notInstalledKey =
    notInstalled === undefined ? "" : JSON.stringify([...notInstalled].sort());
  return { boundTwice, notInstalledKey };
}

function isDirectGraphDiagnostic(
  diagnostic: Diagnostic,
  graphId: string,
): boolean {
  if (
    diagnostic.code.startsWith("boundary.") ||
    diagnostic.code === "compile.input.skipped"
  )
    return false;
  if (
    diagnostic.anchor?.occurrence !== undefined &&
    diagnostic.anchor.occurrence.instancePath.length > 0
  )
    return false;
  for (const ref of diagnostic.refs ?? []) {
    if (ref.graphId !== undefined && ref.graphId !== graphId) return false;
  }
  return true;
}

function directGraphSceneTargets(
  diagnostic: Diagnostic,
  document: WorkflowDocument,
  graphId: string,
): readonly string[] {
  const out = new Set<string>();
  for (const target of diagnosticNodeTargets(diagnostic, document)) {
    if (target.source === "ref") {
      if (
        target.graphId === graphId &&
        (target.instancePath === undefined || target.instancePath.length === 0)
      ) {
        out.add(target.nodeId);
      }
    } else if (target.source === "occurrence") {
      if (target.graphId === graphId && target.instancePath?.length === 0) {
        out.add(target.nodeId);
      }
    } else if (
      target.source === "port" &&
      document.graphs[graphId]?.nodes[target.nodeId] !== undefined
    ) {
      out.add(target.nodeId);
    }
  }
  return [...out];
}

function sameSubgraphDefinitionsAndUses(
  before: WorkflowDocument,
  after: WorkflowDocument,
  graphId: string,
): boolean {
  if (before === after || before.graphs === after.graphs)
    return before.root === after.root;
  if (before.root !== after.root) return false;
  const beforeGraphIds = Object.keys(before.graphs);
  const afterGraphIds = Object.keys(after.graphs);
  if (beforeGraphIds.length !== afterGraphIds.length) return false;
  for (let i = 0; i < beforeGraphIds.length; i++) {
    const id = beforeGraphIds[i]!;
    if (afterGraphIds[i] !== id) return false;
    if (id !== graphId && before.graphs[id] !== after.graphs[id]) return false;
  }
  const beforeGraph = before.graphs[graphId];
  const afterGraph = after.graphs[graphId];
  if (
    beforeGraph === undefined ||
    afterGraph === undefined ||
    beforeGraph.boundary !== afterGraph.boundary
  )
    return false;
  if (beforeGraph.nodes === afterGraph.nodes) return true;
  for (const [id, node] of Object.entries(beforeGraph.nodes)) {
    const isSub = subgraphDefIdOf(node.type) !== undefined;
    const next = afterGraph.nodes[id];
    const nextIsSub =
      next !== undefined && subgraphDefIdOf(next.type) !== undefined;
    if (isSub !== nextIsSub || (isSub && node.type !== next!.type))
      return false;
  }
  for (const [id, node] of Object.entries(afterGraph.nodes)) {
    if (
      !Object.hasOwn(beforeGraph.nodes, id) &&
      subgraphDefIdOf(node.type) !== undefined
    )
      return false;
  }
  return true;
}

function buildFullKeptProblemProjection(args: {
  readonly diagnostics: readonly Diagnostic[];
  readonly document?: WorkflowDocument;
  readonly graphId: string;
  readonly instancePath: readonly string[] | undefined;
  readonly visibleNodes?: readonly VisibleProjectionNode[];
  readonly portSideOf?: PortSideOf;
  readonly locale?: string;
}): {
  readonly projection: ProblemProjection;
  readonly keep: KeptProblemProjection;
} {
  const projection = deriveProblemProjection(args);
  const visibleNodeById = new Map<string, VisibleProjectionNode>();
  let hasSourcedNodes = false;
  for (const node of args.visibleNodes ?? []) {
    if (!visibleNodeById.has(node.id)) visibleNodeById.set(node.id, node);
    if (node.source !== undefined) hasSourcedNodes = true;
  }
  const diagnosticsSet = new Set(args.diagnostics);
  const sceneIdsByDiagnostic = new Map<Diagnostic, readonly string[]>();
  const rollupSceneIds = new Set<string>();
  const groups =
    args.document === undefined || args.instancePath === undefined
      ? []
      : args.diagnostics.some((d) => !isDirectGraphDiagnostic(d, args.graphId))
        ? groupNodeProblems(
            args.diagnostics,
            args.document,
            args.graphId,
            args.instancePath,
            false,
          )
        : [];
  const groupLines = new Map<
    Diagnostic,
    { readonly group: NodeProblemGroup; readonly line: NodeProblemLine }[]
  >();
  for (const group of groups) {
    for (const line of group.lines) {
      let list = groupLines.get(line.diagnostic);
      if (list === undefined) groupLines.set(line.diagnostic, (list = []));
      list.push({ group, line });
    }
  }
  for (const diagnostic of args.diagnostics) {
    if (
      diagnostic.severity === "info" ||
      isObsoleteLayoutDiagnostic(diagnostic)
    )
      continue;
    if (
      args.document !== undefined &&
      (args.instancePath?.length ?? 0) === 0 &&
      !hasSourcedNodes &&
      isDirectGraphDiagnostic(diagnostic, args.graphId)
    ) {
      sceneIdsByDiagnostic.set(
        diagnostic,
        directGraphSceneTargets(diagnostic, args.document, args.graphId),
      );
      continue;
    }
    const touched = new Set<string>();
    for (const target of diagnosticNodeTargets(diagnostic, args.document)) {
      if (target.source === "ref" && target.graphId === args.graphId)
        touched.add(target.nodeId);
      else if (
        target.source === "occurrence" &&
        (args.document === undefined || target.graphId === args.graphId)
      )
        touched.add(target.nodeId);
      else if (
        target.source === "port" &&
        args.document?.graphs[args.graphId]?.nodes[target.nodeId] !== undefined
      )
        touched.add(target.nodeId);
    }
    if (args.document !== undefined && args.instancePath !== undefined) {
      for (const { group } of groupLines.get(diagnostic) ?? []) {
        const path = group.instancePath;
        if (
          path !== undefined &&
          path.length > args.instancePath.length &&
          args.instancePath.every((id, index) => id === path[index])
        ) {
          const anc = path[args.instancePath.length]!;
          if (args.document.graphs[args.graphId]?.nodes[anc] !== undefined) {
            touched.add(anc);
            rollupSceneIds.add(anc);
          }
        }
      }
    }
    sceneIdsByDiagnostic.set(diagnostic, [...touched]);
  }
  const { boundTwice, notInstalledKey } = globalSuppressionFlags(
    args.diagnostics,
  );
  return {
    projection,
    keep: {
      graphId: args.graphId,
      instancePathKey: JSON.stringify(args.instancePath ?? null),
      locale: args.locale ?? "",
      document: args.document,
      visibleNodeById,
      hasSourcedNodes,
      diagnosticsList: args.diagnostics,
      diagnosticsSet,
      sceneIdsByDiagnostic,
      rollupSceneIds,
      boundTwice,
      notInstalledKey,
      projection,
    },
  };
}

/**
 * Recompute per-node problem markers only for nodes whose diagnostics changed
 * (`!==`) or that the edit touched, reusing kept markers for all other nodes.
 * Test builds also compute the whole projection and throw on any difference.
 */
export function deriveProblemProjectionKept(
  args: {
    readonly diagnostics: readonly Diagnostic[];
    readonly document?: WorkflowDocument;
    readonly graphId: string;
    readonly instancePath: readonly string[] | undefined;
    readonly visibleNodes?: readonly VisibleProjectionNode[];
    readonly portSideOf?: PortSideOf;
    readonly locale?: string;
  },
  prior: KeptProblemProjection | undefined,
): {
  readonly projection: ProblemProjection;
  readonly keep: KeptProblemProjection;
} {
  const verify = (out: {
    readonly projection: ProblemProjection;
    readonly keep: KeptProblemProjection;
  }) => {
    if (comparingGroups && prior !== undefined) {
      const expected = deriveProblemProjection(args);
      if (!structuralEqual(out.projection, expected)) {
        throw new Error(
          `Incremental problem projection differs for graph '${args.graphId}'`,
        );
      }
    }
    return out;
  };

  const instancePathKey = JSON.stringify(args.instancePath ?? null);
  const locale = args.locale ?? "";
  if (
    prior === undefined ||
    prior.graphId !== args.graphId ||
    prior.instancePathKey !== instancePathKey ||
    prior.locale !== locale ||
    (args.instancePath?.length ?? 0) > 0 ||
    prior.hasSourcedNodes ||
    prior.document === undefined ||
    args.document === undefined ||
    !sameSubgraphDefinitionsAndUses(prior.document, args.document, args.graphId)
  ) {
    return verify(buildFullKeptProblemProjection(args));
  }

  const visibleNodeById = new Map<string, VisibleProjectionNode>();
  for (const node of args.visibleNodes ?? []) {
    if (node.source !== undefined)
      return verify(buildFullKeptProblemProjection(args));
    if (!visibleNodeById.has(node.id)) visibleNodeById.set(node.id, node);
  }

  if (
    prior.document === args.document &&
    prior.visibleNodeById.size === visibleNodeById.size &&
    prior.diagnosticsList.length === args.diagnostics.length &&
    args.diagnostics.every((d, i) => d === prior.diagnosticsList[i]) &&
    [...visibleNodeById].every(
      ([id, node]) => prior.visibleNodeById.get(id) === node,
    )
  ) {
    return { projection: prior.projection, keep: prior };
  }

  const { boundTwice, notInstalledKey } = globalSuppressionFlags(
    args.diagnostics,
  );
  if (
    boundTwice !== prior.boundTwice ||
    notInstalledKey !== prior.notInstalledKey
  ) {
    return verify(buildFullKeptProblemProjection(args));
  }

  const currentSet = new Set<Diagnostic>();
  const currentFirstIndex = new Map<Diagnostic, number>();
  const addedDiagnostics: Diagnostic[] = [];
  for (let i = 0; i < args.diagnostics.length; i++) {
    const d = args.diagnostics[i]!;
    if (!currentSet.has(d)) {
      currentSet.add(d);
      currentFirstIndex.set(d, i);
      if (!prior.diagnosticsSet.has(d)) addedDiagnostics.push(d);
    }
  }
  const removedDiagnostics: Diagnostic[] = [];
  for (const d of prior.diagnosticsList) {
    if (!currentSet.has(d)) removedDiagnostics.push(d);
  }

  for (const d of addedDiagnostics) {
    if (
      d.severity !== "info" &&
      !isObsoleteLayoutDiagnostic(d) &&
      !isDirectGraphDiagnostic(d, args.graphId)
    ) {
      return verify(buildFullKeptProblemProjection(args));
    }
  }
  for (const d of removedDiagnostics) {
    if (
      d.severity !== "info" &&
      !isObsoleteLayoutDiagnostic(d) &&
      !isDirectGraphDiagnostic(d, args.graphId)
    ) {
      return verify(buildFullKeptProblemProjection(args));
    }
  }

  const dirtySceneIds = new Set<string>();
  const beforeNodes = prior.document.graphs[args.graphId]?.nodes ?? {};
  const afterNodes = args.document.graphs[args.graphId]?.nodes ?? {};
  if (beforeNodes !== afterNodes) {
    for (const [id, node] of Object.entries(afterNodes)) {
      if (beforeNodes[id] !== node) dirtySceneIds.add(id);
    }
    for (const id of Object.keys(beforeNodes)) {
      if (!Object.hasOwn(afterNodes, id)) dirtySceneIds.add(id);
    }
  }
  for (const [id, node] of visibleNodeById) {
    if (prior.visibleNodeById.get(id) !== node) dirtySceneIds.add(id);
  }
  for (const id of prior.visibleNodeById.keys()) {
    if (!visibleNodeById.has(id)) dirtySceneIds.add(id);
  }

  for (const d of removedDiagnostics) {
    for (const sceneId of prior.sceneIdsByDiagnostic.get(d) ?? [])
      dirtySceneIds.add(sceneId);
  }

  const nextSceneIdsByDiagnostic = new Map<Diagnostic, readonly string[]>();
  for (const [d, targets] of prior.sceneIdsByDiagnostic) {
    if (currentSet.has(d)) nextSceneIdsByDiagnostic.set(d, targets);
  }
  for (const d of addedDiagnostics) {
    if (d.severity === "info" || isObsoleteLayoutDiagnostic(d)) continue;
    const targets = directGraphSceneTargets(d, args.document, args.graphId);
    nextSceneIdsByDiagnostic.set(d, targets);
    for (const sceneId of targets) dirtySceneIds.add(sceneId);
  }

  // If surviving diagnostics on a clean node with multiple lines swapped order, recompute that node.
  for (const [sceneId, nodeLines] of Object.entries(prior.projection.nodes)) {
    if (dirtySceneIds.has(sceneId) || nodeLines.length < 2) continue;
    let lastErrorIdx = -1;
    let lastWarningIdx = -1;
    for (const line of nodeLines) {
      const idx = currentFirstIndex.get(line.diagnostic) ?? -1;
      if (line.kind === "error") {
        if (idx < lastErrorIdx) {
          dirtySceneIds.add(sceneId);
          break;
        }
        lastErrorIdx = idx;
      } else {
        if (idx < lastWarningIdx) {
          dirtySceneIds.add(sceneId);
          break;
        }
        lastWarningIdx = idx;
      }
    }
  }

  for (const sceneId of dirtySceneIds) {
    if (prior.rollupSceneIds.has(sceneId)) {
      return verify(buildFullKeptProblemProjection(args));
    }
  }

  const nextNodes: Record<string, readonly NodeProblemLine[]> = {};
  const nextRows: Record<string, Record<string, NodeProblemKind>> = {};
  for (const [sceneId, nodeLines] of Object.entries(prior.projection.nodes)) {
    if (!dirtySceneIds.has(sceneId)) nextNodes[sceneId] = nodeLines;
  }
  for (const [sceneId, nodeRows] of Object.entries(prior.projection.rows)) {
    if (!dirtySceneIds.has(sceneId)) nextRows[sceneId] = nodeRows;
  }

  if (dirtySceneIds.size > 0) {
    const dirtyDiagnostics = args.diagnostics.filter((d) => {
      const targets = nextSceneIdsByDiagnostic.get(d);
      return (
        targets !== undefined && targets.some((id) => dirtySceneIds.has(id))
      );
    });
    if (dirtyDiagnostics.length > 0) {
      const dirtyVisibleNodes: VisibleProjectionNode[] = [];
      for (const id of dirtySceneIds) {
        const v = visibleNodeById.get(id);
        if (v !== undefined) dirtyVisibleNodes.push(v);
      }
      const sub = deriveProblemProjection({
        diagnostics: dirtyDiagnostics,
        document: args.document,
        graphId: args.graphId,
        instancePath: args.instancePath,
        visibleNodes: dirtyVisibleNodes,
        ...(args.portSideOf === undefined
          ? {}
          : { portSideOf: args.portSideOf }),
      });
      for (const sceneId of dirtySceneIds) {
        const subLines = sub.nodes[sceneId];
        if (subLines !== undefined) nextNodes[sceneId] = subLines;
        const subRows = sub.rows[sceneId];
        if (subRows !== undefined) nextRows[sceneId] = { ...subRows };
      }
    }
  }

  const projection: ProblemProjection = { nodes: nextNodes, rows: nextRows };
  return verify({
    projection,
    keep: {
      graphId: args.graphId,
      instancePathKey,
      locale,
      document: args.document,
      visibleNodeById,
      hasSourcedNodes: false,
      diagnosticsList: args.diagnostics,
      diagnosticsSet: currentSet,
      sceneIdsByDiagnostic: nextSceneIdsByDiagnostic,
      rollupSceneIds: prior.rollupSceneIds,
      boundTwice,
      notInstalledKey,
      projection,
    },
  });
}

/** Backward-compatible node-only view of the shared problem projection. */
export function deriveNodeProblems(args: {
  readonly diagnostics: readonly Diagnostic[];
  readonly document?: WorkflowDocument;
  readonly graphId: string;
  readonly instancePath: readonly string[] | undefined;
}): NodeProblemMap {
  return deriveProblemProjection(args).nodes;
}

const quoted = (value: string): string => `"${value}"`;

function graphForRef(document: WorkflowDocument, ref: DiagnosticRef) {
  if (ref.graphId !== undefined) return document.graphs[ref.graphId];
  if (ref.nodeId === undefined) return undefined;
  return Object.values(document.graphs).find(
    (graph) => graph.nodes[ref.nodeId!],
  );
}

function nodeLabel(
  ref: DiagnosticRef,
  nodeName: string | undefined,
): string | undefined {
  if (ref.nodeId === undefined) return undefined;
  return nodeName && nodeName !== ref.nodeId
    ? `Node ${quoted(nodeName)} (${ref.nodeId})`
    : `Node (${ref.nodeId})`;
}

function displayRef(
  document: WorkflowDocument,
  resolve: (type: string) => NodeSchema | undefined,
  ref: DiagnosticRef,
): string | undefined {
  if (ref.nodeId === undefined) return undefined;
  const node = graphForRef(document, ref)?.nodes[ref.nodeId];
  const schema = node === undefined ? undefined : resolve(node.type);
  const parts = [nodeLabel(ref, node?.title ?? schema?.displayName)!];

  const portId = ref.portId ?? ref.valueKey;
  if (portId !== undefined) {
    const inputs = schema === undefined ? [] : inputsOf(schema);
    const outputs = schema === undefined ? [] : outputsOf(schema);
    const input = inputs.find((port) => port.id === portId);
    const output = outputs.find((port) => port.id === portId);
    const port =
      ref.direction === "output" ? (output ?? input) : (input ?? output);
    const direction =
      ref.direction ??
      (input !== undefined
        ? "input"
        : output !== undefined
          ? "output"
          : "input");
    const label = port?.displayName ?? portId;
    parts.push(
      `${direction} ${quoted(label)}${label === portId ? "" : ` (${portId})`}`,
    );
  }
  return parts.join(", ");
}

/** The sentence that says what is wrong for each run check, by code. */
const OWN_SENTENCES: Readonly<Record<string, string>> = {
  "prompt.bad_dynamic_choice": "problemBox.savedOptionStale",
  "doc.region.outputRequired": "problemBox.frameNothingLeaves",
  "elab.combo.removedOption": "problemBox.optionRemoved",
  "elab.slot.removedVariant": "problemBox.typeRemoved",
  "elab.choice.unsettled": "problemBox.choicesNeverSettle",
  "elab.dynamic.unknownState": "problemBox.partGone",
  "elab.autogrow.badMember": "problemBox.groupItemBadName",
  "elab.autogrow.overMax": "problemBox.groupTooMany",
  "elab.autogrow.underMin": "problemBox.groupTooFew",
  "elab.group.followList": "problemBox.groupFollowsFiles",
  "elab.outputDescriptors.linkedSource": "problemBox.descriptionWired",
  "elab.outputDescriptors.invalid": "problemBox.descriptionUnreadable",
  "elab.additionalInput.closed": "problemBox.noExtraInputs",
  "elab.additionalInput.reserved": "problemBox.extraInputNameTaken",
  "elab.record.selection": "problemBox.fieldCannotBeTaken",
  "elab.tuple.literalIndex": "problemBox.pickItemByNumber",
  "elab.budget.depth": "problemBox.nodeTooLarge",
  "elab.budget.items": "problemBox.nodeTooLarge",
  "elab.budget.members": "problemBox.nodeTooLarge",
  "elab.projectedNamespaceCollision": "problemBox.rowNameTwice",
  "compile.interface.duplicatePort": "problemBox.rowNameTwice",
  "compile.interface.duplicateValueKey": "problemBox.rowNameTwice",
  "compile.interface.duplicateApiName": "problemBox.rowNameTwice",
  "boundary.missing": "problemBox.notASubgraph",
  "boundary.reroute": "problemBox.junctionWiredWrong",
  "boundary.duplicateId": "problemBox.subgraphRowNameTwice",
  "boundary.unresolvedSchema": "problemBox.innerNodeMissing",
  "boundary.innerUnresolved": "problemBox.innerNodeMissing",
  "boundary.tapSide": "problemBox.inputRowFromFieldOutput",
  "compile.boundary.invalidInputBinding": "problemBox.inputRowFromFieldOutput",
  "boundary.familyBind": "problemBox.groupAsOneRow",
  "boundary.notAConstruct": "problemBox.rowAsGroup",
  "boundary.constructConflict": "problemBox.groupShownTwice",
  "boundary.constructOwned": "problemBox.rowShownTwice",
  "boundary.constructRegion": "problemBox.frameSingleRows",
  "boundary.sideMismatch": "problemBox.rowWrongSide",
  "boundary.fanoutKind": "problemBox.sharedRowKind",
  "boundary.constructShapeMismatch": "problemBox.sharedGroupShape",
  "boundary.familyOverCap": "problemBox.groupsNoRoom",
  "boundary.duplicateBind": "problemBox.rowSamePlaceTwice",
  "boundary.secretFanout": "problemBox.secretRowShared",
  "boundary.fanoutOnOutput": "problemBox.outputRowOneSource",
  "boundary.fanoutTypeMismatch": "problemBox.sharedPlaceWrongType",
  "boundary.limitsNotNumber": "problemBox.limitsNotNumber",
  "boundary.limitsOutside": "problemBox.limitsOutside",
  "boundary.visibleBroken": "problemBox.showRuleBroken",
  "boundary.buttonUnavailable": "problemBox.buttonUnavailable",
  "boundary.tapMissing": "problemBox.innerFieldNotFound",
  "boundary.tapAmbiguous": "problemBox.innerFieldNotFound",
  "boundary.tapUnsupported": "problemBox.innerFieldNotFound",
  "boundary.tapRoute": "problemBox.innerFieldNotFound",
  "boundary.unboundRoute": "problemBox.rowLeadsNowhere",
  "boundary.memberPath": "problemBox.rowLeadsNowhere",
  "compile.boundary.missingInput": "problemBox.subgraphRowGone",
  "compile.boundary.missingOutput": "problemBox.subgraphRowGone",
  "compile.boundary.ambiguousAddress": "problemBox.subgraphRowAmbiguous",
  "compile.graph.missing": "problemBox.subgraphMissing",
  "compile.subgraph.missing": "problemBox.subgraphMissing",
  "occurrence.topology.routeOwner": "problemBox.wireThroughSubgraph",
  "occurrence.topology.routeMissing": "problemBox.wireThroughSubgraph",
  "occurrence.topology.ownerMissing": "problemBox.wireThroughSubgraph",
  "occurrence.topology.bodyMismatch": "problemBox.wireThroughSubgraph",
  "occurrence.topology.routeAmbiguous": "problemBox.wireThroughSubgraph",
  "occurrence.topology.endpointMissing": "problemBox.wireEndUnavailable",
  "occurrence.topology.endpointDirection": "problemBox.wireEndUnavailable",
  "occurrence.topology.multipleDrivers": "problemBox.inputManyWires",
  "compile.schema.unknown": "problemBox.nodeUnavailable",
  "schema.unresolvedType": "problemBox.nodeUnavailable",
  "compile.link.danglingNode": "problemBox.wireToMissingNode",
  "compile.link.invalidTarget": "problemBox.wireIntoFieldOutput",
  "boundary.branchInactive": "problemBox.boundaryOptionInactive",
  "boundary.slotDisconnected": "problemBox.boundaryTypeDisconnected",
  "boundary.outputUnbound": "problemBox.boundaryOutputUnbound",
  "compile.port.unknownOutput": "problemBox.bypassOutputNotPassed",
  "compile.port.unwirable": "problemBox.rowNotInRun",
  "compile.port.unmaterialized": "problemBox.rowNotSetUp",
  "compile.port.selector": "problemBox.choiceNotWired",
  "compile.internal.overrideUnresolved": "problemBox.outsideValueInputGone",
  "compile.reroute.cycle": "problemBox.rerouteLoop",
  "compile.reroute.undriven": "problemBox.rerouteNoInput",
  "compile.tap.cycle": "problemBox.fieldWireLoop",
  "compile.knownValue.cycle": "problemBox.passedValueLoop",
  "compile.tap.missingInput": "problemBox.wireFieldMissing",
  "compile.tap.nonConcrete": "problemBox.typeNotKnown",
  "dinksterGraph.literalOnNonConcrete": "problemBox.typeNotKnown",
  "compile.tap.nonConcreteTarget": "problemBox.typeNotWorkedOut",
  "compile.tap.decimalIntNonConcreteTarget": "problemBox.largeWholeNumberInput",
  "compile.value.decimalIntUnsupported": "problemBox.largeWholeNumberExact",
  "compile.value.numericUnionUnsupported": "problemBox.numberKindUnknown",
  "compile.value.assetSourceUnsupported": "problemBox.fileSourceLost",
  "compile.value.additionalInputType": "problemBox.extraInputNeedsType",
  "compile.bypass.cycle": "problemBox.bypassLoop",
  "compile.bypass.structuralRouteDropped": "problemBox.bypassPathNoValue",
  "compile.switch.noChooser": "problemBox.randomPickUnavailable",
  "compile.scope.inactiveAncestor": "problemBox.insideInactiveSubgraph",
  "compile.scope.missingTarget": "problemBox.notInRun",
  "compile.scope.inactiveSelection": "problemBox.selectionCannotRun",
  "compile.region.invalidIndex": "problemBox.itemNumberOutsideFrame",
  "compile.region.outputUnresolved": "problemBox.frameOutputNoSource",
  "compile.region.portTypeUnsupported": "problemBox.rowTypeNotSendable",
  "dinksterGraph.danglingOutput": "problemBox.wireFromMissingOutput",
  "dinksterGraph.danglingSeedField": "problemBox.frameNoSuchRow",
  "dinksterGraph.undeclaredPort": "problemBox.frameNoSuchRow",
  "dinksterGraph.lastNonConcrete": "problemBox.collectedTypeUnknown",
  "dinksterGraph.flattenNonList": "problemBox.flattenNeedsList",
  "dinksterGraph.missingInput": "problemBox.frameRowNoInput",
  "dinksterGraph.regionShape": "problemBox.frameSetUpWrong",
  "dinksterGraph.stateChain": "problemBox.carriedValueNoRow",
  "dinksterGraph.invalidNodeId": "problemBox.storedNameUnusable",
  "dinksterGraph.reservedNodeId": "problemBox.storedNameUnusable",
  "occurrence.topology.regionUntil": "problemBox.untilInsideFrame",
  "occurrence.topology.regionIndex": "problemBox.frameControlDirect",
  "compile.region.backendUnsupported": "problemBox.framesUnsupported",
  "compile.seedFields.unsupported": "problemBox.seedFieldsInFrame",
  "dinksterGraph.residentProcessBoundary": "problemBox.valueInOtherProcess",
  "submit.noTargets": "problemBox.nothingToRun",
  "submit.staleSchemas": "problemBox.engineNodesChanged",
  "submit.wrongConnection": "problemBox.builtForOtherEngine",
  "submit.invalidOutputIds": "problemBox.runNotBuilt",
  "submit.unresolvedLink": "problemBox.runNotBuilt",
  "submit.placementInvalid": "problemBox.workerCannotRun",
  "submit.placementUnsupported": "problemBox.workersUnsupported",
};

/** The engine's own graph checks, which refuse a run with developer text, by code. */
const ENGINE_SENTENCES: Readonly<Record<string, string>> = {
  "validation.missing-input": "problemBox.inputNeedsValue",
  "validation.elaboration-failed": "problemBox.settingsUnreadable",
  "validation.unknown-node-type": "problemBox.nodeUnavailable",
  "validation.type-variable-conflict": "problemBox.typesDoNotFit",
  "validation.type-mismatch": "problemBox.wireWrongType",
  "validation.output-type-invalid": "problemBox.outputTypeUnknown",
  "validation.absent-input": "problemBox.wireGivesNothing",
  "validation.maybe-absent": "problemBox.wireMayGiveNothing",
  "validation.dangling-seed-field": "problemBox.frameNoSuchRow",
  "validation.dangling-port": "problemBox.frameNoSuchRow",
  "validation.undeclared-port": "problemBox.frameNoSuchRow",
  "validation.dangling-link": "problemBox.wireToMissingNode",
  "validation.dangling-output": "problemBox.wireFromMissingOutput",
  "validation.record-field-mismatch": "problemBox.fieldCannotBeTaken",
  "validation.unstamped-asset-widget-literal": "problemBox.valueDoesNotFit",
  "validation.literal-on-nonconcrete": "problemBox.valueDoesNotFit",
  "validation.literal-shape": "problemBox.valueDoesNotFit",
  "validation.literal-type": "problemBox.valueDoesNotFit",
  "validation.typed-literal-malformed": "problemBox.valueDoesNotFit",
  "validation.typed-literal-unknown-type": "problemBox.valueDoesNotFit",
  "validation.typed-literal-on-concrete": "problemBox.valueDoesNotFit",
  "validation.asset-coercion-unavailable": "problemBox.fileKindNotTaken",
  "validation.unknown-target": "problemBox.notInRun",
  "validation.seed-field": "problemBox.frameSetUpWrong",
  "validation.unknown-region-kind": "problemBox.frameSetUpWrong",
  "validation.unknown-binding-mode": "problemBox.frameSetUpWrong",
  "validation.unknown-cache-policy": "problemBox.frameSetUpWrong",
  "validation.unknown-output-mode": "problemBox.frameSetUpWrong",
  "validation.reserved-node-id": "problemBox.storedNameUnusable",
  "validation.invalid-node-id": "problemBox.storedNameUnusable",
  "validation.state-chain": "problemBox.carriedValueNoRow",
  "validation.gather-nonconcrete": "problemBox.collectedTypeUnknown",
  "validation.flatten-nonconcrete": "problemBox.collectedTypeUnknown",
  "validation.flatten-non-list": "problemBox.flattenNeedsList",
  "validation.unknown-input": "problemBox.inputNoLongerThere",
  "validation.invalid-secret-name": "problemBox.secretTakesName",
  "validation.list-into-scalar": "problemBox.listIntoSingle",
  "validation.scalar-into-list": "problemBox.singleIntoList",
};

/** The app's own run refusals and file checks that were written for developers, by code. */
const APP_CHECK_SENTENCES: Readonly<Record<string, string>> = {
  "submit.transportFailed": "problemBox.runNotSent",
  "submit.assetsMissing": "problemBox.runFilesMissing",
  "submit.assetsStillMissing": "problemBox.runFilesStillMissing",
  "asset.availability.unchecked": "problemBox.filesUnchecked",
  "asset.facts.failed": "problemBox.fileUnreadable",
  "workflow.exportFailed": "problemBox.exportFailed",
  "workflow.importFailed": "problemBox.importFailed",
  "library.ownerGone": "problemBox.ownerGone",
  "blueprint.saveFailed": "problemBox.blueprintNotSaved",
  "template.openFailed": "problemBox.templateNotOpened",
  "history.unstamped": "problemBox.runWorkflowNotRecorded",
};

function ownSentence(diagnostic: Diagnostic): string | undefined {
  const data = diagnostic.data;
  if (diagnostic.code === "prompt.missing_dynamic_choice") {
    return t(
      data?.["choice"] === "type"
        ? "problemBox.noTypeChosen"
        : "problemBox.noOptionChosen",
    );
  }
  if (diagnostic.code === "compile.slot.missingVariant") {
    return t(
      data?.["selected"] === undefined
        ? "problemBox.noTypeChosen"
        : "problemBox.typeRemoved",
    );
  }
  if (diagnostic.code === "compile.link.dropped") {
    const reason = data?.["reason"];
    return t(
      reason === "muted"
        ? "problemBox.wireSourceMuted"
        : reason === "unavailable"
          ? "problemBox.wireSourceCannotRun"
          : "problemBox.wireFieldGone",
    );
  }
  // The node check's own sentence already says what changed, in the user's words.
  if (
    diagnostic.code === "record-field-removed" &&
    typeof data?.["compilerMessage"] === "string"
  )
    return data["compilerMessage"];
  const key = OWN_SENTENCES[diagnostic.code];
  return key === undefined ? undefined : t(key);
}

/** Compiler details stay in Log; Problems uses current drawn names. */
export function compilerProblemMessage(
  diagnostic: Diagnostic,
  document: WorkflowDocument | undefined,
  registry: ProblemSchemaRegistry | undefined,
): MessageParts | undefined {
  const declineData = diagnostic.data?.["conversionDecline"];
  if (
    declineData !== null &&
    typeof declineData === "object" &&
    !Array.isArray(declineData)
  ) {
    const decline = declineData as Readonly<Record<string, unknown>>;
    const input =
      typeof decline["input"] === "string"
        ? messageName("input", decline["input"])
        : undefined;
    if (input !== undefined) {
      if (decline["kind"] === "wired")
        return tNames("problemBox.importSelectorWired", { input });
      if (decline["kind"] === "controlled")
        return tNames("problemBox.importSelectorControlled", { input });
      const value = decline["value"];
      return value === undefined
        ? tNames("problemBox.importNoMatchUnset", { input })
        : tNames("problemBox.importNoMatchValue", {
            input,
            value:
              typeof value === "boolean"
                ? t(value ? "preview.value.on" : "preview.value.off")
                : typeof value === "string"
                  ? value
                  : JSON.stringify(value),
          });
    }
    if (decline["kind"] === "review")
      return tNames("problemBox.importReviewAvailable");
    if (decline["kind"] === "ambiguous")
      return tNames("problemBox.importReplacementAmbiguous");
    if (decline["kind"] === "unmarkedWidgets")
      return tNames("problemBox.importReplacementValues");
    if (decline["kind"] === "registryUnavailable")
      return tNames("problemBox.importRulesUnavailable");
    return tNames(
      decline["kind"] === "noRule"
        ? "problemBox.importNodeUnavailable"
        : "problemBox.importNoMatch",
    );
  }
  const choice = diagnostic.data?.["boundaryChoice"];
  if (
    diagnostic.code === "boundary.branchInactive" &&
    choice !== null &&
    typeof choice === "object" &&
    !Array.isArray(choice) &&
    "node" in choice &&
    typeof choice.node === "string" &&
    "field" in choice &&
    typeof choice.field === "string" &&
    "option" in choice &&
    typeof choice.option === "string"
  ) {
    return tNames("problemBox.boundaryNamedOptionInactive", {
      node: messageName("node", choice.node),
      field: messageName("input", choice.field),
      option: choice.option,
    });
  }
  if (diagnostic.severity === "warning") {
    const workflowSentences: Readonly<Record<string, string>> = {
      "doc.view.groupCycle": "layoutGroupCycle",
      "doc.boundary.dangling": "innerNodeGone",
      "env.stamp-malformed": "savedPacksUnreadable",
      "env.node-missing": "savedNodeMissing",
      "env.node-drift": "savedNodeChanged",
      "doc.region.gatherNonConcrete": "collectedTypeUnknown",
      "doc.region.flattenNonConcrete": "collectedTypeUnknown",
      "doc.region.lastNonConcrete": "outputTypeUnknown",
      "import.link.malformed": "importConnectionUnreadable",
      "import.node.malformed": "importNodeUnreadable",
      "import.reroute.cycle": "importRerouteCycle",
      "import.schema.missing": "importNodeUnavailable",
      "import.widgets.missing": "importDefault",
      "import.dynamic.autogrowUnsupported": "importGroupValues",
      "import.dynamic.ledChoice": "importChoiceValues",
      "import.dynamic.unknownSelector": "importChoiceValues",
      "import.dynamic.autogrowWireUnknown": "importGroupConnection",
      "import.dynamic.autogrowWireAmbiguous": "importGroupConnection",
      "import.node.mode": "importNodeActive",
      "import.reroute.netFed": "importRerouteNet",
      "import.reroute.absorbed": "importRerouteNet",
      "import.primitive.dropped": "importValueDropped",
      "import.link.dangling": "importConnectionNodeGone",
      "import.link.slot": "importConnectionRowGone",
      "import.group.malformed": "importGroupUnreadable",
      "import.reroute.nativeDropped": "importReroutePositions",
      "import.translation.ambiguous": "importReplacementAmbiguous",
      "import.translation.unmarkedWidgets": "importReplacementValues",
      "import.translation.cycle": "importReplacementCycle",
      "import.translation.sourceBody": "importReplacementUnavailable",
      "import.subgraphs.boundaryTypeConflict": "importSubgraphTypes",
      "import.subgraphs.obsoleteInput": "importSubgraphRowGone",
      "import.subgraphs.boundaryUnresolved": "importSubgraphRows",
      "replace.value.dropped": "replacementValuesDropped",
      "replace.spread.dropped": "replacementValuesDropped",
      "replace.controller.dropped": "replacementControlDropped",
      "replace.dynamic.dropped": "replacementGroupDropped",
      "replace.link.dropped": "replacementConnectionDropped",
      "replace.net.sinkDropped": "replacementConnectionDropped",
      "replace.output.dropped": "replacementOutputDropped",
      "replace.net.dropped": "replacementNetDropped",
      "subgraph.extract.placementFallback": "subgraphPlacementFallback",
      "subgraph.extract.groupEmptied": "subgraphGroupEmptied",
      "extension.uses-missing": "extensionDependencyMissing",
      "extension.contribution-kind-skipped": "extensionPartUnsupported",
      "extension.node-decoration-failed": "extensionDecorationFailed",
      "workspace.tabs.reconnecting": "workspaceReconnecting",
      "collab.conflict.rebase": "sharedEditConflict",
      "collab.conflict.undo": "sharedUndoConflict",
      "collab.conflict.redo": "sharedRedoConflict",
    };
    const sentence =
      diagnostic.data?.["replacementFailed"] === true
        ? "importReplacementFailed"
        : workflowSentences[diagnostic.code];
    const key =
      sentence === undefined
        ? OWN_SENTENCES[diagnostic.code]
        : `problemBox.${sentence}`;
    if (key !== undefined) {
      const rowName = diagnostic.data?.["rowName"];
      const parts = tNames(key);
      const row =
        typeof rowName === "string"
          ? messageName("input", rowName)
          : typeof diagnostic.data?.["groupName"] === "string"
            ? messageName("node", diagnostic.data["groupName"])
            : undefined;
      return row === undefined ? parts : [row, " ", ...parts];
    }
  }
  if (
    diagnostic.code === "compile.schema.unknown" ||
    diagnostic.code === "validation.unknown-node-type"
  ) {
    const target =
      document === undefined
        ? undefined
        : diagnosticNodeTargets(diagnostic, document)[0];
    const nodeType =
      diagnostic.data?.["nodeType"] ??
      (target?.graphId === undefined
        ? undefined
        : document?.graphs[target.graphId]?.nodes[target.nodeId]?.type);
    const removed: Readonly<Record<string, string>> = {
      CheckpointLoader: "problemBox.removedCheckpointConfig",
      "dinkster.models.checkpoint_loader": "problemBox.removedCheckpointConfig",
      DiffusersLoader: "problemBox.removedDiffusers",
      "dinkster.models.diffusers_loader": "problemBox.removedDiffusers",
      Preview3D: "problemBox.removedPreview3d",
      "dinkster.3d.preview3_d": "problemBox.removedPreview3d",
      PerpNeg: "problemBox.removedPerpNeg",
      "dinkster.sampling.perp_neg": "problemBox.removedPerpNeg",
      ControlNetApply: "problemBox.removedControlNet",
      "dinkster.conditioning.control_net_apply": "problemBox.removedControlNet",
      wanBlockSwap: "problemBox.removedBlockSwap",
      "dinkster.wan.wan_block_swap": "problemBox.removedBlockSwap",
    };
    const key = typeof nodeType === "string" ? removed[nodeType] : undefined;
    if (key !== undefined) return tNames(key);
  }
  if (diagnostic.origin === "validation") {
    if (typeof diagnostic.data?.["nodeMessage"] === "string") return undefined;
    const key =
      ENGINE_SENTENCES[diagnostic.code] ?? APP_CHECK_SENTENCES[diagnostic.code];
    return key === undefined ? undefined : tNames(key);
  }
  if (
    diagnostic.origin !== "compile" ||
    typeof diagnostic.data?.["nodeMessage"] === "string"
  )
    return undefined;
  if (
    diagnostic.code === "dinksterGraph.gatherNonConcrete" ||
    diagnostic.code === "dinksterGraph.flattenNonConcrete"
  ) {
    const occurrence = diagnostic.anchor?.occurrence;
    const resolved =
      occurrence === undefined || document === undefined
        ? undefined
        : resolveNodeOccurrence(document, occurrence);
    const node =
      resolved === undefined
        ? undefined
        : document?.graphs[resolved.graphId]?.nodes[resolved.nodeId];
    const child = node === undefined ? undefined : subgraphDefIdOf(node.type);
    const port =
      diagnostic.anchor?.port?.port ??
      String(diagnostic.data?.["inputId"] ?? "");
    const output = boundaryItems(
      child === undefined ? undefined : document?.graphs[child]?.boundary,
      "outputs",
    ).find((item) => item.id === port);
    return tNames("problemBox.collectedOutputTypeUnknown", {
      output: messageName("output", output?.displayName ?? port),
    });
  }
  if (diagnostic.code === "compile.region.bypassUnsupported")
    return tNames("problemBox.repeatCannotBypass");
  const cycle = diagnostic.data?.["cycle"];
  if (
    diagnostic.code === "dinksterGraph.cycle" &&
    Array.isArray(cycle) &&
    cycle.every((title) => typeof title === "string")
  ) {
    const others = (cycle as readonly string[])
      .slice(1)
      .map((title) => messageName("node", title));
    return others.length === 0
      ? tNames("problemBox.cycleSelf")
      : tNames("problemBox.cycle", { nodes: nameList(others) });
  }
  const input = diagnostic.data?.["input"];
  const output = diagnostic.data?.["output"];
  if (
    diagnostic.code === "compile.port.unknownInput" &&
    typeof input === "string"
  )
    return tNames("problemBox.inputGone", {
      input: messageName("input", input),
    });
  if (
    diagnostic.code === "compile.port.unknownOutput" &&
    typeof output === "string"
  ) {
    const count = diagnostic.data?.["wireCount"];
    return typeof count === "number" && count > 1
      ? tNames("problemBox.outputGoneMany", {
          output: messageName("output", output),
          count,
        })
      : tNames("problemBox.outputGone", {
          output: messageName("output", output),
        });
  }
  if (
    diagnostic.code === "compile.value.unknownInput" &&
    typeof input === "string"
  )
    return tNames("problemBox.fieldGone", {
      field: messageName("input", input),
    });
  if (
    diagnostic.code === "compile.bypass.unrouted" &&
    typeof diagnostic.data?.["outputName"] === "string"
  ) {
    return tNames("problemBox.bypassNoInput", {
      output: messageName("output", diagnostic.data["outputName"]),
    });
  }
  if (
    diagnostic.code === "compile.tap.novalue" ||
    diagnostic.code === "compile.knownValue.novalue" ||
    diagnostic.code === "compile.tap.secret"
  ) {
    const field = diagnostic.data?.["inputName"];
    return typeof field === "string" &&
      typeof diagnostic.data?.["secret"] === "boolean"
      ? tNames(
          diagnostic.data["secret"]
            ? "problemBox.secretNotPassed"
            : "problemBox.noValueToPass",
          { field: messageName("input", field) },
        )
      : tNames("problemBox.noValueHere");
  }
  if (diagnostic.code.startsWith("boundary.") && document !== undefined) {
    for (const ref of diagnostic.refs ?? []) {
      const owner =
        ref.graphId === undefined || ref.nodeId === undefined
          ? undefined
          : document.graphs[ref.graphId]?.nodes[ref.nodeId];
      const childId =
        owner === undefined ? undefined : subgraphDefIdOf(owner.type);
      const child =
        childId === undefined ? undefined : document.graphs[childId];
      const side = ref.direction === "input" ? "inputs" : "outputs";
      const candidates =
        child?.boundary === undefined
          ? []
          : side === "inputs"
            ? boundaryItems(child.boundary, "inputs")
            : [
                ...boundaryItems(child.boundary, "outputs"),
                ...boundaryItems(child.boundary, "inputs").filter(
                  (entry) => entry.binds.kind === "construct",
                ),
              ];
      const item = candidates.find(
        (entry) =>
          entry.id === ref.portId ||
          (entry.binds.kind === "construct" &&
            ref.portId?.startsWith(`${entry.id}.`) === true),
      );
      if (item === undefined) continue;
      if (diagnostic.code === "boundary.danglingNode")
        return tNames("problemBox.innerNodeGone");
      if (item.binds.kind !== "port") continue;
      const origin = diagnostic.data?.["boundarySource"] as
        | DiagnosticRef
        | undefined;
      const source =
        origin?.graphId !== undefined && origin.nodeId !== undefined
          ? document.graphs[origin.graphId]?.nodes[origin.nodeId]
          : child?.nodes[item.binds.node];
      const title =
        source?.title ||
        (source === undefined || registry === undefined
          ? undefined
          : documentResolver(document, registry.resolve)(source.type)
              ?.displayName);
      if (diagnostic.code === "boundary.unknownPort") {
        return ref.direction === "input"
          ? title === undefined
            ? tNames("problemBox.inputSourceGone")
            : tNames("problemBox.namedInputSourceGone", {
                node: messageName("node", title),
              })
          : title === undefined
            ? tNames("problemBox.outputSourceGone")
            : tNames("problemBox.namedOutputSourceGone", {
                node: messageName("node", title),
              });
      }
      if (
        diagnostic.code === "boundary.memberMissing" &&
        ref.direction === "input" &&
        title !== undefined
      ) {
        return tNames("problemBox.memberGone", {
          node: messageName("node", title),
        });
      }
    }
  }
  const own = ownSentence(diagnostic);
  if (own !== undefined) return [own];
  // Reaching the generic sentences below means a run check has no sentence of its own, which is a bug.
  const rawNames: string[] = [];
  if (document !== undefined && registry !== undefined) {
    const resolve = documentResolver(document, registry.resolve);
    for (const target of diagnosticNodeTargets(diagnostic, document)) {
      const node =
        target.graphId === undefined
          ? undefined
          : document.graphs[target.graphId]?.nodes[target.nodeId];
      if (node === undefined) continue;
      const schema = resolve(node.type);
      const title = node.title || schema?.displayName;
      if (title !== undefined) {
        if (node.id !== title) rawNames.push(node.id);
        if (node.type !== title) rawNames.push(node.type);
      }
      for (const row of schema === undefined
        ? []
        : [...inputsOf(schema), ...outputsOf(schema)]) {
        if (row.displayName !== undefined && row.displayName !== row.id)
          rawNames.push(row.id);
      }
    }
  }
  const message = diagnostic.message;
  const compilerWords =
    message.includes("[") ||
    /\b(?:boundary|port)\b/iu.test(message) ||
    rawNames.some((name) =>
      new RegExp(
        `(^|['"./])${name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}($|['".:/])`,
        "u",
      ).test(message),
    );
  return compilerWords
    ? tNames(
        diagnosticBlocksExecution(diagnostic)
          ? "problemBox.cannotRunWiring"
          : "problemBox.wiringWarning",
      )
    : undefined;
}

/** Adds drawn names without exposing compiler addresses in Problems. */
export function problemDisplay(
  diagnostic: Diagnostic,
  document: WorkflowDocument | undefined,
  registry: ProblemSchemaRegistry | undefined,
): string {
  const compilerMessage = compilerProblemMessage(
    diagnostic,
    document,
    registry,
  );
  if (compilerMessage !== undefined) return messagePlainText(compilerMessage);
  if (typeof diagnostic.data?.["nodeMessage"] === "string")
    return diagnostic.message;
  if (
    document === undefined ||
    registry === undefined ||
    diagnostic.refs?.length === 0 ||
    diagnostic.refs === undefined
  ) {
    return diagnostic.message;
  }
  const resolve = documentResolver(document, registry.resolve);
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const ref of diagnostic.refs) {
    const label = displayRef(document, resolve, ref);
    if (label !== undefined && !seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }
  return labels.length === 0
    ? diagnostic.message
    : `${labels.join("; ")}: ${diagnostic.message}`;
}

export interface NodeProblemGroup {
  readonly key: string;
  readonly graphId: string;
  readonly nodeId?: string;
  readonly instancePath?: readonly string[];
  readonly places?: number;
  readonly lines: readonly NodeProblemLine[];
  readonly members?: readonly NodeProblemGroup[];
}

declare const __DINKSTER_COMPARE_INTERFACES__: boolean;
const comparingGroups =
  typeof __DINKSTER_COMPARE_INTERFACES__ !== "undefined" &&
  __DINKSTER_COMPARE_INTERFACES__;

/**
 * Whether grouping problems reads the same from both documents: the same
 * graphs, each with the same wires, boundary and nodes of the same types.
 * Grouping never reads a node's values, title or place, so an edit of
 * those leaves the groups as they were.
 */
export function sameProblemPlaces(
  a: WorkflowDocument,
  b: WorkflowDocument,
): boolean {
  if (a === b || a.graphs === b.graphs) return a.root === b.root;
  if (a.root !== b.root) return false;
  const ids = Object.keys(a.graphs);
  const otherIds = Object.keys(b.graphs);
  if (ids.length !== otherIds.length) return false;
  return ids.every((id, at) => {
    if (otherIds[at] !== id) return false;
    const before = a.graphs[id];
    const after = b.graphs[id];
    if (before === after) return true;
    if (
      before === undefined ||
      after === undefined ||
      before.links !== after.links ||
      before.nets !== after.nets ||
      before.reroutes !== after.reroutes ||
      before.boundary !== after.boundary
    )
      return false;
    if (before.nodes === after.nodes) return true;
    const nodes = Object.keys(before.nodes);
    const otherNodes = Object.keys(after.nodes);
    return (
      nodes.length === otherNodes.length &&
      nodes.every((node, at) => {
        const was = before.nodes[node]!;
        const is = after.nodes[node];
        return otherNodes[at] === node && (was === is || was.type === is!.type);
      })
    );
  });
}

interface GroupedProblems {
  readonly diagnostics: readonly Diagnostic[];
  // Weak, so a closed workflow is not held for its problems.
  document: WeakRef<WorkflowDocument>;
  readonly view: string;
  readonly groups: readonly NodeProblemGroup[];
}

// The badge, the Problems panel and the canvas group the same problems again
// after every edit, before the checks have answered for it.
const recentGroups: GroupedProblems[] = [];
const RECENT_GROUPS = 8;
// Some problems are made anew on every read; comparing a whole new list costs more than grouping it.
const UNSHARED_DIAGNOSTICS = 32;
const sameDiagnostics = (
  before: readonly Diagnostic[],
  after: readonly Diagnostic[],
): boolean => {
  let unshared = 0;
  return before.every(
    (diagnostic, at) =>
      diagnostic === after[at] ||
      (++unshared <= UNSHARED_DIAGNOSTICS &&
        structuralEqual(diagnostic, after[at])),
  );
};
const emptyPlaces = { root: "", graphs: {} } as unknown as WorkflowDocument;

/** Shared findings count once in Problems; canvas projection retains every occurrence. */
export function groupNodeProblems(
  diagnostics: readonly Diagnostic[],
  document: WorkflowDocument,
  graphId: string,
  instancePath: readonly string[] | undefined,
  mergeShared = true,
): readonly NodeProblemGroup[] {
  const view = JSON.stringify([graphId, instancePath ?? null, mergeShared]);
  const index = recentGroups.findIndex(
    (entry) =>
      entry.view === view &&
      entry.diagnostics.length === diagnostics.length &&
      sameProblemPlaces(entry.document.deref() ?? emptyPlaces, document) &&
      sameDiagnostics(entry.diagnostics, diagnostics),
  );
  if (index >= 0) {
    const entry = recentGroups[index]!;
    recentGroups.splice(index, 1);
    recentGroups.push(entry);
    entry.document = new WeakRef(document);
    // Lines name the diagnostics given now, which may be equal copies of the ones grouped.
    const now = new Map(
      entry.diagnostics.flatMap((diagnostic, at) =>
        diagnostic === diagnostics[at]
          ? []
          : [[diagnostic, diagnostics[at]!] as const],
      ),
    );
    const regroup = (group: NodeProblemGroup): NodeProblemGroup => ({
      ...group,
      lines: group.lines.map((line) =>
        now.has(line.diagnostic)
          ? { ...line, diagnostic: now.get(line.diagnostic)! }
          : line,
      ),
      ...(group.members === undefined
        ? {}
        : { members: group.members.map(regroup) }),
    });
    const groups = now.size === 0 ? entry.groups : entry.groups.map(regroup);
    if (
      comparingGroups &&
      JSON.stringify(groups) !==
        JSON.stringify(
          groupProblems(
            diagnostics,
            document,
            graphId,
            instancePath,
            mergeShared,
          ),
        )
    ) {
      throw new Error(
        "Problems grouped for an earlier document differ from a fresh grouping",
      );
    }
    return groups;
  }
  const groups = groupProblems(
    diagnostics,
    document,
    graphId,
    instancePath,
    mergeShared,
  );
  recentGroups.push({
    diagnostics,
    document: new WeakRef(document),
    view,
    groups,
  });
  if (recentGroups.length > RECENT_GROUPS) recentGroups.shift();
  return groups;
}

function groupProblems(
  diagnostics: readonly Diagnostic[],
  document: WorkflowDocument,
  graphId: string,
  instancePath: readonly string[] | undefined,
  mergeShared: boolean,
): readonly NodeProblemGroup[] {
  const groups = new Map<
    string,
    NodeProblemGroup & { lines: NodeProblemLine[] }
  >();
  const paths = new Map<string, readonly string[][]>();
  const visit = (
    id: string,
    path: readonly string[],
    parents: ReadonlySet<string>,
  ): void => {
    if (parents.has(id)) return;
    paths.set(id, [...(paths.get(id) ?? []), [...path]]);
    for (const node of Object.values(document.graphs[id]?.nodes ?? {})) {
      const child = subgraphDefIdOf(node.type);
      if (child !== undefined)
        visit(child, [...path, node.id], new Set([...parents, id]));
    }
  };
  visit(document.root, [], new Set());
  for (const diagnostic of uniqueProblemDiagnostics(
    withoutSupersededTypeProblems(diagnostics),
    document,
  )) {
    if (
      diagnostic.anchor?.occurrence !== undefined &&
      resolveNodeOccurrence(document, diagnostic.anchor.occurrence) ===
        undefined
    )
      continue;
    if (mergeShared && hasOuterInputProblem(diagnostic, diagnostics, document))
      continue;
    const targets = diagnosticNodeTargets(diagnostic, document);
    const places =
      targets.length === 0
        ? [
            {
              nodeId: undefined,
              graphId:
                diagnostic.refs?.find((ref) => ref.graphId !== undefined)
                  ?.graphId ?? document.root,
              instancePath: undefined,
            },
          ]
        : targets.flatMap((target) => {
            const into = target.graphId ?? graphId;
            const exact =
              target.instancePath ??
              (target.graphId === undefined && into === graphId
                ? instancePath
                : undefined);
            return (
              exact === undefined ? (paths.get(into) ?? [[]]) : [exact]
            ).map((path) => ({
              nodeId: target.nodeId,
              graphId: into,
              instancePath: path,
            }));
          });
    const seen = new Set<string>();
    for (const place of places) {
      if (
        place.nodeId !== undefined &&
        document.graphs[place.graphId]?.nodes[place.nodeId] === undefined
      )
        continue;
      if (
        missingBoundarySource(diagnostic) !== undefined &&
        place.nodeId !== undefined &&
        !missingBoundaryUsed(
          document,
          diagnostic,
          place.graphId,
          place.nodeId,
          place.instancePath,
        )
      )
        continue;
      const key = JSON.stringify([
        place.graphId,
        place.instancePath ?? null,
        place.nodeId ?? null,
      ]);
      if (seen.has(key)) continue;
      seen.add(key);
      const group: NodeProblemGroup & { lines: NodeProblemLine[] } = groups.get(
        key,
      ) ?? {
        key,
        graphId: place.graphId,
        ...(place.nodeId === undefined ? {} : { nodeId: place.nodeId }),
        ...(place.instancePath === undefined
          ? {}
          : { instancePath: place.instancePath }),
        lines: [],
      };
      const row =
        place.nodeId === undefined
          ? undefined
          : diagnosticRow(diagnostic, place.nodeId, undefined);
      const rule =
        diagnostic.code === "node.rule.failed"
          ? diagnostic.data?.["rule"]
          : undefined;
      if (
        !group.lines.some(
          (line) =>
            line.row === row &&
            line.diagnostic.code === diagnostic.code &&
            (rule === undefined
              ? line.diagnostic.message === diagnostic.message
              : line.diagnostic.data?.["rule"] === rule),
        )
      ) {
        group.lines.push({
          kind: problemKindOf(diagnostic),
          diagnostic,
          ...(row === undefined ? {} : { row }),
        });
      }
      groups.set(key, group);
    }
  }
  let result: readonly NodeProblemGroup[] = [...groups.values()];
  if (mergeShared) {
    const innerRefusals = (
      group: NodeProblemGroup,
      row: string,
      code: string,
      parents = new Set<string>(),
    ): boolean => {
      const node =
        group.nodeId === undefined
          ? undefined
          : document.graphs[group.graphId]?.nodes[group.nodeId];
      const child = node === undefined ? undefined : subgraphDefIdOf(node.type);
      if (child === undefined || parents.has(child)) return false;
      const boundary = boundaryItems(
        document.graphs[child]?.boundary,
        "inputs",
      ).find((item) => item.id === row);
      const path = [...(group.instancePath ?? []), group.nodeId!];
      return [boundary?.binds, ...(boundary?.alsoBinds ?? [])].some(
        (binding) => {
          if (binding?.kind !== "port") return false;
          return (
            [...groups.values()].some(
              (inner) =>
                inner.graphId === child &&
                inner.nodeId === binding.node &&
                inner.instancePath?.length === path.length &&
                inner.instancePath.every((id, index) => id === path[index]) &&
                inner.lines.some(
                  (line) =>
                    line.row === binding.port && line.diagnostic.code === code,
                ),
            ) ||
            innerRefusals(
              {
                key: "",
                graphId: child,
                nodeId: binding.node,
                instancePath: path,
                lines: [],
              },
              binding.port,
              code,
              new Set([...parents, child]),
            )
          );
        },
      );
    };
    result = result
      .map((group) => ({
        ...group,
        lines: group.lines.filter(
          (line) =>
            line.row === undefined ||
            ![
              "solve.listIntoScalar",
              "solve.scalarIntoList",
              "validation.list-into-scalar",
              "validation.scalar-into-list",
            ].includes(line.diagnostic.code) ||
            !innerRefusals(group, line.row, line.diagnostic.code),
        ),
      }))
      .filter((group) => group.lines.length > 0);
    const findings = new Map<
      string,
      { group: NodeProblemGroup; line: NodeProblemLine }[]
    >();
    for (const group of result)
      for (const line of group.lines) {
        const source = missingBoundarySource(line.diagnostic);
        const key = JSON.stringify(
          source !== undefined
            ? [source, line.kind]
            : [
                group.graphId,
                group.nodeId ?? group.key,
                line.row,
                line.kind,
                line.diagnostic.code,
                line.diagnostic.data?.["nodeMessage"] ??
                  line.diagnostic.data?.["compilerMessage"] ??
                  line.diagnostic.message,
              ],
        );
        const entries = findings.get(key) ?? [];
        entries.push({ group, line });
        findings.set(key, entries);
      }
    const merged = new Map<
      string,
      NodeProblemGroup & { lines: NodeProblemLine[] }
    >();
    for (const entries of findings.values()) {
      const missing =
        missingBoundarySource(entries[0]!.line.diagnostic) !== undefined;
      entries.sort(
        (a, b) =>
          ((a.group.instancePath?.length ?? 0) -
            (b.group.instancePath?.length ?? 0)) *
          (missing ? -1 : 1),
      );
      const { group, line } = entries[0]!;
      const paths = entries
        .map((entry) => [
          ...(entry.group.instancePath ?? []),
          entry.group.nodeId,
        ])
        .filter(
          (path, index, all) =>
            !missing ||
            !all.some(
              (child, other) =>
                other !== index &&
                child.length > path.length &&
                path.every((id, at) => id === child[at]),
            ),
        );
      const places = [
        ...new Set(paths.map((path) => JSON.stringify(path))),
      ].sort();
      const key = JSON.stringify([
        group.graphId,
        group.nodeId ?? group.key,
        places,
      ]);
      const block = merged.get(key) ?? {
        ...group,
        key,
        ...(places.length > 1 ? { places: places.length } : {}),
        lines: [],
      };
      block.lines.push(line);
      merged.set(key, block);
    }
    result = [...merged.values()];
    const unavailable = (line: NodeProblemLine) =>
      line.diagnostic.code === "schema.unresolvedType" &&
      (line.diagnostic.data?.["conversionDecline"] as JsonObject | undefined)?.[
        "kind"
      ] === "registryUnavailable";
    const members = result.flatMap((group) => {
      const lines = group.lines.filter(unavailable);
      return lines.length === 0 ? [] : [{ ...group, lines }];
    });
    if (members.length > 1)
      result = [
        {
          key: "import-rules-unavailable",
          graphId: document.root,
          members,
          lines: [members[0]!.lines[0]!],
        },
        ...result
          .map((group) => ({
            ...group,
            lines: group.lines.filter((line) => !unavailable(line)),
          }))
          .filter((group) => group.lines.length > 0),
      ];
  }
  return result
    .map((group) => ({
      ...group,
      lines: [...group.lines].sort(
        (a, b) => Number(b.kind === "error") - Number(a.kind === "error"),
      ),
    }))
    .sort(
      (a, b) =>
        Number(b.lines.some((line) => line.kind === "error")) -
        Number(a.lines.some((line) => line.kind === "error")),
    );
}
