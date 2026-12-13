import { expect, mockProjectPacks, nativeTest as test, subgraphMarkPoint, waitForWorkspaceReady, type Page } from './fixtures.js'


async function rowPoint(page: Page, nodeId: string, inputId: string, at = 0.5): Promise<{ x: number; y: number }> {
  const point = await page.waitForFunction(({ nodeId, inputId, at }) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === nodeId)
    const row = node?.layout.rows.find((item) => item.kind === 'widget' && item.inputId === inputId)
    if (node === undefined || row === undefined) return undefined
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = window.__dinksterTest!.renderer!.getViewport()
    return {
      x: rect.left + (node.x + node.layout.width * at) * viewport.scale + viewport.x,
      y: rect.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y,
    }
  }, { nodeId, inputId, at })
  return (await point.jsonValue())!
}

async function openSampler(page: Page, access?: 'readOnly' | 'disabled', preview = false): Promise<void> {
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'inrow-fixture', schemaWire: 2, graphFeatures: ['decimalInt'] }, nodes: {},
  } }))
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async ({ access, preview }) => {
    const widget = (id: string, widgetType: string, defaultValue: unknown, options: Record<string, unknown> = {}) => ({
      kind: 'input', id, type: { kind: 'concrete', name: widgetType }, optional: false,
      widget: { widgetType, options, default: defaultValue },
    })
    window.__dinksterTest!.app.registerSchemas([{
      type: 'Sampler', displayName: 'Sampler', category: 'test', source: 'v3', isOutputNode: preview,
      body: [
        {
          ...widget('steps', access === undefined ? 'INT' : 'FLOAT', 20, { min: 1, max: 10000, step: 1, tooltip: 'How many denoising steps to run.' }),
          tooltip: 'How many denoising steps to run.',
          ...(access === undefined ? {} : { [access]: { formula: 'cfg > 8' }, disabledReason: 'Preset controls this field' }),
        },
        widget('cfg', 'FLOAT', 7, { min: 0, max: 100, step: 0.1 }),
        widget('prefix', 'STRING', 'Dinkster'),
        widget('denoise', 'FLOAT', 1, { min: 0, max: 1, step: 0.01, display: 'slider' }),
        { ...widget('seed', 'INT', 42, { min: 0, max: 9007199254740991, step: 1 }), widget: { widgetType: 'INT', options: { min: 0, max: 9007199254740991, step: 1 }, default: 42, controller: 'after_generate', controllerInitial: 'randomize' } },
        widget('notes', 'STRING', 'first', { multiline: true }),
        ...(preview ? [{ kind: 'output', id: 'text', type: { kind: 'concrete', name: 'STRING' }, preview: true }] : []),
      ],
    }] as never)
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'inrow', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        n1: { id: 'n1', type: 'Sampler', values: { steps: 20, cfg: 7, prefix: 'Dinkster', denoise: 0.5, seed: 1234, notes: 'first' }, controllers: { seed: 'increment' } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { n1: { position: { x: 100, y: 100 } } } } } },
    } as never, 'Sampler')
    window.__dinksterTest!.renderer!.setViewport({ x: 200, y: 150, scale: 1 })
  }, { access, preview })
}

const value = (page: Page, key: string) => page.evaluate((key) => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n1!.values[key], key)
const openLabel = (page: Page) => page.locator('.widget-in-row-field input').getAttribute('aria-label')
const field = (page: Page) => page.locator('.widget-in-row-field input')

test('wired number rows and open editor facts keep the declared step without changing values', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('dinkster.theme', 'dark'))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'number-row-step', schemaWire: 2 }, nodes: {},
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const number = (type: string, step: number) => ({
      type, displayName: type, category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'value', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
          widget: { widgetType: 'FLOAT', options: { min: 0, max: 10, step }, default: 1 } },
        { kind: 'output', id: 'FLOAT', type: { kind: 'concrete', name: 'FLOAT' }, knownValue: { input: 'value' } },
      ],
    })
    app.registerSchemas([number('Float', 0.1), number('Fine Float', 0.05)] as never)
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'number-row-step', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        source: { id: 'source', type: 'Float', values: { value: 2 } },
        sink: { id: 'sink', type: 'Float', values: { value: 0.5019607843137255 } },
        facts: { id: 'facts', type: 'Fine Float', values: { value: 1 } },
      }, links: { wire: { id: 'wire', from: { node: 'source', port: 'FLOAT' }, to: { node: 'sink', port: 'value' } } },
      nets: {}, reroutes: {}, nextOrdinal: 4 } },
      view: { graphs: { g0: { nodes: {
        source: { position: { x: 50, y: 100 } }, sink: { position: { x: 400, y: 100 }, size: { width: 360, height: 0 } }, facts: { position: { x: 50, y: 350 } },
      } } } },
    } as never, 'Number rows')
    window.__dinksterTest!.renderer!.setViewport({ x: 20, y: 20, scale: 1 })
  })
  const paintedNumbers = () => page.evaluate(() => {
    const testApi = window.__dinksterTest!
    const renderer = testApi.renderer! as NonNullable<typeof testApi.renderer> & { invalidate(): void; renderNow(): void }
    const sink = renderer.getScene().nodes.find((node) => node.id === 'sink')
    const row = sink?.layout.rows.find((row) => row.kind === 'widget' && row.inputId === 'value')
    if (sink === undefined || row === undefined) return undefined
    const text: string[] = []
    const restore = [CanvasRenderingContext2D.prototype, OffscreenCanvasRenderingContext2D.prototype].map((prototype) => {
      const original = prototype.fillText
      prototype.fillText = function (value, x, y, maxWidth) {
        if (x >= sink.x && x <= sink.x + sink.layout.width && y >= sink.y + row.y && y <= sink.y + row.y + row.height) text.push(value)
        return original.call(this, value, x, y, maxWidth)
      }
      return () => { prototype.fillText = original }
    })
    try {
      renderer.invalidate()
      renderer.renderNow()
    } finally {
      restore.forEach((reset) => reset())
    }
    return text
  })
  await expect.poll(paintedNumbers).toContain('2.0')
  for (const [incoming, shown] of [[0.5019607843137255, '0.5019607843137255'], [1.23456789, '1.23456789'], [-0.0000102, '-0.0000102'], [2, '2.0']] as const) {
    await page.evaluate(async (incoming) => {
      const app = window.__dinksterTest!.app
      await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: {
        graphId: 'g0', nodeId: 'source', inputId: 'value', value: incoming,
      } })
    }, incoming)
    await expect.poll(paintedNumbers).toContain(shown)
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.source!.values.value)).toBe(incoming)
  }
  const facts = await rowPoint(page, 'facts', 'value')
  await page.mouse.click(facts.x, facts.y)
  await expect(field(page)).toHaveValue('1')
  await page.screenshot({ path: testInfo.outputPath('number-row-facts-dark.png') })
  await expect(page.locator('.dinkster-canvas-side-facts').locator('dd').last()).toHaveText('1.0')
  await expect(page.locator('.dinkster-canvas-side-facts')).toContainText('0.0 to 10.0')
  await expect(page.locator('.dinkster-canvas-side-facts')).toContainText('Step0.05')
  expect(await page.evaluate(() => {
    const graph = window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!
    return { source: graph.nodes.source!.values.value, stored: graph.nodes.sink!.values.value, links: graph.links }
  })).toEqual({ source: 2, stored: 0.5019607843137255, links: {
    wire: { id: 'wire', from: { node: 'source', port: 'FLOAT' }, to: { node: 'sink', port: 'value' } },
  } })
})

test('resize grips return to neutral rest after dragging away, without losing arrow-key sizing', async ({ page }, testInfo) => {
  await mockProjectPacks(page)
  await openSampler(page, undefined, true)
  await rowPoint(page, 'n1', 'notes')
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 20, y: 20, scale: 1 }))
  const showPreview = () => page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const compiled = app.compileTab(app.activeTab()!)
    if (!compiled?.ok) throw new Error(`compile failed: ${JSON.stringify(compiled?.diagnostics)}`)
    const execution = { connection: compiled.artifact.connection, prompt: 'resize-preview' }
    app.store.register(execution, compiled.artifact, Date.now())
    app.store.apply({ kind: 'started', execution, timestamp: Date.now() })
    app.store.apply({
      kind: 'nodeStates', execution, timestamp: Date.now(),
      nodes: { n1: { state: 'done', outputs: { text: { typeId: 'STRING', value: 'A preview result\nwith another line' } } } },
    })
    app.store.apply({ kind: 'completed', execution, timestamp: Date.now() })
  })
  const grip = (preview: boolean) => page.evaluate((preview) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((item) => item.id === 'n1')!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'notes')!
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid=graph-canvas]')!
    const rect = canvas.getBoundingClientRect()
    const view = renderer.getViewport()
    const x = node.x + node.layout.width / 2
    const y = node.y + (preview ? node.layout.height - 4 : row.y + row.height - 4)
    const ratio = canvas.width / rect.width
    const pixel = canvas.getContext('2d')!.getImageData(
      Math.round((x * view.scale + view.x - 15) * ratio),
      Math.round((y * view.scale + view.y) * ratio), 1, 1,
    ).data
    return {
      x: rect.left + x * view.scale + view.x,
      y: rect.top + y * view.scale + view.y,
      outside: rect.left + (node.x + node.layout.width + 80) * view.scale + view.x,
      height: node.layout.height,
      pixel: [...pixel].slice(0, 3),
    }
  }, preview)

  for (const preview of [false, true]) {
    if (preview) {
      await showPreview()
      await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
        .find((node) => node.id === 'n1')?.layout.textOutput)).toBeDefined()
    }
    const start = await grip(preview)
    await page.mouse.move(start.x, start.y)
    await expect.poll(async () => (await grip(preview)).pixel).toEqual([164, 181, 183])
    await page.screenshot({ path: testInfo.outputPath(preview ? 'preview-hover.png' : 'text-hover.png') })
    await page.mouse.down()
    await page.mouse.move(start.outside, start.y + 40)
    await page.screenshot({ path: testInfo.outputPath(preview ? 'preview-drag.png' : 'text-drag.png') })
    await page.mouse.up()
    await expect.poll(async () => (await grip(preview)).height).toBeGreaterThan(start.height)
    await page.screenshot({ path: testInfo.outputPath(preview ? 'preview-release.png' : 'text-release.png') })
    await expect.poll(async () => (await grip(preview)).pixel).not.toEqual([164, 181, 183])
    await page.mouse.move(start.outside + 1, start.y + 40)
    await expect.poll(async () => (await grip(preview)).pixel).not.toEqual([164, 181, 183])
    await page.screenshot({ path: testInfo.outputPath(preview ? 'preview-rest.png' : 'text-rest.png') })
    const beforeKey = (await grip(preview)).height
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => (await grip(preview)).height).toBeGreaterThan(beforeKey)
    await page.keyboard.press('Escape')

    const cancel = await grip(preview)
    await page.mouse.move(cancel.x, cancel.y)
    await page.mouse.down()
    await page.mouse.move(cancel.outside, cancel.y + 30)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    expect((await grip(preview)).height).toBe(cancel.height)
    await expect.poll(async () => (await grip(preview)).pixel).not.toEqual([164, 181, 183])

    const click = await grip(preview)
    await page.mouse.click(click.x, click.y)
    await expect.poll(async () => (await grip(preview)).pixel).toEqual([164, 181, 183])
    await page.mouse.move(1, 1)
    await expect.poll(async () => (await grip(preview)).pixel).not.toEqual([164, 181, 183])
  }

  const notes = await rowPoint(page, 'n1', 'notes')
  await page.mouse.click(notes.x, notes.y)
  const textarea = page.locator('[data-editor-surface="in-node"] textarea')
  await textarea.press('ControlOrMeta+A')
  const selection = await textarea.evaluate((element) => ({
    background: getComputedStyle(element, '::selection').backgroundColor,
    color: getComputedStyle(element, '::selection').color,
    text: getComputedStyle(element).color,
  }))
  expect(selection).toEqual({ background: 'rgb(60, 69, 70)', color: selection.text, text: selection.text })
  await page.screenshot({ path: testInfo.outputPath('node-text-selection.png') })
  await textarea.press('Escape')
  await page.keyboard.press('Escape')
  await page.getByTestId('topbar-search').click()
  const search = page.getByTestId('universal-search-input')
  await search.fill('Sampler')
  await search.press('ControlOrMeta+A')
  expect(await search.evaluate((element) => ({
    background: getComputedStyle(element, '::selection').backgroundColor,
    color: getComputedStyle(element, '::selection').color,
    text: getComputedStyle(element).color,
  }))).toEqual(selection)
  await page.screenshot({ path: testInfo.outputPath('dialog-text-selection.png') })
  await search.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Search Dinkster', exact: true })).not.toBeVisible()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('combobox', { name: 'Search settings', exact: true })
  await settings.fill('Theme')
  await settings.press('ControlOrMeta+A')
  expect(await settings.evaluate((element) => ({
    background: getComputedStyle(element, '::selection').backgroundColor,
    color: getComputedStyle(element, '::selection').color,
    text: getComputedStyle(element).color,
  }))).toEqual(selection)
  await page.screenshot({ path: testInfo.outputPath('settings-text-selection.png') })

  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    for (const tab of app.tabs.get()) app.closeTab(tab.id)
    app.flushPersistTabs(true)
  })
  await openMixed(page)
  for (const key of ['steps', 'prefix', 'sampler']) {
    const point = await rowPoint(page, 'n1', key)
    await page.mouse.click(point.x, point.y)
    const input = field(page)
    if (key === 'sampler') await input.fill('eu')
    await input.press('ControlOrMeta+A')
    expect(await input.evaluate((element) => ({
      background: getComputedStyle(element, '::selection').backgroundColor,
      color: getComputedStyle(element, '::selection').color,
      text: getComputedStyle(element).color,
    }))).toEqual(selection)
    expect(await input.evaluate((element: HTMLInputElement) => element.value.slice(element.selectionStart ?? 0, element.selectionEnd ?? 0))).not.toBe('')
    await page.screenshot({ path: testInfo.outputPath(`${key}-text-selection.png`) })
    await input.press('Escape')
  }
})

