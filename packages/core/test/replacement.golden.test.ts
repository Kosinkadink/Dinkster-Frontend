/**
 * Replacement rules against GOLDEN payloads emitted by the real backend
 * encoder (dinkster_schema schema_to_wire/rule_to_wire at Dinkster 22898868,
 * schema wire 2; copied byte for byte from goldens/replacements, regenerated with
 * scripts/generate_replacement_goldens.py there, drift-locked backend-side
 * by tests/test_goldens.py).
 *
 * Successor-declared rules decode from native schemas and register at the schema
 * layer. They drive the planner/scanner/command pipeline end to end: predicates match,
 * transforms compute, chains hop sequentially, one dispatch = one undo.
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { coreCommandRegistry } from "../src/commands/core-commands.js";
import { DocumentStore } from "../src/commands/store.js";
import type {
  GraphDef,
  Json,
  WorkflowDocument,
} from "../src/format/document.js";
import {
  asGraphDefId,
  asLineageId,
  asLinkId,
  asNodeId,
  asPortId,
} from "../src/ids.js";
import type { ReplacementRule } from "../src/replace/model.js";
import { createReplacementRegistry } from "../src/replace/registry.js";
import {
  registerSchemaRules,
  replacementInvocation,
  scanReplacements,
} from "../src/replace/scan.js";
import {
  decodeReplacementRulesPayload,
  parseDinksterNodes,
  replacementsHeaderFromDinksterWire,
  resolveSchemasWithReplacementRules,
  type DinksterWireSchema,
  type NodeSchema,
} from "../src/index.js";

// ---------------------------------------------------------------------------
// Fixture loading: the goldens are {"schemas": [schema_wire, ...]} (each wire
// entry self-describes its nodeType); adapt into the GET /api/nodes payload
// shape without touching the schema objects themselves.
// ---------------------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
const loadGolden = (
  name: string,
): {
  raw: readonly (DinksterWireSchema & {
    replacements?: readonly ReplacementRule[];
  })[];
  schemas: ReadonlyMap<string, NodeSchema>;
} => {
  const raw = (
    JSON.parse(
      readFileSync(join(here, `../fixtures/replacements/${name}.json`), "utf8"),
    ) as {
      schemas: (DinksterWireSchema & {
        nodeType: string;
        replacements?: readonly ReplacementRule[];
      })[];
    }
  ).schemas;
  const { schemas, diagnostics } = parseDinksterNodes({
    schemaVersion: 2,
    nodes: Object.fromEntries(raw.map((s) => [s.nodeType, s])),
  });
  expect(diagnostics, `${name}.json must decode clean`).toEqual([]);
  return { raw, schemas };
};

const vocabulary = loadGolden("vocabulary");
const chain = loadGolden("chain");

// ---------------------------------------------------------------------------
// Document builders (same shapes as replacement.test.ts)
// ---------------------------------------------------------------------------

const port = (node: string, portId: string) => ({
  node: asNodeId(node),
  port: asPortId(portId),
});

function graph(
  partial: Omit<Partial<GraphDef>, "id"> & { id: string },
): GraphDef {
  return {
    name: "g",
    nodes: {},
    links: {},
    nets: {},
    reroutes: {},
    nextOrdinal: 100,
    ...partial,
    id: asGraphDefId(partial.id),
  };
}

function doc(graphs: Record<string, GraphDef>, root = "g0"): WorkflowDocument {
  return {
    format: "dinkster-workflow",
    formatVersion: 1,
    lineage: asLineageId("lin1"),
    root: asGraphDefId(root),
    graphs,
    view: { graphs: {} },
  };
}

const node = (id: string, type: string, values: Record<string, Json> = {}) => ({
  id: asNodeId(id),
  type,
  values,
});

const link = (id: string, from: object, to: object) =>
  ({ id: asLinkId(id), from, to }) as GraphDef["links"][string];

function registryOf(g: typeof vocabulary) {
  const registry = createReplacementRegistry();
  expect(registerSchemaRules(registry, g.schemas.values())).toEqual([]);
  return registry;
}

const resolveIn =
  (g: typeof vocabulary) =>
  (type: string): NodeSchema | undefined =>
    g.schemas.get(type);

describe("vocabulary golden: planning against real documents", () => {
  const registry = registryOf(vocabulary);
  const resolve = resolveIn(vocabulary);

  /** legacy node wired image-in + frames-in + both outputs consumed. */
  function wiredLegacy(values: Record<string, Json>): WorkflowDocument {
    return doc({
      g0: graph({
        id: "g0",
        nodes: {
          src: node("src", "Producer"),
          old: node("old", "fixture.legacy", values),
          dst: node("dst", "Consumer"),
        },
        links: {
          l1: link("l1", port("src", "out"), port("old", "image")),
          l2: link("l2", port("src", "list"), port("old", "frames")),
          l3: link("l3", port("old", "result"), port("dst", "in")),
          l4: link("l4", port("old", "mask"), port("dst", "in2")),
        },
      }),
    });
  }

  it("case 0: deep predicate matches; all four mapping kinds execute; apply + undo", () => {
    const d = wiredLegacy({ strength: 40, mode: "fast" });
    const items = scanReplacements(d, registry, resolve);
    expect(items).toHaveLength(1);
    const item = items[0]!;
    expect(item.status).toBe("terminal");
    expect(item.terminalType).toBe("fixture.modern");
    expect(item.hops).toHaveLength(1);
    const plan = item.hops[0]!.plan;
    expect(plan.caseIndex).toBe(0);
    expect(plan.values["intensity"]).toBe(40 * 0.01 + 0.5); // scale with offset
    expect(plan.values["quality"]).toBe("draft"); // enumRename fast -> draft
    expect(plan.values["caption"]).toBe("migrated"); // constant
    expect(item.safe).toBe(true);

    const store = new DocumentStore(d, coreCommandRegistry());
    expect(store.dispatch(replacementInvocation([item], d, resolve)!).ok).toBe(
      true,
    );
    const after = store.doc.graphs.g0!;
    expect(after.nodes.old!.type).toBe("fixture.modern");
    // copy moved the image connection; link moved frames; outputs rewired.
    expect(after.links.l1!.to).toEqual(port("old", "picture"));
    expect(after.links.l2!.to).toEqual(port("old", "frames"));
    expect(after.links.l3!.from).toEqual(port("old", "output"));
    expect(after.links.l4!.from).toEqual(port("old", "alpha"));
    expect(store.undo()).toBe(true);
    expect(store.doc).toEqual(d);
  });

  it("case 1: guarded fan-out routes to the alternate successor, not the carrier", () => {
    // No image connection (case 0 fails) and enabled === false (case 1 matches).
    const d = doc({
      g0: graph({
        id: "g0",
        nodes: {
          old: node("old", "fixture.legacy", { strength: 3, enabled: false }),
        },
      }),
    });
    const item = scanReplacements(d, registry, resolve)[0]!;
    expect(item.hops[0]!.plan.caseIndex).toBe(1);
    expect(item.terminalType).toBe("fixture.alternate");
    expect(item.hops[0]!.plan.values["amount"]).toBe(6); // scale x2, no offset
    expect(item.safe).toBe(true);
  });

  it("fallback: no predicate matches, the unconditional last case still plans", () => {
    const d = doc({
      g0: graph({
        id: "g0",
        // valueEquals(mode,'fast') false, valuePresent(label) true kills the
        // any-branch; image unconnected kills case 0 anyway; enabled !== false.
        nodes: {
          old: node("old", "fixture.legacy", {
            mode: "slow",
            label: "x",
            enabled: true,
          }),
        },
      }),
    });
    const item = scanReplacements(d, registry, resolve)[0]!;
    expect(item.hops[0]!.plan.caseIndex).toBe(2);
    expect(item.terminalType).toBe("fixture.modern");
  });
});

