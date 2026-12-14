import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import {
  applyOpsToDocument,
  asConnectionId,
  coreCommandRegistry,
  countWork,
  countWorkUntilDone,
  DocumentStore,
  ElaborationMemory,
  importLitegraph,
  loadDocument,
  parseDinksterNodes,
  syntheticWorkflow,
  typeAcceptanceFromDinksterWire,
  type CommandInvocation,
  type DinksterNodesPayload,
  type JsonObject,
  type NodeSchema,
  type WorkCounts,
  type WorkflowDocument,
} from "@dinkster/core";
import {
  scanWorkflowProblems,
  type ProblemScanKeep,
} from "../src/workflow-problem-scan.js";
import {
  availabilityStands,
  comparisonCompile,
  fullScopeClosure,
  liveRecipe,
  type ComparisonCompileInput,
  type KeptLiveRecipe,
  type LiveRecipeInput,
  type SentLiveRecipe,
} from "../src/selection-execution-scopes.js";
import {
  displayCompanionSources,
  type DisplayCompanionInput,
  type DisplayCompanionResult,
} from "../src/display-companion-sources.js";
import {
  problemFields,
  type ProblemFields,
  type ProblemFieldsInput,
} from "../src/problem-fields.js";
import {
  workflowDependencies,
  type WorkflowDependencies,
  type WorkflowDependenciesInput,
} from "../src/workflow-asset-locations.js";
import {
  workflowCommand,
  type WorkflowCommandInput,
} from "../src/workflow-command.js";
import {
  workflowReplacements,
  type WorkflowReplacements,
  type WorkflowReplacementsInput,
} from "../src/workflow-replacements.js";
import { receiveWorkflowScenes } from "../src/workflow-scene-transfer.js";
import {
  workflowScenes,
  type WorkflowSceneKeeps,
  type WorkflowScenes,
  type WorkflowScenesInput,
} from "../src/workflow-scenes.js";
import {
  WORKFLOW_PRIORITY_COMPILES,
  WORKFLOW_PRIORITY_DISPLAYED_SCENE,
  WORKFLOW_PRIORITY_OTHER_SCENES,
  WORKFLOW_PRIORITY_READERS,
  WorkflowThreadPool,
} from "../src/workflow-thread.js";
import {
  WorkflowThreadServer,
  type WorkflowThreadInboundMessage,
} from "../src/workflow-thread-server.js";
import { WorkflowViewWorker } from "../src/workflow-view-worker.js";
import { usedSchemasForMap } from "../src/workflow-worker-snapshot.js";

const fixture = (path: string): unknown =>
  JSON.parse(
    readFileSync(new URL(`../../core/${path}`, import.meta.url), "utf8"),
  );
const catalog = fixture(
  "fixtures/recorded-edits-catalog.json",
) as DinksterNodesPayload;
const schemas = new Map<string, NodeSchema>([
  ...Object.entries(
    fixture("test/fixtures/synthetic-schemas.json") as Record<
      string,
      NodeSchema
    >,
  ),
  ...parseDinksterNodes(catalog).schemas,
]);
const typeAcceptance = typeAcceptanceFromDinksterWire(catalog)!;

/**
 * The most each kind of work may be done after an edit to one node, whatever
 * the size of the workflow. An edit touches the node and its wired neighbours,
 * and each is asked for by the picture and the problem scan.
 * The root picture reads wiring from two graphs it derives (the shown wires and
 * the solver's) and the scan from a third; after a wire edit the wires before
 * and after are compared once for all of them and the nodes are grouped by their
 * wires again. Types are solved for the group of wired nodes the edit is in,
 * which reads that group's wires alone; a wire edit can leave two such groups.
 */
const LIMITS: Readonly<WorkCounts> = {
  interfaceRequests: 20,
  interfacesFromNothing: 4,
  declarationReads: 1,
  typeSolves: 1,
  wiringIndexes: 6,
  fedFieldWalks: 0,
  scenes: 1,
  nodeLayouts: 20,
};

/**
 * Kinds over their limit today. Each listed row must fail, so the change that fixes one removes it here.
 * Nodes seen through a subgraph node are checked for problems every time.
 */
const OVER_LIMIT: readonly (keyof WorkCounts)[] = [];
const OVER_LIMIT_WITH_SUBGRAPHS: readonly (keyof WorkCounts)[] = [
  "interfaceRequests",
];

function generated(nodes: number): WorkflowDocument {
  return loadDocument(
    syntheticWorkflow({ chains: nodes / 10, chainLength: 10, body: "blur" }),
  ).document!;
}

function imported(): WorkflowDocument {
  const translations = [...schemas.values()].flatMap((schema) =>
    (schema.replacements ?? []).map((rule) => ({ schema, rule })),
  );
  return importLitegraph(
    fixture("fixtures/workflows/minimax-h3-animation.json") as JsonObject,
    (type) => schemas.get(type),
    undefined,
    translations,
    schemas.values(),
  ).document!;
}

/** What the background works out for one accepted document: the picture, then the problem scan. */
function serve(
  document: WorkflowDocument,
  memory: ElaborationMemory,
  kept: { prior: WorkflowSceneKeeps["prior"]; scan?: ProblemScanKeep },
): {
  readonly counts: Readonly<WorkCounts>;
  readonly drawn: number;
  readonly unknown: number;
} {
  const input: WorkflowScenesInput = {
    document,
    schemas,
    typeDisplayNames: undefined,
    typeAcceptance,
    locale: "en-US",
    seedControllerEnabled: true,
    schemasPending: false,
    live: false,
    onlyCurrent: true,
    current: { path: [], graphId: document.root, presentation: {} },
  };
  const { result, counts } = countWork(() => {
    memory.activate(document, schemas);
    const keeps = { prior: kept.prior, next: new Map(kept.prior) };
    const scenes = workflowScenes(
      input,
      (query) =>
        query.method === "measure"
          ? String(query.args[0]).length * 7
          : undefined,
      undefined,
      keeps,
    ).map((entry) => entry.scene);
    kept.prior = keeps.next;
    scanWorkflowProblems(
      { document, schemas, typeDisplayNames: undefined, typeAcceptance },
      { lookupAnswers: () => undefined, fileFacts: () => undefined },
      {
        prior: kept.scan,
        out: (keep) => {
          kept.scan = keep;
        },
      },
    );
    return scenes;
  });
  const nodes = result.flatMap((scene) => scene.nodes);
  return {
    counts,
    drawn: nodes.length,
    unknown: nodes.filter((node) => node.missingSchema === true).length,
  };
}