for (const [key, type, draft, stored, incoming] of [['steps', 'INT', '31', 20, 7], ['notes', 'STRING', 'unfinished text', 'first', 'arriving text']] as const) for (const known of [false, true]) {
  test(`a new ${known ? 'known' : 'unknown'} wire discards the ${key} draft without changing its stored value`, async ({ page }, testInfo) => {
    await openSampler(page)
    await page.evaluate(({ type, known, incoming }) => {
      const app = window.__dinksterTest!.app
      app.registerSchemas([{
        type: 'WireSource', displayName: 'Wire source', category: 'test', source: 'v3', isOutputNode: false,
        body: [
          { kind: 'input', id: 'source', type: { kind: 'concrete', name: type }, optional: true },
          { kind: 'output', id: 'value', type: { kind: 'concrete', name: type }, ...(known ? { knownValue: { input: 'source' } } : {}) },
        ],
      }] as never)
      const result = app.activeTab()!.store.dispatch({ command: 'node.add', params: {
        graphId: 'g0', type: 'WireSource', position: { x: -100, y: 100 }, values: { source: incoming },
      } })
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
    }, { type, known, incoming })
    const point = await rowPoint(page, 'n1', key)
    await page.mouse.click(point.x, point.y)
    const input = key === 'notes' ? page.locator('[data-editor-surface="in-node"] textarea') : field(page)
    await input.fill(draft)
    await page.evaluate((key) => {
      const tab = window.__dinksterTest!.app.activeTab()!
      const source = Object.values(tab.store.doc.graphs.g0!.nodes).find((node) => node.type === 'WireSource')!
      const result = tab.store.dispatch({ command: 'link.connect', params: {
        graphId: 'g0', from: { node: source.id, port: 'value' }, to: { node: 'n1', port: key },
      } })
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
    }, key)
    await expect(input).toHaveCount(0)
    await expect.poll(() => value(page, key)).toBe(stored)
    const inspection = page.getByTestId('row-focus')
    await expect(inspection).toContainText('A wire now feeds this field. Your edit was not kept.')
    await expect(inspection).toContainText(known ? `The wire brings ${incoming}.` : "The wire's value is not known yet.")
    await expect(inspection).toContainText(`Stored ${stored}, used again when the wire is removed.`)
    await page.screenshot({ path: testInfo.outputPath('new-wire-draft-cancelled.png') })
    await page.keyboard.press('Escape')
    await expect(inspection).toHaveCount(0)
    const wiredPoint = await rowPoint(page, 'n1', key)
    await page.mouse.click(wiredPoint.x, wiredPoint.y)
    await expect(inspection).toBeVisible()
    await expect(input).toHaveCount(0)
    await expect.poll(() => value(page, key)).toBe(stored)
    await expect(inspection).not.toContainText('Your edit was not kept.')
    await expect(inspection).toContainText(`Stored ${stored}, used again when the wire is removed.`)
    await expect(inspection.getByRole('button', { name: /Display/ })).toHaveCount(key === 'notes' ? 1 : 0)
    await page.keyboard.press('Control+z')
    await expect.poll(() => page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.links).length)).toBe(0)
    await expect.poll(() => value(page, key)).toBe(stored)
  })
}

for (const known of [false, true]) test(`a ${known ? 'known' : 'unknown'} wire outside the subgraph discards an Inputs panel draft without writing the outer value`, async ({ page }, testInfo) => {
  await openSampler(page)
  await page.evaluate(async (known) => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'WireSource', displayName: 'Wire source', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'source', type: { kind: 'concrete', name: 'INT' }, optional: true },
        { kind: 'output', id: 'value', type: { kind: 'concrete', name: 'INT' }, ...(known ? { knownValue: { input: 'source' } } : {}) },
      ],
    }])
    const sampler = app.activeTab()!.store.doc.graphs.g0!.nodes.n1!
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'panel-wire', root: 'g0',
      graphs: {
        g0: { id: 'g0', name: 'root', nodes: {
          outer: { id: 'outer', type: '#sub', values: { steps: 20 } },
          source: { id: 'source', type: 'WireSource', values: { source: 7 } },
        }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 3 },
        sub: { id: 'sub', name: 'Sampler inputs', nodes: { n1: sampler }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2,
          boundary: { body: [{ kind: 'input', id: 'steps', binds: { kind: 'port', node: 'n1', port: 'steps' }, promoted: true }] } },
      },
      view: { graphs: {
        g0: { nodes: { outer: { position: { x: 300, y: 100 } }, source: { position: { x: 0, y: 100 } } } },
        sub: { nodes: { n1: { position: { x: 450, y: 150 } } } },
      } },
    } as never, 'Inputs panel wire')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  }, known)
  const mark = await subgraphMarkPoint(page, 'outer')
  await page.mouse.dblclick(mark.x, mark.y)
  await expect(page.getByTestId('graph-breadcrumb')).toBeVisible()
  const point = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    renderer.setViewport({ x: 250, y: 150, scale: 1 })
    const panel = renderer.getScene().boundaryNodes.find((node) => node.side === 'inputs')!
    const row = panel.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'steps')!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + panel.x + panel.layout.width / 2 + 250, y: rect.top + panel.y + row.y + row.height / 2 + 150 }
  })
  await page.mouse.click(point.x, point.y)
  await field(page).fill('31')
  await page.evaluate(() => {
    const result = window.__dinksterTest!.app.activeTab()!.store.dispatch({ command: 'link.connect', params: {
      graphId: 'g0', from: { node: 'source', port: 'value' }, to: { node: 'outer', port: 'steps' },
    } })
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
  })
  await expect(field(page)).toHaveCount(0)
  const inspection = page.getByTestId('row-focus')
  await expect(inspection).toContainText('A wire now feeds this field. Your edit was not kept.')
  await expect(inspection).toContainText(known ? 'The wire brings 7.' : "The wire's value is not known yet.")
  await expect(inspection).toContainText('Stored 20, used again when the wire is removed.')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.outer!.values.steps)).toBe(20)
  await page.screenshot({ path: testInfo.outputPath('panel-wire-draft-cancelled.png') })
  await page.keyboard.press('Escape')
  await expect(inspection).toHaveCount(0)
  await page.mouse.click(point.x, point.y)
  await expect(inspection).toContainText(known ? 'The wire brings 7.' : "The wire's value is not known yet.")
  await expect(inspection).not.toContainText('Your edit was not kept.')
  await expect(inspection).toContainText('Stored 20, used again when the wire is removed.')
  await expect(field(page)).toHaveCount(0)
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  await page.mouse.move(point.x + 45, point.y)
  await page.mouse.up()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.outer!.values.steps)).toBe(20)
})

test('promoted representations and Inputs edits stay with the entered instance through a nested boundary', async ({ page }, testInfo) => {
  const firstCaption = 'First caption with enough text to wrap onto several lines in the shared multiline display.'
  await openSampler(page)
  await page.evaluate(async (firstCaption) => {
    const app = window.__dinksterTest!.app
    const sampler = app.activeTab()!.store.doc.graphs.g0!.nodes.n1!
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'nested-row-views', root: 'g0',
      graphs: {
        g0: { id: 'g0', name: 'root', nodes: {
          first: { id: 'first', type: '#sub', values: { radius: 12, caption: firstCaption } },
          second: { id: 'second', type: '#sub', values: { radius: 24, caption: 'second caption' } },
        }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 3 },
        sub: { id: 'sub', name: 'Outer', nodes: { nested: { id: 'nested', type: '#leaf', values: { radius: 6, caption: 'definition caption' } } },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 2,
          boundary: { body: [
            { kind: 'input', id: 'radius', binds: { kind: 'port', node: 'nested', port: 'radius' }, promoted: true, wireHidden: true },
            { kind: 'input', id: 'caption', binds: { kind: 'port', node: 'nested', port: 'caption' }, promoted: true, wireHidden: true },
          ] } },
        leaf: { id: 'leaf', name: 'Inner', nodes: { n1: sampler }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2,
          boundary: { body: [
            { kind: 'input', id: 'radius', binds: { kind: 'port', node: 'n1', port: 'cfg' }, promoted: true, wireHidden: true },
            { kind: 'input', id: 'caption', binds: { kind: 'port', node: 'n1', port: 'prefix' }, promoted: true, wireHidden: true },
          ] } },
      },
      view: { graphs: {
        g0: { nodes: { first: { position: { x: 100, y: 100 } }, second: { position: { x: 550, y: 100 } } } },
        sub: { nodes: { nested: { position: { x: 450, y: 150 } } } },
        leaf: { nodes: { n1: { position: { x: 450, y: 150 } } } },
      } },
    } as never, 'Nested row views')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  }, firstCaption)
  const enter = async (node: string) => {
    const mark = await subgraphMarkPoint(page, node)
    await page.mouse.dblclick(mark.x, mark.y)
    await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 250, y: 150, scale: 1 }))
  }
  const panelRow = (key = 'radius') => page.evaluate((key) => {
    const panel = window.__dinksterTest!.renderer!.getScene().boundaryNodes.find((node) => node.side === 'inputs')
    const row = panel?.layout.rows.find((item) => item.kind === 'widget' && item.inputId === key)
    if (panel === undefined || row === undefined) return undefined
    return { value: panel.fields!.node.values[key], view: row.viewId, owner: row.familyOwner }
  }, key)
  const openPanel = async (key = 'radius') => {
    const point = await page.evaluate((key) => {
      const renderer = window.__dinksterTest!.renderer!
      const panel = renderer.getScene().boundaryNodes.find((node) => node.side === 'inputs')!
      const row = panel.layout.rows.find((item) => item.kind === 'widget' && item.inputId === key)!
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      const viewport = renderer.getViewport()
      return { x: rect.left + panel.x + panel.layout.width / 2 + viewport.x, y: rect.top + panel.y + row.y + row.height / 2 + viewport.y }
    }, key)
    await page.mouse.click(point.x, point.y)
  }
  await enter('first')
  await expect.poll(panelRow).toMatchObject({ value: 12, view: 'core.number', owner: { graphId: 'g0', nodeId: 'first', valueKey: 'radius' } })
  await openPanel()
  await page.getByRole('button', { name: 'Display Number', exact: true }).click()
  await page.getByRole('option', { name: 'Slider', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect.poll(panelRow).toMatchObject({ value: 12, view: 'core.slider' })
  await openPanel('caption')
  await page.getByRole('button', { name: 'Display Single line', exact: true }).click()
  await page.getByRole('option', { name: 'Multiline', exact: true }).click()
  await page.keyboard.press('Escape')
  await enter('nested')
  await expect.poll(panelRow).toMatchObject({ value: 12, view: 'core.slider', owner: { graphId: 'g0', nodeId: 'first', valueKey: 'radius' } })
  await expect.poll(() => panelRow('caption')).toMatchObject({ value: firstCaption, view: 'core.text', owner: { graphId: 'g0', nodeId: 'first', valueKey: 'caption' } })
  await page.screenshot({ path: testInfo.outputPath('nested-instance-slider.png') })
  const inner = await rowPoint(page, 'n1', 'cfg')
  await page.mouse.click(inner.x, inner.y)
  await expect(field(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  const innerText = () => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'n1')!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'prefix')!
    return { view: row.viewId, readOnly: row.readOnly }
  })
  const prefix = await rowPoint(page, 'n1', 'prefix')
  await page.mouse.click(prefix.x, prefix.y, { button: 'right' })
  await page.getByRole('menuitem', { name: 'Display', exact: true }).hover()
  await page.getByRole('menuitem', { name: 'Multiline', exact: true }).click()
  await expect.poll(innerText).toEqual({ view: 'core.text', readOnly: true })
  await expect.poll(() => panelRow('caption')).toMatchObject({ value: firstCaption, view: 'core.text' })
  await page.keyboard.press('Control+z')
  await expect.poll(innerText).toEqual({ view: 'core.line', readOnly: true })
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(innerText).toEqual({ view: 'core.text', readOnly: true })
  const multiline = await rowPoint(page, 'n1', 'prefix')
  await page.mouse.click(multiline.x, multiline.y)
  await expect(page.locator('.widget-in-row-field input, .widget-editor textarea')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 150, y: 30, scale: 1 }))
  await page.screenshot({ path: testInfo.outputPath('locked-prefix-multiline.png') })
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 250, y: 150, scale: 1 }))
  await openPanel()
  await page.getByRole('button', { name: 'Display Slider', exact: true }).click()
  await page.getByRole('option', { name: 'Number', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect.poll(panelRow).toMatchObject({ value: 12, view: 'core.number' })
  await openPanel()
  await field(page).fill('18')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await page.screenshot({ path: testInfo.outputPath('nested-instance-inputs.png') })
  await page.getByTestId('graph-breadcrumb').getByRole('button').first().click()
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
  await enter('second')
  await expect.poll(panelRow).toMatchObject({ value: 24, view: 'core.number', owner: { graphId: 'g0', nodeId: 'second' } })
  await expect.poll(() => panelRow('caption')).toMatchObject({ value: 'second caption', view: 'core.line', owner: { graphId: 'g0', nodeId: 'second', valueKey: 'caption' } })
  await expect.poll(() => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return { first: doc.graphs.g0!.nodes.first!.values.radius, second: doc.graphs.g0!.nodes.second!.values.radius,
      default: doc.graphs.sub!.nodes.nested!.values.radius, inner: doc.graphs.leaf!.nodes.n1!.values.cfg,
      firstView: doc.view.graphs.g0!.nodes.first!.views, secondView: doc.view.graphs.g0!.nodes.second!.views }
  })).toEqual({ first: 18, second: 24, default: 6, inner: 7, firstView: { radius: 'number', caption: 'multiline' } })
  await openPanel()
  await page.getByRole('button', { name: 'Display Number', exact: true }).click()
  await page.getByRole('option', { name: 'Slider', exact: true }).click()
  await page.keyboard.press('Escape')
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.openDocument(JSON.parse(JSON.stringify(app.exportDocument(app.activeTab()!.id)!)), 'Reopened nested row views')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  const outside = () => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.map((node) => ({
    id: node.id, rows: node.layout.rows.flatMap((row) => row.kind === 'widget'
      ? [{ view: row.viewId, marked: row.subgraphMark !== undefined }] : []),
  })))
  await expect.poll(outside).toEqual([
    { id: 'first', rows: [{ view: 'core.number', marked: false }, { view: 'core.text', marked: false }] },
    { id: 'second', rows: [{ view: 'core.slider', marked: false }, { view: 'core.line', marked: false }] },
  ])
  await page.screenshot({ path: testInfo.outputPath('outer-displays-unchanged.png') })
  await enter('second')
  await enter('nested')
  await expect.poll(panelRow).toMatchObject({ value: 24, view: 'core.slider', owner: { graphId: 'g0', nodeId: 'second' } })
  await expect.poll(() => panelRow('caption')).toMatchObject({ value: 'second caption', view: 'core.line' })
  await page.getByTestId('graph-breadcrumb').getByRole('button').first().click()
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
  await enter('first')
  await enter('nested')
  await expect.poll(panelRow).toMatchObject({ value: 18, view: 'core.number', owner: { graphId: 'g0', nodeId: 'first' } })
  await expect.poll(() => panelRow('caption')).toMatchObject({ value: firstCaption, view: 'core.text' })
  await expect.poll(() => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return [doc.graphs.g0!.nodes.first!.values.caption, doc.graphs.g0!.nodes.second!.values.caption,
      doc.graphs.sub!.nodes.nested!.values.caption, doc.graphs.leaf!.nodes.n1!.values.prefix]
  })).toEqual([firstCaption, 'second caption', 'definition caption', 'Dinkster'])
})

