import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const frontend = process.env.DINKSTER_PREVIEW_FRONTEND
const artifacts = process.env.DINKSTER_PREVIEW_ARTIFACTS
assert.ok(frontend && artifacts, 'Set DINKSTER_PREVIEW_FRONTEND and ARTIFACTS')
await mkdir(artifacts, { recursive: true })
const result = { states: [], pageErrors: [], writes: [] }
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
page.on('pageerror', (error) => result.pageErrors.push(error.message))
page.on('request', (request) => {
  if (request.method() !== 'GET' && request.method() !== 'HEAD')
    result.writes.push({
      method: request.method(),
      path: new URL(request.url()).pathname,
    })
})
await page.addInitScript(() => {
  window.__fileNameDraws = []
  const fill = CanvasRenderingContext2D.prototype.fillText
  CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
    if (text.includes('design') || text.endsWith('.wav'))
      window.__fileNameDraws.push(text)
    return fill.call(this, text, ...args)
  }
})
try {
  await page.goto(new URL('/?dinksterTheme=dark', frontend).href)
  await page.waitForFunction(() =>
    window.__dinksterTest?.app?.backends
      .get()[0]
      ?.registry.get()
      ?.schemas.has('dinkster.audio.load_audio'),
  )
  for (const name of ['design-test-tone-2s.wav', 'tone.wav']) {
    const state = { name }
    result.states.push(state)
    state.document = await page.evaluate(async (name) => {
      const doc = {
        format: 'dinkster-workflow',
        formatVersion: 1,
        lineage: `filename-${name}`,
        root: 'g0',
        graphs: {
          g0: {
            id: 'g0',
            name: 'File name',
            nextOrdinal: 1,
            nodes: {
              load: {
                id: 'load',
                type: 'dinkster.audio.load_audio',
                values: {
                  audio: {
                    digest: `blake3:${'a'.repeat(64)}`,
                    name,
                    size: 86000,
                    mediaType: 'audio/wav',
                    virtualPath: `mounts/imports/${name}`,
                  },
                },
              },
            },
            links: {},
            nets: {},
            reroutes: {},
          },
        },
        view: {
          graphs: { g0: { nodes: { load: { position: { x: 120, y: 100 } } } } },
        },
      }
      window.__fileNameDraws = []
      await window.__dinksterTest.app.openDocument(doc, 'File name')
      window.__dinksterTest.app.dock.setOpen('right', false)
      window.__dinksterTest.renderer.setViewport({ x: 0, y: 0, scale: 1 })
      return doc
    }, name)
    await expect(page.getByTestId('graph-canvas')).toBeVisible()
    await page.waitForFunction(() =>
      window.__fileNameDraws.some((text) => text.endsWith('.wav')),
    )
    state.painted = await page.evaluate(() => {
      const renderer = window.__dinksterTest.renderer
      renderer.renderNow()
      const node = renderer.getScene().nodes.find((node) => node.id === 'load')
      return {
        width: node.layout.width,
        texts: window.__fileNameDraws,
        graphs: window.__dinksterTest.app.activeTab().store.doc.graphs,
      }
    })
    assert.deepEqual(state.painted.graphs, state.document.graphs)
    const drawn = state.painted.texts.at(-1)
    if (name.startsWith('design')) {
      assert.ok(
        drawn.startsWith('design') &&
          drawn.includes('...') &&
          drawn.endsWith('.wav'),
        drawn,
      )
      assert.notEqual(drawn, name)
    } else assert.equal(drawn, name)
    await page.screenshot({ path: join(artifacts, `${name}.png`) })
  }
  assert.deepEqual(result.pageErrors, [])
  assert.deepEqual(result.writes, [])
} catch (error) {
  result.failure = String(error)
  await page
    .screenshot({ path: join(artifacts, 'file-name-failed.png') })
    .catch(() => {})
  throw error
} finally {
  await writeFile(
    join(artifacts, 'file-name-result.json'),
    JSON.stringify(result, null, 2),
  )
  await browser.close()
}
