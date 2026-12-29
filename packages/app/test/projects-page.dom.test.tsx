// @vitest-environment happy-dom

import { render } from "solid-js/web";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  asConnectionId,
  createSignal as createCoreSignal,
  loadDocument,
  setLocale,
  type CollectionEntry,
  type WorkflowDocument,
} from "@dinkster/core";
import {
  DinksterConnection,
  RequestFailure,
  subscribeRequestFailures,
  type LibraryProject,
  type ProjectCreation,
} from "@dinkster/client";
import "../src/locale.js";
import { BACKENDS_KEY } from "../src/app-state-persistence.js";
import { scopedStorageKey } from "../src/projects.js";
import { ConnectedProjects } from "../src/projects-page/ConnectedProjects.js";
import { InstallationUpdates, InstallationsView } from "../src/projects-page/InstallationsPage.js";
import { InstallationSandbox } from "../src/projects-page/InstallationSandbox.js";
import { readImportProjects } from "../src/ProjectImportDialog.js";
import {
  processSource,
  ProjectsPage,
  ProjectsView,
  type EngineState,
  type PageInstallation,
  type ProjectsPageShell,
  type ProjectsSource,
} from "../src/projects-page/ProjectsPage.js";

function installationFactsReply(input: unknown): Response | undefined {
  const url = new URL(String(input), "http://localhost");
  if (url.pathname === "/supervisor/setup/active")
    return Response.json({ activeJob: null });
  if (url.pathname.endsWith("/history"))
    return Response.json({
      root: url.searchParams.get("root"),
      current: null,
      history: [],
    });
  if (url.pathname.endsWith("/usage"))
    return Response.json({
      root: url.searchParams.get("root"),
      projects: null,
    });
  if (url.pathname.endsWith("/space"))
    return Response.json({
      root: url.searchParams.get("root"),
      space: { allocatedBytes: 0, store: null },
    });
  return url.pathname.endsWith("/facts")
    ? Response.json({
        root: url.searchParams.get("root"),
        host: { kind: "local" },
        current: 1,
        build: { version: "0.0.19", variant: "linux-cpu", label: "CPU only" },
        engines: [],
      })
    : undefined;
}

const testRevision = createCoreSignal(0);
const bumpRevision = () => testRevision.update((value) => value + 1);

beforeEach(() => {
  testRevision.set(0);
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (url: string) =>
        installationFactsReply(url) ??
        (url.includes("/sandbox/readiness")
          ? Response.json({ sandboxPacks: false, available: true, detail: "" })
          : new Response(
              JSON.stringify(
                url.includes("/supervisor/folders/places")
                  ? {
                      places: [
                        {
                          kind: "home",
                          name: "Home",
                          path: "/custom",
                          freeBytes: null,
                        },
                      ],
                    }
                  : url.includes("/supervisor/folders?")
                    ? {
                        path: new URL(url, location.href).searchParams.get(
                          "path",
                        ),
                        parent: "/custom",
                        folders: [],
                      }
                    : {
                        plan: {
                          id: "p1",
                          root: "/install/nightly",
                          channel: "nightly",
                          variant: "linux-nvidia",
                          buildLabel: "NVIDIA graphics card build",
                          buildReason: "Supported card",
                          engineRelease: "r1",
                          baseId: "b1",
                          detectedCards: [],
                          choices: [],
                          gpus: [],
                          downloadBytes: null,
                          runtimeDownloadBytes: 0,
                          freeBytes: 9000,
                          refusal: null,
                        },
                        activeJob: null,
                      },
              ),
            )),
    ),
  );
});
afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  setLocale("en");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const NOW = Date.parse("2026-11-25T12:00:00Z");
const hoursAgo = (hours: number) =>
  new Date(NOW - hours * 3600_000).toISOString();

const project = (
  id: string,
  name: string,
  created: string,
  lastOpenedAt: string | null = null,
): LibraryProject => ({
  id,
  name,
  created,
  lastOpenedAt,
  revision: 1,
  deleted: false,
  environment: { id: "env", lastSnapshot: null, lastRunAt: null },
});

const stable: PageInstallation = {
  root: "/home/u/Dinkster/Stable",
  engine: "main",
  name: "Stable",
};
const nightly: PageInstallation = {
  root: "/home/u/Dinkster/Nightly",
  engine: "main",
  name: "Nightly",
};

it.each(["projects", "installations"] as const)(
  "shows saved installation names and unnamed folders on mounted %s",
  async (page) => {
    const retainedRoot = `${stable.root}/retained`;
    const installationId = "/home/u/Dinkster/current";
    const otherRoot = "/home/u/Dinkster/unrelated";
    const requestedRoots: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        const url = new URL(String(input), "http://localhost");
        const path = url.pathname;
        if (url.searchParams.has("root"))
          requestedRoots.push(url.searchParams.get("root")!);
        if (path === "/supervisor/status")
          return Response.json({
            state: "ready",
            open: {
              root: retainedRoot,
              engine: "main",
              name: "Feature branch",
              installationId,
            },
          });
        if (path === "/supervisor/installations")
          return Response.json({
            installations: [
              { root: stable.root, name: "Feature branch", installationId },
              { root: nightly.root },
              {
                root: otherRoot,
                name: "Feature branch",
                installationId: "/home/u/Dinkster/other-current",
              },
            ],
          });
        return (
          installationFactsReply(input) ??
          Response.json({ sandboxPacks: false, available: true, detail: "" })
        );
      }),
    );
    const data = {
      ...source([project("p-valley", "Valley", hoursAgo(1))]),
      installations: processSource().installations,
    };
    const navigation = shell();
    const dispose = render(
      () =>
        page === "projects" ? (
          <ProjectsView shell={navigation} source={data} />
        ) : (
          <InstallationsView source={data} />
        ),
      document.body,
    );
    try {
      await vi.waitFor(() =>
        expect(document.body.textContent).toContain("Feature branch"),
      );
      if (page === "projects") {
        button("Remember here")!.click();
        await vi.waitFor(() =>
          expect(document.body.textContent).toContain("Nightly"),
        );
      } else {
        expect(
          document.querySelector(".dinkster-projects-list")?.textContent,
        ).toContain("Nightly");
        expect(
          document.querySelectorAll("[data-project-selection]"),
        ).toHaveLength(3);
        expect(
          document.querySelector("[data-project-selection]")?.textContent,
        ).toContain("Running");
        expect(requestedRoots).toContain(stable.root);
        expect(requestedRoots).not.toContain(retainedRoot);
      }
      expect(button("Stable")).toBeUndefined();
      const installations = await data.installations();
      expect(installations.all.map((row) => row.root)).toEqual([
        stable.root,
        nightly.root,
        otherRoot,
      ]);
      expect(installations.open).toEqual({
        root: stable.root,
        engine: "main",
        name: "Feature branch",
      });
    } finally {
      dispose();
    }
  },
);

function source(projects: readonly LibraryProject[]): ProjectsSource {
  const bindings = new Map<string, string>();
  return {
    readRevision: testRevision,
    listProjects: async () => projects,
    unsavedWorkflows: async () => new Map(),
    registerProject: async (id, name) =>
      project(id, name, new Date(NOW).toISOString()),
    renameProject: async (entry, name) => ({
      ...entry,
      name,
      revision: entry.revision + 1,
    }),
    projectRemoval: async (project) => ({
      project,
      workflows: 0,
      history: 0,
      runs: 0,
      folders: [],
      folderRevision: 1,
      projectFoldersRevision: 1,
    }),
    deleteProject: async () => ({ deleted: true }),
    projectInstallation: async (id) => ({
      root: bindings.get(id) ?? stable.root,
      preferredEnvironmentId: "stable",
    }),
    selectInstallation: async (entry, root) => {
      bindings.set(entry.id, root);
      return { ...entry, revision: entry.revision + 1 };
    },
    listWorkflows: async () => [],
    needs: async () => ({ packs: [], extra: [], unknown: [] }),
    listOutputs: async (id) =>
      id === "p-valley"
        ? [
            {
              asset: {
                digest: "blake3:1",
                name: "valley.png",
                size: 1,
                mediaType: "image/png",
                virtualPath: "valley.png",
              },
              aliases: [],
              observations: [],
            },
          ]
        : [],
    outputAvailability: async (digests) =>
      digests.map((digest) => ({ digest, status: "available" })),
    usage: async () => undefined,
    installations: async () => ({
      all: [stable, nightly],
      open: stable,
      openFolder: true,
      projectsFolder: "/configured/projects",
    }),
    openFolder: async () => {},
    workflowDocument: async () => undefined,
    definitions: async () => undefined,
  };
}

function shell(opening?: ReturnType<ProjectsPageShell["opening"]>) {
  const [current] = createSignal(opening);
  return {
    view: () => ({ kind: "projects", newProject: false }) as const,
    opening: current,
    selectedProjectId: () => opening?.projectId,
    editorProjectName: () => undefined,
    openProject: vi.fn(),
    showProjects: vi.fn(),
    returnToEditor: vi.fn(),
    cancelOpening: vi.fn(),
  } satisfies ProjectsPageShell;
}

const projects = [
  project("p-bookshop", "Bookshop diorama", hoursAgo(72)),
  project("p-film", "Film grain tests", hoursAgo(24 * 30), hoursAgo(2)),
  project("p-valley", "Valley matte paintings", hoursAgo(26), hoursAgo(26)),
];

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const rows = () =>
  [...document.querySelectorAll("[data-project-selection]")].map(
    (row) => row.textContent,
  );
const loading = (label: string) =>
  [...document.querySelectorAll('[role="status"]')].find(
    (node) => node.textContent === label,
  );

it("shows known projects before installation and unsaved-workflow reads finish", async () => {
  let finishInstallations!: (
    value: Awaited<ReturnType<ProjectsSource["installations"]>>,
  ) => void;
  let finishUnsaved!: (value: ReadonlyMap<string, number>) => void;
  const data = source(projects);
  data.installations = () =>
    new Promise((resolve) => {
      finishInstallations = resolve;
    });
  data.unsavedWorkflows = () =>
    new Promise((resolve) => {
      finishUnsaved = resolve;
    });
  const dispose = render(
    () => <ProjectsView source={data} shell={shell()} />,
    document.body,
  );
  try {
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    expect(rows().join(" ")).toContain("Valley matte paintings");
    expect(rows().join(" ")).toContain("Reading unsaved workflows");
    const row = [...document.querySelectorAll("[data-project-selection]")].find(
      (node) => node.textContent?.includes("Valley matte paintings"),
    )!;
    finishInstallations({ all: [stable], open: stable, engine: "ready" });
    await settle();
    expect(rows()).toHaveLength(3);
    expect(rows().join(" ")).toContain("Reading unsaved workflows");
    finishUnsaved(new Map([["p-valley", 2]]));
    await vi.waitFor(() =>
      expect(rows().join(" ")).toContain("2 unsaved workflows"),
    );
    expect(row.isConnected).toBe(true);
  } finally {
    dispose();
  }
});

it("shows recorded history newest first and keeps current generations, imports and failures distinct across roots", async () => {
  let finishStable: (response: Response) => void = () => {};
  let stableRead = new Promise<Response>((resolve) => {
    finishStable = resolve;
  });
  let unavailable = false;
  let empty = false;
  const entry = (
    id: number,
    generation: number,
    reason: string,
    version: string,
    kind: "activation" | "import" = "activation",
    buildKind?: "development",
  ) => ({
    id,
    generation,
    reason,
    kind,
    buildKind,
    timestamp: `2026-11-${10 + id}T12:34:00Z`,
    snapshot: { engine: { version }, metadata: {
      "installed-wheels.json": JSON.stringify({ wheels: [{ filename: "torch-2.9.0-linux.whl" }] }),
      "dinkster.lock": JSON.stringify({ packs: [{ pack: "dinkster-image", version: `1.${id}` }] }),
    } },
  });
  const nightlyHistory = {
    current: 4,
    history: [
      entry(1, 4, "legacy-import", "0.1.0", "import"),
      entry(2, 9, "update", "0.2.0"),
      entry(3, 4, "restore", "0.3.0"),
      entry(4, 12, "new-operation", "0.7.0"),
      entry(5, 13, "update", "0.8.0", "activation", "development"),
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("/history")) {
        if (url.searchParams.get("root") === stable.root) return stableRead;
        return unavailable
          ? Response.json(
              {
                error: "history-unavailable",
                message: "Recorded history cannot be read",
              },
              { status: 503 },
            )
          : Response.json(
              empty ? { current: null, history: [] } : nightlyHistory,
            );
      }
      return (
        installationFactsReply(input) ??
        Response.json({ sandboxPacks: false, available: true, detail: "" })
      );
    }),
  );
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          readRevision: testRevision,
          installations: async () => ({
            all: [stable, nightly],
            engine: "stopped",
          }),
        }}
      />
    ),
    document.body,
  );
  await settle();
  document
    .querySelectorAll<HTMLElement>("[data-project-selection]")[1]!
    .click();
  await settle();
  const history = () => document.querySelector('[aria-label="History"]')!;
  const items = () => [...history().querySelectorAll("li")];
  expect(items().map((row) => row.textContent)).toEqual([
    expect.stringContaining("Built from development sources"),
    expect.stringContaining("Recorded version 0.7.0"),
    expect.stringContaining("Restored to 0.3.0"),
    expect.stringContaining("Updated to 0.2.0"),
    expect.stringContaining("Imported record of 0.1.0"),
  ]);
  expect(
    items()
      .filter((row) => row.textContent?.includes("Current"))
      .map((row) => row.textContent),
  ).toEqual([expect.stringContaining("Restored to 0.3.0")]);
  expect(items()[0]!.querySelector("time")?.dateTime).toBe(
    "2026-11-15T12:34:00Z",
  );
  finishStable(
    Response.json({ current: 1, history: [entry(1, 1, "setup", "9.9.9")] }),
  );
  await settle();
  expect(history().textContent).not.toContain("9.9.9");
  stableRead = Promise.resolve(
    Response.json({ current: 1, history: [entry(1, 1, "setup", "9.9.9")] }),
  );
  document
    .querySelectorAll<HTMLElement>("[data-project-selection]")[0]!
    .click();
  await settle();
  expect(history().textContent).toContain("Set up with 9.9.9");
  unavailable = true;
  document
    .querySelectorAll<HTMLElement>("[data-project-selection]")[1]!
    .click();
  await settle();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not load installation history",
  );
  expect(document.body.textContent).not.toContain(
    "Recorded history cannot be read",
  );
  expect(document.body.textContent).not.toContain(
    "No recorded installation history",
  );
  unavailable = false;
  empty = true;
  [...document.querySelectorAll("button")]
    .find((button) => button.textContent === "Retry")!
    .click();
  await settle();
  expect(document.body.textContent).not.toContain(
    "No recorded installation history",
  );
  expect(document.body.textContent).not.toContain("History");
  expect(document.body.textContent).not.toContain(
    "Recorded history cannot be read",
  );
  unavailable = true;
  bumpRevision();
  await settle();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not load installation history",
  );
  expect(document.body.textContent).not.toContain(
    "Recorded history cannot be read",
  );
  expect(document.body.textContent).not.toContain(
    "No recorded installation history",
  );
  unavailable = false;
  empty = false;
  bumpRevision();
  await settle();
  const unchangedHistory = items().find((row) =>
    row.textContent?.includes("Restored to 0.3.0"),
  );
  expect(unchangedHistory).toBeDefined();
  expect(unchangedHistory!.textContent).toContain("0.2.0 \u2192 0.3.0 +1 more");
  unchangedHistory!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
  expect(unchangedHistory!.querySelector("table")?.textContent).toContain("Image pack1.2 \u2192 1.3");
  expect(unchangedHistory!.querySelector("table")?.textContent).toContain("PyTorch2.9.0");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  nightlyHistory.history[1]!.reason = "rollback";
  bumpRevision();
  await settle();
  expect(history().textContent).toContain("Restored to 0.3.0");
  expect(history().textContent).toContain("Restored previous version 0.2.0");
  expect(history().textContent).not.toContain("Rolled back");
  expect(
    items().find((row) => row.textContent?.includes("Restored to 0.3.0")),
  ).toBe(unchangedHistory);
  dispose();
});

it("opens only the selected installation folder when supported and keeps failures dismissible until success", async () => {
  let supported = false;
  const opened: string[] = [];
  const logged: RequestFailure[] = [];
  const unsubscribe = subscribeRequestFailures((failure) =>
    logged.push(failure),
  );
  let finish: (response: Response) => void = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, init) => {
      if (String(input) === "/supervisor/installations/folder") {
        if (init?.method !== "POST")
          throw new Error("Folder opening requires POST");
        const body = JSON.parse(String(init.body));
        expect(Object.keys(body)).toEqual(["root"]);
        opened.push(body.root);
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      return (
        installationFactsReply(input) ??
        Response.json({ sandboxPacks: false, available: true, detail: "" })
      );
    }),
  );
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          readRevision: testRevision,
          installations: async () => ({
            all: [stable, nightly],
            openFolder: supported,
          }),
        }}
      />
    ),
    document.body,
  );
  const action = () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Show in folder",
    );
  await settle();
  expect(action()).toBeUndefined();
  supported = true;
  bumpRevision();
  await settle();
  action()!.click();
  expect(action()).toBeUndefined();
  expect(opened).toEqual([stable.root]);
  finish(
    Response.json(
      {
        error: "folder-unavailable",
        message: "File manager cannot open this folder",
      },
      { status: 503 },
    ),
  );
  await settle();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not open the folder.",
  );
  expect(document.querySelector('[role="alert"]')?.textContent).not.toContain(
    "File manager cannot open this folder",
  );
  expect(
    logged.some(
      (failure) =>
        failure.method === "POST" &&
        failure.path === "/supervisor/installations/folder" &&
        failure.status === 503 &&
        failure.serverMessage === "File manager cannot open this folder",
    ),
  ).toBe(true);
  const replayed: RequestFailure[] = [];
  subscribeRequestFailures((failure) => replayed.push(failure), true)();
  expect(
    replayed.some(
      (failure) =>
        failure.serverMessage === "File manager cannot open this folder",
    ),
  ).toBe(true);
  expect(action()!.disabled).toBe(false);
  action()!.click();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not open the folder.",
  );
  finish(Response.json({ folder: stable.root }));
  await settle();
  expect(document.querySelector('[role="alert"]')).toBeNull();
  document
    .querySelectorAll<HTMLElement>("[data-project-selection]")[1]!
    .click();
  await settle();
  action()!.click();
  expect(opened).toEqual([stable.root, stable.root, nightly.root]);
  finish(
    Response.json(
      { error: "folder-unavailable", message: "Selected folder disappeared" },
      { status: 404 },
    ),
  );
  await settle();
  document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
  expect(document.querySelector('[role="alert"]')).toBeNull();
  supported = false;
  bumpRevision();
  await settle();
  expect(action()).toBeUndefined();
  unsubscribe();
  dispose();
});