test('a kept promoted disabled row restores its boundary by undo and by choosing its option again', async ({ page }, testInfo) => {
  await openSampler(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'RetainedRadius', displayName: 'Retained radius', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'choice', id: 'mode', displayName: 'Mode', required: true, shared: [], options: [
        { key: 'fast', label: 'Fast', rows: [] },
        { key: 'fine', label: 'Fine', rows: [{
          kind: 'input', id: 'radius', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
          disabled: true, disabledReason: 'Preset controls this field',
          widget: { widgetType: 'FLOAT', options: { min: 0, max: 100 }, default: 7 },
        }] },
      ] }],
    }, {
      type: 'RadiusSink', displayName: 'Radius sink', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'value', type: { kind: 'concrete', name: 'FLOAT' }, optional: false }],
    }] as never)
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'retained-promoted-disabled', root: 'g0',
      graphs: {
        g0: { id: 'g0', name: 'root', nodes: { outer: { id: 'outer', type: '#sub', values: { radius: 12 } } },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 },
        sub: { id: 'sub', name: 'Retained radius', nodes: {
          radius: { id: 'radius', type: 'RetainedRadius', values: { 'mode.radius': 7 }, dynamic: { mode: { selected: 'fine' } } },
          sink: { id: 'sink', type: 'RadiusSink', values: {} },
        }, links: { l1: { id: 'l1', from: { node: 'radius', tap: 'mode.radius' }, to: { node: 'sink', port: 'value' } } },
          nets: {}, reroutes: {}, nextOrdinal: 3,
          boundary: { body: [{ kind: 'input', id: 'radius', binds: { kind: 'port', node: 'radius', port: 'mode.radius' }, promoted: true, wireHidden: true }] } },
      },
      view: { graphs: {
        g0: { nodes: { outer: { position: { x: 100, y: 100 } } } },
        sub: { nodes: { radius: { position: { x: 300, y: 100 }, size: { width: 320, height: 0 } }, sink: { position: { x: 700, y: 100 } } } },
      } },
    } as never, 'Retained promoted disabled')
    await app.enableWorkspaceAuthority()
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  const mark = await subgraphMarkPoint(page, 'outer')
  await page.mouse.dblclick(mark.x, mark.y)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 150, scale: 0.9 }))
  const snapshot = () => page.evaluate(() => {
    const scene = window.__dinksterTest!.renderer!.getScene()
    const node = scene.nodes.find((node) => node.id === 'radius')
    if (node === undefined) return undefined
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return {
      row: node.layout.rows.find((row) => row.kind === 'widget' && row.inputId === 'mode.radius'),
      links: scene.links,
      fields: scene.boundaryNodes.find((node) => node.side === 'inputs')?.layout.rows
        .filter((row) => row.kind === 'widget').map((row) => row.inputId),
      binding: doc.graphs.sub!.boundary, storedLinks: doc.graphs.sub!.links,
      projected: (node as unknown as { node: { values: Record<string, unknown> } }).node.values,
      values: { outer: doc.graphs.g0!.nodes.outer!.values, inner: doc.graphs.sub!.nodes.radius!.values },
    }
  })
  const choose = async (option: string) => {
    const mode = await rowPoint(page, 'radius', 'mode')
    await page.mouse.click(mode.x, mode.y)
    await page.getByRole('option', { name: option, exact: true }).click()
    await page.keyboard.press('Escape')
  }
  await expect.poll(snapshot).toMatchObject({ row: { subgraphMark: { item: 'radius' }, disabled: true } })
  const before = (await snapshot())!
  expect(before.row).toMatchObject({ subgraphMark: { item: 'radius' }, disabled: true })
  expect(before.fields).toEqual(['radius'])
  expect(before.links).toHaveLength(2)
  expect(before.links).toContainEqual(expect.objectContaining({
    from: { kind: 'boundary', side: 'inputs', item: 'radius' },
    to: { kind: 'port', node: 'radius', port: 'mode.radius' },
    boundary: true, hidden: true,
  }))
  expect(before.values).toEqual({ outer: { radius: 12 }, inner: { 'mode.radius': 7 } })
  expect(before.projected).toEqual({ 'mode.radius': 12 })
  for (const restore of ['undo', 'choose']) {
    await choose('Fast')
    await expect.poll(snapshot).toMatchObject({ row: { inactive: true, kept: 'Not used while Mode is Fast. Its wire gives nothing.' } })
    const after = (await snapshot())!
    expect(after.row).toMatchObject({ subgraphMark: { item: 'radius' }, disabled: true,
      inactive: true, kept: 'Not used while Mode is Fast. Its wire gives nothing.' })
    expect(after.links).toMatchObject([{ id: 'l1', dimmed: true }])
    expect(after.fields ?? []).toEqual([])
    expect(after.values).toEqual(before.values)
    expect(after.binding).toEqual(before.binding)
    expect(after.storedLinks).toEqual(before.storedLinks)
    expect(after.projected).toEqual(before.projected)
    const kept = await rowPoint(page, 'radius', 'mode.radius')
    await page.mouse.click(kept.x, kept.y)
    await expect(field(page)).toHaveCount(0)
    await page.mouse.move(kept.x, kept.y)
    await expect(page.getByRole('tooltip')).toContainText('Not used while Mode is Fast. Its wire gives nothing.')
    await page.screenshot({ path: testInfo.outputPath(`retained-promoted-disabled-${restore}.png`) })
    if (restore === 'undo') {
      await page.getByTestId('graph-canvas').focus()
      await page.keyboard.press('Control+z')
    } else await choose('Fine')
    await expect.poll(snapshot).toEqual(before)
  }
})

for (const access of ['readOnly', 'disabled'] as const) {
  test(`a ${access} flag discards the draft and explains the row without preventing non-UI writes`, async ({ page }, testInfo) => {
    await openSampler(page, access)
    const steps = await rowPoint(page, 'n1', 'steps')
    await page.mouse.click(steps.x, steps.y)
    await field(page).fill('31')
    await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'cfg', value: 9 },
    }))
    await expect(field(page)).toHaveCount(0)
    await expect.poll(() => value(page, 'steps')).toBe(20)
    const reason = access === 'readOnly' ? 'Read-only' : 'Preset controls this field'
    await expect(page.getByTestId('row-focus')).toContainText(reason)
    await page.keyboard.type('44')
    await page.keyboard.press('Enter')
    await expect(field(page)).toHaveCount(0)
    for (const at of [0.07, 0.5, 0.93]) {
      const point = await rowPoint(page, 'n1', 'steps', at)
      await page.mouse.click(point.x, point.y)
    }
    await page.mouse.move(steps.x, steps.y)
    await page.mouse.down()
    await page.mouse.move(steps.x + 40, steps.y)
    await page.mouse.up()
    await expect.poll(() => value(page, 'steps')).toBe(20)
    await page.mouse.click(steps.x, steps.y)
    await expect(page.getByTestId('row-focus')).toContainText(reason)
    await page.screenshot({ path: testInfo.outputPath('access-reason.png') })
    await page.keyboard.press('Tab')
    await expect.poll(() => openLabel(page)).toBe('cfg')
    await page.keyboard.press('Escape')
    await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'steps', value: 24 },
    }))
    await expect.poll(() => value(page, 'steps')).toBe(24)
    await page.evaluate(() => {
      const app = window.__dinksterTest!.app
      app.registerSchemas([{
        type: 'BlockedSource', displayName: 'Source', category: 'test', source: 'v3', isOutputNode: false,
        body: [
          { kind: 'input', id: 'value', type: { kind: 'concrete', name: 'FLOAT' }, optional: false },
          { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'FLOAT' }, knownValue: { input: 'value' } },
        ],
      }] as never)
      const store = app.activeTab()!.store
      const added = store.dispatch({ command: 'node.add', params: {
        graphId: 'g0', type: 'BlockedSource', position: { x: -150, y: 100 }, values: { value: 37 },
      } })
      if (!added.ok) throw new Error(JSON.stringify(added.diagnostics))
      const source = Object.values(store.doc.graphs.g0!.nodes).find((node) => node.type === 'BlockedSource')!
      const linked = store.dispatch({ command: 'link.connect', params: {
        graphId: 'g0', from: { node: source.id, port: 'out' }, to: { node: 'n1', port: 'steps' },
      } })
      if (!linked.ok) throw new Error(JSON.stringify(linked.diagnostics))
    })
    const wired = await rowPoint(page, 'n1', 'steps')
    await page.mouse.click(wired.x, wired.y)
    await expect(page.getByTestId('row-focus')).toContainText('The wire brings 37.')
    await expect(page.getByTestId('row-focus')).toContainText('Stored 24, used again when the wire is removed.')
    await expect(page.getByTestId('row-focus')).toContainText(reason)
    await expect(page.getByTestId('row-focus')).not.toContainText('How many denoising steps to run.')
    await expect(page.getByTestId('row-focus')).not.toContainText('Default')
    await expect(field(page)).toHaveCount(0)
    await expect.poll(() => value(page, 'steps')).toBe(24)
    await page.screenshot({ path: testInfo.outputPath('blocked-wire-reason.png') })
  })

  test(`a ${access} row can switch representation without changing its value`, async ({ page }, testInfo) => {
    await openSampler(page, access)
    await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'cfg', value: 9 },
    }))
    const steps = await rowPoint(page, 'n1', 'steps')
    await page.mouse.click(steps.x, steps.y)
    const focus = page.getByTestId('row-focus')
    await focus.getByRole('button', { name: /Display/ }).click()
    await expect(focus.getByRole('combobox', { name: 'Display', exact: true })).toBeFocused()
    await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'cfg', value: 10 },
    }))
    await expect(focus.getByRole('combobox', { name: 'Display', exact: true })).toBeFocused()
    await expect.poll(() => focus.locator('.dinkster-canvas-side-representation-list .dinkster-canvas-field-label').evaluate((label) => {
      const range = document.createRange()
      range.selectNodeContents(label)
      const style = getComputedStyle(label)
      return range.getBoundingClientRect().width <= label.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    })).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('blocked-representation-open.png') })
    await focus.getByRole('option', { name: 'Slider', exact: true }).click()
    await expect.poll(() => page.evaluate(() => {
      const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'n1')!
      return node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'steps')?.viewId
    })).toBe('core.slider')
    await expect.poll(() => value(page, 'steps')).toBe(20)
    await expect(field(page)).toHaveCount(0)
    await expect(focus).toContainText(access === 'readOnly' ? 'Read-only' : 'Preset controls this field')
    await page.screenshot({ path: testInfo.outputPath('blocked-representation-selected.png') })
    const trigger = focus.getByRole('button', { name: 'Display Slider', exact: true })
    await trigger.click()
    const filter = focus.getByRole('combobox', { name: 'Display', exact: true })
    await filter.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
    await expect(filter).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(filter).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(focus).toHaveCount(0)
    await expect(page.getByTestId('graph-canvas')).toBeFocused()
  })
}

