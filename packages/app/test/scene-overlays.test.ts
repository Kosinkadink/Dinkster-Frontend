import { describe, expect, it, vi } from "vitest";
import {
  buildScene,
  defaultTokens,
  CONVERSION_REVIEW_BADGE,
  DEPRECATED_BADGE,
  executionErrorBadge,
  LAST_RUN_BADGE,
  LOG_INFO_BADGE,
  logWarningBadge,
  PROBLEM_ERROR_BADGE,
  PROBLEM_WARNING_BADGE,
  problemBadge,
  SUBGRAPH_BADGE,
  UNAVAILABLE_BADGE,
  type Scene,
} from "@dinkster/canvas";
import {
  asConnectionId,
  asGraphDefId,
  asLineageId,
  asLinkId,
  asNodeId,
  asPortId,
  compile,
  diag,
  coreCommandRegistry,
  documentNodeResolver,
  documentPrimitiveResolver,
  documentResolver,
  DocumentStore,
  inputsOf,
  loadDocument,
  occurrenceKey,
  parseDinksterNodes,
  solveOccurrenceTypes,
  type CompileArtifact,
  type GraphDef,
  type NodeSchema,
  type WorkflowDocument,
} from "@dinkster/core";
import type { ExecutionState } from "@dinkster/client";
import { ExecutionStore } from "@dinkster/client";
import { DinksterNormalizer, asPromptId } from "@dinkster/core";
import {
  createWidgetRegistry,
  registerCoreWidgets,
  widgetRegistrationDoors,
} from "@dinkster/widgets";
import {
  applyNodeDecorations,
  chosenUpstreamAsset,
  deriveSceneOverlays,
  drawnUpstreamRegions,
  lastRunAutomaticDiagnostics,
  representedPreviewAssetForNode,
  withRecordedAutomaticValues,
  retainProvenExecution,
  selectedPreviewAssetForNode,
} from "../src/scene-overlays.js";
import { lastRunListCounts } from "../src/companion-display.js";
import {
  WORKFLOW_PRIORITY_DISPLAYED_SCENE,
  WORKFLOW_PRIORITY_READERS,
  WorkflowThreadPool,
} from "../src/workflow-thread.js";
import {
  WorkflowThreadServer,
  type WorkflowThreadInboundMessage,
} from "../src/workflow-thread-server.js";
import { WorkflowViewWorker } from "../src/workflow-view-worker.js";
import {
  canRetainCompanionDisplay,
  type DisplayCompanionInput,
} from "../src/display-companion-sources.js";
import {
  receiveWorkflowScenes,
  WorkflowSceneSender,
} from "../src/workflow-scene-transfer.js";
import type {
  WorkflowDependencies,
  WorkflowDependenciesInput,
} from "../src/workflow-asset-locations.js";
import type {
  WorkflowScenes,
  WorkflowScenesInput,
} from "../src/workflow-scenes.js";
import {
  WorkflowWorkerReceiver,
  WorkflowWorkerSender,
  type WorkflowWorkerSnapshot,
} from "../src/workflow-worker-snapshot.js";
import {
  deriveProblemProjection,
  executionProblemDiagnostics,
} from "../src/problem-display.js";
import { executionAtIterations } from "../src/region-iteration.js";
import type { PreviewLoader, PreviewSource } from "../src/node-previews.js";
import {
  boundarySample,
  resolveBoundarySample,
} from "../../core/test/fixtures/boundary-sample.js";
import "../src/locale.js";

// The derivation reads scene.nodes (id/isSubgraph/node.type/layout.rows), execution
// nodes/outputs/previews/artifact, and schema type/pack/deprecation;
// fixtures carry exactly those (cast through unknown - full scenes would
// drag in layout/link state irrelevant to overlay content).
const scene = (
  nodes: {
    id: string;
    type?: string;
    isSubgraph?: boolean;
    regionKind?: "map" | "fold" | "while" | "repeat";
    frame?: Scene["nodes"][number]["frame"];
    mode?: "active" | "muted" | "bypassed";
  }[],
): Scene =>
  ({
    nodes: nodes.map((n) => ({
      id: n.id,
      isSubgraph: n.isSubgraph ?? false,
      regionKind: n.regionKind,
      frame: n.frame,
      node: { type: n.type ?? "core.plain", values: {}, mode: n.mode },
      layout: { rows: [] },
    })),
  }) as unknown as Scene;

const exec = (over: Partial<Record<string, unknown>> = {}): ExecutionState =>
  ({
    nodes: {},
    outputs: {},
    artifacts: [],
    previews: {},
    activities: [],
    logs: [],
    errors: [],
    ...over,
  }) as unknown as ExecutionState;

/** A run error report entry anchored to one occurrence. */
const runError = (
  node: string,
  instancePath: readonly string[] = [],
  over: Record<string, unknown> = {},
) => ({
  severity: "error",
  origin: "runtime",
  code: "runtime.X",
  message: "failed",
  anchor: { occurrence: { instancePath, node } },
  ...over,
});

const schemaTable = (
  schemas: Record<
    string,
    {
      pack?: string;
      deprecation?: { message: string };
      executionArms?: readonly ("native" | "comfyui")[];
    }
  >,
) => {
  return (type: string): NodeSchema | undefined =>
    schemas[type]
      ? ({ type, body: [], ...schemas[type] } as unknown as NodeSchema)
      : undefined;
};

const noLoader: PreviewLoader = {
  sourceFor: () => undefined,
  peekSource: () => undefined,
  resolve: () => undefined,
};

const previewRegistry = createWidgetRegistry();
registerCoreWidgets(widgetRegistrationDoors(previewRegistry));

const base = {
  scene: scene([]),
  exec: undefined,
  graphId: "g0",
  doc: undefined,
  def: undefined,
  instancePath: [] as readonly string[],
  frozen: false,
  exactProducer: undefined,
  resolveSchema: undefined,
  previewRendererFor: previewRegistry.previewRendererFor,
  loader: noLoader,
  values: undefined,
};

const scalarExpressionRegistry = () =>
  parseDinksterNodes({
    schemaVersion: 2,
    nodes: {
      "e2e.identity.int": {
        schemaVersion: 2,
        nodeType: "e2e.identity.int",
        version: 1,
        displayName: "Integer",
        category: "test",
        body: [
          {
            kind: "input",
            id: "source",
            required: false,
            type: { kind: "concrete", types: ["INT"] },
            default: 0,
          },
          {
            kind: "output",
            id: "result",
            type: { kind: "concrete", types: ["INT"] },
            knownValue: { input: "source" },
          },
        ],
      },
      "dinkster.math.expression": {
        schemaVersion: 2,
        nodeType: "dinkster.math.expression",
        version: 1,
        displayName: "Math Expression",
        category: "math",
        body: [
          {
            kind: "input",
            id: "expression",
            required: true,
            type: { kind: "concrete", types: ["STRING"] },
            default: "a + b",
            widget: { type: "STRING", multiline: true },
          },
          {
            kind: "group",
            id: "values",
            minMembers: 1,
            keys: { named: "abcdefghijklmnopqrstuvwxyz".split("") },
            value: {
              kind: "input",
              id: "value",
              required: true,
              type: { kind: "union", types: ["FLOAT", "INT", "BOOLEAN"] },
            },
          },
          {
            kind: "output",
            id: "float",
            type: { kind: "concrete", types: ["FLOAT"] },
          },
          {
            kind: "output",
            id: "int",
            type: { kind: "concrete", types: ["INT"] },
          },
          {
            kind: "output",
            id: "boolean",
            type: { kind: "concrete", types: ["BOOLEAN"] },
          },
        ],
        mirror: {
          kind: "expression",
          precision: "bounded",
          tolerance: { relative: 1e-12 },
          grammarVersion: 1,
        },
      },
    },
  });

describe("selected asset preview qualification", () => {
  const node = (stored: unknown) =>
    ({
      node: { values: { image: stored } },
      layout: {
        rows: [
          { kind: "widget", valueKey: "image", spec: { widgetType: "ASSET" } },
        ],
      },
    }) as unknown as Scene["nodes"][number];
  const image = (digit: string) => ({
    digest: `blake3:${digit.repeat(64)}`,
    name: "image.png",
    size: 10,
    mediaType: "image/png",
    virtualPath: "image.png",
  });

  it("accepts one image AssetRef and the first element of a nonempty list", () => {
    expect(
      selectedPreviewAssetForNode(
        node(image("1")),
        previewRegistry.previewRendererFor,
      ),
    ).toEqual({
      digest: `blake3:${"1".repeat(64)}`,
      name: "image.png",
      count: 1,
      mediaType: "image/png",
      mediaKind: "image",
    });
    expect(
      selectedPreviewAssetForNode(
        node([image("2"), image("3")]),
        previewRegistry.previewRendererFor,
      ),
    ).toEqual({
      digest: `blake3:${"2".repeat(64)}`,
      name: "image.png",
      count: 2,
      mediaType: "image/png",
      mediaKind: "image",
    });
  });

  it("dispatches image, video and audio MIME channels and rejects unregistered assets", () => {
    const previewRendererFor = vi.fn(previewRegistry.previewRendererFor);
    expect(
      selectedPreviewAssetForNode(
        node({ ...image("4"), name: "clip.webm", mediaType: "video/webm" }),
        previewRendererFor,
      ),
    ).toEqual({
      digest: `blake3:${"4".repeat(64)}`,
      name: "clip.webm",
      count: 1,
      mediaType: "video/webm",
      mediaKind: "video",
    });
    expect(previewRendererFor).toHaveBeenCalledWith("video/webm");
    expect(
      selectedPreviewAssetForNode(
        node({ ...image("5"), name: "sound.wav", mediaType: "audio/wav" }),
        previewRendererFor,
      ),
    ).toEqual({
      digest: `blake3:${"5".repeat(64)}`,
      name: "sound.wav",
      count: 1,
      mediaType: "audio/wav",
      mediaKind: "audio",
    });
    expect(
      selectedPreviewAssetForNode(
        node({ ...image("6"), mediaType: "text/plain" }),
        previewRendererFor,
      ),
    ).toBeUndefined();
  });

  it("rejects empty lists, a non-previewable first element, and non-asset values", () => {
    expect(
      selectedPreviewAssetForNode(node([]), previewRegistry.previewRendererFor),
    ).toBeUndefined();
    expect(
      selectedPreviewAssetForNode(
        node([{ ...image("4"), mediaType: "text/plain" }, image("5")]),
        previewRegistry.previewRendererFor,
      ),
    ).toBeUndefined();
    expect(
      selectedPreviewAssetForNode(
        node("image.png"),
        previewRegistry.previewRendererFor,
      ),
    ).toBeUndefined();
  });
});

describe("represented output previews", () => {
  it("uses renamed asset and choice references for each occurrence through both boundary depths", () => {
    const asset = (digit: string) => ({
      digest: `blake3:${digit.repeat(64)}`,
      name: `${digit}.png`,
      size: 10,
      mediaType: "image/png",
      virtualPath: `${digit}.png`,
    });
    for (const depth of [1, 2] as const) {
      const source = boundarySample(depth);
      const image = depth === 1 ? "photo" : "picture";
      const mode = depth === 1 ? "tint" : "treatment";
      for (const [id, digit, selected] of [
        ["first", "a", "image"],
        ["second", "b", "text"],
      ] as const) {
        const node = source.graphs.root!.nodes[id]!;
        Object.assign(node, {
          values: { ...node.values, [image]: asset(digit) },
          dynamic: { ...node.dynamic, [mode]: { selected } },
        });
      }
      const detail = source.graphs.detail!;
      Object.assign(detail, {
        boundary: {
          body: detail.boundary!.body.map((row) =>
            row.kind !== "input"
              ? row
              : row.id === "image"
                ? { ...row, id: "photo", promoted: true }
                : row.id === "mode"
                  ? { ...row, id: "tint" }
                  : row,
          ),
        },
      });
      if (depth === 2) {
        const portrait = source.graphs.portrait!;
        Object.assign(portrait, {
          boundary: {
            body: portrait.boundary!.body.map((row) =>
              row.kind !== "input"
                ? row
                : row.id === "image"
                  ? {
                      ...row,
                      id: "picture",
                      promoted: true,
                      binds: { kind: "port", node: "detail", port: "photo" },
                    }
                  : row.id === "mode"
                    ? {
                        ...row,
                        id: "treatment",
                        binds: {
                          kind: "construct",
                          node: "detail",
                          port: "tint",
                        },
                      }
                    : row,
            ),
          },
        });
      }
      const sample = resolveBoundarySample("Boundary sample")!;
      const resolveAssets = (type: string): NodeSchema | undefined =>
        type !== sample.type
          ? resolveBoundarySample(type)
          : {
              ...sample,
              body: sample.body.map((row) =>
                row.kind === "input" && row.id === "image"
                  ? {
                      ...row,
                      type: { kind: "concrete", name: "core.ASSET" },
                      widget: {
                        widgetType: "ASSET",
                        options: {},
                        default: null,
                      },
                    }
                  : row.kind === "output" && row.id === "result"
                    ? {
                        ...row,
                        type: { kind: "concrete", name: "IMAGE" },
                        represents: {
                          input: "image",
                          rendition: "decoded-image",
                          applies: { mode: ["image"] },
                        },
                      }
                    : row,
              ),
            };
      const store = new DocumentStore(
        source,
        coreCommandRegistry(),
        200,
        undefined,
        () => ({
          kind: "initial",
          schemaResolverFor: (document) =>
            documentResolver(document, resolveAssets),
        }),
      );
      const previews = (document = store.doc) => {
        const resolve = documentResolver(document, resolveAssets);
        const built = buildScene({
          document,
          graphId: "root",
          resolve,
          tokens: defaultTokens,
          measure: (text) => text.length * 6,
          widgetMeasure: () => ({ viewId: "core.asset", rows: 1 }),
        });
        return ["first", "second"].map((id) =>
          representedPreviewAssetForNode(
            built.nodes.find((node) => node.id === id)!,
            resolve(document.graphs.root!.nodes[id]!.type)!,
            previewRegistry.previewRendererFor,
          ),
        );
      };
      expect(previews().map((preview) => preview?.digest)).toEqual([
        asset("a").digest,
        undefined,
      ]);
      expect(previews()[0]?.outputId).toBe("result");
      const changed = store.dispatch({
        command: "dynamic.selectOption",
        params: {
          graphId: "root",
          nodeId: "first",
          construct: mode,
          option: "text",
        },
      });
      expect(changed.ok, JSON.stringify(changed.diagnostics)).toBe(true);
      expect(previews()).toEqual([undefined, undefined]);
      expect(store.undo()).toBe(true);
      expect(previews().map((preview) => preview?.digest)).toEqual([
        asset("a").digest,
        undefined,
      ]);
      expect(store.redo()).toBe(true);
      expect(
        previews(loadDocument(JSON.parse(JSON.stringify(store.doc))).document!),
      ).toEqual([undefined, undefined]);
      const sibling = store.dispatch({
        command: "dynamic.selectOption",
        params: {
          graphId: "root",
          nodeId: "second",
          construct: mode,
          option: "image",
        },
      });
      expect(sibling.ok, JSON.stringify(sibling.diagnostics)).toBe(true);
      expect(previews().map((preview) => preview?.digest)).toEqual([
        undefined,
        asset("b").digest,
      ]);
      expect(
        previews(
          loadDocument(JSON.parse(JSON.stringify(store.doc))).document!,
        ).map((preview) => preview?.digest),
      ).toEqual([undefined, asset("b").digest]);
    }
  });

  const digest = `blake3:${"a".repeat(64)}`;
  const stored = {
    digest,
    name: "image.png",
    size: 10,
    mediaType: "image/png",
    virtualPath: "image.png",
  };
  const representedSchema = (over: Record<string, unknown> = {}): NodeSchema =>
    ({
      type: "test.loader",
      displayName: "Loader",
      category: "test",
      source: "v3",
      isOutputNode: false,
      body: [
        {
          kind: "input",
          id: "image",
          type: { kind: "asset", element: { kind: "concrete", name: "IMAGE" } },
          optional: false,
          widget: { widgetType: "ASSET", options: {}, default: null },
        },
        {
          kind: "output",
          id: "image",
          type: { kind: "concrete", name: "IMAGE" },
          represents: { input: "image", rendition: "decoded-image", ...over },
        },
      ],
    }) as NodeSchema;
  const representedScene = (
    dynamic?: Record<string, { selected?: string }>,
  ): Scene => {
    const value = scene([{ id: "loader", type: "test.loader" }]);
    Object.assign(value.nodes[0]! as object, {
      previewCapable: true,
      node: {
        id: "loader",
        type: "test.loader",
        values: { image: stored },
        dynamic,
      },
      layout: {
        width: 280,
        rows: [
          {
            kind: "widget",
            inputId: "image",
            valueKey: "image",
            spec: { widgetType: "ASSET" },
          },
        ],
      },
    });
    return value;
  };
  const source: PreviewSource = {
    key: `asset:${digest}`,
    load: () => Promise.reject(new Error("unused")),
  };
  const decoded = { image: {} as CanvasImageSource, width: 4, height: 3 };
  const representedBase = () => ({
    ...base,
    scene: representedScene(),
    def: {
      id: "g0",
      name: "root",
      nodes: { loader: { id: "loader", type: "test.loader", values: {} } },
      links: {},
      nets: {},
      reroutes: {},
      nextOrdinal: 2,
    } as unknown as GraphDef,
    resolveSchema: (type: string) =>
      type === "test.loader" ? representedSchema() : undefined,
    mirrorPreviews: true,
    loader: {
      ...noLoader,
      inputAssetSource: () => source,
      resolve: (candidate: PreviewSource) =>
        candidate.key === source.key ? decoded : undefined,
    },
  });

  it("finds the file chosen on the node wired into an input only through an output standing for it", () => {
    const def = {
      id: "g0",
      name: "root",
      nodes: {
        loader: {
          id: "loader",
          type: "test.loader",
          values: { image: stored },
        },
        shown: { id: "shown", type: "test.preview", values: {} },
        other: { id: "other", type: "test.preview", values: {} },
      },
      links: {
        a: {
          id: "a",
          from: { node: "loader", port: "image" },
          to: { node: "shown", port: "input" },
        },
        b: {
          id: "b",
          from: { node: "shown", port: "output" },
          to: { node: "other", port: "input" },
        },
      },
      nets: {},
      reroutes: {},
      nextOrdinal: 4,
    } as unknown as GraphDef;
    const resolve = (type: string) =>
      type === "test.loader" ? representedSchema() : undefined;
    expect(
      chosenUpstreamAsset(
        def,
        "shown",
        "input",
        resolve,
        previewRegistry.previewRendererFor,
      )?.digest,
    ).toBe(digest);
    expect(
      chosenUpstreamAsset(
        def,
        "other",
        "input",
        resolve,
        previewRegistry.previewRendererFor,
      ),
    ).toBeUndefined();
  });

  it("finds the regions drawn upstream at the node's typed size, only while nothing replaces them", () => {
    const number = (id: string) => ({
      kind: "input",
      id,
      type: { kind: "concrete", name: "INT" },
      optional: false,
      widget: { widgetType: "INT", options: {}, default: 1024 },
    });
    const boxes = {
      type: "test.boxes",
      displayName: "Boxes",
      category: "test",
      source: "v3",
      isOutputNode: false,
      body: [
        {
          kind: "input",
          id: "incoming",
          type: { kind: "concrete", name: "REGION" },
          optional: true,
        },
        number("width"),
        number("height"),
        {
          kind: "editor",
          id: "picture",
          widget: {
            widgetType: "REGIONS",
            options: {},
            reads: { frame_width: "width", frame_height: "height" },
            writes: { regions: "drawn" },
          },
        },
        {
          kind: "output",
          id: "regions",
          type: { kind: "concrete", name: "REGION" },
          represents: {
            input: "drawn",
            rendition: "regions",
            when: { formula: "not linked(incoming)" },
          },
        },
      ],
    } as unknown as NodeSchema;
    const drawn = {
      frames: [[{ box: { x: 1, y: 2, width: 3, height: 4 } }]],
      image_size: [64, 64],
    };
    const def = (wired: boolean) =>
      ({
        id: "g0",
        name: "root",
        nets: {},
        reroutes: {},
        nextOrdinal: 5,
        nodes: {
          boxes: {
            id: "boxes",
            type: "test.boxes",
            values: { width: 640, drawn },
          },
          other: { id: "other", type: "test.boxes", values: {} },
          shown: { id: "shown", type: "test.preview", values: {} },
        },
        links: {
          a: {
            id: "a",
            from: { node: "boxes", port: "regions" },
            to: { node: "shown", port: "input" },
          },
          ...(wired
            ? {
                b: {
                  id: "b",
                  from: { node: "other", port: "regions" },
                  to: { node: "boxes", port: "incoming" },
                },
              }
            : {}),
        },
      }) as unknown as GraphDef;
    const resolve = (type: string) =>
      type === "test.boxes" ? boxes : undefined;
    // The frame is the node's current size: 640 typed, 1024 by default.
    expect(
      drawnUpstreamRegions(
        def(false),
        "shown",
        "input",
        resolve,
        previewRegistry.previewRendererFor,
      ),
    ).toEqual({ ...drawn, image_size: [1024, 640] });
    expect(
      drawnUpstreamRegions(
        def(true),
        "shown",
        "input",
        resolve,
        previewRegistry.previewRendererFor,
      ),
    ).toBeUndefined();
  });

  it("requires a supported rendition and every stored applies selection", () => {
    expect(
      representedPreviewAssetForNode(
        representedScene().nodes[0]!,
        representedSchema({ rendition: "future-rendition" }),
        previewRegistry.previewRendererFor,
      ),
    ).toBeUndefined();
    const scoped = representedSchema({
      applies: { mode: ["load"], color: ["rgb"] },
    });
    expect(
      representedPreviewAssetForNode(
        representedScene({ mode: { selected: "load" } }).nodes[0]!,
        scoped,
        previewRegistry.previewRendererFor,
      ),
    ).toBeUndefined();
    expect(
      representedPreviewAssetForNode(
        representedScene({
          mode: { selected: "load" },
          color: { selected: "rgb" },
        }).nodes[0]!,
        scoped,
        previewRegistry.previewRendererFor,
      )?.outputId,
    ).toBe("image");
  });

  it("renders the represented asset as an estimate, not as a selected-input preview", () => {
    const model = deriveSceneOverlays(representedBase());
    expect(model.previews["loader"]).toEqual({
      ...decoded,
      count: 1,
      state: "estimate",
    });
    expect(model.previewSources["loader"]?.outputId).toBe("image");
    expect(model.selectedInputPreviews["loader"]).toBeUndefined();
    const pending = deriveSceneOverlays({
      ...representedBase(),
      companionSources: () => ({ sources: new Map(), pending: true }),
    });
    expect(pending.previews["loader"]?.status).toBe("loading");
    expect(pending.previewSources["loader"]).toBeUndefined();
    expect(pending.selectedInputPreviews["loader"]).toBeUndefined();
    const document = boundarySample(1);
    const previous: DisplayCompanionInput = {
      document,
      def: representedBase().def,
      instancePath: [],
      schemas: new Map(),
      automaticValues: undefined,
      mirrorPreviews: true,
    };
    const refreshed = { ...previous, schemas: new Map<string, NodeSchema>() };
    const retained = deriveSceneOverlays({
      ...representedBase(),
      companionSources: () => ({
        sources: new Map(),
        pending: !canRetainCompanionDisplay(previous, refreshed),
      }),
    });
    expect(retained.previews["loader"]).toEqual({
      ...decoded,
      count: 1,
      state: "estimate",
    });
    expect(canRetainCompanionDisplay(undefined, refreshed)).toBe(false);
    expect(
      canRetainCompanionDisplay(previous, {
        ...refreshed,
        document: { ...document, graphs: { ...document.graphs } },
      }),
    ).toBe(false);
    expect(
      canRetainCompanionDisplay(previous, {
        ...refreshed,
        def: { ...previous.def!, nodes: {} },
      }),
    ).toBe(false);
    expect(
      canRetainCompanionDisplay(previous, {
        ...refreshed,
        instancePath: ["other"],
      }),
    ).toBe(false);
    expect(
      canRetainCompanionDisplay(previous, {
        ...refreshed,
        mirrorPreviews: false,
      }),
    ).toBe(false);
    // An edit elsewhere leaves the last answer in place until the next one arrives.
    const held = deriveSceneOverlays({
      ...representedBase(),
      companionSources: () => ({
        sources: new Map(),
        media: new Map(),
        pending: true,
      }),
    });
    expect(held.previews["loader"]).toEqual({
      ...decoded,
      count: 1,
      state: "estimate",
    });
    const ready = deriveSceneOverlays({
      ...representedBase(),
      companionSources: () => ({ sources: new Map(), pending: false }),
    });
    expect(ready.previews["loader"]).toEqual({
      ...decoded,
      count: 1,
      state: "estimate",
    });
  });

  it("falls back to the unattributed selected-input preview when mirrors are disabled", () => {
    const model = deriveSceneOverlays({
      ...representedBase(),
      mirrorPreviews: false,
    });
    expect(model.previews["loader"]).toEqual({ ...decoded, count: 1 });
    expect(model.previewSources["loader"]?.outputId).toBeUndefined();
    expect(model.selectedInputPreviews["loader"]?.name).toBe("image.png");
  });
});

