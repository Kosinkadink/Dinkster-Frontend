import { afterEach, describe, expect, it, vi } from "vitest";
import { AppState, WORKFLOW_MEDIA_TYPE } from "../src/app-state.js";
import { openProjectEditor } from "../src/project-editor.js";
import seedBasic from "../../core/fixtures/workflows/seed-basic.json";
import seedSubgraph from "../../core/fixtures/workflows/seed-subgraph.json";
import { prepareWorkflowApp } from "./fixtures/workflow-app.js";
import { RecentDocuments } from "../src/recent-documents.js";
import {
  DEFAULT_PROJECT_ID,
  initializeProjectScope,
  migrateBrowserProjects,
  projectIdFromSearch,
  PROJECTS_KEY,
  scopedSharedName,
  scopedStorageKey,
} from "../src/projects.js";

function storage(seed?: string): Storage {
  const data = new Map<string, string>(seed ? [[PROJECTS_KEY, seed]] : []);
  return {
    get length() {
      return data.size;
    },
    key: (index) => [...data.keys()][index] ?? null,
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

afterEach(() => initializeProjectScope(undefined));

describe("legacy project recovery", () => {
  it.each(["{broken", JSON.stringify({ v: 99, projects: [] })])(
    "keeps unreadable source for recovery",
    async (source) => {
      const store = storage(source);
      await expect(
        migrateBrowserProjects(
          {
            registerProject: async () => {
              throw new Error("unexpected registration");
            },
          },
          store,
        ),
      ).rejects.toThrow();
      expect(store.getItem(PROJECTS_KEY)).toBe(source);
    },
  );

  it("carries the default display name into the engine without retaining a browser registry", async () => {
    const store = storage(
      JSON.stringify({ v: 1, projects: [], defaultName: "Personal" }),
    );
    const registered = new Map<string, string>();
    await migrateBrowserProjects(
      {
        registerProject: async (id, name) => {
          registered.set(id, name);
          return {
            id,
            name,
            created: "2026-11-18T12:34:56Z",
            revision: 1,
            deleted: false,
          };
        },
      },
      store,
    );
    expect(registered.get(DEFAULT_PROJECT_ID)).toBe("Personal");
    expect(store.getItem(PROJECTS_KEY)).toBeNull();
  });
});

describe("browser project registration", () => {
  it("resumes partial registration without overwriting library names or removing per-device state", async () => {
    const original = JSON.stringify({
      v: 1,
      projects: [
        { id: "p-film", name: "Browser film", createdAt: 17 },
        { id: "p-photo", name: "Photo", createdAt: 29 },
      ],
    });
    const store = storage(original);
    store.setItem("dinkster.p.p-film.openTabs", "local draft");
    const registered = new Map([
      [
        "p-film",
        {
          id: "p-film",
          name: "Library film",
          created: "2026-11-18T12:34:56Z",
          revision: 7,
          deleted: false,
        },
      ],
    ]);
    let unavailable = true;
    const connection = {
      registerProject: async (id: string, name: string) => {
        if (id === "p-photo" && unavailable) throw new Error("offline");
        const project = registered.get(id) ?? {
          id,
          name,
          created: "2026-11-18T12:34:56Z",
          revision: 1,
          deleted: false,
        };
        registered.set(id, project);
        return project;
      },
    };
    await expect(migrateBrowserProjects(connection, store)).rejects.toThrow(
      "offline",
    );
    expect(store.getItem(PROJECTS_KEY)).toBe(original);
    expect(registered.has("p-photo")).toBe(false);
    unavailable = false;
    await migrateBrowserProjects(connection, store);
    expect(store.getItem(PROJECTS_KEY)).toBeNull();
    expect(registered.get("p-film")?.name).toBe("Library film");
    expect(registered.get("p-photo")?.name).toBe("Photo");
    expect(store.getItem("dinkster.p.p-film.openTabs")).toBe("local draft");
  });

  it("discards retired browser projects and their state before opening an editor, keeping other projects", async () => {
    const store = storage(
      JSON.stringify({
        v: 1,
        projects: [
          { id: "p-film", name: "Old film", createdAt: 17 },
          { id: "p-photo", name: "Photo", createdAt: 29 },
        ],
      }),
    );
    store.setItem("dinkster.p.p-film.openTabs", "old film draft");
    store.setItem("dinkster.person.alice.p.p-film.settings", "old settings");
    store.setItem("dinkster.p.p-photo.openTabs", "photo draft");
    store.setItem("dinkster.openTabs", "default draft");
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("location", { protocol: "http:", host: "test" });
    const registered = new Map<string, string>();
    let unavailable = true;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const path = new URL(String(input), "http://test").pathname;
      if (path === "/api/projects" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as {
          id: string;
          name: string;
          browserImport?: boolean;
        };
        if (body.browserImport && body.id === "p-film")
          return new Response("{}", { status: 410 });
        if (body.id === "p-photo" && unavailable)
          return new Response("{}", { status: 503 });
        registered.set(body.id, body.name);
        return Response.json({
          project: {
            id: body.id,
            name: body.name,
            created: "2026-11-18T12:34:56Z",
            revision: 1,
            deleted: false,
          },
        });
      }
      if (path === "/api/principals")
        return Response.json([
          { principalId: "local", kind: "human", self: true, categories: {} },
        ]);
      if (path === "/api/library") return Response.json({ records: [] });
      return new Response("{}", { status: 404 });
    });
    let app: AppState | undefined;
    try {
      await expect(openProjectEditor("p-film")).rejects.toThrow();
      expect(store.getItem("dinkster.p.p-film.openTabs")).toBe(
        "old film draft",
      );
      expect(store.getItem(PROJECTS_KEY)).not.toBeNull();
      unavailable = false;
      app = await openProjectEditor("p-film");
      expect(scopedStorageKey("dinkster.openTabs")).toBe("dinkster.openTabs");
      expect(registered.get("p-photo")).toBe("Photo");
      expect(registered.has("p-film")).toBe(false);
      expect(store.getItem(PROJECTS_KEY)).toBeNull();
      expect(store.getItem("dinkster.p.p-film.openTabs")).toBeNull();
      expect(
        store.getItem("dinkster.person.alice.p.p-film.settings"),
      ).toBeNull();
      expect(store.getItem("dinkster.p.p-photo.openTabs")).toBe("photo draft");
      expect(app.tabs.get().map((tab) => tab.title)).toEqual(["Untitled"]);
    } finally {
      app?.dispose();
      vi.unstubAllGlobals();
    }
  });

  it.each([
    "abort",
    "concurrent edit",
    "unreadable project",
    "retired connection",
  ])("keeps the original browser records on %s", async (reason) => {
    const original = JSON.stringify({
      v: 1,
      projects: reason === "unreadable project" ? [{ id: "INVALID" }] : [],
    });
    const store = storage(original);
    const controller = new AbortController();
    let current = true;
    const connection = {
      registerProject: async (id: string, name: string) => {
        if (reason === "retired connection") current = false;
        if (reason === "abort") controller.abort();
        if (reason === "concurrent edit")
          store.setItem(PROJECTS_KEY, "new browser data");
        return {
          id,
          name,
          created: "2026-11-18T12:34:56Z",
          revision: 1,
          deleted: false,
        };
      },
    };
    await expect(
      migrateBrowserProjects(
        connection,
        store,
        controller.signal,
        () => current,
      ),
    ).rejects.toThrow();
    expect(store.getItem(PROJECTS_KEY)).toBe(
      reason === "concurrent edit" ? "new browser data" : original,
    );
  });
});