it("keeps recorded facts with their selected installation through late replies, failures and retry", async () => {
  const copying = {
    id: "copy-models",
    operation: "copy-models",
    state: "running",
    progress: { stage: "copying-models", completed: 2048, total: 8192 },
  };
  vi.stubGlobal("dinksterDesktop", {
    locale: async () => "en",
    info: async () => ({}),
    copyWslModels: async () => copying,
    wslJob: async () => copying,
    cancelWslJob: async () => ({ ...copying, state: "cancelling" }),
  });
  let finishStable: (response: Response) => void = () => {};
  let stableRead = new Promise<Response>((resolve) => {
    finishStable = resolve;
  });
  let finishStableSpace: (response: Response) => void = () => {};
  let stableSpace = new Promise<Response>((resolve) => {
    finishStableSpace = resolve;
  });
  let finishStableUsage: (response: Response) => void = () => {};
  let stableUsage = new Promise<Response>((resolve) => {
    finishStableUsage = resolve;
  });
  let count: number | null = 23;
  let usageUnavailable = false;
  let usageDenied = false;
  let size: number | null = 3 * 1024 ** 3;
  let sizeUnavailable = false;
  let nightlyUnavailable = false;
  let noBuild = false;
  let heldReads: Promise<void> | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("/usage") || url.pathname.endsWith("/space"))
        await heldReads;
      if (url.pathname === "/supervisor/installations/usage") {
        expect([...url.searchParams.keys()]).toEqual(["root"]);
        if (url.searchParams.get("root") === stable.root)
          return stableUsage.then((response) => response.clone());
        return usageUnavailable
          ? Response.json(
              {
                error: "usage-unavailable",
                message: "Project library cannot be read",
              },
              { status: usageDenied ? 403 : 503 },
            )
          : Response.json({ root: nightly.root, projects: count });
      }
      if (url.pathname.endsWith("/space")) {
        if (url.searchParams.get("root") === stable.root)
          return stableSpace.then((response) => response.clone());
        return sizeUnavailable
          ? Response.json(
              {
                error: "space-unavailable",
                message: "Allocation cannot be measured",
              },
              { status: usageDenied ? 403 : 503 },
            )
          : Response.json({
              root: nightly.root,
              space: {
                allocatedBytes: size,
                observedAllocatedBytes: 17,
                complete: size !== null,
                store: "/shared/software",
              },
            });
      }
      if (url.pathname.endsWith("/facts")) {
        if (url.searchParams.get("root") === stable.root)
          return stableRead.then((response) => response.clone());
        return nightlyUnavailable
          ? Response.json(
              {
                error: "facts-unavailable",
                message: "Selected snapshot cannot be read",
              },
              { status: 503 },
            )
          : Response.json({
              root: nightly.root,
              host: { kind: "wsl", distribution: "Dinkster-Desktop" },
              current: noBuild ? null : 7,
              build: noBuild
                ? null
                : {
                    version: "0.3.7",
                    variant: "linux-cuda128",
                    label: "NVIDIA graphics",
                  },
              engines: [],
            });
      }
      return (
        installationFactsReply(input) ??
        Response.json({ sandboxPacks: false, available: true, detail: "" })
      );
    }),
  );
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          readRevision: testRevision,
          installations: async () => ({
            all: [stable, nightly],
            open: stable,
            engine: "ready",
          }),
        }}
      />
    ),
    document.body,
  );
  await settle();
  const summary = () => document.querySelector(".dinkster-project-header")!;
  expect(summary().textContent).toContain("Loading");
  expect(summary().textContent).not.toContain("Reading project usage");
  expect(summary().textContent).not.toContain("used by");
  expect(
    document.querySelector('[aria-label="About this installation"]')
      ?.textContent,
  ).toContain(stable.root);
  expect(
    document.querySelector('[aria-label="About this installation"]')
      ?.textContent,
  ).not.toContain("No selected build");
  document
    .querySelectorAll<HTMLElement>("[data-project-selection]")[1]!
    .click();
  await settle();
  expect(summary().textContent).toContain("Stoppedused by 23 projects");
  const facts = () =>
    document.querySelector('[aria-label="About this installation"]')!;
  expect(facts().textContent).toContain(nightly.root);
  expect(facts().textContent).toContain("NVIDIA graphics");
  facts()
    .querySelector<HTMLButtonElement>('button[aria-label="Context help"]')!
    .click();
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
    "Installed software, including any shared software store. Models, outputs and workflows are not counted.",
  );
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(facts().textContent).toContain("WSL2");
  expect(facts().textContent).toContain("WSL2 - private Linux disk");
  const copyButton = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find((button) => button.textContent === "Copy Windows model folder")!;
  expect(copyButton).toBeDefined();
  copyButton.click();
  await settle();
  expect(facts().textContent).toContain("Copying models");
  expect(facts().textContent).toContain("3 GB");
  expect(facts().textContent).toContain("0.3.7");
  const retainedFacts = facts();
  let release!: () => void;
  heldReads = new Promise<void>((resolve) => {
    release = resolve;
  });
  bumpRevision();
  await settle();
  expect(summary().textContent).toContain("used by 23 projects");
  expect(facts().textContent).toContain("3 GB");
  expect(facts()).toBe(retainedFacts);
  release();
  heldReads = undefined;
  await settle();
  finishStable(
    Response.json({
      root: stable.root,
      host: { kind: "local" },
      current: 2,
      build: { version: "0.1.2", variant: "linux-cpu", label: "CPU only" },
      engines: [],
    }),
  );
  finishStableSpace(
    Response.json({
      root: stable.root,
      space: { allocatedBytes: 9 * 1024 ** 3, store: null },
    }),
  );
  finishStableUsage(Response.json({ root: stable.root, projects: 97 }));
  await settle();
  expect(summary().textContent).toContain("used by 23 projects");
  expect(summary().textContent).not.toContain("97 projects");
  expect(facts().textContent).not.toContain("0.1.2");
  expect(facts().textContent).not.toContain("9 GB");
  expect(facts().textContent).toContain("Copying models");
  stableRead = Promise.resolve(
    Response.json({
      root: stable.root,
      host: { kind: "local" },
      current: 2,
      build: { version: "0.1.2", variant: "linux-cpu", label: "CPU only" },
      engines: [],
    }),
  );
  stableSpace = Promise.resolve(
    Response.json({
      root: stable.root,
      space: { allocatedBytes: 0, store: null },
    }),
  );
  stableUsage = Promise.resolve(
    Response.json({ root: stable.root, projects: 0 }),
  );
  document
    .querySelectorAll<HTMLElement>("[data-project-selection]")[0]!
    .click();
  await settle();
  expect(facts().textContent).toContain("0.1.2");
  expect(facts().textContent).toContain("This computer");
  expect(facts().textContent).not.toContain("Copy Windows model folder");
  expect(facts().textContent).toContain("CPU only");
  expect(facts().textContent).toContain("0 B");
  expect(summary().textContent).toContain("Runningused by 0 projects");
  heldReads = new Promise<void>((resolve) => {
    release = resolve;
  });
  bumpRevision();
  await settle();
  expect(summary().textContent).toContain("used by 0 projects");
  expect(facts().textContent).toContain("0 B");
  release();
  heldReads = undefined;
  await settle();
  nightlyUnavailable = true;
  document
    .querySelectorAll<HTMLElement>("[data-project-selection]")[1]!
    .click();
  await settle();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not load installation facts",
  );
  expect(facts().querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(document.body.textContent).not.toContain(
    "Selected snapshot cannot be read",
  );
  expect(facts().textContent).toContain("0.3.7");
  expect(facts().textContent).not.toContain("0.1.2");
  nightlyUnavailable = false;
  noBuild = true;
  facts().querySelector<HTMLButtonElement>('[aria-label="Retry"]')!.click();
  await settle();
  expect(facts().textContent).toContain("No selected build");
  expect(facts().textContent).not.toContain("0.3.7");
  noBuild = false;
  bumpRevision();
  await settle();
  expect(facts().textContent).toContain("0.3.7");
  size = null;
  bumpRevision();
  await settle();
  expect(facts().textContent).toContain("Not known");
  expect(facts().textContent).not.toContain("17 B");
  expect(facts().textContent).not.toContain("0 B");
  sizeUnavailable = true;
  bumpRevision();
  await settle();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not measure",
  );
  expect(facts().querySelector('[role="alert"]')?.textContent).toContain(
    "Could not measure",
  );
  expect(document.body.textContent).not.toContain(
    "Allocation cannot be measured",
  );
  const sizeFailures: RequestFailure[] = [];
  subscribeRequestFailures((failure) => sizeFailures.push(failure), true)();
  expect(
    sizeFailures.some(
      (failure) =>
        failure.path === "/supervisor/installations/space" &&
        failure.serverMessage === "Allocation cannot be measured",
    ),
  ).toBe(true);
  expect(facts().textContent).toContain("0.3.7");
  expect(facts().textContent).toContain("Not known");
  sizeUnavailable = false;
  size = 2 * 1024 ** 3;
  document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
  await settle();
  expect(facts().textContent).toContain("2 GB");
  expect(document.body.textContent).not.toContain(
    "Allocation cannot be measured",
  );
  count = null;
  bumpRevision();
  await settle();
  expect(summary().querySelector("p")?.textContent).toBe("Stopped");
  expect(summary().textContent).not.toContain("used by 0 projects");
  usageUnavailable = true;
  bumpRevision();
  await settle();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not read usage",
  );
  expect(document.querySelector('[role="alert"]')?.textContent).not.toContain(
    "Project library cannot be read",
  );
  const replayed: RequestFailure[] = [];
  subscribeRequestFailures((failure) => replayed.push(failure), true)();
  expect(
    replayed.some(
      (failure) =>
        failure.path === "/supervisor/installations/usage" &&
        failure.serverMessage === "Project library cannot be read",
    ),
  ).toBe(true);
  expect(summary().querySelector("p")?.textContent).toBe(
    "StoppedCould not read usage.Retry",
  );
  expect(facts().textContent).toContain("0.3.7");
  expect(facts().textContent).toContain("2 GB");
  usageUnavailable = false;
  count = 1;
  document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
  await settle();
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(summary().textContent).toContain("used by 1 project");
  expect(summary().textContent).not.toContain("1 projects");
  expect(summary().querySelector('[aria-label="Retry"]')).toBeNull();
  usageUnavailable = true;
  usageDenied = true;
  bumpRevision();
  await settle();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "No access to usage",
  );
  expect(summary().querySelector('[role="alert"]')?.textContent).toContain(
    "No access to usage",
  );
  expect(document.querySelector('[role="alert"] button')).toBeNull();
  expect(summary().textContent).toContain("used by 1 project");
  expect(facts().textContent).toContain("2 GB");
  sizeUnavailable = true;
  bumpRevision();
  await settle();
  expect(facts().textContent).toContain("2 GB");
  expect(facts().querySelector('[role="alert"]')?.textContent).toBe(
    "No access",
  );
  expect(facts().querySelector('[role="alert"] button')).toBeNull();
  dispose();
});

it("selects installations independently of the running engine and opens setup in the detail pane", async () => {
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          installations: async () => ({
            all: [stable, nightly],
            open: nightly,
            engine: "ready",
          }),
        }}
      />
    ),
    document.body,
  );
  await settle();
  expect(rows()).toEqual(["StableStopped", "NightlyRunning"]);
  expect(
    document.querySelector('[aria-label="About this installation"]')
      ?.textContent,
  ).toContain(stable.root);
  document
    .querySelectorAll<HTMLElement>("[data-project-selection]")[1]!
    .click();
  await settle();
  expect(document.querySelector("h2")?.textContent).toBe("Nightly");
  expect(
    document.querySelector('[aria-label="About this installation"]')
      ?.textContent,
  ).toContain(nightly.root);
  [...document.querySelectorAll("button")]
    .find((button) => button.textContent?.includes("Set up"))!
    .click();
  await settle();
  expect(document.querySelector('[data-testid="setup-form"]')).not.toBeNull();
  expect(
    document.querySelector(".dinkster-projects-detail")?.textContent,
  ).toContain("Set up Dinkster");
  expect(
    document.querySelector(".dinkster-projects-list-header button"),
  ).toBeNull();
  const back = document.querySelector<HTMLButtonElement>(
    ".dinkster-projects-back button",
  )!;
  expect(back.textContent).toBe("Installations");
  back.click();
  await settle();
  expect(
    document.querySelector(
      '[role="row"][aria-selected="true"] [data-project-selection]',
    )?.textContent,
  ).toBe("NightlyRunning");
  document
    .querySelectorAll<HTMLElement>("[data-project-selection]")[0]!
    .click();
  await settle();
  expect(document.querySelector('[data-testid="setup-form"]')).toBeNull();
  expect(document.querySelector("h2")?.textContent).toBe("Stable");
  dispose();
});

it("does not invent stopped status when the installation list is readable but engine status is not", async () => {
  const dispose = render(
    () => (
      <InstallationsView
        source={{ installations: async () => ({ all: [stable] }) }}
      />
    ),
    document.body,
  );
  await settle();
  expect(rows()).toEqual(["StableCould not read engine status."]);
  expect(
    document.querySelector(".dinkster-project-header")?.textContent,
  ).toContain("Could not read engine status.");
  dispose();
});

it("offers setup only after a failed installations read recovers to a known empty list", async () => {
  let unavailable = true;
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          readRevision: testRevision,
          installations: async () => {
            if (unavailable) throw new Error("Registry is unavailable");
            return { all: [] };
          },
        }}
      />
    ),
    document.body,
  );
  await settle();
  expect(document.body.textContent).toContain("Registry is unavailable");
  expect(document.querySelector('[data-testid="setup-form"]')).toBeNull();
  unavailable = false;
  [...document.querySelectorAll("button")]
    .find((button) => button.textContent === "Retry")!
    .click();
  await settle();
  expect(document.body.textContent).not.toContain("Registry is unavailable");
  expect(document.querySelector('[data-testid="setup-form"]')).not.toBeNull();
  expect(
    document.querySelector(".dinkster-projects-list")?.textContent,
  ).toContain("No installations yet");
  expect(
    document.querySelector(".dinkster-projects-detail")?.textContent,
  ).not.toContain("No installation yet");
  unavailable = true;
  bumpRevision();
  await settle();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Registry is unavailable",
  );
  expect(document.body.textContent).not.toContain("No installations yet");
  dispose();
});

it("shows saved sandbox authority independently of pack metadata and restart facts", async () => {
  let finishPacks!: (response: Response) => void;
  let finishFacts!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input) => {
      if (String(input).includes("/readiness"))
        return Response.json({
          sandboxPacks: true,
          available: true,
          detail: "",
        });
      if (String(input).includes("/facts"))
        return new Promise<Response>((resolve) => {
          finishFacts = resolve;
        });
      return new Promise<Response>((resolve) => {
        finishPacks = resolve;
      });
    }),
  );
  const dispose = render(
    () => (
      <InstallationSandbox
        root="/installation"
        engine="main"
        onRestart={async () => {}}
      />
    ),
    document.body,
  );
  try {
    await settle();
    expect(
      document.querySelector('[role="switch"]')?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(document.body.textContent).not.toContain("No packs installed");
    expect(document.body.textContent).not.toContain(
      "Changes apply when the engine restarts.",
    );
    finishFacts(Response.json({}, { status: 503 }));
    await settle();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not load installation facts",
    );
    expect(
      document.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled,
    ).toBe(false);
    finishPacks(
      Response.json({
        available: true,
        packs: [
          {
            pack: "image-tools",
            graphicsCard: { requested: true, granted: true },
            internetAddresses: [],
          },
        ],
      }),
    );
    await settle();
    expect(
      document.querySelector('[role="switch"]')?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(document.body.textContent).toContain("image-tools");
    expect(document.querySelector("table")?.textContent).toContain("Uses it");
    document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    finishFacts(
      Response.json({
        engines: [{ name: "main", state: "ready", sandboxPacks: false }],
      }),
    );
    await settle();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.textContent).toContain(
      "Changes apply when the engine restarts.",
    );
    expect(document.body.textContent).toContain("image-tools");
  } finally {
    dispose();
  }
});

it("shows sandbox repair commands separately and copies only the chosen command", async () => {
  const commands = [
    "sudo apt install apparmor-profiles",
    "sudo ln -s /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/bwrap",
    "sudo apparmor_parser -r /etc/apparmor.d/bwrap",
  ];
  let available = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input) =>
      Response.json(
        String(input).includes("/readiness")
          ? {
              available,
              sandboxPacks: false,
              detail: `AppArmor restricts unprivileged user namespaces (Ubuntu 24.04+ default); fix: ${commands.join(" && ")}`,
            }
          : { available: true, packs: [] },
      ),
    ),
  );
  const copy = vi
    .fn()
    .mockRejectedValueOnce(new Error("Clipboard denied"))
    .mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: copy },
  });
  const dispose = render(
    () => <InstallationSandbox root="/installation" engine="main" />,
    document.body,
  );
  await settle();
  document.querySelector("summary")!.click();
  expect(
    [...document.querySelectorAll("pre code")].map((code) => code.textContent),
  ).toEqual(commands);
  expect(document.querySelector('details [role="status"]')?.textContent).toBe(
    "Ubuntu blocks what the sandbox needs. Run these in a terminal, then press Check again. Check again",
  );
  expect(document.body.textContent).not.toContain("AppArmor restricts");
  const secondCopy = document.querySelectorAll<HTMLButtonElement>(
    'button[aria-label="Copy"]',
  )[1]!;
  secondCopy.click();
  await settle();
  expect(secondCopy.getAttribute("aria-label")).toBe("Copy");
  expect(secondCopy.getAttribute("data-tooltip-label")).toBe("Could not copy");
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.querySelector('button[aria-label="Copied"]')).toBeNull();
  secondCopy.click();
  await settle();
  expect(copy).toHaveBeenLastCalledWith(commands[1]);
  expect(secondCopy.getAttribute("aria-label")).toBe("Copy");
  expect(secondCopy.getAttribute("data-tooltip-label")).toBe("");
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.textContent).toContain("Not available on this computer");
  available = true;
  [...document.querySelectorAll("button")]
    .find((button) => button.textContent === "Check again")!
    .click();
  await settle();
  expect(document.querySelector("details")).toBeNull();
  dispose();
});

it("reads saved sandbox authority per installation and keeps unavailable prerequisites distinct from off", async () => {
  let available = false;
  let detail =
    "AppArmor restricts unprivileged user namespaces (Ubuntu 24.04+ default); Repair the sandbox tools, then check again.";
  const saved = new Map([
    [stable.root, false],
    [nightly.root, true],
  ]);
  let finishWrite: () => void = () => {};
  let writes = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, init) => {
      const facts = installationFactsReply(input);
      if (facts) return facts;
      const url = new URL(String(input), "http://localhost");
      const root = url.searchParams.get("root")!;
      if (init?.method === "PUT") {
        writes++;
        const body = JSON.parse(String(init.body));
        saved.set(body.root, body.sandboxPacks);
        await new Promise<void>((resolve) => {
          finishWrite = resolve;
        });
        // The write happened even though its reply was lost.
        throw new Error("Reply lost");
      }
      return Response.json(
        url.pathname.endsWith("/readiness")
          ? { sandboxPacks: saved.get(root), available, detail }
          : { available: true, packs: [] },
      );
    }),
  );
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          readRevision: testRevision,
          installations: async () => ({
            all: [stable, nightly],
            engine: "stopped",
          }),
        }}
      />
    ),
    document.body,
  );
  await settle();
  const toggle = () =>
    document.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(toggle()).toBeNull();
  expect(document.body.textContent).not.toContain(
    "Off: packs run with your own access",
  );
  expect(document.body.textContent).toContain("Not available on this computer");
  expect(document.querySelector('[role="note"]')).toBeNull();
  expect(document.querySelector("details")?.open).toBe(false);
  expect(document.querySelector("summary")?.textContent).toBe(
    "How to make it available",
  );
  expect(document.querySelector("details")?.textContent).toContain(
    "Ubuntu blocks what the sandbox needs.",
  );
  expect(document.querySelector("details")?.textContent).toContain(detail);
  expect(document.body.textContent).not.toContain(
    "This installation does not start until this is fixed or the sandbox is turned off.",
  );
  available = true;
  [...document.querySelectorAll("button")]
    .find((button) => button.textContent === "Check again")!
    .click();
  await settle();
  expect(toggle().disabled).toBe(false);
  const enable = toggle();
  enable.click();
  enable.click();
  expect(writes).toBe(1);
  expect(toggle()).toBe(enable);
  expect(toggle().disabled).toBe(true);
  expect(
    [...document.querySelectorAll("button")].some(
      (button) => button.textContent === "Check again",
    ),
  ).toBe(false);
  finishWrite();
  await settle();
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "The engine did not answer.",
  );
  expect(document.body.textContent).not.toContain(
    "Changes apply when the engine restarts.",
  );
  expect(document.body.textContent).not.toContain(
    "Off: packs run with your own access",
  );
  available = false;
  document
    .querySelectorAll<HTMLElement>("[data-project-selection]")[1]!
    .click();
  await settle();
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(toggle().disabled).toBe(false);
  expect(document.body.textContent).toContain(
    "This installation does not start until this is fixed or the sandbox is turned off.",
  );
  expect(document.querySelector('[role="note"]')?.textContent).toBe(
    "Ubuntu blocks what the sandbox needs.This installation does not start until this is fixed or the sandbox is turned off. Check again",
  );
  expect(document.querySelector("details")?.open).toBe(false);
  expect(document.querySelector("summary")?.textContent).toBe("Details");
  expect(document.querySelector("details p")?.textContent).toBe(detail);
  expect(document.body.textContent?.split(detail)).toHaveLength(2);
  toggle().click();
  expect(toggle().disabled).toBe(true);
  finishWrite();
  await settle();
  expect(toggle()).toBeNull();
  expect(document.body.textContent).not.toContain(
    "This installation does not start until this is fixed or the sandbox is turned off.",
  );
  detail = "";
  [...document.querySelectorAll("button")]
    .find((button) => button.textContent === "Check again")!
    .click();
  await settle();
  expect(document.querySelector('[role="note"]')).toBeNull();
  expect(document.querySelector("details")?.textContent).toContain(
    "The sandbox could not start on this computer.",
  );
  document
    .querySelectorAll<HTMLElement>("[data-project-selection]")[0]!
    .click();
  await settle();
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  dispose();
});

it.each([
  ["windows", "windows-process-container", "ok", true, true, true, "limits"],
  ["windows", "windows-process-container", "ok", false, false, true, "wsl"],
  ["windows", "windows-process-container", "ok", false, true, true, "wsl"],
  [
    "windows",
    "windows-process-container",
    "ok",
    false,
    false,
    false,
    "unavailable",
  ],
  ["windows", "windows-process-container", "ok", true, false, true, "generic"],
  ["linux-wsl", "bubblewrap", "ok", false, true, true, "generic"],
  ["linux", "bubblewrap", "ok", true, true, true, "generic"],
  ["macos", "seatbelt", "ok", true, true, true, "generic"],
  ["unknown", "unknown", "failed", false, true, true, "generic"],
  [
    "windows",
    "windows-process-container",
    "failed",
    false,
    true,
    true,
    "generic",
  ],
  ["windows", "bubblewrap", "ok", false, true, true, "generic"],
  [undefined, undefined, undefined, false, true, true, "generic"],
] as const)(
  "uses selected-worker sandbox facts, not Desktop or diagnostic identity (%s/%s/%s/%s/%s/%s)",
  async (
    platform,
    mechanism,
    status,
    available,
    sandboxPacks,
    capable,
    expected,
  ) => {
    const toolbar = document.createElement("div");
    toolbar.className = "dinkster-window-toolbar-host";
    toolbar.dataset["platform"] = "win32";
    document.body.append(toolbar);
    let nativeStarts = 0;
    vi.stubGlobal("dinksterDesktop", {
      locale: async () => "en",
      info: async () => ({}),
      ...(capable
        ? {
            wslStatus: async () => ({ available: true, ready: false }),
            prepareWsl: async () => {
              nativeStarts++;
            },
            wslProjectRoot: async () => "/guest/project",
            wslJob: async () => null,
            cancelWslJob: async () => null,
          }
        : {}),
    });
    const setupPlan = {
      id: "default",
      root: "/install/default",
      channel: "nightly",
      variant: "windows-cpu",
      buildLabel: "CPU only",
      buildReason: "",
      engineRelease: "r1",
      baseId: "b1",
      detectedCards: [],
      choices: [],
      gpus: [],
      downloadBytes: 0,
      runtimeDownloadBytes: 0,
      freeBytes: 9000,
      refusal: null,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init) => {
        expect(init?.method ?? "GET").toBe("GET");
        const url = new URL(String(input), location.href);
        if (url.pathname === "/supervisor/setup")
          return Response.json({ plan: setupPlan, activeJob: null });
        return (
          installationFactsReply(input) ??
          Response.json(
            url.pathname.endsWith("/readiness")
              ? {
                  sandboxPacks,
                  available,
                  detail: "Windows sandbox is missing; Repair Windows.",
                  platform,
                  mechanism,
                  status,
                }
              : { available: true, packs: [] },
          )
        );
      }),
    );
    const dispose = render(
      () => (
        <InstallationsView
          source={{
            readRevision: testRevision,
            installations: async () => ({ all: [stable], engine: "stopped" }),
          }}
        />
      ),
      document.body,
    );
    await settle();
    expect(
      document.body.textContent?.includes(
        "On Windows the sandbox limits files and internet.",
      ),
    ).toBe(expected === "limits");
    expect(
      document.body.textContent?.includes(
        "This Windows cannot sandbox packs. An installation in WSL2 can.",
      ),
    ).toBe(expected === "wsl" || expected === "unavailable");
    const action = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Set up in WSL2",
    );
    expect(Boolean(action)).toBe(expected === "wsl");
    if (expected === "wsl" || expected === "unavailable") {
      expect(document.body.textContent).toContain(
        "Off: packs run with your own access",
      );
      expect(document.body.textContent).not.toContain("Not available:");
      expect(
        [...document.querySelectorAll("button")].some(
          (button) => button.textContent === "Check again",
        ),
      ).toBe(false);
      expect(document.querySelector('[role="switch"]')).toBeNull();
      expect(document.querySelector("details")).toBeNull();
    }
    if (action) {
      action.click();
      await settle();
      expect(
        document.querySelector<HTMLInputElement>(
          '[role="radiogroup"] input[value="wsl"]',
        )?.checked,
      ).toBe(true);
      expect(document.body.textContent).toContain(
        "WSL2 is available. Dinkster's own private Linux environment there is not prepared yet.",
      );
      expect(
        [...document.querySelectorAll(".setup-form button")].some(
          (button) => button.textContent === "Set up",
        ),
      ).toBe(false);
    }
    expect(nativeStarts).toBe(0);
    dispose();
  },
);