/** One-node edits. Moves are left out: the page paints them without asking the background for a picture. */
function edits(
  document: WorkflowDocument,
  few: boolean,
): readonly (readonly [string, CommandInvocation])[] {
  const graphId = document.root;
  const graph = document.graphs[graphId]!;
  const ids = Object.keys(graph.nodes);
  const nodeId = ids[Math.floor(ids.length / 2)]!;
  const valued = Object.values(graph.nodes).find((node) =>
    Object.values(node.values).some((value) => typeof value === "number"),
  )!;
  const [inputId, value] = Object.entries(valued.values).find(
    ([, held]) => typeof held === "number",
  )!;
  const link = Object.values(graph.links)[
    Math.floor(Object.keys(graph.links).length / 2)
  ]!;
  const all: (readonly [string, CommandInvocation])[] = [
    [
      "set a value",
      {
        command: "node.setValue",
        params: {
          graphId,
          nodeId: valued.id,
          inputId,
          value: (value as number) + 1,
        },
      },
    ],
    [
      "disconnect a wire",
      { command: "link.disconnect", params: { graphId, linkId: link.id } },
    ],
    [
      "connect a wire",
      {
        command: "link.connect",
        params: {
          graphId,
          from: link.from,
          to: link.to,
        } as unknown as JsonObject,
      },
    ],
    [
      "set values",
      {
        command: "node.setValues",
        params: {
          graphId,
          nodeId: valued.id,
          values: { [inputId]: (value as number) + 2 },
        },
      },
    ],
    [
      "previews off",
      {
        command: "node.setPreviews",
        params: { graphId, nodeIds: [nodeId], previews: "off" },
      },
    ],
    [
      "use 16-bit picture storage",
      { command: "workflow.setImageStorageFloat16", params: { enabled: true } },
    ],
    [
      "group",
      {
        command: "view.createGroup",
        params: {
          graphId,
          title: "Group",
          bounds: { x: -900, y: -900, width: 300, height: 300 },
        },
      },
    ],
    [
      "rename",
      {
        command: "node.setTitle",
        params: { graphId, nodeId, title: "Renamed" },
      },
    ],
    [
      "minimize",
      {
        command: "view.setNodeCollapsed",
        params: { graphId, nodeIds: [nodeId], collapsed: true },
      },
    ],
    [
      "resize",
      {
        command: "view.setNodeSize",
        params: { graphId, nodeId, size: { width: 420, height: 300 } },
      },
    ],
    [
      "color",
      {
        command: "view.setNodeColor",
        params: { graphId, nodeId, color: "#335577" },
      },
    ],
    [
      "bypass",
      {
        command: "node.setMode",
        params: { graphId, nodeIds: [nodeId], mode: "bypassed" },
      },
    ],
    [
      "add a node",
      {
        command: "node.add",
        params: {
          graphId,
          type: "dinkster.image.image_blur",
          position: { x: 0, y: -400 },
          values: { blur_radius: 1, sigma: 1 },
        },
      },
    ],
    [
      "delete",
      { command: "node.remove", params: { graphId, nodeIds: [nodeId] } },
    ],
  ];
  return few ? all.slice(0, 2) : all;
}

/**
 * Registered commands with no sample edit above, so nothing counts the work they cause.
 * A new command must get a sample or be listed here; a listed command that gets a sample is removed.
 */
const NO_SAMPLE: readonly string[] = [
  "app.layout.add",
  "app.layout.move",
  "app.layout.moveMobile",
  "app.layout.remove",
  "app.layout.resetMobile",
  "app.layout.setGrid",
  "app.layout.setGroupTitle",
  "app.layout.setQueue",
  "app.layout.setText",
  "batch",
  "boundary.addBinding",
  "boundary.addItem",
  "boundary.arrange",
  "boundary.hideButton",
  "boundary.insertReroute",
  "boundary.removeBinding",
  "boundary.removeDisconnected",
  "boundary.renameItem",
  "boundary.setBinding",
  "boundary.setKeepUnusedPins",
  "boundary.setLimits",
  "boundary.setTooltip",
  "boundary.setVisible",
  "boundary.setWireHidden",
  "boundary.showButton",
  "boundary.showOnAncestor",
  "boundary.showOnSubgraphNode",
  "boundary.unbind",
  "clipboard.paste",
  "dynamic.compact",
  "dynamic.labelMember",
  "dynamic.labelMembers",
  "dynamic.materialize",
  "dynamic.moveMember",
  "dynamic.removeMember",
  "dynamic.selectOption",
  "dynamic.setOptions",
  "dynamic.specializeSlot",
  "dynamic.storeStartState",
  "graph.deleteItems",
  "image.applyAsset",
  "image.compositorApply",
  "import.complete",
  "link.rewire",
  "link.rewireSource",
  "net.connectInput",
  "net.create",
  "net.disconnectInput",
  "net.remove",
  "net.rename",
  "net.resetView",
  "net.setSource",
  "node.joinOutputs",
  "node.move",
  "node.replace",
  "node.setController",
  "node.setNumberChain",
  "occurrence.link.connect",
  "occurrence.link.disconnect",
  "occurrence.link.restore",
  "occurrence.link.rewire",
  "occurrence.link.rewireSource",
  "occurrence.localize",
  "occurrence.reroute.insert",
  "occurrence.reroute.move",
  "occurrence.reroute.remove",
  "occurrence.setListCount",
  "params.expose",
  "params.move",
  "params.setLabel",
  "params.unexpose",
  "previews.expose",
  "previews.move",
  "previews.setLabel",
  "previews.unexpose",
  "region.setBinding",
  "region.setCarriedPair",
  "region.setContinueOutput",
  "region.setMaxIterations",
  "region.setOutputRole",
  "region.setPortRole",
  "region.setRepeat",
  "reroute.add",
  "reroute.insert",
  "reroute.move",
  "reroute.remove",
  "selection.move",
  "subgraph.deleteDefinition",
  "subgraph.extract",
  "subgraph.flatten",
  "subgraph.import",
  "subgraph.removeUnusedDefinitions",
  "text.splice",
  "view.answerListCountEstimate",
  "view.clearBookmark",
  "view.initializePreviewSize",
  "view.moveBoundaryNode",
  "view.moveGroup",
  "view.navigate",
  "view.removeGroup",
  "view.setAllNetsDisplay",
  "view.setBookmark",
  "view.setEditorUnfolded",
  "view.setGroupBounds",
  "view.setGroupColor",
  "view.setGroupTitle",
  "view.setHistogramVisible",
  "view.setLineFolded",
  "view.setNetCollapsed",
  "view.setNetDisplay",
  "view.setNodeVideo",
  "view.setPictureHeight",
  "view.setPreviewFolded",
  "view.setSectionCollapsed",
  "view.setSubgraphFrame",
  "view.setTextBoxLines",
  "view.setWidgetRepresentation",
  "workflow.setPreviews",
];

