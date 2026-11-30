import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'

const [url, out, widthText = '1440', delayText = '1000', reducedMotion = 'no-preference'] = process.argv.slice(2)
if (!url || !out) throw new Error('Usage: node scripts/capture-runtime-settings-loading.mjs <url> <new-output-directory> [width] [delay-ms] [motion]')
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) {
  if (!process.env[key]) throw new Error(`${key} must name a lane-local directory`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('Capture requires CPU-only isolation')
const wait = Number(delayText)
mkdirSync(out)
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (const [state, delay] of [['ready', 0], ['delayed', wait], ['agent-delayed', wait], ['empty', wait], ['failure', wait], ['denied', wait]]) {
    const context = await browser.newContext({ viewport: { width: Number(widthText), height: 900 }, reducedMotion, recordVideo: { dir: out } })
    const page = await context.newPage()
    let active = false
    let failed = state === 'failure' || state === 'denied'
    await page.routeWebSocket('**/api/events*', () => {})
    await page.route('**/supervisor/**', (route) => route.fulfill({ status: 404, json: {} }))
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      let json = {}
      if (path === '/api/settings') {
        if (active && delay && state !== 'agent-delayed') await new Promise((resolve) => setTimeout(resolve, delay))
        if (active && failed) return route.fulfill({ status: state === 'denied' ? 403 : 503, json: {} })
        json = { features: { templates: { enabled: true } }, categories: { granted: ['jobs'], available: state === 'empty' ? [] : ['jobs'] }, settings: state === 'empty' ? {} : { jobs: { value: { maxRunningJobs: 3 }, default: { maxRunningJobs: 1 }, writable: true, source: 'persisted', mutability: 'live', persistence: { available: true, persisted: true } } } }
      } else if (path === '/api/nodes') json = { schemaVersion: 1, epoch: 1, dinkster: { version: 'loading-proof', schemaWire: 2 }, packs: {}, nodes: {} }
      else if (path === '/api/principals') {
        if (active && state === 'agent-delayed') await new Promise((resolve) => setTimeout(resolve, delay))
        json = [{ principalId: 'local', kind: 'human', self: true, local: true, scopes: ['shared'], categories: { edit: true } }]
      }
      else if (path === '/api/models/downloads') json = { instance: 'proof', jobs: [] }
      else if (path === '/api/templates') json = { templates: [] }
      return route.fulfill({ json })
    })
    await page.goto(url)
    await page.getByTestId('settings-button').click()
    active = true
    await page.evaluate(() => {
      window.answerFrames = []
      window.stopFrames = false
      const sample = () => {
        const runtime = document.querySelector('[data-testid="runtime-settings"]')
        const agent = document.querySelector('[data-testid="agent-permissions"]')
        if (runtime?.textContent || agent?.textContent) window.answerFrames.push({ runtime: runtime?.textContent ?? '', agent: agent?.textContent ?? '', values: [...(runtime?.querySelectorAll('input') ?? [])].map((node) => node.value) })
        if (!window.stopFrames) requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
    await page.getByRole('region', { name: 'Settings', exact: true }).getByRole('link', { name: 'This engine', exact: true }).click()
    const panel = page.getByTestId('runtime-settings')
    if (delay) {
      await expect(page.getByText('Loading engine settings...', { exact: true })).toBeVisible()
      await expect(panel).toHaveCount(0)
      await expect(page.getByTestId('agent-permissions')).toHaveCount(0)
      await page.screenshot({ path: `${out}/${state}-loading.png` })
    }
    if (failed) {
      await expect(panel.getByRole('alert')).toContainText(state === 'denied' ? 'You do not have access to engine settings' : 'Could not load engine settings')
      await expect(panel.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(state === 'denied' ? 0 : 1)
    } else if (state === 'empty') {
      await expect(panel.locator('[aria-busy]')).toHaveAttribute('aria-busy', 'false')
      await expect(panel).toHaveText('')
      expect(await page.getByTestId('agent-permissions').evaluate((node) => getComputedStyle(node).borderTopWidth)).toBe('0px')
    } else {
      await expect(panel.getByRole('spinbutton', { name: 'Maximum running jobs' })).toHaveValue('3')
    }
    await panel.evaluate(async (node) => { await Promise.all(node.getAnimations({ subtree: true }).map((animation) => animation.finished)) })
    await page.screenshot({ path: `${out}/${state}.png` })
    const frames = await page.evaluate(() => { window.stopFrames = true; return window.answerFrames })
    if (state !== 'empty') for (const frame of frames) {
      expect(frame.runtime).toBeTruthy()
      expect(frame.agent).toContain('Agent permissions')
      expect(frame).toEqual(frames.at(-1))
    }
    if (state === 'failure') {
      // Leave the answered failure readable in the demonstration before retrying.
      await page.waitForTimeout(600)
      failed = false
      await page.getByTestId('agent-permissions').evaluate((node) => { window.agentBeforeRetry = node })
      const before = await page.getByTestId('agent-permissions').boundingBox()
      const failureBox = await panel.locator('.dinkster-engine-settings-failure').boundingBox()
      await panel.getByRole('button', { name: 'Try again', exact: true }).click()
      if (delay) {
        await expect(panel.getByRole('status')).toHaveText('Loading engine settings...')
        expect(await panel.locator('.dinkster-engine-settings-failure').boundingBox()).toEqual(failureBox)
        expect(await page.getByTestId('agent-permissions').boundingBox()).toEqual(before)
        await page.screenshot({ path: `${out}/${state}-retrying.png` })
      }
      await expect(panel.getByRole('spinbutton', { name: 'Maximum running jobs' })).toHaveValue('3')
      expect(await page.getByTestId('agent-permissions').evaluate((node) => node === window.agentBeforeRetry)).toBe(true)
      await panel.evaluate(async (node) => { await Promise.all(node.getAnimations({ subtree: true }).map((animation) => animation.finished)) })
      await page.screenshot({ path: `${out}/${state}-retry.png` })
      await page.waitForTimeout(600)
    }
    results.push({ state, delay, frames, video: await page.video().path() })
    await context.close()
  }
} finally {
  await browser.close()
  writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2))
}