describe("selected image asset overlay", () => {
  const digest = `blake3:${"f".repeat(64)}`;
  const assetScene = scene([{ id: "n1" }]) as unknown as {
    nodes: Array<Record<string, unknown>>;
  };
  assetScene.nodes[0]!.node = {
    type: "core.asset",
    values: {
      image: {
        digest,
        name: "image.png",
        size: 1,
        mediaType: "image/png",
        virtualPath: "image.png",
      },
    },
  };
  assetScene.nodes[0]!.layout = {
    rows: [
      { kind: "widget", valueKey: "image", spec: { widgetType: "ASSET" } },
    ],
  };
  const inputSource: PreviewSource = {
    key: `asset:${digest}`,
    load: async () => ({ image: {} as CanvasImageSource, width: 1, height: 1 }),
  };

  it("shows input loading/count without execution, but an executed source wins", () => {
    const inputAssetSource = vi.fn(() => inputSource);
    const inputLoader: PreviewLoader = {
      ...noLoader,
      inputAssetSource,
      resolve: () => undefined,
    };
    const input = deriveSceneOverlays({
      ...base,
      scene: assetScene as unknown as Scene,
      loader: inputLoader,
    });
    expect(input.previews.n1).toEqual({ status: "loading", count: 1 });
    expect(input.selectedInputPreviews.n1).toEqual({
      name: "image.png",
      count: 1,
      preview: { status: "loading", count: 1 },
    });

    const executed: PreviewSource = {
      key: "executed",
      runtimeId: "n1",
      load: inputSource.load,
    };
    const decoded = { image: {} as CanvasImageSource, width: 2, height: 2 };
    const outputLoader: PreviewLoader = {
      ...inputLoader,
      sourceFor: () => executed,
      resolve: (source) => (source === executed ? decoded : undefined),
    };
    const output = deriveSceneOverlays({
      ...base,
      scene: assetScene as unknown as Scene,
      exec: exec({ nodes: { n1: {} } }),
      loader: outputLoader,
      exactProducer: () => true,
    });
    expect(output.previews.n1).toBe(decoded);
    expect(output.selectedInputPreviews).toEqual({});
  });

  it("reports decoded and unavailable selected-input state without changing the painted preview", () => {
    const decoded = { image: {} as CanvasImageSource, width: 320, height: 180 };
    const decodedModel = deriveSceneOverlays({
      ...base,
      scene: assetScene as unknown as Scene,
      loader: {
        ...noLoader,
        inputAssetSource: () => inputSource,
        resolve: () => decoded,
      },
    });
    expect(decodedModel.previews.n1).toEqual({ ...decoded, count: 1 });
    expect(decodedModel.selectedInputPreviews.n1).toEqual({
      name: "image.png",
      count: 1,
      preview: { ...decoded, count: 1 },
    });

    const unavailableModel = deriveSceneOverlays({
      ...base,
      scene: assetScene as unknown as Scene,
      loader: {
        ...noLoader,
        inputAssetSource: () => inputSource,
        resolve: () => undefined,
        unavailable: () => true,
      },
    });
    expect(unavailableModel.selectedInputPreviews.n1).toEqual({
      name: "image.png",
      count: 1,
      preview: { status: "unavailable", count: 1 },
    });
  });

  it("dispatches a selected VIDEO AssetRef through the shared media preview model", () => {
    const videoScene = scene([{ id: "video" }]) as unknown as {
      nodes: Array<Record<string, unknown>>;
    };
    const videoDigest = `blake3:${"a".repeat(64)}`;
    videoScene.nodes[0]!.node = {
      type: "core.asset",
      values: {
        video: {
          digest: videoDigest,
          name: "clip.webm",
          size: 4043,
          mediaType: "video/webm",
          virtualPath: "clip.webm",
        },
      },
    };
    videoScene.nodes[0]!.layout = {
      rows: [
        { kind: "widget", valueKey: "video", spec: { widgetType: "ASSET" } },
      ],
    };
    const videoSource: PreviewSource = {
      key: `asset:${videoDigest}`,
      mediaKind: "video",
      load: async () => ({
        kind: "video",
        mime: "video/webm",
        src: `/api/assets/${videoDigest}`,
      }),
    };
    const inputAssetSource = vi.fn(() => videoSource);
    const previewRendererFor = vi.fn(previewRegistry.previewRendererFor);
    const loading = deriveSceneOverlays({
      ...base,
      scene: videoScene as unknown as Scene,
      previewRendererFor,
      loader: { ...noLoader, inputAssetSource, resolve: () => undefined },
    });
    expect(loading.previews.video).toEqual({
      status: "loading",
      kind: "video",
      count: 1,
    });

    const decoded = {
      kind: "video" as const,
      mime: "video/webm",
      src: `/api/assets/${videoDigest}`,
    };
    const ready = deriveSceneOverlays({
      ...base,
      scene: videoScene as unknown as Scene,
      loader: { ...noLoader, inputAssetSource, resolve: () => decoded },
    });
    expect(ready.previews.video).toEqual({ ...decoded, count: 1 });
    expect(ready.selectedInputPreviews).toEqual({});
  });
});

describe("Preview before an input can arrive", () => {
  it("keeps missing picture, video and audio inputs idle while a real source loads and settles", () => {
    for (const [kind, editorType] of [
      ["IMAGE", undefined],
      ["VIDEO", undefined],
      ["AUDIO", undefined],
      ["IMAGE", "CROP"],
      ["VIDEO", "TRIM"],
    ] as const) {
      const type =
        editorType === undefined
          ? ({ kind: "variable", templateId: "T" } as const)
          : ({ kind: "concrete", name: kind } as const);
      const preview: NodeSchema = {
        type: "preview",
        displayName: "Preview",
        category: "test",
        source: "v3",
        isOutputNode: false,
        body: [
          { kind: "input", id: "value", type, optional: false },
          { kind: "output", id: "value", type, preview: true },
          ...(editorType === undefined
            ? []
            : [
                {
                  kind: "editor" as const,
                  id: "picture",
                  widget: {
                    widgetType: editorType,
                    options: {},
                    reads: { input: "value", video: "value" },
                  },
                },
              ]),
        ],
      };
      const source: NodeSchema = {
        type: "source",
        displayName: "Missing file",
        category: "test",
        source: "v3",
        isOutputNode: false,
        body: [
          { kind: "output", id: "out", type: { kind: "concrete", name: kind } },
        ],
      };
      const resolve = (type: string) => (type === "preview" ? preview : source);
      const doc = loadDocument({
        format: "dinkster-workflow",
        formatVersion: 1,
        lineage: "missing-input",
        root: "root",
        graphs: {
          root: {
            id: "root",
            name: "Root",
            nets: {},
            reroutes: {},
            nextOrdinal: 3,
            nodes: {
              source: { id: "source", type: "source", values: {} },
              preview: { id: "preview", type: "preview", values: {} },
            },
            links: {
              wire: {
                id: "wire",
                from: { node: "source", port: "out" },
                to: { node: "preview", port: "value" },
              },
            },
          },
        },
        view: {
          graphs: {
            root: {
              nodes: {
                source: { position: { x: 0, y: 0 } },
                preview: { position: { x: 400, y: 0 } },
              },
            },
          },
        },
      }).document!;
      const viewed = buildScene({
        document: doc,
        graphId: "root",
        resolve,
        tokens: defaultTokens,
        measure: (text) => text.length * 6,
        widgetMeasure: () => ({ viewId: "core.number", rows: 1 }),
      });
      const derive = (loader: PreviewLoader, execution?: ExecutionState) =>
        deriveSceneOverlays({
          ...base,
          scene: viewed,
          doc,
          graphId: "root",
          def: doc.graphs.root,
          resolveSchema: resolve,
          loader,
          exec: execution,
          exactProducer: () => true,
        });
      expect(derive(noLoader).previews.preview).toEqual(
        editorType === undefined ? { statusMessage: "nothing yet" } : undefined,
      );
      const refreshing = {
        ...base,
        doc,
        graphId: "root",
        def: doc.graphs.root,
        resolveSchema: resolve,
        mirrorPreviews: true,
        companionSources: () => ({ sources: new Map(), pending: true }),
      };
      const capable: Scene = {
        ...viewed,
        nodes: viewed.nodes.map((node) => ({ ...node, previewCapable: true })),
      };
      expect(
        deriveSceneOverlays({ ...refreshing, scene: { ...capable, links: [] } })
          .previews.preview,
      ).toEqual(
        editorType === undefined
          ? { statusMessage: "plug anything in" }
          : undefined,
      );
      expect(
        deriveSceneOverlays({ ...refreshing, scene: capable }).previews.preview,
      ).toEqual({ status: "loading" });
      const pending: PreviewSource = {
        key: `pending-${kind}`,
        typeId: kind,
        load: async () => ({}),
      };
      const running = exec({
        status: "running",
        nodes: { preview: { state: "running" } },
      });
      expect(
        derive({ ...noLoader, sourceFor: () => pending }, running).previews
          .preview,
      ).toMatchObject({ status: "loading" });
      expect(
        derive(
          { ...noLoader, sourceFor: () => pending, unavailable: () => true },
          running,
        ).previews.preview,
      ).toMatchObject({ status: "unavailable" });
    }
  });
});

describe("executed image paging overlay", () => {
  it("uses artifact node ids to map an otherwise absent runtime occurrence", () => {
    const source: PreviewSource = {
      key: `asset:blake3:${"a".repeat(64)}`,
      runtimeId: "saved",
      mediaKind: "video",
      load: async () => ({
        kind: "video",
        mime: "video/mp4",
        src: "/api/assets/saved",
      }),
    };
    const sourceFor = vi.fn((_execution, runtimeIds: readonly string[]) =>
      runtimeIds.includes("saved") ? source : undefined,
    );
    const decoded = {
      kind: "video" as const,
      mime: "video/mp4",
      src: "/api/assets/saved",
    };
    const model = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "saved" }]),
      exec: exec({
        key: "artifact-only",
        artifacts: [
          {
            nodeId: "saved",
            digest: `blake3:${"a".repeat(64)}`,
            name: "saved.mp4",
            size: 4043,
            mediaType: "video/mp4",
            virtualPath: "output/saved.mp4",
          },
        ],
      }),
      loader: { ...noLoader, sourceFor, resolve: () => decoded },
      exactProducer: () => true,
    });

    expect(model.previews.saved).toEqual(decoded);
    expect(model.previewSources.saved).toBe(source);
  });

  it("uses the page key/index only for a finished executed-image source", () => {
    const images = [
      {
        key: "a",
        runtimeId: "n1",
        outputId: "images",
        descriptorIndex: 0,
        url: "/a",
        kind: "asset" as const,
        mediaType: "image/png",
        name: "a.png",
      },
      {
        key: "b",
        runtimeId: "n1",
        outputId: "images",
        descriptorIndex: 1,
        url: "/b",
        kind: "asset" as const,
        mediaType: "image/png",
        name: "b.png",
      },
    ];
    const source: PreviewSource = {
      key: "b",
      runtimeId: "n1",
      output: { index: 1, count: 2 },
      load: async () => ({
        image: {} as CanvasImageSource,
        width: 2,
        height: 2,
      }),
    };
    const sourceFor = vi.fn(() => source);
    const outputPreviewIndex = vi.fn(() => 1);
    const model = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({ key: "run", nodes: { n1: { state: "done" } } }),
      outputPreviewKeyPrefix: "document",
      outputPreviewIndex,
      exactProducer: () => true,
      loader: {
        ...noLoader,
        inventoryFor: () => images,
        sourceFor,
        resolve: () => undefined,
      },
    });
    expect(model.executedImages.n1).toMatchObject({
      images,
      index: 1,
      count: 2,
    });
    expect(model.executedImages.n1?.key).toContain(
      "document\u0000run\u0000g0\u0000[]\u0000n1",
    );
    expect(model.previews.n1).toEqual({
      status: "loading",
      count: 2,
      index: 1,
    });

    const live = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({ key: "run", nodes: { n1: { state: "running" } } }),
      loader: {
        ...noLoader,
        inventoryFor: () => images,
        sourceFor: () => ({
          key: source.key,
          runtimeId: source.runtimeId,
          load: source.load,
        }),
      },
    });
    expect(live.executedImages).toEqual({});
  });
});

describe("region execution feedback overlay", () => {
  it("keeps running and stale iteration counters non-interactive", () => {
    const model = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "r", isSubgraph: true, regionKind: "map" }]),
      exec: exec({
        status: "running",
        regions: { r: { kind: "map", binding: "zip", iterations: 3 } },
        nodes: { "r[1]/body": { state: "running", value: 0.5 } },
      }),
    });
    expect(model.states).toEqual({ r: { state: "running", value: 0.5 } });
    expect(model.badges.r).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "core.region.iteration",
          glyph: "iteration 2 of 3",
          placement: "below",
          icon: "repeat",
          interactive: false,
        }),
      ]),
    );
    for (const state of ["closed", "open", "entered"] as const) {
      const entered = state === "entered";
      const shown = (bodyExact: boolean) =>
        deriveSceneOverlays({
          ...base,
          scene: entered
            ? scene([])
            : scene([
                {
                  id: "r",
                  isSubgraph: true,
                  regionKind: "repeat",
                  ...(state === "open"
                    ? {
                        frame: {
                          instancePath: ["r"],
                          graphId: "body",
                          depth: 1,
                          offsetX: 0,
                          offsetY: 0,
                          stripHeight: 0,
                        },
                      }
                    : {}),
                },
              ]),
          exec: exec({
            status: "completed",
            artifact: {
              prompt: { r: {}, "r.body": {}, sibling: {} },
              provenance: { toSource: {} },
            },
            regions: {
              r: { kind: "repeat", iterations: 3, finishedIterations: 3 },
            },
          }),
          iterationSelections: { r: 1 },
          exactProducer: (id) => id === "r" || (id === "r.body" && bodyExact),
          ...(entered ? { enteredRegionRuntimeId: "r" } : {}),
        }).badges[entered ? "@boundary:inputs" : "r"]?.find(
          (badge) => badge.id === "core.region.iteration",
        );
      expect(shown(true)?.iterationArrows).toBe(
        state === "closed" ? "hidden" : true,
      );
      expect(shown(true)?.interactive).toBe(
        state === "closed" ? false : undefined,
      );
      expect(shown(true)?.iteration).toEqual({
        runtimeId: "r",
        index: 1,
        count: 3,
      });
      expect(shown(false)?.iterationArrows).toBe(
        state === "closed" ? "hidden" : true,
      );
      expect(shown(false)?.interactive).toBe(false);
    }
  });
});

