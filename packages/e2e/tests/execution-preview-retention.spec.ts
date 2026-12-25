import { mkdirSync, readFileSync } from 'node:fs'
import type { WorkflowDocument } from '@dinkster/core'
import { expect, openRailPanel, test, waitForWorkspaceReady, type Page, chooseRunScope } from './fixtures.js'

const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XxW8WQAAAABJRU5ErkJggg==', 'base64')
const proofDir = '/tmp/preview-retention-whole-run'

async function openDoc(page: Page): Promise<void> {
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const widget = (id: string, widgetType: string, defaultValue: unknown, options: Record<string, unknown> = {}) => ({
      kind: 'input', id, type: { kind: 'concrete', name: widgetType }, optional: false,
      widget: { widgetType, options, default: defaultValue },
    })
    window.__dinksterTest!.app.registerSchemas([{
      type: 'PreviewRetentionTest', displayName: 'Image Result', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        widget('count', 'INT', 5, { min: 0, max: 100, step: 1 }),
        { ...widget('file', 'ASSET', null, { accept: ['image/png'] }), optional: true },
        { kind: 'output', id: 'image', type: { kind: 'concrete', name: 'ASSET' },
          preview: true, represents: { input: 'file', rendition: 'decoded-image' } },
      ],
    }])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'preview-retention', root: 'g0',
      graphs: { g0: {
        id: 'g0', name: 'root',
        nodes: {
          widgets: { id: 'widgets', type: 'PreviewRetentionTest', values: {} },
          other: { id: 'other', type: 'PreviewRetentionTest', values: {} },
        },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 2,
      } },
      view: { graphs: { g0: { nodes: {
        widgets: { position: { x: 100, y: 80 }, size: { width: 460, height: 420 } },
        other: { position: { x: 700, y: 80 } },
      } } } },
    }, 'Preview Retention')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await page.waitForFunction(() => {
    const tab = window.__dinksterTest!.app.tabs.get().find((candidate) => candidate.id === 'preview-retention')
    return tab !== undefined && 'status' in tab.store
  })
}

/** Complete execution A: widgets done with a digest image output (and optionally a preview frame only). */
async function completeRunA(page: Page, withOutput: boolean): Promise<void> {
  await page.evaluate(async ({ withOutput }) => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const compiled = app.compileTab(tab)
    if (!compiled?.ok) throw new Error('compile A failed')
    const ref = { connection: compiled.artifact.connection, prompt: 'preview-retention-a' }
    const store = app.store as never as {
      register(ref: unknown, artifact: unknown, now: number): void
      apply(event: unknown): void
    }
    store.register(ref, compiled.artifact, Date.now())
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() })
    store.apply({
      kind: 'nodeStates', execution: ref, timestamp: Date.now(),
      nodes: { widgets: { state: 'running' } },
    })
    // A live preview frame for widgets, always present.
    const canvas = new OffscreenCanvas(240, 135)
    const context = canvas.getContext('2d')!
    context.fillStyle = '#0f766e'
    context.fillRect(0, 0, 240, 135)
    const payload = await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()
    store.apply({
      kind: 'preview', execution: ref, timestamp: Date.now(),
      runtimeNodeId: 'widgets', channel: 'image/png', payload,
    })
    store.apply({
      kind: 'nodeStates', execution: ref, timestamp: Date.now(),
      nodes: { widgets: { state: 'done' }, other: { state: 'done' } },
    })
    if (withOutput) {
      const digest = `blake3:${'a'.repeat(64)}`
      store.apply({
        kind: 'nodeOutput', execution: ref, runtimeNodeId: 'widgets', timestamp: Date.now(),
        output: { image: { typeId: 'ASSET', meta: { digest, mediaType: 'image/png', name: 'result.png' } } },
      })
    }
    store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
  }, { withOutput })
}