for (const [draft, stored] of [['not-a-number', 7], ['150', 100]] as const) test(`Display settles ${draft} like Enter before switching`, async ({ page }) => {
  await openSampler(page)
  const point = await rowPoint(page, 'n1', 'cfg')
  await page.mouse.click(point.x, point.y)
  await field(page).fill(draft)
  await page.getByRole('button', { name: 'Display Number', exact: true }).click()
  await page.getByRole('option', { name: 'Slider', exact: true }).click()
  await expect(field(page)).toHaveCount(0)
  await expect.poll(() => value(page, 'cfg')).toBe(stored)
  await expect.poll(() => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'n1')!
    return node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'cfg')?.viewId
  })).toBe('core.slider')
  await expect.poll(() => value(page, 'steps')).toBe(20)
})

test('a selected automatic Slider explains its Number fallback and returns when the formula range is known', async ({ page }, testInfo) => {
  await openSampler(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'FormulaRange', displayName: 'Formula range', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'known', type: { kind: 'concrete', name: 'BOOLEAN' }, optional: false,
          widget: { widgetType: 'BOOLEAN', options: {}, default: true } },
        { kind: 'input', id: 'cfg', type: { kind: 'concrete', name: 'FLOAT' }, optional: false, readOnly: true,
          widget: { widgetType: 'FLOAT', options: { min: 0 }, looked: { max: { formula: '100 if known else 1 // 0' } }, default: 7 } },
      ],
    }] as never)
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'formula-range', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        n1: { id: 'n1', type: 'FormulaRange', values: { cfg: 7, known: true } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { n1: { position: { x: 100, y: 100 }, views: { cfg: 'slider' } } } } } },
    } as never, 'Formula range')
    window.__dinksterTest!.renderer!.setViewport({ x: 200, y: 150, scale: 1 })
  })
  const rowView = () => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'n1')
    return node?.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'cfg')?.viewId
  })
  await expect.poll(rowView).toBe('core.slider')
  const point = await rowPoint(page, 'n1', 'cfg')
  await page.mouse.click(point.x, point.y)
  const inspection = page.getByTestId('row-focus')
  await expect(inspection.getByRole('button', { name: 'Display Slider', exact: true })).toBeVisible()
  const setKnown = (known: boolean) => page.evaluate((known) => {
    const result = window.__dinksterTest!.app.activeTab()!.store.dispatch({ command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'n1', inputId: 'known', value: known,
    } })
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
  }, known)
  await setKnown(false)
  await expect.poll(rowView).toBe('core.number')
  await expect(inspection).toContainText('Showing Number until the range is known.')
  await expect(inspection.getByRole('button', { name: 'Display Slider', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('slider-range-unknown.png') })
  await setKnown(true)
  await expect.poll(rowView).toBe('core.slider')
  await expect(inspection).not.toContainText('Showing Number until the range is known.')
  await expect.poll(() => value(page, 'cfg')).toBe(7)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs.g0!.nodes.n1!.views!.cfg)).toBe('slider')
  await page.screenshot({ path: testInfo.outputPath('slider-range-restored.png') })
})

test('a removed pack alternative falls back without losing the saved preference and returns when available', async ({ page }) => {
  await openSampler(page)
  const point = await rowPoint(page, 'n1', 'prefix')
  await page.mouse.click(point.x, point.y)
  await page.getByRole('button', { name: 'Display Single line', exact: true }).click()
  await page.getByRole('option', { name: 'Multiline', exact: true }).click()
  const rowView = () => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'n1')!
    return node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'prefix')?.viewId
  })
  await expect.poll(rowView).toBe('core.text')
  const original = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const schema = app.backends.get()[0]!.registry.get()!.schemas.get('Sampler') as import('@dinkster/core').NodeSchema
    app.registerSchemas([{ ...schema, body: schema.body.map((item) => item.kind !== 'input' || item.id !== 'prefix' ? item : {
      ...item, widget: { ...item.widget!, representations: {
        default: 'single-line', userSwitchable: true, representations: [
          { id: 'single-line', displayName: 'Single line', widget: { widgetType: 'STRING', options: { multiline: false } } },
        ],
      } },
    }) }])
    return JSON.stringify(schema)
  })
  await expect.poll(rowView).toBe('core.line')
  await expect.poll(() => value(page, 'prefix')).toBe('Dinkster')
  const savedChoice = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs.g0!.nodes.n1!.views!.prefix)
  await expect.poll(savedChoice).toBe('multiline')
  await page.evaluate((schema) => window.__dinksterTest!.app.registerSchemas([JSON.parse(schema)]), original)
  await expect.poll(rowView).toBe('core.text')
  await expect.poll(savedChoice).toBe('multiline')
  await expect.poll(() => value(page, 'prefix')).toBe('Dinkster')
})

test('valueless editor openers omit a default fact without changing their stored data', async ({ page }, testInfo) => {
  await page.route('**/api/**', route => route.fulfill({ status: 503, json: { error: 'Offline fixture' } }))
  await page.route('/api/nodes*', route => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'opener-defaults', schemaWire: 2, graphFeatures: ['decimalInt'] }, nodes: {},
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const widget = (id: string, widgetType: string, value: unknown, tooltip?: string) => ({
      kind: 'input', id, type: { kind: 'concrete', name: widgetType }, optional: false,
      widget: { widgetType, options: {}, default: value }, ...(tooltip === undefined ? {} : { tooltip }),
    })
    app.registerSchemas([{
      type: 'Opener defaults', displayName: 'Opener defaults', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        widget('steps', 'INT', 20),
        widget('viewport', 'LOAD_3D', { camera: { fov: 35 } }, 'Inspect the 3D viewport.'),
        widget('angle', 'CAMERA_ANGLE_VIEW', 'front', 'Choose the viewing direction.'),
      ],
    }] as never)
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'opener-defaults', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        n1: { id: 'n1', type: 'Opener defaults', values: { steps: 20, viewport: { camera: { fov: 35 } }, angle: 'front' } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { n1: { position: { x: 100, y: 100 } } } } } },
    } as never, 'Opener defaults')
    window.__dinksterTest!.renderer!.setViewport({ x: 160, y: 100, scale: 1 })
  })
  const before = await page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc))
  const steps = await rowPoint(page, 'n1', 'steps')
  for (const theme of ['dark'] as const) {
    await page.mouse.click(steps.x, steps.y)
    await expect(field(page)).toBeVisible()
    await expect(page.locator('.dinkster-canvas-side-facts')).toContainText('20')
    for (const [name, help] of [['viewport', 'Inspect the 3D viewport.'], ['angle', 'Choose the viewing direction.']] as const) {
      await page.keyboard.press('Tab')
      await expect(page.getByTestId('row-focus')).toBeVisible()
      await expect(page.locator('.dinkster-canvas-side-help')).toHaveText(help)
      await expect(page.locator('.dinkster-canvas-side-facts')).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath(`opener-default-${name}-${theme}.png`) })
    }
  }
  expect(await page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc))).toBe(before)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.canUndo)).toBe(false)
})

test('a click on each other row stores the open field and opens that row', async ({ page }) => {
  await openSampler(page)
  const rows: readonly [string, string, unknown][] = [
    ['steps', '30', 30],
    ['cfg', '8.5', 8.5],
    ['prefix', 'shot', 'shot'],
    ['denoise', '0.4', 0.4],
    ['seed', '77', 77],
  ]
  let point = await rowPoint(page, 'n1', 'steps')
  await page.mouse.click(point.x, point.y)
  for (const [index, [key, typed, stored]] of rows.entries()) {
    await expect.poll(() => openLabel(page)).toBe(key)
    await page.keyboard.press('Control+a')
    await page.keyboard.type(typed)
    const next = rows[index + 1]?.[0] ?? 'notes'
    point = await rowPoint(page, 'n1', next)
    await page.mouse.click(point.x, point.y)
    await expect.poll(() => value(page, key)).toBe(stored)
  }
  await expect(page.locator('[data-editor-surface="in-node"] textarea')).toBeFocused()
  await expect(field(page)).toHaveCount(0)
})

test('number names commit and close their editor, and values reopen for typing', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('dinkster.theme', 'dark'))
  await openSampler(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const number = (id: string, widgetType: string) => ({
      kind: 'input', id, type: { kind: 'concrete', name: widgetType }, optional: false,
      widget: { widgetType, options: {}, default: 1 },
    })
    app.registerSchemas([{
      type: 'Numbers', displayName: 'Numbers', category: 'test', source: 'v3', isOutputNode: false,
      body: [number('count', 'INT'), number('amount', 'FLOAT'),
        { kind: 'row', rows: [number('x', 'INT'), number('y', 'FLOAT')] }],
    }] as never)
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'number-dismissal', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        n1: { id: 'n1', type: 'Numbers', values: { count: 5, amount: 1.5, x: 7, y: 2.5 } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { n1: { position: { x: 300, y: 150 }, width: 420 } } } } },
    } as never, 'Numbers')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 80, scale: 1 })
  })
  for (const [key, edited, retyped] of [['count', 37, 41], ['amount', 4.25, 6.75], ['x', 11, 19], ['y', 3.75, 8.25]] as const) {
    const pointHandle = await page.waitForFunction((key) => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((item) => item.id === 'n1')
      const row = node?.layout.rows.find((item) => item.kind === 'widget' && item.inputId === key) as
        { inset: number; width?: number; y: number; height: number } | undefined
      if (node === undefined || row === undefined) return undefined
      const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      const viewport = renderer.getViewport()
      return {
        x: canvas.left + (node.x + row.inset + (row.width ?? node.layout.width - row.inset * 2) / 2) * viewport.scale + viewport.x,
        y: canvas.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y,
      }
    }, key)
    const point = (await pointHandle.jsonValue())!
    await page.mouse.click(point.x, point.y)
    await expect(field(page)).toBeFocused()
    await page.keyboard.press('Control+a')
    await page.keyboard.type(String(edited))
    await page.screenshot({ path: testInfo.outputPath(`${key}-editing.png`) })
    const name = await page.locator('.widget-in-row-field .dinkster-canvas-field-label').boundingBox()
    expect(name).not.toBeNull()
    await page.mouse.click(name!.x + name!.width / 2, name!.y + name!.height / 2)
    await page.screenshot({ path: testInfo.outputPath(`${key}-name-click.png`) })
    await expect(field(page)).toHaveCount(0)
    await expect.poll(() => value(page, key)).toBe(edited)
    await page.mouse.click(point.x, point.y)
    await expect(field(page)).toBeFocused()
    await expect(field(page)).toHaveValue(String(edited))
    await page.keyboard.press('Control+a')
    await page.keyboard.type(String(retyped))
    await page.keyboard.press('Enter')
    await expect(field(page)).toHaveCount(0)
    await expect.poll(() => value(page, key)).toBe(retyped)
  }
})

