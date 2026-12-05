import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { chromium, expect } from "@playwright/test";

const frontend = process.env.DINKSTER_TRANSFER_FRONTEND;
const source = process.env.DINKSTER_TRANSFER_SOURCE;
const artifacts = process.env.DINKSTER_TRANSFER_ARTIFACTS;
const mount = process.env.DINKSTER_TRANSFER_MOUNT;
const mode = process.env.DINKSTER_TRANSFER_POLICY;
assert.ok(frontend && source && artifacts && mount);
assert.ok(["uncapped", "limited"].includes(mode));
const file = resolve(source);
const size = (await stat(file)).size;
assert.ok(size > 64 * 1024);
const sourceHash = createHash("sha256");
for await (const chunk of createReadStream(file)) sourceHash.update(chunk);
await mkdir(artifacts, { recursive: true });
const result = {
  source: basename(file),
  size,
  sha256: sourceHash.digest("hex"),
  mode,
  uploads: [],
  pageErrors: [],
};
const policyResponse = await fetch(
  new URL("/api/assets/upload-limits", frontend),
  { signal: AbortSignal.timeout(30_000) },
);
assert.equal(policyResponse.status, 200);
const policy = await policyResponse.json();
result.policy = policy;
if (mode === "uncapped") assert.equal(policy, null);
else
  assert.ok(
    Number.isSafeInteger(policy?.["media/video"]) &&
      policy["media/video"] > 0 &&
      size > policy["media/video"],
  );

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
page.on("pageerror", (error) => result.pageErrors.push(error.message));
page.on("request", (request) => {
  const url = new URL(request.url());
  if (request.method() === "POST" && url.pathname === "/api/assets/media") {
    result.uploads.push({
      origin: url.origin,
      query: Object.fromEntries(url.searchParams),
    });
  }
});
await page.addInitScript(() => {
  window.__boardTransferReads = { arrayBuffer: 0, text: 0, fileReader: 0 };
  window.__boardTransferResponses = [];
  for (const method of ["arrayBuffer", "text"]) {
    const original = Blob.prototype[method];
    Blob.prototype[method] = function (...args) {
      if (this.size > 64 * 1024) {
        window.__boardTransferReads[method]++;
        throw new Error("Whole-file page read during Board import");
      }
      return original.apply(this, args);
    };
  }
  for (const method of [
    "readAsArrayBuffer",
    "readAsText",
    "readAsDataURL",
    "readAsBinaryString",
  ]) {
    const original = FileReader.prototype[method];
    FileReader.prototype[method] = function (blob, ...args) {
      if (blob.size > 64 * 1024) {
        window.__boardTransferReads.fileReader++;
        throw new Error("Whole-file FileReader during Board import");
      }
      return original.call(this, blob, ...args);
    };
  }
  const fetchResponse = window.fetch;
  window.fetch = async function (input, init) {
    const response = await fetchResponse.call(this, input, init);
    const request = input instanceof Request ? input : undefined;
    if (
      (init?.method ?? request?.method ?? "GET").toUpperCase() === "POST" &&
      new URL(request?.url ?? String(input), location.href).pathname ===
        "/api/assets/media"
    ) {
      try {
        window.__boardTransferResponses.push({
          status: response.status,
          payload: await response.clone().json(),
        });
      } catch (error) {
        window.__boardTransferResponses.push({
          status: response.status,
          error: String(error),
        });
      }
    }
    return response;
  };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...args) {
    if (
      method.toUpperCase() === "POST" &&
      new URL(String(url), location.href).pathname === "/api/assets/media"
    ) {
      this.addEventListener(
        "load",
        () => {
          try {
            window.__boardTransferResponses.push({
              status: this.status,
              payload: JSON.parse(this.responseText),
            });
          } catch (error) {
            window.__boardTransferResponses.push({
              status: this.status,
              error: String(error),
            });
          }
        },
        { once: true },
      );
    }
    return open.call(this, method, url, ...args);
  };
});