/** Register partial execution B targeting only `other`; optionally complete it. */
async function startPartialB(page: Page, complete: boolean): Promise<void> {
  await page.evaluate(({ complete }) => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const compiled = app.compileTab(tab)
    if (!compiled?.ok) throw new Error('compile B failed')
    const artifact = compiled.artifact as never as { connection: string; prompt: Record<string, unknown> }
    const ref = { connection: artifact.connection, prompt: 'preview-retention-b' }
    const partial = {
      ...compiled.artifact,
      scope: { kind: 'partial', targets: [{ instancePath: [], node: 'other' }] },
      prompt: { other: artifact.prompt.other },
      partialTargets: ['other'],
    }
    const store = app.store as never as {
      register(ref: unknown, artifact: unknown, now: number): void
      apply(event: unknown): void
    }
    store.register(ref, partial, Date.now() + 100)
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() + 101 })
    store.apply({
      kind: 'nodeStates', execution: ref, timestamp: Date.now() + 102,
      nodes: { other: { state: 'running' } },
    })
    if (complete) {
      store.apply({
        kind: 'nodeStates', execution: ref, timestamp: Date.now() + 103,
        nodes: { other: { state: 'done' } },
      })
      store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() + 104 })
    }
  }, { complete })
}

/** Register whole-run execution B (full scope, no node has reported yet). */
async function startWholeB(page: Page): Promise<void> {
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const compiled = app.compileTab(tab)
    if (!compiled?.ok) throw new Error('compile whole B failed')
    const ref = { connection: compiled.artifact.connection, prompt: 'preview-retention-whole-b' }
    const store = app.store as never as {
      register(ref: unknown, artifact: unknown, now: number): void
      apply(event: unknown): void
    }
    store.register(ref, compiled.artifact, Date.now() + 100)
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() + 101 })
  })
}

const widgetsPreview = (page: Page) =>
  page.evaluate(() => window.__dinksterTest!.renderer!.getNodePreviews()['widgets'] !== undefined)

test.beforeEach(async ({ page }) => {
  // Self-contained: every schema this spec uses comes from registerSchemas,
  // so the v1 catalog can be empty and no live backend is required.
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/object_info', (route) => route.fulfill({ json: {} }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'test', schemaWire: 2 }, packs: {}, nodes: {},
  } }))
  await page.route('**/api/assets/*', (route) => route.fulfill({ contentType: 'image/png', body: pixel }))
  await openDoc(page)
})

test('preview activation survives native Escape close retirement', async ({ page }) => {
  const image = readFileSync(new URL('../fixtures/media-overlay/with_metadata.png', import.meta.url))
  await page.route('**/api/assets/*', (route) => route.fulfill({ contentType: 'image/png', body: image }))
  await completeRunA(page, true)
  const open = page.locator('[data-testid="node-output-pager"] button[aria-haspopup="menu"]').first()
  const viewer = page.getByTestId('output-viewer')
  await page.getByTestId('graph-canvas').hover({ position: { x: 200, y: 200 } })
  await open.click()
  await page.getByRole('menuitem', { name: 'Open in viewer' }).click()
  await expect(viewer).toBeVisible()
  for (let cycle = 0; cycle < 5; cycle++) {
    for (const activation of ['click', 'Space', 'Enter']) {
      const closing = await viewer.elementHandle()
      expect(closing).not.toBeNull()
      // Hold the asynchronous close callback until after a real activation.
      // Escape still performs the browser's default close and restores focus.
      await closing!.evaluate((dialog) => {
        dialog.addEventListener('close', (event) => {
          event.stopImmediatePropagation()
          dialog.setAttribute('data-close-captured', '')
        }, { capture: true, once: true })
      })
      await page.keyboard.press('Escape')
      await expect.poll(() => closing!.evaluate((dialog) => dialog.hasAttribute('data-close-captured'))).toBe(true)
      await expect(open).toBeFocused()
      if (activation === 'click') await open.click()
      else await page.keyboard.press(activation)
      await page.getByRole('menuitem', { name: 'Open in viewer' }).click()
      await closing!.evaluate((dialog) => dialog.dispatchEvent(new Event('close')))
      await expect(viewer).toBeVisible()
      await expect(viewer).toHaveCount(1)
      await closing!.dispose()
    }
  }
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(open).toBeFocused()
})

