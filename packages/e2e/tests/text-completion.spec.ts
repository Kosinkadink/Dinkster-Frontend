import { waitForWorkspaceReady } from './fixtures.js'
import { expect, test, type Locator, type Page } from '../visual.js'
import { mkdirSync } from 'node:fs'
import type { TextCompletionSourceSpec } from '@dinkster/core'
import type { LookupClient } from '@dinkster/client'

const PROOF_DIR = process.env['DINKSTER_COMPLETION_PROOF_DIR'] ?? '/tmp/dinkster-31-after'
const TEXT_WIDGET_PROOF_DIR = process.env['DINKSTER_TEXT_WIDGET_PROOF_DIR'] ?? '/tmp/dinkster-361-after'
let lookupRequests: string[]

interface BrowserCompletionRequest {
  readonly text: string
  readonly signal: AbortSignal
}

interface BrowserCompletionRegistry {
  register(extension: {
    readonly id: string
    supports(): boolean
    complete(request: BrowserCompletionRequest): unknown
  }): unknown
}

async function textRow(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((candidate) => candidate.id === 'clip')!
    const row = node.layout.rows.find((candidate) => candidate.kind === 'widget' && candidate.inputId === 'text')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = window.__dinksterTest!.renderer!.getViewport()
    return {
      x: canvas.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: canvas.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y,
    }
  })
}

async function widgetRow(page: Page, nodeId: string, inputId: string): Promise<{ x: number; y: number }> {
  await page.waitForFunction(({ nodeId, inputId }) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((candidate) => candidate.id === nodeId)
    return node?.layout.rows.some((row) => row.kind === 'widget' && row.inputId === inputId)
  }, { nodeId, inputId }, { timeout: 5000 })
  return page.evaluate(({ nodeId, inputId }) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((candidate) => candidate.id === nodeId)!
    const row = node.layout.rows.find((candidate) => candidate.kind === 'widget' && candidate.inputId === inputId)!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = window.__dinksterTest!.renderer!.getViewport()
    return {
      x: canvas.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: canvas.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y,
    }
  }, { nodeId, inputId })
}

async function placeNode(page: Page, edge: boolean): Promise<void> {
  await page.waitForFunction(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'clip'),
    undefined, { timeout: 5000 })
  await page.evaluate(async (edge) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === 'clip')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    renderer.setViewport(edge
      ? {
          x: Math.max(8, canvas.width - node.layout.width - 12) - node.x,
          y: Math.max(8, canvas.height - node.layout.height - 12) - node.y,
          scale: 1,
        }
      : { x: 80 - node.x, y: 80 - node.y, scale: 1 })
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }, edge)
}

async function openEditor(page: Page): Promise<Locator> {
  await placeNode(page, false)
  const point = await textRow(page)
  await page.mouse.click(point.x, point.y)
  const field = page.getByTestId('widget-editor').locator('input, textarea')
  await expect(field).toBeVisible()
  return field
}

const revision = (page: Page) =>
  page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.revision)

async function declareCompletions(page: Page, sources: readonly TextCompletionSourceSpec[]): Promise<void> {
  await page.evaluate(async (sources) => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'CompletionPrompt', displayName: 'Declared prompt', category: 'test', source: 'v3',
      body: [{ kind: 'input', id: 'text', type: { kind: 'concrete', name: 'STRING' }, optional: false,
        widget: { widgetType: 'STRING', options: { multiline: true }, completionSources: sources } }],
    }])
    const document = app.activeTab()!.store.doc
    const graph = document.graphs.g0!
    await app.openDocument({ ...document, lineage: 'declared-completion-proof',
      graphs: { ...document.graphs, g0: { ...graph, nodes: { clip: { ...graph.nodes.clip!, type: 'CompletionPrompt' } } } },
    }, 'Declared completions')
  }, sources)
  await page.waitForFunction(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'clip' && node.node.type === 'CompletionPrompt'))
}

const embeddingSource: TextCompletionSourceSpec = {
  opening: 'embedding:', prefix: 'embedding:', suffix: '', detail: 'Embedding',
  items: { lookup: 'example.embeddings', args: [] },
}