it("has a sample edit, or a listing, for every registered command", () => {
  const sampled = new Set(
    edits(generated(100), false).map(([, invocation]) => invocation.command),
  );
  const registered = [...coreCommandRegistry().keys()];
  expect(
    registered.filter(
      (command) => !sampled.has(command) && !NO_SAMPLE.includes(command),
    ),
  ).toEqual([]);
  expect(
    NO_SAMPLE.filter(
      (command) => sampled.has(command) || !registered.includes(command),
    ),
  ).toEqual([]);
});

// Each picture of the 2,000-node workflow takes seconds, so it gets the two edits that change what nodes accept.
// The imported workflow has ten nodes this catalog does not declare: four notes, which the app
// draws itself, two LineArtPreprocessor from a pack no engine build serves, and four
// VHS_VideoCombine, whose replacement is newer than the recorded catalog.
describe.each([
  ["generated, 100 nodes", () => generated(100), false, 0, OVER_LIMIT],
  ["generated, 2,000 nodes", () => generated(2000), true, 0, OVER_LIMIT],
  [
    "imported MiniMax H3 animation workflow",
    imported,
    false,
    10,
    OVER_LIMIT_WITH_SUBGRAPHS,
  ],
] as const)(
  "work after an edit to one node: %s",
  (name, make, few, undeclared, over) => {
    let rows:
      | {
          readonly drawn: number;
          readonly unknown: number;
          readonly nodes: number;
          readonly worst: WorkCounts;
          readonly viewWalks: number;
        }
      | undefined;
    const measured = async (): Promise<NonNullable<typeof rows>> => {
      if (rows !== undefined) return rows;
      const document = make();
      const memory = new ElaborationMemory(false);
      const kept = { prior: new Map() };
      // The store keeps its own copy, and what is kept between pictures goes by the objects of one copy.
      const store = new DocumentStore(document, coreCommandRegistry());
      const open = serve(store.doc, memory, kept);
      const worst: WorkCounts = {
        interfaceRequests: 0,
        interfacesFromNothing: 0,
        declarationReads: 0,
        typeSolves: 0,
        wiringIndexes: 0,
        fedFieldWalks: 0,
        scenes: 0,
        nodeLayouts: 0,
      };
      let viewWalks = 0;
      for (const [label, invocation] of edits(document, few)) {
        // Let the test worker deliver pending reports between complete measurements.
        await setImmediate();
        const outcome = store.dispatch(invocation);
        if (!outcome.ok)
          throw new Error(
            `${label} was refused: ${JSON.stringify(outcome.diagnostics)}`,
          );
        const { counts } = serve(store.doc, memory, kept);
        for (const kind of Object.keys(worst) as (keyof WorkCounts)[])
          worst[kind] = Math.max(worst[kind], counts[kind]);
        if (invocation.command.startsWith("view."))
          viewWalks = Math.max(viewWalks, counts.fedFieldWalks);
      }
      return (rows = {
        drawn: open.drawn,
        unknown: open.unknown,
        nodes: Object.keys(document.graphs[document.root]!.nodes).length,
        worst,
        viewWalks,
      });
    };

    it("draws every node", { timeout: 120_000 }, async () => {
      const { drawn, unknown, nodes } = await measured();
      expect({ drawn, unknown }).toEqual({ drawn: nodes, unknown: undeclared });
    });

    for (const kind of Object.keys(LIMITS) as (keyof WorkCounts)[]) {
      const check = over.includes(kind) ? it.fails : it;
      check(
        `${kind} stays within ${LIMITS[kind]}`,
        { timeout: 120_000 },
        async () => {
          expect((await measured()).worst[kind]).toBeLessThanOrEqual(
            LIMITS[kind],
          );
        },
      );
    }

    it(
      "does not look again for the fields primitives feed after folding, resizing or colouring a node",
      { timeout: 120_000 },
      async () => {
        expect((await measured()).viewWalks).toBe(0);
      },
    );

    it("reports the counts", { timeout: 120_000 }, async () => {
      console.log(
        `work after one edit, ${name}: ${JSON.stringify((await measured()).worst)}`,
      );
    });
  },
);

