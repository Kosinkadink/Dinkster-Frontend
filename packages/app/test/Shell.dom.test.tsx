// @vitest-environment happy-dom

import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DINKSTER_SCHEMA_WIRE_VERSION } from "@dinkster/core";
import { Shell, type ShellNavigation } from "../src/Shell.js";
import { initializeProjectScope, PROJECT_URL_PARAM } from "../src/projects.js";
import {
  FRONTEND_BUILD,
  requestSupervisorSnapshot,
  type HomeStatus,
  type InstallationFrontend,
} from "../src/shell-route.js";

const here = DINKSTER_SCHEMA_WIRE_VERSION;
const installations: Record<string, InstallationFrontend> = {
  "/same": {
    wire: here,
    selected: null,
    available: true,
    build: FRONTEND_BUILD,
  },
  "/broken": {
    wire: here,
    selected: null,
    available: true,
    build: FRONTEND_BUILD,
  },
  "/older": { wire: here + 1, selected: null, available: true },
  "/developed": { wire: here, selected: "folder", available: true },
  "/other-developed": { wire: here, selected: "folder", available: true },
  "/none": { wire: here + 1, selected: null, available: false },
};
const mountedShells: (() => void)[] = [];

function mount(
  home: HomeStatus = { role: "home", state: "stopped" },
  reads: ReadonlyMap<string, () => Promise<void | Response>> = new Map(),
  registrationStatus?: number,
) {
  let status: HomeStatus = { ...home };
  const opened: unknown[] = [];
  const recorded: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = String(input);
      const response = await reads.get(path)?.();
      if (response) return response;
      if (path === "/supervisor/installations") {
        return Response.json({
          installations: Object.entries(installations).map(
            ([root, frontend]) => ({ root, frontend }),
          ),
        });
      }
      if (path === "/supervisor/status") return Response.json(status);
      if (/^\/supervisor\/projects\/[^/]+\/installation$/.test(path))
        return Response.json({ root: status.open?.root ?? "/same" });
      if (path === "/supervisor/engine") {
        const target = JSON.parse(String(init?.body)) as {
          root: string;
          engine: string;
        };
        opened.push(target);
        if (registrationStatus !== undefined)
          return new Response("{}", { status: registrationStatus });
        if (target.root === "/broken")
          return Response.json({
            error: "engine-failed",
            message: "port 3639 is taken",
          });
        status = { ...status, state: "starting", open: target };
        return Response.json(status);
      }
      if (path.startsWith("http://127.0.0.1:3637/")) return new Response("");
      const project = /^\/api\/projects\/([^/]+)$/.exec(path);
      if (project !== null)
        return Response.json({
          project: {
            id: decodeURIComponent(project[1]!),
            uid: "11111111-1111-4111-8111-111111111111",
            name: decodeURIComponent(project[1]!),
            created: "2026-01-01T00:00:00Z",
            revision: 1,
            deleted: false,
          },
        });
      const record = /^\/api\/projects\/([^/]+)\/opened$/.exec(path);
      if (record !== null && init?.method === "POST") {
        recorded.push(decodeURIComponent(record[1]!));
        // An engine without the route answers 404; the open goes on.
        return new Response("{}", { status: 404 });
      }
      throw new Error(`unexpected fetch ${path}`);
    }),
  );
  const editors: string[] = [];
  const disposed: string[] = [];
  const gates = new Map<string, Promise<void>>();
  const unnamed = new Set<string>();
  const navigated: string[] = [];
  let shell!: ShellNavigation;
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(
    () => (
      <Shell
        home={home}
        page={(props) => {
          shell = props.shell;
          return (
            <div data-testid="page">
              <span
                data-testid="line"
                title={props.shell.opening()?.reason ?? ""}
              >
                {props.shell.opening()?.line}
              </span>
              <span data-testid="failed">{props.shell.opening()?.failed}</span>
              <span data-testid="pause">
                {props.shell.recovery?.libraryPause() ?? ""}
              </span>
              <span data-testid="library-error">
                {props.shell.recovery?.libraryError() ?? ""}
              </span>
            </div>
          );
        }}
        mountEditor={async (projectId, host, navigation) => {
          shell = navigation;
          editors.push(projectId);
          const name = unnamed.has(projectId)
            ? ""
            : `<span class="dinkster-project-name">${projectId}</span>`;
          host.innerHTML =
            `<header class="dinkster-window-toolbar-host" id="bar">${name}</header>` +
            `<nav class="left-sidebar"><button>${projectId}</button></nav><main>editor ${projectId}</main>`;
          await gates.get(projectId);
          return () => {
            disposed.push(projectId);
            host.replaceChildren();
          };
        }}
        navigate={(url) => navigated.push(url)}
      />
    ),
    root,
  );
  mountedShells.push(dispose);
  return {
    root,
    editors,
    disposed,
    navigated,
    opened,
    recorded,
    dispose,
    gates,
    unnamed,
    get shell() {
      return shell;
    },
    become(next: Partial<HomeStatus>) {
      status = { ...status, ...next };
    },
    page: () =>
      root.querySelector<HTMLElement>('[data-testid="app-shell-page"]'),
    text: (id: string) =>
      root.querySelector(`[data-testid="${id}"]`)?.textContent ?? "",
  };
}

