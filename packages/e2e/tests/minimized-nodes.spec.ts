import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, nativeTest as test, waitForWorkspaceReady, type Page } from './fixtures.js'
import { evidencePath, evidenceGroupDir } from './evidence-output.js'

const activeDoc = (page: Page) => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
const xy = (point: { x: number; y: number }): [number, number] => [point.x, point.y]

async function nodePoint(page: Page, nodeId: string, part: 'header' | 'body' | 'input' | 'output') {
  return page.evaluate(({ nodeId, part }) => {
    const renderer = window.__dinksterTest!.renderer!
    const viewport = renderer.getViewport()
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === nodeId)
    if (!node) throw new Error(`No scene node '${nodeId}'`)
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    const worldX = part === 'input'
      ? node.x
      : part === 'output'
        ? node.x + node.layout.width
        : node.x + node.layout.width / 2
    const pin = part === 'input' || part === 'output'
      ? node.layout.pins.find((candidate) => candidate.direction === (part === 'input' ? 'in' : 'out'))
      : undefined
    const worldY = part === 'header'
      ? node.y + node.layout.headerHeight / 2
      : pin !== undefined
        ? node.y + pin.y
        : node.y + node.layout.headerHeight + (node.layout.height - node.layout.headerHeight) / 2
    return {
      x: canvas.left + worldX * viewport.scale + viewport.x,
      y: canvas.top + worldY * viewport.scale + viewport.y,
    }
  }, { nodeId, part })
}

async function toolboxPoint(page: Page, id: string) {
  return page.evaluate((buttonId) => {
    const renderer = window.__dinksterTest!.renderer!
    const button = renderer.getToolboxLayout()?.buttons.find((candidate) => candidate.button.id === buttonId)
    if (!button) throw new Error(`No toolbox button '${buttonId}'`)
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return {
      x: canvas.left + (button.x + button.size / 2) * viewport.scale + viewport.x,
      y: canvas.top + (button.y + button.size / 2) * viewport.scale + viewport.y,
    }
  }, id)
}

/** The middle of a node's title-bar minimize arrow: an 18 px target 5 px in from its left edge. */
async function minimizeArrowPoint(page: Page, nodeId: string) {
  return page.evaluate((nodeId) => {
    const renderer = window.__dinksterTest!.renderer!
    const viewport = renderer.getViewport()
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === nodeId)!
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return {
      x: canvas.left + (node.x + 5 + 9) * viewport.scale + viewport.x,
      y: canvas.top + (node.y + node.layout.headerHeight / 2) * viewport.scale + viewport.y,
    }
  }, nodeId)
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2)
  await page.mouse.move(to.x, to.y)
  await page.mouse.up()
}

async function capture(page: Page, name: string, projectName: string, outputPath: string, attach: (path: string) => Promise<void>) {
  const image = await page.screenshot({ animations: 'disabled' })
  writeFileSync(outputPath, image)
  await attach(outputPath)
  if (process.env['DINKSTER_CAPTURE_ISSUE_387'] === '1') {
    mkdirSync(evidenceGroupDir('issue-387'), { recursive: true })
    writeFileSync(evidencePath('issue-387', `${projectName}-${name}.png`), image)
  }
}