test('hand panning starts over an image preview control without opening its viewer', async ({ page }, testInfo) => {
  const image = readFileSync(new URL('../fixtures/media-overlay/with_metadata.png', import.meta.url))
  await page.route('**/api/assets/*', (route) => route.fulfill({ contentType: 'image/png', body: image }))
  await completeRunA(page, true)
  const open = page.locator('[data-testid="node-output-pager"] button[aria-haspopup="menu"]').first()
  await expect(open).toBeAttached()
  await page.getByTestId('graph-canvas').hover({ position: { x: 200, y: 200 } })
  const viewport = () => page.evaluate(() => window.__dinksterTest!.renderer!.getViewport())
  for (const space of [false, true]) {
    await open.focus()
    await page.getByTestId('graph-canvas').focus()
    const box = await open.boundingBox()
    expect(box).not.toBeNull()
    const x = box!.x + box!.width / 2, y = box!.y + box!.height / 2
    await page.mouse.move(x, y)
    const before = await viewport()
    if (space) {
      await page.keyboard.down('Space')
      await expect(open).toHaveCSS('cursor', 'grab')
      await page.screenshot({ path: testInfo.outputPath('space-ready.png') })
    }
    await page.mouse.down({ button: space ? 'left' : 'middle' })
    await expect(open).toHaveCSS('cursor', 'grabbing')
    await page.mouse.move(x + 73, y + 41, { steps: 4 })
    await expect.poll(viewport).toEqual({ ...before, x: before.x + 73, y: before.y + 41 })
    await expect.poll(async () => {
      const moved = await open.boundingBox()
      return moved !== null && Math.abs(moved.x - box!.x - 73) < 0.1 && Math.abs(moved.y - box!.y - 41) < 0.1
    }).toBe(true)
    await expect(open).toHaveCSS('cursor', 'grabbing')
    await page.screenshot({ path: testInfo.outputPath(space ? 'space-pan.png' : 'middle-pan.png') })
    await page.mouse.up({ button: space ? 'left' : 'middle' })
    if (space) {
      await expect(open).toHaveCSS('cursor', 'grab')
      await page.keyboard.up('Space')
    }
    await expect(open).not.toHaveCSS('cursor', 'grabbing')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  // Keyboard activation must survive while pan-click suppression is armed.
  await open.press('Space')
  await page.getByRole('menuitem', { name: 'Open in viewer' }).press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('saving the first executed previews preserves positions inside offset and nested frames', async ({ page }, testInfo) => {
  const before = await page.evaluate(async () => {
    const graph = (id: string, nodes: Record<string, unknown>) => ({
      id, name: id, nodes, links: {}, nets: {}, reroutes: {}, boundary: { body: [] }, nextOrdinal: 10,
    })
    const result = (id: string) => ({ id, type: 'PreviewRetentionTest', values: {} })
    const app = window.__dinksterTest!.app
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'frame-preview-position', root: 'root',
      graphs: {
        root: graph('root', { outer: { id: 'outer', type: '#body', values: {} }, plain: result('plain') }),
        body: graph('body', { direct: result('direct'), chosen: result('chosen'),
          inner: { id: 'inner', type: '#leaf', values: {} } }),
        leaf: graph('leaf', { deep: result('deep'), untouched: result('untouched') }),
      },
      view: { graphs: {
        root: { nodes: {
          outer: { position: { x: 420.125, y: 150.375 }, frame: { open: true, origin: { x: 25.5, y: -75.25 } } },
          plain: { position: { x: -235.123456789, y: 80.987654321 } },
        } },
        body: { nodes: {
          direct: { position: { x: 40.123456789, y: 110.987654321 } },
          chosen: { position: { x: 310.345678901, y: 110.567890123 }, previewHeight: 137 },
          inner: { position: { x: 60.875, y: 520.625 }, frame: { open: true, origin: { x: -15.25, y: 32.125 } } },
        } },
        leaf: { nodes: {
          deep: { position: { x: 50.456789012, y: 90.678901234 } },
          untouched: { position: { x: 340.789012345, y: 90.234567891 } },
        } },
      } },
    }, 'Frame preview positions')
    return JSON.parse(JSON.stringify((app.exportDocument(app.activeTab()!.id) as WorkflowDocument).view.graphs)) as WorkflowDocument['view']['graphs']
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .some((node) => node.source?.graphId === 'leaf' && node.source.nodeId === 'deep'))).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.renderer!.fitToScene())
  await page.screenshot({ path: testInfo.outputPath('before-previews.png') })
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const compiled = app.compileTab(app.activeTab()!)
    if (!compiled?.ok) throw new Error(`frame preview compile failed: ${JSON.stringify(compiled)}`)
    const ref = { connection: compiled.artifact.connection, prompt: 'frame-preview-position-run' }
    const store = app.store as never as {
      register(ref: unknown, artifact: unknown, now: number): void
      apply(event: unknown): void
    }
    store.register(ref, compiled.artifact, Date.now())
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() })
    for (const runtimeNodeId of ['plain', 'outer.direct', 'outer.chosen', 'outer.inner.deep']) {
      store.apply({ kind: 'nodeOutput', execution: ref, runtimeNodeId, timestamp: Date.now(),
        output: { image: { typeId: 'ASSET', meta: { digest: `blake3:${'a'.repeat(64)}`,
          mediaType: 'image/png', name: 'result.png' } } } })
    }
    store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
  })
  await expect.poll(() => page.evaluate(() => {
    const graphs = (window.__dinksterTest!.app.activeTab()!.store.doc as WorkflowDocument).view.graphs
    return [graphs.root?.nodes.plain?.previewHeight, graphs.body?.nodes.direct?.previewHeight,
      graphs.leaf?.nodes.deep?.previewHeight].every((height) => height !== undefined)
  })).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.renderer!.fitToScene())
  await page.screenshot({ path: testInfo.outputPath('after-previews.png') })
  const saved = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    return JSON.parse(JSON.stringify((app.exportDocument(app.activeTab()!.id) as WorkflowDocument).view.graphs)) as WorkflowDocument['view']['graphs']
  })
  for (const [graphId, view] of Object.entries(before)) {
    for (const [nodeId, node] of Object.entries(view.nodes))
      expect(saved[graphId]!.nodes[nodeId]!.position, `${graphId}/${nodeId}`).toEqual(node.position)
  }
  expect(saved.body!.nodes.chosen!.previewHeight).toBe(137)
  expect(saved.leaf!.nodes.untouched).toEqual(before.leaf!.nodes.untouched)
})

