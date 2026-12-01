import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
const [url, out] = process.argv.slice(2)
if (!url || !out) throw new Error('Usage: node scripts/capture-library-installations-loading.mjs <site-url> <new-output-directory>')
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) {
  if (!process.env[key]) throw new Error(`${key} must name a lane-local directory`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('Capture requires CPU-only isolation')
mkdirSync(out)
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (const [width, delay] of [[1440, 0], [1440, 1000], [700, 1000]]) {
    for (const state of ['ready', 'empty', 'failure']) {
      const name = `${width}-${delay}-${state}`
      const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: width === 700 ? 'reduce' : 'no-preference', recordVideo: { dir: out } })
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.addInitScript(({ state, delay }) => {
        let failed = state === 'failure'
        window.recoverInstallations = () => { failed = false }
        window.installationReads = 0
        window.dinksterLibrary = {
          installations: async () => {
            window.installationReads++
            if (delay) await new Promise(resolve => setTimeout(resolve, delay))
            if (failed) throw new Error('Private installation details')
            return state === 'empty' ? [] : [{ id: 'studio', name: 'Local studio' }, { id: 'archive', name: 'Archive tools' }]
          },
          projects: async () => ({ items: [], cursor: null }),
        }
        window.answerFrames = []
        const frame = () => {
          const answer = document.querySelector('.dinkster-page-load-answer')
          if (answer) window.answerFrames.push(answer.textContent)
          requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
      }, { state, delay })
      await page.goto(new URL('/desktop-library.html', url).href)
      await page.evaluate(() => { document.body.dataset.theme = 'dark' })
      if (delay) {
        await expect(page.getByRole('status').filter({ hasText: 'Loading installations' })).toBeVisible()
        await expect(page.getByRole('button', { name: 'View projects', exact: true })).toHaveCount(0)
        await expect(page.getByText('No installations yet', { exact: true })).toHaveCount(0)
        await page.screenshot({ path: `${out}/${name}-loading.png`, fullPage: true })
      }
      if (state === 'failure') await expect(page.getByRole('alert')).toHaveText('Could not load installations Try again')
      else if (state === 'empty') await expect(page.getByText('No installations yet', { exact: true })).toBeVisible()
      else await expect(page.getByRole('button', { name: 'View projects', exact: true })).toHaveCount(2)
      await page.waitForTimeout(500)
      const frames = await page.evaluate(() => window.answerFrames)
      if (state !== 'failure') {
        expect(frames.length).toBeGreaterThan(0)
        expect([...new Set(frames)]).toEqual([state === 'empty' ? 'No installations yet' : 'Local studioView projectsArchive toolsView projects'])
      }
      expect(errors).toEqual([])
      await page.screenshot({ path: `${out}/${name}.png`, fullPage: true })
      const heading = await page.getByRole('heading', { level: 1 }).elementHandle()
      const headingBox = await heading.boundingBox()
      if (state === 'failure') {
        await page.evaluate(() => { window.recoverInstallations() })
        await page.getByRole('button', { name: 'Try again', exact: true }).click()
        await expect(page.getByRole('alert')).toHaveCount(0)
        if (delay) {
          await expect(page.getByRole('status').filter({ hasText: 'Loading installations' })).toBeVisible()
          await expect(page.getByRole('button', { name: 'View projects', exact: true })).toHaveCount(0)
        }
        await expect(page.getByRole('button', { name: 'View projects', exact: true })).toHaveCount(2)
        expect(await page.evaluate(() => window.installationReads)).toBe(2)
        expect(await heading.boundingBox()).toEqual(headingBox)
        await page.waitForTimeout(500)
        await page.screenshot({ path: `${out}/${name}-recovered.png`, fullPage: true })
      }
      if (state !== 'empty') {
        const reads = await page.evaluate(() => window.installationReads)
        await page.getByRole('button', { name: 'View projects', exact: true }).first().click()
        await expect(page.getByRole('heading', { level: 1 })).toHaveText('Local studio')
        await page.getByRole('button', { name: 'Installations', exact: true }).click()
        await expect(page.getByRole('heading', { level: 1 })).toHaveText('Installations')
        await expect(page.getByRole('button', { name: 'View projects', exact: true })).toHaveCount(2)
        expect(await page.evaluate(() => window.installationReads)).toBe(reads)
        expect(await heading.evaluate(node => node === document.querySelector('h1'))).toBe(true)
        expect(await heading.boundingBox()).toEqual(headingBox)
      }
      expect(errors).toEqual([])
      const video = page.video()
      await context.close()
      await video.saveAs(`${out}/${name}.webm`)
      results.push({ name, frames: frames.length, errors })
    }
  }
} finally { await browser.close() }
writeFileSync(`${out}/results.json`, JSON.stringify({
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  trackedPorcelain: execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim(),
  scriptSha256: createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex'),
  substitutions: 'Built Desktop Library with controlled native bridge promises, not a live Desktop host or engine.',
  cases: results,
}, null, 2))
console.log(results)