test.beforeEach(async ({ page }) => {
  mkdirSync(PROOF_DIR, { recursive: true })
  mkdirSync(TEXT_WIDGET_PROOF_DIR, { recursive: true })
  lookupRequests = []
  await page.route('**/api/lookups', (route) => {
    lookupRequests.push(route.request().postDataJSON().function)
    return route.fulfill({ json: { answer: ['easynegative', 'cinematic-lighting'] } })
  })
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { version: 'text-completion-proof', schemaWire: 2 },
    packs: {},
    nodes: {},
  } }))
  await page.route('/api/diagnostics', (route) => route.fulfill({ json: { diagnostics: [] } }))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'no supervisor' }))
  await page.route('/system_stats', (route) => route.fulfill({ status: 502, body: 'no v1 backend' }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await waitForWorkspaceReady(page)
  // Ownership admission cannot cross a connection lifetime change.
  await page.waitForFunction(() =>
    window.__dinksterTest!.app.backends.get()[0]!.connection.status.get() === 'connected',
  )
  const diagnostics = await page.evaluate(async () => {
    const textRepresentations = (defaultView: 'single-line' | 'multiline') => ({
      default: defaultView,
      userSwitchable: true,
      representations: [
        {
          id: 'single-line', displayName: 'Single line',
          widget: { widgetType: 'STRING' as const, options: { multiline: false } },
        },
        {
          id: 'multiline', displayName: 'Multiline',
          widget: { widgetType: 'STRING' as const, options: { multiline: true } },
        },
      ],
    })
    const textInput = (multiline: boolean) => ({
      kind: 'input' as const,
      id: 'text',
      type: { kind: 'concrete' as const, name: 'STRING' },
      optional: false,
      widget: {
        widgetType: 'STRING' as const,
        options: { multiline },
        default: '',
        representations: textRepresentations(multiline ? 'multiline' : 'single-line'),
      },
    })
    window.__dinksterTest!.app.registerSchemas([
      {
        type: 'dinkster.string',
        displayName: 'Text',
        category: 'utilities/primitive',
        source: 'v3',
        isOutputNode: false,
        body: [textInput(false)],
      },
      {
        type: 'dinkster.string_multiline',
        displayName: 'Text (Multiline)',
        category: 'utilities/primitive',
        source: 'v3',
        isOutputNode: false,
        searchVisibility: 'hidden',
        body: [textInput(true)],
      },
    ])
    return await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow',
      formatVersion: 1,
      lineage: 'text-completion-proof',
      root: 'g0',
      graphs: { g0: {
        id: 'g0',
        name: 'root',
        nodes: { clip: { id: 'clip', type: 'dinkster.string', values: { text: '' } } },
        links: {},
        nets: {},
        reroutes: {},
        nextOrdinal: 1,
      } },
      view: { graphs: { g0: { nodes: { clip: { position: { x: 100, y: 100 } } } } } },
    }, 'Text Completion Proof')
  })
  expect(diagnostics).toEqual([])
})

