import {
  buildSceneKept,
  defaultTokens,
  structuralEqual,
  type BuildSceneInput,
  type OutputTextMap,
  type Scene,
  type SceneKeep,
  type WidgetMeasure,
} from "@dinkster/canvas";
import {
  asNodeId,
  changedAroundUses,
  changedWorkflowParts,
  documentResolver,
  occurrenceDynamicView,
  occurrenceTypeSolver,
  setLocale,
  type OccurrenceSolveKeep,
  subgraphDefIdOf,
  uncounted,
  type NodeSchema,
  type SchemaResolver,
  type WorkflowDocument,
} from "@dinkster/core";
import type { ViewRead } from "./workflow-view-worker.js";
import { videoInputFacts } from "./video-frames.js";
import { deriveSceneOverlays } from "./scene-overlays.js";

export interface WorkflowScenesInput {
  readonly document: WorkflowDocument;
  readonly schemas: ReadonlyMap<string, NodeSchema>;
  readonly authoritativeSchemas?: boolean;
  readonly typeDisplayNames: SchemaResolver["typeDisplayNames"];
  readonly typeAcceptance: ReturnType<
    NonNullable<SchemaResolver["typeAcceptance"]>
  >;
  readonly locale: string;
  readonly seedControllerEnabled: boolean;
  readonly schemasPending: boolean;
  readonly catalogPending?: boolean;
  /** The graph on screen. Without `presentation` the page already has its picture, so only the other graphs are worked out. */
  readonly current: {
    readonly path: readonly string[];
    readonly graphId: string;
    readonly presentation?: Pick<
      BuildSceneInput,
      | "buttonNoticeHeights"
      | "fieldStatus"
      | "missingNodeTitles"
      | "editorControls"
      | "occurrence"
    >;
  };
  readonly onlyCurrent?: boolean;
  readonly importMirrorPreviews?: boolean;
  readonly live: boolean;
  readonly recordedInputFacts?: boolean;
  readonly recordedOutputs?: Readonly<Record<string, unknown>> | undefined;
  readonly lookupGeneration?: number | undefined;
  readonly widgetMeasureKey?: string;
  readonly listCountChoices?: BuildSceneInput["listCountChoices"];
  readonly listCountFallback?: BuildSceneInput["listCountFallback"];
}
export type WorkflowScenes = readonly {
  readonly scene: Scene;
  readonly path: readonly string[];
  readonly outputTexts?: OutputTextMap;
}[];

/** What the last complete pictures remembered, by root graph, and where this call puts what it remembers. */
export interface WorkflowSceneKeeps {
  readonly prior: ReadonlyMap<string, WorkflowGraphKeep>;
  readonly next: Map<string, WorkflowGraphKeep>;
  /**
   * Whether the host has answered the question with this key. A caller that
   * discards the pictures of a call with unanswered questions passes it, so
   * a question still unanswered does not make that call build a kept picture again.
   */
  readonly answered?: (key: string) => boolean;
}

/** What is kept for one graph: its picture, and its solve by each of the two solvers the pictures share. */
export interface WorkflowGraphKeep {
  readonly scene?: SceneKeep;
  readonly types?: OccurrenceSolveKeep;
  readonly projection?: OccurrenceSolveKeep;
  /** Held under the root graph: the pictures of the graphs seen through subgraph nodes, as last built together. */
  readonly uses?: KeptUses;
  /** Held under the root graph: media facts worked out for each node input, while its wired part and recorded facts stand. */
  readonly inputFacts?: KeptInputFacts;
}

interface KeptInputFact {
  readonly graphId: string;
  readonly nodeId: string;
  readonly field: string;
  readonly answer: ReturnType<NonNullable<BuildSceneInput["inputFacts"]>>;
  readonly files: ReadonlyMap<string, unknown>;
  readonly askedHost: boolean;
}

interface KeptInputFacts {
  readonly graphs: WorkflowDocument["graphs"];
  readonly root: WorkflowDocument["root"];
  readonly lineage: WorkflowDocument["lineage"];
  readonly recordedInputFacts: boolean;
  readonly recordedOutputs: Readonly<Record<string, unknown>> | undefined;
  readonly lookupGeneration: number | undefined;
  readonly seedControllerEnabled: boolean;
  readonly currentGraph: string;
  readonly currentPath: string;
  readonly schemas: ReadonlyMap<string, NodeSchema>;
  readonly byKey: ReadonlyMap<string, KeptInputFact>;
}