/**
 * The most the checks that follow one accepted edit may do, whatever the size of the workflow: the edit is applied again
 * with its corrections, and the workflow is scanned for number and list problems before and after it.
 */
const CHECK_LIMITS: Partial<Readonly<WorkCounts>> = {
  interfaceRequests: 20,
  interfacesFromNothing: 2,
  typeSolves: 2,
  wiringIndexes: 7,
};

describe.each([
  ["generated, 100 nodes", () => generated(100)],
  // A test build checks every kept result against a fresh one, which at 2,000 nodes takes half a minute an edit.
  ["generated, 500 nodes", () => generated(500)],
] as const)("the checks after an edit to one node: %s", (name, make) => {
  it("stay within their limits", { timeout: 120_000 }, async () => {
    // The command worker holds each document as a store does, and receives the next as a patch of the last.
    let document = new DocumentStore(make(), coreCommandRegistry()).doc;
    const memory = new ElaborationMemory(false);
    let scan: ProblemScanKeep | undefined;
    const keeps = {
      get prior() {
        return scan;
      },
      out: (keep: ProblemScanKeep) => {
        scan = keep;
      },
    };
    const read = (query: { method: string; args: readonly unknown[] }) =>
      query.method === "measure" ? String(query.args[0]).length * 7 : undefined;
    const base: Omit<WorkflowCommandInput, "document" | "invocation"> = {
      schemas,
      typeDisplayNames: undefined,
      typeAcceptance,
      locale: "en-US",
      seedControllerEnabled: true,
      graphId: document.root,
      path: [],
      keptNumberCauses: new Map(),
      actionSchemasAvailable: true,
      checkNumbers: true,
      checkItems: true,
    };
    const worst: Partial<WorkCounts> = {};
    // The first edit's checks see the workflow for the first time.
    for (const [label, invocation] of [
      ...edits(document, true),
      ...edits(document, false).filter(
        ([, edit]) =>
          edit.command === "node.setTitle" || edit.command === "node.setValues",
      ),
    ]) {
      await setImmediate();
      memory.activate(document, schemas);
      const accepted = await workflowCommand(
        {
          ...base,
          document,
          invocation,
          analyzeEdit: false,
          completeEdit: false,
        },
        read,
        keeps,
      );
      if (!accepted.ok)
        throw new Error(
          `${label} was refused: ${JSON.stringify(accepted.diagnostics)}`,
        );
      const after = applyOpsToDocument(document, accepted.forward);
      memory.activate(after, schemas);
      const { result, counts } = await countWorkUntilDone(() =>
        workflowCommand(
          {
            ...base,
            document: after,
            beforeEdit: document,
            invocation,
            completionCommands: [],
          },
          read,
          keeps,
        ),
      );
      expect(result.ok).toBe(true);
      if (label !== "set a value")
        for (const kind of Object.keys(CHECK_LIMITS) as (keyof WorkCounts)[])
          worst[kind] = Math.max(worst[kind] ?? 0, counts[kind]);
      document = after;
    }
    console.log(`checks after one edit, ${name}: ${JSON.stringify(worst)}`);
    for (const kind of Object.keys(CHECK_LIMITS) as (keyof WorkCounts)[])
      expect(worst[kind], kind).toBeLessThanOrEqual(CHECK_LIMITS[kind]!);
  });
});

/**
 * The most opening a workflow may do: its first picture and first problem scan. Work per node is held to what it is
 * today, which is three interfaces worked out from the declaration for each node where two readers ask; the count
 * falls when the readers share one answer. A wiring table is built per group of wired nodes, so that count is per
 * node too. The rest is the same at every size.
 */
const OPEN_LIMITS_PER_NODE: Partial<Readonly<WorkCounts>> = {
  interfaceRequests: 4,
  interfacesFromNothing: 1,
  nodeLayouts: 1,
  wiringIndexes: 0.2,
};
const OPEN_LIMITS: Partial<Readonly<WorkCounts>> = {
  typeSolves: 1,
  fedFieldWalks: 0,
  scenes: 1,
};

describe.each([
  ["generated, 100 nodes", () => generated(100)],
  ["generated, 500 nodes", () => generated(500)],
] as const)("work to open a workflow: %s", (name, make) => {
  it("stays within its limits", { timeout: 120_000 }, () => {
    const document = new DocumentStore(make(), coreCommandRegistry()).doc;
    const nodes = Object.keys(document.graphs[document.root]!.nodes).length;
    const { counts } = serve(document, new ElaborationMemory(false), {
      prior: new Map(),
    });
    console.log(`work to open, ${name}: ${JSON.stringify(counts)}`);
    for (const kind of Object.keys(
      OPEN_LIMITS_PER_NODE,
    ) as (keyof WorkCounts)[])
      expect(counts[kind] / nodes, kind).toBeLessThanOrEqual(
        OPEN_LIMITS_PER_NODE[kind]!,
      );
    for (const kind of Object.keys(OPEN_LIMITS) as (keyof WorkCounts)[])
      expect(counts[kind], kind).toBeLessThanOrEqual(OPEN_LIMITS[kind]!);
  });
});

it("works out only the graphs the page does not already show", () => {
  const document = imported();
  new ElaborationMemory(false).activate(document, schemas);
  const { result, counts } = countWork(() =>
    workflowScenes(
      {
        document,
        schemas,
        typeDisplayNames: undefined,
        typeAcceptance,
        locale: "en-US",
        seedControllerEnabled: true,
        schemasPending: false,
        live: false,
        current: { path: [], graphId: document.root },
      },
      (query) =>
        query.method === "measure"
          ? String(query.args[0]).length * 7
          : undefined,
    ),
  );
  expect(result.map((entry) => entry.scene.graphId)).not.toContain(
    document.root,
  );
  expect(counts.scenes).toBe(Object.keys(document.graphs).length - 1);
});

