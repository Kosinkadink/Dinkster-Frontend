import { expect, nativeTest as test, settleWorkflow, unfoldNodeEditor, waitForWorkspaceReady, type Page, type Route } from './fixtures.js'

const READY = {
  mountChangesAllowed: false,
  outputMount: 'exports',
  activeOutputMount: 'exports',
  mounts: [
    { id: 'exports', mode: 'readwrite', state: 'ready' },
    { id: 'archive', mode: 'readwrite', state: 'ready' },
    { id: 'reference', mode: 'read', state: 'ready' },
    { id: 'offline', mode: 'readwrite', state: 'missing' },
  ],
}

type Mounts = (route: Route) => Promise<void> | void

/**
 * A Save image node with a required target and a Gallery node whose target
 * may be empty, both edited in their rows and both declaring Project default
 * with the name ComfyUI as their default. A Source node can wire a target
 * into the Save image node.
 */
async function openTargets(page: Page, mounts: Mounts = (route) => route.fulfill({ json: READY }), options: { wired?: boolean; suffix?: string | null; modelLocations?: readonly { id: string; path: string; mounts: readonly string[] }[] } = {}): Promise<void> {
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 2, epoch: 1, dinkster: { version: 'save-target-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.route('/api/mounts*', mounts)
  await page.route('/api/models/settings*', (route) => route.fulfill({ json: {
    settings: { version: 1, locations: (options.modelLocations ?? []).map((location) => ({ ...location, mode: 'readwrite', visibility: 'default-on' })), downloadLocation: null },
    locations: (options.modelLocations ?? []).map((location) => ({ ...location, mode: 'readwrite', visibility: 'default-on', enabled: true, active: true })), revision: 'save-target-fixture',
    project: 'default', changesAllowed: false, restartRequired: false, pendingRemovals: [],
  } }))
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async ({ wired, suffix }) => {
    const target = (optional: boolean) => ({
      kind: 'input', id: 'target', type: { kind: 'concrete', name: 'dinkster.save_target' }, optional,
      ...(optional ? {} : { tooltip: 'Where the saved images are written.' }),
      widget: { widgetType: 'SAVE_TARGET', options: suffix === null ? {} : { suffix }, default: { prefix: 'ComfyUI' } },
    })
    const image = { kind: 'input', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: false }
    window.__dinksterTest!.app.registerSchemas([
      { type: 'SaveImage', displayName: 'Save image', category: 'test', source: 'v3', isOutputNode: true, body: [image, target(false), { kind: 'input', id: 'quality', type: { kind: 'concrete', name: 'INT' }, optional: false, widget: { widgetType: 'INT', options: { min: 1, max: 100 }, default: 90 } }] },
      { type: 'Gallery', displayName: 'Gallery', category: 'test', source: 'v3', isOutputNode: true, body: [image, target(true)] },
      { type: 'TargetSource', displayName: 'Target source', category: 'test', source: 'v3', isOutputNode: false, body: [{ kind: 'output', id: 'target', type: { kind: 'concrete', name: 'dinkster.save_target' } }] },
    ] as never)
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'save-target-box', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        save: { id: 'save', type: 'SaveImage', values: { target: { mount: 'exports', prefix: 'renders/portrait' }, quality: 90 } },
        gallery: { id: 'gallery', type: 'Gallery', values: { target: { mount: 'exports', prefix: 'gallery/shots' } } },
        ...(wired ? { source: { id: 'source', type: 'TargetSource', values: {} } } : {}),
      }, links: wired ? { l1: { id: 'l1', from: { node: 'source', port: 'target' }, to: { node: 'save', port: 'target' } } } : {}, nets: {}, reroutes: {}, nextOrdinal: 4 } },
      view: { graphs: { g0: { nodes: {
        save: { position: { x: 80, y: 80 } },
        gallery: { position: { x: 80, y: 360 } },
        ...(wired ? { source: { position: { x: -300, y: 80 } } } : {}),
      } } } },
    } as never, 'Save targets')
    window.__dinksterTest!.renderer!.setViewport({ x: 100, y: 0, scale: 1 })
  }, { wired: options.wired === true, suffix: options.suffix === undefined ? '.png' : options.suffix })
}

async function rowPoint(page: Page, nodeId: string, inputId: string): Promise<{ x: number; y: number }> {
  const point = await page.waitForFunction(({ nodeId, inputId }) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === nodeId)
    const row = node?.layout.rows.find((item) => item.kind === 'widget' && item.inputId === inputId)
    if (node === undefined || row === undefined) return undefined
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = window.__dinksterTest!.renderer!.getViewport()
    return {
      x: rect.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: rect.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y,
    }
  }, { nodeId, inputId }, { timeout: 5000 })
  return (await point.jsonValue())!
}

