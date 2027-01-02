import {
  chooseLibrarySource,
  expect,
  nativeAppViewTest as test,
  subgraphMarkPoint,
  waitForWorkspaceReady,
  type Page,
  chooseRunScope,
} from "./fixtures.js";
import type { Route } from "@playwright/test";
import english from "../../app/src/locales/en.json" with { type: "json" };

test.use({ timezoneId: "UTC" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-01-01T00:00:00Z"));
  await page.route("/api/**", emptyVisualBackend);
  await page.route(
    "https://registry.dinkster.org/static/replacements/index.json",
    (route) => route.fulfill({ json: { schemaVersion: 1, items: [] } }),
  );
  await page.route("/memory/**", (route) =>
    route.fulfill({ status: 502, body: "visual fixture unavailable" }),
  );
  await page.route("/supervisor/**", (route) =>
    route.fulfill({ status: 404, body: "visual fixture unavailable" }),
  );
  await page.routeWebSocket("**/api/events?*", () => {});
});

const screenshot = async (
  page: Page,
  name: string,
  immediate = false,
): Promise<void> => {
  if (immediate) {
    expect(await page.screenshot({ animations: "disabled" })).toMatchSnapshot(
      `${name}.png`,
      {
        maxDiffPixelRatio: 0.002,
      },
    );
    return;
  }
  await expect(page).toHaveScreenshot(`${name}.png`, {
    animations: "disabled",
    maxDiffPixelRatio: 0.002,
  });
};

const boot = async (page: Page): Promise<void> => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await waitForWorkspaceReady(page);
  await expect(page.getByTestId("status-connection")).toHaveAttribute(
    "data-state",
    "connected",
  );
};

test("panel content fades from its own edge and settles under reduced motion", async ({
  page,
}) => {
  await boot(page);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
  for (const side of ["left", "right", "bottom"] as const) {
    const toggle = (open: boolean) =>
      page.evaluate(
        ({ side, open }) => {
          window.__dinksterTest!.app.dock.setOpen(side, open);
        },
        { side, open },
      );
    const content = page.getByTestId(`dock-zone-${side}`);
    const sample = () =>
      content.evaluate((element, edge) => {
        const style = getComputedStyle(element);
        const transform = new DOMMatrix(style.transform);
        return {
          opacity: Number(style.opacity),
          offset: edge === "bottom" ? transform.m42 : transform.m41,
        };
      }, side);
    await toggle(false);
    await page.clock.runFor(240);
    await toggle(true);
    await page.clock.runFor(32);
    const entering = await sample();
    expect(entering.opacity).toBeGreaterThan(0);
    expect(entering.opacity).toBeLessThan(1);
    if (side === "left") {
      expect(entering.offset).toBeGreaterThan(-12);
      expect(entering.offset).toBeLessThan(0);
    } else {
      expect(entering.offset).toBeGreaterThan(0);
      expect(entering.offset).toBeLessThan(12);
    }
    await toggle(false);
    expect(await sample()).toEqual(entering);
    await page.clock.runFor(16);
    expect((await sample()).opacity).toBeLessThan(entering.opacity);
    await toggle(true);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(sample).toEqual({ opacity: 1, offset: 0 });
    await toggle(false);
    await expect(content).toHaveCount(0);
    await toggle(true);
    expect(await sample()).toEqual({ opacity: 1, offset: 0 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
});

for (const theme of ["dark"] as const) {
  test(`side and bottom panel selected tabs in ${theme} theme`, async ({
    page,
  }) => {
    await page.route("/memory/status*", (route) =>
      route.fulfill({
        json: {
          devices: {},
          queue: { queued: 0, running: [], maxRunningJobs: 1, paused: false },
          memoryGovernor: null,
          leases: null,
        },
      }),
    );
    await page.addInitScript((selected) => {
      localStorage.setItem(
        "dinkster.settings",
        JSON.stringify({ v: 1, values: { "dinkster.theme": selected } }),
      );
    }, theme);
    await page.route("/memory/status*", (route) =>
      route.fulfill({
        json: {
          devices: {},
          queue: { queued: 0, running: [], maxRunningJobs: 1, paused: false },
          memoryGovernor: null,
          leases: null,
        },
      }),
    );
    await boot(page);
    await closeGallery(page);
    await page.getByTestId("bottom-panel-toggle").click();
    await page.evaluate(() =>
      window.__dinksterTest!.app.dock.dock("node-help", "bottom"),
    );
    for (const zone of ["right", "bottom"] as const) {
      const panel = page.getByTestId(`dock-zone-${zone}`);
      const selected = panel.getByRole("tab", { selected: true });
      const inactive = panel
        .getByRole("tab", { selected: false })
        .filter({ visible: true })
        .first();
      await expect(selected).toBeVisible();
      await expect(inactive).toBeVisible();
      const id = await inactive.getAttribute("data-tab-id");
      await inactive.click();
      await expect(panel.locator(`[data-tab-id="${id}"]`)).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      const focused = panel.locator(`[data-tab-id="${id}"]`);
      await expect(focused).toBeFocused();
      expect(
        await focused.evaluate((element) => element.matches(":focus-visible")),
      ).toBe(true);
      const clipped = await focused.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const extent =
          Number.parseFloat(style.outlineWidth) +
          Number.parseFloat(style.outlineOffset);
        const failures: string[] = [];
        for (
          let ancestor = element.parentElement;
          ancestor !== null;
          ancestor = ancestor.parentElement
        ) {
          const clip = getComputedStyle(ancestor);
          const box = ancestor.getBoundingClientRect();
          const left = box.left + ancestor.clientLeft;
          const top = box.top + ancestor.clientTop;
          if (
            /hidden|clip|auto|scroll/.test(clip.overflowX) &&
            (bounds.left - extent < left ||
              bounds.right + extent > left + ancestor.clientWidth)
          )
            failures.push(`${ancestor.className}: horizontal`);
          if (
            /hidden|clip|auto|scroll/.test(clip.overflowY) &&
            (bounds.top - extent < top ||
              bounds.bottom + extent > top + ancestor.clientHeight)
          )
            failures.push(`${ancestor.className}: vertical`);
        }
        return failures;
      });
      expect(clipped).toEqual([]);
      await panel.locator(`[data-tab-id="${id}"]`).blur();
      await page.mouse.move(600, 400);
      await expect(page.getByTestId("app-tooltip")).toBeHidden();
      if (zone === "bottom")
        await page.evaluate(() => {
          const app = window.__dinksterTest!.app as unknown as {
            clearLogs(): void;
            recordHostLog(
              severity: "info",
              source: string,
              message: string,
            ): void;
          };
          app.clearLogs();
          app.recordHostLog("info", "Local", "connecting");
          app.recordHostLog("info", "Local", "connected");
        });
      await expect(panel).toHaveScreenshot(`panel-tabs-${zone}-${theme}.png`, {
        animations: "disabled",
      });
    }
  });
}

const closeGallery = async (page: Page): Promise<void> => {
  const close = page.getByRole("button", {
    name: "Close Templates",
    exact: true,
  });
  if ((await close.count()) > 0 && (await close.first().isVisible()))
    await close.first().click();
  await expect(page.getByTestId("templates-page")).toBeHidden();
};

test("minimap bar stays fixed across zoom digit counts and fits the maximum zoom", async ({
  page,
}, testInfo) => {
  await boot(page);
  await closeGallery(page);
  await expect(page.getByTestId("graph-canvas")).toBeVisible();
  await expect(page.getByTestId("minimap")).toBeVisible();
  const level = page.getByTestId("canvas-zoom-level");
  const bar = page.locator(".canvas-corner-bar");
  const measurements = [];
  for (const percent of [100, 5, 98, 400]) {
    await level.click();
    await page
      .getByTestId("canvas-zoom-menu")
      .locator(".dinkster-canvas-closed-row-open")
      .click();
    await page.getByTestId("canvas-zoom-input").fill(String(percent));
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("canvas-zoom-menu")).toBeHidden();
    await expect(level).toHaveText(`${percent}%`);
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__dinksterTest!.renderer!.getViewport().scale,
        ),
      )
      .toBe(percent / 100);
    await page.mouse.move(0, 0);
    await level.blur();
    await page.screenshot({
      path: testInfo.outputPath(`minimap-zoom-${percent}.png`),
    });
    measurements.push(
      await bar.evaluate((element) => {
        const bar = element.getBoundingClientRect();
        const value = element.querySelector(".canvas-zoom-level > span")!;
        const bounds = value.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(value);
        const ink = text.getBoundingClientRect();
        return {
          x: bar.x,
          width: bar.width,
          valueRight: bounds.right,
          textRight: ink.right,
          fits: ink.left >= bounds.left && ink.right <= bounds.right,
        };
      }),
    );
  }
  console.log("Minimap zoom geometry:", measurements);
  for (const measured of measurements) {
    expect(measured.x).toBe(measurements[0]!.x);
    expect(measured.width).toBe(measurements[0]!.width);
    expect(measured.valueRight).toBe(measurements[0]!.valueRight);
    expect(measured.textRight).toBeCloseTo(measured.valueRight, 0);
    expect(measured.fits).toBe(true);
  }
});

for (const theme of ["dark"] as const) {
  test("a load ignores saved and URL light choices before any script", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => {
      localStorage.setItem(
        "dinkster.settings",
        JSON.stringify({ v: 1, values: { "dinkster.theme": "light" } }),
      );
    });
    await page.route(/\.(js|css)(\?.*)?$/, (route) => route.abort());
    await page.goto("/");
    await expect(page.locator("body")).toHaveCSS(
      "background-color",
      "rgb(9, 13, 13)",
    );
    await page.goto("/?dinksterTheme=light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator("body")).toHaveCSS(
      "background-color",
      "rgb(9, 13, 13)",
    );
  });

  test(`brand assets stay ${theme} despite a saved light choice and light system`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.route("/api/templates*", (route) =>
      route.fulfill({ json: { templates: [] } }),
    );
    await page.route("/api/models/settings*", (route) =>
      route.fulfill({
        json: {
          settings: { version: 1, locations: [], downloadLocation: null },
          locations: [],
          revision: "r1",
          project: "default",
          changesAllowed: true,
          restartRequired: false,
          pendingRemovals: [],
        },
      }),
    );
    await page.addInitScript(() => {
      localStorage.setItem(
        "dinkster.settings",
        JSON.stringify({ v: 1, values: { "dinkster.theme": "light" } }),
      );
    });
    let releaseSymbol!: () => void;
    const symbolReady = new Promise<void>((resolve) => {
      releaseSymbol = resolve;
    });
    let delayedSymbols = 0;
    await page.route(
      /\/branding\/svg\/dinkster-symbol-color\.svg(?:\?.*)?$/,
      async (route) => {
        if (route.request().resourceType() !== "image") return route.continue();
        delayedSymbols += 1;
        await symbolReady;
        await route.continue();
      },
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__dinksterTest?.app !== undefined);
    const headerBefore = await page
      .locator(".dinkster-window-toolbar-host")
      .boundingBox();
    const trigger = page.getByTestId("dinkster-menu-button");
    await expect.poll(() => delayedSymbols).toBeGreaterThan(0);
    const triggerBefore = await trigger.boundingBox();
    const symbolBefore = (await trigger.locator("img:visible").boundingBox())!;
    expect(symbolBefore.width).toBe(22);
    expect(symbolBefore.height).toBe(22);
    releaseSymbol();
    await expect
      .poll(() =>
        trigger
          .locator("img:visible")
          .evaluate(
            (image: HTMLImageElement) =>
              image.complete && image.naturalWidth > 0,
          ),
      )
      .toBe(true);
    expect(
      await page.locator(".dinkster-window-toolbar-host").boundingBox(),
    ).toEqual(headerBefore);
    expect(await trigger.boundingBox()).toEqual(triggerBefore);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    expect(
      await page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("dinkster.settings")!).values[
            "dinkster.theme"
          ],
      ),
    ).toBe("light");
    await expect(trigger).toHaveAccessibleName("Dinkster");
    await expect(trigger.locator("img:visible")).toHaveAttribute(
      "src",
      /dinkster-symbol-color\.svg/,
    );
    await expect(trigger.locator(".dinkster-wordmark")).toHaveCount(0);
    const expectedFrame =
      theme === "dark" ? "rgb(9, 13, 13)" : "rgb(237, 239, 242)";
    await expect(page.locator("body")).toHaveCSS(
      "background-color",
      expectedFrame,
    );
    const manifest = await (
      await page.request.get("/manifest.webmanifest")
    ).json();
    expect(manifest.name).toBe("Dinkster");
    for (const icon of manifest.icons) {
      const response = await page.request.get(
        new URL(icon.src, page.url()).href,
      );
      expect(response.ok()).toBe(true);
      expect(response.headers()["content-type"]).toContain("image/png");
    }
    await waitForWorkspaceReady(page);
    await page.evaluate(() => {
      const app = window.__dinksterTest!.app as unknown as {
        readonly backends: {
          get(): readonly {
            readonly templatesEnabled: { set(value: boolean): void };
          }[];
        };
        readonly commands: { get(id: string): { run(): void } };
      };
      app.backends.get()[0]!.templatesEnabled.set(true);
      app.commands.get("workflow.openTemplateGallery").run();
    });
    await expect(page.getByTestId("templates-page")).toBeVisible();
    await screenshot(page, `brand-gallery-${theme}`);
    await closeGallery(page);
    await screenshot(page, `brand-shell-${theme}`);
    await expect(trigger.locator("img:visible")).toHaveAttribute(
      "src",
      /dinkster-symbol-color\.svg/,
    );
    await page.addStyleTag({
      content:
        '.dinkster-window-toolbar-host[data-platform="win32"] { padding-right:148px }',
    });
    const header = page.locator(".dinkster-window-toolbar-host");
    await header.evaluate((node) => {
      (node as HTMLElement).dataset["platform"] = "win32";
    });
    await page.setViewportSize({ width: 390, height: 900 });
    await expect(trigger).toHaveAccessibleName("Dinkster");
    // The D symbol alone, filling the left bar's 54px column inside the bar's 12px padding.
    expect((await trigger.boundingBox())!.width).toBe(30);
    // The panel switches leave once the toolbar observes its new width.
    await expect(page.getByTestId("rail-toggle")).toHaveCount(0);
    for (const control of await header.locator("button:visible").all()) {
      const box = (await control.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(12);
      expect(box.x + box.width).toBeLessThanOrEqual(242);
      expect(box.y + box.height).toBeLessThanOrEqual(56);
    }
    await page.evaluate(() => {
      const app = window.__dinksterTest!.app;
      app.problems.report(app.activeTab()!.id, [
        {
          severity: "error",
          origin: "runtime",
          code: "toolbar.attention",
          message: "Toolbar attention fixture.",
        },
      ]);
    });
    // The narrow row keeps the right panel switch in the layout menu, so the layout button and
    // its Right panel item carry the attention, and both names read it after the control's name.
    await expect(page.getByTestId("rail-toggle")).toHaveCount(0);
    const layout = page.getByRole("button", {
      name: /^Customize layout, 1 problem/,
    });
    const attention = layout.locator(".dinkster-attention");
    await expect(attention).toHaveText("1");
    await expect(attention).toHaveAttribute("data-tone", "problem");
    const layoutBox = (await layout.boundingBox())!;
    const badgeBox = (await attention.boundingBox())!;
    expect(badgeBox.y).toBeLessThan(layoutBox.y);
    expect(badgeBox.x + badgeBox.width).toBeGreaterThan(
      layoutBox.x + layoutBox.width,
    );
    for (let attempt = 0; attempt < 5; attempt++) {
      await layout.click();
      const right = page.getByRole("menuitemcheckbox", {
        name: /^Right panel, 1 problem/,
      });
      await expect(right.locator(".dinkster-attention")).toHaveText("1");
      await page.keyboard.press("Escape");
      await expect(layout).toBeFocused();
      await trigger.click();
      await expect(trigger).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Escape");
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
      await expect(trigger).toBeFocused();
    }
  });
}

const openDock = async (page: Page, testId: string): Promise<void> => {
  const toggle = page.getByTestId(testId);
  if ((await toggle.getAttribute("aria-pressed")) !== "true")
    await toggle.click();
};

const openRail = async (page: Page, title: string): Promise<void> => {
  const rail = page.getByTestId("dock-zone-right");
  if (!(await rail.isVisible())) await page.getByTestId("rail-toggle").click();
  const tab = rail.getByRole("tab", { name: title, exact: true });
  if ((await tab.count()) > 0 && (await tab.first().isVisible())) {
    await tab.first().click();
    return;
  }
  await rail.getByTestId("dock-zone-overflow-button").click();
  await page
    .getByRole("menuitemradio")
    .filter({ hasText: title })
    .first()
    .click();
};

