import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const [url, destination, widthText = '1440', delayText = '1000', reducedMotion = 'no-preference'] = process.argv.slice(2)
if (!url || !destination || !['no-preference', 'reduce'].includes(reducedMotion)) {
  throw new Error('Usage: node scripts/capture-templates-loading.mjs <app-url> <new-output-directory> [width] [response-delay-ms] [no-preference|reduce]')
}
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) {
  if (!process.env[key]) throw new Error(`${key} must name a lane-local directory`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') {
  throw new Error('Capture requires CUDA_VISIBLE_DEVICES empty and DINKSTER_ACCELERATOR=cpu')
}
const width = Number(widthText)
const delay = Number(delayText)
if (!Number.isInteger(width) || width < 1 || !Number.isFinite(delay) || delay < 0) throw new Error('Invalid width or response delay')
const root = fileURLToPath(new URL('../', import.meta.url))
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const out = resolve(destination) + sep
mkdirSync(out)
const result = {
  head: git('rev-parse', 'HEAD'),
  trackedPorcelain: git('status', '--porcelain', '--untracked-files=no'),
  scriptSha256: createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex'),
  url, width, delay, reducedMotion,
  substitutions: 'Controlled catalog, model settings and event socket; production App and Templates. No live engine, CSS overrides or hardware claim.',
  cases: [],
}
const browser = await chromium.launch({ args: ['--disable-gpu'] })
try {
  for (const answer of ['populated', 'empty', 'failure']) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion, recordVideo: { dir: out } })
    const page = await context.newPage()
    let state = answer
    let notify = () => { throw new Error('Events socket unavailable') }
    await page.routeWebSocket('**/api/events*', (socket) => {
      notify = () => socket.send(JSON.stringify({ type: 'mounts_changed' }))
    })
    await page.route('**/supervisor/**', (route) => route.fulfill({ status: 404, json: {} }))
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      let json = {}
      if (path === '/api/settings') json = { features: { templates: { enabled: true } }, categories: { granted: [], available: [] }, settings: {} }
      else if (path === '/api/nodes') json = { schemaVersion: 1, epoch: 1, dinkster: { version: 'loading-proof', schemaWire: 2 }, packs: {}, nodes: {} }
      else if (path === '/api/templates') {
        if (delay) await new Promise((done) => setTimeout(done, delay))
        if (state === 'failure') return route.fulfill({ status: 503, json: { error: 'unavailable' } })
        json = { templates: state === 'empty' ? [] : [{ pack: 'demo', id: 'starter', name: 'Local image starter', family: 'SD 1.5', digest: 'sha256:test' }] }
      } else if (path === '/api/models/settings') {
        if (delay) await new Promise((done) => setTimeout(done, delay))
        json = { settings: { version: 1, locations: [], downloadLocation: null }, locations: [], revision: 'r1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] }
      } else if (path.startsWith('/api/packs/demo/templates/')) json = {
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'loading-proof', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'Starter', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 0 } }, view: { graphs: { g0: { nodes: {} } } },
      }
      else if (path === '/api/models/downloads') json = { instance: 'proof', jobs: [] }
      else if (path === '/api/assets/guess') json = { matches: [] }
      return route.fulfill({ json })
    })
    await page.route('**/index/templates*', (route) => route.fulfill({ json: { catalogVersion: 1, templates: [] } }))
    await page.goto(url)
    await page.evaluate(() => {
      const selector = '.dinkster-template-filter, .dinkster-template-caption, .dinkster-template-heading, .dinkster-template-fact, .dinkster-template-actions, .dinkster-templates-empty, [role="alert"]'
      const probe = { frames: [], stopped: false }
      window.templatesProbe = probe
      const frame = () => {
        const host = document.querySelector('[data-testid="templates-page"]')
        const text = host ? [...host.querySelectorAll(selector)].map((node) => node.textContent.trim()).join('|') : ''
        if (text) probe.frames.push(text)
        if (!probe.stopped) requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
    await page.getByRole('button', { name: 'start from a template' }).click()
    const gallery = page.getByTestId('templates-page')
    const search = gallery.getByRole('searchbox', { name: 'Search templates', exact: true })
    await expect(search).toBeVisible()
    if (delay) {
      await expect(gallery.getByText('Loading starter templates...', { exact: true })).toBeVisible()
      await expect(gallery.locator('.dinkster-template-filter, .dinkster-template-detail, .dinkster-skeleton')).toHaveCount(0)
      await gallery.screenshot({ path: `${out}${answer}-loading.png` })
    }
    if (answer === 'failure') await expect(gallery.getByRole('alert')).toBeVisible()
    else if (answer === 'empty') await expect(gallery.getByText('No templates yet. Packs you add can bring their own.', { exact: true })).toBeVisible()
    else await expect(gallery.getByRole('option', { name: /Local image starter/ })).toBeVisible()
    const finishArrival = () => gallery.locator('.dinkster-page-load-answer').evaluateAll(async (elements) => {
      await Promise.all(elements.flatMap((element) => element.getAnimations().map((animation) => animation.finished)))
    })
    await page.evaluate(() => document.fonts.ready)
    await finishArrival()
    if (reducedMotion === 'reduce') expect(await gallery.locator('.dinkster-page-load-answer').evaluateAll((elements) => elements.every((element) => getComputedStyle(element).animationName === 'none'))).toBe(true)
    await gallery.screenshot({ path: `${out}${answer}-answer.png` })
    const first = await gallery.innerText()
    await page.waitForTimeout(1000)
    await finishArrival()
    expect(await gallery.innerText()).toBe(first)
    const frames = await page.evaluate(() => { window.templatesProbe.stopped = true; return window.templatesProbe.frames })
    expect(frames.length).toBeGreaterThan(0)
    expect(frames[0]).toBe(frames.at(-1))
    if (answer === 'failure') {
      state = 'populated'
      await gallery.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect(gallery.getByRole('option', { name: /Local image starter/ })).toBeVisible()
      await expect(gallery.getByRole('alert')).toHaveCount(0)
      await finishArrival()
      await gallery.screenshot({ path: `${out}${answer}-retry.png` })
    } else if (answer === 'populated') {
      await search.focus()
      state = 'failure'
      notify()
      await expect(gallery.getByRole('option', { name: /Local image starter/ })).toBeVisible()
      await expect(search).toBeFocused()
      await expect(gallery.getByRole('alert')).toBeVisible()
      await expect(gallery.getByRole('option', { name: /Local image starter/ })).toBeVisible()
      await gallery.screenshot({ path: `${out}${answer}-refresh-error.png` })
    }
    expect(await gallery.locator('.dinkster-page-load').evaluate((host) => host.scrollWidth <= host.clientWidth)).toBe(true)
    await context.close()
    result.cases.push({ answer, video: await page.video().path(), answerTextStableAfterArrival: true, firstPaintEqualsSettled: true })
    console.log(answer, 'PASS')
  }
} finally {
  await browser.close()
  writeFileSync(`${out}results.json`, JSON.stringify(result, null, 2))
}
