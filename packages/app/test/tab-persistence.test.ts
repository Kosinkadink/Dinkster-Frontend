/**
 * Open-tab persistence: a refresh must never lose working documents, saved
 * or not. AppState mirrors live tabs (title + document) and the active tab
 * id into localStorage (versioned envelope) and restores them on startup;
 * absent/corrupt/mismatched snapshots use a protocol-safe clean start.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_SCALE, MIN_SCALE } from "@dinkster/canvas";
import * as core from "@dinkster/core";
import { AppState, projectUnsavedWorkflowCount } from "../src/app-state.js";
import { createAppState } from "../src/project-editor.js";
import { HomeWorkflowRecovery } from "../src/home-workflow-recovery.js";
import { initializeProjectScope, initializeWorkspace, RECOVERY_SOURCE_PARAM } from "../src/projects.js";
import { urlForView } from "../src/shell-route.js";
import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { prepareWorkflowApp } from "./fixtures/workflow-app.js";
import seedBasic from "../../core/fixtures/workflows/seed-basic.json";
import seedSubgraph from "../../core/fixtures/workflows/seed-subgraph.json";

// AppState builds its WS url from the page origin; give the node test env one.
(globalThis as { location?: unknown }).location = {
  protocol: "http:",
  host: "test",
};

/** Minimal in-memory localStorage; installed per test, removed after. */
function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
}

const TABS_KEY = "dinkster.openTabs";
const g = globalThis as { localStorage?: Storage };
const editableApps: AppState[] = [];

const createEditableApp = (): AppState => {
  const app = prepareWorkflowApp(new AppState());
  editableApps.push(app);
  return app;
};

beforeEach(() => {
  vi.useFakeTimers();
  initializeProjectScope("default");
  g.localStorage = fakeStorage();
  g.localStorage.setItem(
    TABS_KEY,
    JSON.stringify({
      v: 1,
      active: seedBasic.lineage,
      tabs: [
        { title: "Basic", doc: seedBasic },
        { title: "Subgraph", doc: seedSubgraph },
      ],
    }),
  );
});

afterEach(() => {
  for (const app of editableApps.splice(0)) app.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete g.localStorage;
  Reflect.deleteProperty(globalThis.navigator, "locks");
  vi.unstubAllGlobals();
});

/** Flush the debounced persistence write. */
const flush = (): void => void vi.advanceTimersByTime(500);