test('opening cells on a shared line never joins a side part across another cell', async ({ page }, testInfo) => {
  await openSampler(page)
  await page.setViewportSize({ width: 1800, height: 900 })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'Offset', displayName: 'Offset', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'row', rows: ['x', 'y', 'z'].map((id, index) => ({
        kind: 'input', id, type: { kind: 'concrete', name: 'INT' }, optional: false,
        tooltip: `${id} offset`, widget: { widgetType: 'INT', options: {}, default: [8, 12, 24][index] },
      })) }],
    }] as never)
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'shared-line', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        n1: { id: 'n1', type: 'Offset', values: { x: 8, y: 12, z: 24 } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { n1: { position: { x: 400, y: 100 }, width: 420 } } } } },
    } as never, 'Shared line')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 80, scale: 1 })
  })
  for (const [id, stored] of [['y', 12], ['z', 24], ['x', 8]] as const) {
    const pointHandle = await page.waitForFunction((id) => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((item) => item.id === 'n1')
      const row = node?.layout.rows.find((item) => item.kind === 'widget' && item.inputId === id) as
        { inset: number; width?: number; y: number; height: number } | undefined
      if (node === undefined || row === undefined) return undefined
      const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      const viewport = renderer.getViewport()
      return {
        x: canvas.left + (node.x + row.inset + (row.width ?? node.layout.width - row.inset * 2) / 2) * viewport.scale + viewport.x,
        y: canvas.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y,
      }
    }, id)
    const point = (await pointHandle.jsonValue())!
    await page.mouse.click(point.x, point.y)
    await expect(page.getByTestId('canvas-row-field')).toHaveAttribute('data-place', 'right')
    await expect(field(page)).toHaveValue(String(stored))
    await page.screenshot({ path: testInfo.outputPath(`shared-line-${id}.png`) })
    await page.keyboard.press('Escape')
    await expect(field(page)).toHaveCount(0)
    await expect.poll(() => value(page, id)).toBe(stored)
  }
})

async function openResize(page: Page, readOnly = false): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('dinkster.theme', 'dark'))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.waitForFunction(() => window.__dinksterTest!.app.backends.get()[0]?.registry.get()?.schemas.has('dinkster.image.resize'))
  await page.evaluate(async (readOnly) => {
    const app = window.__dinksterTest!.app
    if (readOnly) {
      const schema = app.backends.get()[0]!.registry.get()!.schemas.get('dinkster.image.resize') as import('@dinkster/core').NodeSchema
      app.registerSchemas([{ ...schema, body: schema.body.map((item) => item.kind !== 'choice' || item.id !== 'to' ? item : {
        ...item, options: item.options.map((option) => option.key !== 'size' ? option : {
          ...option, rows: option.rows.map((row) => row.kind === 'input' && row.id === 'width' ? { ...row, readOnly: true } : row),
        }),
      }) }])
    }
    const errors = await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'resize-facts', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Resize', nodes: {
        resize: { id: 'resize', type: 'dinkster.image.resize', values: { 'to.width': 0, 'to.height': 512 } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { resize: { position: { x: 140, y: 100 }, size: { width: 260, height: 0 } } } } } },
    } as never, 'Resize facts')
    if (errors.length) throw new Error(JSON.stringify(errors))
    app.dock.setOpen('right', false)
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  }, readOnly)
}

test('validation facts stay outside Resize without moving its controls or canvas', async ({ page }, testInfo) => {
  await openResize(page)
  const width = await rowPoint(page, 'resize', 'to.width')
  const closedHeight = await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'resize')!.layout.height)
  await page.mouse.click(width.x, width.y)
  const input = field(page)
  await input.fill('1024')
  const side = page.locator('.widget-in-row-field .dinkster-canvas-field-side')
  await expect(side).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  const geometry = () => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((node) => node.id === 'resize')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = renderer.getViewport()
    const box = document.querySelector('.widget-in-row-field .dinkster-canvas-field-side')!.getBoundingClientRect()
    return {
      height: node.layout.height,
      sideHeight: box.height,
      gap: box.left - (canvas.left + viewport.x + (node.x + node.layout.width) * viewport.scale),
      covered: node.layout.rows.filter((row) => {
        if (row.kind !== 'widget' || row.inputId === 'to.width') return false
        const x = canvas.left + viewport.x + (node.x + (row.inset ?? 0)) * viewport.scale
        const y = canvas.top + viewport.y + (node.y + row.y) * viewport.scale
        const width = renderer.widgetContentWidth(node, row)
        return box.left < x + width * viewport.scale && box.right > x &&
          box.top < y + row.height * viewport.scale && box.bottom > y
      }).map((row) => row.kind === 'widget' ? row.inputId : ''),
    }
  })
  await expect.poll(async () => (await geometry()).covered).toEqual([])
  const before = await geometry()
  expect(before.height).toBe(closedHeight)
  expect(before.gap).toBeCloseTo(6, 0)
  await page.screenshot({ path: testInfo.outputPath('facts-outside-1024.png') })
  await input.fill('123456789012345678901234567890')
  await expect(side.locator('.dinkster-canvas-side-problem')).toContainText('Above 65536.')
  await expect.poll(async () => (await geometry()).covered).toEqual([])
  const after = await geometry()
  expect(after.sideHeight).toBeGreaterThan(before.sideHeight)
  expect(after.height).toBe(closedHeight)
  await expect(input).toHaveValue('123456789012345678901234567890')
  await page.screenshot({ path: testInfo.outputPath('facts-outside-long.png') })
  for (const viewport of [{ x: 60, y: 40, scale: 0.75 }, { x: 20, y: 20, scale: 1.5 }, { x: 60, y: 600, scale: 0.75 }, { x: 0, y: 0, scale: 1 }]) {
    await page.evaluate((viewport) => window.__dinksterTest!.renderer!.setViewport(viewport), viewport)
    await expect(page.getByTestId('canvas-row-field')).toHaveAttribute('data-place', 'right')
    await expect.poll(async () => (await geometry()).covered).toEqual([])
    await expect(input).toHaveValue('123456789012345678901234567890')
    expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getViewport())).toEqual(viewport)
    if (viewport.y === 600) await page.screenshot({ path: testInfo.outputPath('facts-outside-near-bottom.png') })
  }
  await input.fill('1024')
  await expect.poll(async () => (await geometry()).height).toBe(before.height)
  await expect.poll(async () => (await geometry()).covered).toEqual([])
  await page.keyboard.press('Escape')
  await expect(input).toHaveCount(0)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.resize!.values['to.width'])).toBe(0)
  const ordinary = await rowPoint(page, 'resize', 'multiple')
  await page.mouse.click(ordinary.x, ordinary.y)
  await expect(input).toHaveAttribute('aria-label', 'multiple of')
  await expect.poll(async () => (await geometry()).covered).toEqual([])
  expect((await geometry()).height).toBe(closedHeight)
  await page.screenshot({ path: testInfo.outputPath('facts-outside-ordinary.png') })
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((node) => node.id === 'resize')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!
    renderer.setViewport({ x: canvas.clientWidth - node.x - node.layout.width - 4, y: 0, scale: 1 })
  })
  const edge = await rowPoint(page, 'resize', 'to.width')
  await page.mouse.click(edge.x, edge.y)
  await input.fill('123456789012345678901234567890')
  await expect(side).toHaveAttribute('data-place', 'left')
  await expect.poll(async () => (await geometry()).covered).toEqual([])
  expect((await geometry()).height).toBe(closedHeight)
  await page.screenshot({ path: testInfo.outputPath('facts-outside-right-edge.png') })
})

test('facts with no side room stay full-sized above their field, or below at the window top', async ({ page }, testInfo) => {
  await openResize(page)
  const point = await rowPoint(page, 'resize', 'to.width')
  await page.mouse.click(point.x, point.y)
  await field(page).fill('1024')
  const side = page.locator('.widget-in-row-field .dinkster-canvas-field-side')
  await expect(side).toHaveAttribute('data-place', 'right')
  const fullWidth = (await side.boundingBox())!.width
  const height = await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'resize')!.layout.height)
  await page.setViewportSize({ width: 430, height: 900 })
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: -110, y: 100, scale: 1 }))
  const geometry = () => page.evaluate(() => {
    const root = document.querySelector('.widget-in-row-field')!
    return {
      field: root.querySelector('.dinkster-canvas-field-row')!.getBoundingClientRect().toJSON(),
      side: root.querySelector('.dinkster-canvas-field-side')!.getBoundingClientRect().toJSON(),
      canvas: document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect().toJSON(),
    }
  })
  await expect(side).toHaveAttribute('data-place', 'above-field')
  await expect.poll(async () => { const box = await geometry(); return box.field.top - box.side.bottom }).toBe(6)
  await field(page).fill('123456789012345678901234567890')
  await expect(side.locator('.dinkster-canvas-side-problem')).toContainText('Above 65536.')
  await expect.poll(async () => { const box = await geometry(); return box.field.top - box.side.bottom }).toBe(6)
  await page.screenshot({ path: testInfo.outputPath('facts-no-side-room-above-dark.png') })
  for (const nearTop of [false, true]) {
    if (nearTop) {
      await page.evaluate(() => {
        const renderer = window.__dinksterTest!.renderer!
        const node = renderer.getScene().nodes.find((node) => node.id === 'resize')!
        const row = node.layout.rows.find((row) => row.kind === 'widget' && row.inputId === 'to.width')!
        renderer.setViewport({ x: -110, y: 4 - node.y - row.y, scale: 1 })
      })
      await expect(side).toHaveAttribute('data-place', 'below-field')
      await expect.poll(async () => { const box = await geometry(); return box.side.top - box.field.bottom }).toBe(6)
      await page.screenshot({ path: testInfo.outputPath('facts-no-side-room-top-dark.png') })
    }
    const box = await geometry()
    expect(box.side.width).toBe(fullWidth)
    expect(box.side.left).toBeGreaterThanOrEqual(box.canvas.left)
    expect(box.side.right).toBeLessThanOrEqual(box.canvas.right)
    expect(box.side.top).toBeGreaterThanOrEqual(box.canvas.top)
    expect(box.side.bottom).toBeLessThanOrEqual(box.canvas.bottom)
    expect(await side.evaluate((element) => element.scrollHeight)).toBe(await side.evaluate((element) => element.clientHeight))
    expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'resize')!.layout.height)).toBe(height)
  }
  await page.keyboard.press('Escape')
})

test('read-only Resize facts stay outside without moving its controls', async ({ page }, testInfo) => {
  await openResize(page, true)
  const width = await rowPoint(page, 'resize', 'to.width')
  const closedHeight = await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'resize')!.layout.height)
  await page.mouse.click(width.x, width.y)
  const inspection = page.getByTestId('row-focus')
  await expect(inspection).toContainText('Read-only')
  await expect(field(page)).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((node) => node.id === 'resize')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = renderer.getViewport()
    const box = document.querySelector('.widget-row-focus .dinkster-canvas-field-side')!.getBoundingClientRect()
    return node.layout.rows.filter((row) => {
      if (row.kind !== 'widget' || row.inputId === 'to.width') return false
      const x = canvas.left + viewport.x + (node.x + (row.inset ?? 0)) * viewport.scale
      const y = canvas.top + viewport.y + (node.y + row.y) * viewport.scale
      return box.left < x + renderer.widgetContentWidth(node, row) * viewport.scale && box.right > x &&
        box.top < y + row.height * viewport.scale && box.bottom > y
    }).map((row) => row.inputId)
  })).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'resize')!.layout.height)).toBe(closedHeight)
  await page.screenshot({ path: testInfo.outputPath('resize-read-only-facts.png') })
  await page.keyboard.press('Escape')
  await expect(inspection).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'resize')!.layout.height)).toBe(closedHeight)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.resize!.values['to.width'])).toBe(0)
})

test('past a limit the facts say what Enter stores and switch sides at the right edge', async ({ page }) => {
  await openSampler(page)
  const steps = await rowPoint(page, 'n1', 'steps')
  await page.mouse.click(steps.x, steps.y)
  await page.keyboard.press('Control+a')
  await page.keyboard.type('20000')
  await expect(page.locator('.widget-in-row-field .dinkster-canvas-side-problem')).toContainText('10000')
  await page.keyboard.press('Enter')
  await expect.poll(() => value(page, 'steps')).toBe(10000)
  await expect(field(page)).toHaveCount(0)
  // Pan and zoom with the field open: it stays on its row.
  await page.mouse.click(steps.x, steps.y)
  // The row locates the field, but its controls stay at screen size.
  for (const viewport of [{ x: 260, y: 180, scale: 1.5 }, { x: 120, y: 90, scale: 0.75 }]) {
    await page.evaluate((next) => window.__dinksterTest!.renderer!.setViewport(next), viewport)
    const row = await page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((item) => item.id === 'n1')!
      const steps = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'steps')! as
        { y: number; height: number; inset: number; width?: number }
      const inset = (renderer as unknown as { getDesignTokens(): { rowGeometry: { fieldInsetY: number } } })
        .getDesignTokens().rowGeometry.fieldInsetY
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      const { x, y, scale } = renderer.getViewport()
      const width = steps.width ?? node.layout.width - steps.inset * 2
      // The canvas is drawn on whole pixels from its rounded page position,
      // so its row is there, not at the element's fractional position.
      return {
        left: Math.round(rect.left) + (node.x + steps.inset) * scale + x,
        top: Math.round(rect.top) + (node.y + steps.y + inset) * scale + y,
        width: width * scale,
        height: (steps.height - inset * 2) * scale,
      }
    })
    await expect.poll(async () => {
      const box = (await page.locator('.widget-in-row-field .dinkster-canvas-field-row').boundingBox())!
      return Math.abs(box.x + 1 - row.left) <= 0.5 && Math.abs(box.y + 1 - row.top) <= 0.5
    }).toBe(true)
  }
  await expect(field(page)).toBeFocused()
  await page.keyboard.press('Escape')
  // The facts switch to the left against the canvas's right edge.
  const width = await page.evaluate(() => document.querySelector('[data-testid=graph-canvas]')!.clientWidth)
  await page.evaluate((w) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'n1')!
    window.__dinksterTest!.renderer!.setViewport({ x: w - node.x - node.layout.width - 4, y: 150, scale: 1 })
  }, width)
  const edge = await rowPoint(page, 'n1', 'steps')
  await page.mouse.click(edge.x, edge.y)
  await expect(page.getByTestId('canvas-row-field')).toHaveAttribute('data-place', 'left')
})

