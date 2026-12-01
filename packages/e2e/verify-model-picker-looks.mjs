import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";

const frontend = process.env.DINKSTER_MODEL_LOOKS_FRONTEND;
const artifacts = process.env.DINKSTER_MODEL_LOOKS_ARTIFACTS;
const errorsOnly = process.env.DINKSTER_MODEL_LOOKS_ERRORS_ONLY === "1";
const runsOnly = process.env.DINKSTER_MODEL_LOOKS_RUNS_ONLY === "1";
const missingOnly = process.env.DINKSTER_MODEL_LOOKS_MISSING_ONLY === "1";
assert.ok(frontend && artifacts);
assert.equal(new URL(frontend).hostname, "127.0.0.1");
assert.ok(!["3639", "5199", "8765"].includes(new URL(frontend).port));
await mkdir(artifacts, { recursive: true });

// Controlled mount records show the current model UI, not real model files or inference.
const first = {
  digest: `blake3:${"a".repeat(64)}`,
  name: "shared.safetensors",
  size: 1073741824,
  mediaType: "application/x-safetensors",
  kind: "model/checkpoint",
  virtualPath: "mounts/left/a/shared.safetensors",
};
const right = { ...first, virtualPath: "mounts/right/z/shared.safetensors" };
const second = {
  ...first,
  digest: `blake3:${"b".repeat(64)}`,
  size: 2147483648,
  virtualPath: "mounts/left/b/shared.safetensors",
};
const alias = {
  ...first,
  name: "z-legacy-alias.safetensors",
  virtualPath: "mounts/left/z-legacy-alias.safetensors",
};
const mounts = ["left", "right"].map((id) => ({
  id,
  mode: "read",
  state: "ready",
  kind: "model/checkpoint",
}));
const result = {
  controlledCatalog: true,
  errorsOnly,
  runsOnly,
  missingOnly,
  narrowDockPreference: 320,
  completed: false,
  captures: [],
  requests: [],
  pageErrors: [],
  assetPosts: [],
  clipboard: [],
  searchBounds: [],
  libraryBounds: [],
  runsSearchBounds: [],
};
const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of [
    { width: 1440, height: 950 },
    { width: 390, height: 844 },
  ]) {
    const page = await browser.newPage({
      viewport,
      permissions: ["clipboard-read", "clipboard-write"],
    });
    page.setDefaultTimeout(30_000);
    let refuseEntries = errorsOnly;
    let singleVersion = false;
    if (missingOnly) {
      // Local scans cannot advertise absent files. Supplement their real adapter output
      // with a catalog fixture; the picker, Library and ingestion remain unchanged.
      await page.route(
        "**/src/asset-browser/local-mount-logical-model.ts*",
        async (route) => {
          const response = await route.fetch();
          const original = await response.text();
          const declaration = "export async function localMountScanAdapter(";
          assert.ok(original.includes(declaration));
          await route.fulfill({
            response,
            contentType: "text/javascript",
            body:
              original.replace(
                declaration,
                "async function scannedLocalMountAdapter(",
              ) +
              `
export async function localMountScanAdapter(...args) {
  const adapter = await scannedLocalMountAdapter(...args);
  return { ...adapter, descriptions: adapter.descriptions.map((model) => ({
    ...model, variants: [...model.variants, {
      variantId: 'missing-q4', logicalId: model.logicalId, precision: 'Q4',
      size: 3221225472, digest: 'blake3:${"c".repeat(64)}',
      providers: [{ sourceId: 'mount:right', sourceKind: 'provider', label: 'right' }],
      availability: 'downloadable', compatibility: { status: 'unknown' },
    }],
  })) };
}
`,
          });
        },
      );
    }
    page.on("pageerror", (error) => result.pageErrors.push(error.message));
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname.startsWith("/api/assets/")
      )
        result.assetPosts.push(request.url());
    });
    await page.routeWebSocket("**/api/events*", () => {});
    await page.route("**/api/nodes*", (route) =>
      route.fulfill({
        json: {
          schemaVersion: 1,
          epoch: 1,
          dinkster: { version: "controlled-model-looks", schemaWire: 2 },
          nodes: {},
        },
      }),
    );
    await page.route("**/api/settings", (route) =>
      route.fulfill({
        json: {
          features: {},
          categories: { granted: [], available: [] },
          settings: {},
        },
      }),
    );
    await page.route("**/api/assets/catalog*", (route) =>
      route.fulfill({ json: { assets: [] } }),
    );
    await page.route("**/api/history?*", (route) =>
      route.fulfill({
        json: {
          records: [
            {
              runId: "controlled-garden-run",
              scope: "local",
              clientId: "controlled-browser",
              jobId: "controlled-garden-job",
              state: "completed",
              priority: 0,
              submittedAt: Date.now() - 600000,
              startedAt: Date.now() - 599000,
              finishedAt: Date.now() - 570000,
              executed: 3,
              cached: 1,
              skipped: 0,
              workflowName: "Garden render",
            },
          ],
        },
      }),
    );
    await page.route("**/api/models/settings*", (route) => {
      const locations = mounts.map(({ id }) => ({
        id,
        path: `/${id}`,
        mounts: [id],
        enabled: true,
        active: true,
        mode: "read",
        visibility: "default-on",
      }));
      return route.fulfill({
        json: {
          settings: { version: 1, downloadLocation: null, locations },
          locations,
          revision: "one",
          project: "default",
          changesAllowed: true,
          restartRequired: false,
          pendingRemovals: [],
        },
      });
    });
    await page.route("**/api/mounts**", (route) => {
      const url = new URL(route.request().url());
      result.requests.push({
        width: viewport.width,
        url: route.request().url(),
      });
      const match = url.pathname.match(
        /^\/api\/mounts\/(left|right)\/entries$/,
      );
      if (match && (refuseEntries === true || refuseEntries === match[1]))
        return route.fulfill({
          status: 503,
          json: { error: "Model folder unavailable" },
        });
      if (match)
        return route.fulfill({
          json: {
            entries: singleVersion
              ? match[1] === "left"
                ? [first]
                : []
              : match[1] === "left"
                ? [first, second, alias]
                : [right],
          },
        });
      if (url.pathname === "/api/mounts/locations")
        return route.fulfill({
          json: {
            locations: [],
            mounts: [],
            activeMounts: [],
            importMount: null,
          },
        });
      return route.fulfill({
        json: { mounts, mountChangesAllowed: false },
      });
    });
    await page.route("**/api/assets/*/metadata*", (route) =>
      route.fulfill({ status: 404 }),
    );
    const capture = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(() =>
        Promise.all(
          document
            .getAnimations()
            .filter(
              (animation) =>
                animation.effect?.getComputedTiming().iterations !== Infinity,
            )
            .map((animation) => animation.finished.catch(() => {})),
        ),
      );
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: join(artifacts, `${name}-${viewport.width}.png`),
        animations: "disabled",
      });
      result.captures.push(`${name}-${viewport.width}`);
    };
    try {
      await page.goto(new URL("/?dinksterTheme=dark", frontend).href);
      await page.waitForFunction(
        () => window.__dinksterTest?.app.registry.get() !== undefined,
      );
      await page.evaluate(async (width) => {
        const app = window.__dinksterTest.app;
        if (width < 560) app.shell.previewSize("left", 320);
        app.registerSchemas([
          {
            type: "ModelPickerLooks",
            displayName: "Checkpoint",
            category: "test",
            source: "v3",
            isOutputNode: false,
            body: [
              {
                kind: "input",
                id: "model",
                type: { kind: "concrete", name: "ASSET" },
                optional: false,
                widget: {
                  widgetType: "ASSET",
                  kind: "model/checkpoint",
                  options: { accept: ["application/x-safetensors"] },
                },
              },
            ],
          },
        ]);
        await app.openDocument(
          {
            format: "dinkster-workflow",
            formatVersion: 1,
            lineage: "controlled-model-picker-looks",
            root: "g0",
            graphs: {
              g0: {
                id: "g0",
                name: "root",
                nodes: {
                  model: {
                    id: "model",
                    type: "ModelPickerLooks",
                    values: { model: null },
                  },
                },
                links: {},
                nets: {},
                reroutes: {},
                nextOrdinal: 2,
              },
            },
            view: {
              graphs: {
                g0: { nodes: { model: { position: { x: 100, y: 100 } } } },
              },
            },
          },
          "Controlled model choices",
        );
        app.dock.setOpen("right", false);
      }, viewport.width);
      const needs = page.getByRole("dialog", {
        name: "Project needs",
        exact: true,
      });
      if (await needs.isVisible())
        await needs.getByRole("button", { name: "Close", exact: true }).click();
      if (!runsOnly) {
        await page.evaluate(() =>
          Promise.all(
            document
              .getAnimations()
              .filter(
                (animation) =>
                  animation.effect?.getComputedTiming().iterations !== Infinity,
              )
              .map((animation) => animation.finished.catch(() => {})),
          ),
        );
        await page.waitForFunction(() => {
          const renderer = window.__dinksterTest.renderer;
          const node = renderer
            ?.getScene()
            .nodes.find((item) => item.id === "model");
          const row = node?.layout.rows.find(
            (item) => item.kind === "widget" && item.inputId === "model",
          );
          const bounds = document
            .querySelector('[data-testid="graph-canvas"]')
            ?.getBoundingClientRect();
          if (!row || !bounds?.width || !bounds.height) return undefined;
          renderer.setViewport({
            x: bounds.width / 2 - (node.x + node.layout.width / 2),
            y: bounds.height / 2 - (node.y + row.y + row.height / 2),
            scale: 1,
          });
          return {
            x: bounds.left + bounds.width / 2,
            y: bounds.top + bounds.height / 2,
          };
        });
        await page.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        );
        const { x, y } = await page.evaluate(() => {
          const renderer = window.__dinksterTest.renderer;
          const node = renderer
            .getScene()
            .nodes.find((item) => item.id === "model");
          const row = node.layout.rows.find(
            (item) => item.kind === "widget" && item.inputId === "model",
          );
          const viewport = renderer.getViewport();
          const bounds = document
            .querySelector('[data-testid="graph-canvas"]')
            .getBoundingClientRect();
          return {
            x:
              bounds.left +
              viewport.x +
              (node.x + node.layout.width / 2) * viewport.scale,
            y:
              bounds.top +
              viewport.y +
              (node.y + row.y + row.height / 2) * viewport.scale,
          };
        });
        const graphs = await page.evaluate(
          () => window.__dinksterTest.app.activeTab().store.doc.graphs,
        );
        await page.waitForFunction(
          ({ x, y }) =>
            document
              .elementFromPoint(x, y)
              ?.closest('[data-testid="graph-canvas"]'),
          { x, y },
        );
        await page.mouse.click(x, y);
        const editor = page.getByTestId("asset-editor");
        if (missingOnly) {
          await expect(editor.locator(".dinkster-models")).toContainText(
            "Checkpoint - 2 of 3 installed",
          );
          await capture("model-missing-version-closed");
          await editor
            .locator(".dinkster-models button[aria-expanded]")
            .click();
          const missing = editor
            .locator(".dinkster-models button[aria-pressed]")
            .filter({ hasText: "Q4" });
          await missing.click();
          await expect(editor.getByTestId("asset-apply")).toHaveCount(0);
          const details = editor.getByTestId("logical-model-variant-details");
          await expect(
            editor.getByRole("heading", {
              name: "shared.safetensors",
              exact: true,
            }),
          ).toBeVisible();
          await details.locator("summary").click();
          await expect(details).toContainText("Not downloaded");
          await expect(details).not.toContainText("Checksum");
          await expect(
            details.locator("dt").filter({ hasText: /^File$/ }),
          ).toHaveCount(0);
          await capture("model-missing-version-details");
          await editor
            .getByRole("button", { name: "Cancel", exact: true })
            .click();
          assert.deepEqual(
            await page.evaluate(
              () => window.__dinksterTest.app.activeTab().store.doc.graphs,
            ),
            graphs,
          );
          await page.getByTestId("library-toggle").click();
          const library = page.getByTestId("library-overlay");
          const sources = library.getByTestId("library-source-select");
          if (await sources.isVisible()) {
            await sources.click();
            await page.locator('[data-option-id="models"]').click();
          } else {
            await library
              .locator(".library-source-segmented label")
              .filter({ hasText: /^Models$/ })
              .click();
          }
          const list = library.locator(".library-models");
          await expect(list).toContainText("Checkpoint - 2 of 3 installed");
          await capture("library-missing-version-closed");
          await list.locator(".dinkster-models button[aria-expanded]").click();
          await list
            .locator(".dinkster-models .dinkster-row-main")
            .filter({ hasText: "Q4" })
            .click();
          await expect(list).toContainText("Not downloaded");
          await capture("library-missing-version-details");
          continue;
        }
        if (errorsOnly) {
          const error = editor.getByRole("alert");
          await expect(error).toBeVisible();
          await expect(error).toHaveAttribute("role", "alert");
          await expect(editor).not.toContainText("No models yet");
          await expect(editor).not.toContainText("No matching models");
          for (const control of [error, editor.getByTestId("asset-apply")]) {
            const box = await control.boundingBox();
            assert.ok(box);
            assert.ok(box.x >= 0 && box.y >= 0);
            assert.ok(box.x + box.width <= viewport.width);
            assert.ok(box.y + box.height <= viewport.height);
          }
          await capture("model-source-error");
          refuseEntries = false;
          await editor.getByTestId("logical-model-refresh").click();
          await expect(error).toHaveCount(0);
          await expect(
            editor.locator(".dinkster-models button[aria-expanded]"),
          ).toHaveCount(1);
          await editor
            .getByRole("button", { name: "Cancel", exact: true })
            .click();
          await expect(editor).toBeHidden();
          assert.deepEqual(
            await page.evaluate(
              () => window.__dinksterTest.app.activeTab().store.doc.graphs,
            ),
            graphs,
          );
          continue;
        }
        const folder = editor.getByTestId("asset-model-folder");
        const search = editor.getByRole("combobox", {
          name: "Search models",
          exact: true,
        });
        await expect(folder).toHaveText("All model folders");
        await expect(
          editor.locator(".dinkster-models button[aria-expanded]"),
        ).toHaveCount(1);
        await capture("model-all-folders");
        await editor.locator(".dinkster-models button[aria-expanded]").click();
        await expect(
          editor.locator(".dinkster-models button[aria-pressed]"),
        ).toHaveCount(2);
        await capture("model-expanded");
        await folder.click();
        await expect(page.getByRole("option")).toHaveCount(3);
        await capture("model-folder-menu");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("listbox")).toHaveCount(0);
        await folder.click();
        await search.click();
        await expect(page.getByRole("listbox")).toHaveCount(0);
        await search.fill("z-legacy-alias");
        await expect(
          editor.locator(".dinkster-models button[aria-pressed]"),
        ).toHaveCount(2);
        await capture("model-alias-search");
        await search.fill("no-such-model");
        await expect(editor.getByRole("status")).toBeVisible();
        await expect(editor.getByRole("status")).toHaveText(
          "No matching models",
        );
        await expect(
          editor.locator(".dinkster-models button[aria-pressed]"),
        ).toHaveCount(0);
        await capture("model-no-match");
        await search.fill("");
        await folder.click();
        await page.locator('[data-option-id="mount:right"]').click();
        const choices = editor.locator(".dinkster-models button[aria-pressed]");
        await expect(choices).toHaveCount(1);
        await choices.click();
        await expect(choices).toHaveAttribute("aria-pressed", "true");
        await expect(
          editor.getByTestId("logical-model-variant-details"),
        ).toContainText("z/shared.safetensors");
        await capture("model-right-selected");
        const details = editor.getByTestId("logical-model-variant-details");
        await expect(details.locator("details")).not.toHaveAttribute("open");
        assert.deepEqual(
          await details.locator("summary").evaluate((summary) => ({
            marker: getComputedStyle(summary).listStyleType,
            chevron: getComputedStyle(summary.querySelector(".dinkster-icon"))
              .display,
          })),
          { marker: "none", chevron: "block" },
        );
        await details.locator("summary").click();
        await expect(details.locator("details")).toHaveAttribute("open");
        await capture("model-details-open");
        await expect(details).not.toContainText("Checksum");
        await expect(details).not.toContainText("Availability");
        await expect(details).not.toContainText("mounts/");
        const menu = editor.getByRole("button", {
          name: "Item actions",
          exact: true,
        });
        await menu.click();
        await expect(
          page.getByRole("menuitem", { name: "Copy details", exact: true }),
        ).toBeVisible();
        await capture("model-copy-menu");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);
        await menu.click();
        await page
          .getByRole("menuitem", { name: "Copy details", exact: true })
          .click();
        await expect(page.getByRole("menu")).toHaveCount(0);
        const copied = await page.evaluate(() =>
          navigator.clipboard.readText(),
        );
        assert.equal(
          copied,
          `Name: shared.safetensors\nFile: z/shared.safetensors\nModel folder: right\nChecksum: ${first.digest}`,
        );
        result.clipboard.push({ width: viewport.width, text: copied });
        await details.locator("summary").click();
        await folder.click();
        await page.locator('[data-option-id="mount:left"]').click();
        await expect(
          editor.locator(".dinkster-models button[aria-expanded]"),
        ).toHaveCount(1);
        assert.deepEqual(
          await page.evaluate(
            () => window.__dinksterTest.app.activeTab().store.doc.graphs,
          ),
          graphs,
        );
        await capture("model-left-staged-right");
        await folder.click();
        await page.locator('[data-option-id=""]').click();
        refuseEntries = true;
        await editor.getByTestId("logical-model-refresh").click();
        await expect(editor.getByRole("alert")).toHaveText(
          "Could not load models Try again",
        );
        await expect(editor).not.toContainText("No models yet");
        await capture("model-all-failed");
        refuseEntries = "left";
        await editor
          .getByRole("button", { name: "Try again", exact: true })
          .click();
        await expect(editor.getByRole("alert")).toHaveText(
          "Could not load models from left Try again",
        );
        await expect(
          editor.locator(".dinkster-models button[aria-pressed]"),
        ).toHaveCount(1);
        await capture("model-partial-failed");
        refuseEntries = false;
        await editor
          .getByRole("button", { name: "Try again", exact: true })
          .click();
        await expect(editor.getByRole("alert")).toHaveCount(0);
        await search.fill("shared");
        await search.focus();
        assert.equal(
          await search.evaluate(
            (input) => getComputedStyle(input).outlineStyle,
          ),
          "none",
        );
        await capture("model-search-refresh");
        await search.fill("");
        singleVersion = true;
        await editor.getByTestId("logical-model-refresh").click();
        await expect(
          editor.locator(".dinkster-models button[aria-pressed]"),
        ).toHaveCount(1);
        await expect(editor.locator(".dinkster-models")).not.toContainText(
          "versions",
        );
        await capture("model-one-version");
        singleVersion = false;
        await editor
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(editor).toBeHidden();
        assert.deepEqual(
          await page.evaluate(
            () => window.__dinksterTest.app.activeTab().store.doc.graphs,
          ),
          graphs,
        );
        await page.getByTestId("library-toggle").click();
        const library = page.getByTestId("library-overlay");
        const sources = library.getByTestId("library-source-select");
        if (await sources.isVisible()) {
          await sources.click();
          await page.locator('[data-option-id="models"]').click();
        } else {
          await library
            .locator(".library-source-segmented label")
            .filter({ hasText: /^Models$/ })
            .click();
        }
        const list = library.locator(".library-models");
        const librarySearch = list.getByRole("combobox", {
          name: "Search models",
          exact: true,
        });
        await expect(
          list.locator(".dinkster-models button[aria-expanded]"),
        ).toHaveCount(1);
        await librarySearch.blur();
        const emptyRest = await librarySearch.locator("..").boundingBox();
        await librarySearch.focus();
        const emptyFocus = await librarySearch.locator("..").boundingBox();
        result.searchBounds.push({
          width: viewport.width,
          emptyRest,
          emptyFocus,
        });
        assert.deepEqual(emptyFocus, emptyRest);
        await librarySearch.fill("shared");
        await librarySearch.blur();
        const atRest = await librarySearch.locator("..").boundingBox();
        assert.deepEqual(atRest, emptyRest);
        await capture("library-search-rest");
        await librarySearch.focus();
        const focused = await librarySearch.locator("..").boundingBox();
        result.searchBounds.push({ width: viewport.width, atRest, focused });
        assert.deepEqual(focused, atRest);
        await capture("library-search-refresh");
        result.libraryBounds.push(
          await list.evaluate((root) =>
            [
              root,
              root.parentElement,
              root.querySelector(".library-model-filters"),
              root.querySelector(".model-search-row"),
              root.querySelector(".library-model-items"),
            ].map((element) => ({
              className: element.className,
              box: element.getBoundingClientRect().toJSON(),
              scrollWidth: element.scrollWidth,
              clientWidth: element.clientWidth,
            })),
          ),
        );
        await librarySearch.fill("no-such-model");
        await expect(list.getByRole("status")).toHaveText("No matching models");
        await expect(list.locator(".library-model-footer")).toHaveCount(0);
        await capture("library-no-match");
        await librarySearch.fill("");
        await list.locator(".dinkster-models button[aria-expanded]").click();
        await expect(
          list.locator(".dinkster-models .dinkster-row-main[aria-expanded]"),
        ).toHaveCount(3);
        await capture("library-details-closed");
        await list
          .locator(".dinkster-models .dinkster-row-main[aria-expanded]")
          .nth(1)
          .click();
        await capture("library-details-open");
        refuseEntries = true;
        await list
          .getByRole("button", { name: "Refresh", exact: true })
          .click();
        await expect(list.getByRole("alert")).toHaveText(
          "Could not load models Try again",
        );
        await capture("library-all-failed");
        refuseEntries = "left";
        await list
          .getByRole("button", { name: "Try again", exact: true })
          .click();
        await expect(list.getByRole("alert")).toHaveText(
          "Could not load models from left Try again",
        );
        await expect(
          list.locator(".dinkster-models .dinkster-row-main"),
        ).toHaveCount(1);
        await capture("library-partial-failed");
        refuseEntries = false;
        await list
          .getByRole("button", { name: "Try again", exact: true })
          .click();
        await expect(list.getByRole("alert")).toHaveCount(0);
        singleVersion = true;
        await list
          .getByRole("button", { name: "Refresh", exact: true })
          .click();
        await expect(
          list.locator(".dinkster-models .dinkster-row-main"),
        ).toHaveCount(1);
        await expect(list.locator(".dinkster-models")).not.toContainText(
          "versions",
        );
        await capture("library-one-version");
      }
      await page.evaluate(() => {
        const app = window.__dinksterTest.app;
        app.dock.setOpen("left", false);
        app.dock.activate("right", "runs");
        app.dock.setOpen("right", true);
      });
      const runs = page.getByTestId("runs-panel");
      await runs
        .getByTestId("runs-scope")
        .locator("label")
        .filter({ hasText: /^All workflows$/ })
        .click();
      const runsSearch = runs.getByRole("combobox", {
        name: "Search runs",
        exact: true,
      });
      await expect(runsSearch).toBeVisible();
      await expect(runs.getByTestId("collection-entry")).toHaveCount(1);
      await runsSearch.blur();
      await capture("runs-search-rest");
      const runsRest = await runsSearch.locator("..").boundingBox();
      await runsSearch.focus();
      await capture("runs-search-focus");
      const runsFocus = await runsSearch.locator("..").boundingBox();
      await runsSearch.fill("no-such-run");
      await expect(runs.getByTestId("collection-empty")).toHaveText(
        "No matches",
      );
      await capture("runs-no-match");
      const runsFilled = await runsSearch.locator("..").boundingBox();
      assert.deepEqual(runsFocus, runsRest);
      assert.deepEqual(runsFilled, runsRest);
      result.runsSearchBounds.push({
        width: viewport.width,
        runsRest,
        runsFocus,
        runsFilled,
      });
    } catch (error) {
      await capture("model-failure").catch(() => {});
      throw error;
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(result.pageErrors, []);
  assert.deepEqual(result.assetPosts, []);
  result.completed = true;
} catch (error) {
  result.failure = String(error);
  throw error;
} finally {
  await browser.close();
  await writeFile(
    join(artifacts, "model-picker-looks.json"),
    JSON.stringify(result, null, 2),
  );
}
