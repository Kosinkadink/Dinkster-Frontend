import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compile, type CompileInput } from "../src/compile/compile.js";
import {
  hasDinksterGraphPath,
  resolveHierarchicalPlacement,
  validateDinksterGraph,
  type DinksterGraphValidationContext,
  type DinksterGraphWire,
} from "../src/compile/dinkster-graph.js";
import type { WorkflowDocument } from "../src/format/document.js";
import { loadDocument } from "../src/format/migrate.js";
import { validateDocumentShape } from "../src/format/validate.js";
import { asConnectionId, asNodeId } from "../src/ids.js";
import { historicalSchemas as schemas } from "./fixtures/historical-schemas.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (rel: string): unknown =>
  JSON.parse(readFileSync(join(root, rel), "utf8"));
const backendResolve = (type: string) => schemas.get(type);
const loadWorkflow = (name: string): WorkflowDocument =>
  loadDocument(readJson(`fixtures/workflows/${name}.json`)).document!;

describe("Track 5 executionTarget lowering and cross-machine residency", () => {
  it("resolves hierarchical placement paths and supports inner auto reset", () => {
    const regionTargets = new Map<string, string>([
      ["outer", "@gpu-pool"],
      ["outer/inner", "auto"],
    ]);
    const placement = {
      "outer/override": "@ripper",
      top: "local",
    };
    expect(resolveHierarchicalPlacement("top", placement, regionTargets)).toBe(
      "local",
    );
    expect(
      resolveHierarchicalPlacement("outer/step", placement, regionTargets),
    ).toBe("gpu-pool");
    expect(
      resolveHierarchicalPlacement(
        "outer/inner/step",
        placement,
        regionTargets,
      ),
    ).toBeUndefined();
    expect(
      resolveHierarchicalPlacement(
        "outer/override/leaf",
        placement,
        regionTargets,
      ),
    ).toBe("ripper");
  });

  it("co-locates unplaced shared-pack producers with remote-placed consumers across full routes", () => {
    const doc = loadWorkflow("minimal");
    const resolve: CompileInput["resolve"] = (type) => {
      const schema = backendResolve(type);
      if (!schema) return undefined;
      return {
        ...schema,
        residentAffinity: {
          types: ["MODEL", "CLIP", "VAE"],
          routes: [
            { process: "local:shared", pack: "models", worker: "local" },
            { process: "ripper:shared", pack: "models", worker: "ripper" },
          ],
        },
      };
    };
    const result = compile({
      document: doc,
      revision: 1,
      resolve,
      scope: { kind: "full" },
      connection: asConnectionId("c0"),
      schemaHash: "h0",
      graphFeatures: ["regions", "typedLiteral"],
      placement: { n1: "ripper" },
    });
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(
      true,
    );
  });

  it("rejects machine-resident CLIP crossing distinct execution targets while allowing transferable IMAGE", () => {
    const minimal = loadWorkflow("minimal");
    const rootMinimal = minimal.graphs[minimal.root]!;
    // minimal.json: n0 (CheckpointLoaderSimple) -> n1 (CLIPTextEncode) via CLIP ('out1' -> 'clip')
    const mismatchDoc: WorkflowDocument = {
      ...minimal,
      graphs: {
        [minimal.root]: {
          ...rootMinimal,
          nodes: {
            n0: { ...rootMinimal.nodes["n0"]!, executionTarget: "local" },
            n1: { ...rootMinimal.nodes["n1"]!, executionTarget: "@ripper" },
          },
        },
      },
    };
    expect(
      validateDocumentShape(JSON.parse(JSON.stringify(mismatchDoc))),
    ).toEqual([]);
    const failed = compile({
      document: mismatchDoc,
      revision: 1,
      resolve: backendResolve,
      scope: { kind: "full" },
      connection: asConnectionId("c0"),
      schemaHash: "h0",
      graphFeatures: ["regions", "typedLiteral"],
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      const boundaryErrors = failed.diagnostics.filter(
        (d) => d.code === "dinksterGraph.crossMachineResidentBoundary",
      );
      expect(boundaryErrors.length).toBe(1);
      expect(boundaryErrors[0]?.anchor?.occurrence?.node).toBe("n1");
      expect(boundaryErrors[0]?.message).toContain("'CLIP'");
    }

    // exec-basic.json: n0 (EmptyImage) -> n1 (PreviewImage) via transferable IMAGE ('out0' -> 'images')
    const basic = loadWorkflow("exec-basic");
    const rootBasic = basic.graphs[basic.root]!;
    const transferableDoc: WorkflowDocument = {
      ...basic,
      graphs: {
        [basic.root]: {
          ...rootBasic,
          nodes: {
            n0: { ...rootBasic.nodes["n0"]!, executionTarget: "@ripper" },
            n1: { ...rootBasic.nodes["n1"]!, executionTarget: "local" },
          },
        },
      },
    };
    expect(
      validateDocumentShape(JSON.parse(JSON.stringify(transferableDoc))),
    ).toEqual([]);
    const okResult = compile({
      document: transferableDoc,
      revision: 1,
      resolve: backendResolve,
      scope: { kind: "full" },
      connection: asConnectionId("c0"),
      schemaHash: "h0",
      graphFeatures: ["regions", "typedLiteral"],
    });
    expect(
      okResult.ok,
      JSON.stringify(!okResult.ok && okResult.diagnostics),
    ).toBe(true);
    if (okResult.ok) {
      expect(okResult.artifact.placement).toEqual({
        n0: "ripper",
        n1: "local",
      });
    }
  });

  it("lowers subgraph definition and call-site executionTarget overrides and validates nested region paths", () => {
    // exec-subgraph.json: g0.n0 (#g1) -> g0.n1 (PreviewImage), where g1 has n0 (EmptyImage)
    const base = loadWorkflow("exec-subgraph");
    const rootGraph = base.graphs["g0"]!;
    const subGraph = base.graphs["g1"]!;
    const subDoc: WorkflowDocument = {
      ...base,
      graphs: {
        ...base.graphs,
        g0: {
          ...rootGraph,
          nodes: {
            ...rootGraph.nodes,
            n0: { ...rootGraph.nodes["n0"]!, executionTarget: "@cloud-pool" },
          },
        },
        g1: {
          ...subGraph,
          executionTarget: "local",
        },
      },
    };
    expect(validateDocumentShape(JSON.parse(JSON.stringify(subDoc)))).toEqual(
      [],
    );
    const compiled = compile({
      document: subDoc,
      revision: 1,
      resolve: backendResolve,
      scope: { kind: "full" },
      connection: asConnectionId("c0"),
      schemaHash: "h0",
      graphFeatures: ["regions", "typedLiteral"],
    });
    expect(
      compiled.ok,
      JSON.stringify(!compiled.ok && compiled.diagnostics),
    ).toBe(true);
    if (compiled.ok) {
      expect(compiled.artifact.placement).toEqual({ "n0.n0": "cloud-pool" });
    }

    const regionWire: DinksterGraphWire = {
      nodes: {
        src: { nodeType: "Ckpt", inputs: {} },
        loop: {
          region: {
            kind: "repeat",
            executionTarget: "@gpu-b",
            ports: {
              model: { kind: "concrete", types: ["MODEL"] },
              n: { kind: "concrete", types: ["INT"] },
            },
            countPort: "n",
            inputs: {
              model: { $link: { node: "src", output: "MODEL" } },
              n: 2,
            },
            body: {
              nodes: {
                use: {
                  nodeType: "UseModel",
                  inputs: {
                    model: { $link: { node: "$region", output: "model" } },
                  },
                },
              },
            },
            outputs: {},
          },
        },
      },
    };
    expect(hasDinksterGraphPath(regionWire, "loop")).toBe(true);
    expect(hasDinksterGraphPath(regionWire, "loop/use")).toBe(true);
    expect(hasDinksterGraphPath(regionWire, "loop/missing")).toBe(false);

    const ctx: DinksterGraphValidationContext = new Map([
      [
        "src",
        {
          anchor: { occurrence: { instancePath: [], node: asNodeId("src") } },
          inputTypes: {},
          inputPorts: {},
          outputTypes: { MODEL: { kind: "concrete", name: "MODEL" } },
          outputPorts: {},
        },
      ],
      [
        "loop/use",
        {
          anchor: {
            occurrence: {
              instancePath: [asNodeId("loop")],
              node: asNodeId("use"),
            },
          },
          inputTypes: { model: { kind: "concrete", name: "MODEL" } },
          inputPorts: {},
          outputTypes: {},
          outputPorts: {},
        },
      ],
    ]);
    const diags = validateDinksterGraph(regionWire, ctx, { src: "local" });
    expect(
      diags.some(
        (d) => d.code === "dinksterGraph.crossMachineResidentBoundary",
      ),
    ).toBe(true);
  });
});
