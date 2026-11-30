import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";

const frontend = process.env.DINKSTER_MODEL3D_POLICY_FRONTEND;
const artifacts = process.env.DINKSTER_MODEL3D_POLICY_ARTIFACTS;
const expectedLabel = process.env.DINKSTER_MODEL3D_POLICY_LABEL ?? "1 GB";
assert.ok(frontend && artifacts);
assert.equal(new URL(frontend).hostname, "127.0.0.1");
assert.ok(!["3639", "5199", "8765"].includes(new URL(frontend).port));
await mkdir(artifacts, { recursive: true });
const result = {
  controlledCatalog: true,
  completed: false,
  captures: [],
  pageErrors: [],
};
const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of [
    { width: 1440, height: 950 },
    { width: 390, height: 844 },
  ]) {
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(30_000);
    page.on("pageerror", (error) => result.pageErrors.push(error.message));
    await page.routeWebSocket("**/api/events*", () => {});
    await page.route("**/api/nodes*", (route) =>
      route.fulfill({
        json: {
          schemaVersion: 1,
          epoch: 1,
          dinkster: {
            version: "controlled-3d-policy",
            schemaWire: 2,
            uploadLimits: {
              generic: 16 * 1024 * 1024,
              "media/image": 256 * 1024 * 1024,
              "media/audio": 1024 * 1024 * 1024,
              "media/video": 1024 * 1024 * 1024,
              "media/model3d": 1024 * 1024 * 1024,
              "data/latent": 1024 * 1024 * 1024,
            },
          },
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
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({
        json: path.endsWith("/entries")
          ? { entries: [] }
          : path.endsWith("/locations")
            ? { locations: [], mounts: [], activeMounts: [], importMount: null }
            : {
                mounts: [
                  {
                    id: "imports",
                    mode: "readwrite",
                    state: "ready",
                    kind: "media/model3d",
                  },
                ],
                importMount: "imports",
                mountChangesAllowed: false,
              },
      });
    });
    try {
      await page.goto(new URL("/?dinksterTheme=dark", frontend).href);
      await page.waitForFunction(
        () => window.__dinksterTest?.app.registry.get() !== undefined,
      );
      await page.evaluate(async () => {
        const app = window.__dinksterTest.app;
        app.registerSchemas([
          {
            type: "Model3dUploadPolicy",
            displayName: "3D model",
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
                  kind: "media/model3d",
                  allowUpload: true,
                  options: { accept: ["model/gltf-binary", "model/ply"] },
                },
              },
            ],
          },
        ]);
        await app.openDocument(
          {
            format: "dinkster-workflow",
            formatVersion: 1,
            lineage: "controlled-3d-upload-policy",
            root: "g0",
            graphs: {
              g0: {
                id: "g0",
                name: "root",
                nodes: {
                  model: {
                    id: "model",
                    type: "Model3dUploadPolicy",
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
          "3D upload policy",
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
      await page.mouse.click(x, y);
      const quick = page.locator(
        '[data-editor-surface="asset-quick-list"] .asset-quick-list',
      );
      await expect(quick).toBeVisible();
      const editor = page.getByTestId("asset-editor");
      for (const surface of ["quick-list", "folders"]) {
        if (surface === "folders") {
          await quick
            .getByRole("button", { name: "Browse folders", exact: true })
            .click();
          await expect(editor).toBeVisible();
          await expect(
            editor.getByTestId("asset-upload-trigger"),
          ).toBeVisible();
        }
        const label = (surface === "quick-list" ? quick : editor).getByText(
          surface === "quick-list"
            ? `Up to ${expectedLabel}`
            : `Uploads up to ${expectedLabel} per file`,
          { exact: true },
        );
        await expect(label).toBeVisible();
        const box = await label.boundingBox();
        assert.ok(
          box &&
            box.x >= 0 &&
            box.y >= 0 &&
            box.x + box.width <= viewport.width &&
            box.y + box.height <= viewport.height,
        );
        await page.evaluate(() => document.fonts.ready);
        const name = `model3d-upload-policy-${surface}-${viewport.width}.png`;
        await page.screenshot({
          path: join(artifacts, name),
          animations: "disabled",
        });
        result.captures.push({
          name,
          viewport,
          label: await label.innerText(),
          bounds: box,
        });
      }
      await editor.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(editor).toBeHidden();
    } catch (error) {
      await page.screenshot({
        path: join(artifacts, `failure-${viewport.width}.png`),
      });
      throw error;
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(result.pageErrors, []);
  result.completed = true;
} catch (error) {
  result.failure = String(error);
  throw error;
} finally {
  await browser.close();
  await writeFile(
    join(artifacts, "model3d-upload-policy.json"),
    JSON.stringify(result, null, 2),
  );
}
