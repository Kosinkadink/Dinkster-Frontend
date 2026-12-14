import { describe, expect, it, vi } from "vitest";
import {
  asNodeId,
  asPortId,
  asPromptId,
  buildGraphConnectivity,
  countWork,
  elaborateInterface,
  elabInputsOf,
  loadDocument,
  parseDinksterNodes,
  type GraphDef,
  type NodeSchema,
  type WorkflowDocument,
} from "@dinkster/core";
import { buildDinksterRegistry } from "@dinkster/client";
import {
  applyMediaEdits,
  mediaBeforeRun,
  pickFrames,
  registerMediaPassThrough,
} from "../src/media-before-run.js";
import {
  pictureDescriptorFacts,
  videoFramesEdit,
  videoInputFacts,
} from "../src/video-frames.js";
import { createWorkflowApp } from "./fixtures/workflow-app.js";
import {
  workflowScenes,
  type WorkflowSceneKeeps,
} from "../src/workflow-scenes.js";

describe("media before a run", () => {
  it("shows chain auto numbers from the same chosen-file and recorded facts as previews", () => {
    const parsed = parseDinksterNodes({
      schemaVersion: 2,
      nodes: {
        Source: {
          nodeType: "Source",
          body: [
            {
              kind: "input",
              id: "file",
              type: { kind: "concrete", types: ["ASSET"] },
            },
            {
              kind: "output",
              id: "image",
              type: { kind: "concrete", types: ["IMAGE"] },
              mediaFacts: {
                width: { formula: "width(file)" },
                height: { formula: "height(file)" },
              },
            },
          ],
        },
        Pair: {
          nodeType: "Pair",
          body: [
            {
              kind: "input",
              id: "image",
              type: { kind: "concrete", types: ["IMAGE"] },
            },
            ...["wide", "tall"].map((id, index) => ({
              kind: "input",
              id,
              type: { kind: "concrete", types: ["INT"] },
              default: index === 0 ? 512 : 0,
              widget: {
                type: "NUMBER",
                special: [[0, "auto"]],
                chain: {
                  members: ["wide", "tall"],
                  behavior: "follow_picture",
                },
                autoValue: {
                  formula:
                    index === 0
                      ? "width(image)"
                      : "round(wide * height(image) / width(image))",
                },
              },
            })),
          ],
        },
      },
    });
    expect(parsed.diagnostics).toEqual([]);
    const asset = {
      digest: `blake3:${"a".repeat(64)}`,
      name: "image.png",
      size: 12,
      mediaType: "image/png",
      virtualPath: "",
    };
    const loaded = loadDocument({
      format: "dinkster-workflow",
      formatVersion: 1,
      lineage: "chain-preview-facts",
      root: "g0",
      graphs: {
        g0: {
          id: "g0",
          name: "root",
          nextOrdinal: 2,
          nets: {},
          reroutes: {},
          nodes: {
            source: { id: "source", type: "Source", values: { file: asset } },
            pair: { id: "pair", type: "Pair", values: {} },
          },
          links: {
            imageWire: {
              id: "imageWire",
              from: { node: "source", port: "image" },
              to: { node: "pair", port: "image" },
            },
          },
        },
      },
      view: { graphs: {} },
    });
    expect(loaded.diagnostics).toEqual([]);
    for (const [file, recorded, expected] of [
      [{ width: 1920, height: 1080 }, { width: 320, height: 200 }, 288],
      [{ width: 800, height: 1200 }, { width: 320, height: 200 }, 768],
      [undefined, { width: 320, height: 200 }, 320],
      [undefined, undefined, undefined],
    ] as const) {
      const schemas = new Map(parsed.schemas);
      if (file === undefined) {
        const source = schemas.get("Source")!;
        schemas.set("Source", {
          ...source,
          body: [
            {
              kind: "output",
              id: "image",
              type: { kind: "concrete", name: "IMAGE" },
            },
          ],
        });
      }
      const scene = workflowScenes(
        {
          document: loaded.document!,
          schemas,
          typeDisplayNames: undefined,
          typeAcceptance: undefined,
          locale: "en",
          seedControllerEnabled: false,
          schemasPending: false,
          live: true,
          recordedInputFacts: true,
          onlyCurrent: true,
          current: { graphId: "g0", path: [], presentation: {} },
        },
        (query) =>
          query.method === "file"
            ? file
            : query.method === "input"
              ? recorded
              : undefined,
      )[0]!.scene;
      const pair = scene.nodes.find((node) => node.id === "pair")!;
      expect(
        elabInputsOf(pair.elaborated!).find((row) => row.spec.id === "tall")!
          .spec.widget!.options["autoValue"],
      ).toBe(expected);
      expect(pair.node.values).toEqual({});
    }
  });

  it("shows produced media facts, waits quietly only on safe runtime defaults, and keeps invalid-fact warnings", () => {
    const { schemas: parsed, diagnostics } = parseDinksterNodes({
      schemaVersion: 2,
      nodes: {
        Image: {
          nodeType: "Image",
          body: [
            {
              kind: "input",
              id: "width",
              type: { kind: "concrete", types: ["INT"] },
              default: 24,
            },
            {
              kind: "output",
              id: "image",
              type: { kind: "concrete", types: ["IMAGE"] },
              mediaFacts: {
                width: { formula: "width" },
                height: { formula: "16" },
                frames: { formula: "5" },
              },
            },
          ],
        },
        Video: {
          nodeType: "Video",
          body: [
            {
              kind: "input",
              id: "image",
              type: { kind: "concrete", types: ["IMAGE"] },
            },
            {
              kind: "output",
              id: "video",
              type: { kind: "concrete", types: ["VIDEO"] },
              mediaFacts: {
                width: { formula: "width(image)" },
                height: { formula: "height(image)" },
                frames: { formula: "frames(image)" },
                fps: { formula: "24.0" },
              },
            },
          ],
        },
        Read: {
          nodeType: "Read",
          body: [
            {
              kind: "input",
              id: "video",
              type: { kind: "concrete", types: ["VIDEO"] },
            },
            ...["width", "height", "frames", "fps"].map((id) => ({
              kind: "input",
              id,
              type: {
                kind: "concrete",
                types: [id === "fps" ? "FLOAT" : "INT"],
              },
              default: 0,
              automatic: { formula: `${id}(video)` },
              automaticFallbackSafe: true,
            })),
          ],
        },
      },
    });
    expect(diagnostics).toEqual([]);
    const schemas = new Map(parsed);
    const imageValues: Record<string, number> = {};
    const graph = {
      id: "g0",
      name: "root",
      nextOrdinal: 3,
      nets: {},
      reroutes: {},
      nodes: {
        image: { id: "image", type: "Image", values: imageValues },
        video: { id: "video", type: "Video", values: {} },
        read: { id: "read", type: "Read", values: {} },
      },
      links: {
        image: {
          id: "image",
          from: { node: "image", port: "image" },
          to: { node: "video", port: "image" },
        },
        video: {
          id: "video",
          from: { node: "video", port: "video" },
          to: { node: "read", port: "video" },
        },
      },
    } as unknown as GraphDef;
    const resolve = (type: string) => schemas.get(type);
    const read = () =>
      elaborateInterface(
        schemas.get("Read")!,
        graph.nodes["read"]!,
        buildGraphConnectivity(graph)(asNodeId("read")),
        {
          inputFacts: (path) =>
            videoInputFacts(graph, resolve, () => undefined, "read", path),
        },
      );
    expect(
      elabInputsOf(read())
        .filter((row) => row.automatic)
        .map((row) => row.automatic?.value),
    ).toEqual([24, 16, 5, 24]);
    expect(read().diagnostics).toEqual([]);
    const sceneValues = (openFrame = false, recordedInputFacts = false) => {
      const loaded = loadDocument({
        format: "dinkster-workflow",
        formatVersion: 1,
        lineage: "media-facts",
        root: "g0",
        graphs: {
          g0: {
            ...graph,
            nodes: {
              ...graph.nodes,
              ...(openFrame
                ? { frame: { id: "frame", type: "#body", values: {} } }
                : {}),
            },
            links: Object.fromEntries(
              Object.entries(graph.links).map(([id, link]) => [
                `wire-${id}`,
                { ...link, id: `wire-${id}` },
              ]),
            ),
          },
          ...(openFrame
            ? {
                body: {
                  ...graph,
                  id: "body",
                  nodes: {
                    ...graph.nodes,
                    image: { ...graph.nodes["image"], values: { width: 71 } },
                  },
                  links: Object.fromEntries(
                    Object.entries(graph.links).map(([id, link]) => [
                      `body-wire-${id}`,
                      { ...link, id: `body-wire-${id}` },
                    ]),
                  ),
                },
              }
            : {}),
        },
        view: {
          graphs: openFrame
            ? {
                g0: {
                  nodes: {
                    frame: { position: { x: 0, y: 0 }, frame: { open: true } },
                  },
                },
              }
            : {},
        },
      });
      expect(loaded.diagnostics).toEqual([]);
      const scene = workflowScenes(
        {
          document: loaded.document!,
          schemas,
          typeDisplayNames: undefined,
          typeAcceptance: undefined,
          locale: "en",
          seedControllerEnabled: false,
          schemasPending: false,
          live: true,
          recordedInputFacts,
          onlyCurrent: true,
          current: { graphId: "g0", path: [], presentation: {} },
        },
        (query) =>
          query.method === "input"
            ? { width: 91, height: 17, frames: 6, fps: 30 }
            : undefined,
      )[0]!.scene;
      return elabInputsOf(
        scene.nodes.find((node) =>
          openFrame
            ? node.source?.graphId === "body" && node.source.nodeId === "read"
            : node.id === "read",
        )!.elaborated!,
      )
        .filter((row) => row.automatic)
        .map((row) => row.automatic?.value);
    };
    expect(sceneValues()).toEqual([24, 16, 5, 24]);
    expect(sceneValues(true)).toEqual([71, 16, 5, 24]);
    imageValues["width"] = 37;
    expect(sceneValues()).toEqual([37, 16, 5, 24]);
    // A kept reader asks for its facts again, so an edit upstream reaches it while an unrelated picture lays nothing out.
    const keptDocument = loadDocument({
      format: "dinkster-workflow",
      formatVersion: 1,
      lineage: "media-facts",
      root: "g0",
      graphs: {
        g0: {
          ...graph,
          nodes: {
            ...graph.nodes,
            image: { ...graph.nodes["image"]!, values: {} },
          },
          links: Object.fromEntries(
            Object.entries(graph.links).map(([id, link]) => [
              `wire-${id}`,
              { ...link, id: `wire-${id}` },
            ]),
          ),
        },
      },
      view: { graphs: {} },
    }).document!;
    let prior: WorkflowSceneKeeps["prior"] = new Map();
    const keptValues = (document: WorkflowDocument) =>
      countWork(() => {
        const keeps = { prior, next: new Map(prior) };
        const scene = workflowScenes(
          {
            document,
            schemas,
            typeDisplayNames: undefined,
            typeAcceptance: undefined,
            locale: "en",
            seedControllerEnabled: false,
            schemasPending: false,
            live: true,
            onlyCurrent: true,
            current: { graphId: "g0", path: [], presentation: {} },
          },
          () => undefined,
          undefined,
          keeps,
        )[0]!.scene;
        prior = keeps.next;
        return elabInputsOf(
          scene.nodes.find((node) => node.id === "read")!.elaborated!,
        )
          .filter((row) => row.automatic)
          .map((row) => row.automatic?.value);
      });
    expect(keptValues(keptDocument).result).toEqual([24, 16, 5, 24]);
    expect(keptValues(keptDocument).counts.nodeLayouts).toBe(0);
    const keptGraph = keptDocument.graphs["g0"]!;
    expect(
      keptValues({
        ...keptDocument,
        graphs: {
          g0: {
            ...keptGraph,
            nodes: {
              ...keptGraph.nodes,
              image: { ...keptGraph.nodes["image"]!, values: { width: 37 } },
            },
          },
        },
      }).result,
    ).toEqual([37, 16, 5, 24]);
    imageValues["width"] = 0;
    expect(
      read().diagnostics.filter(
        (problem) => problem.code === "automatic.default",
      ),
    ).toHaveLength(1);
    delete imageValues["width"];
    const controls = {
      start_frame: 0,
      frame_count: 0,
      "pick.nth": 1,
      fps: 0,
      width: 0,
      height: 0,
    };
    schemas.set("Window", {
      ...schemas.get("Video")!,
      type: "Window",
      body: [
        {
          kind: "input",
          id: "video",
          optional: false,
          type: { kind: "concrete", name: "VIDEO" },
        },
        ...Object.entries(controls).map(([id, value]) => ({
          kind: "input" as const,
          id,
          optional: false,
          type: { kind: "concrete" as const, name: "INT" },
          widget: { widgetType: "INT", options: {}, default: value },
        })),
        {
          kind: "editor",
          id: "window",
          widget: {
            widgetType: "VIDEO_FRAMES",
            reads: { video: "video" },
            writes: Object.fromEntries(
              Object.keys(controls).map((id) => [id, id]),
            ),
            options: {},
          },
        },
        {
          kind: "output",
          id: "images",
          type: { kind: "concrete", name: "IMAGE" },
        },
      ],
    });
    schemas.set("Width", {
      ...schemas.get("Image")!,
      type: "Width",
      body: [
        {
          kind: "output",
          id: "width",
          type: { kind: "concrete", name: "INT" },
        },
      ],
    });
    const transformed = {
      ...graph,
      nodes: {
        ...graph.nodes,
        window: {
          id: "window",
          type: "Window",
          values: { width: 6, "pick.nth": 2 },
          dynamic: { pick: { selected: "every-nth" } },
        },
        width: { id: "width", type: "Width", values: { value: 12 } },
      },
      links: {
        ...graph.links,
        video: {
          id: "video",
          from: { node: "window", port: "images" },
          to: { node: "read", port: "video" },
        },
        source: {
          id: "source",
          from: { node: "video", port: "video" },
          to: { node: "window", port: "video" },
        },
        width: {
          id: "width",
          from: { node: "width", port: "width" },
          to: { node: "window", port: "width" },
        },
      },
    } as unknown as GraphDef;
    const transformedRead = () =>
      elaborateInterface(
        schemas.get("Read")!,
        transformed.nodes["read"]!,
        buildGraphConnectivity(transformed)(asNodeId("read")),
        {
          inputFacts: (path) =>
            videoInputFacts(
              transformed,
              resolve,
              () => undefined,
              "read",
              path,
            ),
        },
      );
    expect(
      elabInputsOf(transformedRead())
        .filter((row) => row.automatic)
        .map((row) => row.automatic?.value),
    ).toEqual([null, null, 3, 12]);
    expect(transformedRead().diagnostics).toEqual([]);
    imageValues["width"] = 0;
    expect(
      transformedRead().diagnostics.some(
        (problem) => problem.code === "automatic.default",
      ),
    ).toBe(true);
    delete imageValues["width"];
    schemas.set("Width", {
      ...schemas.get("Image")!,
      type: "Width",
      body: [
        {
          kind: "input",
          id: "value",
          optional: false,
          type: { kind: "concrete", name: "INT" },
        },
        {
          kind: "output",
          id: "width",
          type: { kind: "concrete", name: "INT" },
          knownValue: { input: "value" },
        },
      ],
    });
    expect(
      elabInputsOf(transformedRead())
        .filter((row) => row.automatic)
        .map((row) => row.automatic?.value),
    ).toEqual([12, 8, 3, 12]);
    schemas.set("Image", {
      ...schemas.get("Image")!,
      body: [
        {
          kind: "output",
          id: "image",
          type: { kind: "concrete", name: "IMAGE" },
        },
      ],
    });
    expect(
      elabInputsOf(read())
        .filter((row) => row.automatic)
        .map((row) => row.automatic?.value),
    ).toEqual([null, null, null, 24]);
    expect(read().diagnostics).toEqual([]);
    expect(sceneValues()).toEqual([null, null, null, 24]);
    expect(sceneValues(false, true)).toEqual([91, 17, 6, 30]);
  });

  it("shows model fitting after selection, including custom odd multiples and too few frames", () => {
    const values: Record<string, number | string> = {
      start_frame: 2,
      frame_count: 12,
      "pick.nth": 2,
      fps: 0,
      width: 0,
      height: 0,
      "fit_to.size_multiple": 7,
      "fit_to.frame_step": 5,
      "fit_to.frame_extra": 3,
    };
    const edit = videoFramesEdit({
      field: (part) => values[part],
      choice: (id) => (id === "fit_to" ? "custom" : "every-nth"),
    })!;
    const fitted = applyMediaEdits(
      { width: 28, height: 20, frameCount: 50, fps: 10 },
      [edit],
    );
    expect(fitted).toMatchObject({
      width: 28,
      height: 21,
      frames: [2, 4, 6, 8, 10, 12, 14, 16],
    });
    const model = videoFramesEdit({
      field: (part) =>
        (
          ({
            start_frame: 0,
            frame_count: 0,
            fps: 0,
            width: 0,
            height: 0,
          }) as Record<string, number>
        )[part],
      choice: (id) => (id === "fit_to" ? "Wan" : "every-frame"),
      params: { fit_rules: { Wan: [8, 4, 1] } },
    })!;
    const wan = applyMediaEdits(
      { width: 1920, height: 1080, frameCount: 50, fps: 10 },
      [model],
    );
    expect(wan).toMatchObject({ width: 1920, height: 1080 });
    expect(typeof wan === "string" ? undefined : wan.frames).toEqual(
      Array.from({ length: 49 }, (_, index) => index),
    );
    expect(
      applyMediaEdits({ width: 28, height: 20, frameCount: 2, fps: 10 }, [
        { ...edit, start: 0, count: 0 },
      ]),
    ).toBe("The video has too few frames for this rule.");
  });

  it.each(["MASK", "LATENT"])(
    "uses completed %s selection sizes outside the full-run closure and rejects edited region bodies",
    async (type) => {
      vi.stubGlobal("location", { protocol: "http:", host: "test" });
      const app = createWorkflowApp(null);
      try {
        const backend = app.backends.get()[0]!;
        const mask = { kind: "concrete" as const, types: [type] };
        const masks = { kind: "list" as const, element: mask };
        backend.registry.set(
          buildDinksterRegistry(backend.id, {
            schemaVersion: 2,
            dinkster: {
              version: "test",
              schemaWire: 2,
              graphFeatures: ["regions"],
            },
            nodes: {
              Source: {
                nodeType: "Source",
                outputNode: true,
                body: [{ kind: "output", id: "masks", type: masks }],
              },
              Pass: {
                nodeType: "Pass",
                body: [
                  { kind: "input", id: "mask", required: true, type: mask },
                  {
                    kind: "input",
                    id: "amount",
                    type: { kind: "concrete", types: ["INT"] },
                    default: 1,
                  },
                  { kind: "output", id: "mask", type: mask },
                ],
              },
              Read: {
                nodeType: "Read",
                body: [
                  { kind: "input", id: "list", required: true, type: masks },
                  {
                    kind: "input",
                    id: "amount",
                    type: { kind: "concrete", types: ["INT"] },
                    default: 1,
                  },
                ],
              },
            },
          }),
        );
        expect(backend.registry.get()!.diagnostics).toEqual([]);
        expect(
          await app.openDocument(
            {
              format: "dinkster-workflow",
              formatVersion: 1,
              lineage: "held-selection-sizes",
              root: "g0",
              graphs: {
                g0: {
                  id: "g0",
                  name: "root",
                  nextOrdinal: 3,
                  nets: {},
                  reroutes: {},
                  nodes: {
                    source: { id: "source", type: "Source", values: {} },
                    each: {
                      id: "each",
                      type: "#body",
                      values: {},
                      region: {
                        kind: "map",
                        elementPorts: ["item"],
                        outputRoles: { result: { kind: "gather" } },
                      },
                    },
                    read: { id: "read", type: "Read", values: {} },
                  },
                  links: {
                    a: {
                      id: "a",
                      from: { node: "source", port: "masks" },
                      to: { node: "each", port: "item" },
                    },
                    b: {
                      id: "b",
                      from: { node: "each", port: "result" },
                      to: { node: "read", port: "list" },
                    },
                  },
                },
                body: {
                  id: "body",
                  name: "each mask",
                  nextOrdinal: 1,
                  nets: {},
                  reroutes: {},
                  links: {},
                  nodes: { pass: { id: "pass", type: "Pass", values: {} } },
                  boundary: {
                    body: [
                      {
                        kind: "input",
                        id: "item",
                        binds: { kind: "port", node: "pass", port: "mask" },
                      },
                      {
                        kind: "output",
                        id: "result",
                        binds: { kind: "port", node: "pass", port: "mask" },
                      },
                    ],
                  },
                },
              },
              view: { graphs: {} },
            },
            "Held mask selection",
          ),
        ).toEqual([]);
        const tab = app.activeTab()!;
        const run = app.compileTab(tab, {
          kind: "partial",
          targets: [
            { instancePath: [asNodeId("each")], node: asNodeId("pass") },
          ],
        });
        if (!run?.ok) throw new Error(JSON.stringify(run));
        const ref = {
          connection: backend.id,
          prompt: asPromptId("mask-selection"),
        };
        app.registerRun(tab, ref, run.artifact);
        app.store.apply({
          kind: "nodeOutput",
          execution: ref,
          timestamp: 1,
          runtimeNodeId: "each",
          output: {
            result: {
              typeId: `list<${type}>`,
              fingerprint: "masks",
              length: 2,
              elements: [
                {
                  typeId: type,
                  fingerprint: "first",
                  meta: {
                    shape: type === "MASK" ? [1, 29, 13] : [1, 4, 29, 13],
                  },
                },
                {
                  typeId: type,
                  fingerprint: "second",
                  meta: {
                    shape: type === "MASK" ? [1, 17, 11] : [1, 4, 3, 17, 11],
                  },
                },
              ],
            },
          },
        });
        app.store.apply({ kind: "completed", execution: ref, timestamp: 2 });
        expect(app.inputFactsForTab(tab, "g0", "read", "list")).toEqual({
          kind: type === "MASK" ? "mask" : "latent",
          sizes: ["13 x 29", "11 x 17"],
        });
        tab.store.dispatch({
          command: "node.setValue",
          params: {
            graphId: "g0",
            nodeId: "read",
            inputId: "amount",
            value: 3,
          },
        });
        expect(app.inputFactsForTab(tab, "g0", "read", "list")).toEqual({
          kind: type === "MASK" ? "mask" : "latent",
          sizes: ["13 x 29", "11 x 17"],
        });
        tab.store.dispatch({
          command: "node.setValue",
          params: {
            graphId: "body",
            nodeId: "pass",
            inputId: "amount",
            value: 2,
          },
        });
        expect(app.inputFactsForTab(tab, "g0", "read", "list")).toBeUndefined();
      } finally {
        app.dispose();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
      }
    },
  );

  it("reads media sizes in list order without claiming incomplete metadata is complete", () => {
    const first = { typeId: "IMAGE", meta: { shape: [3, 404, 312, 3] } };
    const second = { typeId: "IMAGE", meta: { shape: [1, 512, 512, 4] } };
    expect(pictureDescriptorFacts(first)).toEqual({
      kind: "image",
      frames: 3,
      width: 312,
      height: 404,
      sizes: ["312 x 404"],
    });
    expect(
      pictureDescriptorFacts({ typeId: "MASK", meta: { shape: [7, 29, 13] } }),
    ).toEqual({
      kind: "mask",
      frames: 7,
      width: 13,
      height: 29,
      sizes: ["13 x 29"],
    });
    const list = {
      typeId: "list<IMAGE>",
      length: 2,
      elements: [first, second],
    };
    expect(pictureDescriptorFacts(list)).toEqual({
      kind: "image",
      sizes: ["312 x 404", "512 x 512"],
    });
    expect(
      pictureDescriptorFacts({ ...list, elementsTruncated: true }),
    ).toBeUndefined();
    expect(pictureDescriptorFacts({ ...list, length: 3 })).toBeUndefined();
    expect(
      pictureDescriptorFacts({ ...list, typeId: "list<MASK>" }),
    ).toBeUndefined();
    expect(
      pictureDescriptorFacts({
        typeId: "LATENT",
        meta: { shape: [2, 16, 64, 96] },
      }),
    ).toEqual({ kind: "latent", width: 96, height: 64, sizes: ["96 x 64"] });
    expect(
      pictureDescriptorFacts({ typeId: "LATENT", meta: {} }),
    ).toBeUndefined();
    expect(
      pictureDescriptorFacts({
        typeId: "LATENT",
        meta: { shape: [2, 64, 96] },
      }),
    ).toBeUndefined();
    const held = (kind: string | undefined, axis: number, shape: number[]) =>
      pictureDescriptorFacts({
        typeId: "LATENT",
        meta: {
          shape,
          description: { kind, temporal: { axis, first: 1, stride: 4 } },
        },
      });
    const clips = held("video", 2, [5, 16, 3, 64, 96]);
    expect(clips).toMatchObject({
      clipCount: 5,
      kind: "latent",
      sizes: ["96 x 64"],
    });
    expect(held("video", 0, [5, 16, 64, 96])).toMatchObject({ clipCount: 1 });
    expect(held("video", 0, [0, 16, 64, 96])).toMatchObject({ clipCount: 0 });
    expect(held("video", 2, [0, 16, 3, 64, 96])).toMatchObject({
      clipCount: 0,
    });
    for (const kind of ["picture", "audio", "layers", undefined]) {
      expect(held(kind, 2, [5, 16, 3, 64, 96])).not.toHaveProperty("clipCount");
    }
    for (const axis of [-1, 5, 1.5])
      expect(held("video", axis, [5, 16, 3, 64, 96])).not.toHaveProperty(
        "clipCount",
      );
    const spatial = {
      kind: "latent",
      width: 96,
      height: 64,
      sizes: ["96 x 64"],
    };
    const latent = (description: unknown, shape = [2, 16, 5, 64, 96]) => ({
      typeId: "LATENT",
      meta: { shape, description },
    });
    const packed = pictureDescriptorFacts(
      latent({ kind: "video", temporal: { axis: 2, sizes: [1, 4, 0, 3, 0] } }),
    );
    expect(packed).toEqual({
      ...spatial,
      frames: 8,
      frameSizes: [1, 4, 0, 3, 0],
      clipCount: 2,
    });
    expect(
      pictureDescriptorFacts(
        latent({ kind: "video", temporal: { axis: 2, first: 1, stride: 4 } }),
      ),
    ).toEqual({
      ...spatial,
      frames: 17,
      frameSizes: [1, 4, 4, 4, 4],
      clipCount: 2,
    });
    expect(
      pictureDescriptorFacts(
        latent({ kind: "video", temporal: { axis: 0, sizes: [2, 5] } }),
      ),
    ).toEqual({ ...spatial, frames: 7, frameSizes: [2, 5], clipCount: 1 });
    for (const description of [
      undefined,
      { kind: "picture" },
      { kind: "audio", temporal: { axis: 2, first: 1, stride: 4 } },
      { kind: "video", temporal: { axis: 2, sizes: [1, 4] } },
      { kind: "video", temporal: { axis: 5, first: 1, stride: 4 } },
      {
        kind: "video",
        temporal: { axis: 2, sizes: [-1, 4, 0, 3, 0], first: 1, stride: 4 },
      },
    ]) {
      const facts = pictureDescriptorFacts(latent(description));
      expect(facts).toMatchObject(spatial);
      expect(facts).not.toHaveProperty("frames");
      expect(facts).not.toHaveProperty("frameSizes");
    }
    const { schemas, diagnostics } = parseDinksterNodes({
      schemaVersion: 2,
      nodes: {
        Readout: {
          nodeType: "Readout",
          body: [
            {
              kind: "input",
              id: "latent",
              type: { kind: "concrete", types: ["LATENT"] },
            },
            {
              kind: "note",
              id: "range",
              text: {
                formula:
                  'str(sum([frame_sizes(latent)[i] for i in range(2)])) + " / " + str(frames(latent))',
              },
            },
            {
              kind: "note",
              id: "second",
              text: {
                formula:
                  'str(max(0, clip_count(latent) - 2)) + " clips in second"',
              },
            },
          ],
        },
      },
    });
    expect(diagnostics).toEqual([]);
    const node = { id: asNodeId("readout"), type: "Readout", values: {} };
    const elab = elaborateInterface(
      schemas.get("Readout")!,
      node,
      { isInputConnected: () => true, isOutputConnected: () => false },
      { inputFacts: () => packed },
    );
    expect(elab.items.find((item) => item.kind === "note")).toMatchObject({
      kind: "note",
      text: "5 / 8",
    });
    const clipReadout = elaborateInterface(
      schemas.get("Readout")!,
      { id: asNodeId("clips"), values: {} },
      { isInputConnected: () => true, isOutputConnected: () => false },
      { inputFacts: () => clips },
    );
    expect(
      clipReadout.items.find(
        (item) => item.kind === "note" && item.id === "second",
      ),
    ).toMatchObject({ kind: "note", text: "3 clips in second" });
  });

  it("keeps the frames and the part of each frame that a run keeps", () => {
    // 12 frames at 4 fps. Trim 0.5 s for 2 s, then 0.25 s for 1 s: a run adds
    // the starts and replaces the length, keeping times 0.75 to 1.75, frames
    // 3 to 6. Three evenly spaced of those four are positions 0, 2 (1.5 rounds
    // to even) and 3.
    // Edges in percent of 10 x 8 keep x 1..8 and y 2..8; a multiple of 4
    // shrinks that toward its middle to x 2..6 and y 3..7 (the same numbers
    // are checked against the Crop node in dinkster-nodes), and the engine
    // moves a video cut's corner to even pixels: y 2..6. The second crop
    // keeps the right half of that, 2 px from x 4.
    const edited = applyMediaEdits(
      { width: 10, height: 8, duration: 3, fps: 4 },
      [
        { kind: "trim", unit: "time", start: 0.5, length: 2 },
        { kind: "trim", unit: "time", start: 0.25, length: 1 },
        {
          kind: "frames",
          start: 0,
          count: 0,
          pick: { kind: "evenly-spaced", count: 3 },
          fps: 0,
          width: 0,
          height: 0,
        },
        {
          kind: "crop",
          setBy: "edges",
          unit: "percent",
          numbers: [10, 25, 20, 0],
          multipleOf: 4,
        },
        {
          kind: "crop",
          setBy: "rectangle",
          unit: "pixels",
          numbers: [2, 0, 2, 4],
          multipleOf: 1,
        },
      ],
    );
    expect(edited).toEqual({
      width: 2,
      height: 4,
      box: { x: 4, y: 2, width: 2, height: 4 },
      frames: [3, 5, 6],
      fps: 3,
      videoEdits: [
        { trim: { start_time: 0.5, duration: 2 } },
        { trim: { start_time: 0.25, duration: 1 } },
        {
          frames: {
            start_frame: 0,
            frame_count: 0,
            pick: { kind: "evenly-spaced", count: 3 },
            fps: 0,
          },
        },
        { crop: { x: 2, y: 2, width: 4, height: 4 } },
        { crop: { x: 2, y: 0, width: 2, height: 4 } },
      ],
    });
    // Python round(i * 7 / 3) and length // 2, as ComfyUI's Sample Video Frame picks.
    expect(pickFrames(8, { kind: "evenly-spaced", count: 4 })).toEqual([
      0, 2, 5, 7,
    ]);
    expect(pickFrames(8, { kind: "evenly-spaced", count: 1 })).toEqual([4]);
    // Printed by NumPy: sorted(RandomState(seed % (2**32 - 1)).choice(n, count, replace=False)).
    expect(pickFrames(8, { kind: "random", count: 3, seed: 11 })).toEqual([
      2, 4, 6,
    ]);
    expect(
      pickFrames(10, { kind: "random", count: 4, seed: 2 ** 32 - 1 + 7 }),
    ).toEqual([0, 2, 5, 8]);
    expect(
      pickFrames(1000, { kind: "random", count: 5, seed: 123456789 }),
    ).toEqual([526, 692, 731, 863, 947]);
    // Trim Video turns frames into time and a later trim works within what
    // the earlier kept; a start past the end keeps the last frame. A video
    // cut at 1,1 of 5 x 3 moves to 0,0 and evens to 4 x 2.
    const clip = { width: 10, height: 8, frameCount: 12, fps: 6 };
    const nth = {
      kind: "frames",
      start: 1,
      count: 3,
      pick: { kind: "every-nth", nth: 2 },
      fps: 0,
      width: 0,
      height: 0,
    } as const;
    expect(applyMediaEdits(clip, [nth])).toMatchObject({
      frames: [1, 3, 5],
      fps: 3,
    });
    expect(applyMediaEdits(clip, [{ ...nth, fps: 3 }])).toMatchObject({
      frames: [2, 6, 10],
      fps: 1.5,
    });
    expect(
      applyMediaEdits(clip, [{ ...nth, start: 2, count: 6 }]),
    ).toMatchObject({ frames: [2, 4, 6, 8, 10] });
    expect(
      applyMediaEdits(clip, [{ ...nth, width: 6, height: 8 }]),
    ).toMatchObject({
      width: 6,
      height: 8,
      box: { x: 2, y: 0, width: 6, height: 8 },
    });
    expect(applyMediaEdits(clip, [{ ...nth, width: 20 }])).toMatchObject({
      width: 20,
      height: 16,
      box: { x: 0, y: 0, width: 10, height: 8 },
    });
    expect(applyMediaEdits(clip, [{ ...nth, height: 16 }])).toMatchObject({
      width: 20,
      height: 16,
      box: { x: 0, y: 0, width: 10, height: 8 },
    });
    const frames = (start: number, length: number) =>
      ({ kind: "trim", unit: "frames", start, length }) as const;
    expect(applyMediaEdits(clip, [frames(20, 1)])).toMatchObject({
      frames: [11],
    });
    expect(
      applyMediaEdits(clip, [
        frames(2, 2),
        { kind: "trim", unit: "time", start: 0, length: 1 },
      ]),
    ).toMatchObject({ frames: [2, 3] });
    expect(applyMediaEdits(clip, [frames(2, 2), frames(1, 0)])).toMatchObject({
      frames: [3],
    });
    // 0.2 s at 6 fps counts as one frame, so frame 1 past it moves back to frame 0 of the window.
    expect(
      applyMediaEdits(clip, [
        { kind: "trim", unit: "time", start: 0.15, length: 0.2 },
        frames(1, 1),
      ]),
    ).toMatchObject({ frames: [1] });
    // A start before 0 counts from the end; uneven frame timing leaves a trim to the run.
    expect(
      applyMediaEdits(clip, [
        { kind: "trim", unit: "time", start: -0.5, length: 0 },
      ]),
    ).toMatchObject({ frames: [9, 10, 11] });
    expect(
      applyMediaEdits({ ...clip, unevenFrames: 3 }, [frames(1, 1)]),
    ).toMatch(/only a run knows/);
    // A trim at its defaults (start 0, keep the rest) changes nothing.
    expect(
      applyMediaEdits(clip, [
        frames(2, 2),
        { kind: "trim", unit: "time", start: 0, length: 0 },
      ]),
    ).toMatchObject({ frames: [2, 3] });
    expect(
      applyMediaEdits(clip, [
        {
          kind: "crop",
          setBy: "rectangle",
          unit: "pixels",
          numbers: [1, 1, 5, 3],
          multipleOf: 1,
        },
      ]),
    ).toMatchObject({
      width: 4,
      height: 2,
      box: { x: 0, y: 0, width: 4, height: 2 },
    });
    expect(
      applyMediaEdits({ width: 10, height: 8 }, [
        {
          kind: "crop",
          setBy: "edges",
          unit: "percent",
          numbers: [60, 0, 50, 0],
          multipleOf: 1,
        },
      ]),
    ).toBe("the crop keeps nothing of the 10 x 8 picture");
  });

  it("adds the edit of the node that holds the file when its option is on, without following the file as a wire", () => {
    const dispose = registerMediaPassThrough("TEST_WINDOW", {
      source: "video",
      edit: ({ field }) => ({
        kind: "frames",
        start: field("start") as number,
        count: 0,
        pick: { kind: "every-nth", nth: 1 },
        fps: 0,
        width: 0,
        height: 0,
      }),
    });
    const loader = {
      type: "Loader",
      displayName: "Loader",
      category: "test",
      source: "v3",
      isOutputNode: false,
      body: [
        {
          kind: "input",
          id: "file",
          type: { kind: "concrete", name: "core.ASSET" },
          optional: false,
          widget: { widgetType: "ASSET", options: {}, default: null },
        },
        {
          kind: "choice",
          id: "frames",
          required: true,
          shared: [],
          default: "off",
          options: [
            { key: "off", rows: [] },
            {
              key: "on",
              rows: [
                {
                  kind: "input",
                  id: "start",
                  type: { kind: "concrete", name: "INT" },
                  optional: false,
                  widget: { widgetType: "INT", options: {}, default: 2 },
                },
                {
                  kind: "editor",
                  id: "window",
                  widget: {
                    widgetType: "TEST_WINDOW",
                    options: {},
                    reads: { video: "file" },
                    writes: { start: "start" },
                  },
                },
                {
                  kind: "output",
                  id: "images",
                  type: { kind: "concrete", name: "IMAGE" },
                },
                {
                  kind: "output",
                  id: "fps",
                  type: { kind: "concrete", name: "FLOAT" },
                },
              ],
            },
          ],
        },
        {
          kind: "output",
          id: "video",
          type: { kind: "concrete", name: "VIDEO" },
          represents: { input: "file", rendition: "video" },
        },
      ],
    } as unknown as NodeSchema;
    const reader = {
      type: "Reader",
      displayName: "Reader",
      category: "test",
      source: "v3",
      isOutputNode: true,
      body: [
        {
          kind: "input",
          id: "video",
          type: { kind: "concrete", name: "VIDEO" },
          optional: false,
        },
      ],
    } as unknown as NodeSchema;
    const asset = {
      digest: "blake3:" + "0".repeat(64),
      name: "clip.mp4",
      size: 1,
      mediaType: "video/mp4",
      virtualPath: "clip.mp4",
    };
    const graph = (frames: string) =>
      ({
        id: "g0",
        name: "root",
        nets: {},
        reroutes: {},
        nextOrdinal: 3,
        nodes: {
          load: {
            id: "load",
            type: "Loader",
            values: { file: asset, "frames.start": 5 },
            dynamic: { frames: { selected: frames } },
          },
          read: { id: "read", type: "Reader", values: {} },
        },
        links: {
          l: {
            id: "l",
            from: { node: asNodeId("load"), port: asPortId("video") },
            to: { node: asNodeId("read"), port: asPortId("video") },
          },
        },
      }) as unknown as GraphDef;
    const int = (id: string, value: number) => ({
      kind: "input",
      id,
      type: { kind: "concrete", name: "INT" },
      optional: false,
      widget: { widgetType: "INT", options: {}, default: value },
    });
    const cropper = {
      type: "Cropper",
      displayName: "Cropper",
      category: "test",
      source: "v3",
      isOutputNode: false,
      body: [
        {
          kind: "input",
          id: "input",
          type: { kind: "concrete", name: "VIDEO" },
          optional: false,
        },
        {
          kind: "input",
          id: "unit",
          type: { kind: "concrete", name: "COMBO" },
          optional: false,
          widget: {
            widgetType: "COMBO",
            options: { options: ["pixels", "percent"] },
            default: "pixels",
          },
        },
        int("left", 2),
        int("top", 0),
        int("right", 0),
        int("bottom", 0),
        int("multiple_of", 1),
        {
          kind: "editor",
          id: "picture",
          widget: {
            widgetType: "CROP",
            options: {},
            reads: { input: "input" },
            writes: {
              unit: "unit",
              left: "left",
              top: "top",
              right: "right",
              bottom: "bottom",
              multiple_of: "multiple_of",
            },
          },
        },
        {
          kind: "output",
          id: "video",
          type: { kind: "concrete", name: "VIDEO" },
        },
      ],
    } as unknown as NodeSchema;
    const picker = {
      type: "Picker",
      displayName: "Picker",
      category: "test",
      source: "v3",
      isOutputNode: false,
      body: [
        {
          kind: "output",
          id: "unit",
          type: { kind: "concrete", name: "COMBO" },
        },
      ],
    } as unknown as NodeSchema;
    const resolve = (type: string) =>
      (
        ({
          Loader: loader,
          Reader: reader,
          Cropper: cropper,
          Picker: picker,
        }) as Record<string, NodeSchema>
      )[type];
    try {
      expect(
        mediaBeforeRun(graph("on"), resolve, {
          nodeId: "read",
          inputId: "video",
        }),
      ).toEqual({
        asset,
        rendition: "video",
        edits: [
          {
            kind: "frames",
            start: 5,
            count: 0,
            pick: { kind: "every-nth", nth: 1 },
            fps: 0,
            width: 0,
            height: 0,
          },
        ],
      });
      expect(
        mediaBeforeRun(graph("on"), resolve, {
          nodeId: "load",
          outputId: "video",
        }),
      ).toEqual({
        asset,
        rendition: "video",
        edits: [
          {
            kind: "frames",
            start: 5,
            count: 0,
            pick: { kind: "every-nth", nth: 1 },
            fps: 0,
            width: 0,
            height: 0,
          },
        ],
      });
      expect(
        mediaBeforeRun(graph("off"), resolve, {
          nodeId: "read",
          inputId: "video",
        }),
      ).toEqual({ asset, rendition: "video", edits: [] });
      const fromOutput = (frames: string, port: string) => ({
        ...graph(frames),
        links: {
          l: {
            ...graph(frames).links["l"]!,
            from: { node: asNodeId("load"), port: asPortId(port) },
          },
        },
      });
      const fromFile = {
        ...graph("on"),
        links: {
          l: {
            ...graph("on").links["l"]!,
            from: { node: asNodeId("load"), tap: asPortId("file") },
          },
        },
      } as unknown as GraphDef;
      expect(
        mediaBeforeRun(fromFile, resolve, { nodeId: "read", inputId: "video" }),
      ).toEqual({ asset, rendition: "video", edits: [] });
      expect(
        mediaBeforeRun(fromOutput("on", "frames.images"), resolve, {
          nodeId: "read",
          inputId: "video",
        }),
      ).toEqual({
        asset,
        rendition: "video",
        edits: [
          {
            kind: "frames",
            start: 5,
            count: 0,
            pick: { kind: "every-nth", nth: 1 },
            fps: 0,
            width: 0,
            height: 0,
          },
        ],
      });
      expect(
        mediaBeforeRun(fromOutput("off", "frames.images"), resolve, {
          nodeId: "read",
          inputId: "video",
        }),
      ).toBeUndefined();
      expect(
        mediaBeforeRun(fromOutput("on", "frames.fps"), resolve, {
          nodeId: "read",
          inputId: "video",
        }),
      ).toBeUndefined();
      // With nothing stored, the nested field reads its own default.
      const fresh = graph("on");
      delete (fresh.nodes["load"]!.values as Record<string, unknown>)[
        "frames.start"
      ];
      expect(
        mediaBeforeRun(fresh, resolve, { nodeId: "read", inputId: "video" })
          ?.edits,
      ).toEqual([
        {
          kind: "frames",
          start: 2,
          count: 0,
          pick: { kind: "every-nth", nth: 1 },
          fps: 0,
          width: 0,
          height: 0,
        },
      ]);
      // A unit wired from a node only a run works out leaves the crop unknown, not pixels.
      const cropped = (wired: boolean) =>
        ({
          ...graph("off"),
          nodes: {
            ...graph("off").nodes,
            crop: { id: "crop", type: "Cropper", values: {} },
            pick: { id: "pick", type: "Picker", values: {} },
          },
          links: {
            a: {
              id: "a",
              from: { node: asNodeId("load"), port: asPortId("video") },
              to: { node: asNodeId("crop"), port: asPortId("input") },
            },
            b: {
              id: "b",
              from: { node: asNodeId("crop"), port: asPortId("video") },
              to: { node: asNodeId("read"), port: asPortId("video") },
            },
            ...(wired
              ? {
                  c: {
                    id: "c",
                    from: { node: asNodeId("pick"), port: asPortId("unit") },
                    to: { node: asNodeId("crop"), port: asPortId("unit") },
                  },
                }
              : {}),
          },
        }) as unknown as GraphDef;
      expect(
        mediaBeforeRun(cropped(false), resolve, {
          nodeId: "read",
          inputId: "video",
        })?.edits,
      ).toEqual([
        {
          kind: "crop",
          setBy: "edges",
          unit: "pixels",
          numbers: [2, 0, 0, 0],
          multipleOf: 1,
        },
      ]);
      expect(
        mediaBeforeRun(cropped(true), resolve, {
          nodeId: "read",
          inputId: "video",
        }),
      ).toBeUndefined();
    } finally {
      dispose();
    }
  });
});
