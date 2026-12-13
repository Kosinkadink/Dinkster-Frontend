import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, writeFileSync, statfsSync } from 'node:fs'
const [url, out, comparison] = process.argv.slice(2)
if (!url || !out || (comparison && !['before', 'correction'].includes(comparison))) throw new Error('Usage: node scripts/capture-catalog-recovery.mjs <test-mode-app-url> <new-output-directory> [before|correction]')
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) if (!process.env[key]) throw new Error(`${key} must name lane-local state`)
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('CPU isolation required')
const disk = statfsSync(out.substring(0, out.lastIndexOf('/')))
if (disk.bavail * disk.bsize < 10 * 1024 ** 3) throw new Error('Capture needs at least 10 GB free')
mkdirSync(out)
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (const width of [1440, 700]) for (const delay of comparison === 'before' ? [1000] : [0, 1000]) for (const mode of comparison === 'before' ? ['enabled'] : comparison === 'correction' ? ['missing', 'failure'] : ['enabled', 'missing', 'failure', 'permission']) {
    const name = `${width}-${delay}-${mode}`
    const context = await browser.newContext({ viewport: { width, height: 1000 }, recordVideo: { dir: out } })
    const page = await context.newPage()
    const errors = []
    let releaseNeeds
    const needsGate = new Promise(resolve => { releaseNeeds = resolve })
    page.on('pageerror', error => { errors.push(error.message); console.error(name, error.message) })
    await page.routeWebSocket('**/api/events*', () => {})
    await page.route('**/supervisor/**', route => route.fulfill({ status: 404, json: {} }))
    await page.route('**/memory/**', route => route.fulfill({ json: { devices: {}, queue: { queued: 0, running: [], maxRunningJobs: 1, paused: false }, memoryGovernor: null, leases: null } }))
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname
      let json = {}
      if (path.endsWith('/needs')) {
        if (delay) await needsGate
        if (mode === 'failure' || mode === 'permission') return route.fulfill({ status: mode === 'failure' ? 503 : 403, json: { error: 'Private probe detail' } })
        json = { canWrite: true, hasInstalledNodes: mode === 'enabled', packs: [], extra: [], unknown: [] }
      } else if (path === '/api/settings') json = { features: { templates: { enabled: true } }, categories: { granted: [], available: [] }, settings: {} }
      else if (path === '/api/nodes') json = { schemaVersion: 1, epoch: 1, dinkster: { version: 'loading-proof', schemaWire: 2 }, packs: {}, nodes: {} }
      else if (path === '/api/mounts') json = { mounts: [], mountChangesAllowed: true }
      else if (path === '/api/mounts/locations') json = { mounts: [] }
      else if (path === '/api/models/settings') json = { settings: { version: 1, locations: [], downloadLocation: null }, locations: [], revision: 'r1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] }
      else if (path === '/api/models/providers/huggingface') json = { provider: 'huggingface', configured: false }
      else if (path === '/api/models/downloads') json = { instance: 'proof', jobs: [] }
      else if (path === '/api/models/visibility') json = { hidden: [] }
      else if (path === '/api/templates') json = { templates: [] }
      else if (path === '/api/projects/default') json = { id: 'default', name: 'Default', created: '2026-12-02', revision: 3, deleted: false }
      else if (path.endsWith('/library')) json = { records: [] }
      await route.fulfill({ json })
    })
    await page.addInitScript(() => {
      window.catalogAnswers = []
      const sample = () => {
        const answer = document.querySelector('.library-collection-body [data-recovery]')
        if (answer?.textContent) window.catalogAnswers.push(answer.textContent)
        requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
    await page.goto(url)
    await expect(page.getByTestId('library-toggle')).toBeVisible()
    if (await page.getByTestId('library-toggle').getAttribute('aria-pressed') !== 'true') await page.getByTestId('library-toggle').click()
    if (delay) {
      await expect(page.getByRole('status').filter({ hasText: 'Reading installed packs' }).first()).toBeVisible()
      await page.screenshot({ path: `${out}/${name}-loading.png` })
      await page.waitForTimeout(delay)
      releaseNeeds()
    }
    const answer = mode === 'enabled' ? 'No packs are enabled in this project' : mode === 'missing' ? 'No packs are installed' : mode === 'permission' ? 'You do not have access' : 'Installed packs could not be read.'
    await expect(page.locator('.library-collection-body')).toContainText(answer)
    if (mode === 'failure' || mode === 'permission') {
      const failure = page.getByRole('alert').filter({ hasText: answer })
      await expect(failure).toBeVisible()
      await expect(failure.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(mode === 'failure' ? 1 : 0)
      await expect(page.getByRole('button', { name: 'Enable all installed packs', exact: true })).toHaveCount(0)
    }
    await expect(page.locator('body')).not.toContainText('Private probe detail')
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${out}/${name}-settled.png` })
    expect(errors).toEqual([])
    const answers = await page.evaluate(() => [...new Set(window.catalogAnswers)])
    if (comparison !== 'before' && (mode === 'enabled' || mode === 'missing')) expect(answers).toHaveLength(1)
    const video = page.video()
    await context.close()
    results.push({ name, errors, answers, video: await video.path() })
    writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2))
  }
} finally { await browser.close() }
