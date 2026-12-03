import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, extname } from 'node:path'
import { execFileSync } from 'node:child_process'

const [build, output, comparison, selection] = process.argv.slice(2)
if (!build || !output) throw new Error('Usage: node scripts/capture-installation-facts-retention.mjs <built-app-directory> <new-output-directory> [before|after] [problems]')
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) {
  if (!process.env[key]) throw new Error(`${key} must name lane-local state`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('CPU isolation required')
const dist = resolve(build)
const out = resolve(output)
mkdirSync(out)
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname
  const file = resolve(dist, `.${path === '/' ? '/index.html' : path}`)
  try {
    if (!file.startsWith(`${dist}/`)) throw new Error('Invalid path')
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' }
    response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' })
    response.end(readFileSync(file))
  } catch { response.writeHead(404); response.end() }
})
await new Promise(done => server.listen(0, '0.0.0.0', done))
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (const [width, delay] of selection === 'problems' ? [[1440, 0], [1440, 1000], [700, 1000], [390, 1000]] : [[1440, 0], [1440, 1000], [700, 1000]]) {
    for (const state of selection === 'problems' ? ['failure', 'refusal'] : ['shared', 'zero', 'unknown', 'failure', 'refusal']) {
      const name = `${width}-${delay}-${state}`
      const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: 'dark', recordVideo: { dir: out } })
      const page = await context.newPage()
      const errors = []
      let problemGeometry
      page.on('pageerror', error => errors.push(error.message))
      await page.routeWebSocket('**/*', socket => socket.close())
      let refreshing = false
      let recovered = false
      let reads = 0
      const root = '/install/studio'
      const initialBytes = state === 'zero' ? 0 : state === 'unknown' ? null : 3 * 1024 ** 3
      const initialStore = state === 'zero' ? null : '/shared/software'
      await page.route('**/*', async route => {
        const path = new URL(route.request().url()).pathname
        if (!/^\/(supervisor|api|memory)\//.test(path)) return route.continue()
        const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
        if (path.endsWith('/usage') || path.endsWith('/space')) {
          reads++
          if (refreshing && delay) await new Promise(done => setTimeout(done, delay))
          if (refreshing && !recovered && (state === 'failure' || state === 'refusal')) return json({ error: 'unavailable', message: 'Private probe detail' }, state === 'refusal' ? 403 : 503)
          if (path.endsWith('/usage')) return json({ root, projects: refreshing ? 7 : 23 })
          return json({ root, space: { allocatedBytes: refreshing ? 5 * 1024 ** 3 : initialBytes, store: refreshing ? null : initialStore } })
        }
        if (path === '/supervisor/status') return json({ role: 'home', state: 'stopped', open: { root, engine: 'main', name: 'Studio' }, openFolder: false })
        if (path === '/supervisor/installations') return json({ installations: [{ root, name: 'Studio' }] })
        if (path.endsWith('/facts')) return json({ root, host: { kind: 'local' }, current: 2, build: { version: '0.3.7', variant: 'linux-cpu', label: 'CPU only', source: 'development' }, engines: [] })
        if (path.endsWith('/history')) return json({ current: 2, history: [] })
        if (path.endsWith('/readiness')) return json({ sandboxPacks: false, available: true, detail: '' })
        if (path.endsWith('/sandbox')) return json({ sandboxPacks: false, available: true, detail: '' })
        if (path === '/supervisor/setup/active') return json({ activeJob: null })
        if (path === '/api/packs') return json({ packs: [] })
        return json({})
      })
      await page.goto(`http://127.0.0.1:${server.address().port}/?installation=${encodeURIComponent(root)}`)
      const header = page.locator('.dinkster-project-header')
      const facts = page.getByRole('group', { name: 'About this installation', exact: true })
      await expect(header).toContainText('Used by 23 projects')
      await expect(facts).toContainText(state === 'zero' ? '0 B' : state === 'unknown' ? 'Not known' : '3 GB')
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(500)
      await page.screenshot({ path: `${out}/${name}-initial.png`, fullPage: true })
      const heading = await header.locator('h2').elementHandle()
      const retainedFacts = await facts.elementHandle()
      const geometry = await header.boundingBox()
      const factsGeometry = await facts.boundingBox()
      const sandbox = page.getByRole('region', { name: 'Pack sandboxing', exact: true })
      const sandboxGeometry = await sandbox.boundingBox()
      await page.evaluate(() => {
        window.retainedFrames = []
        window.recordingFacts = true
        const sample = () => {
          const facts = document.querySelector('[aria-label="About this installation"]')
          let opacity = 1
          for (let node = facts; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity)
          window.retainedFrames.push({ text: facts?.textContent, opacity })
          if (window.recordingFacts) requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      })
      refreshing = true
      const oldReads = reads
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect.poll(() => reads).toBeGreaterThan(oldReads)
      if (delay) {
        if (comparison !== 'before') {
          await expect(header).toContainText('Used by 23 projects')
          await expect(facts).toContainText(state === 'zero' ? '0 B' : state === 'unknown' ? 'Not known' : '3 GB')
          if (state !== 'unknown') await expect(facts).toContainText(state === 'zero' ? 'Installed software only' : 'Includes the shared software store')
          expect(await header.boundingBox()).toEqual(geometry)
          expect(await heading.evaluate(node => node === document.querySelector('.dinkster-project-header h2'))).toBe(true)
        } else await expect(header).toContainText('Reading project usage')
        await page.screenshot({ path: `${out}/${name}-pending.png`, fullPage: true })
      }
      if (state === 'failure' || state === 'refusal') {
        await expect(page.getByRole('alert').first()).toBeVisible()
        if (comparison !== 'before') {
          await expect(header).toContainText('Used by 23 projects')
          await expect(facts).toContainText('3 GB')
          await expect(facts).toContainText('Includes the shared software store')
        }
        await page.waitForTimeout(750)
        if (selection === 'problems') {
          expect(await header.boundingBox()).toEqual(geometry)
          expect(await facts.boundingBox()).toEqual(factsGeometry)
          expect(await sandbox.boundingBox()).toEqual(sandboxGeometry)
          await expect(header.getByRole('alert')).toContainText(state === 'refusal' ? 'You do not have access to project usage' : 'Could not read project usage')
          await expect(facts.getByRole('alert')).toContainText(state === 'refusal' ? 'You do not have access to installation size' : 'Could not measure installation size')
          problemGeometry = await page.getByRole('alert').evaluateAll(nodes => nodes.map(node => ({
            height: node.getBoundingClientRect().height,
            width: node.getBoundingClientRect().width,
            reserved: node.parentElement.getBoundingClientRect().height,
          })))
        }
        await page.screenshot({ path: `${out}/${name}-failed.png`, fullPage: true })
        if (width === 390) {
          await sandbox.scrollIntoViewIfNeeded()
          const visibleSandbox = await sandbox.boundingBox()
          expect(visibleSandbox.y).toBeGreaterThanOrEqual(0)
          expect(visibleSandbox.y + visibleSandbox.height).toBeLessThanOrEqual(1000)
          await page.screenshot({ path: `${out}/${name}-scrolled.png`, fullPage: true })
          await page.evaluate(() => {
            for (const node of document.querySelectorAll('*')) {
              if (node.scrollTop) node.scrollTop = 0
            }
          })
        }
        if (state === 'failure') {
          recovered = true
          for (const button of await page.getByRole('button', { name: 'Try again', exact: true }).elementHandles()) await button.click()
          if (delay) await page.screenshot({ path: `${out}/${name}-retry-pending.png`, fullPage: true })
          await expect(header).toContainText('Used by 7 projects')
          await expect(facts).toContainText('5 GB')
        } else await expect(page.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0)
      } else {
        await expect(header).toContainText('Used by 7 projects')
        await expect(facts).toContainText('5 GB')
        await expect(facts).toContainText('Installed software only')
        await expect(facts).not.toContainText('Includes the shared software store')
      }
      expect(errors).toEqual([])
      await page.waitForTimeout(500)
      const frames = await page.evaluate(() => { window.recordingFacts = false; return window.retainedFrames })
      if (comparison !== 'before') {
        expect(frames.every(frame => frame.text && frame.opacity >= 0.99)).toBe(true)
        expect(await retainedFacts.evaluate(node => node === document.querySelector('[aria-label="About this installation"]'))).toBe(true)
      }
      await page.screenshot({ path: `${out}/${name}-settled.png`, fullPage: true })
      const video = page.video()
      await context.close()
      await video.saveAs(`${out}/${name}.webm`)
      results.push({ name, reads, errors, problemGeometry, frames: frames.length, minimumOpacity: Math.min(...frames.map(frame => frame.opacity)) })
    }
  }
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
}
writeFileSync(`${out}/results.json`, JSON.stringify({ head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), comparison: comparison ?? 'after', substitution: 'Built App home shell, controlled HTTP reads, no native host or engine', cases: results }, null, 2))
console.log(results)