const target = (page: Page, nodeId = 'save') => page.evaluate((nodeId) => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes[nodeId]!.values['target'], nodeId)
const undo = (page: Page) => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
const box = (page: Page) => page.locator('.node-editor-space-overlay .dinkster-canvas-target-box')
const mount = (page: Page) => box(page).getByRole('button', { name: /^place/ })
const prefix = (page: Page) => box(page).getByRole('textbox', { name: 'name', exact: true })

async function openRow(page: Page, nodeId = 'save'): Promise<void> {
  const open = page.locator('.node-editor-space-overlay')
  if (await open.count()) {
    const current = await open.getAttribute('data-node-id')
    if (current === nodeId) { await prefix(page).focus(); return }
    const point = await rowPoint(page, current!, 'target')
    await page.mouse.click(point.x, point.y)
    await expect(box(page)).toHaveCount(0)
  }
  const point = await rowPoint(page, nodeId, 'target')
  await page.mouse.click(point.x, point.y)
  await expect(box(page)).toBeVisible()
}

async function pickMount(page: Page, id: string): Promise<void> {
  await mount(page).click()
  await page.getByRole('option', { name: id, exact: true }).click()
  await expect(page.getByRole('listbox', { name: 'place options', exact: true })).toHaveCount(0)
}

test('restored and remounted Save targets do not activate Name or steal focus', async ({ page }, testInfo) => {
  await openTargets(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'SaveVideo', displayName: 'Save Video', category: 'test', source: 'v3', isOutputNode: true,
      body: [
        { kind: 'input', id: 'mount', optional: true, type: { kind: 'concrete', name: 'MOUNT' }, widget: { widgetType: 'MOUNT', options: {}, default: null } },
        { kind: 'input', id: 'filename_prefix', optional: false, type: { kind: 'concrete', name: 'STRING' }, widget: { widgetType: 'STRING', options: {}, default: 'video/Dinkster' } },
        { kind: 'editor', id: 'target', widget: { widgetType: 'SAVE_TARGET', options: {}, writes: { mount: 'mount', name: 'filename_prefix' } } },
      ],
    }] as never)
    const doc = structuredClone(app.activeTab()!.store.doc)
    doc.graphs.g0!.nodes.gallery = { id: 'gallery', type: 'SaveVideo', values: { mount: 'exports', filename_prefix: 'video/shots' } } as never
    doc.graphs.g0!.nodes.closed = { id: 'closed', type: 'SaveImage', values: { target: { prefix: 'closed/control' } } } as never
    doc.view!.graphs!.g0!.nodes!.closed = { position: { x: 520, y: 80 } }
    await app.openDocument(doc, 'Save targets')
  })
  await unfoldNodeEditor(page, 'save', 'target')
  await unfoldNodeEditor(page, 'gallery', 'target')
  await page.getByTestId('graph-canvas').focus()
  const values = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes)
  const schemas = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const registry = app.backendForTab(app.activeTab()!).registry.get()!
    return ['SaveImage', 'SaveVideo'].map((type) => registry.schemas.get(type)!)
  })
  await page.reload()
  await waitForWorkspaceReady(page)
  await page.evaluate((schemas) => window.__dinksterTest!.app.registerSchemas(schemas), schemas)
  await settleWorkflow(page)
  await expect(box(page)).toHaveCount(2)
  await page.screenshot({ path: testInfo.outputPath('restored-targets.png') })
  await expect(prefix(page).nth(0)).not.toBeFocused()
  await expect(prefix(page).nth(1)).not.toBeFocused()
  await expect(page.locator('.dinkster-canvas-field-side')).toHaveCount(0)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes)).toEqual(values)

  // Keep focus outside a Save editor while its controls leave and reenter the viewport.
  const canvas = page.getByTestId('graph-canvas')
  await canvas.focus()
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: -10000, y: 0, scale: 1 }))
  await expect(box(page)).toHaveCount(0)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 100, y: 0, scale: 1 }))
  await expect(box(page)).toHaveCount(2)
  await expect(canvas).toBeFocused()
  await expect(page.locator('.node-editor-space-overlay[data-node-id="closed"]')).toHaveCount(0)
  await prefix(page).nth(0).click()
  await expect(prefix(page).nth(0)).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('intentional-name-edit.png') })
  await mount(page).nth(0).click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Tab')
  await expect(prefix(page).nth(0)).toBeFocused()
  await prefix(page).nth(0).fill('keyboard/changed')
  await page.keyboard.press('Escape')
  await expect(prefix(page).nth(0)).toHaveValue('renders/portrait')
  expect(await target(page)).toEqual({ mount: 'exports', prefix: 'renders/portrait' })
  await prefix(page).nth(0).fill('keyboard/committed')
  await page.keyboard.press('Enter')
  await expect.poll(() => target(page)).toEqual({ mount: 'exports', prefix: 'keyboard/committed' })
  await undo(page)
  await expect.poll(() => target(page)).toEqual({ mount: 'exports', prefix: 'renders/portrait' })
})

