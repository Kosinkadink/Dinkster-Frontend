import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, writeFileSync, statfsSync } from 'node:fs'

const [url, out] = process.argv.slice(2)
if (!url || !out) throw new Error('Usage: node scripts/capture-model-folder-loading.mjs <app-url> <new-output-directory>')
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) {
  if (!process.env[key]) throw new Error(`${key} must name a lane-local directory`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('CPU isolation required')
const disk = statfsSync(out.substring(0, out.lastIndexOf('/')))
if (disk.bavail * disk.bsize < 10 * 1024 ** 3) throw new Error('Capture needs at least 10 GB free')
mkdirSync(out)
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (const width of [1440, 700]) for (const delay of [0, 1000]) {
    const name = `${width}-${delay}-add`
    const context = await browser.newContext({ viewport: { width, height: 1000 }, recordVideo: { dir: out } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    let editing = false
    await page.routeWebSocket('**/api/events*', () => {})
    await page.route('**/memory/**', route => route.fulfill({ json: { devices: {}, queue: { queued: 0, running: [], maxRunningJobs: 1, paused: false }, memoryGovernor: null, leases: null } }))
    await page.route('**/supervisor/**', route => route.fulfill({ status: 404, json: {} }))
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname
      let json = {}
      if (path === '/api/settings') json = { features: { templates: { enabled: true } }, categories: { granted: [], available: [] }, settings: {} }
      else if (path === '/api/nodes') json = { schemaVersion: 1, epoch: 1, dinkster: { version: 'loading-proof', schemaWire: 2 }, packs: {}, nodes: {} }
      else if (path === '/api/mounts') json = { mounts: [], mountChangesAllowed: true }
      else if (path === '/api/mounts/locations') json = { mounts: [] }
      else if (path === '/api/models/settings') {
        if (editing && delay) await new Promise(resolve => setTimeout(resolve, delay))
        json = { settings: { version: 1, locations: [], downloadLocation: null }, locations: [], revision: 'r1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] }
      } else if (path === '/api/models/downloads') json = { instance: 'proof', jobs: [] }
      else if (path === '/api/templates') json = { templates: [] }
      await route.fulfill({ json })
    })
    await page.goto(url)
    await page.getByTestId('storage-sidebar-toggle').evaluate(element => element.click())
    const panel = page.getByTestId('storage-panel')
    await expect(panel).toContainText('No model folders used by this project.')
    editing = true
    await panel.getByRole('button', { name: 'Add', exact: true }).first().click()
    const input = panel.locator('input').first()
    if (delay) {
      await expect(panel.getByRole('status').filter({ hasText: 'Loading folders' })).toBeVisible()
      await expect(input).toHaveCount(0)
      await page.screenshot({ path: `${out}/${name}-loading.png` })
    }
    await expect(input).toBeVisible()
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${out}/${name}-settled.png` })
    expect(errors).toEqual([])
    const video = page.video()
    await context.close()
    results.push({ name, video: await video.path(), errors })
  }
} finally { await browser.close() }
writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2))
console.log(JSON.stringify(results, null, 2))