it("shows pack requests and edits all internet addresses with provenance and field-specific refusals", async () => {
  let addresses = [
    { address: "https://models.example", source: "pack" },
    { address: "https://mirror.example", source: "user" },
  ];
  let packRead: Promise<void> | undefined;
  let write: Promise<void> | undefined;
  let posts = 0;
  let addressUnavailable = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, init) => {
      const facts = installationFactsReply(input);
      if (facts) return facts;
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("/readiness"))
        return Response.json({
          sandboxPacks: true,
          available: true,
          detail: "",
        });
      if (url.pathname.endsWith("/internet")) {
        if ((init?.method ?? "GET") === "GET" && addressUnavailable)
          return Response.json({}, { status: 503 });
        if (init?.method === "POST") {
          posts++;
          const body = JSON.parse(String(init.body));
          if (body.address === "bad")
            return Response.json(
              {
                error: "invalid-request",
                message: "Use an exact HTTPS origin",
              },
              { status: 400 },
            );
          await write;
          addresses = [...addresses, { address: body.address, source: "user" }];
        } else if (init?.method === "DELETE") {
          expect(init.body).toBeUndefined();
          const address = url.searchParams.get("address");
          expect(url.searchParams.get("pack")).toBe("Detector");
          addresses = addresses.filter((row) => row.address !== address);
        }
        return Response.json({ internetAddresses: addresses });
      }
      await packRead;
      return Response.json({
        available: true,
        packs: [
          {
            pack: "Detector",
            graphicsCard: { requested: true, granted: true },
            internetAddresses: addresses,
          },
          {
            pack: "Local tools",
            graphicsCard: { requested: false, granted: false },
            internetAddresses: [],
          },
          {
            pack: "Unreadable",
            graphicsCard: { requested: null, granted: null },
            internetAddresses: null,
          },
        ],
      });
    }),
  );
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          readRevision: testRevision,
          installations: async () => ({ all: [stable], engine: "stopped" }),
        }}
      />
    ),
    document.body,
  );
  await settle();
  const table = document.querySelector("table")!;
  expect(
    [...table.querySelectorAll("tbody tr")].map((row) => row.textContent),
  ).toEqual([
    "DetectorUses it2 addresses",
    "Local toolsNot used0 addresses",
    "UnreadableNot knownNot known",
  ]);
  expect(document.querySelectorAll('[role="switch"]')).toHaveLength(1);
  [...table.querySelectorAll("button")]
    .find((button) => button.textContent === "2 addresses")!
    .click();
  await settle();
  const dialog = () => document.querySelector("dialog")!;
  expect(dialog().textContent).toContain(
    "https://models.exampleAsked by the pack",
  );
  expect(dialog().textContent).toContain("https://mirror.exampleAdded by you");
  const input = () => dialog().querySelector("input")!;
  const enter = (value: string) => {
    input().value = value;
    input().dispatchEvent(new Event("input", { bubbles: true }));
  };
  const allow = [
    ...dialog().querySelectorAll<HTMLButtonElement>("button"),
  ].find((button) => button.textContent === "Allow")!;
  expect(allow.disabled).toBe(false);
  allow.focus();
  dialog()
    .querySelector("form")!
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await settle();
  expect(document.activeElement).toBe(input());
  expect(addresses).toHaveLength(2);
  enter("bad");
  dialog()
    .querySelector("form")!
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await settle();
  expect(input().getAttribute("aria-invalid")).toBe("true");
  expect(
    document.getElementById(input().getAttribute("aria-describedby")!)
      ?.textContent,
  ).toBe("The action could not be completed.");
  enter("https://extra.example");
  let finishWrite!: () => void;
  write = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  const form = dialog().querySelector("form")!;
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  expect(posts).toBe(2);
  expect(
    [...dialog().querySelectorAll("button")]
      .filter(
        (button) =>
          button.textContent === "Allow" || button.textContent === "Remove",
      )
      .map((button) => button.disabled),
  ).toEqual([true, true, true]);
  expect(input().value).toBe("https://extra.example");
  expect(input().disabled).toBe(true);
  dialog().dispatchEvent(new Event("cancel", { cancelable: true }));
  expect(document.querySelector("dialog")).not.toBeNull();
  finishWrite();
  await settle();
  expect(input().value).toBe("");
  expect(dialog().textContent).toContain("https://extra.exampleAdded by you");
  const keptAddress = [...dialog().querySelectorAll("li")].find((row) =>
    row.textContent?.includes("https://mirror.example"),
  );
  expect(keptAddress).toBeDefined();
  [...dialog().querySelectorAll("li")]
    .find((row) => row.textContent?.includes("https://models.example"))!
    .querySelector("button")!
    .click();
  await settle();
  expect(dialog().textContent).not.toContain("https://models.example");
  expect(dialog().textContent).toContain("https://mirror.exampleAdded by you");
  expect(dialog().textContent).toContain("https://extra.exampleAdded by you");
  expect(
    [...dialog().querySelectorAll("li")].find((row) =>
      row.textContent?.includes("https://mirror.example"),
    ),
  ).toBe(keptAddress);
  dialog().dispatchEvent(new Event("close"));
  await settle();
  const addressButton = [
    ...document.querySelectorAll<HTMLButtonElement>("table button"),
  ].find((button) => button.textContent === "2 addresses")!;
  expect(document.querySelector("dialog")).toBeNull();
  expect(document.activeElement).toBe(addressButton);
  addressButton.click();
  await settle();
  let release!: () => void;
  packRead = new Promise<void>((resolve) => {
    release = resolve;
  });
  dialog().dispatchEvent(new Event("close"));
  await settle();
  const toggle = document.querySelector<HTMLButtonElement>('[role="switch"]')!;
  toggle.focus();
  release();
  await settle();
  expect(document.activeElement).toBe(toggle);
  addressUnavailable = true;
  [...document.querySelectorAll<HTMLButtonElement>("table button")]
    .find((button) => button.textContent === "2 addresses")!
    .click();
  await settle();
  enter("https://unread.example");
  expect(
    [...dialog().querySelectorAll("button")].find(
      (button) => button.textContent === "Allow",
    )?.disabled,
  ).toBe(true);
  dialog()
    .querySelector("form")!
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  expect(posts).toBe(2);
  expect(input().value).toBe("https://unread.example");
  addressUnavailable = false;
  dialog().querySelector<HTMLButtonElement>('[aria-label="Retry"]')!.click();
  await settle();
  expect(
    [...dialog().querySelectorAll("button")].find(
      (button) => button.textContent === "Allow",
    )?.disabled,
  ).toBe(false);
  expect(input().value).toBe("https://unread.example");
  dispose();
});

it("does not turn unavailable pack metadata into an empty installed pack list", async () => {
  let unavailable = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input) => {
      const facts = installationFactsReply(input);
      if (facts) return facts;
      const path = new URL(String(input), "http://localhost").pathname;
      if (path.endsWith("/readiness"))
        return Response.json({
          sandboxPacks: true,
          available: true,
          detail: "",
        });
      return unavailable
        ? Response.json(
            {
              error: "pack-metadata-unavailable",
              message: "Snapshot cannot report pack requests",
            },
            { status: 503 },
          )
        : Response.json({ available: true, packs: [] });
    }),
  );
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          readRevision: testRevision,
          installations: async () => ({ all: [stable], engine: "stopped" }),
        }}
      />
    ),
    document.body,
  );
  await settle();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not read pack requests",
  );
  expect(document.body.textContent).not.toContain(
    "Snapshot cannot report pack requests",
  );
  expect(document.body.textContent).not.toContain("No packs installed");
  unavailable = false;
  [...document.querySelectorAll("button")]
    .find((button) => button.textContent === "Retry")!
    .click();
  await settle();
  expect(document.body.textContent).toContain("No packs installed");
  expect(document.body.textContent).not.toContain(
    "Snapshot cannot report pack requests",
  );
  dispose();
});

it.each([
  {
    required: ["a", "b", "a"],
    extra: ["a", "c", "c"],
    unknown: 0,
    text: "2 needed by its workflows, 1 added",
    names: "a\nb\nc",
  },
  {
    required: ["a", "b"],
    extra: [],
    unknown: 0,
    text: "2 needed by its workflows",
    names: "a\nb",
  },
  {
    required: ["a", "b"],
    extra: [],
    unknown: 2,
    text: "At least 2 needed. 2 workflows not checked yet",
    names: "a\nb",
  },
  { required: [], extra: [], unknown: 0, text: "None needed", names: null },
  {
    required: [],
    extra: [],
    unknown: 2,
    text: "Not known yet. 2 workflows not checked yet",
    names: null,
  },
  {
    required: [],
    extra: ["c", "d", "c"],
    unknown: 1,
    text: "2 added. 1 workflow not checked yet",
    names: "c\nd",
  },
  {
    required: [],
    extra: ["c"],
    unknown: 0,
    text: "None needed, 1 added",
    names: "c",
  },
])(
  "shows project pack facts, not installation state: $text",
  async ({ required, extra, unknown, text, names }) => {
    render(
      () => (
        <ProjectsView
          shell={shell()}
          source={{
            ...source(projects),
            needs: async () => {
              return {
                packs: required.map((pack) => ({ pack, version: null })),
                extra,
                unknown: Array.from({ length: unknown }, (_, i) => ({
                  scope: "local",
                  id: `w${i}`,
                })),
                installed: [{ pack: "unrelated", version: null }],
              };
            },
          }}
        />
      ),
      document.body,
    );
    await settle();
    const row = [...document.querySelectorAll(".dinkster-project-fact")].find(
      (row) => row.querySelector("dt")?.textContent === "Packs",
    )!;
    expect(row.querySelector("dd")?.textContent).toBe(text);
    expect(
      row
        .querySelector("span[data-tooltip-label]")
        ?.getAttribute("data-tooltip-label") ?? null,
    ).toBe(names);
    if (unknown > 0)
      expect(
        row.querySelector(".dinkster-project-fact-detail")?.textContent,
      ).toBe(text.slice(text.indexOf(".")));
  },
);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("shows slow loading at 200 ms and retains it for at least 300 ms", async () => {
  vi.useFakeTimers({ now: NOW });
  const read = deferred<readonly LibraryProject[]>();
  render(
    () => (
      <ProjectsView
        shell={shell()}
        source={{
          ...source([]),
          listProjects: () => read.promise,
          installations: async () => ({ all: [] }),
        }}
      />
    ),
    document.body,
  );
  await vi.advanceTimersByTimeAsync(199);
  expect(document.querySelector("h1")?.textContent).toBe("Projects");
  expect(loading("Loading projects...")).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(loading("Loading projects...")).toBeDefined();
  read.resolve([]);
  await vi.advanceTimersByTimeAsync(299);
  expect(
    document.querySelector('[data-testid="projects-first-run"]'),
  ).toBeNull();
  expect(loading("Loading projects...")).toBeDefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(
    document.querySelector('[data-testid="projects-first-run"]'),
  ).toBeNull();
  expect(loading("Loading projects...")).toBeUndefined();
});

it("shows independent project facts before workflows arrive", async () => {
  vi.useFakeTimers({ now: NOW });
  const workflows = deferred<readonly never[]>();
  render(
    () => (
      <ProjectsView
        shell={shell()}
        source={{
          ...source(projects),
          listWorkflows: () => workflows.promise,
        }}
      />
    ),
    document.body,
  );
  await vi.advanceTimersByTimeAsync(199);
  expect(loading("Loading project...")).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(loading("Loading project...")).toBeUndefined();
  expect(loading("Loading projects...")).toBeUndefined();
  expect(document.querySelector("h2")?.textContent).toBe("Film grain tests");
  expect(document.querySelector("h3")?.textContent).toBe("Workflows");
  expect(document.body.textContent).not.toContain("Latest outputs");
  expect(
    document.querySelector('[data-testid="projects-open"]'),
  ).not.toBeNull();
  expect(document.body.textContent).toContain("Reading workflows");
  expect(document.body.textContent).not.toContain("No workflows yet");
  workflows.resolve([]);
  await vi.advanceTimersByTimeAsync(300);
  expect(loading("Loading project...")).toBeUndefined();
  expect(document.querySelector("h2")?.textContent).toBe("Film grain tests");
  expect(document.body.textContent).toContain("No workflows yet");
  expect(document.body.textContent).toContain("Latest outputs");
});

it("isolates project details immediately, restores known answers, and retries failed deciding reads", async () => {
  vi.useFakeTimers({ now: NOW });
  let finish!: (value: Awaited<ReturnType<ProjectsSource["needs"]>>) => void;
  let reject!: (error: Error) => void;
  const pending = () =>
    new Promise<Awaited<ReturnType<ProjectsSource["needs"]>>>(
      (resolve, fail) => {
        finish = resolve;
        reject = fail;
      },
    );
  let answer = pending();
  const navigation = shell();
  const openFolder = vi.fn(async () => {});
  const dispose = render(
    () => (
      <ProjectsView
        shell={navigation}
        source={{
          ...source(
            projects.map((entry) => ({
              ...entry,
              filesFolder: `/projects/${entry.id}`,
            })),
          ),
          needs: (id) =>
            id === "p-valley"
              ? answer
              : Promise.resolve({ packs: [], extra: [], unknown: [] }),
          usage: async (id) => ({
            outputs: 12,
            bytes: id === "p-film" ? 0 : 1536,
          }),
          openFolder,
        }}
      />
    ),
    document.body,
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    const detail = () => document.querySelector(".dinkster-projects-detail")!;
    expect(detail().textContent).toContain("0 B");
    const oldOpen = document.querySelector<HTMLButtonElement>(
      '[data-testid="projects-open"]',
    )!;
    const row = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((entry) => entry.textContent?.startsWith("Valley"))!;
    row.click();
    await vi.advanceTimersByTimeAsync(100);
    expect(detail().querySelector("h2")?.textContent).toBe(
      "Valley matte paintings",
    );
    expect(detail().textContent).not.toContain("0 B");
    expect(oldOpen.isConnected).toBe(false);
    expect(
      document.querySelector('[data-testid="projects-open"]'),
    ).not.toBeNull();
    expect(navigation.openProject).not.toHaveBeenCalled();
    expect(openFolder).not.toHaveBeenCalled();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(loading("Loading project...")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(100);
    expect(loading("Loading project...")).toBeUndefined();
    expect(detail().textContent).not.toContain("Film grain tests");
    expect(detail().textContent).not.toContain("/projects/p-film");
    expect(detail().textContent).not.toContain("0 B");
    expect(detail().querySelector("form")).toBeNull();
    expect(detail().textContent).toContain("Workflows");
    expect(detail().textContent).toContain("Latest outputs");
    expect(detail().textContent).toContain("1.5 KB");
    await vi.advanceTimersByTimeAsync(300);
    reject(new Error("Private needs failure"));
    await vi.advanceTimersByTimeAsync(0);
    expect(loading("Loading project...")).toBeUndefined();
    expect(detail().querySelector("h2")?.textContent).toBe(
      "Valley matte paintings",
    );
    expect(detail().querySelector('[role="alert"]')?.textContent).toContain(
      "Could not read packs",
    );
    expect(detail().textContent).not.toContain("Private needs failure");
    answer = pending();
    detail().querySelector<HTMLButtonElement>('[aria-label="Retry"]')!.click();
    await vi.advanceTimersByTimeAsync(500);
    expect(loading("Loading project...")).toBeUndefined();
    finish({
      packs: [{ pack: "valley-tools", version: null }],
      extra: [],
      unknown: [],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(loading("Loading project...")).toBeUndefined();
    expect(detail().textContent).toContain("1.5 KB");
    expect(detail().querySelector('[aria-label="valley.png"]')).not.toBeNull();
    expect(detail().querySelector('[role="alert"]')).toBeNull();
    document
      .querySelector<HTMLButtonElement>('[data-testid="projects-open"]')!
      .click();
    expect(navigation.openProject).toHaveBeenCalledWith(
      "p-valley",
      stable,
      "Valley matte paintings",
    );
    button("Show in folder")!.click();
    expect(openFolder).toHaveBeenCalledWith("p-valley");
    const painted = detail().textContent;
    await vi.advanceTimersByTimeAsync(500);
    expect(detail().textContent).toBe(painted);
    const film = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((entry) => entry.textContent?.startsWith("Film"))!;
    film.click();
    expect(detail().querySelector("h2")?.textContent).toBe("Film grain tests");
    expect(detail().textContent).toContain("0 B");
    await vi.advanceTimersByTimeAsync(0);
    expect(detail().querySelector("h2")?.textContent).toBe("Film grain tests");
    expect(detail().textContent).toContain("0 B");
    expect(detail().textContent).not.toContain("1.5 KB");
    expect(loading("Loading project...")).toBeUndefined();
    answer = pending();
    row.click();
    await vi.advanceTimersByTimeAsync(50);
    reject(new Error("Fast failure"));
    await vi.advanceTimersByTimeAsync(0);
    expect(detail().querySelector("h2")?.textContent).toBe(
      "Valley matte paintings",
    );
    expect(detail().querySelector('[role="alert"]')?.textContent).toContain(
      "Could not read packs",
    );
    expect(detail().textContent).not.toContain("0 B");
  } finally {
    dispose();
  }
});

it("lists projects by opening time, with never-opened projects last regardless of creation or runs", async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  const opened = [
    { ...projects[0]!, created: hoursAgo(1), lastOpenedAt: null },
    {
      ...projects[1]!,
      lastOpenedAt: hoursAgo(2),
      environment: { id: "env", lastSnapshot: "s1", lastRunAt: hoursAgo(48) },
    },
    {
      ...projects[2]!,
      lastOpenedAt: hoursAgo(26),
      environment: { id: "env", lastSnapshot: "s2", lastRunAt: hoursAgo(1) },
    },
  ];
  render(
    () => (
      <ProjectsView
        shell={{ ...shell(), selectedProjectId: () => "removed-project" }}
        source={source(opened)}
      />
    ),
    document.body,
  );
  await settle();
  expect(rows()).toEqual([
    "Film grain tests" + "Opened 2 hours ago",
    "Valley matte paintings" + "Opened yesterday",
    "Bookshop diorama" + "Never opened",
  ]);
  expect(document.querySelector("h2")?.textContent).toBe("Film grain tests");
  expect(
    document.querySelector(".dinkster-project-header")?.textContent,
  ).toContain("Opened 2 hours ago");
  expect(document.body.textContent).toContain("No workflows yet");
  expect(
    document.querySelector(".dinkster-project-section-header")?.textContent,
  ).toBe("Workflows");
  document.querySelectorAll<HTMLElement>('[role="option"]')[2]!.click();
  await settle();
  expect(
    document.querySelector(".dinkster-project-header")?.textContent,
  ).toContain("Never opened");
});

it("shows the opening line on the opening row and cancels through the shell", async () => {
  const navigation = shell({
    projectId: "p-bookshop",
    line: "Starting Nightly",
  });
  render(
    () => <ProjectsView shell={navigation} source={source(projects)} />,
    document.body,
  );
  await settle();
  const row = [...document.querySelectorAll('[role="option"]')].find((option) =>
    option.textContent?.startsWith("Bookshop diorama"),
  )!;
  expect(row.getAttribute("data-state")).toBe("opening");
  expect(row.textContent).toContain("Starting Nightly");
  const cancel = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Cancel",
  )!;
  cancel.click();
  expect(navigation.cancelOpening).toHaveBeenCalledOnce();
});

it("shares local checks only for the current project's digests and rejects late mount answers", async () => {
  const {
    dataChanged,
    invalidateOnMountsChanged,
    invalidateProjectsStore,
    invalidateOnLibraryChanged,
    invalidateOnConnectionLifecycle,
  } = await import("../src/data-invalidation.js");
  const owner = {};
  const base = source(projects);
  const [output] = await base.listOutputs("p-valley", 1);
  let files = ["b", "a"];
  let missing = false;
  let release!: () => void;
  let held: Promise<void> | undefined = new Promise((resolve) => {
    release = resolve;
  });
  const check = vi.fn(async (digests: readonly string[]) => {
    const status = missing ? ("missing" as const) : ("available" as const);
    await held;
    return digests.map((digest) => ({ digest, status }));
  });
  const data: ProjectsSource = {
    ...base,
    readIdentity: () => ({ owner, key: String(testRevision.get()) }),
    listOutputs: async (id) =>
      id === "p-film"
        ? files.map((digest) => ({
            ...output!,
            asset: { ...output!.asset, name: `${digest}.png`, digest },
          }))
        : [],
    outputAvailability: check,
  };
  const dispose = render(
    () => <ProjectsView shell={shell()} source={data} />,
    document.body,
  );
  const switchTo = async (name: string) => {
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((row) => row.textContent?.startsWith(name))!
      .click();
    await settle();
  };
  const tile = () =>
    document.querySelector<HTMLButtonElement>('[aria-label="a.png"]');
  try {
    await settle();
    await switchTo("Bookshop");
    files.reverse();
    await switchTo("Film");
    expect(check.mock.calls).toEqual([[["a", "b"]]]);
    held = undefined;
    missing = true;
    invalidateOnMountsChanged(owner, false);
    await settle();
    expect(tile()?.textContent).toContain("File missing");
    release();
    await settle();
    await switchTo("Bookshop");
    await switchTo("Film");
    expect(tile()?.textContent).toContain("File missing");
    invalidateProjectsStore(owner, "p-bookshop");
    invalidateOnLibraryChanged(owner, ["workflow"]);
    await settle();
    expect(check).toHaveBeenCalledTimes(2);
    files = ["a", "c"];
    invalidateOnLibraryChanged(owner, ["observation"]);
    await settle();
    expect(check).toHaveBeenCalledTimes(3);
    expect(check).toHaveBeenLastCalledWith(["a", "c"]);
    missing = false;
    invalidateProjectsStore(owner, "p-film");
    await settle();
    expect(tile()?.disabled).toBe(false);
    // A warm switch can discover a new list without a library event. Returning
    // to the old set must not resurrect the old files' availability.
    await switchTo("Bookshop");
    files = ["a"];
    await switchTo("Film");
    await switchTo("Bookshop");
    missing = true;
    files = ["a", "c"];
    await switchTo("Film");
    expect(tile()?.textContent).toContain("File missing");
    missing = false;
    invalidateOnConnectionLifecycle(owner, "reconnect");
    await settle();
    expect(tile()?.disabled).toBe(false);
    missing = true;
    dataChanged(owner, ["project-detail"], {
      params: ["p-film", "0", "outputs"],
    });
    await settle();
    expect(tile()?.textContent).toContain("File missing");
    check.mockRejectedValueOnce(
      new RequestFailure("GET", "/api/assets/availability", 403, "Forbidden"),
    );
    bumpRevision();
    await settle();
    expect(tile()?.disabled).toBe(true);
    expect(tile()?.textContent).not.toContain("File missing");
    files = [];
    invalidateOnLibraryChanged(owner, ["observation"]);
    await settle();
    expect(tile()).toBeNull();
    expect(check).toHaveBeenCalledTimes(9);
  } finally {
    dispose();
  }
});

it("loads Default details and distinguishes missing output bytes from installation and preview failures", async () => {
  let finishAccount!: (response: Response) => void;
  let finishNeeds!: (response: Response) => void;
  let finishAvailability!: (response: Response) => void;
  const account = new Promise<Response>((resolve) => {
    finishAccount = resolve;
  });
  const needs = new Promise<Response>((resolve) => {
    finishNeeds = resolve;
  });
  const availability = new Promise<Response>((resolve) => {
    finishAvailability = resolve;
  });
  let availabilityRead = () => availability;
  let needsReads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const path = new URL(url, "http://localhost").pathname;
      if (path === "/api/account") return account;
      if (path === "/api/projects/default/needs") {
        needsReads++;
        return needs;
      }
      if (path === "/api/assets/availability") return availabilityRead();
      if (path.endsWith("/thumbnail"))
        return new Response(new Uint8Array([1]), {
          headers: { "content-type": "image/png" },
        });
      return Response.json(
        path === "/supervisor/status"
          ? { state: "stopped" }
          : path === "/supervisor/installations"
            ? { installations: [{ root: stable.root }] }
            : path === "/supervisor/setup/active"
              ? { activeJob: null }
              : path === "/api/projects"
                ? {
                    items: [project("default", "Default", hoursAgo(1))],
                    cursor: null,
                  }
                : path === "/api/library"
                  ? { records: [] }
                  : path === "/api/projects/default/outputs"
                    ? {
                        assets: [
                          {
                            asset: {
                              digest: `blake3:${"a".repeat(64)}`,
                              name: "gone.png",
                              size: 3,
                              mediaType: "image/png",
                              virtualPath: "gone.png",
                            },
                            aliases: [],
                            observations: [],
                          },
                          {
                            asset: {
                              digest: `blake3:${"b".repeat(64)}`,
                              name: "gone.wav",
                              size: 4,
                              mediaType: "audio/wav",
                              virtualPath: "gone.wav",
                            },
                            aliases: [],
                            observations: [],
                          },
                          {
                            asset: {
                              digest: `blake3:${"c".repeat(64)}`,
                              name: "here.png",
                              size: 5,
                              mediaType: "image/png",
                              virtualPath: "here.png",
                            },
                            aliases: [],
                            observations: [],
                          },
                        ],
                        cursor: null,
                      }
                    : path === "/api/projects/default/usage"
                      ? { outputs: 0, bytes: 0 }
                      : path === "/supervisor/projects/default/installation"
                        ? { root: stable.root }
                        : {},
        { status: path === "/api/nodes/provisional" ? 404 : 200 },
      );
    }),
  );
  const navigation = shell();
  const dispose = render(
    () => <ProjectsPage shell={navigation} />,
    document.body,
  );
  try {
    await vi.waitFor(() => expect(needsReads).toBe(1));
    finishAccount(
      Response.json({
        available: false,
        signedIn: false,
        canStartSignIn: false,
        signInUnavailableReason: "account-unavailable",
        profile: null,
        signIn: { state: "idle" },
        principalRevision: "local",
      }),
    );
    await settle();
    finishNeeds(Response.json({ packs: [], extra: [], unknown: [] }));
    await vi.waitFor(() => expect(button("Open")?.disabled).toBe(false));
    expect(
      document.querySelector(".dinkster-project-header h2")?.textContent,
    ).toBe("Default");
    expect(document.body.textContent).not.toContain("Could not load project");
    expect(button("Retry")).toBeUndefined();
    expect(needsReads).toBe(1);
    await vi.waitFor(() =>
      expect(
        document.querySelector('button[aria-label="gone.png"]'),
      ).not.toBeNull(),
    );
    const knownOutput = document.querySelector<HTMLButtonElement>(
      'button[aria-label="gone.png"]',
    )!;
    expect(knownOutput.disabled).toBe(true);
    expect(knownOutput.textContent).toContain("Reading...");
    expect(knownOutput.textContent).not.toContain("File missing");
    expect(knownOutput.querySelector("img")).toBeNull();
    finishAvailability(
      Response.json({ detail: "File check unavailable" }, { status: 503 }),
    );
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "Could not check output files",
      ),
    );
    expect(knownOutput.textContent).toContain("gone.png");
    expect(knownOutput.textContent).not.toContain("Reading...");
    expect(knownOutput.textContent).not.toContain("File missing");
    availabilityRead = async () =>
      Response.json({
        assets: [
          { digest: `blake3:${"a".repeat(64)}`, status: "missing" },
          { digest: `blake3:${"b".repeat(64)}`, status: "missing" },
          { digest: `blake3:${"c".repeat(64)}`, status: "available" },
        ],
      });
    document.querySelector<HTMLButtonElement>('[aria-label="Retry"]')!.click();
    await vi.waitFor(() =>
      expect(knownOutput.textContent).toContain("File missing"),
    );
    expect(knownOutput.isConnected).toBe(true);
    for (const name of ["gone.png", "gone.wav"]) {
      const tile = document.querySelector<HTMLButtonElement>(
        `button[aria-label="${name}"]`,
      )!;
      expect(tile.disabled).toBe(true);
      expect(tile.textContent).toContain("File missing");
      expect(tile.dataset.tooltipLabel).toBe("File missing");
      expect(tile.querySelector("img")).toBeNull();
      tile.click();
    }
    expect(navigation.openProject).not.toHaveBeenCalled();
    const present = document.querySelector<HTMLButtonElement>(
      'button[aria-label="here.png"]',
    )!;
    await vi.waitFor(() => expect(present.querySelector("img")).not.toBeNull());
    present.querySelector("img")!.dispatchEvent(new Event("error"));
    expect(present.disabled).toBe(false);
    expect(present.textContent).not.toContain("File missing");
    present.click();
    expect(navigation.openProject).toHaveBeenCalledWith(
      "default",
      stable,
      "Default",
    );
    navigation.openProject.mockClear();
    button("Open")!.click();
    expect(navigation.openProject).toHaveBeenCalledWith(
      "default",
      stable,
      "Default",
    );
  } finally {
    dispose();
  }
});