const openModal = async (page: Page, id: string): Promise<void> => {
  await page.evaluate(
    (panel) =>
      (
        window.__dinksterTest!.app as unknown as {
          readonly modalPanel: { set(value: string): void };
        }
      ).modalPanel.set(panel),
    id,
  );
};

const emptyVisualBackend = async (route: Route): Promise<void> => {
  const path = new URL(route.request().url()).pathname;
  if (path.endsWith("/api/nodes")) {
    await route.fulfill({
      json: {
        schemaVersion: 1,
        epoch: 1,
        dinkster: { version: "visual-fixture", schemaWire: 2 },
        nodes: {},
      },
    });
  } else if (path.endsWith("/api/models/providers/huggingface")) {
    await route.fulfill({
      json: { provider: "huggingface", configured: false },
    });
  } else if (path.endsWith("/api/models/settings")) {
    await route.fulfill({
      json: {
        settings: { version: 1, downloadLocation: null, locations: [] },
        locations: [],
        revision: "visual",
        project: "default",
        changesAllowed: true,
        restartRequired: false,
        pendingRemovals: [],
      },
    });
  } else if (path.endsWith("/api/mounts")) {
    await route.fulfill({ json: { mountChangesAllowed: false, mounts: [] } });
  } else if (path.endsWith("/api/assets/catalog")) {
    await route.fulfill({ json: { assets: [] } });
  } else if (path.endsWith("/api/templates")) {
    await route.fulfill({ json: { templates: [] } });
  } else if (path.endsWith("/api/sessions")) {
    await route.fulfill({ json: { sessions: [] } });
  } else if (path.endsWith("/api/library")) {
    await route.fulfill({ json: { records: [] } });
  } else if (
    path.endsWith("/api/history") ||
    path.endsWith("/api/history/runs")
  ) {
    const params = new URL(route.request().url()).searchParams;
    await route.fulfill({
      json: {
        records: [],
        ...(params.has("workflowLineage")
          ? {
              project: params.get("project"),
              workflowLineage: params.get("workflowLineage"),
            }
          : {}),
      },
    });
  } else if (path.endsWith("/api/projects/default")) {
    await route.fulfill({
      json: {
        project: {
          id: "default",
          name: "Default",
          created: "2026-01-01T00:00:00Z",
          revision: 1,
          deleted: false,
        },
      },
    });
  } else if (path.endsWith("/api/projects/default/needs")) {
    await route.fulfill({
      json: { packs: [], installed: [], extra: [], unknown: [] },
    });
  } else {
    await route.fulfill({ status: 502, body: "visual fixture unavailable" });
  }
};

test("stored runs load their job once in view, show outputs only when chosen, and retain their original identity", async ({
  page,
}, testInfo) => {
  const records = ["stored-good", "stored-failed", "stored-wrong"].map(
    (runId, index) => ({
      runId,
      jobRef: runId,
      scope: "local",
      clientId: `other-browser-${index}`,
      jobId: `shared-job-${index}`,
      state: "completed",
      priority: 0,
      submittedAt: 1767225600 - index * 10,
      finishedAt: 1767225605 - index * 10,
      executed: 1,
      cached: 0,
      skipped: 0,
    }),
  );
  const jobs: string[] = [];
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let historyPages = 0;
  await page.route("**/api/history?*", (route) => {
    historyPages += 1;
    return route.fulfill({ json: { records } });
  });
  await page.route("**/api/history/*", (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1);
    return route.fulfill({
      json: records.find((record) => record.runId === id),
    });
  });
  await page.route("**/api/jobs/by-ref/*", async (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1)!;
    jobs.push(id);
    if (id === "stored-failed") return route.fulfill({ status: 503 });
    const record = records.find((record) => record.runId === id)!;
    if (id === "stored-good") await released;
    return route.fulfill({
      json: {
        ...record,
        jobRef: id === "stored-wrong" ? "another-run" : id,
        outputs: {
          image: {
            result: {
              typeId: "IMAGE",
              fingerprint: "stored-image",
              meta: { shape: [1, 32, 64, 3] },
            },
          },
        },
      },
    });
  });
  const values: URL[] = [];
  await page.route("**/api/values?*", async (route) => {
    const url = new URL(route.request().url());
    values.push(url);
    if (!url.searchParams.has("rendition"))
      return route.fulfill({
        json: {
          available: true,
          descriptor: {
            typeId: "IMAGE",
            fingerprint: "stored-image",
            meta: { shape: [1, 32, 64, 3] },
          },
          renditions: [{ kind: "png", mime: "image/png" }],
        },
      });
    const png = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 32;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#32e6c5";
      context.fillRect(0, 0, 64, 32);
      return canvas.toDataURL("image/png").split(",")[1]!;
    });
    return route.fulfill({
      contentType: "image/png",
      body: Buffer.from(png, "base64"),
      headers: {
        "X-Dinkster-Fingerprint": "stored-image",
        "X-Dinkster-Rendition": "png",
      },
    });
  });
  await boot(page);
  await closeGallery(page);
  await openRail(page, "Runs");
  await chooseRunScope(page, "all");
  const rows = page.getByTestId("collection-entry");
  await expect(rows).toHaveCount(3);
  // Each row in view loads its job once so its square can show what the run made; outputs wait for a choice.
  await expect
    .poll(() => [...jobs].sort())
    .toEqual(["stored-failed", "stored-good", "stored-wrong"]);
  await expect(page.locator(".runs-output-thumbnails")).toHaveCount(0);
  const good = rows.nth(0);
  await good.click();
  await expect(good).toContainText("Loading retained outputs...");
  await page.mouse.move(600, 400);
  await page.keyboard.press("Escape");
  await page.screenshot({
    path: testInfo.outputPath("stored-run-loading.png"),
    animations: "disabled",
  });
  const previousPages = historyPages;
  await page.evaluate(() =>
    window.__dinksterTest!.app.backendsTick.update((value) => value + 1),
  );
  await expect.poll(() => historyPages).toBeGreaterThan(previousPages);
  release();
  await expect(good.locator(".output-thumbnail img")).toHaveJSProperty(
    "naturalWidth",
    64,
  );
  await expect(good.locator(".run-row-thumbnail img")).toHaveJSProperty(
    "naturalWidth",
    64,
  );
  expect([...jobs].sort()).toEqual([
    "stored-failed",
    "stored-good",
    "stored-wrong",
  ]);
  expect(values.length).toBeGreaterThan(0);
  expect(
    values.every(
      (url) =>
        url.searchParams.get("clientId") === "other-browser-0" &&
        url.searchParams.get("jobId") === "shared-job-0",
    ),
  ).toBe(true);
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__dinksterTest!.app.store.executions.get().size,
      ),
    )
    .toBe(0);
  await page.screenshot({
    path: testInfo.outputPath("stored-run-selected.png"),
    animations: "disabled",
  });
  await rows.nth(1).click();
  await expect(rows.nth(1)).toContainText("Could not load outputs.");
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await rows.nth(2).click();
  await expect(rows.nth(2)).toContainText("Could not load outputs.");
  await expect(rows.nth(2).locator(".output-thumbnail")).toHaveCount(0);
  await rows.nth(2).scrollIntoViewIfNeeded();
  await page.mouse.move(600, 400);
  await page.keyboard.press("Escape");
  await page.screenshot({
    path: testInfo.outputPath("stored-run-error.png"),
    animations: "disabled",
  });
  await page.route("**/api/history?*", (route) =>
    route.fulfill({ json: { records: [] } }),
  );
  await chooseRunScope(page, "workflow");
  await chooseRunScope(page, "all");
  const empty = page.getByTestId("runs-panel").getByTestId("collection-empty");
  await expect(empty).toHaveText("No runs yet");
  await expect(
    page.getByTestId("runs-panel").getByTestId("collection-search"),
  ).toHaveCount(0);
  await expect(
    page.getByTestId("runs-panel").getByTestId("collection-source-action"),
  ).toHaveCount(0);
  await expect(
    page
      .getByTestId("runs-panel")
      .getByRole("heading", { name: "Finished", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("stored-runs-empty.png"),
    animations: "disabled",
  });
});

test("App view and in-node value failures stay below their controls without notice blocks", async ({
  page,
}, testInfo) => {
  await boot(page);
  await closeGallery(page);
  await page.route("**/api/choices/panel-state-visual*", (route) =>
    route.fulfill({ status: 503, body: "visual source unavailable" }),
  );
  const restoreDispatch = await page.evaluateHandle(async () => {
    const app = window.__dinksterTest!.app;
    const dispatch = app.dispatchTo.bind(app);
    const editApp = app as unknown as { dispatchEditTo: typeof app.dispatchTo };
    const dispatchEdit = editApp.dispatchEditTo.bind(app);
    const dispatchBackground = app.dispatchEditInBackground.bind(app);
    const refused = (invocation: Parameters<typeof app.dispatchTo>[1]) =>
      (invocation.command === "node.setValue" &&
        ["staticChoice", "notes"].includes(
          (invocation.params as { inputId: string }).inputId,
        )) ||
      invocation.command === "text.splice";
    app.dispatchTo = (tab, invocation) => {
      if (refused(invocation))
        throw new Error("This value could not be saved.");
      return dispatch(tab, invocation);
    };
    editApp.dispatchEditTo = (tab, invocation) => {
      if (refused(invocation))
        throw new Error("This value could not be saved.");
      return dispatchEdit(tab, invocation);
    };
    app.dispatchEditInBackground = (tab, invocation) => {
      if (refused(invocation))
        throw new Error("This value could not be saved.");
      return dispatchBackground(tab, invocation);
    };
    app.registerSchemas([
      {
        type: "AppNoticeVisual",
        displayName: "App feedback",
        category: "test",
        source: "visual",
        isOutputNode: true,
        body: [
          {
            kind: "input",
            id: "count",
            type: { kind: "concrete", name: "INT" },
            optional: false,
            widget: { widgetType: "INT", options: {}, default: 5 },
          },
          {
            kind: "input",
            id: "choice",
            type: { kind: "concrete", name: "COMBO" },
            optional: false,
            widget: {
              widgetType: "COMBO",
              options: {},
              default: "old",
              remote: {
                route: "/api/choices/panel-state-visual",
                maxRetries: 0,
              },
            },
          },
          {
            kind: "input",
            id: "staticChoice",
            type: { kind: "concrete", name: "COMBO" },
            optional: false,
            widget: {
              widgetType: "COMBO",
              options: { options: ["wide", "square"] },
              default: "wide",
            },
          },
          {
            kind: "input",
            id: "notes",
            type: { kind: "concrete", name: "STRING" },
            optional: false,
            widget: {
              widgetType: "STRING",
              options: { multiline: true },
              default: "A quiet lake",
            },
          },
        ],
      },
    ]);
    await app.openDocument(
      {
        format: "dinkster-workflow",
        formatVersion: 1,
        lineage: "app-notice-visual",
        root: "g0",
        graphs: {
          g0: {
            id: "g0",
            name: "root",
            nodes: {
              n: { id: "n", type: "AppNoticeVisual", values: {} },
              below: {
                id: "below",
                type: "AppNoticeVisual",
                values: { notes: "Another node beneath the edited field" },
              },
            },
            links: {},
            nets: {},
            reroutes: {},
            nextOrdinal: 3,
          },
        },
        view: {
          graphs: {
            g0: {
              nodes: {
                n: { position: { x: 100, y: 100 } },
                below: { position: { x: 100, y: 290 } },
              },
            },
          },
        },
        ext: {
          "dinkster.exposed": ["count", "choice", "staticChoice"].map(
            (inputId) => ({ graphId: "g0", nodeId: "n", inputId }),
          ),
        },
      },
      "App feedback",
    );
    return () => {
      app.dispatchTo = dispatch;
      editApp.dispatchEditTo = dispatchEdit;
      app.dispatchEditInBackground = dispatchBackground;
    };
  });
  await page.getByTestId("views-switcher").click();
  await page.getByRole("menuitemradio", { name: "App", exact: true }).click();
  await page.getByTestId("app-view-number").fill("invalid");
  await page.getByTestId("app-view-number").press("Enter");
  await expect(page.getByTestId("app-view-error")).toBeVisible();
  await page.getByTestId("app-view-combo").first().click();
  await expect(page.getByTestId("app-view-remote-error")).toBeVisible();
  await page.evaluate(() =>
    window
      .__dinksterTest!.app.backends.get()[0]!
      .lookupGeneration.update((value) => value + 1),
  );
  await expect(page.getByTestId("app-view-remote-error")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByTestId("app-view-combo").nth(1).click();
  await page.getByRole("option", { name: "square", exact: true }).click();
  await expect(page.getByTestId("app-view-error").last()).toHaveText(
    english["workflow.editRefused"],
  );
  await page.keyboard.press("Escape");
  for (const [width, height] of [
    [1440, 900],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.mouse.move(0, 0);
    await expect(page.getByTestId("app-view-number")).toHaveValue("invalid");
    await page.screenshot({
      path: testInfo.outputPath(`app-control-errors-${width}.png`),
      animations: "disabled",
    });
    await screenshot(page, `app-control-errors-${width}`);
  }
  for (const [row, selector] of [
    [0, "app-view-error"],
    [1, "app-view-remote-error"],
    [2, "app-view-error"],
  ] as const) {
    const controlRow = page.getByTestId("app-view-row").nth(row);
    const error = controlRow.getByTestId(selector);
    expect.soft(await error.getAttribute("class")).toBe("dinkster-field-error");
    expect.soft(await controlRow.locator(".dinkster-message").count()).toBe(0);
    await expect.soft(error.locator("svg")).toHaveCount(1);
    const control = await controlRow
      .locator('input, [data-testid="app-view-combo"]')
      .first()
      .boundingBox();
    const line = await error.boundingBox();
    expect.soft(line!.y).toBeGreaterThanOrEqual(control!.y + control!.height);
  }
  expect
    .soft(await page.getByTestId("app-view-error").first().textContent())
    .toBe("Enter a whole number.");
  await page.getByTestId("app-view-number").fill("11");
  await page.getByTestId("app-view-number").press("Enter");
  await expect(page.getByTestId("app-view-error")).toHaveCount(1);
  expect(
    await page.evaluate(
      () =>
        window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n!
          .values.count,
    ),
  ).toBe(11);
  await page.getByTestId("views-switcher").click();
  await page.getByRole("menuitemradio", { name: "Graph", exact: true }).click();
  await page.evaluate(() =>
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }),
  );
  await page.waitForFunction(() =>
    window
      .__dinksterTest!.renderer!.getScene()
      .nodes.some((node) => node.id === "n"),
  );
  const point = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!;
    const node = renderer.getScene().nodes.find((node) => node.id === "n")!;
    const row = node.layout.rows.find(
      (row) => row.kind === "widget" && row.inputId === "notes",
    )!;
    const canvas = document
      .querySelector('[data-testid="graph-canvas"]')!
      .getBoundingClientRect();
    return {
      x: canvas.left + node.x + node.layout.width / 2,
      y: canvas.top + node.y + row.y + row.height / 2,
    };
  });
  await page.mouse.click(point.x, point.y);
  const editor = page.getByTestId("widget-editor");
  await expect(editor).toHaveAttribute("data-editor-surface", "in-node");
  await editor.locator("textarea").fill("A brighter lake");
  await editor.locator("textarea").press("Control+Enter");
  const error = editor.getByTestId("widget-commit-error");
  await expect(error).toHaveText(
    "Could not set notes to A brighter lake. Nothing changed. Try again.",
  );
  const surface = editor.locator(".app-tooltip");
  for (const [width, height] of [
    [1440, 900],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: testInfo.outputPath(`in-node-error-${width}.png`),
      animations: "disabled",
    });
    await expect(surface).toBeVisible();
    await expect(editor.locator("textarea")).toBeFocused();
    const box = (await surface.boundingBox())!;
    const field = (await editor.boundingBox())!;
    expect(box.x).toBeCloseTo(field.x, 0);
    expect(box.width).toBeLessThanOrEqual(field.width);
    expect(box.y - field.y - field.height).toBeCloseTo(8, 0);
    expect(
      await surface.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      ),
    ).not.toBe("rgba(0, 0, 0, 0)");
  }
  expect.soft(await error.getAttribute("class")).toBe("dinkster-field-error");
  expect.soft(await editor.locator(".dinkster-message").count()).toBe(0);
  await expect.soft(error.locator("svg")).toHaveCount(1);
  const field = await editor.locator("textarea").boundingBox();
  const line = await error.boundingBox();
  expect.soft(line!.y).toBeGreaterThanOrEqual(field!.y + field!.height);
  expect(
    await page.evaluate(
      () =>
        window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n!
          .values.notes,
    ),
  ).toBeUndefined();

  await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!;
    const node = renderer.getScene().nodes.find((node) => node.id === "n")!;
    const row = node.layout.rows.find(
      (row) => row.kind === "widget" && row.inputId === "notes",
    )!;
    const canvas = document
      .querySelector('[data-testid="graph-canvas"]')!
      .getBoundingClientRect();
    renderer.setViewport({
      x: 0,
      y: canvas.height - (node.y + row.y + row.height) - 12,
      scale: 1,
    });
  });
  await expect
    .poll(async () => {
      const field = await editor.boundingBox();
      const box = await error.boundingBox();
      return box!.y + box!.height <= field!.y - 8;
    })
    .toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("in-node-error-above-900.png"),
    animations: "disabled",
  });
  const bounds = (await page.getByTestId("graph-canvas").boundingBox())!;
  const flipped = (await error.boundingBox())!;
  expect(flipped.y).toBeGreaterThanOrEqual(bounds.y);
  await expect(editor.locator("textarea")).toBeFocused();
  await editor.locator("textarea").press("Escape");
  await expect(error).toHaveCount(0);
  await expect(editor).toHaveCount(0);

  const reopenPoint = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!;
    const node = renderer.getScene().nodes.find((node) => node.id === "n")!;
    const row = node.layout.rows.find(
      (row) => row.kind === "widget" && row.inputId === "notes",
    )!;
    const viewport = renderer.getViewport();
    const canvas = document
      .querySelector('[data-testid="graph-canvas"]')!
      .getBoundingClientRect();
    return {
      x: canvas.left + node.x + node.layout.width / 2,
      y: canvas.top + node.y + row.y + row.height / 2 + viewport.y,
    };
  });
  await page.mouse.click(reopenPoint.x, reopenPoint.y);
  await editor.locator("textarea").fill("Accepted lake");
  await editor.locator("textarea").press("Control+Enter");
  await expect(error).toBeVisible();
  await restoreDispatch.evaluate((restore) => restore());
  await editor.locator("textarea").press("Control+Enter");
  await expect(error).toHaveCount(0);
  await expect(editor).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n!
          .values.notes,
    ),
  ).toBe("Accepted lake");
});

