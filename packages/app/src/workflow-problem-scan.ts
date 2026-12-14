import {
  activeLocale,
  asNodeId,
  changedWorkflowParts,
  companionSourcesOf,
  defaultNumberProblems,
  effectiveOccurrenceTopology,
  graphWiresOf,
  uncounted,
  wireTouchedNodes,
  documentNodeResolver,
  documentResolver,
  isSaveTarget,
  occurrenceDynamicView,
  schemaForEditorRole,
  storedNumberFixes,
  storedRuleFixes,
  storedSaveTargetFixes,
  subgraphDefIdOf,
  type ActionViewHost,
  type CompanionPreparedGraphs,
  type CompanionSourceMap,
  type Diagnostic,
  type NodeSchema,
  type SchemaResolver,
  type StepPlace,
  type StoredProblemFix,
  type GraphWires,
  type NodeData,
  type StoredSaveTargetFix,
  type WorkflowDocument,
} from "@dinkster/core";

declare const __DINKSTER_COMPARE_INTERFACES__: boolean;
const comparing =
  typeof __DINKSTER_COMPARE_INTERFACES__ !== "undefined" &&
  __DINKSTER_COMPARE_INTERFACES__;

interface KeptPlace {
  readonly node: NodeData;
  readonly schema: NodeSchema | undefined;
  /** Whether the check read along a wire, or the node is seen through a subgraph node and so follows the graphs around it. */
  readonly wired: boolean;
  readonly defaultNumbers: readonly Diagnostic[];
  readonly fixes: readonly StoredProblemFix[];
  readonly saveTargets: readonly StoredSaveTargetFix[];
}

/**
 * What one scan remembers so the next checks again only the nodes an edit
 * can have affected. A node is remembered when checking it asked the host
 * nothing. One that read only the node, its declaration and which of its
 * sockets are wired stands while those are the same; one that read along a
 * wire stands while nothing changed in its part of the workflow.
 */
export interface ProblemScanKeep {
  readonly graphs: ReadonlyMap<string, GraphWires>;
  readonly documentGraphs: WorkflowDocument["graphs"];
  readonly places: ReadonlyMap<string, KeptPlace>;
  /** Everything else a check depends on; a difference checks every node again. */
  readonly whole: readonly unknown[];
}

export interface ProblemScanKeeps {
  readonly prior: ProblemScanKeep | undefined;
  readonly out: (keep: ProblemScanKeep) => void;
}

export interface WorkflowProblemInput {
  readonly document: WorkflowDocument;
  readonly schemas: ReadonlyMap<string, NodeSchema>;
  readonly typeDisplayNames: SchemaResolver["typeDisplayNames"];
  readonly typeAcceptance: ReturnType<
    NonNullable<SchemaResolver["typeAcceptance"]>
  >;
  readonly numbersOnly?: boolean;
}

export interface WorkflowProblems {
  readonly fixes: readonly StoredProblemFix[];
  readonly saveTargets: readonly StoredSaveTargetFix[];
  readonly companions: ReadonlyMap<string, CompanionSourceMap>;
  readonly defaultNumbers?: readonly Diagnostic[];
}