// ---------------------------------------------------------------------------
// chain.json: A -> B -> C, pointers AND executable hops
// ---------------------------------------------------------------------------

describe("chain golden: deprecation + visibility + rules on one schema", () => {
  it("plans and applies the executable chain: hop 2 reads hop 1 transformed state", () => {
    const registry = registryOf(chain);
    const resolve = resolveIn(chain);
    const d = doc({
      g0: graph({
        id: "g0",
        nodes: {
          n: node("n", "fixture.chain-a", { level: 3, mode: "lo" }),
          dst: node("dst", "Consumer"),
        },
        links: { l1: link("l1", port("n", "value"), port("dst", "in")) },
      }),
    });
    const items = scanReplacements(d, registry, resolve);
    expect(items).toHaveLength(1);
    const item = items[0]!;
    expect(item.status).toBe("terminal");
    expect(item.terminalType).toBe("fixture.chain-c");
    expect(item.hops.map((h) => `${h.plan.from}->${h.plan.to}`)).toEqual([
      "fixture.chain-a->fixture.chain-b",
      "fixture.chain-b->fixture.chain-c",
    ]);
    // hop 1: level scaled x10 into amount; mode copied into preset.
    expect(item.hops[0]!.plan.values).toEqual({ amount: 30, preset: "lo" });
    // hop 2 planned against hop 1's OUTPUT: amount=30 and preset='lo' exist
    // only there; enumRename lo -> low proves the vocabulary hop ran second.
    expect(item.hops[1]!.plan.values).toEqual({ amount: 30, profile: "low" });
    expect(item.safe).toBe(true);

    const store = new DocumentStore(d, coreCommandRegistry());
    expect(store.dispatch(replacementInvocation([item], d, resolve)!).ok).toBe(
      true,
    );
    expect(store.revision).toBe(1); // both hops, one revision
    const n = store.doc.graphs.g0!.nodes.n!;
    expect(n.type).toBe("fixture.chain-c");
    expect(n.values).toEqual({ amount: 30, profile: "low" });
    expect(store.doc.graphs.g0!.links.l1!.from).toEqual(port("n", "value")); // survived both output maps
    expect(store.undo()).toBe(true); // one undo step restores A
    expect(store.doc).toEqual(d);
  });
});