describe("open-tab persistence", () => {
  it("restores and counts remote browser drafts without probing private Home routes", async () => {
    vi.stubGlobal("location", new URL("http://192.0.2.1:5199/"));
    vi.stubGlobal("fetch", async () => Response.json({ error: "unavailable" }, { status: 503 }));
    const project = { projectId: "default", personId: "local", projectUid: "project-uid" };
    expect(await projectUnsavedWorkflowCount("default", "local", project.projectUid)).toBe(2);
    const app = await createAppState(project);
    editableApps.push(app);
    expect(app.activeTab()?.store.doc.lineage).toBe(seedBasic.lineage);
    vi.stubGlobal("location", new URL("http://127.0.0.1:4100/"));
    await expect(createAppState(project)).rejects.toMatchObject({ status: 503 });
  });

  it("keeps arriving drafts separate when another destination tab holds their browser slot, including interrupted copies", async () => {
    vi.useRealTimers();
    const project = { projectId: "film", personId: "local", projectUid: "project-uid" };
    const snapshot = (title: string) => {
      const doc = structuredClone(seedBasic);
      Object.assign(doc.graphs.g0.nodes.n0, { title });
      return JSON.stringify({ v: 1, active: doc.lineage, tabs: [{ title, doc, unsaved: true }] });
    };
    const states = new Map(["primary", "browser-1"].map((slot, index) => [slot, {
      personId: project.personId, projectUid: project.projectUid, slot, bindingId: `binding-${slot}`,
      revision: "1", draft: JSON.stringify({ v: 1, heads: [{ writer: slot, clock: { [slot]: 1 },
        draft: snapshot(index ? "Destination's previous draft" : "Arriving source draft") }] }),
    }]));
    const original = states.get("primary")!.draft;
    let refuseWrites = true;
    vi.stubGlobal("fetch", async (_input: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const state = states.get(body.slot) ?? { ...states.get("browser-1")!, slot: body.slot, bindingId: `binding-${body.slot}` };
      states.set(body.slot, state);
      if (body.draft !== undefined) {
        if (refuseWrites) return Response.json({ error: "recovery-unavailable" }, { status: 503 });
        expect(body.expectedRevision).toBe(state.revision);
        state.revision = String(Number(state.revision) + 1);
        state.draft = body.draft;
      }
      return Response.json(state);
    });
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("sessionStorage", fakeStorage());
    g.localStorage = fakeStorage();
    vi.stubGlobal("navigator", { locks: { request: async (name: string, _options: unknown, callback: (lock: object | null) => unknown) => {
      return callback(name === "dinkster.p.film.browserSlot.0" ? null : {});
    } } });
    vi.stubGlobal("location", new URL("http://localhost:4100/?dinksterProject=film&dinksterRecoverySlot=0"));
    vi.stubGlobal("history", { state: null, replaceState: (_state: unknown, _unused: string, url: URL) => {
      vi.stubGlobal("location", new URL(url));
    } });
    initializeProjectScope("film", "local", "binding-primary");
    const target = urlForView(new URL(location.href), { kind: "editor", projectId: "film" }, new URL("http://localhost:4101/"));
    const marker = target.searchParams.get(RECOVERY_SOURCE_PARAM);
    expect(marker).not.toBeNull();
    vi.stubGlobal("location", target);
    await initializeWorkspace("film");
    expect(new URL(location.href).searchParams.get("dinksterRecoverySlot")).toBe("1");
    initializeProjectScope("film", "local");
    try {
      const arrival = new URL(location.href);
      const wrongLibrary = new URL(arrival);
      wrongLibrary.searchParams.set(RECOVERY_SOURCE_PARAM, JSON.stringify({ ...JSON.parse(marker!), bindingId: "another-library" }));
      vi.stubGlobal("location", wrongLibrary);
      refuseWrites = false;
      const isolated = await createAppState(project);
      editableApps.push(isolated);
      expect(isolated.tabs.get().map(tab => tab.store.doc.graphs.g0!.nodes.n0!.title)).toEqual(["Destination's previous draft"]);
      isolated.dispose();
      vi.stubGlobal("location", arrival);
      refuseWrites = true;
      await expect(createAppState(project)).rejects.toThrow();
      expect(new URL(location.href).searchParams.get(RECOVERY_SOURCE_PARAM)).toBe(marker);
      expect(states.get("primary")!.draft).toBe(original);
      refuseWrites = false;
      const app = prepareWorkflowApp(await createAppState(project));
      editableApps.push(app);
      const titles = () => app.tabs.get().map(tab => tab.store.doc.graphs.g0!.nodes.n0!.title).sort();
      expect(titles()).toEqual(["Arriving source draft", "Destination's previous draft"]);
      expect(app.activeTab()!.store.doc.graphs.g0!.nodes.n0!.title).toBe("Arriving source draft");
      expect(new URL(location.href).searchParams.has(RECOVERY_SOURCE_PARAM)).toBe(false);
      app.startHomeRecovery();
      await app.prepareForNavigation(true);
      app.dispose();
      const restarted = prepareWorkflowApp(await createAppState(project));
      editableApps.push(restarted);
      expect(restarted.tabs.get().map(tab => tab.store.doc.graphs.g0!.nodes.n0!.title).sort()).toEqual(titles());
      expect(states.get("primary")!.draft).toBe(original);
      restarted.dispose();
      const returnTarget = urlForView(new URL(location.href), { kind: "editor", projectId: "film" }, new URL("http://localhost:4100/"));
      const arriving = JSON.parse(returnTarget.searchParams.get(RECOVERY_SOURCE_PARAM)!);
      const closed = await HomeWorkflowRecovery.open("film", { personId: "local", projectUid: project.projectUid, slot: arriving.slot });
      try {
        await closed.restore(null);
        await closed.write(JSON.stringify({ v: 1, active: "", tabs: [] }), async () => {});
      } finally { closed.dispose(); }
      vi.stubGlobal("location", returnTarget);
      await initializeWorkspace("film", "return-window");
      initializeProjectScope("film", "local");
      const returned = await createAppState(project);
      editableApps.push(returned);
      expect(returned.tabs.get().some(tab => Object.values(tab.store.doc.graphs).some(graph =>
        Object.values(graph.nodes).some(node => node.title === "Arriving source draft")))).toBe(false);
      const otherProject = new URL("http://localhost:4101/?dinksterProject=film&dinksterRecoverySlot=9");
      otherProject.searchParams.set(RECOVERY_SOURCE_PARAM, JSON.stringify({ projectId: "other" }));
      vi.stubGlobal("location", otherProject);
      await initializeWorkspace("film");
      expect(new URL(location.href).searchParams.get("dinksterRecoverySlot")).toBe("1");
    } finally {
      await initializeWorkspace("default", "primary");
    }
  });

  it("recovers concurrent Home drafts without stale overwrites or resurrection after an acknowledged close", async () => {
    vi.useRealTimers();
    vi.stubGlobal("location", new URL("http://[::1]:4100/"));
    const scope = { personId: "local", projectUid: "project-uid", slot: "primary" };
    let current = { ...scope, bindingId: "library-binding", revision: null as string | null, draft: null as string | null };
    let revision = 0;
    let refuseWrites = false;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as typeof scope & { bindingId?: string; expectedRevision?: string | null; draft?: string | null };
      expect(init?.redirect).toBe("error");
      expect(body.personId).toBe(scope.personId);
      expect(body.projectUid).toBe(scope.projectUid);
      if (String(input).endsWith("/list")) return Response.json({ personId: scope.personId,
        projectUid: scope.projectUid, slots: current.draft === null ? [] : [current], next: null });
      if (String(input).endsWith("/write")) {
        if (refuseWrites) return Response.json({ error: "recovery-unavailable" }, { status: 503 });
        if (body.bindingId !== current.bindingId) return Response.json({ error: "recovery-binding-changed" }, { status: 409 });
        if (body.expectedRevision !== current.revision) return Response.json({ error: "stale-recovery" }, { status: 409 });
        expect(body.bindingId).toBe(current.bindingId);
        current = { ...current, revision: String(++revision), draft: body.draft! };
      }
      return Response.json(current);
    });
    const clients: HomeWorkflowRecovery[] = [];
    const open = async () => {
      const client = await HomeWorkflowRecovery.open("film", scope);
      clients.push(client);
      return client;
    };
    const snapshot = (title: string) => {
      const doc = structuredClone(seedBasic);
      Object.assign(doc.graphs.g0.nodes.n0, { title });
      return JSON.stringify({ v: 1, active: doc.lineage, tabs: [{ title: "Workflow", doc, unsaved: true }] });
    };
    let journal = "";
    const keep = async (value: string) => { journal = value; };
    try {
      const first = await open();
      expect(await first.restore(null)).toBeUndefined();
      await first.write(snapshot("Original"), keep);
      const firstLibrary = current;
      current = { ...current, bindingId: "another-library" };
      await first.write(snapshot("Original"), keep);
      await expect(first.write(snapshot("Edited after selection changed"), keep)).rejects.toThrow();
      current = firstLibrary;
      const stale = await open();
      await stale.restore(null);
      const next = await open();
      await next.restore(null);
      await next.write(snapshot("Newer editor"), async () => {});
      await stale.write(snapshot("Concurrent old editor"), keep);
      await stale.write(snapshot("Latest old-editor edit"), keep);
      const retained = journal;
      const restarted = await open();
      const restored = (await restarted.restore(retained))!;
      expect(restored.tabs.map(tab => (tab.doc as core.WorkflowDocument).graphs['g0']!.nodes['n0']!.title).sort()).toEqual([
        "Latest old-editor edit", "Newer editor",
      ]);
      expect(new Set(restored.tabs.map(tab => (tab.doc as typeof seedBasic).lineage)).size).toBe(2);
      g.localStorage!.setItem(TABS_KEY, JSON.stringify(restored));
      const app = createEditableApp();
      expect(app.tabs.get()).toHaveLength(2);
      expect(app.problems.get().some(problem => problem.code === "workspace.recovery.differingWindow")).toBe(true);
      await restarted.write(JSON.stringify({ v: 1, active: "", tabs: [] }), async () => {});
      const afterClose = await open();
      expect((await afterClose.restore(retained))?.tabs).toEqual([]);
      expect(journal).toBe(retained);
      const normalizedOldDraft = JSON.stringify({ ...JSON.parse(JSON.parse(retained).head.draft), workspaceRevision: 99 });
      const afterNormalization = await open();
      expect((await afterNormalization.restore(retained, normalizedOldDraft))?.tabs).toEqual([]);

      // Exercise the real editor bootstrap, autosave and departure seam across
      // two origin-local databases, not just the recovery register in isolation.
      const seed = await open();
      await seed.restore(null);
      await seed.write(snapshot("Cross-origin source"), async () => {});
      const project = { projectId: "film", personId: "local", projectUid: scope.projectUid };
      vi.stubGlobal("indexedDB", new IDBFactory());
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      vi.stubGlobal("sessionStorage", fakeStorage());
      g.localStorage = fakeStorage();
      initializeProjectScope("film", "local");
      const source = prepareWorkflowApp(await createAppState(project));
      editableApps.push(source);
      source.startHomeRecovery();
      const tab = source.activeTab()!;
      expect((await source.dispatchTo(tab, { command: "node.setTitle", params: {
        graphId: tab.store.doc.root, nodeId: "n0", title: "Keep across build switch",
      } })).ok).toBe(true);
      await source.prepareForNavigation(true);
      expect(await projectUnsavedWorkflowCount("film", "local", scope.projectUid)).toBe(1);
      // Home may already serve the destination library at the final guard.
      // Unchanged source content was acknowledged before the engine switched.
      const sourceLibrary = current;
      current = { ...current, bindingId: "destination-library" };
      await source.prepareForNavigation(true);
      current = sourceLibrary;
      source.dispose();

      vi.stubGlobal("indexedDB", new IDBFactory());
      vi.stubGlobal("sessionStorage", fakeStorage());
      g.localStorage = fakeStorage();
      initializeProjectScope("film", "local");
      const destination = prepareWorkflowApp(await createAppState(project));
      editableApps.push(destination);
      expect(destination.activeTab()!.store.doc.graphs['g0']!.nodes['n0']!.title).toBe("Keep across build switch");
      destination.startHomeRecovery();
      refuseWrites = true;
      await expect(destination.prepareForReload()).rejects.toThrow();
      await expect(destination.prepareForNavigation(true)).rejects.toThrow();
      expect(destination.disposed).toBe(false);
      expect(destination.activeTab()!.store.doc.graphs['g0']!.nodes['n0']!.title).toBe("Keep across build switch");
      refuseWrites = false;
      await destination.prepareForNavigation(true);
      destination.dispose();

      // A replacement library with the same short project id must not read the
      // first library's origin-local canonical snapshot or worker authority.
      current = { ...current, bindingId: "replacement-library", revision: null, draft: null };
      initializeProjectScope("film", "local");
      const replacement = await createAppState(project);
      editableApps.push(replacement);
      expect(replacement.tabs.get().some(entry => Object.values(entry.store.doc.graphs).some(graph =>
        Object.values(graph.nodes).some(node => node.title === "Keep across build switch")))).toBe(false);
      current = { ...current, revision: String(++revision), draft: JSON.stringify({ v: 1, heads: [{
        writer: "unfinished-client", clock: { "unfinished-client": 1 }, draft: JSON.stringify({
          v: 1, active: seedBasic.lineage, tabs: [{ title: "Unfinished", doc: seedBasic, importPending: true }],
        }),
      }] }) };
      const original = current.draft;
      const refused = await open();
      await expect(refused.restore(null)).rejects.toThrow();
      expect(current.draft).toBe(original);
    } finally {
      for (const client of clients) client.dispose();
    }
  });

  it("restores an edited workflow larger than half the settings quota through durable recovery and pagehide", async () => {
    vi.useRealTimers();
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("sessionStorage", fakeStorage());
    vi.stubGlobal("window", new EventTarget());
    const local = g.localStorage!;
    const setItem = local.setItem.bind(local);
    local.setItem = (key, value) => {
      const keys = Array.from(
        { length: local.length },
        (_, index) => local.key(index)!,
      );
      const size = keys.reduce(
        (total, storedKey) =>
          total + (storedKey === key ? 0 : local.getItem(storedKey)!.length),
        value.length,
      );
      if (size > 5 * 1024 * 1024)
        throw new DOMException("Storage quota exceeded", "QuotaExceededError");
      setItem(key, value);
    };
    const document = structuredClone(seedBasic);
    document.graphs.g0.name = "Large workflow " + "x".repeat(3_000_000);
    local.setItem(
      TABS_KEY,
      JSON.stringify({
        v: 1,
        active: document.lineage,
        tabs: [{ title: "Large workflow", doc: document }],
      }),
    );
    const first = prepareWorkflowApp(await createAppState());
    editableApps.push(first);
    const tab = first.activeTab()!;
    expect(
      (
        await first.dispatchTo(tab, {
          command: "node.setTitle",
          params: {
            graphId: tab.store.doc.root,
            nodeId: "n0",
            title: "Keep this edit after refresh",
          },
        })
      ).ok,
    ).toBe(true);
    const expected = structuredClone(tab.store.doc);
    window.dispatchEvent(new Event("pagehide"));
    first.dispose();
    const restored = prepareWorkflowApp(await createAppState());
    editableApps.push(restored);
    expect(
      restored.tabs.get().find((entry) => entry.id === tab.id)?.store.doc,
    ).toEqual(expected);
    expect(
      restored.problems
        .get()
        .some((problem) => problem.code === "workspace.recovery.storageFailed"),
    ).toBe(false);
    await vi.waitFor(() =>
      expect(sessionStorage.getItem(`${TABS_KEY}.refresh`)).toBeNull(),
    );

    local.setItem = () => {
      throw new DOMException("Settings quota exceeded", "QuotaExceededError");
    };
    const sessionWrite = sessionStorage.setItem.bind(sessionStorage);
    sessionStorage.setItem = (key, value) => {
      if (value.length > 1024)
        throw new DOMException("Session quota exceeded", "QuotaExceededError");
      sessionWrite(key, value);
    };
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("Disk quota exceeded", "QuotaExceededError");
    });
    const empty = await restored.createWorkflow();
    const current = restored.tabs.get().find((entry) => entry.id === tab.id)!;
    expect(
      (
        await restored.dispatchTo(current, {
          command: "node.setTitle",
          params: {
            graphId: current.store.doc.root,
            nodeId: "n0",
            title: "Refused edit",
          },
        })
      ).ok,
    ).toBe(true);
    restored.flushPersistTabs(true);
    await vi.waitFor(() =>
      expect(
        restored.problems
          .get()
          .some(
            (problem) => problem.code === "workspace.recovery.storageFailed",
          ),
      ).toBe(true),
    );
    window.dispatchEvent(new Event("pagehide"));
    restored.dispose();
    const older = prepareWorkflowApp(await createAppState());
    editableApps.push(older);
    expect(
      older.tabs.get().find((entry) => entry.id === tab.id)?.store.doc,
    ).toEqual(expected);
    expect(
      older.problems
        .get()
        .some((problem) => problem.code === "workspace.recovery.restored"),
    ).toBe(true);
    expect(
      older.problems
        .get()
        .filter((problem) => problem.code === "workspace.recovery.restored")
        .map((problem) => problem.message)
        .join(" "),
    ).not.toContain(empty.title);
  });

  it.each(["unsaved", "saved"] as const)(
    "restores %s workflows without a reload warning",
    async (state) => {
      vi.stubGlobal("window", new EventTarget());
      const first = createEditableApp();
      const workflow = first.tabs.get()[0]!;
      expect(
        (
          await first.dispatchTo(workflow, {
            command: "node.setTitle",
            params: {
              graphId: workflow.store.doc.root,
              nodeId: "n0",
              title: "Latest workflow edit",
            },
          })
        ).ok,
      ).toBe(true);
      const expectedWorkflow = structuredClone(workflow.store.doc);
      const savedAssets = new Map<string, string>();
      const savedRecords = new Map<string, ReturnType<typeof Object.assign>>();
      if (state === "saved") {
        const connection = first.backends.get()[0]!.connection;
        let seq = 0;
        vi.spyOn(connection, "uploadAsset").mockImplementation(
          async (bytes) => {
            const digest = `blake3:${String(++seq).padStart(64, "0")}`;
            savedAssets.set(
              digest,
              typeof bytes === "string"
                ? bytes
                : new TextDecoder().decode(bytes as Uint8Array),
            );
            return digest;
          },
        );
        vi.spyOn(connection, "createLibraryRecord").mockImplementation(
          async (input) => {
            const created = {
              ...input,
              project: "default",
              labels: input.labels ?? [],
              id: input.name,
              created: 1,
              modified: 2,
              revision: 1,
            };
            savedRecords.set(created.id, created);
            return created;
          },
        );
        for (const tab of first.tabs.get()) {
          expect(await first.saveWorkflow(tab.id)).toBe(true);
          expect(first.isTabDirty(tab.id)).toBe(false);
        }
      }
      const order = first.pages.tabs().map((tab) => tab.id);
      const leaving = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(leaving);
      expect(leaving.defaultPrevented).toBe(false);
      // No debounce advance: pagehide must capture the final edit too.
      window.dispatchEvent(new Event("pagehide"));
      const restored = createEditableApp();
      if (state === "saved") {
        const connection = restored.backends.get()[0]!.connection;
        vi.spyOn(connection, "getLibraryRecord").mockImplementation(
          async (id) => savedRecords.get(id),
        );
        vi.spyOn(connection, "fetchAssetText").mockImplementation(
          async (digest) => savedAssets.get(digest) ?? "",
        );
      }
      await restored.openLastProjectWorkflow();
      expect(restored.pages.tabs().map((tab) => tab.id)).toEqual(
        state === "saved" ? [workflow.id] : order,
      );
      expect(
        restored.tabs.get().find((tab) => tab.id === workflow.id)?.store.doc,
      ).toEqual(expectedWorkflow);
      restored.dispose();
      const closed = createEditableApp();
      expect(
        closed.tabs.get().find((tab) => tab.id === workflow.id)?.store.doc,
      ).toEqual(expectedWorkflow);
    },
  );

  it("persists camera and scroll changes without validating, serializing or checksumming workflows", async () => {
    const first = createEditableApp();
    await vi.advanceTimersByTimeAsync(1000);
    const tab = first.activeTab()!;
    const storedWorkflow = localStorage.getItem(TABS_KEY);
    const validate = vi.spyOn(core, "loadDocument");
    const checksum = vi.spyOn(core, "canonicalJson");
    const serialize = vi.spyOn(JSON, "stringify");
    const viewport = { x: -135, y: 247, scale: 0.65 };
    first.setGraphViewport(tab.id, tab.store.doc.root, viewport);
    first.setAppScrollTop(tab.id, 713);
    await vi.advanceTimersByTimeAsync(500);
    expect(validate).not.toHaveBeenCalled();
    expect(checksum).not.toHaveBeenCalled();
    expect(serialize).toHaveBeenCalled();
    for (const [value] of serialize.mock.calls) {
      expect(value).not.toHaveProperty("doc");
      expect(value).not.toHaveProperty("tabs");
      expect(value).not.toHaveProperty("format", "dinkster-workflow");
    }
    expect(localStorage.getItem(TABS_KEY)).toBe(storedWorkflow);
    validate.mockRestore();
    checksum.mockRestore();
    serialize.mockRestore();
    const restored = createEditableApp();
    expect(restored.graphViewport(tab.id, tab.store.doc.root)).toEqual(
      viewport,
    );
    expect(restored.appScrollTop(tab.id)).toBe(713);
  });

  it("starts native mode with one schema-independent blank workflow", () => {
    g.localStorage!.removeItem(TABS_KEY);
    const app = prepareWorkflowApp(new AppState());
    expect(app.tabs.get().map((tab) => tab.title)).toEqual(["Untitled"]);
    const tab = app.activeTab()!;
    expect(
      Object.keys(tab.store.doc.graphs[tab.store.doc.root]!.nodes),
    ).toEqual([]);
    expect(app.problems.get().map((problem) => problem.code)).not.toContain(
      "schema.unresolvedType",
    );
  });

  it("keeps a new edited tab dirty through close cancellation and discards it without persistence", async () => {
    const app = createEditableApp();
    const tab = await app.createWorkflow();
    expect(app.isTabDirty(tab.id)).toBe(false);
    const outcome = await app.dispatchTo(tab, {
      command: "node.add",
      params: {
        graphId: tab.store.doc.root,
        type: "TestNode",
        position: { x: 10, y: 20 },
      },
    });
    expect(outcome.ok).toBe(true);
    expect(app.isTabDirty(tab.id)).toBe(true);
    flush();
    const persisted = JSON.parse(g.localStorage!.getItem(TABS_KEY)!) as {
      tabs: ReadonlyArray<{
        doc: {
          lineage: string;
          root: string;
          graphs: Record<string, { nodes: Record<string, unknown> }>;
        };
      }>;
    };
    const persistedTab = persisted.tabs.find(
      (candidate) => candidate.doc.lineage === tab.id,
    )!;
    expect(
      Object.keys(persistedTab.doc.graphs[persistedTab.doc.root]!.nodes),
    ).toHaveLength(1);

    const cancel = vi.fn(() => false);
    expect(app.requestCloseTab(tab.id, cancel)).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
    expect(app.tabs.get()).toContain(tab);
    expect(app.isTabDirty(tab.id)).toBe(true);

    expect(app.requestCloseTab(tab.id, () => true)).toBe(true);
    expect(app.tabs.get()).not.toContain(tab);
    flush();
    expect(
      prepareWorkflowApp(new AppState())
        .tabs.get()
        .some((candidate) => candidate.id === tab.id),
    ).toBe(false);
  });

  it("creates and activates a clean empty workflow tab", async () => {
    const app = prepareWorkflowApp(new AppState());
    const before = app.tabs.get().length;
    const tab = await app.createWorkflow();
    expect(app.tabs.get()).toHaveLength(before + 1);
    expect(app.activeTabId.get()).toBe(tab.id);
    expect(tab.title).toBe("Untitled");
    expect(
      Object.keys(tab.store.doc.graphs[tab.store.doc.root]!.nodes),
    ).toEqual([]);
    expect(app.isTabDirty(tab.id)).toBe(false);
  });

  it("round-trips unsaved document mutations and tab set across a restart", async () => {
    const first = createEditableApp();
    expect(first.tabs.get().length).toBe(2); // fixture seed (Basic, Subgraph)
    const basic = first.tabs.get()[0]!;
    const out = await first.dispatchTo(basic, {
      command: "node.setTitle",
      params: {
        graphId: basic.store.doc.root,
        nodeId: "n0",
        title: "renamed by test",
      },
    });
    expect(out.ok).toBe(true);
    flush();
    expect(g.localStorage!.getItem(TABS_KEY)).toBeTruthy();

    const second = prepareWorkflowApp(new AppState()); // "refresh"
    expect(second.tabs.get().length).toBe(2);
    const restored = second.tabs.get().find((t) => t.id === basic.id)!;
    expect(restored).toBeDefined();
    expect(restored.title).toBe(basic.title);
    const graphs = restored.store.doc.graphs as Record<
      string,
      { nodes: Record<string, { title?: string }> }
    >;
    expect(graphs[restored.store.doc.root]!.nodes.n0!.title).toBe(
      "renamed by test",
    );
  });

  it("restores the active tab id", () => {
    const first = prepareWorkflowApp(new AppState());
    const secondTabId = first.tabs.get()[1]!.id;
    first.activeTabId.set(secondTabId);
    flush();

    const second = prepareWorkflowApp(new AppState());
    expect(second.activeTabId.get()).toBe(secondTabId);
  });

  it("persists only real workflows while a session-only page is active", () => {
    const first = createEditableApp();
    first.pages.register({
      id: "example",
      title: "Example",
      icon: () => undefined,
      component: () => null,
    });
    first.pages.open("example", { selectedImage: "image-12" });
    flush();
    const stored = JSON.parse(g.localStorage!.getItem(TABS_KEY)!);
    expect(stored.active).toBe(seedBasic.lineage);
    expect(
      stored.tabs.map((tab: { doc: { lineage: string } }) => tab.doc.lineage),
    ).toEqual([seedBasic.lineage, seedSubgraph.lineage]);
    const second = createEditableApp();
    expect(second.pages.tabs().map((tab) => tab.id)).toEqual([
      seedBasic.lineage,
      seedSubgraph.lineage,
    ]);
    expect(second.activeTab()?.id).toBe(seedBasic.lineage);
  });

  it("round-trips browser-local graph and app view positions without changing the document", () => {
    const first = prepareWorkflowApp(new AppState());
    const [basic, subgraph] = first.tabs.get();
    if (!basic || !subgraph) throw new Error("fixture needs two tabs");
    const basicDocument = JSON.stringify(basic.store.doc);
    const basicViewport = { x: -321.5, y: 187.25, scale: 1.75 };
    const subgraphViewport = { x: 42, y: -88, scale: 0.6 };
    const subgraphIds = Object.keys(subgraph.store.doc.graphs);
    if (subgraphIds.length < 2) throw new Error("fixture needs a nested graph");
    const nestedViewport = { x: -17, y: 29, scale: 2.25 };

    first.setGraphViewport(basic.id, basic.store.doc.root, basicViewport);
    first.setAppScrollTop(basic.id, 640);
    first.setGraphViewport(
      subgraph.id,
      subgraph.store.doc.root,
      subgraphViewport,
    );
    first.setGraphViewport(subgraph.id, subgraphIds[1]!, nestedViewport);
    expect(JSON.stringify(basic.store.doc)).toBe(basicDocument);
    flush();

    const stored = JSON.parse(g.localStorage!.getItem(TABS_KEY)!) as {
      tabs: Array<{
        doc: { lineage: string };
        viewState?: {
          graphViewports: Record<string, unknown>;
          appScroll?: unknown;
        };
      }>;
    };
    const storedBasic = stored.tabs.find(
      (tab) => tab.doc.lineage === basic.id,
    )!;
    expect(storedBasic.viewState).toEqual({
      graphViewports: {
        [basic.store.doc.root]: {
          ...basicViewport,
          update: {
            updatedAt: expect.any(Number),
            sequence: expect.any(Number),
            actorId: expect.any(String),
          },
        },
      },
      appScroll: {
        scrollTop: 640,
        update: {
          updatedAt: expect.any(Number),
          sequence: expect.any(Number),
          actorId: expect.any(String),
        },
      },
    });
    expect("viewState" in storedBasic.doc).toBe(false);

    const second = prepareWorkflowApp(new AppState());
    expect(second.graphViewport(basic.id, basic.store.doc.root)).toEqual(
      basicViewport,
    );
    expect(second.appScrollTop(basic.id)).toBe(640);
    expect(second.graphViewport(subgraph.id, subgraph.store.doc.root)).toEqual(
      subgraphViewport,
    );
    expect(second.graphViewport(subgraph.id, subgraphIds[1]!)).toEqual(
      nestedViewport,
    );
    expect(second.appScrollTop(subgraph.id)).toBe(0);
  });

  it("merges stale-window view updates per graph and resolves same-view updates by recency", () => {
    const seed = prepareWorkflowApp(new AppState());
    const seedTab = seed.tabs.get()[1]!;
    const [rootGraph, nestedGraph] = Object.keys(seedTab.store.doc.graphs);
    if (!rootGraph || !nestedGraph)
      throw new Error("fixture needs a nested graph");
    const initialViewport = { x: 1, y: 2, scale: 1 };
    seed.setGraphViewport(seedTab.id, rootGraph, initialViewport);
    seed.setAppScrollTop(seedTab.id, 300);
    flush();

    const first = prepareWorkflowApp(new AppState());
    const stale = prepareWorkflowApp(new AppState());
    const newerViewport = { x: 30, y: 40, scale: 1.5 };
    const nestedViewport = { x: -50, y: 60, scale: 0.75 };
    first.setGraphViewport(seedTab.id, rootGraph, newerViewport);
    first.setAppScrollTop(seedTab.id, 600);
    flush();
    stale.setGraphViewport(seedTab.id, nestedGraph, nestedViewport);
    flush();

    const merged = prepareWorkflowApp(new AppState());
    expect(merged.graphViewport(seedTab.id, rootGraph)).toEqual(newerViewport);
    expect(merged.graphViewport(seedTab.id, nestedGraph)).toEqual(
      nestedViewport,
    );
    expect(merged.appScrollTop(seedTab.id)).toBe(600);

    const latestViewport = { x: 70, y: -80, scale: 2 };
    stale.setGraphViewport(seedTab.id, rootGraph, latestViewport);
    stale.setAppScrollTop(seedTab.id, 0);
    flush();
    const latest = prepareWorkflowApp(new AppState());
    expect(latest.graphViewport(seedTab.id, rootGraph)).toEqual(latestViewport);
    expect(latest.graphViewport(seedTab.id, nestedGraph)).toEqual(
      nestedViewport,
    );
    expect(latest.appScrollTop(seedTab.id)).toBe(0);
    seed.dispose();
    first.dispose();
    stale.dispose();
    merged.dispose();
    latest.dispose();
  });

  it("rejects persisted graph viewports outside the canvas zoom bounds", async () => {
    const first = prepareWorkflowApp(new AppState());
    const [basic, subgraph] = first.tabs.get();
    if (!basic || !subgraph) throw new Error("fixture needs two tabs");
    const [subgraphRoot, nestedGraph] = Object.keys(subgraph.store.doc.graphs);
    if (!subgraphRoot || !nestedGraph)
      throw new Error("fixture needs a nested graph");
    first.setGraphViewport(basic.id, basic.store.doc.root, {
      x: 1,
      y: 2,
      scale: 1,
    });
    first.setGraphViewport(subgraph.id, subgraphRoot, { x: 3, y: 4, scale: 1 });
    first.setGraphViewport(subgraph.id, nestedGraph, { x: 5, y: 6, scale: 2 });
    await vi.advanceTimersByTimeAsync(500);

    const stored = JSON.parse(g.localStorage!.getItem(TABS_KEY)!) as {
      tabs: Array<{
        doc: { lineage: string };
        viewState?: {
          graphViewports: Record<
            string,
            { x: number; y: number; scale: number }
          >;
        };
      }>;
    };
    stored.tabs.find(
      (tab) => tab.doc.lineage === basic.id,
    )!.viewState!.graphViewports[basic.store.doc.root]!.scale = MIN_SCALE / 2;
    stored.tabs.find(
      (tab) => tab.doc.lineage === subgraph.id,
    )!.viewState!.graphViewports[subgraphRoot]!.scale = MAX_SCALE * 2;
    g.localStorage = fakeStorage();
    g.localStorage!.setItem(TABS_KEY, JSON.stringify(stored));

    const restored = prepareWorkflowApp(new AppState());
    expect(
      restored.graphViewport(basic.id, basic.store.doc.root),
    ).toBeUndefined();
    expect(restored.graphViewport(subgraph.id, subgraphRoot)).toBeUndefined();
    expect(restored.graphViewport(subgraph.id, nestedGraph)).toEqual({
      x: 5,
      y: 6,
      scale: 2,
    });
    first.dispose();
    restored.dispose();
  });

  it("persists tabs opened from a document (unsaved), and closed tabs stay closed", async () => {
    const first = prepareWorkflowApp(new AppState());
    const basic = first.tabs.get()[0]!;
    const doc = JSON.parse(JSON.stringify(basic.store.doc)) as {
      lineage: string;
    };
    doc.lineage = "lineage-imported";
    expect(await first.openDocument(doc, "Imported")).toEqual([]);
    first.closeTab(first.tabs.get()[1]!.id); // close Subgraph
    flush();

    const second = prepareWorkflowApp(new AppState());
    const titles = second.tabs.get().map((t) => t.title);
    expect(titles).toEqual(["Basic", "Imported"]);
    expect(second.activeTabId.get()).toBe("lineage-imported");
  });

  it("falls back to a blank workflow on a corrupt payload", () => {
    g.localStorage!.setItem(TABS_KEY, "{not json");
    const app = prepareWorkflowApp(new AppState());
    expect(app.tabs.get().map((t) => t.title)).toEqual(["Untitled"]);
  });

  it("skips unloadable documents but keeps loadable siblings", () => {
    const first = prepareWorkflowApp(new AppState());
    flush(); // write the seed tabs
    const raw = JSON.parse(g.localStorage!.getItem(TABS_KEY)!) as {
      v: 1;
      active: string;
      tabs: { title: string; doc: unknown }[];
    };
    raw.tabs[0]!.doc = { format: "not-a-workflow" };
    g.localStorage = fakeStorage();
    g.localStorage!.setItem(TABS_KEY, JSON.stringify(raw));

    const second = prepareWorkflowApp(new AppState());
    expect(second.tabs.get().map((t) => t.title)).toEqual(["Subgraph"]);
  });

  it("AP3: edits to a same-lineage replacement tab still persist (watcher rebinds)", async () => {
    const first = createEditableApp();
    const basic = first.tabs.get()[0]!;
    const doc = JSON.parse(JSON.stringify(basic.store.doc)) as {
      lineage: string;
    };
    // Replace the Basic tab: same lineage, same id, NEW session.
    expect(await first.openDocument(doc, "Basic (replaced)")).toEqual([]);
    const replacement = first.tabs.get().find((t) => t.id === basic.id)!;
    expect(replacement.store).not.toBe(basic.store);
    flush(); // settle the replacement write

    // An edit to the REPLACEMENT session must reach storage; a watcher
    // still bound to the old session would drop it silently.
    const out = await first.dispatchTo(replacement, {
      command: "node.setTitle",
      params: {
        graphId: replacement.store.doc.root,
        nodeId: "n0",
        title: "edited after replace",
      },
    });
    expect(out.ok).toBe(true);
    flush();

    const second = prepareWorkflowApp(new AppState());
    const restored = second.tabs.get().find((t) => t.id === basic.id)!;
    expect(
      restored.store.doc.graphs[restored.store.doc.root]!.nodes["n0"]!.title,
    ).toBe("edited after replace");
  });

  it("persists a same-lineage replacement that has no subsequent command", async () => {
    const first = prepareWorkflowApp(new AppState());
    flush();
    const original = first.tabs.get()[0]!;
    const cloned = JSON.parse(
      JSON.stringify(original.store.doc),
    ) as typeof original.store.doc;
    const replacement = {
      ...cloned,
      graphs: {
        ...cloned.graphs,
        [cloned.root]: {
          ...cloned.graphs[cloned.root]!,
          name: "replacement-without-command",
        },
      },
    };

    expect(await first.openDocument(replacement, "Replacement")).toEqual([]);
    flush();

    const restored = prepareWorkflowApp(new AppState())
      .tabs.get()
      .find((tab) => tab.id === original.id)!;
    expect(restored.store.doc.graphs[restored.store.doc.root]!.name).toBe(
      "replacement-without-command",
    );
    first.dispose();
  });

  it("AP3: an edit made inside the debounce window survives pagehide", async () => {
    // Give the constructor a window to hang its pagehide listener on.
    const w = globalThis as { window?: EventTarget };
    w.window = new EventTarget();
    const request = vi.fn(() => new Promise<void>(() => undefined));
    Object.defineProperty(globalThis.navigator, "locks", {
      configurable: true,
      value: { request } as unknown as LockManager,
    });
    let basicId = "";
    try {
      const first = createEditableApp();
      const basic = first.tabs.get()[0]!;
      basicId = basic.id;
      flush(); // settle startup writes
      const out = await first.dispatchTo(basic, {
        command: "node.setTitle",
        params: {
          graphId: basic.store.doc.root,
          nodeId: "n0",
          title: "last-second edit",
        },
      });
      expect(out.ok).toBe(true);
      // No timer advance: the page goes away INSIDE the 400ms debounce.
      w.window.dispatchEvent(new Event("pagehide"));
      expect(request).toHaveBeenCalled();
    } finally {
      delete w.window;
    }

    const second = prepareWorkflowApp(new AppState());
    const restored = second.tabs.get().find((t) => t.id === basicId)!;
    expect(
      restored.store.doc.graphs[restored.store.doc.root]!.nodes["n0"]!.title,
    ).toBe("last-second edit");
  });

  it("keeps the newest document at an equal workspace membership revision", async () => {
    const fresh = createEditableApp();
    flush();
    const stale = prepareWorkflowApp(new AppState());
    const freshTab = fresh.tabs.get()[0]!;
    const staleTab = stale.tabs.get().find((tab) => tab.id === freshTab.id)!;

    const out = await fresh.dispatchTo(freshTab, {
      command: "node.setTitle",
      params: {
        graphId: freshTab.store.doc.root,
        nodeId: "n0",
        title: "newer document",
      },
    });
    expect(out.ok).toBe(true);
    flush();
    stale.activeTabId.set(staleTab.id);
    flush();

    const restored = prepareWorkflowApp(new AppState())
      .tabs.get()
      .find((tab) => tab.id === freshTab.id)!;
    expect(
      restored.store.doc.graphs[restored.store.doc.root]!.nodes["n0"]!.title,
    ).toBe("newer document");
    fresh.dispose();
    stale.dispose();
  });

  it("keeps edits newer than a committed document stage and refuses older snapshots", () => {
    const canonical = JSON.parse(g.localStorage!.getItem(TABS_KEY)!) as {
      tabs: Array<{
        doc: {
          lineage: string;
          root: string;
          graphs: Record<string, { name: string }>;
        };
        documentRevision?: number;
        documentDirty?: true;
      }>;
      documentCandidateStages?: Record<string, string>;
    };
    const tab = canonical.tabs[0]!;
    const lineage = tab.doc.lineage;
    tab.doc.graphs[tab.doc.root]!.name = "later edit";
    tab.documentRevision = 5;
    canonical.documentCandidateStages = { [lineage]: "later-stage" };
    const older = structuredClone(canonical);
    older.tabs[0]!.doc.graphs[tab.doc.root]!.name = "earlier edit";
    older.tabs[0]!.documentRevision = 3;
    older.tabs[0]!.documentDirty = true;
    g.localStorage!.setItem(TABS_KEY, JSON.stringify(canonical));
    g.localStorage!.setItem(
      "dinkster.openTabsCandidate.older-window",
      JSON.stringify(older),
    );
    g.localStorage!.setItem(
      `dinkster.openTabsDocumentCandidate.${encodeURIComponent(lineage)}`,
      JSON.stringify({ v: 1, stageId: "later-stage", tab }),
    );

    const restored = createEditableApp();
    const document = restored.tabs.get().find((entry) => entry.id === lineage)!
      .store.doc;
    expect(document.graphs[document.root]!.name).toBe("later edit");
    flush();
    const reopened = createEditableApp();
    const reopenedDocument = reopened.tabs
      .get()
      .find((entry) => entry.id === lineage)!.store.doc;
    expect(reopenedDocument.graphs[reopenedDocument.root]!.name).toBe(
      "later edit",
    );
    restored.dispose();
    reopened.dispose();

    const newer = structuredClone(canonical);
    newer.tabs[0]!.doc.graphs[tab.doc.root]!.name =
      "edit after the committed stage";
    newer.tabs[0]!.documentRevision = 5;
    newer.tabs[0]!.documentDirty = true;
    for (const snapshots of [[newer], [older, newer], [newer, older]]) {
      g.localStorage!.clear();
      g.localStorage!.setItem(TABS_KEY, JSON.stringify(canonical));
      for (const [index, snapshot] of snapshots.entries()) {
        g.localStorage!.setItem(
          `dinkster.openTabsCandidate.window-${index}`,
          JSON.stringify(snapshot),
        );
      }
      g.localStorage!.setItem(
        `dinkster.openTabsDocumentCandidate.${encodeURIComponent(lineage)}`,
        JSON.stringify({ v: 1, stageId: "later-stage", tab }),
      );
      const recovered = createEditableApp();
      const latest = recovered.tabs.get().find((entry) => entry.id === lineage)!
        .store.doc;
      expect(latest.graphs[latest.root]!.name).toBe(
        "edit after the committed stage",
      );
      recovered.dispose();
    }
  });

  it("keeps independently staged edits for different document lineages", () => {
    const seed = prepareWorkflowApp(new AppState());
    flush();
    const canonical = JSON.parse(g.localStorage!.getItem(TABS_KEY)!) as {
      tabs: Array<{
        doc: {
          lineage: string;
          root: string;
          graphs: Record<string, { name: string }>;
        };
        documentRevision?: number;
        documentDirty?: true;
      }>;
    };
    for (const [index, original] of canonical.tabs.slice(0, 2).entries()) {
      const tab = structuredClone(original);
      tab.doc.graphs[tab.doc.root]!.name = `independent-${index}`;
      tab.documentDirty = true;
      const key = `dinkster.openTabsDocumentCandidate.${encodeURIComponent(tab.doc.lineage)}`;
      g.localStorage!.setItem(
        key,
        JSON.stringify({ v: 1, stageId: `stage-${index}`, tab }),
      );
    }

    const restored = prepareWorkflowApp(new AppState());
    expect(
      restored.tabs
        .get()
        .slice(0, 2)
        .map((tab) => tab.store.doc.graphs[tab.store.doc.root]!.name),
    ).toEqual(["independent-0", "independent-1"]);
    seed.dispose();
    restored.dispose();
  });

  it.each(["load", "admission"])("keeps a newer document stage that arrives during canonical %s", async (during) => {
    const seed = prepareWorkflowApp(new AppState());
    await vi.advanceTimersByTimeAsync(500);
    const canonical = JSON.parse(g.localStorage!.getItem(TABS_KEY)!) as {
      tabs: Array<{
        doc: {
          lineage: string;
          root: string;
          graphs: Record<string, { name: string }>;
        };
        documentDirty?: true;
      }>;
    };
    const lineage = canonical.tabs[0]!.doc.lineage;
    const candidate = (name: string, stageId: string): string => {
      const tab = structuredClone(canonical.tabs[0]!);
      tab.doc.graphs[tab.doc.root]!.name = name;
      tab.documentDirty = true;
      return JSON.stringify({ v: 1, stageId, tab });
    };
    const candidateKey = `dinkster.openTabsDocumentCandidate.${encodeURIComponent(lineage)}`;
    g.localStorage!.setItem(candidateKey, candidate("first", "stage-first"));
    const committing = prepareWorkflowApp(new AppState());
    const storage = g.localStorage!;
    const setItem = storage.setItem.bind(storage);
    const getItem = storage.getItem.bind(storage);
    let injected = false;
    const inject = () => {
      injected = true;
      setItem(candidateKey, candidate("arrived-during-commit", "stage-later"));
    };
    storage.getItem = (key) => {
      const raw = getItem(key);
      if (during === "load" && key === candidateKey && !injected) inject();
      return raw;
    };
    storage.setItem = (key, value) => {
      if (during === "admission" && key === TABS_KEY && !injected) inject();
      setItem(key, value);
    };
    await vi.advanceTimersByTimeAsync(500);

    const restored = prepareWorkflowApp(new AppState());
    const tab = restored.tabs.get().find((entry) => entry.id === lineage)!;
    expect(tab.store.doc.graphs[tab.store.doc.root]!.name).toBe(
      "arrived-during-commit",
    );
    seed.dispose();
    committing.dispose();
    restored.dispose();
  });

  it("AP3: duplicate lineages in a stored snapshot restore last-wins, never twin ids", () => {
    const first = prepareWorkflowApp(new AppState());
    flush();
    const raw = JSON.parse(g.localStorage!.getItem(TABS_KEY)!) as {
      v: 1;
      active: string;
      tabs: { title: string; doc: unknown }[];
    };
    // Corrupt/hand-edited snapshot: the Basic document appears twice.
    raw.tabs.push({ title: "Basic (duplicate)", doc: raw.tabs[0]!.doc });
    g.localStorage = fakeStorage();
    g.localStorage!.setItem(TABS_KEY, JSON.stringify(raw));

    const second = prepareWorkflowApp(new AppState());
    const ids = second.tabs.get().map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length); // ids stay unique
    expect(second.tabs.get().map((t) => t.title)).toEqual([
      "Subgraph",
      "Basic (duplicate)",
    ]);
  });
});