test('Tab stores and moves between field rows; Ctrl+Enter stores and runs', async ({ page }) => {
  await openSampler(page)
  await page.evaluate(() => {
    const result = window.__dinksterTest!.app.activeTab()!.store.dispatch({ command: 'node.add', params: {
      graphId: 'g0', type: 'Sampler', position: { x: 550, y: 100 },
    } })
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(2)
  const canUndo = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.canUndo)
  const steps = await rowPoint(page, 'n1', 'steps')
  const title = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'n1')!
    const viewport = window.__dinksterTest!.renderer!.getViewport()
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: rect.top + (node.y + 12) * viewport.scale + viewport.y }
  })
  await page.mouse.click(title.x, title.y)
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('steps')
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '1')
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
  expect(await canUndo()).toBe(false)
  // Criterion 4: Tab through every row without typing; nothing to undo.
  await page.mouse.click(steps.x, steps.y)
  expect(await openLabel(page)).toBe('steps')
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('cfg')
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('prefix')
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('denoise')
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('seed')
  await page.keyboard.press('Tab')
  await expect(page.locator('[data-editor-surface="in-node"] textarea')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('steps')
  await page.keyboard.press('Shift+Tab')
  await expect(page.locator('[data-editor-surface="in-node"] textarea')).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect.poll(() => openLabel(page)).toBe('seed')
  await page.keyboard.press('Escape')
  expect(await canUndo()).toBe(false)
  // Criterion 3: 6*8 then Tab stores 48 and opens the next row.
  await page.mouse.click(steps.x, steps.y)
  await page.keyboard.press('Control+a')
  await page.keyboard.type('6*8')
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('cfg')
  expect(await value(page, 'steps')).toBe(48)
  // Text: Tab stores the typed text.
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('prefix')
  await page.keyboard.press('Control+a')
  await page.keyboard.type('shot')
  await page.keyboard.press('Shift+Tab')
  await expect.poll(() => openLabel(page)).toBe('cfg')
  await page.keyboard.press('Shift+Tab')
  await expect.poll(() => openLabel(page)).toBe('steps')
  expect(await value(page, 'prefix')).toBe('shot')
  // Criterion 10: Ctrl+Enter stores, then queues.
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as { queue: (tab: unknown) => Promise<void> }
    ;(window as unknown as { queuedSteps?: unknown }).queuedSteps = 'not run'
    app.queue = async () => { (window as unknown as { queuedSteps?: unknown }).queuedSteps = window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n1!.values.steps }
  })
  await page.keyboard.press('Control+a')
  await page.keyboard.type('12')
  await page.keyboard.press('Control+Enter')
  await expect(page.locator('.widget-in-row-field input')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => (window as unknown as { queuedSteps?: unknown }).queuedSteps)).toBe(12)
})

test('a draft survives a document change such as a finishing run', async ({ page }) => {
  await openSampler(page)
  const steps = await rowPoint(page, 'n1', 'steps')
  await page.mouse.click(steps.x, steps.y)
  await page.keyboard.press('Control+a')
  await page.keyboard.type('33')
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'cfg', value: 9 } })
  })
  await expect.poll(() => value(page, 'cfg')).toBe(9)
  await expect(page.getByRole('textbox', { name: 'steps', exact: true })).toHaveValue('33')
  await page.keyboard.press('Enter')
  await expect.poll(() => value(page, 'steps')).toBe(33)
  // Its own value changed by something else closes the field.
  await page.mouse.click(steps.x, steps.y)
  await page.keyboard.press('Control+a')
  await page.keyboard.type('44')
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'steps', value: 55 } })
  })
  await expect(page.getByRole('textbox', { name: 'steps', exact: true })).toHaveCount(0)
  expect(await value(page, 'steps')).toBe(55)
})

test('automatic: typing the value in use fixes the field; leaving a fixed empty text unchanged stores nothing', async ({ page }) => {
  await openSampler(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const widget = (id: string, widgetType: string, defaultValue: unknown, formula: string) => ({
      kind: 'input', id, type: { kind: 'concrete', name: widgetType }, optional: false,
      widget: { widgetType, options: {}, default: defaultValue }, automatic: { formula },
    })
    app.registerSchemas([{
      type: 'Automatic', displayName: 'Automatic', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'rate', type: { kind: 'concrete', name: 'INT' }, optional: false, widget: { widgetType: 'INT', options: {}, default: 12 } },
        widget('frames', 'INT', 1, 'rate * 2'),
        widget('caption', 'STRING', 'none', '"auto caption"'),
      ],
    }] as never)
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'automatic', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        n1: { id: 'n1', type: 'Automatic', values: { rate: 12, caption: '' } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { n1: { position: { x: 100, y: 100 } } } } } },
    } as never, 'Automatic')
    window.__dinksterTest!.renderer!.setViewport({ x: 200, y: 150, scale: 1 })
  })
  const frames = await rowPoint(page, 'n1', 'frames')
  await page.mouse.click(frames.x, frames.y)
  await expect(field(page)).toHaveValue('')
  await expect(field(page)).toHaveAttribute('placeholder', '24')
  await page.keyboard.type('24')
  await page.keyboard.press('Enter')
  await expect.poll(() => value(page, 'frames')).toBe(24)
  // A text field that stores '' is fixed; opening and leaving it changes nothing.
  const revision = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)
  const before = await revision()
  const caption = await rowPoint(page, 'n1', 'caption')
  await page.mouse.click(caption.x, caption.y)
  await expect.poll(() => openLabel(page)).toBe('caption')
  await page.mouse.click(caption.x + 400, caption.y + 200)
  await expect(field(page)).toHaveCount(0)
  expect(await value(page, 'caption')).toBe('')
  expect(await revision()).toBe(before)
})

test('an automatic field retries its retained lookup without fixing the value or closing the editor', async ({ page }) => {
  let fail = false
  await page.route('**/api/lookups', (route) => fail
    ? route.fulfill({ status: 500, json: { error: { code: 'lookup-failed', message: 'Refresh failed' } } })
    : route.continue())
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.backends.get()[0]!.registry.get()!.schemas.has('dev.automatic.lookup_rate'))).toBe(true)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'automatic-retry', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        n1: { id: 'n1', type: 'dev.automatic.lookup_rate', values: { rate: 104, delay: 0 } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { n1: { position: { x: 100, y: 100 } } } } } },
    } as never, 'Automatic retry')
    window.__dinksterTest!.renderer!.setViewport({ x: 20, y: 20, scale: 1 })
  })
  const point = await rowPoint(page, 'n1', 'frame_rate')
  await page.mouse.click(point.x, point.y)
  await expect(field(page)).toHaveValue('')
  await expect(field(page)).toHaveAttribute('placeholder', '26')
  const before = await page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc))
  fail = true
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.backends.get()[0]!.lookups.request({
      function: 'dinkster_nodes_dev.automatic.dev_source_rate', args: [104, 0], nodeType: 'dev.automatic.lookup_rate',
      node: JSON.stringify([app.activeTab()!.id, 'g0', [], 'n1']),
    }, { refresh: true })
  })
  const warning = page.getByRole('alert').filter({ hasText: 'Could not refresh' })
  await expect(warning).toBeVisible()
  await expect(field(page)).toHaveAttribute('placeholder', '26')
  fail = false
  const answer = page.waitForResponse((response) => response.url().endsWith('/api/lookups') && response.request().method() === 'POST' && response.ok())
  const retry = warning.getByRole('button', { name: 'Retry', exact: true })
  await expect(retry).toHaveText('Retry')
  await retry.click()
  await answer
  await expect(warning).toHaveCount(0)
  await expect(field(page)).toBeVisible()
  await expect(field(page)).toHaveValue('')
  await expect(field(page)).toHaveAttribute('placeholder', '26')
  expect(await page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc))).toBe(before)
})

test('slider: a drag puts the value under the pointer; Escape in the open field keeps it', async ({ page }) => {
  await openSampler(page)
  const at = (fraction: number) => rowPoint(page, 'n1', 'denoise', fraction)
  const mid = await at(0.5)
  // The row spans the node minus its insets; aim inside it.
  const left = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'n1')!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'denoise')! as { inset: number; width?: number }
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = window.__dinksterTest!.renderer!.getViewport()
    const width = row.width ?? node.layout.width - row.inset * 2
    return { x: rect.left + (node.x + row.inset) * viewport.scale + viewport.x, width: width * viewport.scale }
  })
  await page.mouse.move(mid.x, mid.y)
  await page.mouse.down()
  await page.mouse.move(left.x + left.width * 0.8, mid.y, { steps: 6 })
  await page.mouse.up()
  await expect.poll(() => value(page, 'denoise')).toBe(0.8)
  await page.mouse.click(mid.x, mid.y)
  await expect(page.getByRole('textbox', { name: 'denoise', exact: true })).toBeVisible()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('0.25')
  await page.keyboard.press('Escape')
  expect(await value(page, 'denoise')).toBe(0.8)
})

test('seed: the mode box sets the after-run mode; new seed fills the field', async ({ page }) => {
  await openSampler(page)
  const controller = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n1!.controllers?.seed)
  // A click on the right end of a closed seed row opens the field, not the old controller menu.
  const end = await rowPoint(page, 'n1', 'seed', 0.72)
  await page.mouse.click(end.x, end.y)
  await expect(page.getByRole('textbox', { name: 'seed', exact: true })).toBeVisible()
  await expect(page.getByRole('group', { name: 'After each run' })).toBeVisible()
  await page.getByRole('button', { name: 'fixed', exact: true }).click()
  await expect.poll(controller).toBe('fixed')
  await expect(page.getByRole('textbox', { name: 'seed', exact: true })).toBeFocused()
  await expect(page.getByRole('button', { name: 'fixed', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'new seed' }).click()
  const typed = await page.getByRole('textbox', { name: 'seed', exact: true }).inputValue()
  expect(typed).not.toBe('1234')
  await page.keyboard.press('Enter')
  await expect.poll(() => value(page, 'seed')).toBe(Number(typed))
})

test('seed mode controls stay still and accept the first pointer click on either side', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('dinkster.theme', 'dark'))
  await openSampler(page)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .find((node) => node.id === 'n1')?.layout.rows
    .some((row) => row.kind === 'widget' && row.inputId === 'seed'))).toBe(true)
  for (const place of ['left', 'right'] as const) {
    await page.evaluate((place) => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((item) => item.id === 'n1')!
      const canvas = document.querySelector('[data-testid=graph-canvas]')!
      renderer.setViewport({ x: place === 'left' ? canvas.clientWidth - node.x - node.layout.width - 4 : 40, y: 40, scale: 1 })
    }, place)
    // Capture the first layout, before the opening width is fixed on the next frame.
    const opening = page.evaluate(() => new Promise<{ side: DOMRect; group: DOMRect }>((resolve) => {
      const observer = new MutationObserver(() => {
        const side = document.querySelector('.widget-in-row-field .dinkster-canvas-field-side')
        const group = side?.querySelector('[role="group"]')
        if (!side || !group) return
        observer.disconnect()
        resolve({ side: side.getBoundingClientRect().toJSON(), group: group.getBoundingClientRect().toJSON() })
      })
      observer.observe(document.body, { childList: true, subtree: true })
    }))
    const seed = await rowPoint(page, 'n1', 'seed')
    await page.mouse.click(seed.x, seed.y)
    const side = page.locator('.widget-in-row-field .dinkster-canvas-field-side')
    await expect(side).toHaveAttribute('data-place', place)
    const group = page.getByRole('group', { name: 'After each run' })
    const opened = await opening
    const { x, y, width, height } = opened.group
    const original = { x, y, width, height }
    const part = { x: opened.side.x, y: opened.side.y, width: opened.side.width, height: opened.side.height }
    for (const mode of ['fixed', 'increment', 'decrement', 'randomize']) {
      const button = group.getByRole('button', { name: mode, exact: true })
      const box = (await button.boundingBox())!
      // Use the first position seen, not a locator click that can chase a moving target.
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await expect(side.locator('.dinkster-canvas-side-current')).toContainText(`${mode}:`)
      expect(await group.boundingBox()).toEqual(original)
      expect(await side.boundingBox()).toEqual(part)
      await page.mouse.down()
      await page.mouse.up()
      await expect(button).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n1!.controllers?.seed)).toBe(mode)
    }
    const input = page.getByRole('textbox', { name: 'seed', exact: true })
    await input.fill('not-a-number-with-a-long-unbroken-run-that-must-not-widen-the-part')
    await expect(side.getByRole('alert')).toBeVisible()
    await expect.poll(() => group.boundingBox()).toEqual(original)
    const problemPart = (await side.boundingBox())!
    expect(problemPart.width).toBe(part!.width)
    expect(problemPart.y).toBe(part!.y)
    await input.fill('1234')
    await expect(side.getByRole('alert')).toHaveCount(0)
    await expect.poll(() => group.boundingBox()).toEqual(original)
    expect(await side.boundingBox()).toEqual(part)
    await page.keyboard.press('Escape')
  }
})

