import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

const [url, out, comparison, host = 'canvas'] = process.argv.slice(2)
if (!url || !out) throw new Error('Usage: node scripts/capture-upload-destination-loading.mjs <test-mode-app-url> <new-output-directory> [before|after] [canvas|board|painter]')
if (!['canvas', 'board', 'painter'].includes(host)) throw new Error('Host must be canvas, board or painter')
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) if (!process.env[key]) throw new Error(`${key} must name lane-local state`)
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('CPU isolation required')
mkdirSync(out)
const mounts = [{ id: 'plates', path: '/studio/plates', mode: 'readwrite', state: 'ready' }]
const chunk = (kind, data) => {
  const output = new Uint8Array(12 + data.length)
  new DataView(output.buffer).setUint32(0, data.length)
  output.set(new TextEncoder().encode(kind), 4)
  output.set(data, 8)
  let crc = 0xffffffff
  for (const byte of output.subarray(4, 8 + data.length)) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  new DataView(output.buffer).setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0)
  return [...output]
}
const header = new Uint8Array(13)
new DataView(header.buffer).setUint32(0, 1)
new DataView(header.buffer).setUint32(4, 1)
header[8] = 8
header[9] = 6
const png = [137, 80, 78, 71, 13, 10, 26, 10, ...chunk('IHDR', header), ...chunk('IDAT', deflateSync(Uint8Array.from([0, 0, 0, 0, 0]))), ...chunk('IEND', new Uint8Array())]
const catalog = { schemaVersion: 1, epoch: 1, dinkster: { version: 'loading-proof', schemaWire: 2 }, packs: {}, nodes: {
  'dinkster.image.load_image': { schemaVersion: 2, nodeType: 'dinkster.image.load_image', displayName: 'Load Image', category: 'image', body: [
    { kind: 'input', id: 'image', required: true, type: { kind: 'asset', element: { kind: 'concrete', types: ['comfy.IMAGE'] } }, widget: { type: 'ASSET', accept: ['image/*'], kind: 'media/image' } },
    { kind: 'output', id: 'image', type: { kind: 'concrete', types: ['comfy.IMAGE'] } },
  ] },
  'dinkster.image.painter': { schemaVersion: 2, nodeType: 'dinkster.image.painter', displayName: 'Painter', category: 'image', body: [
    { kind: 'state', id: 'mask', type: { kind: 'concrete', types: ['ASSET'] }, partOfRun: true },
    { kind: 'editor', id: 'mask', widget: { type: 'PAINTER', writes: { mask: 'mask' }, reads: {} } },
  ] },
} }
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (const width of [1440, 700]) for (const delay of comparison === 'before' ? [1000] : [0, 1000]) for (const mode of comparison === 'before' ? ['unavailable'] : ['known', 'unavailable', 'failure', 'refusal']) {
    const name = `${host}-${width}-${delay}-${mode}`
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: 'dark', recordVideo: { dir: out, size: { width, height: 1000 } } })
    const page = await context.newPage()
    let deciding = false
    let release
    const gate = new Promise(resolve => { release = resolve })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.routeWebSocket('**/api/events*', () => {})
    await page.route('**/supervisor/**', route => route.fulfill({ status: 404, json: {} }))
    await page.route('**/memory/**', route => route.fulfill({ status: 503, json: {} }))
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname
      if (deciding && ['/api/mounts', '/api/mounts/locations'].includes(path)) {
        if (delay) await gate
        if (mode === 'failure' || mode === 'refusal') return route.fulfill({ status: mode === 'failure' ? 503 : 403, json: { error: 'Private probe detail' } })
      }
      let json = {}
      if (path === '/api/nodes') json = catalog
      else if (path === '/api/mounts') json = { mounts, mountChangesAllowed: false }
      else if (path === '/api/mounts/locations') json = { mounts, activeMounts: mounts, importMount: mode === 'unavailable' ? null : 'plates' }
      else if (path === '/api/models/settings') json = { settings: { version: 1, locations: [], downloadLocation: null }, locations: [], revision: 'r1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [] }
      else if (path === '/api/models/downloads') json = { instance: 'proof', jobs: [] }
      else if (path === '/api/models/visibility') json = { hidden: [] }
      else if (path === '/api/templates') json = { templates: [] }
      else if (path.endsWith('/needs')) json = { canWrite: false, hasInstalledNodes: true, packs: [], extra: [], unknown: [] }
      else if (path === '/api/projects/default') json = { project: { id: 'default', name: 'Default', created: '2026-12-02', revision: 3, deleted: false } }
      else if (path.endsWith('/library')) json = { records: [] }
      await route.fulfill({ json })
    })
    await page.goto(url)
    await page.waitForFunction(() => window.__dinksterTest?.app?.backends.get()[0]?.registry.get()?.schemas.size === 2).catch(async cause => {
      writeFileSync(`${out}/${name}-diagnostic.json`, JSON.stringify(await page.evaluate(() => ({ text: document.body.innerText, schemas: [...window.__dinksterTest.app.backends.get()[0].registry.get().schemas.keys()] })), null, 2))
      throw cause
    })
    await expect(page.getByTestId('graph-canvas')).toBeVisible()
    if (host === 'board') {
      await page.evaluate(async () => {
        const app = window.__dinksterTest.app
        app.settings.set('features.board.enabled', true)
        await app.commands.get('board.new').run()
      })
      await expect(page.locator('.dinkster-board')).toBeVisible()
    } else if (host === 'painter') {
      await page.evaluate(async () => {
        await window.__dinksterTest.app.openDocument({
          format: 'dinkster-workflow', formatVersion: 1, lineage: 'painter-destination', root: 'g0',
          graphs: { g0: { id: 'g0', name: 'Painting', nodes: { paint: { id: 'paint', type: 'dinkster.image.painter', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
          view: { graphs: { g0: { nodes: { paint: { position: { x: 40, y: 40 }, size: { width: 300, height: 200 } } } } } },
        }, 'Painter')
        window.__dinksterTest.renderer.setViewport({ x: 0, y: 0, scale: 1 })
      })
      await page.waitForFunction(() => window.__dinksterTest.renderer.getScene().nodes.some(node => node.id === 'paint' && node.layout.rows.some(row => row.kind === 'widget' && row.inputId === 'mask')))
    }
    deciding = true
    if (host === 'painter') {
      const point = await page.evaluate(() => {
        const node = window.__dinksterTest.renderer.getScene().nodes.find(node => node.id === 'paint')
        const row = node.layout.rows.find(row => row.kind === 'widget' && row.inputId === 'mask')
        const bounds = document.querySelector('[data-testid=graph-canvas]').getBoundingClientRect()
        return { x: bounds.left + node.x + node.layout.width / 2, y: bounds.top + node.y + row.y + row.height / 2 }
      })
      await page.mouse.click(point.x, point.y)
    } else await (host === 'board' ? page.locator('.dinkster-board') : page.getByTestId('graph-canvas')).evaluate((canvas, bytes) => {
      const transfer = new DataTransfer()
      transfer.items.add(new File([Uint8Array.from(bytes)], 'scene.png', { type: 'image/png' }))
      canvas.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: 420, clientY: 320, dataTransfer: transfer }))
    }, png)
    const dialog = page.getByTestId(host === 'painter' ? 'widget-modal-surface' : `${host}-import-dialog`)
    const action = host === 'painter' ? dialog.getByRole('button', { name: 'Apply', exact: true }) : dialog.getByTestId(`${host}-import-confirm`)
    await expect(dialog).toBeVisible()
    const shellGeometry = () => dialog.evaluate((element, host) => [element.querySelector('.dock-header'), element.querySelector(host === 'painter' ? '.widget-modal-help' : '.canvas-import-choice > p'), element.querySelector('.product-action-footer')].map(node => {
      if (!node) throw new Error('Import shell region missing')
      const { x, y, width, height } = node.getBoundingClientRect()
      return { x, y, width, height }
    }), host)
    let loadingGeometry
    if (delay) {
      if (comparison !== 'before') {
        await expect(dialog.getByRole('status')).toContainText('Loading import destination')
        await expect(dialog.getByTestId('upload-destination')).toHaveCount(0)
        await expect(action).toHaveCount(0)
      } else await expect(dialog.getByTestId('upload-destination-folder')).toBeVisible()
      loadingGeometry = await shellGeometry()
      await page.screenshot({ path: `${out}/${name}-loading.png` })
      await page.waitForTimeout(1000)
      release()
    }
    if (mode === 'known' || mode === 'unavailable') {
      await expect(dialog.getByTestId('upload-destination-folder')).toBeVisible()
      await expect(action).toBeVisible()
      await expect(dialog).toContainText('Remember for this project')
      await expect(dialog).toContainText(mode === 'known' ? 'Imports folder' : 'The imports folder cannot be used')
    } else {
      await expect(dialog).toContainText(mode === 'failure' ? 'Could not load storage settings' : 'You do not have access')
      await expect(dialog.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(mode === 'failure' ? 1 : 0)
      await expect(action).toHaveCount(0)
    }
    await expect(dialog).not.toContainText('Private probe detail')
    await page.waitForTimeout(700)
    const settledGeometry = await shellGeometry()
    if (loadingGeometry && comparison !== 'before') expect(settledGeometry).toEqual(loadingGeometry)
    await page.screenshot({ path: `${out}/${name}-settled.png` })
    if (host === 'painter' && (mode === 'known' || mode === 'unavailable')) {
      const destination = mode === 'unavailable' ? dialog.getByText('The imports folder cannot be used. Choose another folder.', { exact: true }) : dialog.getByTestId('upload-destination-remember')
      await destination.scrollIntoViewIfNeeded()
      await expect(destination).toBeInViewport({ ratio: 1 })
      await expect(action).toBeInViewport({ ratio: 1 })
      const destinationBounds = await destination.boundingBox()
      const footerBounds = await dialog.locator('.product-action-footer').boundingBox()
      expect(destinationBounds.y + destinationBounds.height).toBeLessThanOrEqual(footerBounds.y)
      expect(await shellGeometry()).toEqual(settledGeometry)
      await page.screenshot({ path: `${out}/${name}-destination.png` })
    }
    expect(errors).toEqual([])
    const video = page.video()
    await context.close()
    results.push({ name, errors, loadingGeometry, settledGeometry, video: await video.path() })
    writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2))
  }
} finally { await browser.close() }
