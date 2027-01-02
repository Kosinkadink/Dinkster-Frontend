import { readFileSync } from 'node:fs'
import { expect, mockProjectPacks, nativeTest as test, settleWorkflow, waitForWorkspaceReady } from './fixtures.js'

// PRs check work, not elapsed time. Run playwright.canvas.config.ts for timings.
test.use({ viewport: { width: 1740, height: 1080 } })

// Headless Linux, one warmup and five rounds on the fixed editor. Each pair
// is median input-to-paint and median worst frame gap over the next 650 ms.
const reference = {
  chromium: { hover: [22, 17], place: [57, 33], paste: [66, 57], wire: [67, 37],
    connect: [57, 33], 'reverse connect': [57, 33], 'undo connect': [47, 54],
    'undo place': [47, 54], 'undo paste': [50, 48], 'undo wire': [48, 19] },
  firefox: { hover: [18, 18], place: [107, 46], paste: [80, 43], wire: [122, 22],
    connect: [107, 46], 'reverse connect': [107, 46], 'undo connect': [86, 19],
    'undo place': [86, 19], 'undo paste': [69, 20], 'undo wire': [84, 26] },
} as const
type Action = keyof typeof reference.chromium

function denseDocument() {
  const graphs: Record<string, unknown> = {}, views: Record<string, unknown> = {}
  for (let g = 0; g <= 15; g++) {
    const id = `g${g}`, nodes: Record<string, unknown> = {}, positions: Record<string, unknown> = {}
    for (let i = 0; i < (g ? 12 : 120); i++) {
      const key = `n${i}`, frame = !g && i >= 105
      const type = frame ? `#g${i - 104}` : !g && i === 7 ? '#closed'
        : !g && i === 1 ? 'dinkster.image.image_invert'
        : (!g && ((i >= 3 && i <= 5) || (i >= 8 && i < 32))) || (g === 1 && i === 0) ? 'dinkster.image.preview_image' : 'dinkster.image.empty_image'
      nodes[key] = { id: key, type, values: !g && i === 2 ? { width: 0 } : {} }
      positions[key] = { position: { x: 150 + (i % 4) * 470, y: 240 + Math.floor(i / 4) * 560 },
        ...(frame ? { frame: { open: true, width: 900, height: 800 } } : {}) }
    }
    // Both an open and a closed subgraph already receive this fixed output.
    // The reverse drop feeds a wired component, not just an isolated sink.
    const links = g ? {} : Object.fromEntries([3, 4, 5, 7, 105, ...Array.from({ length: 24 }, (_, j) => j + 8)].map(i => [`feed${i}`, {
      id: `feed${i}`, from: { node: i >= 8 && i < 32 ? 'n1' : 'n0', port: 'IMAGE' }, to: { node: `n${i}`, port: 'images' },
    }]))
    const body = g === 1 ? [{ kind: 'input', id: 'images', binds: { kind: 'port', node: 'n0', port: 'images' } }] : []
    graphs[id] = { id, name: id, nodes, links, nets: {}, reroutes: {}, nextOrdinal: 120, ...(g ? { boundary: { body } } : {}) }
    views[id] = { nodes: positions }
  }
  graphs.closed = { id: 'closed', name: 'Closed', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
    nodes: { view: { id: 'view', type: 'dinkster.image.preview_image', values: {} } },
    boundary: { body: [{ kind: 'input', id: 'images', binds: { kind: 'port', node: 'view', port: 'images' } }] } }
  return { format: 'dinkster-workflow', formatVersion: 1, lineage: 'dense-edits', root: 'g0', graphs, view: { graphs: views } }
}