it("builds again only the pictures seen through a subgraph node that an edit can have changed", () => {
  const others = (document: WorkflowDocument, keeps?: WorkflowSceneKeeps) => {
    new ElaborationMemory(false).activate(document, schemas);
    return countWork(() =>
      workflowScenes(
        {
          document,
          schemas,
          typeDisplayNames: undefined,
          typeAcceptance,
          locale: "en-US",
          seedControllerEnabled: true,
          schemasPending: false,
          live: false,
          current: { path: [], graphId: document.root },
        },
        (query) =>
          query.method === "measure"
            ? String(query.args[0]).length * 7
            : undefined,
        undefined,
        keeps,
      ),
    );
  };
  const store = new DocumentStore(imported(), coreCommandRegistry());
  const root = store.doc.graphs[store.doc.root]!;
  const opened = { prior: new Map(), next: new Map() };
  others(store.doc, opened);

  // A new node is wired to nothing, so no picture seen through a subgraph node can show anything of it.
  store.dispatch({
    command: "node.add",
    params: {
      graphId: root.id,
      type: "dinkster.image.image_blur",
      position: { x: 0, y: -400 },
      values: { blur_radius: 1, sigma: 1 },
    },
  });
  const afterAdd = { prior: opened.next, next: new Map(opened.next) };
  const kept = others(store.doc, afterAdd);
  expect(kept.counts.scenes).toBe(0);
  // A kept picture is the copy the page would be sent.
  expect(kept.result).toEqual(structuredClone(others(store.doc).result));

  const used = Object.values(root.nodes).find((node) =>
    node.type.startsWith("#"),
  )!;
  const inside = store.doc.graphs[used.type.slice(1)]!;
  store.dispatch({
    command: "node.setTitle",
    params: {
      graphId: inside.id,
      nodeId: Object.keys(inside.nodes)[0]!,
      title: "Renamed inside",
    },
  });
  const rebuilt = others(store.doc, {
    prior: afterAdd.next,
    next: new Map(afterAdd.next),
  });
  expect(rebuilt.counts.scenes).toBeGreaterThan(0);
  expect(rebuilt.result).toEqual(structuredClone(others(store.doc).result));
});

it("keeps the picture seen through one use of a subgraph when the edit is beside another use", () => {
  const others = (document: WorkflowDocument, keeps?: WorkflowSceneKeeps) => {
    new ElaborationMemory(false).activate(document, schemas);
    return workflowScenes(
      {
        document,
        schemas,
        typeDisplayNames: undefined,
        typeAcceptance,
        locale: "en-US",
        seedControllerEnabled: true,
        schemasPending: false,
        live: false,
        current: { path: [], graphId: document.root },
      },
      (query) =>
        query.method === "measure"
          ? String(query.args[0]).length * 7
          : undefined,
      undefined,
      keeps,
    );
  };
  const document = imported();
  const root = document.graphs[document.root]!;
  const used = Object.values(root.nodes).find((node) =>
    node.type.startsWith("#"),
  )!;
  // A second use of the same graph, wired to nothing.
  const twice = {
    ...document,
    graphs: {
      ...document.graphs,
      [root.id]: {
        ...root,
        nodes: { ...root.nodes, second: { ...used, id: "second" } },
      },
    },
  } as WorkflowDocument;
  const store = new DocumentStore(twice, coreCommandRegistry());
  const opened = { prior: new Map(), next: new Map() };
  const before = others(store.doc, opened);
  const through = (scenes: ReturnType<typeof others>, use: string) =>
    scenes.find((entry) => entry.path.length === 1 && entry.path[0] === use)!;

  // A rename would rename the graph both uses show; bypassing changes this use alone.
  expect(
    store.dispatch({
      command: "node.setMode",
      params: { graphId: root.id, nodeIds: [used.id], mode: "bypassed" },
    }).ok,
  ).toBe(true);
  const after = others(store.doc, {
    prior: opened.next,
    next: new Map(opened.next),
  });
  expect(through(after, "second")).toBe(through(before, "second"));
  expect(through(after, used.id)).not.toBe(through(before, used.id));
  expect(after).toEqual(structuredClone(others(store.doc)));
});

it("solves the graph around a subgraph once, however many times the subgraph is used", () => {
  const solvesWith = (copies: number): number => {
    const document = imported();
    const root = document.graphs[document.root]!;
    const used = Object.values(root.nodes).find((node) =>
      node.type.startsWith("#"),
    )!;
    const nodes = {
      ...root.nodes,
      ...Object.fromEntries(
        Array.from({ length: copies }, (_, index) => [
          `copy${index}`,
          { ...used, id: `copy${index}` },
        ]),
      ),
    };
    const copied = {
      ...document,
      graphs: { ...document.graphs, [root.id]: { ...root, nodes } },
    } as WorkflowDocument;
    new ElaborationMemory(false).activate(copied, schemas);
    const { result, counts } = countWork(() =>
      workflowScenes(
        {
          document: copied,
          schemas,
          typeDisplayNames: undefined,
          typeAcceptance,
          locale: "en-US",
          seedControllerEnabled: true,
          schemasPending: false,
          live: false,
          current: { path: [], graphId: copied.root },
        },
        (query) =>
          query.method === "measure"
            ? String(query.args[0]).length * 7
            : undefined,
      ),
    );
    expect(result).toHaveLength(
      Object.keys(document.graphs).length - 1 + copies,
    );
    return counts.typeSolves;
  };
  // Each further use is one more picture, which solves its own inside as that use sees it and as the definition declares it.
  expect(solvesWith(8) - solvesWith(0)).toBeLessThanOrEqual(8 * 2);
});