test('text keeps its suggestion list: first Tab picks, next Tab moves; Escape closes only the list', async ({ page }) => {
  await openSampler(page)
  await page.evaluate(() => {
    const registry = (window.__dinksterTest!.app as unknown as { textEditorExtensionRegistry: { register(extension: unknown): unknown } }).textEditorExtensionRegistry
    registry.register({
      id: 'test.inrow', supports: () => true,
      complete: (request: { text: string }) => request.text === 'sho'
        ? [{ id: 'one', label: 'shotgun', replacement: { start: 0, end: 3, text: 'shotgun' } }] : [],
    })
  })
  const prefix = await rowPoint(page, 'n1', 'prefix')
  await page.mouse.click(prefix.x, prefix.y)
  const field = page.getByRole('textbox', { name: 'prefix', exact: true })
  await page.keyboard.press('Control+a')
  await page.keyboard.type('sho')
  await expect(page.getByTestId('suggestion-surface')).toBeVisible()
  await expect(field).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('suggestion-surface')).toHaveCount(0)
  await expect(field).toHaveValue('sho')
  await page.keyboard.press('Backspace')
  await page.keyboard.type('o')
  await expect(page.getByTestId('suggestion-surface')).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(field).toHaveValue('shotgun')
  await expect(page.getByTestId('suggestion-surface')).toHaveCount(0)
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('denoise')
  expect(await value(page, 'prefix')).toBe('shotgun')
})

test('line break, default link, and Tab brings a hidden row into view', async ({ page }) => {
  await openSampler(page)
  // The default link stores the default.
  const steps = await rowPoint(page, 'n1', 'steps')
  await page.mouse.click(steps.x, steps.y)
  await page.keyboard.press('Control+a')
  await page.keyboard.type('48')
  await page.keyboard.press('Enter')
  await expect.poll(() => value(page, 'steps')).toBe(48)
  await page.mouse.click(steps.x, steps.y)
  await page.locator('.dinkster-canvas-side-link', { hasText: '20' }).click()
  await expect.poll(() => value(page, 'steps')).toBe(20)
  await expect(page.locator('.widget-in-row-field input')).toHaveCount(0)
  // A single-line row retains its line breaks in a one-row textarea.
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n1', inputId: 'prefix', value: 'a\nb' } })
  })
  const prefix = await rowPoint(page, 'n1', 'prefix')
  await page.mouse.click(prefix.x, prefix.y)
  await expect(page.locator('[data-editor-surface="in-row"] textarea')).toHaveValue('a\nb')
  await expect(page.locator('.widget-in-row-field input')).toHaveCount(0)
  await page.keyboard.press('Escape')
  // Tab onto a row below the canvas edge pans just enough.
  const canvasHeight = await page.evaluate(() => document.querySelector('[data-testid=graph-canvas]')!.clientHeight)
  await page.evaluate((h) => window.__dinksterTest!.renderer!.setViewport({ x: 200, y: h - 100 - 140, scale: 1 }), canvasHeight)
  const cfg = await rowPoint(page, 'n1', 'cfg')
  await page.mouse.click(cfg.x, cfg.y)
  await page.keyboard.press('Tab')
  await expect(page.locator('[data-editor-surface="in-row"] textarea')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('denoise')
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('seed')
  const seedBottom = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'n1')!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === 'seed')!
    const viewport = window.__dinksterTest!.renderer!.getViewport()
    return (node.y + row.y + row.height) * viewport.scale + viewport.y
  })
  expect(seedBottom).toBeLessThanOrEqual(canvasHeight + 0.5)
  expect(seedBottom).toBeGreaterThan(canvasHeight - 2)
})

test('multiline box: Tab stores and moves on; Ctrl+Enter stores then runs', async ({ page }) => {
  await openSampler(page)
  const notes = await rowPoint(page, 'n1', 'notes')
  await page.mouse.click(notes.x, notes.y)
  const box = page.locator('[data-editor-surface="in-node"] textarea')
  await expect(box).toBeFocused()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('second')
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('steps')
  expect(await value(page, 'notes')).toBe('second')
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as { queue: (tab: unknown) => Promise<void> }
    app.queue = async () => { (window as unknown as { queuedNotes?: unknown }).queuedNotes = window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n1!.values.notes }
  })
  await page.mouse.click(notes.x, notes.y)
  await page.keyboard.press('Control+a')
  await page.keyboard.type('third')
  await page.keyboard.press('Control+Enter')
  await expect.poll(() => page.evaluate(() => (window as unknown as { queuedNotes?: unknown }).queuedNotes)).toBe('third')
})

async function openMixed(page: Page, buttons = false, hostDisabled?: 'unknown' | 'wired'): Promise<void> {
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'inrow-mixed', schemaWire: 2, graphFeatures: ['decimalInt'] }, nodes: {},
  } }))
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async ({ buttons, hostDisabled }) => {
    const widget = (id: string, widgetType: string, defaultValue: unknown, options: Record<string, unknown> = {}) => ({
      kind: 'input', id, type: { kind: 'concrete', name: widgetType }, optional: false,
      widget: { widgetType, options, default: defaultValue },
    })
    window.__dinksterTest!.app.registerSchemas([{
      type: 'Mixed', displayName: 'Mixed', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { ...widget('steps', 'INT', 20, { min: 1, max: 10000, step: 1 }), tooltip: 'How many denoising steps to run.' },
        ...(buttons ? [
          { kind: 'button', id: 'increment', label: hostDisabled === 'wired' ? 'Set steps' : 'Add a step', steps: [{ step: 'set', field: 'steps', value: hostDisabled === 'wired' ? { value: 99 } : { formula: 'steps + 1' } }] },
          { kind: 'button', id: 'disabled', label: 'Use preset', enabled: false, disabledReason: 'Choose a preset before using this button.', steps: [{ step: 'set', field: 'steps', value: { value: 99 } }] },
          { kind: 'button', id: 'working', label: 'Prepare', steps: [
            { step: 'set', field: 'steps', value: { value: 88 } },
            { step: 'call', function: 'test.prepare', args: [], writes: ['prefix'] },
          ] },
        ] : []),
        { ...widget('enabled', 'BOOLEAN', true), tooltip: 'Turn the pass on or off.' },
        widget('sampler', 'COMBO', 'euler', { options: ['euler', 'dpmpp_2m', 'uni_pc'] }),
        widget('prefix', 'STRING', 'Dinkster'),
        ...(buttons ? [{ kind: 'button', id: 'ask', label: 'Choose pass', steps: [
          { step: 'ask', title: 'Choose pass settings', rows: [
            { id: 'enabled_pass', type: { kind: 'concrete', types: ['BOOLEAN'] }, required: true, default: true },
            { id: 'start', type: { kind: 'concrete', types: ['FLOAT'] }, required: true, default: 0 },
            { id: 'end', type: { kind: 'concrete', types: ['FLOAT'] }, required: true, default: 1 },
            { id: 'count', type: { kind: 'concrete', types: ['INT'] }, required: true, default: 5, widget: { type: 'NUMBER', min: 1 } },
          ] },
          { step: 'set', field: 'enabled', value: { formula: 'enabled_pass' } },
          { step: 'set', field: 'steps', value: { formula: 'count' } },
        ] }] : []),
        ...(hostDisabled === 'unknown' ? [
          widget('incoming', 'INT', 7),
          { kind: 'button', id: 'needs_input', label: 'Needs input', steps: [{ step: 'call', function: 'test.prepare', args: ['incoming'], writes: ['prefix'] }] },
        ] : []),
      ],
    }] as never)
    if (hostDisabled !== undefined) window.__dinksterTest!.app.registerSchemas([{
      type: 'UnknownSource', displayName: 'Unknown source', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'value', type: { kind: 'concrete', name: 'INT' } }],
    }] as never)
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'inrow-mixed', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        n1: { id: 'n1', type: 'Mixed', values: { steps: 20, enabled: true, sampler: 'euler', prefix: 'Dinkster' } },
        ...(hostDisabled === undefined ? {} : { source: { id: 'source', type: 'UnknownSource', values: {} } }),
      }, links: hostDisabled === undefined ? {} : {
        wired: { id: 'wired', from: { node: 'source', port: 'value' }, to: { node: 'n1', port: hostDisabled === 'unknown' ? 'incoming' : 'steps' } },
      }, nets: {}, reroutes: {}, nextOrdinal: 3 } },
      view: { graphs: { g0: { nodes: { n1: { position: { x: 100, y: 100 } } } } } },
    } as never, 'Mixed')
    window.__dinksterTest!.renderer!.setViewport({ x: 200, y: 150, scale: 1 })
  }, { buttons, hostDisabled })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .some((node) => node.id === 'n1' && node.layout.title === 'Mixed'))).toBe(true)
}

test('node buttons keep entered availability and edits when opened in place', async ({ page }, testInfo) => {
  for (const wired of [false, true]) for (const view of ['entered', 'open'] as const) {
    await openMixed(page, true, wired ? 'wired' : undefined)
    await page.evaluate(async (view) => {
      const app = window.__dinksterTest!.app
      const doc = structuredClone(app.activeTab()!.store.doc)
      const body = { ...doc.graphs.g0!, id: 'body', name: 'Button tools', boundary: { body: [] } }
      doc.graphs = {
        body,
        g0: { id: 'g0', name: 'Root', nodes: { box: { id: 'box', type: '#body', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 },
      } as never
      doc.view.graphs = {
        g0: { nodes: { box: { position: { x: 40, y: 40 }, frame: { open: true } } } },
        body: { nodes: { n1: { position: { x: 40, y: 40 } } } },
      } as never
      await app.openDocument(doc, 'Button tools')
      if (view === 'entered') {
        app.activeTab()!.graphStack.set(['g0', 'body'])
        app.activeTab()!.instancePath.set(['box'])
      }
      window.__dinksterTest!.renderer!.setViewport({ x: 100, y: 80, scale: 1 })
    }, view)
    await expect.poll(() => page.evaluate((view) => window.__dinksterTest!.renderer!.getScene().graphId, view)).toBe(view === 'entered' ? 'body' : 'g0')
    const ready = page.getByRole('button', { name: wired ? 'Mixed: Set steps' : 'Mixed: Add a step', exact: true })
    const disabled = page.getByRole('button', { name: 'Mixed: Use preset', exact: true })
    await page.screenshot({ path: testInfo.outputPath(`buttons-${view}-${wired}.png`), animations: 'disabled' })
    await expect(disabled).toBeDisabled()
    if (wired) {
      await expect(ready).toBeDisabled()
      expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.body!.nodes.n1!.values.steps)).toBe(20)
      continue
    }
    await expect(ready).toBeEnabled()
    await ready.focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.body!.nodes.n1!.values.steps)).toBe(21)
    await page.getByTestId('graph-canvas').focus()
    await page.keyboard.press('Control+z')
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.body!.nodes.n1!.values.steps)).toBe(20)
  }
})