test('offers model folders without per-kind noise and preserves stored save places on reopen', async ({ page }, testInfo) => {
  const mounts = [
    { id: 'models', mode: 'readwrite', state: 'ready', source: 'config', path: '/library/Models/' },
    { id: 'output', mode: 'readwrite', state: 'ready', source: 'config', path: '/library/output' },
    { id: 'imports', mode: 'readwrite', state: 'ready', source: 'config', path: '/library/imports' },
    { id: 'models-checkpoint', mode: 'readwrite', state: 'ready', source: 'shared-models', path: '/library/Models/checkpoints' },
    { id: 'legacy-lora', mode: 'readwrite', state: 'ready', path: '/library/Models/loras' },
    { id: 'custom-renders', name: 'My renders', mode: 'readwrite', state: 'ready', source: 'config', path: '/library/Models/checkpoints/renders' },
    { id: 'root-alias', name: 'Model root alias', mode: 'readwrite', state: 'ready', source: 'config', path: '/library/Models' },
    { id: 'readonly', mode: 'read', state: 'ready' },
    { id: 'offline', mode: 'readwrite', state: 'missing' },
  ]
  await openTargets(page, (route) => route.fulfill({ json: { mounts, activeOutputMount: 'output', mountChangesAllowed: false } }), {
    modelLocations: [{ id: 'models', path: '/library/Models', mounts: ['models-checkpoint', 'legacy-lora'] }],
  })
  // Reopen serialized workflows as well as changing the draft; neither may rewrite a stored mount.
  for (const selected of [null, 'models', 'custom-renders', 'models-checkpoint', 'legacy-lora']) {
    const expected = { prefix: 'portraits/keep', ...(selected === null ? {} : { mount: selected }) }
    await page.evaluate(async (target) => {
      const app = window.__dinksterTest!.app
      const doc = JSON.parse(JSON.stringify(app.activeTab()!.store.doc))
      doc.lineage = crypto.randomUUID()
      doc.graphs.g0.nodes.save.values.target = target
      delete doc.graphs.g0.nodes.gallery
      await app.openDocument(doc, 'Save places')
      window.__dinksterTest!.renderer!.setViewport({ x: 100, y: 0, scale: 1 })
    }, expected)
    await settleWorkflow(page)
    await unfoldNodeEditor(page, 'save', 'target')
    await expect(mount(page)).toHaveAttribute('data-state', 'ready')
    await expect(mount(page)).toContainText(selected === null ? 'Outputs' : selected === 'models' ? 'Models' : selected === 'custom-renders' ? 'My renders' : selected)
    await expect(box(page)).not.toContainText('not here')
    await mount(page).click()
    await expect(page.getByRole('option')).toHaveText(['Outputs', 'Models', 'Imports', 'My renders', 'Model root alias'])
    await page.screenshot({ path: testInfo.outputPath(`save-places-${selected ?? 'default'}.png`) })
    await page.keyboard.press('Escape')
    await expect(page.getByRole('listbox', { name: 'place options', exact: true })).toHaveCount(0)
    expect(await target(page)).toEqual(expected)
    expect(await page.evaluate(() => window.__dinksterTest!.app.problems.get().filter((problem) => problem.code.startsWith('saveTarget.')))).toEqual([])
    await prefix(page).fill('portraits/edited')
    await page.keyboard.press('Enter')
    await expect.poll(() => target(page)).toEqual({ ...expected, prefix: 'portraits/edited' })
    await undo(page)
    await expect.poll(() => target(page)).toEqual(expected)
  }
})