async function openProof(page: Page, withLine = false, withDefaults = false) {
  await page.evaluate(async ({ withLine, withDefaults }) => {
    const image = { kind: 'concrete', name: 'IMAGE' } as const
    window.__dinksterTest!.app.registerSchemas([
      {
        type: 'MinimizeSource', displayName: 'Image source', category: 'proof', source: 'v3', isOutputNode: false,
        body: [{ kind: 'output', id: 'image', type: image }],
      },
      {
        type: 'MinimizeTarget', displayName: 'Mix', category: 'proof', source: 'v3', isOutputNode: false,
        body: [
          { kind: 'input', id: 'image', displayName: 'Image', type: image, optional: false },
          { kind: 'input', id: 'strength', displayName: 'Strength', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
            widget: { widgetType: 'FLOAT', options: { min: 0, max: 1 }, default: 0.5 } },
          ...(withLine ? [{ kind: 'row', rows: ['first', 'last'].map((id, index) => ({
            kind: 'input', id, type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
            widget: { widgetType: 'FLOAT', options: {}, default: index === 0 ? 3 : 7 },
          })) }] : []),
          ...(withDefaults ? [
            { kind: 'section', id: 'advanced', displayName: 'Advanced', collapsedByDefault: true,
              rows: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
                widget: { widgetType: 'FLOAT', options: {}, default: 3 } }] },
            { kind: 'editor', id: 'picture', widget: { widgetType: 'SHAPE', options: { unfolded: true } } },
          ] : []),
          { kind: 'output', id: 'image', displayName: 'Image', type: image, preview: true },
        ],
      },
      {
        type: 'MinimizeSink', displayName: 'Image sink', category: 'proof', source: 'v3', isOutputNode: true,
        body: [{ kind: 'input', id: 'image', type: image, optional: false }],
      },
    ] as never)
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'minimized-nodes-proof', root: 'g0',
      graphs: { g0: {
        id: 'g0', name: 'root',
        nodes: {
          source: { id: 'source', type: 'MinimizeSource', values: {} },
          replacement: { id: 'replacement', type: 'MinimizeSource', values: {} },
          target: { id: 'target', type: 'MinimizeTarget', values: { strength: 0.5 } },
          sink: { id: 'sink', type: 'MinimizeSink', values: {} },
        },
        links: {
          incoming: { id: 'incoming', from: { node: 'source', port: 'image' }, to: { node: 'target', port: 'image' } },
          outgoing: { id: 'outgoing', from: { node: 'target', port: 'image' }, to: { node: 'sink', port: 'image' } },
        },
        nets: {}, reroutes: {}, nextOrdinal: 5,
      } },
      view: { graphs: { g0: { nodes: {
        source: { position: { x: 100, y: 180 } },
        replacement: { position: { x: 100, y: 500 } },
        target: { position: { x: 520, y: 220 }, size: { width: 360, height: 240 },
          ...(withDefaults ? { sections: { advanced: { collapsed: false } }, editors: { picture: { unfolded: false } } } : {}),
          ...(withLine ? { lines: { first: { folded: false } } } : {}) },
        sink: { position: withDefaults ? { x: 1050, y: 650 } : { x: 850, y: 520 } },
      } } } },
    }, 'Minimized nodes proof')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  }, { withLine, withDefaults })
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'target')?.layout.width,
  )).toBe(360)
}

test.beforeEach(async ({ context, page }, testInfo) => {
  if (testInfo.annotations.some((annotation) => annotation.type === 'hold-canvas-scenes')) {
    await page.addInitScript(() => {
      const state = { held: false, pending: [] as (() => void)[] }
      Object.assign(window, { canvasToggleScenes: state, releaseCanvasToggleScenes: () => {
        state.held = false
        state.pending.splice(0).forEach((deliver) => deliver())
      } })
      const Original = window.Worker
      window.Worker = class extends Original {
        private receiver: ((event: MessageEvent) => void) | null = null
        private scenes = false
        private readonly requests = new Set<number>()
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options)
          if (!String(url).includes('workflow-scenes-thread-worker-entry')) return
          this.scenes = true
          super.onmessage = (event) => {
            const deliver = () => this.receiver?.(event)
            if (state.held && this.requests.has(event.data.id) && event.data.result !== undefined) state.pending.push(deliver)
            else deliver()
          }
        }
        override postMessage(message: { id?: number; kind?: string; lineage?: string }, options?: Transferable[] | StructuredSerializeOptions) {
          if (this.scenes && message.kind === 'scenes' && message.id !== undefined && message.lineage === 'minimized-nodes-proof') this.requests.add(message.id)
          if (Array.isArray(options)) super.postMessage(message, options)
          else super.postMessage(message, options)
        }
        override set onmessage(receiver: ((event: MessageEvent) => void) | null) {
          this.receiver = receiver
          if (!this.scenes) super.onmessage = receiver
        }
        override get onmessage() { return this.receiver }
      }
    })
  }
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.route('/api/**', (route) => route.fulfill({ status: 503, body: 'Frontend contract fixture' }))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 503 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'minimized-import-contract', schemaWire: 2 },
    nodes: { CLIPTextEncode: { displayName: 'CLIP Text Encode', body: [
      { kind: 'input', id: 'text', type: { kind: 'concrete', types: ['STRING'] } },
      { kind: 'input', id: 'clip', type: { kind: 'concrete', types: ['CLIP'] } },
      { kind: 'output', id: 'CONDITIONING', type: { kind: 'concrete', types: ['CONDITIONING'] } },
    ] } },
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await waitForWorkspaceReady(page, 1)
  if (await page.getByTestId('dock-zone-right').isVisible()) {
    await page.getByRole('button', { name: /^Toggle right rail/ }).click()
  }
})

