/**
 * Execution-overlay binding tests: which execution a tab's canvas overlay
 * shows. Frozen tabs are permanently bound to their execution; live tabs
 * follow their lineage's latest run unless explicitly pinned to one. Pins
 * are VIEW state - per tab, never serialized, never crossing lineages.
 *
 * Executions are registered through REAL compiles of authored fixture
 * documents (same artifact shape the queue path produces), so lineage/hash
 * plumbing is exercised honestly rather than faked.
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  asConnectionId,
  asPromptId,
  compile,
  type CompileArtifact,
  type ExecutionRef,
} from "@dinkster/core";
import { AppState, type Tab } from "../src/app-state.js";
import {
  layoutGroups,
  singleGroupLayout,
  splitGroup,
} from "../src/editor-layout.js";
import { historicalRegistry, historicalSchemas } from "./historical-schemas.js";
import { createWorkflowApp } from "./fixtures/workflow-app.js";

// AppState builds its WS url from the page origin; give the node test env one.
(globalThis as { location?: unknown }).location = {
  protocol: "http:",
  host: "test",
};

const root = join(dirname(fileURLToPath(import.meta.url)), "../../core");
const resolve = (type: string) => historicalSchemas.get(type);

const CONNECTION = asConnectionId("local");

let app: AppState;
let basic: Tab;
let subgraph: Tab;
let promptCounter = 0;

/** Compile a live tab's CURRENT document and register it as an execution. */
const run = (tab: Tab, queuedAt: number): ExecutionRef => {
  const result = compile({
    document: tab.store.doc,
    revision: tab.store.revision,
    resolve,
    scope: { kind: "full" },
    connection: CONNECTION,
    schemaHash: "test-schema-hash",
  });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const ref: ExecutionRef = {
    connection: CONNECTION,
    prompt: asPromptId(`p${promptCounter++}`),
  };
  app.store.register(ref, result.artifact as CompileArtifact, queuedAt);
  return ref;
};

beforeEach(async () => {
  app = createWorkflowApp(null);
  for (const name of ["basic", "subgraph"]) {
    await app.openDocument(
      JSON.parse(
        readFileSync(
          join(root, `fixtures/workflows/seed-${name}.json`),
          "utf8",
        ),
      ),
      name,
    );
  }
  const backend = app.backends.get()[0]!;
  backend.registry.set(historicalRegistry(backend.id));
  const tabs = app.tabs.get();
  basic = tabs.find((tab) => tab.id === "lineage-seed-basic")!;
  subgraph = tabs.find((tab) => tab.id === "lineage-seed-subgraph")!;
  expect(basic.store.doc.lineage).not.toBe(subgraph.store.doc.lineage);
});

