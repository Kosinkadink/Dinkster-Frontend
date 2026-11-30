import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const frontend = process.env.DINKSTER_READBACK_FRONTEND;
const receipt = process.env.DINKSTER_READBACK_RESULT;
const output = process.env.DINKSTER_READBACK_OUTPUT;
assert.ok(frontend && receipt && output);
const transfer = JSON.parse(await readFile(receipt, "utf8"));
assert.equal(transfer.completed, true);
assert.equal(transfer.attempts.length, 1);
const attempt = transfer.attempts[0];
assert.equal(attempt.requests.length, 1);
assert.equal(attempt.responses[0].status, 201);
const asset = attempt.browser.responses[0].payload.asset;
assert.equal(asset.size, transfer.size);
assert.equal(attempt.readback.size, transfer.size);
assert.equal(attempt.readback.sha256, transfer.sha256);
const document = attempt.browser.document;
assert.deepEqual(
  document.graphs[document.root].nodes.source.values.video,
  asset,
);
const url = new URL(
  `/api/assets/${encodeURIComponent(asset.digest)}`,
  frontend,
);
const upload = attempt.requests[0];
assert.equal(upload.origin, url.origin);
url.search = new URLSearchParams({
  scope: upload.query.scope,
  project: upload.query.project,
}).toString();
const result = {
  asset,
  method: "GET",
  url: url.href,
  expectedBytes: transfer.size,
  expectedSha256: transfer.sha256,
  startedAt: Date.now(),
  completed: false,
};
try {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(180_000),
  });
  result.headersAt = Date.now();
  result.status = response.status;
  result.responseUrl = response.url;
  assert.equal(response.status, 200);
  assert.equal(new URL(response.url).origin, url.origin);
  assert.ok(response.body);
  const hash = createHash("sha256");
  let bytes = 0;
  let chunks = 0;
  for await (const chunk of response.body) {
    hash.update(chunk);
    bytes += chunk.byteLength;
    chunks++;
  }
  result.finishedAt = Date.now();
  result.bytes = bytes;
  result.chunks = chunks;
  result.sha256 = hash.digest("hex");
  assert.equal(result.bytes, transfer.size);
  assert.equal(result.sha256, transfer.sha256);
  result.completed = true;
} catch (error) {
  result.failure = String(error);
  throw error;
} finally {
  await writeFile(output, JSON.stringify(result, null, 2));
}