test('closed save destinations retain their written prefix and one ellipsis for explicit and default mounts', async ({ page }, testInfo) => {
  await openTargets(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'MappedSave', displayName: 'Save image', category: 'test', source: 'v3', isOutputNode: true,
      body: [
        { kind: 'input', id: 'destination', optional: true, type: { kind: 'concrete', name: 'MOUNT' }, widget: { widgetType: 'MOUNT', options: {}, default: null } },
        { kind: 'input', id: 'filename', optional: false, type: { kind: 'concrete', name: 'STRING' }, widget: { widgetType: 'STRING', options: {}, default: 'pictures/portraits/final-session' } },
        { kind: 'editor', id: 'save', widget: { widgetType: 'SAVE_TARGET', options: { suffix: '.png' }, writes: { mount: 'destination', name: 'filename' } } },
      ],
    }] as never)
    const document = app.activeTab()!.store.doc
    await app.openDocument({ ...document, graphs: { g0: { ...document.graphs.g0!, nodes: {
      save: { id: 'save', type: 'MappedSave', values: {} },
    } } } }, 'Save destination cuts')
    window.__dinksterTest!.renderer!.setViewport({ x: 100, y: 0, scale: 1 })
  })
  for (const explicit of [false, true]) {
    const mountId = explicit ? 'archive' : 'exports'
    const destination = `${mountId}/pictures/portraits/final-session`
    await page.evaluate(async (explicit) => {
      const app = window.__dinksterTest!.app
      await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: {
        graphId: 'g0', nodeId: 'save', inputId: 'destination', value: explicit ? 'archive' : null,
      } })
    }, explicit)
    const point = await rowPoint(page, 'save', 'save')
    await page.mouse.click(point.x, point.y)
    await expect(box(page).locator('.dinkster-canvas-target-choice')).toHaveAttribute('data-state', 'ready')
    await page.mouse.click(point.x, point.y)
    await expect(box(page)).toHaveCount(0)
    const paintedDestination = () => page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer! as NonNullable<NonNullable<typeof window.__dinksterTest>['renderer']> & { invalidate(): void; renderNow(): void }
      const node = renderer.getScene().nodes.find((node) => node.id === 'save')!
      const row = node.layout.rows.find((row) => row.kind === 'widget' && row.inputId === 'save')!
      const runs: { text: string; x: number; font: string }[] = []
      const restore = [CanvasRenderingContext2D.prototype, OffscreenCanvasRenderingContext2D.prototype].map((prototype) => {
        const original = prototype.fillText
        prototype.fillText = function (text, x, y, maxWidth) {
          if (x >= node.x && x <= node.x + node.layout.width && y >= node.y + row.y && y <= node.y + row.y + row.height && /^(?:archive|exports|\/)/.test(text))
            runs.push({ text, x, font: this.font })
          return original.call(this, text, x, y, maxWidth)
        }
        return () => { prototype.fillText = original }
      })
      try {
        renderer.invalidate()
        renderer.renderNow()
      } finally {
        restore.forEach((reset) => reset())
      }
      runs.sort((a, b) => a.x - b.x)
      return { text: runs.map((run) => run.text).join(''), italicMount: runs.some((run) => /^(?:archive|exports)/.test(run.text) && run.font.includes('italic')) }
    })
    await expect.poll(async () => (await paintedDestination()).text).toContain(mountId)
    await page.mouse.move(900, 700)
    await page.screenshot({ path: testInfo.outputPath(`closed-${explicit ? 'explicit' : 'default'}-dark.png`) })
    const painted = await paintedDestination()
    expect.soft(painted.text, destination).toMatch(/^(?:archive|exports)\/p[a-z]*\.{3}$/)
    expect.soft(destination.startsWith(painted.text.slice(0, -3)), painted.text).toBe(true)
    expect.soft(painted.italicMount).toBe(!explicit)
  }
})

test('mounted Save Name help uses complete sentences with and without a declared ending in each language', async ({ page }) => {
  for (const suffix of [null, '', '   ', '.png']) {
    await openTargets(page, undefined, { suffix })
    for (const locale of ['en', 'zh']) {
      await page.evaluate((locale) => window.__dinksterTest!.app.settings.set('dinkster.locale', locale), locale)
      const expected = locale === 'en'
        ? `A number and ${suffix === '.png' ? '.png' : 'the file type'} are added to the name. Use / for a sub-folder.`
        : suffix === '.png'
          ? '\u540d\u79f0\u540e\u4f1a\u81ea\u52a8\u6dfb\u52a0\u7f16\u53f7\u548c .png\u3002\u4f7f\u7528 / \u521b\u5efa\u5b50\u6587\u4ef6\u5939\u3002'
          : '\u540d\u79f0\u540e\u4f1a\u81ea\u52a8\u6dfb\u52a0\u7f16\u53f7\u548c\u6587\u4ef6\u7c7b\u578b\u3002\u4f7f\u7528 / \u521b\u5efa\u5b50\u6587\u4ef6\u5939\u3002'
      const point = await rowPoint(page, 'save', 'target')
      await page.mouse.click(point.x, point.y)
      const name = box(page).locator('.dinkster-canvas-target-name')
      await expect(name).toHaveAttribute('data-tooltip-label', `Where the saved images are written.\n\n${expected}`)
      await name.hover()
      await expect(page.getByRole('tooltip')).toContainText(expected)
      expect(await page.getByRole('tooltip').innerText()).not.toMatch(/ and \.(?:\s|$)|and\s*$/)
      await page.mouse.click(point.x, point.y)
      await expect(box(page)).toHaveCount(0)
      await page.mouse.move(point.x, point.y)
      await expect(page.getByRole('tooltip')).toContainText(expected)
      expect(await page.getByRole('tooltip').innerText()).not.toMatch(/ and \.(?:\s|$)|and\s*$/)
      await page.mouse.move(900, 700)
    }
  }
})