test('multiline values keep standard field typography when focused and zoomed', async ({ page }, info) => {
  await declareCompletions(page, [])
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const doc = structuredClone(app.activeTab()!.store.doc)
    doc.graphs.g0!.nodes.clip!.values.text = 'Hello there\nSecond line'
    doc.graphs.g0!.nodes.standard = { id: 'standard', type: 'dinkster.string', values: { text: 'minimax' } }
    doc.view.graphs.g0!.nodes.standard = { position: { x: 460, y: 100 } }
    await app.openDocument(doc, 'Field typography')
  })
  await page.waitForFunction(() => window.__dinksterTest!.renderer!.getScene().nodes.length === 2)
  const samples = []
  for (const scale of [0.75, 1.5]) {
    await page.evaluate((scale) => window.__dinksterTest!.renderer!.setViewport({ x: 40, y: 40, scale }), scale)
    const painted = await page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!
      const calls: { text: string; font: string; x: number; y: number }[] = []
      const prototypes: Pick<CanvasRenderingContext2D, 'fillText' | 'font'>[] = [CanvasRenderingContext2D.prototype]
      if (typeof OffscreenCanvasRenderingContext2D !== 'undefined') prototypes.push(OffscreenCanvasRenderingContext2D.prototype)
      const resets = prototypes.map((prototype) => {
        const original = prototype.fillText
        prototype.fillText = function (text, x, y, maxWidth) {
          if (['Hello there', 'Second line', 'minimax'].includes(text)) calls.push({ text, font: this.font, x, y })
          return original.call(this, text, x, y, maxWidth!)
        }
        return () => { prototype.fillText = original }
      })
      try {
        const paint = renderer as unknown as { invalidate(): void; renderNow(): void }
        paint.invalidate()
        paint.renderNow()
      } finally {
        for (const reset of resets) reset()
      }
      return calls
    })
    await page.screenshot({ path: info.outputPath(`typography-${scale}-unfocused.png`) })
    const point = await textRow(page)
    await page.mouse.click(point.x, point.y)
    const field = page.getByTestId('widget-editor').locator('textarea')
    await expect(field).toBeFocused()
    await page.screenshot({ path: info.outputPath(`typography-${scale}-focused.png`) })
    const focused = await field.evaluate((element) => {
      const style = getComputedStyle(element)
      return { fontSize: parseFloat(style.fontSize), lineHeight: parseFloat(style.lineHeight) }
    })
    await page.getByTestId('graph-canvas').focus()
    await expect(field).toHaveCount(0)
    await page.screenshot({ path: info.outputPath(`typography-${scale}-blurred.png`) })
    samples.push({ scale, painted, focused })
  }
  await info.attach('typography-metrics', { body: JSON.stringify(samples, null, 2), contentType: 'application/json' })
  for (const { scale, painted, focused } of samples) {
    const first = painted.find((call) => call.text === 'Hello there')!
    const second = painted.find((call) => call.text === 'Second line')!
    const standard = painted.find((call) => call.text === 'minimax')!
    expect(first.font).toBe(standard.font)
    expect(second.y - first.y).toBe(16)
    expect(focused.fontSize).toBeCloseTo(parseFloat(standard.font) * scale)
    expect(focused.lineHeight).toBeCloseTo((second.y - first.y) * scale)
  }
})

