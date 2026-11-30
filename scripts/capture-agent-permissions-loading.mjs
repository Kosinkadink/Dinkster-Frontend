import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const [url, destination, widthText = '1440', delayText = '1000', reducedMotion = 'no-preference'] = process.argv.slice(2)
if (!url || !destination || !['no-preference', 'reduce'].includes(reducedMotion)) {
  throw new Error('Usage: node scripts/capture-agent-permissions-loading.mjs <app-url> <new-output-directory> [width] [response-delay-ms] [no-preference|reduce]')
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
  substitutions: 'Production App/Settings with controlled principals, delegations, empty runtime settings and event responses. No live engine or CSS overrides.',
  cases: [],
}
const browser = await chromium.launch({ args: ['--disable-gpu'] })
try {
  for (const answer of ['ready', 'empty', 'local', 'failure', 'denied']) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion, recordVideo: { dir: out } })
    const page = await context.newPage()
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    let state = answer
    let delegationName = 'Existing agent'
    let refreshRequested = false
    let release
    let gate
    await page.routeWebSocket('**/api/events*', () => {})
    await page.route('**/supervisor/**', (route) => route.fulfill({ status: 404, json: {} }))
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      let json = {}
      if (path === '/api/settings') json = { features: { templates: { enabled: true } }, categories: { granted: [], available: [] }, settings: {} }
      else if (path === '/api/nodes') json = { schemaVersion: 1, epoch: 1, dinkster: { version: 'loading-proof', schemaWire: 2 }, packs: {}, nodes: {} }
      else if (path === '/api/principals') {
        if (answer === 'local' && delay) await new Promise((done) => setTimeout(done, delay))
        json = [{ principalId: answer === 'local' ? 'local' : 'user-one', kind: 'human', self: true, local: answer === 'local', scopes: ['shared'], categories: { edit: true, execute: false } }]
      } else if (path === '/api/auth/delegations') {
        if (route.request().method() === 'POST') return route.fulfill({ json: { token: 'capture-only-not-a-credential', id: 'created' } })
        refreshRequested = true
        if (gate) await gate
        if (delay) await new Promise((done) => setTimeout(done, delay))
        if (state === 'failure') return route.fulfill({ status: 503, json: { error: 'Delegations unavailable' } })
        if (state === 'denied') return route.fulfill({ status: 403, json: { error: 'Access denied' } })
        json = state === 'empty' ? [] : [{ id: 'one', displayName: delegationName, kind: 'agent', scope: 'shared', sessionId: null }]
      } else if (path === '/api/models/downloads') json = { instance: 'proof', jobs: [] }
      else if (path === '/api/templates') json = { templates: [] }
      else if (path === '/api/runtime/settings') json = { sections: [] }
      return route.fulfill({ json })
    })
    await page.goto(url)
    await page.getByTestId('settings-button').click()
    const settings = page.getByRole('region', { name: 'Settings', exact: true })
    await page.evaluate(() => {
      window.permissionFrames = []
      window.stopPermissionFrames = false
      const frame = () => {
        const panel = document.querySelector('[data-testid="agent-permissions"]')
        if (panel) window.permissionFrames.push(panel.textContent + '|' + [...panel.querySelectorAll('[aria-checked]')].map((node) => node.getAttribute('aria-checked')).join(','))
        if (!window.stopPermissionFrames) requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
    await settings.getByRole('link', { name: 'This engine', exact: true }).click()
    const panel = settings.getByTestId('agent-permissions')
    if (delay) {
      await expect(settings.getByText('Loading agent permissions...', { exact: true })).toBeVisible()
      await expect(panel).toHaveCount(0)
      await settings.screenshot({ path: `${out}/${answer}-loading.png` })
    }
    if (answer === 'failure' || answer === 'denied') {
      await expect(settings.getByRole('alert')).toContainText(answer === 'denied'
        ? 'You do not have access to agent permissions.' : 'Could not load agent permissions')
      await expect(panel).toHaveCount(0)
      if (answer === 'denied') await expect(settings.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0)
    } else {
      await expect(panel).toBeVisible()
      await expect(panel.locator('[data-category="edit"]')).toBeChecked()
      if (answer === 'ready') await expect(panel.getByText('Existing agent', { exact: true })).toBeVisible()
      else await expect(panel.getByTestId('delegation')).toHaveCount(0)
      if (answer === 'local') await expect(panel.getByTestId('connect-agent')).toHaveCount(0)
      const arrival = panel.locator('..')
      await arrival.evaluate(async (element) => { await Promise.all(element.getAnimations().map((animation) => animation.finished)) })
      if (reducedMotion === 'reduce') expect(await arrival.evaluate((element) => getComputedStyle(element).animationName)).toBe('none')
    }
    await page.evaluate(() => document.fonts.ready)
    await settings.screenshot({ path: `${out}/${answer}-answer.png` })
    await page.waitForTimeout(1000)
    const frames = await page.evaluate(() => { window.stopPermissionFrames = true; return window.permissionFrames })
    if (answer === 'failure' || answer === 'denied') expect(frames).toHaveLength(0)
    else {
      expect(frames.length).toBeGreaterThan(0)
      expect([...new Set(frames)]).toHaveLength(1)
    }
    if (answer === 'failure') {
      state = 'ready'
      await settings.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect(panel.getByText('Existing agent', { exact: true })).toBeVisible()
      await settings.screenshot({ path: `${out}/${answer}-retry.png` })
    } else if (answer === 'ready') {
      const name = panel.locator('#delegate-name')
      await name.fill('Keep my draft')
      await name.evaluate((node) => { window.permissionNameNode = node })
      gate = new Promise((done) => { release = done })
      refreshRequested = false
      await panel.getByRole('button', { name: 'Create delegation', exact: true }).click()
      await expect.poll(() => refreshRequested).toBe(true)
      await name.focus()
      state = 'failure'
      release()
      await expect(settings.getByRole('alert')).toContainText('Could not load agent permissions')
      await expect(name).toBeFocused()
      await expect(name).toHaveValue('Keep my draft')
      expect(await name.evaluate((node) => node === window.permissionNameNode)).toBe(true)
      await expect(panel.getByText('Existing agent', { exact: true })).toBeVisible()
      await settings.screenshot({ path: `${out}/${answer}-refresh-error.png` })
      await panel.getByTestId('agent-permissions-row').last().scrollIntoViewIfNeeded()
      await expect(panel.getByText('Existing agent', { exact: true })).toBeVisible()
      await settings.screenshot({ path: `${out}/${answer}-refresh-error-lower.png` })
      await page.waitForTimeout(1000)
      gate = undefined
      state = 'ready'
      delegationName = 'Updated agent'
      await settings.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect(panel.getByText('Updated agent', { exact: true })).toBeVisible()
      await expect(name).toHaveValue('Keep my draft')
      expect(await name.evaluate((node) => node === window.permissionNameNode)).toBe(true)
      await settings.screenshot({ path: `${out}/${answer}-refresh-retry.png` })
    }
    expect(await settings.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
    expect(pageErrors).toEqual([])
    await context.close()
    result.cases.push({ answer, frames: frames.length, firstAnswerStable: answer === 'failure' || answer === 'denied' ? 'error, no content' : true, video: await page.video().path() })
    console.log(answer, 'PASS')
  }
} finally {
  await browser.close()
  writeFileSync(`${out}/results.json`, JSON.stringify(result, null, 2))
}
