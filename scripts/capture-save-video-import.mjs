import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { chromium } from '../packages/e2e/node_modules/@playwright/test/index.mjs'

const [frontendUrl, backendUrl, output] = process.argv.slice(2)
if (!frontendUrl || !backendUrl || !output) throw new Error('Usage: node scripts/capture-save-video-import.mjs <frontend-url> <backend-url> <existing-output-directory>')
for (const key of ['DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) {
  if (!process.env[key]) throw new Error(`${key} must name a lane-local directory`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('Capture requires CPU-only isolation')
const catalogResponse = await fetch(new URL('/api/nodes', backendUrl))
assert.equal(catalogResponse.status, 200)
const catalog = await catalogResponse.json()
writeFileSync(`${output}/installed-catalog.json`, JSON.stringify(catalog, null, 2))
const expectedCount = Object.keys(catalog.nodes).length
assert(expectedCount > 0)
const replacement = catalog.nodes['dinkster.video.save_video'].replacements.find((rule) => rule.from === 'SaveVideo')
assert(replacement.sourceBody)
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1600, height: 1050 }, colorScheme: 'dark' })
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
try {
  await page.goto(frontendUrl)
  await page.waitForFunction((count) => {
    const app = window.__dinksterTest?.app
    return app && app.backends.get()[0]?.registry.get()?.schemas.size === count &&
      app.tabs.get().every((tab) => tab.execution !== undefined || 'status' in tab.store)
  }, expectedCount, { timeout: 60000 })
  const workflow = JSON.parse(readFileSync(new URL('../packages/core/fixtures/workflows/official-subgraphs/video_wan_vace_flf2v.json', import.meta.url), 'utf8'))
  const imported = await page.evaluate(async (workflow) => {
    const app = window.__dinksterTest.app
    const failures = await app.openDocument(workflow, 'Official Wan VACE video import')
    return { failures, document: JSON.parse(JSON.stringify(app.activeTab().store.doc)), problems: app.problems.get() }
  }, workflow)
  writeFileSync(`${output}/native-import.json`, JSON.stringify(imported, null, 2))
  const saved = imported.document.graphs.g0.nodes.n69
  assert.equal(saved.type, 'dinkster.video.save_video')
  assert.equal(saved.values.filename_prefix, 'video/wan2.1_vace')
  assert.equal(saved.dynamic.format.selected, 'h264')
  assert.equal(saved.ext?.['importer.unmarkedWidgets'], undefined)
  const relevant = (diagnostics) => diagnostics.filter((diagnostic) =>
    diagnostic.refs?.some((ref) => ref.nodeId === 'n69') || diagnostic.message?.includes('SaveVideo'))
  assert.deepEqual(relevant(imported.problems).filter((diagnostic) => diagnostic.severity !== 'info'), [])
  assert.deepEqual(relevant(imported.failures).filter((diagnostic) => diagnostic.severity !== 'info'), [])
  assert.deepEqual(imported.document.graphs.g0.links.l340, {
    id: 'l340', from: { node: 'n220', port: '085fccaf-8412-45c4-9608-27c5ce7e51b5' }, to: { node: 'n69', port: 'video' },
  })
  const assets = page.getByRole('dialog', { name: 'Resolve imported workflow assets' })
  await assets.waitFor({ state: 'visible' })
  await assets.getByRole('button', { name: 'Skip', exact: true }).click()
  await assets.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => window.__dinksterTest.renderer?.getScene().nodes.some((node) => node.id === 'n69'))
  await page.evaluate(() => {
    const renderer = window.__dinksterTest.renderer
    const node = renderer.getScene().nodes.find((node) => node.id === 'n69')
    renderer.setViewport({ x: 450 - node.x, y: 120 - node.y, scale: 1 })
  })
  await page.screenshot({ path: `${output}/native-import-dark.png`, animations: 'disabled' })
  const reopened = await page.evaluate(async (document) => {
    const app = window.__dinksterTest.app
    const failures = await app.openDocument(document, 'Reopened official Wan VACE video')
    return { failures, document: JSON.parse(JSON.stringify(app.activeTab().store.doc)), problems: app.problems.get() }
  }, JSON.parse(JSON.stringify(imported.document)))
  writeFileSync(`${output}/native-reopen.json`, JSON.stringify(reopened, null, 2))
  assert.deepEqual(reopened.document.graphs, imported.document.graphs)
  assert.deepEqual(relevant(reopened.problems).filter((diagnostic) => diagnostic.severity !== 'info'), [])
  await page.waitForFunction(() => window.__dinksterTest.renderer?.getScene().nodes.some((node) => node.id === 'n69'))
  await page.evaluate(() => {
    const renderer = window.__dinksterTest.renderer
    const node = renderer.getScene().nodes.find((node) => node.id === 'n69')
    renderer.setViewport({ x: 450 - node.x, y: 120 - node.y, scale: 1 })
  })
  await page.screenshot({ path: `${output}/native-reopen-dark.png`, animations: 'disabled' })
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ expectedCount, saved, pageErrors: errors, graphReopenEqual: true }, null, 2))
} finally {
  await browser.close()
}