it("keeps search absent on project pages and shows live opening status even with a stopped engine read", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const facts = installationFactsReply(url);
      if (facts) return facts;
      const path = new URL(url, "http://localhost").pathname;
      if (path.endsWith("/sandbox/readiness"))
        return Response.json({
          sandboxPacks: false,
          available: true,
          detail: "",
        });
      const body =
        path === "/supervisor/status"
          ? { state: "stopped" }
          : path === "/supervisor/installations"
            ? { installations: [{ root: stable.root }] }
            : path === "/api/projects"
              ? { items: [], cursor: null }
              : {
                  available: false,
                  signedIn: false,
                  canStartSignIn: false,
                  signInUnavailableReason: "account-unavailable",
                  profile: null,
                  signIn: { state: "idle" },
                };
      return new Response(JSON.stringify(body));
    }),
  );
  const [opening, setOpening] =
    createSignal<ReturnType<ProjectsPageShell["opening"]>>();
  const dispose = render(
    () => <ProjectsPage shell={{ ...shell(), opening }} />,
    document.body,
  );
  try {
    await settle();
    for (const place of ["projects", "installations"]) {
      document
        .querySelector<HTMLButtonElement>(
          `[data-testid="projects-place-${place}"]`,
        )!
        .click();
      await settle();
      expect(
        document.querySelector('[data-testid="topbar-search"]'),
      ).toBeNull();
      expect(document.body.textContent).not.toContain(
        "Search is not available on this page yet.",
      );
    }
    const status = () =>
      document.querySelector('[data-testid="projects-engine-status"]')
        ?.textContent;
    expect(status()).toBe("No engine is running");
    for (const end of [
      undefined,
      { projectId: "p-bookshop", line: "Starting Nightly", failed: "" },
    ]) {
      setOpening({ projectId: "p-bookshop", line: "Starting Stable" });
      expect(status()).toBe("Starting Stable");
      setOpening({ projectId: "p-bookshop", line: "Starting Nightly" });
      expect(status()).toBe("Starting Nightly");
      setOpening(end);
      expect(status()).toBe("No engine is running");
    }
  } finally {
    dispose();
  }
});

it.each([false, true])(
  "shows one project failure line in the banner and selected row (requires update: %s)",
  async (requiresEditorUpdate) => {
    const [opening, setOpening] = createSignal<
      ReturnType<ProjectsPageShell["opening"]>
    >({
      projectId: "p-valley",
      line: "Starting Nightly",
      failed: "Nightly did not start.",
      requiresEditorUpdate,
      reason: "port 3639 is taken",
    });
    const navigation = {
      ...shell(),
      opening,
      selectedProjectId: () => "p-valley",
      openProject: vi.fn(() =>
        setOpening({ projectId: "p-valley", line: "Starting Nightly" }),
      ),
    };
    const data = source(projects);
    data.projectInstallation = async () => ({
      root: nightly.root,
      preferredEnvironmentId: "nightly",
    });
    render(
      () => <ProjectsView shell={navigation} source={data} />,
      document.body,
    );
    await settle();
    const failure = requiresEditorUpdate
      ? "Update this installation to open Valley matte paintings."
      : "Could not open Valley matte paintings.";
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      failure,
    );
    const row = document.querySelector('[role="option"][data-state="failed"]')!;
    expect(row.textContent).toContain(failure);
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(
      row.querySelector('[data-tooltip-label="port 3639 is taken"]'),
    ).not.toBeNull();
    const label = requiresEditorUpdate ? "Check again" : "Retry";
    const again = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === label,
    )!;
    again.click();
    expect(navigation.openProject).toHaveBeenCalledWith(
      "p-valley",
      nightly,
      "Valley matte paintings",
    );
    await settle();
    expect(
      document.querySelector('[data-testid="projects-open"]')?.textContent,
    ).toBe(label);
    expect(
      document
        .querySelector('[data-testid="projects-open"]')
        ?.getAttribute("aria-busy"),
    ).toBe("true");
    document
      .querySelector<HTMLButtonElement>('[data-testid="projects-open"]')!
      .click();
    expect(navigation.openProject).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      failure,
    );
    expect(
      document.querySelector('[role="option"][aria-selected="true"]')
        ?.textContent,
    ).toContain(failure);
  },
);

it("keeps outputs hidden for one project only, across page loads", async () => {
  const base = source(projects);
  const [image] = await base.listOutputs("p-valley", 1);
  const data: ProjectsSource = {
    ...base,
    asset: (digest) => ({
      key: digest,
      url: "",
      transport: undefined,
      signal: new AbortController().signal,
      current: () => true,
      blob: async () => new Blob(["picture"], { type: "image/png" }),
      bytes: async () => undefined,
    }),
    listOutputs: async (id) =>
      id === "p-valley"
        ? [image!]
        : ["video/mp4", "audio/flac", "text/plain"].map((mediaType, index) => ({
            ...image!,
            asset: {
              ...image!.asset,
              digest: `blake3:${index + 2}`,
              name: ["film.mp4", "sound.flac", "notes.txt"][index]!,
              mediaType,
            },
          })),
  };
  const first = render(
    () => (
      <ProjectsView
        shell={shell({ projectId: "p-valley", line: "Opening" })}
        source={data}
      />
    ),
    document.body,
  );
  await settle();
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === label,
    );
  expect(document.querySelector('[aria-label="valley.png"]')).not.toBeNull();
  const picture = document.querySelector<HTMLImageElement>(
    '[aria-label="valley.png"] img',
  )!;
  expect(picture.getAttribute("src")).toMatch(/^blob:/);
  picture.dispatchEvent(new Event("error"));
  expect(document.querySelector('[aria-label="valley.png"] img')).toBeNull();
  expect(
    document.querySelector('[aria-label="valley.png"]')?.textContent,
  ).toContain("valley.png");
  button("Hide")!.click();
  expect(document.querySelector('[aria-label="valley.png"]')).toBeNull();
  expect(button("Show")).not.toBeUndefined();
  first();
  document.body.replaceChildren();
  render(
    () => (
      <ProjectsView
        shell={shell({ projectId: "p-valley", line: "Opening" })}
        source={data}
      />
    ),
    document.body,
  );
  await settle();
  expect(button("Show")).not.toBeUndefined();
  const switchTo = async (name: string) => {
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((row) => row.textContent?.startsWith(name))!
      .click();
    await settle();
  };
  const previews = () =>
    [...document.querySelectorAll('img[src^="blob:"], video')].map((node) =>
      node.getAttribute("src"),
    );
  expect(previews()).toEqual([]);
  await switchTo("Film");
  expect(previews()).toHaveLength(2);
  expect(
    document.querySelector('[aria-label="notes.txt"]')?.textContent,
  ).toContain("notes.txt");
  await switchTo("Valley");
  expect(previews()).toEqual([]);
  button("Show")!.click();
  await settle();
  expect(previews()).toHaveLength(1);
});

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === label);
const menuItem = (label: string) =>
  [...document.querySelectorAll('[role="menuitem"]')].find(
    (item) => item.textContent === label,
  ) as HTMLElement | undefined;

it.each(["browser", "Desktop"])("opens the connected original and rechecks an offline Home in %s", async (host) => {
  const handoff = vi.fn().mockRejectedValue(new Error("Unavailable"));
  const popup = vi.spyOn(window, "open").mockReturnValue(null);
  if (host === "Desktop") vi.stubGlobal("dinksterDesktop", {
    locale: async () => "en", info: async () => ({}), openConnectedOriginal: handoff,
  });
  const scope = { projectId: "film", personId: "local" };
  localStorage.setItem(scopedStorageKey(BACKENDS_KEY, scope), JSON.stringify({
    v: 1, backends: [{ baseUrl: "http://studio.test", label: "Studio", protocol: "dinkster" }],
  }));
  let online = true;
  vi.stubGlobal("fetch", async (input: unknown) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/principals") return Response.json([{ principalId: "local", kind: "human", categories: {}, self: true }]);
    if (online && path === "/supervisor/status") return Response.json({ protocol: 1, role: "home", state: "ready", homeId: "studio" });
    if (online && path === "/api/projects") return Response.json({
      items: [{ ...project("film", "Sunset", hoursAgo(1)), uid: "3be99434-5b3c-49a6-8a0d-806f91c92e0e" }], cursor: null,
    });
    return new Response(null, { status: 503 });
  });
  const local = new DinksterConnection({ id: asConnectionId("local"), baseUrl: "", clientId: "shell" });
  const dispose = render(() => <ConnectedProjects local={local} projects={[{ id: "film" }]} />, document.body);
  try {
    await settle();
    const trigger = document.querySelector<HTMLButtonElement>('[data-testid="connected-projects"]')!;
    trigger.click();
    await settle();
    const item = document.querySelector<HTMLElement>('[role="menuitem"]')!;
    expect(item.textContent).toContain("Sunset (film)");
    item.click();
    await settle();
    if (host === "Desktop") {
      expect(handoff).toHaveBeenCalledWith({ origin: "http://studio.test", projectId: "film", homeId: "studio", uid: "3be99434-5b3c-49a6-8a0d-806f91c92e0e" });
      expect(popup).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("Could not open the original in your browser");
    } else {
      expect(popup).toHaveBeenCalledWith("http://studio.test/?dinksterProject=film&dinksterHome=studio&dinksterUid=3be99434-5b3c-49a6-8a0d-806f91c92e0e", "_blank", "noopener,noreferrer");
    }
    online = false;
    trigger.click();
    expect(document.querySelector('[role="menu"]')?.textContent).not.toContain("Sunset (film)");
    await settle();
    expect(document.querySelector('[role="menu"]')?.textContent).toContain("Offline");
    trigger.click();
    trigger.click();
    await settle();
    expect(document.querySelector('[role="menu"]')?.textContent).toContain("Offline");
  } finally {
    dispose();
  }
});

it("expires the visible overview even when its Home stops answering", async () => {
  vi.useFakeTimers();
  let reply!: (current: boolean) => void;
  const stalled = new Promise<boolean>((resolve) => { reply = resolve; });
  vi.stubGlobal("dinksterDesktop", {
    locale: async () => "en",
    info: async () => ({}),
    remoteProjects: {
      listHomes: async () => ({ homes: [{ handle: "selected", label: "Studio", state: "ready", inspectionProject: "film" }] }),
      onHomesChanged: () => () => {},
      onInspectionInterrupted: () => () => {},
      inspectWorkflow: async () => ({ nodes: [{ label: "Preview", x: 1, y: 2 }], links: [] }),
      checkInspection: () => stalled,
    },
  });
  const local = new DinksterConnection({ id: asConnectionId("local"), baseUrl: "", clientId: "shell" });
  const dispose = render(() => <ConnectedProjects local={local} projects={undefined} />, document.body);
  try {
    await vi.advanceTimersByTimeAsync(0);
    document.querySelector<HTMLButtonElement>('[data-testid="connected-projects"]')!.click();
    menuItem("View selected workflow in film")!.click();
    await vi.advanceTimersByTimeAsync(2000);
    expect(document.querySelector('canvas[aria-label="Preview"]')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(document.querySelector('[data-testid="workflow-inspection"]')).toBeNull();
    reply(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(document.querySelector('[data-testid="workflow-inspection"]')).toBeNull();
  } finally {
    dispose();
  }
});

it.each(["installations", "updates"])("reviews the offered plan from %s before submitting it once", async (surface) => {
  vi.useFakeTimers();
  let release = "installed-release";
  let baseId = "installed-base";
  let unavailable = false;
  let changedOffer = false;
  let job: Record<string, unknown> | null = null;
  let posts = 0;
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/active"))
      return Response.json({ activeJob: job });
    if (url.pathname.endsWith("/facts"))
      return Response.json({
        host: { kind: "local" },
        build: {
          version: release === "installed-release" ? "0.0.18" : "0.0.19",
          variant: "linux-cpu",
          label: "CPU only",
          source: "published",
          release,
          baseId,
        },
      });
    if (url.pathname.endsWith("/update")) {
      if (init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({
          planId: "reviewed-update",
        });
        posts++;
        job = {
          id: "updating",
          root: stable.root,
          operation: "update",
          state: "running",
        };
        return Response.json(job);
      }
      expect(url.searchParams.get("root")).toBe(stable.root);
      return unavailable
        ? Response.json({ error: "update-unavailable" }, { status: 503 })
        : Response.json({
            plan: {
              id: changedOffer ? "different-update" : "reviewed-update",
              root: stable.root,
              sourceChannel: "stable",
              channel: "stable",
              stale: false,
              components: [{ kind: "base", current: {digest: baseId}, target: {digest: "channel-base"}, changed: baseId !== "channel-base" }],
              version: changedOffer ? "0.0.20" : "0.0.19",
              engineRelease: "channel-release",
              baseId: "channel-base",
              refusal: null,
            },
            activeJob: null,
          });
    }
    return (
      installationFactsReply(input) ??
      Response.json({ sandboxPacks: false, available: true, detail: "" })
    );
  });
  const source = { readRevision: testRevision, installations: async () => ({ all: [stable], engine: "stopped" as const }) };
  const dispose = render(() => surface === "updates"
    ? <InstallationUpdates source={source} refreshRevision={0} />
    : <InstallationsView source={source} />, document.body);
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(button("1 update available")).toBeDefined();
    expect(posts).toBe(0);
    release = "channel-release";
    baseId = "channel-base";
    bumpRevision();
    await vi.advanceTimersByTimeAsync(0);
    expect(button("1 update available")).toBeUndefined();
    if (surface === "updates") {
      button("History")!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(button("History")?.getAttribute("aria-expanded")).toBe("true");
      expect(posts).toBe(0);
    }
    expect(button("Update")).toBeUndefined();
    baseId = "installed-base";
    unavailable = true;
    bumpRevision();
    await vi.advanceTimersByTimeAsync(0);
    expect(button("1 update available")).toBeUndefined();
    expect(button("Update")).toBeUndefined();
    unavailable = false;
    bumpRevision();
    await vi.advanceTimersByTimeAsync(0);
    const update = button("1 update available")!;
    changedOffer = true;
    update.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(posts).toBe(0);
    const apply = button("Apply update")!;
    apply.click();
    apply.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(posts).toBe(1);
    expect(button("1 update available")).toBeUndefined();
    expect(button("Update")).toBeUndefined();
    expect(document.body.textContent).toContain("Updating");
  } finally {
    dispose();
  }
});

it("keeps the chosen installation, starting contents and one project identity across a lost creation response", async () => {
  vi.stubGlobal("crypto", {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  });
  const [view, setView] = createSignal<ReturnType<ProjectsPageShell["view"]>>({
    kind: "projects",
    newProject: true,
  });
  const data = source(projects);
  const opened = vi.fn();
  let saved: LibraryProject | undefined;
  const stored = new Map<string, LibraryProject>();
  const creations: ProjectCreation[] = [];
  let installationsUnavailable = false;
  const readInstallations = data.installations;
  data.installations = () =>
    installationsUnavailable
      ? Promise.reject(new Error("installation list unavailable"))
      : readInstallations();
  data.listProjects = async () => {
    if (installationsUnavailable) throw new Error("project list unavailable");
    return [...projects, ...stored.values()];
  };
  data.registerProject = async (id, name, creation = {}) => {
    creations.push(creation);
    const existing = stored.get(id);
    if (existing) return existing;
    const created = project(id, name, new Date(NOW).toISOString());
    stored.set(id, created);
    if (!saved) {
      saved = created;
      throw new Error("response lost after saving");
    }
    return created;
  };
  data.renameProject = async (entry, name) => {
    const renamed = { ...entry, name, revision: entry.revision + 1 };
    stored.set(entry.id, renamed);
    return renamed;
  };
  render(
    () => (
      <ProjectsView
        shell={{
          ...shell(),
          view,
          openProject: opened,
          showProjects: () => setView({ kind: "projects", newProject: false }),
        }}
        source={data}
      />
    ),
    document.body,
  );
  await settle();
  const name = document.querySelector<HTMLInputElement>("#new-project-name")!;
  name.value = "My film";
  name.dispatchEvent(new Event("input", { bubbles: true }));
  expect(
    document.querySelector('[data-testid="new-project-files"]')?.textContent,
  ).toBe("/configured/projects/my-film");
  button("Change")!.click();
  await settle();
  const folder = document.querySelector<HTMLInputElement>("dialog input")!;
  folder.value = "/custom/My film files";
  folder.dispatchEvent(new Event("input", { bubbles: true }));
  folder.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    }),
  );
  await settle();
  button("Choose this folder")!.click();
  await settle();
  document
    .querySelector<HTMLInputElement>('input[type="radio"][value="project"]')!
    .click();
  await settle();
  const installation = document.querySelector<HTMLButtonElement>(
    "#new-project-runs-on",
  )!;
  installation.click();
  [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((option) => option.textContent === "Nightly - this computer")!
    .click();
  button("Create")!.click();
  await settle();
  expect(document.body.textContent).toContain(
    "Could not finish creating the project. Your choices are kept. Try again.",
  );
  expect(name.value).toBe("My film");
  expect(installation.textContent).toBe("Nightly - this computer");
  expect(
    document.querySelector<HTMLInputElement>(
      'input[type="radio"][value="empty"]',
    )!.disabled,
  ).toBe(true);
  installationsUnavailable = true;
  bumpRevision();
  await settle();
  expect(document.querySelector("#new-project-runs-on")!.textContent).toBe(
    "Nightly - this computer",
  );
  const copyLabel = [...document.querySelectorAll("label")].find(
    (label) => label.htmlFor && label.textContent === "Copy of a project",
  )!;
  const copy = document.getElementById(copyLabel.htmlFor) as HTMLButtonElement;
  expect(copy.textContent).toBe("Film grain tests");
  name.value = "My revised film";
  name.dispatchEvent(new Event("input", { bubbles: true }));
  button("Create")!.click();
  await settle();
  expect(stored.size).toBe(1);
  expect(creations).toEqual([
    {
      filesFolder: "/custom/My film files",
      defaultFilesFolder: false,
      startWith: { kind: "project", project: "p-film" },
    },
    {
      filesFolder: "/custom/My film files",
      defaultFilesFolder: false,
      startWith: { kind: "project", project: "p-film" },
    },
  ]);
  expect([...stored.values()][0]?.name).toBe("My revised film");
  expect(
    rows().filter((row) => row?.startsWith("My revised film")),
  ).toHaveLength(1);
  expect((await data.projectInstallation(saved!.id)).root).toBe(nightly.root);
  expect(
    localStorage.getItem(`dinkster.p.${saved!.id}.projectsPage.runsOn`),
  ).toBeNull();
  installationsUnavailable = false;
  bumpRevision();
  await settle();
  document
    .querySelector<HTMLButtonElement>('[data-testid="projects-open"]')!
    .click();
  expect(opened).toHaveBeenCalledWith(saved!.id, nightly, "My revised film");
});

it("refuses an invalid workflow file and preserves a valid file as the starting document", async () => {
  const data = source(projects);
  let created: ProjectCreation | undefined;
  data.registerProject = async (id, name, creation) => {
    created = creation;
    return project(id, name, new Date(NOW).toISOString());
  };
  render(
    () => (
      <ProjectsView
        shell={{
          ...shell(),
          view: () => ({ kind: "projects", newProject: true }),
        }}
        source={data}
      />
    ),
    document.body,
  );
  await settle();
  const name = document.querySelector<HTMLInputElement>("#new-project-name")!;
  name.value = "Workflow project";
  name.dispatchEvent(new Event("input", { bubbles: true }));
  document
    .querySelector<HTMLInputElement>('input[type="radio"][value="workflow"]')!
    .click();
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const choose = async (content: string) => {
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [new File([content], "Scene.json", { type: "application/json" })],
    });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
  };
  await choose("{");
  expect(document.body.textContent).toContain(
    "Choose a valid Dinkster workflow JSON file.",
  );
  expect(button("Create")!.disabled).toBe(true);
  const content =
    JSON.stringify(
      {
        format: "dinkster-workflow",
        formatVersion: 1,
        lineage: "source",
        root: "g0",
        graphs: {
          g0: {
            id: "g0",
            name: "Root",
            nodes: {},
            links: {},
            nets: {},
            reroutes: {},
            nextOrdinal: 0,
          },
        },
        view: { graphs: { g0: { nodes: {} } } },
      },
      null,
      2,
    ) + "\n";
  await choose(content);
  expect(document.body.textContent).not.toContain(
    "Choose a valid Dinkster workflow JSON file.",
  );
  expect(button("Create")!.disabled).toBe(false);
  button("Create")!.click();
  await settle();
  expect(created).toEqual({
    filesFolder: "/configured/projects/workflow-project",
    defaultFilesFolder: true,
    startWith: { kind: "workflow", name: "Scene", content },
  });
});

