import { expect, test } from "../visual.js";
import { evidencePath } from "./evidence-output.js";

test("library pause wait notices keep existing content in place, surface bounded and disconnected-write errors, and resume automatically", async ({
  page,
}) => {
  const root = "/installs/Nightly";
  const projects = [
    {
      id: "bookshop",
      uid: "48bb018e-5b17-4e68-bd81-c6412c4bcd71",
      name: "Bookshop diorama",
      created: "2026-01-01T00:00:00Z",
      revision: 1,
      deleted: false,
      filesFolder: "/projects/Bookshop diorama",
      packs: { extra: [] },
      environment: null,
      accountProject: null,
    },
    {
      id: "lanterns",
      uid: "48bb018e-5b17-4e68-bd81-c6412c4bcd72",
      name: "Mountain lanterns",
      created: "2026-01-02T00:00:00Z",
      revision: 1,
      deleted: false,
      filesFolder: "/projects/Mountain lanterns",
      packs: { extra: [] },
      environment: null,
      accountProject: null,
    },
  ];
  let status: Record<string, unknown> = {
    protocol: 1,
    role: "home",
    state: "stopped",
    installations: 1,
  };
  let delayProjectsRead: Promise<void> | undefined;
  let libraryPostCalls = 0;

  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.route("**/supervisor/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/supervisor/status")
      return route.fulfill({ json: status });
    if (url.pathname === "/supervisor/installations") {
      return route.fulfill({
        json: {
          installations: [
            {
              root,
              name: "Nightly",
              frontend: { wire: 2, selected: null, available: true },
            },
          ],
        },
      });
    }
    if (url.pathname === "/supervisor/engine") {
      const target = JSON.parse(route.request().postData() ?? "{}") as {
        root: string;
        engine: string;
      };
      status = { ...status, open: target };
      return route.fulfill({ json: status });
    }
    if (/^\/supervisor\/projects\/[^/]+\/installation$/.test(url.pathname)) {
      return route.fulfill({ json: { root } });
    }
    if (url.pathname.endsWith("/usage"))
      return route.fulfill({ json: { projects: 2 } });
    if (url.pathname.endsWith("/space"))
      return route.fulfill({
        json: { space: { allocatedBytes: 1024 * 1024 * 640 } },
      });
    return route.fulfill({ json: { activeJob: null } });
  });
  await page.route("**/api/**", async (route) => {
    const reqUrl = new URL(route.request().url());
    const path = reqUrl.pathname;
    const method = route.request().method();
    if (path === "/api/projects") {
      if (delayProjectsRead) await delayProjectsRead;
      return route.fulfill({ json: { items: projects, cursor: null } });
    }
    const matched = projects.find(
      (entry) => path === `/api/projects/${entry.id}`,
    );
    if (matched) return route.fulfill({ json: { project: matched } });
    if (/^\/api\/projects\/[^/]+\/needs$/.test(path))
      return route.fulfill({
        json: { packs: [], installed: [], extra: [], unknown: [] },
      });
    if (/^\/api\/projects\/[^/]+\/outputs$/.test(path))
      return route.fulfill({ json: { assets: [], cursor: null } });
    if (/^\/api\/projects\/[^/]+\/usage$/.test(path))
      return route.fulfill({ json: { outputs: 4, bytes: 12_582_912 } });
    if (/^\/api\/projects\/[^/]+\/opened$/.test(path))
      return route.fulfill({ json: {} });
    if (path === "/api/principals")
      return route.fulfill({
        json: [
          { principalId: "local", kind: "person", categories: {}, self: true },
        ],
      });
    if (path === "/api/nodes") {
      if (
        status["libraryPause"] === "moving" ||
        status["libraryPause"] === "updating"
      ) {
        const moving = status["libraryPause"] === "moving";
        return route.fulfill({
          status: 503,
          json: {
            error: moving ? "Moving library..." : "Updating library...",
            code: moving ? "library-moving" : "library-updating",
            message: moving ? "Moving library..." : "Updating library...",
          },
        });
      }
      return route.fulfill({
        json: {
          schemaVersion: 1,
          epoch: 1,
          dinkster: { version: "0.0.19", schemaWire: 2 },
          nodes: {
            "dinkster.image.empty_image": {
              schemaVersion: 2,
              nodeType: "dinkster.image.empty_image",
              version: 1,
              displayName: "Empty Image",
              category: "image",
              body: [
                {
                  kind: "input",
                  id: "width",
                  type: { kind: "concrete", types: ["INT"] },
                  required: true,
                  default: 64,
                  widget: { type: "NUMBER", min: 1, max: 16384 },
                },
                {
                  kind: "input",
                  id: "height",
                  type: { kind: "concrete", types: ["INT"] },
                  required: true,
                  default: 64,
                  widget: { type: "NUMBER", min: 1, max: 16384 },
                },
                {
                  kind: "input",
                  id: "batch_size",
                  type: { kind: "concrete", types: ["INT"] },
                  required: true,
                  default: 1,
                  widget: { type: "NUMBER", min: 1, max: 4096 },
                },
                {
                  kind: "input",
                  id: "color",
                  type: { kind: "concrete", types: ["INT"] },
                  required: true,
                  default: 0,
                  widget: { type: "NUMBER", min: 0, max: 16777215 },
                },
                {
                  kind: "output",
                  id: "IMAGE",
                  type: { kind: "concrete", types: ["IMAGE"] },
                },
              ],
            },
            "dinkster.image.image_scale_by": {
              schemaVersion: 2,
              nodeType: "dinkster.image.image_scale_by",
              version: 1,
              displayName: "Scale Image",
              category: "image",
              body: [
                {
                  kind: "input",
                  id: "image",
                  type: { kind: "concrete", types: ["IMAGE"] },
                  required: true,
                },
                {
                  kind: "input",
                  id: "upscale_method",
                  type: { kind: "concrete", types: ["STRING"] },
                  required: true,
                  default: "nearest-exact",
                },
                {
                  kind: "input",
                  id: "scale_by",
                  type: { kind: "concrete", types: ["FLOAT"] },
                  required: true,
                  default: 1,
                  widget: { type: "NUMBER", min: 0.01, max: 8 },
                },
                {
                  kind: "output",
                  id: "IMAGE",
                  type: { kind: "concrete", types: ["IMAGE"] },
                },
              ],
            },
            "dinkster.image.preview_image": {
              schemaVersion: 2,
              nodeType: "dinkster.image.preview_image",
              version: 1,
              displayName: "Preview Image",
              category: "image",
              outputNode: true,
              body: [
                {
                  kind: "input",
                  id: "images",
                  type: { kind: "concrete", types: ["IMAGE"] },
                  required: true,
                },
              ],
            },
          },
        },
      });
    }
    if (path === "/api/assets/availability")
      return route.fulfill({ json: { statuses: [] } });
    if (path === "/api/assets" && method === "POST") {
      return route.fulfill({
        json: { digest: "blake3:" + "a".repeat(64), size: 256 },
      });
    }
    if (path === "/api/library" && method === "POST") {
      libraryPostCalls += 1;
      return route.fulfill({
        status: 503,
        json: {
          error:
            "Lost the library connection. Your last change may have saved; check it before trying again.",
          code: "disconnected",
          message:
            "Lost the library connection. Your last change may have saved; check it before trying again.",
        },
      });
    }
    if (path === "/api/mounts")
      return route.fulfill({ json: { mounts: [], mountChangesAllowed: true } });
    if (path === "/api/workers")
      return route.fulfill({ json: { workers: [] } });
    if (path === "/api/diagnostics")
      return route.fulfill({ json: { diagnostics: [] } });
    if (path === "/api/library")
      return route.fulfill({ json: { records: [] } });
    return route.fulfill({ json: {} });
  });
  await page.route("**/memory/**", (route) => route.fulfill({ json: {} }));
  await page.routeWebSocket("**/api/events?*", () => {});

  // 1. Projects page: menu interaction check + opening during library upgrade wait (zero layout shift).
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(
    page.getByRole("heading", { name: "Bookshop diorama", exact: true }),
  ).toBeVisible();
  const detailPanel = page.locator(".dinkster-projects-detail");
  const detailBefore = await detailPanel.boundingBox();

  const projectMenu = page
    .locator(".dinkster-project-header")
    .getByRole("button", { name: "Project actions" });
  await projectMenu.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  status = {
    protocol: 1,
    role: "home",
    state: "starting",
    installations: 1,
    detail: "Updating library...",
    libraryPause: "updating",
    open: { root, engine: "main" },
  };
  await page.getByTestId("projects-open").click();
  await expect(page.getByTestId("library-pause-status")).toHaveText(
    "Updating library... Your project opens when it finishes.",
  );
  await expect(
    page.locator('[role="option"][aria-selected="true"]'),
  ).toContainText("Updating library... Your project opens when it finishes.");
  expect(await detailPanel.boundingBox()).toEqual(detailBefore);
  await page.screenshot({
    path: evidencePath("issue-2057", "upgrade-wait-projects.png"),
  });

  // 2. Upgrade finishes -> pending open continues once automatically into the editor; draw workflow + unsent edit.
  status = {
    protocol: 1,
    role: "home",
    state: "ready",
    installations: 1,
    open: { root, engine: "main" },
  };
  await expect(page.getByTestId("app-shell")).toHaveAttribute(
    "data-view",
    "editor",
    { timeout: 7000 },
  );
  const canvasStage = page.locator(".canvas-stage").first();
  await expect(canvasStage).toBeVisible();
  await expect(page.getByTestId("queue-button")).toBeVisible({ timeout: 7000 });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__dinksterTest?.app.backends
            .get()[0]
            ?.registry.get()
            ?.schemas.has("dinkster.image.empty_image") === true,
      ),
    )
    .toBe(true);
  const editedNodeId = await page.evaluate(async () => {
    const testBridge = window.__dinksterTest!;
    const doc = testBridge.syntheticWorkflow({
      chains: 1,
      chainLength: 3,
      reroutes: false,
    });
    const diagnostics = await (
      testBridge.app as unknown as {
        openDocument: (d: unknown, t: string) => Promise<readonly unknown[]>;
      }
    ).openDocument(doc, "Bookshop lighting draft");
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics));
    const active = testBridge.app.activeTab()!;
    const rootGraphId = active.store.doc.root;
    const firstId = Object.keys(
      active.store.doc.graphs[rootGraphId]!.nodes,
    )[0]!;
    active.store.dispatch({
      command: "node.setTitle",
      params: {
        graphId: rootGraphId,
        nodeId: firstId,
        title: "Warm lantern key light (unsaved)",
      },
    });
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    return firstId;
  });
  await expect(
    page.locator('[role="tab"]', { hasText: "Bookshop lighting draft" }),
  ).toBeVisible();
  await page.evaluate(() =>
    (
      window.__dinksterTest!.app as unknown as {
        commands: { get: (id: string) => { run: () => void } | undefined };
      }
    ).commands
      .get("view.fit")
      ?.run(),
  );
  const tabStrip = page.locator(".tab-strip").first();
  const stageToolbar = page.locator(".canvas-stage-toolbar").first();
  const nodeSceneRects = () =>
    page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="graph-canvas"]');
      const renderer = window.__dinksterTest?.renderer;
      if (!canvas || !renderer) return [];
      const canvasRect = canvas.getBoundingClientRect();
      const vp = renderer.getViewport();
      return renderer.getScene().nodes.map((node) => ({
        id: node.id,
        unrecognized: node.unrecognized === true,
        left:
          Math.round((canvasRect.left + node.x * vp.scale + vp.x) * 100) / 100,
        top:
          Math.round((canvasRect.top + node.y * vp.scale + vp.y) * 100) / 100,
      }));
    });
  await expect.poll(async () => (await nodeSceneRects()).length).toBe(3);
  await page.evaluate(() =>
    (
      window.__dinksterTest!.app as unknown as {
        commands: { get: (id: string) => { run: () => void } | undefined };
      }
    ).commands
      .get("view.fit")
      ?.run(),
  );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const readyTabBounds = await tabStrip.boundingBox();
  const readyToolbarBounds = await stageToolbar.boundingBox();
  const readyCanvasBounds = await canvasStage.boundingBox();
  const readyNodes = await nodeSceneRects();
  expect(readyNodes).toHaveLength(3);
  expect(readyNodes.every((node) => !node.unrecognized)).toBe(true);
  expect(
    await page.evaluate(() => window.__dinksterTest!.app.problems.get()),
  ).toEqual([]);
  await expect(page.getByTestId("status-problems")).toHaveCount(0);
  await page.screenshot({
    path: evidencePath("issue-2057", "editor-before-pause.png"),
  });

  // 3. Library move wait on retained editor: graph, tab, and unsent edit stay put with zero layout shift.
  status = {
    protocol: 1,
    role: "home",
    state: "ready",
    installations: 1,
    libraryPause: "moving",
    open: { root, engine: "main" },
  };
  await expect(page.getByTestId("library-pause-status")).toHaveText(
    "Moving library... Actions continue when it finishes.",
    { timeout: 5000 },
  );
  await expect(page.getByTestId("engine-run-control")).toContainText(
    "Moving library...",
  );
  // Deferring a schema refresh during the pause enters 'waiting' and reloads once libraryPause clears.
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app as unknown as {
      backends: {
        get: () => readonly {
          schemaState: { get: () => { status: string } };
        }[];
      };
      refreshBackendSchemas: (backend: unknown) => Promise<void>;
    };
    await app.refreshBackendSchemas(app.backends.get()[0]!);
  });
  expect(
    await page.evaluate(
      () =>
        (
          window.__dinksterTest!.app.backends.get()[0] as unknown as {
            schemaState: { get: () => { status: string } };
          }
        ).schemaState.get().status,
    ),
  ).toBe("waiting");
  expect(await canvasStage.boundingBox()).toEqual(readyCanvasBounds);
  expect(await nodeSceneRects()).toEqual(readyNodes);
  expect(
    await page.evaluate((nodeId) => {
      const active = window.__dinksterTest!.app.activeTab()!;
      return active.store.doc.graphs[active.store.doc.root]!.nodes[nodeId]!
        .title;
    }, editedNodeId),
  ).toBe("Warm lantern key light (unsaved)");
  await page.screenshot({
    path: evidencePath("issue-2057", "move-wait-retained-editor.png"),
  });

  // 4. Resume from move reloads deferred schemas and draws nodes normally; mid-write connection loss overlays with 0 px shift.
  status = {
    protocol: 1,
    role: "home",
    state: "ready",
    installations: 1,
    open: { root, engine: "main" },
  };
  await expect(page.getByTestId("library-pause-status")).toHaveCount(0, {
    timeout: 5000,
  });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window.__dinksterTest!.app.backends.get()[0] as unknown as {
              schemaState: { get: () => { status: string } };
            }
          ).schemaState.get().status,
      ),
    )
    .toBe("ready");
  expect(await tabStrip.boundingBox()).toEqual(readyTabBounds);
  expect(await stageToolbar.boundingBox()).toEqual(readyToolbarBounds);
  expect(await canvasStage.boundingBox()).toEqual(readyCanvasBounds);
  expect(await nodeSceneRects()).toEqual(readyNodes);
  await page.screenshot({
    path: evidencePath("issue-2057", "resumed-editor.png"),
  });

  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app as unknown as {
      activeTab: () => { id: string };
      saveWorkflow: (id: string) => Promise<boolean>;
    };
    await app.saveWorkflow(app.activeTab().id);
  });
  expect(libraryPostCalls).toBe(1);
  const writeBanner = page.getByTestId("library-error-banner");
  await expect(writeBanner).toContainText(
    "Lost the library connection. Your last change may have saved; check it before trying again.",
  );
  expect(await tabStrip.boundingBox()).toEqual(readyTabBounds);
  expect(await stageToolbar.boundingBox()).toEqual(readyToolbarBounds);
  expect(await canvasStage.boundingBox()).toEqual(readyCanvasBounds);
  expect(await nodeSceneRects()).toEqual(readyNodes);
  await page.screenshot({
    path: evidencePath("issue-2057", "write-lost-retained-editor.png"),
  });
  await writeBanner.getByRole("button", { name: "Dismiss error" }).click();
  await expect(writeBanner).toHaveCount(0);
  expect(await tabStrip.boundingBox()).toEqual(readyTabBounds);
  expect(await stageToolbar.boundingBox()).toEqual(readyToolbarBounds);
  expect(await canvasStage.boundingBox()).toEqual(readyCanvasBounds);
  expect(await nodeSceneRects()).toEqual(readyNodes);
  await page.screenshot({
    path: evidencePath("issue-2057", "write-lost-editor-without-banner.png"),
  });

  // 5. Refreshing Projects page during upgrade -> resumed refreshed page -> bounded admission error banner with 0 px shift.
  let releaseProjects!: () => void;
  delayProjectsRead = new Promise<void>((resolve) => {
    releaseProjects = resolve;
  });
  status = {
    protocol: 1,
    role: "home",
    state: "starting",
    installations: 1,
    detail: "Updating library...",
    libraryPause: "updating",
  };
  await page.goto("/");
  await expect(page.getByTestId("projects-page")).toBeVisible();
  await expect(page.getByTestId("library-pause-status")).toHaveText(
    "Updating library... Your project opens when it finishes.",
  );
  await expect(page.getByTestId("setup-form")).toHaveCount(0);
  status = {
    protocol: 1,
    role: "home",
    state: "ready",
    installations: 1,
    open: { root, engine: "main" },
  };
  delayProjectsRead = undefined;
  releaseProjects();
  await expect(
    page.getByRole("heading", { name: "Bookshop diorama", exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("library-pause-status")).toHaveCount(0, {
    timeout: 5000,
  });
  await expect(page.getByTestId("projects-engine-status")).toHaveText(
    "Nightly is ready",
    { timeout: 5000 },
  );
  await page.screenshot({
    path: evidencePath("issue-2057", "resumed-refreshed-projects.png"),
  });

  // Bounded 30s admission exhaustion overlays a dismissible error banner with 0 px shift on headings and cards.
  await page.getByRole("option", { name: /Mountain lanterns/ }).click();
  const listHeading = page.locator(".dinkster-projects-list-header");
  const detailHeading = page.getByRole("heading", {
    name: "Mountain lanterns",
    exact: true,
  });
  const factsCard = page.locator(".dinkster-project-facts-box").first();
  const openButton = page.getByTestId("projects-open");
  const listHeadingBefore = await listHeading.boundingBox();
  const detailHeadingBefore = await detailHeading.boundingBox();
  const factsBefore = await factsCard.boundingBox();
  const openButtonBefore = await openButton.boundingBox();

  status = {
    protocol: 1,
    role: "home",
    state: "starting",
    installations: 1,
    libraryPause: "updating",
  };
  await openButton.click();
  await expect(page.getByTestId("library-pause-status")).toHaveText(
    "Updating library... Your project opens when it finishes.",
  );
  status = {
    protocol: 1,
    role: "home",
    state: "failed",
    installations: 1,
    detail:
      "Library update did not start: it is still in use. Nothing was changed.",
  };
  const projectsBanner = page.getByTestId("projects-library-error-banner");
  await expect(projectsBanner.locator('[role="alert"]')).toContainText(
    "Library update did not start: it is still in use. Nothing was changed.",
  );
  await expect(openButton).toHaveText("Try again");
  expect(await listHeading.boundingBox()).toEqual(listHeadingBefore);
  expect(await detailHeading.boundingBox()).toEqual(detailHeadingBefore);
  expect(await factsCard.boundingBox()).toEqual(factsBefore);
  expect((await openButton.boundingBox())?.y).toBe(openButtonBefore?.y);
  await page.screenshot({
    path: evidencePath("issue-2057", "bounded-error-projects.png"),
  });
  await projectsBanner.getByRole("button", { name: "Dismiss error" }).click();
  await expect(projectsBanner).toHaveCount(0);
  expect(await listHeading.boundingBox()).toEqual(listHeadingBefore);
  expect(await detailHeading.boundingBox()).toEqual(detailHeadingBefore);
  expect(await factsCard.boundingBox()).toEqual(factsBefore);
  await page.screenshot({
    path: evidencePath(
      "issue-2057",
      "bounded-error-projects-without-banner.png",
    ),
  });
});