describe("recorded text output overlay", () => {
  it("shows an arriving value and its estimate on a body opened in place as on the body entered", () => {
    const registry = scalarExpressionRegistry();
    const resolve = (type: string): NodeSchema | undefined => {
      const schema = registry.schemas.get(type);
      return schema === undefined
        ? undefined
        : {
            ...schema,
            mirror: {
              kind: "expression",
              precision: "bounded",
              tolerance: { relative: 1e-12 },
              grammarVersion: 2,
            },
          };
    };
    const math = (expression: string, a: number) => ({
      type: "dinkster.math.expression",
      values: { expression, "values.a": a },
      dynamic: { values: { members: ["a"] } },
    });
    const doc = loadDocument({
      format: "dinkster-workflow",
      formatVersion: 1,
      lineage: "in-place-values",
      root: "root",
      graphs: {
        root: {
          id: "root",
          name: "Root",
          nets: {},
          reroutes: {},
          nextOrdinal: 3,
          nodes: {
            outer: { id: "outer", ...math("a + 2", 4) },
            frame: {
              id: "frame",
              type: "#body",
              values: { $times: 2 },
              region: { kind: "repeat", countPort: "$times" },
            },
          },
          links: {
            wire: {
              id: "wire",
              from: { node: "outer", tap: "expression" },
              to: { node: "frame", port: "x" },
            },
          },
        },
        body: {
          id: "body",
          name: "Body",
          nets: {},
          reroutes: {},
          links: {},
          nextOrdinal: 2,
          nodes: { inner: { id: "inner", ...math("a * 3", 5) } },
          boundary: {
            body: [
              {
                kind: "input",
                id: "x",
                binds: { kind: "port", node: "inner", port: "expression" },
              },
              {
                kind: "output",
                id: "y",
                binds: { kind: "port", node: "inner", port: "float" },
              },
            ],
          },
        },
      },
      view: {
        graphs: {
          root: {
            nodes: {
              outer: { position: { x: 0, y: 0 } },
              frame: { position: { x: 400, y: 0 }, frame: { open: true } },
            },
          },
        },
      },
    }).document!;
    const shown = (entered: boolean) => {
      const viewed = buildScene({
        document: doc,
        graphId: entered ? "body" : "root",
        resolve,
        ...(entered
          ? {
              occurrence: {
                owner: { instancePath: [], node: asNodeId("frame") },
                plannerAvailable: false,
              },
            }
          : {}),
        tokens: defaultTokens,
        measure: (text) => text.length * 6,
        widgetMeasure: () => ({ viewId: "core.number", rows: 1 }),
      });
      const model = deriveSceneOverlays({
        ...base,
        scene: viewed,
        doc,
        graphId: entered ? "body" : "root",
        def: doc.graphs[entered ? "body" : "root"],
        instancePath: entered ? ["frame"] : [],
        resolveSchema: resolve,
        mirrorPreviews: true,
        frozen: false,
      });
      const id = viewed.nodes.find((node) =>
        entered ? node.id === "inner" : node.source?.nodeId === "inner",
      )!.id;
      return {
        arriving: model.companions[id]?.expression,
        preview: model.outputTexts[id]?.text,
      };
    };
    expect(shown(true).arriving).toEqual({ value: "a + 2" });
    expect(shown(false)).toEqual(shown(true));
  });

  it("shows the latest completed round in open and entered bodies without sibling or unfinished results", () => {
    const registry = scalarExpressionRegistry();
    const textSchema: NodeSchema = {
      type: "Text",
      displayName: "Text",
      category: "test",
      source: "v3",
      isOutputNode: false,
      body: [
        {
          kind: "output",
          id: "text",
          type: { kind: "concrete", name: "STRING" },
          preview: true,
        },
      ],
    };
    const resolve = (type: string): NodeSchema | undefined => {
      if (type === "Text") return textSchema;
      const schema = registry.schemas.get(type);
      return schema === undefined
        ? undefined
        : {
            ...schema,
            mirror: {
              kind: "expression",
              precision: "bounded",
              tolerance: { relative: 1e-12 },
              grammarVersion: 2,
            },
          };
    };
    const doc = loadDocument({
      format: "dinkster-workflow",
      formatVersion: 1,
      lineage: "round-previews",
      root: "root",
      graphs: {
        root: {
          id: "root",
          name: "Root",
          nodes: Object.fromEntries(
            ["loop", "sibling"].map((id) => [
              id,
              {
                id,
                type: "#body",
                values: { $times: 12 },
                region: { kind: "repeat", countPort: "$times" },
              },
            ]),
          ),
          links: {},
          nets: {},
          reroutes: {},
          nextOrdinal: 2,
        },
        body: {
          id: "body",
          name: "Body",
          nodes: {
            math: {
              id: "math",
              type: "dinkster.math.expression",
              values: { expression: "a", "values.a": 3 },
              dynamic: { values: { members: ["a"] } },
            },
            text: { id: "text", type: "Text", values: {} },
          },
          links: {},
          nets: {},
          reroutes: {},
          nextOrdinal: 2,
          boundary: { body: [] },
        },
      },
      view: {
        graphs: {
          root: {
            nodes: {
              loop: { position: { x: 0, y: 0 }, frame: { open: true } },
              sibling: { position: { x: 900, y: 0 }, frame: { open: true } },
            },
          },
        },
      },
    }).document!;
    const toSource = {
      "loop/math": "loop.math",
      "loop/text": "loop.text",
      "sibling/math": "sibling.math",
      "sibling/text": "sibling.text",
    };
    const progress = (
      typeId: string,
      value: string | number,
      state = "done",
    ) => ({
      state,
      outputs: { [typeId === "STRING" ? "text" : "float"]: { typeId, value } },
    });
    const nodes = {
      "loop[10]/math": progress("FLOAT", 41),
      "loop[10]/text": progress("STRING", "round ten"),
      "loop[2]/math": progress("FLOAT", 17),
      "loop[2]/text": progress("STRING", "round two"),
      "loop[11]/math": progress("FLOAT", 99),
      "loop[11]/text": progress("STRING", "unfinished"),
      "sibling[10]/math": progress("FLOAT", 73),
      "sibling[10]/text": progress("STRING", "sibling"),
    };
    const execution = exec({
      nodes,
      artifact: { provenance: { toSource } },
      regions: {
        loop: {
          iterationStates: { 2: "completed", 10: "completed", 11: "running" },
        },
      },
    });
    for (const entered of [false, true]) {
      const viewed = buildScene({
        document: doc,
        graphId: entered ? "body" : "root",
        resolve,
        ...(entered
          ? {
              occurrence: {
                owner: { instancePath: [], node: asNodeId("loop") },
                plannerAvailable: false,
              },
            }
          : {}),
        tokens: defaultTokens,
        measure: (text) => text.length * 6,
        widgetMeasure: () => ({ viewId: "core.number", rows: 1 }),
      });
      const output = (
        run = execution,
        frozen = true,
        exact = true,
        iterationSelections?: Record<string, number>,
      ) =>
        deriveSceneOverlays({
          ...base,
          scene: viewed,
          exec: run,
          doc,
          graphId: entered ? "body" : "root",
          def: doc.graphs[entered ? "body" : "root"],
          instancePath: entered ? ["loop"] : [],
          resolveSchema: resolve,
          frozen,
          ...(iterationSelections === undefined ? {} : { iterationSelections }),
          exactProducer: (id) =>
            exact && (id === "loop.math" || id === "loop.text"),
        });
      const id = (name: string) =>
        viewed.nodes.find((node) =>
          entered
            ? node.id === name
            : node.source?.nodeId === name &&
              node.source.instancePath[0] === "loop",
        )!.id;
      expect(output().outputTexts[id("math")]?.text).toBe("41");
      expect(output().outputTexts[id("text")]?.text).toBe("round ten");
      expect(
        output({
          ...execution,
          roundFinishedAt: { "loop[2]": 20, "loop[10]": 10 },
        }).outputTexts[id("math")]?.text,
      ).toBe("17");
      expect(output(execution, false).outputTexts[id("math")]?.text).toBe("41");
      expect(output(execution, false).outputTexts[id("text")]?.text).toBe(
        "round ten",
      );
      expect(
        output(execution, false, false).outputTexts[id("math")]?.text,
      ).not.toBe("41");
      expect(output(execution, false, false).outputTexts[id("text")]).toEqual({
        text: "round ten",
        stale: true,
      });
      const completed = exec({
        ...execution,
        regions: { loop: { iterationStates: { 11: "completed" } } },
      });
      expect(output(completed).outputTexts[id("math")]?.text).toBe("99");
      expect(output(completed).outputTexts[id("text")]?.text).toBe(
        "unfinished",
      );
      expect(
        output({ ...execution, nodes: {} }).outputTexts[id("text")],
      ).toBeUndefined();
      const withHistory = exec({
        ...completed,
        status: "completed",
        activities: [2, 10, 11].map((round) => ({
          kind: "lazy_demand",
          nodeId: `loop[${round}]/math`,
          round: 1,
          status: "ready",
          requestedInputs: [],
          newInputs: [],
          demandedInputs: ["a"],
          producerNodes: [],
        })),
      });
      for (const [round, expected] of [
        [2, "17"],
        [10, "41"],
        [11, "99"],
      ] as const) {
        const selections = { loop: round };
        const selected = executionAtIterations(withHistory, selections);
        expect(
          output(selected, false, true, selections).outputTexts[id("math")]
            ?.text,
        ).toBe(expected);
      }
    }
  });

  it("preserves every line of estimated and recorded formula text", () => {
    const schema: NodeSchema = {
      type: "test.concatenate",
      displayName: "Concatenate Text",
      category: "test",
      source: "v3",
      isOutputNode: false,
      body: [
        {
          kind: "input",
          id: "text",
          type: { kind: "concrete", name: "STRING" },
          optional: false,
          widget: { widgetType: "STRING", options: {}, default: "" },
        },
        {
          kind: "output",
          id: "text",
          type: { kind: "concrete", name: "STRING" },
          mirror: { formula: "text" },
        },
      ],
    };
    const text = "A quiet forest\nunder the evening sky\n";
    const def = {
      id: "g0",
      name: "root",
      links: {},
      nets: {},
      reroutes: {},
      nextOrdinal: 1,
      nodes: {
        concatenate: { id: "concatenate", type: schema.type, values: { text } },
      },
    } as unknown as GraphDef;
    const textScene = scene([{ id: "concatenate", type: schema.type }]);
    Object.assign(textScene.nodes[0]!, { node: def.nodes.concatenate });
    const args = {
      ...base,
      scene: textScene,
      def,
      resolveSchema: () => schema,
      mirrorPreviews: true,
    };
    expect(deriveSceneOverlays(args).outputTexts.concatenate).toEqual({ text });
    expect(def.nodes.concatenate!.values.text).toBe(text);
    const recordedText = "Recorded first line\nRecorded second line";
    const recorded = exec({
      nodes: {
        concatenate: {
          state: "done",
          outputs: { text: { typeId: "STRING", value: recordedText } },
        },
      },
    });
    expect(
      deriveSceneOverlays({
        ...args,
        exec: recorded,
        exactProducer: () => true,
      }).outputTexts.concatenate,
    ).toEqual({ text: recordedText });
    expect(
      deriveSceneOverlays({ ...args, exec: recorded, frozen: true }).outputTexts
        .concatenate,
    ).toEqual({ text: recordedText });
  });

  it("shows independent Formula results live and preserves recorded output when disabled or frozen", () => {
    const schema: NodeSchema = {
      type: "test.formula",
      displayName: "Formula",
      category: "test",
      source: "v3",
      isOutputNode: false,
      body: [
        {
          kind: "input",
          id: "value",
          type: { kind: "concrete", name: "INT" },
          optional: false,
          widget: { widgetType: "INT", options: {}, default: 3 },
        },
        {
          kind: "output",
          id: "double",
          displayName: "Double",
          type: { kind: "concrete", name: "INT" },
          mirror: { formula: "value * 2" },
        },
        {
          kind: "output",
          id: "absent",
          type: { kind: "wildcard" },
          mirror: { formula: "None" },
        },
        {
          kind: "output",
          id: "unknown",
          type: { kind: "concrete", name: "INT" },
          mirror: { formula: "1 / 0" },
        },
      ],
    };
    const def = {
      id: "g0",
      name: "root",
      links: {},
      nets: {},
      reroutes: {},
      nextOrdinal: 1,
      nodes: {
        formula: { id: "formula", type: schema.type, values: { value: 7 } },
      },
    } as unknown as GraphDef;
    const formulaScene = scene([{ id: "formula", type: schema.type }]);
    Object.assign(formulaScene.nodes[0]!, { node: def.nodes.formula });
    const args = {
      ...base,
      scene: formulaScene,
      def,
      resolveSchema: () => schema,
      mirrorPreviews: true,
    };
    expect(deriveSceneOverlays(args).outputTexts.formula).toEqual({
      text: "Double: 14\nabsent: null",
    });
    expect(
      deriveSceneOverlays({ ...args, mirrorPreviews: false }).outputTexts
        .formula,
    ).toBeUndefined();
    const recorded = exec({
      nodes: {
        formula: {
          state: "done",
          outputs: { double: { typeId: "INT", value: 19 } },
        },
      },
    });
    expect(
      deriveSceneOverlays({
        ...args,
        exec: recorded,
        exactProducer: () => true,
      }).outputTexts.formula?.text,
    ).toBe("Double: 19\nabsent: null");
    expect(
      deriveSceneOverlays({ ...args, exec: recorded, frozen: true }).outputTexts
        .formula?.text,
    ).toBe("Double: 19");
    expect(
      deriveSceneOverlays({
        ...args,
        exec: recorded,
        exactProducer: () => false,
      }).outputTexts.formula?.text,
    ).toBe("Double: 14\nabsent: null");
  });

  it("projects a string result and preserves stale truthfulness", () => {
    const model = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({
        nodes: {
          n1: {
            state: "done",
            outputs: { text: { typeId: "STRING", value: "hello" } },
          },
        },
      }),
      exactProducer: () => false,
    });
    expect(model.outputTexts).toEqual({ n1: { text: "hello", stale: true } });
  });

  it("gives an active image preview precedence over recorded text", () => {
    const decoded = { image: {} as CanvasImageSource, width: 2, height: 2 };
    const source: PreviewSource = {
      key: "executed",
      runtimeId: "n1",
      load: async () => decoded,
    };
    const model = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({
        nodes: {
          n1: {
            state: "done",
            outputs: { text: { typeId: "STRING", value: "hidden" } },
          },
        },
      }),
      frozen: true,
      loader: { ...noLoader, sourceFor: () => source, resolve: () => decoded },
    });
    expect(model.previews.n1).toBe(decoded);
    expect(model.outputTexts.n1).toBeUndefined();
  });

  it("projects producer preview errors", () => {
    const parsed = scalarExpressionRegistry();
    expect(parsed.diagnostics).toEqual([]);
    const derive = (expression: string) => {
      const def = {
        id: "g0",
        name: "root",
        links: {},
        nets: {},
        reroutes: {},
        nextOrdinal: 1,
        nodes: {
          math: {
            id: "math",
            type: "dinkster.math.expression",
            values: {
              expression,
              "values.a": 3,
              "values.b": 0.5,
              "values.c": true,
            },
            dynamic: { values: { members: ["a", "b", "c"] } },
          },
        },
      } as unknown as GraphDef;
      const mathScene = scene([
        { id: "math", type: "dinkster.math.expression" },
      ]);
      Object.assign(mathScene.nodes[0]!, { node: def.nodes.math });
      return deriveSceneOverlays({
        ...base,
        scene: mathScene,
        def,
        resolveSchema: (type) => parsed.schemas.get(type),
        mirrorPreviews: true,
      });
    };

    expect(derive("a +").outputTexts.math).toEqual({
      text: "Preview error\nInvalid expression: unexpected token",
      error: true,
    });
  });
});

describe("scalar mirror propagation overlays", () => {
  const parsed = scalarExpressionRegistry();
  const resolveScalar = (type: string) => parsed.schemas.get(type);
  const chain = (): GraphDef =>
    ({
      id: asGraphDefId("g0"),
      name: "root",
      nodes: {
        primitive: {
          id: asNodeId("primitive"),
          type: "e2e.identity.int",
          values: { source: 2 },
        },
        third: {
          id: asNodeId("third"),
          type: "dinkster.math.expression",
          values: { expression: "not a" },
          dynamic: { values: { members: ["a"] } },
        },
        first: {
          id: asNodeId("first"),
          type: "dinkster.math.expression",
          values: { expression: "a + 0.5" },
          dynamic: { values: { members: ["a"] } },
        },
        second: {
          id: asNodeId("second"),
          type: "dinkster.math.expression",
          values: { expression: "a + 1" },
          dynamic: { values: { members: ["a"] } },
        },
      },
      links: {
        l1: {
          id: asLinkId("l1"),
          from: { node: asNodeId("primitive"), port: asPortId("result") },
          to: { node: asNodeId("first"), port: asPortId("values.a") },
        },
        l2: {
          id: asLinkId("l2"),
          from: { node: asNodeId("first"), port: asPortId("float") },
          to: { node: asNodeId("second"), port: asPortId("values.a") },
        },
        l3: {
          id: asLinkId("l3"),
          from: { node: asNodeId("second"), port: asPortId("boolean") },
          to: { node: asNodeId("third"), port: asPortId("values.a") },
        },
      },
      nets: {},
      reroutes: {},
      nextOrdinal: 10,
    }) as unknown as GraphDef;
  const derive = (
    def: GraphDef,
    over: Partial<Parameters<typeof deriveSceneOverlays>[0]> = {},
  ) =>
    deriveSceneOverlays({
      ...base,
      scene: scene([
        { id: "primitive", type: "e2e.identity.int" },
        { id: "third", type: "dinkster.math.expression" },
        { id: "first", type: "dinkster.math.expression" },
        { id: "second", type: "dinkster.math.expression" },
      ]),
      def,
      resolveSchema: resolveScalar,
      mirrorPreviews: true,
      ...over,
    });

  it("renders an unordered three-deep chain and its downstream companions", () => {
    const model = derive(chain());
    expect(model.companions.first?.["values.a"]).toEqual({ value: 2 });
    expect(model.companions.second?.["values.a"]).toEqual({
      value: 2.5,
      state: "estimate",
    });
    expect(model.companions.third?.["values.a"]).toEqual({
      value: true,
      state: "estimate",
    });
  });

  it("shows an invalid producer error and clears only its downstream suffix", () => {
    const current = chain();
    const def = {
      ...current,
      nodes: {
        ...current.nodes,
        second: {
          ...current.nodes.second!,
          values: { ...current.nodes.second!.values, expression: "a / 0" },
        },
      },
    } as GraphDef;
    const model = derive(def);
    expect(model.outputTexts.second).toEqual({
      text: "Preview error\nDivision by zero",
      error: true,
    });
    expect(model.outputTexts.third).toBeUndefined();
    expect(model.companions.second?.["values.a"]).toEqual({
      value: 2.5,
      state: "estimate",
    });
    expect(model.companions.third).toBeUndefined();
  });

  it("feeds exact and retained values but never stale values into new estimates", () => {
    const firstOutputs = {
      float: { typeId: "FLOAT", value: 9 },
      int: { typeId: "INT", value: 9 },
      boolean: { typeId: "BOOLEAN", value: true },
    };
    const exact = derive(chain(), {
      exec: exec({
        nodes: { first: { state: "done", outputs: firstOutputs } },
      }),
      exactProducer: () => true,
    });
    expect(exact.companions.second?.["values.a"]).toEqual({ value: 9 });
    expect(exact.outputTexts.first).toBeUndefined();

    const cached = derive(chain(), {
      exec: exec({
        nodes: { first: { state: "cached", outputs: firstOutputs } },
      }),
      retainedRuntimeIds: new Set(["first"]),
    });
    expect(cached.companions.second?.["values.a"]).toEqual({
      value: 9,
      state: "cached",
    });
    expect(cached.outputTexts.first).toBeUndefined();

    const stale = derive(chain(), {
      exec: exec({
        nodes: { first: { state: "done", outputs: firstOutputs } },
      }),
      exactProducer: () => false,
    });
    expect(stale.companions.second?.["values.a"]).toEqual({
      value: 2.5,
      state: "estimate",
    });
  });
});

const artifact = (over: Partial<CompileArtifact> = {}): CompileArtifact =>
  ({
    connection: "backend-a",
    schemaHash: "schema-a",
    scope: { kind: "full" },
    snapshot: {
      lineage: "lineage-a",
      root: "root",
      graphs: {
        root: {
          nodes: {
            a: { id: "a", type: "Source" },
            b: { id: "b", type: "Source" },
          },
          links: {},
          nets: {},
        },
      },
    },
    prompt: {
      a: { class_type: "Source", inputs: { value: 1 } },
      b: { class_type: "Source", inputs: { value: 2 } },
    },
    provenance: {
      toSource: { a: "a", b: "b" },
      fromSource: { a: ["a"], b: ["b"] },
    },
    choices: [],
    ...over,
  }) as unknown as CompileArtifact;

const resolveSchema = (type: string): NodeSchema | undefined =>
  type === "Source" ? ({ type, body: [] } as unknown as NodeSchema) : undefined;

const execution = (
  prompt: string,
  queuedAt: number,
  art: CompileArtifact,
  over: Partial<ExecutionState> = {},
): ExecutionState =>
  ({
    ref: { connection: art.connection, prompt },
    key: `${art.connection}:${prompt}`,
    artifact: art,
    status: "completed",
    nodes: {},
    outputs: {},
    previews: {},
    artifacts: [],
    errors: [],
    queuedAt,
    ...over,
  }) as ExecutionState;

it("uses held list summaries as occurrence-local estimates only while their compiled producer is current", () => {
  const source: NodeSchema = {
    type: "Source",
    displayName: "Source",
    category: "test",
    source: "v3",
    isOutputNode: true,
    body: [
      {
        kind: "input",
        id: "seed",
        type: { kind: "concrete", name: "INT" },
        optional: false,
        widget: { widgetType: "INT", options: {}, default: 1 },
      },
      {
        kind: "output",
        id: "out",
        type: { kind: "list", element: { kind: "concrete", name: "IMAGE" } },
      },
    ],
  };
  const resolve = (type: string) => (type === source.type ? source : undefined);
  const document = loadDocument({
    format: "dinkster-workflow",
    formatVersion: 1,
    lineage: "counts",
    root: "g0",
    graphs: {
      g0: {
        id: "g0",
        name: "Root",
        nextOrdinal: 1,
        links: {},
        nets: {},
        reroutes: {},
        nodes: {
          a: { id: "a", type: "#body", values: { seed: 1 } },
          b: { id: "b", type: "#body", values: { seed: 2 } },
        },
      },
      body: {
        id: "body",
        name: "Body",
        nextOrdinal: 1,
        links: {},
        nets: {},
        reroutes: {},
        nodes: { source: { id: "source", type: "Source", values: {} } },
        boundary: {
          body: [
            {
              kind: "input",
              id: "seed",
              binds: { kind: "port", node: "source", port: "seed" },
            },
            {
              kind: "output",
              id: "out",
              binds: { kind: "port", node: "source", port: "out" },
            },
          ],
        },
      },
    },
    view: { graphs: {} },
  }).document!;
  const compiled = compile({
    document,
    revision: 0,
    resolve,
    scope: { kind: "full" },
    connection: asConnectionId("backend-a"),
    schemaHash: "counts",
  });
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
  const live = compiled.artifact;
  const a =
    live.provenance.fromSource[
      occurrenceKey({ instancePath: [asNodeId("a")], node: asNodeId("source") })
    ]![0]!;
  const b =
    live.provenance.fromSource[
      occurrenceKey({ instancePath: [asNodeId("b")], node: asNodeId("source") })
    ]![0]!;
  const run = execution("run", 1, live, {
    nodes: {
      [a]: {
        state: "done",
        outputs: { out: { typeId: "list<IMAGE>", length: 7 } },
      },
      [b]: {
        state: "cached",
        outputs: { out: { typeId: "list<IMAGE>", length: 0 } },
      },
    },
  });
  const counts = (ran = run, current = live) => {
    const held = lastRunListCounts(current, ran);
    return solveOccurrenceTypes(document, resolve, "g0", [], {
      estimateOf: (instancePath, node, port) =>
        held?.[occurrenceKey({ instancePath, node })]?.[port],
    })!;
  };
  expect(counts().listCountFactOf(asNodeId("a"), "output", "out")).toEqual({
    kind: "estimate",
    count: 7,
    sources: ["last-run"],
  });
  expect(counts().listCountFactOf(asNodeId("b"), "output", "out")).toEqual({
    kind: "estimate",
    count: 0,
    sources: ["last-run"],
  });
  expect(counts().listCountOf(asNodeId("a"), "output", "out")).toBeUndefined();
  const root = document.graphs["g0"]!;
  const edited = compile({
    document: {
      ...document,
      graphs: {
        ...document.graphs,
        g0: {
          ...root,
          nodes: {
            ...root.nodes,
            a: { ...root.nodes["a"]!, values: { seed: 9 } },
          },
        },
      },
    },
    revision: 1,
    resolve,
    scope: { kind: "full" },
    connection: live.connection,
    schemaHash: live.schemaHash,
  });
  if (!edited.ok) throw new Error(JSON.stringify(edited.diagnostics));
  expect(
    counts(run, edited.artifact).listCountFactOf(
      asNodeId("a"),
      "output",
      "out",
    ),
  ).toBeUndefined();
  expect(
    counts(run, edited.artifact).listCountFactOf(asNodeId("b"), "output", "out")
      ?.count,
  ).toBe(0);
  const aliased = {
    ...run,
    artifact: {
      ...live,
      provenance: {
        ...live.provenance,
        outputAliases: { [a]: { out: "native" } },
      },
    },
    nodes: {
      ...run.nodes,
      [a]: {
        state: "done" as const,
        outputs: { native: { typeId: "list<IMAGE>", length: 5 } },
      },
    },
  };
  expect(
    counts(aliased).listCountFactOf(asNodeId("a"), "output", "out")?.count,
  ).toBe(5);
  for (const state of ["running", "pending", "error"] as const) {
    expect(
      counts({
        ...run,
        nodes: { ...run.nodes, [a]: { ...run.nodes[a]!, state } },
      }).listCountFactOf(asNodeId("a"), "output", "out"),
    ).toBeUndefined();
  }
  for (const length of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, undefined]) {
    const invalid = {
      ...run,
      nodes: {
        ...run.nodes,
        [a]: {
          state: "done" as const,
          outputs: {
            out: {
              typeId: "list<IMAGE>",
              ...(length === undefined ? {} : { length }),
            },
          },
        },
      },
    };
    expect(
      counts(invalid).listCountFactOf(asNodeId("a"), "output", "out"),
    ).toBeUndefined();
  }
  expect(
    lastRunListCounts({ ...live, schemaHash: "changed" }, run),
  ).toBeUndefined();
  expect(
    lastRunListCounts({ ...live, connection: asConnectionId("other") }, run),
  ).toBeUndefined();
  expect(
    lastRunListCounts(
      {
        ...live,
        snapshot: {
          ...document,
          lineage: "other" as WorkflowDocument["lineage"],
        },
      },
      run,
    ),
  ).toBeUndefined();
});

