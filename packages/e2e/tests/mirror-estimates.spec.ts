import { formatReadOnlyValue, formatReadOnlyWidgetValue } from '@dinkster/core'
import { expect, nativeTest as test, type Page } from './fixtures.js'

const concrete = (type: string) => ({ kind: 'concrete', types: [type] })

// Body shape of the backend's scalar dinkster.math.expression schema,
// including its declared expression mirror.
const mathExpressionNode = {
  schemaVersion: 2,
  nodeType: 'dinkster.math.expression',
  version: 1,
  displayName: 'Math Expression',
  category: 'math',
  description: 'Deterministic scalar expression grammar v1.',
  idempotent: true,
  body: [
    {
      kind: 'input',
      id: 'expression',
      type: concrete('STRING'),
      required: true,
      default: 'a + b',
      widget: { type: 'STRING', multiline: true },
    },
    {
      kind: 'group',
      id: 'values',
      value: {
        kind: 'input',
        id: 'value',
        type: { kind: 'union', types: ['FLOAT', 'INT', 'BOOLEAN'] },
        required: true,
      },
      keys: { named: 'abcdefghijklmnopqrstuvwxyz'.split('') },
      grows: 'link',
      minMembers: 1,
    },
    { kind: 'output', id: 'float', type: concrete('FLOAT') },
    { kind: 'output', id: 'int', type: concrete('INT') },
    { kind: 'output', id: 'boolean', type: concrete('BOOLEAN') },
  ],
  searchTerms: ['formula', 'calculate', 'calculator', 'eval'],
  mirror: {
    kind: 'expression',
    precision: 'bounded',
    tolerance: { relative: 1e-12 },
    grammarVersion: 1,
  },
}

const scalarChainNode = (nodeType: string, inputType: string) => ({
  ...mathExpressionNode,
  schemaVersion: 2,
  nodeType,
  body: mathExpressionNode.body.map((item) => item.kind === 'group'
    ? { ...item, value: { ...item.value, type: concrete(inputType) } }
    : item),
})

const scalarChainIntNode = scalarChainNode('e2e.math.expression.scalar-chain-int', 'INT')
const scalarChainFloatNode = scalarChainNode('e2e.math.expression.scalar-chain-float', 'FLOAT')

const knownNode = (nodeType: string, displayName: string, type: string, fallback: number | boolean) => ({
  schemaVersion: 2,
  nodeType,
  version: 1,
  displayName,
  category: 'test',
  body: [
    {
      kind: 'input', id: 'source', required: false,
      type: concrete(type), default: fallback,
    },
    {
      kind: 'output', id: 'result', type: concrete(type),
      knownValue: { input: 'source' },
    },
  ],
})

const knownIntNode = knownNode('e2e.identity.int', 'Integer', 'INT', 0)
const knownFloatNode = knownNode('e2e.identity.float', 'Float', 'FLOAT', 0)
const knownBooleanNode = knownNode('e2e.identity.boolean', 'Boolean', 'BOOLEAN', false)

const sinkNode = {
  schemaVersion: 2,
  nodeType: 'e2e.mirror.sink',
  displayName: 'Sink',
  category: 'test',
  outputNode: true,
  signature: 'mirror-estimates-proof',
  body: [
    {
      kind: 'input',
      id: 'value',
      required: false,
      type: concrete('FLOAT'),
      default: 0,
      widget: { type: 'NUMBER', min: 0 },
    },
  ],
}

const scalarChainSinkNode = { ...sinkNode, schemaVersion: 2 }

const socketSinkNode = {
  schemaVersion: 2,
  nodeType: 'e2e.mirror.socket-sink',
  displayName: 'Socket-only destination',
  category: 'test',
  outputNode: true,
  signature: 'mirror-estimates-socket-proof',
  body: [{
    kind: 'input',
    id: 'value',
    required: true,
    pinFirst: true,
    type: concrete('BOOLEAN'),
  }],
}