describe("whether the problems of nodes that cannot run stand after an edit", () => {
  const unavailable = "test.unavailable";
  const asked = (document: WorkflowDocument) => {
    const valued = Object.values(document.graphs[document.root]!.nodes).find(
      (node) =>
        Object.values(node.values).some((value) => typeof value === "number"),
    )!;
    const all = new Map([
      ...schemas,
      [
        unavailable,
        {
          ...schemas.get(valued.type)!,
          type: unavailable,
          unavailableReason: "No engine here serves this node.",
        },
      ],
    ]);
    const input = (now: WorkflowDocument): ComparisonCompileInput => ({
      document: now,
      schemas: all,
      virtualSchemas: new Map(),
      typeDisplayNames: undefined,
      typeAcceptance,
      revision: 1,
      connection: asConnectionId("test"),
      schemaHash: "test",
      locale: "en-US",
      graphFeatures: ["typedLiteral", "decimalInt", "absentInput", "regions"],
      heldFacts: false,
      graphStack: [now.root],
      path: [],
    });
    const withNode = (node: typeof valued): WorkflowDocument => {
      const graph = document.graphs[document.root]!;
      return {
        ...document,
        graphs: {
          ...document.graphs,
          [graph.id]: { ...graph, nodes: { ...graph.nodes, [node.id]: node } },
        },
      };
    };
    const [inputId, value] = Object.entries(valued.values).find(
      ([, held]) => typeof held === "number",
    )!;
    return {
      input,
      valueChanged: withNode({
        ...valued,
        values: { ...valued.values, [inputId]: (value as number) + 1 },
      }),
      typeChanged: withNode({ ...valued, type: unavailable }),
    };
  };

  it("compiles only the wired part the edit is in, whatever the size of the workflow", () => {
    const countsAt = (nodes: number): Readonly<WorkCounts> => {
      const document = generated(nodes);
      const { input, valueChanged } = asked(document);
      const { result, counts } = countWork(() =>
        availabilityStands(input(valueChanged), document),
      );
      expect(result).toBe(true);
      // How many interfaces are worked out from nothing depends on what earlier work left remembered.
      return { ...counts, interfacesFromNothing: 0, declarationReads: 0 };
    };
    const small = countsAt(100);
    expect(countsAt(2000)).toEqual(small);
    expect(small.interfaceRequests).toBeGreaterThan(0);
  });

  it("does not stand when the edit gives a node a type no engine here serves", () => {
    const document = generated(100);
    const { input, typeChanged } = asked(document);
    expect(availabilityStands(input(typeChanged), document)).toBe(false);
    const whole = comparisonCompile(input(typeChanged));
    expect(
      whole.ok ? [] : whole.diagnostics.map((diagnostic) => diagnostic.code),
    ).toContain("dinksterGraph.nodeUnavailable");
  });
});

describe("the live compile after an edit", () => {
  it.each([false, true])(
    "compiles only the wired parts the edit changed, whatever the size of the workflow (last run: %s)",
    (lastRun) => {
      const countsAt = (nodes: number): readonly Readonly<WorkCounts>[] => {
        const document = generated(nodes);
        const store = new DocumentStore(document, coreCommandRegistry());
        // The worker is sent again only what is a different object, so everything but the document stays the same object.
        const connection = asConnectionId("test");
        const plain = {
          schemas,
          virtualSchemas: new Map(),
          typeDisplayNames: undefined,
          typeAcceptance,
          connection,
          schemaHash: "test",
          locale: "en-US",
          graphFeatures: [
            "typedLiteral",
            "decimalInt",
            "absentInput",
            "regions",
          ],
          heldFacts: lastRun,
          graphStack: [document.root],
          path: [],
          signature: "test",
        };
        const ran = lastRun
          ? comparisonCompile({ ...plain, document: store.doc, revision: 0 })
          : undefined;
        if (ran !== undefined && !ran.ok)
          throw new Error("The workflow of the last run does not compile");
        const fixed =
          ran === undefined
            ? plain
            : {
                ...plain,
                execution: {
                  artifact: ran.artifact,
                  connection,
                  runtimeIds: Object.keys(ran.artifact.prompt),
                  outputs: {},
                  nodes: {},
                },
              };
        const input = (
          now: WorkflowDocument,
          revision: number,
        ): LiveRecipeInput => ({ ...fixed, document: now, revision });
        let kept: KeptLiveRecipe = liveRecipe(input(store.doc, 0), undefined);
        return edits(document, true).map(([name, invocation], index) => {
          expect(store.dispatch(invocation).ok, name).toBe(true);
          const before = kept;
          const { result, counts } = countWork(() =>
            liveRecipe(input(store.doc, index + 1), before),
          );
          kept = result;
          expect(kept.result.ok, name).toBe(true);
          // How many interfaces are worked out from nothing depends on what earlier work left remembered.
          return { ...counts, interfacesFromNothing: 0, declarationReads: 0 };
        });
      };
      const small = countsAt(100);
      expect(countsAt(2000)).toEqual(small);
      expect(small[0]!.interfaceRequests).toBeGreaterThan(0);
    },
  );
});