test('only the active multiline editor takes the wheel from canvas navigation', async ({ page }, info) => {
  await declareCompletions(page, [])
  const value = Array.from({ length: 40 }, (_, index) => `Long prompt line ${index + 1}: a quiet forest in the morning light.`).join('\n')
  await page.evaluate((value) => {
    const app = window.__dinksterTest!.app
    app.settings.set('canvas.smoothWheelZoom', false)
    const tab = app.activeTab()!
    tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'clip', inputId: 'text', value } })
  }, value)
  await page.waitForFunction((value) => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'clip')?.node.values.text === value, value)
  const viewport = () => page.evaluate(() => window.__dinksterTest!.renderer!.getViewport())
  const textTop = () => page.evaluate(() => (window.__dinksterTest!.renderer! as unknown as {
    textBoxScroll(node: string, key: string): { top: number }
  }).textBoxScroll('clip', 'text').top)
  const field = page.getByTestId('widget-editor').locator('textarea')
  for (const mode of ['zoom', 'pan'] as const) {
    await page.evaluate((mode) => window.__dinksterTest!.app.settings.set('canvas.scrollBehavior', mode), mode)
    await placeNode(page, false)
    await page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!
      const view = renderer.getViewport()
      renderer.setViewport({ ...view, y: view.y + 160 })
    })
    const navigate = async (state: string) => {
      const point = await textRow(page)
      const before = await viewport()
      const top = await textTop()
      await page.mouse.move(point.x, point.y)
      await page.mouse.wheel(0, 60)
      await expect.poll(viewport).not.toEqual(before)
      const after = await viewport()
      if (mode === 'zoom') expect(after.scale).toBeLessThan(before.scale)
      else expect(after).toEqual({ ...before, y: before.y - 60 })
      expect(await textTop()).toBe(top)
      await page.screenshot({ path: info.outputPath(`${mode}-${state}.png`) })
    }
    await navigate('before-focus')
    let point = await textRow(page)
    await page.mouse.click(point.x, point.y)
    await expect(field).toBeFocused()
    await field.press('Control+Home')
    const editingView = await viewport()
    expect(await field.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await page.mouse.wheel(0, 80)
    await expect.poll(() => field.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    expect(await viewport()).toEqual(editingView)
    await page.screenshot({ path: info.outputPath(`${mode}-editing.png`) })
    // Keyboard editing and caret navigation still belong to the focused field.
    await field.press('Control+End')
    await field.press('x')
    await expect(field).toHaveValue(`${value}x`)
    await field.press('Backspace')
    await page.getByTestId('graph-canvas').focus()
    await expect(field).toHaveCount(0)
    await navigate('after-blur')
    point = await textRow(page)
    await page.mouse.click(point.x, point.y)
    await expect(field).toBeFocused()
    await expect(field).toHaveValue(value)
    await field.press('Escape')
    await expect(field).toHaveCount(0)
    await navigate('after-escape')
  }
  await placeNode(page, false)
  const point = await textRow(page)
  await page.mouse.click(point.x, point.y)
  await expect(field).toBeFocused()
  await field.press('Control+Home')
  await expect.poll(() => field.evaluate((el) => el.scrollTop < el.clientHeight)).toBe(true)
  await page.getByTestId('graph-canvas').focus()
  await expect(field).toHaveCount(0)
  const edge = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'clip')!
    const row = node.layout.rows.find((row) => row.kind === 'widget' && row.inputId === 'text')!
    return { right: node.layout.width / 2 - row.inset!, height: row.height }
  })
  const beforeDrag = await viewport()
  const top = await textTop()
  await page.mouse.move(point.x + edge.right - 4, point.y - 5)
  await page.mouse.down()
  await page.mouse.move(point.x + edge.right - 4, point.y + edge.height, { steps: 4 })
  await page.mouse.up()
  await expect(field).toHaveCount(0)
  expect(await textTop()).toBeGreaterThan(top)
  expect(await viewport()).toEqual(beforeDrag)
  await page.screenshot({ path: info.outputPath('scrollbar-without-focus.png') })
  // Trackpad pinch uses the Ctrl+wheel path even when ordinary scrolling pans.
  await page.mouse.move(point.x, point.y)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -60)
  await page.keyboard.up('Control')
  await expect.poll(async () => (await viewport()).scale).toBeGreaterThan(beforeDrag.scale)
  for (const button of ['middle', 'left'] as const) {
    const point = await textRow(page)
    // Chromium rounds fractional pointer coordinates independently at each end of a drag.
    const x = Math.round(point.x)
    const y = Math.round(point.y)
    const before = await viewport()
    await page.getByTestId('graph-canvas').focus()
    if (button === 'left') await page.keyboard.down('Space')
    await page.mouse.move(x, y)
    await page.mouse.down({ button })
    await page.mouse.move(x + 31, y + 17, { steps: 3 })
    await page.mouse.up({ button })
    if (button === 'left') await page.keyboard.up('Space')
    const after = await viewport()
    expect(after.x).toBeCloseTo(before.x + 31, 10)
    expect(after.y).toBeCloseTo(before.y + 17, 10)
    expect(after.scale).toBe(before.scale)
    await expect(field).toHaveCount(0)
  }
})