describe("retainProvenExecution", () => {
  it("retains unchanged branches from the newest valid prior run and marks them cached", () => {
    const live = artifact();
    const current = execution(
      "n+1",
      30,
      artifact({
        scope: { kind: "partial", targets: [] },
        prompt: { b: artifact().prompt.b! },
      }),
      {
        nodes: {
          b: { state: "done", outputs: { out: { typeId: "INT", value: 22 } } },
        },
        outputs: { b: { images: ["current"] } },
      },
    );
    const old = execution("n", 10, artifact(), {
      nodes: {
        a: { state: "done", outputs: { out: { typeId: "INT", value: 11 } } },
      },
      outputs: {
        a: {
          image: {
            typeId: "ASSET",
            meta: {
              digest: `blake3:${"a".repeat(64)}`,
              mediaType: "image/png",
            },
          },
        },
      },
    });
    const newer = execution("n-newer", 20, artifact(), {
      nodes: {
        a: { state: "done", outputs: { out: { typeId: "INT", value: 12 } } },
      },
      outputs: {
        a: {
          image: {
            typeId: "ASSET",
            meta: {
              digest: `blake3:${"b".repeat(64)}`,
              mediaType: "image/png",
            },
          },
        },
      },
      artifacts: [
        {
          nodeId: "a",
          digest: `blake3:${"c".repeat(64)}`,
          name: "retained.png",
          size: 42,
          mediaType: "image/png",
          virtualPath: "output/retained.png",
        },
        {
          nodeId: "b",
          digest: `blake3:${"d".repeat(64)}`,
          name: "recomputed.png",
          size: 43,
          mediaType: "image/png",
          virtualPath: "output/recomputed.png",
        },
      ],
    });
    const retained = retainProvenExecution(
      current,
      [old, newer, current],
      live,
      [],
      resolveSchema,
    );
    expect(retained.execution.nodes.a).toMatchObject({
      state: "cached",
      outputs: { out: { value: 12 } },
    });
    expect(retained.execution.outputs.a).toEqual(newer.outputs.a);
    expect(retained.execution.artifacts).toEqual([newer.artifacts[0]]);
    expect(retained.execution.previews.a).toBeUndefined();
    expect(retained.execution.nodes.b).toBe(current.nodes.b);
    expect(retained.execution.outputs.b).toBe(current.outputs.b);
    expect(retained.retainedRuntimeIds).toEqual(new Set(["a"]));
  });

  it.each([
    ["different backend", { connection: "backend-b" }],
    ["schema change", { schemaHash: "schema-b" }],
    ["missing provenance", { provenance: { toSource: {}, fromSource: {} } }],
  ])("rejects retention for %s", (_name, change) => {
    const live = artifact();
    const current = execution(
      "n+1",
      20,
      artifact({ scope: { kind: "partial", targets: [] }, prompt: {} }),
    );
    const priorArtifact = artifact(change as Partial<CompileArtifact>);
    const prior = execution("n", 10, priorArtifact, {
      nodes: {
        a: { state: "done", outputs: { out: { typeId: "INT", value: 1 } } },
      },
      previews: {
        a: { channel: "preview", payload: {}, timestamp: 1 } as never,
      },
    });
    const retained = retainProvenExecution(
      current,
      [prior, current],
      live,
      [],
      resolveSchema,
    );
    expect(retained.execution.nodes.a).toBeUndefined();
    expect(retained.execution.previews.a).toBeUndefined();
    expect(retained.retainedRuntimeIds.size).toBe(0);
  });

  it("invalidates an edited dependency while retaining an independent branch", () => {
    const live = artifact({
      prompt: {
        a: { class_type: "Source", inputs: { value: 9 } },
        b: { class_type: "Source", inputs: { value: 2 } },
      },
    });
    const current = execution(
      "n+1",
      20,
      artifact({ scope: { kind: "partial", targets: [] }, prompt: {} }),
    );
    const prior = execution("n", 10, artifact(), {
      nodes: {
        a: { state: "done" },
        b: { state: "done" },
      },
    });
    const retained = retainProvenExecution(
      current,
      [prior, current],
      live,
      [],
      resolveSchema,
    );
    expect(retained.execution.nodes.a).toBeUndefined();
    expect(retained.execution.nodes.b?.state).toBe("cached");
    expect(retained.retainedRuntimeIds).toEqual(new Set(["b"]));
  });

  it("rejects recyclable V1 filenames while retaining digest assets and in-memory frames", () => {
    const live = artifact();
    const current = execution(
      "n+1",
      30,
      artifact({ scope: { kind: "partial", targets: [] }, prompt: {} }),
    );
    const frame = {
      "": { channel: "preview", payload: new ArrayBuffer(1), timestamp: 20 },
    };
    const filename = execution("filename", 20, artifact(), {
      nodes: { a: { state: "done" } },
      outputs: {
        a: { images: [{ filename: "ComfyUI_temp_00001.png", type: "temp" }] },
      },
      previews: { a: frame },
    });
    const digest = execution("digest", 10, artifact(), {
      nodes: { b: { state: "done" } },
      outputs: {
        b: {
          image: {
            typeId: "ASSET",
            meta: {
              digest: `blake3:${"c".repeat(64)}`,
              mediaType: "image/png",
            },
          },
        },
      },
    });
    const retained = retainProvenExecution(
      current,
      [filename, digest, current],
      live,
      [],
      resolveSchema,
    );
    expect(retained.execution.outputs.a).toBeUndefined();
    expect(retained.execution.previews.a).toBe(frame);
    expect(retained.execution.outputs.b).toEqual(digest.outputs.b);
    expect(retained.execution.nodes.a?.state).toBe("cached");
    expect(retained.execution.nodes.b?.state).toBe("cached");
    expect(retained.retainedRuntimeIds).toEqual(new Set(["a", "b"]));
  });

  it("retains proven prior results while the current partial run is still queued or running", () => {
    const live = artifact();
    const frame = {
      "": { channel: "preview", payload: new ArrayBuffer(1), timestamp: 10 },
    };
    const prior = execution("n", 10, artifact(), {
      nodes: { a: { state: "done" } },
      outputs: {
        a: {
          image: {
            typeId: "ASSET",
            meta: {
              digest: `blake3:${"a".repeat(64)}`,
              mediaType: "image/png",
            },
          },
        },
      },
      previews: { a: frame },
    });
    for (const status of [
      "queued",
      "running",
      "error",
      "interrupted",
    ] as const) {
      const current = execution(
        "n+1",
        20,
        artifact({
          scope: { kind: "partial", targets: [] },
          prompt: { b: artifact().prompt.b! },
        }),
        { status },
      );
      const retained = retainProvenExecution(
        current,
        [prior, current],
        live,
        [],
        resolveSchema,
      );
      expect(retained.execution.outputs.a).toEqual(prior.outputs.a);
      expect(retained.execution.previews.a).toBe(frame);
      expect(retained.execution.nodes.a?.state).toBe("cached");
      expect(retained.retainedRuntimeIds).toEqual(new Set(["a"]));
      expect(retained.execution.status).toBe(status);
    }
  });

  it("strips recyclable siblings from a retained digest output and never revives a preview after the node ran", () => {
    const live = artifact();
    const current = execution(
      "n+1",
      30,
      artifact({ scope: { kind: "partial", targets: [] }, prompt: {} }),
      {
        nodes: { b: { state: "done" } },
      },
    );
    const prior = execution("n", 10, artifact(), {
      nodes: { a: { state: "done" }, b: { state: "done" } },
      outputs: {
        a: {
          images: [{ filename: "recycled.png", type: "temp" }],
          image: {
            typeId: "ASSET",
            meta: {
              digest: `blake3:${"d".repeat(64)}`,
              mediaType: "image/png",
            },
          },
        },
        b: {
          image: {
            typeId: "ASSET",
            meta: {
              digest: `blake3:${"e".repeat(64)}`,
              mediaType: "image/png",
            },
          },
        },
      },
    });
    const retained = retainProvenExecution(
      current,
      [prior, current],
      live,
      [],
      resolveSchema,
    );
    expect(retained.execution.outputs.a).toEqual({
      image: prior.outputs.a!.image,
    });
    expect(retained.execution.outputs.a!.images).toBeUndefined();
    expect(retained.execution.outputs.b).toBeUndefined();
    expect(retained.execution.nodes.b).toBe(current.nodes.b);
  });

  it("never marks a current-run frame cached and selects all retained fields from one newest candidate", () => {
    const live = artifact();
    const currentFrame = {
      channel: "preview",
      payload: new ArrayBuffer(2),
      timestamp: 30,
    } as never;
    const priorFrame = {
      channel: "preview",
      payload: new ArrayBuffer(1),
      timestamp: 10,
    } as never;
    const current = execution(
      "n+1",
      30,
      artifact({ scope: { kind: "partial", targets: [] }, prompt: {} }),
      {
        previews: { a: currentFrame },
      },
    );
    const newer = execution("newer", 20, artifact(), {
      nodes: { b: { state: "done" } },
    });
    const older = execution("older", 10, artifact(), {
      nodes: { a: { state: "done" }, b: { state: "done" } },
      outputs: {
        b: {
          image: {
            typeId: "ASSET",
            meta: {
              digest: `blake3:${"f".repeat(64)}`,
              mediaType: "image/png",
            },
          },
        },
      },
      previews: { a: priorFrame },
    });
    const retained = retainProvenExecution(
      current,
      [older, newer, current],
      live,
      [],
      resolveSchema,
    );
    expect(retained.execution.previews.a).toBe(currentFrame);
    expect(retained.execution.nodes.a).toBeUndefined();
    expect(retained.execution.nodes.b?.state).toBe("cached");
    expect(retained.execution.outputs.b).toBeUndefined();
    expect(retained.retainedRuntimeIds.has("a")).toBe(false);
  });

  it("ignores a skipped candidate digest and continues to an older successful occurrence", () => {
    const live = artifact();
    const current = execution(
      "n+1",
      30,
      artifact({ scope: { kind: "partial", targets: [] }, prompt: {} }),
    );
    const skipped = execution("skipped", 20, artifact(), {
      nodes: { a: { state: "skipped" } },
      outputs: {
        a: {
          image: {
            typeId: "ASSET",
            meta: {
              digest: `blake3:${"1".repeat(64)}`,
              mediaType: "image/png",
            },
          },
        },
      },
    });
    const done = execution("done", 10, artifact(), {
      nodes: { a: { state: "done" } },
      outputs: {
        a: {
          image: {
            typeId: "ASSET",
            meta: {
              digest: `blake3:${"2".repeat(64)}`,
              mediaType: "image/png",
            },
          },
        },
      },
    });
    const retained = retainProvenExecution(
      current,
      [done, skipped, current],
      live,
      [],
      resolveSchema,
    );
    expect(retained.execution.outputs.a).toEqual(done.outputs.a);
    expect(retained.execution.nodes.a?.state).toBe("cached");
  });

  it("retains proven prior results into a whole run until each node re-reports", () => {
    const live = artifact();
    const frame = {
      "": { channel: "preview", payload: new ArrayBuffer(1), timestamp: 10 },
    };
    const prior = execution("n", 10, artifact(), {
      nodes: { a: { state: "done" }, b: { state: "done" } },
      outputs: {
        a: {
          image: {
            typeId: "ASSET",
            meta: {
              digest: `blake3:${"a".repeat(64)}`,
              mediaType: "image/png",
            },
          },
        },
      },
      previews: { b: frame },
    });
    const current = execution("n+1", 20, artifact(), { status: "queued" });
    const retained = retainProvenExecution(
      current,
      [prior, current],
      live,
      [],
      resolveSchema,
    );
    expect(retained.execution.nodes.a?.state).toBe("cached");
    expect(retained.execution.outputs.a).toEqual(prior.outputs.a);
    expect(retained.execution.previews.b).toBe(frame);
    expect(retained.execution.nodes.b?.state).toBe("cached");
    expect(retained.retainedRuntimeIds).toEqual(new Set(["a", "b"]));
  });

  it("yields whole-run retention to current-run data as nodes re-report", () => {
    const live = artifact();
    const prior = execution("n", 10, artifact(), {
      nodes: { a: { state: "done" }, b: { state: "done" } },
      outputs: {
        a: {
          image: {
            typeId: "ASSET",
            meta: {
              digest: `blake3:${"a".repeat(64)}`,
              mediaType: "image/png",
            },
          },
        },
        b: {
          image: {
            typeId: "ASSET",
            meta: {
              digest: `blake3:${"b".repeat(64)}`,
              mediaType: "image/png",
            },
          },
        },
      },
    });
    const current = execution("n+1", 20, artifact(), {
      status: "running",
      nodes: { a: { state: "running" } },
    });
    const retained = retainProvenExecution(
      current,
      [prior, current],
      live,
      [],
      resolveSchema,
    );
    expect(retained.execution.nodes.a).toBe(current.nodes.a);
    expect(retained.execution.outputs.a).toBeUndefined();
    expect(retained.execution.nodes.b?.state).toBe("cached");
    expect(retained.execution.outputs.b).toEqual(prior.outputs.b);
    expect(retained.retainedRuntimeIds).toEqual(new Set(["b"]));
  });

  it("rejects whole-run retention for controller-sensitive nodes", () => {
    const controlledArtifact = artifact({
      snapshot: {
        lineage: "lineage-a",
        root: "root",
        graphs: {
          root: {
            nodes: {
              a: {
                id: "a",
                type: "Controlled",
                controllers: { seed: "randomize" },
              },
              b: { id: "b", type: "Sink" },
            },
            links: {},
            nets: {},
          },
        },
      } as never,
      prompt: {
        a: { class_type: "Controlled", inputs: { seed: 1 } },
        b: { class_type: "Sink", inputs: { value: ["a", 0] } },
      },
    });
    const resolver = (type: string): NodeSchema | undefined =>
      type === "Controlled"
        ? ({
            type,
            body: [
              {
                kind: "input",
                id: "seed",
                widget: {
                  widgetType: "INT",
                  controller: "after_generate",
                  controllerInitial: "randomize",
                },
              },
            ],
          } as unknown as NodeSchema)
        : type === "Sink"
          ? ({ type, body: [] } as unknown as NodeSchema)
          : undefined;
    const current = execution("n+1", 20, controlledArtifact, {
      status: "queued",
    });
    const prior = execution("n", 10, controlledArtifact, {
      nodes: { a: { state: "done" }, b: { state: "done" } },
    });
    const retained = retainProvenExecution(
      current,
      [prior, current],
      controlledArtifact,
      [],
      resolver,
    );
    expect(retained.execution).toBe(current);
    expect(retained.retainedRuntimeIds.size).toBe(0);
  });

  it.each([
    ["missing schema", undefined, "a"],
    ["malformed occurrence provenance", resolveSchema, "bad..key"],
    ["unresolvable instance path", resolveSchema, "missing.a"],
  ])(
    "fails closed when controller sensitivity has %s",
    (_name, resolver, occurrence) => {
      const live = artifact({
        provenance: {
          toSource: { a: occurrence },
          fromSource: { [occurrence]: ["a"] },
        },
      });
      const current = execution(
        "n+1",
        20,
        artifact({ scope: { kind: "partial", targets: [] }, prompt: {} }),
      );
      const prior = execution("n", 10, artifact(), {
        nodes: { a: { state: "done" } },
      });
      const retained = retainProvenExecution(
        current,
        [prior, current],
        live,
        [],
        resolver,
      );
      expect(retained.execution).toBe(current);
      expect(retained.retainedRuntimeIds.size).toBe(0);
    },
  );

  it("propagates non-fixed controller sensitivity to downstream recipes", () => {
    const controlledArtifact = artifact({
      snapshot: {
        lineage: "lineage-a",
        root: "root",
        graphs: {
          root: {
            nodes: {
              a: {
                id: "a",
                type: "Controlled",
                controllers: { seed: "randomize" },
              },
              b: { id: "b", type: "Sink" },
            },
            links: {},
            nets: {},
          },
        },
      } as never,
      prompt: {
        a: { class_type: "Controlled", inputs: { seed: 1 } },
        b: { class_type: "Sink", inputs: { value: ["a", 0] } },
      },
    });
    const resolver = (type: string): NodeSchema | undefined =>
      type === "Controlled"
        ? ({
            type,
            body: [
              {
                kind: "input",
                id: "seed",
                widget: {
                  widgetType: "INT",
                  controller: "after_generate",
                  controllerInitial: "randomize",
                },
              },
            ],
          } as unknown as NodeSchema)
        : type === "Sink"
          ? ({ type, body: [] } as unknown as NodeSchema)
          : undefined;
    const current = execution(
      "n+1",
      20,
      artifact({ scope: { kind: "partial", targets: [] }, prompt: {} }),
    );
    const prior = execution("n", 10, controlledArtifact, {
      nodes: { b: { state: "done" } },
    });
    const retained = retainProvenExecution(
      current,
      [prior, current],
      controlledArtifact,
      [],
      resolver,
    );
    expect(retained.execution).toBe(current);
    expect(retained.retainedRuntimeIds.size).toBe(0);
  });
});