for (const gesture of ['arrow', 'title', 'shortcut', 'preview', 'line'] as const) {
  test(`${gesture} reverses its accepted toggle before the real scene reply arrives`, {
    annotation: { type: 'hold-canvas-scenes' },
  }, async ({ page }, testInfo) => {
    await openProof(page, gesture === 'line')
    if (gesture === 'preview') {
      await page.evaluate(async () => {
        const app = window.__dinksterTest!.app
        const tab = app.activeTab()!
        const compiled = app.compileTab(tab)
        if (!compiled?.ok) throw new Error('Preview toggle fixture did not compile')
        const ref = { connection: compiled.artifact.connection, prompt: 'canvas-toggle-preview' }
        app.registerRun(tab, ref, compiled.artifact)
        const picture = new OffscreenCanvas(240, 135)
        const context = picture.getContext('2d')!
        context.fillStyle = '#0f766e'
        context.fillRect(0, 0, 240, 135)
        const payload = await (await picture.convertToBlob({ type: 'image/png' })).arrayBuffer()
        app.store.apply({ kind: 'preview', execution: ref, timestamp: Date.now(),
          runtimeNodeId: 'target', channel: 'image/png', payload })
      })
      await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getNodePreviews()['target']?.width)).toBe(240)
      await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
        .find((node) => node.id === 'target')?.layout.preview?.compact === true)).toBe(false)
    }
    await page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      await app.settleWorkflow(app.activeTab()!)
    })
    const point = gesture === 'preview' || gesture === 'line' ? await page.evaluate((gesture) => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((node) => node.id === 'target')!
      const viewport = renderer.getViewport()
      const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
      if (gesture === 'line') {
        const line = node.layout.lines!.find((line) => line.key === 'first')!
        const row = node.layout.rows[line.first]!
        return { x: canvas.left + (node.x + line.railInset! + 6) * viewport.scale + viewport.x,
          y: canvas.top + (node.y + row.y + 1) * viewport.scale + viewport.y }
      }
      return { x: canvas.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
        y: canvas.top + (node.y + node.layout.preview!.y + 11) * viewport.scale + viewport.y }
    }, gesture) : gesture === 'arrow' ? await minimizeArrowPoint(page, 'target') : await nodePoint(page, 'target', 'header')
    if (gesture === 'shortcut') await page.mouse.click(...xy(point))
    await page.screenshot({ path: testInfo.outputPath('before.png'), animations: 'disabled' })
    await page.evaluate(() => { (window as any).canvasToggleScenes.held = true })
    try {
      for (const collapsed of [true, false]) {
        if (gesture === 'shortcut') await page.keyboard.press('Alt+c')
        else if (gesture === 'title') await page.mouse.dblclick(...xy(point))
        else await page.mouse.click(...xy(point))
        await expect.poll(async () => {
          const view = (await activeDoc(page)).view.graphs.g0!.nodes.target!
          return (gesture === 'line' ? view.lines?.first?.folded : gesture === 'preview' ? view.previewFolded : view.collapsed) === true
        }).toBe(collapsed)
        await expect.poll(() => page.evaluate(() => (window as any).canvasToggleScenes.pending.length)).toBeGreaterThan(0)
        expect(await page.evaluate((gesture) => {
          const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'target')!
          return (gesture === 'line' ? node.layout.lines?.find((line) => line.key === 'first')?.folded
            : gesture === 'preview' ? node.previewFolded : node.layout.minimized) === true
        }, gesture)).toBe(false)
      }
    } finally {
      await page.evaluate(() => (window as any).releaseCanvasToggleScenes())
    }
    await page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      await app.settleWorkflow(app.activeTab()!)
    })
    await page.screenshot({ path: testInfo.outputPath('after.png'), animations: 'disabled' })
  })
}