function regionsChanged(
  before: WorkflowDocument["graphs"],
  after: WorkflowDocument["graphs"],
): boolean {
  if (before === after) return false;
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const was = before[id];
    const now = after[id];
    if (was === now) continue;
    if (was === undefined || now === undefined) {
      if (
        Object.values((was ?? now)!.nodes).some(
          (node) => node.region !== undefined,
        )
      )
        return true;
      continue;
    }
    if (was.nodes === now.nodes) continue;
    for (const nid of new Set([
      ...Object.keys(was.nodes),
      ...Object.keys(now.nodes),
    ])) {
      const a = was.nodes[nid];
      const b = now.nodes[nid];
      if (a !== b && (a?.region !== undefined || b?.region !== undefined))
        return true;
    }
  }
  return false;
}

/** One answer the host gave while a picture was built. */
interface HostRead {
  readonly method: string;
  readonly args: readonly unknown[];
  readonly answer: unknown;
}

/**
 * The picture of each graph seen through a subgraph node, by its path. One
 * stands while its graphs are the same and laid out the same, nothing
 * changed in the group of wired nodes the first node of its path is in at
 * the top level, no graph gained or lost a use, and the host gives every
 * answer it gave before.
 */
interface KeptUses {
  readonly graphs: WorkflowDocument["graphs"];
  /** Everything else a picture depends on, the same for all of them. */
  readonly whole: readonly unknown[];
  readonly schemas: ReadonlyMap<string, NodeSchema>;
  readonly views: WorkflowDocument["view"];
  readonly byPath: ReadonlyMap<
    string,
    {
      readonly entry: WorkflowScenes[number];
      readonly reads: readonly HostRead[];
    }
  >;
}

declare const __DINKSTER_COMPARE_INTERFACES__: boolean;
const comparing =
  typeof __DINKSTER_COMPARE_INTERFACES__ !== "undefined" &&
  __DINKSTER_COMPARE_INTERFACES__;
// Sizes cannot change while the caller passes keeps, and a kept picture asks for none.
const SIZE_READS = new Set([
  "measure",
  "widgetMeasure",
  "representations",
  "unavailable",
]);
// Stands among the recorded answers for the facts of one video input.
const INPUT_FACTS = "inputFacts";

/**
 * Scene construction runs with captured host measurement and fact answers.
 * With `keeps`, a root picture keeps the nodes the change since `keeps.prior`
 * cannot have affected. The caller passes them only while text and widget
 * sizes cannot have changed, and adopts `keeps.next` only from a call in
 * which every question to the host was answered.
 */
