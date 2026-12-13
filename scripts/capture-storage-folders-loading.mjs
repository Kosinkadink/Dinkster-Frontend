import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, writeFileSync, statfsSync } from 'node:fs'

const [url, out, mode = 'capture'] = process.argv.slice(2)
if (!url || !out || !['capture', 'probe', 'refresh', 'isolation', 'overlap', 'before', 'operator'].includes(mode)) throw new Error('Usage: node scripts/capture-storage-folders-loading.mjs <app-url> <new-output-directory> [capture|probe|refresh|isolation|overlap|before|operator]')
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) {
  if (!process.env[key]) throw new Error(`${key} must name a lane-local directory`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('CPU isolation required')
const disk = statfsSync(out.substring(0, out.lastIndexOf('/')))
if (disk.bavail * disk.bsize < 10 * 1024 ** 3) throw new Error('Capture needs at least 10 GB free')
mkdirSync(out)
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  const variants = ['capture', 'operator'].includes(mode) ? [[1440, 0], [1440, 1000], [700, 1000]] : mode === 'before' ? [[1440, 1000], [700, 1000]] : [[1440, 0], [700, 0]]
  for (const [width, delay] of variants) for (const state of mode === 'operator' ? ['operator'] : ['refresh', 'isolation', 'overlap', 'before'].includes(mode) ? ['ready'] : ['ready', 'empty', 'failure', 'operator']) {
    const name = `${width}-${delay}-${state}`
    const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'no-preference', ...(mode !== 'probe' ? { recordVideo: { dir: out } } : {}) })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    let release
    let started = false
    let panelRead = false
    let retry = false
    let socket
    let phase = 'initial'
    let refreshGate
    let finishRefresh
    let refreshStarted = false
    let mutationStarted = false
    let finishMutation
    const mutationGate = new Promise(resolve => { finishMutation = resolve })
    const gate = new Promise(resolve => { release = resolve })
    const mounts = state === 'empty' ? [] : [{ id: 'references', path: '/studio/references', mode: 'read', state: 'ready', entryCount: 17 }]
    const currentMounts = () => phase === 'initial' ? mounts : mounts.map(mount => ({ ...mount, entryCount: phase === 'held-success' ? 29 : phase === 'mutation-result' ? 71 : 41 }))
    const model = { id: 'studio', path: '/studio/models', mode: 'read', visibility: 'default-on', enabled: true, active: true, mounts: [] }
    await page.routeWebSocket('**/api/events*', ws => { socket = ws })
    await page.route('**/memory/**', route => route.fulfill({ json: { devices: {}, queue: { queued: 0, running: [], maxRunningJobs: 1, paused: false }, memoryGovernor: null, leases: null } }))
    await page.route('**/supervisor/**', route => route.fulfill({ status: 404, json: {} }))
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname
      let json = {}
      if (path === '/api/settings') json = { features: { templates: { enabled: true } }, categories: { granted: [], available: [] }, settings: {} }
      else if (path === '/api/nodes') json = { schemaVersion: 1, epoch: 1, dinkster: { version: 'loading-proof', schemaWire: 2 }, packs: {}, nodes: {} }
      else if (path === '/api/mounts/references/retry') {
        mutationStarted = true
        await mutationGate
      } else if (path === '/api/mounts') {
        panelRead = true
        const requestPhase = phase
        if (requestPhase === 'held-failure') {
          refreshStarted = true
          await refreshGate
          return route.fulfill({ status: 503, json: { error: 'Private refresh details' } })
        }
        if (state === 'failure' && !retry) {
          started = true
          if (mode === 'probe') await gate
          else if (delay) await new Promise(resolve => setTimeout(resolve, delay))
          return route.fulfill({ status: 503, json: { error: 'Private folder details' } })
        }
        json = { mounts: currentMounts(), mountChangesAllowed: true }
      } else if (path === '/api/mounts/locations') json = { mounts: currentMounts() }
      else if (path === '/api/models/settings') {
        if (phase === 'held-success' || phase === 'held-retry') {
          refreshStarted = true
          await refreshGate
        }
        if (panelRead && !retry) {
          started = true
          if (mode === 'probe') await gate
          else if (delay) await new Promise(resolve => setTimeout(resolve, delay))
          if (state === 'operator') return route.fulfill({ status: 403, json: { error: 'operator-required' } })
        }
        json = { settings: { version: 1, locations: state === 'empty' ? [] : [model], downloadLocation: null }, locations: state === 'empty' ? [] : [model], revision: 'r1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] }
      } else if (path === '/api/models/downloads') json = { instance: 'proof', jobs: [] }
      else if (path === '/api/templates') json = { templates: [] }
      await route.fulfill({ json })
    })
    await page.goto(url)
    const toggle = page.getByTestId('storage-sidebar-toggle')
    await expect(toggle).toBeVisible()
    if (mode === 'probe') {
      await page.clock.install({ time: new Date('2026-12-01T12:00:00Z') })
      await page.clock.pauseAt(new Date('2026-12-01T12:00:01Z'))
      await page.evaluate(() => {
        const timer = window.setTimeout.bind(window)
        window.storageReadStarts = []
        window.storageMinimumWaits = []
        window.setTimeout = (callback, delay, ...args) => {
          if (delay === 200) window.storageReadStarts.push(performance.now())
          if (delay === 300) window.storageMinimumWaits.push(performance.now())
          return timer(callback, delay, ...args)
        }
      })
    }
    await page.evaluate(() => {
      window.storageAnswers = []
      window.stopStorageFrames = false
      const frame = () => {
        const answer = document.querySelector('[data-testid="storage-folders"] .dinkster-page-load-answer')
        if (answer) window.storageAnswers.push(answer.textContent)
        if (!window.stopStorageFrames) requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
    await toggle.evaluate(element => element.click())
    const panel = page.getByTestId('storage-panel')
    const loading = panel.getByRole('status').filter({ hasText: 'Loading folders' })
    if (mode === 'probe') {
      await page.clock.runFor(32)
      await expect.poll(() => started).toBe(true)
      const elapsed = await page.evaluate(() => performance.now() - window.storageReadStarts[0])
      expect(elapsed).toBeLessThan(199)
      await page.clock.runFor(199 - elapsed)
      await expect(loading).toHaveCount(0)
      await expect(panel.locator('.storage-group-heading')).toHaveCount(0)
      await page.clock.runFor(1)
      await expect(loading).toBeVisible()
      release()
      // Let the real network answer cross the read barrier without advancing timers.
      await expect.poll(() => page.evaluate(() => window.storageMinimumWaits.length)).toBeGreaterThan(0)
      await page.clock.runFor(299)
      await expect(loading).toBeVisible()
      await page.clock.runFor(1)
    } else if (mode === 'before') {
      await expect(panel.locator('[data-mount-id="references"]')).toContainText('17 files')
      await expect(panel).toContainText('No model folders used by this project.')
      await expect(panel.locator('[data-model-location]')).toHaveCount(0)
      await page.screenshot({ path: `${out}/${name}-premature-empty.png` })
    } else if (delay) {
      await expect(loading).toBeVisible()
      await expect(panel.locator('.storage-group-heading')).toHaveCount(0)
      await page.screenshot({ path: `${out}/${name}-loading.png` })
    }
    if (state === 'failure') {
      await expect(panel.getByRole('alert')).toContainText('Could not load')
      await expect(panel).not.toContainText('Private folder details')
    } else if (state === 'empty') await expect(panel).toContainText('No model folders used by this project.')
    else {
      await expect(panel.locator('[data-mount-id="references"]')).toContainText('17 files')
      if (state === 'ready') await expect(panel.locator('[data-model-location="studio"]')).toBeVisible()
      else {
        await expect(panel.locator('[data-model-location]')).toHaveCount(0)
        await expect(panel.getByRole('heading', { name: 'Model folders', exact: true })).toHaveCount(0)
        await expect(panel).not.toContainText('No model folders used by this project.')
      }
    }
    if (mode === 'probe') await page.clock.runFor(250)
    else await page.waitForTimeout(500)
    await page.screenshot({ path: `${out}/${name}-settled.png` })
    const frames = await page.evaluate(() => { window.stopStorageFrames = true; return window.storageAnswers })
    if (state === 'failure') expect(frames).toHaveLength(0)
    else if (mode !== 'before') {
      expect(frames.length).toBeGreaterThan(0)
      expect([...new Set(frames)]).toHaveLength(1)
    }
    if (state === 'failure') {
      retry = true
      await panel.getByRole('button', { name: 'Try again', exact: true }).click()
      if (mode === 'probe') await page.clock.runFor(500)
      await expect(panel.locator('[data-mount-id="references"]')).toBeVisible()
      await expect(panel.getByRole('alert')).toHaveCount(0)
      if (mode === 'capture') await page.waitForTimeout(500)
      await page.screenshot({ path: `${out}/${name}-retry.png` })
    }
    if (mode === 'refresh') {
      const row = panel.locator('[data-mount-id="references"]')
      await row.evaluate(element => { window.retainedStorageRow = element })
      const begin = next => {
        phase = next
        refreshStarted = false
        refreshGate = new Promise(resolve => { finishRefresh = resolve })
      }
      begin('held-success')
      socket.send(JSON.stringify({ type: 'mounts_changed' }))
      await expect.poll(() => refreshStarted).toBe(true)
      await page.waitForTimeout(1000)
      await expect(loading).toHaveCount(0)
      await expect(row).toContainText('17 files')
      expect(await row.evaluate(element => element === window.retainedStorageRow)).toBe(true)
      await page.screenshot({ path: `${out}/${width}-refresh-held.png` })
      finishRefresh()
      await expect(row).toContainText('29 files')
      await row.evaluate(element => { window.retainedStorageRow = element })
      begin('held-failure')
      socket.send(JSON.stringify({ type: 'mounts_changed' }))
      await expect.poll(() => refreshStarted).toBe(true)
      finishRefresh()
      await expect(panel.getByRole('alert')).toContainText('Could not load storage')
      await expect(panel).not.toContainText('Private refresh details')
      await expect(row).toContainText('29 files')
      expect(await row.evaluate(element => element === window.retainedStorageRow)).toBe(true)
      await page.waitForTimeout(500)
      await page.screenshot({ path: `${out}/${width}-refresh-failed.png` })
      begin('held-retry')
      await panel.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect.poll(() => refreshStarted).toBe(true)
      await page.waitForTimeout(1000)
      await expect(row).toContainText('29 files')
      expect(await row.evaluate(element => element === window.retainedStorageRow)).toBe(true)
      await page.screenshot({ path: `${out}/${width}-refresh-retrying.png` })
      finishRefresh()
      await expect(row).toContainText('41 files')
      await expect(panel.getByRole('alert')).toHaveCount(0)
      await page.waitForTimeout(500)
      await page.screenshot({ path: `${out}/${width}-refresh-recovered.png` })
    }
    if (mode === 'isolation') {
      const row = panel.locator('[data-mount-id="references"]')
      const begin = next => {
        phase = next
        refreshStarted = false
        refreshGate = new Promise(resolve => { finishRefresh = resolve })
      }
      const drain = async response => {
        await (await response).finished()
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      }
      begin('held-success')
      socket.send(JSON.stringify({ type: 'mounts_changed' }))
      await expect.poll(() => refreshStarted).toBe(true)
      await row.getByRole('button', { name: 'Actions for references' }).click()
      await page.getByRole('menuitem', { name: 'Read again', exact: true }).click()
      await expect.poll(() => mutationStarted).toBe(true)
      const stale = page.waitForResponse(response => new URL(response.url()).pathname === '/api/models/settings')
      finishRefresh()
      await drain(stale)
      await expect(row).toContainText('17 files')
      await expect(panel.getByRole('alert')).toHaveCount(0)
      phase = 'mutation-result'
      finishMutation()
      await expect(row).toContainText('71 files')
      for (const failure of [false, true]) {
        begin(failure ? 'held-failure' : 'held-success')
        socket.send(JSON.stringify({ type: 'mounts_changed' }))
        await expect.poll(() => refreshStarted).toBe(true)
        await toggle.click()
        await expect(panel).toHaveCount(0)
        phase = 'reopened'
        await toggle.click()
        await expect(row).toContainText('41 files')
        await row.evaluate(element => { window.retainedStorageRow = element })
        const late = page.waitForResponse(response => new URL(response.url()).pathname === (failure ? '/api/mounts' : '/api/models/settings'))
        finishRefresh()
        await drain(late)
        await expect(row).toContainText('41 files')
        await expect(panel.getByRole('alert')).toHaveCount(0)
        expect(await row.evaluate(element => element === window.retainedStorageRow)).toBe(true)
      }
      await page.screenshot({ path: `${out}/${width}-isolation-preserved.png` })
    }
    if (mode === 'overlap') {
      phase = 'held-failure'
      refreshGate = new Promise(resolve => { finishRefresh = resolve })
      socket.send(JSON.stringify({ type: 'mounts_changed' }))
      await expect.poll(() => refreshStarted).toBe(true)
      finishRefresh()
      await expect(panel.getByRole('alert')).toContainText('Could not load storage')
      const row = panel.locator('[data-mount-id="references"]')
      await row.getByRole('button', { name: 'Actions for references' }).click()
      await page.getByRole('menuitem', { name: 'Read again', exact: true }).click()
      await expect.poll(() => mutationStarted).toBe(true)
      phase = 'overlapping-retry'
      await panel.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect(row).toContainText('41 files')
      await expect(panel.getByRole('alert')).toHaveCount(0)
      await row.getByRole('button', { name: 'Actions for references' }).click()
      await expect(page.getByRole('menuitem', { name: 'Read again', exact: true })).toBeDisabled()
      await page.keyboard.press('Escape')
      phase = 'mutation-result'
      finishMutation()
      await expect(row).toContainText('71 files')
      await expect(panel.getByRole('alert')).toHaveCount(0)
      await page.screenshot({ path: `${out}/${width}-overlap-preserved.png` })
    }
    expect(errors).toEqual([])
    const video = mode !== 'probe' ? page.video() : undefined
    await context.close()
    if (video) await video.saveAs(`${out}/${name}.webm`)
    results.push({ name, frames: frames.length, errors, eventSocket: socket !== undefined })
    writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2))
  }
} finally { await browser.close() }