describe("deriveSceneOverlays", () => {
  it("shows regions metadata only for a current, known occurrence and an available output", () => {
    const meta = {
      region_count: 3,
      region_frames: 2,
      region_fields: ["custom", "score"],
    };
    const nodes = {
      n1: { state: "done", outputs: { regions: { typeId: "REGION", meta } } },
    };
    const options = {
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({ nodes }),
    };
    expect(
      deriveSceneOverlays({ ...options, frozen: true }).regionMetadataFor(
        "n1",
        "regions",
      ),
    ).toEqual(meta);
    expect(
      deriveSceneOverlays(options).regionMetadataFor("n1", "regions"),
    ).toBeUndefined();
    expect(
      deriveSceneOverlays({
        ...options,
        exactProducer: () => true,
      }).regionMetadataFor("n1", "regions"),
    ).toEqual(meta);
    expect(
      deriveSceneOverlays({
        ...options,
        frozen: true,
        instancePath: undefined,
      }).regionMetadataFor("n1", "regions"),
    ).toBeUndefined();
    expect(
      deriveSceneOverlays({ ...options, frozen: true }).regionMetadataFor(
        "n1",
        "missing",
      ),
    ).toBeUndefined();
    const iterations = (second: typeof nodes.n1) =>
      deriveSceneOverlays({
        ...options,
        frozen: true,
        instancePath: ["loop"],
        exec: exec({
          nodes: { "loop[0]/n1": nodes.n1, "loop[1]/n1": second },
          artifact: {
            provenance: { toSource: { "loop/n1": "loop.n1" }, fromSource: {} },
          },
        }),
      }).regionMetadataFor("n1", "regions");
    expect(iterations(nodes.n1)).toEqual(meta);
    expect(
      iterations({
        state: "done",
        outputs: {
          regions: { typeId: "REGION", meta: { ...meta, region_count: 4 } },
        },
      }),
    ).toBeUndefined();
    expect(
      iterations({ state: "done", outputs: {} } as typeof nodes.n1),
    ).toBeUndefined();
  });

  it("abstains from occurrence-keyed overlays when the instance path is unknown", () => {
    const m = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({ nodes: { n1: { state: "error" } } }),
      instancePath: undefined,
    });
    expect(m.states).toEqual({}); // never guess which occurrence is meant
    expect(m.ownRuntimeIds).toBeUndefined();
  });

  it("projects run states onto the root view and badges errored nodes", () => {
    const m = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }, { id: "n2" }]),
      exec: exec({
        nodes: { n1: { state: "error" } },
        errors: [runError("n1")],
      }),
    });
    expect(m.states["n1"]?.state).toBe("error");
    expect(m.states["n2"]).toBeUndefined();
    expect(m.badges["n1"]).toContainEqual(executionErrorBadge(1));
    expect(m.badges["n2"]).toBeUndefined();
    expect(m.ownRuntimeIds!("n1")).toEqual(["n1"]);
  });

  it("draws a finished run's done, cached and skipped outlines only in the frozen view, and its errors live", () => {
    const nodes = {
      n1: { state: "done" },
      n2: { state: "cached" },
      n3: { state: "skipped" },
      n4: { state: "error" },
    };
    const runScene = scene([
      { id: "n1" },
      { id: "n2" },
      { id: "n3" },
      { id: "n4" },
      { id: "n5" },
    ]);
    const shown = (status: string, frozen: boolean) =>
      Object.fromEntries(
        Object.entries(
          deriveSceneOverlays({
            ...base,
            scene: runScene,
            frozen,
            exec: exec({ status, nodes, errors: [runError("n4")] }),
          }).states,
        ).map(([id, progress]) => [id, progress.state]),
      );
    const all = { n1: "done", n2: "cached", n3: "skipped", n4: "error" };
    for (const status of ["completed", "error", "interrupted", "cancelled"]) {
      expect(shown(status, false)).toEqual({ n4: "error" });
      expect(shown(status, true)).toEqual(all);
    }
    // While the run is still going, the live editor shows its progress.
    expect(shown("running", false)).toEqual(all);
  });

  it("applies decorations in id order and rolls back a failing contribution", () => {
    const target = scene([{ id: "proof" }, { id: "other" }]);
    const results: Array<readonly [string, unknown?]> = [];
    let getterCalls = 0;
    const decorated = applyNodeDecorations({
      scene: target,
      documentId: "lineage",
      graphId: "root",
      badges: { proof: [executionErrorBadge(1)] },
      contributions: [
        {
          id: "z.valid",
          decorate: (node) =>
            node.id === "proof"
              ? {
                  badges: [
                    {
                      id: "pack.proof",
                      glyph: "Pack",
                      variant: "label",
                      interactive: false,
                      color: "#7b3fb2",
                      icon: "info",
                    },
                  ],
                  color: "#123456",
                  titleSuffix: "decorated",
                  status: "ready",
                }
              : undefined,
        },
        {
          id: "a.invalid",
          decorate: (node) =>
            node.id === "other"
              ? {
                  badges: [
                    { id: "pack.invalid", glyph: "Bad", color: "purple" },
                  ],
                }
              : {
                  badges: [
                    { id: "pack.partial", glyph: "Partial", color: "#112233" },
                  ],
                },
        },
        {
          id: "c.unknown-icon",
          decorate: () => ({
            badges: [
              {
                id: "pack.icon",
                glyph: "Icon",
                color: "#112233",
                icon: "not-a-canvas-icon",
              },
            ],
          }),
        },
        {
          id: "b.accessor",
          decorate: () => ({
            get badges() {
              getterCalls += 1;
              return [];
            },
          }),
        },
      ],
      onResult: (id, error) => results.push([id, error]),
    });

    expect(decorated.badges.proof).toEqual([
      executionErrorBadge(1),
      {
        id: "pack.proof",
        glyph: "Pack",
        interactive: false,
        color: "#7b3fb2",
        icon: "info",
      },
    ]);
    expect(decorated.badges.other).toBeUndefined();
    expect(decorated.presentation.proof).toEqual({
      color: "#123456",
      titleSuffix: "decorated",
      status: "ready",
    });
    expect(getterCalls).toBe(0);
    expect(results.map(([id, error]) => [id, error === undefined])).toEqual([
      ["a.invalid", false],
      ["b.accessor", false],
      ["c.unknown-icon", false],
      ["z.valid", true],
    ]);
  });

  it("derives unstored falsy widget-tap companions from the effective schema defaults", () => {
    const def = {
      id: "g0",
      name: "root",
      nodes: {
        source: { id: "source", type: "Source", values: {} },
        sink: { id: "sink", type: "Sink", values: {} },
      },
      links: {
        number: {
          id: "number",
          from: { node: "source", tap: "number#raw" },
          to: { node: "sink", port: "number" },
        },
        text: {
          id: "text",
          from: { node: "source", tap: "text" },
          to: { node: "sink", port: "text" },
        },
      },
      nets: {},
      reroutes: {},
      nextOrdinal: 10,
    } as unknown as GraphDef;
    const source = {
      type: "Source",
      displayName: "Source",
      category: "test",
      source: "v3",
      isOutputNode: false,
      body: [
        {
          kind: "input",
          id: "number#raw",
          type: { kind: "concrete", name: "INT" },
          optional: false,
          widget: { widgetType: "INT", options: {}, default: 0 },
        },
        {
          kind: "input",
          id: "text",
          type: { kind: "concrete", name: "STRING" },
          optional: false,
          widget: { widgetType: "STRING", options: {}, default: "" },
        },
      ],
    } as unknown as NodeSchema;
    const m = deriveSceneOverlays({
      ...base,
      def,
      resolveSchema: (type) => (type === "Source" ? source : undefined),
    });
    expect(m.companions).toEqual({
      sink: { number: { value: 0 }, text: { value: "" } },
    });
  });

  it("shows and sends the first fed field value or default for an empty primitive without changing stored values", () => {
    const variable = { kind: "variable", templateId: "value" };
    const curve = {
      interpolation: "monotone_cubic",
      points: [
        [0, 0],
        [1, 1],
      ],
    };
    const twoPoints = {
      interpolation: "monotone_cubic",
      points: [
        { position: 0, value: 0 },
        { position: 1, value: 1 },
      ],
    };
    const input = (
      id: string,
      types: string[],
      extra: Record<string, unknown>,
    ) => ({
      kind: "input",
      id,
      type: { kind: "concrete", types },
      required: true,
      ...extra,
    });
    const output = (
      id: string,
      types: string[],
      extra: Record<string, unknown> = {},
    ) => ({ kind: "output", id, type: { kind: "concrete", types }, ...extra });
    const wire = (nodeType: string, body: unknown[]) => [
      nodeType,
      {
        schemaVersion: 2,
        nodeType,
        version: 1,
        displayName: nodeType,
        category: "test",
        body,
      },
    ];
    const { schemas } = parseDinksterNodes({
      schemaVersion: 2,
      dinkster: { schemaWire: 2 },
      nodes: Object.fromEntries([
        wire("test.primitive", [
          { kind: "input", id: "value", type: variable, required: true },
          {
            kind: "output",
            id: "value",
            type: variable,
            knownValue: { input: "value" },
          },
        ]),
        wire("test.int", [
          input("value", ["INT"], {
            widget: { type: "NUMBER", min: -1000, max: 1000 },
          }),
          output("INT", ["INT"], { knownValue: { input: "value" } }),
        ]),
        wire("test.count", [
          input("count", ["INT"], {
            default: 50,
            widget: { type: "NUMBER", min: 1, max: 100 },
          }),
          output("count", ["INT"]),
        ]),
        wire("test.small", [
          input("count", ["INT"], {
            default: 3,
            widget: { type: "NUMBER", min: 1, max: 100 },
          }),
          output("count", ["INT"]),
        ]),
        wire("test.curve", [
          input("curve", ["CURVE"], {
            default: curve,
            widget: { type: "CURVE" },
          }),
          output("curve", ["CURVE"]),
        ]),
      ]),
    } as never);
    const node = (id: string, type: string) => [id, { id, type, values: {} }];
    const link = (
      id: string,
      from: string,
      port: string,
      to: string,
      input: string,
    ) => [
      id,
      { id, from: { node: from, port }, to: { node: to, port: input } },
    ];
    // `number` feeds a and then b, whose defaults are 50 and 3: the first, a, decides.
    const def = {
      id: "g0",
      name: "root",
      nets: {},
      reroutes: {},
      nextOrdinal: 20,
      nodes: Object.fromEntries([
        node("number", "test.primitive"),
        node("int", "test.int"),
        node("shape", "test.primitive"),
        node("a", "test.count"),
        node("b", "test.small"),
        node("c", "test.count"),
        node("editor", "test.curve"),
      ]),
      links: Object.fromEntries([
        link("l1", "number", "value", "a", "count"),
        link("l2", "number", "value", "b", "count"),
        link("l3", "int", "INT", "c", "count"),
        link("l4", "shape", "value", "editor", "curve"),
      ]),
    } as unknown as GraphDef;
    const doc = {
      format: "dinkster-workflow",
      formatVersion: 1,
      lineage: "empty-primitives",
      root: "g0",
      graphs: { g0: def },
      view: { graphs: {} },
    } as unknown as WorkflowDocument;
    const resolveSchema = (type: string) => schemas.get(type);

    const compiled = compile({
      document: doc,
      revision: 1,
      resolve: resolveSchema,
      scope: { kind: "full" },
      connection: asConnectionId("c0"),
      schemaHash: "h",
      graphFeatures: ["regions", "typedLiteral"],
    });
    expect(
      compiled.ok,
      JSON.stringify(!compiled.ok && compiled.diagnostics),
    ).toBe(true);
    if (!compiled.ok) return;
    const sent = compiled.artifact.dinksterGraph!.nodes as Record<
      string,
      { inputs: Record<string, unknown> }
    >;
    expect(sent["number"]!.inputs).toEqual({
      value: { $typed: { type: "INT", value: 50 } },
    });
    expect(sent["c"]!.inputs).toEqual({ count: 50 });
    expect(sent["shape"]!.inputs).toEqual({
      value: { $typed: { type: "CURVE", value: twoPoints } },
    });

    expect(
      deriveSceneOverlays({ ...base, doc, def, resolveSchema }).companions,
    ).toEqual({
      a: { count: { value: 50 } },
      b: { count: { value: 50 } },
      c: { count: { value: 50 } },
      editor: { curve: { value: twoPoints } },
    });

    const storedDef: GraphDef = {
      ...def,
      nodes: {
        ...def.nodes,
        a: { ...def.nodes["a"]!, values: { count: 12 } },
        b: { ...def.nodes["b"]!, values: { count: 27 } },
        c: { ...def.nodes["c"]!, values: { count: 0 } },
      },
    };
    const storedDoc = { ...doc, graphs: { g0: storedDef } };
    const resolved = documentNodeResolver(
      storedDoc,
      resolveSchema,
      documentPrimitiveResolver(storedDoc, resolveSchema),
    );
    expect(
      inputsOf(resolved("g0", storedDef.nodes["number"]!)!).find(
        (field) => field.id === "value",
      )?.widget?.default,
    ).toBe(12);
    expect(
      inputsOf(resolved("g0", storedDef.nodes["int"]!)!).find(
        (field) => field.id === "value",
      )?.widget?.default,
    ).toBe(1);
    expect(
      deriveSceneOverlays({
        ...base,
        doc: storedDoc,
        def: storedDef,
        resolveSchema,
      }).companions,
    ).toMatchObject({
      a: { count: { value: 12 } },
      b: { count: { value: 12 } },
      c: { count: { value: 1 } },
    });
    const storedRun = compile({
      document: storedDoc,
      revision: 2,
      resolve: resolveSchema,
      scope: { kind: "full" },
      connection: asConnectionId("c0"),
      schemaHash: "h",
      graphFeatures: ["regions", "typedLiteral"],
    });
    expect(storedRun.ok).toBe(true);
    if (!storedRun.ok) return;
    const storedSent = storedRun.artifact.dinksterGraph!.nodes as Record<
      string,
      { inputs: Record<string, unknown> }
    >;
    expect(storedSent["number"]!.inputs).toEqual({
      value: { $typed: { type: "INT", value: 12 } },
    });
    expect(storedSent["c"]!.inputs).toEqual({ count: 1 });
    expect(storedDef.nodes["a"]!.values).toEqual({ count: 12 });
    expect(storedDef.nodes["b"]!.values).toEqual({ count: 27 });
    expect(storedDef.nodes["c"]!.values).toEqual({ count: 0 });
  });

  it("shows on a field a tap feeds the automatic value the tapped field has in use, as a run sends it", () => {
    const number = (id: string, extra: Record<string, unknown>) => ({
      kind: "input",
      id,
      type: { kind: "concrete", types: ["FLOAT"] },
      required: true,
      widget: { type: "NUMBER", min: 0, max: 1000 },
      ...extra,
    });
    const wire = (nodeType: string, body: unknown[]) => [
      nodeType,
      {
        schemaVersion: 2,
        nodeType,
        version: 1,
        displayName: nodeType,
        category: "test",
        body,
      },
    ];
    const { schemas } = parseDinksterNodes({
      schemaVersion: 2,
      dinkster: { schemaWire: 2 },
      nodes: Object.fromEntries([
        // fps declares 24 and works out to rate / 4 = 12 while nothing is stored.
        wire("test.retime", [
          number("rate", { default: 48 }),
          number("fps", { default: 24, automatic: { formula: "rate / 4" } }),
          {
            kind: "output",
            id: "out",
            type: { kind: "concrete", types: ["FLOAT"] },
          },
        ]),
        wire("test.sink", [
          number("rate", { default: 1 }),
          {
            kind: "output",
            id: "out",
            type: { kind: "concrete", types: ["FLOAT"] },
          },
        ]),
      ]),
    } as never);
    const def = {
      id: "g0",
      name: "root",
      nets: {},
      reroutes: {},
      nextOrdinal: 5,
      nodes: {
        src: { id: "src", type: "test.retime", values: {} },
        sink: { id: "sink", type: "test.sink", values: {} },
      },
      links: {
        l1: {
          id: "l1",
          from: { node: "src", tap: "fps" },
          to: { node: "sink", port: "rate" },
        },
      },
    } as unknown as GraphDef;
    const doc = {
      format: "dinkster-workflow",
      formatVersion: 1,
      lineage: "automatic-tap",
      root: "g0",
      graphs: { g0: def },
      view: { graphs: {} },
    } as unknown as WorkflowDocument;
    const resolveSchema = (type: string) => schemas.get(type);

    const compiled = compile({
      document: doc,
      revision: 1,
      resolve: resolveSchema,
      scope: { kind: "full" },
      connection: asConnectionId("c0"),
      schemaHash: "h",
    });
    expect(
      compiled.ok,
      JSON.stringify(!compiled.ok && compiled.diagnostics),
    ).toBe(true);
    if (!compiled.ok) return;
    const sent = compiled.artifact.prompt["sink"]!.inputs["rate"];
    expect(sent).toBe(12);

    const built = buildScene({
      document: doc,
      graphId: "g0",
      resolve: resolveSchema,
      tokens: defaultTokens,
      measure: (text) => text.length * 6,
      widgetMeasure: () => ({ viewId: "core.number", rows: 1 }),
    });
    expect(
      deriveSceneOverlays({ ...base, scene: built, doc, def, resolveSchema })
        .companions,
    ).toEqual({ sink: { rate: { value: sent } } });
  });

  it("adds counted document problem tabs without replacing the runtime error badge", () => {
    const cause = (kind: "error" | "warning", code: string) => ({
      kind,
      diagnostic: {
        severity: kind,
        origin: "compile" as const,
        code,
        message: code,
      },
    });
    const m = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({
        nodes: { n1: { state: "error" } },
        errors: [runError("n1")],
      }),
      nodeProblems: {
        n1: [cause("error", "a"), cause("error", "b"), cause("warning", "c")],
      },
    });
    expect(m.badges["n1"]).toEqual([
      executionErrorBadge(1),
      problemBadge(PROBLEM_ERROR_BADGE, 2),
      PROBLEM_WARNING_BADGE,
    ]);
    expect(m.badges["n1"]?.map((badge) => badge.glyph)).toEqual([
      "Error",
      "Error 2",
      "Warning",
    ]);
  });

  it("labels the error tab Unavailable with no count while the node cannot run here", () => {
    const m = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      nodeProblems: {
        n1: [
          {
            kind: "error",
            diagnostic: {
              severity: "error",
              origin: "compile",
              code: "dinksterGraph.nodeUnavailable",
              message: "not here",
            },
          },
          {
            kind: "error",
            diagnostic: {
              severity: "error",
              origin: "compile",
              code: "other",
              message: "other",
            },
          },
        ],
      },
    });
    expect(m.badges["n1"]).toEqual([UNAVAILABLE_BADGE]);
  });

  it("does not duplicate a pure runtime diagnostic as a document-error badge", () => {
    const m = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({
        nodes: { n1: { state: "error" } },
        errors: [runError("n1")],
      }),
      nodeProblems: {
        n1: [
          {
            kind: "error",
            diagnostic: {
              severity: "error",
              origin: "runtime",
              code: "runtime.X",
              message: "failed",
            },
          },
        ],
      },
    });

    expect(m.badges["n1"]).toEqual([executionErrorBadge(1)]);
  });

  it("draws a run problem without color once its node has changed since the run", () => {
    const runtimeRow = {
      kind: "error" as const,
      row: "seed",
      diagnostic: {
        severity: "error" as const,
        origin: "runtime" as const,
        code: "runtime.X",
        message: "failed",
      },
    };
    const compileRow = {
      kind: "warning" as const,
      row: "steps",
      diagnostic: {
        severity: "warning" as const,
        origin: "compile" as const,
        code: "c",
        message: "c",
      },
    };
    const asked: [string, readonly string[]][] = [];
    const derive = (changed: boolean, frozen = false) =>
      deriveSceneOverlays({
        ...base,
        frozen,
        scene: scene([{ id: "n1" }, { id: "n2" }]),
        exec: exec({
          nodes: { n1: { state: "error" }, n2: { state: "error" } },
          errors: [runError("n1"), runError("n2")],
        }),
        nodeProblems: { n1: [runtimeRow, compileRow], n2: [runtimeRow] },
        rowProblems: {
          n1: { seed: "error", steps: "warning" },
          n2: { seed: "error" },
        },
        runChanged: (id, runtimeIds) => {
          asked.push([id, runtimeIds]);
          return changed && id === "n1";
        },
      });

    const changed = derive(true);
    expect(asked).toContainEqual(["n1", ["n1"]]);
    expect(changed.states["n1"]).toBeUndefined();
    expect(changed.badges["n1"]).toEqual([
      LAST_RUN_BADGE,
      PROBLEM_WARNING_BADGE,
    ]);
    expect(changed.rowProblems["n1"]).toEqual({ steps: "warning" });
    expect([...changed.lastRunNodes]).toEqual(["n1"]);
    // The run's details stay readable from the gray tab.
    expect(changed.runErrorsByNode.get("n1")).toHaveLength(1);
    // An unchanged node keeps its color.
    expect(changed.states["n2"]?.state).toBe("error");
    expect(changed.badges["n2"]).toEqual([executionErrorBadge(1)]);
    expect(changed.rowProblems["n2"]).toEqual({ seed: "error" });

    const same = derive(false);
    expect(same.states["n1"]?.state).toBe("error");
    expect(same.badges["n1"]).toEqual([
      executionErrorBadge(1),
      PROBLEM_WARNING_BADGE,
    ]);
    expect(same.rowProblems["n1"]).toEqual({ seed: "error", steps: "warning" });

    // A frozen tab shows the run as it ran.
    expect(derive(true, true).badges["n1"]).toEqual([
      executionErrorBadge(1),
      PROBLEM_WARNING_BADGE,
    ]);
  });

  it("judges a subgraph node by the failed nodes inside it", () => {
    const failedA = occurrenceKey({
      instancePath: [asNodeId("sub1")],
      node: asNodeId("a"),
    });
    const failedB = occurrenceKey({
      instancePath: [asNodeId("sub1")],
      node: asNodeId("b"),
    });
    const fine = occurrenceKey({
      instancePath: [asNodeId("sub1")],
      node: asNodeId("c"),
    });
    const asked: (readonly string[])[] = [];
    const derive = (changed: (ids: readonly string[]) => boolean) =>
      deriveSceneOverlays({
        ...base,
        scene: scene([{ id: "sub1", isSubgraph: true, type: "#def" }]),
        exec: exec({
          nodes: { [failedA]: { state: "error" }, [fine]: { state: "done" } },
          errors: [
            runError("a", ["sub1"], { data: { runtimeId: failedA } }),
            runError("b", ["sub1"], { data: { runtimeId: failedB } }),
          ],
        }),
        runChanged: (_id, runtimeIds) => {
          asked.push(runtimeIds);
          return changed(runtimeIds);
        },
      });
    // An edit to the node that did not fail is not asked about.
    expect(derive(() => false).badges["sub1"]).toContainEqual(
      executionErrorBadge(2),
    );
    expect([...asked[0]!].sort()).toEqual([failedA, failedB].sort());
    expect(derive(() => true).badges["sub1"]).toContainEqual(LAST_RUN_BADGE);
  });

  it("derives bottom warning and info badges from node-attributed log records", () => {
    const m = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }, { id: "n2" }, { id: "n3" }]),
      exec: exec({
        logs: [
          {
            level: "warning",
            message: "low vram",
            timestamp: 1,
            runtimeNodeId: "n1",
            seq: 1,
          },
          {
            level: "warning",
            message: "seed reused",
            timestamp: 2,
            runtimeNodeId: "n1",
            seq: 2,
          },
          {
            level: "info",
            message: "loaded",
            timestamp: 3,
            runtimeNodeId: "n1",
            seq: 3,
          },
          {
            level: "info",
            message: "decoded",
            timestamp: 4,
            runtimeNodeId: "n2",
            seq: 4,
          },
          {
            level: "info",
            message: "run-scoped, no node",
            timestamp: 5,
            seq: 5,
          },
        ],
      }),
    });
    expect(m.badges["n1"]).toEqual([logWarningBadge(2), LOG_INFO_BADGE]);
    expect(m.badges["n2"]).toEqual([LOG_INFO_BADGE]);
    expect(m.badges["n3"]).toBeUndefined();
    expect(m.runLogsByNode.get("n1")?.map((entry) => entry.message)).toEqual([
      "low vram",
      "seed reused",
      "loaded",
    ]);
    expect(m.runLogsByNode.get("n2")?.map((entry) => entry.message)).toEqual([
      "decoded",
    ]);
    expect(m.runLogsByNode.has("n3")).toBe(false);
  });

  it("keeps log-only information in the run without hiding ordinary node notices", () => {
    const store = new ExecutionStore();
    const connection = asConnectionId("local");
    const normalizer = new DinksterNormalizer(connection);
    const receive = (
      wire: Parameters<typeof normalizer.normalize>[0],
    ): void => {
      for (const event of normalizer.normalize(wire)) store.apply(event);
    };
    receive({ type: "run_started", jobId: "log-only" });
    for (const [nodeId, level, logOnly, seq] of [
      ["n1", "info", true, 1],
      ["n2", "info", undefined, 2],
      ["n3", "warning", true, 3],
    ] as const) {
      receive({
        type: "node_event",
        jobId: "log-only",
        nodeId,
        event: "log",
        seq,
        data: {
          level,
          message: `Recorded ${nodeId}`,
          ...(logOnly === undefined ? {} : { logOnly }),
        },
      });
    }
    const execution = store.get({
      connection,
      prompt: asPromptId("log-only"),
    })!;
    const overlays = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }, { id: "n2" }, { id: "n3" }]),
      exec: execution,
    });
    expect(execution.logs.map((entry) => entry.message)).toEqual([
      "Recorded n1",
      "Recorded n2",
      "Recorded n3",
    ]);
    expect(overlays.badges["n1"]).toBeUndefined();
    expect(overlays.runLogsByNode.has("n1")).toBe(false);
    expect(overlays.badges["n2"]).toEqual([LOG_INFO_BADGE]);
    expect(overlays.badges["n3"]).toEqual([logWarningBadge(1)]);
  });

  it("counts a coded warning only on Problems while preserving uncoded and captured warning tabs", () => {
    const warning = {
      level: "warning" as const,
      code: "unpack_count_mismatch",
      message: "Expected 3 items; received 1",
      timestamp: 1,
      runtimeNodeId: "n1",
      seq: 1,
    };
    for (const other of [
      undefined,
      { ...warning, code: undefined, seq: 2 },
      { ...warning, origin: "stderr" as const, seq: 2 },
    ]) {
      const state = exec({
        warnings: [warning],
        logs: [warning, ...(other === undefined ? [] : [other])],
        artifact: {
          provenance: { toSource: { n1: "n1" }, fromSource: { n1: ["n1"] } },
        },
      });
      const diagnostics = executionProblemDiagnostics(state);
      const nodeProblems = deriveProblemProjection({
        diagnostics,
        graphId: "root",
        instancePath: [],
      }).nodes;
      const overlays = deriveSceneOverlays({
        ...base,
        scene: scene([{ id: "n1" }]),
        exec: state,
        nodeProblems,
      });
      expect(overlays.badges.n1).toEqual([
        ...(other === undefined ? [] : [logWarningBadge(1)]),
        PROBLEM_WARNING_BADGE,
      ]);
      expect(overlays.runLogsByNode.get("n1")).toEqual(state.logs);
    }
  });

  it("draws one tab for a problem the engine repeats on a node the app already stops", () => {
    const occurrence = { instancePath: [], node: asNodeId("n1") };
    const required = diag(
      "warning",
      "compile",
      "compile.input.missing",
      "missing source",
      {
        blocksExecution: true,
        anchor: {
          occurrence,
          port: { node: asNodeId("n1"), port: asPortId("source") },
        },
      },
    );
    const refused = diag(
      "error",
      "validation",
      "validation.missing-input",
      "Slot requires input 'source'",
      {
        anchor: {
          occurrence,
          port: { node: asNodeId("n1"), port: asPortId("source") },
        },
      },
    );
    const state = exec({
      nodes: { n1: { state: "error" } },
      errors: [refused],
    });
    const nodeProblems = deriveProblemProjection({
      diagnostics: [required, ...executionProblemDiagnostics(state)],
      graphId: "root",
      instancePath: [],
    }).nodes;
    const overlays = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: state,
      nodeProblems,
    });
    expect(overlays.badges.n1).toEqual([problemBadge(PROBLEM_ERROR_BADGE, 1)]);
  });

  it("projects blocked and expanded runtime facts onto their canvas nodes", () => {
    const previewScene = scene([
      { id: "consumer" },
      { id: "waiting" },
      { id: "parent" },
    ]);
    const m = deriveSceneOverlays({
      ...base,
      scene: {
        ...previewScene,
        nodes: previewScene.nodes.map((node) => ({
          ...node,
          previewCapable: true,
        })),
      },
      loader: {
        ...noLoader,
        sourceFor: () => ({
          key: "pending",
          load: async () => ({ status: "loading" }),
        }),
      },
      exec: exec({
        blockedNodes: {
          consumer: {
            origin: "source/value",
            message: "source produced no value",
          },
        },
        expandedNodes: {
          parent: { children: ["parent/left", "parent/right"], childCount: 2 },
        },
      }),
    });
    expect(m.blockedByNode.get("consumer")).toBe("source produced no value");
    expect(m.expandedByNode.get("parent")).toBe(2);
    expect(m.badges["consumer"]?.map((badge) => badge.glyph)).toEqual([
      "Blocked",
    ]);
    expect(m.badges["parent"]?.map((badge) => badge.glyph)).toEqual([
      "2 children",
    ]);
    expect(m.previews.consumer).toEqual({
      status: "unavailable",
      statusMessage: "blocked",
    });
    expect(m.previews.waiting).toEqual({ status: "loading" });
  });

  it("projects dynamic child facts through display identity before lifecycle arrives", () => {
    const childFacts = {
      blockedNodes: {
        "parent.0.0.child": {
          origin: "source/value",
          message: "source produced no value",
          displayRuntimeNodeId: "parent",
        },
      },
      expandedNodes: {
        "parent.0.0.child": {
          children: ["parent.0.0.child/left"],
          childCount: 1,
          displayRuntimeNodeId: "parent",
        },
      },
    };
    const direct = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "parent" }]),
      exec: exec(childFacts),
    });
    expect(direct.blockedByNode.get("parent")).toBe("source produced no value");
    expect(direct.expandedByNode.get("parent")).toBe(1);

    const nested = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "parent" }]),
      instancePath: ["outer"],
      exec: exec({
        blockedNodes: {
          "parent.0.0.child": {
            ...childFacts.blockedNodes["parent.0.0.child"],
            displayRuntimeNodeId: "runtime-parent",
          },
        },
        expandedNodes: {
          "parent.0.0.child": {
            ...childFacts.expandedNodes["parent.0.0.child"],
            displayRuntimeNodeId: "runtime-parent",
          },
        },
        artifact: {
          provenance: { toSource: { "runtime-parent": "outer.parent" } },
        },
      }),
    });
    expect(nested.blockedByNode.get("parent")).toBe("source produced no value");
    expect(nested.expandedByNode.get("parent")).toBe(1);
  });

  it("attributes media warning badges to exact nested occurrences without marking execution failed", () => {
    const execution = exec({
      valueDiagnostics: [
        {
          code: "alpha_dropped",
          nodeId: "left.image",
          outputId: "rgb",
          inputIds: ["rgba"],
        },
        {
          code: "alpha_dropped",
          nodeId: "left.image",
          outputId: "rgb",
          inputId: "rgba",
        },
        {
          code: "mask_polarity_mismatch",
          nodeId: "right.image",
          inputId: "mask",
          expected: "coverage",
          actual: "transparency",
        },
      ],
    });
    const result = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "image" }]),
      instancePath: ["left"],
      exec: execution,
    });
    expect(result.badges["image"]?.map((badge) => badge.glyph)).toEqual([
      "Alpha dropped: rgb",
    ]);
    expect(result.badges["image"]?.[0]).toMatchObject({
      placement: "below",
      interactive: false,
    });
    expect(result.states["image"]).toBeUndefined();
    expect(result.runErrorsByNode.size).toBe(0);
    const unknown = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "image" }]),
      instancePath: undefined,
      exec: execution,
    });
    expect(unknown.badges["image"]).toBeUndefined();
  });

  it("counts anchored error diagnostics in the bottom error badge", () => {
    const m = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({
        nodes: { n1: { state: "error" } },
        errors: [
          {
            severity: "error",
            origin: "runtime",
            code: "runtime.A",
            message: "first",
            anchor: { occurrence: { instancePath: [], node: "n1" } },
          },
          {
            severity: "error",
            origin: "runtime",
            code: "runtime.B",
            message: "second",
            anchor: { occurrence: { instancePath: [], node: "n1" } },
          },
        ],
      }),
    });
    expect(m.badges["n1"]).toEqual([executionErrorBadge(2)]);
    expect(executionErrorBadge(2).glyph).toBe("Error 2");
  });

  it("shows no error badge for an errored state without an anchored report entry", () => {
    const m = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({ nodes: { n1: { state: "error" } } }),
    });
    expect(m.states["n1"]?.state).toBe("error");
    expect(m.badges["n1"]).toBeUndefined();
    expect(m.runErrorsByNode.size).toBe(0);
  });

  it("badges an anchored report entry even without projected error state", () => {
    const m = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({ errors: [runError("n1")] }),
    });
    expect(m.states["n1"]).toBeUndefined();
    expect(m.badges["n1"]).toEqual([executionErrorBadge(1)]);
  });

  it("skips non-error severities and unanchored entries in the error badge", () => {
    const m = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({
        errors: [
          runError("n1"),
          runError("n1", [], { severity: "warning" }),
          {
            severity: "error",
            origin: "runtime",
            code: "runtime.J",
            message: "job-level, no anchor",
          },
        ],
      }),
    });
    expect(m.badges["n1"]).toEqual([executionErrorBadge(1)]);
  });

  it("anchors nested errors to the subgraph instance at the root and to the leaf inside it", () => {
    const errors = [
      runError("deep", ["sub1", "inner"]),
      runError("leaf", ["sub1"]),
      runError("other", ["sub2"]),
    ];
    const root = deriveSceneOverlays({
      ...base,
      scene: scene([
        { id: "sub1", isSubgraph: true, type: "#def" },
        { id: "sub2", isSubgraph: true, type: "#def" },
      ]),
      exec: exec({ errors }),
    });
    expect(root.badges["sub1"]).toContainEqual(executionErrorBadge(2));
    expect(root.badges["sub2"]).toContainEqual(executionErrorBadge(1));

    const insideSub1 = deriveSceneOverlays({
      ...base,
      scene: scene([
        { id: "inner", isSubgraph: true, type: "#def" },
        { id: "leaf" },
      ]),
      exec: exec({ errors }),
      instancePath: ["sub1"],
    });
    expect(insideSub1.badges["inner"]).toContainEqual(executionErrorBadge(1));
    expect(insideSub1.badges["leaf"]).toEqual([executionErrorBadge(1)]);
    // sub2's error belongs to a sibling branch and never leaks here.
    expect(insideSub1.runErrorsByNode.size).toBe(2);

    const store = new ExecutionStore();
    const execution = {
      connection: asConnectionId("local"),
      prompt: "failed-round" as never,
    };
    store.register(execution, {
      prompt: {},
      provenance: { toSource: { "sub1/leaf": "sub1.leaf" } },
    } as never);
    store.apply({
      kind: "error",
      execution,
      timestamp: 1,
      runtimeNodeId: "sub1[2]/leaf",
      detail: {
        exceptionType: "ValueError",
        exceptionMessage: "Picture could not be made",
        traceback: [],
      },
    });
    const opened = {
      ...scene([]),
      nodes: scene([
        { id: "sub1", isSubgraph: true },
        { id: "opened-leaf" },
      ]).nodes.map((node) =>
        node.id !== "opened-leaf"
          ? node
          : {
              ...node,
              source: {
                graphId: "body",
                nodeId: "leaf",
                instancePath: ["sub1"],
                frameId: "sub1",
                offsetX: 0,
                offsetY: 0,
              },
            },
      ),
    };
    const result = deriveSceneOverlays({
      ...base,
      scene: opened,
      exec: store.get(execution),
    });
    expect(result.badges["sub1"]).toContainEqual(executionErrorBadge(1));
    expect(result.badges["opened-leaf"]).toEqual([executionErrorBadge(1)]);
    expect(result.states["opened-leaf"]?.state).toBe("error");
    expect(result.runErrorsByNode.get("opened-leaf")?.[0]?.message).toBe(
      "Picture could not be made",
    );
  });

  it("a dismissed error badge disappears while log badges stay", () => {
    const m = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({
        nodes: { n1: { state: "error" } },
        errors: [runError("n1")],
        logs: [
          {
            level: "warning",
            message: "low vram",
            timestamp: 1,
            runtimeNodeId: "n1",
            seq: 1,
          },
        ],
      }),
      dismissedErrorNodes: new Set(["n1"]),
    });
    expect(m.badges["n1"]).toEqual([logWarningBadge(1)]);
  });

  it.each([false, true])(
    "shows migration badges only in review mode=%s",
    (reviewReplacements) => {
      const m = deriveSceneOverlays({
        ...base,
        reviewReplacements,
        replacementNodes: new Set(["swap"]),
        scene: scene([
          { id: "s", isSubgraph: true, type: "#def" },
          { id: "old", type: "core.old" },
          { id: "swap", type: "core.swap" },
        ]),
        resolveSchema: schemaTable({
          "core.old": { deprecation: { message: "gone" } },
          "core.swap": {},
        }),
      });
      expect(m.badges["s"]).toContain(SUBGRAPH_BADGE);
      if (reviewReplacements) {
        expect(m.badges["old"]).toContain(DEPRECATED_BADGE);
        expect(m.badges["swap"]).toContain(CONVERSION_REVIEW_BADGE);
      } else {
        expect(m.badges["old"]).toBeUndefined();
        expect(m.badges["swap"]).toBeUndefined();
      }
    },
  );

  it("counts stored subgraph uses only in root-reachable graphs, once per shared definition", () => {
    const doc = {
      root: "g0",
      graphs: {
        g0: {
          nodes: {
            first: { type: "#shared" },
            leaf: { type: "#leaf" },
            secondLeaf: { type: "#leaf" },
            single: { type: "#single" },
          },
        },
        leaf: {
          nodes: { second: { type: "#shared" }, third: { type: "#shared" } },
        },
        unused: {
          nodes: { fourth: { type: "#shared" }, fifth: { type: "#shared" } },
        },
        shared: { nodes: {} },
        single: { nodes: {} },
      },
    } as unknown as WorkflowDocument;
    const model = deriveSceneOverlays({
      ...base,
      doc,
      scene: scene([
        { id: "first", isSubgraph: true, type: "#shared" },
        { id: "single", isSubgraph: true, type: "#single" },
      ]),
    });
    expect(model.badges.first).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "core.subgraph",
          count: 3,
          icon: "subgraph",
          placement: "title",
        }),
      ]),
    );
    expect(model.badges.single).toEqual([SUBGRAPH_BADGE]);
  });

  it("wraps a decoded retained preview as cached without mutating the shared decode", () => {
    const decoded = { image: {} as CanvasImageSource, width: 32, height: 16 };
    const src: PreviewSource = {
      key: "asset:blake3:digest",
      runtimeId: "n1",
      load: () => Promise.reject(new Error("unused")),
    };
    const loader: PreviewLoader = {
      sourceFor: () => src,
      peekSource: () => undefined,
      resolve: () => decoded,
    };
    const m = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({ nodes: { n1: { state: "cached" } } }),
      retainedRuntimeIds: new Set(["n1"]),
      loader,
    });
    expect(m.previews.n1).toEqual({ ...decoded, state: "cached" });
    expect(m.previews.n1).not.toBe(decoded);
    expect(decoded).not.toHaveProperty("state");
  });

  it("does not label a current backend-cached preview as retained", () => {
    const decoded = { image: {} as CanvasImageSource, width: 32, height: 16 };
    const src: PreviewSource = {
      key: "asset:current",
      runtimeId: "n1",
      load: () => Promise.reject(new Error("unused")),
    };
    const loader: PreviewLoader = {
      sourceFor: () => src,
      peekSource: () => undefined,
      resolve: () => decoded,
    };
    const m = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({ nodes: { n1: { state: "cached" } } }),
      exactProducer: () => true,
      loader,
    });
    expect(m.previews.n1).toBe(decoded);
  });

  it("selects a current preview source before retained occurrences and decorates only the selected runtime id", () => {
    const current = { image: {} as CanvasImageSource, width: 20, height: 10 };
    const retained = { image: {} as CanvasImageSource, width: 30, height: 15 };
    const loader: PreviewLoader = {
      sourceFor: (_exec, ids) =>
        ids.includes("current")
          ? { key: "current", runtimeId: "current", load: async () => current }
          : ids.includes("old")
            ? { key: "old", runtimeId: "old", load: async () => retained }
            : undefined,
      peekSource: () => undefined,
      resolve: (source) =>
        source.runtimeId === "current" ? current : retained,
    };
    const m = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "group", isSubgraph: true }]),
      exec: exec({
        nodes: { current: { state: "cached" }, old: { state: "cached" } },
        artifact: {
          provenance: { toSource: { current: "group.a", old: "group.b" } },
        },
      }),
      retainedRuntimeIds: new Set(["old"]),
      exactProducer: () => true,
      loader,
    });
    expect(m.previews.group).toBe(current);
  });

  it("never labels a peek source retained without selected runtime provenance", () => {
    const decoded = { image: {} as CanvasImageSource, width: 20, height: 10 };
    const peek: PreviewSource = { key: "peek:k", load: async () => decoded };
    const loader: PreviewLoader = {
      sourceFor: () => undefined,
      peekSource: () => peek,
      resolve: () => decoded,
    };
    const m = deriveSceneOverlays({
      ...base,
      scene: scene([{ id: "n1" }]),
      exec: exec({
        nodes: {
          n1: { state: "cached", outputs: { out: { typeId: "std.image" } } },
        },
      }),
      retainedRuntimeIds: new Set(["n1"]),
      loader,
      values: { valuesClient: true } as never,
    });
    expect(m.previews.n1).toBe(decoded);
  });
});