test('read-only node buttons keep their live face and refuse pointer and keyboard presses without editing', async ({ page }, testInfo) => {
  await openMixed(page, true)
  await rowPoint(page, 'n1', 'steps')
  const buttonRect = () => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((item) => item.id === 'n1')!
    const row = (node.layout.rows as readonly { kind: string; buttonId?: string; y: number; height: number; inset: number; width?: number }[])
      .find((item) => item.kind === 'button' && item.buttonId === 'increment')!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return {
      x: Math.round(canvas.left + (node.x + row.inset) * viewport.scale + viewport.x),
      y: Math.round(canvas.top + (node.y + row.y) * viewport.scale + viewport.y),
      width: Math.round((row.width ?? node.layout.width - row.inset * 2) * viewport.scale),
      height: Math.round(row.height * viewport.scale),
    }
  })
  const rect = await buttonRect()
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
  await expect.poll(() => value(page, 'steps')).toBe(21)
  await page.getByTestId('graph-canvas').focus()
  await page.keyboard.press('Control+z')
  await expect.poll(() => value(page, 'steps')).toBe(20)
  await page.mouse.move(0, 0)
  const live = await page.screenshot({ clip: rect, animations: 'disabled' })
  await page.screenshot({ path: testInfo.outputPath('live-node-buttons.png'), animations: 'disabled' })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const schema = app.backends.get()[0]!.registry.get()!.schemas.get('Mixed') as import('@dinkster/core').NodeSchema
    app.registerSchemas([{ ...schema, isOutputNode: true }])
    const compiled = app.compileTab(tab)
    if (!compiled?.ok) throw new Error('The button workflow must compile')
    const ref = { connection: compiled.artifact.connection, prompt: 'node-buttons-run' }
    app.registerRun(tab, ref, compiled.artifact)
    app.store.apply({ kind: 'completed', execution: ref, timestamp: Date.now() })
    await app.openExecutionView(ref)
    window.__dinksterTest!.renderer!.setViewport({ x: 200, y: 150, scale: 1 })
  })
  await expect(page.getByTestId('frozen-banner')).toBeVisible()
  await rowPoint(page, 'n1', 'steps')
  await expect.poll(buttonRect).toEqual(rect)
  const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
  await page.screenshot({ path: testInfo.outputPath('frozen-node-buttons.png'), animations: 'disabled' })
  const frozen = await page.screenshot({ clip: rect, animations: 'disabled' })
  expect(frozen.equals(live), 'The frozen button face must match the live button pixels').toBe(true)
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
  await expect.poll(() => page.evaluate(() => (window.__dinksterTest!.renderer!.getOverlay() as { hoveredButton?: { key: string } }).hoveredButton?.key)).toBe('button:increment')
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
  const refusal = page.getByTestId('gesture-refusal-toast')
  await expect(refusal).toHaveText('Frozen. Open as copy to edit.')
  await page.screenshot({ path: testInfo.outputPath('frozen-button-refusal.png'), animations: 'disabled' })
  await refusal.getByRole('button', { name: 'Dismiss refusal message' }).click()
  const button = page.getByRole('button', { name: 'Mixed: Add a step', exact: true })
  await button.focus()
  await expect(button).toBeEnabled()
  await page.keyboard.press('Enter')
  await expect(refusal).toHaveText('Frozen. Open as copy to edit.')
  await refusal.getByRole('button', { name: 'Dismiss refusal message' }).click()
  await button.focus()
  await page.keyboard.press(' ')
  await expect(refusal).toHaveText('Frozen. Open as copy to edit.')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)).toEqual(before)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.canUndo)).toBe(false)
  await expect(page.getByTestId('button-ask-form')).toHaveCount(0)
  await expect(page.getByTestId('button-reason')).toHaveCount(0)
})

for (const reason of ['unknown', 'wired'] as const) test(`a host-disabled Button keeps keyboard reason inspection when ${reason}`, async ({ page }) => {
  let calls = 0
  await page.route('**/api/node-functions/call', (route) => { calls++; return route.fulfill({ json: { answer: {} } }) })
  await openMixed(page, true, reason)
  const prefix = await rowPoint(page, 'n1', 'prefix')
  await page.mouse.click(prefix.x, prefix.y)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  const focus = page.getByTestId('row-focus')
  const message = reason === 'unknown' ? 'Needs incoming, which is not known until a run.' : 'Every field this would set has a wire.'
  await expect(focus).toHaveAccessibleName(reason === 'unknown' ? 'Needs input' : 'Set steps')
  await expect(focus).toHaveAttribute('aria-disabled', 'true')
  await expect(focus).toHaveAccessibleDescription(message)
  await expect(focus).toContainText(message)
  await page.keyboard.press('Enter')
  await page.keyboard.press(' ')
  expect(await value(page, 'steps')).toBe(20)
  expect(await value(page, 'prefix')).toBe('Dinkster')
  expect(calls).toBe(0)
  expect(await page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.links))).toEqual(['wired'])
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.canUndo)).toBe(false)
})

test('a keyboard-started Ask Button gives its form the keyboard and applies one undoable edit', async ({ page }) => {
  await openMixed(page, true)
  await page.evaluate(() => window.__dinksterTest!.app.enableWorkspaceAuthority())
  const steps = await rowPoint(page, 'n1', 'steps')
  await page.mouse.click(steps.x, steps.y)
  await page.keyboard.press('Shift+Tab')
  await expect(page.getByTestId('row-focus')).toHaveAccessibleName('Choose pass')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('button-ask-enabled_pass')).toBeFocused()
  await page.keyboard.press(' ')
  await expect(page.getByTestId('button-ask-enabled_pass')).toHaveAttribute('aria-pressed', 'false')
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('button-ask-start')).toBeFocused()
  await expect(page.getByTestId('button-ask-start')).toHaveText('start0.0')
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('button-ask-end')).toBeFocused()
  await expect(page.getByTestId('button-ask-end')).toHaveText('end1.0')
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('button-ask-count')).toBeFocused()
  await page.getByRole('button', { name: 'Increase count', exact: true }).click()
  await expect(page.getByTestId('button-ask-count')).toHaveText('count6')
  expect(await value(page, 'steps')).toBe(20)
  expect(await value(page, 'enabled')).toBe(true)
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('button-ask-cancel')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('button-ask-apply')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('button-ask-form')).toHaveCount(0)
  await expect.poll(() => value(page, 'enabled')).toBe(false)
  await expect.poll(() => value(page, 'steps')).toBe(6)
  await page.getByTestId('graph-canvas').focus()
  await page.keyboard.press('Control+z')
  await expect.poll(() => value(page, 'enabled')).toBe(true)
  await expect.poll(() => value(page, 'steps')).toBe(20)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.canUndo)).toBe(false)
  await page.mouse.click(steps.x, steps.y)
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('button-ask-enabled_pass')).toBeFocused()
  await page.keyboard.press(' ')
  await page.getByRole('button', { name: 'Increase count', exact: true }).click()
  await expect(page.getByTestId('button-ask-count')).toHaveText('count6')
  await page.getByTestId('button-ask-cancel').click()
  await expect(page.getByTestId('button-ask-form')).toHaveCount(0)
  expect(await value(page, 'enabled')).toBe(true)
  expect(await value(page, 'steps')).toBe(20)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.canUndo)).toBe(false)
})

test('a failed Button keeps its warning until the next press and success is one undo step', async ({ page }, testInfo) => {
  let fail = true
  await page.route('**/api/node-functions/call', (route) => route.fulfill({
    contentType: 'application/x-ndjson',
    body: fail ? '{"error":"function-failed","message":"No sheet named video in this file."}\n' : '{"answer":{"prefix":"prepared"}}\n',
  }))
  await openMixed(page, true)
  const steps = await rowPoint(page, 'n1', 'steps')
  await page.mouse.click(steps.x, steps.y)
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab')
  const focus = page.getByTestId('row-focus')
  await expect(focus).toHaveAccessibleName('Prepare')
  await page.keyboard.press('Enter')
  const warning = page.getByTestId('button-box')
  await expect(warning).toHaveAttribute('role', 'alert')
  await expect(warning).toHaveText('Nothing was changed. No sheet named video in this file.')
  expect(await value(page, 'steps')).toBe(20)
  expect(await value(page, 'prefix')).toBe('Dinkster')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.canUndo)).toBe(false)
  await page.evaluate(() => window.__dinksterTest!.app.enableWorkspaceAuthority())
  await expect(warning).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('button-failed-result.png') })
  await page.keyboard.press('Tab')
  await expect(warning).toBeVisible()
  await page.keyboard.press('Shift+Tab')
  fail = false
  await page.keyboard.press('Enter')
  await expect.poll(() => value(page, 'steps')).toBe(88)
  expect(await value(page, 'prefix')).toBe('prepared')
  await expect(warning).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+z')
  await expect.poll(() => value(page, 'steps')).toBe(20)
  expect(await value(page, 'prefix')).toBe('Dinkster')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.canUndo)).toBe(false)
  fail = true
  await page.mouse.click(steps.x, steps.y)
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(warning).toBeVisible()
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const document = structuredClone(tab.store.doc)
    app.closeTab(tab.id)
    await app.openDocument(document, 'Reopened Mixed')
  })
  await expect(warning).toHaveCount(0)
})

test('Buttons keep their row-cycle stops, disabled reason and atomic keyboard cancellation', async ({ page }, testInfo) => {
  let finishCall!: () => void
  let calls = 0
  await page.route('**/api/node-functions/call', async (route) => {
    calls++
    await new Promise<void>((resolve) => { finishCall = resolve })
    await route.fulfill({ contentType: 'application/x-ndjson', body: '{"answer":{"prefix":"prepared"}}\n' }).catch(() => {})
  })
  await openMixed(page, true)
  const focus = page.getByTestId('row-focus')
  const steps = await rowPoint(page, 'n1', 'steps')
  await page.mouse.click(steps.x, steps.y)
  await page.keyboard.press('Tab')
  await expect(focus).toHaveAccessibleName('Add a step')
  await expect(focus).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('focused-ready-button.png') })
  await page.keyboard.down('Enter')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect.poll(() => value(page, 'steps')).toBe(21)
  await page.keyboard.press(' ')
  await expect.poll(() => value(page, 'steps')).toBe(22)
  await page.keyboard.press('Tab')
  await expect(focus).toHaveAccessibleName('Use preset')
  await expect(focus).toHaveAttribute('aria-disabled', 'true')
  await expect(focus).toHaveAccessibleDescription('Choose a preset before using this button.')
  await expect(focus).toContainText('Choose a preset before using this button.')
  await page.keyboard.press('Enter')
  await page.keyboard.press(' ')
  expect(await value(page, 'steps')).toBe(22)
  await page.screenshot({ path: testInfo.outputPath('focused-disabled-button.png') })
  await page.keyboard.press('Shift+Tab')
  await expect(focus).toHaveAccessibleName('Add a step')
  await page.keyboard.press('Shift+Tab')
  await expect.poll(() => openLabel(page)).toBe('steps')
  for (const cancel of ['Enter', ' ']) {
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await expect(focus).toHaveAccessibleName('Prepare')
    await page.keyboard.press('Enter')
    await expect(focus).toHaveAccessibleName('Cancel Prepare')
    await expect.poll(() => calls).toBe(cancel === 'Enter' ? 1 : 2)
    if (cancel === 'Enter') await page.screenshot({ path: testInfo.outputPath('focused-busy-button.png') })
    await page.keyboard.press(cancel)
    await expect(focus).toHaveAccessibleName('Prepare')
    finishCall()
    expect(await value(page, 'steps')).toBe(22)
    expect(await value(page, 'prefix')).toBe('Dinkster')
    await page.keyboard.press('Tab')
    await expect(focus).not.toHaveAttribute('role', 'button')
    await expect(page.getByTestId('graph-canvas')).toBeFocused()
    await page.keyboard.press(' ')
    await expect.poll(() => value(page, 'enabled')).toBe(false)
    await page.keyboard.press(' ')
    await expect.poll(() => value(page, 'enabled')).toBe(true)
    await page.keyboard.press('Shift+Tab')
    await expect(focus).toHaveAccessibleName('Prepare')
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Shift+Tab')
    await expect.poll(() => openLabel(page)).toBe('steps')
  }
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  await expect.poll(() => value(page, 'steps')).toBe(21)
  await page.keyboard.press('Control+z')
  await expect.poll(() => value(page, 'steps')).toBe(20)
})

test('keyboard navigation keeps inspection available while accepted edits close the row', async ({ page }) => {
  await openMixed(page)
  const canUndo = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.canUndo)
  const focus = page.getByTestId('row-focus')
  const steps = await rowPoint(page, 'n1', 'steps')
  await page.mouse.click(steps.x, steps.y)
  // Criterion 4 over every kind of row: Tab all the way round, nothing to
  // undo. The toggle takes the focus; the choice opens its list.
  await page.keyboard.press('Tab')
  await expect(focus).toBeVisible()
  await expect(page.locator('.widget-in-row-field input')).toHaveCount(0)
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('sampler')
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('prefix')
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('steps')
  await page.keyboard.press('Escape')
  expect(await canUndo()).toBe(false)
  // Escape leaves no inspection card; a click opens the field again.
  await expect(focus).toHaveCount(0)
  await page.mouse.click(steps.x, steps.y)
  await expect.poll(() => openLabel(page)).toBe('steps')
  await page.keyboard.press('Control+a')
  await page.keyboard.type('30')
  await page.keyboard.press('Enter')
  await expect.poll(() => value(page, 'steps')).toBe(30)
  await expect(focus).toHaveCount(0)
  // Direct toggles keep their existing keyboard focus and can be repeated.
  await page.mouse.click(steps.x, steps.y)
  await page.keyboard.press('Tab')
  await page.keyboard.press(' ')
  await expect.poll(() => value(page, 'enabled')).toBe(false)
  await expect(focus).toBeVisible()
  // Tab to the choice opens its list; Escape leaves no leftover row.
  await page.keyboard.press('Tab')
  await expect.poll(() => openLabel(page)).toBe('sampler')
  await expect(focus).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(focus).toHaveCount(0)
  expect(await value(page, 'sampler')).toBe('euler')
  // A number dismissed with Escape also returns directly to the canvas.
  await page.mouse.click(steps.x, steps.y)
  await page.keyboard.press('Escape')
  await expect(focus).toHaveCount(0)
  // A click never leaves an outline: clicking the toggle flips it, no focus.
  const enabled = await rowPoint(page, 'n1', 'enabled')
  await page.mouse.click(enabled.x, enabled.y)
  await expect.poll(() => value(page, 'enabled')).toBe(true)
  await expect(focus).toHaveCount(0)
})
