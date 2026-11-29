import assert from 'node:assert/strict'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { chromium, expect } from '@playwright/test'

const frontend = process.env.DINKSTER_TRANSFER_FRONTEND
const source = process.env.DINKSTER_TRANSFER_SOURCE
const artifacts = process.env.DINKSTER_TRANSFER_ARTIFACTS
const mount = process.env.DINKSTER_TRANSFER_MOUNT
const mode = process.env.DINKSTER_IMAGE_FIELD_MODE
assert.ok(frontend && source && artifacts && mount)
assert.ok(mode === 'baseline' || mode === 'uncapped')
const file = resolve(source)
const size = (await stat(file)).size
assert.equal(size, 256 * 1024 * 1024 + 1)
await mkdir(artifacts, { recursive: true })
const result = {
  mode,
  source: basename(file),
  size,
  uploads: [],
  responses: [],
  pageErrors: [],
}
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } })
const isUpload = (request) =>
  request.method() === 'POST' &&
  new URL(request.url()).pathname === '/api/assets/media'
page.on('request', (request) => {
  if (isUpload(request)) {
    const url = new URL(request.url())
    result.uploads.push({
      origin: url.origin,
      query: Object.fromEntries(url.searchParams),
    })
  }
})
page.on('pageerror', (error) => result.pageErrors.push(error.message))
try {
  await page.goto(new URL('/?dinksterTheme=dark', frontend).href)
  await page.waitForFunction(() =>
    window.__dinksterTest?.app?.backends
      .get()[0]
      ?.registry.get()
      ?.schemas.has('dev.gallery.assets'),
  )
  await page.evaluate(async (mount) => {
    const app = window.__dinksterTest.app
    await app.openDocument(
      {
        format: 'dinkster-workflow',
        formatVersion: 1,
        lineage: 'image-field-boundary',
        root: 'g0',
        graphs: {
          g0: {
            id: 'g0',
            name: 'Image field boundary',
            nodes: {
              gallery: {
                id: 'gallery',
                type: 'dev.gallery.assets',
                values: {},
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
            g0: { nodes: { gallery: { position: { x: 100, y: 100 } } } },
          },
        },
      },
      'Image field boundary',
    )
    window.__dinksterTest.renderer.setViewport({ x: 0, y: 0, scale: 1 })
    localStorage.setItem(
      'dinkster.uploadDestination.local.default',
      JSON.stringify({ version: 1, mount, folder: '' }),
    )
  }, mount)
  const point = await page.waitForFunction(() => {
    const renderer = window.__dinksterTest.renderer
    const node = renderer
      .getScene()
      .nodes.find((entry) => entry.id === 'gallery')
    const row = node?.layout.rows.find(
      (entry) => entry.kind === 'widget' && entry.inputId === 'picture',
    )
    if (!row) return undefined
    const bounds = document
      .querySelector('[data-testid=graph-canvas]')
      .getBoundingClientRect()
    const viewport = renderer.getViewport()
    return {
      x:
        bounds.left +
        (node.x + node.layout.width / 2) * viewport.scale +
        viewport.x,
      y:
        bounds.top +
        (node.y + row.y + row.height / 2) * viewport.scale +
        viewport.y,
    }
  })
  const position = await point.jsonValue()
  await page.mouse.click(position.x, position.y)
  const editor =
    mode === 'baseline'
      ? page.getByTestId('asset-editor')
      : page.locator(
          '[data-editor-surface="asset-quick-list"] .asset-quick-list',
        )
  await expect(editor).toBeVisible()
  if (mode === 'uncapped') await expect(editor).toContainText('Any size')
  else await expect(editor).toContainText('256 MiB per file')
  result.before = await page.evaluate(
    () => window.__dinksterTest.app.activeTab().store.doc,
  )
  await page.screenshot({ path: join(artifacts, 'image-field-before.png') })
  const responsePending =
    mode === 'uncapped'
      ? page.waitForResponse((response) => isUpload(response.request()), {
          timeout: 180_000,
        })
      : undefined
  responsePending?.catch(() => {})
  await editor.locator('input[type=file]').setInputFiles(file)
  if (mode === 'baseline') {
    await expect(editor.locator('.asset-error')).toHaveText(
      'File exceeds the 256 MiB upload limit',
    )
    result.after = await page.evaluate(
      () => window.__dinksterTest.app.activeTab().store.doc,
    )
    assert.deepEqual(result.after, result.before)
    assert.deepEqual(result.uploads, [])
    result.refused = true
  } else {
    const response = await responsePending
    assert.equal(response.status(), 201)
    const payload = await response.json()
    result.responses.push({ status: response.status(), payload })
    assert.equal(payload.asset.size, size)
    assert.equal(payload.asset.mediaType, 'image/png')
    assert.match(payload.asset.digest, /^blake3:[0-9a-f]{64}$/)
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__dinksterTest.app.activeTab().store.doc.graphs.g0.nodes
              .gallery.values.picture,
        ),
      )
      .toEqual(payload.asset)
    assert.equal(result.uploads.length, 1)
    assert.equal(result.uploads[0].origin, new URL(frontend).origin)
    assert.equal(result.uploads[0].query.mount, mount)
    assert.equal(result.uploads[0].query.kind, 'media/image')
    result.after = await page.evaluate(
      () => window.__dinksterTest.app.activeTab().store.doc,
    )
  }
  await page.screenshot({ path: join(artifacts, 'image-field-after.png') })
  assert.deepEqual(result.pageErrors, [])
  result.completed = true
} catch (error) {
  result.failure = String(error)
  await page
    .screenshot({ path: join(artifacts, 'image-field-failure.png') })
    .catch(() => {})
  throw error
} finally {
  await writeFile(
    join(artifacts, 'image-field-result.json'),
    JSON.stringify(result, null, 2),
  )
  await browser.close()
}