it("renames an installation everywhere and keeps empty or refused saves in the shared dialog", async () => {
  let name = "Feature branch";
  let refused = true;
  let saves = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/supervisor/installations/name") {
        saves++;
        if (refused)
          return Response.json(
            { message: "Could not save this name." },
            { status: 503 },
          );
        name = (JSON.parse(init!.body as string) as { name: string }).name;
        return Response.json({ root: stable.root, name });
      }
      if (url.pathname === "/supervisor/status")
        return Response.json({ state: "ready", open: { ...stable, name } });
      if (url.pathname === "/supervisor/installations")
        return Response.json({ installations: [{ ...stable, name }, nightly] });
      if (url.pathname === "/supervisor/projects/default/installation")
        return Response.json({ root: stable.root });
      if (url.pathname === "/api/account")
        return Response.json({
          available: false,
          canStartSignIn: false,
          signInUnavailableReason: "account-unavailable",
          signedIn: false,
          profile: null,
          signIn: { state: "idle" },
        });
      if (url.pathname === "/api/projects")
        return Response.json({
          items: [project("default", "Default", hoursAgo(1))],
          cursor: null,
        });
      if (url.pathname === "/api/library")
        return Response.json({ records: [] });
      if (url.pathname.endsWith("/needs"))
        return Response.json({ packs: [], extra: [], unknown: [] });
      if (url.pathname.endsWith("/outputs"))
        return Response.json({ assets: [], cursor: null });
      if (url.pathname.endsWith("/usage") && url.pathname.startsWith("/api/"))
        return Response.json({ outputs: 0, bytes: 0 });
      return (
        installationFactsReply(input) ??
        Response.json({ sandboxPacks: false, available: true, detail: "" })
      );
    }),
  );
  render(() => <ProjectsPage shell={shell()} />, document.body);
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Feature branch"),
  );
  document
    .querySelector<HTMLButtonElement>(
      '[data-testid="projects-place-installations"]',
    )!
    .click();
  await vi.waitFor(() =>
    expect(
      document.querySelector('[aria-label="Installation actions"]'),
    ).not.toBeNull(),
  );
  document
    .querySelector<HTMLButtonElement>('[aria-label="Installation actions"]')!
    .click();
  expect(document.querySelector('[role="menuitem"]')?.textContent).toBe(
    "Rename",
  );
  menuItem("Rename")!.click();
  await settle();
  expect(document.querySelector("dialog")?.textContent).toContain(
    "Rename installation",
  );
  expect(button("Save")!.disabled).toBe(false);
  button("Save")!.click();
  await settle();
  expect(document.querySelector("dialog")).toBeNull();
  expect(saves).toBe(0);
  document
    .querySelector<HTMLButtonElement>('[aria-label="Installation actions"]')!
    .click();
  menuItem("Rename")!.click();
  await settle();
  const input = document.querySelector<HTMLInputElement>("dialog input")!;
  expect(input.value).toBe("Feature branch");
  const enter = async (value: string) => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    button("Save")!.click();
    await settle();
  };
  await enter("   ");
  expect(document.querySelector("dialog")?.textContent).toContain(
    "Enter a name.",
  );
  expect(name).toBe("Feature branch");
  await enter("  Nightly  ");
  expect(document.querySelector("dialog")?.textContent).toContain(
    "The engine reported an error.",
  );
  expect(input.value).toBe("  Nightly  ");
  refused = false;
  button("Save")!.click();
  await vi.waitFor(() => expect(document.querySelector("dialog")).toBeNull());
  expect(name).toBe("Nightly");
  expect(
    document.querySelector(".dinkster-projects-list")?.textContent,
  ).not.toContain("Feature branch");
  expect(
    document.querySelector(".installations-page-detail h2")?.textContent,
  ).toBe("Nightly");
  expect(
    document.querySelector('[data-testid="projects-engine-status"]')
      ?.textContent,
  ).toContain("Nightly");
  document
    .querySelector<HTMLButtonElement>(
      '[data-testid="projects-place-projects"]',
    )!
    .click();
  await vi.waitFor(() =>
    expect(
      document.querySelector(".dinkster-project-facts")?.textContent,
    ).toContain("Nightly"),
  );
  expect(
    document.querySelector(".dinkster-project-facts")?.textContent,
  ).not.toContain("Feature branch");
});

it("shares project discovery across page readers and returns every engine page", async () => {
  const connection = new DinksterConnection({
    id: asConnectionId("shared-projects"),
    baseUrl: "",
    clientId: "shared-projects",
  });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const list = vi
    .spyOn(connection, "listProjects")
    .mockImplementation(async (cursor) => {
      await pending;
      return cursor === undefined
        ? { items: [projects[0]!], cursor: "next" }
        : { items: [projects[1]!], cursor: null };
    });
  const first = processSource(connection).listProjects();
  const second = processSource(connection).listProjects();
  release();
  expect((await first).map(({ id }) => id)).toEqual(["p-bookshop", "p-film"]);
  expect(await second).toEqual(await first);
  expect(list).toHaveBeenCalledTimes(2);
});

it("offers the selected project window and account actions and omits unavailable entries", async () => {
  const selected = {
    ...projects[1]!,
    uid: "7b42c8d9-2f8b-4ce9-9d87-82fc78a31457",
  };
  const data = source([
    selected,
    ...projects.filter((entry) => entry.id !== selected.id),
  ]);
  const getProject = vi.fn(async (id: string) => ({ ...selected, id }));
  const connection = {
    principalGeneration: createCoreSignal(0),
    getProject,
    api: {
      identity: {
        account: async () => ({
          available: true,
          signedIn: false,
          canStartSignIn: true,
          signInUnavailableReason: null,
          profile: null,
          signIn: "idle" as const,
        }),
        accountProjects: async () => ({
          issuer: "https://identity.test",
          projects: [],
        }),
        linkAccountProject: vi.fn(),
      },
    },
  };
  const [available, setAvailable] = createSignal(true);
  const openWindow = vi.fn();
  const dispose = render(
    () => (
      <ProjectsView
        shell={{ ...shell(), selectedProjectId: () => selected.id }}
        source={data}
        accountConnection={available() ? connection : undefined}
        onOpenWindow={available() ? openWindow : undefined}
      />
    ),
    document.body,
  );
  try {
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    document
      .querySelector<HTMLButtonElement>('[aria-label="Project actions"]')!
      .click();
    expect(
      [...document.querySelectorAll('[role="menuitem"]')].map(
        (entry) => entry.textContent,
      ),
    ).toEqual(["Open in new window", "Rename", "Account link", "Delete"]);
    menuItem("Open in new window")!.click();
    expect(openWindow).toHaveBeenCalledWith(selected.id);
    document
      .querySelector<HTMLButtonElement>('[aria-label="Project actions"]')!
      .click();
    menuItem("Account link")!.click();
    await vi.waitFor(() =>
      expect(document.querySelector("dialog")?.textContent).toContain(
        "Film grain tests",
      ),
    );
    expect(document.querySelector("dialog")?.textContent).not.toContain(
      "Project:",
    );
    expect(getProject).toHaveBeenCalledWith(
      selected.id,
      expect.any(AbortSignal),
    );
    setAvailable(false);
    await settle();
    expect(document.querySelector("dialog")).toBeNull();
    document
      .querySelector<HTMLButtonElement>('[aria-label="Project actions"]')!
      .click();
    expect(menuItem("Open in new window")).toBeUndefined();
    expect(menuItem("Account link")).toBeUndefined();
    expect(menuItem("Rename")).toBeDefined();
    expect(menuItem("Delete")).toBeDefined();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    setAvailable(true);
    const other = [
      ...document.querySelectorAll<HTMLElement>("[data-project-selection]"),
    ].find((entry) => entry.textContent?.includes("Valley matte paintings"))!;
    other.click();
    await settle();
    document
      .querySelector<HTMLButtonElement>('[aria-label="Project actions"]')!
      .click();
    expect(menuItem("Open in new window")).toBeDefined();
    expect(menuItem("Account link")).toBeUndefined();
    menuItem("Open in new window")!.click();
    expect(openWindow).toHaveBeenLastCalledWith("p-valley");
  } finally {
    dispose();
  }
});

it("renames the selected project at the revision it read", async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  const data = source(projects);
  const renamed = vi.spyOn(data, "renameProject");
  render(() => <ProjectsView shell={shell()} source={data} />, document.body);
  await settle();
  document
    .querySelector<HTMLButtonElement>('[aria-label="Project actions"]')!
    .click();
  menuItem("Rename")!.click();
  await settle();
  expect(button("Save")!.disabled).toBe(false);
  button("Save")!.click();
  await settle();
  expect(document.querySelector("dialog")).toBeNull();
  expect(renamed).not.toHaveBeenCalled();
  document
    .querySelector<HTMLButtonElement>('[aria-label="Project actions"]')!
    .click();
  menuItem("Rename")!.click();
  await settle();
  document
    .querySelector("dialog form")!
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await settle();
  expect(document.querySelector("dialog")).toBeNull();
  expect(renamed).not.toHaveBeenCalled();
  document
    .querySelector<HTMLButtonElement>('[aria-label="Project actions"]')!
    .click();
  menuItem("Rename")!.click();
  await settle();
  const input = document.querySelector<HTMLInputElement>("dialog input")!;
  input.value = "Film grain";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  button("Save")!.click();
  await settle();
  expect(renamed).toHaveBeenCalledWith(
    expect.objectContaining({ id: "p-film", revision: 1 }),
    "Film grain",
  );
  expect(rows()).toContain("Film grain" + "Opened 2 hours ago");
});

it("keeps the Delete consequence and selected project after a refused deletion", async () => {
  const data = source(projects);
  data.deleteProject = async () => {
    throw new RequestFailure(
      "DELETE",
      "/api/projects/private-id",
      500,
      "DELETE /api/projects/private-id: HTTP 500",
    );
  };
  render(() => <ProjectsView shell={shell()} source={data} />, document.body);
  await settle();
  document
    .querySelector<HTMLButtonElement>('[aria-label="Project actions"]')!
    .click();
  menuItem("Delete")!.click();
  await settle();
  expect(document.activeElement).toBe(button("Cancel"));
  const consequence = document.querySelector(
    "dialog .dinkster-description",
  )!.textContent;
  button("Delete project")!.click();
  await settle();
  expect(
    document.querySelector("dialog .dinkster-description")?.textContent,
  ).toBe(consequence);
  expect(document.querySelector("dialog")?.textContent).toContain(
    "This project could not be deleted. Try again.",
  );
  expect(document.querySelector("dialog")?.textContent).not.toContain(
    "/api/projects/private-id",
  );
  expect(document.querySelector("h2")?.textContent).toBe("Film grain tests");
  button("Cancel")!.click();
  await settle();
  expect(document.querySelector("dialog")).toBeNull();
  expect(rows()).toHaveLength(3);
});

it("removes a project permanently, selects the next one and offers no Restore", async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  const old = {
    ...project("p-old", "Old storyboard", hoursAgo(24 * 40)),
    deleted: true,
    revision: 3,
    modified: new Date(NOW - 60_000).toISOString(),
  };
  const data = source([...projects, old]);
  data.unsavedWorkflows = async () => new Map([["p-valley", 1]]);
  const installations = data.installations;
  data.installations = async () => ({
    ...(await installations()),
    engine: "ready",
  });
  render(() => <ProjectsView shell={shell()} source={data} />, document.body);
  await settle();
  expect(rows()).toEqual([
    "Film grain testsOpened 2 hours ago",
    "Valley matte paintingsOpened yesterday - 1 unsaved workflow",
    "Bookshop dioramaNever opened",
  ]);
  expect(document.querySelector('[data-testid="deleted-projects"]')).toBeNull();

  document
    .querySelector<HTMLButtonElement>('[aria-label="Project actions"]')!
    .click();
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].map(
      (item) => item.textContent,
    ),
  ).toEqual(["Rename", "Delete"]);
  menuItem("Delete")!.click();
  await settle();
  expect(document.querySelector("dialog")?.textContent).toContain(
    "It is removed for good.",
  );
  button("Delete project")!.click();
  await settle();
  expect(rows().map((row) => row?.split(/Opened|Never opened/)[0])).toEqual([
    "Valley matte paintings",
    "Bookshop diorama",
  ]);
  expect(document.querySelector("h2")?.textContent).toBe(
    "Valley matte paintings",
  );
  expect(document.querySelector('[data-testid="deleted-projects"]')).toBeNull();
  expect(button("Restore")).toBeUndefined();
  expect(document.body.textContent).toContain('Deleted "Film grain tests".');

  data.projectRemoval = async (project) => ({
    project,
    workflows: 12,
    history: 340,
    runs: 2,
    folderRevision: 3,
    projectFoldersRevision: 8,
    folders: [
      {
        id: "input",
        path: "/valley/input",
        name: "Valley input",
        createdByProject: "owner",
        writable: true,
        available: true,
        usedBy: [],
        files: 14,
        bytes: 96,
        canDelete: true,
      },
      {
        id: "shared",
        path: "/shared",
        name: "Shared results",
        createdByProject: "owner",
        writable: true,
        available: true,
        usedBy: [{ id: "p-bookshop", name: "Bookshop diorama" }],
        files: 20,
        bytes: 100,
        canDelete: false,
      },
    ],
  });
  data.deleteProject = async () => ({
    deleted: true,
    folders: [
      { id: "input", path: "/valley/input", removed: false, remainingFiles: 3 },
    ],
  });
  const openDelete = async () => {
    document
      .querySelector<HTMLButtonElement>('[aria-label="Project actions"]')!
      .click();
    menuItem("Delete")!.click();
    await settle();
  };
  await openDelete();
  expect(document.querySelector("dialog")?.textContent).toContain(
    "2 runs are in progress. They are stopped.",
  );
  expect(document.querySelector("dialog")?.textContent).toContain(
    "1 workflow has unsaved changes. They are discarded.",
  );
  const toggle = () =>
    document.querySelector<HTMLButtonElement>('dialog [role="switch"]')!;
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  toggle().click();
  expect(document.querySelector("dialog")?.textContent).toContain(
    'Its folder "Valley input" and its 14 files',
  );
  expect(document.querySelector("dialog")?.textContent).toContain(
    '"Shared results" is also used by "Bookshop diorama". It is kept.',
  );
  button("Cancel")!.click();
  await settle();
  await openDelete();
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  toggle().click();
  button("Delete project and files")!.click();
  await settle();
  expect(rows()).toEqual(["Bookshop dioramaNever opened"]);
  expect(document.body.textContent).toContain(
    'Deleted "Valley matte paintings". 3 files could not be removed.',
  );
});

it("offers no Delete for the default project", async () => {
  render(
    () => (
      <ProjectsView
        shell={shell()}
        source={source([project("default", "Default", hoursAgo(1))])}
      />
    ),
    document.body,
  );
  await settle();
  document
    .querySelector<HTMLButtonElement>('[aria-label="Project actions"]')!
    .click();
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].map(
      (item) => item.textContent,
    ),
  ).toEqual(["Rename"]);
});

it("allows editing when installations cannot be read without choosing a run target", async () => {
  const [view, setView] = createSignal<ReturnType<ProjectsPageShell["view"]>>({
    kind: "projects",
    newProject: false,
  });
  const navigation: ProjectsPageShell = {
    ...shell(),
    view,
    showProjects: (options) =>
      setView({ kind: "projects", newProject: options?.newProject ?? false }),
  };
  const data = {
    ...source(projects),
    installations: async () =>
      Promise.reject(new Error("GET /supervisor/installations failed: 500")),
  };
  render(
    () => <ProjectsView shell={navigation} source={data} />,
    document.body,
  );
  await settle();
  expect(
    document.querySelector('[data-testid="projects-first-run"]'),
  ).toBeNull();
  const open = document.querySelector<HTMLButtonElement>(
    '[data-testid="projects-open"]',
  )!;
  expect(open.disabled).toBe(false);
  expect(open.getAttribute("aria-hidden")).toBeNull();
  expect(document.body.textContent).not.toContain("No installation");
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    "Could not read installations.Retry",
  );
  expect(navigation.openProject).not.toHaveBeenCalled();
  button("New")!.click();
  await settle();
  const choice = document.querySelector<HTMLButtonElement>(
    "#new-project-runs-on",
  )!;
  expect(choice.disabled).toBe(true);
  expect(choice.textContent).toBe("Choose before running");
});

it("offers setup without preventing opening projects before setup completes", async () => {
  let found: readonly PageInstallation[] = [];
  let settingUp = false;
  const navigation = shell();
  const data = {
    ...source(projects.slice(0, 2)),
    installations: async () => ({ all: found, settingUp }),
  };
  render(
    () => <ProjectsView shell={navigation} source={data} />,
    document.body,
  );
  await settle();
  for (const row of document.querySelectorAll<HTMLElement>(
    "[data-project-selection]",
  )) {
    row.click();
    await settle();
    expect(document.querySelector("h2")?.textContent).toBe(
      row.textContent?.split(/Opened|Never opened/)[0],
    );
    expect(document.querySelector('[data-testid="setup-form"]')).toBeNull();
    button("Set up Dinkster")!.click();
    await settle();
    expect(document.querySelector("dialog h2")?.textContent).toBe(
      "Set up Dinkster",
    );
    expect(document.querySelector('[data-testid="setup-form"]')).not.toBeNull();
    document
      .querySelector<HTMLButtonElement>('dialog button[aria-label="Close"]')!
      .click();
    await settle();
    expect(document.querySelector("dialog")).toBeNull();
    expect(
      document.querySelector<HTMLButtonElement>(
        '[data-testid="projects-open"]',
      )!.disabled,
    ).toBe(false);
    expect(
      document.querySelector('[aria-label="Project actions"]'),
    ).not.toBeNull();
  }
  found = [stable];
  settingUp = true;
  bumpRevision();
  await settle();
  expect(button("Set up Dinkster")).not.toBeUndefined();
  expect(
    document.querySelector<HTMLButtonElement>('[data-testid="projects-open"]')!
      .disabled,
  ).toBe(false);
  settingUp = false;
  bumpRevision();
  await settle();
  expect(document.querySelector('[data-testid="setup-form"]')).toBeNull();
  document
    .querySelector<HTMLButtonElement>('[data-testid="projects-open"]')!
    .click();
  expect(navigation.openProject).toHaveBeenCalledWith(
    "p-bookshop",
    stable,
    "Bookshop diorama",
  );
});

it.each([
  { registered: false, libraryUnavailable: false },
  { registered: true, libraryUnavailable: false },
  { registered: true, libraryUnavailable: true },
])(
  "keeps an empty library accessible before installation setup (%j)",
  async ({ registered, libraryUnavailable }) => {
    let found: readonly PageInstallation[] = registered ? [stable] : [];
    let settingUp = registered;
    const counted = vi.fn();
    const data = {
      ...source([]),
      listProjects: async () => {
        if (settingUp && libraryUnavailable)
          throw new Error("Library helper paused during setup");
        return [];
      },
      installations: async () => ({ all: found, settingUp }),
    };
    render(
      () => <ProjectsView shell={shell()} source={data} onCount={counted} />,
      document.body,
    );
    await settle();
    if (libraryUnavailable) {
      expect(
        document.querySelector('[data-testid="setup-form"]')?.textContent,
      ).toContain("NVIDIA graphics card build");
      expect(
        document.querySelector('[data-testid="setup-form"]')?.textContent,
      ).toContain("/install/nightly");
      expect(counted).not.toHaveBeenCalled();
    } else {
      expect(button("New")).not.toBeUndefined();
      expect(document.querySelector('[data-testid="setup-form"]')).toBeNull();
      expect(counted).toHaveBeenLastCalledWith(0);
    }
    expect(rows()).toEqual([]);
    found = [stable];
    settingUp = false;
    bumpRevision();
    await settle();
    expect(document.querySelector('[data-testid="setup-form"]')).toBeNull();
    expect(counted).toHaveBeenLastCalledWith(0);
  },
);

it("does not suggest opening a project to create workflows without an installation", async () => {
  render(
    () => (
      <ProjectsView
        shell={shell()}
        source={{
          ...source(projects),
          installations: async () => ({ all: [] }),
        }}
      />
    ),
    document.body,
  );
  await settle();
  expect(document.body.textContent).toContain("No workflows yet");
  expect(document.body.textContent).not.toContain(
    "Open the project to make one.",
  );
});

it("shares paged project discovery without a dismissed importer cancelling another reader", async () => {
  let release!: () => void;
  let held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requested: (string | null)[] = [];
  let current = project("current", "Current", hoursAgo(1));
  const older = project("older", "Older", hoursAgo(4), hoursAgo(3));
  const recent = project("recent", "Recent", hoursAgo(5), hoursAgo(2));
  const deleted = {
    ...project("deleted", "Deleted", hoursAgo(6)),
    deleted: true,
  };
  const connection = new DinksterConnection({
    id: asConnectionId("project-discovery"),
    baseUrl: "http://test",
    clientId: "project-discovery",
    fetchFn: async (url, init) => {
      if (init?.method === "PATCH") {
        current = {
          ...current,
          name: "Renamed",
          revision: current.revision + 1,
        };
        return Response.json({ project: current });
      }
      const cursor = new URL(url).searchParams.get("cursor");
      const items = cursor === null ? [current, older] : [recent, deleted];
      requested.push(cursor);
      await held;
      init?.signal?.throwIfAborted();
      return Response.json({ items, cursor: cursor === null ? "next" : null });
    },
  });
  const controller = new AbortController();
  const dismissed = readImportProjects(
    connection,
    current.id,
    controller.signal,
  )().catch((error: Error) => error);
  const all = processSource(connection).listProjects();
  const importing = readImportProjects(connection, current.id)();
  controller.abort();
  release();
  expect(await dismissed).toMatchObject({ name: "AbortError" });
  expect((await all).map(({ id }) => id)).toEqual([
    "current",
    "older",
    "recent",
    "deleted",
  ]);
  expect((await importing).map(({ id }) => id)).toEqual(["recent", "older"]);
  expect(requested).toEqual([null, "next"]);
  await processSource(connection).listProjects();
  expect(requested).toEqual([null, "next"]);
  const { invalidateProjectsStore } = await import(
    "../src/data-invalidation.js"
  );
  invalidateProjectsStore(connection);
  held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const beforeRename = processSource(connection).listProjects();
  await processSource(connection).renameProject(current, "Renamed");
  const afterRename = processSource(connection).listProjects();
  release();
  expect((await beforeRename)[0]?.name).toBe("Current");
  expect((await afterRename)[0]?.name).toBe("Renamed");
});