test('ordinary Text uses a compact editor and switches views only from its context menu', async ({ page }) => {
  await expect.poll(() => page.evaluate(() => {
    const test = window.__dinksterTest!
    const row = test.renderer!.getScene().nodes.find((node) => node.id === 'clip')?.layout.rows.find((candidate) => candidate.kind === 'widget')
    if (row === undefined) return undefined
    return { viewId: row.kind === 'widget' ? row.viewId : '', representationId: row.kind === 'widget' ? row.representationId : undefined }
  })).toEqual({ viewId: 'core.line', representationId: 'single-line' })

  await page.mouse.dblclick(700, 600)
  const palette = page.getByTestId('node-palette')
  await expect(palette).toBeVisible()
  await page.getByTestId('palette-search').fill('Text')
  await expect(palette.locator('[data-key="entry:dinkster.string"]')).toHaveCount(1)
  await expect(palette.locator('[data-key="entry:dinkster.string_multiline"]')).toHaveCount(0)
  await page.screenshot({
    path: `${TEXT_WIDGET_PROOF_DIR}/01-consolidated-text-picker.png`,
    animations: 'disabled',
  })
  await page.keyboard.press('Escape')

  const singlePoint = await textRow(page)
  await page.mouse.click(singlePoint.x, singlePoint.y)
  const compactEditor = page.getByTestId('widget-editor')
  await expect(compactEditor).toHaveAttribute('data-editor-surface', 'in-row')
  await expect(compactEditor.locator('input')).toBeVisible()
  await expect(compactEditor.locator('input')).toHaveAttribute('spellcheck', 'false')
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('canvas.textSpellcheck', false))
  await expect(compactEditor.locator('input')).toHaveJSProperty('spellcheck', false)
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('canvas.textSpellcheck', true))
  await expect(compactEditor.locator('textarea')).toHaveCount(0)
  for (const text of ['embedding:e', '<lora:po', '']) {
    await compactEditor.locator('input').fill(text)
    await expect(page.getByTestId('suggestion-surface')).toHaveCount(0)
  }
  expect(lookupRequests).toEqual([])
  await page.screenshot({
    path: `${TEXT_WIDGET_PROOF_DIR}/02-single-line-in-row.png`,
    animations: 'disabled',
  })
  await page.keyboard.press('Escape')

  const switcher = page.getByTestId('canvas-exposure-a11y').filter({ hasText: 'Switch text to Multiline' })
  await expect(switcher).toHaveCount(0)
  const point = await textRow(page)
  await page.mouse.click(point.x, point.y, { button: 'right' })
  const representation = page.locator('[data-item-id="core.widget.representation"]')
  await expect(representation).toBeVisible()
  await representation.hover()
  const multiline = page.locator('[data-item-id="core.widget.representation.multiline"]')
  await expect(multiline).toBeVisible()
  await page.screenshot({
    path: `${TEXT_WIDGET_PROOF_DIR}/03-text-context-menu-representation.png`,
    animations: 'disabled',
  })
  await multiline.click()
  await expect.poll(() => page.evaluate(() => {
    const row = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'clip')?.layout.rows.find((candidate) => candidate.kind === 'widget')
    return row?.kind === 'widget' ? [row.viewId, row.representationId] : []
  })).toEqual(['core.text', 'multiline'])
  expect(await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    return {
      value: tab.store.doc.graphs.g0!.nodes.clip!.values.text,
      view: tab.store.doc.view.graphs.g0!.nodes.clip!.views?.text,
    }
  })).toEqual({ value: '', view: 'multiline' })

  const fullBox = await openEditor(page)
  await expect(fullBox).toHaveAttribute('spellcheck', 'true')
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('canvas.textSpellcheck', false))
  await expect(fullBox).toHaveJSProperty('spellcheck', false)
  await page.evaluate(() => window.__dinksterTest!.app.settings.set('canvas.textSpellcheck', true))
  await expect(fullBox).toHaveJSProperty('spellcheck', true)
  await page.keyboard.press('Escape')

  await page.keyboard.press('Control+z')
  await expect.poll(() => page.evaluate(() => {
    const row = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'clip')?.layout.rows.find((candidate) => candidate.kind === 'widget')
    return row?.kind === 'widget' ? row.representationId : undefined
  })).toBe('single-line')
  await page.keyboard.press('Control+y')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs.g0!.nodes.clip!.views?.text)).toBe('multiline')
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.openDocument(structuredClone(app.activeTab()!.store.doc), 'Reopened Text')
  })
  await expect.poll(() => page.evaluate(() => {
    const row = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'clip')?.layout.rows.find((candidate) => candidate.kind === 'widget')
    return row?.kind === 'widget' ? row.representationId : undefined
  })).toBe('multiline')
})

