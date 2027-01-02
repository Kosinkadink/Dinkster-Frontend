import { expect, test, type Page } from "../visual.js";
import type { WorkflowDocument } from "@dinkster/core";

const projects = ["bookshop", "mountains"].map((id, index) => ({
  id,
  name: index === 0 ? "Bookshop diorama" : "Mountain lanterns",
  created: "2026-01-01T00:00:00Z",
  revision: 1,
  deleted: false,
}));

function document(lineage: string, name: string) {
  return {
    format: "dinkster-workflow",
    formatVersion: 1,
    lineage,
    root: "g0",
    meta: { description: name },
    graphs: {
      g0: {
        id: "g0",
        name,
        nodes: { n0: { id: "n0", type: "std.math.add_ints", values: {} } },
        links: {},
        nets: {},
        reroutes: {},
        nextOrdinal: 1,
      },
    },
    view: {
      graphs: { g0: { nodes: { n0: { position: { x: 120, y: 80 } } } } },
    },
  };
}

async function openProject(page: Page, name: string) {
  await page.getByRole("option").filter({ hasText: name }).click();
  await page.getByTestId("projects-open").click();
  await expectProjectEditor(page, name);
}

async function expectProjectEditor(page: Page, name: string) {
  // Reload can show the shell before the workspace and per-document workers
  // have opened. Wait for the canvas within the worker startup deadline.
  await expect(page.getByTestId("graph-canvas")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("app-shell")).toHaveAttribute(
    "data-view",
    "editor",
  );
  await expect(page.locator(".dinkster-project-name")).toHaveText(name);
  await expect(page.getByTestId("app-shell-page")).toHaveCount(0);
}

async function home(page: Page) {
  await page.locator(".dinkster-project-name").click();
  await page
    .getByRole("menuitem", { name: "All projects", exact: true })
    .click();
  await expect(page.getByTestId("projects-page")).toBeVisible();
}

test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  const diagnostics = await page.evaluate(() => {
    const workers = Reflect.get(window, "__projectWorkerRequests");
    return workers === undefined
      ? undefined
      : { capturedAt: performance.now(), workers };
  });
  if (diagnostics === undefined) return;
  await testInfo.attach("project-worker-requests", {
    body: JSON.stringify(diagnostics, null, 2),
    contentType: "application/json",
  });
});

