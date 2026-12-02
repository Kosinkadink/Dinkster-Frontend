import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, writeFileSync, statfsSync } from 'node:fs'

const [url, out, mode = 'add'] = process.argv.slice(2)
if (!url || !out || !['add', 'edit', 'native', 'failure', 'refresh', 'late-success', 'late-failure', 'before'].includes(mode)) throw new Error('Usage: node scripts/capture-model-folder-loading.mjs <app-url> <new-output-directory> [add|edit|native|failure|refresh|late-success|late-failure|before]')
const native = mode === 'native' || mode === 'before'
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
  for (const width of [1440, 700]) for (const delay of mode === 'before' ? [1000] : mode.startsWith('late-') ? [0] : [0, 1000]) {
    const name = `${width}-${delay}-${mode}`
    const context = await browser.newContext({ viewport: { width, height: 1000 }, recordVideo: { dir: out } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    let editing = false
    let retry = false
    let socket
    let refresh = false
    let finishRefresh
    const refreshGate = new Promise(resolve => { finishRefresh = resolve })
    let heldRequest
    let releaseOld
    const oldRead = new Promise(resolve => { releaseOld = resolve })
    const model = { id: 'studio', path: '/studio/models', mode: 'read', kind: 'model/checkpoint', visibility: 'default-on', enabled: true, active: true, mounts: [] }
    await page.routeWebSocket('**/api/events*', ws => { socket = ws })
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
        if (editing && mode.startsWith('late-') && !heldRequest) {
          heldRequest = route.request()
          await oldRead
          if (mode === 'late-failure') return route.fulfill({ status: 503, json: { error: 'Old private failure' } })
          const old = { ...model, path: '/old/must-not-publish' }
          return route.fulfill({ json: { settings: { version: 1, locations: [old], downloadLocation: null }, locations: [old], revision: 'old', project: 'old', changesAllowed: true, restartRequired: false, pendingRemovals: [] } })
        }
        if (refresh) await refreshGate
        if (editing && delay && !retry && !native) await new Promise(resolve => setTimeout(resolve, delay))
        if (editing && mode === 'failure' && !retry) return route.fulfill({ status: 503, json: { error: 'Private folder failure' } })
        const locations = mode === 'add' || native ? [] : [model]
        json = { settings: { version: 1, locations, downloadLocation: null }, locations, revision: refresh ? 'r2' : 'r1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] }
      } else if (path === '/api/models/downloads') json = { instance: 'proof', jobs: [] }
      else if (path === '/api/templates') json = { templates: [] }
      await route.fulfill({ json })
    })
    await page.goto(url)
    await page.getByTestId('storage-sidebar-toggle').evaluate(element => element.click())
    const panel = page.getByTestId('storage-panel')
    if (mode === 'add' || native) await expect(panel).toContainText('No model folders used by this project.')
    else await expect(panel.locator('[data-model-location="studio"]')).toBeVisible()
    if (native) await page.evaluate(delay => {
      window.dinksterDesktop = {
        fileCapabilities: async () => {
          if (delay) await new Promise(resolve => setTimeout(resolve, delay))
          return { nativeFolderChoice: true, reveal: false }
        },
        chooseDirectory: async () => undefined,
      }
    }, delay)
    await page.evaluate(() => {
      window.modelFolderFrames = []
      window.stopModelFolderFrames = false
      const frame = () => {
        const form = document.querySelector('[data-testid="storage-panel"] form')
        if (form) window.modelFolderFrames.push((form.closest('.dinkster-page-load-answer') ?? form).textContent)
        if (!window.stopModelFolderFrames) requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
    editing = true
    if (mode === 'add' || native) await panel.getByRole('button', { name: 'Add', exact: true }).first().click()
    else {
      await panel.getByRole('button', { name: 'Actions for studio', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Edit model folder', exact: true }).click()
    }
    if (mode.startsWith('late-')) {
      await expect.poll(() => !!heldRequest).toBe(true)
      editing = false
      await panel.getByRole('button', { name: 'Storage', exact: true }).click()
      await expect(panel.locator('[data-model-location="studio"]')).toBeVisible()
      editing = true
      await panel.getByRole('button', { name: 'Actions for studio', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Edit model folder', exact: true }).click()
      const path = panel.locator('#model-location-path')
      await expect(path).toHaveValue('/studio/models')
      await path.evaluate(element => { window.retainedModelInput = element })
      releaseOld()
      const response = await heldRequest.response()
      await response.finished()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      expect(await path.evaluate(element => element === window.retainedModelInput)).toBe(true)
      await expect(path).toHaveValue('/studio/models')
      await expect(panel.getByRole('alert')).toHaveCount(0)
      await expect(panel).not.toContainText('Old private failure')
    }
    const input = panel.locator('input').first()
    if (mode === 'before') {
      await expect(input).toBeVisible()
      await expect(panel.getByRole('button', { name: 'Choose', exact: true })).toHaveCount(0)
      await page.screenshot({ path: `${out}/${name}-premature-form.png` })
    } else if (delay) {
      await expect(panel.getByRole('status').filter({ hasText: 'Loading folders' })).toBeVisible()
      await expect(input).toHaveCount(0)
      await page.screenshot({ path: `${out}/${name}-loading.png` })
    }
    if (mode === 'failure') {
      await expect(panel.getByRole('alert')).toContainText('Could not load')
      await expect(input).toHaveCount(0)
      await expect(panel).not.toContainText('Private folder failure')
      await page.screenshot({ path: `${out}/${name}-failure.png` })
      retry = true
      await panel.getByRole('button', { name: 'Try again', exact: true }).click()
    }
    await expect(input).toBeVisible()
    if (mode === 'edit' || mode === 'failure' || mode === 'refresh') await expect(panel.locator('#model-location-path')).toHaveValue('/studio/models')
    if (native) await expect(panel.getByRole('button', { name: 'Choose', exact: true })).toBeVisible()
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${out}/${name}-settled.png` })
    const frames = await page.evaluate(() => { window.stopModelFolderFrames = true; return window.modelFolderFrames })
    expect(frames.length).toBeGreaterThan(0)
    if (mode === 'before') expect([...new Set(frames)].length).toBeGreaterThan(1)
    else expect([...new Set(frames)]).toHaveLength(1)
    if (mode === 'refresh') {
      const path = panel.locator('#model-location-path')
      await path.fill('/draft/keep-this')
      await path.evaluate(element => { window.retainedModelInput = element })
      refresh = true
      socket.send(JSON.stringify({ type: 'mounts_changed' }))
      await expect(panel.locator('[data-testid="model-settings"] [aria-busy="true"]')).toBeVisible()
      await expect(path).toHaveValue('/draft/keep-this')
      await expect(panel.getByRole('status').filter({ hasText: 'Loading folders' })).toHaveCount(0)
      finishRefresh()
      await expect(panel.locator('[data-testid="model-settings"] [aria-busy="true"]')).toHaveCount(0)
      expect(await path.evaluate(element => element === window.retainedModelInput)).toBe(true)
      await expect(path).toHaveValue('/draft/keep-this')
      await panel.getByRole('button', { name: 'Save model folder', exact: true }).click()
      await expect(panel).toContainText('changed while you were editing')
      await page.screenshot({ path: `${out}/${name}-retained-stale-draft.png` })
    }
    expect(errors).toEqual([])
    const video = page.video()
    await context.close()
    results.push({ name, video: await video.path(), errors, firstAnswer: frames[0], distinctAnswers: [...new Set(frames)].length })
  }
} finally { await browser.close() }
writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2))
console.log(JSON.stringify(results, null, 2))