// ---------------------------------------------------------------------------
// replace_spread_v1.json: the cases Dinkster's graph migration also checks
// ---------------------------------------------------------------------------

describe("spread golden: one stored list becomes a group of members", () => {
  const spread = loadGolden("replace_spread_v1");
  const registry = registryOf(spread);
  const resolve = resolveIn(spread);
  const { cases } = JSON.parse(
    readFileSync(
      join(here, "../fixtures/replacements/replace_spread_v1.json"),
      "utf8",
    ),
  ) as {
    cases: {
      name: string;
      type: string;
      values: Record<string, Json>;
      expect:
        | { error: { code: string; message: string } }
        | {
            type: string;
            members: Record<string, string[]>;
            values: Record<string, Json>;
            warnings: { code: string; message: string }[];
          };
    }[];
  };

  it.each(cases)("$name", ({ type, values, expect: expected }) => {
    const d = doc({
      g0: graph({ id: "g0", nodes: { n: node("n", type, values) } }),
    });
    const [item] = scanReplacements(d, registry, resolve);
    if ("error" in expected) {
      expect(item!.status).toBe("blocked");
      expect(item!.diagnostics).toContainEqual(
        expect.objectContaining({ severity: "error", ...expected.error }),
      );
      return;
    }
    expect(item!.status).toBe("terminal");
    expect(
      item!.diagnostics.map(({ code, message }) => ({ code, message })),
    ).toEqual(expected.warnings);
    const store = new DocumentStore(d, coreCommandRegistry());
    expect(store.dispatch(replacementInvocation([item!], d, resolve)!).ok).toBe(
      true,
    );
    const after = store.doc.graphs.g0!.nodes.n!;
    expect(after.type).toBe(expected.type);
    expect(after.values).toEqual(expected.values);
    expect(
      Object.fromEntries(
        Object.entries(after.dynamic ?? {}).map(([id, state]) => [
          id,
          state.members,
        ]),
      ),
    ).toEqual(expected.members);
    // Undo restores the node; a group's numbering cursor never rewinds, so `dynamic` may keep its seq.
    expect(store.undo()).toBe(true);
    expect(store.doc.graphs.g0!.nodes.n!).toMatchObject({ type, values });
  });
});