it("shows unlabeled workflows across library pages without including tagged non-workflows", async () => {
  const records = [
    {
      id: "w1",
      name: "Imported scene",
      mediaType: "application/x-dinkster-workflow+json",
      labels: [],
    },
    {
      id: "image",
      name: "Reference image",
      mediaType: "image/png",
      labels: ["workflow"],
    },
    {
      id: "w2",
      name: "Copied scene",
      mediaType: "application/x-dinkster-workflow+json",
      labels: ["favorite"],
    },
  ].map((record) => ({
    ...record,
    scope: "local",
    project: "p-film",
    digest: "blake3:1",
    created: 1,
    modified: 1,
    revision: 1,
  }));
  const connection = new DinksterConnection({
    id: asConnectionId("projects-test"),
    baseUrl: "http://test",
    clientId: "projects-test",
    fetchFn: async (url) => {
      const query = new URL(url).searchParams;
      const matching = records.filter(
        (record) =>
          record.project === query.get("project") &&
          (!query.has("label") ||
            record.labels.includes(query.get("label")!)) &&
          (!query.has("mediaType") ||
            record.mediaType === query.get("mediaType")),
      );
      const offset = Number(query.get("cursor") ?? 0);
      return new Response(
        JSON.stringify({
          records: matching.slice(offset, offset + 1),
          cursor: offset + 1 < matching.length ? String(offset + 1) : null,
        }),
      );
    },
  });
  render(
    () => (
      <ProjectsView
        shell={shell()}
        source={{
          ...source(projects),
          listWorkflows: processSource(connection).listWorkflows,
        }}
      />
    ),
    document.body,
  );
  await settle();
  await settle();
  expect(
    [...document.querySelectorAll(".dinkster-tile-name")].map(
      (name) => name.textContent,
    ),
  ).toEqual(["Imported scene", "Copied scene"]);
});

it("opens projects and workflow tiles without an installation while retaining read errors", async () => {
  const navigation = shell();
  const deleted = {
    ...project("p-old", "Old storyboard", hoursAgo(48)),
    deleted: true,
  };
  let finishInstallations!: (value: {
    all: readonly PageInstallation[];
  }) => void;
  let failBinding!: (error: Error) => void;
  const data = {
    ...source([...projects, deleted]),
    installations: () =>
      new Promise<{ all: readonly PageInstallation[] }>((resolve) => {
        finishInstallations = resolve;
      }),
    projectInstallation: () =>
      new Promise<{
        root: string | null;
        preferredEnvironmentId: string | null;
      }>((_resolve, reject) => {
        failBinding = reject;
      }),
    listWorkflows: async () => [
      {
        id: "w1",
        scope: "local",
        name: "Kitchen still life",
        digest: "blake3:1",
        mediaType: "application/x-dinkster-workflow+json",
        labels: ["workflow"],
        created: 1,
        modified: 1,
        revision: 1,
      },
    ],
  };
  render(
    () => <ProjectsView shell={navigation} source={data} />,
    document.body,
  );
  await settle();
  const runsOn = () =>
    [...document.querySelectorAll(".dinkster-project-fact")].find(
      (fact) => fact.querySelector("dt")?.textContent === "Runs on",
    )!;
  expect(runsOn().textContent).toContain("Reading...");
  expect(runsOn().textContent).not.toContain("No installation");
  finishInstallations({ all: [] });
  await settle();
  expect(runsOn().textContent).toContain("No installation");
  expect(runsOn().textContent).not.toContain("Reading...");
  expect(
    document.querySelector('[data-testid="projects-first-run"]'),
  ).toBeNull();
  expect(rows()).toHaveLength(3);
  expect(document.querySelector("h2")?.textContent).toBe("Film grain tests");
  expect(document.querySelector('[data-testid="setup-form"]')).toBeNull();
  expect(runsOn().textContent).toContain("Set up Dinkster");
  expect(
    document.querySelector<HTMLButtonElement>('[data-testid="projects-open"]')!
      .disabled,
  ).toBe(false);
  const tile = document.querySelector<HTMLButtonElement>(".dinkster-tile")!;
  expect(tile.disabled).toBe(false);
  tile.click();
  expect(navigation.openProject).toHaveBeenCalledWith(
    "p-film",
    undefined,
    "Film grain tests",
    "w1",
  );
  expect(button("Restore")).toBeUndefined();
  failBinding(new Error("Binding unavailable"));
  await settle();
  expect(runsOn().textContent).toContain("No installation");
  expect(runsOn().querySelector('[role="alert"]')).toBeNull();
  expect(tile.disabled).toBe(false);
});

it("keeps failed, empty and deleted-only project lists distinct without a detail message", async () => {
  let unavailable = true;
  let records: readonly LibraryProject[] = [];
  render(
    () => (
      <ProjectsView
        shell={shell()}
        source={{
          ...source([]),
          listProjects: async () => {
            if (unavailable) throw new Error("Project list unavailable");
            return records;
          },
        }}
      />
    ),
    document.body,
  );
  await settle();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not load projects",
  );
  expect(document.body.textContent).not.toContain("No projects yet");
  expect(
    document.querySelector(".dinkster-projects-detail")?.textContent?.trim(),
  ).toBe("");
  unavailable = false;
  button("Retry")!.click();
  await settle();
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(
    document.querySelector(".dinkster-projects-list")?.textContent,
  ).toContain("No projects yet");
  expect(
    document.querySelector(".dinkster-projects-detail")?.textContent?.trim(),
  ).toBe("");
  records = [{ ...projects[0]!, deleted: true }];
  bumpRevision();
  await settle();
  expect(document.body.textContent).not.toContain("Deleted projects");
  expect(document.body.textContent).toContain("No projects yet");
  expect(
    document.querySelector(".dinkster-projects-detail")?.textContent?.trim(),
  ).toBe("");
});

it("keeps selection working when the process cannot list workflows or outputs", async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  let unavailable = true;
  const data = {
    ...source(projects),
    listWorkflows: async () => {
      if (unavailable) throw new Error("GET /api/library failed: 404");
      return [];
    },
    listOutputs: async (id: string) => {
      if (unavailable)
        throw new Error(`GET /api/projects/${id}/outputs failed: 404`);
      return [];
    },
  };
  render(() => <ProjectsView shell={shell()} source={data} />, document.body);
  await settle();
  expect(document.body.textContent).toContain("Could not load workflows");
  expect(document.body.textContent).not.toContain("Latest outputs");
  expect(document.body.textContent).not.toContain("No workflows yet");
  expect(document.body.textContent).not.toContain("No outputs yet");
  [...document.querySelectorAll('[role="option"]')]
    .find((row) => row.textContent?.startsWith("Bookshop"))!
    .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await settle();
  expect(document.querySelector("h2")?.textContent).toBe("Bookshop diorama");
  expect(
    document.querySelector('[role="option"][aria-selected="true"]')
      ?.textContent,
  ).toContain("Bookshop diorama");
  unavailable = false;
  for (const retry of document.querySelectorAll<HTMLButtonElement>(
    '[aria-label="Retry"]',
  ))
    retry.click();
  await settle();
  expect(document.body.textContent).toContain("Could not load outputs");
  for (const retry of document.querySelectorAll<HTMLButtonElement>(
    '[aria-label="Retry"]',
  ))
    retry.click();
  await settle();
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.textContent).toContain("No workflows yet");
  expect(document.body.textContent).toContain("No outputs yet");
  unavailable = true;
  bumpRevision();
  await settle();
  expect(document.body.textContent).toContain("Could not load workflows");
  expect(document.body.textContent).toContain("Could not load outputs");
  expect(document.body.textContent).toContain("No workflows yet");
  expect(document.body.textContent).toContain("No outputs yet");
});

it("shows the Files parent with an output fallback and offers local folder reveal only when available", async () => {
  const folder = "/home/u/Dinkster/library/output";
  const parent = "/home/u/Dinkster/library";
  const withFolder = [
    { ...projects[1]!, folder, filesFolder: parent },
    { ...projects[0]!, folder: null },
  ];
  const data = source(withFolder);
  const opened = vi
    .spyOn(data, "openFolder")
    .mockRejectedValueOnce(new Error("POST failed: 404"));
  const facts = () =>
    document.querySelector('[aria-label="About this project"]')?.textContent ??
    "";
  const first = render(
    () => <ProjectsView shell={shell()} source={data} />,
    document.body,
  );
  await settle();
  expect(facts()).toContain("Files" + parent);
  expect(facts()).not.toContain(folder);
  const reveal = button("Show in folder")!;
  vi.spyOn(reveal, "getClientRects").mockReturnValue([
    new DOMRect(20, 20, 100, 24),
  ] as unknown as DOMRectList);
  vi.spyOn(reveal, "getBoundingClientRect").mockReturnValue(
    new DOMRect(20, 20, 100, 24),
  );
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
    600,
  );
  reveal.click();
  await settle();
  expect(opened).toHaveBeenCalledWith("p-film");
  expect(document.body.textContent).toContain(
    "The folder could not be opened on this computer.",
  );
  [...document.querySelectorAll('[role="option"]')]
    .find((row) => row.textContent?.startsWith("Bookshop"))!
    .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await settle();
  expect(facts()).not.toContain("Files");
  first();
  document.body.replaceChildren();
  render(
    () => (
      <ProjectsView
        shell={shell()}
        source={{
          ...source([{ ...projects[1]!, folder }]),
          installations: async () => ({ all: [stable], openFolder: false }),
        }}
      />
    ),
    document.body,
  );
  await settle();
  expect(facts()).toContain(folder);
  expect(button("Show in folder")).toBeUndefined();
});

it("dates a workflow tile from the record, which counts seconds", async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  const seconds = (NOW - 2 * 3600_000) / 1000;
  const workflow = {
    id: "w1",
    scope: "local",
    name: "Kitchen still life",
    digest: `blake3:${"a".repeat(64)}`,
    mediaType: "application/x-dinkster-workflow+json",
    labels: ["workflow"],
    created: seconds,
    modified: seconds,
    revision: 1,
  };
  render(
    () => (
      <ProjectsView
        shell={shell()}
        source={{ ...source(projects), listWorkflows: async () => [workflow] }}
      />
    ),
    document.body,
  );
  await settle();
  const tile = [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.startsWith("Kitchen still life"),
  );
  expect(tile?.textContent).toBe("Kitchen still life" + "2 hours ago");
});

it("draws a workflow tile from its saved document, and keeps the icon for one it cannot read", async () => {
  const record = (id: string, digest: string) => ({
    id,
    scope: "local",
    name: id,
    digest,
    mediaType: "application/x-dinkster-workflow+json",
    labels: ["workflow"],
    created: 1,
    modified: 1,
    revision: 1,
  });
  const saved = {
    format: "dinkster-workflow",
    formatVersion: 1,
    lineage: "l",
    root: "g0",
    graphs: {
      g0: {
        id: "g0",
        name: "root",
        nodes: {},
        links: {},
        nets: {},
        reroutes: {},
        nextOrdinal: 0,
      },
    },
    view: { graphs: { g0: { nodes: {} } } },
  } as unknown as import("@dinkster/core").WorkflowDocument;
  let failed = false;
  const originalFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes("/api/assets/")
        ? failed
          ? new Response("Unavailable", { status: 503 })
          : Response.json(saved)
        : originalFetch(input, init),
    ),
  );
  const data = {
    ...source(projects),
    listWorkflows: async () => [
      record("Readable", "blake3:read"),
      record("Unreadable", "blake3:gone"),
    ],
    workflowDocument: async (digest: string) =>
      digest === "blake3:read"
        ? processSource().workflowDocument(digest)
        : undefined,
  };
  render(() => <ProjectsView shell={shell()} source={data} />, document.body);
  await settle();
  await settle();
  const tile = (name: string) =>
    [...document.querySelectorAll("button.dinkster-tile")].find((b) =>
      b.textContent?.startsWith(name),
    )!;
  expect(
    tile("Readable").querySelector(".dinkster-tile-picture canvas"),
  ).not.toBeNull();
  expect(tile("Unreadable").querySelector("canvas")).toBeNull();
  expect(
    tile("Unreadable").querySelector(".dinkster-tile-empty svg"),
  ).not.toBeNull();
  failed = true;
  bumpRevision();
  await settle();
  expect(tile("Readable").querySelector("canvas")).not.toBeNull();
  const section = tile("Readable").closest(".dinkster-project-section")!;
  expect(section.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not load workflows",
  );
  failed = false;
  section.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
  await settle();
  expect(tile("Readable").querySelector("canvas")).not.toBeNull();
  expect(section.querySelector('[role="alert"]')).toBeNull();
});

it("keeps the project name and exact template choice through picker cancellation, then creates from that document", async () => {
  const documentFor = (pack: string) =>
    loadDocument({
      format: "dinkster-workflow",
      formatVersion: 1,
      lineage: pack,
      root: "g0",
      graphs: {
        g0: {
          id: "g0",
          name: "Root",
          nodes: {},
          links: {},
          nets: {},
          reroutes: {},
          nextOrdinal: 0,
        },
      },
      view: { graphs: { g0: { nodes: {} } } },
    }).document!;
  const entries: CollectionEntry[] = ["photos", "lines"].map((pack) => ({
    id: `${pack}/starter`,
    title: `${pack} starter`,
    ref: {
      kind: "local",
      pack,
      id: "starter",
      template: {
        pack,
        id: "starter",
        name: `${pack} starter`,
        digest: `sha256:${pack}`,
      },
      models: [],
    },
  }));
  let created: ProjectCreation | undefined;
  const data: ProjectsSource = {
    ...source(projects),
    templates: async () => ({
      entries,
      resolve: () => undefined,
      document: async (entry) =>
        documentFor(entry === entries[0] ? "photos" : "lines"),
    }),
    registerProject: async (id, name, creation) => {
      created = creation;
      return project(id, name, new Date(NOW).toISOString());
    },
  };
  render(
    () => (
      <ProjectsView
        shell={{
          ...shell(),
          view: () => ({ kind: "projects", newProject: true }),
        }}
        source={data}
      />
    ),
    document.body,
  );
  await settle();
  const name = document.querySelector<HTMLInputElement>("#new-project-name")!;
  name.value = "My template project";
  name.dispatchEvent(new Event("input", { bubbles: true }));
  document
    .querySelector<HTMLInputElement>('input[type="radio"][value="template"]')!
    .click();
  expect(document.body.textContent).toContain("No template selected");
  expect(button("Create")!.disabled).toBe(false);
  button("Create")!.click();
  await settle();
  expect(
    document.querySelector('[data-testid="new-project-template-missing"]')
      ?.textContent,
  ).toBe("Choose a template first.");
  expect(created).toBeUndefined();
  button("Choose")!.click();
  await settle();
  const tile = (title: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((row) =>
      row.textContent?.includes(title),
    )!;
  tile("lines starter").click();
  button("Use template")!.click();
  await settle();
  expect(
    document.querySelector('[data-testid="new-project-template-missing"]'),
  ).toBeNull();
  expect(
    document.querySelector<HTMLInputElement>("#new-project-name")!.value,
  ).toBe("My template project");
  expect(
    document.querySelector('[role="group"][aria-label="Template"]')
      ?.textContent,
  ).toContain("lines starter");
  expect(created).toBeUndefined();
  document
    .querySelector<HTMLButtonElement>(
      '[role="group"][aria-label="Template"] button',
    )!
    .click();
  await settle();
  tile("photos starter").click();
  const search = document.querySelector<HTMLInputElement>(
    'input[type="search"]',
  )!;
  search.value = "photos";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  search.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  await settle();
  expect(search.value).toBe("photos");
  expect(tile("photos starter")).toBe(document.activeElement);
  tile("photos starter").dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  await settle();
  expect(search.value).toBe("");
  expect(document.activeElement).toBe(search);
  expect(
    document.querySelector('[data-testid="project-template-picker"]'),
  ).not.toBeNull();
  document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  expect(
    document.querySelector('[role="group"][aria-label="Template"]')
      ?.textContent,
  ).toContain("lines starter");
  button("Create")!.click();
  await settle();
  expect(created?.startWith?.kind).toBe("workflow");
  expect(created?.startWith).toMatchObject({
    kind: "workflow",
    name: "lines starter",
  });
  expect(
    JSON.parse((created!.startWith as { content: string }).content).lineage,
  ).toBe("lines");
});

it("revokes a pending template choice when the feature turns off without creating a project", async () => {
  let enabled = true;
  let complete!: (document: WorkflowDocument | undefined) => void;
  const body = new Promise<WorkflowDocument | undefined>((resolve) => {
    complete = resolve;
  });
  let created = false;
  const entry: CollectionEntry = {
    id: "demo/starter",
    title: "Starter",
    ref: {
      kind: "local",
      pack: "demo",
      id: "starter",
      template: {
        pack: "demo",
        id: "starter",
        name: "Starter",
        digest: "sha256:starter",
      },
      models: [],
    },
  };
  const data: ProjectsSource = {
    ...source(projects),
    templates: async () =>
      enabled
        ? { entries: [entry], resolve: () => undefined, document: () => body }
        : undefined,
    registerProject: async (id, name) => {
      created = true;
      return project(id, name, new Date(NOW).toISOString());
    },
  };
  render(
    () => (
      <ProjectsView
        shell={{
          ...shell(),
          view: () => ({ kind: "projects", newProject: true }),
        }}
        source={data}
      />
    ),
    document.body,
  );
  await settle();
  document
    .querySelector<HTMLInputElement>('input[type="radio"][value="template"]')!
    .click();
  button("Choose")!.click();
  await settle();
  button("Use template")!.click();
  button("Use template")!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  expect(
    document.querySelector('[data-testid="project-template-picker"]'),
  ).not.toBeNull();
  enabled = false;
  bumpRevision();
  await settle();
  complete(
    loadDocument({
      format: "dinkster-workflow",
      formatVersion: 1,
      lineage: "revoked",
      root: "g0",
      graphs: {
        g0: {
          id: "g0",
          name: "Root",
          nodes: {},
          links: {},
          nets: {},
          reroutes: {},
          nextOrdinal: 0,
        },
      },
      view: { graphs: { g0: { nodes: {} } } },
    }).document,
  );
  await settle();
  expect(
    document.querySelector('[data-testid="project-template-picker"]'),
  ).toBeNull();
  expect(
    document.querySelector('input[type="radio"][value="template"]'),
  ).toBeNull();
  expect(document.body.textContent).not.toContain("Starter");
  expect(created).toBe(false);
});

it.each(["stop", "restart"] as const)(
  "%s targets only the selected open engine once, rereads ambiguous replies and retains failure details in Log",
  async (operation) => {
    const label = operation === "stop" ? "Stop" : "Restart engine";
    const failure =
      operation === "stop"
        ? "Could not confirm that the engine stopped."
        : "Could not confirm that the engine restarted.";
    let engine: EngineState = "starting";
    let sandboxPacks = operation === "stop";
    let runningSandbox = false;
    let posts = 0;
    let finish: (response: Response) => void = () => {};
    let reply = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      if (String(input) === `/supervisor/engine/${operation}`) {
        expect(init?.method).toBe("POST");
        expect(init?.body).toBeUndefined();
        posts++;
        return reply;
      }
      if (String(input).includes("/installations/history?"))
        return Response.json({
          current: 2,
          history: [
            {
              id: 1,
              generation: 1,
              kind: "activation",
              reason: "update",
              timestamp: "2026-11-20T12:00:00Z",
              snapshot: { engine: { version: "0.1" } },
            },
            {
              id: 2,
              generation: 2,
              kind: "activation",
              reason: "update",
              timestamp: "2026-11-21T12:00:00Z",
              snapshot: { engine: { version: "0.2" } },
            },
          ],
        });
      if (init?.method === "PUT")
        sandboxPacks = JSON.parse(String(init.body)).sandboxPacks;
      if (String(input).includes("/installations/facts?"))
        return Response.json({
          root: stable.root,
          host: { kind: "local" },
          current: 1,
          build: { version: "0.0.19", variant: "linux-cpu", label: "CPU only" },
          engines: [
            {
              name: stable.engine,
              state: engine,
              sandboxPacks: runningSandbox,
            },
          ],
        });
      return (
        installationFactsReply(input) ??
        Response.json({ sandboxPacks, available: true, detail: "" })
      );
    });
    const changes: EngineState[] = [];
    const dispose = render(
      () => (
        <InstallationsView
          source={{
            installations: async () => ({
              all: [stable, nightly],
              open: stable,
              engine,
            }),
          }}
          onEngine={(status) => {
            if (status.state) changes.push(status.state);
          }}
        />
      ),
      document.body,
    );
    try {
      await settle();
      if (operation === "restart") {
        expect(button(label)).toBeUndefined();
        document.querySelector<HTMLButtonElement>('[role="switch"]')!.click();
        await settle();
        expect(
          document
            .querySelector('[role="switch"]')
            ?.getAttribute("aria-checked"),
        ).toBe("true");
        document
          .querySelector<HTMLButtonElement>(".dinkster-toast button")!
          .click();
      }
      expect(document.body.textContent).toContain(
        "Changes apply when the engine restarts.",
      );
      expect(button(label)!.disabled).toBe(false);
      document
        .querySelectorAll<HTMLElement>("[data-project-selection]")[1]!
        .click();
      expect(button(label)).toBeUndefined();
      document
        .querySelectorAll<HTMLElement>("[data-project-selection]")[0]!
        .click();
      await settle();
      expect(button("Restore")).toBeDefined();
      const engineAction = button(label)!;
      engineAction.click();
      engineAction.click();
      expect(posts).toBe(1);
      expect(button("Stop")).toBeUndefined();
      expect(button("Restart engine")?.disabled).toBe(true);
      expect(
        document.querySelector('button[aria-label="Installation actions"]'),
      ).toBeNull();
      expect(button("Restore")).toBeUndefined();
      engine = "ready";
      finish(
        Response.json(
          { message: "DISTINCTIVE_STOP_RAW_DETAIL" },
          { status: 503 },
        ),
      );
      await settle();
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        failure,
      );
      expect(document.body.textContent).not.toContain(
        "DISTINCTIVE_STOP_RAW_DETAIL",
      );
      expect(changes.at(-1)).toBe("ready");
      expect(button("Stop")!.disabled).toBe(false);
      expect(button("Restore")).toBeDefined();
      const failures: RequestFailure[] = [];
      subscribeRequestFailures((failure) => failures.push(failure), true)();
      expect(
        failures.some(
          (failure) =>
            failure.path === `/supervisor/engine/${operation}` &&
            failure.serverMessage === "DISTINCTIVE_STOP_RAW_DETAIL",
        ),
      ).toBe(true);
      reply = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      button(label)!.click();
      runningSandbox = sandboxPacks;
      engine = operation === "stop" ? "stopped" : "starting";
      finish(Response.json({ state: engine }));
      await settle();
      expect(posts).toBe(2);
      if (operation === "stop") {
        expect(button("Stop")).toBeUndefined();
        expect(button("Restart engine")).toBeUndefined();
      }
      expect(document.querySelector('[role="alert"]')).toBeNull();
      expect(
        document.querySelector(".dinkster-project-header p")?.textContent,
      ).toBe(operation === "stop" ? "Stopped" : "Starting");
      expect(
        [...document.querySelectorAll(".dinkster-toast")]
          .map((toast) => toast.textContent)
          .filter(Boolean),
      ).toEqual([
        operation === "stop" ? "Engine stopped" : "Engine restarting",
      ]);
      expect(changes.at(-1)).toBe(engine);
      if (operation === "restart") {
        expect(button(label)).toBeUndefined();
        document.querySelector<HTMLButtonElement>('[role="switch"]')!.click();
        await settle();
        expect(button(label)!.disabled).toBe(false);
      }
    } finally {
      dispose();
    }
  },
);

const dialogButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("dialog button")].find(
    (b) => b.textContent === label,
  );