for (const control of ['section', 'editor'] as const) {
  test(`${control} uses its declaration default after reset before redraw`, {
    annotation: { type: 'hold-canvas-scenes' },
  }, async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openProof(page, false, true)
    await page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      await app.settleWorkflow(app.activeTab()!)
    })
    const point = await page.evaluate((control) => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find(node => node.id === 'target')!
      const row = node.layout.rows.find(row => control === 'section' ? row.sectionId === 'advanced' : row.viewId === 'core.shape')!
      const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
      const viewport = renderer.getViewport()
      return { x: canvas.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
        y: canvas.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y }
    }, control)
    await page.screenshot({ path: testInfo.outputPath('before.png'), animations: 'disabled' })
    await page.evaluate(() => { (window as any).canvasToggleScenes.held = true })
    try {
      const result = await page.evaluate(async (control) => {
        const app = window.__dinksterTest!.app
        return app.dispatchTo(app.activeTab()!, control === 'section'
          ? { command: 'view.setSectionCollapsed', params: { graphId: 'g0', nodeId: 'target', sectionId: 'advanced', collapsed: null } }
          : { command: 'view.setEditorUnfolded', params: { graphId: 'g0', nodeId: 'target', valueKey: 'picture', unfolded: null } })
      }, control)
      expect(result.ok).toBe(true)
      await expect.poll(() => page.evaluate(() => (window as any).canvasToggleScenes.pending.length)).toBeGreaterThan(0)
      for (const state of [false, true]) {
        await page.mouse.click(...xy(point))
        await expect.poll(() => page.evaluate((control) => {
          const view = window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs.g0!.nodes.target!
          return control === 'section' ? view.sections?.advanced?.collapsed : view.editors?.picture?.unfolded
        }, control)).toBe(state)
      }
    } finally {
      await page.evaluate(() => (window as any).releaseCanvasToggleScenes())
    }
    await page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      await app.settleWorkflow(app.activeTab()!)
    })
    await page.screenshot({ path: testInfo.outputPath('after.png'), animations: 'disabled' })
  })
}

test('minimize shortcuts inside shared frames use the selected definitions and undo together', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openProof(page)
  expect(await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const doc = app.activeTab()!.store.doc
    return app.openDocument({ ...doc, lineage: 'frame-minimize', root: 'root', graphs: {
      ...doc.graphs,
      g0: { ...doc.graphs.g0!, name: 'Body', boundary: { body: [] } },
      root: { id: 'root', name: 'Root', nodes: {
        first: { id: 'first', type: '#g0', values: {} },
        second: { id: 'second', type: '#holder', values: {} },
        target: { id: 'target', type: 'MinimizeTarget', values: { strength: 0.8 } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 },
      holder: { id: 'holder', name: 'Nested body', nodes: { nested: { id: 'nested', type: '#g0', values: {} } },
        links: {}, nets: {}, reroutes: {}, boundary: { body: [] }, nextOrdinal: 1 },
    }, view: { graphs: {
      g0: { nodes: { source: { position: { x: 0, y: 80 } }, replacement: { position: { x: 0, y: 300 } },
        target: { position: { x: 220, y: 120 } }, sink: { position: { x: 600, y: 300 } } } },
      root: { nodes: { first: { position: { x: 60, y: 100 }, frame: { open: true } },
        second: { position: { x: 1000, y: 100 }, frame: { open: true } }, target: { position: { x: 800, y: 750 } } } },
      holder: { nodes: { nested: { position: { x: 30, y: 60 }, frame: { open: true } } } },
    } } }, 'Frame minimize')
  })).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .filter((node) => node.source?.nodeId === 'target').length)).toBe(2)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.7 }))
  const before = await activeDoc(page)
  const ids = await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .filter((node) => node.source?.nodeId === 'target').map((node) => node.id))
  await page.mouse.click(...xy(await nodePoint(page, ids[0]!, 'header')))
  await page.keyboard.press('Alt+c')
  await expect.poll(async () => (await activeDoc(page)).view.graphs.g0!.nodes.target!.collapsed).toBe(true)
  expect((await activeDoc(page)).view.graphs.root).toEqual(before.view.graphs.root)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .filter((node) => node.source?.nodeId === 'target').map((node) => node.layout.minimized))).toEqual([true, true])
  await page.mouse.move(1900, 30)
  await page.screenshot({ path: testInfo.outputPath('inner-frame-minimized.png'), animations: 'disabled' })
  await page.keyboard.press('Control+z')
  expect((await activeDoc(page)).view.graphs).toEqual(before.view.graphs)
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({
    command: 'view.setNodeCollapsed', params: { graphId: 'root', nodeIds: ['target'], collapsed: true },
  }))
  await expect.poll(async () => (await activeDoc(page)).view.graphs.root!.nodes.target!.collapsed).toBe(true)
  const beforeMixed = await activeDoc(page)
  await page.evaluate((ids) => window.__dinksterTest!.controller!.setSelection(['target', ...ids]), ids)
  await page.keyboard.press('Alt+c')
  await expect.poll(async () => {
    const views = (await activeDoc(page)).view.graphs
    return [views.root!.nodes.target!.collapsed, views.g0!.nodes.target!.collapsed]
  }).toEqual([true, true])
  await page.mouse.move(1900, 30)
  await page.screenshot({ path: testInfo.outputPath('mixed-frame-minimized.png'), animations: 'disabled' })
  await page.keyboard.press('Alt+c')
  await expect.poll(async () => {
    const views = (await activeDoc(page)).view.graphs
    return [views.root!.nodes.target!.collapsed === true, views.g0!.nodes.target!.collapsed === true]
  }).toEqual([false, false])
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  expect((await activeDoc(page)).view.graphs).toEqual(beforeMixed.view.graphs)
  await page.keyboard.press('Control+z')
  expect((await activeDoc(page)).view.graphs).toEqual(before.view.graphs)
})