test("backend add error and Resources rows at desktop and compact widths", async ({
  page,
}) => {
  await boot(page);
  await closeGallery(page);
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as {
      addBackend(
        url: string,
        label: string,
        persist: boolean,
        protocol: string,
      ): void;
    };
    app.addBackend("/panel-visual", "Panel visual", false, "dinkster");
  });
  for (const [width, height] of [
    [1440, 900],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await openDock(page, "backends-sidebar-toggle");
    const backends = page.getByTestId("backends-panel");
    await expect(
      page.getByRole("heading", { name: "Machines", exact: true }),
    ).toBeVisible();
    await expect(backends).toHaveAccessibleName("Machines");
    if (!(await backends.getByTestId("backend-url-input").isVisible()))
      await backends
        .getByRole("button", { name: "Add machine", exact: true })
        .click();
    await backends.getByTestId("backend-url-input").fill("http://127.0.0.1:1");
    await backends.getByTestId("backend-add").click();
    await expect(backends.locator("#backend-add-error")).toHaveText(
      "Nothing answered at this address.",
    );
    const fonts = await backends
      .locator("input, button, select, textarea")
      .evaluateAll((controls) =>
        controls.map((control) => getComputedStyle(control).fontFamily),
      );
    expect(fonts.every((font) => !font.includes("Arial"))).toBe(true);
    await expect(backends.getByTestId("backend-add")).toHaveAttribute(
      "data-role",
      "add",
    );
    await expect(backends.getByTestId("backend-add")).toHaveAttribute(
      "data-fill",
      "solid",
    );
    await screenshot(page, `runtime-panel-backends-error-${width}`);
    await openDock(page, "memory-sidebar-toggle");
    const resources = page.getByTestId("resources-panel");
    await expect(resources).toBeVisible();
    await expect(
      resources.locator(".dinkster-resource-backend").first(),
    ).toBeVisible();
    await expect(resources.getByRole("alert")).toBeVisible();
    await expect(
      resources.getByText("Loading resources...", { exact: true }),
    ).toHaveCount(0);
    await screenshot(page, `runtime-panel-memory-${width}`);
  }
});

test("Boundary is hidden at root and shows definition empty states at desktop and compact widths", async ({
  page,
}) => {
  await boot(page);
  await closeGallery(page);
  for (const [width, height] of [
    [1440, 900],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() =>
      (
        window.__dinksterTest!.app as unknown as {
          createWorkflow(): void;
        }
      ).createWorkflow(),
    );
    await expect(page.getByTestId("boundary-panel")).toHaveCount(0);
    await expect(page.getByTestId("dock-tab-boundary")).toHaveCount(0);
    expect(
      await page.evaluate(async () => {
        const app = window.__dinksterTest!.app;
        // Blank workflow creation starts promotion without waiting for it.
        // Opening the fixture must not race that session replacement.
        await (
          app as unknown as { enableWorkspaceAuthority(): Promise<void> }
        ).enableWorkspaceAuthority();
        return app.openDocument(
          {
            format: "dinkster-workflow",
            formatVersion: 1,
            lineage: "boundary-visual",
            root: "root",
            graphs: {
              root: {
                id: "root",
                name: "Root",
                nodes: {
                  occurrence: { id: "occurrence", type: "#sub", values: {} },
                },
                links: {},
                nets: {},
                reroutes: {},
                nextOrdinal: 2,
              },
              sub: {
                id: "sub",
                name: "Nested workflow",
                nodes: {},
                links: {},
                nets: {},
                reroutes: {},
                boundary: { body: [] },
                nextOrdinal: 1,
              },
            },
            view: {
              graphs: {
                root: {
                  nodes: { occurrence: { position: { x: 200, y: 100 } } },
                },
                sub: { nodes: {} },
              },
            },
          },
          "Boundary visual",
        );
      }),
    ).toEqual([]);
    await expect(page.getByTestId("boundary-panel")).toHaveCount(0);
    await page.evaluate(() =>
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }),
    );
    const mark = await subgraphMarkPoint(page, "occurrence");
    await page.mouse.dblclick(mark.x, mark.y);
    await openRail(page, "Boundary");
    await expect(page.getByTestId("boundary-prompt")).toHaveCount(0);
    await expect(page.getByTestId("boundary-empty")).toHaveCount(1);
    await expect(page.getByTestId("boundary-empty")).toContainText(
      "No rows yet.",
    );
    await screenshot(page, `boundary-empty-sections-${width}`);
  }
});

test("HTTP metadata errors expose shell status and panel retries", async ({
  page,
}, testInfo) => {
  let recover = false;
  await page.route("**/offline-visual/api/**", async (route) => {
    if (!recover)
      return route.fulfill({
        status: 503,
        body: "Metadata fixture unavailable",
      });
    if (new URL(route.request().url()).pathname.endsWith("/api/library"))
      return route.fulfill({ json: { records: [] } });
    await emptyVisualBackend(route);
  });
  await boot(page);
  await closeGallery(page);
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app as unknown as {
      activeTab(): { id: string };
      addBackend(
        url: string,
        label: string,
        persist: boolean,
        protocol: string,
      ): { id: string; connection: { status: { set(value: string): void } } };
      setTabTarget(tab: string, backend: string): void;
      refreshBackendSchemas(backend: unknown): Promise<void>;
    };
    const backend = app.addBackend(
      "/offline-visual",
      "Offline visual",
      false,
      "dinkster",
    )!;
    app.setTabTarget(app.activeTab()!.id, backend.id);
    backend.connection.status.set("connected");
    await app.refreshBackendSchemas(backend);
  });
  await expect(page.getByTestId("status-connection")).toHaveAttribute(
    "data-state",
    "connected",
  );
  await expect(page.getByTestId("status-catalog")).toHaveText(
    "Nodes not loaded",
  );
  await expect
    .poll(() =>
      page.evaluate(() => {
        const app = window.__dinksterTest!.app;
        return app.backendForTab(app.activeTab()!).schemaState.get().status;
      }),
    )
    .toBe("error");
  for (const [width, height] of [
    [1440, 900],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const [toggle, name] of [
      ["library-toggle", "library"],
      ["assets-toggle", "assets"],
    ] as const) {
      await openDock(page, toggle);
      const state = page
        .getByTestId("dock-zone-left")
        .getByRole("alert")
        .filter({
          hasText:
            name === "library"
              ? "Could not load workflows"
              : "Could not load assets",
        });
      await expect(state).not.toContainText("Engine not connected");
      await expect(
        state.getByRole("button", { name: "Retry", exact: true }),
      ).toBeEnabled();
      await page.mouse.move(width / 2, height / 2);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("app-tooltip")).toBeHidden();
      await screenshot(page, `metadata-error-${name}-${width}`);
    }
    await openDock(page, "backends-sidebar-toggle");
    const card = page
      .locator('[data-testid="backend-row"]')
      .filter({ hasText: "Offline visual" });
    if (!(await card.getByTestId("backend-schema-retry").isVisible()))
      await card.locator("button[aria-controls]").click();
    await expect(card.getByTestId("backend-schema-retry")).toBeEnabled();
    await expect(card.getByTestId("output-mount-settings")).toHaveCount(0);
    await card.getByTestId("backend-schema-retry").scrollIntoViewIfNeeded();
    await page.mouse.move(width / 2, height / 2);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("app-tooltip")).toBeHidden();
    await screenshot(page, `metadata-error-backends-${width}`);
  }
  recover = true;
  await openDock(page, "library-toggle");
  await page
    .getByTestId("dock-zone-left")
    .getByRole("button", { name: "Retry", exact: true })
    .click();
  await expect(
    page.getByTestId("dock-zone-left").getByRole("alert"),
  ).toHaveCount(0);
  await expect(page.getByTestId("library-overlay")).toBeVisible();
  await expect(page.getByTestId("status-connection")).not.toHaveAttribute(
    "data-state",
    "disconnected",
  );
  await openDock(page, "backends-sidebar-toggle");
  await page
    .locator('[data-testid="backend-row"]')
    .filter({ hasText: "Offline visual" })
    .getByTestId("backend-schema-retry")
    .click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const app = window.__dinksterTest!.app;
        return app.backendForTab(app.activeTab()!).registry.get() !== undefined;
      }),
    )
    .toBe(true);
  await openDock(page, "storage-sidebar-toggle");
  await expect(
    page
      .getByTestId("dock-zone-left")
      .locator(".dinkster-panel-message:visible"),
  ).toHaveText("No folders used by this project.");
  await openRail(page, "Runs");
  await chooseRunScope(page, "all");
  await expect(page.getByTestId("runs-panel")).toContainText("No runs yet");
  recover = false;
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app;
    const status = app.backendForTab(app.activeTab()!).connection
      .status as unknown as { set(value: string): void };
    status.set("disconnected");
  });
  for (const [width, height] of [
    [1440, 900],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const [toggle, name] of [
      ["library-toggle", "library"],
      ["assets-toggle", "assets"],
      ["storage-sidebar-toggle", "storage"],
      ["memory-sidebar-toggle", "resources"],
    ] as const) {
      await openDock(page, toggle);
      const state = page
        .getByTestId("dock-zone-left")
        .locator(".dinkster-panel-message:visible");
      if (name === "library") {
        await expect(
          page
            .getByTestId("dock-zone-left")
            .getByText("No saved workflows", { exact: true }),
        ).toBeVisible();
      } else if (name === "storage") {
        await expect(state).toHaveText("No folders used by this project.");
      } else {
        await expect(state).toHaveText(
          name === "resources"
            ? "Engine not connected Retry"
            : `Could not load ${name}. Retry`,
        );
        await expect(
          state.getByRole("button", { name: "Retry", exact: true }),
        ).toBeEnabled();
      }
      await page.mouse.move(width / 2, height / 2);
      await page.keyboard.press("Escape");
      await page.screenshot({
        path: testInfo.outputPath(`engine-disconnected-${name}-${width}.png`),
        animations: "disabled",
      });
    }
    await openRail(page, "Runs");
    await chooseRunScope(page, "all");
    await expect(page.getByTestId("runs-panel")).toContainText("No runs yet");
    await expect(page.getByTestId("runs-panel")).toContainText(
      "Could not load runs",
    );
    await page.screenshot({
      path: testInfo.outputPath(`engine-disconnected-runs-${width}.png`),
      animations: "disabled",
    });
  }
});

test("Library Assets and Runs use shared empty and loading states", async ({
  page,
}, testInfo) => {
  let mode: "empty" | "loading" | "error" = "empty";
  const pendingReads = new Set<() => void>();
  await page.route("**/collection-visual/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/api/mounts"))
      return route.fulfill({ json: { mountChangesAllowed: false, mounts: [] } });
    if (path.endsWith("/api/library")) {
      if (mode === "loading")
        await new Promise<void>((resolve) => {
          pendingReads.add(resolve);
        });
      return mode === "error"
        ? route.fulfill({ status: 503, body: "Library fixture unavailable" })
        : route.fulfill({ json: { records: [] } });
    }
    await emptyVisualBackend(route);
  });
  await boot(page);
  await closeGallery(page);
  const connect = async () => {
    await page.evaluate(() => {
      const app = window.__dinksterTest!.app;
      const backend = app.addBackend(
        "/collection-visual",
        "Collection visual",
        false,
        "dinkster",
      )!;
      app.setTabTarget(app.activeTab()!.id, backend.id);
      const status = backend.connection.status as unknown as {
        set(value: string): void;
      };
      status.set("connected");
    });
    // Connecting starts the schema refresh; observe readiness without returning its promise across CDP.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const app = window.__dinksterTest!.app;
          return app.backendForTab(app.activeTab()!).schemaState.get().status;
        }),
      )
      .toBe("ready");
  };
  await openDock(page, "library-toggle");
  const library = page.getByTestId("library-overlay");
  for (const state of ["empty", "loading", "error"] as const) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await chooseLibrarySource(page, "packs");
    mode = state;
    // These pictures exercise first reads, not a quiet reread of the known empty list.
    await page.evaluate(() => {
      const app = window.__dinksterTest!.app;
      for (const backend of app.backends.get()) {
        if (backend.baseUrl.endsWith("/collection-visual"))
          app.removeBackend(backend.id);
      }
    });
    await connect();
    await chooseLibrarySource(page, "workflows");
    const presentation = library.locator("[data-collection-state]");
    await expect(presentation).toHaveAttribute("data-collection-state", state);
    if (state === "loading")
      await expect(presentation.getByRole("status")).toContainText(
        "Loading workflows",
      );
    if (state === "error") {
      const error = presentation.getByRole("alert");
      await expect(error).toHaveText(
        "Could not load workflows.GET /collection-visual/api/library failed: 503 Retry",
      );
      await expect(error.getByTestId("collection-retry")).toBeEnabled();
    }
    if (state === "empty") {
      await expect(presentation).toContainText("No saved workflows");
      await expect(presentation.locator("img")).toHaveCount(0);
    }
    for (const [width, height] of [
      [1440, 900],
      [900, 700],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.mouse.move(width / 2, height / 2);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("app-tooltip")).toBeHidden();
      await screenshot(page, `library-${state}-${width}`);
    }
    if (state === "loading") {
      mode = "empty";
      for (const release of pendingReads) release();
      pendingReads.clear();
      await expect(presentation).toHaveAttribute(
        "data-collection-state",
        "empty",
      );
    }
  }
  mode = "empty";
  await library.getByTestId("collection-retry").click();
  await expect(library.getByTestId("collection-retry")).toHaveCount(0);
  await openDock(page, "assets-toggle");
  await expect(page.getByTestId("assets-overlay")).toContainText("No assets");
  await openRail(page, "Runs");
  await expect(page.getByTestId("runs-panel")).toContainText(
    "No runs for this workflow",
  );
  for (const [width, height] of [
    [1440, 900],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.mouse.move(width / 2, height / 2);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("app-tooltip")).toBeHidden();
    await screenshot(page, `assets-outputs-empty-${width}`);
  }
  await openDock(page, "extensions-toggle");
  await expect(page.getByTestId("extensions-empty")).toBeVisible();
  await expect(page.getByTestId("extensions-empty")).toHaveText(
    "No extensions",
  );
  await page.screenshot({
    path: testInfo.outputPath("extensions-empty.png"),
    animations: "disabled",
  });
  await page.route("**/collection-visual/api/history?*", (route) =>
    route.fulfill({ status: 503, body: "History fixture unavailable" }),
  );
  await openRail(page, "Runs");
  await chooseRunScope(page, "all");
  const runs = page.getByTestId("runs-panel");
  await expect(runs.getByRole("alert")).toHaveText(
    "Could not load runs.GET /collection-visual/api/history failed: 503 Retry",
  );
  for (const [width, height] of [
    [1440, 900],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.screenshot({
      path: testInfo.outputPath(`runs-read-failed-${width}.png`),
      animations: "disabled",
    });
  }
  await page.unroute("**/collection-visual/api/history?*");
  await runs.getByTestId("collection-retry").click();
  await expect(runs.getByRole("alert")).toHaveCount(0);
  await page.route("**/collection-visual/api/models/settings?*", (route) =>
    route.fulfill({ status: 503, body: "Model settings fixture unavailable" }),
  );
  await openDock(page, "assets-toggle");
  await page.locator("[data-testid=asset-kind][data-kind=models]").click();
  const models = page.getByTestId("asset-models");
  await expect(models.getByRole("alert")).toHaveText(
    "Could not read models. Retry",
  );
  await page.screenshot({
    path: testInfo.outputPath("models-read-failed.png"),
    animations: "disabled",
  });
  await page.unroute("**/collection-visual/api/models/settings?*");
  await models.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(models.getByRole("alert")).toHaveCount(0);
  await expect(models).toContainText("No model folders");
});