const companion = (page: Page, nodeId: string, valueKey: string) =>
  page.evaluate((ids) => structuredClone(
    ((window.__dinksterTest!.renderer as unknown as {
      companions: Record<string, Record<string, unknown>>
    }).companions[ids.nodeId] ?? {})[ids.valueKey] ?? null,
  ), { nodeId, valueKey })

const sinkCompanion = (page: Page) => companion(page, 'sink', 'value')

const nodeResult = (page: Page, nodeId: string) =>
  page.evaluate((id) => structuredClone(
    window.__dinksterTest!.renderer!.getNodeOutputTexts()[id] ?? null,
  ), nodeId)

const mathResult = (page: Page) => nodeResult(page, 'math')

test('expression mirrors paint local estimates gated by execution.mirrorPreviews', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'no supervisor' }))
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/api/diagnostics', (route) => route.fulfill({ json: {} }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { version: 'mirror-estimates-proof', schemaWire: 2 },
    nodes: {
      'e2e.identity.int': knownIntNode,
      'e2e.identity.float': knownFloatNode,
      'e2e.identity.boolean': knownBooleanNode,
      'dinkster.math.expression': mathExpressionNode,
      'e2e.mirror.sink': sinkNode,
      'e2e.mirror.socket-sink': socketSinkNode,
    },
  } }))

  await page.goto('/')
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.size)).toBe(6)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow',
      formatVersion: 1,
      lineage: 'mirror-estimates-proof',
      root: 'g0',
      graphs: {
        g0: {
          id: 'g0',
          name: 'root',
          nodes: {
            math: {
              id: 'math',
              type: 'dinkster.math.expression',
              values: { expression: 'a + b if c else 0' },
              // A group with named keys stores the names themselves as
              // member keys, so its members are the ports values.a, values.b.
              dynamic: { values: { members: ['a', 'b', 'c'] } },
            },
            sink: { id: 'sink', type: 'e2e.mirror.sink', values: { value: 0 } },
            socket: { id: 'socket', type: 'e2e.mirror.socket-sink', values: {} },
            // The scene navigator starts at the first node, so the operands follow the math node.
            va: { id: 'va', type: 'e2e.identity.int', values: { source: 3 } },
            vb: { id: 'vb', type: 'e2e.identity.float', values: { source: 0.5 } },
            vc: { id: 'vc', type: 'e2e.identity.boolean', values: { source: true } },
          },
          links: {
            la: { id: 'la', from: { node: 'va', port: 'result' }, to: { node: 'math', port: 'values.a' } },
            lb: { id: 'lb', from: { node: 'vb', port: 'result' }, to: { node: 'math', port: 'values.b' } },
            lc: { id: 'lc', from: { node: 'vc', port: 'result' }, to: { node: 'math', port: 'values.c' } },
            ld: { id: 'ld', from: { node: 'math', port: 'float' }, to: { node: 'sink', port: 'value' } },
            le: { id: 'le', from: { node: 'math', port: 'boolean' }, to: { node: 'socket', port: 'value' } },
          },
          nets: {},
          reroutes: {},
          nextOrdinal: 10,
        },
      },
      view: { graphs: { g0: {
        nodes: {
          va: { position: { x: 20, y: 90 } },
          vb: { position: { x: 20, y: 210 } },
          vc: { position: { x: 20, y: 330 } },
          math: { position: { x: 300, y: 100 } },
          sink: { position: { x: 700, y: 120 } },
          socket: { position: { x: 700, y: 360 } },
        },
      } } },
    } as never, 'Mirror estimates')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })

  // No execution has run: the mirror estimate is the only companion source.
  await expect.poll(() => sinkCompanion(page)).toEqual({ value: 3.5, state: 'estimate' })
  await expect.poll(() => mathResult(page)).toEqual({
    text: 'Estimated locally\nfloat: 3.5\nint: 3\nboolean: true',
    estimate: true,
  })
  await expect.poll(() => page.evaluate(() => {
    const scene = window.__dinksterTest!.renderer!.getScene()
    const math = scene.nodes.find((node) => node.id === 'math')!
    const socket = scene.nodes.find((node) => node.id === 'socket')!
    return {
      inputs: math.layout.pins
        .filter((pin) => pin.direction === 'in' && pin.address.port.startsWith('values.'))
        .map((pin) => pin.type),
      outputs: math.layout.pins
        .filter((pin) => pin.direction === 'out' && pin.widgetTap !== true)
        .map((pin) => ({ port: pin.portId, type: pin.type, maybeAbsent: pin.maybeAbsent === true })),
      socketWidgetBacked: socket.layout.pins.find((pin) => pin.direction === 'in')?.widgetBacked === true,
    }
  })).toEqual({
    inputs: [
      { kind: 'union', names: ['FLOAT', 'INT', 'BOOLEAN'] },
      { kind: 'union', names: ['FLOAT', 'INT', 'BOOLEAN'] },
      { kind: 'union', names: ['FLOAT', 'INT', 'BOOLEAN'] },
      { kind: 'union', names: ['FLOAT', 'INT', 'BOOLEAN'] },
    ],
    outputs: [
      { port: 'float', type: { kind: 'concrete', name: 'FLOAT' }, maybeAbsent: false },
      { port: 'int', type: { kind: 'concrete', name: 'INT' }, maybeAbsent: false },
      { port: 'boolean', type: { kind: 'concrete', name: 'BOOLEAN' }, maybeAbsent: false },
    ],
    socketWidgetBacked: false,
  })
  await page.screenshot({ path: testInfo.outputPath('mirror-estimate-on.png'), animations: 'disabled' })

  const navigator = page.getByRole('listbox', { name: 'Canvas scene navigator' })
  await navigator.focus()
  await expect(navigator.getByRole('option', { name: /^Node: Math Expression/ }))
    .toContainText('live result estimated locally: float: 3.5, int: 3, boolean: true')
  await page.keyboard.press('Escape')

  const sinkWidget = page.getByTestId('canvas-widget-a11y')
    .filter({ has: page.getByText('Sink, value', { exact: true }) })
    .first()
  // The a11y widget list re-renders when companion values settle, which can
  // recreate the button right after focus and blur the tooltip away; retry
  // the focus+tooltip pair as one unit.
  await expect(async () => {
    await sinkWidget.focus()
    await expect(page.getByTestId('app-tooltip'))
      .toContainText('Mirrored estimate (computed locally, not executed): 3.5', { timeout: 1000 })
  }).toPass()

  // BOOLEAN known values participate in the same scalar mirror and update live.
  await page.evaluate(() => {
    window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'vc', inputId: 'source', value: false },
    })
  })
  await expect.poll(() => sinkCompanion(page)).toEqual({ value: 0, state: 'estimate' })
  await expect.poll(() => mathResult(page)).toEqual({
    text: 'Estimated locally\nfloat: 0\nint: 0\nboolean: false',
    estimate: true,
  })

  await page.evaluate(() => {
    window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'vc', inputId: 'source', value: true },
    })
  })

  // Invalid expressions clear dependants while retaining an error on the producer.
  await page.evaluate(() => {
    window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'math', inputId: 'expression', value: 'a +' },
    })
  })
  await expect.poll(() => sinkCompanion(page)).toBeNull()
  await expect.poll(() => mathResult(page)).toEqual({
    text: 'Preview error\nInvalid expression: unexpected token', error: true,
  })
  await page.locator('.canvas-stage').screenshot({
    path: testInfo.outputPath('expression-preview-error.png'),
    animations: 'disabled',
  })

  await page.evaluate(() => {
    window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'math', inputId: 'expression', value: 'a * b if c else 0' },
    })
  })
  await expect.poll(() => sinkCompanion(page)).toEqual({ value: 1.5, state: 'estimate' })
  await expect.poll(() => mathResult(page)).toEqual({
    text: 'Estimated locally\nfloat: 1.5\nint: 1\nboolean: true',
    estimate: true,
  })

  // Disconnecting an operand clears the estimate; reconnecting restores it.
  await page.evaluate(() => {
    window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'link.disconnect', params: { graphId: 'g0', linkId: 'lb' },
    })
  })
  await expect.poll(() => sinkCompanion(page)).toBeNull()
  await expect.poll(() => mathResult(page)).toBeNull()
  await page.evaluate(() => {
    window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'link.connect',
      params: { graphId: 'g0', from: { node: 'vb', port: 'result' }, to: { node: 'math', port: 'values.b' } },
    })
  })
  await expect.poll(() => sinkCompanion(page)).toEqual({ value: 1.5, state: 'estimate' })
  await expect.poll(() => mathResult(page)).toEqual({
    text: 'Estimated locally\nfloat: 1.5\nint: 1\nboolean: true',
    estimate: true,
  })

  // The execution.mirrorPreviews setting gates derivation entirely.
  await page.evaluate(() => {
    (window.__dinksterTest!.app as unknown as {
      settings: { set(id: string, value: unknown): void }
    }).settings.set('execution.mirrorPreviews', false)
  })
  await expect.poll(() => sinkCompanion(page)).toBeNull()
  await expect.poll(() => mathResult(page)).toBeNull()
  await page.screenshot({ path: testInfo.outputPath('mirror-estimate-off.png'), animations: 'disabled' })

  expect(pageErrors).toEqual([])
})