test('title-bar arrow, title, shortcut, context menu, save, and clipboard preserve minimized state', async ({ page }, testInfo) => {
  await openProof(page)
  await capture(page, 'expanded', testInfo.project.name, testInfo.outputPath('expanded.png'), async (path) => {
    await testInfo.attach('expanded nodes', { path, contentType: 'image/png' })
  })

  const header = await nodePoint(page, 'target', 'header')
  await page.mouse.click(header.x, header.y)
  await page.mouse.click(...xy(await toolboxPoint(page, 'core.mode')))
  await expect(page.getByTestId('context-menu')).toBeVisible()
  await expect(page.locator('[data-item-id="core.node.mode.active"]')).toBeVisible()
  await capture(page, 'mode-selector', testInfo.project.name, testInfo.outputPath('mode-selector.png'), async (path) => {
    await testInfo.attach('toolbar mode selector', { path, contentType: 'image/png' })
  })
  await page.locator('[data-item-id="core.node.mode.muted"]').click()
  // The selection toolbar no longer offers minimize; the title bar's arrow does.
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getToolboxLayout()!.buttons.map((entry) => entry.button.id)))
    .not.toContain('core.minimize')
  await page.mouse.click(...xy(await minimizeArrowPoint(page, 'target')))
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  expect((await activeDoc(page)).view.graphs.g0!.nodes.target!.collapsed).toBe(true)
  await page.mouse.click(...xy(await minimizeArrowPoint(page, 'target')))
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  expect((await activeDoc(page)).view.graphs.g0!.nodes.target!.collapsed).not.toBe(true)
  await page.mouse.click(...xy(await minimizeArrowPoint(page, 'target')))
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })

  const minimized = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const scene = renderer.getScene()
    const node = scene.nodes.find((candidate) => candidate.id === 'target')!
    const incoming = scene.links.find((link) => link.id === 'incoming')!
    const outgoing = scene.links.find((link) => link.id === 'outgoing')!
    const image = document.createElement('canvas')
    image.width = 120
    image.height = 60
    const context = image.getContext('2d')!
    const gradient = context.createLinearGradient(0, 0, 120, 60)
    gradient.addColorStop(0, '#38bdf8')
    gradient.addColorStop(1, '#a855f7')
    context.fillStyle = gradient
    context.fillRect(0, 0, 120, 60)
    renderer.setNodePreviews({ target: { image, width: 120, height: 60, state: 'cached' } })
    return {
      bare: node.layout,
      layout: renderer.getScene().nodes.find((candidate) => candidate.id === 'target')!.layout,
      incoming: { x: incoming.x2, y: incoming.y2 },
      outgoing: { x: outgoing.x1, y: outgoing.y1 },
      expectedInput: { x: node.x, y: node.y + node.layout.headerHeight / 2 },
      expectedOutput: { x: node.x + node.layout.width, y: node.y + node.layout.headerHeight / 2 },
    }
  })
  // The node keeps its open width and has no strip until a picture arrives.
  expect(minimized.bare).toMatchObject({ minimized: true, rows: [], width: 360 })
  expect(minimized.bare.preview).toBeUndefined()
  expect(minimized.layout).toMatchObject({ minimized: true, rows: [], width: 360, preview: { compact: true } })
  expect(minimized.incoming).toEqual(minimized.expectedInput)
  expect(minimized.outgoing).toEqual(minimized.expectedOutput)
  expect((await activeDoc(page)).view.graphs.g0!.nodes.target).toMatchObject({
    collapsed: true,
    size: { width: 360, height: 240 },
  })
  await capture(page, 'minimized-preview', testInfo.project.name, testInfo.outputPath('minimized-preview.png'), async (path) => {
    await testInfo.attach('minimized compact preview', { path, contentType: 'image/png' })
  })

  const minimizedHeader = await nodePoint(page, 'target', 'header')
  await page.mouse.click(minimizedHeader.x, minimizedHeader.y, { button: 'right' })
  await expect(page.locator('[data-item-id="core.node.minimize"]')).toContainText('Restore')
  await expect(page.locator('[data-item-id="core.node.minimize"]')).toContainText(/alt\+c/i)
  await page.locator('[data-item-id="core.node.minimize"]').click()
  expect((await activeDoc(page)).view.graphs.g0!.nodes.target!.collapsed).not.toBe(true)

  await page.mouse.dblclick(...xy(await nodePoint(page, 'target', 'body')))
  expect((await activeDoc(page)).view.graphs.g0!.nodes.target!.collapsed).not.toBe(true)
  await page.mouse.dblclick(...xy(await nodePoint(page, 'target', 'header')))
  expect((await activeDoc(page)).view.graphs.g0!.nodes.target!.collapsed).toBe(true)
  await page.keyboard.press('Control+z')
  expect((await activeDoc(page)).view.graphs.g0!.nodes.target!.collapsed).not.toBe(true)
  await page.keyboard.press('Control+Shift+z')
  expect((await activeDoc(page)).view.graphs.g0!.nodes.target!.collapsed).toBe(true)
  await page.keyboard.press('Control+z')
  expect((await activeDoc(page)).view.graphs.g0!.nodes.target!.collapsed).not.toBe(true)

  const batchRevision = await page.evaluate(() => {
    const controller = window.__dinksterTest!.controller!
    controller.setSelection(['source', 'target'])
    return window.__dinksterTest!.app.activeTab()!.store.revision
  })
  await page.keyboard.press('Alt+c')
  let doc = await activeDoc(page)
  expect(doc.view.graphs.g0!.nodes.source!.collapsed).toBe(true)
  expect(doc.view.graphs.g0!.nodes.target!.collapsed).toBe(true)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)).toBe(batchRevision + 1)
  await page.keyboard.press('Alt+c')
  doc = await activeDoc(page)
  expect(doc.view.graphs.g0!.nodes.source!.collapsed).not.toBe(true)
  expect(doc.view.graphs.g0!.nodes.target!.collapsed).not.toBe(true)

  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection(['target']))
  await page.keyboard.press('Alt+c')
  const reopened = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const exported = app.exportDocument(app.activeTab()!.id)!
    const failures = (await app.openDocument(JSON.parse(JSON.stringify(exported)), 'Minimized nodes reopened'))
    return { failures, view: app.activeTab()!.store.doc.view.graphs.g0!.nodes.target }
  })
  expect(reopened.failures).toEqual([])
  expect(reopened.view).toMatchObject({ collapsed: true, size: { width: 360, height: 240 } })
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'target')?.layout.minimized,
  )).toBe(true)

  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection(['target']))
  await page.keyboard.press('Control+c')
  await page.mouse.move(1120, 380)
  await page.keyboard.press('Control+v')
  await expect.poll(() => page.evaluate(() =>
    Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes).length,
  )).toBe(5)
  const pasted = await page.evaluate(() => {
    const id = [...window.__dinksterTest!.controller!.getSelection()][0]!
    const tab = window.__dinksterTest!.app.activeTab()!
    return { id, view: tab.store.doc.view.graphs.g0!.nodes[id] }
  })
  expect(pasted.id).not.toBe('target')
  expect(pasted.view).toMatchObject({ collapsed: true, size: { width: 360, height: 240 } })
  await capture(page, 'persisted-copy', testInfo.project.name, testInfo.outputPath('persisted-copy.png'), async (path) => {
    await testInfo.attach('reopened and pasted minimized nodes', { path, contentType: 'image/png' })
  })
})