test("A reopened workflow shows no missing node until the node definitions arrive without its type", async ({
  page,
}) => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("/api/nodes*", async (route) => {
    await released;
    await route.fulfill({
      json: {
        schemaVersion: 1,
        epoch: 1,
        dinkster: { version: "visual-fixture", schemaWire: 2 },
        packs: { visual: { displayName: "Visual" } },
        nodes: {
          "visual.Source": {
            schemaVersion: 2,
            nodeType: "visual.Source",
            displayName: "Source",
            category: "visual",
            pack: "visual",
            signature: "source",
            body: [
              {
                kind: "output",
                id: "image",
                type: { kind: "concrete", types: ["comfy.IMAGE"] },
              },
            ],
          },
          "visual.Sink": {
            schemaVersion: 2,
            nodeType: "visual.Sink",
            displayName: "Sink",
            category: "visual",
            pack: "visual",
            signature: "sink",
            body: [
              {
                kind: "input",
                id: "image",
                type: { kind: "concrete", types: ["comfy.IMAGE"] },
              },
            ],
          },
        },
      },
    });
  });
  const document = {
    format: "dinkster-workflow",
    formatVersion: 1,
    lineage: "definitions-pending",
    root: "g0",
    graphs: {
      g0: {
        id: "g0",
        name: "root",
        nodes: {
          source: { id: "source", type: "visual.Source", values: {} },
          sink: { id: "sink", type: "visual.Sink", values: {} },
          absent: { id: "absent", type: "visual.Absent", values: {} },
        },
        links: {
          l0: {
            id: "l0",
            from: { node: "source", port: "image" },
            to: { node: "sink", port: "image" },
          },
          l1: {
            id: "l1",
            from: { node: "source", port: "image" },
            to: { node: "absent", port: "image" },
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
            source: { position: { x: 160, y: 200 } },
            sink: { position: { x: 480, y: 120 } },
            absent: { position: { x: 480, y: 300 } },
          },
        },
      },
    },
  };
  await page.addInitScript((doc) => {
    localStorage.setItem(
      "dinkster.openTabs",
      JSON.stringify({
        v: 1,
        active: doc.lineage,
        tabs: [{ title: "Definitions pending", doc, documentRevision: 0 }],
      }),
    );
  }, document);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("tab-bar")).toContainText(
    "Definitions pending",
  );
  // The test bridge appears after startup begins, so read it optionally and let the poll retry.
  const drawn = () =>
    page.evaluate(() => ({
      schemas: window.__dinksterTest?.app.backends.get()[0]?.schemaState.get()
        .status,
      nodes: Object.fromEntries(
        (window.__dinksterTest?.renderer?.getScene().nodes ?? []).map(
          (node) => [
            node.id,
            node.unrecognized === true
              ? "missing"
              : node.schemaPending === true
                ? "pending"
                : "resolved",
          ],
        ),
      ),
      problems: window.__dinksterTest?.app.problems
        .get()
        .filter((problem) => problem.code === "schema.unresolvedType").length,
    }));
  await expect.poll(drawn, { timeout: 30_000 }).toEqual({
    schemas: "loading",
    nodes: {},
    problems: 0,
  });
  await expect(page.getByTestId("graph-canvas")).toHaveCount(0);
  release();
  // Cold scene-worker readiness measured 3.171s hosted and 8.461s on one CPU;
  // 30s leaves over 3x margin without changing the catalog-ordering assertions.
  await expect.poll(drawn, { timeout: 30_000 }).toEqual({
    schemas: "ready",
    nodes: { source: "resolved", sink: "resolved", absent: "missing" },
    problems: 1,
  });
});

test("A reopened workflow draws from the kept node definitions until the real ones arrive", async ({
  page,
}) => {
  const image = { kind: "concrete", types: ["comfy.IMAGE"] };
  const node = (
    nodeType: string,
    displayName: string,
    body: readonly unknown[],
  ) => ({
    schemaVersion: 2,
    nodeType,
    displayName,
    category: "visual",
    pack: "visual",
    signature: `${nodeType}:${body.length}`,
    body,
  });
  const table = (nodes: Record<string, unknown>) => ({
    schemaVersion: 1,
    epoch: 7,
    dinkster: { version: "visual-fixture", schemaWire: 2 },
    packs: { visual: { displayName: "Visual" } },
    nodes,
  });
  const source = node("visual.Source", "Source", [
    { kind: "output", id: "image", type: image },
  ]);
  // Pick is in no workflow: it is placed from search, and its choices come from the engine.
  const pick = node("visual.Pick", "Pick", [
    {
      kind: "input",
      id: "model",
      required: true,
      type: { kind: "concrete", types: ["COMBO"] },
      default: "kept.safetensors",
      widget: {
        type: "COMBO",
        options: [],
        remote: { route: "/api/choices/visual-models" },
      },
    },
  ]);
  // The kept copy: Sink has one input and Gone still exists; Late is unknown.
  const kept = table({
    "visual.Source": source,
    "visual.Sink": node("visual.Sink", "Sink", [
      { kind: "input", id: "image", type: image },
    ]),
    "visual.Gone": node("visual.Gone", "Gone", [
      { kind: "input", id: "image", type: image },
    ]),
    "visual.Pick": pick,
  });
  // The real table: Sink gained a field row, Gone was removed and Late was added.
  const real = table({
    "visual.Source": source,
    "visual.Sink": node("visual.Sink", "Sink", [
      {
        kind: "input",
        id: "strength",
        type: { kind: "concrete", types: ["FLOAT"] },
        default: 1,
      },
      { kind: "input", id: "image", type: image },
    ]),
    "visual.Late": node("visual.Late", "Late", [
      { kind: "input", id: "image", type: image },
    ]),
    "visual.Pick": pick,
  });
  let answer: unknown = kept;
  let held: Promise<void> | undefined;
  let release!: () => void;
  await page.route("/api/nodes*", async (route) => {
    if (held !== undefined) await held;
    await route.fulfill(
      answer === undefined
        ? { status: 500, body: "engine error" }
        : { json: answer },
    );
  });
  await page.route("**/api/choices/visual-models*", (route) =>
    route.fulfill({ status: 503, body: "engine not ready" }),
  );
  const link = (id: string, to: string) => ({
    id,
    from: { node: "source", port: "image" },
    to: { node: to, port: "image" },
  });
  const workflow = {
    format: "dinkster-workflow",
    formatVersion: 1,
    lineage: "kept-definitions",
    root: "g0",
    graphs: {
      g0: {
        id: "g0",
        name: "root",
        nodes: {
          source: { id: "source", type: "visual.Source", values: {} },
          sink: { id: "sink", type: "visual.Sink", values: {} },
          gone: { id: "gone", type: "visual.Gone", values: {} },
          late: { id: "late", type: "visual.Late", values: {} },
        },
        links: {
          l0: link("l0", "sink"),
          l1: link("l1", "gone"),
          l2: link("l2", "late"),
        },
        nets: {},
        reroutes: {},
        nextOrdinal: 4,
      },
    },
    view: {
      graphs: {
        g0: {
          nodes: {
            source: { position: { x: 160, y: 220 } },
            sink: { position: { x: 480, y: 100 } },
            gone: { position: { x: 480, y: 240 } },
            late: { position: { x: 480, y: 380 } },
          },
        },
      },
    },
  };
  await page.addInitScript((doc) => {
    if (localStorage.getItem("dinkster.openTabs") !== null) return;
    localStorage.setItem(
      "dinkster.openTabs",
      JSON.stringify({
        v: 1,
        active: doc.lineage,
        tabs: [{ title: "Kept definitions", doc, documentRevision: 0 }],
      }),
    );
  }, workflow);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await waitForWorkspaceReady(page);
  const keptNodeTypes = () =>
    page.evaluate(
      () =>
        new Promise<readonly string[]>((resolve) => {
          const request = indexedDB.open("dinkster-kept-schemas");
          request.onsuccess = () => {
            const database = request.result;
            if (!database.objectStoreNames.contains("tables")) {
              database.close();
              return resolve([]);
            }
            const all = database
              .transaction("tables")
              .objectStore("tables")
              .getAll();
            all.onsuccess = () => {
              database.close();
              resolve(
                all.result
                  .flatMap((payload: { nodes: Record<string, unknown> }) =>
                    Object.keys(payload.nodes),
                  )
                  .sort(),
              );
            };
          };
          request.onerror = () => resolve([]);
        }),
    );
  await expect
    .poll(keptNodeTypes)
    .toEqual(["visual.Gone", "visual.Pick", "visual.Sink", "visual.Source"]);

  answer = undefined;
  held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // Hold the first reload's real worker open until Rename contains a draft.
  await page.addInitScript(() => {
    if (sessionStorage.getItem("rename-promotion-held")) return;
    sessionStorage.setItem("rename-promotion-held", "true");
    const host = window as unknown as { releaseRenamePromotion?: () => void };
    const send = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (
      message: unknown,
      options?: StructuredSerializeOptions | Transferable[],
    ) {
      const request = message as { kind?: string; sessionId?: string } | null;
      const forward = () => {
        Reflect.apply(send, this, [message, options]);
      };
      if (
        request?.kind === "open" &&
        request.sessionId === "kept-definitions"
      ) {
        MessagePort.prototype.postMessage = send;
        host.releaseRenamePromotion = forward;
      } else forward();
    };
  });
  await page.reload();
  await page.waitForFunction(
    () => window.__dinksterTest?.app.activeTab() !== undefined,
  );
  const drawn = () =>
    page.evaluate(() => {
      const tab = window.__dinksterTest!.app.activeTab()!;
      const backend = window.__dinksterTest!.app.backendForTab(tab);
      return {
        schemas: backend.schemaState.get().status,
        registry: backend.registry.get() !== undefined,
        run: (
          document.querySelector(
            "[data-testid=queue-button]",
          ) as HTMLButtonElement | null
        )?.disabled,
        nodes: Object.fromEntries(
          (window.__dinksterTest?.renderer?.getScene().nodes ?? []).map(
            (node) => [
              node.id,
              node.unrecognized === true
                ? "missing"
                : node.schemaPending === true
                  ? "pending"
                  : node.layout.title,
            ],
          ),
        ),
        rows: (window.__dinksterTest?.renderer?.getScene().nodes ?? []).find(
          (node) => node.id === "sink",
        )?.layout.rows.length,
        problems: window
          .__dinksterTest!.app.problems.get()
          .filter((problem) => problem.code === "schema.unresolvedType").length,
      };
    });
  await expect
    .poll(async () => (await drawn()).nodes)
    .toEqual({ source: "Source", sink: "Sink", gone: "Gone", late: "pending" });
  await expect(page.getByTestId("canvas-opening")).toHaveCount(0);
  release();
  // A refused request leaves the saved table usable without a live registry.
  await page.waitForFunction(
    () => (window.__dinksterTest?.renderer?.getScene().nodes.length ?? 0) === 4,
  );
  await expect
    .poll(async () => (await drawn()).nodes)
    .toEqual({ source: "Source", sink: "Sink", gone: "Gone", late: "pending" });
  const first = await drawn();
  await expect.poll(drawn).toEqual({
    schemas: "error",
    registry: false,
    run: true,
    problems: 0,
    rows: first.rows,
    nodes: { source: "Source", sink: "Sink", gone: "Gone", late: "pending" },
  });
  // Compare kept definitions at a fixed camera, independent of initial auto-fit.
  await page.evaluate(() =>
    window.__dinksterTest!.renderer!.setViewport({ x: 40, y: 40, scale: 1 }),
  );
  await expect(page.getByTestId("graph-canvas")).toHaveScreenshot(
    "node-definitions-kept-1440.png",
    {
      animations: "disabled",
      maxDiffPixelRatio: 0.002,
    },
  );
  // Renaming starts from the copy's display name, not the type id.
  const title = (await (
    await page.waitForFunction(() => {
      const renderer = window.__dinksterTest!.renderer!;
      const sink = renderer
        .getScene()
        .nodes.find((node) => node.id === "sink")!;
      const viewport = renderer.getViewport();
      const rect = document
        .querySelector("[data-testid=graph-canvas]")!
        .getBoundingClientRect();
      return {
        x: rect.left + (sink.x + 40) * viewport.scale + viewport.x,
        y:
          rect.top +
          (sink.y + sink.layout.headerHeight / 2) * viewport.scale +
          viewport.y,
      };
    })
  ).jsonValue()) as { x: number; y: number };
  await page.mouse.click(title.x, title.y, { button: "right" });
  await page.getByRole("menuitem", { name: /^Rename/ }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (document.activeElement as HTMLInputElement | null)?.value,
      ),
    )
    .toBe("Sink");
  const rename = page.getByTestId("node-prompt-input");
  await rename.fill("Retained draft");
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app;
    const tabs = app.tabs as unknown as { set(tabs: readonly unknown[]): void };
    tabs.set([...app.tabs.get()]);
  });
  await expect(rename).toBeFocused();
  await expect(rename).toHaveValue("Retained draft");
  const localTab = await page.evaluateHandle(
    () => window.__dinksterTest!.app.activeTab()!,
  );
  await page.waitForFunction(() => {
    const host = window as unknown as { releaseRenamePromotion?: () => void };
    return typeof host.releaseRenamePromotion === "function";
  });
  await page.evaluate(() => {
    const host = window as unknown as { releaseRenamePromotion: () => void };
    host.releaseRenamePromotion();
  });
  await expect
    .poll(() =>
      page.evaluate(
        (previous) => window.__dinksterTest!.app.activeTab() !== previous,
        localTab,
      ),
    )
    .toBe(true);
  await localTab.dispose();
  await expect(rename).toBeFocused();
  await expect(rename).toHaveValue("Retained draft");
  await rename.press("Enter");
  await expect(rename).toHaveCount(0);
  const sinkTitle = () =>
    page.evaluate(
      () =>
        window.__dinksterTest!.app.activeTab()!.store.doc.graphs["g0"]!.nodes[
          "sink"
        ]!.title,
    );
  await expect.poll(sinkTitle).toBe("Retained draft");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await drawn()).nodes.sink).toBe("Sink");
  // What waits for the engine says why on a plain hover.
  const tooltip = page.getByTestId("app-tooltip");
  await page.getByTestId("queue-button").hover();
  await expect(tooltip).toHaveText("The engine is not answering");
  await page.mouse.click(title.x, title.y, { button: "right" });
  await expect(page.getByRole("menuitem", { name: /^Rename/ })).toBeVisible();
  const upTo = page.locator('[data-item-id="core.node.queueSelection"]');
  await expect(upTo).toHaveAttribute("aria-disabled", "true");
  await expect(upTo).toHaveAttribute(
    "data-tooltip-label",
    "The engine is not answering",
  );
  await page.keyboard.press("Escape");
  // Search lists the copy's types, and placing one adds it with the copy's defaults.
  await page.getByTestId("topbar-search").click();
  await page.getByTestId("universal-search-input").fill("@ Pick");
  await page
    .locator('[data-group="core.nodes"] [role="option"]', { hasText: "Pick" })
    .click();
  const canvas = (await page.getByTestId("graph-canvas").boundingBox())!;
  await page.mouse.click(canvas.x + 900, canvas.y + 160);
  const placed = () =>
    page.evaluate(() =>
      Object.values(
        window.__dinksterTest!.app.activeTab()!.store.doc.graphs["g0"]!.nodes,
      )
        .filter((node) => node.type === "visual.Pick")
        .map((node) => ({ id: node.id, values: node.values })),
    );
  await expect
    .poll(placed)
    .toEqual([
      { id: expect.any(String), values: { model: "kept.safetensors" } },
    ]);
  const pickId = (await placed())[0]!.id;
  // A field whose choices come from the engine explains why it has none without offering a synthetic choice.
  const field = (await (
    await page.waitForFunction((id) => {
      const renderer = window.__dinksterTest!.renderer!;
      const node = renderer
        .getScene()
        .nodes.find(
          (candidate) =>
            candidate.id === id && candidate.schemaPending !== true,
        );
      const row = node?.layout.rows.find(
        (candidate) =>
          candidate.kind === "widget" && candidate.inputId === "model",
      );
      if (node === undefined || row === undefined) return undefined;
      const viewport = renderer.getViewport();
      const rect = document
        .querySelector("[data-testid=graph-canvas]")!
        .getBoundingClientRect();
      return {
        x:
          rect.left +
          (node.x + node.layout.width / 2) * viewport.scale +
          viewport.x,
        y:
          rect.top +
          (node.y + row.y + row.height / 2) * viewport.scale +
          viewport.y,
      };
    }, pickId)
  ).jsonValue()) as { x: number; y: number };
  await page.mouse.click(field.x, field.y);
  const dropdown = page.locator('[data-editor-surface="in-row-list"]');
  await expect(dropdown).toHaveAttribute("data-lookup", "unavailable");
  await expect(
    dropdown.getByText("The engine is not answering", { exact: true }),
  ).toBeVisible();
  await expect(dropdown.getByRole("option")).toHaveCount(0);
  await expect(dropdown.locator(".dinkster-canvas-side-facts")).toContainText(
    "kept.safetensors",
  );
  await page.keyboard.press("Escape");
  answer = real;
  held = undefined;
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app;
    return app.refreshBackendSchemas(app.backendForTab(app.activeTab()!));
  });
  await expect.poll(drawn).toEqual({
    schemas: "ready",
    registry: true,
    run: false,
    problems: 1,
    rows: first.rows! + 1,
    nodes: {
      source: "Source",
      sink: "Sink",
      gone: "missing",
      late: "Late",
      [pickId]: "Pick",
    },
  });
  await expect(page.getByTestId("queue-button")).toHaveAttribute(
    "data-tooltip-label",
    "Run workflow",
  );

  // After the engine fails to answer, the same places say so.
  answer = undefined;
  held = undefined;
  await page.reload();
  await page.waitForFunction(
    () =>
      window.__dinksterTest?.app.backends.get()[0]?.schemaState.get().status ===
      "error",
  );
  await expect(page.getByTestId("queue-button")).toBeDisabled();
  await page.getByTestId("queue-button").hover();
  await expect(tooltip).toHaveText("The engine is not answering");
});