test('read-only Formula values round without changing exact editable or stored values', async ({ page }) => {
  expect([
    2 ** 70, 18446744073709551615n, -18446744073709551239n,
    '18446744073709551615', '-18446744073709551239',
  ].map(formatReadOnlyValue)).toEqual([
    '1180591620717411303424', '18446744073709551615', '-18446744073709551239',
    '18446744073709551615', '-18446744073709551239',
  ])
  expect(formatReadOnlyWidgetValue([0.5019607843137255, -0.000010203, 12.5], {
    widgetType: 'LIST', options: {}, element: { widgetType: 'FLOAT', options: { step: 0.1 } },
  })).toBe('0.502, -0.0000102, 12.5')
  const fields = [
    { id: 'decimal', type: 'FLOAT', value: 0.5019607843137255 },
    { id: 'tiny', type: 'FLOAT', value: -0.000010203 },
    { id: 'integer', type: 'INT', value: '18446744073709551615' },
    { id: 'text', type: 'STRING', value: '[0.5019607843137255]' },
  ]
  await page.route('/api/nodes*', route => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'shown-values-test', schemaWire: 2 }, nodes: { 'e2e.shown.values': {
      schemaVersion: 2, nodeType: 'e2e.shown.values', displayName: 'Shown values', category: 'test',
      body: [
        ...fields.map(field => ({ kind: 'input', id: field.id, type: concrete(field.type), required: true,
          widget: field.type === 'STRING' ? { type: 'STRING', multiline: false } : { type: 'NUMBER', step: field.type === 'INT' ? 1 : 0.1 } })),
        ...fields.map(field => ({ kind: 'output', id: `${field.id}Result`, type: concrete(field.type), mirror: { formula: field.id } })),
        { kind: 'output', id: 'listResult', type: { kind: 'list', element: concrete('FLOAT') }, mirror: { formula: '[decimal, tiny]' } },
      ],
    } },
  } }))
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.size)).toBe(1)
  await page.evaluate(async fields => {
    const app = window.__dinksterTest!.app
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'shown-values', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Shown values', nodes: { values: { id: 'values', type: 'e2e.shown.values',
        values: Object.fromEntries(fields.map(field => [field.id, field.value])), mirrorPreviews: true } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: { values: { position: { x: 100, y: 100 }, size: { width: 360, height: 100 } } } } } },
    }, 'Shown values')
    await app.enableWorkspaceAuthority()
  }, fields)
  await expect.poll(() => nodeResult(page, 'values')).toEqual({
    text: 'decimalresult: 0.502\ntinyresult: -0.0000102\nintegerresult: 18446744073709551615\ntextresult: [0.5019607843137255]\nlistresult: 0.502\n-0.0000102',
  })
  const point = await page.evaluate(() => {
    const r = window.__dinksterTest!.renderer!
    const n = r.getScene().nodes.find(n => n.id === 'values')!
    const row = n.layout.rows.find(row => row.kind === 'widget' && row.inputId === 'decimal')!
    const v = r.getViewport(), box = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: box.left + (n.x + n.layout.width - 70) * v.scale + v.x, y: box.top + (n.y + row.y + row.height / 2) * v.scale + v.y }
  })
  await page.mouse.click(point.x, point.y)
  const editor = page.getByTestId('widget-editor').locator('input')
  await expect(editor).toHaveValue('0.5019607843137255')
  await editor.press('Escape')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.values!.values))
    .toEqual(Object.fromEntries(fields.map(field => [field.id, field.value])))
})