describe("project scope", () => {
  it("remembers at most five recent saved documents across reloads without mixing projects or backends", () => {
    vi.stubGlobal("localStorage", storage());
    try {
      initializeProjectScope("p-film");
      const recent = new RecentDocuments();
      for (let index = 0; index < 6; index++)
        recent.remember({
          kind: "workflow",
          recordId: `r${index}`,
          baseUrl: "",
          title: `Document ${index}`,
        });
      expect(
        new RecentDocuments().entries.get().map((entry) => entry.title),
      ).toEqual([
        "Document 5",
        "Document 4",
        "Document 3",
        "Document 2",
        "Document 1",
      ]);
      recent.remember({
        kind: "workflow",
        recordId: "r3",
        baseUrl: "",
        title: "Renamed workflow",
      });
      recent.remember({
        kind: "workflow",
        recordId: "r3",
        baseUrl: "http://another-engine",
        title: "Other engine",
      });
      expect(
        new RecentDocuments().entries.get().map((entry) => entry.title),
      ).toEqual([
        "Other engine",
        "Renamed workflow",
        "Document 5",
        "Document 4",
        "Document 2",
      ]);
      initializeProjectScope("p-photo");
      expect(new RecentDocuments().entries.get()).toEqual([]);
      initializeProjectScope("p-film");
      expect(new RecentDocuments().entries.get()[2]?.kind).toBe("workflow");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reads and validates the project id from a window URL", () => {
    expect(projectIdFromSearch("?dinksterProject=p-alpha")).toBe("p-alpha");
    expect(projectIdFromSearch("?dinksterProject=NOT%20VALID")).toBe(
      DEFAULT_PROJECT_ID,
    );
    expect(projectIdFromSearch("")).toBe(DEFAULT_PROJECT_ID);
  });

  it("namespaces storage keys and shared names per project without prefix collisions", () => {
    initializeProjectScope("p-alpha");
    expect(scopedStorageKey("dinkster.openTabs")).toBe(
      "dinkster.p.p-alpha.openTabs",
    );
    expect(scopedStorageKey("other.key")).toBe("dinkster.p.p-alpha.other.key");
    expect(scopedSharedName("dinkster-workspace-tabs")).toBe(
      "dinkster-workspace-tabs--p-p-alpha",
    );
    // A default-scope prefix scan must not match another project's keys.
    expect(
      scopedStorageKey("dinkster.openTabsCandidate.").startsWith(
        "dinkster.openTabsCandidate.",
      ),
    ).toBe(false);
  });
});

describe("opening a project editor", () => {
  it("opens only the last existing workflow for that person and project, otherwise one blank tab", async () => {
    const store = storage();
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("location", { protocol: "http:", host: "test" });
    let person = "alice";
    let basicProject = "p-film";
    let otherProject = "p-film";
    let basicExists = true;
    let savedNames: string[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      const url = new URL(String(input), "http://test");
      if (url.pathname === "/api/principals")
        return Response.json([
          { principalId: person, kind: "human", self: true, categories: {} },
        ]);
      if (url.pathname === "/api/library")
        return Response.json({
          records: savedNames.map((name, index) => ({
            id: `saved-${index}`,
            scope: "local",
            project: url.searchParams.get("project"),
            name,
            digest: `blake3:${"c".repeat(64)}`,
            mediaType: WORKFLOW_MEDIA_TYPE,
            labels: ["workflow"],
            created: 1,
            modified: 2,
            revision: 1,
          })),
        });
      if (url.pathname.startsWith("/api/library/")) {
        const basic = url.pathname.endsWith("/basic");
        if (basic && !basicExists) return new Response("{}", { status: 404 });
        return Response.json({
          id: basic ? "basic" : "other",
          scope: "local",
          project: basic ? basicProject : otherProject,
          name: basic ? "Film workflow" : "Other workflow",
          digest: `blake3:${(basic ? "a" : "b").repeat(64)}`,
          mediaType: WORKFLOW_MEDIA_TYPE,
          labels: ["workflow"],
          created: 1,
          modified: 2,
          revision: 1,
        });
      }
      if (url.pathname.startsWith("/api/assets/"))
        return new Response(
          JSON.stringify(
            url.pathname.includes("a".repeat(64)) ? seedBasic : seedSubgraph,
          ),
        );
      return new Response("{}", { status: 404 });
    });
    let app: AppState | undefined;
    const open = async (who: string, project: string) => {
      app?.dispose();
      person = who;
      app = await openProjectEditor(project);
      return app;
    };
    const blank = (editor: AppState) => {
      expect(editor.tabs.get().map((tab) => tab.title)).toEqual(["Untitled"]);
      expect(
        Object.keys(
          editor.activeTab()!.store.doc.graphs[
            editor.activeTab()!.store.doc.root
          ]!.nodes,
        ),
      ).toEqual([]);
      expect(
        editor.problems.get().filter((problem) => problem.severity === "error"),
      ).toEqual([]);
    };
    try {
      blank(await open("alice", "p-film"));
      savedNames = ["Untitled", "Untitled 3"];
      expect(
        (await open("bob", "p-gaps")).tabs.get().map((tab) => tab.title),
      ).toEqual(["Untitled 2"]);
      savedNames.push("Untitled 2");
      expect(
        (await open("bob", "p-gaps")).tabs.get().map((tab) => tab.title),
      ).toEqual(["Untitled 2"]);
      savedNames = [];
      blank(await open("alice", "p-film"));
      await app!.openFromLibrary("basic", "local");
      await app!.openFromLibrary("other", "local");
      app!.activeTabId.set(seedBasic.lineage);
      expect(
        (await open("alice", "p-film")).tabs.get().map((tab) => tab.title),
      ).toEqual(["Film workflow"]);
      blank(await open("bob", "p-film"));
      await app!.openFromLibrary("other", "local");
      expect(
        (await open("bob", "p-film")).tabs.get().map((tab) => tab.title),
      ).toEqual(["Other workflow"]);
      expect(
        (await open("alice", "p-film")).activeTab()!.store.doc.lineage,
      ).toBe(seedBasic.lineage);
      blank(await open("alice", "p-photo"));
      otherProject = "p-photo";
      await app!.openFromLibrary("other", "local");
      expect(
        (await open("alice", "p-film")).tabs.get().map((tab) => tab.title),
      ).toEqual(["Film workflow"]);
      expect(
        (await open("alice", "p-photo")).tabs.get().map((tab) => tab.title),
      ).toEqual(["Other workflow"]);
      await app!.createWorkflow();
      blank(await open("alice", "p-photo"));
      basicExists = false;
      blank(await open("alice", "p-film"));
      basicExists = true;
      await app!.openFromLibrary("basic", "local");
      basicProject = "p-photo";
      blank(await open("alice", "p-film"));
      basicProject = "p-film";
      await app!.openFromLibrary("basic", "local");
      prepareWorkflowApp(app!);
      const edited = app!.activeTab()!;
      expect(
        (
          await app!.dispatchTo(edited, {
            command: "node.setTitle",
            params: {
              graphId: edited.store.doc.root,
              nodeId: "n0",
              title: "Unsaved film edit",
            },
          })
        ).ok,
      ).toBe(true);
      const draft = await app!.createWorkflow();
      expect(
        (
          await app!.dispatchTo(draft, {
            command: "node.add",
            params: {
              graphId: draft.store.doc.root,
              type: "TestNode",
              position: { x: 13, y: 29 },
            },
          })
        ).ok,
      ).toBe(true);
      app!.activeTabId.set(edited.id);
      const recovered = await open("alice", "p-film");
      expect(recovered.activeTabId.get()).toBe(edited.id);
      expect(
        recovered.activeTab()!.store.doc.graphs[edited.store.doc.root]!.nodes
          .n0!.title,
      ).toBe("Unsaved film edit");
      expect(recovered.isTabDirty(edited.id)).toBe(true);
      expect(recovered.tabs.get().map((tab) => tab.id)).toEqual([
        edited.id,
        draft.id,
      ]);
      expect(
        Object.keys(
          recovered.tabs.get()[1]!.store.doc.graphs[draft.store.doc.root]!
            .nodes,
        ),
      ).toHaveLength(1);
      basicExists = false;
      expect(
        (await open("alice", "p-film")).activeTab()!.store.doc.graphs[
          edited.store.doc.root
        ]!.nodes.n0!.title,
      ).toBe("Unsaved film edit");
      app!.activeTabId.set(draft.id);
      const untitled = await open("alice", "p-film");
      expect(untitled.activeTabId.get()).toBe(draft.id);
      expect(untitled.isTabDirty(draft.id)).toBe(true);
      expect(
        Object.keys(
          untitled.activeTab()!.store.doc.graphs[draft.store.doc.root]!.nodes,
        ),
      ).toHaveLength(1);
    } finally {
      app?.dispose();
      vi.unstubAllGlobals();
    }
  });
});