test('Math Expression saves invalid text and reports the error in its accessible preview', async ({ page }) => {
  await page.evaluate(async () => {
    window.__dinksterTest!.app.registerSchemas([{
      type: 'dinkster.math.expression',
      displayName: 'Math Expression',
      category: 'math',
      source: 'v3',
      isOutputNode: false,
      mirror: {
        kind: 'expression', precision: 'bounded',
        tolerance: { relative: 1e-12 }, grammarVersion: 1,
      },
      body: [
        {
          kind: 'input', id: 'expression',
          type: { kind: 'concrete', name: 'STRING' }, optional: false,
          widget: {
            widgetType: 'STRING', options: { multiline: true }, default: 'a + b',
            completionSources: [{ opening: '', prefix: '', suffix: '', detail: 'Function',
              items: { formula: '["sin("] + keys(values)' },
            }],
          },
        },
        {
          kind: 'group', id: 'values',
          value: { kind: 'input', id: 'value', type: { kind: 'wildcard' }, optional: false },
          keys: { kind: 'named', names: 'abcdefghijklmnopqrstuvwxyz'.split('') },
          grows: 'link', minMembers: 1,
        },
        { kind: 'output', id: 'float', type: { kind: 'concrete', name: 'FLOAT' } },
        { kind: 'output', id: 'int', type: { kind: 'concrete', name: 'INT' } },
        { kind: 'output', id: 'boolean', type: { kind: 'concrete', name: 'BOOLEAN' } },
      ],
    }])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'math-text-completion', root: 'g0',
      graphs: { g0: {
        id: 'g0', name: 'root',
        nodes: {
          math: {
            id: 'math', type: 'dinkster.math.expression', values: { expression: 'a + b' },
            dynamic: { values: { members: ['a', 'b'] } },
          },
        },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
      } },
      view: { graphs: { g0: { nodes: { math: { position: { x: 100, y: 100 } } } } } },
    }, 'Math Expression Text')
  })
  const point = await widgetRow(page, 'math', 'expression')
  await page.mouse.click(point.x, point.y)
  const editor = page.getByTestId('widget-editor')
  const textarea = editor.locator('textarea')
  const suggestions = page.getByTestId('suggestion-surface')

  await expect(textarea).toHaveAttribute('spellcheck', 'false')
  await textarea.fill('aSuffix')
  await textarea.evaluate((element) => (element as HTMLTextAreaElement).setSelectionRange(1, 1))
  await textarea.dispatchEvent('input', { data: 'a' })
  await expect(suggestions.getByRole('option')).toContainText('a')
  await textarea.fill('z')
  await expect(suggestions.getByRole('option')).toHaveCount(0)
  await textarea.fill('s')
  await expect(suggestions.getByRole('option')).toContainText('sin(')
  await expect(suggestions.getByRole('option')).toContainText('Function')
  await page.screenshot({
    path: `${TEXT_WIDGET_PROOF_DIR}/04-math-expression-schema-completion.png`,
    animations: 'disabled',
  })
  await textarea.press('Enter')
  await expect(textarea).toHaveValue('sin(')
  await expect(page.getByRole('alert')).toHaveCount(0)

  await textarea.fill('a +')
  await expect(textarea).not.toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByRole('alert')).toHaveCount(0)
  const before = await revision(page)
  await textarea.press('Control+Enter')
  await expect.poll(() => revision(page)).toBe(before + 1)
  await expect(editor).toHaveCount(0)
  expect(await page.evaluate(() =>
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.math!.values.expression)).toBe('a +')
  await expect.poll(() => page.evaluate(() => structuredClone(
    window.__dinksterTest!.renderer!.getNodeOutputTexts().math ?? null,
  ))).toEqual({ text: 'Preview error\nInvalid expression: unexpected token', error: true })
  await page.screenshot({
    path: `${TEXT_WIDGET_PROOF_DIR}/05-math-expression-invalid-preview.png`,
    animations: 'disabled',
  })

  const navigator = page.getByRole('listbox', { name: 'Canvas scene navigator' })
  await navigator.focus()
  await expect(navigator).toBeFocused()
  await expect(navigator.locator('[data-active="true"]'))
    .toContainText('preview error: Invalid expression: unexpected token')
})

