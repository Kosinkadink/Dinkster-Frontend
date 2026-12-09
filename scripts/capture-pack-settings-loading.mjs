import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const [url, destination, widthText = '1440', delayText = '1000', reducedMotion = 'no-preference'] = process.argv.slice(2)
if (!url || !destination) throw new Error('Usage: node scripts/capture-pack-settings-loading.mjs <app-url> <new-output-directory> [width] [delay-ms] [motion]')
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) {
  if (!process.env[key]) throw new Error(`${key} must name a lane-local directory`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('Capture requires CPU-only isolation')
const width = Number(widthText)
const delay = Number(delayText)
const out = resolve(destination)
mkdirSync(out)
const results = []
const browser = await chromium.launch({ args: ['--disable-gpu'] })
try {
  for (const state of ['ready', 'empty', 'failure', 'denied', 'three', 'mixed', 'all-denied']) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion, recordVideo: { dir: out } })
    const page = await context.newPage()
    let failed = state === 'failure' || state === 'denied' || state === 'all-denied'
    let middleFailed = true
    const several = ['three', 'mixed', 'all-denied'].includes(state)
    const packs = several ? ['first.pack', 'middle.pack', 'last.pack'] : ['render.pack']
    const reads = Object.fromEntries(packs.map((id) => [id, 0]))
    let values = { enabled: true, quality: 2 }
    const response = (packId) => ({
      packId, displayName: packId === 'render.pack' ? 'Render Pack' : packId.replace('.pack', ' pack'),
      schema: { type: 'object', additionalProperties: false, properties: state === 'empty' ? {} : {
        enabled: { type: 'boolean', title: 'Enable enhancement', description: 'Use the pack enhancement.', default: true },
        quality: { type: 'integer', title: 'Quality level', default: 2, minimum: 1, maximum: 5 },
      }, required: state === 'empty' ? [] : ['enabled', 'quality'] }, values: state === 'empty' ? {} : values,
    })
    await page.routeWebSocket('**/api/events*', () => {})
    await page.route('**/supervisor/**', (route) => route.fulfill({ status: 404, json: {} }))
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      let json = {}
      if (path === '/api/settings') json = { features: { templates: { enabled: true } }, categories: { granted: [], available: [] }, settings: {} }
      else if (path === '/api/nodes') json = { schemaVersion: 1, epoch: 1, dinkster: { version: 'loading-proof', schemaWire: 2 }, packs: Object.fromEntries(packs.map((id) => [id, { displayName: id === 'render.pack' ? 'Render Pack' : id.replace('.pack', ' pack'), settings: true }])), nodes: {} }
      else if (path.startsWith('/api/packs/') && path.endsWith('/settings')) {
        const packId = path.split('/')[3]
        if (route.request().method() === 'PUT') values = route.request().postDataJSON()
        else {
          reads[packId]++
          const wait = several ? packId === 'middle.pack' ? 1000 : 0 : delay
          if (wait) await new Promise((done) => setTimeout(done, wait))
        }
        const denied = state === 'denied' || state === 'all-denied' || (state === 'mixed' && packId === 'last.pack')
        if (failed || denied || (state === 'mixed' && packId === 'middle.pack' && middleFailed)) return route.fulfill({ status: denied ? 403 : 503, json: { error: 'Unavailable' } })
        json = response(packId)
      } else if (path === '/api/models/downloads') json = { instance: 'proof', jobs: [] }
      else if (path === '/api/templates') json = { templates: [] }
      return route.fulfill({ json })
    })
    await page.goto(url)
    await page.getByTestId('settings-button').click()
    const settings = page.getByRole('region', { name: 'Settings', exact: true })
    await page.evaluate(() => {
      window.packFrames = []
      window.stopPackFrames = false
      const frame = () => {
        const panels = [...document.querySelectorAll('[data-pack-id]')]
        if (panels.length) window.packFrames.push(panels.map((panel) => panel.dataset.packId + ':' + panel.textContent + '|' + [...panel.querySelectorAll('[aria-checked], input')].map((node) => node.getAttribute('aria-checked') ?? node.value).join(',')).join(';'))
        if (!window.stopPackFrames) requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
    await settings.getByRole('link', { name: 'Packs', exact: true }).click()
    if (delay || several) {
      await expect(settings.getByText('Loading pack settings...', { exact: true })).toBeVisible()
      await expect(settings.getByText('Loading pack settings...', { exact: true })).toHaveCount(1)
      await expect(settings.locator('[data-pack-id]')).toHaveCount(0)
      await expect(settings.locator('.dinkster-settings-section')).toHaveCount(0)
      await page.screenshot({ path: `${out}/${state}-loading.png` })
    }
    if (failed) {
      await expect(settings.getByRole('alert')).toContainText(state === 'failure' ? 'Could not load pack settings' : 'You do not have access to pack settings')
      await expect(settings.locator('[data-pack-id]')).toHaveCount(0)
      await expect(settings.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(state === 'failure' ? 1 : 0)
      if (state !== 'failure') await expect(settings.getByText('You do not have access to pack settings', { exact: true })).toHaveCount(1)
    } else if (several) {
      await expect(settings.locator('.dinkster-settings-section')).toHaveCount(3)
      await expect(settings.locator('[data-pack-id]')).toHaveCount(state === 'mixed' ? 1 : 3)
      await expect(settings.getByRole('switch')).toHaveCount(state === 'mixed' ? 1 : 3)
      if (state === 'mixed') {
        await expect(settings.getByText('You do not have access to pack settings', { exact: true })).toHaveCount(1)
        await expect(settings.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(1)
      }
    } else {
      await expect(settings.locator('[data-pack-id="render.pack"]')).toHaveCount(1)
      await expect(settings.getByRole('heading', { name: 'Render Pack', exact: true })).toBeVisible()
      await expect(settings.getByRole('switch')).toHaveCount(state === 'empty' ? 0 : 1)
      if (state === 'ready') await expect(settings.getByRole('spinbutton', { name: 'Quality level' })).toHaveValue('2')
      if (state === 'empty') await expect(settings.getByText('No settings', { exact: true })).toBeVisible()
    }
    await page.evaluate(() => document.fonts.ready)
    await settings.evaluate(async (node) => {
      await Promise.all(node.getAnimations({ subtree: true }).filter((animation) =>
        animation.effect?.target instanceof Element && animation.effect.target.matches('.dinkster-page-load-answer'),
      ).map((animation) => animation.finished))
    })
    await page.screenshot({ path: `${out}/${state}-answer.png` })
    await page.waitForTimeout(500)
    const frames = await page.evaluate(() => { window.stopPackFrames = true; return window.packFrames })
    if (failed) expect(frames).toHaveLength(0)
    else { expect(frames.length).toBeGreaterThan(0); expect([...new Set(frames)]).toHaveLength(1) }
    if (state === 'three') expect(frames.every((frame) => frame.includes('first.pack:') && frame.includes('middle.pack:') && frame.includes('last.pack:'))).toBe(true)
    if (state === 'mixed') {
      const first = settings.locator('[data-pack-id="first.pack"] input')
      await first.evaluate((node) => { window.firstPackInput = node })
      middleFailed = false
      await settings.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect(settings.locator('[data-pack-id]')).toHaveCount(2)
      expect(await first.evaluate((node) => node === window.firstPackInput)).toBe(true)
      expect(reads).toEqual({ 'first.pack': 1, 'middle.pack': 2, 'last.pack': 1 })
      await page.screenshot({ path: `${out}/mixed-retry.png` })
    }
    if (state === 'failure') {
      failed = false
      await settings.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect(settings.getByRole('spinbutton', { name: 'Quality level' })).toHaveValue('2')
      await page.screenshot({ path: `${out}/failure-retry.png` })
    }
    if (state === 'ready') {
      const input = settings.getByRole('spinbutton', { name: 'Quality level' })
      await input.evaluate((node) => { window.packInput = node })
      await input.fill('4')
      await input.press('Enter')
      await expect.poll(() => values.quality).toBe(4)
      await expect(input).toHaveValue('4')
      expect(await input.evaluate((node) => node === window.packInput)).toBe(true)
      await expect(input).toBeFocused()
    }
    expect(await settings.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
    await context.close()
    results.push({ state, width, delay, reducedMotion, firstAnswerStable: true, video: await page.video().path() })
    console.log(state, 'PASS')
  }
} finally {
  await browser.close()
  writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2))
}