describe("separate replacement table: fetched only when a document needs it", () => {
  it("plans replacements after fetching rules for a matching source type and skips fetching otherwise", async () => {
    const rulesObject: Record<string, readonly ReplacementRule[]> = {};
    const strippedNodes: Record<string, DinksterWireSchema> = {};
    const sources = new Set<string>();
    for (const entry of vocabulary.raw as readonly (DinksterWireSchema & {
      nodeType: string;
      replacements?: readonly ReplacementRule[];
    })[]) {
      const { replacements, ...withoutRules } = entry;
      strippedNodes[entry.nodeType] = withoutRules;
      if (replacements && replacements.length > 0) {
        rulesObject[entry.nodeType] = replacements;
        for (const rule of replacements) sources.add(rule.from);
      }
    }
    const hash = "a".repeat(64);
    const payload = {
      schemaVersion: 1,
      dinkster: {
        version: "0.0.21",
        schemaWire: 2,
        replacements: { hash, sources: [...sources].sort() },
      },
      nodes: strippedNodes,
    };
    const { schemas, diagnostics } = parseDinksterNodes(payload);
    expect(diagnostics).toEqual([]);
    const header = replacementsHeaderFromDinksterWire(payload)!;
    expect(header).toEqual({
      hash,
      sources: ["fixture.indexed-legacy", "fixture.legacy"],
    });
    const replacementMeta = {
      hash: header.hash,
      sources: new Set(header.sources),
    };

    const requestedHashes: string[] = [];
    const fetchRules = async (requested: string) => {
      requestedHashes.push(requested);
      return decodeReplacementRulesPayload(rulesObject);
    };

    const cleanDoc = doc({
      g0: graph({
        id: "g0",
        nodes: { current: node("current", "fixture.modern") },
      }),
    });
    const cleanResolved = await resolveSchemasWithReplacementRules(
      cleanDoc,
      schemas,
      replacementMeta,
      fetchRules,
    );
    expect(requestedHashes).toEqual([]);
    const cleanRegistry = createReplacementRegistry();
    expect(
      registerSchemaRules(cleanRegistry, cleanResolved.schemas.values()),
    ).toEqual([]);
    expect(
      scanReplacements(cleanDoc, cleanRegistry, (type) =>
        cleanResolved.schemas.get(type),
      ),
    ).toEqual([]);

    const legacyDoc = doc({
      g0: graph({
        id: "g0",
        nodes: {
          old: node("old", "fixture.legacy", { strength: 3, enabled: false }),
        },
      }),
    });
    const legacyResolved = await resolveSchemasWithReplacementRules(
      legacyDoc,
      schemas,
      replacementMeta,
      fetchRules,
    );
    expect(requestedHashes).toEqual([hash]);
    expect(legacyResolved.diagnostics).toEqual([]);
    const legacyRegistry = createReplacementRegistry();
    expect(
      registerSchemaRules(legacyRegistry, legacyResolved.schemas.values()),
    ).toEqual([]);
    const items = scanReplacements(legacyDoc, legacyRegistry, (type) =>
      legacyResolved.schemas.get(type),
    );
    expect(items).toHaveLength(1);
    expect(items[0]!.status).toBe("terminal");
    expect(items[0]!.terminalType).toBe("fixture.alternate");
    expect(items[0]!.hops[0]!.plan.values["amount"]).toBe(6);
  });
});
