import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'

const [url, out, mode] = process.argv.slice(2)
if (!url || !out) throw new Error('Usage: node scripts/capture-environments-loading.mjs <site-url> <new-output-directory> [baseline|refresh]')
const baseline = mode === 'baseline'
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) {
  if (!process.env[key]) throw new Error(`${key} must name a lane-local directory`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('CPU isolation required')
mkdirSync(out)
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (const [width, delay] of mode === 'refresh' ? [] : [[1440, 0], [1440, 1000], [700, 1000]]) {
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
  if (mode === 'refresh') for (const width of [1440, 700]) {
    const name = `${width}-refresh`
    const context = await browser.newContext({ viewport: { width, height: 1400 }, reducedMotion: width === 700 ? 'reduce' : 'no-preference', recordVideo: { dir: out } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const capture = async state => {
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
      await page.screenshot({ path: `${out}/${name}-${state}.png`, fullPage: true })
    }
    await page.addInitScript(() => {
      let reads = 0
      let projects = [{ id: 'studio', name: 'Local studio', root: '/environments/studio', channel: 'nightly', engines: [] }]
      window.dinksterProjects = {
        list: async () => {
          reads++
          if (reads === 2) await new Promise((resolve, reject) => { window.rejectRefresh = () => reject(new Error('Private environment details')) })
          if (reads === 3) await new Promise(resolve => { window.releaseRetry = resolve })
          return { projects }
        },
        save: async value => {
          await new Promise(resolve => { window.releaseSave = resolve })
          projects = [...projects, value]
        },
      }
      window.environmentReadCount = () => reads
    })
    await page.goto(new URL('/desktop-environments.html', url).href)
    const list = page.getByRole('list', { name: 'Saved environments', exact: true })
    const heading = page.getByRole('heading', { name: 'Saved environments', exact: true })
    await expect(list).toContainText('Local studio')
    await page.getByText('Connect a remote environment', { exact: true }).click()
    const input = page.getByLabel('Remote environment name', { exact: true })
    await input.fill('Render remote')
    await page.getByLabel('Server URL', { exact: true }).fill('http://127.0.0.1:18400')
    await input.evaluate(element => { window.retainedEnvironmentInput = element })
    await capture('before')
    const bounds = await heading.boundingBox()
    const scroll = await page.evaluate(() => window.scrollY)
    await heading.evaluate(element => {
      window.headingPositions = []
      const sample = () => {
        window.headingPositions.push(element.getBoundingClientRect().y + window.scrollY)
        window.headingFrame = requestAnimationFrame(sample)
      }
      sample()
    })
    const save = page.getByRole('button', { name: 'Save remote binding', exact: true })
    await save.click()
    await expect(save).toHaveAttribute('aria-busy', 'true')
    await expect(input).toBeEnabled()
    await page.screenshot({ path: `${out}/${name}-busy-button.png` })
    await page.waitForTimeout(1000)
    await input.click()
    await expect(input).not.toBeFocused()
    await expect(page.getByRole('alert')).toHaveText('Desktop is still working. Try again when it is done.')
    await page.screenshot({ path: `${out}/${name}-held-field-refusal.png` })
    await page.getByRole('button', { name: 'Dismiss refusal message', exact: true }).click()
    await capture('save-held')
    await page.waitForTimeout(1000)
    await page.evaluate(() => window.releaseSave())
    await page.waitForFunction(() => !!window.rejectRefresh)
    await page.waitForTimeout(1000)
    await expect(list).toContainText('Local studio')
    await expect(list).not.toContainText('Render remote')
    await expect(page.getByRole('status').filter({ hasText: 'Loading environments' })).toHaveCount(0)
    await capture('held')
    await page.evaluate(() => window.rejectRefresh())
    await expect(page.getByRole('alert')).toContainText('Could not refresh environments.')
    await expect(input).toHaveValue('Render remote')
    expect(await input.evaluate(element => element === window.retainedEnvironmentInput)).toBe(true)
    await expect(page.getByRole('status').filter({ hasText: 'Remote binding saved' })).toHaveCount(0)
    await expect(page.getByText('Private environment details')).toHaveCount(0)
    await capture('failure')
    await page.waitForTimeout(1000)
    await page.getByRole('button', { name: 'Try again', exact: true }).evaluate(element => element.click())
    await page.waitForTimeout(1000)
    await expect(list).toContainText('Local studio')
    await expect(list).not.toContainText('Render remote')
    await expect(input).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Try again', exact: true })).toHaveAttribute('aria-busy', 'true')
    await capture('retry-held')
    await page.evaluate(() => window.releaseRetry())
    await expect(list).toContainText('Render remote')
    await expect(input).toHaveValue('Render remote')
    expect(await input.evaluate(element => element === window.retainedEnvironmentInput)).toBe(true)
    const finalBounds = await heading.boundingBox()
    const finalScroll = await page.evaluate(() => window.scrollY)
    console.log({ name, bounds, scroll, finalBounds, finalScroll })
    expect({ ...finalBounds, y: finalBounds.y + finalScroll }).toEqual({ ...bounds, y: bounds.y + scroll })
    expect(await page.evaluate(() => window.environmentReadCount())).toBe(3)
    await page.waitForTimeout(500)
    await capture('recovered')
    const positions = await page.evaluate(() => {
      cancelAnimationFrame(window.headingFrame)
      return [...new Set(window.headingPositions)]
    })
    expect(positions).toEqual([bounds.y + scroll])
    expect(errors).toEqual([])
    const video = page.video()
    await context.close()
    await video.saveAs(`${out}/${name}.webm`)
    results.push({ name, reads: 3, headingPositions: positions, errors })
  }
} finally { await browser.close() }
writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2))