test('canvas: executed image survives while a disjoint partial run is RUNNING', async ({ page }) => {
  await completeRunA(page, true)
  await expect.poll(() => widgetsPreview(page)).toBe(true)

  await startPartialB(page, false)
  // User symptom: while B runs, does the widgets preview from run A stay?
  await page.waitForTimeout(500)
  expect(await widgetsPreview(page), 'preview from run A should remain visible while partial B runs').toBe(true)
})

test('canvas: executed image returns after the disjoint partial run COMPLETES', async ({ page }) => {
  await completeRunA(page, true)
  await expect.poll(() => widgetsPreview(page)).toBe(true)

  await startPartialB(page, true)
  await expect.poll(() => widgetsPreview(page), { timeout: 5_000 }).toBe(true)
})

test('canvas: executed image survives an input change and the next run before its replacement arrives', async ({ page }, testInfo) => {
  await page.route(/\/api\/assets\/.*b{64}/, () => {})
  await completeRunA(page, false)
  await expect.poll(() => page.evaluate(() => {
    const preview = window.__dinksterTest!.renderer!.getNodePreviews()['widgets']
    return preview?.image !== undefined || preview?.src !== undefined
  })).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('completed-run.png') })

  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const result = await app.dispatchTo(app.activeTab()!, {
      command: 'node.setValue', params: {
        graphId: 'g0', nodeId: 'widgets', inputId: 'file',
        value: { digest: `blake3:${'b'.repeat(64)}`, name: 'replacement.png', size: 100, mediaType: 'image/png', virtualPath: 'inputs/replacement.png' },
      },
    })
    if (!result.ok) throw new Error('file selection failed')
  })
  await expect.poll(() => page.evaluate(() => {
    const preview = window.__dinksterTest!.renderer!.getNodePreviews()['widgets']
    return preview?.image === undefined && preview?.src === undefined
  })).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('after-input-edit.png') })

  await startWholeB(page)
  await expect.poll(() => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((node) => node.id === 'widgets')!
    const preview = node.layout.preview!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="graph-canvas"]')!
    const ratio = canvas.width / canvas.clientWidth
    return [...canvas.getContext('2d')!.getImageData(
      Math.round(((node.x + preview.x + preview.width / 2) * viewport.scale + viewport.x) * ratio),
      Math.round(((node.y + preview.y + preview.height / 2) * viewport.scale + viewport.y) * ratio), 1, 1,
    ).data]
  }), { message: 'the retained picture should paint at full brightness while its replacement is pending' }).toEqual([15, 118, 110, 255])
  await page.screenshot({ path: testInfo.outputPath('next-run-in-flight.png') })
})

