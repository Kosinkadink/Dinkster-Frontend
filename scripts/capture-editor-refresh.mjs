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
    if (delayedPath) await page.route(`**${delayedPath}*`, async (route) => {
      const response = await route.fetch()
      await new Promise((done) => setTimeout(done, delayMs))
      await route.fulfill({ response })
    })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(url)
    await page.locator('.canvas-pane').waitFor({ timeout: 60000 })
    await page.locator('.dinkster-project-name').waitFor({ timeout: 30000 })
    await page.reload()
    await page.waitForFunction(() => window.refreshFrames?.some((frame) => frame.toolbar), { timeout: 30000 })
    await page.screenshot({ path: `${out}/refresh-${run}-first.png` })
    await page.waitForFunction(() => window.refreshFrames?.some((frame) => frame.canvas && frame.name), { timeout: 30000 })
    await page.waitForTimeout(700)
    await page.screenshot({ path: `${out}/refresh-${run}-settled.png` })
    const frames = await page.evaluate(() => window.refreshFrames)
    const first = Object.fromEntries(['boot', 'toolbar', 'icons', 'canvas', 'panel', 'workflow', 'name'].map((key) => [key, frames.find((frame) => frame[key])?.time ?? null]))
    const logo = frames.findIndex((frame) => frame.boot)
    const blankAfterLogo = logo < 0 ? [] : frames.slice(logo).filter((frame) => !frame.boot && !frame.toolbar && !frame.canvas)
    const result = { run, first, blankAfterLogoMs: blankAfterLogo.length > 0 ? blankAfterLogo.at(-1).time - blankAfterLogo[0].time : 0, errors, frames }
    results.push(result)
    console.log(JSON.stringify({ run, first, blankAfterLogoMs: result.blankAfterLogoMs, errors }))
    await context.close()
  }
  await writeFile(`${out}/results.json`, JSON.stringify({ url, delayedPath, delayMs, results }, null, 2))
} finally {
  await browser.close()
}
