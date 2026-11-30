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
  for (const state of ['ready', 'empty', 'failure', 'denied']) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion, recordVideo: { dir: out } })
    const page = await context.newPage()
    let failed = state === 'failure' || state === 'denied'
    let values = { enabled: true, quality: 2 }
    const response = () => ({
      packId: 'render.pack', displayName: 'Render Pack',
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
      else if (path === '/api/nodes') json = { schemaVersion: 1, epoch: 1, dinkster: { version: 'loading-proof', schemaWire: 2 }, packs: { 'render.pack': { displayName: 'Render Pack', settings: true } }, nodes: {} }
      else if (path === '/api/packs/render.pack/settings') {
        if (route.request().method() === 'PUT') values = route.request().postDataJSON()
        else if (delay) await new Promise((done) => setTimeout(done, delay))
        if (failed) return route.fulfill({ status: state === 'denied' ? 403 : 503, json: { error: 'Unavailable' } })
        json = response()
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
        const panel = document.querySelector('[data-pack-id="render.pack"]')
        if (panel) window.packFrames.push(panel.textContent + '|' + [...panel.querySelectorAll('[aria-checked], input')].map((node) => node.getAttribute('aria-checked') ?? node.value).join(','))
        if (!window.stopPackFrames) requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
    await settings.getByRole('link', { name: 'Packs', exact: true }).click()
    if (delay) {
      await expect(settings.getByText('Loading pack settings...', { exact: true })).toBeVisible()
      await expect(settings.locator('[data-pack-id]')).toHaveCount(0)
      await settings.screenshot({ path: `${out}/${state}-loading.png` })
    }
    if (failed) {
      await expect(settings.getByRole('alert')).toContainText('Could not load pack settings')
      await expect(settings.locator('[data-pack-id]')).toHaveCount(0)
      await expect(settings.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(state === 'denied' ? 0 : 1)
    } else {
      await expect(settings.locator('[data-pack-id="render.pack"]')).toHaveCount(1)
      await expect(settings.getByRole('heading', { name: 'Render Pack', exact: true })).toBeVisible()
      await expect(settings.getByRole('switch')).toHaveCount(state === 'empty' ? 0 : 1)
      if (state === 'ready') await expect(settings.getByRole('spinbutton', { name: 'Quality level' })).toHaveValue('2')
    }
    await page.evaluate(() => document.fonts.ready)
    await settings.screenshot({ path: `${out}/${state}-answer.png` })
    await page.waitForTimeout(500)
    const frames = await page.evaluate(() => { window.stopPackFrames = true; return window.packFrames })
    if (failed) expect(frames).toHaveLength(0)
    else { expect(frames.length).toBeGreaterThan(0); expect([...new Set(frames)]).toHaveLength(1) }
    if (state === 'failure') {
      failed = false
      await settings.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect(settings.getByRole('spinbutton', { name: 'Quality level' })).toHaveValue('2')
      await settings.screenshot({ path: `${out}/failure-retry.png` })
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