test('declared lookup and slot suggestions stay local until one-command commits', async ({ page }) => {
  await declareCompletions(page, [embeddingSource, {
    opening: '<', prefix: '<', suffix: '>', detail: 'Slot',
    items: [{ value: 'Image 1', label: 'Image 1', insertText: 'Image 1', detail: '', kind: 'identifier' }],
  }])
  const textarea = await openEditor(page)
  const surface = page.getByTestId('suggestion-surface')
  const before = await revision(page)

  await textarea.fill('embedding:e')
  await expect(surface).toBeVisible()
  await expect(surface).toContainText('embedding:easynegative')
  await expect(textarea).toHaveAttribute('aria-expanded', 'true')
  expect(lookupRequests).toEqual(['example.embeddings'])
  await page.screenshot({
    path: `${PROOF_DIR}/issue-16-live-embedding-completions.png`,
    animations: 'disabled',
  })

  await page.keyboard.press('Enter')
  await expect(textarea).toHaveValue('embedding:easynegative')
  expect(await textarea.evaluate((element) => {
    const field = element as HTMLTextAreaElement
    return [field.selectionStart, field.selectionEnd]
  })).toEqual([22, 22])
  expect(await revision(page)).toBe(before)
  await page.keyboard.press('Control+Enter')
  await expect.poll(() => revision(page)).toBe(before + 1)

  const reopened = await openEditor(page)
  await reopened.fill('<I')
  await expect(surface).toContainText('<Image 1>')
  await page.keyboard.press('Enter')
  await expect(reopened).toHaveValue('<Image 1>')
  expect(await reopened.evaluate((element) => {
    const field = element as HTMLTextAreaElement
    return [field.selectionStart, field.selectionEnd]
  })).toEqual([9, 9])
  expect(lookupRequests).toEqual(['example.embeddings'])
  await page.screenshot({ path: `${PROOF_DIR}/declared-slot-completion.png`, animations: 'disabled' })
  expect(await revision(page)).toBe(before + 1)
  await page.keyboard.press('Control+Enter')
  await expect.poll(() => revision(page)).toBe(before + 2)

  const escaped = await openEditor(page)
  await escaped.fill('keep embedding:e unchanged')
  await escaped.evaluate((element) => (element as HTMLTextAreaElement).setSelectionRange(16, 16))
  await escaped.dispatchEvent('input', { data: '' })
  await expect(surface).toBeVisible()
  const unchanged = await escaped.inputValue()
  const escapeRevision = await revision(page)
  await page.keyboard.press('Escape')
  await expect(surface).toBeHidden()
  await expect(escaped).toBeFocused()
  await expect(escaped).toHaveValue(unchanged)
  expect(await revision(page)).toBe(escapeRevision)
})

test('suggestion surface contains long results, tracks its text field, and exposes a reachable scroll tail', async ({ page }) => {
  await page.evaluate(() => {
    const registry = (window.__dinksterTest!.app as unknown as {
      textEditorExtensionRegistry: BrowserCompletionRegistry
    }).textEditorExtensionRegistry
    registry.register({
      id: 'issue31.visual',
      supports: () => true,
      complete: (request) => request.text === 'proof'
        ? Array.from({ length: 14 }, (_, index) => ({
            id: `long-${index}`,
            label: index === 0
              ? '<lora:pokemon-style-sd15.safetensors:1.0>'
              : `embedding:long-provider-label-${index}-with-a-name-that-must-remain-inside-the-suggestion-surface`,
            detail: index === 0 ? 'LoRA' : `Provider detail ${index} with overflow pressure`,
            replacement: { start: 0, end: 5, text: `accepted-${index}` },
          }))
        : [],
    })
  })

  for (const [width, height, name] of [
    [1600, 950, '01-after-1600x950-open-active-long-edge'],
    [1366, 768, '02-after-1366x768-open-active-long-edge'],
    [360, 640, '03-after-360x640-open-active-long-edge'],
  ] as const) {
    await page.setViewportSize(width < 500 ? { width: 1366, height: 768 } : { width, height })
    if (width < 500) await page.getByRole('button', { name: 'Toggle right rail' }).click()
    const textarea = await openEditor(page)
    await textarea.fill('proof')
    const surface = page.getByTestId('suggestion-surface')
    await expect(surface).toBeVisible()
    await textarea.press('ArrowDown')
    await expect(page.getByTestId('suggestion-option').nth(1)).toHaveAttribute('aria-selected', 'true')
    await expect(textarea).toHaveAttribute('aria-activedescendant', await page.getByTestId('suggestion-option').nth(1).getAttribute('id') ?? '')

    await page.setViewportSize({ width, height })
    await placeNode(page, true)
    await expect.poll(() => page.evaluate(() => {
      const anchor = document.querySelector('[data-testid="widget-editor"] input, [data-testid="widget-editor"] textarea')!.getBoundingClientRect()
      const popup = document.querySelector('[data-testid="suggestion-surface"]')!.getBoundingClientRect()
      const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
      return {
        contained: popup.left >= canvas.left + 8 && popup.top >= canvas.top + 8 &&
          popup.right <= canvas.right - 8 && popup.bottom <= canvas.bottom - 8,
        separated: popup.bottom <= anchor.top || popup.top >= anchor.bottom,
        overflow: document.querySelector<HTMLElement>('[data-testid="suggestion-surface"]')!.scrollWidth <= popup.width + 1,
      }
    })).toEqual({ contained: true, separated: true, overflow: true })
    await page.screenshot({ path: `${PROOF_DIR}/${name}.png`, animations: 'disabled' })

    for (let index = 0; index < 12; index += 1) await textarea.press('ArrowDown')
    const last = page.getByTestId('suggestion-option').last()
    await expect(last).toHaveAttribute('aria-selected', 'true')
    await expect.poll(() => last.evaluate((element) => {
      const option = element.getBoundingClientRect()
      const listbox = element.parentElement!.getBoundingClientRect()
      return option.top >= listbox.top - 1 && option.bottom <= listbox.bottom + 1
    })).toBe(true)
    if (width === 1600) {
      await page.screenshot({
        path: `${PROOF_DIR}/07-after-1600x950-scroll-tail-active.png`,
        animations: 'disabled',
      })
    }

    if (width < 500) break
    await textarea.press('Escape')
    await textarea.press('Escape')
    await expect(page.getByTestId('widget-editor')).toHaveCount(0)
  }
})