it.each(["found", "unconfirmed"] as const)(
  "restores only the shown replacement and follows a lost-reply job the page %s",
  async (discovery) => {
    vi.useFakeTimers();
    let job: Record<string, unknown> | null = null;
    let discoverable = false;
    let posts = 0;
    let restored = false;
    const approved: unknown[] = [];
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const root = url.searchParams.get("root")!;
      if (url.pathname.endsWith("/active"))
        return Response.json({
          activeJob: restored
            ? {
                id: "newer-job",
                root: nightly.root,
                operation: "update",
                state: "running",
              }
            : discoverable
              ? job
              : null,
        });
      if (url.pathname.includes("/jobs/")) {
        if (url.pathname.endsWith("/newer-job"))
          return Response.json({
            id: "newer-job",
            root: nightly.root,
            operation: "update",
            state: "running",
          });
        if (init?.method === "DELETE") job = { ...job, state: "cancelling" };
        return Response.json(job);
      }
      if (url.pathname.endsWith("/usage"))
        return Response.json({ root, projects: 23 });
      if (url.pathname.endsWith("/restore")) {
        if (init?.method === "POST") {
          posts++;
          approved.push(JSON.parse(String(init.body)));
          job = {
            id: "restore-stable",
            root: stable.root,
            operation: "restore",
            state: "running",
            progress: {
              stage: "downloading",
              completed: 21,
              total: 50,
              unit: "bytes",
            },
            error: null,
            installation: null,
          };
          throw new Error("Lost start reply");
        }
        expect(root).toBe(stable.root);
        expect(url.searchParams.get("entry")).toBe("17");
        return Response.json({
          plan: {
            root,
            entry: 17,
            exact: false,
            missing: ["old wheel"],
            alternatives: [
              {
                planId: "approved-stable-17",
                approval: "a-1.8",
                snapshot: { engine: { version: "1.8" } },
                substitutions: [
                  { field: "engine", before: "1.7", after: "1.8" },
                ],
              },
            ],
          },
          activeJob: job,
        });
      }
      if (url.pathname.endsWith("/history"))
        return Response.json({
          current: restored ? 3 : 2,
          history: [
            {
              id: 17,
              generation: 1,
              kind: "activation",
              reason: "setup",
              timestamp: "2026-11-01T00:00:00Z",
              snapshot: { engine: { version: "1.7" } },
            },
            {
              id: 24,
              generation: 2,
              kind: "activation",
              reason: "update",
              timestamp: "2026-11-02T00:00:00Z",
              snapshot: { engine: { version: "2.0" } },
            },
          ],
        });
      if (url.pathname.endsWith("/facts") && root === stable.root)
        return Response.json({
          host: { kind: "local" },
          build: {
            version: restored ? "1.7-restored" : "2.0",
            variant: "linux-cpu",
            label: "CPU only",
          },
        });
      return (
        installationFactsReply(input) ??
        Response.json({ sandboxPacks: false, available: true, detail: "" })
      );
    });
    const dispose = render(
      () => (
        <InstallationsView
          source={{
            readRevision: testRevision,
            installations: async () => ({
              all: [stable, nightly],
              engine: "stopped",
            }),
          }}
        />
      ),
      document.body,
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      button("Restore")!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(posts).toBe(0);
      const dialog = () => document.querySelector("dialog");
      expect(dialog()!.querySelector("h2")!.textContent).toMatch(
        /^Restore to .*2026/,
      );
      expect(dialog()!.textContent).toContain(
        "Changes the software in Stable, used by 23 projects.",
      );
      expect(dialog()!.textContent).not.toContain(stable.root);
      // The recorded 1.7 is gone; the only replacement is shown as plain text and is what Restore approves.
      const cells = [...dialog()!.querySelectorAll("tbody td")].map(
        (cell) => cell.textContent,
      );
      expect(cells).toEqual([
        "Dinkster1.7 is no longer available",
        "2.0",
        "1.8",
      ]);
      expect(dialog()!.querySelector('[role="combobox"]')).toBeNull();
      dialogButton("Restore")!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(approved).toEqual([{ planId: "approved-stable-17" }]);
      expect(dialogButton("Restore")!.disabled).toBe(true);
      dialogButton("Restore")!.click();
      expect(posts).toBe(1);
      if (discovery === "found") {
        discoverable = true;
        await vi.advanceTimersByTimeAsync(750);
        expect(dialog()).toBeNull();
      } else {
        await vi.advanceTimersByTimeAsync(6000);
        expect(dialog()!.textContent).toContain(
          "Could not confirm that the restore started. This is the installation as it is now.",
        );
        expect(dialog()!.textContent).not.toContain("did not start");
        expect(dialog()!.querySelectorAll('[role="alert"]')).toHaveLength(1);
        expect(dialogButton("Restore")!.disabled).toBe(true);
        dialog()!.close();
        await vi.advanceTimersByTimeAsync(0);
        discoverable = true;
        button("Retry")!.click();
        await vi.advanceTimersByTimeAsync(750);
      }
      const selections = () => [
        ...document.querySelectorAll<HTMLElement>("[data-project-selection]"),
      ];
      expect(selections()[0]!.textContent).toContain("Restoring - 42%");
      selections()[1]!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(
        selections()[1]!.closest('[role="row"]')!.getAttribute("aria-selected"),
      ).toBe("true");
      expect(
        document
          .querySelector('[role="progressbar"]')
          ?.getAttribute("aria-valuenow"),
      ).toBe("0.42");
      button("Cancel")!.focus();
      button("Cancel")!.click();
      await vi.waitFor(() =>
        expect(document.activeElement).toBe(selections()[0]),
      );
      expect(selections()[0]!.textContent).toContain("Cancelling restore");
      expect(button("Cancel")).toBeUndefined();
      expect(
        selections()[1]!.closest('[role="row"]')!.getAttribute("aria-selected"),
      ).toBe("true");
      job = Object.assign({}, job, { state: "completed", error: null });
      restored = true;
      await vi.advanceTimersByTimeAsync(750);
      expect(selections()[0]!.textContent).not.toContain("Restore completed");
      expect([...document.querySelectorAll(".dinkster-toast")].map((toast) => toast.textContent).filter(Boolean)).toEqual(["Stable restored"]);
      selections()[0]!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(document.body.textContent).toContain("1.7-restored");
      expect(posts).toBe(1);
    } finally {
      dispose();
    }
  },
);

it("names each changed piece and restores the replacement chosen where the replacements differ", async () => {
  const snapshot = (
    dinkster: string,
    wheels: readonly string[],
    packs: Record<string, string>,
    python = "3.12.4",
  ) => ({
    engine: { version: dinkster },
    metadata: {
      "installed-wheels.json": JSON.stringify({
        wheels: wheels.map((filename) => ({ filename })),
      }),
      "base-manifest.json": JSON.stringify({ python }),
      "dinkster.lock": JSON.stringify({
        packs: Object.entries(packs).map(([pack, version]) => ({
          pack,
          version,
        })),
      }),
    },
  });
  const now = snapshot(
    "2.0",
    [
      "dinkster_frontend-0.9.0-py3-none-any.whl",
      "torch-2.8.0-cp312-linux.whl",
      "numpy-2.1.0-cp312.whl",
      "pillow-11.0.0-cp312.whl",
      "dinkster_flux-0.5.0-py3-none-any.whl",
    ],
    { "dinkster-flux": "0.5.0", "dinkster-audio-models": "0.2.0" },
  );
  const recorded = snapshot("1.8", [], { "dinkster-flux": "0.3.0" });
  const replacement = (dinkster: string, flux: string) =>
    snapshot(
      dinkster,
      [
        "dinkster_frontend-0.9.0-py3-none-any.whl",
        "torch-2.8.0-cp312-linux.whl",
        "numpy-2.0.0-cp312.whl",
        "pillow-10.0.0-cp312.whl",
        `dinkster_flux-${flux}-py3-none-any.whl`,
      ],
      { "dinkster-flux": flux, "dinkster-audio-models": "0.2.0" },
    );
  const approved: unknown[] = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/restore")) {
      if (init?.method === "POST") {
        approved.push(JSON.parse(String(init.body)));
        return Response.json(
          { error: "setup-active", message: "Busy." },
          { status: 409 },
        );
      }
      return Response.json({
        plan: {
          root: stable.root,
          entry: 19,
          exact: false,
          missing: [],
          alternatives: [
            {
              planId: "with-1.10",
              approval: "b",
              snapshot: replacement("1.10", "0.4.0"),
            },
            {
              planId: "with-1.9",
              approval: "a",
              snapshot: replacement("1.9", "0.3.5"),
            },
          ],
        },
        activeJob: null,
      });
    }
    if (url.pathname.endsWith("/history"))
      return Response.json({
        current: 5,
        history: [
          {
            id: 19,
            generation: 2,
            reason: "setup",
            timestamp: "2026-11-01T00:00:00Z",
            snapshot: recorded,
          },
          {
            id: 20,
            generation: 5,
            reason: "update",
            timestamp: "2026-11-03T00:00:00Z",
            snapshot: now,
          },
        ],
      });
    return (
      installationFactsReply(input) ??
      Response.json({ sandboxPacks: false, available: true, detail: "" })
    );
  });
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          readRevision: testRevision,
          installations: async () => ({ all: [stable], engine: "stopped" }),
        }}
      />
    ),
    document.body,
  );
  const rows = () =>
    [...document.querySelectorAll("dialog tbody tr")].map((row) =>
      [...row.querySelectorAll("td")].map((cell) => cell.textContent),
    );
  try {
    await settle();
    button("Restore")!.click();
    await settle();
    // Unchanged pieces are left out; options follow version order, not the plan's, and the first is chosen.
    expect(rows()).toEqual([
      ["Dinkster1.8 is no longer available", "2.0", "1.9"],
      ["Flux pack0.3.0 is no longer available", "0.5.0", "0.3.5"],
      ["Other Python packages", "", "2 packages change"],
    ]);
    const choice = document.querySelector<HTMLElement>(
      'dialog [role="combobox"]',
    )!;
    expect(choice.getAttribute("aria-label")).toBe("Dinkster after restore");
    choice.click();
    await settle();
    expect(
      [...document.querySelectorAll('[role="option"]')].map(
        (option) => option.textContent,
      ),
    ).toEqual(["1.9", "1.10"]);
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((option) => option.textContent === "1.10")!
      .click();
    await settle();
    expect(rows()[1]).toEqual([
      "Flux pack0.3.0 is no longer available",
      "0.5.0",
      "0.4.0",
    ]);
    dialogButton("Restore")!.click();
    await settle();
    await settle();
    expect(approved).toEqual([{ planId: "with-1.10" }]);
    expect(document.querySelector("dialog")!.textContent).toContain(
      "The restore did not start.",
    );
  } finally {
    dispose();
  }
});

it("shows one message at a time: a failed or empty check, then what a restore does after a refused start", async () => {
  let mode: "error" | "empty" | "available" = "error";
  let approval = "first";
  let posts = 0;
  let checkRead: Promise<void> | undefined;
  let finishCheck = () => {};
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/restore")) {
      if (init?.method === "POST") {
        posts++;
        return Response.json(
          { error: "plan-changed", message: "Review a new plan." },
          { status: 409 },
        );
      }
      if (checkRead) await checkRead;
      if (mode === "error")
        return Response.json(
          { error: "restore-unavailable", message: "History cannot be read." },
          { status: 503 },
        );
      return Response.json({
        plan: {
          root: stable.root,
          entry: 19,
          exact: mode === "available",
          missing: [],
          alternatives:
            mode === "empty"
              ? []
              : [
                  {
                    planId: `plan-${posts}`,
                    approval,
                    snapshot: { engine: { version: "1.9" } },
                    substitutions: [],
                  },
                ],
        },
        activeJob: null,
      });
    }
    if (url.pathname.endsWith("/history"))
      return Response.json({
        current: 5,
        history: [
          {
            id: 19,
            generation: 2,
            reason: "setup",
            timestamp: "2026-11-01T00:00:00Z",
            snapshot: { engine: { version: "1.9" } },
          },
          {
            id: 20,
            generation: 5,
            reason: "update",
            timestamp: "2026-11-03T00:00:00Z",
            snapshot: { engine: { version: "2.0" } },
          },
        ],
      });
    return (
      installationFactsReply(input) ??
      Response.json({ sandboxPacks: false, available: true, detail: "" })
    );
  });
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          readRevision: testRevision,
          installations: async () => ({ all: [stable], engine: "stopped" }),
        }}
      />
    ),
    document.body,
  );
  const dialog = () => document.querySelector("dialog")!;
  const messages = () =>
    [...dialog().querySelectorAll('[role="alert"], [role="status"]')].map(
      (element) => element.textContent,
    );
  const table = () =>
    [...dialog().querySelectorAll("tbody td")].map((cell) => cell.textContent);
  try {
    await settle();
    button("Restore")!.click();
    await settle();
    expect(messages()).toEqual(["Could not check what can be restored. Retry"]);
    expect(dialog().textContent).not.toContain("History cannot be read.");
    expect(dialogButton("Restore")!.disabled).toBe(true);
    mode = "empty";
    dialogButton("Retry")!.click();
    await settle();
    expect(dialog().textContent).toContain("Nothing can be restored.");
    expect(dialogButton("Restore")).toBeUndefined();
    expect(dialogButton("Cancel")).toBeDefined();
    dialog().close();
    await settle();
    mode = "available";
    button("Restore")!.click();
    await settle();
    expect(table()).toEqual(["Dinkster", "2.0", "1.9"]);
    expect(dialogButton("Restore")!.disabled).toBe(false);
    // A refused start with an unchanged check: the restore did not start.
    dialogButton("Restore")!.click();
    await settle();
    await settle();
    expect(posts).toBe(1);
    expect(messages()).toEqual([
      "The restore did not start. This is the installation as it is now.",
    ]);
    expect(dialog().textContent).not.toContain("Review a new plan.");
    expect(dialogButton("Restore")!.disabled).toBe(false);
    // A refused start whose check now differs; the table stays until the new check arrives.
    approval = "second";
    checkRead = new Promise<void>((resolve) => {
      finishCheck = resolve;
    });
    dialogButton("Restore")!.click();
    await settle();
    await settle();
    expect(posts).toBe(2);
    expect(table()).toEqual(["Dinkster", "2.0", "1.9"]);
    expect(messages()).toEqual([]);
    expect(dialogButton("Restore")!.disabled).toBe(true);
    finishCheck();
    await settle();
    await settle();
    expect(messages()).toEqual([
      "The installation changed. This is what a restore does now.",
    ]);
    expect(dialogButton("Restore")!.disabled).toBe(false);
    // A failed check keeps the last table and shows only its failure.
    checkRead = undefined;
    mode = "error";
    dialogButton("Restore")!.click();
    await settle();
    await settle();
    expect(posts).toBe(3);
    expect(messages()).toEqual(["Could not check what can be restored. Retry"]);
    expect(table()).toEqual(["Dinkster", "2.0", "1.9"]);
    expect(dialogButton("Restore")!.disabled).toBe(true);
    mode = "available";
    dialogButton("Retry")!.click();
    await settle();
    expect(messages()).toEqual([]);
    expect(dialogButton("Restore")!.disabled).toBe(false);
    // A refused start whose new check offers nothing shows only that nothing can be restored.
    approval = "third";
    mode = "empty";
    dialogButton("Restore")!.click();
    await settle();
    await settle();
    expect(posts).toBe(4);
    expect(messages()).toEqual([
      "Nothing can be restored. Some recorded software is no longer available and nothing can replace it.",
    ]);
    expect(dialogButton("Restore")).toBeUndefined();
  } finally {
    finishCheck();
    dispose();
  }
});

it.each([
  ["update", "Update", "Updating", undefined, "Update completed"],
  ["repair", "Repair", "Repairing", undefined, "Repair completed"],
  ["check", "Check", "Checking", "clean", "Check completed - no changes found"],
  ["check", "Check", "Checking", "drift", "Check completed - changes found"],
  [
    "cleanup",
    "Clean up old versions",
    "Cleaning up old versions",
    "complete",
    "Old-version cleanup completed",
  ],
  [
    "cleanup",
    "Clean up old versions",
    "Cleaning up old versions",
    "deferred",
    "Cleanup deferred - some old versions remain",
  ],
  [
    "cleanup",
    "Clean up old versions",
    "Cleaning up old versions",
    "disabled",
    "Old-version cleanup is disabled",
  ],
  [
    "cleanup",
    "Clean up old versions",
    "Cleaning up old versions",
    "coalesced",
    "Old-version cleanup is already running",
  ],
  [
    "cleanup",
    "Clean up old versions",
    "Cleaning up old versions",
    undefined,
    "Cleanup completed - result not known",
  ],
] as const)(
  "keeps %s on its retained target through selection and cancellation (%s, %s, %s)",
  async (operation, label, running, result, outcome) => {
    vi.useFakeTimers();
    let finishReview: (response: Response) => void = () => {};
    const review = new Promise<Response>((resolve) => {
      finishReview = resolve;
    });
    let job: Record<string, unknown> | null = null;
    let posts = 0;
    let deletes = 0;
    let reads = 0;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("/active"))
        return Response.json({ activeJob: job });
      if (url.pathname.endsWith(`/${operation}`)) {
        if (init?.method !== "POST") {
          reads++;
          expect(url.searchParams.get("root")).toBe(stable.root);
          return review;
        }
        posts++;
        expect(JSON.parse(String(init.body))).toEqual({
          planId: `stable-${operation}`,
        });
        job = {
          id: "stable-work",
          root: stable.root,
          operation,
          state: "running",
          error: null,
          progress: { stage: "work", completed: 13, total: 40, unit: "items" },
        };
        return Response.json(job);
      }
      if (url.pathname.endsWith("/jobs/stable-work")) {
        if (init?.method === "DELETE") {
          deletes++;
          job = { ...job, state: "cancelling" };
        }
        return Response.json(job);
      }
      if (
        url.pathname.endsWith("/facts") &&
        url.searchParams.get("root") === stable.root &&
        job?.state === "completed"
      ) {
        return Response.json({
          host: { kind: "local" },
          build: {
            version: "2.4-refreshed",
            variant: "linux-cpu",
            label: "CPU only",
          },
        });
      }
      return (
        installationFactsReply(input) ??
        Response.json({ sandboxPacks: false, available: true, detail: "" })
      );
    });
    const selections = () => [
      ...document.querySelectorAll<HTMLElement>("[data-project-selection]"),
    ];
    const menu = () =>
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Installation actions"]',
        )!
        .click();
    const item = (name: string) =>
      [
        ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ].find((row) => row.textContent === name)!;
    const dispose = render(
      () => (
        <InstallationsView
          source={{
            readRevision: testRevision,
            installations: async () => ({
              all: [stable, nightly],
              engine: "stopped",
            }),
          }}
        />
      ),
      document.body,
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      menu();
      item(label).click();
      await vi.advanceTimersByTimeAsync(0);
      expect(posts).toBe(0);
      selections()[1]!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(
        document.querySelector('button[aria-label="Installation actions"]'),
      ).toBeNull();
      expect(reads).toBe(1);
      finishReview(
        Response.json({
          plan: { id: `stable-${operation}`, root: stable.root, ...(operation === "update" ? {
            sourceChannel: "stable", channel: "nightly", stale: false, refusal: null,
            components: [{kind: "editor", current: {version: "2"}, target: {version: "1"}, changed: true}],
            downgrade: true, impact: { projects: [{name: "Film", fallback: true}] },
          } : operation === "repair" ? { version: "2.3", approval: "reviewed" } : {}) },
          activeJob: null,
        }),
      );
      await vi.advanceTimersByTimeAsync(0);
      if (operation === "repair") {
        expect(posts).toBe(0);
        expect(document.body.textContent).toContain("Rebuild version 2.3");
        button("Repair")!.click();
        await vi.advanceTimersByTimeAsync(0);
      }
      if (operation === "update") {
        expect(posts).toBe(0);
        expect(document.body.textContent).toContain("Film (no local preference)");
        expect(document.body.textContent).toContain("installs older software");
        button("Switch channel and update")!.click();
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(posts).toBe(1);
      expect(selections()[0]!.textContent).toContain(`${running} - 33%`);
      expect(
        selections()[1]!.closest('[role="row"]')!.getAttribute("aria-selected"),
      ).toBe("true");
      expect(
        document
          .querySelector('[role="progressbar"]')
          ?.getAttribute("aria-valuenow"),
      ).toBe("0.325");
      button("Cancel")!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(deletes).toBe(1);
      expect(button("Cancel")).toBeUndefined();
      selections()[0]!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(
        document.querySelector(".projects-page-detail")?.textContent,
      ).not.toContain("2.4-refreshed");
      job = Object.assign({}, job, {
        state: "completed",
        result: result ? { status: result } : undefined,
      });
      await vi.advanceTimersByTimeAsync(750);
      if (operation === "update") expect(selections()[0]!.textContent).not.toContain(outcome);
      else expect(selections()[0]!.textContent).toContain(outcome);
      expect(
        [...document.querySelectorAll(".dinkster-toast")]
          .map((toast) => toast.textContent)
          .filter(Boolean),
      ).toEqual([operation === "update" ? "Stable updated" : `${stable.root}: ${outcome}`]);
      expect(
        document.querySelector(".projects-page-detail")?.textContent,
      ).toContain("2.4-refreshed");
      expect(posts).toBe(1);
    } finally {
      dispose();
    }
  },
);