export function scanWorkflowProblems(
  input: WorkflowProblemInput,
  reads: Pick<ActionViewHost, "lookupAnswers" | "fileFacts">,
  keeps?: ProblemScanKeeps,
): WorkflowProblems {
  const { document, schemas, numbersOnly = false } = input;
  const base = Object.assign((type: string) => schemas.get(type), {
    forEditorRole: (role: string) =>
      schemaForEditorRole(schemas.values(), role),
    typeDisplayNames: input.typeDisplayNames,
    typeAcceptance: () => input.typeAcceptance,
  });
  const resolve = documentResolver(document, base);
  const resolveNode = documentNodeResolver(document, base);
  const occurrences = new Map<
    string,
    ReturnType<typeof occurrenceDynamicView>
  >();
  // Set when checking the node at hand read along a wire, and when it asked the host.
  let outside = false;
  let asked = false;
  const noting = <Args extends unknown[], Result>(
    provider: ((...args: Args) => Result) | undefined,
  ) =>
    provider === undefined
      ? undefined
      : (...args: Args): Result => {
          asked = true;
          return provider(...args);
        };
  const lookupAnswers = noting(reads.lookupAnswers);
  const fileFacts = noting(reads.fileFacts);
  const topologies = new Map<
    string,
    ReturnType<typeof effectiveOccurrenceTopology>
  >();
  const host: ActionViewHost = {
    // One occurrence's wires serve every node looked at inside it.
    occurrenceTopologyFor: (_, path) => {
      const key = JSON.stringify(path);
      const owner = {
        instancePath: path.slice(0, -1).map(asNodeId),
        node: asNodeId(path.at(-1)!),
      };
      let topology = topologies.get(key);
      if (topology === undefined)
        topologies.set(
          key,
          (topology = effectiveOccurrenceTopology(document, resolve, owner)),
        );
      else if (
        comparing &&
        uncounted(() =>
          JSON.stringify(effectiveOccurrenceTopology(document, resolve, owner)),
        ) !== JSON.stringify(topology)
      ) {
        throw new Error(
          `The kept wires of occurrence '${key}' differ from fresh ones`,
        );
      }
      return topology;
    },
    ...(lookupAnswers === undefined ? {} : { lookupAnswers }),
    ...(fileFacts === undefined ? {} : { fileFacts }),
    onOutsideRead: () => {
      outside = true;
    },
    schemaResolverFor: () => resolve,
    schemaOf: (_, graph, node, path) =>
      resolveNode(graph, node, path?.map(asNodeId)),
    occurrenceViewFor: (_, path) => {
      const key = JSON.stringify(path);
      let occurrence = occurrences.get(key);
      if (occurrence === undefined) {
        occurrence = occurrenceDynamicView(
          document,
          resolve,
          path,
          document.root,
          resolveNode,
        );
        occurrences.set(key, occurrence);
      }
      return occurrence;
    },
  };
  function* visit(
    graphId: string,
    instancePath: readonly string[],
    ancestors: ReadonlySet<string>,
  ): Generator<StepPlace> {
    if (ancestors.has(graphId)) return;
    for (const node of Object.values(document.graphs[graphId]?.nodes ?? {})) {
      yield { graphId, nodeId: node.id, instancePath };
      const child = subgraphDefIdOf(node.type);
      if (child !== undefined)
        yield* visit(
          child,
          [...instancePath, node.id],
          new Set([...ancestors, graphId]),
        );
    }
  }
  function* places(): Generator<StepPlace> {
    yield* visit(document.root, [], new Set());
    for (const graph of Object.keys(document.graphs))
      if (graph !== document.root) yield* visit(graph, [], new Set());
  }
  const fixes = new Map<string, StoredProblemFix>();
  const saveTargets = new Map<string, StoredSaveTargetFix>();
  const defaultNumbers: Diagnostic[] = [];
  let companions: Map<string, CompanionSourceMap> | undefined;
  const occurrenceCauses = new Set<string>();
  const checkSaveTargets =
    !numbersOnly &&
    Object.values(document.graphs).some((graph) =>
      Object.values(graph.nodes).some((node) =>
        Object.values(node.values).some(isSaveTarget),
      ),
    );
  const whole = [
    input.typeAcceptance,
    input.typeDisplayNames,
    activeLocale.get().tag,
    numbersOnly,
    checkSaveTargets,
    reads.lookupAnswers !== undefined,
    reads.fileFacts !== undefined,
    document.root,
    document.occurrenceTopologies,
    document.occurrenceListCounts,
  ];
  const prior =
    keeps?.prior !== undefined &&
    keeps.prior.whole.length === whole.length &&
    keeps.prior.whole.every((value, index) => value === whole[index])
      ? keeps.prior
      : undefined;
  const touched = new Map<
    string,
    ReturnType<typeof wireTouchedNodes> | undefined
  >();
  const changedParts =
    prior === undefined
      ? undefined
      : changedWorkflowParts(prior.documentGraphs, document.graphs);
  const keptPlaces =
    keeps === undefined ? undefined : new Map<string, KeptPlace>();
  type Checked = Pick<KeptPlace, "defaultNumbers" | "fixes" | "saveTargets">;
  const check = (place: StepPlace): Checked => {
    const schema = schemas.get(
      document.graphs[place.graphId]!.nodes[place.nodeId]!.type,
    );
    const checkRules =
      !numbersOnly &&
      (schema === undefined || (schema.validate?.length ?? 0) > 0);
    return {
      defaultNumbers: numbersOnly
        ? []
        : defaultNumberProblems(document, place, host),
      fixes: [
        ...storedNumberFixes(document, place, host),
        ...(checkRules ? storedRuleFixes(document, place, host) : []),
      ],
      saveTargets: checkSaveTargets
        ? storedSaveTargetFixes(document, place, host, new Set())
        : [],
    };
  };
  for (const place of places()) {
    let checked: Checked;
    if (keptPlaces === undefined) checked = check(place);
    else {
      const graph = document.graphs[place.graphId]!;
      const node = graph.nodes[place.nodeId]!;
      const seenThrough = (place.instancePath?.length ?? 0) > 0;
      const schema = resolveNode(
        place.graphId,
        node,
        (place.instancePath ?? []).map(asNodeId),
      );
      const key = JSON.stringify(
        seenThrough
          ? [place.graphId, place.nodeId, place.instancePath]
          : [place.graphId, place.nodeId],
      );
      const before = prior?.places.get(key);
      if (!touched.has(place.graphId)) {
        const was = prior?.graphs.get(place.graphId);
        touched.set(
          place.graphId,
          was === undefined ? undefined : wireTouchedNodes(was, graph),
        );
      }
      const wires = touched.get(place.graphId);
      if (
        before !== undefined &&
        before.node === node &&
        before.schema === schema &&
        wires !== undefined &&
        !wires.all &&
        !wires.nodes.has(node.id) &&
        (!before.wired || !changedParts!.has(place.graphId, place.nodeId))
      ) {
        checked = before;
        keptPlaces.set(key, before);
        if (
          comparing &&
          uncounted(() =>
            JSON.stringify(check(place), (_key, value) =>
              typeof value === "bigint" ? String(value) : value,
            ),
          ) !==
            JSON.stringify(
              {
                defaultNumbers: before.defaultNumbers,
                fixes: before.fixes,
                saveTargets: before.saveTargets,
              },
              (_key, value) =>
                typeof value === "bigint" ? String(value) : value,
            )
        ) {
          throw new Error(
            `Kept problems of node '${place.nodeId}' differ from a fresh check`,
          );
        }
      } else {
        outside = false;
        asked = false;
        checked = check(place);
        if (!asked)
          keptPlaces.set(key, {
            node,
            schema,
            wired: outside || seenThrough,
            ...checked,
          });
      }
    }
    defaultNumbers.push(...checked.defaultNumbers);
    for (const fix of checked.fixes) {
      const cause = JSON.stringify([
        place.graphId,
        place.nodeId,
        fix.kind,
        fix.kind === "rule" ? fix.rule : fix.valueKey,
        fix.stamp,
      ]);
      if (place.instancePath?.length) occurrenceCauses.add(cause);
      else if (place.graphId !== document.root && occurrenceCauses.has(cause))
        continue;
      const key = JSON.stringify([
        place.graphId,
        place.instancePath ?? [],
        place.nodeId,
        fix.kind,
        fix.kind === "rule" ? fix.rule : fix.valueKey,
      ]);
      if (!fixes.has(key)) fixes.set(key, fix);
    }
    for (const fix of checked.saveTargets) {
      const key = JSON.stringify([
        place.graphId,
        place.instancePath,
        place.nodeId,
        fix.valueKey,
      ]);
      if (!saveTargets.has(key)) saveTargets.set(key, fix);
    }
  }
  keeps?.out({
    documentGraphs: document.graphs,
    graphs: new Map(
      Object.entries(document.graphs).map(([id, graph]) => [
        id,
        graphWiresOf(graph),
      ]),
    ),
    places: keptPlaces!,
    whole,
  });
  return {
    fixes: [...fixes.values()],
    saveTargets: [...saveTargets.values()],
    defaultNumbers,
    // Edit checks need fixes, not the linked values displayed by the Problems view.
    // Reading or transferring the complete result still includes those values.
    get companions() {
      if (companions !== undefined) return companions;
      companions = new Map();
      const prepared: CompanionPreparedGraphs = new WeakMap();
      if (!numbersOnly)
        for (const place of places()) {
          const occurrence = JSON.stringify([
            place.graphId,
            place.instancePath ?? [],
          ]);
          if (!companions.has(occurrence))
            companions.set(
              occurrence,
              companionSourcesOf(
                document.graphs[place.graphId]!,
                undefined,
                undefined,
                resolve,
                { document, instancePath: place.instancePath ?? [], prepared },
              ),
            );
        }
      return companions;
    },
  };
}
