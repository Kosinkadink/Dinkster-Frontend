import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";

const frontend = process.env.DINKSTER_MODEL_LOOKS_FRONTEND;
const artifacts = process.env.DINKSTER_MODEL_LOOKS_ARTIFACTS;
const errorsOnly = process.env.DINKSTER_MODEL_LOOKS_ERRORS_ONLY === "1";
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
  completed: false,
  captures: [],
  requests: [],
  pageErrors: [],
  assetPosts: [],
};
const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of [
    { width: 1440, height: 950 },
    { width: 390, height: 844 },
  ]) {
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(30_000);
    let refuseEntries = errorsOnly;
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
    await page.route("**/api/mounts**", (route) => {
      const url = new URL(route.request().url());
      result.requests.push({
        width: viewport.width,
        url: route.request().url(),
      });
      const match = url.pathname.match(
        /^\/api\/mounts\/(left|right)\/entries$/,
      );
      if (match && refuseEntries)
        return route.fulfill({
          status: 503,
          json: { error: "Model folder unavailable" },
        });
      if (match)
        return route.fulfill({
          json: {
            entries: match[1] === "left" ? [first, second, alias] : [right],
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
      await page.evaluate(async () => {
        const app = window.__dinksterTest.app;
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
      });
      const needs = page.getByRole("dialog", {
        name: "Project needs",
        exact: true,
      });
      if (await needs.isVisible())
        await needs.getByRole("button", { name: "Close", exact: true }).click();
      const point = await page.waitForFunction(() => {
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
      const { x, y } = await point.jsonValue();
      const graphs = await page.evaluate(
        () => window.__dinksterTest.app.activeTab().store.doc.graphs,
      );
      await page.mouse.click(x, y);
      const editor = page.getByTestId("asset-editor");
      if (errorsOnly) {
        const error = editor.getByTestId("asset-error");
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
      const search = editor.getByRole("searchbox", {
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
        "No matching models Try another search.",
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
      ).toContainText(right.virtualPath);
      await capture("model-right-selected");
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
      await editor.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(editor).toBeHidden();
      assert.deepEqual(
        await page.evaluate(
          () => window.__dinksterTest.app.activeTab().store.doc.graphs,
        ),
        graphs,
      );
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
