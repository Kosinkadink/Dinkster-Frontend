import { describe, expect, it } from "vitest";
import {
  asConnectionId,
  messagePlainText,
  loadDocument,
  asGraphDefId,
  asLineageId,
  asLinkId,
  asNetId,
  asNodeId,
  asPortId,
  boundaryOf,
  occurrenceKey,
  asPromptId,
  compile,
  coreCommandRegistry,
  documentResolver,
  deriveBoundarySchema,
  DocumentStore,
  elaborateInterface,
  effectiveOccurrenceTopology,
  ruleProblemRefs,
  solveGraphTypes,
  DinksterNormalizer,
  diag,
  type NodeSchema,
  type WorkflowDocument,
} from "@dinkster/core";
import { outputRowKey } from "@dinkster/canvas";
import { ExecutionStore } from "@dinkster/client";
import {
  compilerProblemMessage,
  composeCanvasProblemDiagnostics,
  deriveNodeProblems,
  deriveProblemProjection,
  deriveProblemProjectionKept,
  executionProblemDiagnostics,
  groupNodeProblems,
  uniqueProblemDiagnostics,
  problemDisplay,
} from "../src/problem-display.js";
import { problemBoxLines, problemWireRemoval } from "../src/problem-box.js";
import "../src/locale.js";

const schema: NodeSchema = {
  type: "Sampler",
  displayName: "KSampler",
  category: "test",
  source: "v3",
  isOutputNode: false,
  body: [
    {
      kind: "input",
      id: "model",
      displayName: "Model input",
      type: { kind: "concrete", name: "MODEL" },
      optional: false,
    },
    {
      kind: "output",
      id: "image",
      displayName: "Generated image",
      type: { kind: "concrete", name: "IMAGE" },
    },
  ],
};

const document = (title?: string, lineage = "lineage"): WorkflowDocument => ({
  format: "dinkster-workflow",
  formatVersion: 1,
  lineage: asLineageId(lineage),
  root: asGraphDefId("g0"),
  graphs: {
    g0: {
      id: asGraphDefId("g0"),
      name: "root",
      links: {},
      nets: {},
      reroutes: {},
      nextOrdinal: 1,
      nodes: {
        "n5-a1b2": {
          id: asNodeId("n5-a1b2"),
          type: "Sampler",
          values: {},
          ...(title === undefined ? {} : { title }),
        },
        "n6-c3d4": {
          id: asNodeId("n6-c3d4"),
          type: "Sampler",
          title: "Other sampler",
          values: {},
        },
      },
    },
  },
  view: { graphs: {} },
});

const subgraphDocument = (): WorkflowDocument => {
  const base = document("Root sampler");
  return {
    ...base,
    graphs: {
      ...base.graphs,
      g0: {
        ...base.graphs.g0!,
        nodes: {
          ...base.graphs.g0!.nodes,
          instance: { id: asNodeId("instance"), type: "#inner", values: {} },
          nested: {
            id: asNodeId("nested"),
            type: "Sampler",
            title: "Root duplicate",
            values: {},
          },
        },
      },
      inner: {
        id: asGraphDefId("inner"),
        name: "inner",
        links: {},
        nets: {},
        reroutes: {},
        nextOrdinal: 1,
        nodes: {
          nested: {
            id: asNodeId("nested"),
            type: "Sampler",
            title: "Nested sampler",
            values: {},
          },
        },
      },
    },
  };
};

const registry = {
  resolve: (type: string) => (type === "Sampler" ? schema : undefined),
};
const diagnostic = (refs?: Parameters<typeof diag>[4]) =>
  diag(
    "error",
    "command",
    "link.connect",
    "link.connect: unknown port 'model'",
    refs,
  );