test("A reopened workflow draws from the engine's recorded node definitions unless the browser kept newer ones", async ({
  page,
}) => {
  const image = { kind: "concrete", types: ["comfy.IMAGE"] };
  const node = (
    nodeType: string,
    displayName: string,
    body: readonly unknown[],
  ) => ({
    schemaVersion: 2,
    nodeType,
    displayName,
    category: "visual",
    pack: "visual",
    signature: `${nodeType}:${body.length}`,
    body,
  });
  const header = {
    schemaVersion: 1,
    dinkster: { version: "visual-fixture", schemaWire: 2 },
    packs: { visual: { displayName: "Visual" } },
  };
  const source = node("visual.Source", "Source", [
    { kind: "output", id: "image", type: image },
  ]);
  // The always-on process's record names the sink apart from the real table, which also gives it a field row.
  const recorded = (recordedAt: number) => ({
    ...header,
    provisional: true,
    recordedAt,
    nodes: {
      "visual.Source": source,
      "visual.Sink": node("visual.Sink", "Recorded sink", [
        { kind: "input", id: "image", type: image },
      ]),
    },
  });
  const real = {
    ...header,
    epoch: 7,
    nodes: {
      "visual.Source": source,
      "visual.Sink": node("visual.Sink", "Sink", [
        {
          kind: "input",
          id: "strength",
          type: { kind: "concrete", types: ["FLOAT"] },
          default: 1,
        },
        { kind: "input", id: "image", type: image },
      ]),
    },
  };
  let record = recorded(Date.now());
  let unavailable = false;
  const hold = () => {
    unavailable = true;
  };
  const release = () => {
    unavailable = false;
  };
  await page.route("/supervisor/status", (route) =>
    route.fulfill({
      json: { protocol: 1, state: unavailable ? "starting" : "ready" },
    }),
  );
  await page.route("/api/nodes/provisional*", (route) =>
    route.fulfill({ json: record }),
  );
  await page.route("/api/nodes*", async (route) => {
    if (unavailable) {
      await route.fulfill({
        status: 503,
        json: { error: "engine-not-ready", state: "starting" },
      });
      return;
    }
    await route.fulfill({ json: real });
  });
  await page.addInitScript(() => {
    if (localStorage.getItem("dinkster.openTabs") !== null) return;
    const doc = {
      format: "dinkster-workflow",
      formatVersion: 1,
      lineage: "recorded-definitions",
      root: "g0",
      graphs: {
        g0: {
          id: "g0",
          name: "root",
          nodes: {
            source: { id: "source", type: "visual.Source", values: {} },
            sink: { id: "sink", type: "visual.Sink", values: {} },
          },
          links: {
            l0: {
              id: "l0",
              from: { node: "source", port: "image" },
              to: { node: "sink", port: "image" },
            },
          },
          nets: {},
          reroutes: {},
          nextOrdinal: 2,
        },
      },
      view: {
        graphs: {
          g0: {
            nodes: {
              source: { position: { x: 160, y: 220 } },
              sink: { position: { x: 480, y: 180 } },
            },
          },
        },
      },
    };
    localStorage.setItem(
      "dinkster.openTabs",
      JSON.stringify({
        v: 1,
        active: doc.lineage,
        tabs: [{ title: "Recorded definitions", doc, documentRevision: 0 }],
      }),
    );
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const drawn = () =>
    page.evaluate(() => {
      const app = window.__dinksterTest!.app,
        backend = app.backendForTab(app.activeTab()!);
      const nodes = window.__dinksterTest?.renderer?.getScene().nodes ?? [];
      return {
        registry: backend.registry.get() !== undefined,
        run:
          (
            document.querySelector(
              "[data-testid=queue-button]",
            ) as HTMLButtonElement | null
          )?.disabled ?? true,
        nodes: Object.fromEntries(
          nodes.map((node) => [
            node.id,
            node.schemaPending === true ? "pending" : node.layout.title,
          ]),
        ),
        rows: nodes.find((node) => node.id === "sink")?.layout.rows.length,
      };
    });
  const sceneWithDefinitions = async (nodes: Record<string, string>) => {
    await page.waitForFunction(
      () =>
        (window.__dinksterTest?.renderer?.getScene().nodes.length ?? 0) === 2,
    );
    await expect.poll(async () => (await drawn()).nodes).toEqual(nodes);
    return drawn();
  };

  // An unavailable engine answers promptly; recorded definitions fill in until it becomes ready.
  hold();
  await page.goto("/");
  const first = await sceneWithDefinitions({
    source: "Source",
    sink: "Recorded sink",
  });
  await expect
    .poll(drawn)
    .toEqual({
      registry: false,
      run: true,
      nodes: { source: "Source", sink: "Recorded sink" },
      rows: first.rows,
    });
  await page.screenshot({
    path: test.info().outputPath("recorded-definitions-first-frame.png"),
  });
  release();
  await expect
    .poll(drawn)
    .toEqual({
      registry: true,
      run: false,
      nodes: { source: "Source", sink: "Sink" },
      rows: first.rows! + 1,
    });

  // The browser has now kept the real table; a record from before it does not replace it.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const schemasPath = "/src/kept-schemas.ts",
          projectsPath = "/src/projects.ts";
        const { readKeptSchemas } = await import(schemasPath);
        const { activeProjectId } = await import(projectsPath);
        const backend = window.__dinksterTest!.app.backendForTab(
          window.__dinksterTest!.app.activeTab()!,
        );
        const kept = await readKeptSchemas(backend.baseUrl, activeProjectId());
        return (
          (kept?.recordedAt ?? 0) > 1 &&
          kept?.nodes["visual.Sink"]?.displayName === "Sink"
        );
      }),
    )
    .toBe(true);
  record = recorded(1);
  hold();
  await page.reload();
  await sceneWithDefinitions({ source: "Source", sink: "Sink" });
  release();

  // A record made after the browser's copy is the one drawn.
  record = recorded(Date.now() + 60_000);
  hold();
  await page.reload();
  await sceneWithDefinitions({ source: "Source", sink: "Recorded sink" });
  expect((await drawn()).registry).toBe(false);
  release();
  await expect
    .poll(drawn)
    .toEqual({
      registry: true,
      run: false,
      nodes: { source: "Source", sink: "Sink" },
      rows: first.rows! + 1,
    });
});

test("Storage settings distinguish accounting policy and permission failures", async ({
  page,
}, testInfo) => {
  let state: "ready" | "unavailable" | "forbidden" | "failed" = "failed";
  let limit: number | null = 21474836480;
  let cleanupEnabled = false;
  let refusePolicy = false;
  let cleared = 0;
  await page.route("**/api/library/storage", (route) =>
    state === "failed"
      ? route.fulfill({ status: 503, body: "Accounting unavailable" })
      : state === "forbidden"
        ? route.fulfill({ status: 403, body: "operator required" })
        : route.fulfill({
            json: {
              temporaryBytes: state === "ready" ? 37 : null,
              vaultBytes: 513,
              adoptedBytes: 299,
              reclaimableBytes: cleanupEnabled ? 113 : null,
              collectionEnabled: cleanupEnabled,
              blocked: cleanupEnabled ? [] : ["owner_completeness_unknown"],
              policyAvailable: state === "ready",
              limitBytes: state === "ready" ? limit : null,
            },
          }),
  );
  await page.route("**/api/library/storage/policy", (route) => {
    if (refusePolicy)
      return route.fulfill({ status: 403, body: "operator required" });
    limit = route.request().postDataJSON().limitBytes;
    return route.fulfill({
      json: { limitBytes: limit, collectionEnabled: false },
    });
  });
  await page.route("**/api/library/storage/clear", (route) => {
    cleared += 1;
    cleanupEnabled = false;
    return route.fulfill({
      json: {
        collectionEnabled: true,
        blocked: [],
        reclaimedBytes: 113,
        reclaimedFiles: 2,
      },
    });
  });
  await boot(page);
  await closeGallery(page);
  await page.getByTestId("settings-button").click();
  await page
    .getByRole("region", { name: "Settings", exact: true })
    .getByRole("link", { name: "Storage", exact: true })
    .click();
  const panel = page.getByTestId("library-storage-settings");
  await expect(panel.getByRole("alert")).toHaveText(
    "Could not load storage sizes. Retry",
  );
  await page.screenshot({
    path: testInfo.outputPath("storage-first-failure.png"),
  });
  state = "ready";
  await panel.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(
    panel.getByRole("switch", {
      name: "Read folders while a workflow runs",
      exact: true,
    }),
  ).toBeEnabled();
  await expect(panel.getByText("37 bytes", { exact: true })).toBeVisible();
  await expect(panel.getByText("513 bytes", { exact: true })).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "Clear", exact: true }),
  ).toHaveCount(0);
  await screenshot(page, "storage-ready-1440");
  await expect(panel.locator("#library-storage-limit")).toHaveValue("20 GB");
  await panel.locator("#library-storage-limit").focus();
  await screenshot(page, "storage-ready-controls-1440");
  const amount = panel.getByRole("textbox", {
    name: "Keep at most",
    exact: true,
  });
  await amount.fill("4097 B");
  await amount.press("Enter");
  await expect.poll(() => limit).toBe(4097);
  await expect(amount).toBeEnabled();
  refusePolicy = true;
  await amount.fill("8193 B");
  await amount.press("Enter");
  await expect(amount).toHaveValue("8193 B");
  await expect(panel.getByRole("alert")).toHaveText("You do not have access.");
  await expect(amount).toHaveAttribute("aria-invalid", "true");
  expect(limit).toBe(4097);
  await amount.press("Escape");
  await expect(amount).toHaveValue("4 KB");
  await expect(amount).not.toHaveAttribute("aria-invalid", "true");
  await expect(panel.getByRole("alert")).toHaveCount(0);
  refusePolicy = false;
  await panel
    .getByRole("switch", {
      name: "Limit the space run files may use",
      exact: true,
    })
    .click();
  await expect.poll(() => limit).toBeNull();
  await expect(amount).toHaveCount(0);
  cleanupEnabled = true;
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.getByRole("link", { name: "General", exact: true }).click();
  await settings.getByRole("link", { name: "Storage", exact: true }).click();
  await panel.getByRole("button", { name: "Clear", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "Clear run files?" });
  await expect(confirmation).toContainText(
    "Removes 113 bytes of files that no run or project is using. This cannot be undone.",
  );
  await screenshot(page, "storage-clear-confirmation-1440");
  await confirmation
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  expect(cleared).toBe(0);
  await expect(confirmation).toHaveCount(0);
  await panel.getByRole("button", { name: "Clear", exact: true }).click();
  await confirmation
    .getByRole("button", { name: "Clear", exact: true })
    .click();
  await expect.poll(() => cleared).toBe(1);
  await expect(confirmation).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "Clear", exact: true }),
  ).toHaveCount(0);
  await page.setViewportSize({ width: 900, height: 700 });
  state = "unavailable";
  await settings.getByRole("link", { name: "General", exact: true }).click();
  await settings.getByRole("link", { name: "Storage", exact: true }).click();
  await expect(
    panel.getByText("The limit could not be read.", { exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByRole("switch", {
      name: "Limit the space run files may use",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(panel.locator("output#library-storage-limited")).toHaveCount(0);
  await screenshot(page, "storage-unavailable-900");
  state = "failed";
  await panel.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(panel.getByRole("alert")).toHaveText(
    "Could not load storage sizes. Retry",
  );
  await expect(
    panel.getByText("The limit could not be read.", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("storage-refresh-failure.png"),
  });
  state = "forbidden";
  await panel.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(panel.getByRole("alert")).toHaveText(
    "You do not have access to storage sizes",
  );
  await expect(
    panel.getByRole("switch", {
      name: "Limit the space run files may use",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "Refresh", exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByText("The limit could not be read.", { exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "Retry", exact: true }),
  ).toHaveCount(0);
  await screenshot(page, "storage-forbidden-900");
  state = "ready";
  await panel.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(panel.getByText("37 bytes", { exact: true })).toBeVisible();
  await expect(panel.getByRole("alert")).toHaveCount(0);
});

test("Settings and subgraph cleanup empty states remain usable", async ({
  page,
}) => {
  await boot(page);
  await closeGallery(page);
  for (const [width, height] of [
    [1440, 900],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.getByTestId("settings-button").click();
    await page
      .getByRole("combobox", { name: "Search settings", exact: true })
      .fill("unmatched-setting-507");
    await expect(page.locator(".dinkster-search-empty-title")).toHaveText(
      "No matching settings",
    );
    await page.mouse.move(0, 0);
    await screenshot(page, `settings-no-results-${width}`);
    await page
      .getByRole("button", { name: "Close Settings", exact: true })
      .click();
    await openModal(page, "subgraph-definitions");
    await expect(
      page.getByRole("status").filter({ hasText: "No unused definitions" }),
    ).toBeVisible();
    await page.getByText("Retained definitions (0)", { exact: true }).click();
    await expect(
      page
        .getByRole("status")
        .filter({
          hasText:
            "No reusable subgraph definitions are reachable from the workflow root.",
        }),
    ).toBeVisible();
    await page.mouse.move(0, 0);
    await screenshot(page, `subgraph-empty-${width}`);
    await page.keyboard.press("Escape");
  }
});

test("Collaboration discovery distinguishes unavailable loading empty and failed reads", async ({
  page,
}) => {
  let mode: "loading" | "empty" | "error" | "ready" = "loading";
  let release!: () => void;
  const loaded = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/collab-visual/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/api/sessions")) {
      if (mode === "loading") await loaded;
      return mode === "error"
        ? route.fulfill({ status: 503, body: "Session fixture unavailable" })
        : route.fulfill({
            json: {
              sessions:
                mode === "ready"
                  ? [
                      {
                        protocolVersion: 1,
                        sessionId: "shared-workflow-session",
                        scope: "shared",
                        documentId: "private-workflow-id",
                        title: "Film, shot 12",
                        revision: 17,
                        snapshotRevision: 12,
                      },
                    ]
                  : [],
            },
          });
    }
    if (path.endsWith("/api/mounts"))
      return route.fulfill({ json: { mountChangesAllowed: false, mounts: [] } });
    await emptyVisualBackend(route);
  });
  await boot(page);
  await closeGallery(page);
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as {
      backends: { set(value: never[]): void };
      backendsTick: { update(change: (value: number) => number): void };
    };
    app.backends.set([]);
    app.backendsTick.update((value) => value + 1);
  });
  const capture = async (state: string): Promise<void> => {
    for (const [width, height] of [
      [1440, 900],
      [900, 700],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.mouse.move(0, 0);
      if (state === "ready") {
        const row = await page
          .getByTestId("collab-session")
          .locator(".product-list-row")
          .boundingBox();
        const join = await page.getByTestId("collab-join").boundingBox();
        expect(join!.x + join!.width).toBeGreaterThan(row!.x + row!.width - 20);
      }
      await screenshot(page, `collab-discovery-${state}-${width}`);
    }
  };
  await openModal(page, "collab");
  await expect(page.getByTestId("collab-no-backend")).toContainText(
    "No machine connected",
  );
  await expect(page.getByTestId("collab-refresh")).toBeDisabled();
  await capture("unavailable");
  await openModal(page, "");
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as {
      addBackend(
        url: string,
        label: string,
        persist: boolean,
        protocol: string,
      ): void;
    };
    app.addBackend("/collab-visual", "Collaboration visual", false, "dinkster");
  });
  await openModal(page, "collab");
  await expect(page.getByTestId("collab-loading")).toHaveText([
    "Loading shared workflows",
  ]);
  await capture("loading");
  mode = "empty";
  release();
  await expect(page.getByTestId("collab-empty")).toHaveText(
    "Nobody else is sharing right now.",
  );
  await capture("empty");
  mode = "error";
  await page.getByTestId("collab-refresh").click();
  await expect(page.getByTestId("collab-list-error")).toContainText([
    "Could not load shared workflows",
  ]);
  await expect(page.getByTestId("collab-refresh")).toBeEnabled();
  await expect(page.getByTestId("collab-refresh")).not.toHaveAttribute(
    "aria-busy",
    "true",
  );
  await capture("error");
  mode = "empty";
  await page.getByTestId("collab-refresh").click();
  await expect(page.getByTestId("collab-empty")).toHaveText(
    "Nobody else is sharing right now.",
  );
  await expect(page.getByTestId("collab-list-error")).toHaveCount(0);
  mode = "ready";
  await page.getByTestId("collab-refresh").click();
  await expect(page.getByTestId("collab-session")).toContainText(
    "Film, shot 12",
  );
  await expect(page.getByTestId("collab-session")).not.toContainText(
    /private-workflow-id|Revision 17/,
  );
  await expect(page.getByTestId("collab-join")).toBeEnabled();
  await capture("ready");
});