describe("glsl image estimate overlay", () => {
  const GLSL_SOURCE = "void main() {}";
  const imageProducerSchema: NodeSchema = {
    type: "ImageSource",
    displayName: "Image Source",
    category: "test",
    source: "v3",
    isOutputNode: false,
    body: [
      { kind: "output", id: "out", type: { kind: "concrete", name: "IMAGE" } },
    ],
  } as unknown as NodeSchema;
  const adjustSchema: NodeSchema = {
    type: "test.adjust",
    displayName: "Adjust",
    category: "test",
    source: "v3",
    isOutputNode: false,
    mirror: {
      kind: "glsl",
      precision: "bounded",
      tolerance: { perChannel: 1 / 255 },
      source: GLSL_SOURCE,
    },
    body: [
      {
        kind: "input",
        id: "image",
        type: { kind: "concrete", name: "IMAGE" },
        optional: false,
      },
      {
        kind: "input",
        id: "factor",
        type: { kind: "concrete", name: "FLOAT" },
        optional: false,
        widget: { widgetType: "NUMBER", options: {}, default: 1.5 },
      },
      {
        kind: "output",
        id: "image",
        type: { kind: "concrete", name: "IMAGE" },
      },
    ],
  } as unknown as NodeSchema;
  const resolveMirrorSchemas = (type: string): NodeSchema | undefined =>
    type === "ImageSource"
      ? imageProducerSchema
      : type === "test.adjust"
        ? adjustSchema
        : undefined;

  const defNode = (id: string, type: string) => ({
    id: asNodeId(id),
    type,
    values: {},
  });
  const imageLink = (id: string, fromNode: string, toNode: string) => ({
    id: asLinkId(id),
    from: { node: asNodeId(fromNode), port: asPortId("image") },
    to: { node: asNodeId(toNode), port: asPortId("image") },
  });
  /** src (producer) -> a1 (mirrored adjust) -> a2 (mirrored adjust). */
  const chainDef = {
    id: asGraphDefId("g0"),
    name: "g",
    nodes: {
      src: defNode("src", "ImageSource"),
      a1: defNode("a1", "test.adjust"),
      a2: defNode("a2", "test.adjust"),
    },
    links: {
      l1: {
        id: asLinkId("l1"),
        from: { node: asNodeId("src"), port: asPortId("out") },
        to: { node: asNodeId("a1"), port: asPortId("image") },
      },
      l2: imageLink("l2", "a1", "a2"),
    },
    nets: {},
    reroutes: {},
    nextOrdinal: 100,
  } as unknown as GraphDef;

  const decodedUpstream = {
    image: {} as CanvasImageSource,
    width: 4,
    height: 3,
  };
  const srcSource: PreviewSource = {
    key: "preview:src",
    outputId: "out",
    load: () => Promise.reject(new Error("unused")),
  };
  const upstreamLoader: PreviewLoader = {
    ...noLoader,
    sourceFor: (_exec, runtimeIds) =>
      runtimeIds.includes("src") ? srcSource : undefined,
    resolve: (source) => (source === srcSource ? decodedUpstream : undefined),
  };
  const estimateBitmap = {} as ImageBitmap;
  const mirrorBase = () => ({
    ...base,
    scene: scene([
      { id: "src", type: "ImageSource" },
      { id: "a1", type: "test.adjust" },
      { id: "a2", type: "test.adjust" },
    ]),
    exec: exec({ nodes: { src: {} } }),
    def: chainDef,
    resolveSchema: resolveMirrorSchemas,
    mirrorPreviews: true,
    loader: upstreamLoader,
  });

  it("shows a recorded upstream image when the downstream node has not run", () => {
    const source: PreviewSource = {
      key: "peek:src",
      runtimeId: "src",
      outputId: "out",
      load: async () => decodedUpstream,
    };
    const model = deriveSceneOverlays({
      ...mirrorBase(),
      mirrorPreviews: false,
      exec: exec({
        nodes: {
          src: { state: "done", outputs: { out: { typeId: "IMAGE" } } },
        },
      }),
      exactProducer: (id) => id === "src",
      values: {} as never,
      loader: {
        ...noLoader,
        peekSource: (_values, _exec, candidates) =>
          candidates.some(
            (candidate) =>
              candidate.node === "src" && candidate.output === "out",
          )
            ? source
            : undefined,
        resolve: () => decodedUpstream,
      },
    });
    expect(model.previews.a1).toBe(decodedUpstream);
    expect(model.previewSources.a1).toBe(source);
  });

  it("propagates estimates in dependency order regardless of scene and document order", () => {
    const estimate = vi.fn(() => ({
      image: estimateBitmap,
      width: 4,
      height: 3,
    }));
    const unordered = mirrorBase();
    const m = deriveSceneOverlays({
      ...unordered,
      scene: scene([
        { id: "a2", type: "test.adjust" },
        { id: "a1", type: "test.adjust" },
        { id: "src", type: "ImageSource" },
      ]),
      def: {
        ...chainDef,
        nodes: {
          a2: chainDef.nodes.a2!,
          a1: chainDef.nodes.a1!,
          src: chainDef.nodes.src!,
        },
      },
      imageEstimator: { estimate, dispose: () => {} },
    });
    expect(m.previews["a1"]).toEqual({
      kind: "image",
      image: estimateBitmap,
      width: 4,
      height: 3,
      state: "estimate",
    });
    expect(m.previews["a2"]).toEqual(
      expect.objectContaining({ state: "estimate" }),
    );
    expect(m.previewSources["a1"]).toMatchObject({
      outputId: "image",
      mediaKind: "image",
    });
    expect(m.previewSources["a2"]).toMatchObject({
      outputId: "image",
      mediaKind: "image",
    });
    expect(estimate).toHaveBeenCalledTimes(2);
    expect(estimate).toHaveBeenNthCalledWith(1, {
      nodeId: "a1",
      nodeType: "test.adjust",
      binding: {
        source: GLSL_SOURCE,
        images: [
          {
            name: "u_image",
            inputId: "image",
            driver: { node: "src", output: "out" },
          },
        ],
        scalars: [{ name: "factor", glslType: "float", value: 1.5 }],
      },
      image: decodedUpstream.image,
      imageKey: srcSource.key,
      width: 4,
      height: 3,
    });
    expect(estimate).toHaveBeenNthCalledWith(2, {
      nodeId: "a2",
      nodeType: "test.adjust",
      binding: {
        source: GLSL_SOURCE,
        images: [
          {
            name: "u_image",
            inputId: "image",
            driver: { node: "a1", output: "image" },
          },
        ],
        scalars: [{ name: "factor", glslType: "float", value: 1.5 }],
      },
      image: estimateBitmap,
      imageKey: m.previewSources["a1"]!.key,
      width: 4,
      height: 3,
    });
    expect(m.previewSources["a1"]!.key).toMatch(/^mirror:sha256:[0-9a-f]{64}$/);
  });

  it("replaces edited output with an estimate only while its source recipe is proven unchanged", () => {
    const original = { image: {} as CanvasImageSource, width: 4, height: 3 };
    const sources: Record<string, PreviewSource> = {
      src: { ...srcSource, runtimeId: "src" },
      a1: {
        key: "preview:a1",
        runtimeId: "a1",
        outputId: "image",
        load: async () => original,
      },
    };
    const derive = (sourceUnchanged: boolean | undefined) =>
      deriveSceneOverlays({
        ...mirrorBase(),
        exec: exec({ nodes: { src: {}, a1: {} } }),
        exactProducer:
          sourceUnchanged === undefined
            ? undefined
            : (id) => id === "src" && sourceUnchanged,
        loader: {
          ...noLoader,
          sourceFor: (_exec, ids) => sources[ids[0]!],
          resolve: (source) =>
            source.runtimeId === "src" ? decodedUpstream : original,
        },
        imageEstimator: {
          estimate: () => ({ image: estimateBitmap, width: 4, height: 3 }),
          dispose: () => {},
        },
      });
    expect(derive(true).previews.a1).toMatchObject({
      image: estimateBitmap,
      state: "estimate",
    });
    expect(derive(false).previews.a1).toMatchObject({
      image: original.image,
      state: "cached",
    });
    const unknown = derive(undefined);
    expect(unknown.previews.src).toMatchObject({
      image: decodedUpstream.image,
      state: "cached",
    });
    expect(unknown.previews.a1).toMatchObject({
      image: original.image,
      state: "cached",
    });
  });

  it("does not propagate a mirror whose represented output is ambiguous", () => {
    const ambiguousSchema = {
      ...adjustSchema,
      type: "test.ambiguous-adjust",
      body: [
        ...adjustSchema.body,
        {
          kind: "output",
          id: "other",
          type: { kind: "concrete", name: "IMAGE" },
        },
      ],
    } as NodeSchema;
    const ambiguousDef = {
      ...chainDef,
      nodes: { ...chainDef.nodes, a1: defNode("a1", "test.ambiguous-adjust") },
    } as GraphDef;
    const estimate = vi.fn(() => ({
      image: estimateBitmap,
      width: 4,
      height: 3,
    }));
    const m = deriveSceneOverlays({
      ...mirrorBase(),
      scene: scene([
        { id: "src", type: "ImageSource" },
        { id: "a1", type: "test.ambiguous-adjust" },
        { id: "a2", type: "test.adjust" },
      ]),
      def: ambiguousDef,
      resolveSchema: (type) =>
        type === "test.ambiguous-adjust"
          ? ambiguousSchema
          : resolveMirrorSchemas(type),
      imageEstimator: { estimate, dispose: () => {} },
    });
    expect(m.previews["a1"]).toEqual(
      expect.objectContaining({ state: "estimate" }),
    );
    expect(m.previewSources["a1"]).toBeUndefined();
    expect(m.previews["a2"]).toBeUndefined();
    expect(estimate).toHaveBeenCalledTimes(1);
  });

  it("loses only the estimate when the estimator throws", () => {
    const estimate = vi.fn(() => {
      throw new Error("estimator failure");
    });
    const m = deriveSceneOverlays({
      ...mirrorBase(),
      imageEstimator: { estimate, dispose: () => {} },
    });
    expect(estimate).toHaveBeenCalledTimes(1);
    expect(m.previews["a1"]).toBeUndefined();
    // The rest of overlay derivation survived the throw.
    expect(m.previews["src"]).toBeDefined();
  });

  it("never estimates with the setting off or on frozen tabs", () => {
    const estimate = vi.fn(() => ({
      image: estimateBitmap,
      width: 4,
      height: 3,
    }));
    const estimator = { estimate, dispose: () => {} };
    const off = deriveSceneOverlays({
      ...mirrorBase(),
      mirrorPreviews: false,
      imageEstimator: estimator,
    });
    expect(off.previews["a1"]).toBeUndefined();
    const frozen = deriveSceneOverlays({
      ...mirrorBase(),
      frozen: true,
      imageEstimator: estimator,
    });
    expect(frozen.previews["a1"]).toBeUndefined();
    expect(estimate).not.toHaveBeenCalled();
  });

  it("yields to current-proof imagery on the mirrored node itself", () => {
    const a1Source: PreviewSource = {
      key: "preview:a1",
      outputId: "image",
      load: () => Promise.reject(new Error("unused")),
    };
    const decodedOwn = { image: {} as CanvasImageSource, width: 2, height: 2 };
    const estimate = vi.fn(() => ({
      image: estimateBitmap,
      width: 4,
      height: 3,
    }));
    const m = deriveSceneOverlays({
      ...mirrorBase(),
      exec: exec({ nodes: { src: {}, a1: {} } }),
      loader: {
        ...noLoader,
        sourceFor: (_exec, runtimeIds) =>
          runtimeIds.includes("src")
            ? srcSource
            : runtimeIds.includes("a1")
              ? a1Source
              : undefined,
        resolve: (source) =>
          source === srcSource
            ? decodedUpstream
            : source === a1Source
              ? decodedOwn
              : undefined,
      },
      imageEstimator: { estimate, dispose: () => {} },
    });
    expect(m.previews["a1"]).toBe(decodedOwn);
    // a1's REAL imagery is fair game for a2's estimate; a1 itself was
    // never estimated.
    expect(estimate).toHaveBeenCalledTimes(1);
    expect(estimate).toHaveBeenCalledWith(
      expect.objectContaining({ imageKey: "preview:a1", width: 2, height: 2 }),
    );
    expect(m.previews["a2"]).toEqual(
      expect.objectContaining({ state: "estimate" }),
    );
  });

  describe("output attribution", () => {
    const twoOutputSchema: NodeSchema = {
      ...imageProducerSchema,
      type: "TwoOutputSource",
      body: [
        {
          kind: "output",
          id: "out",
          type: { kind: "concrete", name: "IMAGE" },
        },
        {
          kind: "output",
          id: "other",
          type: { kind: "concrete", name: "IMAGE" },
        },
      ],
    } as unknown as NodeSchema;
    /** src (two image outputs; mirror wired to `out`) -> a1 (mirrored adjust). */
    const twoOutputDef = {
      ...chainDef,
      nodes: {
        src: defNode("src", "TwoOutputSource"),
        a1: defNode("a1", "test.adjust"),
      },
      links: {
        l1: {
          id: asLinkId("l1"),
          from: { node: asNodeId("src"), port: asPortId("out") },
          to: { node: asNodeId("a1"), port: asPortId("image") },
        },
      },
    } as unknown as GraphDef;
    const twoOutputBase = (source: PreviewSource) => ({
      ...base,
      scene: scene([
        { id: "src", type: "TwoOutputSource" },
        { id: "a1", type: "test.adjust" },
      ]),
      exec: exec({ nodes: { src: {} } }),
      def: twoOutputDef,
      resolveSchema: (type: string): NodeSchema | undefined =>
        type === "TwoOutputSource"
          ? twoOutputSchema
          : resolveMirrorSchemas(type),
      mirrorPreviews: true,
      loader: {
        ...noLoader,
        sourceFor: (_exec: ExecutionState, runtimeIds: readonly string[]) =>
          runtimeIds.includes("src") ? source : undefined,
        resolve: (candidate: PreviewSource) =>
          candidate === source ? decodedUpstream : undefined,
      },
    });

    it("never estimates from unattributed imagery of a multi-output producer", () => {
      const estimate = vi.fn(() => ({
        image: estimateBitmap,
        width: 4,
        height: 3,
      }));
      const m = deriveSceneOverlays({
        ...twoOutputBase({
          key: "preview:src",
          load: () => Promise.reject(new Error("unused")),
        }),
        imageEstimator: { estimate, dispose: () => {} },
      });
      expect(m.previews["a1"]).toBeUndefined();
      expect(estimate).not.toHaveBeenCalled();
    });

    it("never estimates from a one-output producer showing its selected input asset", () => {
      // A selected ASSET input is the producer's INPUT, not its produced
      // output; a crop/transform node with one output must not feed the
      // downstream mirror its raw input as if it had executed.
      const digest = `blake3:${"a".repeat(64)}`;
      const assetScene = scene([
        { id: "src", type: "ImageSource" },
        { id: "a1", type: "test.adjust" },
      ]);
      Object.assign(assetScene.nodes[0]! as object, {
        node: {
          type: "ImageSource",
          values: {
            image: {
              digest,
              name: "image.png",
              size: 10,
              mediaType: "image/png",
              virtualPath: "image.png",
            },
          },
        },
        layout: {
          rows: [
            {
              kind: "widget",
              valueKey: "image",
              spec: { widgetType: "ASSET" },
            },
          ],
        },
      });
      const assetSource: PreviewSource = {
        key: `asset:${digest}`,
        mediaKind: "image",
        load: () => Promise.reject(new Error("unused")),
      };
      const estimate = vi.fn(() => ({
        image: estimateBitmap,
        width: 4,
        height: 3,
      }));
      const m = deriveSceneOverlays({
        ...base,
        scene: assetScene,
        def: chainDef,
        resolveSchema: resolveMirrorSchemas,
        mirrorPreviews: true,
        loader: {
          ...noLoader,
          inputAssetSource: () => assetSource,
          resolve: (candidate: PreviewSource) =>
            candidate === assetSource ? decodedUpstream : undefined,
        },
        imageEstimator: { estimate, dispose: () => {} },
      });
      // The asset preview itself renders; the downstream estimate must not.
      expect(m.previews["src"]).toEqual(
        expect.objectContaining({ width: 4, height: 3 }),
      );
      expect(m.previews["a1"]).toBeUndefined();
      expect(estimate).not.toHaveBeenCalled();
    });

    it("feeds an exact-output-attributed representation into a downstream mirror", () => {
      const digest = `blake3:${"a".repeat(64)}`;
      const representedSchema = {
        ...imageProducerSchema,
        type: "RepresentedSource",
        body: [
          {
            kind: "input",
            id: "image",
            type: {
              kind: "asset",
              element: { kind: "concrete", name: "IMAGE" },
            },
            optional: false,
            widget: { widgetType: "ASSET", options: {}, default: null },
          },
          {
            kind: "output",
            id: "out",
            type: { kind: "concrete", name: "IMAGE" },
            represents: { input: "image", rendition: "decoded-image" },
          },
        ],
      } as NodeSchema;
      const representedDef = {
        ...chainDef,
        nodes: { ...chainDef.nodes, src: defNode("src", "RepresentedSource") },
      } as GraphDef;
      const representedScene = scene([
        { id: "src", type: "RepresentedSource" },
        { id: "a1", type: "test.adjust" },
      ]);
      Object.assign(representedScene.nodes[0]! as object, {
        node: {
          id: "src",
          type: "RepresentedSource",
          values: {
            image: {
              digest,
              name: "image.png",
              size: 10,
              mediaType: "image/png",
              virtualPath: "image.png",
            },
          },
        },
        layout: {
          width: 280,
          rows: [
            {
              kind: "widget",
              inputId: "image",
              valueKey: "image",
              spec: { widgetType: "ASSET" },
            },
          ],
        },
      });
      const assetSource: PreviewSource = {
        key: `asset:${digest}`,
        mediaKind: "image",
        load: () => Promise.reject(new Error("unused")),
      };
      const estimate = vi.fn(() => ({
        image: estimateBitmap,
        width: 4,
        height: 3,
      }));
      const m = deriveSceneOverlays({
        ...base,
        scene: representedScene,
        def: representedDef,
        resolveSchema: (type) =>
          type === "RepresentedSource"
            ? representedSchema
            : resolveMirrorSchemas(type),
        mirrorPreviews: true,
        loader: {
          ...noLoader,
          inputAssetSource: () => assetSource,
          resolve: (candidate) =>
            candidate.key === assetSource.key ? decodedUpstream : undefined,
        },
        imageEstimator: { estimate, dispose: () => {} },
      });

      expect(m.previews["src"]).toEqual(
        expect.objectContaining({ state: "estimate" }),
      );
      expect(m.previewSources["src"]?.outputId).toBe("out");
      expect(m.previews["a1"]).toEqual(
        expect.objectContaining({ state: "estimate" }),
      );
      expect(m.previewSources["a1"]?.outputId).toBe("image");
      expect(estimate).toHaveBeenCalledTimes(1);
    });

    it("estimates when the displayed preview is attributed to the driven output", () => {
      const estimate = vi.fn(() => ({
        image: estimateBitmap,
        width: 4,
        height: 3,
      }));
      const m = deriveSceneOverlays({
        ...twoOutputBase({
          key: "preview:src",
          outputId: "out",
          load: () => Promise.reject(new Error("unused")),
        }),
        imageEstimator: { estimate, dispose: () => {} },
      });
      expect(m.previews["a1"]).toEqual(
        expect.objectContaining({ state: "estimate" }),
      );
      expect(estimate).toHaveBeenCalledTimes(1);
    });

    it("never estimates when the displayed preview is attributed to a different output", () => {
      const estimate = vi.fn(() => ({
        image: estimateBitmap,
        width: 4,
        height: 3,
      }));
      const m = deriveSceneOverlays({
        ...twoOutputBase({
          key: "preview:src",
          outputId: "other",
          load: () => Promise.reject(new Error("unused")),
        }),
        imageEstimator: { estimate, dispose: () => {} },
      });
      expect(m.previews["a1"]).toBeUndefined();
      expect(estimate).not.toHaveBeenCalled();
    });
  });
});