test('declared lookup loading, cancellation, empty, and error states stay bounded and stale-free', async ({ page }) => {
  let releaseFirst!: () => void
  const firstResponse = new Promise<void>((resolve) => { releaseFirst = resolve })
  let recovered = false
  await page.route('**/api/lookups', async (route) => {
    if (route.request().postDataJSON().function === 'example.embeddings') {
      await firstResponse
      await route.fulfill({ json: { answer: ['stale-result'] } }).catch(() => {})
      return
    }
    await (recovered ? route.fulfill({ json: { answer: ['failurexRecovered'] } })
      : route.fulfill({ status: 503, json: { error: { code: 'lookup-failed', message: 'lookup unavailable' } } }))
  })
  await declareCompletions(page, [embeddingSource, {
    opening: '<', prefix: '<', suffix: '>', detail: 'Slot', items: { lookup: 'example.slots', args: [] },
  }])
  const textarea = await openEditor(page)
  const before = await revision(page)

  await textarea.fill('embedding:load')
  const surface = page.getByTestId('suggestion-surface')
  await expect(surface).toBeVisible()
  await expect(surface.getByRole('listbox')).toHaveAttribute('aria-busy', 'true')
  await expect(surface.getByRole('status')).toContainText('Loading suggestions...')
  await expect(surface.getByRole('option')).toHaveCount(0)
  await expect(textarea).toHaveAttribute('aria-expanded', 'true')
  await page.screenshot({ path: `${PROOF_DIR}/04-after-loading-state-is-bounded.png`, animations: 'disabled' })

  await textarea.fill('ordinary text')
  await expect(surface).toHaveCount(0)
  releaseFirst()

  await textarea.fill('embedding:none')
  await expect(surface.getByRole('status')).toContainText('No suggestions.')
  await page.screenshot({ path: `${PROOF_DIR}/05-after-empty-keeps-editor-unobstructed.png`, animations: 'disabled' })

  await textarea.fill('<failure')
  await expect(surface.getByRole('status')).toContainText('Could not refresh.')
  await expect(surface.getByRole('status')).not.toContainText('Suggestions unavailable:')
  await expect(surface.getByRole('status').locator('svg[aria-hidden="true"]')).toBeVisible()
  await expect(surface.getByRole('button')).toHaveCount(0)
  await page.screenshot({ path: `${PROOF_DIR}/06-after-provider-failure-is-contained.png`, animations: 'disabled' })
  expect(await revision(page)).toBe(before)
  await expect(textarea).toHaveValue('<failure')
  await expect(textarea).toBeFocused()

  recovered = true
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    ;(app.backendForTab(app.activeTab()!).lookups as LookupClient).invalidate(['example.slots'])
  })
  await textarea.press('x')
  await expect(surface.getByRole('option')).toHaveText('<failurexRecovered>Slot')
  await expect(surface).not.toContainText('Could not refresh.')
  await expect(textarea).toBeFocused()
  expect(await revision(page)).toBe(before)
})
