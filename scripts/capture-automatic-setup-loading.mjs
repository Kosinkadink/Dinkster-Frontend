import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, extname } from 'node:path'

const [build, output] = process.argv.slice(2)
if (!build || !output) throw new Error('Usage: node scripts/capture-automatic-setup-loading.mjs <test-build> <new-output-directory>')
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) {
  if (!process.env[key]) throw new Error(`${key} must name lane-local state`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('CPU isolation required')
const dist = resolve(build)
const out = resolve(output)
mkdirSync(out)
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname
  const file = resolve(dist, `.${path === '/' ? '/index.html' : path}`)
  try {
    if (!file.startsWith(`${dist}/`)) throw new Error('Invalid path')
    response.writeHead(200, { 'Content-Type': { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' }[extname(file)] ?? 'application/octet-stream' })
    response.end(readFileSync(file))
  } catch { response.writeHead(404); response.end() }
})
await new Promise(done => server.listen(0, '0.0.0.0', done))
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (const width of [1440, 700]) for (const delay of [0, 1000]) for (const state of ['eligible', 'installed', 'failure']) {
    const name = `${width}-${delay}-${state}`
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: 'dark', recordVideo: { dir: out } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    let statusReads = 0
    let release
    const gate = new Promise(done => { release = done })
    await page.routeWebSocket('**/api/events*', () => {})
    await page.route('**/*', async route => {
      const path = new URL(route.request().url()).pathname
      if (!/^\/(supervisor|api|memory)\//.test(path)) return route.continue()
      const json = (body, status = 200) => route.fulfill({ status, json: body })
      if (path === '/supervisor/status') {
        if (++statusReads === 1) return json({}, 404)
        if (delay) await gate
        return state === 'failure' ? json({}, 503) : json({ role: 'home', state: 'stopped' })
      }
      if (path === '/supervisor/installations') return json({ installations: state === 'installed' ? [{ root: '/install/studio' }] : [] })
      if (path === '/supervisor/setup/active') return json({ activeJob: null })
      if (path === '/supervisor/folders/places') return json({ places: [] })
      if (path === '/supervisor/setup') return json({ plan: {
        id: 'plan-1', root: '/install/studio', channel: 'stable', variant: 'linux-cpu', buildLabel: 'CPU only', buildReason: 'No graphics card selected',
        engineRelease: 'release-1', baseId: 'base-1', detectedCards: [], graphicsVendor: null,
        choices: [{ variant: 'linux-cpu', vendor: null, gpus: [], label: 'CPU only', reason: 'Does not use the graphics card.' }],
        gpus: [], downloadBytes: 2048, runtimeDownloadBytes: 2048, freeBytes: 9000, refusal: null,
      }, activeJob: null })
      if (path.startsWith('/supervisor/')) return json({}, 404)
      if (path.startsWith('/memory/')) return json({ devices: {}, queue: { queued: 0, running: [], maxRunningJobs: 1, paused: false }, memoryGovernor: null, leases: null })
      if (path === '/api/settings') return json({ features: { templates: { enabled: false } }, categories: { granted: [], available: [] }, settings: {} })
      if (path === '/api/nodes') return json({ schemaVersion: 1, epoch: 1, dinkster: { version: 'loading-proof', schemaWire: 2 }, packs: {}, nodes: {} })
      if (path === '/api/projects/default') return json({ id: 'default', name: 'Default', created: '2026-12-03', revision: 1, deleted: false })
      if (path === '/api/mounts' || path === '/api/mounts/locations') return json({ mounts: [], mountChangesAllowed: true })
      if (path === '/api/models/settings') return json({ settings: { version: 1, locations: [], downloadLocation: null }, locations: [], revision: 'r1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] })
      if (path === '/api/models/downloads') return json({ instance: 'proof', jobs: [] })
      if (path === '/api/templates') return json({ templates: [] })
      return json({})
    })
    await page.goto(`http://127.0.0.1:${server.address().port}/`)
    await page.waitForFunction(() => Boolean(window.__dinksterTest?.app))
    await page.evaluate(async () => {
      const app = window.__dinksterTest.app
      await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'automatic-setup-proof', root: 'g0', graphs: { g0: { id: 'g0', name: 'root', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 0 } }, view: { graphs: { g0: { nodes: {} } } } }, 'Automatic setup')
    })
    const canvas = page.locator('.graph-editor-canvas').first()
    await expect(canvas).toBeVisible()
    const originalCanvas = await canvas.elementHandle()
    const loading = page.locator('.editor-first-run-setup [role="status"]')
    if (delay) {
      await expect(loading).toHaveText('Checking this computer')
      await expect(page.getByTestId('setup-form')).toHaveCount(0)
      await page.screenshot({ path: `${out}/${name}-loading.png` })
      await page.waitForTimeout(delay)
      release()
    }
    if (state === 'eligible') await expect(page.getByTestId('setup-form')).toBeVisible()
    else {
      await expect.poll(() => statusReads).toBeGreaterThan(1)
      await expect(loading).toHaveCount(0)
      await expect(page.getByTestId('setup-form')).toHaveCount(0)
    }
    await expect(loading).toHaveCount(0)
    expect(await originalCanvas.evaluate(node => node.isConnected)).toBe(true)
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${out}/${name}-settled.png` })
    expect(errors).toEqual([])
    const video = page.video()
    await context.close()
    results.push({ name, errors, statusReads, video: await video.path() })
    writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2))
  }
  console.log(results)
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
}