test('a closed mapped destination hover reads the full open-row destination before unchanged Name help in both languages', async ({ page }, testInfo) => {
  await openTargets(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'MappedSave', displayName: 'Save image', category: 'test', source: 'v3', isOutputNode: true,
      body: [
        { kind: 'input', id: 'destination', optional: true, type: { kind: 'concrete', name: 'MOUNT' }, widget: { widgetType: 'MOUNT', options: {}, default: null } },
        { kind: 'input', id: 'filename', optional: false, type: { kind: 'concrete', name: 'STRING' }, widget: { widgetType: 'STRING', options: {}, default: 'pictures/portraits/final-session' } },
        { kind: 'editor', id: 'save', widget: { widgetType: 'SAVE_TARGET', options: { suffix: '.png' }, writes: { mount: 'destination', name: 'filename' } } },
      ],
    }] as never)
    const doc = app.activeTab()!.store.doc
    await app.openDocument({ ...doc, lineage: 'mapped-destination-hover', graphs: { g0: {
      ...doc.graphs.g0, nodes: { save: { id: 'save', type: 'MappedSave', values: {} } },
    } } } as never, 'Save destination')
    window.__dinksterTest!.renderer!.setViewport({ x: 100, y: 0, scale: 1 })
  })
  for (const locale of ['en', 'zh']) {
    await page.evaluate((locale) => window.__dinksterTest!.app.settings.set('dinkster.locale', locale), locale)
    for (const picked of [null, 'archive']) {
      await page.evaluate((value) => {
        const app = window.__dinksterTest!.app
        app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'save', inputId: 'destination', value } })
      }, picked)
      const point = await rowPoint(page, 'save', 'save')
      await page.mouse.click(point.x, point.y)
      const name = box(page).locator('.dinkster-canvas-target-name')
      await expect(box(page).locator('.dinkster-canvas-target-choice')).toHaveAttribute('data-state', 'ready')
      const help = await name.getAttribute('data-tooltip-label') ?? await name.getAttribute('title')
      expect(help).toBeTruthy()
      await expect(box(page).locator('input')).toHaveValue('pictures/portraits/final-session')
      await page.mouse.click(point.x, point.y)
      await expect(box(page)).toHaveCount(0)
      await page.mouse.move(900, 700)
      await page.mouse.move(point.x, point.y)
      const tooltip = page.getByRole('tooltip')
      await expect(tooltip).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath(`destination-${locale}-${picked ?? 'default'}.png`) })
      await expect.soft(tooltip.locator('.app-tooltip-line')).toHaveText([
        `${picked ?? 'exports'}/pictures/portraits/final-session`,
        ...help!.split('\n\n'),
      ])
      await page.mouse.move(900, 700)
    }
  }
})

test('an unfolded Save target draft stays in its document when an equal target opens in another tab', async ({ page }) => {
  await openTargets(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const document = app.activeTab()!.store.doc
    await app.openDocument({ ...document, view: { ...document.view, graphs: { ...document.view?.graphs,
      g0: { ...document.view?.graphs['g0'], nodes: { ...document.view?.graphs['g0']?.nodes,
        save: { position: { x: 80, y: 80 }, editors: { target: { unfolded: true } } },
      } },
    } } }, 'Unfolded Save targets')
  })
  const name = page.locator('.node-editor-space-overlay[data-node-id="save"] input')
  await expect(name).toHaveValue('renders/portrait')
  await name.fill('../do-not-share')
  await expect(name).toHaveAttribute('aria-invalid', 'true')
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.openDocument({ ...app.activeTab()!.store.doc, lineage: 'another-save-target-document' }, 'Other Save targets')
  })
  await expect(name).toHaveValue('renders/portrait')
  expect(await target(page)).toEqual({ mount: 'exports', prefix: 'renders/portrait' })
})

test('a picked mount and typed name are stored together on leaving, as one undo step; Escape stores nothing', async ({ page }, testInfo) => {
  await openTargets(page)
  const stored = { mount: 'exports', prefix: 'renders/portrait' }
  const leaves: readonly [string, (page: Page) => Promise<void>, { mount: string; prefix: string }][] = [
    ['Enter', (page) => page.keyboard.press('Enter'), { mount: 'archive', prefix: 'renders/final' }],
    ['Tab', async (page) => {
      await page.keyboard.press('Tab')
    }, { mount: 'archive', prefix: 'renders/tab' }],
    ['a click outside', async (page) => { await page.mouse.click(900, 700) }, { mount: 'archive', prefix: 'renders/click' }],
  ]
  for (const [how, leave, expected] of leaves) {
    await openRow(page)
    await prefix(page).click()
    await expect(prefix(page)).toBeFocused()
    await expect(box(page).locator('.dinkster-canvas-target-name')).toHaveAttribute('data-tooltip-label', 'Where the saved images are written.\n\nA number and .png are added to the name. Use / for a sub-folder.')
    await pickMount(page, 'archive')
    await prefix(page).fill(expected.prefix)
    if (how === 'Enter') await page.screenshot({ path: testInfo.outputPath('changed.png') })
    expect(await target(page), how).toEqual(stored)
    await leave(page)
    await expect.poll(() => target(page), how).toEqual(expected)
    await expect(box(page)).toBeVisible()
    expect(await undo(page), how).toBe(true)
    expect(await target(page), how).toEqual(stored)
  }
  await openRow(page)
  await pickMount(page, 'archive')
  await prefix(page).fill('renders/escaped')
  await page.keyboard.press('Escape')
  await expect(prefix(page)).toHaveValue('renders/portrait')
  await expect(mount(page)).toContainText('exports')
  expect(await target(page)).toEqual(stored)
})

