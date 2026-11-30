import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const [url, destination, widthText = '1440', delayText = '1000', reducedMotion = 'no-preference'] = process.argv.slice(2)
if (!url || !destination || !['no-preference', 'reduce'].includes(reducedMotion)) {
  throw new Error('Usage: node scripts/capture-storage-loading.mjs <app-url> <new-output-directory> [width] [response-delay-ms] [no-preference|reduce]')
}
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) {
  if (!process.env[key]) throw new Error(`${key} must name a lane-local directory`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('Capture requires CPU-only isolation')
const width = Number(widthText)
const delay = Number(delayText)
if (!Number.isInteger(width) || width < 1 || !Number.isFinite(delay) || delay < 0) throw new Error('Invalid width or delay')
const root = fileURLToPath(new URL('../', import.meta.url))
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const out = resolve(destination)
mkdirSync(out)
const result = {
  head: git('rev-parse', 'HEAD'), trackedPorcelain: git('status', '--porcelain'),
  scriptSha256: createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex'),
  url, width, delay, reducedMotion,
  substitutions: 'Production App/Settings with controlled model-settings, accounting and event responses. No live engine or CSS overrides.',
  cases: [],
}
const browser = await chromium.launch({ args: ['--disable-gpu'] })
try {
  for (const answer of ['ready', 'unavailable', 'failure']) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion, recordVideo: { dir: out } })
    const page = await context.newPage()
    let state = answer
    let bytes = 37
    let storageRequested = false
    let release
    let gate
    await page.routeWebSocket('**/api/events*', () => {})
    await page.route('**/supervisor/**', (route) => route.fulfill({ status: 404, json: {} }))
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      let json = {}
      if (path === '/api/settings') json = { features: { templates: { enabled: true } }, categories: { granted: [], available: [] }, settings: {} }
      else if (path === '/api/nodes') json = { schemaVersion: 1, epoch: 1, dinkster: { version: 'loading-proof', schemaWire: 2 }, packs: {}, nodes: {} }
      else if (path === '/api/models/settings') {
        if (delay) await new Promise((done) => setTimeout(done, delay))
        json = { settings: { version: 1, locations: [], downloadLocation: null, readFoldersWhileRunning: true }, locations: [], revision: 'r1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] }
      } else if (path === '/api/library/storage') {
        storageRequested = true
        if (gate) await gate
        if (delay) await new Promise((done) => setTimeout(done, delay))
        if (state === 'failure') return route.fulfill({ status: 503, json: { error: 'Accounting unavailable' } })
        json = { temporaryBytes: bytes, vaultBytes: 513, adoptedBytes: 299, reclaimableBytes: null,
          collectionEnabled: false, blocked: [], policyAvailable: state === 'ready', limitBytes: state === 'ready' ? 21474836480 : null }
      } else if (path === '/api/models/downloads') json = { instance: 'proof', jobs: [] }
      else if (path === '/api/templates') json = { templates: [] }
      return route.fulfill({ json })
    })
    await page.goto(url)
    await page.getByTestId('settings-button').click()
    const settings = page.getByRole('region', { name: 'Settings', exact: true })
    await page.evaluate(() => {
      window.storageFrames = []
      window.stopStorageFrames = false
      const frame = () => {
        const host = document.querySelector('[data-testid="library-storage-settings"]')
        const answer = host?.querySelector('.dinkster-page-load-answer')
        if (answer) window.storageFrames.push(answer.textContent + '|' + answer.querySelector('#library-storage-reading')?.getAttribute('aria-checked'))
        if (!window.stopStorageFrames) requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
    await settings.getByRole('link', { name: 'Storage', exact: true }).click()
    const panel = page.getByTestId('library-storage-settings')
    if (delay) {
      await expect(panel.getByText('Loading storage sizes...', { exact: true })).toBeVisible()
      await expect(panel.locator('[role="switch"], output')).toHaveCount(0)
      await settings.screenshot({ path: `${out}/${answer}-loading.png` })
    }
    const finishArrival = () => panel.locator('.dinkster-page-load-answer').evaluateAll(async (elements) => {
      await Promise.all(elements.flatMap((element) => element.getAnimations().map((animation) => animation.finished)))
    })
    if (answer === 'failure') await expect(panel.getByRole('alert')).toContainText('Could not load storage sizes')
    else {
      await expect(panel.locator('#library-storage-reading')).toBeChecked()
      await expect(panel.locator('#library-storage-temporaryBytes')).toHaveText('37 bytes')
      await finishArrival()
      if (reducedMotion === 'reduce') expect(await panel.locator('.dinkster-page-load-answer').evaluate((node) => getComputedStyle(node).animationName)).toBe('none')
    }
    await page.evaluate(() => document.fonts.ready)
    await settings.screenshot({ path: `${out}/${answer}-answer.png` })
    await page.waitForTimeout(1000)
    const frames = await page.evaluate(() => { window.stopStorageFrames = true; return window.storageFrames })
    if (answer !== 'failure') {
      expect(frames.length).toBeGreaterThan(0)
      expect([...new Set(frames)]).toHaveLength(1)
    } else expect(frames).toHaveLength(0)
    if (answer === 'failure') {
      state = 'ready'
      await panel.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect(panel.locator('#library-storage-temporaryBytes')).toHaveText('37 bytes')
      await finishArrival()
      await settings.screenshot({ path: `${out}/${answer}-retry.png` })
    } else if (answer === 'unavailable') {
      gate = new Promise((done) => { release = done })
      storageRequested = false
      await panel.getByRole('button', { name: 'Refresh', exact: true }).click()
      await expect.poll(() => storageRequested).toBe(true)
      const reading = panel.locator('#library-storage-reading')
      await reading.focus()
      await reading.evaluate((node) => { window.storageReadingNode = node })
      await expect(reading).toBeFocused()
      state = 'failure'
      release()
      await expect(panel.getByRole('alert')).toBeVisible()
      await expect(reading).toBeFocused()
      expect(await reading.evaluate((node) => node === window.storageReadingNode)).toBe(true)
      await expect(panel.locator('#library-storage-temporaryBytes')).toHaveText('37 bytes')
      await panel.getByRole('alert').scrollIntoViewIfNeeded()
      await settings.screenshot({ path: `${out}/${answer}-refresh-error.png` })
      await page.waitForTimeout(1000)
      gate = undefined
      state = 'unavailable'
      bytes = 83
      await panel.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect(panel.locator('#library-storage-temporaryBytes')).toHaveText('83 bytes')
      expect(await reading.evaluate((node) => node === window.storageReadingNode)).toBe(true)
      await settings.screenshot({ path: `${out}/${answer}-refresh-retry.png` })
    }
    expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
    await context.close()
    result.cases.push({ answer, frames: frames.length, firstAnswerStable: answer === 'failure' ? 'error, no content' : true, video: await page.video().path() })
    console.log(answer, 'PASS')
  }
} finally {
  await browser.close()
  writeFileSync(`${out}/results.json`, JSON.stringify(result, null, 2))
}
