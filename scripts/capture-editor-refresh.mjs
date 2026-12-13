import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from '../packages/e2e/node_modules/@playwright/test/index.mjs'

const [url, directory, count = '5'] = process.argv.slice(2)
const delayedPath = process.env.REFRESH_DELAY_PATH
const delayMs = Number(process.env.REFRESH_DELAY_MS ?? 0)
if (!url || !directory) throw new Error('Usage: node scripts/capture-editor-refresh.mjs <url> <new-output-directory> [count]')
for (const key of ['DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR', 'PLAYWRIGHT_BROWSERS_PATH']) {
  if (!process.env[key]) throw new Error(`${key} must name lane-local state`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('Capture requires CPU-only isolation')
const out = resolve(directory)
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (let run = 0; run < Number(count); run++) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: out } })
    await context.addInitScript(() => {
      window.refreshFrames = []
      const visible = (selector) => {
        const node = document.querySelector(selector)
        if (!node || node.getBoundingClientRect().width === 0) return false
        let opacity = 1
        for (let part = node; part; part = part.parentElement) {
          const style = getComputedStyle(part)
          if (style.display === 'none' || style.visibility === 'hidden') return false
          opacity *= Number(style.opacity)
        }
        const cover = document.querySelector('.app-shell-covered')
        return opacity > 0.01 && !(cover && Number(getComputedStyle(cover).opacity) > 0.99)
      }
      const sample = () => {
        window.refreshFrames.push({
          time: performance.now(),
          boot: visible('.boot-indicator'),
          toolbar: visible('.dinkster-window-toolbar-host'),
          icons: visible('nav.left-sidebar'),
          canvas: visible('.canvas-pane'),
          panel: visible('.dock-panel, .rail'),
          workflow: visible('[data-testid="graph-canvas"]'),
          name: visible('.dinkster-project-name'),
        })
        if (performance.now() < 20000) requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    const savedWorkflow = process.env.REFRESH_SAVE_WORKFLOW === '1'
    await page.goto(savedWorkflow ? new URL('/', url).href : url)
    if (savedWorkflow) {
      await page.getByTestId('projects-page').waitFor({ timeout: 60000 })
      const recovery = await page.evaluate(async (project) => {
        const lineage = crypto.randomUUID()
        const graph = crypto.randomUUID()
        const doc = {
          format: 'dinkster-workflow', formatVersion: 1, lineage, root: graph,
          meta: { description: 'Refresh recovery measurement' },
          graphs: { [graph]: { id: graph, name: 'Saved contents', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
          view: { graphs: { [graph]: { nodes: {} } } },
        }
        const upload = await fetch('/api/assets', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: JSON.stringify(doc) })
        if (!upload.ok) throw new Error(`Asset setup failed: ${upload.status}`)
        const { digest } = await upload.json()
        const saved = await fetch('/api/library', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
          scope: 'local', project, name: `Refresh recovery ${lineage}`, digest, mediaType: 'application/x-dinkster-workflow+json', labels: [],
        }) })
        if (!saved.ok) throw new Error(`Library setup failed: ${saved.status}`)
        const record = await saved.json()
        const person = (await (await fetch('/api/principals')).json()).find((entry) => entry.self).principalId
        const key = person !== 'local' ? `dinkster.person.${encodeURIComponent(person)}.p.${project}.openTabs`
          : project === 'default' ? 'dinkster.openTabs' : `dinkster.p.${project}.openTabs`
        return { key, value: JSON.stringify({ v: 1, active: lineage, tabs: [{
          title: record.name, doc, unsaved: false, library: { recordId: record.id, revision: record.revision, baseUrl: '' },
        }] }) }
      }, new URL(url).searchParams.get('dinksterProject'))
      await context.addInitScript(({ key, value }) => localStorage.setItem(key, value), recovery)
      await page.goto(url)
    }
    await page.locator('.canvas-pane').waitFor({ timeout: 60000 })
    await page.locator('.dinkster-project-name').waitFor({ timeout: 30000 })
    await page.locator('[data-testid="graph-canvas"]').waitFor({ timeout: 60000 })
    const held = []
    if (delayedPath) await page.route(`**${delayedPath}*`, async (route) => {
      const response = await route.fetch()
      held.push(route.request().url())
      await new Promise((done) => setTimeout(done, delayMs))
      await route.fulfill({ response })
    })
    const homeDelayMs = Number(process.env.REFRESH_HOME_DELAY_MS ?? 0)
    if (homeDelayMs) await page.route('**/supervisor/status', async (route) => {
      const response = await route.fetch()
      await new Promise((done) => setTimeout(done, homeDelayMs))
      await route.fulfill({ response })
    })
    await page.reload()
    await page.waitForFunction(() => window.refreshFrames?.some((frame) => frame.toolbar), { timeout: 30000 })
    const geometry = async () => page.evaluate(() => Object.fromEntries(['.canvas-pane', 'nav.left-sidebar', '[data-testid="navigation-back"]', '.dinkster-window-toolbar-host'].map((selector) => {
      const box = document.querySelector(selector)?.getBoundingClientRect()
      return [selector, box && { x: box.x, y: box.y, width: box.width, height: box.height }]
    })))
    const firstGeometry = await geometry()
    await page.screenshot({ path: `${out}/refresh-${run}-first.png` })
    await page.waitForFunction(() => window.refreshFrames?.some((frame) => frame.workflow && frame.name), { timeout: 30000 })
    await page.waitForTimeout(700)
    await page.screenshot({ path: `${out}/refresh-${run}-settled.png` })
    const frames = await page.evaluate(() => window.refreshFrames)
    const first = Object.fromEntries(['boot', 'toolbar', 'icons', 'canvas', 'panel', 'workflow', 'name'].map((key) => [key, frames.find((frame) => frame[key])?.time ?? null]))
    const logo = frames.findIndex((frame) => frame.boot)
    const blankAfterLogo = logo < 0 ? [] : frames.slice(logo).filter((frame) => !frame.boot && !frame.toolbar && !frame.canvas)
    const result = { run, first, blankAfterLogoMs: blankAfterLogo.length > 0 ? blankAfterLogo.at(-1).time - blankAfterLogo[0].time : 0, errors, held, firstGeometry, settledGeometry: await geometry(), frames }
    results.push(result)
    console.log(JSON.stringify({ run, first, blankAfterLogoMs: result.blankAfterLogoMs, errors }))
    await context.close()
  }
  await writeFile(`${out}/results.json`, JSON.stringify({ url, delayedPath, delayMs, results }, null, 2))
} finally {
  await browser.close()
}