describe("last run automatic warnings", () => {
  // A scene node with automatic rows, as layout draws them.
  const automaticScene = (
    nodes: Record<string, Record<string, "worked-out" | "default" | undefined>>,
  ): Scene =>
    ({
      nodes: Object.entries(nodes).map(([id, rows]) => ({
        id,
        layout: {
          rows: Object.entries(rows).map(([key, state]) => ({
            kind: "widget",
            inputId: key,
            valueKey: key,
            label: key.replace("_", " "),
            ...(state === undefined ? {} : { automatic: { value: 30, state } }),
          })),
        },
      })),
    }) as unknown as Scene;
  const run = (
    toSource: Record<string, string>,
    automaticValues: readonly unknown[],
    graphs: Record<string, unknown> = {},
  ) =>
    ({
      artifact: { provenance: { toSource }, snapshot: { root: "g0", graphs } },
      automaticValues,
    }) as unknown as ExecutionState;

  it("warns on a field the run filled with its default only while the editor works it out", () => {
    const view = automaticScene({
      a: { frame_rate: "worked-out", other: "worked-out", fixed: undefined },
      b: { frame_rate: "default" },
    });
    const execution = run({ r1: "a", r2: "b" }, [
      {
        runtimeNodeId: "r1",
        inputId: "frame_rate",
        value: 24,
        workedOut: false,
      },
      { runtimeNodeId: "r1", inputId: "other", value: 5, workedOut: true },
      { runtimeNodeId: "r1", inputId: "fixed", value: 1, workedOut: false },
      {
        runtimeNodeId: "r2",
        inputId: "frame_rate",
        value: 24,
        workedOut: false,
      },
    ]);

    const found = lastRunAutomaticDiagnostics({
      scene: view,
      execution,
      instancePath: [],
    });

    expect(found.map((d) => [d.severity, d.message, d.anchor?.port])).toEqual([
      [
        "warning",
        "The last run could not work out frame rate and used the default, 24.",
        { node: "a", port: "frame_rate" },
      ],
    ]);
  });

  it("warns on a field whose value a node got at compile time when the run worked out another", () => {
    const view = automaticScene({
      a: { frame_rate: "worked-out", delay: "worked-out", fixed: undefined },
    });
    const execution = {
      ...run({ r1: "a" }, [
        {
          runtimeNodeId: "r1",
          inputId: "frame_rate",
          value: 30,
          workedOut: true,
        },
        { runtimeNodeId: "r1", inputId: "delay", value: 2, workedOut: true },
        { runtimeNodeId: "r1", inputId: "fixed", value: 1, workedOut: true },
      ]),
    } as unknown as { artifact: Record<string, unknown> };
    const tap = (
      inputId: string,
      value: number,
      receiverRuntimeId: string,
      receiver: string,
    ) => ({ runtimeNodeId: "r1", inputId, value, receiverRuntimeId, receiver });
    const found = (taps: readonly unknown[]) => {
      execution.artifact = { ...execution.artifact, automaticTaps: taps };
      return lastRunAutomaticDiagnostics({
        scene: view,
        execution: execution as unknown as ExecutionState,
        instancePath: [],
      }).map((d) => [d.code, d.message, d.anchor?.port]);
    };
    const frameRate = { node: "a", port: "frame_rate" };

    // Agreeing values and a field fixed since give no warning.
    expect(
      found([
        tap("frame_rate", 30, "n2", "Retime 2"),
        tap("delay", 2.0, "n2", "Retime 2"),
        tap("fixed", 7, "n2", "Retime 2"),
      ]),
    ).toEqual([]);
    expect(found([tap("frame_rate", 24, "n2", "Retime 2")])).toEqual([
      [
        "automatic.lastRunTapDiffers",
        "The last run used 30 for frame rate, but Retime 2 got 24.",
        frameRate,
      ],
    ]);
    // One warning for the field, naming the nodes; a node fed through two inputs counts once.
    expect(
      found([
        tap("frame_rate", 24, "n2", "Retime 2"),
        tap("frame_rate", 24, "n3", "Retime 3"),
        tap("frame_rate", 24, "n3", "Retime 3"),
      ]),
    ).toEqual([
      [
        "automatic.lastRunTapDiffers",
        "The last run used 30 for frame rate, but Retime 2 and Retime 3 got 24.",
        frameRate,
      ],
    ]);
    expect(
      found([
        tap("frame_rate", 24, "n2", "Retime"),
        tap("frame_rate", 24, "n3", "Retime"),
        tap("frame_rate", 24, "n4", "Retime"),
      ]),
    ).toEqual([
      [
        "automatic.lastRunTapDiffers",
        "The last run used 30 for frame rate, but 3 nodes got 24.",
        frameRate,
      ],
    ]);
  });

  it("maps runtime ids through provenance to the viewed instance only", () => {
    const view = automaticScene({ inner: { frame_rate: "worked-out" } });
    const execution = run({ r1: "sub.inner", r2: "other.inner" }, [
      {
        runtimeNodeId: "r2",
        inputId: "frame_rate",
        value: 12,
        workedOut: false,
      },
      {
        runtimeNodeId: "r1",
        inputId: "frame_rate",
        value: 24,
        workedOut: false,
      },
    ]);

    expect(
      lastRunAutomaticDiagnostics({
        scene: view,
        execution,
        instancePath: ["sub"],
      }).map((d) => d.message),
    ).toEqual([
      "The last run could not work out frame rate and used the default, 24.",
    ]);
    expect(
      lastRunAutomaticDiagnostics({ scene: view, execution, instancePath: [] }),
    ).toEqual([]);
  });

  it("maps region-body records to the inner row and compares its compiled tap without leaking to another frame", () => {
    const number = (id: string, extra: Record<string, unknown>) => ({
      kind: "input",
      id,
      type: { kind: "concrete", types: ["FLOAT"] },
      required: true,
      widget: { type: "NUMBER", min: 0, max: 1000 },
      ...extra,
    });
    const registry = parseDinksterNodes({
      schemaVersion: 2,
      dinkster: { schemaWire: 2 },
      nodes: {
        Source: {
          schemaVersion: 2,
          nodeType: "Source",
          version: 1,
          displayName: "Source",
          category: "test",
          body: [
            number("rate", { default: 48 }),
            number("fps", { default: 24, automatic: { formula: "rate / 4" } }),
            {
              kind: "output",
              id: "value",
              type: { kind: "concrete", types: ["FLOAT"] },
            },
          ],
        },
        Receiver: {
          schemaVersion: 2,
          nodeType: "Receiver",
          version: 1,
          displayName: "Receiver",
          category: "test",
          body: [
            number("rate", { default: 1 }),
            {
              kind: "output",
              id: "value",
              type: { kind: "concrete", types: ["FLOAT"] },
            },
          ],
        },
      },
    } as never);
    const doc = loadDocument({
      format: "dinkster-workflow",
      formatVersion: 1,
      lineage: "region-automatic",
      root: "root",
      graphs: {
        root: {
          id: "root",
          name: "Root",
          nodes: Object.fromEntries(
            ["first", "second"].map((id) => [
              id,
              {
                id,
                type: "#body",
                values: { rate: [48] },
                region: { kind: "map", elementPorts: ["rate"] },
              },
            ]),
          ),
          links: {},
          nets: {},
          reroutes: {},
          nextOrdinal: 2,
        },
        body: {
          id: "body",
          name: "Body",
          nodes: {
            source: { id: "source", type: "Source", values: {} },
            receiver: { id: "receiver", type: "Receiver", values: {} },
          },
          links: {
            l0: {
              id: "l0",
              from: { node: "source", tap: "fps" },
              to: { node: "receiver", port: "rate" },
            },
          },
          nets: {},
          reroutes: {},
          nextOrdinal: 3,
          boundary: {
            body: [
              {
                kind: "input",
                id: "rate",
                binds: { kind: "port", node: "source", port: "rate" },
              },
              {
                kind: "output",
                id: "source",
                binds: { kind: "port", node: "source", port: "value" },
              },
              {
                kind: "output",
                id: "result",
                binds: { kind: "port", node: "receiver", port: "value" },
              },
            ],
          },
        },
      },
      view: { graphs: {} },
    }).document!;
    const resolve = (type: string) => registry.schemas.get(type);
    const compiled = compile({
      document: doc,
      revision: 1,
      resolve,
      scope: { kind: "full" },
      connection: asConnectionId("c0"),
      schemaHash: "h",
      graphFeatures: ["regions"],
    });
    expect(
      compiled.ok,
      JSON.stringify(!compiled.ok && compiled.diagnostics),
    ).toBe(true);
    if (!compiled.ok) return;
    const execution = {
      ...exec(),
      artifact: compiled.artifact,
      automaticValues: [
        {
          runtimeNodeId: "second/source",
          inputId: "fps",
          value: 99,
          workedOut: false,
        },
        {
          runtimeNodeId: "first/source",
          inputId: "fps",
          value: 24,
          workedOut: false,
        },
      ],
    };
    const viewed = buildScene({
      document: doc,
      graphId: "body",
      resolve,
      tokens: defaultTokens,
      occurrence: {
        owner: { instancePath: [], node: asNodeId("first") },
        plannerAvailable: false,
      },
      measure: (text) => text.length * 6,
      widgetMeasure: () => ({ viewId: "core.number", rows: 1 }),
    });
    expect(
      lastRunAutomaticDiagnostics({
        scene: viewed,
        execution,
        instancePath: ["first"],
      }).map((d) => [d.code, d.anchor?.port]),
    ).toEqual([
      ["automatic.lastRunDefault", { node: "source", port: "fps" }],
      ["automatic.lastRunTapDiffers", { node: "source", port: "fps" }],
    ]);
    const frozen = withRecordedAutomaticValues(viewed, execution, ["first"]);
    const row = frozen.nodes
      .find((node) => node.id === "source")!
      .layout.rows.find(
        (row) => row.kind === "widget" && row.valueKey === "fps",
      );
    expect(row).toMatchObject({ automatic: { value: 24, state: "default" } });
    expect(
      lastRunAutomaticDiagnostics({
        scene: viewed,
        execution: {
          ...execution,
          automaticValues: execution.automaticValues.slice(0, 1),
        },
        instancePath: ["first"],
      }),
    ).toEqual([]);
    const opened = buildScene({
      document: {
        ...doc,
        view: {
          graphs: {
            root: {
              nodes: {
                first: { position: { x: 0, y: 0 }, frame: { open: true } },
                second: { position: { x: 900, y: 0 }, frame: { open: true } },
              },
            },
          },
        },
      },
      graphId: "root",
      resolve,
      tokens: defaultTokens,
      measure: (text) => text.length * 6,
      widgetMeasure: () => ({ viewId: "core.number", rows: 1 }),
    });
    const firstSource = opened.nodes.find(
      (node) =>
        node.source?.nodeId === "source" &&
        node.source.instancePath[0] === "first",
    )!;
    expect(
      lastRunAutomaticDiagnostics({
        scene: opened,
        execution,
        instancePath: [],
      })
        .filter((d) => d.anchor?.port?.node === firstSource.id)
        .map((d) => d.code),
    ).toEqual(["automatic.lastRunTapDiffers"]);
    expect(
      withRecordedAutomaticValues(opened, execution, [])
        .nodes.find((node) => node.id === firstSource.id)!
        .layout.rows.find(
          (row) => row.kind === "widget" && row.valueKey === "fps",
        ),
    ).toMatchObject({ automatic: { value: 24, state: "default" } });
    const secondSource = opened.nodes.find(
      (node) =>
        node.source?.nodeId === "source" &&
        node.source.instancePath[0] === "second",
    )!;
    expect(
      withRecordedAutomaticValues(opened, execution, [])
        .nodes.find((node) => node.id === secondSource.id)!
        .layout.rows.find(
          (row) => row.kind === "widget" && row.valueKey === "fps",
        ),
    ).toMatchObject({ automatic: { value: 99, state: "default" } });
    const round = {
      ...execution,
      automaticValues: execution.automaticValues.map((record) => ({
        ...record,
        runtimeNodeId: record.runtimeNodeId.replace("/", "[2]/"),
      })),
    };
    expect(
      lastRunAutomaticDiagnostics({
        scene: viewed,
        execution: round,
        instancePath: ["first"],
      }).map((d) => [d.code, d.anchor?.port, d.message]),
    ).toEqual([
      [
        "automatic.lastRunDefault",
        { node: "source", port: "fps" },
        "The last run could not work out fps and used the default, 24.",
      ],
      [
        "automatic.lastRunTapDiffers",
        { node: "source", port: "fps" },
        "The last run used 24 for fps, but Receiver got 12.",
      ],
    ]);
    expect(withRecordedAutomaticValues(opened, round, []).nodes).toEqual(
      withRecordedAutomaticValues(opened, execution, []).nodes,
    );
  });

  it("finds a field promoted to a subgraph node through each boundary it crosses", () => {
    const view = {
      ...automaticScene({
        sub: { fps: "worked-out", frame_rate: "worked-out" },
      }),
      diagnostics: [],
    } as unknown as Scene;
    const port = (id: string, node: string, inner: string) => ({
      kind: "input",
      id,
      binds: { kind: "port", node, port: inner },
    });
    const execution = run(
      { r1: "sub.mid.inner" },
      [
        {
          runtimeNodeId: "r1",
          inputId: "frame_rate",
          value: 24,
          workedOut: false,
        },
      ],
      {
        g0: { nodes: { sub: { type: "#outer" } } },
        outer: {
          nodes: { mid: { type: "#middle" } },
          boundary: { body: [port("fps", "mid", "rate")] },
        },
        middle: {
          nodes: { inner: { type: "Video" } },
          boundary: { body: [port("rate", "inner", "frame_rate")] },
        },
      },
    );

    expect(
      lastRunAutomaticDiagnostics({
        scene: view,
        execution,
        instancePath: [],
      }).map((d) => d.anchor?.port),
    ).toEqual([{ node: "sub", port: "fps" }]);
    const rows = withRecordedAutomaticValues(view, execution, []).nodes[0]!
      .layout.rows as readonly { valueKey: string; automatic?: unknown }[];
    expect(
      Object.fromEntries(rows.map((row) => [row.valueKey, row.automatic])),
    ).toEqual({
      fps: { value: 24, state: "default" },
      frame_rate: { value: 30, state: "worked-out" },
    });
  });

  it("shows in a frozen view the value each field used in its run, not one worked out now", () => {
    const view = {
      ...automaticScene({
        a: { frame_rate: "worked-out", other: "default", fixed: undefined },
      }),
      diagnostics: [
        {
          severity: "warning",
          origin: "schema",
          code: "automatic.default",
          message: "now",
          anchor: { port: { node: "a", port: "other" } },
          data: { input: "other" },
        },
      ],
    } as unknown as Scene;
    const execution = run({ r1: "a" }, [
      {
        runtimeNodeId: "r1",
        inputId: "frame_rate",
        value: 24,
        workedOut: false,
      },
      { runtimeNodeId: "r1", inputId: "other", value: 12, workedOut: true },
      { runtimeNodeId: "r1", inputId: "fixed", value: 1, workedOut: true },
    ]);

    const frozen = withRecordedAutomaticValues(view, execution, []);

    const rows = frozen.nodes[0]!.layout.rows as readonly {
      valueKey: string;
      automatic?: unknown;
    }[];
    expect(
      Object.fromEntries(
        rows.map((row) => [row.valueKey, row.automatic ?? null]),
      ),
    ).toEqual({
      frame_rate: { value: 24, state: "default" },
      other: { value: 12, state: "worked-out" },
      fixed: null,
    });
    expect(frozen.diagnostics.map((d) => [d.code, d.message])).toEqual([
      [
        "automatic.default",
        "Could not work out frame rate. Using the default, 24.",
      ],
    ]);
  });
});