test("Projects counts only this browser and person recoverable unsaved workflows", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    const workers: {
      url: string;
      name: string;
      pending: Record<number, { kind: string; startedAt: number }>;
      replies: number;
      errors: string[];
    }[] = [];
    Reflect.set(window, "__projectWorkerRequests", workers);
    window.SharedWorker = new Proxy(window.SharedWorker, {
      construct(target, args, newTarget) {
        const worker = Reflect.construct(
          target,
          args,
          newTarget,
        ) as SharedWorker;
        const state = {
          url: String(args[0]),
          name: String(args[1]?.name ?? ""),
          pending: {} as Record<number, { kind: string; startedAt: number }>,
          replies: 0,
          errors: [] as string[],
        };
        workers.push(state);
        worker.port.postMessage = new Proxy(worker.port.postMessage, {
          apply(send, port, args) {
            const request = args[0];
            if (
              typeof request?.id === "number" &&
              typeof request.kind === "string"
            ) {
              state.pending[request.id] = {
                kind: request.kind,
                startedAt: performance.now(),
              };
            }
            return Reflect.apply(send, port, args);
          },
        });
        worker.port.addEventListener("message", ({ data }) => {
          if (typeof data?.id !== "number") return;
          delete state.pending[data.id];
          state.replies++;
          if (data.kind === "error") state.errors.push(String(data.message));
        });
        worker.addEventListener("error", (error) =>
          state.errors.push(error.message),
        );
        return worker;
      },
    });
  });
  const entries = [
    ...projects,
    { ...projects[0]!, id: "empty", name: "Saved work" },
  ].map((project, index) => ({
    ...project,
    uid: `00000000-0000-4000-8000-00000000000${index}`,
  }));
  const recoveryRequests: string[] = [];
  let homeId = "home-1";
  await page.route("**/supervisor/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.includes("/recovery/")) recoveryRequests.push(path);
    if (path === "/supervisor/installations/facts")
      return route.fulfill({ json: { environmentId: "selected-test-environment", build: null } });
    const project = entries.find(
      (candidate) =>
        path === `/supervisor/projects/${candidate.id}/installation`,
    );
    return route.fulfill({
      json: project
        ? { root: "/installs/test", project }
        : path.endsWith("/installations")
          ? {
              installations: [
                {
                  root: "/installs/test",
                  name: "Stable",
                  frontend: { wire: 2, selected: null, available: true },
                },
              ],
            }
          : path.includes("/setup")
            ? { activeJob: null }
            : {
                protocol: 1,
                role: "home",
                homeId,
                state: "ready",
                installations: 1,
                open: { root: "/installs/test", engine: "main" },
              },
    });
  });
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/principals")
      return route.fulfill({
        json: [
          { principalId: "alice", kind: "person", categories: {}, self: true },
        ],
      });
    if (path === "/api/projects")
      return route.fulfill({ json: { items: entries, cursor: null } });
    if (path === "/api/library")
      return route.fulfill({ json: { records: [], cursor: null } });
    if (path.endsWith("/outputs"))
      return route.fulfill({ json: { assets: [], cursor: null } });
    if (path.endsWith("/needs"))
      return route.fulfill({ json: { packs: [], extra: [], unknown: [] } });
    const project = entries.find(
      (candidate) => path === `/api/projects/${candidate.id}`,
    );
    if (project) return route.fulfill({ json: { project } });
    if (path === "/api/nodes")
      return route.fulfill({
        json: {
          schemaVersion: 1,
          epoch: 1,
          dinkster: { version: "unsaved-count-test", schemaWire: 2 },
          nodes: {},
        },
      });
    return route.fulfill({ status: 404, json: { error: "not-found" } });
  });
  await page.goto("/");
  await expect(page.getByTestId("projects-page")).toBeVisible();
  await page.evaluate(
    ({ dirty, clean }) => {
      const write = (
        person: string,
        project: string,
        tabs: unknown[],
        suffix = "",
      ) =>
        localStorage.setItem(
          `dinkster.person.${person}.p.${project}.openTabs${suffix}`,
          JSON.stringify({ v: 1, active: "", tabs }),
        );
      write("alice", "bookshop", [
        ...dirty,
        dirty[0],
        clean,
        { title: "Broken document", doc: {}, unsaved: true },
      ]);
      write("alice", "mountains", [dirty[0]]);
      write("alice", "empty", [clean]);
      write("bob", "empty", dirty);
      write("alice", "empty", dirty, "Candidate.stale");
      localStorage.setItem(
        "dinkster.person.alice.p.empty.openTabs",
        JSON.stringify({
          v: 1,
          workspaceRevision: 2,
          active: "",
          tabs: [clean],
        }),
      );
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "dinkster.person.alice.p.bookshop.openTabs",
        }),
      );
    },
    {
      dirty: Array.from({ length: 5 }, (_, index) => ({
        title: `Draft ${index + 1}`,
        doc: document(`draft-${index}`, `Draft ${index + 1}`),
        unsaved: true,
      })),
      clean: {
        title: "Saved workflow",
        doc: document("clean", "Saved workflow"),
        unsaved: false,
      },
    },
  );
  const row = (name: string) =>
    page.getByRole("option").filter({
      has: page.locator(".dinkster-project-row-name", { hasText: name }),
    });
  await expect(row("Bookshop diorama")).toContainText("5 unsaved workflows");
  await expect(row("Mountain lanterns")).toContainText("1 unsaved workflow");
  await expect(row("Saved work")).not.toContainText("unsaved");
  for (const [name, count] of [
    ["Bookshop diorama", 5],
    ["Mountain lanterns", 1],
    ["Saved work", 0],
  ] as const) {
    await row(name).click();
    const header = page.locator(".dinkster-project-header");
    await expect(header).toContainText(name);
    if (count) {
      await expect(row(name)).not.toContainText("Never opened");
      await expect(header).not.toContainText("Never opened");
    } else {
      await expect(row(name)).toContainText("Never opened");
      await expect(header).toContainText("Never opened");
    }
    if (count)
      await expect(header).toContainText(
        `${count} unsaved workflow${count === 1 ? "" : "s"}`,
      );
    else await expect(header).not.toContainText("unsaved");
    await expect(
      page.getByText(count ? "No saved workflows yet" : "No workflows yet", {
        exact: true,
      }),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath(`unsaved-${count}.png`),
    });
  }
  const opened = {
    ...entries[0]!,
    lastOpenedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
  };
  entries[0] = opened;
  homeId = "home-2";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await row("Bookshop diorama").click();
  await expect(row("Bookshop diorama")).toContainText(
    "Opened 3 minutes ago - 5 unsaved workflows",
  );
  await expect(page.locator(".dinkster-project-header")).toContainText(
    "Opened 3 minutes ago - 5 unsaved workflows",
  );
  await page.screenshot({ path: testInfo.outputPath("unsaved-opened.png") });
  await openProject(page, "Bookshop diorama");
  await expect(page.locator(".tab")).toHaveCount(5);
  await page.reload();
  await expectProjectEditor(page, "Bookshop diorama");
  await expect(page.locator(".tab")).toHaveCount(5);
  expect(recoveryRequests).toEqual([]);
  await home(page);
  await expect(row("Bookshop diorama")).toContainText("5 unsaved workflows");
  await openProject(page, "Mountain lanterns");
  await page.locator(".tab.active").hover();
  await page.locator(".tab.active").getByTestId("tab-close").click();
  await page
    .getByRole("dialog", { name: 'Close "Draft 1"?' })
    .getByRole("button", { name: "Close and discard" })
    .click();
  await home(page);
  await expect(row("Mountain lanterns")).not.toContainText("unsaved");
});

