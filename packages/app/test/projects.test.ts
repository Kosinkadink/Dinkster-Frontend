import { afterEach, describe, expect, it, vi } from "vitest";
import { AppState, projectUnsavedWorkflowCount, WORKFLOW_MEDIA_TYPE } from "../src/app-state.js";
import { openProjectEditor } from "../src/project-editor.js";
import seedBasic from "../../core/fixtures/workflows/seed-basic.json";
import seedSubgraph from "../../core/fixtures/workflows/seed-subgraph.json";
import { prepareWorkflowApp } from "./fixtures/workflow-app.js";
import { RecentDocuments } from "../src/recent-documents.js";
import {
  DEFAULT_PROJECT_ID,
  initializeProjectScope,
  projectIdFromSearch,
  scopedSharedName,
  scopedStorageKey,
} from "../src/projects.js";

function storage(): Storage {
  const data = new Map<string, string>();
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

describe("project scope", () => {
  it("includes closed browser editors in the deletion warning for the current person", async () => {
    vi.stubGlobal("localStorage", storage());
    try {
      localStorage.setItem("dinkster.p.film.browserSlot.journal.2", "1");
      const draft = JSON.stringify({
        v: 1,
        active: seedBasic.lineage,
        tabs: [{ title: "Draft", doc: seedBasic, unsaved: true, documentRevision: 1 }],
      });
      localStorage.setItem("dinkster.p.film.openTabs", draft);
      localStorage.setItem("dinkster.p.film.browser.2.openTabs", draft);
      localStorage.setItem("dinkster.person.peer.p.film.browser.2.openTabs", draft);
      expect(await projectUnsavedWorkflowCount("film", "local")).toBe(2);
      expect(await projectUnsavedWorkflowCount("film", "peer")).toBe(1);
      expect(await projectUnsavedWorkflowCount("other", "local")).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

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
      if (url.pathname.startsWith("/api/projects/"))
        return Response.json({ project: {
          id: url.pathname.split("/").at(-1), name: "Project", created: "2027-01-01T00:00:00Z",
          revision: 1, deleted: false,
        } });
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