test('minimized aggregate proxies are not link sources and compact body drops still connect', async ({ page }) => {
  await openProof(page)
  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection(['target']))
  await page.keyboard.press('Alt+c')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .find(node => node.id === 'target')?.layout.minimized)).toBe(true)

  await drag(page, await nodePoint(page, 'replacement', 'output'), await nodePoint(page, 'target', 'body'))
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  let links = Object.values((await activeDoc(page)).graphs.g0!.links)
  expect(links).toHaveLength(2)
  expect(links.some((link) => 'node' in link.from && link.from.node === 'replacement' &&
    'node' in link.to && link.to.node === 'target' && link.to.port === 'image')).toBe(true)

  const proxy = await nodePoint(page, 'target', 'output')
  await page.mouse.move(proxy.x, proxy.y)
  await page.mouse.down()
  await page.mouse.move(proxy.x + 100, proxy.y - 70)
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay().ghostLink)).toBeUndefined()
  await page.mouse.up()
  links = Object.values((await activeDoc(page)).graphs.g0!.links)
  expect(links).toHaveLength(2)
  await expect(page.getByTestId('node-palette')).not.toBeVisible()
})

test('ComfyUI flags.collapsed imports as minimized state and survives export and reopen', async ({ page }, testInfo) => {
  const result = await page.evaluate(async (json) => {
    const app = window.__dinksterTest!.app
    const failures = (await app.openDocument(json, 'Collapsed ComfyUI import'))
    const tab = app.activeTab()!
    const exported = app.exportDocument(tab.id)!
    const reopenFailures = (await app.openDocument(JSON.parse(JSON.stringify(exported)), 'Collapsed import reopened'))
    return { failures, reopenFailures, view: app.activeTab()!.store.doc.view.graphs.g0!.nodes,
      nodes: app.activeTab()!.store.doc.graphs.g0!.nodes }
  }, {
    nodes: [
      { id: 1, type: 'CLIPTextEncode', pos: [180, 160], flags: { collapsed: true }, widgets_values: ['minimized'] },
      { id: 2, type: 'CLIPTextEncode', pos: [540, 160], flags: { collapsed: false }, widgets_values: ['expanded'] },
      { id: 3, type: 'CLIPTextEncode', pos: [900, 160], flags: { collapsed: 'true' }, widgets_values: ['not exact'] },
    ],
    links: [], groups: [], version: 0.4,
  })
  expect(result.failures).toEqual([])
  expect(result.reopenFailures).toEqual([])
  expect(result.view.n1!.collapsed).toBe(true)
  expect(result.view.n2!.collapsed).toBeUndefined()
  expect(result.view.n3!.collapsed).toBeUndefined()
  expect(Object.values(result.nodes).map((node) => [node.type, node.values.text])).toEqual([
    ['CLIPTextEncode', 'minimized'], ['CLIPTextEncode', 'expanded'], ['CLIPTextEncode', 'not exact'],
  ])
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.map((node) => node.layout.minimized === true),
  )).toEqual([true, false, false])
  await capture(page, 'comfyui-import', testInfo.project.name, testInfo.outputPath('comfyui-import.png'), async (path) => {
    await testInfo.attach('ComfyUI collapsed import', { path, contentType: 'image/png' })
  })
})