test("saved workflow tiles open the clicked record in a cold or existing editor", async ({
  page,
}, testInfo) => {
  let homeAvailable = true;
  let installationRoot: string | null = "/installs/test";
  const records = ["Blue study", "Coral study"].map((name, index) => ({
    id: `study-${index}`,
    name,
    digest: `study-asset-${index}`,
    scope: "local",
    project: "bookshop",
    revision: 1,
    mediaType: "application/x-dinkster-workflow+json",
    labels: [],
    created: 1,
    modified: 1,
  }));
  await page.routeWebSocket("**/api/events?*", () => {});
  await page.route("**/supervisor/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/supervisor/installations/facts")
      return route.fulfill({ json: { environmentId: "selected-test-environment", build: null } });
    return route.fulfill({
      json: path.endsWith("/installation")
        ? { root: installationRoot, project: projects[0] }
        : path.endsWith("/installations")
          ? {
              installations: [
                {
                  root: "/installs/test",
                  frontend: { wire: 2, selected: null, available: true },
                },
              ],
            }
          : path.includes("/setup")
            ? { activeJob: null }
            : {
                protocol: 1,
                ...(homeAvailable ? { role: "home" } : {}),
                state: "ready",
                installations: 1,
                open: { root: "/installs/test", engine: "main" },
              },
    });
  });
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/principals")
      return route.fulfill({
        json: [
          { principalId: "alice", kind: "person", categories: {}, self: true },
        ],
      });
    if (path === "/api/projects")
      return route.fulfill({ json: { items: projects, cursor: null } });
    if (path === "/api/projects/bookshop")
      return route.fulfill({ json: { project: projects[0] } });
    if (path.endsWith("/needs"))
      return route.fulfill({ json: { packs: [], extra: [], unknown: [] } });
    if (path.endsWith("/outputs"))
      return route.fulfill({ json: { assets: [], cursor: null } });
    if (path === "/api/nodes")
      return route.fulfill({
        json: {
          schemaVersion: 1,
          epoch: 1,
          dinkster: { version: "workflow-tile-test", schemaWire: 2 },
          nodes: {
            "std.math.add_ints": {
              schemaVersion: 2,
              displayName: "Add integers",
              pack: "test",
              signature: "add",
              body: [],
            },
          },
        },
      });
    if (path === "/api/library")
      return route.fulfill({ json: { records, cursor: null } });
    const record = records.find((item) => path === `/api/library/${item.id}`);
    if (record) return route.fulfill({ json: record });
    const asset = records.find((item) => path === `/api/assets/${item.digest}`);
    if (asset) return route.fulfill({ json: document(asset.id, asset.name) });
    return route.fulfill({ status: 404, json: { error: "not-found" } });
  });
  const assertOpened = async (name: string) => {
    await expect(page.getByTestId("graph-canvas")).toBeVisible();
    await expect(page.getByTestId("app-shell-page")).toHaveCount(0);
    await expect(page.locator(".tab.active")).toContainText(name);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window.__dinksterTest!.app.activeTab()!.store
                .doc as unknown as WorkflowDocument
            ).meta?.description,
        ),
      )
      .toBe(name);
  };
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/library/study-0*", async route => {
    await held;
    await route.fulfill({ status: 503, json: { error: "unavailable" } });
  }, { times: 1 });
  await page.goto("/");
  await page.getByRole("option").filter({ hasText: projects[0]!.name }).click();
  await page.getByRole("button", { name: /^Blue study/ }).click();
  const opening = page.getByRole("dialog", { name: "Open saved workflow" });
  await expect(opening.getByRole("status")).toBeVisible();
  release();
  await opening.getByRole("button", { name: "Retry" }).click();
  await expect(opening).toBeHidden();
  await assertOpened("Blue study");
  await page.screenshot({ path: testInfo.outputPath("clicked-blue.png") });
  await home(page);
  await page.getByRole("button", { name: /^Coral study/ }).click();
  await assertOpened("Coral study");
  await page.screenshot({ path: testInfo.outputPath("clicked-coral.png") });
  await home(page);
  await page.getByRole("button", { name: /^Blue study/ }).click();
  await assertOpened("Blue study");
  // Ordinary project Open still restores its selected workflow.
  await home(page);
  await openProject(page, projects[0]!.name);
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("dinksterProject") === "bookshop",
  );
  await assertOpened("Blue study");
  await page.reload();
  await assertOpened("Blue study");
  // Home can also open portable projects without a chosen engine.
  installationRoot = null;
  await page.goto("/");
  await page.getByRole("option").filter({ hasText: projects[0]!.name }).click();
  await page.getByRole("button", { name: /^Coral study/ }).click();
  await assertOpened("Coral study");
  // An installation's own frontend must retain the explicit selection too.
  homeAvailable = false;
  installationRoot = "/installs/test";
  await page.goto("/?dinksterProject=bookshop&dinksterWorkflow=study-0");
  await assertOpened("Blue study");
});