test('unreadable mounts preserve the target, while Project default keeps name edits with no ready mount', async ({ page }) => {
  let release: (() => void) | undefined
  const cases: readonly [string, Mounts, string][] = [
    ['loading', async (route) => { await new Promise<void>((resolve) => { release = resolve }); await route.fulfill({ json: READY }) }, 'Loading mounts'],
    ['none', (route) => route.fulfill({ json: { mountChangesAllowed: false, activeOutputMount: 'offline', mounts: [{ id: 'reference', mode: 'read', state: 'ready' }, { id: 'offline', mode: 'readwrite', state: 'missing' }] } }), 'No mount ready'],
    ['failed', (route) => route.fulfill({ status: 500, json: { error: 'mount settings unavailable' } }), 'Could not load'],
  ]
  for (const [state, handler, words] of cases) {
    await openTargets(page, handler)
    await page.evaluate(() => window.__dinksterTest!.app.dispatchTo(window.__dinksterTest!.app.activeTab()!, {
      command: 'node.setValue', params: { graphId: 'g0', nodeId: 'save', inputId: 'target', value: { prefix: 'renders/portrait' } },
    }))
    await openRow(page)
    await expect(mount(page), state).toHaveAttribute('data-state', state)
    await expect(mount(page), state).toContainText(words)
    if (state === 'none') await expect(box(page).locator('.dinkster-canvas-editor-note')).toContainText('No output mount.')
    if (state === 'failed') {
      await expect(box(page).locator('.dinkster-canvas-editor-note')).toContainText('Mounts unavailable.')
      await expect(box(page).locator('.dinkster-canvas-editor-note')).toHaveAttribute('data-tone', 'problem')
      await expect(box(page).locator('.dinkster-canvas-target-note')).toHaveCount(0)
    }
    // The list does not open. Project default still permits a name edit
    // after settings load, even when no output mount is ready.
    await mount(page).click({ force: true })
    await expect(page.getByRole('listbox', { name: 'place options', exact: true }), state).toHaveCount(0)
    await prefix(page).fill('renders/other')
    await page.keyboard.press('Enter')
    await expect(box(page), state).toBeVisible()
    await expect.poll(() => target(page), { message: state }).toEqual({ prefix: state === 'none' ? 'renders/other' : 'renders/portrait' })
    release?.()
    release = undefined
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  }
})

