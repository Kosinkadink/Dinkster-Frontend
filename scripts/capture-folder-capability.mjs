import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, extname } from 'node:path'
import { execFileSync } from 'node:child_process'

const [build, output] = process.argv.slice(2)
if (!build || !output) throw new Error('Usage: node scripts/capture-folder-capability.mjs <built-app-directory> <new-output-directory>')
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
  for (const [width, delay] of [[1440, 0], [1440, 1000], [700, 1000]]) {
    for (const state of ['available', 'unavailable', 'failure', 'refusal']) {
      const name = `${width}-${delay}-${state}`
      const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: 'dark', recordVideo: { dir: out } })
      const page = await context.newPage()
      const errors = []
      let retry = false
      page.on('pageerror', error => errors.push(error.message))
      await page.routeWebSocket('**/api/events*', () => {})
      await page.route('**/*', async route => {
        const path = new URL(route.request().url()).pathname
        if (!/^\/(supervisor|api|memory)\//.test(path)) return route.continue()
        const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
        if (path.endsWith('/folders/places')) {
          if (delay) await new Promise(done => setTimeout(done, delay))
          if (!retry && (state === 'failure' || state === 'refusal')) return json({ message: '/private/folder/detail' }, state === 'refusal' ? 403 : 503)
          return json({ places: state === 'unavailable' ? [] : [{ kind: 'home', name: 'Home', path: '/studio', freeBytes: null }] })
        }
        if (path.startsWith('/supervisor/')) return json({}, 404)
        if (path.startsWith('/memory/')) return json({ devices: {}, queue: { queued: 0, running: [], maxRunningJobs: 1, paused: false }, memoryGovernor: null, leases: null })
        if (path === '/api/settings') return json({ features: { templates: { enabled: true } }, categories: { granted: [], available: [] }, settings: {} })
        if (path === '/api/nodes') return json({ schemaVersion: 1, epoch: 1, dinkster: { version: 'loading-proof', schemaWire: 2 }, packs: {}, nodes: {} })
        if (path === '/api/models/settings') return json({ settings: { version: 1, locations: [], downloadLocation: null }, locations: [], revision: 'r1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] })
        if (path === '/api/mounts' || path === '/api/mounts/locations') return json({ mounts: [], mountChangesAllowed: true })
        if (path === '/api/models/downloads') return json({ instance: 'proof', jobs: [] })
        if (path === '/api/templates') return json({ templates: [] })
        return json({})
      })
      await page.goto(`http://127.0.0.1:${server.address().port}/`)
      await page.getByTestId('storage-sidebar-toggle').evaluate(node => node.click())
      const panel = page.getByTestId('storage-panel')
      await panel.getByRole('button', { name: 'Add', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Add a mount', exact: true }).click()
      if (delay) {
        await expect(panel.getByText('Loading folder choice...', { exact: true })).toBeVisible()
        await expect(panel.locator('input')).toHaveCount(0)
        await page.screenshot({ path: `${out}/${name}-loading.png`, fullPage: true })
      }
      if (state === 'failure' || state === 'refusal') {
        await expect(panel.getByRole('alert')).toContainText(state === 'refusal' ? 'You do not have access' : 'Could not load folder choice')
        await expect(panel.locator('input')).toHaveCount(0)
        await expect(panel).not.toContainText('/private/folder/detail')
      } else {
        await expect(panel.getByRole('button', { name: 'Add mount', exact: true })).toBeVisible()
        await expect(panel.getByRole('button', { name: 'Choose folder', exact: true })).toHaveCount(state === 'available' ? 1 : 0)
      }
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(500)
      await page.screenshot({ path: `${out}/${name}-answer.png`, fullPage: true })
      if (state === 'failure') {
        retry = true
        await panel.getByRole('button', { name: 'Try again', exact: true }).click()
        await expect(panel.getByRole('button', { name: 'Choose folder', exact: true })).toBeVisible()
        await page.waitForTimeout(500)
        await page.screenshot({ path: `${out}/${name}-recovered.png`, fullPage: true })
      } else if (state === 'refusal') await expect(panel.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0)
      expect(errors).toEqual([])
      await context.close()
      await page.video().saveAs(`${out}/${name}.webm`)
      results.push({ name, errors })
    }
  }
} finally {
  await browser.close()
  await new Promise(done => server.close(done))
}
writeFileSync(`${out}/results.json`, JSON.stringify({ head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), substitution: 'Built App storage dock, controlled HTTP, no engine', cases: results }, null, 2))
console.log(results)
