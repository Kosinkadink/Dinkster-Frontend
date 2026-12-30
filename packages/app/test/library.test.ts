/**
 * Workflow library orchestration: saveWorkflow create/patch with the
 * one-retry conflict discipline, openFromLibrary linking (record + backend
 * home), and the advisory sourceDocument stamp on queue - uploaded once
 * per document revision, degrading to an unstamped submission on any
 * failure (a stampless queue is always valid).
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  asPromptId,
  diag,
  type DinksterNodesPayload,
  type JsonObject,
  type NodeSchema,
} from "@dinkster/core";
import {
  buildDinksterRegistry,
  type HistoryRunRecord,
  type LibraryRecord,
} from "@dinkster/client";
import {
  AppState,
  LIBRARY_SCOPE,
  WORKFLOW_LABEL,
  WORKFLOW_MEDIA_TYPE,
  type Backend,
  type Tab,
} from "../src/app-state.js";
import { createWorkflowApp } from "./fixtures/workflow-app.js";

// AppState builds its WS url from the page origin; give the node test env one.
(globalThis as { location?: unknown }).location = {
  protocol: "http:",
  host: "test",
};

const coreRoot = join(dirname(fileURLToPath(import.meta.url)), "../../core");
const nodesPayload = JSON.parse(
  readFileSync(join(coreRoot, "fixtures/dinkster-nodes.json"), "utf8"),
) as DinksterNodesPayload;

const DIGEST = "blake3:" + "a".repeat(64);
const DIGEST2 = "blake3:" + "b".repeat(64);

/**
 * Saves are chained through a microtask, so a just-issued saveWorkflow()
 * has not captured its snapshot yet. Interleaving tests wait for the
 * upload call - the point where ownership (revision, backend, payload)
 * is pinned - before mutating anything.
 */
async function uploadStarted(upload: {
  mock: { calls: unknown[][] };
}): Promise<void> {
  for (let i = 0; i < 50 && upload.mock.calls.length === 0; i++)
    await Promise.resolve();
  if (upload.mock.calls.length === 0)
    throw new Error("uploadAsset was never called");
}

const record = (over: Partial<LibraryRecord> = {}): LibraryRecord => ({
  id: "r1",
  scope: LIBRARY_SCOPE,
  name: "Saved Flow",
  digest: DIGEST,
  mediaType: WORKFLOW_MEDIA_TYPE,
  labels: [WORKFLOW_LABEL],
  created: 1,
  modified: 2,
  revision: 1,
  ...over,
});

/** Two chained std.math.add_ints; no output node, so queue scope is partial. */
const CHAIN_DOC = {
  format: "dinkster-workflow",
  formatVersion: 1,
  lineage: "lineage-library-test",
  root: "g0",
  graphs: {
    g0: {
      id: "g0",
      name: "root",
      nodes: {
        n0: { id: "n0", type: "std.math.add_ints", values: { a: 3, b: 4 } },
        n1: { id: "n1", type: "std.math.add_ints", values: { b: 10 } },
      },
      links: {
        l2: {
          id: "l2",
          from: { node: "n0", port: "sum" },
          to: { node: "n1", port: "a" },
        },
      },
      nets: {},
      reroutes: {},
      nextOrdinal: 3,
    },
  },
  view: {
    graphs: {
      g0: {
        nodes: {
          n0: { position: { x: 0, y: 0 } },
          n1: { position: { x: 200, y: 0 } },
        },
      },
    },
  },
};

let app: AppState;

beforeEach(() => {
  app = createWorkflowApp(null);
});

