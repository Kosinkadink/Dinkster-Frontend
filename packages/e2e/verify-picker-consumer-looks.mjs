import assert from "node:assert/strict";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { deflateSync } from "node:zlib";
import { chromium, expect } from "@playwright/test";

const frontend = process.env.DINKSTER_LOOKS_FRONTEND;
const backend = process.env.DINKSTER_LOOKS_BACKEND;
const root = process.env.DINKSTER_LOOKS_ROOT;
const artifacts = process.env.DINKSTER_LOOKS_ARTIFACTS;
const stage = process.env.DINKSTER_LOOKS_STAGE;
const captureNames = process.env.DINKSTER_LOOKS_CAPTURE_NAMES?.split(",");
assert.ok(frontend && backend && root && artifacts);
assert.ok(stage === "seed" || stage === "capture");
assert.equal(await realpath(root), root);
assert.ok(root.includes("/lanes/work-1394-"));
assert.ok(
  relative(root, artifacts) && !relative(root, artifacts).startsWith(".."),
);
for (const url of [frontend, backend]) {
  assert.equal(new URL(url).hostname, "127.0.0.1");
  assert.ok(!["3639", "5199", "8765"].includes(new URL(url).port));
}
await mkdir(artifacts, { recursive: true });
const seed = join(root, "consumer-look-files");
const result = {
  completed: false,
  captures: [],
  pageErrors: [],
  uploads: [],
  requests: [],
};
const request = async (path, body, method = "GET") => {
  const response = await fetch(new URL(path, backend), {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  assert.ok(response.ok, `${method} ${path}: ${response.status} ${text}`);
  return JSON.parse(text);
};

// Small, valid generated pictures exercise real indexing and decoding, not upload size controls.
const pngChunk = (kind, data) => {
  const payload = Buffer.concat([Buffer.from(kind), data]);
  let crc = 0xffffffff;
  for (const byte of payload) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const size = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([size, payload, checksum]);
};
const image = (index) => {
  const width = 320,
    height = 180;
  const pixels = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const offset = y * (1 + width * 3) + 1 + x * 3;
      const circle = (x - 160) ** 2 + (y - 90) ** 2 < 55 ** 2;
      pixels[offset] = circle ? 190 : 30 + ((index * 7) % 90);
      pixels[offset + 1] = circle ? 150 : 70 + ((index * 3) % 80);
      pixels[offset + 2] = circle ? 90 : 100 + ((index * 5) % 90);
    }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
};
if (stage === "seed") {
  await mkdir(seed);
  for (const [mount, count] of [
    ["looks-input", 9],
    ["looks-renders", 75],
  ]) {
    const path = join(seed, mount);
    await mkdir(path);
    for (let i = 0; i < count; i++) {
      const folder = join(
        path,
        i % 3 === 0 ? "portraits/studies" : i % 3 === 1 ? "portraits" : "",
      );
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, `${mount}-study-${String(i + 1).padStart(3, "0")}.png`),
        image(i),
      );
    }
    await request(
      "/api/mounts",
      { id: mount, path, mode: "readwrite", kind: "media/image" },
      "POST",
    );
  }
}
const settings = (mounts) =>
  request(
    "/api/mounts/projects/default",
    {
      mounts,
      outputMount: "looks-renders",
      inputMount: mounts[0],
    },
    "PUT",
  );
