/**
 * A document tick that rebuilds a content-identical scene for the displayed
 * graph (an edit in another graph, a workspace-session swap re-reading an
 * equal document) must not disturb an in-flight link drag: the renderer
 * keeps the installed scene, so scene-replacement listeners never fire and
 * the drag commits normally on release. Issue #213.
 */
import { expect, test, waitForWorkspaceReady, type Page } from './fixtures.js'

async function identityViewport(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
}

async function pinPoint(
  page: Page,
  nodeId: string,
  direction: 'in' | 'out',
  portId: string,
): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ({ nodeId, direction, portId }) => {
      const node = window.__dinksterTest!.renderer!.getScene().nodes.find((n) => n.id === nodeId)
      if (!node) throw new Error(`no scene node '${nodeId}'`)
      const pin = node.layout.pins.find((p) => p.direction === direction && p.portId === portId)
      if (!pin) throw new Error(`no pin ${direction}:${portId} on '${nodeId}'`)
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return {
        x: rect.left + node.x + (direction === 'out' ? node.layout.width : 0),
        y: rect.top + node.y + pin.y,
      }
    },
    { nodeId, direction, portId },
  )
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker
    const progress = { completed: 0, pending: 0 }
    Object.assign(window, { sceneRebuildProgress: progress })
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        if (!String(url).includes('workflow-scenes-worker-entry')) return
        const pending = new Set<number>()
        const send = this.postMessage.bind(this)
        const terminate = this.terminate.bind(this)
        this.terminate = () => {
          progress.pending -= pending.size
          pending.clear()
          terminate()
        }
        this.postMessage = (data: { id: number; input?: unknown }) => {
          if (data.input !== undefined && !pending.has(data.id)) { pending.add(data.id); progress.pending++ }
          send(data)
        }
        this.addEventListener('message', ({ data }) => {
          if (data.reads !== undefined || !pending.delete(data.id)) return
          queueMicrotask(() => { progress.pending--; progress.completed++ })
        })
      }
    }
  })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  const failures = await page.evaluate(async () => {
    const IMAGE = { kind: 'concrete', name: 'IMAGE' }
    const schemaOf = (type: string, items: unknown[]) =>
      ({ type, displayName: type, category: 'test', source: 'v3', isOutputNode: false, body: items })
    window.__dinksterTest!.app.registerSchemas([
      schemaOf('RebuildSrcTest', [
        { kind: 'input', id: 'rate', type: { kind: 'concrete', name: 'FLOAT' }, default: 48,
          widget: { widgetType: 'FLOAT', options: {}, default: 48 } },
        { kind: 'input', id: 'fps', type: { kind: 'concrete', name: 'FLOAT' }, default: 24,
          automatic: { formula: 'rate / 4' }, widget: { widgetType: 'FLOAT', options: {}, default: 24 } },
        { kind: 'input', id: 'duration', type: { kind: 'concrete', name: 'FLOAT' }, default: 0,
          widget: { widgetType: 'FLOAT', options: {}, default: 0 } },
        { kind: 'output', id: 'out', type: IMAGE, mediaFacts: { duration: { formula: 'duration' } } },
      ]),
      schemaOf('RebuildSnkTest', [{ kind: 'input', id: 'in', type: IMAGE, optional: false }]),
    ] as never)
    return (await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'scene-rebuild-drag', root: 'g0',
      graphs: {
        g0: {
          id: 'g0', name: 'root',
          nodes: {
            src: { id: 'src', type: 'RebuildSrcTest', values: {} },
            snk: { id: 'snk', type: 'RebuildSnkTest', values: {} },
            inst: { id: 'inst', type: '#sub', values: {} },
          },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 10,
        },
        sub: {
          id: 'sub', name: 'sub',
          nodes: { inner: { id: 'inner', type: 'RebuildSrcTest', values: {} } },
          links: {}, nets: {}, reroutes: {},
          boundary: { body: [{ kind: 'output', id: 'r', binds: { kind: 'port', node: 'inner', port: 'out' } }] },
          nextOrdinal: 10,
        },
      },
      view: { graphs: {
        g0: { nodes: {
          src: { position: { x: 100, y: 150 } },
          snk: { position: { x: 500, y: 150 } },
          inst: { position: { x: 100, y: 420 } },
        } },
        sub: { nodes: { inner: { position: { x: 50, y: 50 } } } },
      } },
    }, 'Scene rebuild drag'))
  })
  expect(failures).toEqual([])
  await identityViewport(page)
})

test('a link drag survives equal rebuilt contexts but cancels for changed context or layout', async ({ page }, info) => {
  const progress = () => page.evaluate(() =>
    (window as unknown as { sceneRebuildProgress: { completed: number; pending: number } }).sceneRebuildProgress)
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.map((node) => node.id).sort(),
  )).toEqual(['inst', 'snk', 'src'])
  await expect.poll(async () => (await progress()).pending).toBe(0)
  const from = await pinPoint(page, 'src', 'out', 'out')
  const to = await pinPoint(page, 'snk', 'in', 'in')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2)
  await page.mouse.move(to.x, to.y)

  const ghostBefore = await page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getOverlay() as { ghostLink?: object }).ghostLink !== undefined)
  expect(ghostBefore).toBe(true)

  // Mid-drag, edit the OTHER graph: docTick fires, the displayed graph's
  // scene rebuilds with identical content - the same shape a workspace
  // session swap produces.
  const completed = (await progress()).completed
  const moved = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    return (await app.dispatchTo(app.activeTab()!, {
      command: 'node.move',
      params: { graphId: 'sub', positions: { inner: { x: 80, y: 90 } } },
    })).ok
  })
  expect(moved).toBe(true)
  await expect.poll(async () => (await progress()).completed).toBeGreaterThan(completed)
  await expect.poll(async () => (await progress()).pending).toBe(0)

  // The drag is still alive: its ghost noodle survived the rebuild.
  const ghostAfter = await page.evaluate(() =>
    (window.__dinksterTest!.renderer!.getOverlay() as { ghostLink?: object }).ghostLink !== undefined)
  expect(ghostAfter).toBe(true)
  await page.screenshot({ path: info.outputPath('drag-after-equal-rebuild.png') })

  await page.mouse.up()
  await expect.poll(() => page.evaluate(() =>
    Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.links).some((l) =>
      'node' in l.from && l.from.node === 'src' && 'node' in l.to && l.to.node === 'snk' && l.to.port === 'in'))).toBe(true)
  const links = await page.evaluate(() =>
    Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs['g0']!.links))

  for (const invocation of [
    ...[12, 0, 24, 25].map((value) => ({ command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'src', inputId: 'duration', value } })),
    { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'src', inputId: 'rate', value: 72 } },
    { command: 'node.move', params: { graphId: 'g0', positions: { snk: { x: 600, y: 150 } } } },
  ]) {
    await expect.poll(async () => (await progress()).pending).toBe(0)
    const input = await pinPoint(page, 'snk', 'in', 'in')
    await page.mouse.move(input.x, input.y)
    await page.mouse.down()
    await page.mouse.move(900, 700)
    expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay().ghostLink !== undefined)).toBe(true)
    expect(await page.evaluate(async (invocation) => {
      const app = window.__dinksterTest!.app
      return (await app.dispatchTo(app.activeTab()!, invocation as never)).ok
    }, invocation)).toBe(true)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay().ghostLink !== undefined)).toBe(false)
    await page.mouse.up()
    expect(await page.evaluate(() => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.links))).toEqual(links)
  }
})