for (const scenario of [
  "navigation layout",
  "deleted saved selection",
  "moved saved selection",
  "saved selection",
  "unsaved recovery",
] as const)
  test(`Projects Open preserves ${scenario}`, async ({ page }, testInfo) => {
    let person = "alice";
    let homeAvailable = true;
    let reachable = true;
    let homeState: "ready" | "starting" = "ready";
    let submissions = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname === "/api/jobs"
      )
        submissions++;
    });
    let availability: "saved" | "deleted" | "moved" = "saved";
    let installationRoot = "/installs/test";
    let installationReads = 0;
    let openedRoot = installationRoot;
    let releaseRecord!: () => void;
    let recordRead!: () => void;
    let recordGate: Promise<void> | undefined = new Promise((resolve) => {
      releaseRecord = resolve;
    });
    const recordStarted = new Promise<void>((resolve) => {
      recordRead = resolve;
    });
    let releaseTables!: () => void;
    let tablesGate: Promise<void> | undefined = new Promise((resolve) => {
      releaseTables = resolve;
    });
    await page.routeWebSocket("**/api/events?*", () => {});
    await page.route("**/supervisor/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (!reachable) return route.abort("connectionrefused");
      if (path === "/supervisor/installations/facts")
        return route.fulfill({ json: { environmentId: "selected-test-environment", build: null } });
      const project = projects.find(
        (candidate) =>
          path === `/supervisor/projects/${candidate.id}/installation`,
      );
      if (project) {
        installationReads++;
        return route.fulfill({ json: { root: installationRoot, project } });
      }
      if (
        path === "/supervisor/engine" &&
        route.request().method() === "POST"
      ) {
        openedRoot = route.request().postDataJSON().root;
      }
      return route.fulfill({
        json: path.endsWith("/installations")
          ? {
              installations: ["/installs/test", "/installs/second"].map(
                (root) => ({
                  root,
                  frontend: { wire: 2, selected: null, available: true },
                }),
              ),
            }
          : path.includes("/setup")
            ? { activeJob: null }
            : {
                protocol: 1,
                ...(homeAvailable ? { role: "home" } : {}),
                state: homeState,
                installations: 2,
                open: { root: openedRoot, engine: "main" },
              },
      });
    });
    await page.route("**/api/**", async (route) => {
      if (!reachable) return route.abort("connectionrefused");
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/principals")
        return route.fulfill({
          json: [
            { principalId: person, kind: "person", categories: {}, self: true },
          ],
        });
      if (path === "/api/projects")
        return route.fulfill({ json: { items: projects, cursor: null } });
      if (
        projects.some((project) => path === `/api/projects/${project.id}/needs`)
      )
        return route.fulfill({ json: { packs: [], extra: [], unknown: [] } });
      const project = projects.find(
        (candidate) => path === `/api/projects/${candidate.id}`,
      );
      if (project) return route.fulfill({ json: { project } });
      if (path === "/api/nodes") {
        await tablesGate;
        return route.fulfill({
          json: {
            schemaVersion: 1,
            epoch: 1,
            dinkster: { version: "project-opening-test", schemaWire: 2 },
            nodes: {
              "test.note": {
                schemaVersion: 2,
                displayName: "Saved note",
                pack: "test",
                signature: "note",
                body: [],
              },
            },
          },
        });
      }
      if (path === "/api/library")
        return route.fulfill({ json: { records: [], cursor: null } });
      if (path === "/api/history") {
        const params = new URL(route.request().url()).searchParams;
        return route.fulfill({
          json: {
            records: [],
            project: params.get("project"),
            workflowLineage: params.get("workflowLineage"),
          },
        });
      }
      if (path === "/api/library/chosen") {
        recordRead();
        await recordGate;
        return availability === "deleted"
          ? route.fulfill({ status: 404 })
          : route.fulfill({
              json: {
                id: "chosen",
                scope: "local",
                name:
                  openedRoot === "/installs/second"
                    ? "Second installation workflow"
                    : "Selected saved workflow",
                digest: "chosen-asset",
                mediaType: "application/x-dinkster-workflow+json",
                labels: [],
                created: 1,
                modified: 1,
                revision: 1,
                project: availability === "moved" ? "mountains" : "bookshop",
              },
            });
      }
      if (path === "/api/assets/chosen-asset") {
        const saved = document("chosen-document", "Saved contents");
        saved.graphs.g0.nodes = {
          n0: { id: "n0", type: "test.note", values: {} },
        };
        return route.fulfill({ json: saved });
      }
      return route.fulfill({ status: 404, json: { error: "not-found" } });
    });
    await page.goto("/");
    await expect(page.getByTestId("projects-page")).toBeVisible();
    if (scenario === "navigation layout") {
      const projectsPage = page.getByTestId("projects-page");
      for (const width of [1440, 900, 769, 768, 480]) {
        await page.setViewportSize({ width, height: 900 });
        const content = (await projectsPage
          .locator(".projects-page-body")
          .boundingBox())!;
        const stripCenter = content.x / 2;
        const actions = projectsPage.locator(
          ".left-sidebar > button, .left-sidebar .sidebar-toggle-group > button",
        );
        await expect(actions.first()).toBeVisible();
        const logo = projectsPage.locator(
          ".dinkster-window-toolbar-brand button",
        );
        for (const action of [logo, ...(await actions.all())]) {
          const fill = (await action.boundingBox())!;
          const icon = (await action
            .locator("svg, .dinkster-brand-mark")
            .boundingBox())!;
          expect(fill.x + fill.width / 2).toBeCloseTo(stripCenter, 0);
          expect(icon.x + icon.width / 2).toBeCloseTo(stripCenter, 0);
        }
        const selected = projectsPage.getByTestId("projects-place-projects");
        await expect(selected).toHaveAttribute("aria-pressed", "true");
        const mark = await selected.evaluate((element) => {
          const style = getComputedStyle(element, "::before");
          return {
            top: style.top,
            bottom: style.bottom,
            width: parseFloat(style.width),
            content: style.content,
          };
        });
        expect(mark.content).toBe('""');
        expect(mark.width).toBeGreaterThan(0);
        expect(mark.top).toBe(mark.bottom);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      return;
    }

    if (
      scenario === "deleted saved selection" ||
      scenario === "moved saved selection"
    ) {
      recordGate = undefined;
      releaseRecord();
      tablesGate = undefined;
      releaseTables();
      availability =
        scenario === "deleted saved selection" ? "deleted" : "moved";
      await page.evaluate(
        (selected) => {
          localStorage.setItem(
            "dinkster.person.alice.p.bookshop.openTabs",
            JSON.stringify({
              v: 1,
              active: selected.lineage,
              tabs: [
                {
                  title: "Unavailable selected",
                  doc: selected,
                  unsaved: false,
                  library: { recordId: "chosen", revision: 1, baseUrl: "" },
                },
              ],
            }),
          );
        },
        document("chosen-document", "Unavailable saved contents"),
      );
      await openProject(page, projects[0]!.name);
      await expect(page.locator(".tab")).toHaveCount(1);
      await expect(page.locator(".tab.active")).toContainText("Untitled");
      await home(page);
      return;
    }

    if (scenario === "saved selection") {
      await page.evaluate(
        ({ selected, background }) => {
          const prefix = "dinkster.person.alice.p.bookshop.";
          localStorage.setItem(
            `${prefix}openTabs`,
            JSON.stringify({
              v: 1,
              active: selected.lineage,
              tabs: [
                {
                  title: "Old clean background",
                  doc: background,
                  unsaved: false,
                  library: { recordId: "background", revision: 3, baseUrl: "" },
                },
                {
                  title: "Old clean selected",
                  doc: selected,
                  unsaved: false,
                  library: { recordId: "chosen", revision: 1, baseUrl: "" },
                },
              ],
            }),
          );
        },
        {
          selected: document("chosen-document", "Old selected contents"),
          background: document("background", "Background contents"),
        },
      );

      await page.goto("/?dinksterProject=bookshop");
      await recordStarted;
      await expect(page.locator(".dinkster-window-toolbar-host")).toBeVisible();
      await expect(page.locator("nav.left-sidebar")).toBeVisible();
      await expect(page.locator(".canvas-pane")).toBeVisible();
      await expect(page.getByTestId("graph-canvas")).toHaveCount(0);
      await expect(page.getByTestId("dinkster-menu-button")).toBeDisabled();
      await expect(page.getByTestId("topbar-search")).toBeDisabled();
      const pendingRuns = page.getByTestId("runs-panel");
      await expect(pendingRuns).toContainText("Loading...");
      await expect(pendingRuns.getByTestId("runs-scope")).toHaveAttribute(
        "data-selected-id",
        "workflow",
      );
      await expect(
        pendingRuns.getByRole("radio", { name: "This workflow", exact: true }),
      ).toBeDisabled();
      await expect(
        pendingRuns.getByRole("radio", { name: "All workflows", exact: true }),
      ).toBeDisabled();
      await expect(pendingRuns.getByTestId("collection-panel")).toHaveCount(0);
      await page.screenshot({
        path: testInfo.outputPath("pending-recovery-runs.png"),
      });
      await home(page);
      recordGate = undefined;
      releaseRecord();
      await expect(
        page.getByTestId("app-shell-editor").locator(".shell"),
      ).toHaveCount(0);
      await expect(page.getByTestId("projects-page")).toBeVisible();
      await page
        .getByRole("option")
        .filter({ hasText: projects[0]!.name })
        .click();
      await page.getByTestId("projects-open").click();
      await expect(page.locator(".dinkster-project-name")).toHaveText(
        projects[0]!.name,
      );
      await expect(page.locator(".tab")).toHaveCount(1);
      await expect(page.locator(".tab.active")).toContainText(
        "Selected saved workflow",
      );
      await expect(page.locator(".canvas-stage-toolbar")).toBeVisible();
      await expect(
        page
          .getByTestId("engine-run-control")
          .getByText("Loading nodes...", { exact: true })
          .last(),
      ).toBeVisible();
      await expect(page.getByTestId("queue-button")).toHaveCount(0);
      await expect(page.getByTestId("graph-canvas")).toHaveCount(0);
      tablesGate = undefined;
      releaseTables();
      await expect(page.getByTestId("graph-canvas")).toBeVisible();
      await expect(page.getByTestId("runs-scope")).toHaveAttribute(
        "data-selected-id",
        "workflow",
      );
      await expect(
        page
          .getByTestId("runs-panel")
          .getByRole("radio", { name: "This workflow", exact: true }),
      ).toBeEnabled();
      await page.screenshot({
        path: testInfo.outputPath("recovered-workflow-runs.png"),
      });
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (
                window.__dinksterTest!.app.activeTab()!.store
                  .doc as unknown as WorkflowDocument
              ).meta?.description,
          ),
        )
        .toBe("Saved contents");
      expect(
        await page.evaluate(
          () => "status" in window.__dinksterTest!.app.activeTab()!.store,
        ),
      ).toBe(true);
      await expect(page.getByTestId("app-shell-page")).toHaveCount(0);
      for (const [index, event] of [
        "focus",
        "popstate",
        "pageshow",
        "focus",
      ].entries()) {
        installationRoot =
          index % 2 === 0 ? "/installs/second" : "/installs/test";
        if (event === "focus") openedRoot = installationRoot;
        const reads = installationReads;
        await page.evaluate((event) => {
          if (event === "pageshow")
            window.dispatchEvent(
              new PageTransitionEvent(event, { persisted: true }),
            );
          else window.dispatchEvent(new Event(event));
        }, event);
        await expect.poll(() => installationReads).toBeGreaterThan(reads);
        await expect(page.locator(".tab.active")).toContainText(
          "Selected saved workflow",
        );
        await expect(page.getByTestId("app-shell-page")).toHaveCount(0);
        await expect(page.getByTestId("graph-canvas")).toBeVisible();
      }
      await page.screenshot({
        path: testInfo.outputPath("selected-saved.png"),
      });

      await home(page);
      homeAvailable = false;
      await page.goto("/?dinksterProject=bookshop");
      await expect(page.getByTestId("app-shell")).toHaveCount(0);
      await expect(page.getByTestId("projects-page")).toHaveCount(0);
      await expect(page.getByTestId("graph-canvas")).toBeVisible();
      await expect(page.locator(".dinkster-project-name")).toHaveText(
        "Bookshop diorama",
      );
      await expect(page.locator(".tab")).toHaveCount(1);
      await expect(page.locator(".tab.active")).toContainText(
        "Selected saved workflow",
      );
      expect(
        await page.evaluate(
          () =>
            (
              window.__dinksterTest!.app.activeTab()!.store
                .doc as unknown as WorkflowDocument
            ).meta?.description,
        ),
      ).toBe("Saved contents");
      expect(
        await page.evaluate(
          () => "status" in window.__dinksterTest!.app.activeTab()!.store,
        ),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath("direct-installation-saved.png"),
      });
      homeAvailable = true;
      await page.goto("/");
      await expect(page.getByTestId("projects-page")).toBeVisible();
      await openProject(page, projects[0]!.name);
      await expect(page.locator(".tab.active")).toContainText(
        "Selected saved workflow",
      );
      await home(page);
      await openProject(page, projects[1]!.name);
      await expect(page.locator(".tab")).toHaveCount(1);
      await expect(page.locator(".tab.active")).toContainText("Untitled");
      await page.screenshot({
        path: testInfo.outputPath("blank-no-choice.png"),
      });
      await home(page);
      person = "bob";
      await openProject(page, projects[0]!.name);
      await expect(page.locator(".tab")).toHaveCount(1);
      await expect(page.locator(".tab.active")).toContainText("Untitled");
      await home(page);
      person = "alice";
      await page.reload();
      await expect(page.getByTestId("projects-page")).toBeVisible();
      await openProject(page, projects[0]!.name);
      await expect(page.locator(".tab.active")).toContainText(
        "Selected saved workflow",
      );
      await home(page);

      return;
    }

    recordGate = undefined;
    releaseRecord();
    tablesGate = undefined;
    releaseTables();
    person = "bob";
    await page.evaluate(
      ({ selected, background, clean }) => {
        localStorage.setItem(
          "dinkster.person.bob.p.mountains.openTabs",
          JSON.stringify({
            v: 1,
            active: selected.lineage,
            tabs: [
              { title: "Unsaved background", doc: background, unsaved: true },
              { title: "Omit clean background", doc: clean, unsaved: false },
              {
                title: "Unsaved selected",
                doc: selected,
                unsaved: true,
                library: { recordId: "chosen", revision: 1, baseUrl: "" },
              },
            ],
          }),
        );
      },
      {
        selected: document("chosen-document", "Selected unsaved contents"),
        background: document("dirty-background", "Background unsaved contents"),
        clean: document("clean-background", "Clean contents"),
      },
    );
    availability = "deleted";
    await openProject(page, projects[1]!.name);
    await expect(page.locator(".tab")).toHaveCount(2);
    await expect(page.locator(".tab.active")).toContainText("Unsaved selected");
    await expect(page.locator(".tab")).toContainText([
      "Unsaved background",
      "Unsaved selected",
    ]);
    await expect
      .poll(() =>
        page.evaluate(() =>
          window
            .__dinksterTest!.app.tabs.get()
            .map(
              (tab) =>
                (tab.store.doc as unknown as WorkflowDocument).meta
                  ?.description,
            ),
        ),
      )
      .toEqual(["Background unsaved contents", "Selected unsaved contents"]);
    await expect(page.getByTestId("canvas-opening")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("dirty-preserved.png") });

    // A failed focus read must not replace this editor or any of its unsaved tabs.
    await page.evaluate(() => {
      (window as unknown as { retainedEditor: unknown }).retainedEditor =
        window.__dinksterTest!.app;
    });
    await page.clock.setFixedTime(new Date("2026-12-01T12:00:00Z"));
    reachable = false;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByTestId("engine-run-control")).toContainText(
      "Starting",
    );
    await expect(page.getByTestId("app-shell-page")).toHaveCount(0);
    await expect(page.locator(".tab")).toContainText([
      "Unsaved background",
      "Unsaved selected",
    ]);
    await expect(page.getByTestId("queue-button")).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath("engine-reconnecting.png"),
    });
    await page.evaluate(() => {
      void window.__dinksterTest!.app.queue(
        window.__dinksterTest!.app.activeTab()!,
      );
    });
    const refusal = page.getByRole("alert").filter({ hasText: "Run refused" });
    await expect(refusal).toContainText(
      "Dinkster is not answering. Run again when it is back.",
    );
    expect(submissions).toBe(0);
    await refusal
      .getByRole("button", { name: "Dismiss notification" })
      .evaluate((button) => {
        button.addEventListener(
          "click",
          () =>
            setTimeout(() => {
              window.__dinksterTest!.app.problems.report("dismiss-refresh", [
                {
                  severity: "info",
                  origin: "runtime",
                  code: "notification.refresh",
                  message: "Background status refreshed.",
                },
              ]);
            }, 0),
          { once: true },
        );
      });
    await refusal.getByRole("button", { name: "Dismiss notification" }).click();
    await expect(refusal).toHaveCount(0);
    reachable = true;
    homeState = "starting";
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByTestId("engine-run-control")).toContainText(
      "Restarting",
    );
    await page.screenshot({
      path: testInfo.outputPath("engine-restarting.png"),
    });
    reachable = false;
    await page.clock.setFixedTime(new Date("2026-12-01T12:01:01Z"));
    await expect(page.getByTestId("engine-run-control")).toHaveText(
      "Not responding",
    );
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.getByTestId("status-bar")).not.toContainText(
      "Dinkster is not answering",
    );
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window
              .__dinksterTest!.app.problems.get()
              .filter((problem) => problem.code === "engine.notResponding")
              .length,
        ),
      )
      .toBe(1);
    await page.screenshot({
      path: testInfo.outputPath("engine-not-responding.png"),
    });
    await page.evaluate(() => {
      void window.__dinksterTest!.app.queue(
        window.__dinksterTest!.app.activeTab()!,
      );
    });
    await expect(refusal).toContainText(
      "Dinkster is not answering. Run again when it is back.",
    );
    expect(submissions).toBe(0);
    await refusal.getByRole("button", { name: "Dismiss notification" }).click();
    await expect(refusal).toHaveCount(0);
    homeState = "ready";
    reachable = true;
    await expect(page.getByTestId("queue-button")).toBeEnabled();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window
              .__dinksterTest!.app.problems.get()
              .filter((problem) => problem.code === "engine.notResponding")
              .length,
        ),
      )
      .toBe(0);
    await expect(page.getByTestId("status-bar")).not.toContainText(
      "Dinkster is not answering",
    );
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { retainedEditor: unknown }).retainedEditor ===
          window.__dinksterTest!.app,
      ),
    ).toBe(true);
    await expect
      .poll(() =>
        page.evaluate(() =>
          window
            .__dinksterTest!.app.tabs.get()
            .map(
              (tab) =>
                (tab.store.doc as unknown as WorkflowDocument).meta
                  ?.description,
            ),
        ),
      )
      .toEqual(["Background unsaved contents", "Selected unsaved contents"]);

    await home(page);
    await expect(page.getByTestId("projects-open")).toBeVisible();
    reachable = false;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(
      page
        .getByTestId("projects-page")
        .getByText("reconnecting", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("option")).toHaveCount(2);
    await expect(
      page.getByRole("option").filter({ hasText: "Mountain lanterns" }),
    ).toBeVisible();
    await page.getByTestId("projects-open").click();
    reachable = true;
    await expect(page.getByTestId("app-shell-page")).toHaveCount(0);
    await expect(page.getByTestId("graph-canvas")).toBeVisible();
    await expect(
      page.getByText("Dinkster is restarting", { exact: true }),
    ).toHaveCount(0);
  });

