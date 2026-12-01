import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'

const [url, out, baseline] = process.argv.slice(2)
if (!url || !out) throw new Error('Usage: node scripts/capture-environments-loading.mjs <site-url> <new-output-directory> [baseline]')
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) {
  if (!process.env[key]) throw new Error(`${key} must name a lane-local directory`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('CPU isolation required')
mkdirSync(out)
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (const [width, delay] of [[1440, 0], [1440, 1000], [700, 1000]]) {
    for (const state of ['ready', 'empty', 'failure']) {
      const name = `${width}-${delay}-${state}`
      const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: width === 700 ? 'reduce' : 'no-preference', recordVideo: { dir: out } })
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.addInitScript(({ state, delay }) => {
        window.dinksterProjects = {
          list: async () => {
            if (delay) await new Promise(resolve => setTimeout(resolve, delay))
            if (state === 'failure') throw new Error('Private environment details')
            return { projects: state === 'empty' ? [] : [{ id: 'studio', name: 'Local studio', root: '/environments/studio', channel: 'nightly', engines: [{ id: 'render', name: 'Render', kind: 'local', gpus: [], port: 18272 }] }] }
          },
        }
      }, { state, delay })
      await page.goto(new URL('/desktop-environments.html', url).href)
      if (delay) {
        await expect(page.getByRole('status').filter({ hasText: baseline ? 'Waiting for Desktop' : 'Loading environments' })).toBeVisible()
        await page.screenshot({ path: `${out}/${name}-loading.png`, fullPage: true })
      }
      if (state === 'failure') await expect(page.getByRole('alert')).toContainText('Could not load environments')
      else if (state === 'empty') await expect(page.getByText('No environments yet', { exact: true })).toBeVisible()
      else await expect(page.getByRole('list', { name: 'Saved environments', exact: true })).toContainText('Local studio')
      await page.waitForTimeout(500)
      await page.screenshot({ path: `${out}/${name}-settled.png`, fullPage: true })
      expect(errors).toEqual([])
      const video = page.video()
      await context.close()
      await video.saveAs(`${out}/${name}.webm`)
      results.push({ name, errors })
    }
  }
} finally { await browser.close() }
writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2))