export function workflowScenes(
  input: WorkflowScenesInput,
  read?: (query: ViewRead) => unknown,
  factCache = new Map<string, ReturnType<typeof videoInputFacts>>(),
  keeps?: WorkflowSceneKeeps,
): WorkflowScenes {
  setLocale(input.locale);
  // The pictures hold functions made here. Those must not reach the last pictures, or each picture would hold the one before it:
  // whatever holds the last pictures is cleared before returning.
  let keeping = keeps;
  // The answers the picture now being built got from the host, sizes apart.
  let reads: HostRead[] | undefined;
  const ask = (method: string, args: readonly unknown[]): unknown => {
    const answer = read?.({
      key: JSON.stringify([method, args]),
      method,
      args,
    });
    if (reads !== undefined && !SIZE_READS.has(method))
      reads.push({ method, args, answer });
    return answer;
  };
  const base = Object.assign((type: string) => input.schemas.get(type), {
    typeDisplayNames: input.typeDisplayNames,
    typeAcceptance: () => input.typeAcceptance,
  });
  const resolve = documentResolver(input.document, base);
  const sameSchemas = (before: ReadonlyMap<string, NodeSchema>): boolean =>
    before === input.schemas ||
    (before.size === input.schemas.size &&
      [...before].every(
        ([type, schema]) => input.schemas.get(type) === schema,
      ));
  const fileFacts: NonNullable<BuildSceneInput["fileFacts"]> = (digest) =>
    ask("file", [digest]) as ReturnType<
      NonNullable<BuildSceneInput["fileFacts"]>
    >;
  const currentPathKey = JSON.stringify(input.current.path);
  let factsBefore = keeping?.prior.get(input.document.root)?.inputFacts;
  if (
    factsBefore !== undefined &&
    (factsBefore.root !== input.document.root ||
      factsBefore.lineage !== input.document.lineage ||
      factsBefore.recordedInputFacts !== (input.recordedInputFacts === true) ||
      factsBefore.recordedOutputs !== input.recordedOutputs ||
      !sameSchemas(factsBefore.schemas))
  ) {
    factsBefore = undefined;
  }
  const factsChanged =
    factsBefore === undefined || factsBefore.graphs === input.document.graphs
      ? undefined
      : changedWorkflowParts(factsBefore.graphs, input.document.graphs);
  const sameFiles =
    factsBefore !== undefined &&
    input.lookupGeneration !== undefined &&
    factsBefore.lookupGeneration === input.lookupGeneration;
  const sameHostFacts =
    factsBefore !== undefined &&
    factsBefore.seedControllerEnabled === input.seedControllerEnabled &&
    factsBefore.currentGraph === input.current.graphId &&
    factsBefore.currentPath === currentPathKey &&
    !regionsChanged(factsBefore.graphs, input.document.graphs);
  let standingFacts: Map<string, KeptInputFact> | undefined;
  if (factsBefore !== undefined) {
    standingFacts = new Map();
    const recording = reads;
    reads = undefined;
    for (const [key, entry] of factsBefore.byKey) {
      if (
        input.document.graphs[entry.graphId]?.nodes[entry.nodeId] === undefined
      )
        continue;
      if (factsChanged?.has(entry.graphId, entry.nodeId) === true) continue;
      if (entry.askedHost && !sameHostFacts) continue;
      if (
        entry.files.size > 0 &&
        !sameFiles &&
        ![...entry.files].every(([digest, was]) => {
          const cur = fileFacts(digest);
          return (
            keeping?.answered?.(JSON.stringify(["file", [digest]])) === false ||
            cur === was ||
            structuralEqual(cur, was)
          );
        })
      )
        continue;
      standingFacts.set(key, entry);
    }
    reads = recording;
  }
  let nextFacts =
    keeping === undefined
      ? undefined
      : new Map<string, KeptInputFact>(standingFacts);
  const inputFacts = new Map<
    string,
    ReturnType<NonNullable<BuildSceneInput["inputFacts"]>>
  >();
  const computeInputFacts = (
    graphId: string,
    nodeId: string,
    field: string,
    remember: boolean,
  ): ReturnType<NonNullable<BuildSceneInput["inputFacts"]>> => {
    const key = JSON.stringify([graphId, nodeId, field]);
    const graph = input.document.graphs[graphId];
    const recording = reads;
    reads = undefined;
    const files = new Map<string, unknown>();
    const trackedFileFacts: NonNullable<BuildSceneInput["fileFacts"]> = (
      digest,
    ) => {
      const found = fileFacts(digest);
      files.set(digest, found);
      return found;
    };
    const chosen =
      remember && factCache.has(key)
        ? factCache.get(key)
        : graph &&
          videoInputFacts(graph, base, trackedFileFacts, nodeId, field);
    if (remember) factCache.set(key, chosen);
    const askedHost = Boolean(
      input.recordedInputFacts && !(chosen && !chosen.pending?.length),
    );
    const answer = !askedHost
      ? chosen
      : (ask("input", [graphId, nodeId, field, chosen]) as ReturnType<
          NonNullable<BuildSceneInput["inputFacts"]>
        >);
    reads = recording;
    if (remember)
      nextFacts?.set(key, { graphId, nodeId, field, answer, files, askedHost });
    return answer;
  };
  const inputFactsStand = (
    graphId: string,
    nodeId: string,
    field: string,
    priorAnswer: unknown,
  ): boolean => {
    const entry = standingFacts?.get(JSON.stringify([graphId, nodeId, field]));
    if (
      entry === undefined ||
      (entry.answer !== priorAnswer &&
        !structuralEqual(entry.answer, priorAnswer))
    )
      return false;
    if (comparing) {
      const fresh = uncounted(() =>
        computeInputFacts(graphId, nodeId, field, false),
      );
      if (!structuralEqual(fresh, entry.answer)) {
        throw new Error(
          `Kept input facts for ${graphId}/${nodeId}.${field} differ from fresh facts`,
        );
      }
    }
    return true;
  };
  // Worked out here from the files the host knows, so a kept picture checks the facts themselves and not the questions behind them.
  const inputFactsOf: NonNullable<BuildSceneInput["inputFacts"]> = (
    graphId,
    nodeId,
    field,
  ) => {
    const key = JSON.stringify([graphId, nodeId, field]);
    if (!inputFacts.has(key)) {
      const entry = standingFacts?.get(key);
      if (entry !== undefined) {
        if (comparing) {
          const fresh = uncounted(() =>
            computeInputFacts(graphId, nodeId, field, false),
          );
          if (!structuralEqual(fresh, entry.answer)) {
            throw new Error(
              `Kept input facts for ${graphId}/${nodeId}.${field} differ from fresh facts`,
            );
          }
        }
        inputFacts.set(key, entry.answer);
      } else {
        inputFacts.set(key, computeInputFacts(graphId, nodeId, field, true));
      }
    }
    const answer = inputFacts.get(key);
    reads?.push({
      method: INPUT_FACTS,
      args: [graphId, nodeId, field],
      answer,
    });
    return answer;
  };
  const answersSame = (asked: HostRead): boolean => {
    if (asked.method === INPUT_FACTS) {
      const [gId, nId, field] = asked.args as [string, string, string];
      return (
        inputFactsStand(gId, nId, field, asked.answer) ||
        structuralEqual(inputFactsOf(gId, nId, field), asked.answer)
      );
    }
    const answer = ask(asked.method, asked.args);
    return (
      keeping?.answered?.(JSON.stringify([asked.method, asked.args])) ===
        false || structuralEqual(answer, asked.answer)
    );
  };
  const widgetMeasure: WidgetMeasure = (spec) =>
    ask("widgetMeasure", [spec]) as ReturnType<WidgetMeasure>;
  widgetMeasure.representations = (spec) =>
    ask("representations", [spec]) as ReturnType<
      NonNullable<WidgetMeasure["representations"]>
    >;
  widgetMeasure.unavailable = (spec) => ask("unavailable", [spec]) as boolean;
  const listCountEstimateOf: NonNullable<
    BuildSceneInput["listCountEstimateOf"]
  > = (path, node, port) =>
    ask("listCount", [path, node, port]) as ReturnType<
      NonNullable<BuildSceneInput["listCountEstimateOf"]>
    >;
  // One pair of solvers for every graph drawn here: each picture needs the types of the graphs around it.
  const keptBy = (solver: "types" | "projection") =>
    keeping === undefined
      ? {}
      : {
          kept: {
            prior: (graphId: string) => keeping?.prior.get(graphId)?.[solver],
            out: (graphId: string, keep: OccurrenceSolveKeep) => {
              keeping?.next.set(graphId, {
                ...keeping.next.get(graphId),
                [solver]: keep,
              });
            },
          },
        };
  const solvers = {
    types: occurrenceTypeSolver(input.document, resolve, keptBy("types")),
    projection: occurrenceTypeSolver(input.document, resolve, {
      estimateOf: listCountEstimateOf,
      ...(input.live ? { fileFacts } : {}),
      ...keptBy("projection"),
    }),
  };
  const result: {
    scene: Scene;
    path: readonly string[];
    outputTexts?: OutputTextMap;
  }[] = [];
  const currentGraph = input.current.graphId;
  // Pictures seen through subgraph nodes are kept only by a call that builds all of them, so each is checked against the call before.
  const whole = [
    input.typeDisplayNames,
    input.typeAcceptance,
    input.locale,
    input.seedControllerEnabled,
    input.schemasPending,
    input.live,
    input.recordedInputFacts === true,
    input.importMirrorPreviews,
    input.document.root,
    input.document.occurrenceTopologies,
    input.document.occurrenceListCounts,
    input.document.environment,
    input.document.ext,
    input.document.previews,
    JSON.stringify([input.listCountChoices, input.listCountFallback]),
  ];
  let usesBefore =
    keeping === undefined || input.onlyCurrent
      ? undefined
      : keeping.prior.get(input.document.root)?.uses;
  let uses =
    usesBefore !== undefined &&
    usesBefore.whole.length === whole.length &&
    usesBefore.whole.every((value, index) => value === whole[index]) &&
    sameSchemas(usesBefore.schemas)
      ? usesBefore
      : undefined;
  let changedParts =
    uses === undefined
      ? undefined
      : changedAroundUses(uses.graphs, input.document.graphs);
  let usesNow =
    keeping === undefined || input.onlyCurrent
      ? undefined
      : new Map<
          string,
          { entry: WorkflowScenes[number]; reads: readonly HostRead[] }
        >();
  // The graphs a picture of `graphId` can show: the graph and every graph used inside it.
  const laidOutSame = (graphId: string, seen = new Set<string>()): boolean => {
    if (seen.has(graphId)) return true;
    seen.add(graphId);
    if (
      uses?.views.graphs[graphId] !== input.document.view.graphs[graphId] ||
      uses?.graphs[graphId] !== input.document.graphs[graphId]
    )
      return false;
    return Object.values(input.document.graphs[graphId]?.nodes ?? {}).every(
      (node) => {
        const child = subgraphDefIdOf(node.type);
        return child === undefined || laidOutSame(child, seen);
      },
    );
  };
  // The subgraph nodes a picture is seen through, each in the graph that holds it.
  const ownersLaidOutSame = (path: readonly string[]): boolean => {
    let holder: string | undefined = input.document.root;
    for (const id of path) {
      if (
        holder === undefined ||
        uses?.views.graphs[holder]?.nodes[id] !==
          input.document.view.graphs[holder]?.nodes[id]
      )
        return false;
      // A graph between the top level and the one shown is itself shown by a kept picture only if it is the same graph.
      if (
        holder !== input.document.root &&
        uses?.graphs[holder] !== input.document.graphs[holder]
      )
        return false;
      const type: string | undefined =
        input.document.graphs[holder]?.nodes[id]?.type;
      holder = type === undefined ? undefined : subgraphDefIdOf(type);
    }
    return true;
  };
  const visit = (
    graphId: string,
    path: readonly string[],
    ancestors: ReadonlySet<string>,
  ): void => {
    if (ancestors.has(graphId)) return;
    const isCurrent =
      graphId === currentGraph &&
      JSON.stringify(path) === JSON.stringify(input.current.path);
    if (!isCurrent || input.current.presentation !== undefined)
      build(graphId, path, isCurrent);
    if (input.onlyCurrent) return;
    for (const node of Object.values(
      input.document.graphs[graphId]?.nodes ?? {},
    )) {
      const child = subgraphDefIdOf(node.type);
      if (child !== undefined)
        visit(child, [...path, node.id], new Set([...ancestors, graphId]));
    }
  };
  const build = (
    graphId: string,
    path: readonly string[],
    isCurrent: boolean,
  ): void => {
    if (path.length === 0 || isCurrent || usesNow === undefined) {
      result.push(buildOne(graphId, path, isCurrent));
      return;
    }
    const key = JSON.stringify([graphId, path]);
    const before = uses?.byPath.get(key);
    if (
      before !== undefined &&
      !changedParts!.usesChanged &&
      !changedParts!.groupChanged(input.document.root, path[0]!) &&
      uses!.views.occurrenceReroutes ===
        input.document.view.occurrenceReroutes &&
      ownersLaidOutSame(path) &&
      laidOutSame(graphId) &&
      before.reads.every(answersSame)
    ) {
      if (comparing) {
        const fresh = structuredClone(
          uncounted(() => buildOne(graphId, path, false)),
        );
        if (
          !structuralEqual(fresh.scene, before.entry.scene) ||
          !structuralEqual(fresh.outputTexts, before.entry.outputTexts)
        ) {
          throw new Error(
            `Kept picture of graph ${graphId} seen through ${path.join("/")} differs from a fresh one`,
          );
        }
      }
      usesNow.set(key, before);
      result.push(before.entry);
      return;
    }
    reads = [];
    // A picture holds functions made in this call, and through them all this call worked out. The copy kept is what the
    // page would be sent: the picture's values alone.
    const entry = structuredClone(buildOne(graphId, path, false));
    usesNow.set(key, { entry, reads });
    reads = undefined;
    result.push(entry);
  };
  const buildOne = (
    graphId: string,
    path: readonly string[],
    isCurrent: boolean,
  ): WorkflowScenes[number] => {
    const kept = buildSceneKept(
      {
        document: input.document,
        graphId,
        resolve,
        schemasPending: input.schemasPending,
        ...(keeping === undefined
          ? {}
          : {
              keepToken: JSON.stringify([
                input.locale,
                input.live,
                input.recordedInputFacts === true,
              ]),
            }),
        ...(input.listCountChoices === undefined
          ? {}
          : { listCountChoices: input.listCountChoices }),
        ...(input.listCountFallback === undefined
          ? {}
          : { listCountFallback: input.listCountFallback }),
        listCountEstimateOf,
        solvers,
        tokens: { ...defaultTokens, typeDisplayNames: input.typeDisplayNames },
        seedControllerEnabled: input.seedControllerEnabled,
        ...(path.length === 0
          ? {}
          : {
              occurrence: {
                owner: {
                  instancePath: path.slice(0, -1).map(asNodeId),
                  node: asNodeId(path.at(-1)!),
                },
                plannerAvailable: false,
              },
            }),
        ...(isCurrent ? input.current.presentation : {}),
        measure: (text, role) => (ask("measure", [text, role]) as number) ?? 0,
        widgetMeasure,
        renderVirtualNode: (node) =>
          ask("virtual", [node]) as ReturnType<
            NonNullable<BuildSceneInput["renderVirtualNode"]>
          >,
        ...(input.live
          ? ({
              lookupAnswers: (lookup, args) =>
                ask("lookup", [lookup, args]) as ReturnType<
                  NonNullable<BuildSceneInput["lookupAnswers"]>
                >,
              fileFacts,
              inputFacts: inputFactsOf,
              inputFactsStand,
            } satisfies Partial<BuildSceneInput>)
          : {}),
        storedValueProblem: (row, value) =>
          ask("problem", [graphId, path, row, value]) as boolean,
        ...(path.length === 0
          ? {}
          : {
              occurrenceView: occurrenceDynamicView(
                input.document,
                resolve,
                path,
                input.document.root,
              ),
            }),
      },
      path.length === 0 ? keeping?.prior.get(graphId)?.scene : undefined,
    );
    // Only a picture seen directly starts from what the last one remembered. What a picture seen through a subgraph node
    // remembers would never be read, and it holds every node of that picture with all that was worked out for it.
    if (kept.keep !== undefined && path.length === 0)
      keeping?.next.set(graphId, {
        ...keeping.next.get(graphId),
        scene: kept.keep,
      });
    const scene = kept.scene;
    const outputTexts =
      input.importMirrorPreviews === undefined
        ? undefined
        : deriveSceneOverlays({
            scene,
            exec: undefined,
            graphId,
            doc: input.document,
            def: input.document.graphs[graphId],
            instancePath: path,
            frozen: false,
            exactProducer: undefined,
            resolveSchema: resolve,
            mirrorPreviews: input.importMirrorPreviews,
            previewRendererFor: () => undefined,
            loader: {
              sourceFor: () => undefined,
              peekSource: () => undefined,
              resolve: () => undefined,
            },
            values: undefined,
          }).outputTexts;
    return {
      scene,
      path,
      ...(outputTexts === undefined ? {} : { outputTexts }),
    };
  };
  visit(
    input.onlyCurrent ? currentGraph : input.document.root,
    input.onlyCurrent ? input.current.path : [],
    new Set(),
  );
  if (usesNow !== undefined) {
    keeping?.next.set(input.document.root, {
      ...keeping.next.get(input.document.root),
      uses: {
        graphs: input.document.graphs,
        whole,
        schemas: input.schemas,
        views: input.document.view,
        byPath: usesNow,
      },
    });
  }
  if (nextFacts !== undefined) {
    keeping?.next.set(input.document.root, {
      ...keeping.next.get(input.document.root),
      inputFacts: {
        graphs: input.document.graphs,
        root: input.document.root,
        lineage: input.document.lineage,
        recordedInputFacts: input.recordedInputFacts === true,
        recordedOutputs: input.recordedOutputs,
        lookupGeneration: input.lookupGeneration,
        seedControllerEnabled: input.seedControllerEnabled,
        currentGraph: input.current.graphId,
        currentPath: currentPathKey,
        schemas: input.schemas,
        byKey: nextFacts,
      },
    });
  }
  // The pictures and what the solves kept ask these solvers after this call, and would hold all they solved here: the
  // solve of every graph and of every graph seen through a subgraph node. A later question solves again.
  solvers.types.forget();
  solvers.projection.forget();
  keeping = undefined;
  factsBefore = standingFacts = nextFacts = undefined;
  usesBefore = uses = changedParts = usesNow = undefined;
  return result;
}