for (const mode of ["pan-only", "edited", "stopped-then-failed"] as const) {
  test(`cold project opening restores once and preserves ${mode} work`, async ({
    page,
  }, testInfo) => {
    let state = mode === "stopped-then-failed" ? "stopped" : "starting";
    let principalReads = 0;
    let libraryReads = 0;
    let recordName = "Restored saved workflow";
    const root = "/installs/cold";
    await page.routeWebSocket("**/api/events?*", () => {});
    await page.route("**/supervisor/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/supervisor/installations/facts")
        return route.fulfill({ json: { environmentId: "selected-test-environment", build: null } });
      const project = projects.find(
        (candidate) =>
          path === `/supervisor/projects/${candidate.id}/installation`,
      );
      if (project) return route.fulfill({ json: { root, project } });
      return route.fulfill({
        json: path.endsWith("/installations")
          ? {
              installations: [
                {
                  root,
                  frontend: { wire: 2, selected: null, available: true },
                },
              ],
            }
          : path.includes("/setup")
            ? { activeJob: null }
            : {
                protocol: 1,
                role: "home",
                state,
                installations: 1,
                open: { root, engine: "main" },
              },
      });
    });
    await page.route("**/api/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/projects")
        return route.fulfill({ json: { items: projects, cursor: null } });
      if (
        projects.some((project) => path === `/api/projects/${project.id}/needs`)
      )
        return route.fulfill({ json: { packs: [], extra: [], unknown: [] } });
      if (path === "/api/projects/bookshop")
        return route.fulfill({ json: { project: projects[0] } });
      if (path === "/api/principals") {
        principalReads += 1;
        return route.fulfill({
              json: [
                {
                  principalId: "alice",
                  kind: "person",
                  categories: {},
                  self: true,
                },
              ],
            });
      }
      if (path === "/api/nodes")
        return state === "ready"
          ? route.fulfill({
              json: {
                schemaVersion: 1,
                epoch: 1,
                dinkster: { version: "cold-opening", schemaWire: 2 },
                nodes: {},
              },
            })
          : route.fulfill({
              status: 503,
              json: { error: "engine-not-ready", state },
            });
      if (path === "/api/library/cold-saved") {
        libraryReads += 1;
        return route.fulfill({
          json: {
            id: "cold-saved",
            scope: "local",
            name: recordName,
            digest: "cold-asset",
            mediaType: "application/x-dinkster-workflow+json",
            labels: [],
            created: 1,
            modified: 1,
            revision: 1,
            project: "bookshop",
          },
        });
      }
      if (path === "/api/assets/cold-asset")
        return route.fulfill({
          json: document("cold-saved-document", "Recovered contents"),
        });
      return route.fulfill({
        status: 503,
        json: { error: "engine-not-ready", state },
      });
    });
    await page.goto("/");
    await expect(page.getByTestId("projects-page")).toBeVisible();
    await page.evaluate(
      (saved) =>
        localStorage.setItem(
          "dinkster.person.alice.p.bookshop.openTabs",
          JSON.stringify({
            v: 1,
            active: saved.lineage,
            tabs: [
              {
                title: "Previously selected",
                doc: saved,
                unsaved: false,
                library: { recordId: "cold-saved", revision: 1, baseUrl: "" },
              },
            ],
          }),
        ),
      document("cold-saved-document", "Cached contents"),
    );
    await openProject(page, projects[0]!.name);
    await expect(page.locator(".tab")).toHaveCount(1);
    await expect(page.locator(".tab.active")).toContainText("Restored saved workflow");
    expect(principalReads).toBeGreaterThan(0);
    expect(libraryReads).toBe(1);
    const blankId = await page.evaluate(
      () => window.__dinksterTest!.app.activeTab()!.id,
    );
    if (mode === "stopped-then-failed") {
      await expect(page.getByTestId("engine-start")).toBeVisible();
      state = "failed";
      await expect(page.getByTestId("engine-run-control")).toHaveAttribute(
        "data-state",
        "failed",
        { timeout: 7000 },
      );
      await expect(page.getByTestId("engine-restart")).toBeVisible();
      expect(
        await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.id),
      ).toBe(blankId);
      expect(principalReads).toBeGreaterThan(0);
      state = "starting";
    }
    await expect(page.getByTestId("engine-run-control")).toHaveAttribute(
      "data-state",
      "starting",
      { timeout: 7000 },
    );
    await expect(page.locator(".engine-run-starting")).toBeVisible();
    await expect(page.getByTestId("queue-button")).toBeHidden();
    await page.evaluate(() =>
      window.__dinksterTest!.renderer!.setViewport({
        x: 147,
        y: -63,
        scale: 0.73,
      }),
    );
    expect(
      await page.evaluate(
        () => window.__dinksterTest!.app.activeTab()!.store.revision,
      ),
    ).toBe(0);
    if (mode === "edited") {
      await page.evaluate(() => {
        const app = window.__dinksterTest!.app;
        app.registerSchemas([
          {
            type: "ColdNote",
            displayName: "Cold note",
            category: "test",
            source: "v3",
            isOutputNode: false,
            body: [
              {
                kind: "input",
                id: "text",
                type: { kind: "concrete", name: "STRING" },
                optional: false,
                widget: { widgetType: "STRING", default: "", options: {} },
              },
            ],
          },
        ] as never);
        const tab = app.activeTab()!;
        const result = tab.store.dispatch({
          command: "node.add",
          params: {
            graphId: tab.store.doc.root,
            type: "ColdNote",
            values: { text: "Edited without a ready engine" },
            position: { x: 80, y: 120 },
          },
        });
        if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      });
    }
    const draft = await page.evaluate(() =>
      JSON.parse(
        JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc),
      ),
    );
    await page.screenshot({
      path: testInfo.outputPath(`cold-${mode}-before.png`),
    });
    state = "ready";
    await expect(
      page.locator(".tab").filter({ hasText: "Restored saved workflow" }),
    ).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("engine-run-control")).toHaveAttribute(
      "data-state",
      "ready",
    );
    await expect(page.locator(".engine-run-starting")).toHaveCount(0);
    await expect(page.getByTestId("queue-button")).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          (
            window
              .__dinksterTest!.app.tabs.get()
              .find((tab) => tab.id === "cold-saved-document")!.store
              .doc as unknown as WorkflowDocument
          ).meta?.description,
      ),
    ).toBe("Recovered contents");
    if (mode === "edited") {
      await expect(page.locator(".tab")).toHaveCount(1);
      expect(
        await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.id),
      ).toBe(blankId);
      expect(
        await page.evaluate(() =>
          JSON.parse(
            JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc),
          ),
        ),
      ).toEqual(draft);
      expect(
        await page.evaluate(() =>
          Object.values(
            window.__dinksterTest!.app.activeTab()!.store.doc.graphs,
          )
            .flatMap((graph) => Object.values(graph.nodes))
            .map((node) => node.values["text"]),
        ),
      ).toEqual([undefined, "Edited without a ready engine"]);
    } else {
      await expect(page.locator(".tab")).toHaveCount(1);
      await expect(page.locator(".tab.active")).toContainText(
        "Restored saved workflow",
      );
      expect(
        await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.id),
      ).toBe(blankId);
    }
    expect(principalReads).toBeGreaterThan(0);
    expect(libraryReads).toBe(1);
    await page.screenshot({
      path: testInfo.outputPath(`cold-${mode}-after.png`),
    });
    const restoredIds = await page.evaluate(() =>
      window.__dinksterTest!.app.tabs.get().map((tab) => tab.id),
    );
    recordName = "Must not restore on reconnect";
    state = "failed";
    await expect(page.getByTestId("engine-run-control")).toHaveAttribute(
      "data-state",
      "failed",
      { timeout: 7000 },
    );
    await expect(page.locator(".tab")).toHaveCount(restoredIds.length);
    state = "ready";
    await expect(page.getByTestId("engine-run-control")).toHaveAttribute(
      "data-state",
      "ready",
      { timeout: 7000 },
    );
    expect(
      await page.evaluate(() =>
        window.__dinksterTest!.app.tabs.get().map((tab) => tab.id),
      ),
    ).toEqual(restoredIds);
    await expect(
      page.locator(".tab").filter({ hasText: "Must not restore on reconnect" }),
    ).toHaveCount(0);
    expect(principalReads).toBeGreaterThan(0);
    expect(libraryReads).toBe(1);
  });
}