afterEach(() => {
  app.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A native backend with live schemas, plus the CHAIN_DOC tab targeted at it. */
async function nativeSetup(added = app.addBackend("http://native:8000", "Native", false, "dinkster")): Promise<{
  backend: Extract<Backend, { protocol: "dinkster" }>;
  tab: Tab;
}> {
  if (!added || added.protocol !== "dinkster")
    throw new Error("addBackend rejected");
  added.registry.set(buildDinksterRegistry(added.id, nodesPayload));
  expect(await app.openDocument(CHAIN_DOC, "Chain")).toEqual([]);
  const tab = app.activeTab()!;
  app.setTabTarget(tab.id, added.id);
  return { backend: added, tab };
}

describe("saved blueprint actions", () => {
  it("shows the library after a tab rename but ignores a closed and reopened document", async () => {
    const { backend } = await nativeSetup();
    const document = JSON.parse(
      readFileSync(
        join(coreRoot, "fixtures/workflows/seed-subgraph.json"),
        "utf8",
      ),
    );
    expect(await app.openDocument(document, "Blueprint source")).toEqual([]);
    const tab = app.activeTab()!;
    app.setTabTarget(tab.id, backend.id);
    vi.spyOn(backend.connection, "uploadAsset").mockResolvedValue(DIGEST);
    vi.spyOn(backend.connection, "createLibraryRecord").mockResolvedValue(
      record({ labels: ["blueprint"] }),
    );
    expect(await app.saveSubgraphAsBlueprint(tab.id, "g0", "n0")).toBe(true);
    const action = app.toastNotifications.get().at(-1)!.action!;

    expect(await app.renameTab(tab.id, "Renamed source")).toBeUndefined();
    action.onSelect();
    expect(app.blueprintLibraryRequest.get()).toEqual({});

    app.blueprintLibraryRequest.set(undefined);
    app.closeTab(tab.id);
    expect(await app.openDocument(document, "Reopened source")).toEqual([]);
    app.setTabTarget(app.activeTab()!.id, backend.id);
    action.onSelect();
    expect(app.blueprintLibraryRequest.get()).toBeUndefined();
  });
});

describe("saveWorkflow", () => {
  it("keeps distinct workflow names across saved records, open drafts, gaps and refused writes", async () => {
    const { backend } = await nativeSetup();
    app.backends.set([backend]);
    for (const tab of app.tabs.get()) app.closeTab(tab.id);
    const base = "Untitled";
    const mediaType = WORKFLOW_MEDIA_TYPE;
    const records = [
      record({ id: "base", name: base, mediaType }),
      record({ id: "third", name: `${base} 3`, mediaType }),
    ];
    vi.spyOn(backend.connection, "listLibrary").mockImplementation(
      async ({ cursor }) =>
        cursor === undefined
          ? { records: records.slice(0, 1), cursor: "rest" }
          : { records: records.slice(1) },
    );
    vi.spyOn(backend.connection, "uploadAsset").mockResolvedValue(DIGEST);
    vi.spyOn(backend.connection, "createLibraryRecord").mockImplementation(
      async (args) => {
        const saved = record({ ...args, id: `saved-${records.length}` });
        records.push(saved);
        return saved;
      },
    );
    const names: string[] = [];
    const ids: string[] = [];
    for (let index = 0; index < 5; index++) {
      const created = await app.createWorkflow();
      names.push(created.title);
      ids.push(created.id);
    }
    expect(names).toEqual([
      `${base} 2`,
      `${base} 4`,
      `${base} 5`,
      `${base} 6`,
      `${base} 7`,
    ]);
    const rename = (id: string, title: string) => app.renameTab(id, title);
    expect(await rename(ids[0]!, `${base} 5`)).toBe(
      "A workflow with this name already exists.",
    );
    expect(await rename(ids[0]!, base)).toBe(
      "A workflow with this name already exists.",
    );
    const simultaneous = await Promise.all([
      rename(ids[0]!, "Shared title"),
      rename(ids[1]!, "Shared title"),
    ]);
    expect(
      simultaneous.filter((problem) => problem === undefined),
    ).toHaveLength(1);
    expect(simultaneous.filter((problem) => problem !== undefined)).toEqual([
      "A workflow with this name already exists.",
    ]);
    await rename(ids[0]!, names[0]!);
    await rename(ids[1]!, names[1]!);
    for (const id of ids) expect(await app.saveWorkflow(id)).toBe(true);
    expect(records.slice(2).map((saved) => saved.name)).toEqual(names);
    expect(records.slice(0, 2).map((saved) => saved.name)).toEqual([
      base,
      `${base} 3`,
    ]);
    for (const id of ids) app.closeTab(id);
    const next = await app.createWorkflow();
    expect(next.title).toBe(`${base} 8`);
  });

  it.each(["available", "denied", "edited", "timed out"] as const)(
    "saves an early snapshot with optional location lookup %s",
    async (outcome) => {
      const { backend } = await nativeSetup();
      const source: NodeSchema = {
        type: "test.asset-location",
        displayName: "Asset location",
        category: "test",
        source: "v3",
        isOutputNode: false,
        body: [
          {
            kind: "input",
            id: "a",
            type: {
              kind: "asset",
              element: { kind: "concrete", name: "DATA" },
            },
            optional: false,
          },
          {
            kind: "input",
            id: "b",
            type: { kind: "concrete", name: "INT" },
            optional: false,
          },
          {
            kind: "output",
            id: "sum",
            type: { kind: "concrete", name: "INT" },
            isList: false,
          },
        ],
      };
      const catalog = backend.registry.get()!;
      const schemas = new Map([...catalog.schemas, [source.type, source]]);
      backend.registry.set({
        ...catalog,
        schemas,
        resolve: (type) => schemas.get(type),
      });
      const deadline = new AbortController();
      const timeout = vi
        .spyOn(AbortSignal, "timeout")
        .mockReturnValue(deadline.signal);
      vi.spyOn(backend.connection.status, "get").mockReturnValue("connected");
      vi.spyOn(backend.connection, "checkAssetAvailability").mockResolvedValue([
        { digest: DIGEST, status: "available" },
      ]);
      let resolve!: (paths: readonly string[]) => void;
      let reject!: (error: Error) => void;
      const pending = new Promise<readonly string[]>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      const locations = vi
        .spyOn(backend.connection, "fetchAssetLocations")
        .mockReturnValue(pending);
      const upload = vi
        .spyOn(backend.connection, "uploadAsset")
        .mockResolvedValue(DIGEST2);
      vi.spyOn(backend.connection, "createLibraryRecord").mockResolvedValue(
        record({ digest: DIGEST2 }),
      );
      const asset = {
        digest: DIGEST,
        name: "early.png",
        size: 19,
        mediaType: "image/png",
        virtualPath: "input/early.png",
      };
      await app.openDocument(
        {
          ...CHAIN_DOC,
          graphs: {
            g0: {
              ...CHAIN_DOC.graphs.g0,
              nodes: {
                ...CHAIN_DOC.graphs.g0.nodes,
                n0: {
                  ...CHAIN_DOC.graphs.g0.nodes.n0,
                  type: source.type,
                  values: { a: asset, b: 4 },
                },
              },
            },
          },
        },
        "Early save",
      );
      const tab = app.activeTab()!;
      app.setTabTarget(tab.id, backend.id);
      const saving = app.saveWorkflow(tab.id);
      await vi.waitFor(() => expect(locations).toHaveBeenCalled());
      expect(upload).not.toHaveBeenCalled();
      if (outcome === "edited") {
        expect(
          (
            await app.dispatchTo(tab, {
              command: "node.setValues",
              params: {
                graphId: "g0",
                nodeId: "n0",
                values: { a: { ...asset, digest: DIGEST2 } },
              },
            })
          ).ok,
        ).toBe(true);
      }
      if (outcome === "denied") reject(new Error("operator access denied"));
      else if (outcome === "available")
        resolve(["/machine/original/early.png"]);
      else if (outcome === "timed out") deadline.abort();
      // An edit cancels the old observation even if its transport never settles.
      expect(await saving).toBe(true);
      const saved = JSON.parse(upload.mock.calls[0]![0] as string);
      expect(saved.graphs.g0.nodes.n0.values.a).toEqual(asset);
      if (outcome === "available") {
        expect(saved.meta.ext["dinkster.assetLocations"]).toEqual({
          version: 1,
          observations: [
            {
              graph: "g0",
              node: "n0",
              input: "a",
              index: 0,
              digest: DIGEST,
              machine: "Native",
              paths: ["/machine/original/early.png"],
            },
          ],
        });
        expect(tab.store.revision).toBe(0);
      } else
        expect(saved.meta?.ext?.["dinkster.assetLocations"]).toBeUndefined();
      if (outcome === "edited") {
        expect(app.isTabDirty(tab.id)).toBe(true);
        resolve(["/stale/path"]);
      }
      if (outcome === "timed out") {
        resolve(["/late/path"]);
        await Promise.resolve();
        expect(JSON.stringify(app.exportDocument(tab.id))).not.toContain(
          "/late/path",
        );
      }
      app.dispose();
      timeout.mockRestore();
    },
  );

  it("uploads the document and creates a labeled record; re-save patches it", async () => {
    const { backend, tab } = await nativeSetup();
    const upload = vi
      .spyOn(backend.connection, "uploadAsset")
      .mockResolvedValueOnce(DIGEST)
      .mockResolvedValueOnce(DIGEST2);
    const create = vi
      .spyOn(backend.connection, "createLibraryRecord")
      .mockResolvedValue(record());
    const patch = vi
      .spyOn(backend.connection, "patchLibraryRecord")
      .mockResolvedValue({
        ok: true,
        record: record({ digest: DIGEST2, revision: 2 }),
      });

    app.problems.report(tab.id, [
      diag(
        "info",
        "import",
        "import.notice",
        "Sampler: saved seed format is upgraded",
      ),
      diag(
        "warning",
        "schema",
        "schema.notice",
        "Sampler: backend schema is unavailable",
      ),
    ]);

    expect(await app.saveWorkflow(tab.id)).toBe(true);
    expect(
      app.problems.get().some((entry) => entry.code === "import.notice"),
    ).toBe(false);
    expect(
      app.problems.get().some((entry) => entry.code === "schema.notice"),
    ).toBe(true);
    expect(app.isTabDirty(tab.id)).toBe(false);
    expect(app.toastNotifications.get().at(-1)?.message).toBe(
      "Saved to Native library",
    );
    // The uploaded bytes are the tab's own document (stamping is advisory
    // and registry-dependent; the FORMAT is what must round-trip).
    const uploadedBody = upload.mock.calls[0]![0];
    expect(typeof uploadedBody).toBe("string");
    const uploaded = JSON.parse(uploadedBody as string) as Record<
      string,
      unknown
    >;
    expect(uploaded["format"]).toBe("dinkster-workflow");
    expect(uploaded["lineage"]).toBe("lineage-library-test");
    expect(uploadedBody).not.toContain("import.notice");
    expect(create).toHaveBeenCalledWith({
      scope: LIBRARY_SCOPE,
      name: "Chain",
      digest: DIGEST,
      mediaType: WORKFLOW_MEDIA_TYPE,
      labels: [WORKFLOW_LABEL],
    });
    expect(patch).not.toHaveBeenCalled();

    const edit = app.dispatchEditInBackground(tab, {
      command: "node.move",
      params: { graphId: "g0", positions: { n0: { x: 25, y: 73 } } },
    });

    // Ctrl+S immediately after pointer-up must include the move still in the worker.
    expect(await app.saveWorkflow(tab.id)).toBe(true);
    expect((await edit).ok).toBe(true);
    expect(
      JSON.parse(String(upload.mock.calls[1]![0])).view.graphs.g0.nodes.n0
        .position,
    ).toEqual({ x: 25, y: 73 });
    expect(app.isTabDirty(tab.id)).toBe(false);
    expect(patch).toHaveBeenCalledWith("r1", {
      scope: LIBRARY_SCOPE,
      revision: 1,
      digest: DIGEST2,
    });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("keeps a rename during Save dirty and writes it only on the next Save", async () => {
    const { backend, tab } = await nativeSetup();
    let release!: (digest: string) => void;
    const upload = vi
      .spyOn(backend.connection, "uploadAsset")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValue(DIGEST2);
    const create = vi
      .spyOn(backend.connection, "createLibraryRecord")
      .mockResolvedValue(record());
    const patch = vi
      .spyOn(backend.connection, "patchLibraryRecord")
      .mockResolvedValue({
        ok: true,
        record: record({ name: "New name", revision: 2 }),
      });
    const saving = app.saveWorkflow(tab.id);
    await uploadStarted(upload);
    await app.renameTab(tab.id, "  New name  ");
    expect(app.activeTab()?.title).toBe("New name");
    expect(app.activeTab()?.store).toBe(tab.store);
    expect(patch).not.toHaveBeenCalled();
    release(DIGEST);
    expect(await saving).toBe(true);
    expect(app.isTabDirty(tab.id)).toBe(true);
    expect(await app.saveWorkflow(tab.id)).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith("r1", {
      scope: LIBRARY_SCOPE,
      revision: 1,
      digest: DIGEST2,
      name: "New name",
    });
    expect(app.isTabDirty(tab.id)).toBe(false);
  });

  it("a stale-revision conflict re-reads and retries exactly once", async () => {
    const { backend, tab } = await nativeSetup();
    vi.spyOn(backend.connection, "uploadAsset").mockResolvedValue(DIGEST2);
    vi.spyOn(backend.connection, "createLibraryRecord").mockResolvedValue(
      record(),
    );
    const patch = vi
      .spyOn(backend.connection, "patchLibraryRecord")
      .mockResolvedValueOnce({ ok: false, conflict: true })
      .mockResolvedValueOnce({
        ok: true,
        record: record({ revision: 6, digest: DIGEST2 }),
      });
    const get = vi
      .spyOn(backend.connection, "getLibraryRecord")
      .mockResolvedValue(record({ revision: 5, name: "Renamed Elsewhere" }));

    expect(await app.saveWorkflow(tab.id)).toBe(true); // create + link
    expect(await app.saveWorkflow(tab.id)).toBe(true); // conflict -> re-read -> retry
    expect(get).toHaveBeenCalledWith("r1", LIBRARY_SCOPE);
    // The retry presents the FRESH revision and repoints only the digest -
    // the rename made elsewhere survives.
    expect(patch).toHaveBeenNthCalledWith(2, "r1", {
      scope: LIBRARY_SCOPE,
      revision: 5,
      digest: DIGEST2,
    });
  });

  it("a deleted record falls back to creating a new one", async () => {
    const { backend, tab } = await nativeSetup();
    vi.spyOn(backend.connection, "uploadAsset").mockResolvedValue(DIGEST);
    const create = vi
      .spyOn(backend.connection, "createLibraryRecord")
      .mockResolvedValueOnce(record())
      .mockResolvedValueOnce(record({ id: "r2" }));
    vi.spyOn(backend.connection, "patchLibraryRecord").mockResolvedValue({
      ok: false,
      conflict: true,
    });
    vi.spyOn(backend.connection, "getLibraryRecord").mockResolvedValue(
      undefined,
    );

    expect(await app.saveWorkflow(tab.id)).toBe(true);
    expect(await app.saveWorkflow(tab.id)).toBe(true);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])("Save As keeps the saved original across restart with delayed draft cleanup: %s", async (delayedCleanup) => {
    if (delayedCleanup) {
      const removeItem = localStorage.removeItem.bind(localStorage);
      vi.spyOn(localStorage, "removeItem").mockImplementation((key) => {
        if (!key.includes("openTabsDocumentCandidate.")) removeItem(key);
      });
    }
    const { backend, tab } = await nativeSetup();
    const other = await app.createWorkflow();
    app.activeTabId.set(tab.id);
    const titles = app.tabs.get().map((open) => open.title);
    const records: LibraryRecord[] = [];
    vi.spyOn(backend.connection, "listLibrary").mockImplementation(
      async () => ({ records: [...records] }),
    );
    const upload = vi
      .spyOn(backend.connection, "uploadAsset")
      .mockResolvedValueOnce(DIGEST)
      .mockResolvedValue(DIGEST2);
    const create = vi
      .spyOn(backend.connection, "createLibraryRecord")
      .mockImplementation(async (args) => {
        const saved = record({ ...args, id: `r${records.length + 1}` });
        records.push(saved);
        return saved;
      });
    const patch = vi
      .spyOn(backend.connection, "patchLibraryRecord")
      .mockResolvedValue({
        ok: true,
        record: record({
          id: "r2",
          name: "Chain copy",
          digest: DIGEST2,
          revision: 2,
        }),
      });
    expect(await app.saveWorkflow(tab.id)).toBe(true);
    expect(
      (
        await app.dispatchTo(tab, {
          command: "node.move",
          params: { graphId: "g0", positions: { n0: { x: 25, y: 25 } } },
        })
      ).ok,
    ).toBe(true);

    expect(await app.saveWorkflowAs(tab.id, "Chain")).toBe(
      "A workflow with this name already exists.",
    );
    expect(await app.saveWorkflowAs(tab.id, other.title)).toBe(
      "A workflow with this name already exists.",
    );
    await app.prepareForReload();
    expect(await app.saveWorkflowAs(tab.id, " Chain copy ")).toBeUndefined();

    expect(patch).not.toHaveBeenCalled();
    expect(
      records.map(({ id, name, digest }) => ({ id, name, digest })),
    ).toEqual([
      { id: "r1", name: "Chain", digest: DIGEST },
      { id: "r2", name: "Chain copy", digest: DIGEST2 },
    ]);
    const saved = JSON.parse(upload.mock.calls[1]![0] as string) as {
      lineage: string;
      view: {
        graphs: Record<
          string,
          { nodes: Record<string, { position: unknown }> }
        >;
      };
    };
    expect(saved.view.graphs["g0"]!.nodes["n0"]!.position).toEqual({
      x: 25,
      y: 25,
    });
    expect(saved.lineage).not.toBe(tab.id);
    const copy = app.activeTab()!;
    expect(app.tabs.get().map((open) => open.title)).toEqual(
      titles.map((title) => (title === "Chain" ? "Chain copy" : title)),
    );
    expect(copy.id).toBe(saved.lineage);
    expect(app.isTabDirty(copy.id)).toBe(false);

    expect(
      (
        await app.dispatchTo(copy, {
          command: "node.move",
          params: { graphId: "g0", positions: { n0: { x: 50, y: 50 } } },
        })
      ).ok,
    ).toBe(true);
    expect(await app.saveWorkflow(copy.id)).toBe(true);
    expect(patch).toHaveBeenCalledWith(
      "r2",
      expect.objectContaining({ revision: 1 }),
    );
    expect(create).toHaveBeenCalledTimes(2);
    await app.prepareForReload();
    vi.spyOn(backend.connection, "getLibraryRecord").mockResolvedValue(
      records[0],
    );
    vi.spyOn(backend.connection, "fetchAssetText").mockResolvedValue(
      upload.mock.calls[0]![0] as string,
    );
    expect(await app.openFromLibrary("r1", backend.id)).toBe(true);
    expect(
      app.activeTab()!.store.doc.view.graphs["g0"]!.nodes["n0"]!.position,
    ).toEqual({ x: 0, y: 0 });
    expect(app.isTabDirty(tab.id)).toBe(false);
    await app.prepareForReload();
    app.dispose();
    app = new AppState();
    const original = app.tabs.get().find((open) => open.id === tab.id)!;
    expect(original.store.doc.view.graphs["g0"]!.nodes["n0"]!.position).toEqual(
      { x: 0, y: 0 },
    );
    expect(app.isTabDirty(original.id)).toBe(false);
  });

  it.each(["cancelled", "failed"])(
    "keeps unsaved work after a %s Save As and restart",
    async (outcome) => {
      const { backend, tab } = await nativeSetup();
      vi.spyOn(backend.connection, "createLibraryRecord").mockResolvedValue(
        record({ name: "Chain" }),
      );
      const upload = vi
        .spyOn(backend.connection, "uploadAsset")
        .mockResolvedValue(DIGEST);
      expect(await app.saveWorkflow(tab.id)).toBe(true);
      expect(
        (
          await app.dispatchTo(tab, {
            command: "node.move",
            params: { graphId: "g0", positions: { n0: { x: 73, y: 19 } } },
          })
        ).ok,
      ).toBe(true);
      await app.prepareForReload();
      if (outcome === "failed") {
        upload.mockRejectedValue(new Error("save failed"));
        await app.saveWorkflowAs(tab.id, "Truck copy");
        expect(
          app.problems
            .get()
            .some((problem) => problem.code === "library.saveFailed"),
        ).toBe(true);
      } else {
        // The name field is cancelled before submitting a Save As.
        app.saveAsRequest.set(tab.id);
        app.saveAsRequest.set(undefined);
      }
      const draftId = app.activeTab()!.id;
      expect(app.isTabDirty(draftId)).toBe(true);
      await app.prepareForReload();
      app.dispose();
      app = new AppState();
      const draft = app.tabs.get().find((open) => open.id === draftId)!;
      expect(draft.store.doc.view.graphs["g0"]!.nodes["n0"]!.position).toEqual({
        x: 73,
        y: 19,
      });
      expect(app.isTabDirty(draft.id)).toBe(true);
    },
  );

  it("failures land in Problems and return false", async () => {
    const { backend, tab } = await nativeSetup();
    app.problems.report(tab.id, [
      diag(
        "info",
        "import",
        "import.notice",
        "Sampler: saved seed format is upgraded",
      ),
    ]);
    vi.spyOn(backend.connection, "uploadAsset").mockRejectedValue(
      new Error("boom"),
    );
    expect(await app.saveWorkflow(tab.id)).toBe(false);
    expect(
      app.problems.get().some((entry) => entry.code === "import.notice"),
    ).toBe(true);
    expect(
      app.problems.get().some((d) => d.code === "library.saveFailed"),
    ).toBe(true);
    expect(app.toastNotifications.get().at(-1)?.message).toBe(
      "The workflow could not be saved on Native.",
    );
  });

  it("AP2: an edit made while the save is in flight keeps the tab dirty", async () => {
    const { backend, tab } = await nativeSetup();
    let release!: (digest: string) => void;
    const upload = vi.spyOn(backend.connection, "uploadAsset").mockReturnValue(
      new Promise((r) => {
        release = r;
      }),
    );
    vi.spyOn(backend.connection, "createLibraryRecord").mockResolvedValue(
      record(),
    );
    const saving = app.saveWorkflow(tab.id);
    await uploadStarted(upload); // the snapshot + revision are now captured
    const edit = await app.dispatchTo(tab, {
      command: "node.move",
      params: { graphId: "g0", positions: { n0: { x: 50, y: 50 } } },
    });
    expect(edit.ok).toBe(true);
    release(DIGEST);
    expect(await saving).toBe(true);
    // The record holds the pre-edit snapshot; the newer edit is unsaved.
    expect(app.isTabDirty(tab.id)).toBe(true);
    expect(app.toastNotifications.get().at(-1)?.message).toContain(
      "newer changes remain unsaved",
    );
  });

  it("AP2: concurrent saves serialize - one record, then a patch, never duplicates", async () => {
    const { backend, tab } = await nativeSetup();
    vi.spyOn(backend.connection, "uploadAsset").mockResolvedValue(DIGEST);
    const create = vi
      .spyOn(backend.connection, "createLibraryRecord")
      .mockResolvedValue(record());
    const patch = vi
      .spyOn(backend.connection, "patchLibraryRecord")
      .mockResolvedValue({ ok: true, record: record({ revision: 2 }) });
    const [first, second] = await Promise.all([
      app.saveWorkflow(tab.id),
      app.saveWorkflow(tab.id),
    ]);
    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    // The second save ran AFTER the first and patched the record it linked.
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith("r1", {
      scope: LIBRARY_SCOPE,
      revision: 1,
      digest: DIGEST,
    });
  });

  it("AP2: a same-lineage replacement tab inherits neither the link nor the clean flag", async () => {
    const { backend, tab } = await nativeSetup();
    let release!: (digest: string) => void;
    const upload = vi.spyOn(backend.connection, "uploadAsset").mockReturnValue(
      new Promise((r) => {
        release = r;
      }),
    );
    const create = vi
      .spyOn(backend.connection, "createLibraryRecord")
      .mockResolvedValueOnce(record())
      .mockResolvedValueOnce(record({ id: "r2" }));
    const patch = vi.spyOn(backend.connection, "patchLibraryRecord");
    const saving = app.saveWorkflow(tab.id);
    await uploadStarted(upload); // ownership captured against the ORIGINAL tab
    // Replace the tab mid-save: same lineage, same tab id, NEW session.
    expect(await app.openDocument(CHAIN_DOC, "Chain (reopened)")).toEqual([]);
    const replacement = app.activeTab()!;
    expect(replacement.id).toBe(tab.id);
    expect(replacement.store).not.toBe(tab.store);
    release(DIGEST);
    expect(await saving).toBe(true); // the record WAS written...
    expect(app.isTabDirty(replacement.id)).toBe(true); // ...but the replacement stays dirty
    // ...and unlinked: its own save must CREATE, not patch the old record.
    vi.spyOn(backend.connection, "uploadAsset").mockResolvedValue(DIGEST2);
    app.setTabTarget(replacement.id, backend.id);
    expect(await app.saveWorkflow(replacement.id)).toBe(true);
    expect(create).toHaveBeenCalledTimes(2);
    expect(patch).not.toHaveBeenCalled();
  });

  it("AP2: an old save cannot steal or delete the link openFromLibrary installs mid-flight", async () => {
    const { backend, tab } = await nativeSetup();
    // Link the tab first so the blocked save enters the patch path.
    vi.spyOn(backend.connection, "uploadAsset").mockResolvedValueOnce(DIGEST);
    vi.spyOn(backend.connection, "createLibraryRecord").mockResolvedValue(
      record(),
    );
    expect(await app.saveWorkflow(tab.id)).toBe(true);

    // Old save blocks in upload; its ownership (including the r1 link) is
    // captured once uploadAsset is entered.
    let release!: (digest: string) => void;
    const upload = vi.spyOn(backend.connection, "uploadAsset").mockReturnValue(
      new Promise((r) => {
        release = r;
      }),
    );
    const patch = vi
      .spyOn(backend.connection, "patchLibraryRecord")
      .mockResolvedValue({ ok: false, conflict: true });
    // The refetch says r1 is gone: the old save falls back to CREATE.
    vi.spyOn(backend.connection, "getLibraryRecord").mockImplementation(
      async (id: string) =>
        id === "rNew"
          ? record({ id: "rNew", revision: 7, digest: DIGEST2 })
          : undefined,
    );
    vi.spyOn(backend.connection, "fetchAssetText").mockResolvedValue(
      JSON.stringify(CHAIN_DOC),
    );
    const saving = app.saveWorkflow(tab.id);
    await uploadStarted(upload);

    // openFromLibrary replaces the same-lineage tab and links it to rNew.
    expect(await app.openFromLibrary("rNew", backend.id)).toBe(true);
    const replacement = app.activeTab()!;
    expect(replacement.id).toBe(tab.id);

    release(DIGEST);
    expect(await saving).toBe(true);
    // The old save never patched rNew (its captured link was r1, which the
    // conflict + missing-record path abandoned)...
    expect(patch).not.toHaveBeenCalledWith("rNew", expect.anything());
    // ...and the replacement's rNew link survived: its next save patches it.
    vi.spyOn(backend.connection, "uploadAsset").mockResolvedValue(DIGEST2);
    patch.mockResolvedValue({
      ok: true,
      record: record({ id: "rNew", revision: 8 }),
    });
    expect(await app.saveWorkflow(replacement.id)).toBe(true);
    expect(patch).toHaveBeenLastCalledWith("rNew", {
      scope: LIBRARY_SCOPE,
      revision: 7,
      digest: DIGEST2,
    });
  });

  it("AP2: a link made on one backend is never patched through another", async () => {
    const { backend, tab } = await nativeSetup();
    vi.spyOn(backend.connection, "uploadAsset").mockResolvedValue(DIGEST);
    vi.spyOn(backend.connection, "createLibraryRecord").mockResolvedValue(
      record(),
    );
    const patchA = vi.spyOn(backend.connection, "patchLibraryRecord");
    expect(await app.saveWorkflow(tab.id)).toBe(true); // linked on backend A

    const other = app.addBackend(
      "http://native2:8000",
      "Native2",
      false,
      "dinkster",
    );
    if (!other || other.protocol !== "dinkster")
      throw new Error("addBackend rejected");
    other.registry.set(buildDinksterRegistry(other.id, nodesPayload));
    app.setTabTarget(tab.id, other.id);
    vi.spyOn(other.connection, "uploadAsset").mockResolvedValue(DIGEST2);
    const createB = vi
      .spyOn(other.connection, "createLibraryRecord")
      .mockResolvedValue(record({ id: "rB" }));
    const patchB = vi
      .spyOn(other.connection, "patchLibraryRecord")
      .mockResolvedValue({
        ok: true,
        record: record({ id: "rB", revision: 2 }),
      });

    // Retargeted save: fresh record on B, no patch of A's record id anywhere.
    expect(await app.saveWorkflow(tab.id)).toBe(true);
    expect(createB).toHaveBeenCalledTimes(1);
    expect(patchB).not.toHaveBeenCalled();
    expect(patchA).not.toHaveBeenCalled();
    // The link now lives on B: the next save patches rB there.
    expect(await app.saveWorkflow(tab.id)).toBe(true);
    expect(patchB).toHaveBeenCalledWith("rB", {
      scope: LIBRARY_SCOPE,
      revision: 1,
      digest: DIGEST2,
    });
  });
});

describe("openFromLibrary", () => {
  it("opens the exact bytes, links the tab, and targets the workflow home", async () => {
    const { backend } = await nativeSetup();
    vi.spyOn(backend.connection, "getLibraryRecord").mockResolvedValue(
      record({ name: "Opened Flow", revision: 3 }),
    );
    vi.spyOn(backend.connection, "fetchAssetText").mockResolvedValue(
      JSON.stringify({ ...CHAIN_DOC, lineage: "lineage-opened" }),
    );
    vi.spyOn(backend.connection, "uploadAsset").mockResolvedValue(DIGEST2);
    const patch = vi
      .spyOn(backend.connection, "patchLibraryRecord")
      .mockResolvedValue({ ok: true, record: record({ revision: 4 }) });
    const create = vi.spyOn(backend.connection, "createLibraryRecord");

    expect(await app.openFromLibrary("r1", backend.id)).toBe(true);
    const tab = app.activeTab()!;
    expect(tab.title).toBe("Opened Flow");
    expect(app.backendForTab(tab).id).toBe(backend.id);

    // The opened tab is LINKED: a save patches with the record's revision.
    expect(await app.saveWorkflow(tab.id)).toBe(true);
    expect(patch).toHaveBeenCalledWith("r1", {
      scope: LIBRARY_SCOPE,
      revision: 3,
      digest: DIGEST2,
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("unparseable bytes land in Problems", async () => {
    const { backend } = await nativeSetup();
    vi.spyOn(backend.connection, "getLibraryRecord").mockResolvedValue(
      record(),
    );
    vi.spyOn(backend.connection, "fetchAssetText").mockResolvedValue(
      "{not json",
    );
    expect(await app.openFromLibrary("r1", backend.id)).toBe(false);
    expect(
      app.problems.get().some((d) => d.code === "library.openFailed"),
    ).toBe(true);
  });
});

describe("sourceDocument stamp on queue", () => {
  it("opens files silently and names the destination only for dropped workflows", async () => {
    await nativeSetup();
    const file = {
      name: "Landscape.json",
      text: async () => JSON.stringify(CHAIN_DOC),
    };
    app.toastNotifications.set([]);
    expect(await app.importWorkflowFile(file)).toBe(true);
    expect(app.toastNotifications.get()).toEqual([]);
    expect(app.activeTab()!.title).toBe("Landscape");
    expect(
      await app.importWorkflowFile(file, () => true, undefined, "drop"),
    ).toBe(true);
    expect(app.toastNotifications.get()).toMatchObject([
      { message: "Dropped in", subject: { name: "Landscape" } },
    ]);
    const dropped = app.activeTab();
    expect(
      await app.importWorkflowFile(file, () => false, undefined, "drop"),
    ).toBe(false);
    expect(app.activeTab()).toBe(dropped);
    expect(app.toastNotifications.get()).toHaveLength(1);
  });

  it("rejects hostile or non-object original prompts without replacing the live tab", async () => {
    const { tab } = await nativeSetup();
    const accessor = vi.fn(() => {
      throw new Error("accessor ran");
    });
    const getter = Object.defineProperty({}, "value", {
      enumerable: true,
      get: accessor,
    });
    const hostile = new Proxy(
      {},
      {
        getPrototypeOf: () => {
          throw new Error("prototype trap");
        },
      },
    );
    for (const prompt of [hostile, getter, null, [], 17]) {
      const diagnostics = await app.openDocument(
        CHAIN_DOC,
        "Untrusted prompt",
        undefined,
        false,
        prompt as JsonObject,
      );
      expect(diagnostics.some((item) => item.severity === "error")).toBe(true);
      expect(app.activeTab()).toBe(tab);
    }
    expect(accessor).not.toHaveBeenCalled();
  });

  it("submits retained import provenance unchanged after native edits and export/reopen", async () => {
    const { backend } = await nativeSetup(app.backends.get()[0]!);
    vi.spyOn(backend.connection, "uploadAsset").mockResolvedValue(DIGEST);
    const submit = vi.spyOn(backend.connection, "submit").mockResolvedValue({
      ok: true,
      execution: {
        connection: backend.id,
        prompt: asPromptId("original-test"),
      },
    });
    const source = {
      version: 0.4,
      nodes: [
        {
          id: 1,
          type: "std.math.add_ints",
          pos: [0, 0],
          widgets_values: [3, 4],
          inputs: [],
          outputs: [{ name: "sum", type: "INT", links: [] }],
        },
      ],
      links: [],
    };
    const originalPrompt = {
      "old-7": { class_type: "Original", inputs: { seed: 17 } },
    };
    for (const prompt of [undefined, originalPrompt, {}]) {
      const opened = await app.importWorkflowFile(
        { name: "original.json", text: async () => JSON.stringify(source) },
        () => true,
        prompt,
      );
      expect(opened, JSON.stringify(app.toastNotifications.get().at(-1)?.message)).toBe(true);
      const imported = app.activeTab()!;
      app.setTabTarget(imported.id, backend.id);
      expect(
        (
          await app.dispatchTo(imported, {
            command: "node.setValue",
            params: { graphId: "g0", nodeId: "n1", inputId: "a", value: 99 },
          })
        ).ok,
      ).toBe(true);
      const saved = JSON.parse(JSON.stringify(app.exportDocument(imported.id)));
      expect(await app.openDocument(saved, "Reopened")).toEqual([]);
      const reopened = app.activeTab()!;
      app.setTabTarget(reopened.id, backend.id);
      await app.queueSelection(reopened, ["n1"]);
      expect(submit).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({
          sourceDocument: DIGEST,
          exportSnapshot: {
            ...(prompt === undefined ? {} : { prompt }),
            extraPnginfo: { workflow: source },
          },
        }),
      );
      if (prompt === undefined)
        expect(submit.mock.calls.at(-1)![1]!.exportSnapshot).not.toHaveProperty(
          "prompt",
        );
      expect(reopened.store.doc.graphs.g0!.nodes.n1!.values.a).toBe(99);
    }
    expect(submit).toHaveBeenCalledTimes(3);
    expect(await app.openDocument(CHAIN_DOC, "No import provenance")).toEqual(
      [],
    );
    const plain = app.activeTab()!;
    app.setTabTarget(plain.id, backend.id);
    await app.queueSelection(plain, ["n1"]);
    expect(submit.mock.calls.at(-1)![1]).not.toHaveProperty("exportSnapshot");
  });

  it("stamps submissions and uploads once per unchanged document", async () => {
    const { backend, tab } = await nativeSetup(app.backends.get()[0]!);
    const upload = vi
      .spyOn(backend.connection, "uploadAsset")
      .mockResolvedValue(DIGEST);
    const submit = vi.spyOn(backend.connection, "submit").mockResolvedValue({
      ok: true,
      execution: { connection: backend.id, prompt: asPromptId("j1") },
    });

    await app.queueSelection(tab, ["n1"]);
    await app.queueSelection(tab, ["n1"]);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[0]![1]).toMatchObject({ sourceDocument: DIGEST });
    expect(submit.mock.calls[1]![1]).toMatchObject({ sourceDocument: DIGEST });
    expect(upload).toHaveBeenCalledTimes(1); // same revision + schemas = cached

    // A document edit invalidates the cache: the next queue re-uploads.
    const outcome = await app.dispatchTo(tab, {
      command: "node.move",
      params: { graphId: "g0", positions: { n0: { x: 50, y: 50 } } },
    });
    expect(outcome.ok).toBe(true);
    await app.queueSelection(tab, ["n1"]);
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it.each(["known", "opaque", "edited"] as const)(
    "submits the uploaded source snapshot with typed or opaque file values: %s",
    async (scenario) => {
      const { backend } = await nativeSetup(app.backends.get()[0]!);
      const registry = backend.registry.get()!;
      const source: NodeSchema = {
        type: "SourceAsset",
        displayName: "Source asset",
        category: "test",
        source: "v3",
        isOutputNode: false,
        body: [
          {
            kind: "input",
            id: "file",
            optional: false,
            type: {
              kind: "asset",
              element: { kind: "concrete", name: "DATA" },
            },
          },
        ],
      };
      backend.registry.set({
        ...registry,
        schemas: new Map([...registry.schemas, [source.type, source]]),
        resolve: (type) =>
          type === source.type ? source : registry.resolve(type),
      });
      const asset = {
        digest: DIGEST2,
        name: "source.bin",
        size: 7,
        mediaType: "application/octet-stream",
        virtualPath: "",
      };
      await app.openDocument(
        {
          ...CHAIN_DOC,
          ...(scenario === "opaque"
            ? { ext: { future: { resource: asset } } }
            : {}),
          graphs: {
            g0: {
              ...CHAIN_DOC.graphs.g0,
              nodes: {
                ...CHAIN_DOC.graphs.g0.nodes,
                n2: { id: "n2", type: source.type, values: { file: asset } },
              },
              nextOrdinal: 4,
            },
          },
        },
        "Source inventory",
      );
      const tab = app.activeTab()!;
      app.setTabTarget(tab.id, backend.id);
      let finish!: (digest: string) => void;
      const upload = vi
        .spyOn(backend.connection, "uploadAsset")
        .mockImplementation(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        );
      const submit = vi
        .spyOn(backend.connection, "submit")
        .mockResolvedValue({
          ok: true,
          execution: {
            connection: backend.id,
            prompt: asPromptId("source-inventory"),
          },
        });
      const pending = app.queueSelection(tab, ["n1"]);
      await uploadStarted(upload);
      if (scenario === "edited") {
        expect(
          (
            await app.dispatchTo(tab, {
              command: "node.setValue",
              params: {
                graphId: "g0",
                nodeId: "n2",
                inputId: "file",
                value: { ...asset, digest: `blake3:${"c".repeat(64)}` },
              },
            })
          ).ok,
        ).toBe(true);
      }
      finish(DIGEST);
      await pending;
      expect(submit.mock.calls[0]?.[1]?.sourceDocument).toBe(DIGEST);
      expect(upload).toHaveBeenCalledTimes(1);
      expect(submit).toHaveBeenCalledTimes(1);
    },
  );

  it("never uploads or forwards a source stamp to a different Home with the same schemas", async () => {
    const { backend, tab } = await nativeSetup(app.backends.get()[0]!);
    vi.spyOn(backend.connection, "uploadAsset").mockResolvedValue(DIGEST);
    vi.spyOn(backend.connection, "submit").mockResolvedValue({
      ok: true,
      execution: { connection: backend.id, prompt: asPromptId("first-stamp") },
    });
    await app.queueSelection(tab, ["n1"]);
    const other = app.addBackend(
      "http://other-native:8000",
      "Other native",
      false,
      "dinkster",
    )!;
    const registry = buildDinksterRegistry(other.id, nodesPayload);
    expect(registry.hash).toBe(backend.registry.get()!.hash);
    other.registry.set(registry);
    const upload = vi
      .spyOn(other.connection, "uploadAsset")
      .mockResolvedValue(DIGEST2);
    const submit = vi.spyOn(other.connection, "submit").mockResolvedValue({
      ok: true,
      execution: { connection: other.id, prompt: asPromptId("second-stamp") },
    });
    app.setTabTarget(tab.id, other.id);
    const destination = { homeId: "studio", selection: "7", principalId: "user", ownerId: "owner", environmentId: "studio-env", snapshot: "1" };
    other.supervisor.set({ protocol: 1, role: "home", state: "ready", homeId: destination.homeId, open: { root: "/studio", engine: "main" } });
    app.machines.bind(tab, other, { id: "film", uid: "other-film", name: "Film", root: "/studio", generation: other.connection.principalGeneration.get(), destination });
    await app.queueSelection(tab, ["n1"]);
    expect(upload).not.toHaveBeenCalled();
    expect(submit.mock.calls[0]![1]?.remoteProject).toMatchObject({ uid: "other-film", destination });
    expect(submit.mock.calls[0]![1]).not.toHaveProperty("sourceDocument");
    expect(submit.mock.calls[0]![1]).not.toHaveProperty("exportSnapshot");
  });

  it("AP4: a same-lineage replacement never reuses the old session sourceDocument digest", async () => {
    const { backend, tab } = await nativeSetup(app.backends.get()[0]!);
    const upload = vi
      .spyOn(backend.connection, "uploadAsset")
      .mockResolvedValue(DIGEST);
    const submit = vi.spyOn(backend.connection, "submit").mockResolvedValue({
      ok: true,
      execution: { connection: backend.id, prompt: asPromptId("j1") },
    });
    await app.queueSelection(tab, ["n1"]);
    expect(upload).toHaveBeenCalledTimes(1); // digest cached for THIS session

    // Replace with a same-lineage document whose CONTENT differs; the fresh
    // session restarts at the same revision the cache entry was made at,
    // exactly the collision an id-keyed cache would answer stale.
    const changed = JSON.parse(JSON.stringify(CHAIN_DOC)) as {
      graphs: { g0: { nodes: { n0: { values: { a: number } } } } };
    };
    changed.graphs.g0.nodes.n0.values.a = 999;
    expect(await app.openDocument(changed, "Chain (changed)")).toEqual([]);
    const replacement = app.activeTab()!;
    expect(replacement.id).toBe(tab.id);
    expect(replacement.store.revision).toBe(tab.store.revision); // the collision precondition
    app.setTabTarget(replacement.id, backend.id);

    upload.mockResolvedValue(DIGEST2);
    await app.queueSelection(replacement, ["n1"]);
    // The changed document was re-uploaded and its OWN digest stamped.
    expect(upload).toHaveBeenCalledTimes(2);
    expect(submit).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ sourceDocument: DIGEST2 }),
    );
  });

  it("a failed upload degrades to an unstamped submission, never a blocked queue", async () => {
    const { backend, tab } = await nativeSetup(app.backends.get()[0]!);
    vi.spyOn(backend.connection, "uploadAsset").mockRejectedValue(
      new Error("no library"),
    );
    const submit = vi.spyOn(backend.connection, "submit").mockResolvedValue({
      ok: true,
      execution: { connection: backend.id, prompt: asPromptId("j1") },
    });

    await app.queueSelection(tab, ["n1"]);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]![1]).not.toHaveProperty("sourceDocument");
    expect(app.problems.get().some((d) => d.code.startsWith("library."))).toBe(
      false,
    );
  });
});