describe("the one app shell", () => {
  beforeEach(() => {
    history.replaceState(null, "", "/");
    document.documentElement.dataset["theme"] = "dark";
    // No fades: every transition is immediate, so only the order of events is under test.
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
  });
  afterEach(() => {
    for (const dispose of mountedShells.splice(0)) dispose();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it.each(["here", "own", "unavailable"] as const)("resolves late setup through %s without replacing the editor or remembering a target", async (path) => {
    let ready = false;
    const frontend = path === "here" ? installations["/same"] : {
      wire: path === "unavailable" ? here + 1 : here,
      selected: null,
      available: path !== "unavailable",
      build: "another-frontend-build",
    };
    const view = mount(
      { role: "home", state: "stopped" },
      new Map([
        ["/supervisor/projects/film/installation", async () =>
          Response.json({ root: null, preferredEnvironmentId: null,
            project: { uid: "11111111-1111-4111-8111-111111111111" } })],
        ["/supervisor/installations", async () => Response.json({
          installations: ready ? [{ root: "/same", frontend }] : [],
        })],
        ["/supervisor/installations/facts?root=%2Fsame", async () => Response.json({
          environmentId: "local-environment", host: { kind: "local" }, current: 1,
        })],
      ]),
    );
    view.shell.openProject("film");
    await vi.waitFor(() => expect(view.editors).toEqual(["film"]));
    expect(view.shell.runTarget!.expectedEnvironmentId()).toBeUndefined();
    ready = true;
    view.become({ state: "ready", open: { root: "/same", engine: "main" } });
    if (path === "here") {
      await vi.waitFor(() => expect(view.shell.runTarget!.expectedEnvironmentId()).toBe("local-environment"), { timeout: 4000 });
      expect(view.shell.runTarget!.editorChange?.()).toBeUndefined();
    } else {
      await vi.waitFor(() => expect(view.shell.runTarget!.editorChange?.()).toBeDefined(), { timeout: 4000 });
      expect(view.shell.runTarget!.expectedEnvironmentId()).toBeUndefined();
      expect(typeof view.shell.runTarget!.editorChange?.()?.reopen).toBe(path === "own" ? "function" : "undefined");
      expect(view.opened).toEqual([]);
      expect(view.navigated).toEqual([]);
    }
    expect(view.editors).toEqual(["film"]);
    expect(view.recorded).toEqual(["film"]);
    if (path === "own") {
      view.shell.runTarget!.editorChange!()!.reopen!();
      await vi.waitFor(() => expect(view.opened).toMatchObject([{ root: "/same", engine: "main" }]));
      view.become({ state: "ready", installationFrontend: "http://127.0.0.1:3637" });
      await vi.waitFor(() => expect(view.navigated).toEqual([`http://127.0.0.1:3637/?${PROJECT_URL_PARAM}=film`]));
      expect(view.editors).toEqual(["film"]);
    }
    view.shell.runTarget!.clear();
    window.dispatchEvent(new Event("focus"));
    expect(view.shell.runTarget!.expectedEnvironmentId()).toBeUndefined();
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it.each(["refused", "ready-changed", "project-changed", "epoch-changed"] as const)("discards automatic run authority when %s while its read is pending", async (change) => {
    let ready = false;
    let epochChanged = false;
    let factsReads = 0;
    let choiceReads = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const view = mount({ role: "home", state: "stopped" }, new Map([
      ["/supervisor/projects/film/installation", async () => {
        choiceReads += 1;
        return Response.json({ root: null, preferredEnvironmentId: null, project: {
          uid: ready && change === "project-changed"
            ? "22222222-2222-4222-8222-222222222222"
            : "11111111-1111-4111-8111-111111111111",
        } });
      }],
      ["/supervisor/installations", async () => Response.json({
        installations: ready ? [{ root: "/same", frontend: epochChanged
          ? { ...installations["/same"], build: "new-editor-build" }
          : installations["/same"] }] : [],
      })],
      ["/supervisor/installations/facts?root=%2Fsame", async () => {
        if (++factsReads === 2) await barrier;
        return Response.json({ environmentId: "old-environment", host: { kind: "local" }, current: 1 });
      }],
    ]));
    view.shell.openProject("film");
    await vi.waitFor(() => expect(view.shell.opening()).toBeUndefined());
    expect(view.editors).toEqual(["film"]);
    const retained = view.root.querySelector("main")!;
    retained.textContent = "unsaved library A work";
    ready = true;
    view.become({ state: "ready", selectionEpoch: 1, open: { root: "/same", engine: "main" } });
    await requestSupervisorSnapshot("", undefined, true);
    if (change === "project-changed") {
      await vi.waitFor(() => expect(choiceReads).toBeGreaterThan(1));
    } else {
      await vi.waitFor(() => expect(factsReads).toBe(2));
      if (change === "refused") view.shell.runTarget!.clear();
      else {
        epochChanged = change === "epoch-changed";
        view.become({ state: "ready", selectionEpoch: 2, open: {
          root: epochChanged ? "/same" : "/other-developed", engine: "main",
        } });
        await requestSupervisorSnapshot("", undefined, true);
      }
    }
    release();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(view.shell.runTarget!.expectedEnvironmentId()).toBeUndefined();
    if (epochChanged) {
      await vi.waitFor(() => expect(view.shell.runTarget!.editorChange?.()?.reopen).toBeTypeOf("function"));
      expect(view.navigated).toEqual([]);
    }
    expect(view.root.querySelector("main")).toBe(retained);
    expect(retained.textContent).toBe("unsaved library A work");
    expect(view.opened).toEqual([]);
  });

  it("preserves the mounted editor when another client changes installation", async () => {
    let replacementReady = false;
    const reads = new Map([
      [
        "/supervisor/installations",
        async () =>
          Response.json({
            installations: [
              {
                root: "/same",
                frontend: {
                  wire: here,
                  selected: null,
                  available: false,
                  build: FRONTEND_BUILD,
                },
              },
              {
                root: "/replacement",
                frontend: {
                  wire: replacementReady ? here : null,
                  selected: null,
                  available: false,
                  build: FRONTEND_BUILD,
                },
              },
            ],
          }),
      ],
    ]);
    const view = mount(
      { role: "home", state: "ready", open: { root: "/same", engine: "main" } },
      reads,
      403,
    );
    view.shell.openProject("film", { root: "/same", engine: "main" });
    await vi.waitFor(() => expect(view.shell.view().kind).toBe("editor"));
    expect(view.editors).toEqual(["film"]);

    replacementReady = true;
    view.become({
      state: "ready",
      open: { root: "/replacement", engine: "main" },
    });
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(view.editors).toEqual(["film"]);
    await vi.waitFor(() => expect(view.shell.opening()).toBeUndefined());
    expect(view.shell.view()).toEqual({ kind: "editor", projectId: "film" });
    expect(view.text("failed")).toBe("");
  });

  it.each([403, 404])(
    "watches status after registration is denied with %s without posting again",
    async (status) => {
      const view = mount(undefined, undefined, status);
      try {
        view.shell.openProject("film", { root: "/same", engine: "main" });
        await vi.waitFor(() => expect(view.opened).toHaveLength(1));
        expect(view.editors).toEqual([]);
        view.become({
          state: "ready",
          open: { root: "/same", engine: "main" },
        });
        await vi.waitFor(() => expect(view.editors).toEqual(["film"]));
        view.shell.openProject("next", { root: "/same", engine: "other" });
        view.become({
          state: "ready",
          open: { root: "/same", engine: "other" },
        });
        await vi.waitFor(() => expect(view.editors).toEqual(["film", "next"]));
        expect(view.opened).toHaveLength(1);
      } finally {
        view.dispose();
      }
    },
  );

  it("leaves a deleted project and discards only its browser state after a pending editor settles", async () => {
    initializeProjectScope("film", "alice");
    localStorage.setItem("dinkster.p.film.openTabs", "draft");
    localStorage.setItem(
      "dinkster.person.alice.p.film.recentDocuments",
      "recent",
    );
    localStorage.setItem("dinkster.person.bob.p.film.settings", "layout");
    localStorage.setItem("dinkster.p.films.openTabs", "other draft");
    localStorage.setItem(
      "dinkster.person.alice.p.other.recentDocuments",
      "other recent",
    );
    localStorage.setItem("dinkster.connectionProfiles", "shared profiles");
    const view = mount({
      role: "home",
      state: "ready",
      open: { root: "/same", engine: "main" },
    });
    let release!: () => void;
    view.gates.set(
      "film",
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    view.shell.openProject("film", { root: "/same", engine: "main" });
    await vi.waitFor(() => expect(view.editors).toEqual(["film"]));
    const removed = view.shell.projectDeleted("film", true);
    expect(view.shell.view().kind).toBe("projects");
    localStorage.setItem("dinkster.p.film.openTabs", "last editor flush");
    release();
    await removed;
    expect(view.disposed).toEqual(["film"]);
    expect(localStorage.getItem("dinkster.p.film.openTabs")).toBeNull();
    expect(
      localStorage.getItem("dinkster.person.alice.p.film.recentDocuments"),
    ).toBeNull();
    expect(
      localStorage.getItem("dinkster.person.bob.p.film.settings"),
    ).toBeNull();
    expect(localStorage.getItem("dinkster.p.films.openTabs")).toBe(
      "other draft",
    );
    expect(
      localStorage.getItem("dinkster.person.alice.p.other.recentDocuments"),
    ).toBe("other recent");
    expect(localStorage.getItem("dinkster.connectionProfiles")).toBe(
      "shared profiles",
    );
    expect(view.shell.selectedProjectId()).toBeUndefined();
    expect(location.search).not.toContain("dinksterProject");
    expect(view.root.textContent).toContain("This project was deleted.");
    view.shell.returnToEditor();
    expect(view.editors).toEqual(["film"]);
    view.dispose();
    localStorage.clear();
    initializeProjectScope(undefined);
  });

  it.each([undefined, 401, 403, 502, 503, 504])(
    "distinguishes an unanswered binding from a refusal while composing (%s)",
    async (status) => {
      vi.useFakeTimers();
      history.replaceState(null, "", "/?dinksterProject=film");
      let releaseBinding!: () => void;
      let composing = true;
      let bindingReads = 0;
      const binding = new Promise<void>((resolve) => {
        releaseBinding = resolve;
      });
      const view = mount(
        {
          role: "home",
          state: "ready",
          progress: { done: 21, total: 37 },
          open: { root: "/same", engine: "main" },
        },
        new Map<string, () => Promise<void | Response>>([
          [
            "/supervisor/projects/film/installation",
            async () => {
              bindingReads += 1;
              if (composing) {
                if (status === undefined)
                  throw new TypeError("Connection closed");
                return Response.json({ error: "engine-not-ready" }, { status });
              }
              await binding;
            },
          ],
        ]),
      );
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(view.text("app-shell-editor")).toBe("");
        await vi.advanceTimersByTimeAsync(1000);
        expect(bindingReads).toBe(1);
        if (status === 401 || status === 403) {
          expect(view.text("failed")).not.toBe("");
          expect(view.editors).toEqual([]);
          return;
        }
        expect(view.text("failed")).toBe("");
        expect(location.search).toBe("?dinksterProject=film");
        composing = false;
        view.become({ progress: undefined });
        releaseBinding();
        await vi.advanceTimersByTimeAsync(2000);
        expect(view.text("app-shell-editor")).toContain("editor film");
        expect(view.opened).toEqual([]);
        expect(view.navigated).toEqual([]);
      } finally {
        releaseBinding();
        view.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each(["showProjects", "popstate"])(
    "keeps the projects page visible through %s during the outgoing fade",
    async (action) => {
      vi.stubGlobal("matchMedia", () => ({ matches: false }));
      const view = mount();
      view.shell.openProject("film", { root: "/same", engine: "main" });
      await vi.waitFor(() =>
        expect(view.page()?.classList.contains("app-shell-faded")).toBe(true),
      );
      if (action === "showProjects") view.shell.showProjects();
      else {
        history.replaceState(null, "", "/");
        window.dispatchEvent(new PopStateEvent("popstate"));
      }
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(location.search).toBe("");
      expect(view.page()).not.toBeNull();
      expect(view.page()!.classList.contains("app-shell-faded")).toBe(false);
      view.dispose();
    },
  );

  it("disposes an editor whose asynchronous mount completes after the shell closes", async () => {
    const view = mount();
    let drawn!: () => void;
    view.gates.set(
      "film",
      new Promise((resolve) => {
        drawn = resolve;
      }),
    );
    view.shell.openProject("film", { root: "/same", engine: "main" });
    await vi.waitFor(() => expect(view.editors).toEqual(["film"]));
    view.dispose();
    drawn();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(view.disposed).toEqual(["film"]);
    expect(view.recorded).toEqual([]);
  });

  it("finishes disposing a superseded mount before starting the next project", async () => {
    const view = mount();
    let drawn!: () => void;
    view.gates.set(
      "film",
      new Promise((resolve) => {
        drawn = resolve;
      }),
    );
    view.shell.openProject("film", { root: "/same", engine: "main" });
    await vi.waitFor(() => expect(view.editors).toEqual(["film"]));
    view.shell.openProject("teapot");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(view.editors).toEqual(["film"]);
    drawn();
    await vi.waitFor(() => expect(view.page()).toBeNull());
    expect(view.disposed).toEqual(["film"]);
    expect(view.recorded).toEqual(["teapot"]);
    expect(view.text("app-shell-editor")).toContain("editor teapot");
    expect(new URL(location.href).searchParams.get(PROJECT_URL_PARAM)).toBe(
      "teapot",
    );
    view.dispose();
    expect(view.disposed).toEqual(["film", "teapot"]);
  });

  it("uncovers the projects page when returning during a pending editor switch", async () => {
    const view = mount();
    view.shell.openProject("film", { root: "/same", engine: "main" });
    await vi.waitFor(() => expect(view.page()).toBeNull());
    let drawn!: () => void;
    view.gates.set(
      "teapot",
      new Promise((resolve) => {
        drawn = resolve;
      }),
    );
    view.shell.openProject("teapot");
    await vi.waitFor(() => expect(view.editors).toEqual(["film", "teapot"]));
    view.shell.showProjects();
    drawn();
    await vi.waitFor(() => expect(view.disposed).toEqual(["film", "teapot"]));
    expect(view.page()).not.toBeNull();
    expect(
      view.root
        .querySelector('[data-testid="app-shell-cover"]')
        ?.classList.contains("app-shell-covered"),
    ).toBe(false);
    expect(
      view.root.querySelector('[data-testid="app-shell-held"]')
        ?.childElementCount,
    ).toBe(0);
    expect(view.recorded).toEqual(["film"]);
    view.dispose();
  });

  it("opens a project on this wire version in the same page and keeps its editor behind the page", async () => {
    const view = mount();
    view.shell.openProject("film", { root: "/same", engine: "main" });
    await vi.waitFor(() => expect(view.page()).toBeNull());
    expect(view.editors).toEqual(["film"]);
    expect(view.opened).toEqual([{ root: "/same", engine: "main" }]);
    expect(new URL(location.href).searchParams.get(PROJECT_URL_PARAM)).toBe(
      "film",
    );
    expect(view.navigated).toEqual([]);

    view.shell.showProjects();
    await vi.waitFor(() => expect(view.page()).not.toBeNull());
    expect(location.search).toBe("");
    expect(view.disposed).toEqual([]);

    const editor = view.root.querySelector(
      '[data-testid="app-shell-editor"] main',
    )!;
    view.shell.openProject("film");
    await vi.waitFor(() => expect(view.page()).toBeNull());
    expect(
      view.root.querySelector('[data-testid="app-shell-editor"] main'),
    ).toBe(editor);
    expect(view.disposed).toEqual([]);
    expect(view.recorded).toEqual(["film"]);
    view.shell.showProjects();
    await vi.waitFor(() => expect(view.page()).not.toBeNull());
    view.shell.returnToEditor();
    await vi.waitFor(() =>
      expect(view.shell.view()).toEqual({ kind: "editor", projectId: "film" }),
    );
    expect(view.shell.opening()).toBeUndefined();
    await vi.waitFor(() => expect(view.page()).toBeNull());
    expect(
      view.root.querySelector('[data-testid="app-shell-editor"] main'),
    ).toBe(editor);
    view.shell.showProjects();
    await vi.waitFor(() => expect(view.page()).not.toBeNull());

    // Another project on the open installation replaces the editor without a page load.
    view.shell.openProject("teapot");
    await vi.waitFor(() => expect(view.editors).toEqual(["film", "teapot"]));
    expect(view.disposed).toEqual(["film"]);
    expect(view.opened).toHaveLength(1);
    expect(view.navigated).toEqual([]);
    await vi.waitFor(() => expect(view.recorded).toEqual(["film", "teapot"]));
  });

  it("keeps the top bar and icon bar on screen while switching projects, as a copy nothing can reach", async () => {
    const view = mount();
    view.shell.openProject("film", { root: "/same", engine: "main" });
    await vi.waitFor(() => expect(view.page()).toBeNull());
    let drawn!: () => void;
    view.gates.set(
      "teapot",
      new Promise((resolve) => {
        drawn = resolve;
      }),
    );
    view.unnamed.add("teapot");
    const held = () =>
      view.root.querySelector<HTMLElement>('[data-testid="app-shell-held"]')!;

    view.shell.openProject("teapot");
    await vi.waitFor(() => expect(view.editors).toEqual(["film", "teapot"]));
    // The new editor is mounting underneath; the old one's bars stay over it until it has drawn.
    const copy = held().firstElementChild as HTMLElement;
    expect(
      copy.querySelector(".dinkster-window-toolbar-host")?.textContent,
    ).toBe("film");
    expect(copy.querySelector("nav.left-sidebar")?.textContent).toBe("film");
    expect(copy.hasAttribute("inert")).toBe(true);
    expect(copy.getAttribute("aria-hidden")).toBe("true");
    expect(copy.querySelector("[id]")).toBeNull();
    expect(
      view.root
        .querySelector('[data-testid="app-shell-cover"]')
        ?.classList.contains("app-shell-covered"),
    ).toBe(true);

    // The new editor can draw before its project name answers.
    drawn();
    await vi.waitFor(() => expect(held().childElementCount).toBe(0));
    await vi.waitFor(() =>
      expect(
        view.root
          .querySelector('[data-testid="app-shell-cover"]')
          ?.classList.contains("app-shell-covered"),
      ).toBe(false),
    );
    expect(view.text("app-shell-editor")).toContain("editor teapot");
    expect(view.disposed).toEqual(["film"]);

    // An editor that fails to mount leaves no copy and no cover: the page shows the failed opening.
    const failing = Promise.reject(new Error("mount failed"));
    failing.catch(() => undefined);
    view.gates.set("bookshop", failing);
    view.shell.openProject("bookshop");
    await vi.waitFor(() => expect(view.page()).not.toBeNull());
    expect(view.text("failed")).toBe("The editor did not open.");
    expect(
      view.root.querySelector('[data-testid="line"]')?.getAttribute("title"),
    ).toBe("The action could not be completed.");
    await vi.waitFor(() => expect(held().childElementCount).toBe(0));
    await vi.waitFor(() =>
      expect(
        view.root
          .querySelector('[data-testid="app-shell-cover"]')
          ?.classList.contains("app-shell-covered"),
      ).toBe(false),
    );
    expect(location.search).toBe("");
  });

  it("reveals the mounted editor without waiting for its project name", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    const view = mount();
    const host = view.root.querySelector<HTMLElement>(
      '[data-testid="app-shell-editor"]',
    )!;
    view.unnamed.add("film");
    view.shell.openProject("film", { root: "/same", engine: "main" });
    await vi.waitFor(() => expect(view.editors).toEqual(["film"]), {
      timeout: 3000,
    });
    await vi.waitFor(() => expect(view.page()).toBeNull(), { timeout: 3000 });
    expect(host.querySelector(".dinkster-project-name")).toBeNull();
    expect(view.text("app-shell-editor")).toContain("film");
    view.dispose();
  });

  it("uses loaded build identity on reopen and returns to Home's authoritative origin", async () => {
    history.replaceState(
      null,
      "",
      "/?dinksterProject=film&dinksterWindow=primary&dinksterWindowKind=primary&unrelated=private",
    );
    let build = FRONTEND_BUILD;
    const reads = new Map<string, () => Promise<Response>>([
      [
        "/supervisor/installations",
        async () =>
          Response.json({
            installations: [
              {
                root: "/same",
                frontend: {
                  wire: here,
                  selected: null,
                  available: true,
                  build,
                },
              },
            ],
          }),
      ],
      [`${location.origin}/`, async () => new Response("")],
      ["http://127.0.0.1:3638/", async () => new Response("")],
    ]);
    const view = mount(
      {
        role: "home",
        state: "ready",
        open: { root: "/same", engine: "main" },
        installationFrontend: location.origin,
        sharedFrontend: "http://127.0.0.1:3638",
        // The server can update underneath an already loaded document.
        frontendBuild: "updated-build",
      },
      reads,
    );
    await vi.waitFor(() => expect(view.editors).toEqual(["film"]));
    expect(view.navigated).toEqual([]);
    const editor = view.root.querySelector(
      '[data-testid="app-shell-editor"]',
    )!.firstChild;
    view.shell.returnToEditor();
    await vi.waitFor(() => expect(view.shell.opening()).toBeUndefined());
    expect(view.editors).toEqual(["film"]);
    expect(editor?.isConnected).toBe(true);

    build = "updated-build";
    const beforeRefusal = view.opened.length;
    const stopGuard = view.shell.registerNavigationGuard!(async () => {
      throw new Error("Draft admission refused");
    });
    view.shell.openProject("film", { root: "/same", engine: "main" });
    await vi.waitFor(() => expect(view.shell.opening()?.failed).toBeTruthy());
    expect(view.navigated).toEqual([]);
    expect(view.opened).toHaveLength(beforeRefusal);
    expect(view.disposed).toEqual([]);
    expect(editor?.isConnected).toBe(true);
    stopGuard();
    view.shell.openProject("film", { root: "/same", engine: "main" });
    await vi.waitFor(() =>
      expect(view.navigated).toEqual([
        `${location.origin}/?dinksterWindow=primary&dinksterWindowKind=primary&dinksterProject=film`,
      ]),
    );
    expect(view.editors).toEqual(["film"]);
    expect(view.disposed).toEqual([]);
    expect(view.shell.opening()?.reason).toBe(
      "This installation uses a different editor build.",
    );

    // Returning directly from another build must find Home's existing drafts.
    build = "shared-current-build";
    view.become({ sharedFrontendBuild: build });
    view.shell.openProject("other-film", { root: "/same", engine: "main" });
    await vi.waitFor(() =>
      expect(view.navigated.at(-1)).toBe(
        "http://127.0.0.1:3638/?dinksterWindow=primary&dinksterWindowKind=primary&dinksterProject=other-film",
      ),
    );
    expect(view.editors).toEqual(["film"]);
    expect(editor?.isConnected).toBe(true);

    history.replaceState(
      null,
      "",
      "/?dinksterProject=film&dinksterWindow=workflow-7&dinksterWindowKind=workflow&dinksterRecoverySlot=7&unrelated=private",
    );
    view.shell.showProjects({ place: "updates" });
    await vi.waitFor(() =>
      expect(view.navigated.at(-1)).toBe(
        "http://127.0.0.1:3638/?dinksterWindow=workflow-7&dinksterWindowKind=workflow&dinksterRecoverySlot=7&updates=",
      ),
    );
    expect(view.disposed).toEqual([]);
  });

  it.each(["192.0.2.10", "127.attacker.example"])(
    "keeps a remote browser at %s away from server-advertised loopback editors",
    async (host) => {
      vi.stubGlobal("location", new URL(`http://${host}:3638/`));
      const view = mount({
        role: "home",
        state: "ready",
        sharedFrontend: "http://127.0.0.1:3638",
      });
      view.shell.openProject("bookshop", { root: "/older", engine: "main" });
      await vi.waitFor(() => expect(view.opened).toHaveLength(1));
      view.become({
        state: "ready",
        installationFrontend: "http://127.0.0.1:3637",
      });
      await vi.waitFor(() =>
        expect(
          view.navigated.length > 0 ||
            view.shell.opening()?.failed !== undefined,
        ).toBe(true),
      );
      expect(view.shell.opening()?.failed).toBeDefined();
      expect(view.navigated).toEqual([]);
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(([input]) =>
            String(input).startsWith("http://127."),
          ),
      ).toBe(false);
      view.shell.showProjects();
      expect(view.shell.view().kind).toBe("projects");
      expect(view.navigated).toEqual([]);
    },
  );

  it("reopens a stopped engine without replacing the retained editor's draft", async () => {
    const view = mount();
    view.shell.openProject("film", { root: "/same", engine: "main" });
    await vi.waitFor(() => expect(view.page()).toBeNull());
    const editor = view.root.querySelector('[data-testid="app-shell-editor"] main')!;
    editor.textContent = "unsaved draft";
    view.become({ state: "stopped" });
    view.shell.showProjects();
    await vi.waitFor(() => expect(view.page()).not.toBeNull());
    await requestSupervisorSnapshot("");
    expect(view.opened).toHaveLength(1);
    view.shell.openProject("film");
    await vi.waitFor(() => expect(view.opened).toHaveLength(2));
    await vi.waitFor(() => expect(view.page()).toBeNull());
    expect(view.root.querySelector('[data-testid="app-shell-editor"] main')).toBe(editor);
    expect(editor.textContent).toBe("unsaved draft");
    expect(view.disposed).toEqual([]);
    expect(view.navigated).toEqual([]);
  });

  it.each(["stopped", "failed"] as const)("explicitly opens the selected %s installation before navigating to its editor", async (state) => {
    const target = { root: "/older", engine: "main" };
    const view = mount({ role: "home", state, open: target });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(view.opened).toEqual([]);
    view.shell.openProject("bookshop", target);
    await vi.waitFor(() => expect(view.opened).toEqual([target]));
    expect(view.navigated).toEqual([]);
    view.become({ state: "ready", installationFrontend: "http://127.0.0.1:3637" });
    await vi.waitFor(() => expect(view.navigated).toEqual([
      "http://127.0.0.1:3637/?dinksterProject=bookshop",
    ]));
  });

  it("opens an installation on another wire version at its own address once its engine is ready", async () => {
    const view = mount();
    view.shell.openProject("bookshop", {
      root: "/older",
      engine: "main",
      name: "Stable 0.0.16",
    });
    await vi.waitFor(() =>
      expect(view.text("line")).toBe("Opening in Stable 0.0.16's own editor"),
    );
    expect(
      view.root.querySelector('[data-testid="line"]')?.getAttribute("title"),
    ).toBe("This installation uses an older editor.");
    expect(view.editors).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(view.navigated).toEqual([]);

    view.become({
      state: "ready",
      installationFrontend: "http://127.0.0.1:3637",
    });
    await vi.waitFor(() =>
      expect(view.navigated).toEqual([
        "http://127.0.0.1:3637/?dinksterProject=bookshop",
      ]),
    );
    expect(
      view.root
        .querySelector('[data-testid="app-shell-cover"]')
        ?.classList.contains("app-shell-covered"),
    ).toBe(true);
    expect(view.editors).toEqual([]);
    expect(view.recorded).toEqual(["bookshop"]);
  });

  it("sends a development frontend to its own address and reports a failed start", async () => {
    const view = mount();
    view.shell.openProject("audio", { root: "/developed", engine: "main" });
    await vi.waitFor(() =>
      expect(view.text("line")).toBe("Opening in developed's own editor"),
    );
    expect(
      view.root.querySelector('[data-testid="line"]')?.getAttribute("title"),
    ).toBe("This installation uses a development editor.");
    view.become({ state: "failed", detail: "port 3639 is taken" });
    await vi.waitFor(() =>
      expect(view.text("failed")).toBe("developed did not start."),
    );
    expect(
      view.root.querySelector('[data-testid="line"]')?.getAttribute("title"),
    ).toBe("The action could not be completed.");
    expect(view.navigated).toEqual([]);
  });

  it("names the installation whose engine did not start, with a localized reason", async () => {
    const view = mount();
    view.shell.openProject("diner", {
      root: "/broken",
      engine: "main",
      name: "Nightly",
    });
    await vi.waitFor(() =>
      expect(view.text("failed")).toBe("Nightly did not start."),
    );
    expect(view.text("line")).toBe("Starting Nightly");
    expect(
      view.root.querySelector('[data-testid="line"]')?.getAttribute("title"),
    ).toBe("The action could not be completed.");
    expect(view.editors).toEqual([]);
    expect(view.page()).not.toBeNull();
    // A failed open never counts as opened.
    expect(view.recorded).toEqual([]);
  });

  it("confirms a missing editor and checks fresh installation facts after an external update", async () => {
    const reads = new Map<string, () => Promise<Response>>();
    const view = mount(undefined, reads);
    view.shell.openProject("old", { root: "/none", engine: "main" });
    await vi.waitFor(() =>
      expect(view.text("failed")).toContain("no editor this Dinkster can open"),
    );
    expect(view.shell.opening()?.requiresEditorUpdate).toBe(true);
    expect(view.shell.selectedProjectId()).toBe("old");
    expect(view.opened).toEqual([]);
    expect(view.navigated).toEqual([]);
    reads.set("/supervisor/installations", async () =>
      Response.json({
        installations: [
          {
            root: "/none",
            frontend: {
              wire: here,
              selected: null,
              available: true,
              build: FRONTEND_BUILD,
            },
          },
        ],
      }),
    );
    view.become({ state: "ready", open: { root: "/none", engine: "main" } });
    view.shell.openProject("old", { root: "/none", engine: "main" });
    await vi.waitFor(() => expect(view.editors).toEqual(["old"]));
    expect(view.shell.opening()?.requiresEditorUpdate).toBeUndefined();
  });

  it("opens portable work without starting or replacing an engine when the preference is unavailable", async () => {
    const reads = new Map<string, () => Promise<Response>>([
      [
        "/supervisor/projects/film/installation",
        async () =>
          Response.json({ root: null, preferredEnvironmentId: "missing" }),
      ],
    ]);
    const view = mount(
      {
        role: "home",
        state: "ready",
        open: { root: "/developed", engine: "main" },
      },
      reads,
    );
    view.shell.openProject("film");
    await vi.waitFor(() => expect(view.editors).toEqual(["film"]));
    expect(view.opened).toEqual([]);
    expect(view.navigated).toEqual([]);
    expect(view.shell.opening()).toBeUndefined();
  });

  it.each([403, 500])(
    "does not claim a missing editor from an absent or refused project binding (%s)",
    async (status) => {
      const reads = new Map<string, () => Promise<Response>>([
        [
          "/supervisor/projects/film/installation",
          async () => new Response("{}", { status }),
        ],
      ]);
      const view = mount(undefined, reads);
      view.shell.openProject("film");
      await vi.waitFor(() =>
        expect(view.text("failed")).toBe("The editor did not open."),
      );
      expect(view.shell.opening()?.requiresEditorUpdate).toBeUndefined();
      expect(view.shell.selectedProjectId()).toBe("film");
      expect(view.opened).toEqual([]);
    },
  );

  it("lands a reload of an editor whose installation needs its own frontend on the page, opening", async () => {
    history.replaceState(null, "", "/?dinksterProject=bookshop");
    const view = mount({
      role: "home",
      state: "ready",
      open: { root: "/older", engine: "main" },
      installationFrontend: "http://127.0.0.1:3637",
    });
    await vi.waitFor(() =>
      expect(view.navigated).toEqual([
        "http://127.0.0.1:3637/?dinksterProject=bookshop",
      ]),
    );
    expect(view.editors).toEqual([]);
    expect(view.opened).toEqual([]);
  });

  it("opens in the selected frontend after arriving at its own address", async () => {
    history.replaceState(null, "", "/?dinksterProject=bookshop");
    const reads = new Map<string, () => Promise<Response>>([
      [`${location.origin}/`, async () => new Response("")],
      [
        "/supervisor/installations",
        async () =>
          Response.json({
            installations: Object.entries(installations).map(
              ([root, frontend]) => ({
                root,
                frontend:
                  root === "/developed"
                    ? { ...frontend, build: FRONTEND_BUILD }
                    : frontend,
              }),
            ),
          }),
      ],
    ]);
    const view = mount(
      {
        role: "home",
        state: "ready",
        open: { root: "/developed", engine: "main" },
        installationFrontend: location.origin,
      },
      reads,
    );
    await vi.waitFor(() => expect(view.editors).toEqual(["bookshop"]));
    expect(view.navigated).toEqual([]);
    expect(view.opened).toEqual([]);
    view.shell.openProject("film", { root: "/developed", engine: "main" });
    await vi.waitFor(() => expect(view.editors).toEqual(["bookshop", "film"]));
    expect(view.navigated).toEqual([]);
    view.shell.openProject("audio", {
      root: "/other-developed",
      engine: "main",
    });
    await vi.waitFor(() =>
      expect(view.text("line")).toBe("Opening in other-developed's own editor"),
    );
    view.become({ state: "ready" });
    await vi.waitFor(() =>
      expect(view.navigated).toEqual([
        `${location.origin}/?dinksterProject=audio`,
      ]),
    );
    expect(view.editors).toEqual(["bookshop", "film"]);
  });

  it("waits behind library updates and moves without duplicate opens, follows moved installations, and retains library errors", async () => {
    installations["/moved"] = {
      wire: here,
      selected: null,
      available: true,
      build: FRONTEND_BUILD,
    };
    let projectRoot = "/same";
    let status: HomeStatus = {
      role: "home",
      state: "starting",
      detail: "Updating library...",
      libraryPause: "updating",
    };
    const engineStarts: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        const path = String(input);
        if (path === "/supervisor/installations") {
          return Response.json({
            installations: Object.entries(installations).map(
              ([root, frontend]) => ({ root, frontend }),
            ),
          });
        }
        if (path === "/supervisor/status") return Response.json(status);
        if (/^\/supervisor\/projects\/[^/]+\/installation$/.test(path))
          return Response.json({ root: projectRoot });
        if (path === "/supervisor/engine") {
          const target = JSON.parse(String(init?.body)) as {
            root: string;
            engine: string;
          };
          engineStarts.push(target);
          status = { ...status, open: target };
          return Response.json(status);
        }
        const project = /^\/api\/projects\/([^/]+)$/.exec(path);
        if (project !== null && init?.method === "PATCH") {
          return Response.json(
            {
              error:
                "Lost the library connection. Your last change may have saved; check it before trying again.",
              code: "disconnected",
              message:
                "Lost the library connection. Your last change may have saved; check it before trying again.",
            },
            { status: 503 },
          );
        }
        if (project !== null) {
          return Response.json({
            project: {
              id: decodeURIComponent(project[1]!),
              name: "Film",
              created: "2026-01-01T00:00:00Z",
              revision: 1,
              deleted: false,
            },
          });
        }
        if (/^\/api\/projects\/([^/]+)\/opened$/.test(path))
          return new Response("{}", { status: 404 });
        throw new Error(`unexpected fetch ${path}`);
      }),
    );
    let shell!: ShellNavigation;
    const editors: string[] = [];
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(
      () => (
        <Shell
          home={status}
          page={(props) => {
            shell = props.shell;
            return (
              <div data-testid="page">
                <span data-testid="pause">
                  {props.shell.recovery?.libraryPause() ?? ""}
                </span>
                <span data-testid="library-error">
                  {props.shell.recovery?.libraryError() ?? ""}
                </span>
                <span data-testid="failed">
                  {props.shell.opening()?.failed ?? ""}
                </span>
              </div>
            );
          }}
          mountEditor={async (projectId, host) => {
            editors.push(projectId);
            host.innerHTML = `<header class="dinkster-window-toolbar-host"><span class="dinkster-project-name">${projectId}</span></header><main>editor ${projectId}</main>`;
            return () => host.replaceChildren();
          }}
        />
      ),
      root,
    );
    try {
      shell.openProject(
        "film",
        { root: "/same", engine: "main", name: "Main" },
        "Film",
      );
      expect(root.querySelector('[data-testid="pause"]')?.textContent).toBe(
        "updating",
      );
      expect(editors).toEqual([]);
      expect(
        root.querySelector('[data-testid="app-shell-page"]'),
      ).not.toBeNull();

      // Update finishes -> pending open continues once automatically with no duplicate mount.
      status = {
        role: "home",
        state: "ready",
        open: { root: "/same", engine: "main" },
      };
      await vi.waitFor(() => expect(editors).toEqual(["film"]), {
        timeout: 3000,
      });
      expect(engineStarts).toEqual([
        { root: "/same", engine: "main", name: "Main" },
      ]);
      expect(shell.recovery?.libraryPause()).toBeUndefined();

      // Move pause followed by destination registration opens at the moved destination.
      shell.showProjects();
      status = { role: "home", state: "stopped", libraryPause: "moving" };
      projectRoot = "/moved";
      shell.openProject("cut", undefined, "Cut");
      await vi.waitFor(() =>
        expect(shell.recovery?.libraryPause()).toBe("moving"),
      );
      expect(editors).toEqual(["film"]);
      status = {
        role: "home",
        state: "ready",
        open: { root: "/moved", engine: "main" },
      };
      await vi.waitFor(() => expect(editors).toEqual(["film", "cut"]), {
        timeout: 3000,
      });

      // Bounded update-busy failure keeps page open and reports exact error.
      shell.showProjects();
      status = { role: "home", state: "starting", libraryPause: "updating" };
      shell.openProject(
        "blocked",
        { root: "/same", engine: "main", name: "Main" },
        "Blocked",
      );
      await vi.waitFor(() =>
        expect(shell.recovery?.libraryPause()).toBe("updating"),
      );
      status = {
        role: "home",
        state: "failed",
        detail:
          "Library update did not start: it is still in use. Nothing was changed.",
      };
      await vi.waitFor(() =>
        expect(shell.recovery?.libraryError()).toBe(
          "Library update did not start: it is still in use. Nothing was changed.",
        ),
      );
      expect(root.querySelector('[data-testid="failed"]')?.textContent).toBe(
        "Main did not start.",
      );
      expect(editors).toEqual(["film", "cut"]);
      shell.recovery?.dismissLibraryError();
      expect(shell.recovery?.libraryError()).toBeUndefined();

      // Mid-write connection loss surfaces exact error and persists across background GET reads.
      const { DinksterConnection } = await import("@dinkster/client");
      const { asConnectionId } = await import("@dinkster/core");
      const conn = new DinksterConnection({
        id: asConnectionId("write-test"),
        baseUrl: "",
        clientId: "write-test",
      });
      await expect(conn.renameProject("film", "Renamed", 1)).rejects.toThrow();
      expect(shell.recovery?.libraryError()).toBe(
        "Lost the library connection. Your last change may have saved; check it before trying again.",
      );
      await conn.getProject("film");
      expect(shell.recovery?.libraryError()).toBe(
        "Lost the library connection. Your last change may have saved; check it before trying again.",
      );
      shell.recovery?.dismissLibraryError();
      expect(shell.recovery?.libraryError()).toBeUndefined();
    } finally {
      dispose();
      delete installations["/moved"];
    }
  });

  it("keeps an open editor when a release update moves the folder under the same installationId", async () => {
    installations["/release-a"] = {
      wire: here,
      selected: null,
      available: true,
      build: FRONTEND_BUILD,
    };
    installations["/release-b"] = {
      wire: here,
      selected: null,
      available: true,
      build: FRONTEND_BUILD,
    };
    let projectRoot = "/release-a";
    let requests = 0;
    const reads = new Map([
      [
        "/supervisor/projects/film/installation",
        async () => {
          requests += 1;
          return Response.json({
            root: projectRoot,
            installationId: "/current/environment",
          });
        },
      ],
    ]);
    try {
      history.replaceState(null, "", `/?${PROJECT_URL_PARAM}=film`);
      const view = mount(
        {
          role: "home",
          state: "ready",
          open: {
            root: "/release-a",
            engine: "main",
            installationId: "/current/environment",
          },
        },
        reads,
      );
      await vi.waitFor(() => expect(view.editors).toEqual(["film"]));
      expect(view.opened).toEqual([]);

      projectRoot = "/release-b";
      const beforeFocusReads = requests;
      view.become({
        state: "starting",
        updating: true,
        open: {
          root: "/release-b",
          engine: "main",
          installationId: "/current/environment",
        },
      });
      window.dispatchEvent(new Event("focus"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      view.become({
        state: "ready",
        open: {
          root: "/release-b",
          engine: "main",
          installationId: "/current/environment",
        },
      });
      window.dispatchEvent(new Event("focus"));
      await vi.waitFor(() =>
        expect(requests).toBeGreaterThan(beforeFocusReads),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(view.disposed).toEqual([]);
      expect(view.editors).toEqual(["film"]);
      expect(view.opened).toEqual([]);
    } finally {
      delete installations["/release-a"];
      delete installations["/release-b"];
    }
  });

  it("keeps the editor open while a replacement installation version is not known yet", async () => {
    vi.useFakeTimers();
    let projectRoot = "/release-a";
    let installationReads = 0;
    const reads = new Map([
      [
        "/supervisor/projects/film/installation",
        async () => Response.json({ root: projectRoot }),
      ],
      [
        "/supervisor/installations",
        async () => {
          if (projectRoot === "/release-b") installationReads += 1;
          return Response.json({
            installations: [
              {
                root: "/release-a",
                frontend: {
                  wire: here,
                  selected: null,
                  available: false,
                  build: FRONTEND_BUILD,
                },
              },
              {
                root: "/release-b",
                frontend: {
                  wire: installationReads >= 3 ? here : null,
                  selected: null,
                  available: false,
                  build: FRONTEND_BUILD,
                },
              },
            ],
          });
        },
      ],
    ]);
    history.replaceState(null, "", `/?${PROJECT_URL_PARAM}=film`);
    const view = mount(
      {
        role: "home",
        state: "ready",
        open: { root: "/release-a", engine: "main" },
      },
      reads,
      403,
    );
    try {
      await vi.advanceTimersByTimeAsync(50);
      expect(view.editors).toEqual(["film"]);
      expect(view.page()).toBeNull();

      projectRoot = "/release-b";
      view.become({
        state: "ready",
        open: { root: "/release-b", engine: "main" },
      });
      window.dispatchEvent(new Event("focus"));

      await vi.advanceTimersByTimeAsync(50);
      expect(installationReads).toBe(0);
      expect(view.page()).toBeNull();
      expect(view.shell.view()).toEqual({ kind: "editor", projectId: "film" });

      await vi.advanceTimersByTimeAsync(2000);
      expect(installationReads).toBe(0);
      expect(view.page()).toBeNull();
      expect(view.shell.view()).toEqual({ kind: "editor", projectId: "film" });

      await vi.advanceTimersByTimeAsync(2000);
      expect(installationReads).toBe(0);
      expect(view.page()).toBeNull();
      expect(view.shell.view()).toEqual({ kind: "editor", projectId: "film" });
      expect(view.shell.opening()).toBeUndefined();
      expect(view.editors).toEqual(["film"]);
    } finally {
      view.dispose();
      vi.useRealTimers();
    }
  });
});