function createInProcessWorkflowPool() {
  const servers: WorkflowThreadServer[] = [];
  const sentDeclarationsByLineage = new Map<string, Set<string>>();
  const previousWorker = globalThis.Worker;
  class LocalThreadWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    private readonly channel = new MessageChannel();
    private readonly server: WorkflowThreadServer;
    private readonly inbound: WorkflowThreadInboundMessage[] = [];
    private draining = false;
    private terminated = false;

    constructor() {
      this.server = new WorkflowThreadServer((reply) => {
        this.channel.port2.postMessage(reply);
      });
      servers.push(this.server);
      this.channel.port1.onmessage = (event) => {
        this.onmessage?.(event as unknown as MessageEvent);
      };
      this.channel.port2.onmessage = (event) => {
        this.inbound.push(event.data as WorkflowThreadInboundMessage);
        if (!this.draining) void this.drain();
      };
    }

    private async drain(): Promise<void> {
      this.draining = true;
      try {
        while (!this.terminated && this.inbound.length > 0) {
          // Let the test worker deliver pending reports between complete measurements.
          await setImmediate();
          if (this.terminated) break;
          const next = this.inbound.shift();
          if (next !== undefined) this.server.handleMessage(next);
        }
      } finally {
        this.draining = false;
      }
    }

    postMessage(message: WorkflowThreadInboundMessage): void {
      if (
        message.lineage !== undefined &&
        message.schemas !== undefined &&
        message.schemas.size > 0
      ) {
        let seen = sentDeclarationsByLineage.get(message.lineage);
        if (seen === undefined)
          sentDeclarationsByLineage.set(message.lineage, (seen = new Set()));
        for (const type of message.schemas.keys()) seen.add(type);
      }
      this.channel.port1.postMessage(message);
    }

    terminate(): void {
      this.terminated = true;
      this.inbound.length = 0;
      this.server.dispose();
      this.channel.port1.close();
      this.channel.port2.close();
    }
  }
  (globalThis as { Worker?: unknown }).Worker = LocalThreadWorker;
  const pool = new WorkflowThreadPool(
    () => new LocalThreadWorker() as unknown as Worker,
  );
  const displayedScenes = new WorkflowViewWorker<
    WorkflowScenesInput,
    WorkflowScenes
  >(
    () => {
      throw new Error("Thread bound");
    },
    workflowScenes,
    () => {},
    {
      immediate: true,
      receiveResult: receiveWorkflowScenes,
      thread: {
        pool,
        kind: "scenes",
        priority: WORKFLOW_PRIORITY_DISPLAYED_SCENE,
      },
    },
  );
  const otherScenes = new WorkflowViewWorker<
    WorkflowScenesInput,
    WorkflowScenes
  >(
    () => {
      throw new Error("Thread bound");
    },
    workflowScenes,
    () => {},
    {
      receiveResult: receiveWorkflowScenes,
      thread: {
        pool,
        kind: "scenes",
        priority: WORKFLOW_PRIORITY_OTHER_SCENES,
      },
    },
  );
  const liveCompiles = new WorkflowViewWorker<LiveRecipeInput, SentLiveRecipe>(
    () => {
      throw new Error("Thread bound");
    },
    (input, read) => liveRecipe(input, undefined, read).result,
    () => {},
    {
      executionOnly: true,
      thread: {
        pool,
        kind: "liveRecipe",
        priority: WORKFLOW_PRIORITY_COMPILES,
      },
    },
  );
  const closures = new WorkflowViewWorker<
    ComparisonCompileInput,
    ReturnType<typeof fullScopeClosure>
  >(
    () => {
      throw new Error("Thread bound");
    },
    fullScopeClosure,
    () => {},
    {
      executionOnly: true,
      thread: {
        pool,
        kind: "scopeClosure",
        priority: WORKFLOW_PRIORITY_READERS,
      },
    },
  );
  const companions = new WorkflowViewWorker<
    DisplayCompanionInput,
    DisplayCompanionResult
  >(
    () => {
      throw new Error("Thread bound");
    },
    displayCompanionSources,
    () => {},
    {
      executionOnly: true,
      thread: {
        pool,
        kind: "displayCompanion",
        priority: WORKFLOW_PRIORITY_READERS,
      },
    },
  );
  const dependencies = new WorkflowViewWorker<
    WorkflowDependenciesInput,
    WorkflowDependencies
  >(
    () => {
      throw new Error("Thread bound");
    },
    workflowDependencies,
    () => {},
    {
      executionOnly: true,
      thread: {
        pool,
        kind: "dependencies",
        priority: WORKFLOW_PRIORITY_READERS,
      },
    },
  );
  const fields = new WorkflowViewWorker<
    ProblemFieldsInput,
    ReadonlyMap<string, ProblemFields>
  >(
    () => {
      throw new Error("Thread bound");
    },
    problemFields,
    () => {},
    {
      executionOnly: true,
      thread: {
        pool,
        kind: "problemFields",
        priority: WORKFLOW_PRIORITY_READERS,
      },
    },
  );
  const replacements = new WorkflowViewWorker<
    WorkflowReplacementsInput,
    WorkflowReplacements
  >(
    () => {
      throw new Error("Thread bound");
    },
    workflowReplacements,
    () => {},
    {
      thread: {
        pool,
        kind: "replacements",
        priority: WORKFLOW_PRIORITY_READERS,
        keepAllProvidedSchemas: true,
      },
    },
  );
  const measureRead = (query: {
    method: string;
    args: readonly unknown[];
  }): unknown =>
    query.method === "measure" ? String(query.args[0]).length * 7 : undefined;
  const serveAllOpenQuestions = async (
    document: WorkflowDocument,
    sig: string,
  ): Promise<void> => {
    const used = usedSchemasForMap(document, schemas);
    const connection = asConnectionId("test");
    const compileBase: ComparisonCompileInput = {
      document,
      schemas: used,
      virtualSchemas: new Map(),
      typeDisplayNames: undefined,
      typeAcceptance,
      revision: 0,
      connection,
      schemaHash: "test",
      locale: "en-US",
      graphFeatures: ["typedLiteral", "decimalInt", "absentInput", "regions"],
      heldFacts: false,
      graphStack: [document.root],
      path: [],
    };
    const pDisplayed = displayedScenes.snapshot(
      "displayed",
      {
        document,
        schemas: used,
        typeDisplayNames: undefined,
        typeAcceptance,
        locale: "en-US",
        seedControllerEnabled: true,
        schemasPending: false,
        live: false,
        widgetMeasureKey: "test",
        onlyCurrent: true,
        current: { path: [], graphId: document.root, presentation: {} },
      },
      sig,
      measureRead,
    ).completion;
    const hasSubgraphs = Object.keys(document.graphs).length > 1;
    const pOther = hasSubgraphs
      ? otherScenes.snapshot(
          "workflow",
          {
            document,
            schemas: used,
            typeDisplayNames: undefined,
            typeAcceptance,
            locale: "en-US",
            seedControllerEnabled: true,
            schemasPending: false,
            live: false,
            widgetMeasureKey: "test",
            current: { path: [], graphId: document.root },
          },
          sig,
          measureRead,
        ).completion
      : Promise.resolve();
    const pProblems = pool.scanProblems(
      {
        document,
        schemas: used,
        locale: "en-US",
        typeDisplayNames: undefined,
        typeAcceptance,
      },
      { lookupAnswers: () => undefined, fileFacts: () => undefined },
    );
    const pLive = liveCompiles.snapshot(
      "live",
      { ...compileBase, signature: sig },
      sig,
    ).completion;
    const pClosure = closures.snapshot("closure", compileBase, sig).completion;
    const pCompanions = companions.snapshot(
      "companions",
      {
        document,
        def: document.graphs[document.root],
        instancePath: [],
        schemas: used,
        automaticValues: undefined,
      },
      sig,
    ).completion;
    const pDeps = dependencies.snapshot(
      "deps",
      {
        document,
        schemas: used,
        typeDisplayNames: undefined,
        typeAcceptance,
        lookupEntries: new Map(),
      },
      sig,
    ).completion;
    const pFields = fields.snapshot(
      "fields",
      {
        document,
        schemas: used,
        typeAcceptance,
        groups: [],
      },
      sig,
    ).completion;
    const pReplacements = replacements.snapshot(
      "replacements",
      {
        document,
        schemas: used,
        extraRules: [],
        typeDisplayNames: undefined,
        typeAcceptance,
      },
      sig,
    ).completion;
    await Promise.all([
      pDisplayed,
      pOther,
      pProblems,
      pLive,
      pClosure,
      pCompanions,
      pDeps,
      pFields,
      pReplacements,
    ]);
  };
  const dispose = (): void => {
    displayedScenes.dispose();
    otherScenes.dispose();
    liveCompiles.dispose();
    closures.dispose();
    companions.dispose();
    dependencies.dispose();
    fields.dispose();
    replacements.dispose();
    pool.dispose();
    (globalThis as { Worker?: unknown }).Worker = previousWorker;
  };
  return { pool, sentDeclarationsByLineage, serveAllOpenQuestions, dispose };
}