test("App view explains an empty flow and an empty arrangement group", async ({
  page,
}) => {
  await boot(page);
  await closeGallery(page);
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument(
      {
        format: "dinkster-workflow",
        formatVersion: 1,
        lineage: "empty-app-visual",
        root: "root",
        graphs: {
          root: {
            id: "root",
            name: "Empty app",
            nodes: {},
            links: {},
            nets: {},
            reroutes: {},
            nextOrdinal: 1,
          },
        },
        view: { graphs: { root: { nodes: {} } } },
      },
      "Empty app",
    );
  });
  await page.getByTestId("views-switcher").click();
  await page.getByRole("menuitemradio", { name: "App", exact: true }).click();
  await expect(page.getByTestId("app-view-empty")).toHaveText(
    "Nothing here yet. Right-click a widget or a node preview on the canvas to add it.",
  );
  let headerWidths: number[] | undefined;
  for (const [width, height] of [
    [1440, 900],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    const title = (await page.locator(".app-view-title").boundingBox())!;
    const actions = await Promise.all(
      ["app-view-arrange-toggle", "app-view-queue"].map(
        async (id) => (await page.getByTestId(id).boundingBox())!,
      ),
    );
    headerWidths ??= actions.map((action) => action.width);
    expect(actions.map((action) => action.width)).toEqual(headerWidths);
    for (const action of actions)
      expect(Math.abs(action.y - title.y)).toBeLessThanOrEqual(1);
    await page.mouse.move(0, 0);
    await screenshot(page, `app-flow-empty-${width}`);
  }
  await page.setViewportSize({ width: 650, height: 700 });
  const wrappedTitle = (await page.locator(".app-view-title").boundingBox())!;
  const wrappedActions = await Promise.all(
    ["app-view-arrange-toggle", "app-view-queue"].map(
      async (id) => (await page.getByTestId(id).boundingBox())!,
    ),
  );
  expect(wrappedActions.map((action) => action.width)).toEqual(headerWidths);
  expect(wrappedActions[0]!.y).toBeGreaterThanOrEqual(
    wrappedTitle.y + wrappedTitle.height,
  );
  expect(wrappedActions[1]!.y).toBe(wrappedActions[0]!.y);
  await page.getByTestId("app-view-arrange-toggle").click();
  await page.getByTestId("app-layout-add-group").click();
  await expect(
    page.getByText("Move a control, preview, or text block into this group.", {
      exact: true,
    }),
  ).toBeVisible();
  for (const id of ["app-layout-add-text", "app-layout-add-group"]) {
    const gap = await page.getByTestId(id).evaluate((button) => {
      const text = document
        .createTreeWalker(button, NodeFilter.SHOW_TEXT)
        .nextNode()!;
      const range = document.createRange();
      range.selectNodeContents(text);
      return (
        range.getBoundingClientRect().left -
        button.querySelector("svg")!.getBoundingClientRect().right
      );
    });
    expect(gap).toBeGreaterThanOrEqual(8);
  }
  for (const [width, height] of [
    [1440, 900],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.mouse.move(0, 0);
    await screenshot(page, `app-group-empty-${width}`);
  }
});