test('dense frame edits and repeated Run hover bound main-thread work', async ({ page, browserName }, info) => {
  const bench = info.project.name.startsWith('bench-')
  test.setTimeout(bench ? 180_000 : 60_000)
  await page.route('/memory/status', route => route.fulfill({ status: 404 }))
  await page.route('/api/**', route => route.fulfill({ status: 404 }))
  await mockProjectPacks(page)
  const catalog = JSON.parse(readFileSync(new URL('../../core/fixtures/recorded-edits-catalog.json', import.meta.url), 'utf8'))
  // The recording has no accompanying extension snapshot server.
  delete catalog.extensionSnapshotDigest
  await page.route('**/api/nodes*', route => route.fulfill({ json: catalog }))
  await page.route('/supervisor/**', route => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async doc => { await window.__dinksterTest!.app.openDocument(doc, 'Dense') }, denseDocument())
  await settleWorkflow(page)
  expect(await page.evaluate(() => {
    const { app, renderer } = window.__dinksterTest!
    renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    return app.adjustments.undoAdjustments(app.activeTab()!.id)
  })).toBe(true)
  await settleWorkflow(page)
  const { source, sink, origin, nodes, initialLinks } = await page.evaluate(() => {
    const scene = window.__dinksterTest!.renderer!.getScene()
    const { x, y } = document.querySelector('canvas.graph-canvas')!.getBoundingClientRect()
    const target = (id: string, direction: string) => {
      const n = scene.nodes.find(n => n.id === id)!
      const pin = n.layout.pins.find(p => p.direction === direction && p.portId === (direction === 'out' ? 'IMAGE' : 'image'))!
      return { x: x + n.x + (pin.x ?? (direction === 'out' ? n.layout.width : 0)), y: y + n.y + pin.y,
        header: [x + n.x + 80, y + n.y + 12] as [number, number] }
    }
    return { source: target('n0', 'out'), sink: target('n1', 'in'), origin: { x, y }, nodes: scene.nodes.length, initialLinks: scene.links.length }
  })
  expect(nodes).toBeGreaterThanOrEqual(300)
  const samples = new Map<Action, number[][]>()
  async function measure(name: Action | 'delete' | 'restore', action: () => Promise<void>, nodeDelta = 0, links = 0, highlight?: string) {
    const probe = await page.evaluateHandle(({ expected, links, highlight, follow }) => {
      const bridge = window.__dinksterTest!, renderer = bridge.renderer!
      let start = 0
      const begin = (event: Event) => {
        if (event instanceof KeyboardEvent && event.key === 'Control') return
        start ||= event.timeStamp
      }
      const events = highlight ? ['pointermove'] : ['pointerdown', 'pointerup', 'keydown']
      for (const event of events) window.addEventListener(event, begin, true)
      const frames = renderer as typeof renderer & { onFrame(cb: () => void): () => void }
      const done = bridge.countWorkUntilDone(async () => {
        await new Promise<void>(resolve => {
          const off = frames.onFrame(() => {
            const scene = renderer.getScene()
            if (!start || scene.nodes.length !== expected || scene.links.length !== links ||
              (highlight && !renderer.getScopeHighlight()?.nodes.has(highlight))) return
            off()
            // The next rAF after the renderer drew the changed scene bounds its paint.
            requestAnimationFrame(() => resolve())
          })
        })
        for (const event of events) window.removeEventListener(event, begin, true)
        const paint = performance.now()
        let last = paint, gap = 0
        do {
          await new Promise(requestAnimationFrame)
          const now = performance.now()
          gap = Math.max(gap, now - last)
          last = now
        } while (last - paint < follow)
        return [paint - start, gap]
      })
      return { done }
    }, { expected: nodes + nodeDelta, links: initialLinks + links, highlight, follow: bench ? 650 : 50 })
    await action()
    const { counts, result } = await probe.evaluate(p => p.done)
    await probe.dispose()
    if (bench) console.log(name, JSON.stringify(counts), result)
    if (name !== 'delete' && name !== 'restore') {
      const rows = samples.get(name) ?? []
      rows.push(result)
      samples.set(name, rows)
    }
    expect.soft(counts.scenes, name).toBe(0)
    expect.soft(counts.nodeLayouts, name).toBe(0)
    expect.soft(counts.interfaceRequests, name).toBeLessThanOrEqual(highlight ? 0 : 20)
    expect.soft(counts.typeSolves, name).toBe(0)
    await settleWorkflow(page)
  }
  const blank = [origin.x + 540, origin.y + 700] as const
  async function hover(target: typeof source, id: string, links: number) {
    await page.mouse.click(...target.header)
    const button = await page.waitForFunction(() => {
      const hit = window.__dinksterTest!.renderer!.getToolboxLayout()?.buttons.find(b => b.button.id === 'core.queueUpToHere')
      return hit && !hit.button.disabled && !hit.button.reason && { x: hit.x + hit.size / 2, y: hit.y + hit.size / 2 }
    })
    const point = await button.jsonValue()
    if (!point) throw new Error('Missing Run button')
    await page.mouse.move(...blank)
    await measure('hover', () => page.mouse.move(origin.x + point.x, origin.y + point.y), 0, links, id)
    expect(await page.evaluate(() => [...window.__dinksterTest!.renderer!.getScopeHighlight()!.nodes].sort())).toEqual(links ? ['n0', 'n1'] : [id])
    await page.mouse.click(...blank)
  }
  for (let i = 0; i < (bench ? 6 : 1); i++) {
    if (i === 1) samples.clear()
    await hover(source, 'n0', 0)
    await hover(source, 'n0', 0)
    await page.mouse.dblclick(...blank)
    const input = page.locator('.node-palette input')
    await input.fill('Empty Image')
    await expect(page.locator('.node-palette')).toContainText('Empty Image')
    await input.press('Enter')
    await expect(input).toBeHidden()
    await page.mouse.move(...blank)
    await measure('place', () => page.mouse.click(...blank), 1)
    await measure('undo place', () => page.keyboard.press('Control+z'))
    await page.mouse.click(...source.header)
    await page.keyboard.press('Control+c')
    await page.mouse.move(...blank)
    await measure('paste', () => page.keyboard.press('Control+v'), 1)
    await measure('undo paste', () => page.keyboard.press('Control+z'))
    await page.mouse.move(source.x, source.y)
    await page.mouse.down()
    await page.mouse.move(sink.x, sink.y, { steps: 6 })
    await measure('wire', () => page.mouse.up(), 0, 1)
    await hover(sink, 'n1', 1)
    await measure('undo wire', () => page.keyboard.press('Control+z'))
    const original = await page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes))
    for (const [pin, query, action] of [
      [source, 'Invert Image Colors', 'connect'],
      [sink, 'Empty Image', 'reverse connect'],
    ] as const) {
      await page.mouse.move(pin.x, pin.y)
      await page.mouse.down()
      await page.mouse.move(...blank, { steps: 6 })
      await page.mouse.up()
      await input.fill(query)
      await input.press('Enter')
      await expect(input).toBeHidden()
      await page.mouse.move(...blank)
      await measure(action, () => page.mouse.click(...blank), 1, 1)
      const { added, link, selected } = await page.evaluate(ids => {
        const graph = window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!
        const added = Object.values(graph.nodes).find(n => !ids.includes(n.id))
        const link = Object.values(graph.links).find(l => ('node' in l.from && l.from.node === added?.id) || ('node' in l.to && l.to.node === added?.id))
        return { added, link, selected: [...window.__dinksterTest!.controller!.getSelection()] }
      }, original)
      expect(added?.type).toBe(action === 'connect' ? 'dinkster.image.image_invert' : 'dinkster.image.empty_image')
      expect(selected).toEqual([added!.id])
      expect(link).toMatchObject(action === 'connect'
        ? { from: { node: 'n0', port: 'IMAGE' }, to: { node: added!.id, port: 'image' } }
        : { from: { node: added!.id, port: 'IMAGE' }, to: { node: 'n1', port: 'image' } })
      await measure('undo connect', () => page.keyboard.press('Control+z'))
    }
  }
  if (!bench) {
    await page.mouse.click(...source.header)
    await measure('delete', () => page.keyboard.press('Delete'), -1, -5)
    await measure('restore', () => page.keyboard.press('Control+z'))
    return
  }
  if (browserName === 'webkit') throw new Error('No WebKit baseline')
  for (const [name, rows] of samples) {
    const baseline = reference[browserName][name]
    for (const [index, metric] of ['paint', 'gap'].entries()) {
      const values = rows.map(row => row[index]!).sort((a, b) => a - b)
      const median = values[Math.floor(values.length / 2)]!
      const good = baseline[index]!
      console.log(`${browserName} ${name} ${metric}: ${median.toFixed(1)} ms (reference ${good} ms)`)
      // Allow scheduler variation and one missed refresh, never rebase on the run under test.
      expect.soft(median, `${name} ${metric}`).toBeLessThanOrEqual(good * 1.5 + 17)
    }
  }
})
