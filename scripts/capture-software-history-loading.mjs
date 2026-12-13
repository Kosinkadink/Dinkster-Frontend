import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
const [url, out, comparison] = process.argv.slice(2)
if (!url || !out) throw new Error('Usage: node scripts/capture-software-history-loading.mjs <site-url> <new-output-directory>')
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
        window.historyFrames = []
        const frame = () => {
          const regions = [...document.querySelectorAll('section')]
          if (regions.some(region => region.querySelector('h2')?.textContent === 'Environment software history')) {
            window.historyFrames.push(regions.map(region => region.textContent).join('|'))
          }
          requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
        window.dinksterLibrary = {
          installations: async () => [{ id: 'studio', name: 'Local studio' }],
          projects: async () => ({ items: [{ id: 'film', name: 'Film project' }], cursor: null }),
          workflows: async () => ({ items: [], cursor: null }),
          assets: async () => ({ items: [], cursor: null }),
          history: async () => {
            if (delay) await new Promise(resolve => setTimeout(resolve, delay))
            if (state === 'failure') throw new Error('Private history details')
            return {
              installation: { id: 'studio', name: 'Local studio' },
              environment: { id: 'main', snapshot: '3' }, notices: [],
              entries: state === 'empty' ? [] : [{ id: 7, generation: 12, timestamp: '2026-11-22T22:00:00Z', reason: 'rollback', exact: true, snapshot: { engine: { version: '0.2.3', release: 'stable' }, base: { id: 'cpu-base', variant: 'cpu' } } }],
            }
          },
        }
      }, { state, delay })
      await page.goto(new URL('/desktop-library.html', url).href)
      await page.getByRole('button', { name: 'View projects', exact: true }).click()
      await page.getByRole('button', { name: 'View assets', exact: true }).click()
      const history = page.getByRole('region', { name: 'Environment software history', exact: true })
      const sibling = page.getByRole('heading', { name: 'Saved workflows', exact: true })
      if (delay) {
        await expect(page.getByRole('status').filter({ hasText: comparison === 'baseline' ? 'Loading software history' : 'Loading project' })).toBeVisible()
        if (comparison !== 'baseline') {
          await expect(history).toHaveCount(0)
          await expect(sibling).toHaveCount(0)
        }
        await page.screenshot({ path: `${out}/${name}-loading.png`, fullPage: true })
      }
      if (state === 'failure') await expect(history.getByRole('alert')).toContainText('Could not load software history')
      else if (state === 'empty') await expect(history).toContainText('No snapshots yet')
      else await expect(history.getByRole('listitem')).toHaveCount(1)
      await page.waitForTimeout(500)
      const after = await sibling.boundingBox()
      const frames = await page.evaluate(() => window.historyFrames)
      expect(frames.length).toBeGreaterThan(0)
      if (comparison !== 'baseline') expect([...new Set(frames)]).toHaveLength(1)
      await page.screenshot({ path: `${out}/${name}-settled.png`, fullPage: true })
      expect(errors).toEqual([])
      const video = page.video()
      await context.close()
      await video.saveAs(`${out}/${name}.webm`)
      results.push({ name, frames: frames.length, distinctFrames: new Set(frames).size, siblingAfter: after, errors })
    }
  }
} finally { await browser.close() }
writeFileSync(`${out}/results.json`, JSON.stringify({ comparison: comparison ?? 'changed', substitution: 'Built Library, controlled native bridge, not Desktop/engine proof', cases: results }, null, 2))
console.log(results)