afterEach(() => {
  app.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("follow-latest default", () => {
  it("a live tab resolves the newest execution of ITS lineage", () => {
    run(basic, 100);
    const newer = run(basic, 200);
    run(subgraph, 300); // other lineage, newer still: must not win
    expect(app.executionForTab(basic)?.ref).toEqual(newer);
    expect(app.overlayModeForTab(basic)).toBe("latest");
  });

  it("lists executions only for the requested workflow lineage", () => {
    const basicOld = run(basic, 100);
    const subgraphRun = run(subgraph, 200);
    const basicNew = run(basic, 300);
    expect(app.executionsForTab(basic).map((entry) => entry.ref)).toEqual([
      basicNew,
      basicOld,
    ]);
    expect(app.executionsForTab(subgraph).map((entry) => entry.ref)).toEqual([
      subgraphRun,
    ]);
  });
});

describe("tab run marks", () => {
  it("shows the last run to end, not the last one queued, and clears cancelled results", () => {
    const slow = run(basic, 100);
    const fast = run(basic, 200);
    expect(app.tabRunState(basic)).toBe("queued");
    app.store.apply({ kind: "started", execution: slow, timestamp: 201 });
    app.store.apply({ kind: "completed", execution: fast, timestamp: 202 });
    expect(app.tabRunState(basic)).toBe("running");
    app.store.apply({
      kind: "error",
      execution: slow,
      timestamp: 400,
      runtimeNodeId: "n0",
      detail: {
        exceptionType: "RuntimeError",
        exceptionMessage: "No image",
        traceback: [],
      },
    });
    expect(app.tabRunState(basic)).toBe("failed");
    const cancelled = run(basic, 500);
    app.store.apply({
      kind: "cancelled",
      execution: cancelled,
      timestamp: 501,
    });
    expect(app.tabRunState(basic)).toBe("idle");
  });

  it("tracks each lineage independently of overlay pins and clears results on edit or a new run", async () => {
    expect(app.tabRunState(basic)).toBe("idle");
    const first = run(basic, 100);
    app.store.apply({ kind: "started", execution: first, timestamp: 101 });
    expect(app.tabRunState(basic)).toBe("running");
    expect(app.tabRunState(subgraph)).toBe("idle");
    app.store.apply({ kind: "completed", execution: first, timestamp: 102 });
    expect(app.tabRunState(basic)).toBe("finished");
    const other = run(subgraph, 200);
    app.store.apply({ kind: "started", execution: other, timestamp: 201 });
    expect(app.tabRunState(subgraph)).toBe("running");
    expect(app.tabRunState(basic)).toBe("finished");
    const edited = await app.dispatchTo(basic, {
      command: "node.move",
      params: {
        graphId: basic.store.doc.root,
        positions: { n0: { x: 419, y: 173 } },
      },
    });
    expect(edited.ok).toBe(true);
    expect(app.tabRunState(basic)).toBe("idle");
    const second = run(basic, 300);
    app.store.apply({ kind: "started", execution: second, timestamp: 301 });
    app.pinExecutionOverlay(basic.id, first);
    expect(app.tabRunState(basic)).toBe("running");
    app.store.apply({ kind: "completed", execution: second, timestamp: 302 });
    expect(app.tabRunState(basic)).toBe("finished");
    const third = run(basic, 400);
    expect(app.tabRunState(basic)).toBe("queued");
    app.store.apply({
      kind: "error",
      execution: third,
      timestamp: 401,
      runtimeNodeId: "n0",
      detail: {
        exceptionType: "RuntimeError",
        exceptionMessage: "No image",
        traceback: [],
      },
    });
    expect(app.tabRunState(basic)).toBe("failed");
    expect(app.tabRunState(subgraph)).toBe("running");
    expect(await app.openExecutionView(second)).toBe(true);
    expect(app.tabRunState(app.activeTab()!)).toBe("finished");
  });
});

describe("document tab actions", () => {
  it.each([false, true])(
    "duplicates workflows and replaces frozen tabs in place (split: %s)",
    async (split) => {
      const ref = run(basic, 100);
      app.store.apply({ kind: "completed", execution: ref, timestamp: 101 });
      const copy = (await app.duplicateTab(basic.id))!;
      expect(copy.title).toBe("basic copy");
      expect(copy.store.doc).toEqual({
        ...basic.store.doc,
        lineage: copy.store.doc.lineage,
      });
      expect(copy.store.doc.lineage).not.toBe(basic.store.doc.lineage);
      expect(copy.store).not.toBe(basic.store);
      expect(app.backendForTab(copy)).toBe(app.backendForTab(basic));
      expect(app.isTabDirty(copy.id)).toBe(true);
      expect(app.tabRunState(copy)).toBe("idle");
      expect(app.activeTabId.get()).toBe(copy.id);
      expect((await app.duplicateTab(basic.id))?.title).toBe("basic copy 2");
      expect(await app.openExecutionView(ref)).toBe(true);
      const frozen = app.activeTab()!;
      app.renameTab(frozen.id, "Not allowed");
      expect(app.activeTab()?.title).toBe(frozen.title);
      const thawed = (await app.duplicateTab(frozen.id))!;
      expect(thawed.title).toBe("basic copy 3");
      expect(thawed.execution).toBeUndefined();
      expect(thawed.editorKind).toBe("graph");
      expect(app.isTabDirty(thawed.id)).toBe(true);
      expect(app.tabs.get()).toContain(frozen);

      const nodeId = Object.keys(
        frozen.store.doc.graphs[frozen.store.doc.root]!.nodes,
      )[0]!;
      const graphId = frozen.store.doc.root;
      expect(
        (
          await app.dispatchTo(frozen, {
            command: "node.move",
            params: { graphId, positions: { [nodeId]: { x: 137, y: 249 } } },
          })
        ).ok,
      ).toBe(true);
      const arranged = frozen.store.doc;
      expect(
        (
          await app.dispatchTo(frozen, {
            command: "node.remove",
            params: { graphId, nodeIds: [nodeId] },
          })
        ).ok,
      ).toBe(false);
      expect(frozen.store.doc).toBe(arranged);
      expect(
        (
          await app.dispatchTo(frozen, {
            command: "batch",
            params: {
              invocations: [
                {
                  command: "node.move",
                  params: {
                    graphId,
                    positions: { [nodeId]: { x: 999, y: 555 } },
                  },
                },
                {
                  command: "batch",
                  params: {
                    invocations: [
                      {
                        command: "node.remove",
                        params: { graphId, nodeIds: [nodeId] },
                      },
                    ],
                  },
                },
              ],
            },
          })
        ).ok,
      ).toBe(false);
      expect(frozen.store.doc).toBe(arranged);
      expect(app.isTabDirty(frozen.id)).toBe(false);
      app.pages.register({
        id: "extra-page",
        title: "Extra Page",
        icon: () => null,
        component: () => null,
      });
      const extraPage = app.pages.open("extra-page")!;
      app.pages.setTabs([
        basic,
        extraPage,
        ...app.pages.tabs().filter((tab) => tab !== basic && tab !== extraPage),
      ]);
      const before = app.pages.tabs().map((tab) => tab.id);
      const layout = singleGroupLayout(before, frozen.id);
      app.editorSplits.layout.set(
        split
          ? splitGroup(layout, layout.focusedGroupId, "column", frozen.id)
          : layout,
      );
      const groups = layoutGroups(app.editorSplits.layout.get().root);
      const replacement = (await app.duplicateTab(frozen.id, true))!;
      expect(app.tabs.get().map((tab) => tab.id)).toEqual(
        before
          .filter((id) => id !== extraPage.id)
          .map((id) => (id === frozen.id ? replacement.id : id)),
      );
      expect(app.pages.tabs().map((tab) => tab.id)).toEqual(
        before.map((id) => (id === frozen.id ? replacement.id : id)),
      );
      expect(layoutGroups(app.editorSplits.layout.get().root)).toEqual(
        groups.map((group) => ({
          ...group,
          tabIds: group.tabIds.map((id) =>
            id === frozen.id ? replacement.id : id,
          ),
          activeTabId:
            group.activeTabId === frozen.id
              ? replacement.id
              : group.activeTabId,
        })),
      );
      expect(replacement.store.doc.view).toEqual(arranged.view);
      expect(replacement.execution).toBeUndefined();
      expect(replacement.title).toBe("basic copy 4");
      expect(app.executionForTab(replacement)).toBeUndefined();
      expect(await app.openExecutionView(ref)).toBe(true);
      expect(app.activeTab()!.store.doc).toEqual(basic.store.doc);
      const beforeReopen = app.pages.tabs().map((tab) => tab.id);
      await app.openDocument(basic.store.doc, "Basic reopened");
      expect(app.pages.tabs().map((tab) => tab.id)).toEqual(beforeReopen);
    },
  );
});

describe("pinning", () => {
  it("pin selects an older run and a NEW run does not replace it", () => {
    const older = run(basic, 100);
    run(basic, 200);
    expect(app.pinExecutionOverlay(basic.id, older)).toBe(true);
    expect(app.executionForTab(basic)?.ref).toEqual(older);
    expect(app.overlayModeForTab(basic)).toBe("pinned");
    run(basic, 300); // arrives while pinned
    expect(app.executionForTab(basic)?.ref).toEqual(older);
  });

  it("follow-latest unpins and immediately resolves the newest run", () => {
    const older = run(basic, 100);
    const newest = run(basic, 200);
    app.pinExecutionOverlay(basic.id, older);
    app.followLatestExecution(basic.id);
    expect(app.executionForTab(basic)?.ref).toEqual(newest);
    expect(app.overlayModeForTab(basic)).toBe("latest");
  });

  it("pins are isolated per tab", () => {
    const basicOld = run(basic, 100);
    run(basic, 200);
    const subLatest = run(subgraph, 300);
    app.pinExecutionOverlay(basic.id, basicOld);
    expect(app.executionForTab(subgraph)?.ref).toEqual(subLatest);
    expect(app.overlayModeForTab(subgraph)).toBe("latest");
  });

  it("rejects pinning an execution from another lineage", () => {
    const subRef = run(subgraph, 100);
    expect(app.pinExecutionOverlay(basic.id, subRef)).toBe(false);
    expect(app.overlayPins.get().has(basic.id)).toBe(false);
  });
});

describe("frozen tabs", () => {
  it("a frozen tab always resolves ITS execution, ignoring pins and newer runs", async () => {
    const ref = run(basic, 100);
    expect(await app.openExecutionView(ref)).toBe(true);
    const frozen = app.activeTab()!;
    const newer = run(basic, 200);
    app.pinExecutionOverlay(basic.id, newer);
    expect(app.executionForTab(frozen)?.ref).toEqual(ref);
  });

  it("lists only the frozen tab exact execution, not sibling runs of its lineage", async () => {
    const frozenRef = run(basic, 100);
    run(basic, 200);
    expect(await app.openExecutionView(frozenRef)).toBe(true);
    expect(
      app.executionsForTab(app.activeTab()!).map((entry) => entry.ref),
    ).toEqual([frozenRef]);
  });
});

describe("view-state lifecycle", () => {
  it("replacing a document via openDocument starts unpinned", async () => {
    const ref = run(basic, 100);
    app.pinExecutionOverlay(basic.id, ref);
    // Reload the same document (same lineage -> same tab id).
    const json = JSON.parse(
      readFileSync(join(root, "fixtures/workflows/seed-basic.json"), "utf8"),
    ) as unknown;
    expect(await app.openDocument(json, "Basic reloaded")).toEqual([]);
    expect(app.overlayPins.get().has(basic.id)).toBe(false);
    expect(app.overlayModeForTab(app.activeTab()!)).toBe("latest");
  });
});