if (stage === "seed") {
  const settingsResult = await settings(["looks-input", "looks-renders"]);
  await writeFile(
    join(artifacts, "picker-consumer-seed.json"),
    JSON.stringify(settingsResult, null, 2),
  );
  process.exit(0);
}
const browser = await chromium.launch({ headless: true });
const capture = async (page, name) => {
  if (captureNames !== undefined && !captureNames.includes(name)) return;
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect
    .poll(() =>
      page.locator(".collection-entry").evaluateAll((entries) =>
        entries.every((entry) => {
          if (!entry.textContent.includes(".png")) return true;
          const bounds = entry.getBoundingClientRect();
          const list = entry
            .closest(".collection-items")
            .getBoundingClientRect();
          if (
            bounds.bottom <= Math.max(0, list.top) ||
            bounds.top >= Math.min(innerHeight, list.bottom)
          )
            return true;
          const image = entry.querySelector("img.collection-thumb");
          return image !== null && image.complete && image.naturalWidth > 0;
        }),
      ),
    )
    .toBe(true);
  await page.mouse.move(0, 0);
  await page.screenshot({
    path: join(artifacts, `${name}.png`),
    animations: "disabled",
  });
  result.captures.push({
    name,
    geometry: await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '[data-editor-surface="asset-quick-list"], .dinkster-canvas-row-popup, [data-testid="asset-editor"], .asset-editor-scroll, .asset-selection-summary, .product-action-footer, .collection-items',
        ),
      ].map((element) => ({
        className: element.className,
        testId: element.getAttribute("data-testid"),
        rect: element.getBoundingClientRect().toJSON(),
        scrollTop: element.scrollTop,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
      })),
    ),
  });
};
const menu = async (page, control, option, outside) => {
  await control.click();
  await expect(page.locator(`[data-option-id="${option}"]`)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-option-id]")).toHaveCount(0);
  await control.click();
  await control.click();
  await expect(page.locator("[data-option-id]")).toHaveCount(0);
  await control.click();
  await outside.click();
  await expect(page.locator("[data-option-id]")).toHaveCount(0);
  await expect(control).toBeVisible();
  await control.click();
  await page.locator(`[data-option-id="${option}"]`).click();
  await expect(control).toHaveAttribute("data-selected-id", option);
  await expect(page.locator("[data-option-id]")).toHaveCount(0);
};
const openRow = async (page) => {
  const point = await page.waitForFunction(() => {
    const renderer = window.__dinksterTest?.renderer;
    const node = renderer
      ?.getScene()
      .nodes.find((entry) => entry.id === "gallery");
    const row = node?.layout.rows.find(
      (entry) => entry.kind === "widget" && entry.inputId === "picture",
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
  const quick = page.locator('[data-editor-surface="asset-quick-list"]');
  await expect(
    quick.getByRole("combobox", { name: "picture", exact: true }),
  ).toBeVisible();
  await expect(quick.locator(".dinkster-canvas-row-popup")).toBeVisible();
  await expect(quick.getByTestId("collection-entry").first()).toBeVisible();
  return quick;
};
try {
  for (const mounts of [["looks-input", "looks-renders"], ["looks-renders"]]) {
    await settings(mounts);
    for (const viewport of [
      { width: 1440, height: 950 },
      { width: 390, height: 844 },
    ]) {
      const page = await browser.newPage({ viewport });
      page.setDefaultTimeout(30_000);
      const suffix = `${mounts.length}-mount-${viewport.width}`;
      page.on("pageerror", (error) =>
        result.pageErrors.push({ suffix, error: error.message }),
      );
      page.on("request", (req) => {
        const url = new URL(req.url());
        if (url.pathname.endsWith("/entries"))
          result.requests.push({ suffix, url: req.url() });
        if (req.method() === "POST" && url.pathname.startsWith("/api/assets/"))
          result.uploads.push(req.url());
      });
      try {
        await page.goto(new URL("/?dinksterTheme=dark", frontend).href);
        await page.waitForFunction(() =>
          window.__dinksterTest?.app.backends
            .get()[0]
            ?.registry.get()
            ?.schemas.has("dev.gallery.assets"),
        );
        await page.evaluate(async () => {
          const app = window.__dinksterTest.app;
          await app.openDocument(
            {
              format: "dinkster-workflow",
              formatVersion: 1,
              lineage: "picker-consumer-looks",
              root: "g0",
              graphs: {
                g0: {
                  id: "g0",
                  name: "root",
                  nodes: {
                    gallery: {
                      id: "gallery",
                      type: "dev.gallery.assets",
                      values: { picture: null },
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
                  g0: { nodes: { gallery: { position: { x: 100, y: 100 } } } },
                },
              },
            },
            "Mounted picture choices",
          );
          app.dock.setOpen("right", false);
        });
        const needs = page.getByRole("dialog", {
          name: "Project needs",
          exact: true,
        });
        if (await needs.isVisible())
          await needs
            .getByRole("button", { name: "Close", exact: true })
            .click();
        const graphs = await page.evaluate(
          () => window.__dinksterTest.app.activeTab().store.doc.graphs,
        );
        const quick = await openRow(page);
        await expect(quick.getByTestId("asset-quick-mount")).toHaveCount(
          mounts.length > 1 ? 1 : 0,
        );
        await capture(page, `quick-pictures-${suffix}`);
        if (mounts.length > 1) {
          await quick.getByTestId("asset-quick-mount").click();
          await capture(page, `quick-mount-menu-${suffix}`);
          await page.keyboard.press("Escape");
          await menu(
            page,
            quick.getByTestId("asset-quick-mount"),
            "mount:looks-renders",
            quick.getByRole("combobox", { name: "picture", exact: true }),
          );
        }
        await quick
          .getByRole("radiogroup", { name: "File view", exact: true })
          .locator("label")
          .filter({ hasText: "Names" })
          .click();
        await capture(page, `quick-names-${suffix}`);
        await quick
          .getByRole("button", { name: "Browse folders", exact: true })
          .click();
        const editor = page.getByTestId("asset-editor");
        await expect(
          editor.getByTestId("collection-entry").first(),
        ).toBeVisible();
        await capture(page, `picker-files-${suffix}`);
        await expect(editor.getByTestId("collection-entry")).toHaveCount(60);
        await editor.getByTestId("collection-items").hover();
        await page.mouse.wheel(0, 8000);
        await expect
          .poll(() => editor.getByTestId("collection-entry").count())
          .toBe(mounts.length > 1 ? 84 : 75);
        const lastEntry = editor.getByTestId("collection-entry").last();
        await lastEntry.scrollIntoViewIfNeeded();
        await expect(lastEntry).toBeInViewport();
        await expect
          .poll(() =>
            lastEntry
              .locator("img.collection-thumb")
              .evaluateAll(
                (images) =>
                  images.length === 1 &&
                  images[0].complete &&
                  images[0].naturalWidth === 320 &&
                  images[0].naturalHeight === 180,
              ),
          )
          .toBe(true);
        await capture(page, `picker-scrolled-${suffix}`);
        await editor
          .getByRole("radiogroup", { name: "File view", exact: true })
          .locator("label")
          .filter({ hasText: "Names" })
          .click();
        await capture(page, `picker-names-${suffix}`);
        await menu(
          page,
          editor.getByTestId("asset-source-select"),
          "mount:looks-renders",
          editor.getByTestId("collection-search"),
        );
        await editor
          .getByRole("radiogroup", { name: "Folder depth", exact: true })
          .locator("label")
          .filter({ hasText: "This folder" })
          .click();
        await editor
          .getByTestId("collection-entry")
          .filter({ hasText: "portraits" })
          .first()
          .click();
        await expect(editor.getByTestId("asset-scope")).toHaveText(
          "looks-renders/portraits, this folder only",
        );
        await capture(page, `picker-folder-${suffix}`);
        await editor
          .getByRole("radiogroup", { name: "Folder depth", exact: true })
          .locator("label")
          .filter({ hasText: "With subfolders" })
          .click();
        await editor.getByTestId("collection-search").fill("study-");
        await expect(
          editor.getByTestId("collection-entry").first(),
        ).toBeVisible();
        await capture(page, `picker-subfolders-search-${suffix}`);
        await editor
          .getByTestId("collection-entry")
          .filter({ hasText: ".png" })
          .first()
          .click();
        await expect(
          editor.getByAltText("Asset preview", { exact: true }),
        ).toBeVisible();
        await expect(editor.getByTestId("asset-preview-caption")).toHaveText(
          "320 x 180",
        );
        await capture(page, `picker-selected-${suffix}`);
        await editor
          .getByRole("button", { name: "Change", exact: true })
          .click();
        await expect(editor.getByTestId("upload-destination")).toBeVisible();
        await capture(page, `picker-destination-${suffix}`);
        await editor
          .getByTestId("upload-destination-folder")
          .fill("../outside");
        await expect(editor.getByTestId("asset-upload-trigger")).toBeDisabled();
        await capture(page, `picker-destination-error-${suffix}`);
        await editor.getByTestId("upload-destination-folder").fill("portraits");
        await editor
          .getByRole("button", { name: "Change", exact: true })
          .click();
        await editor
          .getByTestId("collection-search")
          .fill("no-such-file-in-looks");
        await expect(editor.getByTestId("collection-entry")).toHaveCount(0);
        await capture(page, `picker-no-match-${suffix}`);
        assert.deepEqual(
          await page.evaluate(
            () => window.__dinksterTest.app.activeTab().store.doc.graphs,
          ),
          graphs,
        );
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
      } finally {
        if (!result.completed) {
          await capture(page, `last-state-${suffix}`).catch(() => {});
        }
        await page.close();
      }
    }
  }
  assert.deepEqual(result.uploads, []);
  assert.deepEqual(result.pageErrors, []);
  result.completed = true;
} catch (error) {
  result.failure = String(error);
  throw error;
} finally {
  await browser.close();
  await writeFile(
    join(artifacts, "picker-consumer-looks.json"),
    JSON.stringify(result, null, 2),
  );
}