test('history: entry admitted from mid-run chatter is labeled unconfirmed', async ({ page }) => {
  mkdirSync(proofDir, { recursive: true })
  // A preview frame for a run this client never submitted and never saw
  // start: the store admits it only as an unconfirmed entry.
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const compiled = app.compileTab(tab)
    if (!compiled?.ok) throw new Error('compile failed')
    const ref = { connection: compiled.artifact.connection, prompt: 'preview-retention-phantom' }
    const canvas = new OffscreenCanvas(240, 135)
    const context = canvas.getContext('2d')!
    context.fillStyle = '#7c2d12'
    context.fillRect(0, 0, 240, 135)
    const payload = await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()
    const store = app.store as never as { apply(event: unknown): void }
    store.apply({
      kind: 'preview', execution: ref, timestamp: Date.now(),
      runtimeNodeId: 'widgets', channel: 'image/png', payload,
    })
  })
  await openRailPanel(page, 'Runs')
  const runs = page.getByTestId('runs-panel')
  await chooseRunScope(page, 'all')
  const entry = runs.getByTestId('execution-row')
  await expect(entry).toHaveCount(1)
  await expect(entry.locator('.execution-status')).toHaveText('Unconfirmed')
  await expect(entry.locator('.execution-status')).not.toHaveText('Queued')
  await expect(entry.locator('.run-row-detail')).toHaveText('Unconfirmed')
  await expect(entry.locator('.run-row-detail')).toBeVisible()
  await page.screenshot({ path: `${proofDir}/3-history-unconfirmed-row.png` })
})

test('canvas: preview-frame-only node (no digest output) after partial completes', async ({ page }) => {
  await completeRunA(page, false)
  await expect.poll(() => widgetsPreview(page)).toBe(true)

  await startPartialB(page, true)
  await page.waitForTimeout(500)
  expect(await widgetsPreview(page), 'preview-frame-only source from run A after partial B completes').toBe(true)
})

test('canvas: a loading output shows the shared indicator until its picture arrives', async ({ page }, testInfo) => {
  let release!: () => void
  const ready = new Promise<void>((resolve) => { release = resolve })
  await page.route(/\/api\/assets\/.*a{64}/, async (route) => {
    await ready
    await route.fulfill({ contentType: 'image/png', body: pixel })
  })
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const compiled = app.compileTab(app.activeTab()!)
    if (!compiled?.ok) throw new Error('compile failed')
    const ref = { connection: compiled.artifact.connection, prompt: 'loading-output' }
    const store = app.store as never as { register(ref: unknown, artifact: unknown, now: number): void; apply(event: unknown): void }
    store.register(ref, compiled.artifact, Date.now())
    store.apply({ kind: 'started', execution: ref, timestamp: Date.now() })
    store.apply({ kind: 'nodeOutput', execution: ref, runtimeNodeId: 'widgets', timestamp: Date.now(),
      output: { image: { typeId: 'ASSET', meta: { digest: `blake3:${'a'.repeat(64)}`, mediaType: 'image/png', name: 'result.png' } } } })
    store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
  })
  const indicator = page.locator('.node-media-overlay[data-node-id="widgets"]').getByRole('status')
  try {
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getNodePreviews()['widgets']?.status)).toBe('loading')
    await page.screenshot({ path: testInfo.outputPath('loading.png') })
    await expect(indicator).toHaveText('Loading preview...')
    await expect(indicator.locator('.dinkster-spinner')).toBeVisible()
    release()
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getNodePreviews()['widgets']?.image !== undefined)).toBe(true)
    await expect(indicator).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('resolved.png') })
    expect(await page.evaluate(() => {
      const preview = window.__dinksterTest!.renderer!.getNodePreviews()['widgets']!
      const context = new OffscreenCanvas(1, 1).getContext('2d')!
      context.drawImage(preview.image!, 0, 0, 1, 1)
      return [...context.getImageData(0, 0, 1, 1).data]
    })).toEqual([0, 255, 0, 255])
  } finally { release() }
})
