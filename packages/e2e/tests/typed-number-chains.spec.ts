import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

test('typed chains close, edit and reopen with their saved ratio or shared number', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1900, height: 1000 })
  const schemas = Object.fromEntries(['keep_ratio', 'share_number'].map(behavior => [behavior, {
    schemaVersion: 2, displayName: behavior, category: 'test',
    body: (behavior === 'keep_ratio' ? ['wide', 'tall'] : ['left', 'top', 'right', 'bottom']).map(id => ({
      kind: 'input', id, default: 0, required: true, type: { kind: 'concrete', types: ['INT'] },
      widget: { type: 'NUMBER', min: 0, max: 4096, chain: {
        members: behavior === 'keep_ratio' ? ['wide', 'tall'] : ['left', 'top', 'right', 'bottom'], behavior,
      } },
    })),
  }]))
  await page.route('**/api/nodes*', route => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'typed-chain-test', schemaWire: 2 }, nodes: schemas,
  } }))
  await page.addInitScript(() => {
    const state = window as typeof window & { holdChainScenes?: boolean; heldChainScenes?: number; releaseChainScenes?: () => void }
    const pending: Array<() => void> = []
    const NativeWorker = window.Worker
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        if (String(url).includes('workflow-scenes-thread-worker-entry')) {
          this.addEventListener('message', event => {
            if (!state.holdChainScenes || !Array.isArray(event.data.result) ||
              !event.data.result.some((entry: { fields?: unknown }) => entry.fields !== undefined)) return
            event.stopImmediatePropagation()
            pending.push(() => this.dispatchEvent(new MessageEvent('message', { data: event.data })))
            state.heldChainScenes = pending.length
          })
        }
      }
    }
    state.releaseChainScenes = () => {
      state.holdChainScenes = false
      for (const release of pending.splice(0)) release()
    }
  })
  await page.goto('/')
  await waitForWorkspaceReady(page, 2)
  await page.evaluate(async () => {
    const nodes = Object.fromEntries(['ratio-open', 'ratio-closed', 'sides-open', 'sides-closed'].map(id => [id, {
      id, title: id, type: id.startsWith('ratio') ? 'keep_ratio' : 'share_number',
      values: id.startsWith('ratio') ? { wide: 1024, tall: 576 } : { left: 10, top: 20, right: 30, bottom: 40 },
    }]))
    const app = window.__dinksterTest!.app
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'typed-chains', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Typed chains', nextOrdinal: 5, nodes, links: {}, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: Object.fromEntries(Object.keys(nodes).map((id, index) => [id, {
        position: { x: 40 + index * 300, y: 80 }, size: { width: 260, height: 180 },
      }])) } } },
    }, 'Typed chains')
    await app.enableWorkspaceAuthority()
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(4)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 20, y: 20, scale: 1 }))
  const node = (id: string) => page.evaluate(id => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes[id]!, id)
  const toggle = async (id: string) => {
    const point = await page.evaluate(id => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find(node => node.id === id)!
      const row = node.layout.rows.find(row => row.kind === 'widget' && row.shapeChain !== undefined)!
      if (row.kind !== 'widget') throw new Error('Missing chain')
      const peer = node.layout.rows.find(other => other.kind === 'widget' && other.inputId === row.shapeChain!.peer)!
      const view = renderer.getViewport()
      const box = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: box.left + view.x + (node.x + row.inset! + row.width! + 12) * view.scale,
        y: box.top + view.y + (node.y + (row.y + row.height / 2 + peer.y + peer.height / 2) / 2) * view.scale }
    }, id)
    await page.mouse.click(point.x, point.y)
  }
  const edit = async (id: string, inputId: string, value: number) => {
    expect(await page.evaluate(async ({ id, inputId, value }) => {
      const app = window.__dinksterTest!.app
      return (await app.dispatchEditInBackground(app.activeTab()!, { command: 'node.setValue',
        params: { graphId: 'g0', nodeId: id, inputId, value } })).ok
    }, { id, inputId, value })).toBe(true)
  }
  for (const id of ['ratio-open', 'sides-open']) {
    for (const closed of [false, true]) {
      if (closed) await toggle(id)
      await expect.poll(() => page.evaluate(id => {
        const node = window.__dinksterTest!.renderer!.getScene().nodes.find(node => node.id === id)!
        const row = node.layout.rows.find(row => row.kind === 'widget' && row.shapeChain !== undefined)
        return row?.kind === 'widget' ? row.shapeChain?.closed : undefined
      }, id)).toBe(closed)
      await page.evaluate(() => {
        const state = window as typeof window & { holdChainScenes?: boolean; heldChainScenes?: number }
        state.holdChainScenes = true
        state.heldChainScenes = 0
      })
      await toggle(id)
      const key = id === 'ratio-open' ? 'wide' : 'left'
      const chain = { [key]: id === 'ratio-open' ? { ratio: [1024, 576] } : {} }
      await expect.poll(async () => (await node(id)).numberChains).toEqual(closed ? undefined : chain)
      await expect.poll(() => page.evaluate(() =>
        (window as typeof window & { heldChainScenes?: number }).heldChainScenes)).toBeGreaterThan(0)
      await toggle(id)
      await expect.poll(async () => (await node(id)).numberChains).toEqual(closed ? chain : undefined)
      await page.evaluate(() => {
        ;(window as typeof window & { releaseChainScenes?: () => void }).releaseChainScenes!()
      })
      await page.evaluate(() => {
        const store = window.__dinksterTest!.app.activeTab()!.store
        store.undo()
        store.undo()
      })
      if (closed) await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
    }
  }
  await toggle('ratio-closed')
  await expect.poll(async () => (await node('ratio-closed')).numberChains).toEqual({ wide: { ratio: [1024, 576] } })
  await edit('ratio-closed', 'wide', 1000)
  await expect.poll(async () => (await node('ratio-closed')).values).toEqual({ wide: 1000, tall: 563 })
  await edit('sides-closed', 'right', 57)
  await toggle('sides-closed')
  await expect.poll(async () => (await node('sides-closed')).values).toEqual({ left: 57, top: 57, right: 57, bottom: 57 })
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
  await expect.poll(async () => (await node('sides-closed')).values).toEqual({ left: 10, top: 20, right: 57, bottom: 40 })
  expect((await node('sides-closed')).numberChains).toBeUndefined()
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.redo())
  await expect.poll(async () => (await node('sides-closed')).numberChains).toEqual({ left: {} })
  await page.screenshot({ path: testInfo.outputPath('typed-chains-open-and-closed.png') })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const saved = JSON.parse(JSON.stringify(app.activeTab()!.store.doc))
    const diagnostics = await app.openDocument({ ...saved, lineage: 'reopened-typed-chains' }, 'Reopened typed chains')
    if (diagnostics.length) throw new Error(JSON.stringify(diagnostics))
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.lineage)).toBe('reopened-typed-chains')
  const reopenedChain = page.getByRole('button', { name: 'sides-open: Share one number', exact: true })
  await reopenedChain.focus()
  await reopenedChain.press('Space')
  await expect.poll(async () => (await node('sides-open')).values).toEqual({ left: 10, top: 10, right: 10, bottom: 10 })
  await edit('ratio-closed', 'wide', 1024)
  await expect.poll(async () => (await node('ratio-closed')).values).toEqual({ wide: 1024, tall: 576 })
  for (const [inputId, value] of [['left', 11], ['top', 22], ['right', 33], ['bottom', 44]] as const) {
    await edit('sides-closed', inputId, value)
    await expect.poll(async () => (await node('sides-closed')).values).toEqual({ left: value, top: value, right: value, bottom: value })
  }
  await toggle('ratio-closed')
  await edit('ratio-closed', 'wide', 0)
  await toggle('ratio-closed')
  await expect.poll(async () => (await node('ratio-closed')).numberChains).toEqual({ wide: {} })
  await edit('ratio-closed', 'tall', 200)
  expect((await node('ratio-closed')).values).toEqual({ wide: 0, tall: 200 })
  await edit('ratio-closed', 'wide', 300)
  expect((await node('ratio-closed')).numberChains).toEqual({ wide: { ratio: [300, 200] } })
  for (const [nodeId, port] of [['ratio-closed', 'tall'], ['sides-closed', 'top']] as const) {
    expect(await page.evaluate(async ({ nodeId, port }) => {
      const app = window.__dinksterTest!.app
      return (await app.dispatchEditInBackground(app.activeTab()!, { command: 'link.connect', params: {
        graphId: 'g0', from: { node: 'ratio-open', tap: 'wide' }, to: { node: nodeId, port },
      } })).ok
    }, { nodeId, port })).toBe(true)
    await expect(page.getByRole('button', { name: `${nodeId}: ${nodeId.startsWith('ratio') ? 'Keep ratio' : 'Share one number'}`, exact: true })).toHaveCount(0)
  }
  await edit('ratio-closed', 'wide', 600)
  expect((await node('ratio-closed')).values).toEqual({ wide: 600, tall: 200 })
  await edit('sides-closed', 'bottom', 99)
  expect((await node('sides-closed')).values).toEqual({ left: 44, top: 44, right: 44, bottom: 99 })
  await page.screenshot({ path: testInfo.outputPath('typed-chains-wired.png') })
})
