import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, writeFileSync, statfsSync } from 'node:fs'

const [url, out, mode = 'connected'] = process.argv.slice(2)
if (!url || !out || !['connected', 'disconnected', 'expired', 'failure', 'permission', 'refresh', 'before', 'downloads', 'downloads-connected', 'downloads-expired', 'downloads-failure', 'downloads-permission'].includes(mode)) throw new Error('Usage: node scripts/capture-model-provider-loading.mjs <test-mode-app-url> <new-output-directory> [connected|disconnected|expired|failure|permission|refresh|before|downloads[-connected|-expired|-failure|-permission]]')
const downloads = mode.startsWith('downloads')
const outcome = mode.replace('downloads-', '')
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) if (!process.env[key]) throw new Error(`${key} must name lane-local state`)
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('CPU isolation required')
const disk = statfsSync(out.substring(0, out.lastIndexOf('/')))
if (disk.bavail * disk.bsize < 10 * 1024 ** 3) throw new Error('Capture needs at least 10 GB free')
mkdirSync(out)
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (const width of [1440, 700]) for (const delay of mode === 'before' ? [1000] : [0, 1000]) {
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
        if ((outcome === 'failure' || reread) && !retry) return route.fulfill({ status: 503, json: { error: 'Private provider failure' } })
        if (outcome === 'permission') return route.fulfill({ status: 403, json: { error: 'Private access failure' } })
        json = { provider: 'huggingface', configured: outcome === 'connected' || mode === 'before', ...(outcome === 'expired' ? { expired: true } : {}) }
      } else if (path === '/api/models/downloads') json = { instance: 'proof', jobs: [] }
      else if (path === '/api/models/visibility') json = { hidden: [] }
      else if (path === '/api/templates') json = { templates: [] }
      await route.fulfill({ json })
    })
    await page.goto(url)
    await expect.poll(() => page.evaluate(() => !!window.__dinksterTest?.app.backends.get().length)).toBe(true)
    await page.evaluate((downloads) => {
      const app = window.__dinksterTest.app
      const backend = app.backends.get()[0]
      if (downloads) app.assetConsent.set({
        assets: [], busy: false, workflowTitle: 'Provider loading check',
        providerConnection: backend.connection, providerBackendUrl: backend.baseUrl,
        models: [
          { requirement: { name: 'Needs sign-in', kind: 'model/checkpoint' }, pending: false, plan: { status: 'credential-required', provider: 'huggingface' } },
          { requirement: { name: 'Already available', kind: 'model/checkpoint' }, pending: false, plan: { status: 'local' } },
        ],
      })
      else app.storageOpenRequest.set({ id: backend.id, hiddenModels: true })
      window.providerFrames = []
      window.settingsPositions = []
      window.stopProviderFrames = false
      const frame = () => {
        const answer = document.querySelector('[data-testid="model-provider"] .dinkster-page-load-answer')
        if (answer) window.providerFrames.push(answer.textContent)
        const provider = document.querySelector('[data-testid="model-provider"]')
        const form = document.querySelector('[data-testid="model-settings"] form')
        if (provider && form) window.settingsPositions.push(form.offsetTop - provider.offsetTop)
        if (!window.stopProviderFrames) requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    }, downloads)
    const provider = page.getByTestId('model-provider')
    const settings = page.getByTestId('model-settings')
    if (downloads) {
      const dialog = page.getByRole('dialog')
      await dialog.getByRole('button', { name: 'Sign in', exact: true }).click()
      await page.evaluate(() => {
        window.downloadPositions = []
        const sample = () => {
          const rows = document.querySelectorAll('.dinkster-model-download-row')
          const provider = document.querySelector('[data-testid="model-provider"]')
          if (rows[1] && provider?.querySelector('.dinkster-page-load-loading, .dinkster-page-load-answer, [role="alert"]')) window.downloadPositions.push({ row: rows[1].getBoundingClientRect().top, dialog: document.querySelector('dialog, [role="dialog"]').getBoundingClientRect().top })
          if (!window.stopProviderFrames) requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      })
      if (delay) {
        await expect(provider.getByRole('status').filter({ hasText: /^Loading$/ })).toBeVisible()
        await expect(provider.getByRole('button', { name: 'Sign in with Hugging Face', exact: true })).toHaveCount(0)
        await page.screenshot({ path: `${out}/${name}-loading.png` })
      }
      const failed = outcome === 'failure' || outcome === 'permission'
      if (failed) {
        await expect(provider.getByRole('alert')).toBeVisible()
        await expect(provider).not.toContainText('Private')
        await expect(provider.getByRole('button', { name: 'Sign in with Hugging Face', exact: true })).toHaveCount(0)
        await expect(provider.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(outcome === 'failure' ? 1 : 0)
      } else {
        await expect(provider).toContainText(outcome === 'connected' ? 'Signed in on this engine.' : outcome === 'expired' ? 'Sign-in expired.' : 'Not signed in on this engine.')
        await expect(provider.getByRole('button', { name: 'Sign in with Hugging Face', exact: true })).toBeEnabled()
      }
      await page.waitForTimeout(350)
      await page.screenshot({ path: `${out}/${name}-settled.png` })
      const positions = await page.evaluate(() => { window.stopProviderFrames = true; return window.downloadPositions })
      expect(errors).toEqual([])
      const wrapped = !failed && (outcome === 'connected' || outcome === 'expired') && width === 700
      if (wrapped) {
        expect(await provider.getByRole('button', { name: 'Forget sign-in', exact: true }).evaluate(element => element.offsetTop > element.parentElement.firstElementChild.offsetTop)).toBe(true)
      } else if (!failed) {
        expect([...new Set(positions.map(position => position.row))]).toEqual([positions[0]?.row])
        expect([...new Set(positions.map(position => position.dialog))]).toEqual([positions[0]?.dialog])
      }
      const video = page.video()
      await context.close()
      results.push({ name, video: await video.path(), errors, layoutPositions: positions })
      writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2))
      continue
    }
    if (mode === 'before') {
      await expect(provider.getByRole('button', { name: 'Sign in with Hugging Face', exact: true })).toBeVisible()
      await expect(provider).not.toContainText('Signed in on this engine.')
      await expect(provider.getByRole('button', { name: 'Forget sign-in', exact: true })).toHaveCount(0)
      await provider.evaluate(element => {
        for (let parent = element.parentElement; parent; parent = parent.parentElement) parent.scrollTop = 0
      })
      await page.screenshot({ path: `${out}/${name}-premature-actions.png` })
    } else if (delay) {
      await expect(settings.getByRole('status').filter({ hasText: /^Loading folders\.\.\.$/ })).toBeVisible()
      await expect(provider).toHaveCount(0)
      await expect(settings.locator('form')).toHaveCount(0)
      await expect(provider.getByRole('button', { name: 'Sign in with Hugging Face', exact: true })).toHaveCount(0)
      await page.screenshot({ path: `${out}/${name}-loading.png` })
    }
    if (mode === 'failure' || mode === 'permission') {
      await expect(provider.getByRole('alert')).toBeVisible()
      await expect(provider).not.toContainText('Private')
      await expect(provider.getByRole('button', { name: 'Sign in with Hugging Face', exact: true })).toHaveCount(0)
      await provider.evaluate(element => {
        for (let parent = element.parentElement; parent; parent = parent.parentElement) parent.scrollTop = 0
      })
      await page.screenshot({ path: `${out}/${name}-failure.png` })
      if (mode === 'permission') await expect(provider.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0)
      else { retry = true; await provider.getByRole('button', { name: 'Try again', exact: true }).click() }
    }
    if (mode !== 'permission') {
      const status = mode === 'connected' || mode === 'before' ? 'Signed in on this engine.' : mode === 'expired' ? 'Sign-in expired.' : 'Not signed in on this engine.'
      await expect(provider).toContainText(status)
      await expect(provider.getByRole('button', { name: 'Sign in with Hugging Face', exact: true })).toBeEnabled()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      if (mode !== 'before') expect(await page.evaluate(() => new Set(window.providerFrames).size)).toBe(1)
      if (!['before', 'failure'].includes(mode)) expect(await page.evaluate(() => [...new Set(window.settingsPositions)])).toHaveLength(1)
      if (mode === 'connected' || mode === 'expired' || mode === 'before') await expect(provider.getByRole('button', { name: 'Forget sign-in', exact: true })).toBeVisible()
      await provider.evaluate(element => {
        for (let parent = element.parentElement; parent; parent = parent.parentElement) parent.scrollTop = 0
      })
      await page.screenshot({ path: `${out}/${name}-settled.png` })
      await page.evaluate(() => { window.stopProviderFrames = true })
      if (mode === 'refresh') {
        await provider.getByRole('button', { name: 'Use an access token instead', exact: true }).click()
        const input = provider.locator('input[type="password"]')
        await input.fill('synthetic-private-canary')
        await input.evaluate(element => { window.providerInput = element })
        await settings.getByRole('button', { name: 'Refresh folders', exact: true }).click()
        await expect(settings.locator('.dinkster-page-load').first()).toHaveAttribute('aria-busy', 'false')
        await expect(input).toHaveValue('synthetic-private-canary')
        expect(await input.evaluate(element => element === window.providerInput)).toBe(true)
        reread = true
        await provider.getByRole('button', { name: 'Check sign-in status', exact: true }).click()
        await expect(input).toBeDisabled()
        await expect(input).toHaveValue('synthetic-private-canary')
        await expect(provider).toContainText(status)
        await expect(provider.getByRole('status').filter({ hasText: /^Loading$/ })).toHaveCount(0)
        releaseRefresh()
        await expect(provider.getByRole('alert')).toBeVisible()
        await expect(input).toHaveValue('synthetic-private-canary')
        expect(await input.evaluate(element => element === window.providerInput)).toBe(true)
        await expect(provider).not.toContainText('Private provider failure')
        await provider.evaluate(element => {
          for (let parent = element.parentElement; parent; parent = parent.parentElement) parent.scrollTop = 0
        })
        await page.screenshot({ path: `${out}/${name}-retained-failure.png` })
        retry = true
        await provider.getByRole('button', { name: 'Try again', exact: true }).click()
        await expect(provider.getByRole('alert')).toHaveCount(0)
        await expect(input).toHaveCount(0)
      }
      await settings.getByRole('button', { name: 'Add model folder', exact: true }).scrollIntoViewIfNeeded()
      await page.screenshot({ path: `${out}/${name}-folder-tail.png` })
    }
    await page.waitForTimeout(350)
    await page.evaluate(() => { window.stopProviderFrames = true })
    expect(errors).toEqual([])
    const video = page.video()
    await context.close()
    results.push({ name, video: await video.path(), errors, distinctAnswers: mode === 'before' || mode === 'permission' ? undefined : 1 })
    writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2))
  }
} finally { await browser.close() }