describe("problemDisplay", () => {
  it("names the drawn choice and option for an inactive wall pin, but not shared choices", () => {
    const crop: NodeSchema = {
      type: "Crop",
      displayName: "Crop",
      category: "test",
      source: "v3",
      isOutputNode: false,
      body: [
        {
          kind: "choice",
          id: "set_by",
          displayName: "set by",
          required: true,
          shared: [],
          options: [
            {
              key: "mask",
              rows: [
                {
                  kind: "input",
                  id: "mask",
                  type: { kind: "concrete", name: "MASK" },
                  optional: false,
                },
              ],
            },
            { key: "rect", label: "rectangle", rows: [] },
          ],
        },
      ],
    };
    for (const shared of [false, true]) {
      const graph: WorkflowDocument["graphs"][string] = {
        id: asGraphDefId("body"),
        name: "Crop body",
        nextOrdinal: 0,
        links: {},
        nets: {},
        reroutes: {},
        nodes: {
          crop: {
            id: asNodeId("crop"),
            type: "Crop",
            title: "Trim mask",
            values: {},
            dynamic: { set_by: { selected: "rect" } },
          },
          other: {
            id: asNodeId("other"),
            type: "Crop",
            title: "Other crop",
            values: {},
            dynamic: { set_by: { selected: "rect" } },
          },
        },
        boundary: {
          body: [
            {
              kind: "input",
              id: "mask",
              binds: {
                kind: "port",
                node: asNodeId("crop"),
                port: asPortId("set_by.mask"),
              },
              ...(shared
                ? {
                    alsoBinds: [
                      {
                        kind: "port" as const,
                        node: asNodeId("other"),
                        port: asPortId("set_by.mask"),
                      },
                    ],
                  }
                : {}),
            },
          ],
        },
      };
      const derived = deriveBoundarySchema(graph, () => crop);
      const elaborated = elaborateInterface(
        derived.schema!,
        { values: {} },
        {
          isInputConnected: () => true,
          isOutputConnected: () => false,
        },
      );
      const warning = elaborated.diagnostics.find(
        (entry) => entry.code === "boundary.branchInactive",
      )!;
      expect(
        messagePlainText(
          compilerProblemMessage(warning, undefined, undefined)!,
        ),
      ).toBe(
        shared
          ? "This pin is not part of the chosen option inside. Its wire is kept but passes no value."
          : "Not used while Trim mask's set by is rectangle. Its wire is kept but passes no value.",
      );
    }
  });

  it("cleans obsolete layout on open without hiding actionable workflow warnings or their node names", () => {
    const original = document("Image sampler");
    const saved = {
      ...original,
      graphs: {
        g0: { ...original.graphs.g0!, actorCursors: { a1b2: 6, c3d4: 7 } },
      },
      view: {
        graphs: {
          g0: {
            nodes: {
              "n5-a1b2": { position: { x: 40, y: 80 } },
              sink: { position: { x: 90, y: 30 } },
            },
            reroutes: { gone: { position: { x: 15, y: 25 } } },
            collapsedNets: ["gone"],
            guideNets: ["gone"],
          },
          absent: { nodes: {} },
        },
      },
    };
    const loaded = loadDocument(saved);
    expect(
      loaded.diagnostics.filter((entry) => entry.severity === "error"),
    ).toEqual([]);
    expect(loaded.document?.view.graphs).toEqual({
      g0: {
        nodes: { "n5-a1b2": { position: { x: 40, y: 80 } } },
        reroutes: {},
        collapsedNets: [],
        guideNets: [],
      },
    });
    expect(
      loaded.diagnostics.some(
        (entry) => entry.code === "doc.view.danglingNode",
      ),
    ).toBe(true);
    expect(saved.view.graphs.g0.nodes.sink).toEqual({
      position: { x: 90, y: 30 },
    });
    const imported = diag(
      "warning",
      "import",
      "import.link.slot",
      "link 7: node 5 has no input slot 9; dropped",
      {
        refs: [{ graphId: "g0", nodeId: "n5-a1b2" }],
      },
    );
    expect(
      uniqueProblemDiagnostics(
        [...loaded.diagnostics, imported],
        loaded.document,
      ),
    ).toEqual([imported]);
    expect(problemDisplay(imported, loaded.document, registry)).toBe(
      "A wire to an input this node no longer has was left out.",
    );
    expect(
      groupNodeProblems([imported], loaded.document!, "g0", []).map(
        (group) => group.nodeId,
      ),
    ).toEqual(["n5-a1b2"]);
    expect(
      loadDocument(JSON.parse(JSON.stringify(loaded.document))).diagnostics,
    ).toEqual([]);
  });

  it("explains why a repeating frame cannot run with an unknown collected type or bypass", () => {
    for (const mode of ["gather", "compact", "flatten", "bypass"] as const) {
      const doc: WorkflowDocument = {
        ...document(),
        root: asGraphDefId("root"),
        graphs: {
          root: {
            id: asGraphDefId("root"),
            name: "Root",
            nextOrdinal: 1,
            links: {},
            nets: {},
            reroutes: {},
            nodes: {
              loop: {
                id: asNodeId("loop"),
                type: "#body",
                values: { $times: 3 },
                ...(mode === "bypass" ? { mode: "bypassed" as const } : {}),
                region: {
                  kind: "repeat",
                  countPort: "$times",
                  outputRoles: {
                    result: { kind: mode === "bypass" ? "gather" : mode },
                  },
                },
              },
            },
          },
          body: {
            id: asGraphDefId("body"),
            name: "Make values",
            nextOrdinal: 1,
            links: {},
            nets: {},
            reroutes: {},
            nodes: { work: { id: asNodeId("work"), type: "Work", values: {} } },
            boundary: {
              body: [
                {
                  kind: "output",
                  id: "result",
                  displayName: "value",
                  binds: {
                    kind: "port",
                    node: asNodeId("work"),
                    port: asPortId("value"),
                  },
                },
              ],
            },
          },
        },
      };
      const work: NodeSchema = {
        type: "Work",
        displayName: "Make value",
        source: "v3",
        category: "test",
        isOutputNode: true,
        body: [
          {
            kind: "output",
            id: "value",
            type:
              mode === "flatten"
                ? {
                    kind: "list",
                    element: { kind: "variable", templateId: "T" },
                  }
                : { kind: "variable", templateId: "T" },
          },
        ],
      };
      const resolve = (type: string) => (type === work.type ? work : undefined);
      const result = compile({
        document: doc,
        revision: 0,
        resolve,
        scope: { kind: "full" },
        connection: asConnectionId("local"),
        schemaHash: "test",
        graphFeatures: ["regions"],
      });
      expect(result.ok).toBe(false);
      if (result.ok)
        throw new Error("An unknown collected type must refuse Run");
      const projection = deriveProblemProjection({
        diagnostics: result.diagnostics,
        document: doc,
        graphId: "root",
        instancePath: [],
        portSideOf: () => "output",
      });
      const lines = problemBoxLines(
        projection.nodes.loop!,
        [{ key: outputRowKey("result"), name: "value", field: false }],
        () => "",
        (line) =>
          compilerProblemMessage(line.diagnostic, doc, { resolve }) ??
          line.diagnostic.message,
      );
      if (mode === "bypass")
        expect(lines.map((line) => messagePlainText(line.message))).toContain(
          "A repeating frame cannot be bypassed. Mute it instead.",
        );
      else
        expect(
          lines.map(
            (line) =>
              `${line.rowName?.text}: ${messagePlainText(line.message)}`,
          ),
        ).toContain(
          "value: value has no type yet, so its items cannot be collected into a list.",
        );
    }
  });

  it("shows a missing subgraph output source once by its drawn names without compiler details", () => {
    const doc: WorkflowDocument = {
      ...document(),
      graphs: {
        g0: {
          id: asGraphDefId("g0"),
          name: "Root",
          nextOrdinal: 2,
          nets: {},
          reroutes: {},
          nodes: {
            instance: { id: asNodeId("instance"), type: "#inner", values: {} },
            sink: { id: asNodeId("sink"), type: "Sink", values: {} },
          },
          links: {
            delivery: {
              id: asLinkId("delivery"),
              from: {
                node: asNodeId("instance"),
                port: asPortId("stored_output"),
              },
              to: { node: asNodeId("sink"), port: asPortId("value") },
            },
          },
        },
        inner: {
          id: asGraphDefId("inner"),
          name: "Container",
          nextOrdinal: 1,
          links: {},
          nets: {},
          reroutes: {},
          nodes: {
            work: { id: asNodeId("work"), type: "StoredWork", values: {} },
          },
          boundary: {
            body: [
              {
                kind: "output",
                id: "stored_output",
                displayName: "Next value",
                binds: {
                  kind: "port",
                  node: asNodeId("work"),
                  port: asPortId("removed_output"),
                },
              },
            ],
          },
        },
      },
    };
    const type = { kind: "concrete", name: "FLOAT" } as const;
    const schemas: NodeSchema[] = [
      {
        type: "StoredWork",
        displayName: "Update value",
        category: "test",
        source: "v3",
        isOutputNode: false,
        body: [{ kind: "output", id: "available", type }],
      },
      {
        type: "Sink",
        displayName: "Result",
        category: "test",
        source: "v3",
        isOutputNode: true,
        body: [{ kind: "input", id: "value", type, optional: false }],
      },
    ];
    const resolve = (key: string) =>
      schemas.find((entry) => entry.type === key);
    const result = compile({
      document: doc,
      revision: 0,
      resolve,
      scope: { kind: "full" },
      connection: asConnectionId("local"),
      schemaHash: "test",
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("The missing source must refuse Run");
    expect(result.diagnostics.map((entry) => entry.severity)).toEqual([
      "warning",
      "error",
    ]);
    const unique = uniqueProblemDiagnostics(result.diagnostics, doc);
    expect(unique).toHaveLength(1);
    expect(unique[0]?.severity).toBe("error");
    expect(
      uniqueProblemDiagnostics([...result.diagnostics].reverse(), doc),
    ).toEqual(unique);
    expect(
      uniqueProblemDiagnostics(
        result.diagnostics.filter((entry) => entry.severity === "warning"),
        doc,
      ),
    ).toHaveLength(1);
    const groups = groupNodeProblems(result.diagnostics, doc, "g0", []);
    expect(groups.map((group) => group.nodeId)).toEqual(["instance"]);
    const lines = problemBoxLines(
      groups[0]!.lines,
      [
        {
          key: outputRowKey("stored_output"),
          name: "Next value",
          field: false,
        },
      ],
      () => "",
      (line) => compilerProblemMessage(line.diagnostic, doc, { resolve })!,
    );
    const text = lines
      .map((line) => `${line.rowName?.text}: ${messagePlainText(line.message)}`)
      .join("\n");
    expect(text).toBe(
      "Next value: Update value no longer has the output that fed it.",
    );
    expect(lines[0]!.message).toEqual([
      { kind: "node", text: "Update value" },
      " no longer has the output that fed it.",
    ]);
    expect(text).not.toMatch(
      /\[(?:inner|g0)|stored_output|removed_output|StoredWork|boundary|port/u,
    );
    expect(
      compilerProblemMessage(unique[0]!, doc, { resolve: () => undefined }),
    ).toEqual(["the output that fed it no longer exists."]);
    const other = diag(
      "warning",
      "compile",
      "compile.port.unknownInput",
      "[inner] no port 'stored_input' on 'StoredWork'",
      {
        refs: [{ graphId: "g0", nodeId: "sink" }],
      },
    );
    expect(problemDisplay(other, doc, { resolve })).toBe(
      "Something here may not work as it is.",
    );
    expect(
      problemDisplay({ ...other, severity: "error" }, doc, { resolve }),
    ).toBe("This cannot run as it is.");
    expect(
      compilerProblemMessage(
        { ...other, message: "The selected output receives nothing." },
        doc,
        { resolve },
      ),
    ).toBeUndefined();
    expect(
      uniqueProblemDiagnostics([...result.diagnostics, other], doc),
    ).toHaveLength(2);
    expect(unique[0]!.message).toContain(
      "no port 'removed_output' on 'StoredWork'",
    );

    const missing = structuredClone(doc);
    Object.assign(missing.graphs.inner!, { nodes: {} });
    Object.assign(missing.graphs, {
      independent: {
        ...missing.graphs.inner!,
        id: asGraphDefId("independent"),
      },
    });
    for (const [instance, definition] of [
      ["second", "inner"],
      ["unrelated", "independent"],
    ] as const) {
      Object.assign(missing.graphs.g0!.nodes, {
        [instance]: {
          id: asNodeId(instance),
          type: `#${definition}`,
          values: {},
        },
        [`${instance}-sink`]: {
          id: asNodeId(`${instance}-sink`),
          type: "Sink",
          values: {},
        },
      });
      Object.assign(missing.graphs.g0!.links, {
        [instance]: {
          id: asLinkId(instance),
          from: { node: asNodeId(instance), port: asPortId("stored_output") },
          to: { node: asNodeId(`${instance}-sink`), port: asPortId("value") },
        },
      });
    }
    const lost = compile({
      document: missing,
      revision: 1,
      resolve,
      scope: { kind: "full" },
      connection: asConnectionId("local"),
      schemaHash: "test",
    });
    const warnings = (
      lost.ok ? lost.artifact.diagnostics : lost.diagnostics
    ).filter((entry) => entry.code === "boundary.danglingNode");
    for (const title of ["Image stage", undefined]) {
      Object.assign(missing.graphs.g0!.nodes.instance!, { title });
      const run = compile({
        document: missing,
        revision: 1,
        resolve,
        scope: { kind: "full" },
        connection: asConnectionId("local"),
        schemaHash: "test",
        graphFeatures: ["absentInput"],
      });
      const skipped = (
        run.ok ? run.artifact.diagnostics : run.diagnostics
      ).find(
        (entry) =>
          entry.code === "compile.input.skipped" &&
          entry.anchor?.occurrence?.node === "sink",
      )!;
      const message =
        "Receives nothing because output 'Next value' on 'Container' no longer has a source, so this node is skipped in the run.";
      expect(skipped?.message).toBe(message);
      expect(problemDisplay(skipped, missing, { resolve })).toBe(message);
      const recorded = JSON.stringify(run);
      expect(uniqueProblemDiagnostics([skipped], missing)).toEqual([skipped]);
      const restored = structuredClone(missing);
      Object.assign(restored.graphs.inner!, { nodes: doc.graphs.inner!.nodes });
      expect(uniqueProblemDiagnostics([skipped], restored)).toEqual([]);
      expect(uniqueProblemDiagnostics([skipped], missing)).toEqual([skipped]);
      expect(JSON.stringify(run)).toBe(recorded);
    }
    Object.assign(missing.graphs.g0!.nodes.instance!, { title: undefined });
    const shared = groupNodeProblems(warnings, missing, "g0", []);
    expect(
      shared.map((group) => ({
        node: group.nodeId,
        places: group.places,
        count: group.lines.length,
      })),
    ).toEqual([
      { node: "instance", places: 2, count: 1 },
      { node: "unrelated", places: undefined, count: 1 },
    ]);
    const badges = deriveNodeProblems({
      document: missing,
      graphId: "g0",
      instancePath: [],
      diagnostics: warnings,
    });
    expect(Object.keys(badges)).toEqual(["instance", "second", "unrelated"]);
    const twoPins = structuredClone(missing);
    Object.assign(twoPins.graphs.inner!, {
      boundary: {
        body: [
          ...twoPins.graphs.inner!.boundary!.body,
          {
            kind: "input",
            id: "stored_input",
            binds: { kind: "port", node: "work", port: "removed_input" },
          },
        ],
      },
    });
    Object.assign(twoPins.graphs.g0!.nodes, {
      feed: { id: asNodeId("feed"), type: "StoredWork", values: {} },
    });
    Object.assign(twoPins.graphs.g0!.links, {
      feed: {
        id: asLinkId("feed"),
        from: { node: asNodeId("feed"), port: asPortId("available") },
        to: { node: asNodeId("instance"), port: asPortId("stored_input") },
      },
    });
    const paired = compile({
      document: twoPins,
      revision: 2,
      resolve,
      scope: { kind: "full" },
      connection: asConnectionId("local"),
      schemaHash: "two-pins",
    });
    const pairedDiagnostics = (
      paired.ok ? paired.artifact.diagnostics : paired.diagnostics
    ).filter((entry) => entry.code === "boundary.danglingNode");
    expect(
      groupNodeProblems(pairedDiagnostics, twoPins, "g0", []).flatMap((group) =>
        group.lines.map((line) => [group.nodeId, line.row]),
      ),
    ).toEqual([
      ["instance", outputRowKey("stored_output")],
      ["instance", "stored_input"],
      ["unrelated", outputRowKey("stored_output")],
    ]);
    for (const direction of ["input", "output"] as const) {
      const nested = structuredClone(missing);
      for (const id of ["inner", "independent"])
        Object.assign(nested.graphs[id]!, {
          boundary: {
            body: [
              {
                kind: direction,
                id: "stored",
                binds: { kind: "port", node: "work", port: "removed" },
              },
            ],
          },
        });
      Object.assign(nested.graphs, {
        middle: {
          id: asGraphDefId("middle"),
          name: "Wrapper",
          nextOrdinal: 2,
          links: {},
          nets: {},
          reroutes: {},
          nodes: {
            child: { id: asNodeId("child"), type: "#inner", values: {} },
          },
          boundary: {
            body: [
              {
                kind: direction,
                id: "exposed",
                binds: { kind: "port", node: "child", port: "stored" },
              },
            ],
          },
        },
      });
      Object.assign(nested.graphs.g0!.nodes, {
        feed: { id: asNodeId("feed"), type: "StoredWork", values: {} },
      });
      for (const instance of ["instance", "second"])
        Object.assign(nested.graphs.g0!.nodes[instance]!, { type: "#middle" });
      Object.assign(nested.graphs.g0!, {
        links: Object.fromEntries(
          ["instance", "second", "unrelated"].map((instance) => {
            const endpoint = {
              node: instance,
              port: instance === "unrelated" ? "stored" : "exposed",
            };
            return [
              instance,
              {
                id: instance,
                from:
                  direction === "input"
                    ? { node: "feed", port: "available" }
                    : endpoint,
                to:
                  direction === "input"
                    ? endpoint
                    : {
                        node:
                          instance === "instance" ? "sink" : `${instance}-sink`,
                        port: "value",
                      },
              },
            ];
          }),
        ),
      });
      const compiled = compile({
        document: nested,
        revision: 2,
        resolve,
        scope: { kind: "full" },
        connection: asConnectionId("local"),
        schemaHash: "nested",
      });
      const causes = (
        compiled.ok ? compiled.artifact.diagnostics : compiled.diagnostics
      ).filter((entry) => entry.code === "boundary.danglingNode");
      expect(
        groupNodeProblems(causes, nested, "g0", []).map((group) => ({
          node: group.nodeId,
          places: group.places,
          count: group.lines.length,
        })),
        direction,
      ).toEqual([
        { node: "child", places: 2, count: 1 },
        { node: "unrelated", places: undefined, count: 1 },
      ]);
      const projection = deriveProblemProjection({
        document: nested,
        graphId: "g0",
        instancePath: [],
        diagnostics: causes,
      });
      expect(
        Object.fromEntries(
          Object.entries(projection.nodes).map(([id, lines]) => [
            id,
            lines.length,
          ]),
        ),
        direction,
      ).toEqual({ instance: 1, second: 1, unrelated: 1 });
      expect(
        projection.rows["instance"]?.[
          direction === "output" ? outputRowKey("exposed") : "exposed"
        ],
        direction,
      ).toBe("warning");
      Object.assign(nested.graphs.g0!, {
        links: Object.fromEntries(
          Object.entries(nested.graphs.g0!.links).filter(
            ([id]) => id !== "second",
          ),
        ),
      });
      const child = causes.find((entry) =>
        entry.refs?.some(
          (ref) => ref.graphId === "middle" && ref.nodeId === "child",
        ),
      )!;
      const live = {
        ...child,
        anchor: {
          ...child.anchor,
          occurrence: {
            node: asNodeId("child"),
            instancePath: [asNodeId("second")],
          },
        },
      };
      const diagnostics = [...causes, live];
      expect(
        groupNodeProblems(diagnostics, nested, "g0", []).map((group) => ({
          node: group.nodeId,
          places: group.places,
        })),
      ).toEqual([
        { node: "child", places: undefined },
        { node: "unrelated", places: undefined },
      ]);
      expect(
        deriveProblemProjection({
          document: nested,
          graphId: "middle",
          instancePath: ["second"],
          diagnostics,
        }).nodes,
      ).toEqual({});
    }
  });

  it("names the nodes of a wire loop by their titles, never their stored ids", () => {
    const type = { kind: "concrete", name: "IMAGE" } as const;
    const step: NodeSchema = {
      type: "Step",
      displayName: "Invert image",
      category: "test",
      source: "v3",
      isOutputNode: true,
      body: [
        { kind: "input", id: "image", type, optional: false },
        { kind: "output", id: "image", type },
      ],
    };
    const resolve = (key: string) => (key === step.type ? step : undefined);
    const doc: WorkflowDocument = {
      ...document(),
      graphs: {
        g0: {
          id: asGraphDefId("g0"),
          name: "Root",
          nextOrdinal: 3,
          nets: {},
          reroutes: {},
          nodes: {
            a: {
              id: asNodeId("a"),
              type: "Step",
              title: "Brighten",
              values: {},
            },
            b: { id: asNodeId("b"), type: "Step", values: {} },
          },
          links: {
            ab: {
              id: asLinkId("ab"),
              from: { node: asNodeId("a"), port: asPortId("image") },
              to: { node: asNodeId("b"), port: asPortId("image") },
            },
            ba: {
              id: asLinkId("ba"),
              from: { node: asNodeId("b"), port: asPortId("image") },
              to: { node: asNodeId("a"), port: asPortId("image") },
            },
          },
        },
      },
    };
    const result = compile({
      document: doc,
      revision: 0,
      resolve,
      scope: { kind: "full" },
      connection: asConnectionId("local"),
      schemaHash: "test",
      graphFeatures: ["regions"],
    });
    if (result.ok) throw new Error("A wire loop must refuse Run");
    const cycle = result.diagnostics.find(
      (entry) => entry.code === "dinksterGraph.cycle",
    )!;
    const [group] = groupNodeProblems([cycle], doc, "g0", []);
    const other = group!.nodeId === "a" ? "Invert image" : "Brighten";
    const [line] = problemBoxLines(
      group!.lines,
      [],
      () => "",
      (entry) => compilerProblemMessage(entry.diagnostic, doc, { resolve })!,
    );
    expect(line!.message).toEqual([
      "Its wires loop back to it through ",
      { kind: "node", text: other },
      ".",
    ]);
    expect(cycle.message).not.toMatch(/\b[ab]\b/u);
  });

  it("says that no type is chosen when Run finds a required type choice empty", () => {
    const schemas: NodeSchema[] = [
      {
        type: "dev.features.slot",
        displayName: "Feature: Dynamic Slot",
        category: "test",
        source: "v3",
        isOutputNode: true,
        body: [
          {
            kind: "typeChoice",
            id: "source",
            required: true,
            rows: [],
            variants: [
              {
                key: "text",
                type: { kind: "concrete", name: "STRING" },
                rows: [],
              },
              {
                key: "integer",
                type: { kind: "concrete", name: "INT" },
                rows: [],
              },
            ],
          },
        ],
      },
    ];
    const resolve = (key: string) =>
      schemas.find((entry) => entry.type === key);
    const doc: WorkflowDocument = {
      ...document(),
      graphs: {
        g0: {
          id: asGraphDefId("g0"),
          name: "Root",
          nextOrdinal: 2,
          nets: {},
          reroutes: {},
          links: {},
          nodes: {
            slot: {
              id: asNodeId("slot"),
              type: "dev.features.slot",
              values: {},
              dynamic: { source: {} },
            },
          },
        },
      },
    };
    const result = compile({
      document: doc,
      revision: 0,
      resolve,
      scope: { kind: "full" },
      connection: asConnectionId("local"),
      schemaHash: "test",
    });
    if (result.ok)
      throw new Error("An empty required type choice must refuse Run");
    const missing = result.diagnostics.find(
      (entry) => entry.code === "prompt.missing_dynamic_choice",
    )!;
    expect(problemDisplay(missing, doc, { resolve })).toBe(
      "No type is chosen.",
    );
    // An optional type choice with a wire into it and no stored pick is the same problem.
    schemas.push({
      type: "Source",
      displayName: "Read value",
      category: "test",
      source: "v3",
      isOutputNode: false,
      body: [
        {
          kind: "output",
          id: "out",
          type: { kind: "concrete", name: "STRING" },
        },
      ],
    });
    (schemas[0]!.body[0] as { required: boolean }).required = false;
    const wired: WorkflowDocument = {
      ...doc,
      graphs: {
        g0: {
          ...doc.graphs.g0!,
          nodes: {
            ...doc.graphs.g0!.nodes,
            source: { id: asNodeId("source"), type: "Source", values: {} },
          },
          links: {
            l0: {
              id: asLinkId("l0"),
              from: { node: asNodeId("source"), port: asPortId("out") },
              to: { node: asNodeId("slot"), port: asPortId("source") },
            },
          },
        },
      },
    };
    const wiredResult = compile({
      document: wired,
      revision: 0,
      resolve,
      scope: { kind: "full" },
      connection: asConnectionId("local"),
      schemaHash: "test",
    });
    if (wiredResult.ok)
      throw new Error("A wired type choice without a pick must refuse Run");
    expect(
      wiredResult.diagnostics.map((entry) =>
        problemDisplay(entry, wired, { resolve }),
      ),
    ).toContain("No type is chosen.");
  });

  it("shows a subgraph row bound twice once, in words, when a wire through it cannot be followed", () => {
    const image = { kind: "concrete", name: "IMAGE" } as const;
    const schemas: NodeSchema[] = [
      {
        type: "Src",
        displayName: "Source",
        category: "test",
        source: "v3",
        isOutputNode: false,
        body: [{ kind: "output", id: "out", type: image }],
      },
      {
        type: "Sink",
        displayName: "Sink",
        category: "test",
        source: "v3",
        isOutputNode: true,
        body: [{ kind: "input", id: "in", type: image, optional: false }],
      },
    ];
    const resolve = (key: string) =>
      schemas.find((entry) => entry.type === key);
    const owner = { instancePath: [], node: asNodeId("a") };
    const binding = {
      kind: "port",
      node: asNodeId("sink"),
      port: asPortId("in"),
    } as const;
    const doc = {
      ...document(),
      root: asGraphDefId("root"),
      graphs: {
        root: {
          id: asGraphDefId("root"),
          name: "Root",
          nextOrdinal: 2,
          nets: {},
          reroutes: {},
          links: {},
          nodes: { a: { id: asNodeId("a"), type: "#body", values: {} } },
        },
        body: {
          id: asGraphDefId("body"),
          name: "Body",
          nextOrdinal: 3,
          nets: {},
          reroutes: {},
          links: {},
          nodes: {
            p2: { id: asNodeId("p2"), type: "Src", values: {} },
            sink: { id: asNodeId("sink"), type: "Sink", values: {} },
          },
          boundary: boundaryOf(
            [{ id: "in", binds: binding, alsoBinds: [binding] }],
            [],
          ),
        },
      },
      occurrenceTopologies: {
        [occurrenceKey(owner)]: {
          owner,
          bodyGraph: asGraphDefId("body"),
          nextOrdinal: 1,
          links: {
            bad: {
              id: "bad",
              from: {
                kind: "body",
                endpoint: { node: asNodeId("p2"), port: asPortId("out") },
              },
              to: {
                kind: "boundary",
                occurrence: owner,
                address: { port: asPortId("in") },
                route: [
                  { graph: asGraphDefId("body"), boundaryId: "in", binding },
                ],
              },
            },
          },
        },
      },
    } as unknown as WorkflowDocument;
    const result = compile({
      document: doc,
      revision: 1,
      resolve,
      scope: { kind: "full" },
      connection: asConnectionId("local"),
      schemaHash: "test",
    });
    if (result.ok)
      throw new Error("A route through a row bound twice must refuse Run");
    const shown = groupNodeProblems(
      result.diagnostics,
      doc,
      "root",
      [],
    ).flatMap((group) =>
      group.lines.map((line) =>
        problemDisplay(line.diagnostic, doc, { resolve }),
      ),
    );
    expect(shown).toEqual(["This row goes to the same place twice."]);
  });

  it("explains retained wires, unused saved fields and values that cannot be passed on without exposing stored node names", () => {
    const type = { kind: "concrete", name: "STRING" } as const;
    for (const scenario of [
      "input",
      "output",
      "output-many",
      "output-net",
      "field",
      "bypass",
      "known-secret-empty",
      "known-secret-saved",
      "tap-empty",
      "tap-secret",
    ] as const) {
      const secret =
        scenario.startsWith("known-secret") || scenario === "tap-secret";
      const known = scenario.startsWith("known-");
      const outputGone = scenario.startsWith("output");
      const many = scenario === "output-many" || scenario === "output-net";
      const schemas: NodeSchema[] = [
        {
          type: "StoredWork",
          displayName: "Update value",
          category: "test",
          source: "v3",
          isOutputNode: false,
          body: [
            {
              kind: "input",
              id: "current_value",
              displayName: "Saved value",
              type,
              optional: true,
              ...(secret ? { secret: true } : {}),
            },
            {
              kind: "output",
              id: "available",
              displayName: "Next value",
              type,
              ...(known ? { knownValue: { input: "current_value" } } : {}),
            },
          ],
        },
        {
          type: "Source",
          displayName: "Read value",
          category: "test",
          source: "v3",
          isOutputNode: false,
          body: [{ kind: "output", id: "out", type }],
        },
        {
          type: "Sink",
          displayName: "Result",
          category: "test",
          source: "v3",
          isOutputNode: true,
          body: [{ kind: "input", id: "value", type, optional: false }],
        },
      ];
      const resolve = (key: string) =>
        schemas.find((entry) => entry.type === key);
      const doc: WorkflowDocument = {
        ...document(),
        graphs: {
          g0: {
            id: asGraphDefId("g0"),
            name: "Root",
            nextOrdinal: 5,
            nets:
              scenario === "output-net"
                ? {
                    fanout: {
                      id: asNetId("fanout"),
                      name: "Fan out",
                      source: {
                        node: asNodeId("work"),
                        port: asPortId("old_output"),
                      },
                      sinks: [
                        { node: asNodeId("sink2"), port: asPortId("value") },
                      ],
                    },
                  }
                : {},
            reroutes: {},
            nodes: {
              work: {
                id: asNodeId("work"),
                type: "StoredWork",
                values:
                  scenario === "field"
                    ? { old_field: "unused" }
                    : scenario === "known-secret-saved"
                      ? { current_value: "fixture-only" }
                      : {},
                ...(scenario === "bypass" ? { mode: "bypassed" } : {}),
              },
              source: { id: asNodeId("source"), type: "Source", values: {} },
              sink: { id: asNodeId("sink"), type: "Sink", values: {} },
              ...(many
                ? {
                    sink2: { id: asNodeId("sink2"), type: "Sink", values: {} },
                    sink3: { id: asNodeId("sink3"), type: "Sink", values: {} },
                  }
                : {}),
            },
            links: {
              delivery: {
                id: asLinkId("delivery"),
                from: scenario.startsWith("tap-")
                  ? { node: asNodeId("work"), tap: asPortId("current_value") }
                  : {
                      node: asNodeId("work"),
                      port: asPortId(outputGone ? "old_output" : "available"),
                    },
                to: { node: asNodeId("sink"), port: asPortId("value") },
              },
              ...(scenario === "input"
                ? {
                    incoming: {
                      id: asLinkId("incoming"),
                      from: { node: asNodeId("source"), port: asPortId("out") },
                      to: {
                        node: asNodeId("work"),
                        port: asPortId("old_input"),
                      },
                    },
                  }
                : {}),
              ...(scenario === "output-many"
                ? {
                    second: {
                      id: asLinkId("second"),
                      from: {
                        node: asNodeId("work"),
                        port: asPortId("old_output"),
                      },
                      to: { node: asNodeId("sink2"), port: asPortId("value") },
                    },
                  }
                : {}),
              ...(many
                ? {
                    unrelated: {
                      id: asLinkId("unrelated"),
                      from: { node: asNodeId("source"), port: asPortId("out") },
                      to: { node: asNodeId("sink3"), port: asPortId("value") },
                    },
                  }
                : {}),
            },
          },
        },
      };
      const result = compile({
        document: doc,
        revision: 0,
        resolve,
        scope: { kind: "full" },
        connection: asConnectionId("local"),
        schemaHash: "test",
      });
      const diagnostics = result.ok
        ? result.artifact.diagnostics
        : result.diagnostics;
      const [code, expected, severity] =
        scenario === "input"
          ? [
              "compile.port.unknownInput",
              "It no longer has old_input. A wire is still connected to it.",
              "error",
            ]
          : outputGone
            ? [
                "compile.port.unknownOutput",
                `It no longer has old_output. ${many ? "2 wires are" : "A wire is"} still connected to it.`,
                "error",
              ]
            : scenario === "field"
              ? [
                  "compile.value.unknownInput",
                  "It no longer has old_field. Its saved value is not used.",
                  "warning",
                ]
              : scenario === "bypass"
                ? [
                    "compile.bypass.unrouted",
                    "It is bypassed, and no input can pass through to Next value.",
                    "warning",
                  ]
                : [
                    scenario === "tap-empty"
                      ? "compile.tap.novalue"
                      : scenario === "tap-secret"
                        ? "compile.tap.secret"
                        : "compile.knownValue.novalue",
                    `Saved value ${secret ? "holds a secret, and a secret is never passed on to another node." : "has no value to pass on."}`,
                    "error",
                  ];
      const diagnostic = diagnostics.find((entry) => entry.code === code);
      expect(diagnostic, scenario).toBeDefined();
      expect(diagnostic!.severity, scenario).toBe(severity);
      const groups = groupNodeProblems(diagnostics, doc, "g0", []);
      const lines = groups.flatMap((group) =>
        problemBoxLines(
          group.lines,
          [],
          () => "",
          (line) =>
            compilerProblemMessage(line.diagnostic, doc, { resolve }) ??
            line.diagnostic.message,
        ),
      );
      const line = lines.find(
        (entry) => entry.problem.diagnostic === diagnostic,
      );
      expect(messagePlainText(line!.message), scenario).toBe(expected);
      expect(problemDisplay(diagnostic!, doc, { resolve }), scenario).toBe(
        expected,
      );
      expect(messagePlainText(line!.message), scenario).not.toMatch(
        /\[|StoredWork|current_value|fixture-only/u,
      );
      if (scenario === "input")
        expect(line!.message, scenario).toContainEqual({
          kind: "input",
          text: "old_input",
        });
      if (outputGone)
        expect(line!.message, scenario).toContainEqual({
          kind: "output",
          text: "old_output",
        });
      expect(diagnostic!.message).not.toBe(expected);
      const removal = problemWireRemoval(doc, resolve, diagnostic!);
      if (scenario === "input" || outputGone || scenario === "tap-secret") {
        expect(removal?.count, scenario).toBe(many ? 2 : 1);
        const store = new DocumentStore(doc, coreCommandRegistry([], resolve));
        expect(store.dispatch(removal!.invocation).ok, scenario).toBe(true);
        expect(
          Object.keys(store.doc.graphs.g0!.links).sort(),
          scenario,
        ).toEqual(
          scenario === "input" ? ["delivery"] : many ? ["unrelated"] : [],
        );
        expect(store.doc.graphs.g0!.nodes, scenario).toEqual(
          doc.graphs.g0!.nodes,
        );
        if (scenario === "output-net")
          expect(store.doc.graphs.g0!.nets.fanout!.sinks).toEqual([]);
        expect(
          problemWireRemoval(store.doc, resolve, diagnostic!),
          scenario,
        ).toBeUndefined();
        expect(store.undo(), scenario).toBe(true);
        expect(store.doc, scenario).toEqual(doc);

        const nested: WorkflowDocument = {
          ...doc,
          root: asGraphDefId("root"),
          graphs: {
            ...doc.graphs,
            root: {
              id: asGraphDefId("root"),
              name: "Root",
              nextOrdinal: 3,
              nodes: {
                first: { id: asNodeId("first"), type: "#g0", values: {} },
                second: { id: asNodeId("second"), type: "#g0", values: {} },
              },
              links: {},
              nets: {},
              reroutes: {},
            },
            g0: { ...doc.graphs.g0!, boundary: { body: [] } },
          },
        };
        const first = {
          instancePath: [asNodeId("first")],
          node: asNodeId("work"),
        };
        const nestedDiagnostic = {
          ...diagnostic!,
          anchor: { occurrence: first },
        };
        const local = problemWireRemoval(nested, resolve, nestedDiagnostic);
        expect(local?.count, scenario).toBe(many ? 2 : 1);
        const localStore = new DocumentStore(
          nested,
          coreCommandRegistry([], resolve),
        );
        expect(localStore.dispatch(local!.invocation), scenario).toMatchObject({
          ok: true,
        });
        expect(localStore.doc.graphs, scenario).toEqual(nested.graphs);
        expect(
          problemWireRemoval(localStore.doc, resolve, nestedDiagnostic),
          scenario,
        ).toBeUndefined();
        expect(
          problemWireRemoval(localStore.doc, resolve, {
            ...nestedDiagnostic,
            anchor: {
              occurrence: { ...first, instancePath: [asNodeId("second")] },
            },
          })?.count,
          scenario,
        ).toBe(many ? 2 : 1);
        expect(
          effectiveOccurrenceTopology(localStore.doc, resolve, {
            instancePath: [],
            node: asNodeId("first"),
          }).links.length,
          scenario,
        ).toBe(
          Object.keys(doc.graphs.g0!.links).length +
            (scenario === "output-net" ? 1 : 0) -
            (many ? 2 : 1),
        );
        expect(localStore.undo(), scenario).toBe(true);
        expect(localStore.doc, scenario).toEqual(nested);
      } else expect(removal, scenario).toBeUndefined();
      if (scenario === "input" || outputGone) {
        const live = solveGraphTypes(doc.graphs.g0!, resolve).diagnostics;
        expect(live.some((entry) => entry.code === "solve.portMissing")).toBe(
          true,
        );
        expect(uniqueProblemDiagnostics(live, doc)).toEqual([live[0]]);
        for (const combined of [
          [...live, ...diagnostics],
          [...diagnostics, ...live],
        ]) {
          const groups = groupNodeProblems(combined, doc, "g0", []);
          expect(groups).toHaveLength(1);
          expect(groups[0]!.lines).toHaveLength(1);
          expect(
            problemDisplay(groups[0]!.lines[0]!.diagnostic, doc, { resolve }),
          ).toBe(expected);
        }
      }
    }
    for (const scenario of [
      "input",
      "output",
      "dangling-input",
      "dangling-output",
      "member",
      "fanout",
    ] as const) {
      const output = scenario.endsWith("output");
      const gone = scenario.startsWith("dangling");
      const schemas: NodeSchema[] = [
        {
          type: "StoredWork",
          displayName: "Update value",
          category: "test",
          source: "v3",
          isOutputNode: false,
          body: [
            {
              kind: "input",
              id: "current_value",
              displayName: "Current value",
              type,
              optional: true,
            },
            {
              kind: "output",
              id: "available",
              displayName: "Available result",
              type,
            },
            {
              kind: "group",
              id: "items",
              keys: { kind: "numbered", prefix: "item", start: 0, pad: 0 },
              grows: "button",
              minMembers: 0,
              value: { kind: "input", id: "value", type, optional: true },
            },
          ],
        },
        {
          type: "Source",
          displayName: "Read value",
          category: "test",
          source: "v3",
          isOutputNode: false,
          body: [{ kind: "output", id: "out", type }],
        },
        {
          type: "Sink",
          displayName: "Result",
          category: "test",
          source: "v3",
          isOutputNode: true,
          body: [{ kind: "input", id: "value", type, optional: true }],
        },
      ];
      const resolve = (key: string) =>
        schemas.find((entry) => entry.type === key);
      const doc: WorkflowDocument = {
        ...document(),
        graphs: {
          g0: {
            id: asGraphDefId("g0"),
            name: "Root",
            nextOrdinal: 3,
            nets: {},
            reroutes: {},
            nodes: {
              instance: {
                id: asNodeId("instance"),
                type: "#inner",
                values: {},
              },
              source: { id: asNodeId("source"), type: "Source", values: {} },
              sink: { id: asNodeId("sink"), type: "Sink", values: {} },
            },
            links: {
              delivery: {
                id: asLinkId("delivery"),
                from: {
                  node: asNodeId(output ? "instance" : "source"),
                  port: asPortId(output ? "exposed" : "out"),
                },
                to: {
                  node: asNodeId(output ? "sink" : "instance"),
                  port: asPortId(output ? "value" : "exposed"),
                },
              },
            },
          },
          inner: {
            id: asGraphDefId("inner"),
            name: "Processing",
            nextOrdinal: 2,
            nets: {},
            links: {},
            reroutes: {},
            nodes: {
              work: {
                id: asNodeId("work"),
                type: "StoredWork",
                title: "Renamed worker",
                values: {},
              },
              good: {
                id: asNodeId("good"),
                type: "StoredWork",
                title: "Good worker",
                values: {},
              },
            },
            boundary: {
              body: [
                {
                  kind: output ? "output" : "input",
                  id: "exposed",
                  displayName: "Shared value",
                  binds: {
                    kind: "port",
                    node: asNodeId(
                      gone ? "gone" : scenario === "fanout" ? "good" : "work",
                    ),
                    port: asPortId(
                      scenario === "fanout"
                        ? "current_value"
                        : scenario === "member"
                          ? "items.item0"
                          : "removed",
                    ),
                  },
                  ...(scenario === "fanout"
                    ? {
                        alsoBinds: [
                          {
                            kind: "port" as const,
                            node: asNodeId("work"),
                            port: asPortId("removed"),
                          },
                        ],
                      }
                    : {}),
                },
              ],
            },
          },
        },
      };
      const result = compile({
        document: doc,
        revision: 0,
        resolve,
        scope: { kind: "full" },
        connection: asConnectionId("local"),
        schemaHash: "test",
      });
      const diagnostics = result.ok
        ? result.artifact.diagnostics
        : result.diagnostics;
      const groups = groupNodeProblems(
        diagnostics.filter((entry) => entry.code.startsWith("boundary.")),
        doc,
        "g0",
        [],
      );
      const lines = groups.flatMap((group) =>
        problemBoxLines(
          group.lines,
          [
            {
              key: output ? outputRowKey("exposed") : "exposed",
              name: "Shared value",
              field: false,
            },
          ],
          () => "",
          (line) =>
            compilerProblemMessage(line.diagnostic, doc, { resolve }) ??
            line.diagnostic.message,
        ),
      );
      expect(lines, scenario).toHaveLength(1);
      const message = gone
        ? "The node it was connected to inside is gone."
        : scenario === "member"
          ? "the slot it fed on Renamed worker is no longer there."
          : output
            ? "Renamed worker no longer has the output that fed it."
            : "Renamed worker no longer has the input it fed.";
      expect(
        `${lines[0]!.rowName?.text}: ${messagePlainText(lines[0]!.message)}`,
        scenario,
      ).toBe(`Shared value: ${message}`);
      if (!gone)
        expect(lines[0]!.message, scenario).toContainEqual({
          kind: "node",
          text: "Renamed worker",
        });
      expect(messagePlainText(lines[0]!.message), scenario).not.toMatch(
        /\[|StoredWork|exposed|removed|items\.lost|boundary|port/u,
      );
      if (gone) {
        const repeated: WorkflowDocument = {
          ...doc,
          graphs: {
            ...doc.graphs,
            g0: {
              ...doc.graphs.g0!,
              nodes: {
                ...doc.graphs.g0!.nodes,
                instance: {
                  ...doc.graphs.g0!.nodes.instance!,
                  region: { kind: "repeat", countPort: "$times" },
                  values: { $times: 2 },
                },
              },
            },
            inner: {
              ...doc.graphs.inner!,
              keepUnusedPins: true,
              boundary: {
                body: [
                  ...doc.graphs.inner!.boundary!.body,
                  ...(output
                    ? []
                    : [
                        {
                          kind: "output" as const,
                          id: "result",
                          binds: {
                            kind: "port" as const,
                            node: asNodeId("good"),
                            port: asPortId("available"),
                          },
                        },
                      ]),
                ],
              },
            },
          },
          occurrenceTopologies: {
            instance: {
              owner: { instancePath: [], node: asNodeId("instance") },
              bodyGraph: asGraphDefId("inner"),
              links: {},
              nextOrdinal: 0,
            },
          },
        };
        const compiled = compile({
          document: repeated,
          revision: 0,
          resolve,
          scope: { kind: "full" },
          connection: asConnectionId("local"),
          schemaHash: "test",
          graphFeatures: ["regions"],
        });
        const findings = compiled.ok
          ? compiled.artifact.diagnostics
          : compiled.diagnostics;
        const displayed = groupNodeProblems(findings, repeated, "g0", []);
        expect(
          displayed
            .flatMap((group) => group.lines)
            .map((line) => line.diagnostic.code),
          scenario,
        ).toEqual(["boundary.danglingNode"]);
      }
    }
  });

  it("keeps coded run warnings on their occurrence through replay and log eviction without failing the run", () => {
    const doc = subgraphDocument();
    const compiled = compile({
      document: {
        ...doc,
        graphs: {
          ...doc.graphs,
          inner: { ...doc.graphs.inner!, boundary: { body: [] } },
        },
      },
      revision: 1,
      resolve: (type) =>
        type === schema.type
          ? {
              ...schema,
              body: schema.body.map((row) =>
                row.kind === "input" ? { ...row, optional: true } : row,
              ),
            }
          : undefined,
      scope: {
        kind: "partial",
        targets: [
          { instancePath: [asNodeId("instance")], node: asNodeId("nested") },
        ],
      },
      connection: asConnectionId("local"),
      schemaHash: "test",
      graphFeatures: ["regions"],
    });
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true);
    if (!compiled.ok) throw new Error("compile failed");
    const store = new ExecutionStore();
    const normalizer = new DinksterNormalizer(asConnectionId("local"), () => 1);
    const execution = {
      connection: asConnectionId("local"),
      prompt: asPromptId("run"),
    };
    const warning = {
      type: "node_event",
      jobId: "run",
      nodeId: "instance.nested",
      event: "log",
      seq: 1,
      data: {
        level: "warning",
        code: "unpack_count_mismatch",
        message: "Expected 3 items; received 1",
      },
    };
    for (const event of normalizer.normalize(warning)) store.apply(event);
    for (const event of normalizer.normalize(warning)) store.apply(event);
    for (const event of normalizer.normalize({
      ...warning,
      seq: 2,
      data: { ...warning.data, origin: "stderr", message: "Captured warning" },
    }))
      store.apply(event);
    for (const event of normalizer.normalize({
      ...warning,
      seq: 3,
      data: { level: "warning", message: "Uncoded warning" },
    }))
      store.apply(event);
    store.apply({ kind: "completed", execution, timestamp: 2 });
    store.register(execution, compiled.artifact);
    for (let seq = 4; seq < 2005; seq++)
      store.apply({
        kind: "log",
        execution,
        timestamp: 3,
        seq,
        level: "info",
        message: "Progress",
      });
    for (const event of normalizer.normalize({
      ...warning,
      seq: 0,
      data: { ...warning.data, message: "Old replay" },
    }))
      store.apply(event);
    const state = store.get(execution)!;
    expect(state.status).toBe("completed");
    expect(state.errors).toEqual([]);
    expect(
      state.logs.some((entry) => entry.code === "unpack_count_mismatch"),
    ).toBe(false);
    const diagnostics = executionProblemDiagnostics(state);
    expect(diagnostics).toEqual([
      expect.objectContaining({
        severity: "warning",
        code: "runtime.unpack_count_mismatch",
        message: "Expected 3 items; received 1",
        anchor: {
          execution,
          occurrence: { instancePath: ["instance"], node: "nested" },
        },
      }),
    ]);
    const projection = deriveProblemProjection({
      diagnostics,
      document: doc,
      graphId: "inner",
      instancePath: ["instance"],
    });
    expect(projection.nodes.nested).toEqual([
      expect.objectContaining({ kind: "warning" }),
    ]);
    expect(
      deriveProblemProjection({
        diagnostics,
        document: doc,
        graphId: "g0",
        instancePath: [],
      }).nodes.nested,
    ).toBeUndefined();
  });

  it("prefers a user title while preserving actor-suffixed raw ids", () => {
    const d = diagnostic({ refs: [{ graphId: "g0", nodeId: "n5-a1b2" }] });
    expect(problemDisplay(d, document("My sampler"), registry)).toBe(
      `Node "My sampler" (n5-a1b2): link.connect: unknown port 'model'`,
    );
  });

  it("falls back to the schema display name", () => {
    const d = diagnostic({ refs: [{ graphId: "g0", nodeId: "n5-a1b2" }] });
    expect(problemDisplay(d, document(), registry)).toContain(
      'Node "KSampler" (n5-a1b2)',
    );
  });

  it("resolves input and output display labels while retaining port ids", () => {
    const d = diagnostic({
      refs: [
        {
          graphId: "g0",
          nodeId: "n5-a1b2",
          portId: "model",
          direction: "input",
        },
        {
          graphId: "g0",
          nodeId: "n5-a1b2",
          portId: "image",
          direction: "output",
        },
      ],
    });
    const shown = problemDisplay(d, document(), registry);
    expect(shown).toContain('input "Model input" (model)');
    expect(shown).toContain('output "Generated image" (image)');
  });

  it("keeps a solver sentence already named for the reader without adding ids or a second title", () => {
    const d = diag(
      "warning",
      "schema",
      "solve.linkMismatch",
      "My sampler: Model input needs MODEL, but Load image sends an image.",
      {
        refs: [
          {
            graphId: "g0",
            nodeId: "n5-a1b2",
            portId: "model",
            direction: "input",
          },
        ],
        data: {
          nodeMessage:
            "Model input needs MODEL, but Load image sends an image.",
        },
      },
    );
    expect(problemDisplay(d, document("My sampler"), registry)).toBe(d.message);
    const ordinary = diag(
      "error",
      "validation",
      "field.invalid",
      "Model is missing.",
      { refs: d.refs!, data: { nodeMessage: 3 } },
    );
    const projection = deriveProblemProjection({
      diagnostics: [d, ordinary],
      graphId: "g0",
      instancePath: [],
    });
    expect(
      deriveProblemProjection({
        diagnostics: [d],
        graphId: "g0",
        instancePath: [],
      }).rows,
    ).toEqual({ "n5-a1b2": { model: "warning" } });
    const lines = problemBoxLines(
      projection.nodes["n5-a1b2"]!,
      [{ key: "model", name: "Model input", field: true }],
      (row) => row,
      (line) =>
        problemDisplay(line.diagnostic, document("My sampler"), registry),
    );
    expect(lines).toMatchObject([
      {
        kind: "error",
        row: "model",
        rowName: { kind: "input", text: "Model input" },
        message: problemDisplay(ordinary, document("My sampler"), registry),
        actions: ["edit-field"],
      },
      {
        kind: "warning",
        row: "model",
        message: d.data!["nodeMessage"],
        actions: ["edit-field"],
      },
    ]);
    expect(lines[1]?.rowName).toBeUndefined();
  });
});

describe("groupNodeProblems", () => {
  it("lists the inner list refusal once without losing the canvas error or unrelated faults", () => {
    const doc = subgraphDocument();
    const workflow: WorkflowDocument = {
      ...doc,
      graphs: {
        ...doc.graphs,
        inner: {
          ...doc.graphs.inner!,
          boundary: boundaryOf(
            [
              {
                id: "incoming",
                binds: {
                  kind: "port",
                  node: asNodeId("nested"),
                  port: asPortId("model"),
                },
              },
            ],
            [],
          ),
        },
      },
    };
    for (const code of ["solve.listIntoScalar", "solve.scalarIntoList"]) {
      const outer = diag("error", "schema", code, "Outer refusal", {
        refs: [
          {
            graphId: "g0",
            nodeId: "instance",
            portId: "incoming",
            direction: "input",
          },
        ],
        anchor: {
          occurrence: { instancePath: [], node: asNodeId("instance") },
        },
      });
      const inner = diag("error", "schema", code, "Inner refusal", {
        refs: [
          {
            graphId: "inner",
            nodeId: "nested",
            portId: "model",
            direction: "input",
          },
        ],
        anchor: {
          occurrence: {
            instancePath: [asNodeId("instance")],
            node: asNodeId("nested"),
          },
        },
      });
      const unrelated = {
        ...outer,
        refs: [{ ...outer.refs![0]!, portId: "another" }],
      };
      const listed = groupNodeProblems(
        [outer, inner, unrelated],
        workflow,
        "g0",
        [],
      );
      expect(
        listed.flatMap((group) => group.lines.map((line) => line.diagnostic)),
      ).toEqual([unrelated, inner]);
      expect(
        groupNodeProblems([outer], workflow, "g0", []).flatMap(
          (group) => group.lines,
        ),
      ).toHaveLength(1);
      expect(
        deriveProblemProjection({
          document: workflow,
          diagnostics: [outer, inner],
          graphId: "inner",
          instancePath: ["instance"],
        }).nodes.nested?.some((line) => line.diagnostic === inner),
      ).toBe(true);
    }
  });

  it.each([false, true])(
    "shows one selected-type cause on both surfaces, reversed=%s",
    (reversed) => {
      const refs = [
        {
          graphId: "g0",
          nodeId: "n5-a1b2",
          portId: "model",
          direction: "input" as const,
        },
      ];
      const data = { sourceNode: "producer", sourcePort: "latent" };
      const mismatch = diag(
        "warning",
        "schema",
        "solve.linkMismatch",
        "Choose model: Source needs an image, but Load latent sends latent data.",
        {
          refs,
          data: {
            ...data,
            nodeMessage:
              "Source needs an image, but Load latent sends latent data.",
          },
        },
      );
      const selected = diag(
        "warning",
        "schema",
        "solve.slot.staleSpecialization",
        "Choose model: Source is set to image, but Load latent sends latent data.",
        {
          refs,
          data: {
            ...data,
            nodeMessage:
              "Source is set to image, but Load latent sends latent data.",
          },
        },
      );
      const diagnostics = reversed
        ? [selected, mismatch]
        : [mismatch, selected];
      expect(
        groupNodeProblems(diagnostics, document(), "g0", []).flatMap((group) =>
          group.lines.map((line) => line.diagnostic),
        ),
      ).toEqual([selected]);
      const projection = deriveProblemProjection({
        diagnostics,
        graphId: "g0",
        instancePath: [],
      });
      expect(projection.nodes["n5-a1b2"]).toEqual([
        { kind: "warning", row: "model", diagnostic: selected },
      ]);
      expect(projection.rows).toEqual({ "n5-a1b2": { model: "warning" } });
      expect(
        problemBoxLines(
          projection.nodes["n5-a1b2"]!,
          [{ key: "model", name: "source", field: true }],
          (row) => row,
        ),
      ).toMatchObject([
        {
          row: "model",
          message: selected.data!["nodeMessage"],
          actions: ["edit-field"],
          problem: { diagnostic: selected },
        },
      ]);
      expect(diagnostics).toHaveLength(2);
      const base = document();
      const scopeDocument: WorkflowDocument = {
        ...base,
        graphs: {
          g0: {
            ...base.graphs.g0!,
            nodes: {
              ...base.graphs.g0!.nodes,
              other: { id: asNodeId("other"), type: "#other", values: {} },
            },
          },
          other: {
            ...base.graphs.g0!,
            id: asGraphDefId("other"),
            name: "Other graph",
          },
        },
      };
      for (const other of [
        { ...mismatch, data: { ...mismatch.data, sourceNode: "other" } },
        { ...mismatch, data: { ...mismatch.data, sourcePort: "other" } },
        { ...mismatch, refs: [{ ...refs[0]!, portId: "other" }] },
        { ...mismatch, refs: [{ ...refs[0]!, graphId: "other" }] },
        {
          ...mismatch,
          refs: [{ ...refs[0]!, graphId: "other" }],
          anchor: {
            occurrence: {
              node: asNodeId("n5-a1b2"),
              instancePath: [asNodeId("other")],
            },
          },
        },
        { ...mismatch, severity: "error" as const },
      ])
        expect(
          groupNodeProblems([other, selected], scopeDocument, "g0", []).flatMap(
            (group) => group.lines.map((line) => line.diagnostic),
          ),
        ).toEqual([other, selected]);
    },
  );
});

describe("deriveNodeProblems", () => {
  it("makes a problem that stops a run an error and lists errors before warnings", () => {
    const refs = [
      { graphId: "g0", nodeId: "n5-a1b2", direction: "input" as const },
    ];
    const models = deriveNodeProblems({
      document: document(),
      graphId: "g0",
      instancePath: [],
      diagnostics: [
        diag("warning", "schema", "widget.COMBO.unknown", "advisory", { refs }),
        diag("error", "compile", "compile.bad", "bad", { refs }),
        diag("warning", "compile", "compile.input.missing", "missing", {
          refs,
          blocksExecution: true,
        }),
      ],
    });
    expect(
      models["n5-a1b2"]?.map((line) => [line.kind, line.diagnostic.code]),
    ).toEqual([
      ["error", "compile.bad"],
      ["error", "compile.input.missing"],
      ["warning", "widget.COMBO.unknown"],
    ]);
  });

  it("gives two causes on one row two lines and counts a cause reported twice once", () => {
    const tooSmall = diag(
      "warning",
      "schema",
      "widget.INT.belowMin",
      "too small",
      {
        refs: [
          {
            graphId: "g0",
            nodeId: "n5-a1b2",
            portId: "width",
            valueKey: "width",
            direction: "input",
          },
        ],
      },
    );
    const required = diag(
      "warning",
      "compile",
      "compile.input.missing",
      "required",
      {
        blocksExecution: true,
        anchor: {
          occurrence: { instancePath: [], node: asNodeId("n5-a1b2") },
          port: { node: asNodeId("n5-a1b2"), port: asPortId("width") },
        },
      },
    );
    const other = diag(
      "warning",
      "schema",
      "widget.INT.aboveMax",
      "too large",
      {
        refs: [
          {
            graphId: "g0",
            nodeId: "n5-a1b2",
            portId: "steps",
            valueKey: "steps",
            direction: "input",
          },
        ],
      },
    );
    const projection = deriveProblemProjection({
      document: document(),
      graphId: "g0",
      instancePath: [],
      diagnostics: composeCanvasProblemDiagnostics({
        owned: [required],
        scene: [tooSmall, other, { ...tooSmall }],
      }),
    });
    expect(
      projection.nodes["n5-a1b2"]?.map((line) => [
        line.row,
        line.kind,
        line.diagnostic.code,
      ]),
    ).toEqual([
      ["width", "error", "compile.input.missing"],
      ["width", "warning", "widget.INT.belowMin"],
      ["steps", "warning", "widget.INT.aboveMax"],
    ]);
    expect(projection.rows).toEqual({
      "n5-a1b2": { width: "error", steps: "warning" },
    });
  });

  it("shows one type conflict before and after Run without merging other nodes or occurrences", () => {
    const variable = { kind: "variable", templateId: "T" } as const;
    const schemas: Record<string, NodeSchema> = {
      Pair: {
        ...schema,
        type: "Pair",
        displayName: "Pair",
        isOutputNode: true,
        body: [
          { kind: "input", id: "first", type: variable, optional: false },
          { kind: "input", id: "second", type: variable, optional: false },
        ],
      },
      Image: {
        ...schema,
        type: "Image",
        body: [
          {
            kind: "output",
            id: "out",
            type: { kind: "concrete", name: "IMAGE" },
          },
        ],
      },
      Latent: {
        ...schema,
        type: "Latent",
        body: [
          {
            kind: "output",
            id: "out",
            type: { kind: "concrete", name: "LATENT" },
          },
        ],
      },
    };
    const doc = document();
    const graph = doc.graphs.g0!;
    const pairs = ["n5-a1b2", "n6-c3d4"];
    const nodes: typeof graph.nodes = Object.fromEntries([
      ...pairs.map((id) => [
        id,
        { id: asNodeId(id), type: "Pair", values: {} },
      ]),
      ["image", { id: asNodeId("image"), type: "Image", values: {} }],
      ["latent", { id: asNodeId("latent"), type: "Latent", values: {} }],
    ]);
    const links: typeof graph.links = Object.fromEntries(
      pairs.flatMap((node) =>
        ["first", "second"].map((port) => {
          const id = asLinkId(`${node}-${port}`);
          return [
            id,
            {
              id,
              from: {
                kind: "port" as const,
                node: asNodeId(port === "first" ? "image" : "latent"),
                port: asPortId("out"),
              },
              to: {
                kind: "port" as const,
                node: asNodeId(node),
                port: asPortId(port),
              },
            },
          ];
        }),
      ),
    );
    const workflow: WorkflowDocument = {
      ...doc,
      graphs: { g0: { ...graph, nodes, links } },
    };
    const resolve = (type: string) => schemas[type];
    const editing = solveGraphTypes(workflow.graphs.g0!, resolve).diagnostics;
    const result = compile({
      document: workflow,
      revision: 1,
      resolve,
      scope: {
        kind: "partial",
        targets: pairs.map((node) => ({
          instancePath: [],
          node: asNodeId(node),
        })),
      },
      connection: asConnectionId("local"),
      schemaHash: "test",
      graphFeatures: ["regions", "typedLiteral"],
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("Run should be refused");
    expect(
      result.diagnostics.filter(
        (entry) => entry.code === "compile.typeVariableConflict",
      ),
    ).toHaveLength(2);
    for (const diagnostics of [
      editing,
      [...editing, ...result.diagnostics],
      [...result.diagnostics, ...editing],
    ]) {
      expect(uniqueProblemDiagnostics(diagnostics, workflow)).toHaveLength(2);
      const projection = deriveProblemProjection({
        diagnostics,
        document: workflow,
        graphId: "g0",
        instancePath: [],
      });
      for (const node of pairs) {
        expect(projection.nodes[node]).toHaveLength(1);
        expect(projection.rows[node]).toEqual({ second: "error" });
        const lines = problemBoxLines(
          projection.nodes[node]!,
          [{ key: "second", name: "second", field: false }],
          (row) => row,
          (line) => problemDisplay(line.diagnostic, workflow, { resolve }),
        );
        expect(lines.map((line) => messagePlainText(line.message))).toEqual([
          "The inputs must be the same type, but first is an image and second is latent data.",
        ]);
        expect(lines[0]?.rowName).toBeUndefined();
        expect(
          problemDisplay(projection.nodes[node]![0]!.diagnostic, workflow, {
            resolve,
          }),
        ).toContain("Pair:");
      }
    }
    const first = result.diagnostics.find(
      (entry) => entry.code === "compile.typeVariableConflict",
    )!;
    const repeatedInstance = {
      ...first,
      anchor: {
        ...first.anchor,
        occurrence: {
          ...first.anchor!.occurrence!,
          instancePath: [asNodeId("instance")],
        },
      },
    };
    expect(
      uniqueProblemDiagnostics([first, repeatedInstance], workflow),
    ).toHaveLength(2);
  });

  it("shows a refused wire once across editing and Run without hiding other wires or single-source findings", () => {
    const schemas: Record<string, NodeSchema> = {
      Source: {
        ...schema,
        type: "Source",
        displayName: "Gallery: Source",
        body: [
          {
            kind: "output",
            id: "mask",
            displayName: "mask",
            type: { kind: "concrete", name: "MASK" },
          },
        ],
      },
      Sockets: {
        ...schema,
        type: "Sockets",
        displayName: "Gallery: Sockets",
        isOutputNode: true,
        body: [
          {
            kind: "input",
            id: "req_image",
            displayName: "req image",
            type: { kind: "concrete", name: "IMAGE" },
            optional: false,
          },
          {
            kind: "input",
            id: "other",
            displayName: "other",
            type: { kind: "concrete", name: "IMAGE" },
            optional: false,
          },
        ],
      },
    };
    const resolve = Object.assign((type: string) => schemas[type], {
      typeAcceptance: () => ({ atoms: {}, assetDecoders: [], batchMerges: [] }),
    });
    const base = document();
    const graph = base.graphs.g0!;
    const workflow: WorkflowDocument = {
      ...base,
      graphs: {
        g0: {
          ...graph,
          nodes: {
            source: { id: asNodeId("source"), type: "Source", values: {} },
            sockets: { id: asNodeId("sockets"), type: "Sockets", values: {} },
          },
          links: Object.fromEntries(
            ["req_image", "other"].map((port) => [
              port,
              {
                id: asLinkId(port),
                from: { node: asNodeId("source"), port: asPortId("mask") },
                to: { node: asNodeId("sockets"), port: asPortId(port) },
              },
            ]),
          ),
        },
      },
    };
    const editing = solveGraphTypes(workflow.graphs.g0!, resolve).diagnostics;
    const result = compile({
      document: workflow,
      revision: 1,
      resolve,
      scope: {
        kind: "partial",
        targets: [{ instancePath: [], node: asNodeId("sockets") }],
      },
      connection: asConnectionId("local"),
      schemaHash: "test",
      graphFeatures: ["regions", "typedLiteral"],
    });
    if (result.ok) throw new Error("Run should refuse these wires");
    const run = result.diagnostics.filter(
      (entry) => entry.code === "compile.inputTypeMismatch",
    );
    expect(run).toHaveLength(2);
    for (const diagnostics of [
      editing,
      run,
      [...editing, ...run],
      [...run, ...editing],
      [editing[0]!, run[1]!],
    ]) {
      const groups = groupNodeProblems(diagnostics, workflow, "g0", []);
      expect(groups).toHaveLength(1);
      expect(groups[0]!.lines.map((line) => line.row).sort()).toEqual([
        "other",
        "req_image",
      ]);
      const projection = deriveProblemProjection({
        diagnostics,
        document: workflow,
        graphId: "g0",
        instancePath: [],
      });
      expect(projection.nodes["sockets"]).toHaveLength(2);
      for (const row of ["req_image", "other"]) {
        const panel = groups[0]!.lines.find((line) => line.row === row)!;
        const canvas = projection.nodes["sockets"]!.find(
          (line) => line.row === row,
        )!;
        expect(problemDisplay(canvas.diagnostic, workflow, { resolve })).toBe(
          problemDisplay(panel.diagnostic, workflow, { resolve }),
        );
      }
    }
    const repeatedInstance = {
      ...run[0]!,
      anchor: {
        ...run[0]!.anchor,
        occurrence: {
          instancePath: [asNodeId("instance")],
          node: asNodeId("sockets"),
        },
      },
    };
    expect(
      uniqueProblemDiagnostics([run[0]!, repeatedInstance], workflow),
    ).toHaveLength(2);
  });

  it("counts a failed node rule once when the editor and compile both report it", () => {
    const fromEditor = diag(
      "error",
      "compile",
      "node.rule.failed",
      "Width must be positive.",
      {
        refs: [
          {
            graphId: "g0",
            nodeId: "n5-a1b2",
            portId: "width",
            valueKey: "width",
            direction: "input",
          },
        ],
        data: { rule: 0, hasFix: false, fields: ["width"] },
      },
    );
    const fromCompile = diag(
      "error",
      "compile",
      "node.rule.failed",
      "[n5-a1b2] Width must be positive.",
      {
        anchor: {
          occurrence: { instancePath: [], node: asNodeId("n5-a1b2") },
          port: { node: asNodeId("n5-a1b2"), port: asPortId("width") },
        },
        data: { rule: 0, hasFix: false, fields: ["width"] },
      },
    );
    const otherRule = diag(
      "error",
      "compile",
      "node.rule.failed",
      "Width must be positive.",
      {
        refs: [{ graphId: "g0", nodeId: "n5-a1b2" }],
        data: { rule: 1, hasFix: false, fields: ["width", "height"] },
      },
    );
    const lines = deriveProblemProjection({
      document: document(),
      graphId: "g0",
      instancePath: [],
      diagnostics: composeCanvasProblemDiagnostics({
        owned: [fromCompile],
        scene: [fromEditor, otherRule],
      }),
    }).nodes["n5-a1b2"];
    expect(
      lines?.map((line) => [line.row, line.diagnostic.data?.["rule"]]),
    ).toEqual([
      ["width", 0],
      [undefined, 1],
    ]);
    expect(
      uniqueProblemDiagnostics(
        [fromEditor, fromCompile, otherRule],
        document(),
      ),
    ).toHaveLength(2);
  });

  it("lists an automatic default passed on to another node once, by the warning that names that node", () => {
    const port = (node: string, input: string) => ({
      node: asNodeId(node),
      port: asPortId(input),
    });
    const own = (node: string) =>
      diag(
        "warning",
        "schema",
        "automatic.default",
        "Could not work out frame rate. Using the default, 24.",
        {
          anchor: { port: port(node, "frame_rate") },
          data: { input: "frame_rate" },
        },
      );
    const passedOn = diag(
      "warning",
      "compile",
      "automatic.tapDefault",
      "Could not work out frame rate. Retime 2 gets the default, 24.",
      {
        anchor: {
          occurrence: { instancePath: [], node: asNodeId("n5-a1b2") },
          port: port("n5-a1b2", "frame_rate"),
        },
        refs: [
          {
            graphId: "g0",
            nodeId: "n5-a1b2",
            valueKey: "frame_rate",
            direction: "input",
          },
        ],
        data: { input: "frame_rate" },
      },
    );
    const lines = composeCanvasProblemDiagnostics({
      owned: [passedOn],
      scene: [own("n5-a1b2"), own("other")],
    });
    expect(lines.map((d) => [d.code, d.anchor?.port?.node])).toEqual([
      ["automatic.tapDefault", "n5-a1b2"],
      ["automatic.default", "other"],
    ]);
  });

  it("projects pin problems onto only their visible or entered uses", () => {
    const doc = subgraphDocument();
    const inner = doc.graphs.inner!;
    const withBoundary: WorkflowDocument = {
      ...doc,
      graphs: {
        ...doc.graphs,
        g0: {
          ...doc.graphs.g0!,
          nodes: {
            ...doc.graphs.g0!.nodes,
            nested: { id: asNodeId("nested"), type: "#inner", values: {} },
            outer: { id: asNodeId("outer"), type: "#container", values: {} },
            other: { id: asNodeId("other"), type: "#container", values: {} },
          },
        },
        container: {
          ...inner,
          id: asGraphDefId("container"),
          nodes: {
            instance: { id: asNodeId("instance"), type: "#inner", values: {} },
          },
        },
        inner: {
          ...inner,
          boundary: {
            body: [
              {
                kind: "input",
                id: "start",
                binds: {
                  kind: "unbound",
                  type: { kind: "concrete", name: "FLOAT" },
                },
              },
              {
                kind: "output",
                id: "next",
                binds: {
                  kind: "unbound",
                  type: { kind: "concrete", name: "FLOAT" },
                },
              },
            ],
          },
        },
      },
    };
    const onPin = (node: string, direction: "input" | "output") =>
      diag("error", "compile", "pin.required", "Value is required", {
        anchor: { occurrence: { instancePath: [], node: asNodeId(node) } },
        refs: [
          {
            graphId: "g0",
            nodeId: node,
            portId: direction === "input" ? "start" : "next",
            direction,
          },
        ],
      });
    const diagnostics = [
      onPin("instance", "input"),
      onPin("instance", "output"),
      onPin("nested", "output"),
      diag("error", "compile", "frame.problem", "Frame problem", {
        anchor: {
          occurrence: { instancePath: [], node: asNodeId("instance") },
        },
      }),
    ];
    const projection = deriveProblemProjection({
      document: withBoundary,
      graphId: "inner",
      instancePath: ["instance"],
      diagnostics,
    });
    expect(projection.nodes).toEqual({});
    expect(projection.rows).toEqual({
      "@boundary:inputs": { start: "error" },
      "@boundary:outputs": { [outputRowKey("next")]: "error" },
    });
    expect(
      deriveProblemProjection({
        document: withBoundary,
        graphId: "inner",
        instancePath: ["nested"],
        diagnostics,
      }).rows,
    ).toEqual({ "@boundary:outputs": { [outputRowKey("next")]: "error" } });
    const nestedProblem = diag(
      "warning",
      "compile",
      "pin.warning",
      "Nested value warning",
      {
        anchor: {
          occurrence: {
            instancePath: [asNodeId("outer")],
            node: asNodeId("instance"),
          },
        },
        refs: [{ graphId: "container", nodeId: "instance", portId: "next" }],
      },
    );
    expect(
      deriveProblemProjection({
        document: withBoundary,
        graphId: "inner",
        instancePath: ["outer", "instance"],
        diagnostics: [...diagnostics, nestedProblem],
      }).rows,
    ).toEqual({ "@boundary:outputs": { [outputRowKey("next")]: "warning" } });
    expect(
      deriveProblemProjection({
        document: withBoundary,
        graphId: "inner",
        instancePath: undefined,
        diagnostics,
      }).rows,
    ).toEqual({});
    expect(
      deriveProblemProjection({
        document: withBoundary,
        graphId: "inner",
        instancePath: ["instance"],
        diagnostics: [],
      }).rows,
    ).toEqual({});

    const visibleNodes = [
      {
        id: "first-frame",
        source: {
          graphId: "container",
          nodeId: "instance",
          instancePath: ["outer"],
        },
      },
      {
        id: "second-frame",
        source: {
          graphId: "container",
          nodeId: "instance",
          instancePath: ["other"],
        },
      },
    ];
    const inline = {
      document: withBoundary,
      graphId: "g0",
      instancePath: [],
      visibleNodes,
    };
    const nestedPortProblem = {
      ...nestedProblem,
      refs: [{ graphId: "container", nodeId: "instance" }],
      anchor: {
        ...nestedProblem.anchor,
        port: { node: asNodeId("instance"), port: asPortId("next") },
      },
    };
    const projected = deriveProblemProjection({
      ...inline,
      diagnostics: [nestedPortProblem],
      portSideOf: (node, port) =>
        node === "first-frame" && port === "next" ? "output" : undefined,
    });
    expect(projected.rows).toEqual({
      "first-frame": { [outputRowKey("next")]: "warning" },
    });
    expect(projected.nodes["first-frame"]?.[0]?.diagnostic).toEqual(
      nestedPortProblem,
    );
    expect(projected.nodes["second-frame"]).toBeUndefined();
    expect(
      deriveProblemProjection({
        ...inline,
        diagnostics: [nestedProblem],
        portSideOf: () => "output",
      }).rows,
    ).toEqual({ "first-frame": { [outputRowKey("next")]: "warning" } });
    expect(
      deriveProblemProjection({
        ...inline,
        diagnostics: [
          diag("error", "schema", "input.problem", "Invalid starting value", {
            refs: [
              {
                graphId: "container",
                nodeId: "instance",
                portId: "start",
                direction: "input",
              },
            ],
          }),
        ],
      }).rows,
    ).toEqual({
      "first-frame": { start: "error" },
      "second-frame": { start: "error" },
    });
    expect(
      deriveProblemProjection({ ...inline, diagnostics: [] }).rows,
    ).toEqual({});
  });

  it("puts a problem on an output on the output row, apart from an input with the same id", () => {
    const viaRef = diag("warning", "compile", "out.ref", "unused output", {
      refs: [
        {
          graphId: "g0",
          nodeId: "n5-a1b2",
          portId: "image",
          direction: "output",
        },
      ],
      anchor: {
        occurrence: { instancePath: [], node: asNodeId("n5-a1b2") },
        port: { node: asNodeId("n5-a1b2"), port: asPortId("image") },
      },
    });
    const viaAnchor = diag("warning", "compile", "out.anchor", "stale output", {
      anchor: {
        occurrence: { instancePath: [], node: asNodeId("n5-a1b2") },
        port: { node: asNodeId("n5-a1b2"), port: asPortId("latent") },
      },
    });
    const onInput = diag("error", "compile", "in.anchor", "missing image", {
      anchor: {
        occurrence: { instancePath: [], node: asNodeId("n5-a1b2") },
        port: { node: asNodeId("n5-a1b2"), port: asPortId("image") },
      },
    });
    const selection = diag(
      "warning",
      "schema",
      "record-field-removed",
      "Record field 'seed' was removed.",
      {
        anchor: {
          port: { node: asNodeId("n5-a1b2"), port: asPortId("field") },
        },
        data: { input: "field" },
      },
    );
    const refInput = diag("error", "compile", "input.ref", "Missing input", {
      refs: [
        {
          graphId: "g0",
          nodeId: "n5-a1b2",
          portId: "latent",
          direction: "input",
        },
      ],
    });
    const refField = diag("warning", "schema", "field.ref", "Invalid field", {
      refs: [{ graphId: "g0", nodeId: "n5-a1b2", portId: "field" }],
      data: { input: "field" },
    });
    const projection = deriveProblemProjection({
      document: document(),
      graphId: "g0",
      instancePath: [],
      diagnostics: [viaRef, viaAnchor, onInput, selection, refInput, refField],
      portSideOf: (_node, port) =>
        port === "latent" || port === "field" ? "output" : "input",
    });
    expect(projection.rows).toEqual({
      "n5-a1b2": {
        [outputRowKey("image")]: "warning",
        [outputRowKey("latent")]: "warning",
        image: "error",
        field: "warning",
        latent: "error",
      },
    });
    expect(
      groupNodeProblems([viaRef], document(), "g0", [])[0]?.lines[0]?.row,
    ).toBe(outputRowKey("image"));
    expect(
      problemBoxLines(
        projection.nodes["n5-a1b2"]!,
        [{ key: "field", name: "Field", field: true }],
        (row) => row,
      ),
    ).toContainEqual(
      expect.objectContaining({
        row: "field",
        actions: ["edit-field"],
        problem: { kind: "warning", row: "field", diagnostic: selection },
      }),
    );
    const nested = deriveProblemProjection({
      document: document(),
      graphId: "g0",
      instancePath: [],
      diagnostics: [
        {
          ...selection,
          refs: [
            {
              graphId: "g0",
              nodeId: "n5-a1b2",
              portId: "field",
              valueKey: "$record/field/1",
              direction: "input",
            },
          ],
        },
      ],
    });
    expect(nested.rows).toEqual({
      "n5-a1b2": { "$record/field/1": "warning" },
    });
  });

  it("uses exact occurrence paths, filters other graphs and info, and deduplicates ref plus anchor", () => {
    const anchored = diag(
      "warning",
      "compile",
      "compile.input.missing",
      "missing",
      {
        blocksExecution: true,
        refs: [{ graphId: "g0", nodeId: "inner" }],
        anchor: {
          occurrence: {
            instancePath: [asNodeId("sub")],
            node: asNodeId("inner"),
          },
        },
      },
    );
    const models = deriveNodeProblems({
      document: document(),
      graphId: "g0",
      instancePath: ["sub"],
      diagnostics: [
        anchored,
        diag("warning", "schema", "other.graph", "elsewhere", {
          refs: [{ graphId: "g1", nodeId: "inner" }],
        }),
        diag("info", "schema", "advisory.info", "quiet", {
          refs: [{ graphId: "g0", nodeId: "inner" }],
        }),
      ],
    });
    expect(models["inner"]).toHaveLength(1);
    expect(models["inner"]![0]!.diagnostic).toEqual(anchored);
    const { refs: _refs, ...anchorOnly } = anchored;
    expect(
      deriveNodeProblems({
        graphId: "g0",
        instancePath: [],
        diagnostics: [anchorOnly],
      }),
    ).toEqual({});
  });

  it("keeps graph-less refs display-only because node ids are graph-local", () => {
    const graphless = diag(
      "warning",
      "schema",
      "widget.INT.aboveMax",
      "too large",
      {
        refs: [{ nodeId: "n5-a1b2", portId: "model", direction: "input" }],
      },
    );
    expect(
      deriveNodeProblems({
        graphId: "g0",
        instancePath: [],
        diagnostics: [graphless],
      }),
    ).toEqual({});
    expect(problemDisplay(graphless, document(), registry)).toContain(
      'Node "KSampler" (n5-a1b2)',
    );
  });

  it("counts live and Run boundary warnings once without hiding another cause on the same pin", () => {
    const doc = subgraphDocument();
    const live = diag(
      "warning",
      "compile",
      "boundary.branchInactive",
      "The chosen option has no mask.",
      {
        refs: [
          {
            graphId: "g0",
            nodeId: "instance",
            portId: "mask",
            direction: "input",
          },
        ],
        anchor: {
          occurrence: { instancePath: [], node: asNodeId("instance") },
          port: { node: asNodeId("instance"), port: asPortId("mask") },
        },
      },
    );
    const run = {
      ...live,
      message: `[g0/instance] ${live.message}`,
      data: { compilerMessage: live.message },
    };
    const other = { ...live, message: "A different choice has no mask." };
    const diagnostics = composeCanvasProblemDiagnostics({
      owned: [run],
      scene: [live, other],
    });
    const projection = deriveProblemProjection({
      document: doc,
      graphId: "g0",
      instancePath: [],
      diagnostics,
    });
    expect(
      projection.nodes.instance?.map((line) => line.diagnostic.message),
    ).toEqual([run.message, other.message]);
    expect(projection.rows.instance).toEqual({ mask: "warning" });
    expect(
      groupNodeProblems(diagnostics, doc, "g0", []).flatMap(
        (group) => group.lines,
      ),
    ).toHaveLength(2);
    expect(
      deriveNodeProblems({
        document: doc,
        graphId: "g0",
        instancePath: [],
        diagnostics: [live, run],
      }).instance,
    ).toHaveLength(1);
  });

  it("projects an occurrence badge onto its ancestors but not another instance", () => {
    const anchored = diag(
      "warning",
      "compile",
      "compile.input.missing",
      "missing",
      {
        blocksExecution: true,
        anchor: {
          occurrence: {
            instancePath: [asNodeId("instance")],
            node: asNodeId("nested"),
          },
        },
      },
    );
    const doc = subgraphDocument();

    expect(
      deriveNodeProblems({
        document: doc,
        graphId: "inner",
        instancePath: ["instance"],
        diagnostics: [anchored],
      })["nested"]?.[0]?.diagnostic,
    ).toEqual(anchored);
    expect(
      deriveNodeProblems({
        document: doc,
        graphId: "g0",
        instancePath: [],
        diagnostics: [anchored],
      }),
    ).toEqual({ instance: [{ kind: "error", diagnostic: anchored }] });
    expect(
      deriveNodeProblems({
        document: doc,
        graphId: "inner",
        instancePath: ["other-instance"],
        diagnostics: [anchored],
      }),
    ).toEqual({});
    const sharedDoc: WorkflowDocument = {
      ...doc,
      graphs: {
        ...doc.graphs,
        g0: {
          ...doc.graphs.g0!,
          nodes: {
            ...doc.graphs.g0!.nodes,
            second: { id: asNodeId("second"), type: "#inner", values: {} },
          },
        },
      },
    };
    const second = {
      ...anchored,
      anchor: {
        occurrence: {
          instancePath: [asNodeId("second")],
          node: asNodeId("nested"),
        },
      },
    };
    const perUse = { ...second, message: "Only this use has no value." };
    const grouped = groupNodeProblems(
      [anchored, second, perUse],
      sharedDoc,
      "g0",
      [],
    );
    expect(
      grouped.map((group) => ({
        path: group.instancePath,
        places: group.places,
        messages: group.lines.map((line) => line.diagnostic.message),
      })),
    ).toEqual([
      { path: ["instance"], places: 2, messages: ["missing"] },
      {
        path: ["second"],
        places: undefined,
        messages: ["Only this use has no value."],
      },
    ]);
    expect(
      deriveNodeProblems({
        document: sharedDoc,
        graphId: "g0",
        instancePath: [],
        diagnostics: [anchored, second, perUse],
      }).second,
    ).toHaveLength(2);
    const nestedDoc: WorkflowDocument = {
      ...sharedDoc,
      root: asGraphDefId("root"),
      graphs: {
        ...sharedDoc.graphs,
        root: {
          ...sharedDoc.graphs.g0!,
          id: asGraphDefId("root"),
          name: "Workflow",
          nodes: {
            outer: { id: asNodeId("outer"), type: "#g0", values: {} },
            other: { id: asNodeId("other"), type: "#g0", values: {} },
          },
        },
      },
    };
    const nestedDiagnostics = [anchored, second].map((diagnostic) => ({
      ...diagnostic,
      anchor: {
        occurrence: {
          ...diagnostic.anchor!.occurrence!,
          instancePath: [
            asNodeId("outer"),
            ...diagnostic.anchor!.occurrence!.instancePath,
          ],
        },
      },
    }));
    const projected = deriveProblemProjection({
      document: nestedDoc,
      diagnostics: nestedDiagnostics,
      graphId: "root",
      instancePath: [],
      visibleNodes: [
        {
          id: "outer-frame",
          source: { graphId: "root", nodeId: "outer", instancePath: [] },
        },
        {
          id: "first-frame",
          source: {
            graphId: "g0",
            nodeId: "instance",
            instancePath: ["outer"],
          },
        },
        {
          id: "second-frame",
          source: { graphId: "g0", nodeId: "second", instancePath: ["outer"] },
        },
        {
          id: "unaffected-frame",
          source: {
            graphId: "g0",
            nodeId: "instance",
            instancePath: ["other"],
          },
        },
      ],
    });
    expect(
      Object.fromEntries(
        Object.entries(projected.nodes).map(([id, lines]) => [
          id,
          lines.length,
        ]),
      ),
    ).toEqual({ "outer-frame": 1, "first-frame": 1, "second-frame": 1 });
    expect(projected.rows).toEqual({});
    expect(
      deriveNodeProblems({
        document: nestedDoc,
        diagnostics: nestedDiagnostics,
        graphId: "root",
        instancePath: [],
      }).outer,
    ).toHaveLength(1);
  });

  it("projects a port anchor to its exact input row and rejects wrong-graph occurrences", () => {
    const exact = diag(
      "warning",
      "compile",
      "compile.input.missing",
      "missing",
      {
        blocksExecution: true,
        anchor: {
          occurrence: {
            instancePath: [asNodeId("instance")],
            node: asNodeId("nested"),
          },
          port: { node: asNodeId("nested"), port: asPortId("model") },
        },
      },
    );
    const doc = subgraphDocument();

    expect(
      deriveProblemProjection({
        document: doc,
        graphId: "inner",
        instancePath: ["instance"],
        diagnostics: [exact],
      }).rows,
    ).toEqual({ nested: { model: "error" } });
    expect(
      deriveProblemProjection({
        document: doc,
        graphId: "g0",
        instancePath: [],
        diagnostics: [exact],
      }).rows,
    ).toEqual({});
    expect(
      deriveProblemProjection({
        document: doc,
        graphId: "inner",
        instancePath: ["other-instance"],
        diagnostics: [exact],
      }).rows,
    ).toEqual({});
  });

  it("shows a node the app already stops once, without the engine repeating it in its own words", () => {
    const warning = diag(
      "warning",
      "compile",
      "compile.input.missing",
      "missing model",
      {
        blocksExecution: true,
        anchor: {
          occurrence: { instancePath: [], node: asNodeId("n5-a1b2") },
          port: { node: asNodeId("n5-a1b2"), port: asPortId("model") },
        },
      },
    );
    const runtime = diag(
      "error",
      "validation",
      "validation.missing-input",
      "Sampler requires input 'model'",
      {
        anchor: {
          occurrence: { instancePath: [], node: asNodeId("n5-a1b2") },
          port: { node: asNodeId("n5-a1b2"), port: asPortId("model") },
        },
      },
    );
    const diagnostics = composeCanvasProblemDiagnostics({
      owned: [warning],
      scene: [],
      execution: [runtime],
    });
    const groups = groupNodeProblems(diagnostics, document(), "g0", []);
    const projection = deriveProblemProjection({
      document: document(),
      graphId: "g0",
      instancePath: [],
      diagnostics,
    });

    expect(groups).toHaveLength(1);
    expect(
      groups[0]?.lines.map((line) => [line.kind, line.diagnostic]),
    ).toEqual([["error", warning]]);
    expect(projection.nodes["n5-a1b2"]?.map((line) => line.diagnostic)).toEqual(
      [warning],
    );
    expect(projection.rows["n5-a1b2"]?.["model"]).toBe("error");
    const other = {
      ...runtime,
      anchor: { occurrence: { instancePath: [], node: asNodeId("n6-c3d4") } },
    };
    expect(
      groupNodeProblems([warning, other], document(), "g0", []).flatMap(
        (group) => group.lines.map((line) => line.diagnostic),
      ),
    ).toContain(other);
    expect(problemDisplay(other, document(), { resolve: () => schema })).toBe(
      "This input needs a value or a wire.",
    );
  });

  it("matches Problems counts on closed, open-in-place, and entered subgraph badges for one and two uses", () => {
    const ruleSchema = (
      type: string,
      messages: readonly [string, string, string],
    ): NodeSchema => ({
      type,
      displayName: "Rule source",
      category: "test",
      source: "v3",
      isOutputNode: true,
      body: [
        {
          kind: "input",
          id: "w",
          type: { kind: "concrete", name: "INT" },
          optional: false,
          widget: { widgetType: "INT", options: {}, default: 3 },
        },
        {
          kind: "input",
          id: "h",
          type: { kind: "concrete", name: "INT" },
          optional: false,
          widget: { widgetType: "INT", options: {}, default: 3 },
        },
      ],
      validate: (["w <= 6", "w % 2 == 0", "h % 2 == 0"] as const).map(
        (formula, index) => ({
          check: { formula },
          message: messages[index]!,
          fix: [],
        }),
      ),
    });
    const cases = [
      {
        schema: ruleSchema("RepeatedRuleSource", [
          "Use a smaller even value",
          "Use a smaller even value",
          "Use a smaller even value",
        ]),
        expected: 2,
      },
      {
        schema: ruleSchema("DistinctRuleSource", [
          "Width must be 6 or less",
          "Width must be even",
          "Height must be even",
        ]),
        expected: 3,
      },
    ] as const;
    for (const { schema: nodeSchema, expected } of cases) {
      for (const uses of [["first"], ["first", "second"]] as const) {
        const doc: WorkflowDocument = {
          format: "dinkster-workflow",
          formatVersion: 1,
          lineage: asLineageId("badge-counts"),
          root: asGraphDefId("root"),
          graphs: {
            root: {
              id: asGraphDefId("root"),
              name: "Root",
              links: {},
              nets: {},
              reroutes: {},
              nextOrdinal: 4,
              nodes: {
                ...Object.fromEntries(
                  uses.map((id) => [
                    id,
                    { id: asNodeId(id), type: "#inner", title: id, values: {} },
                  ]),
                ),
              },
            },
            inner: {
              id: asGraphDefId("inner"),
              name: "Detail pass",
              boundary: { body: [] },
              links: {},
              nets: {},
              reroutes: {},
              nextOrdinal: 2,
              nodes: {
                target: {
                  id: asNodeId("target"),
                  type: nodeSchema.type,
                  title: "Inner source",
                  values: { w: 9, h: 11 },
                },
              },
            },
          },
          view: { graphs: {} },
        };
        const resolve = documentResolver(doc, (type) =>
          type === nodeSchema.type ? nodeSchema : undefined,
        );
        const compiled = compile({
          document: doc,
          revision: 0,
          resolve,
          scope: { kind: "full" },
          connection: asConnectionId("local"),
          schemaHash: "test",
        });
        expect(compiled.ok).toBe(false);
        if (compiled.ok)
          throw new Error("Expected failed rules to refuse compile");
        const target = doc.graphs["inner"]!.nodes["target"]!;
        const elab = elaborateInterface(
          nodeSchema,
          target,
          { isInputConnected: () => false, isOutputConnected: () => false },
          { nodeId: target.id },
        );
        const scene = uses.flatMap((use) =>
          elab.diagnostics
            .filter((entry) => entry.code === "node.rule.failed")
            .map((entry) => ({
              ...entry,
              origin: "compile" as const,
              message: `Inner source: ${entry.message}`,
              refs: ruleProblemRefs(entry, "inner", "target"),
              data: { ...entry.data, nodeMessage: entry.message },
              anchor: {
                ...entry.anchor,
                occurrence: {
                  instancePath: [asNodeId(use)],
                  node: asNodeId("target"),
                },
              },
            })),
        );
        // Include an unanchored graph-ref copy as well to confirm projection does not double-count it against occurrence-anchored copies.
        const unanchored = elab.diagnostics
          .filter((entry) => entry.code === "node.rule.failed")
          .map((entry) => ({
            ...entry,
            origin: "compile" as const,
            message: `[inner/target] ${entry.message}`,
            refs: ruleProblemRefs(entry, "inner", "target"),
            data: { ...entry.data, nodeMessage: entry.message },
          }));
        const diagnostics = composeCanvasProblemDiagnostics({
          owned: [...compiled.diagnostics, ...unanchored],
          scene,
        });
        const listed = groupNodeProblems(diagnostics, doc, "root", []);
        expect(listed).toHaveLength(1);
        expect(listed[0]!.lines).toHaveLength(expected);
        expect(listed[0]!.places).toBe(
          uses.length > 1 ? uses.length : undefined,
        );

        const closed = deriveProblemProjection({
          diagnostics,
          document: doc,
          graphId: "root",
          instancePath: [],
        });
        const open = deriveProblemProjection({
          diagnostics,
          document: doc,
          graphId: "root",
          instancePath: [],
          visibleNodes: uses.map((use) => ({
            id: `${use}/target`,
            source: { graphId: "inner", nodeId: "target", instancePath: [use] },
          })),
        });
        const entered = deriveProblemProjection({
          diagnostics,
          document: doc,
          graphId: "inner",
          instancePath: [uses[0]!],
        });
        for (const use of uses) {
          expect(closed.nodes[use]).toHaveLength(expected);
          expect(open.nodes[use]).toHaveLength(expected);
          expect(open.nodes[`${use}/target`]).toHaveLength(expected);
        }
        expect(entered.nodes["target"]).toHaveLength(expected);
      }
    }
  });

  it("reuses kept per-node problem markers for untouched nodes and recomputes changed diagnostics and edited nodes", () => {
    const doc1 = loadDocument({
      format: "dinkster-workflow",
      formatVersion: 1,
      lineage: "kept-projection",
      root: "root",
      graphs: {
        root: {
          id: "root",
          name: "Root",
          nextOrdinal: 4,
          nodes: {
            a: { id: "a", type: "Sampler", values: { steps: 1 } },
            b: { id: "b", type: "Sampler", values: { steps: 2 } },
            c: { id: "c", type: "Sampler", values: { steps: 3 } },
          },
          links: {},
          nets: {},
          reroutes: {},
        },
      },
      view: { graphs: {} },
    }).document!;
    const va = { id: "a" };
    const vb = { id: "b" };
    const vc = { id: "c" };
    const da = diag(
      "warning",
      "compile",
      "node.rule.failed",
      "Bad steps on a",
      {
        refs: [
          {
            graphId: "root",
            nodeId: "a",
            valueKey: "steps",
            direction: "input",
          },
        ],
        data: { rule: "r1" },
      },
    );
    const db = diag(
      "error",
      "compile",
      "compile.input.missing",
      "Missing input on b",
      {
        refs: [
          { graphId: "root", nodeId: "b", portId: "model", direction: "input" },
        ],
      },
    );
    const first = deriveProblemProjectionKept(
      {
        diagnostics: [da, db],
        document: doc1,
        graphId: "root",
        instancePath: [],
        visibleNodes: [va, vb, vc],
        locale: "en",
      },
      undefined,
    );
    expect(Object.keys(first.projection.nodes).sort()).toEqual(["a", "b"]);

    // Edit node c and replace diagnostic db with dc on c; node a's lines array is reused by identity.
    const doc2: WorkflowDocument = {
      ...doc1,
      graphs: {
        ...doc1.graphs,
        root: {
          ...doc1.graphs.root!,
          nodes: {
            ...doc1.graphs.root!.nodes,
            c: { id: asNodeId("c"), type: "Sampler", values: { steps: 99 } },
          },
        },
      },
    };
    const dc = diag(
      "warning",
      "compile",
      "node.rule.failed",
      "Bad steps on c",
      {
        refs: [
          {
            graphId: "root",
            nodeId: "c",
            valueKey: "steps",
            direction: "input",
          },
        ],
        data: { rule: "r2" },
      },
    );
    const vc2 = { id: "c" };
    const second = deriveProblemProjectionKept(
      {
        diagnostics: [da, dc],
        document: doc2,
        graphId: "root",
        instancePath: [],
        visibleNodes: [va, vb, vc2],
        locale: "en",
      },
      first.keep,
    );
    expect(Object.keys(second.projection.nodes).sort()).toEqual(["a", "c"]);
    expect(second.projection.nodes["a"]).toBe(first.projection.nodes["a"]);
    expect(second.projection.nodes["b"]).toBeUndefined();
    expect(second.projection.nodes["c"]).toHaveLength(1);
  });
});
