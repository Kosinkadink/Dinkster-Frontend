import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";

const frontend = process.env.DINKSTER_PREVIEW_FRONTEND;
const retained = process.env.DINKSTER_PREVIEW_RESULT;
const artifacts = process.env.DINKSTER_PREVIEW_ARTIFACTS;
const width = Number(process.env.DINKSTER_PREVIEW_IMAGE_WIDTH);
const height = Number(process.env.DINKSTER_PREVIEW_IMAGE_HEIGHT);
assert.ok(frontend && retained && artifacts);
assert.ok(Number.isSafeInteger(width) && width > 0);
assert.ok(Number.isSafeInteger(height) && height > 0);
const transfer = JSON.parse(await readFile(retained, "utf8"));
assert.equal(transfer.completed, true);
assert.equal(transfer.mode, "uncapped");
assert.equal(transfer.uploads.length, 1);
assert.equal(transfer.responses[0].status, 201);
assert.equal(transfer.readback.bytes, transfer.size);
assert.equal(transfer.readback.sha256, transfer.sha256);
const document = transfer.after;
const node = document.graphs[document.root].nodes.gallery;
assert.equal(node.type, "dev.gallery.assets");
const asset = node.values.picture;
assert.deepEqual(asset, transfer.responses[0].payload.asset);
assert.equal(asset.mediaType, "image/png");
await mkdir(artifacts, { recursive: true });
const result = {
  descriptor: asset,
  sourceSha256: transfer.sha256,
  expectedDimensions: { width, height },
  cacheControl: "Asset fetches use no-store for diagnosis only",
  uploads: [],
  assetReads: [],
  failedRequests: [],
  pageErrors: [],
  states: [],
};
const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of [{ width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(30_000);
    await page.addInitScript((digest) => {
      const fetchAsset = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = new URL(
          input instanceof Request ? input.url : input,
          location.href,
        );
        return fetchAsset(
          input,
          url.pathname === `/api/assets/${encodeURIComponent(digest)}`
            ? { ...init, cache: "no-store" }
            : init,
        );
      };
    }, asset.digest);
    page.on("requestfailed", (request) => {
      result.failedRequests.push({
        viewport,
        url: request.url(),
        method: request.method(),
        failure: request.failure(),
      });
    });
    page.on("pageerror", (error) => result.pageErrors.push(error.message));
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        request.method() === "POST" &&
        url.pathname.startsWith("/api/assets/")
      )
        result.uploads.push({ origin: url.origin, path: url.pathname });
    });
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (url.pathname === `/api/assets/${encodeURIComponent(asset.digest)}`)
        result.assetReads.push({
          viewport,
          origin: url.origin,
          status: response.status(),
          headers: response.headers(),
          path: url.pathname,
        });
    });
    const state = { viewport, completed: false };
    result.states.push(state);
    try {
      await page.goto(new URL("/?dinksterTheme=dark", frontend).href);
      await page.waitForFunction(() =>
        window.__dinksterTest?.app?.backends
          .get()[0]
          ?.registry.get()
          ?.schemas.has("dev.gallery.assets"),
      );
      assert.equal(
        await page.evaluate(() => window.dinksterDesktop !== undefined),
        false,
      );
      await page.evaluate(async (doc) => {
        await window.__dinksterTest.app.openDocument(
          doc,
          "Imported image preview",
        );
        window.__dinksterTest.app.dock.setOpen("right", false);
        window.__dinksterTest.renderer.fitToScene();
      }, document);
      const needs = page.getByRole("dialog", {
        name: "Project needs",
        exact: true,
      });
      await expect(needs).toBeVisible();
      state.projectNeeds = await needs.innerText();
      await needs.getByRole("button", { name: "Close", exact: true }).click();
      await expect(needs).toBeHidden();
      await expect(page.getByTestId("graph-canvas")).toBeVisible();
      const point = await page.waitForFunction(() => {
        const renderer = window.__dinksterTest.renderer;
        const node = renderer
          .getScene()
          .nodes.find((entry) => entry.id === "gallery");
        const row = node?.layout.rows.find(
          (entry) => entry.kind === "widget" && entry.inputId === "picture",
        );
        if (!row) return undefined;
        const bounds = document
          .querySelector("[data-testid=graph-canvas]")
          .getBoundingClientRect();
        if (bounds.width <= 0 || bounds.height <= 0) return undefined;
        renderer.setViewport({
          x: bounds.width / 2 - (node.x + node.layout.width / 2),
          y: bounds.height / 2 - (node.y + row.y + row.height / 2),
          scale: 1,
        });
        const view = renderer.getViewport();
        return {
          canvas: bounds.toJSON(),
          viewport: view,
          x:
            bounds.left +
            (node.x + node.layout.width / 2) * view.scale +
            view.x,
          y:
            bounds.top +
            (node.y + row.y + row.height / 2) * view.scale +
            view.y,
        };
      });
      const position = await point.jsonValue();
      state.navigation = position;
      assert.ok(
        position.x > position.canvas.left && position.x < position.canvas.right,
      );
      assert.ok(
        position.y > position.canvas.top && position.y < position.canvas.bottom,
      );
      state.clickTarget = await page.evaluate(({ x, y }) => {
        const target = document.elementFromPoint(x, y);
        return {
          tag: target?.tagName,
          testId: target?.getAttribute("data-testid"),
        };
      }, position);
      assert.equal(state.clickTarget.testId, "graph-canvas");
      await page.mouse.click(position.x, position.y);
      await page
        .locator('[data-editor-surface="asset-quick-list"]')
        .getByRole("button", { name: "Browse folders", exact: true })
        .click();
      const editor = page.getByTestId("asset-editor");
      const image = editor.getByAltText("Asset preview", { exact: true });
      const caption = editor.getByTestId("asset-preview-caption");
      await expect(image).toBeVisible();
      await expect
        .poll(
          () =>
            image.evaluate(
              (element) => element.complete && element.naturalWidth > 0,
            ),
          { timeout: 30_000 },
        )
        .toBe(true);
      state.decoded = await image.evaluate(async (element) => {
        await element.decode();
        return { width: element.naturalWidth, height: element.naturalHeight };
      });
      assert.deepEqual(state.decoded, { width, height });
      await expect(caption).toHaveText(`${width} x ${height}`);
      state.geometry = await editor.evaluate((element) => {
        const rect = (selector) =>
          element.querySelector(selector).getBoundingClientRect().toJSON();
        return {
          image: rect('img[alt="Asset preview"]'),
          caption: rect('[data-testid="asset-preview-caption"]'),
          footer: rect(".product-action-footer"),
          dialog: element.closest("dialog").getBoundingClientRect().toJSON(),
        };
      });
      const { image: picture, caption: label, footer, dialog } = state.geometry;
      assert.ok(
        picture.bottom <= label.top,
        "Resolution belongs below the image",
      );
      for (const box of [picture, label, footer]) {
        assert.ok(box.width > 0 && box.height > 0);
        assert.ok(box.left >= dialog.left && box.right <= dialog.right);
        assert.ok(box.top >= dialog.top && box.bottom <= dialog.bottom);
        assert.ok(box.left >= 0 && box.right <= viewport.width);
        assert.ok(box.top >= 0 && box.bottom <= viewport.height);
      }
      assert.ok(
        label.bottom <= footer.top,
        "Preview caption must not overlap the footer",
      );
      state.graphs = await page.evaluate(
        () => window.__dinksterTest.app.activeTab().store.doc.graphs,
      );
      assert.deepEqual(state.graphs, document.graphs);
      assert.deepEqual(result.uploads, []);
      await page.screenshot({
        path: join(artifacts, `image-preview-${viewport.width}.png`),
      });
      state.completed = true;
    } finally {
      if (!state.completed)
        await page
          .screenshot({
            path: join(
              artifacts,
              `image-preview-failure-${viewport.width}.png`,
            ),
          })
          .catch(() => {});
      await page.close();
    }
  }
  assert.ok(result.assetReads.length >= result.states.length);
  for (const read of result.assetReads) {
    assert.equal(read.origin, new URL(frontend).origin);
    assert.equal(read.status, 200);
  }
  assert.deepEqual(result.pageErrors, []);
  result.completed = true;
} catch (error) {
  result.failure = String(error);
  throw error;
} finally {
  await writeFile(
    join(artifacts, "image-preview-result.json"),
    JSON.stringify(result, null, 2),
  );
  await browser.close();
}