describe.each([
  ["generated, 100 nodes", () => generated(100), 100],
  ["generated, 500 nodes", () => generated(500), 500],
  ["generated, 2,000 nodes", () => generated(2000), 2000],
] as const)(
  "from-nothing computations at open across the workflow thread: %s",
  (_name, make, nodes) => {
    it(
      "computes each node interface once per question and sends only used declarations",
      { timeout: 180_000 },
      async () => {
        const document = new DocumentStore(make(), coreCommandRegistry()).doc;
        const harness = createInProcessWorkflowPool();
        try {
          const { counts } = await countWorkUntilDone(() =>
            harness.serveAllOpenQuestions(document, "open"),
          );
          expect(counts.interfacesFromNothing).toBe(nodes * 2);
          const usedTypes = new Set(
            Object.values(document.graphs).flatMap((g) =>
              Object.values(g.nodes).map((n) => n.type),
            ),
          );
          expect(
            harness.sentDeclarationsByLineage.get(document.lineage)?.size,
          ).toBe(usedTypes.size);
        } finally {
          harness.dispose();
        }
      },
    );
  },
);

describe.each([
  ["generated, 100 nodes", () => generated(100)],
  ["generated, 500 nodes", () => generated(500)],
  ["generated, 2,000 nodes", () => generated(2000)],
  ["imported MiniMax H3 animation workflow", imported],
] as const)("switching back to an open workflow tab: %s", (_name, make) => {
  it(
    "does 0 from-nothing computations when returning from another tab",
    { timeout: 180_000 },
    async () => {
      const first = new DocumentStore(make(), coreCommandRegistry()).doc;
      const second = new DocumentStore(
        {
          ...generated(100),
          lineage: `${first.lineage}-other` as WorkflowDocument["lineage"],
        },
        coreCommandRegistry(),
      ).doc;
      const harness = createInProcessWorkflowPool();
      try {
        await harness.serveAllOpenQuestions(first, "tab-1-open");
        await harness.serveAllOpenQuestions(second, "tab-2-open");
        const { counts } = await countWorkUntilDone(() =>
          harness.serveAllOpenQuestions(first, "tab-1-return"),
        );
        expect(counts.interfacesFromNothing).toBe(0);
        expect(counts.declarationReads).toBe(0);
      } finally {
        harness.dispose();
      }
    },
  );
});

describe.each([
  ["generated, 100 nodes", () => generated(100)],
  ["generated, 500 nodes", () => generated(500)],
  ["generated, 2,000 nodes", () => generated(2000)],
  ["imported MiniMax H3 animation workflow", imported],
] as const)(
  "declaration reads per node type across the workflow thread: %s",
  (_name, make) => {
    it(
      "reads and prepares each used declaration once per node type per workflow",
      { timeout: 180_000 },
      async () => {
        const document = new DocumentStore(make(), coreCommandRegistry()).doc;
        const harness = createInProcessWorkflowPool();
        try {
          const { counts } = await countWorkUntilDone(() =>
            harness.serveAllOpenQuestions(document, "open"),
          );
          const usedResolvableTypes = new Set(
            Object.values(document.graphs).flatMap((g) =>
              Object.values(g.nodes)
                .map((n) => n.type)
                .filter(
                  (type) =>
                    schemas.has(type) ||
                    (type.startsWith("#") &&
                      Object.hasOwn(document.graphs, type.slice(1))),
                ),
            ),
          );
          expect(counts.declarationReads).toBe(usedResolvableTypes.size);
        } finally {
          harness.dispose();
        }
      },
    );
  },
);
