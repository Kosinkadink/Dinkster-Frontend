import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, writeFileSync, statfsSync } from 'node:fs'

const [url, out, mode = 'connected'] = process.argv.slice(2)
if (!url || !out || !['connected', 'disconnected', 'expired', 'failure', 'permission', 'refresh'].includes(mode)) throw new Error('Usage: node scripts/capture-model-provider-loading.mjs <test-mode-app-url> <new-output-directory> [connected|disconnected|expired|failure|permission|refresh]')
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) if (!process.env[key]) throw new Error(`${key} must name lane-local state`)
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('CPU isolation required')
const disk = statfsSync(out.substring(0, out.lastIndexOf('/')))
if (disk.bavail * disk.bsize < 10 * 1024 ** 3) throw new Error('Capture needs at least 10 GB free')
mkdirSync(out)
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (const width of [1440, 700]) for (const delay of [0, 1000]) {
    const name = `${width}-${delay}-${mode}`
    const context = await browser.newContext({ viewport: { width, height: 1000 }, recordVideo: { dir: out } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    let retry = false
    let reread = false
    let releaseRefresh
    const refreshGate = new Promise(resolve => { releaseRefresh = resolve })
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
      else if (path === '/api/models/settings') json = { settings: { version: 1, locations: [], downloadLocation: null }, locations: [], revision: 'r1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] }
      else if (path === '/api/models/providers/huggingface') {
        if (reread) await refreshGate
        if (delay && !retry && !reread) await new Promise(resolve => setTimeout(resolve, delay))
        if ((mode === 'failure' || reread) && !retry) return route.fulfill({ status: 503, json: { error: 'Private provider failure' } })
        if (mode === 'permission') return route.fulfill({ status: 403, json: { error: 'Private access failure' } })
        json = { provider: 'huggingface', configured: mode === 'connected', ...(mode === 'expired' ? { expired: true } : {}) }
      } else if (path === '/api/models/downloads') json = { instance: 'proof', jobs: [] }
      else if (path === '/api/models/visibility') json = { hidden: [] }
      else if (path === '/api/templates') json = { templates: [] }
      await route.fulfill({ json })
    })
    await page.goto(url)
    await expect.poll(() => page.evaluate(() => !!window.__dinksterTest?.app.backends.get().length)).toBe(true)
    await page.evaluate(() => {
      const app = window.__dinksterTest.app
      app.storageOpenRequest.set({ id: app.backends.get()[0].id, hiddenModels: true })
      window.providerFrames = []
      window.stopProviderFrames = false
      const frame = () => {
        const answer = document.querySelector('[data-testid="model-provider"] .dinkster-page-load-answer')
        if (answer) window.providerFrames.push(answer.textContent)
        if (!window.stopProviderFrames) requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
    const provider = page.getByTestId('model-provider')
    await expect(provider).toBeVisible()
    if (delay) {
      await expect(provider.getByRole('status').filter({ hasText: /^Loading$/ })).toBeVisible()
      await expect(provider.getByRole('button', { name: 'Sign in with Hugging Face', exact: true })).toHaveCount(0)
      await page.screenshot({ path: `${out}/${name}-loading.png` })
    }
    if (mode === 'failure' || mode === 'permission') {
      await expect(provider.getByRole('alert')).toBeVisible()
      await expect(provider).not.toContainText('Private')
      await expect(provider.getByRole('button', { name: 'Sign in with Hugging Face', exact: true })).toHaveCount(0)
      await page.screenshot({ path: `${out}/${name}-failure.png` })
      if (mode === 'permission') await expect(provider.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0)
      else { retry = true; await provider.getByRole('button', { name: 'Try again', exact: true }).click() }
    }
    if (mode !== 'permission') {
      const status = mode === 'connected' ? 'Signed in on this engine.' : mode === 'expired' ? 'Sign-in expired.' : 'Not signed in on this engine.'
      await expect(provider).toContainText(status)
      await expect(provider.getByRole('button', { name: 'Sign in with Hugging Face', exact: true })).toBeEnabled()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      expect(await page.evaluate(() => new Set(window.providerFrames).size)).toBe(1)
      if (mode === 'connected' || mode === 'expired') await expect(provider.getByRole('button', { name: 'Forget sign-in', exact: true })).toBeVisible()
      await page.screenshot({ path: `${out}/${name}-settled.png` })
      await page.evaluate(() => { window.stopProviderFrames = true })
      if (mode === 'refresh') {
        await provider.getByRole('button', { name: 'Use an access token instead', exact: true }).click()
        const input = provider.locator('input[type="password"]')
        await input.fill('synthetic-private-canary')
        await input.evaluate(element => { window.providerInput = element })
        reread = true
        await provider.getByRole('button', { name: 'Refresh', exact: true }).click()
        await expect(input).toBeDisabled()
        await expect(input).toHaveValue('synthetic-private-canary')
        await expect(provider).toContainText(status)
        await expect(provider.getByRole('status').filter({ hasText: /^Loading$/ })).toHaveCount(0)
        releaseRefresh()
        await expect(provider.getByRole('alert')).toBeVisible()
        await expect(input).toHaveValue('synthetic-private-canary')
        expect(await input.evaluate(element => element === window.providerInput)).toBe(true)
        await expect(provider).not.toContainText('Private provider failure')
        await page.screenshot({ path: `${out}/${name}-retained-failure.png` })
        retry = true
        await provider.getByRole('button', { name: 'Try again', exact: true }).click()
        await expect(provider.getByRole('alert')).toHaveCount(0)
        await expect(input).toHaveCount(0)
      }
    }
    await page.waitForTimeout(350)
    await page.evaluate(() => { window.stopProviderFrames = true })
    expect(errors).toEqual([])
    const video = page.video()
    await context.close()
    results.push({ name, video: await video.path(), errors, distinctAnswers: mode === 'permission' ? 0 : 1 })
    writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2))
  }
} finally { await browser.close() }
