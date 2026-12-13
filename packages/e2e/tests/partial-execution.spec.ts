import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

test('lazy branches repaint on worker completion and ignore superseded results', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const queued: (() => void)[] = []
    const replayed = new WeakSet<MessageEvent>()
    const gate = { hold: false, pending: () => queued.length, release: () => queued.splice(0).forEach((deliver) => deliver()) }
    Object.assign(window, { closureGate: gate })
    const OriginalWorker = window.Worker
    window.Worker = class extends OriginalWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        if (!String(url).includes('scope-closure-worker-entry')) return
        this.addEventListener('message', (event: MessageEvent) => {
          if (!gate.hold || replayed.has(event) || event.data.reads !== undefined || event.data.ready) return
          event.stopImmediatePropagation()
          queued.push(() => {
            const replay = new MessageEvent('message', { data: event.data })
            replayed.add(replay)
            this.dispatchEvent(replay)
          })
        })
      }
    }
  })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'BranchSource', displayName: 'Branch source', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' } }],
    }, {
      type: 'LazySelector', displayName: 'Lazy selector', category: 'test', source: 'v3', isOutputNode: true,
      selector: { input: 'switch', group: 'branch' },
      body: [
        { kind: 'input', id: 'switch', type: { kind: 'union', names: ['INT', 'BOOLEAN'] }, optional: true },
        { kind: 'group', id: 'branch', keys: { kind: 'named', names: ['on_false', 'on_true'] }, grows: 'link', minMembers: 1,
          value: { kind: 'input', id: 'value', type: { kind: 'concrete', name: 'IMAGE' }, optional: true, lazy: true } },
      ],
    }])
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'lazy-browser', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Root', nodes: {
        left: { id: 'left', type: 'BranchSource', title: 'False branch', values: {} },
        right: { id: 'right', type: 'BranchSource', title: 'True branch', values: {} },
        choose: { id: 'choose', type: 'LazySelector', values: { switch: false }, dynamic: { branch: { members: ['on_false', 'on_true'] } } },
      }, links: {
        a: { id: 'a', from: { node: 'left', port: 'image' }, to: { node: 'choose', port: 'branch.on_false' } },
        b: { id: 'b', from: { node: 'right', port: 'image' }, to: { node: 'choose', port: 'branch.on_true' } },
      }, nets: {}, reroutes: {}, nextOrdinal: 3 } },
      view: { graphs: { g0: { nodes: {
        left: { position: { x: 80, y: 80 } }, right: { position: { x: 80, y: 300 } }, choose: { position: { x: 500, y: 160 } },
      } } } },
    }, 'Lazy branches')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  const inactive = () => page.evaluate(() => [...(window.__dinksterTest!.renderer!.getInactiveNodes() ?? [])].sort())
  const choose = (value: boolean) => page.evaluate(async (value) => {
    const app = window.__dinksterTest!.app
    const result = await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'choose', inputId: 'switch', value,
    } })
    if (!result.ok) throw new Error('Branch edit refused')
  }, value)
  const gate = (operation: 'hold' | 'release' | 'pending') => page.evaluate((operation) => {
    const control = (window as unknown as { closureGate: { hold: boolean; release: () => void; pending: () => number } }).closureGate
    if (operation === 'hold') control.hold = true
    if (operation === 'release') control.release()
    return control.pending()
  }, operation)

  await expect.poll(inactive).toEqual(['right'])
  await page.screenshot({ path: testInfo.outputPath('false-branch.png') })
  await choose(true)
  await expect.poll(inactive).toEqual(['left'])
  await page.screenshot({ path: testInfo.outputPath('true-branch.png') })

  await gate('hold')
  await choose(false)
  await expect.poll(() => gate('pending')).toBe(1)
  await expect.poll(inactive).toEqual([])
  await choose(true)
  await gate('release')
  await expect.poll(() => gate('pending')).toBe(1)
  await expect.poll(inactive).toEqual([])
  await gate('release')
  await expect.poll(inactive).toEqual(['left'])
})
