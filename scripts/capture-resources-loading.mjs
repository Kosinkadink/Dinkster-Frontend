import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'

const [url, out, comparison] = process.argv.slice(2)
if (!url || !out || (comparison && comparison !== 'before')) throw new Error('Usage: node scripts/capture-resources-loading.mjs <test-mode-app-url> <new-output-directory> [before]')
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) if (!process.env[key]) throw new Error(`${key} must name lane-local state`)
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('CPU isolation required')
mkdirSync(out)
const memory = {
  devices: {}, queue: { queued: 3, running: ['job-1'], maxRunningJobs: 2, paused: false }, leases: null,
  memoryGovernor: { 'vram:cuda:0': {
    budgetBytes: 8e9, reservedBytes: 0, consumerFootprintBytes: 3e9, availableBytes: 5e9,
    measured: { freeBytes: 5e9, totalBytes: 12e9, torchReservedBytes: 4e9, torchAllocatedBytes: 3.5e9, gpuName: 'Measured GPU' },
    consumers: { models: 3e9 },
  } },
  consumerDetails: { models: [{ itemId: 'm1', displayName: 'Flux model', bytesByResidency: { 'vram:cuda:0': 3e9 }, inUse: false }] },
}
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (const width of [1440, 700]) for (const delay of comparison ? [1000] : [0, 1000]) for (const mode of comparison ? ['populated'] : ['populated', 'no-card', 'failure', 'refusal']) {
    const name = `${width}-${delay}-${mode}`
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: 'dark', recordVideo: { dir: out, size: { width, height: 1000 } } })
    const page = await context.newPage()
    const errors = []
    let dockRequested = false
    let release
    const gate = new Promise(resolve => { release = resolve })
    page.on('pageerror', error => errors.push(error.message))
    await page.routeWebSocket('**/api/events*', () => {})
    await page.route('**/supervisor/**', route => route.fulfill({ status: 404, json: {} }))
    await page.route('**/memory/**', async route => {
      if (delay && !comparison) await gate
      if (mode === 'failure' || mode === 'refusal') return route.fulfill({ status: mode === 'failure' ? 503 : 403, json: { error: 'Private probe detail' } })
      await route.fulfill({ json: mode === 'no-card' ? { ...memory, memoryGovernor: null, consumerDetails: {} } : memory })
    })
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname
      let json = {}
      if (path === '/api/settings' && dockRequested && delay) await gate
      if (path === '/api/settings') json = { features: { templates: { enabled: true } }, categories: { granted: ['memory-headroom'], available: ['memory-headroom'] }, settings: { 'memory-headroom': { value: 1e9, writable: true } } }
      else if (path === '/api/nodes') json = { schemaVersion: 1, epoch: 1, dinkster: { version: 'loading-proof', schemaWire: 2 }, packs: {}, nodes: {} }
      else if (path === '/api/mounts') json = { mounts: [], mountChangesAllowed: true }
      else if (path === '/api/mounts/locations') json = { mounts: [] }
      else if (path === '/api/models/settings') json = { settings: { version: 1, locations: [], downloadLocation: null }, locations: [], revision: 'r1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] }
      else if (path === '/api/models/providers/huggingface') json = { provider: 'huggingface', configured: false }
      else if (path === '/api/models/downloads') json = { instance: 'proof', jobs: [] }
      else if (path === '/api/models/visibility') json = { hidden: [] }
      else if (path === '/api/templates') json = { templates: [] }
      else if (path.endsWith('/needs')) json = { canWrite: false, hasInstalledNodes: false, packs: [], extra: [], unknown: [] }
      else if (path === '/api/projects/default') json = { id: 'default', name: 'Default', created: '2026-12-02', revision: 3, deleted: false }
      else if (path.endsWith('/library')) json = { records: [] }
      await route.fulfill({ json })
    })
    await page.addInitScript(() => {
      window.resourceAnswers = []
      const sample = () => {
        const answer = document.querySelector('[data-testid="resources-panel"] .dinkster-page-load-answer')
        if (answer?.innerText) window.resourceAnswers.push(answer.innerText)
        requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
    await page.goto(url)
    const toggle = page.getByTestId('memory-sidebar-toggle')
    await expect(toggle).toBeVisible()
    dockRequested = true
    if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click()
    const panel = page.getByTestId('resources-panel')
    await expect(panel).toBeVisible()
    if (delay) {
      if (comparison) {
        await expect(panel).toContainText('Flux model')
        await expect(panel).not.toContainText('Limits')
      } else await expect(panel.getByRole('status')).toContainText('Loading resources')
      await page.screenshot({ path: `${out}/${name}-${comparison ? 'partial' : 'loading'}.png` })
      await page.waitForTimeout(delay)
      release()
    }
    const answer = mode === 'populated' ? 'Flux model' : mode === 'no-card' ? 'Queued' : mode === 'failure' ? 'Could not load resources' : 'You do not have access'
    await expect(panel).toContainText(answer)
    if (mode === 'populated' || mode === 'no-card') await expect(panel).toContainText('Limits')
    else await expect(panel.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(mode === 'failure' ? 1 : 0)
    await expect(panel).not.toContainText('Private probe detail')
    await page.waitForTimeout(1000)
    await page.screenshot({ path: `${out}/${name}-settled.png` })
    const answers = await page.evaluate(() => [...new Set(window.resourceAnswers)])
    if (!comparison && (mode === 'populated' || mode === 'no-card')) expect(answers).toHaveLength(1)
    expect(errors).toEqual([])
    const video = page.video()
    await context.close()
    results.push({ name, answers, errors, video: await video.path() })
    writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2))
  }
} finally { await browser.close() }