test('scalar estimates propagate through calculated outputs with truthful provenance', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'no supervisor' }))
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/api/diagnostics', (route) => route.fulfill({ json: {} }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1,
    epoch: 1,
    dinkster: { version: 'scalar-propagation-proof', schemaWire: 2 },
    nodes: {
      'e2e.identity.int': knownIntNode,
      'e2e.math.expression.scalar-chain-int': scalarChainIntNode,
      'e2e.math.expression.scalar-chain-float': scalarChainFloatNode,
      'e2e.mirror.sink': scalarChainSinkNode,
    },
  } }))

  await page.goto('/')
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.size)).toBe(4)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow',
      formatVersion: 1,
      lineage: 'scalar-propagation-proof',
      root: 'g0',
      graphs: {
        g0: {
          id: 'g0',
          name: 'root',
          nodes: {
            third: {
              id: 'third', type: 'e2e.math.expression.scalar-chain-float', values: { expression: 'not a' },
              dynamic: { values: { members: ['a'] } },
            },
            primitive: {
              id: 'primitive', type: 'e2e.identity.int', values: { source: 2 },
            },
            first: {
              id: 'first', type: 'e2e.math.expression.scalar-chain-int', values: { expression: 'a + 0.5' },
              dynamic: { values: { members: ['a'] } },
            },
            second: {
              id: 'second', type: 'e2e.math.expression.scalar-chain-float', values: { expression: 'a + 1' },
              dynamic: { values: { members: ['a'] } },
            },
            sink: { id: 'sink', type: 'e2e.mirror.sink', values: { value: 0 } },
          },
          links: {
            l1: { id: 'l1', from: { node: 'primitive', port: 'result' }, to: { node: 'first', port: 'values.a' } },
            l2: { id: 'l2', from: { node: 'first', port: 'float' }, to: { node: 'second', port: 'values.a' } },
            l3: { id: 'l3', from: { node: 'second', port: 'float' }, to: { node: 'third', port: 'values.a' } },
            l4: { id: 'l4', from: { node: 'third', port: 'float' }, to: { node: 'sink', port: 'value' } },
          },
          nets: {},
          reroutes: {},
          nextOrdinal: 20,
        },
      },
      view: { graphs: { g0: {
        nodes: {
          primitive: { position: { x: 20, y: 120 } },
          first: { position: { x: 300, y: 90 } },
          second: { position: { x: 630, y: 90 } },
          third: { position: { x: 960, y: 90 } },
          sink: { position: { x: 1250, y: 120 } },
        },
      } } },
    } as never, 'Scalar estimate propagation')
    window.__dinksterTest!.renderer!.setViewport({ x: 20, y: 40, scale: 0.72 })
  })

  await expect.poll(() => nodeResult(page, 'first')).toEqual({
    text: 'Estimated locally\nfloat: 2.5\nint: 2\nboolean: true', estimate: true,
  })
  await expect.poll(() => nodeResult(page, 'second')).toEqual({
    text: 'Estimated locally\nfloat: 3.5\nint: 3\nboolean: true', estimate: true,
  })
  await expect.poll(() => nodeResult(page, 'third')).toEqual({
    text: 'Estimated locally\nfloat: 0\nint: 0\nboolean: false', estimate: true,
  })
  await expect.poll(() => companion(page, 'first', 'values.a')).toEqual({ value: 2 })
  await expect.poll(() => companion(page, 'second', 'values.a'))
    .toEqual({ value: 2.5, state: 'estimate' })
  await expect.poll(() => companion(page, 'third', 'values.a'))
    .toEqual({ value: 3.5, state: 'estimate' })
  await expect.poll(() => sinkCompanion(page)).toEqual({ value: 0, state: 'estimate' })

  await page.locator('.canvas-stage').screenshot({
    path: testInfo.outputPath('scalar-estimate-propagation.png'),
    animations: 'disabled',
  })

  const navigator = page.getByRole('listbox', { name: 'Canvas scene navigator' })
  await navigator.focus()
  await expect(navigator.locator('[data-active="true"]'))
    .toContainText('live result estimated locally: float: 0, int: 0, boolean: false')
  await page.keyboard.press('Escape')

  // A middle-node failure keeps its error and clears only its downstream suffix.
  await page.evaluate(() => {
    window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'second', inputId: 'expression', value: 'a / 0' },
    })
  })
  await expect.poll(() => nodeResult(page, 'first')).not.toBeNull()
  await expect.poll(() => nodeResult(page, 'second')).toEqual({
    text: 'Preview error\nDivision by zero', error: true,
  })
  await expect.poll(() => nodeResult(page, 'third')).toBeNull()
  await expect.poll(() => sinkCompanion(page)).toBeNull()
  await page.locator('.canvas-stage').screenshot({
    path: testInfo.outputPath('scalar-estimate-preview-error.png'),
    animations: 'disabled',
  })

  await page.evaluate(() => {
    window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'second', inputId: 'expression', value: 'a + 1' },
    })
  })
  await expect.poll(() => nodeResult(page, 'third')).not.toBeNull()

  // A freshly executed output is exact and wins over its local estimate.
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const compiled = app.compileTab(app.activeTab()!)
    if (!compiled?.ok) throw new Error(JSON.stringify(compiled?.diagnostics))
    const ref = { connection: compiled.artifact.connection, prompt: 'scalar-propagation-run-1' }
    const store = app.store as unknown as {
      register(ref: unknown, artifact: unknown, now: number): void
      apply(event: unknown): void
    }
    const now = Date.now()
    store.register(ref, compiled.artifact, now)
    store.apply({ kind: 'started', execution: ref, timestamp: now })
    store.apply({
      kind: 'nodeStates', execution: ref, timestamp: now,
      nodes: { first: { state: 'done', outputs: {
        float: { typeId: 'FLOAT', value: 9 },
        int: { typeId: 'INT', value: 9 },
        boolean: { typeId: 'BOOLEAN', value: true },
      } } },
    })
    store.apply({ kind: 'completed', execution: ref, timestamp: now })
  })
  await expect.poll(() => companion(page, 'second', 'values.a')).toEqual({ value: 9 })
  await expect.poll(() => nodeResult(page, 'first')).toBeNull()
  await expect.poll(() => nodeResult(page, 'second')).toEqual({
    text: 'Estimated locally\nfloat: 10\nint: 10\nboolean: true', estimate: true,
  })

  // Editing the source makes the recorded value stale; the local estimate
  // replaces it while mirrors are on, and the stale value remains distinct
  // when mirrors are disabled.
  await page.evaluate(() => {
    window.__dinksterTest!.app.activeTab()!.store.dispatch({
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'primitive', inputId: 'source', value: 4 },
    })
  })
  await expect.poll(() => companion(page, 'second', 'values.a'))
    .toEqual({ value: 4.5, state: 'estimate' })
  await expect.poll(() => nodeResult(page, 'second')).toEqual({
    text: 'Estimated locally\nfloat: 5.5\nint: 5\nboolean: true', estimate: true,
  })
  await page.evaluate(() => {
    (window.__dinksterTest!.app as unknown as {
      settings: { set(id: string, value: unknown): void }
    }).settings.set('execution.mirrorPreviews', false)
  })
  await expect.poll(() => companion(page, 'second', 'values.a')).toEqual({ value: 9, stale: true })
  await expect.poll(() => nodeResult(page, 'second')).toBeNull()

  expect(pageErrors).toEqual([])
})