test("Templates page presents loading error retry and empty search states", async ({
  page,
}, testInfo) => {
  let mode: "loading" | "empty" | "error" | "settings-error" | "populated" =
    "loading";
  let description = "An image workflow.";
  let release: (() => void) | undefined;
  await page.route("**/gallery-visual/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/api/templates")) {
      if (mode === "loading")
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return mode === "error"
        ? route.fulfill({ status: 503, body: "Template fixture unavailable" })
        : route.fulfill({
            json: {
              templates:
                mode === "populated"
                  ? [
                      {
                        pack: "native",
                        id: "image-starter",
                        name: "Image starter",
                        digest: "sha256:image",
                        tags: ["image"],
                        description,
                      },
                      {
                        pack: "native",
                        id: "video-starter",
                        name: "Video starter",
                        digest: "sha256:video",
                        tags: ["video"],
                      },
                    ]
                  : [],
            },
          });
    }
    if (path.endsWith("/api/models/settings"))
      return mode === "settings-error"
        ? route.fulfill({
            status: 503,
            body: "Model settings fixture unavailable",
          })
        : route.fulfill({
            json: {
              settings: { version: 1, locations: [], downloadLocation: null },
              locations: [],
              revision: "r1",
              project: "default",
              changesAllowed: true,
              restartRequired: false,
              pendingRemovals: [],
            },
          });
    if (path.endsWith("/api/settings"))
      return route.fulfill({
        json: {
          features: { templates: { enabled: true } },
          categories: { available: [], granted: [] },
          settings: {},
        },
      });
    await emptyVisualBackend(route);
  });
  await boot(page);
  await closeGallery(page);
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app as unknown as {
      activeTab(): { id: string };
      addBackend(
        url: string,
        label: string,
        persist: boolean,
        protocol: string,
      ): { id: string; templatesEnabled: { set(value: boolean): void } };
      setTabTarget(tab: string, backend: string): void;
      refreshBackendSchemas(backend: unknown): Promise<void>;
      commands: { get(id: string): { run(): void } };
    };
    const backend = app.addBackend(
      "/gallery-visual",
      "Gallery visual",
      false,
      "dinkster",
    );
    app.setTabTarget(app.activeTab().id, backend.id);
    await app.refreshBackendSchemas(backend);
    backend.templatesEnabled.set(true);
  });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__dinksterTest!.app.commands.get(
            "workflow.openTemplateGallery",
          ) !== undefined,
      ),
    )
    .toBe(true);
  await page.evaluate(() => {
    const commands = window.__dinksterTest!.app.commands as unknown as {
      get(id: string): { run(): void };
    };
    commands.get("workflow.openTemplateGallery").run();
  });
  const gallery = page.getByTestId("templates-page");
  const capture = async (state: string): Promise<void> => {
    for (const [width, height] of [
      [1440, 900],
      [900, 700],
    ] as const) {
      await page.setViewportSize({ width, height });
      const search = await gallery.getByRole("searchbox").boundingBox();
      const blank = await gallery
        .getByRole("button", { name: "Blank workflow", exact: true })
        .boundingBox();
      expect(search).not.toBeNull();
      expect(blank).not.toBeNull();
      expect(
        search!.x + search!.width <= blank!.x ||
          search!.y + search!.height <= blank!.y,
      ).toBe(true);
      await page.mouse.move(0, 0);
      await screenshot(page, `gallery-${state}-${width}`);
      await page.screenshot({
        path: testInfo.outputPath(`gallery-${state}-${width}.png`),
        animations: "disabled",
      });
      if (state !== "loading") {
        const message =
          state === "empty"
            ? gallery.getByRole("status")
            : gallery.locator(
                ".dinkster-templates-main .dinkster-panel-message",
              );
        await expect(message).toBeVisible();
        if (state === "empty") {
          await expect(
            gallery.locator(".dinkster-templates-main .dinkster-panel-message"),
          ).toHaveCount(0);
          expect(
            await message.evaluate(
              (element) => getComputedStyle(element).backgroundColor,
            ),
          ).toBe("rgba(0, 0, 0, 0)");
        }
        expect(
          Math.abs(
            (await message.boundingBox())!.x -
              (await gallery.locator('input[type="search"]').boundingBox())!.x,
          ),
        ).toBeLessThanOrEqual(1);
      }
    }
  };
  await expect(
    gallery.getByText("Loading templates...", { exact: true }),
  ).toBeVisible();
  await capture("loading");
  await expect.poll(() => release !== undefined).toBe(true);
  mode = "error";
  release?.();
  await expect(gallery.getByRole("alert")).toHaveText(
    "Could not load templates. Retry",
  );
  await expect(gallery).not.toContainText("GET /api/templates");
  await expect(
    gallery.getByRole("listbox", { name: "Makes", exact: true }),
  ).toHaveCount(0);
  await expect(
    gallery.getByText("No templates yet", { exact: true }),
  ).toHaveCount(0);
  await expect(
    gallery.getByRole("button", { name: "Retry", exact: true }),
  ).toBeEnabled();
  expect((await gallery.getByRole("alert").boundingBox())!.x).toBe(
    (await gallery.getByRole("searchbox").boundingBox())!.x,
  );
  await capture("error");
  mode = "settings-error";
  await gallery.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(gallery.getByRole("status")).toHaveText("No templates yet");
  await expect(gallery.getByRole("alert")).toHaveCount(0);
  await capture("empty");
  mode = "error";
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app;
    const connection = app.backends
      .get()
      .find((backend) => backend.baseUrl === "/gallery-visual")!
      .connection as unknown as { ingest(event: { type: string }): void };
    connection.ingest({ type: "mounts_changed" });
  });
  await expect(gallery.getByRole("alert")).toHaveText(
    "Could not load templates. Retry",
  );
  await expect(
    gallery.getByText("No templates yet", { exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("templates-refresh-failure.png"),
  });
  mode = "empty";
  await gallery.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(gallery.getByRole("alert")).toHaveCount(0);
  await gallery
    .getByRole("searchbox", { name: "Search templates" })
    .fill("unmatched-template-507");
  await expect(gallery.getByRole("status")).toHaveText("No templates yet");
  await expect(
    gallery.getByRole("button", { name: "Grant folder", exact: true }),
  ).toHaveCount(0);
  await expect(gallery.locator("form")).toHaveCount(0);
  mode = "populated";
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app;
    const connection = app.backends
      .get()
      .find((backend) => backend.baseUrl === "/gallery-visual")!
      .connection as unknown as { ingest(event: { type: string }): void };
    connection.ingest({ type: "mounts_changed" });
  });
  await expect(
    gallery.getByRole("option", { name: "All 2", exact: true }),
  ).toBeVisible();
  await expect(gallery.getByRole("status")).toHaveText(
    "No template matches. Try other words or another group.",
  );
  await capture("no-matches");
  await gallery
    .getByRole("searchbox", { name: "Search templates" })
    .fill("Image starter");
  await expect(
    gallery
      .getByRole("listbox", { name: "Templates", exact: true })
      .getByRole("option", { name: /^Image starter / }),
  ).toBeVisible();
  await gallery
    .getByRole("listbox", { name: "Makes", exact: true })
    .getByRole("option", { name: "Video 1", exact: true })
    .click();
  await expect(gallery.getByRole("status")).toHaveText(
    "No template matches. Try other words or another group.",
  );
  await capture("makes-no-matches");

  await page.setViewportSize({ width: 1440, height: 900 });
  await gallery.getByRole("option", { name: "All 2", exact: true }).click();
  await gallery
    .getByRole("listbox", { name: "Templates", exact: true })
    .getByRole("option", { name: /^Image starter / })
    .click();
  const detail = gallery.locator(".dinkster-template-detail");
  const content = detail.locator(".dinkster-template-content");
  const bar = detail.locator('.dinkster-scrollbar[data-axis="y"]');
  const use = detail.getByRole("button", { name: "Use template", exact: true });
  await expect(detail).toContainText(description);
  await expect(bar).not.toBeVisible();
  await expect(use).toBeInViewport();
  await page.screenshot({
    path: testInfo.outputPath("templates-short-detail.png"),
    animations: "disabled",
  });
  for (const [width, height] of [
    [1440, 900],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    const geometry = await detail.evaluate((element) => {
      const content = element.querySelector<HTMLElement>(
        ".dinkster-template-content",
      )!;
      const actions = element.querySelector<HTMLElement>(
        ".dinkster-template-actions",
      )!;
      const button = actions.querySelector("button")!;
      const style = getComputedStyle(actions);
      return {
        contentBottom: content.getBoundingClientRect().bottom,
        actionTop: actions.getBoundingClientRect().top,
        actionHeight: actions.getBoundingClientRect().height,
        expectedHeight:
          button.getBoundingClientRect().height +
          parseFloat(style.paddingTop) +
          parseFloat(style.paddingBottom),
        scrollRange: content.scrollHeight - content.clientHeight,
      };
    });
    await page.screenshot({
      path: testInfo.outputPath(`templates-short-detail-${width}.png`),
      animations: "disabled",
    });
    expect(geometry.actionHeight).toBeCloseTo(geometry.expectedHeight, 0);
    expect(geometry.contentBottom).toBeCloseTo(geometry.actionTop, 0);
    expect(geometry.scrollRange).toBeLessThanOrEqual(8);
    await expect(use).toBeInViewport();
  }

  description =
    "This template describes a repeatable image workflow with editable controls and a final preview. ".repeat(
      180,
    );
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app;
    const connection = app.backends
      .get()
      .find((backend) => backend.baseUrl === "/gallery-visual")!
      .connection as unknown as { ingest(event: { type: string }): void };
    connection.ingest({ type: "mounts_changed" });
  });
  await expect(detail).toContainText(description);
  for (const [width, height] of [
    [1440, 900],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await content.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(bar).toBeVisible();
    const rail = (await bar.boundingBox())!;
    for (const surface of await content
      .locator(".dinkster-template-picture, .dinkster-template-box")
      .all()) {
      const bounds = (await surface.boundingBox())!;
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(rail.x);
    }
    await expect(use).toBeInViewport();
    const action = (await use.boundingBox())!;
    await page.screenshot({
      path: testInfo.outputPath(`templates-overflow-top-${width}.png`),
      animations: "disabled",
    });
    const thumb = bar.locator(".dinkster-scrollbar-thumb");
    const top = (await thumb.boundingBox())!;
    await content.hover();
    await page.mouse.wheel(0, 500);
    await expect
      .poll(async () => (await thumb.boundingBox())!.y)
      .toBeGreaterThan(top.y);
    await expect
      .poll(() => content.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    const handle = (await thumb.boundingBox())!;
    const track = (await bar.boundingBox())!;
    await page.mouse.move(
      handle.x + handle.width / 2,
      handle.y + handle.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2, track.y + track.height, {
      steps: 5,
    });
    await page.mouse.up();
    await expect
      .poll(() =>
        content.evaluate(
          (element) =>
            element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(1);
    await expect(use).toBeInViewport();
    expect(await use.boundingBox()).toEqual(action);
    await page.screenshot({
      path: testInfo.outputPath(`templates-overflow-bottom-${width}.png`),
      animations: "disabled",
    });
  }
});

test("Badge popover empty and unavailable states preserve focus and actions", async ({
  page,
}) => {
  await boot(page);
  await closeGallery(page);
  await page.evaluate(async () => {
    const bridge = window.__dinksterTest!;
    bridge.app.registerSchemas([
      {
        type: "EmptyImage",
        displayName: "Empty Image",
        category: "visual",
        source: "visual",
        isOutputNode: false,
        body: [
          ...["width", "height", "batch_size", "color"].map((id) => ({
            kind: "input" as const,
            id,
            type: { kind: "concrete" as const, name: "INT" },
            optional: false,
            widget: { widgetType: "INT", options: {} },
          })),
          {
            kind: "output",
            id: "image",
            type: { kind: "concrete", name: "IMAGE" },
          },
        ],
      },
      {
        type: "PreviewImage",
        displayName: "Preview Image",
        category: "visual",
        source: "visual",
        isOutputNode: true,
        body: [
          {
            kind: "input",
            id: "images",
            type: { kind: "concrete", name: "IMAGE" },
            optional: false,
          },
        ],
      },
    ]);
    const diagnostics = await bridge.app.openDocument(
      {
        format: "dinkster-workflow",
        formatVersion: 1,
        lineage: "badge-background",
        root: "root",
        graphs: {
          root: {
            id: "root",
            name: "Badge background",
            nodes: {
              source: {
                id: "source",
                type: "EmptyImage",
                values: { width: 64, height: 64, batch_size: 1, color: 0 },
              },
              preview: { id: "preview", type: "PreviewImage", values: {} },
            },
            links: {
              image: {
                id: "image",
                from: { node: "source", port: "image" },
                to: { node: "preview", port: "images" },
              },
            },
            nets: {},
            reroutes: {},
            nextOrdinal: 3,
          },
        },
        view: {
          graphs: {
            root: {
              nodes: {
                source: { position: { x: 80, y: 120 } },
                preview: { position: { x: 300, y: 120 } },
              },
            },
          },
        },
      },
      "Badge background",
    );
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics));
    bridge.renderer!.setViewport({ x: 0, y: 0, scale: 1 });
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => window.__dinksterTest!.renderer!.getScene().nodes.length,
      ),
    )
    .toBe(2);
  for (const [name, badge, text] of [
    ["problem", "core.problem.error", "No problem details recorded."],
    ["subgraph", "core.subgraph", "Definition missing."],
    ["replacement", "core.deprecated", "Node missing."],
  ] as const) {
    await page.evaluate(async (badge) => {
      const target = window as unknown as { disposeBadgeVisual?: () => void };
      target.disposeBadgeVisual?.();
      const componentPath = "/src/BadgePopover.tsx";
      const stringsPath = "/src/product-strings.tsx";
      const rendererPath = "/node_modules/.vite/deps/solid-js_web.js";
      const { BadgePopover } = await import(componentPath);
      const { AppProductStringsProvider } = await import(stringsPath);
      const { render } = await import(rendererPath);
      const host = document.createElement("div");
      document.querySelector(".canvas-pane")!.append(host);
      const dispose = render(
        () =>
          AppProductStringsProvider({ get children() { return BadgePopover({
            anchor: {
              x: 32,
              y: 96,
              nodeId: "source",
              badge: { id: badge, glyph: "!", color: "#f00" },
            },
            problems: () => [],
            subgraphInfo: () => undefined,
            deprecationInfo: () => undefined,
            onOpenSubgraph: () => {},
            onClose: () => {},
          }); } }),
        host,
      );
      target.disposeBadgeVisual = () => {
        dispose();
        host.remove();
      };
    }, badge);
    const popover = page.getByTestId("badge-popover");
    await expect(popover).toBeFocused();
    await expect(popover.getByText(text, { exact: true })).toBeVisible();
    for (const [width, height] of [
      [1440, 900],
      [900, 700],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.mouse.move(0, 0);
      await screenshot(page, `badge-${name}-empty-${width}`);
    }
  }
  await page.evaluate(() =>
    (window as unknown as { disposeBadgeVisual(): void }).disposeBadgeVisual(),
  );
});

test("Editor host fallback explains an unavailable editor", async ({
  page,
}) => {
  await boot(page);
  await closeGallery(page);
  for (const [kind, text] of [
    [
      "unregistered-editor",
      "No editor registered for kind 'unregistered-editor'",
    ],
  ] as const) {
    await page.evaluate((kind) => {
      const app = window.__dinksterTest!.app;
      const tab = app.activeTab() as unknown as { editorKind: string };
      tab.editorKind = kind;
      const tabs = app.tabs as unknown as {
        set(tabs: readonly unknown[]): void;
      };
      tabs.set([...app.tabs.get()]);
    }, kind);
    await expect(page.getByText(text, { exact: true })).toBeVisible();
    for (const [width, height] of [
      [1440, 900],
      [900, 700],
    ] as const) {
      await page.setViewportSize({ width, height });
      const card = page
        .locator(".canvas-stage .product-empty-state")
        .filter({ hasText: text });
      await expect(card).toBeVisible();
      const bounds = await card.boundingBox();
      const toolbar = await page.locator(".canvas-stage-toolbar").boundingBox();
      expect(bounds!.y).toBeGreaterThan(toolbar!.y + toolbar!.height);
      await page.mouse.move(0, 0);
      await screenshot(page, `editor-missing-${kind}-${width}`);
    }
  }
});

test("Workflow queue empty popover preserves disclosure and Escape focus", async ({
  page,
}) => {
  await boot(page);
  await closeGallery(page);
  await page.evaluate(async () => {
    const componentPath = "/src/WorkflowQueueControl.tsx";
    const stringsPath = "/src/product-strings.tsx";
    const rendererPath = "/node_modules/.vite/deps/solid-js_web.js";
    const { WorkflowQueueControl } = await import(componentPath);
    const { AppProductStringsProvider } = await import(stringsPath);
    const { render } = await import(rendererPath);
    const host = document.createElement("div");
    host.style.cssText =
      "position:absolute;top:128px;right:16px;width:440px;z-index:20";
    document.querySelector(".canvas-pane")!.append(host);
    const dispose = render(
      () =>
        AppProductStringsProvider({ get children() { return WorkflowQueueControl({
          owner: {
            id: "queue-visual",
            title: "Empty workflow",
            lineage: "queue-visual",
          },
          executions: [],
          canQueue: true,
          onQueue: () => {
            host.dataset["queued"] = "true";
          },
          onOpenExecution: () => {},
        }); } }),
      host,
    );
    (
      window as unknown as { disposeQueueVisual: () => void }
    ).disposeQueueVisual = () => {
      dispose();
      host.remove();
    };
  });
  const control = page.locator(
    '[data-testid="workflow-queue-control"][data-owner="queue-visual"]',
  );
  const toggle = control.getByTestId("workflow-queue-toggle");
  await toggle.click();
  const popover = control.getByRole("region", {
    name: "Queue for Empty workflow",
  });
  await expect(
    popover.getByText("No runs for this workflow", { exact: true }),
  ).toBeVisible();
  await toggle.evaluate((element) => element.blur());
  await page.mouse.move(0, 0);
  await expect(toggle).toHaveCSS(
    "background-color",
    "rgba(240, 245, 245, 0.16)",
  );
  await expect(page.getByTestId("app-tooltip")).toBeHidden();
  for (const [width, height] of [
    [1440, 900],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.mouse.move(0, 0);
    await screenshot(page, `workflow-queue-empty-${width}`);
  }
  await toggle.press("Escape");
  await expect(popover).toBeHidden();
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveCSS("outline-offset", "-1px");
  await control.getByTestId("queue-button").click();
  await expect(control.locator("..")).toHaveAttribute("data-queued", "true");
  await page.evaluate(() =>
    (window as unknown as { disposeQueueVisual(): void }).disposeQueueVisual(),
  );
});

test("Backend destinations stay reachable when the connection notice and actions need separate lines", async ({
  page,
}, testInfo) => {
  await boot(page);
  await closeGallery(page);
  await page.evaluate(async () => {
    const componentPath = "/src/BackendsPanel.tsx";
    const statePath = "/src/app-state.ts";
    const stringsPath = "/src/product-strings.tsx";
    const rendererPath = "/node_modules/.vite/deps/solid-js_web.js";
    const { BackendsPanel } = await import(componentPath);
    const { AppState } = await import(statePath);
    const { AppProductStringsProvider } = await import(stringsPath);
    const { render } = await import(rendererPath);
    const host = document.createElement("section");
    host.style.cssText =
      "position:fixed;inset:0;max-width:720px;overflow:auto;z-index:100;background:var(--dinkster-surface-panel)";
    host.setAttribute("aria-label", "Backend destinations fixture");
    document.body.append(host);
    const app = new AppState();
    const open = (destination: string) => {
      host.dataset["opened"] = destination;
    };
    const dispose = render(
      () =>
        AppProductStringsProvider({
          get children() {
            return BackendsPanel({
              app,
              onOpenStorage: () => open("Storage"),
              onOpenResources: () => open("Resources"),
              onOpenSettings: () => open("Settings"),
            });
          },
        }),
      host,
    );
    (window as unknown as { disposeDestinations(): void }).disposeDestinations =
      () => {
        dispose();
        app.dispose();
        host.remove();
      };
  });
  const fixture = page.getByRole("region", {
    name: "Backend destinations fixture",
  });
  const panel = fixture.getByTestId("backends-panel");
  const row = panel.getByTestId("backend-row").first();
  const notice = row.getByRole("status");
  await expect(notice).toHaveText("Engine not connected Retry");
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.mouse.move(0, 0);
    await panel.screenshot({
      path: testInfo.outputPath(`backend-destinations-${width}.png`),
      animations: "disabled",
    });
  }
  for (const width of [390, 320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const bounds = (await panel.boundingBox())!;
    const destinations = row.locator(".backend-row-destinations");
    expect(await destinations.getByRole("button").allTextContents()).toEqual([
      "Storage",
      "Resources",
      "Settings",
    ]);
    for (const name of ["Storage", "Resources", "Settings"]) {
      const action = destinations.getByRole("button", { name, exact: true });
      const box = (await action.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(bounds.x);
      expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
      await expect(action.locator("svg")).toBeVisible();
      if (name === "Settings")
        expect(await action.locator("svg").innerHTML()).toBe(
          await page.getByTestId("settings-button").locator("svg").innerHTML(),
        );
      const spacing = await action.evaluate((button) => ({
        iconGap: parseFloat(getComputedStyle(button).gap),
        actionGap: parseFloat(
          getComputedStyle(button.closest(".backend-row-destinations")!).gap,
        ),
        color: getComputedStyle(button).color,
        iconColor: getComputedStyle(button.querySelector("svg")!).color,
      }));
      expect(spacing.actionGap).toBeGreaterThan(spacing.iconGap);
      expect(spacing.iconColor).toBe(spacing.color);
      await action.click();
      await expect(fixture).toHaveAttribute("data-opened", name);
    }
    // Compare one layout after the real clicks, not rectangles saved across resize measurements.
    const { message, actions, line } = await row.evaluate((element) => ({
      message: element
        .querySelector('[role="status"]')!
        .getBoundingClientRect()
        .toJSON(),
      actions: element
        .querySelector(".backend-row-destinations")!
        .getBoundingClientRect()
        .toJSON(),
      line: element
        .querySelector(".backend-row-actions")!
        .getBoundingClientRect()
        .toJSON(),
    }));
    if (width < 1440) {
      expect(actions.y).toBeGreaterThanOrEqual(message.y + message.height);
      expect(actions.x).toBeCloseTo(line.x, 0);
    } else {
      expect(actions.y).toBeLessThan(message.y + message.height);
      expect(actions.x).toBeGreaterThanOrEqual(message.x + message.width);
    }
  }
  await page.evaluate(() =>
    (
      window as unknown as { disposeDestinations(): void }
    ).disposeDestinations(),
  );
});

test("Saved connection rows retain actions, credential editing and connection failure", async ({
  page,
}) => {
  await boot(page);
  await closeGallery(page);
  await page.evaluate(async () => {
    const componentPath = "/src/BackendsPanel.tsx";
    const statePath = "/src/app-state.ts";
    const profilesPath = "/src/connection-profiles.ts";
    const stringsPath = "/src/product-strings.tsx";
    const rendererPath = "/node_modules/.vite/deps/solid-js_web.js";
    const { BackendsPanel } = await import(componentPath);
    const { AppState } = await import(statePath);
    const { createConnectionProfile } = await import(profilesPath);
    const { AppProductStringsProvider } = await import(stringsPath);
    const { render } = await import(rendererPath);
    const profile = createConnectionProfile(
      "Studio render server with a long descriptive name",
      "https://render-studio.example.test:8443/team/production",
    )!;
    const desktopWindow = window as unknown as { dinksterDesktop: unknown };
    const previousBridge = desktopWindow.dinksterDesktop;
    const host = document.createElement("section");
    host.style.cssText =
      "position:absolute;top:64px;left:84px;right:24px;bottom:32px;max-width:720px;overflow:auto;z-index:20;background:var(--dinkster-surface-panel)";
    host.setAttribute("aria-label", "Saved connections fixture");
    document.querySelector(".canvas-pane")!.append(host);
    desktopWindow.dinksterDesktop = {
      locale: async () => "en",
      info: async () => ({}),
      connectionCredentials: async () => ({
        custody: true,
        profiles: [profile.id],
      }),
      setConnectionCredential: async () => {
        host.dataset["savedToken"] = "true";
      },
    };
    let finishConnect: (() => void) | undefined;
    const app = new AppState();
    app.addBackendByUrl = (url: string, options?: { label?: string }) =>
      url === "https://recovered.example.test"
        ? Promise.resolve(
            app.addBackend(url, options?.label, false, "dinkster"),
          )
        : new Promise<undefined>((resolve) => {
            finishConnect = () => resolve(undefined);
          });
    const dispose = render(
      () =>
        AppProductStringsProvider({
          get children() {
            return BackendsPanel({ app });
          },
        }),
      host,
    );
    (
      window as unknown as {
        connectionVisual: { fail(): void; dispose(): void };
      }
    ).connectionVisual = {
      fail: () => finishConnect!(),
      dispose: () => {
        dispose();
        app.dispose();
        host.remove();
        desktopWindow.dinksterDesktop = previousBridge;
      },
    };
  });
  const fixture = page.getByRole("region", {
    name: "Saved connections fixture",
  });
  const row = fixture
    .getByTestId("backend-row")
    .filter({ hasText: "Studio render server" });
  await row.locator("button[aria-controls]").click();
  await expect(row.getByTestId("profile-connect")).toBeVisible();
  const capture = async (state: string): Promise<void> => {
    for (const [width, height] of [
      [1440, 900],
      [900, 700],
    ] as const) {
      await page.setViewportSize({ width, height });
      const lastAction =
        state === "token-editor"
          ? row.getByTestId("profile-token-save")
          : row.getByRole("button", {
              name: "Actions for Studio render server",
              exact: false,
            });
      await lastAction.scrollIntoViewIfNeeded();
      await expect(lastAction).toBeInViewport();
      const identity = await row.locator("button[aria-controls]").boundingBox();
      expect(identity!.width).toBeGreaterThan(200);
      const area = await fixture.boundingBox();
      for (const action of await row.getByRole("button").all()) {
        const bounds = await action.boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(area!.x);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(
          area!.x + area!.width,
        );
      }
      const selectedAddress = await row
        .locator(".dinkster-facts code")
        .evaluate((address) => {
          const selection = window.getSelection()!;
          const range = document.createRange();
          range.selectNodeContents(address);
          selection.removeAllRanges();
          selection.addRange(range);
          const text = selection.toString();
          selection.removeAllRanges();
          return text;
        });
      expect(selectedAddress).toBe(
        "https://render-studio.example.test:8443/team/production",
      );
      await page.mouse.move(0, 0);
      await screenshot(page, `connection-profile-${state}-${width}`);
    }
  };
  await capture("ready");
  await row
    .getByRole("button", {
      name: "Actions for Studio render server",
      exact: false,
    })
    .click();
  await row
    .getByRole("menuitem", { name: "Change access token", exact: true })
    .click();
  await expect(row.getByTestId("profile-token-editor-input")).toHaveAttribute(
    "type",
    "password",
  );
  await expect(row.getByTestId("profile-token-save")).toBeDisabled();
  await capture("token-editor");
  await row.getByTestId("profile-token-editor-input").fill("fixture-token");
  await row.getByTestId("profile-token-save").click();
  await expect(fixture).toHaveAttribute("data-saved-token", "true");
  await expect(row.getByTestId("profile-token-editor-input")).toBeHidden();
  await expect(row.getByTestId("profile-connect")).toBeDisabled();
  await expect(row.getByTestId("profile-connect")).toHaveText("Retry");
  await capture("connecting");
  await page.evaluate(() =>
    (
      window as unknown as { connectionVisual: { fail(): void } }
    ).connectionVisual.fail(),
  );
  await expect(fixture.getByRole("alert")).toContainText(
    "Studio render server",
  );
  await expect(row.getByTestId("profile-connect")).toBeEnabled();
  await capture("failed");
  await fixture
    .getByRole("button", { name: "Add machine", exact: true })
    .click();
  await fixture.getByTestId("backend-url-input").fill("file:///invalid-server");
  await fixture.getByTestId("backend-add").click();
  await expect(fixture.locator("#backend-add-error")).toHaveText(
    "Enter an address that starts with http:// or https://, with no user name or password in it.",
  );
  await expect(fixture.getByTestId("backend-row")).toHaveCount(2);
  await expect(fixture.getByTestId("backend-url-input")).toHaveValue(
    "file:///invalid-server",
  );
  const addressField = fixture.getByRole("group", {
    name: "Server address",
    exact: true,
  });
  await page.mouse.move(0, 0);
  await expect(addressField).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(addressField.locator("label")).toHaveCSS(
    "color",
    await fixture
      .locator('label[for="backend-name"]')
      .evaluate((label) => getComputedStyle(label).color),
  );
  await expect(fixture.getByTestId("backend-url-input")).toHaveCSS(
    "border-top-color",
    "rgb(255, 116, 104)",
  );
  await expect(
    fixture.locator("#backend-add-error .dinkster-icon"),
  ).toBeVisible();
  await expect(fixture.locator("#backend-add-error .dinkster-icon")).toHaveCSS(
    "color",
    "rgb(255, 116, 104)",
  );
  for (const [width, height] of [
    [1440, 900],
    [900, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await fixture.locator("#backend-add-error").scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await screenshot(page, `connection-profile-invalid-address-${width}`);
  }
  await fixture.getByTestId("profile-name-input").fill("Recovered source");
  await fixture
    .getByTestId("backend-url-input")
    .fill("https://recovered.example.test");
  await fixture.getByTestId("backend-add").click();
  await expect(fixture.locator("#backend-add-error")).toHaveCount(0);
  await expect(fixture.getByTestId("backend-row")).toHaveCount(3);
  const recovered = fixture
    .getByTestId("backend-row")
    .filter({ hasText: "Recovered source" });
  await recovered.locator("button[aria-controls]").click();
  await expect(recovered).toContainText("https://recovered.example.test");
  await page.evaluate(() =>
    (
      window as unknown as { connectionVisual: { dispose(): void } }
    ).connectionVisual.dispose(),
  );
});

test("Projects page preserves names, rename drafts and per-project actions", async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await boot(page);
  await closeGallery(page);
  await page.evaluate(async () => {
    const componentPath = "/src/projects-page/ProjectsPage.tsx";
    const stringsPath = "/src/product-strings.tsx";
    const rendererPath = "/node_modules/.vite/deps/solid-js_web.js";
    const solidPath = "/node_modules/.vite/deps/solid-js.js";
    const { ProjectsView } = await import(componentPath);
    const { AppProductStringsProvider } = await import(stringsPath);
    const { render } = await import(rendererPath);
    const { createSignal } = await import(solidPath);
    const project = (id: string, name: string) => ({
      id,
      name,
      uid: `${id}-identity`,
      created: "2026-01-01T00:00:00Z",
      revision: 1,
      deleted: false,
      environment: null,
      accountProject: null,
    });
    const records = new Map([
      ["default", project("default", "Default")],
      [
        "p-studio",
        project(
          "p-studio",
          "Studio production with a long descriptive project name",
        ),
      ],
      ["p-audio", project("p-audio", "Audio experiments")],
    ]);
    const connection = {
      principalGeneration:
        window.__dinksterTest!.app.backends.get()[0]!.connection
          .principalGeneration,
      api: { identity: {
      account: async () => ({
        available: true,
        signedIn: true,
        signIn: "idle",
      }),
      accountProjects: async () => ({
        issuer: "https://identity.example.test",
        projects: [],
      }),
      } },
      getProject: async (id: string) => records.get(id)!,
    };
    const installation = { root: "/studio", engine: "main", name: "Studio" };
    let failList = true;
    const source = {
      listProjects: async () => {
        if (failList) {
          failList = false;
          throw new Error("Project list unavailable");
        }
        return [...records.values()];
      },
      unsavedWorkflows: async () => new Map(),
      registerProject: async (id: string, name: string) => {
        const created = project(id, name);
        records.set(id, created);
        return created;
      },
      renameProject: async (
        entry: ReturnType<typeof project>,
        name: string,
      ) => {
        const renamed = { ...entry, name, revision: entry.revision + 1 };
        records.set(entry.id, renamed);
        return renamed;
      },
      projectInstallation: async () => ({ root: installation.root, preferredEnvironmentId: "studio" }),
      selectInstallation: async (entry: ReturnType<typeof project>) => entry,
      installations: async () => ({
        all: [installation],
        projectsFolder: "/studio/projects",
      }),
      listWorkflows: async () => [],
      listOutputs: async () => [],
      outputAvailability: async () => [],
      needs: async () => ({ packs: [], extra: [], unknown: [] }),
      workflowDocument: async () => undefined,
      definitions: async () => undefined,
      usage: async () => ({ outputs: 0, bytes: 0 }),
      openFolder: async () => {},
    };
    const [newProject, setNewProject] = createSignal(true);
    const host = document.createElement("section");
    host.style.cssText =
      "position:fixed;inset:0;z-index:100;background:var(--dinkster-surface-panel)";
    host.setAttribute("aria-label", "Projects fixture");
    document.body.append(host);
    const dispose = render(
      () =>
        AppProductStringsProvider({
          get children() {
            return ProjectsView({
              source,
              accountConnection: connection,
              shell: {
                view: () => ({ kind: "projects", newProject: newProject() }),
                opening: () => undefined,
                selectedProjectId: () => "default",
                editorProjectName: () => undefined,
                openProject: (id: string) => {
                  host.dataset["switched"] = id;
                },
                showProjects: (options?: { newProject?: boolean }) =>
                  setNewProject(options?.newProject ?? false),
                returnToEditor: () => {},
                cancelOpening: () => {},
              },
              onOpenWindow: (id: string) => {
                host.dataset["opened"] = id;
              },
            });
          },
        }),
      host,
    );
    (
      window as unknown as { disposeProjectsVisual(): void }
    ).disposeProjectsVisual = () => {
      dispose();
      host.remove();
    };
  });
  const fixture = page.getByRole("region", { name: "Projects fixture" });
  const listFailure = fixture
    .getByRole("alert")
    .filter({ hasText: "Could not load projects" });
  await expect(listFailure).toBeVisible();
  const draft = fixture.getByRole("textbox", { name: "Name", exact: true });
  await draft.fill("Keep this draft");
  await listFailure.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(fixture.getByRole("option")).toHaveCount(3);
  await expect(draft).toHaveValue("Keep this draft");
  await expect(
    fixture.getByRole("button", { name: "Create", exact: true }),
  ).toBeEnabled();
  await draft.fill("");
  await fixture.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    fixture.getByRole("option").filter({ hasText: "Default" }),
  ).toHaveAttribute("aria-selected", "true");
  const row = fixture
    .getByRole("option")
    .filter({
      hasText: "Studio production with a long descriptive project name",
    });
  await row.click();
  const id = "p-studio";
  const capture = async (state: string): Promise<void> => {
    for (const [width, height] of [
      [1440, 900],
      [900, 700],
    ] as const) {
      await page.setViewportSize({ width, height });
      if (state === "actions-dark") {
        await fixture
          .getByRole("button", { name: "Project actions", exact: true })
          .click();
        await expect(page.getByRole("menuitem")).toHaveText([
          "Open in new window",
          "Rename",
          "Account link",
          "Delete",
        ]);
      }
      for (const text of ["No workflows yet", "No outputs yet"]) {
        const empty = fixture.getByRole("status").filter({ hasText: text });
        await expect(empty).toBeVisible();
        expect(
          await empty.evaluate(
            (element) => getComputedStyle(element).backgroundColor,
          ),
        ).toBe("rgba(0, 0, 0, 0)");
      }
      const bounds = await fixture.boundingBox();
      for (const control of await fixture
        .locator("button:visible, input:visible")
        .all()) {
        const box = await control.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(bounds!.x);
        expect(box!.x + box!.width).toBeLessThanOrEqual(
          bounds!.x + bounds!.width,
        );
      }
      await page.mouse.move(0, 0);
      await screenshot(page, `projects-page-${state}-${width}`);
      await page.screenshot({
        path: testInfo.outputPath(`projects-page-${state}-${width}.png`),
        animations: "disabled",
      });
    }
  };
  await capture("ready");
  await capture("actions-dark");
  await page
    .getByRole("menuitem", { name: "Open in new window", exact: true })
    .click();
  await expect(fixture).toHaveAttribute("data-opened", id);
  await fixture
    .getByRole("button", { name: "Project actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Account link", exact: true })
    .click();
  const account = page.getByRole("dialog", {
    name: "Account link",
    exact: true,
  });
  await expect(account).toContainText(
    "Studio production with a long descriptive project name",
  );
  await expect(account).toContainText("Your account has no projects yet.");
  await account.getByRole("button", { name: "Close", exact: true }).click();
  await fixture
    .getByRole("button", { name: "Project actions", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  const rename = page
    .getByRole("dialog", { name: "Rename project", exact: true })
    .getByRole("textbox");
  await expect(rename).toBeFocused();
  await rename.fill("Studio renamed with a long descriptive project name");
  await capture("renaming");
  await rename.press("Enter");
  const renamed = fixture
    .getByRole("option")
    .filter({ hasText: "Studio renamed with a long descriptive project name" });
  await expect(renamed).toContainText(
    "Studio renamed with a long descriptive project name",
  );
  await fixture.getByTestId("projects-open").click();
  await expect(fixture).toHaveAttribute("data-switched", id);
  await fixture.getByRole("button", { name: "New", exact: true }).click();
  await expect(
    fixture.getByRole("button", { name: "Create", exact: true }),
  ).toBeDisabled();
  await fixture
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Compositing work");
  await fixture
    .getByRole("textbox", { name: "Name", exact: true })
    .press("Enter");
  await expect(fixture.locator("[data-project-selection]")).toHaveCount(4);
  await fixture.getByRole("button", { name: "New", exact: true }).click();
  await expect(
    fixture.getByRole("textbox", { name: "Name", exact: true }),
  ).toBeEmpty();
  await page.evaluate(() =>
    (
      window as unknown as { disposeProjectsVisual(): void }
    ).disposeProjectsVisual(),
  );
});

test("GLSL editor missing-data and refused-preview states preserve editing and diagnostics", async ({
  page,
}) => {
  await boot(page);
  await closeGallery(page);
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app;
    app.registerSchemas([
      {
        type: "GlslEmptyVisual",
        displayName: "GLSL Shader",
        category: "test",
        source: "v3",
        isOutputNode: true,
        editorRole: "glsl",
        body: [
          {
            kind: "input",
            id: "fragment_shader",
            optional: true,
            type: { kind: "concrete", name: "core.string" },
            widget: {
              widgetType: "STRING",
              options: { multiline: true },
              default: "#version 300 es\ninvalid shader",
            },
          },
        ],
      },
    ]);
    const diagnostics = await app.openDocument(
      {
        format: "dinkster-workflow",
        formatVersion: 1,
        lineage: "glsl-empty-visual",
        root: "g0",
        graphs: {
          g0: {
            id: "g0",
            name: "GLSL",
            nodes: {
              shader: {
                id: "shader",
                type: "GlslEmptyVisual",
                values: { fragment_shader: "#version 300 es\ninvalid shader" },
              },
            },
            links: {},
            nets: {},
            reroutes: {},
            nextOrdinal: 1,
          },
        },
        view: {
          graphs: {
            g0: { nodes: { shader: { position: { x: 120, y: 100 } } } },
          },
        },
      },
      "GLSL",
    );
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics));
    const editorApp = app as unknown as {
      glslTargetForInput(
        tab: unknown,
        graph: string,
        node: string,
        input: string,
      ): unknown;
      openGlslEditor(target: unknown): boolean;
    };
    if (
      !editorApp.openGlslEditor(
        editorApp.glslTargetForInput(
          app.activeTab()!,
          "g0",
          "shader",
          "fragment_shader",
        ),
      )
    )
      throw new Error("GLSL fixture did not open");
  });
  const editor = page.getByTestId("glsl-editor");
  await expect(
    editor.getByText("Run the node to load authoritative input previews.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    editor.getByText("No runtime state.", { exact: true }),
  ).toBeVisible();
  await expect(
    editor.getByRole("button", { name: "Apply", exact: true }),
  ).toBeEnabled();
  const capture = async (state: string): Promise<void> => {
    for (const [width, height] of [
      [1440, 900],
      [900, 700],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.mouse.move(0, 0);
      await screenshot(page, `glsl-${state}-${width}`);
    }
  };
  await capture("no-runtime");
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app;
    const tab = app.activeTab()!;
    const compiled = app.compileTab(tab);
    if (!compiled?.ok) throw new Error(JSON.stringify(compiled?.diagnostics));
    const ref = {
      connection: compiled.artifact.connection,
      prompt: "glsl-empty-run",
    };
    (
      app as unknown as {
        registerRun(
          tab: unknown,
          ref: unknown,
          artifact: unknown,
          now: number,
        ): void;
      }
    ).registerRun(tab, ref, compiled.artifact, 0);
    const runtimeNodeId = "shader";
    app.store.apply({
      kind: "preview",
      execution: ref,
      timestamp: 1,
      runtimeNodeId,
      channel: "application/vnd.dinkster.glsl-state+json",
      stream: "glsl-state",
      payload: {
        width: 8,
        height: 4,
        inputs: [{ name: "u_image0", stream: "glsl-input-u_image0" }],
        floats: { u_float0: 0.25 },
        ints: {},
        bools: {},
        curves: {},
      },
    } as never);
  });
  await expect(
    editor.getByText("Browser preview unavailable.", { exact: true }),
  ).toBeVisible();
  await expect(editor.getByRole("alert")).toContainText(
    english["assets.picker.previewFailed"],
  );
  expect(await page.evaluate(() => window.__dinksterTest!.app.logs.get())).toContainEqual(
    expect.objectContaining({
      source: "Actions",
      message: `${english["assets.picker.previewFailed"]} Preview image u_image0 is unavailable`,
    }),
  );
  await expect(editor.getByText("u_float0", { exact: true })).toBeVisible();
  await capture("preview-unavailable");
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toBeHidden();
  await page.evaluate(async () => {
    const componentPath = "/src/GlslEditor.tsx";
    const stringsPath = "/src/product-strings.tsx";
    const rendererPath = "/node_modules/.vite/deps/solid-js_web.js";
    const { GlslEditor } = await import(componentPath);
    const { AppProductStringsProvider } = await import(stringsPath);
    const { render } = await import(rendererPath);
    const host = document.createElement("div");
    host.style.cssText = "position:absolute;inset:48px 0 0;z-index:20";
    document.querySelector(".canvas-pane")!.append(host);
    const dispose = render(
      () => AppProductStringsProvider({ get children() {
        return GlslEditor({ app: window.__dinksterTest!.app });
      } }),
      host,
    );
    (window as unknown as { disposeGlslVisual: () => void }).disposeGlslVisual =
      () => {
        dispose();
        host.remove();
      };
  });
  await expect(
    page.getByText("No GLSL Shader target is active.", { exact: true }),
  ).toBeVisible();
  await capture("no-target");
  await page.evaluate(() =>
    (window as unknown as { disposeGlslVisual(): void }).disposeGlslVisual(),
  );
});