try {
  await page.goto(new URL("/?dinksterTheme=dark", frontend).href);
  await page.waitForFunction(
    () =>
      window.__dinksterTest?.app?.backends.get()[0]?.registry.get() !==
      undefined,
  );
  const context = await page.evaluate((mount) => {
    const app = window.__dinksterTest.app;
    const backend = app.backends.get()[0];
    if (window.dinksterDesktop !== undefined)
      throw new Error("Board browser control must not have a Desktop bridge");
    app.settings.set("features.board.enabled", true);
    const command = app.commands.get("board.new");
    if (!command) throw new Error("Board command unavailable");
    command.run();
    const entry = app.boards.entries.get().at(-1);
    if (!entry || entry.baseUrl !== backend.baseUrl)
      throw new Error("Board owner mismatch");
    window.__boardTransferEntry = entry;
    localStorage.setItem(
      `dinkster.uploadDestination.${encodeURIComponent(String(backend.id))}.default`,
      JSON.stringify({ version: 1, mount, folder: "" }),
    );
    return {
      id: entry.id,
      before: entry.session.doc,
      policy: backend.registry.get().uploadLimits,
    };
  }, mount);
  result.context = context;
  assert.deepEqual(context.policy, policy);
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.hidden = true;
    input.dataset.boardTransferDrop = "";
    document.body.append(input);
  });
  const input = page.locator("input[data-board-transfer-drop]");
  await input.setInputFiles(file);
  await input.evaluate((input) => {
    const transfer = new DataTransfer();
    for (const file of input.files) transfer.items.add(file);
    const board = document.querySelector(".dinkster-board");
    const bounds = board.getBoundingClientRect();
    board.dispatchEvent(new DragEvent("drop", {
      bubbles: true, cancelable: true, dataTransfer: transfer,
      clientX: bounds.left + bounds.width / 2,
      clientY: bounds.top + bounds.height / 2,
    }));
    input.remove();
  });
  const dialog = page.getByTestId("board-import-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(basename(file));
  await expect(page.getByTestId("upload-destination-mount")).toContainText(
    mount,
  );
  assert.equal(result.uploads.length, 0, "Staging must not upload");
  assert.deepEqual(
    await page.evaluate(() => window.__boardTransferEntry.session.doc),
    context.before,
  );
  await page.screenshot({ path: join(artifacts, "board-before.png") });
  await page.getByTestId("board-import-confirm").click();
  await expect(dialog).toHaveCount(0, { timeout: 180_000 });
  if (mode === "limited") {
    await expect(page.locator('.board-page [role="alert"]')).toBeVisible();
    await expect(page.locator('.board-page [role="alert"]')).toContainText(
      /limit|large|exceed/i,
    );
    assert.equal(result.uploads.length, 0);
    assert.deepEqual(
      await page.evaluate(() => window.__boardTransferEntry.session.doc),
      context.before,
    );
  } else {
    assert.equal(result.uploads.length, 1);
    await page.waitForFunction(
      () => window.__boardTransferResponses.length === 1,
    );
    const response = await page.evaluate(
      () => window.__boardTransferResponses[0],
    );
    result.response = response;
    assert.equal(response.status, 201);
    assert.equal(response.error, undefined);
    const asset = response.payload.asset;
    assert.equal(asset.size, size);
    assert.equal(asset.mediaType, "video/mp4");
    assert.ok(asset.virtualPath.startsWith(`mounts/${mount}/`));
    const document = await page.evaluate(
      () => window.__boardTransferEntry.session.doc,
    );
    result.document = document;
    assert.equal(document.order.length, 1);
    assert.equal(Object.keys(document.items).length, 1);
    const item = document.items[document.order[0]];
    assert.equal(item.kind, "video");
    assert.equal(item.asset.digest, asset.digest);
    assert.equal(item.asset.name, asset.name);
    assert.equal(item.asset.mediaType, asset.mediaType);
    const upload = result.uploads[0];
    assert.equal(upload.origin, new URL(frontend).origin);
    assert.equal(upload.query.mount, mount);
    const url = new URL(
      `/api/assets/${encodeURIComponent(asset.digest)}`,
      frontend,
    );
    url.search = new URLSearchParams({
      scope: upload.query.scope,
      project: upload.query.project || "default",
    }).toString();
    const readback = await fetch(url, { signal: AbortSignal.timeout(180_000) });
    assert.equal(readback.status, 200);
    let copied = 0;
    const hash = createHash("sha256");
    for await (const chunk of readback.body) {
      hash.update(chunk);
      copied += chunk.length;
    }
    result.readback = {
      origin: url.origin,
      size: copied,
      sha256: hash.digest("hex"),
    };
    assert.equal(copied, size);
    assert.equal(result.readback.sha256, result.sha256);
  }
  result.reads = await page.evaluate(() => window.__boardTransferReads);
  assert.deepEqual(result.reads, { arrayBuffer: 0, text: 0, fileReader: 0 });
  assert.deepEqual(result.pageErrors, []);
  await page.screenshot({ path: join(artifacts, "board-after.png") });
  result.completed = true;
} catch (error) {
  result.failure = String(error);
  throw error;
} finally {
  try {
    result.last = await page.evaluate(() => ({
      document: window.__boardTransferEntry?.session.doc,
      reads: window.__boardTransferReads,
      responses: window.__boardTransferResponses,
    }));
    await page.screenshot({
      path: join(artifacts, "board-last.png"),
      timeout: 5000,
    });
  } catch (error) {
    result.observationFailure = String(error);
  }
  await writeFile(
    join(artifacts, "board-transfer-result.json"),
    JSON.stringify(result, null, 2),
  );
  await browser.close();
}