describe("WorkflowWorkerSender and WorkflowWorkerReceiver", () => {
  it("keeps unchanged painted nodes and applies scene updates after a superseded reply", () => {
    const document = boundarySample(1);
    const original: WorkflowScenes = [
      {
        path: [],
        scene: buildScene({
          document,
          graphId: document.root,
          resolve: documentResolver(document, resolveBoundarySample),
          tokens: defaultTokens,
          measure: (text) => text.length * 6,
          widgetMeasure: () => undefined,
        }),
      },
    ];
    const input = { document, schemas: new Map<string, NodeSchema>() };
    const posted: { id: number }[] = [];
    class FakeWorker {
      private readonly sender = new WorkflowSceneSender();
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      postMessage(message: { id: number }): void {
        posted.push(message);
      }
      terminate(): void {}
      reply(id: number, result: WorkflowScenes): void {
        this.onmessage?.({
          data: { id, result: structuredClone(this.sender.send(result)) },
        } as MessageEvent);
      }
    }
    const previousWorker = globalThis.Worker;
    (globalThis as { Worker?: unknown }).Worker = FakeWorker;
    let port!: FakeWorker;
    const worker = new WorkflowViewWorker(
      () => (port = new FakeWorker()) as unknown as Worker,
      () => original,
      () => {},
      { immediate: true, receiveResult: receiveWorkflowScenes },
    );
    try {
      worker.snapshot("shown", input, "1");
      port.onmessage?.({ data: { ready: true } } as MessageEvent);
      port.reply(posted.at(-1)!.id, original);
      const before = worker.snapshot("shown", input, "1").result!;
      expect(before).toEqual(structuredClone(original));

      const moved: WorkflowScenes = [
        {
          ...original[0]!,
          scene: {
            ...original[0]!.scene,
            nodes: original[0]!.scene.nodes.map((node, index) =>
              index === 0 ? { ...node, x: node.x + 91 } : node,
            ),
          },
        },
      ];
      worker.snapshot("shown", input, "2");
      port!.reply(posted.at(-1)!.id, moved);
      worker.snapshot("shown", input, "3");
      const reordered: WorkflowScenes = [
        {
          ...moved[0]!,
          scene: {
            ...moved[0]!.scene,
            nodes: [moved[0]!.scene.nodes[1]!, moved[0]!.scene.nodes[0]!],
          },
        },
      ];
      port.reply(posted.at(-1)!.id, reordered);
      const after = worker.snapshot("shown", input, "3").result!;
      expect(after).toEqual(structuredClone(reordered));
      expect(after[0]!.scene.nodes[0]).toBe(before[0]!.scene.nodes[1]);
      expect(after[0]!.scene.nodes[1]!.x).toBe(
        before[0]!.scene.nodes[0]!.x + 91,
      );

      worker.snapshot("shown", input, "4");
      port.reply(posted.at(-1)!.id, structuredClone(reordered));
      expect(worker.snapshot("shown", input, "4").result).toBe(after);
      worker.snapshot("shown", input, "5");
      port.reply(posted.at(-1)!.id, []);
      expect(worker.snapshot("shown", input, "5").result).toEqual([]);

      const nested: WorkflowScenes = [
        original[0]!,
        { ...original[0]!, path: ["nested"] },
      ];
      worker.snapshot("shown", input, "6");
      port.reply(posted.at(-1)!.id, nested);
      const both = worker.snapshot("shown", input, "6").result!;
      worker.snapshot("shown", input, "7");
      port.reply(posted.at(-1)!.id, [nested[1]!, nested[0]!]);
      const swapped = worker.snapshot("shown", input, "7").result!;
      expect(swapped).toEqual(structuredClone([nested[1]!, nested[0]!]));
      expect(swapped[0]).toBe(both[1]);
      expect(swapped[1]).toBe(both[0]);

      worker.snapshot("shown", input, "8");
      const obsoletePort = port!;
      const superseded = posted.at(-1)!.id;
      worker.snapshot("shown", input, "9");
      obsoletePort.reply(superseded, moved);
      expect(worker.snapshot("shown", input, "9").result).toBe(swapped);
      port!.onmessage?.({ data: { ready: true } } as MessageEvent);
      port!.reply(posted.at(-1)!.id, reordered);
      expect(worker.snapshot("shown", input, "9").result).toEqual(
        structuredClone(reordered),
      );
    } finally {
      worker.dispose();
      (globalThis as { Worker?: unknown }).Worker = previousWorker;
    }
  });

  it("retains per-lineage documents and unchanged input references across interleaved tab updates", () => {
    const sender = new WorkflowWorkerSender();
    const receiver = new WorkflowWorkerReceiver();
    const messages: WorkflowWorkerSnapshot<{
      readonly document: WorkflowDocument;
      readonly schemas: ReadonlyMap<string, NodeSchema>;
      readonly typeAcceptance: Readonly<Record<string, readonly string[]>>;
      readonly extra?: string;
    }>[] = [];
    const port = {
      postMessage: (msg: unknown) =>
        messages.push(msg as (typeof messages)[number]),
    };

    const baseDoc = boundarySample(1);
    const docA1 = { ...baseDoc, lineage: "tab-a" } as WorkflowDocument;
    const docB1 = { ...baseDoc, lineage: "tab-b" } as WorkflowDocument;
    const docA2 = {
      ...docA1,
      view: {
        ...docA1.view,
        graphs: {
          ...docA1.view.graphs,
          [docA1.root]: { ...docA1.view.graphs[docA1.root]!, groups: {} },
        },
      },
    } as WorkflowDocument;
    const schemas = new Map<string, NodeSchema>();
    const acceptance = { IMAGE: ["IMAGE"] };

    sender.send(port, 1, {
      document: docA1,
      schemas,
      typeAcceptance: acceptance,
      extra: "v1",
    });
    expect(receiver.receive(messages[0]!)).toEqual({
      document: docA1,
      schemas,
      typeAcceptance: acceptance,
      extra: "v1",
    });

    // Switching to tab-b sends tab-b once while omitting unchanged typeAcceptance/extra.
    sender.send(port, 2, {
      document: docB1,
      schemas,
      typeAcceptance: acceptance,
      extra: "v1",
    });
    expect(messages[1]!.input).toEqual({});
    expect(receiver.receive(messages[1]!)).toEqual({
      document: docB1,
      schemas,
      typeAcceptance: acceptance,
      extra: "v1",
    });

    // Returning to tab-a sends a compact patch against tab-a (not a full value replacement) and clears removed optional keys.
    sender.send(port, 3, {
      document: docA2,
      schemas,
      typeAcceptance: acceptance,
    });
    expect("patch" in messages[2]!.document).toBe(true);
    expect(messages[2]!.input).toEqual({});
    expect(messages[2]!.removedInputKeys).toEqual(["extra"]);
    expect(receiver.receive(messages[2]!)).toEqual({
      document: docA2,
      schemas,
      typeAcceptance: acceptance,
    });

    sender.release(port, docA2.lineage);
    receiver.release(docA2.lineage);
    sender.send(port, 4, {
      document: docB1,
      schemas,
      typeAcceptance: acceptance,
      extra: "still open",
    });
    expect(receiver.receive(messages.at(-1)!)).toEqual({
      document: docB1,
      schemas,
      typeAcceptance: acceptance,
      extra: "still open",
    });
    sender.send(port, 5, {
      document: docA1,
      schemas,
      typeAcceptance: acceptance,
    });
    expect(receiver.receive(messages.at(-1)!)).toEqual({
      document: docA1,
      schemas,
      typeAcceptance: acceptance,
    });
  });

  it("waits for the catalog and interrupts obsolete views without losing other pending results", async () => {
    const previousWorker = globalThis.Worker;
    const workers: ViewWorker[] = [];
    class ViewWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      stopped = false;
      requests: {
        id: number;
        document: { value: WorkflowDocument };
        schemas: ReadonlyMap<string, NodeSchema>;
      }[] = [];
      postMessage(message: ViewWorker["requests"][number]): void {
        this.requests.push(message);
      }
      terminate(): void {
        this.stopped = true;
      }
      ready(): void {
        this.onmessage?.({ data: { ready: true } } as MessageEvent);
      }
      finish(): void {
        for (const request of this.requests)
          this.onmessage?.({
            data: {
              id: request.id,
              result: request.document.value.lineage,
            },
          } as MessageEvent);
      }
    }
    (globalThis as { Worker?: unknown }).Worker = ViewWorker;
    const view = new WorkflowViewWorker(
      () => {
        const worker = new ViewWorker();
        workers.push(worker);
        return worker as unknown as Worker;
      },
      (input: {
        document: WorkflowDocument;
        schemas: ReadonlyMap<string, NodeSchema>;
        catalogPending?: boolean;
      }) => input.document.lineage,
      () => {},
      { immediate: true },
    );
    try {
      const document = boundarySample(1);
      const input = { document, schemas: new Map<string, NodeSchema>() };
      expect(
        view.snapshot("shown", { ...input, catalogPending: true }, "1").pending,
      ).toBe(true);
      expect(workers).toHaveLength(0);
      const first = view.snapshot("shown", input, "1");
      const otherDocument = { ...document, lineage: asLineageId("other") };
      const other = view.snapshot(
        "other",
        { ...input, document: otherDocument },
        "1",
      );
      const latest = {
        ...input,
        document: { ...document, lineage: asLineageId("latest") },
      };
      const replacement = view.snapshot("shown", latest, "2");
      expect(workers).toHaveLength(1);
      expect(workers[0]!.stopped).toBe(false);
      workers[0]!.ready();
      workers[0]!.finish();
      await Promise.all([
        first.completion,
        other.completion,
        replacement.completion,
      ]);
      expect(view.snapshot("shown", latest, "2")).toMatchObject({
        pending: false,
        result: "latest",
      });
      expect(
        view.snapshot("other", { ...input, document: otherDocument }, "1")
          .result,
      ).toBe("other");
      const superseded = view.snapshot("shown", input, "3");
      expect(superseded.resultInput).toBe(latest);
      expect(superseded.pending).toBe(true);
      const reused = view.snapshot("shown", latest, "2");
      expect(workers[0]!.stopped).toBe(true);
      expect(reused).toMatchObject({ pending: false, result: "latest" });
      await Promise.all([superseded.completion, reused.completion]);
    } finally {
      view.dispose();
      (globalThis as { Worker?: unknown }).Worker = previousWorker;
    }
  });

  it("dispatches immediate WorkflowViewWorker snapshots before the next animation frame while keeping background views deferred", () => {
    const previousWorker = globalThis.Worker;
    const previousRaf = globalThis.requestAnimationFrame;
    const previousCancelRaf = globalThis.cancelAnimationFrame;
    const posted: unknown[] = [];
    const frames: FrameRequestCallback[] = [];
    class FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      postMessage(message: unknown): void {
        posted.push(message);
      }
      terminate(): void {}
    }
    (globalThis as { Worker?: unknown }).Worker = FakeWorker;
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame =
      (cb: FrameRequestCallback) => frames.push(cb);
    (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame =
      () => {};
    try {
      const input = {
        document: boundarySample(1),
        schemas: new Map<string, NodeSchema>(),
      };
      const deferred = new WorkflowViewWorker(
        () => new FakeWorker() as unknown as Worker,
        () => "bg",
        () => {},
      );
      const port = new FakeWorker();
      const immediate = new WorkflowViewWorker(
        () => port as unknown as Worker,
        () => "fg",
        () => {},
        { immediate: true },
      );

      deferred.snapshot("bg", input, "1");
      expect(posted).toHaveLength(0);
      expect(frames).toHaveLength(1);

      immediate.snapshot("fg", input, "1");
      port.onmessage?.({ data: { ready: true } } as MessageEvent);
      expect(posted).toHaveLength(1);
      expect(frames).toHaveLength(1);

      deferred.dispose();
      immediate.dispose();
    } finally {
      (globalThis as { Worker?: unknown }).Worker = previousWorker;
      (
        globalThis as { requestAnimationFrame?: unknown }
      ).requestAnimationFrame = previousRaf;
      (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame =
        previousCancelRaf;
    }
  });

  it("decodes WorkflowThread scene deltas across release and canceled replies while preserving kept schemas across placeholder reads", async () => {
    const keptSchema: NodeSchema = {
      type: "visual.Gone",
      displayName: "Gone",
      category: "visual",
      source: "v3",
      isOutputNode: false,
      body: [],
    };
    const keptDoc = loadDocument({
      format: "dinkster-workflow",
      formatVersion: 1,
      lineage: "thread-delta-and-schemas",
      root: "root",
      graphs: {
        root: {
          id: "root",
          name: "Root",
          nets: {},
          reroutes: {},
          links: {},
          nextOrdinal: 2,
          nodes: {
            gone: { id: "gone", type: keptSchema.type, values: {} },
          },
        },
      },
      view: {
        graphs: {
          root: {
            nodes: {
              gone: { position: { x: 10, y: 20 } },
            },
          },
        },
      },
    }).document!;
    let holdSceneReplies = false;
    const heldReplies: (() => void)[] = [];
    class LocalThreadWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      private readonly server: WorkflowThreadServer;
      constructor() {
        this.server = new WorkflowThreadServer((reply) => {
          const deliver = (): void => {
            this.onmessage?.({ data: structuredClone(reply) } as MessageEvent);
          };
          if (
            holdSceneReplies &&
            typeof reply === "object" &&
            reply !== null &&
            "result" in reply
          ) {
            heldReplies.push(deliver);
          } else {
            queueMicrotask(deliver);
          }
        });
      }
      postMessage(message: WorkflowThreadInboundMessage): void {
        queueMicrotask(() =>
          this.server.handleMessage(structuredClone(message)),
        );
      }
      terminate(): void {}
    }
    const previousWorker = globalThis.Worker;
    (globalThis as { Worker?: unknown }).Worker = LocalThreadWorker;
    const pool = new WorkflowThreadPool(
      () => new LocalThreadWorker() as unknown as Worker,
    );
    const scenes = new WorkflowViewWorker<WorkflowScenesInput, WorkflowScenes>(
      () => {
        throw new Error("Scenes run on the workflow thread");
      },
      () => [] as WorkflowScenes,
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
    const dependencies = new WorkflowViewWorker<
      WorkflowDependenciesInput,
      WorkflowDependencies
    >(
      () => {
        throw new Error("Dependencies run on the workflow thread");
      },
      () => ({
        assets: [],
        models: [],
        unresolvedFiles: [],
        wiredOccurrences: new Set<string>(),
      }),
      () => {},
      {
        immediate: true,
        thread: {
          pool,
          kind: "dependencies",
          priority: WORKFLOW_PRIORITY_READERS,
        },
      },
    );
    const sceneInput = (
      doc: WorkflowDocument,
      schemas: ReadonlyMap<string, NodeSchema>,
      authoritativeSchemas = true,
    ) => ({
      document: doc,
      schemas,
      authoritativeSchemas,
      typeDisplayNames: undefined,
      typeAcceptance: undefined,
      locale: "en",
      seedControllerEnabled: false,
      schemasPending: false,
      current: {
        path: [] as readonly string[],
        graphId: doc.root,
        presentation: {},
      },
      onlyCurrent: true,
      live: false,
      widgetMeasureKey: "measure-1",
    });
    const waitSnapshot = async <T>(
      read: () => {
        pending: boolean;
        result: T | undefined;
        completion: Promise<void>;
      },
    ): Promise<T> => {
      for (let step = 0; step < 20; step++) {
        const snap = read();
        if (!snap.pending && snap.result !== undefined) return snap.result;
        await snap.completion;
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      throw new Error("Timed out waiting for WorkflowViewWorker snapshot");
    };
    try {
      const keptSchemas = new Map<string, NodeSchema>([
        [keptSchema.type, keptSchema],
      ]);
      const emptySchemas = new Map<string, NodeSchema>();
      const first = await waitSnapshot(() =>
        scenes.snapshot("displayed", sceneInput(keptDoc, keptSchemas), "k1"),
      );
      expect(first[0]?.scene.nodes[0]?.missingSchema).toBeUndefined();
      expect(first[0]?.scene.nodes[0]?.layout.title).toBe("Gone");

      // Placeholder catalog reads while registryForTab is still unavailable must not evict kept schemas.
      const emptyLookups: WorkflowDependenciesInput["lookupEntries"] =
        new Map();
      await waitSnapshot(() =>
        dependencies.snapshot(
          "tab-1",
          {
            document: keptDoc,
            schemas: emptySchemas,
            authoritativeSchemas: false,
            typeDisplayNames: undefined,
            typeAcceptance: undefined,
            lookupEntries: emptyLookups,
          },
          "dep-placeholder",
        ),
      );

      // Releasing a view slot during catalogPending and canceling an in-flight scene whose reply was already queued
      // must still advance WorkflowThread's stream decoder so subsequent delta updates never read undefined[0].
      scenes.release("displayed");
      const movedDoc: WorkflowDocument = {
        ...keptDoc,
        view: {
          ...keptDoc.view,
          graphs: {
            root: {
              ...keptDoc.view.graphs["root"]!,
              nodes: { gone: { position: { x: 40, y: 60 } } },
            },
          },
        },
      };
      holdSceneReplies = true;
      const pendingMoved = scenes.snapshot(
        "displayed",
        sceneInput(movedDoc, keptSchemas),
        "k2",
      );
      expect(pendingMoved.pending).toBe(true);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(heldReplies.length).toBe(1);
      scenes.release("displayed");
      holdSceneReplies = false;
      for (const deliver of heldReplies.splice(0)) deliver();

      const afterRelease = await waitSnapshot(() =>
        scenes.snapshot("displayed", sceneInput(movedDoc, keptSchemas), "k3"),
      );
      expect(afterRelease[0]?.scene.nodes[0]?.missingSchema).toBeUndefined();
      expect(afterRelease[0]?.scene.nodes[0]?.layout.title).toBe("Gone");
      expect(afterRelease[0]?.scene.nodes[0]?.x).toBe(40);

      // When an authoritative catalog omits visual.Gone, removedSchemas drops the kept definition and marks it missing.
      const afterRealCatalog = await waitSnapshot(() =>
        scenes.snapshot(
          "displayed",
          sceneInput(movedDoc, emptySchemas, true),
          "k4",
        ),
      );
      expect(afterRealCatalog[0]?.scene.nodes[0]?.missingSchema).toBe(true);
    } finally {
      scenes.dispose();
      dependencies.dispose();
      pool.dispose();
      (globalThis as { Worker?: unknown }).Worker = previousWorker;
    }
  });
});

describe("formula-mirrored non-inline completed output summary", () => {
  it("shows no value yet before a run and a factual summary after a completed run produces a latent list", () => {
    const schema: NodeSchema = {
      type: "dinkster.utilities.create_list",
      displayName: "Create List",
      category: "utilities",
      source: "v3",
      isOutputNode: false,
      mirrorBindings: {
        held: { input: "input", shape: "list", members: false },
      },
      body: [
        {
          kind: "input",
          id: "input",
          type: { kind: "variable", templateId: "T" },
          optional: false,
        },
        {
          kind: "output",
          id: "list",
          type: {
            kind: "list",
            element: { kind: "variable", templateId: "T" },
          },
          mirror: { formula: "held" },
        },
      ],
    };
    const resolve = (type: string): NodeSchema | undefined =>
      type === schema.type ? schema : undefined;
    const doc = loadDocument({
      format: "dinkster-workflow",
      formatVersion: 1,
      lineage: "latent-preview",
      root: "root",
      graphs: {
        root: {
          id: "root",
          name: "Root",
          nets: {},
          reroutes: {},
          links: {},
          nextOrdinal: 2,
          nodes: { latList: { id: "latList", type: schema.type, values: {} } },
        },
      },
      view: {
        graphs: { root: { nodes: { latList: { position: { x: 0, y: 0 } } } } },
      },
    }).document!;
    const viewed = buildScene({
      document: doc,
      graphId: "root",
      resolve,
      tokens: defaultTokens,
      measure: (text) => text.length * 6,
      widgetMeasure: () => ({ viewId: "core.number", rows: 1 }),
    });

    const beforeRun = deriveSceneOverlays({
      ...base,
      scene: viewed,
      doc,
      graphId: "root",
      def: doc.graphs.root,
      resolveSchema: resolve,
      mirrorPreviews: true,
      frozen: false,
    });
    expect(beforeRun.outputTexts["latList"]).toEqual({
      text: "",
      unknown: true,
    });

    const completed = exec({
      nodes: {
        latList: {
          state: "done",
          outputs: { list: { typeId: "list<LATENT>", length: 1 } },
        },
      },
      outputs: {
        latList: {
          list: {
            typeId: "list<LATENT>",
            length: 1,
            elements: [{ typeId: "LATENT", meta: { shape: [1, 4, 8, 12] } }],
          },
        },
      },
    });
    const afterRun = deriveSceneOverlays({
      ...base,
      scene: viewed,
      exec: completed,
      doc,
      graphId: "root",
      def: doc.graphs.root,
      resolveSchema: resolve,
      mirrorPreviews: true,
      frozen: false,
      exactProducer: () => true,
    });
    expect(afterRun.outputTexts["latList"]).toEqual({
      text: "1 latent (12 x 8 latent cells)",
      summary: true,
    });
    const varied = exec({
      nodes: {
        latList: {
          state: "cached",
          outputs: { list: { typeId: "list<LATENT>", length: 2 } },
        },
      },
      outputs: {
        latList: {
          list: {
            typeId: "list<LATENT>",
            length: 2,
            elements: [
              { typeId: "LATENT", meta: { shape: [1, 4, 8, 12] } },
              { typeId: "LATENT", meta: { shape: [1, 4, 16, 5] } },
            ],
          },
        },
      },
    });
    const variedOverlay = deriveSceneOverlays({
      ...base,
      scene: viewed,
      exec: varied,
      doc,
      graphId: "root",
      def: doc.graphs.root,
      resolveSchema: resolve,
      mirrorPreviews: true,
      frozen: false,
      exactProducer: () => true,
    });
    expect(variedOverlay.outputTexts["latList"]).toEqual({
      text: "2 latents, sizes vary",
      summary: true,
    });
    const partial = exec({
      nodes: varied.nodes,
      outputs: {
        latList: {
          list: {
            typeId: "list<LATENT>",
            length: 2,
            elementsTruncated: true,
            elements: [{ typeId: "LATENT", meta: { shape: [1, 4, 8, 12] } }],
          },
        },
      },
    });
    expect(
      deriveSceneOverlays({
        ...base,
        scene: viewed,
        exec: partial,
        doc,
        graphId: "root",
        def: doc.graphs.root,
        resolveSchema: resolve,
        mirrorPreviews: true,
        frozen: false,
        exactProducer: () => true,
      }).outputTexts["latList"],
    ).toEqual({ text: "2 latents", summary: true });
  });
});