it("checks Move destinations before starting and follows the original row through cancellation and completed relocation", async () => {
  vi.useFakeTimers();
  let plans = 0;
  let starts = 0;
  let deletes = 0;
  let relocated = false;
  let job: Record<string, unknown> | null = null;
  const destination = "/mnt/fast/Stable";
  let finishStart: (response: Response) => void = () => {};
  const reply = new Promise<Response>((resolve) => {
    finishStart = resolve;
  });
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/active"))
      return Response.json({ activeJob: job });
    if (url.pathname.endsWith("/move/plan")) {
      expect(JSON.parse(String(init?.body))).toEqual({
        root: stable.root,
        destination,
      });
      plans++;
      return Response.json({
        plan: {
          id: `move-${plans}`,
          root: stable.root,
          destination,
          refusal:
            plans === 1
              ? { code: "destination-exists", detail: "PRIVATE_MOVE_PATH" }
              : null,
        },
        activeJob: null,
      });
    }
    if (url.pathname.endsWith("/move")) {
      starts++;
      expect(JSON.parse(String(init?.body))).toEqual({
        planId: `move-${plans}`,
      });
      if (starts === 1)
        return Response.json(
          {
            error: "insufficient-space",
            refusal: { code: "insufficient-space", neededBytes: 4096 },
          },
          { status: 409 },
        );
      return reply;
    }
    if (url.pathname.endsWith("/jobs/moving-stable")) {
      if (init?.method === "DELETE") {
        deletes++;
        job = { ...job, state: "cancelling" };
      }
      return Response.json(job);
    }
    if (url.searchParams.has("destination"))
      return Response.json({
        destination: url.searchParams.get("destination"),
        freeBytes: null,
      });
    if (url.pathname.endsWith("/folders/places"))
      return Response.json({ places: [] });
    return (
      installationFactsReply(input) ??
      Response.json({ sandboxPacks: false, available: true, detail: "" })
    );
  });
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          readRevision: testRevision,
          installations: async () => ({
            all: relocated
              ? [nightly, { ...stable, root: destination }]
              : [stable, nightly],
            engine: "stopped",
          }),
        }}
      />
    ),
    document.body,
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    document
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Installation actions"]',
      )!
      .click();
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((node) => node.textContent === "Move to another folder")!
      .click();
    await vi.advanceTimersByTimeAsync(0);
    const input = document.querySelector<HTMLInputElement>("dialog input")!;
    const submit = () =>
      document
        .querySelector("dialog form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    expect(input.value).toBe("");
    expect(button("Choose folder")).toBeUndefined();
    expect(button("Move")!.disabled).toBe(false);
    submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Type or choose a folder.",
    );
    expect(plans).toBe(0);
    input.value = destination;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "This folder already exists. Choose a new one.",
    );
    expect(document.body.textContent).not.toContain("PRIVATE_MOVE_PATH");
    expect(starts).toBe(0);
    submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Not enough room. 4 KB needed.",
    );
    expect(document.querySelector("dialog")).not.toBeNull();
    submit();
    await vi.advanceTimersByTimeAsync(0);
    submit();
    expect(starts).toBe(2);
    expect(button("Move")!.disabled).toBe(false);
    job = {
      id: "moving-stable",
      root: stable.root,
      operation: "move",
      state: "running",
      error: null,
      progress: { stage: "moving", completed: 2, total: 8, unit: "bytes" },
      installation: null,
    };
    finishStart(Response.json(job, { status: 202 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector("dialog")).toBeNull();
    const rows = () => [
      ...document.querySelectorAll<HTMLElement>("[data-project-selection]"),
    ];
    expect(rows()[0]!.textContent).toContain("Moving - 2 B of 8 B");
    rows()[1]!.click();
    await vi.advanceTimersByTimeAsync(0);
    button("Cancel")!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(deletes).toBe(1);
    expect(rows()[0]!.textContent).toContain("Cancelling move");
    rows()[0]!.click();
    await vi.advanceTimersByTimeAsync(0);
    relocated = true;
    bumpRevision();
    await vi.advanceTimersByTimeAsync(0);
    job = {
      ...job,
      state: "completed",
      installation: { root: destination, engine: "main" },
    };
    await vi.advanceTimersByTimeAsync(750);
    expect(
      document.querySelector(".dinkster-project-header h2")?.textContent,
    ).toBe("Stable");
    expect(
      document.querySelector(".projects-page-detail")?.textContent,
    ).toContain(destination);
    expect(
      rows()[1]!.closest('[role="row"]')?.getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      [...document.querySelectorAll(".dinkster-toast")]
        .map((toast) => toast.textContent)
        .filter(Boolean),
    ).toEqual([`${stable.root}: Move completed`]);
    expect(starts).toBe(2);
  } finally {
    dispose();
  }
});

it("reviews removal without deleting, requires fresh approval after refusal, and follows the removal job", async () => {
  vi.useFakeTimers();
  let plans = 0;
  let starts = 0;
  let cancels = 0;
  let unsafe = true;
  let removed = false;
  let job: Record<string, unknown> | null = null;
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/active"))
      return Response.json({ activeJob: job });
    if (url.pathname.endsWith("/remove/plan")) {
      plans++;
      expect(JSON.parse(String(init?.body))).toEqual({ root: stable.root });
      return Response.json({
        plan: {
          id: `remove-${plans}`,
          root: stable.root,
          sizeBytes: unsafe ? 3072 : null,
          deletedManagedSoftware: [
            { path: `${stable.root}/current1`, sizeBytes: 3072 },
          ],
          retainedUserFiles: [
            { path: `${stable.root}/outputs`, reason: "user-files" },
          ],
          retainedSharedSoftware: [
            {
              path: "/cache/shared-python",
              reason: "shared",
              installations: [{ root: nightly.root, name: "Nightly" }],
            },
          ],
          folder: { path: stable.root, removeIfEmpty: true },
          refusal: unsafe
            ? {
                code: "user-location-inside-software",
                message: "PRIVATE_REMOVAL_DETAIL",
              }
            : null,
        },
        activeJob: job,
      });
    }
    if (url.pathname.endsWith("/remove")) {
      starts++;
      expect(JSON.parse(String(init?.body))).toEqual({
        planId: `remove-${plans}`,
      });
      if (starts === 1)
        return Response.json(
          {
            error: "plan-changed",
            refusal: {
              code: "plan-changed",
              message: "PRIVATE_REMOVAL_DETAIL",
            },
          },
          { status: 409 },
        );
      job = {
        id: `remove-stable-${starts}`,
        root: stable.root,
        operation: "remove",
        state: "running",
        error: null,
        progress: null,
        installation: null,
      };
      return Response.json(job, { status: 202 });
    }
    if (url.pathname.includes("/jobs/remove-stable-")) {
      if (init?.method === "DELETE") {
        cancels++;
        job = { ...job, state: "cancelling" };
      }
      return Response.json(job);
    }
    return (
      installationFactsReply(input) ??
      Response.json({ sandboxPacks: false, available: true, detail: "" })
    );
  });
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          installations: async () => ({
            all: removed ? [nightly] : [stable, nightly],
            open: stable,
            engine: "ready",
          }),
        }}
      />
    ),
    document.body,
  );
  const openRemoval = async () => {
    document
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Installation actions"]',
      )!
      .click();
    const items = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ];
    expect(items.at(-1)!.textContent).toBe("Remove installation");
    items.at(-1)!.click();
    await vi.advanceTimersByTimeAsync(0);
  };
  try {
    await vi.advanceTimersByTimeAsync(0);
    await openRemoval();
    expect(button("Stop and remove")!.disabled).toBe(true);
    expect(document.querySelector("dialog")!.textContent).toContain(
      "cannot be removed safely",
    );
    expect(
      document.querySelector("dialog")!.textContent!.match(/3 KB/gu),
    ).toHaveLength(1);
    expect(document.body.textContent).not.toContain("PRIVATE_REMOVAL_DETAIL");
    button("Cancel")!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(starts).toBe(0);
    unsafe = false;
    await openRemoval();
    const dialog = document.querySelector("dialog")!;
    expect(dialog.textContent).not.toContain("Not known");
    expect(dialog.textContent).not.toContain("3 KB");
    expect(dialog.textContent).toContain(
      "Software only this installation uses",
    );
    expect(dialog.textContent).toContain('Software shared with "Nightly"');
    expect(dialog.textContent).toContain(stable.root);
    expect(dialog.textContent).not.toContain(`${stable.root}/outputs`);
    expect(dialog.textContent).not.toContain(`${stable.root}/current1`);
    expect(starts).toBe(0);
    button("Stop and remove")!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector("dialog")!.textContent).toContain(
      "What removal will delete has changed",
    );
    expect(button("Stop and remove")!.disabled).toBe(true);
    button("Stop and remove")!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(starts).toBe(1);
    button("Review again")!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(plans).toBe(3);
    button("Stop and remove")!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector("dialog")).toBeNull();
    expect(
      document.querySelector("[data-project-selection]")!.textContent,
    ).toContain("Removing installation");
    button("Cancel")!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(cancels).toBe(1);
    expect(
      document.querySelector("[data-project-selection]")!.textContent,
    ).toContain("Cancelling removal");
    job = { ...(job ?? {}), state: "cancelled" };
    await vi.advanceTimersByTimeAsync(750);
    expect(
      document.querySelector("[data-project-selection]")!.textContent,
    ).toContain("Removal cancelled");
    await openRemoval();
    button("Stop and remove")!.click();
    await vi.advanceTimersByTimeAsync(0);
    removed = true;
    job = {
      ...(job ?? {}),
      state: "completed",
      result: {
        status: "applied",
        retainedUserFiles: [
          { path: `${stable.root}/outputs`, reason: "user-files" },
        ],
      },
    };
    await vi.advanceTimersByTimeAsync(750);
    const rows = [
      ...document.querySelectorAll<HTMLElement>("[data-project-selection]"),
    ];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("Nightly");
    expect(
      [...document.querySelectorAll(".dinkster-toast")]
        .map((toast) => toast.textContent)
        .filter(Boolean),
    ).toEqual([`${stable.root}: Installation removed`]);
    expect(starts).toBe(3);
  } finally {
    dispose();
  }
});

it("builds development sources from structured inputs and keeps plan and start refusals under their fields", async () => {
  vi.useFakeTimers();
  const plans: unknown[] = [];
  const starts: unknown[] = [];
  let finishStart: (response: Response) => void = () => {};
  const pendingStart = new Promise<Response>((resolve) => {
    finishStart = resolve;
  });
  let job: Record<string, unknown> | null = null;
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/active"))
      return Response.json({ activeJob: job });
    if (url.pathname.endsWith("/development/plan")) {
      plans.push(JSON.parse(String(init?.body)));
      return Response.json({
        plan: {
          id: `dev-${plans.length}`,
          refusals:
            plans.length === 1
              ? {
                  "packs.0.location": {
                    code: "invalid-source",
                    detail: "PRIVATE_SOURCE",
                  },
                }
              : plans.length === 2
                ? { editor: { code: "invalid-source" } }
                : {},
        },
        activeJob: null,
      });
    }
    if (url.pathname.endsWith("/development")) {
      starts.push(JSON.parse(String(init?.body)));
      if (starts.length === 1)
        return Response.json(
          { refusals: { "editor.location": { code: "remote-dev-server" } } },
          { status: 409 },
        );
      return pendingStart;
    }
    if (url.pathname.endsWith("/jobs/dev-build")) return Response.json(job);
    if (url.pathname.endsWith("/folders/places"))
      return Response.json({ places: [] });
    return (
      installationFactsReply(input) ??
      Response.json({ sandboxPacks: false, available: true, detail: "" })
    );
  });
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          readRevision: testRevision,
          installations: async () => ({
            all: [stable, nightly],
            engine: "stopped",
          }),
        }}
      />
    ),
    document.body,
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    document
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Installation actions"]',
      )!
      .click();
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((node) => node.textContent === "Use development sources")!
      .click();
    await vi.advanceTimersByTimeAsync(0);
    const form = () => document.querySelector<HTMLFormElement>("form")!;
    const submit = () =>
      form().dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    const inputs = () => [
      ...form().querySelectorAll<HTMLInputElement>(
        'input:not([type="hidden"])',
      ),
    ];
    const edit = (input: HTMLInputElement, value: string) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    expect(document.activeElement).toBe(inputs()[0]);
    expect(button("Choose folder")).toBeUndefined();
    expect(button("Build")!.disabled).toBe(false);
    submit();
    expect(plans).toHaveLength(0);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Type or choose a source.",
    );
    edit(inputs()[0]!, " /work/engine ");
    const switches = () => [
      ...form().querySelectorAll<HTMLButtonElement>('[role="switch"]'),
    ];
    expect(form().textContent).toContain("Run from this folder");
    expect(switches()[0]!.getAttribute("aria-checked")).toBe("false");
    switches()[0]!.click();
    button("Add pack")!.click();
    expect(document.activeElement).toBe(inputs()[1]);
    const packInput = inputs()[1]!;
    edit(packInput, "/work/pack");
    expect(form().textContent).toContain("Watch for edits");
    expect(inputs()[1]).toBe(packInput);
    switches()[1]!.click();
    // Released is the default; the editor's source picker switches to a loopback dev server.
    form().querySelector<HTMLButtonElement>('[role="combobox"]')!.click();
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((node) => node.textContent === "Dev server")!
      .click();
    edit(inputs()[2]!, "http://elsewhere:5173");
    submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(starts).toHaveLength(0);
    expect(packInput.getAttribute("aria-invalid")).toBe("true");
    expect(document.body.textContent).not.toContain("PRIVATE_SOURCE");
    edit(packInput, "/work/pack-fixed");
    submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(form().querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(form().querySelector('[role="alert"]')?.textContent).toContain(
      "Could not use this source.",
    );
    expect(
      form().querySelector('[role="combobox"]')?.getAttribute("aria-invalid"),
    ).toBe("true");
    expect(inputs()[2]!.getAttribute("aria-invalid")).not.toBe("true");
    submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Use an address on this computer.",
    );
    edit(inputs()[2]!, "http://127.0.0.1:5173");
    submit();
    await vi.advanceTimersByTimeAsync(0);
    submit();
    expect(plans).toHaveLength(4);
    expect(plans[3]).toEqual({
      root: stable.root,
      engine: { kind: "folder", location: "/work/engine", live: true },
      packs: [{ kind: "folder", location: "/work/pack-fixed", live: true }],
      editor: { kind: "dev", location: "http://127.0.0.1:5173" },
    });
    expect(starts).toEqual([{ planId: "dev-3" }, { planId: "dev-4" }]);
    expect(inputs()[0]!.readOnly).toBe(true);
    expect(button("Build")!.disabled).toBe(false);
    [
      ...document.querySelectorAll<HTMLElement>("[data-project-selection]"),
    ][1]!.click();
    expect(form()).not.toBeNull();
    job = {
      id: "dev-build",
      root: stable.root,
      operation: "development",
      state: "running",
      error: null,
      progress: { stage: "building", completed: 3, total: 8, unit: "items" },
    };
    finishStart(Response.json(job, { status: 202 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector("form")).toBeNull();
    expect(
      document.querySelector("[data-project-selection]")?.textContent,
    ).toContain("Building from development sources");
    expect(button("Cancel")).toBeDefined();
  } finally {
    dispose();
  }
});

it("ignores stale Git refs without losing typed commits or changing the released editor default", async () => {
  vi.useFakeTimers();
  let finishOld: (response: Response) => void = () => {};
  const oldRefs = new Promise<Response>((resolve) => {
    finishOld = resolve;
  });
  let plan: unknown;
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/git-refs"))
      return url.searchParams.get("address") === "https://example.com/old.git"
        ? oldRefs
        : Response.json({
            branches: ["topic", "main"],
            tags: ["v1"],
            defaultBranch: "topic",
            refusal: null,
          });
    if (url.pathname.endsWith("/development/plan")) {
      plan = JSON.parse(String(init?.body));
      return Response.json({
        plan: {
          id: "refused",
          refusals: { "editor.version": { code: "other" } },
        },
        activeJob: null,
      });
    }
    if (url.pathname.endsWith("/folders/places"))
      return Response.json({ places: [] });
    return (
      installationFactsReply(input) ??
      Response.json({ sandboxPacks: false, available: true, detail: "" })
    );
  });
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          readRevision: testRevision,
          installations: async () => ({ all: [stable], engine: "stopped" }),
        }}
      />
    ),
    document.body,
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    document
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Installation actions"]',
      )!
      .click();
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((node) => node.textContent === "Use development sources")!
      .click();
    await vi.advanceTimersByTimeAsync(0);
    const form = document.querySelector<HTMLFormElement>("form")!;
    const source = form.querySelector<HTMLInputElement>("input")!;
    const edit = (input: HTMLInputElement, value: string) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    edit(source, "https://example.com/old.git");
    await vi.advanceTimersByTimeAsync(250);
    edit(source, "git@example.com:new.git");
    await vi.advanceTimersByTimeAsync(250);
    const version = form.querySelector<HTMLInputElement>(
      'input[role="combobox"]',
    )!;
    expect(version.value).toBe("topic");
    edit(version, "abc123def");
    finishOld(
      Response.json({
        branches: ["stale"],
        tags: [],
        defaultBranch: "stale",
        refusal: null,
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(version.value).toBe("abc123def");
    button("Add pack")!.click();
    form
      .querySelector<HTMLButtonElement>('button[aria-label="Remove"]')!
      .click();
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(plan).toEqual({
      root: stable.root,
      engine: {
        kind: "git",
        location: "git@example.com:new.git",
        version: "abc123def",
      },
      packs: [],
      editor: { kind: "released" },
    });
    expect(document.body.textContent).toContain(
      "Could not build from these sources. Check them and try again.",
    );
    expect(document.querySelector("form")).not.toBeNull();
  } finally {
    dispose();
  }
});

it("offers only the available native Move picker and appends the installation name without changing cancelled choices", async () => {
  let finishCapabilities: (value: {
    nativeFolderChoice: boolean;
  }) => void = () => {};
  const capabilities = new Promise<{ nativeFolderChoice: boolean }>(
    (resolve) => {
      finishCapabilities = resolve;
    },
  );
  let parent: string | undefined;
  vi.stubGlobal("dinksterDesktop", {
    fileCapabilities: () => capabilities,
    chooseDirectory: async () => parent,
  });
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          readRevision: testRevision,
          installations: async () => ({ all: [stable], engine: "stopped" }),
        }}
      />
    ),
    document.body,
  );
  try {
    await settle();
    document
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Installation actions"]',
      )!
      .click();
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((node) => node.textContent === "Move to another folder")!
      .click();
    expect(button("Choose folder")).toBeUndefined();
    finishCapabilities({ nativeFolderChoice: true });
    await settle();
    const input = document.querySelector<HTMLInputElement>("dialog input")!;
    button("Choose folder")!.click();
    await settle();
    expect(input.value).toBe("");
    parent = "/mnt/new/";
    button("Choose folder")!.click();
    await settle();
    expect(input.value).toBe("/mnt/new/Stable");
    parent = undefined;
    button("Choose folder")!.click();
    await settle();
    expect(input.value).toBe("/mnt/new/Stable");
    parent = "D:\\Dinkster\\";
    button("Choose folder")!.click();
    await settle();
    expect(input.value).toBe("D:\\Dinkster\\Stable");
    expect(document.querySelectorAll("dialog")).toHaveLength(1);
  } finally {
    dispose();
  }
});

it("uses browser folder choices as Move parents and exact development sources without starting a job", async () => {
  const posts: string[] = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (init?.method === "POST") posts.push(url.pathname);
    if (url.pathname.endsWith("/folders/places"))
      return Response.json({
        places: [
          { kind: "home", name: "Home", path: "/work", freeBytes: null },
        ],
      });
    if (url.pathname.endsWith("/folders"))
      return Response.json({
        path: url.searchParams.get("path") || "/work",
        parent: "/",
        folders: [],
      });
    return (
      installationFactsReply(input) ??
      Response.json({ sandboxPacks: false, available: true, detail: "" })
    );
  });
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          readRevision: testRevision,
          installations: async () => ({ all: [stable], engine: "stopped" }),
        }}
      />
    ),
    document.body,
  );
  const menu = async (label: string) => {
    document
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Installation actions"]',
      )!
      .click();
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((node) => node.textContent === label)!
      .click();
    await settle();
  };
  const choose = async (index: number, path?: string) => {
    const field = [
      ...document.querySelectorAll<HTMLInputElement>("form input"),
    ][index]!;
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .filter((node) => node.textContent === "Choose folder")
      [index]!.click();
    await settle();
    const dialog = [...document.querySelectorAll("dialog")].at(-1)!;
    dialog.querySelector<HTMLInputElement>("input")!.focus();
    if (path === undefined) {
      [...dialog.querySelectorAll<HTMLButtonElement>("button")]
        .find((node) => node.textContent === "Cancel")!
        .click();
    } else {
      const address = dialog.querySelector<HTMLInputElement>("input")!;
      address.value = path;
      address.dispatchEvent(new Event("input", { bubbles: true }));
      address.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle();
      [...dialog.querySelectorAll<HTMLButtonElement>("button")]
        .find((node) => node.textContent === "Choose this folder")!
        .click();
    }
    await settle();
    expect(document.activeElement).toBe(field);
  };
  try {
    await settle();
    await menu("Move to another folder");
    await choose(0, "/work/moved");
    expect(
      document.querySelector<HTMLInputElement>("dialog input")!.value,
    ).toBe("/work/moved/Stable");
    await choose(0);
    expect(
      document.querySelector<HTMLInputElement>("dialog input")!.value,
    ).toBe("/work/moved/Stable");
    button("Cancel")!.click();
    await menu("Use development sources");
    await choose(0, "/work/engine");
    button("Add pack")!.click();
    await choose(1, "/work/custom-pack");
    const form = document.querySelector("form")!;
    form.querySelector<HTMLButtonElement>('[role="combobox"]')!.click();
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((node) => node.textContent === "Folder")!
      .click();
    await choose(2, "/work/editor");
    await choose(0);
    expect(
      [...form.querySelectorAll<HTMLInputElement>("input")].map(
        (input) => input.value,
      ),
    ).toEqual(["/work/engine", "/work/custom-pack", "/work/editor"]);
    expect(posts).toEqual([]);
  } finally {
    dispose();
  }
});

it("reviews maintenance again after rejection but discovers a lost start without submitting another action", async () => {
  vi.useFakeTimers();
  let job: Record<string, unknown> | null = null;
  let discoverable = false;
  let reviews = 0;
  let posts = 0;
  const approved: unknown[] = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/active"))
      return Response.json({ activeJob: discoverable ? job : null });
    if (url.pathname.endsWith("/jobs/lost-check")) return Response.json(job);
    if (url.pathname.endsWith("/check")) {
      if (init?.method !== "POST") {
        if (++reviews === 1)
          return Response.json(
            { message: "Review unavailable detail" },
            { status: 503 },
          );
        return Response.json({
          plan: { id: `review-${reviews}` },
          activeJob: null,
        });
      }
      approved.push(JSON.parse(String(init.body)));
      if (++posts === 1)
        return Response.json(
          { message: "Stale target detail" },
          { status: 409 },
        );
      job = {
        id: "lost-check",
        operation: "check",
        root: stable.root,
        state: "running",
        error: null,
        progress: null,
      };
      throw new Error("Lost start reply");
    }
    return (
      installationFactsReply(input) ??
      Response.json({ sandboxPacks: false, available: true, detail: "" })
    );
  });
  const check = () => {
    if (!document.querySelector('[role="menu"]'))
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Installation actions"]',
        )!
        .click();
    const action = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((row) => row.textContent === "Check")!;
    action.click();
    return action;
  };
  const dispose = render(
    () => (
      <InstallationsView
        source={{
          readRevision: testRevision,
          installations: async () => ({ all: [stable], engine: "stopped" }),
        }}
      />
    ),
    document.body,
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    check();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.body.textContent).toContain(
      "Could not confirm the installation action.",
    );
    expect(posts).toBe(0);
    expect(document.body.textContent).not.toContain(
      "Review unavailable detail",
    );
    check();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.body.textContent).not.toContain("Stale target detail");
    const pendingCheck = check();
    await vi.advanceTimersByTimeAsync(0);
    expect(approved).toEqual([{ planId: "review-2" }, { planId: "review-3" }]);
    await vi.advanceTimersByTimeAsync(1500);
    expect(
      document.querySelector('button[aria-label="Installation actions"]'),
    ).toBeNull();
    pendingCheck.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(posts).toBe(2);
    discoverable = true;
    await vi.advanceTimersByTimeAsync(750);
    expect(button("Cancel")!.disabled).toBe(false);
    job = Object.assign({}, job, { state: "cancelled" });
    await vi.advanceTimersByTimeAsync(750);
    expect(rows()[0]).toContain("Check cancelled");
    expect(posts).toBe(2);
    expect(document.querySelector(".dinkster-toast")?.textContent).toBe("");
  } finally {
    dispose();
  }
});

it("selecting three projects of one installation makes one definitions request", async () => {
  const definitions = vi.fn(async () => () => undefined);
  const data: ProjectsSource = { ...source(projects), definitions };
  const dispose = render(
    () => <ProjectsView shell={shell()} source={data} />,
    document.body,
  );
  try {
    await vi.waitFor(() =>
      expect(
        document.querySelectorAll("[data-project-selection]"),
      ).toHaveLength(3),
    );
    await settle();
    expect(definitions).toHaveBeenCalledTimes(1);
    const items = () => [
      ...document.querySelectorAll<HTMLElement>("[data-project-selection]"),
    ];
    items()[1]!.click();
    await settle();
    items()[2]!.click();
    await settle();
    items()[0]!.click();
    await settle();
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(definitions).toHaveBeenCalledTimes(1);
  } finally {
    dispose();
  }
});