test('a stored mount this machine lacks stays stored until another mount or Use project default is picked', async ({ page }) => {
  await openTargets(page)
  await page.evaluate(() => window.__dinksterTest!.app.dispatchTo(window.__dinksterTest!.app.activeTab()!, {
    command: 'node.setValue', params: { graphId: 'g0', nodeId: 'save', inputId: 'target', value: { mount: 'usb1', prefix: 'renders/portrait' } },
  }))
  await openRow(page)
  await expect(mount(page)).toHaveAttribute('data-tone', 'warning')
  await expect(mount(page)).toContainText('Not available')
  await expect(box(page).locator('.dinkster-canvas-editor-note')).toContainText('"Not available" not found.')
  await prefix(page).fill('renders/renamed')
  // In the list the missing mount is dimmed and cannot be picked.
  await mount(page).click()
  const missing = page.getByRole('option', { name: /Not available \(not on this machine\)/ })
  await expect(missing).toHaveAttribute('aria-disabled', 'true')
  await expect(missing).toBeVisible()
  await missing.click({ force: true })
  await expect(page.getByRole('listbox', { name: 'place options', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('listbox', { name: 'place options', exact: true })).toHaveCount(0)
  await expect(box(page)).toBeVisible()
  await prefix(page).focus()
  await page.keyboard.press('Enter')
  expect(await target(page)).toEqual({ mount: 'usb1', prefix: 'renders/portrait' })
  await page.keyboard.press('Escape')
  // Use project default puts the box on Project default; leaving stores no mount.
  await box(page).getByRole('button', { name: 'Details', exact: true }).press('Enter')
  const note = page.getByRole('dialog', { name: '"Not available" is not on this machine.', exact: true })
  await expect(note.getByRole('button', { name: 'Use project default' })).toBeFocused()
  await note.getByRole('button', { name: 'Use project default' }).press('Enter')
  await expect(note).toHaveCount(0)
  await expect(mount(page)).toContainText('exports')
  await expect(box(page).locator('.dinkster-canvas-editor-note')).toHaveCount(0)
  await expect(prefix(page)).toBeFocused()
  expect(await target(page)).toEqual({ mount: 'usb1', prefix: 'renders/portrait' })
  await page.keyboard.press('Enter')
  await expect.poll(() => target(page)).toEqual({ prefix: 'renders/portrait' })
})

test('a name that cannot be used is not stored and the earlier target stays', async ({ page }) => {
  await openTargets(page)
  for (const bad of ['../escape', 'a//b', 'back\\slash', './here']) {
    await openRow(page)
    await prefix(page).fill(bad)
    await expect(prefix(page), bad).toHaveAttribute('aria-invalid', 'true')
    await expect(box(page), bad).toContainText('Use / between folders. A name cannot contain a backslash, ".." or an empty folder name.')
    await page.keyboard.press('Enter')
    await expect(prefix(page), bad).toHaveValue(bad)
    expect(await target(page), bad).toEqual({ mount: 'exports', prefix: 'renders/portrait' })
    await page.keyboard.press('Escape')
    await expect(prefix(page)).toHaveValue('renders/portrait')
  }
})

test('Project default stores no mount, an empty target shows its default name, and the menu resets the target', async ({ page }) => {
  await openTargets(page)
  // Picking Project default stores only the name; the row names the mount it means here.
  await openRow(page, 'gallery')
  await expect(page.getByRole('button', { name: 'Clear destination' })).toHaveCount(0)
  await mount(page).click()
  await expect(page.getByRole('option').first()).toHaveText('exports')
  await page.getByRole('option').first().click()
  await expect(mount(page)).toContainText('exports')
  expect(await target(page, 'gallery')).toEqual({ mount: 'exports', prefix: 'gallery/shots' })
  await page.mouse.click(900, 700)
  await expect.poll(() => target(page, 'gallery')).toEqual({ prefix: 'gallery/shots' })
  expect(await undo(page)).toBe(true)
  expect(await target(page, 'gallery')).toEqual({ mount: 'exports', prefix: 'gallery/shots' })
  // Inspecting an empty target shows its declared name without storing it.
  await page.evaluate(() => window.__dinksterTest!.app.dispatchTo(window.__dinksterTest!.app.activeTab()!, {
    command: 'node.setValue', params: { graphId: 'g0', nodeId: 'gallery', inputId: 'target', value: null },
  }))
  await openRow(page, 'gallery')
  await expect(mount(page)).toContainText('exports')
  await expect(prefix(page)).toHaveValue('ComfyUI')
  await page.keyboard.press('Enter')
  expect(await target(page, 'gallery')).toBeNull()
  // The target menu resets both parts as one undoable edit.
  await openRow(page, 'save')
  await expect(box(page).getByRole('button', { name: 'Reset to default' })).toHaveCount(0)
  const point = await rowPoint(page, 'save', 'target')
  await page.mouse.click(point.x, point.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Reset to default', exact: true }).click()
  await expect(box(page)).toBeVisible()
  await expect(mount(page)).toContainText('exports')
  await expect(prefix(page)).toHaveValue('ComfyUI')
  await expect.poll(() => target(page)).toEqual({ prefix: 'ComfyUI' })
  expect(await undo(page)).toBe(true)
  expect(await target(page)).toEqual({ mount: 'exports', prefix: 'renders/portrait' })
  for (const [part, expected] of [
    [mount, { prefix: 'renders/portrait' }],
    [prefix, { mount: 'exports', prefix: 'ComfyUI' }],
  ] as const) {
    await mount(page).focus()
    await part(page).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Reset to default', exact: true }).click()
    await expect.poll(() => target(page)).toEqual(expected)
    expect(await undo(page)).toBe(true)
  }
  await prefix(page).focus()
  await page.evaluate(() => document.addEventListener('contextmenu', (event) => {
    document.querySelector<HTMLInputElement>('[data-save-target-part="name"] input')!.dataset['contextMenuPrevented'] = String(event.defaultPrevented)
  }, { once: true }))
  await prefix(page).click({ button: 'right' })
  await expect(prefix(page)).toHaveAttribute('data-context-menu-prevented', 'false')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.mouse.click(point.x, point.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Reset to default', exact: true }).click()
  for (const part of [undefined, mount, prefix]) {
    await mount(page).focus()
    if (part === undefined) await page.mouse.click(point.x, point.y, { button: 'right' })
    else await part(page).click({ button: 'right' })
    await expect(page.getByRole('menuitem', { name: 'Reset to default', exact: true })).toHaveCount(0)
    await expect(page.getByRole('menuitem', { name: 'Rename...', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
  }
})

test('in a project with no default output mount, Project default says a run cannot save but nothing is refused', async ({ page }) => {
  await openTargets(page, (route) => route.fulfill({ json: { ...READY, activeOutputMount: null } }))
  await openRow(page, 'gallery')
  await mount(page).click()
  await page.getByRole('option', { name: 'no output mount', exact: true }).click()
  await expect(box(page).locator('.dinkster-canvas-editor-note')).toContainText('No output mount.')
  await expect(box(page).locator('.dinkster-canvas-editor-note')).toHaveAttribute('data-tone', 'problem')
  await box(page).getByRole('button', { name: 'Details', exact: true }).press('Space')
  const note = page.getByRole('dialog', { name: 'This project has no default output mount.', exact: true })
  await expect(note.getByRole('button', { name: 'Open Storage' })).toBeFocused()
  await expect(note.getByRole('button', { name: 'Open Storage' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(box(page).getByRole('button', { name: 'Details', exact: true })).toBeFocused()
  await expect(mount(page)).toHaveAttribute('data-tone', 'error')
  await prefix(page).focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => target(page, 'gallery')).toEqual({ prefix: 'gallery/shots' })
  // A stored mount this machine lacks names both facts and offers no Use project default.
  await page.evaluate(() => window.__dinksterTest!.app.dispatchTo(window.__dinksterTest!.app.activeTab()!, {
    command: 'node.setValue', params: { graphId: 'g0', nodeId: 'save', inputId: 'target', value: { mount: 'usb1', prefix: 'renders/portrait' } },
  }))
  await openRow(page, 'save')
  await expect(box(page).locator('.dinkster-canvas-editor-note')).toContainText('No output mount.')
  await box(page).getByRole('button', { name: 'Details', exact: true }).click()
  const both = page.getByRole('dialog', { name: '"Not available" is missing and this project has no output mount.', exact: true })
  await expect(both).toBeVisible()
  await expect(both.getByRole('button', { name: 'Use project default' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(mount(page)).toHaveAttribute('data-tone', 'error')
  await pickMount(page, 'archive')
  await expect(box(page).locator('.dinkster-canvas-editor-note')).toHaveCount(0)
  await expect(mount(page)).not.toHaveAttribute('data-tone')
  await prefix(page).focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => target(page)).toEqual({ mount: 'archive', prefix: 'renders/portrait' })
})

test('a whole target wire permits read-only inspection without editing its stored fallback', async ({ page }) => {
  await openTargets(page, undefined, { wired: true })
  await openRow(page)
  await expect(prefix(page)).toHaveAttribute('readonly', '')
  await expect(mount(page)).toHaveAttribute('aria-disabled', 'true')
  await expect(box(page).getByRole('button', { name: 'Reset to default' })).toHaveCount(0)
  await prefix(page).focus()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('cannot/replace')
  await page.keyboard.press('Enter')
  await mount(page).click({ force: true })
  await expect(page.getByRole('listbox', { name: 'place options', exact: true })).toHaveCount(0)
  expect(await target(page)).toEqual({ mount: 'exports', prefix: 'renders/portrait' })
  await expect(page.getByTestId('save-target-editor')).toHaveCount(0)
})

test('the keyboard walks place and name, and Escape closes the list before resetting the draft', async ({ page }) => {
  await openTargets(page)
  await openRow(page, 'gallery')
  await mount(page).focus()
  await page.keyboard.press('Tab')
  await expect(prefix(page)).toBeFocused()
  const side = box(page).locator('.dinkster-canvas-field-side')
  await expect(side).toContainText('A number and .png are added to the name.')
  await expect.poll(() => side.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return element.contains(document.elementFromPoint(rect.right - 5, rect.bottom - 5))
  })).toBe(true)
  await page.keyboard.press('Alt+ArrowDown')
  await expect(mount(page)).toBeFocused()
  await expect(side).toHaveCount(0)
  await page.keyboard.press('Alt+ArrowDown')
  await expect(prefix(page)).toBeFocused()
  await page.keyboard.press('Alt+ArrowUp')
  await expect(mount(page)).toBeFocused()
  // The list opens from the dropdown on the picked mount once the places are read; Down and Enter pick, the box stays open.
  await expect(mount(page)).toHaveAttribute('data-state', 'ready')
  await page.keyboard.press('Space')
  await expect(page.getByRole('listbox', { name: 'place options', exact: true })).toBeVisible()
  await expect(mount(page)).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('listbox', { name: 'place options', exact: true })).toHaveCount(0)
  await expect(box(page)).toBeVisible()
  await expect(mount(page)).toContainText('archive')
  // Up from archive reaches Project default.
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('listbox', { name: 'place options', exact: true })).toBeVisible()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await expect(mount(page)).toContainText('exports')
  // Escape closes the list first, then restores the stored draft without folding.
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('listbox', { name: 'place options', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('listbox', { name: 'place options', exact: true })).toHaveCount(0)
  await expect(box(page)).toBeVisible()
  await expect(mount(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(box(page)).toBeVisible()
  await expect(mount(page)).toContainText('exports')
  expect(await target(page, 'gallery')).toEqual({ mount: 'exports', prefix: 'gallery/shots' })
})
