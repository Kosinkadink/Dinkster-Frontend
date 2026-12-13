import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'

const [url, out, comparison] = process.argv.slice(2)
if (!url || !out) throw new Error('Usage: node scripts/capture-library-entries-loading.mjs <site-url> <new-output-directory> [baseline|paging|stable]')
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) {
  if (!process.env[key]) throw new Error(`${key} must name a lane-local directory`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('CPU isolation required')
mkdirSync(out)
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (const [width, delay] of ['paging', 'stable'].includes(comparison) ? [] : [[1440, 0], [1440, 1000], [700, 1000]]) {
    for (const state of ['ready', 'empty', 'failure']) {
      const name = `${width}-${delay}-${state}`
      const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: width === 700 ? 'reduce' : 'no-preference', recordVideo: { dir: out, size: { width, height: 1000 } } })
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.addInitScript(({ state, delay }) => {
        window.projectFrames = []
        const frame = () => {
          const list = document.querySelector('[aria-label="Projects"]')
          if (list) window.projectFrames.push(list.textContent)
          requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
        window.dinksterLibrary = {
          installations: async () => [{ id: 'studio', name: 'Local studio' }],
          projects: async () => {
            if (delay) await new Promise(resolve => setTimeout(resolve, delay))
            if (state === 'failure') throw new Error('Private project details')
            return { items: state === 'empty' ? [] : [{ id: 'film', name: 'Film project' }], cursor: null }
          },
        }
      }, { state, delay })
      await page.goto(new URL('/desktop-library.html', url).href)
      await page.getByRole('button', { name: 'View projects', exact: true }).click()
      if (delay) {
        await expect(page.getByRole('status').filter({ hasText: 'Loading projects' })).toBeVisible()
        await expect(page.getByText('No projects yet', { exact: true })).toHaveCount(0)
        await page.screenshot({ path: `${out}/${name}-loading.png`, fullPage: true })
      }
      if (state === 'failure') await expect(page.getByRole('alert')).toHaveText('Could not load projects Try again')
      else if (state === 'empty') await expect(page.getByText('No projects yet', { exact: true })).toBeVisible()
      else await expect(page.getByRole('list', { name: 'Projects', exact: true })).toContainText('Film project')
      await page.waitForTimeout(500)
      await page.screenshot({ path: `${out}/${name}-settled.png`, fullPage: true })
      const frames = await page.evaluate(() => window.projectFrames)
      if (state === 'ready') expect([...new Set(frames)]).toEqual(['Film projectView assets'])
      expect(errors).toEqual([])
      const video = page.video()
      await context.close()
      await video.saveAs(`${out}/${name}.webm`)
      results.push({ name, frames: frames.length, distinctFrames: new Set(frames).size, errors })
    }
  }
  for (const width of [1440, 700]) {
    for (const [kind, title] of [['projects', 'Projects'], ['workflows', 'Saved workflows'], ['assets', 'Files']]) {
      const name = `${width}-paging-${kind}`
      const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: width === 700 ? 'reduce' : 'no-preference', recordVideo: { dir: out, size: { width, height: 1000 } } })
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.addInitScript(kind => {
        let next = 0
        const read = async (name, cursor) => {
          if (name === kind && cursor && ++next === 1) {
            const accepted = await new Promise(resolve => { window.releasePage = resolve })
            if (!accepted) throw new Error('Private page details')
          }
          return { items: [{ id: `${name}-${cursor ?? 'first'}`, name: `${cursor ? 'Second' : 'First'} ${name}` }], cursor: cursor ? null : 'next' }
        }
        window.dinksterLibrary = {
          installations: async () => [{ id: 'studio', name: 'Local studio' }],
          projects: (_, cursor) => read('projects', cursor),
          workflows: (_, __, cursor) => read('workflows', cursor),
          assets: (_, __, cursor) => read('assets', cursor),
        }
      }, kind)
      await page.goto(new URL('/desktop-library.html', url).href)
      await page.getByRole('button', { name: 'View projects', exact: true }).click()
      if (kind !== 'projects') await page.getByRole('button', { name: 'View assets', exact: true }).click()
      const list = page.getByRole('list', { name: title, exact: true })
      await expect(list).toContainText(`First ${kind}`)
      await list.getByRole('listitem').evaluate(row => {
        window.retainedRow = row
        window.rowPositions = []
        const sample = () => {
          if (row.isConnected) window.rowPositions.push(row.getBoundingClientRect().y)
          requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      })
      await page.getByRole('button', { name: `Show more ${title.toLowerCase()}`, exact: true }).click()
      await page.waitForTimeout(1000)
      if (comparison !== 'baseline') await expect(page.getByRole('status').filter({ hasText: `Loading ${title.toLowerCase()}` })).toHaveCount(0)
      await expect(list).toContainText(`First ${kind}`)
      await page.screenshot({ path: `${out}/${name}-held.png`, fullPage: true })
      await page.evaluate(() => window.releasePage(false))
      const noun = kind === 'workflows' ? 'workflows' : title.toLowerCase()
      await expect(page.getByRole('alert')).toHaveText(comparison === 'baseline'
        ? `Could not load ${title.toLowerCase()} Try again`
        : `Could not load more ${noun} Try again`)
      await page.screenshot({ path: `${out}/${name}-failure.png`, fullPage: true })
      await page.waitForTimeout(500)
      await page.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect(list).toContainText(`Second ${kind}`)
      await expect(list.getByRole('listitem')).toHaveCount(2)
      expect(await list.getByRole('listitem').first().evaluate(row => row === window.retainedRow)).toBe(true)
      await page.waitForTimeout(500)
      await page.screenshot({ path: `${out}/${name}-settled.png`, fullPage: true })
      const positions = await page.evaluate(() => window.rowPositions)
      if (comparison === 'stable') expect([...new Set(positions)]).toHaveLength(1)
      expect(errors).toEqual([])
      const video = page.video()
      await context.close()
      await video.saveAs(`${out}/${name}.webm`)
      results.push({ name, errors, firstRowPositions: [...new Set(positions)], sampledFrames: positions.length })
    }
  }
} finally { await browser.close() }
writeFileSync(`${out}/results.json`, JSON.stringify({ comparison: comparison ?? 'changed', substitution: 'Built Library, controlled native bridge, not Desktop/engine proof', cases: results }, null, 2))
console.log(results)
