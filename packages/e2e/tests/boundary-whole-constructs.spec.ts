/**
 * A whole group or choice shown on a subgraph node.
 *
 * The contract under test: the subgraph node outside shows the group's own
 * members and the choice with its pick and fields, stored on that node;
 * entering the subgraph from it shows the definition's members followed by
 * the outer node's, with the outer values, and an edit there is written on
 * the outer node; the "Show ... on subgraph node"
 * menu item adds one whole item to the boundary, and undo removes it.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { boundaryItems, type Boundary } from '@dinkster/core'
import { expect, openRailPanel, subgraphMarkPoint, test, waitForWorkspaceReady, type Page } from './fixtures.js'

const proofDir = process.env['DINKSTER_SUBGRAPH_PROOF_DIR']
if (proofDir) mkdirSync(proofDir, { recursive: true })

const activeDoc = (page: Page) =>
  page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)

/** Widget rows of a scene node: flattened id, label and the shown value. */
const widgetRows = (page: Page, nodeId: string) =>
  page.evaluate((nodeId) => {
    type Row = { kind: string; inputId: string; label: string; derivedValue?: unknown; spec: { default?: unknown } }
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((n) => n.id === nodeId)!
    const values = (node as unknown as { node: { values: Record<string, unknown> } }).node.values
    return (node.layout.rows as unknown as Row[]).flatMap((row) => row.kind !== 'widget' ? [] : [{
      key: row.inputId,
      label: row.label,
      value: row.derivedValue ?? values[row.inputId] ?? row.spec.default,
    }])
  }, nodeId)

async function widgetPoint(page: Page, nodeId: string, valueKey: string): Promise<{ x: number; y: number }> {
  await expect.poll(() => page.evaluate(({ nodeId, valueKey }) => {
    const scene = window.__dinksterTest!.renderer!.getScene()
    const node = nodeId === 'inputs' ? scene.boundaryNodes.find((item) => item.side === 'inputs')
      : scene.nodes.find((item) => item.id === nodeId)
    return node?.layout.rows.some((row) => row.kind === 'widget' && row.inputId === valueKey) ?? false
  }, { nodeId, valueKey })).toBe(true)
  return page.evaluate(({ nodeId, valueKey }) => {
    const r = window.__dinksterTest!.renderer!
    const node = nodeId === 'inputs' ? r.getScene().boundaryNodes.find((n) => n.side === 'inputs')!
      : r.getScene().nodes.find((n) => n.id === nodeId)!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === valueKey)!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = r.getViewport()
    return {
      x: rect.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: rect.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y,
    }
  }, { nodeId, valueKey })
}

async function identityViewport(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
}

async function shot(page: Page, name: string): Promise<void> {
  if (proofDir) await page.getByTestId('graph-canvas').screenshot({ path: join(proofDir, `${name}.png`) })
}

test.beforeEach(async ({ page }) => {
  // Every node type here is registered by the page, so no backend is needed.
  await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$))).*/, (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'whole-constructs-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get() !== undefined)).toBe(true)
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const FLOAT = { kind: 'concrete', name: 'FLOAT' } as const
    const STRING = { kind: 'concrete', name: 'STRING' } as const
    const IMAGE = { kind: 'concrete', name: 'IMAGE' } as const
    app.registerSchemas([
      {
        type: 'Weigh', displayName: 'Weigh', category: 'test', source: 'v3', isOutputNode: true,
        body: [
          {
            kind: 'group', id: 'weights', displayName: 'Weights',
            value: { kind: 'input', id: 'w', type: FLOAT, optional: true, widget: { widgetType: 'FLOAT', options: {}, default: 0.5 } },
            keys: { kind: 'numbered', prefix: 'w', start: 0, pad: 0 }, grows: 'link', minMembers: 0, maxMembers: 8,
          },
          { kind: 'output', id: 'out', type: IMAGE },
        ],
      },
      {
        type: 'Mode', displayName: 'Mode', category: 'test', source: 'v3', isOutputNode: true,
        body: [
          { kind: 'input', id: 'title', type: STRING, optional: false, widget: { widgetType: 'STRING', options: {}, default: 'Title' } },
          {
            kind: 'choice', id: 'mode', displayName: 'Mode', required: true, shared: [],
            options: [
              { key: 'image', rows: [{ kind: 'input', id: 'strength', type: FLOAT, optional: false, widget: { widgetType: 'FLOAT', options: {}, default: 0.3 } }] },
              { key: 'text', rows: [{ kind: 'input', id: 'words', type: STRING, optional: false, widget: { widgetType: 'STRING', options: {}, default: '' } }] },
            ],
          },
          { kind: 'input', id: 'tail', type: STRING, optional: false, widget: { widgetType: 'STRING', options: {}, default: 'Tail' } },
          { kind: 'output', id: 'out', type: IMAGE },
        ],
      },
      {
        type: 'Feather', displayName: 'Feather', category: 'test', source: 'v3', isOutputNode: true,
        body: [
          {
            kind: 'typeChoice', id: 'src', displayName: 'Source', required: false, rows: [],
            variants: [
              { key: 'image', type: IMAGE, rows: [] },
              { key: 'mask', type: { kind: 'concrete', name: 'MASK' }, rows: [] },
            ],
          },
          { kind: 'output', id: 'out', type: IMAGE },
        ],
      },
      {
        type: 'OtherMode', displayName: 'Other mode', category: 'test', source: 'v3', isOutputNode: true,
        body: [{ kind: 'choice', id: 'mode', displayName: 'Mode', required: true, shared: [], options: [
          { key: 'first', rows: [] }, { key: 'second', rows: [] },
        ] }],
      },
    ] as never)
    await app.openDocument(
      {
        format: 'dinkster-workflow',
        formatVersion: 1,
        lineage: 'lineage-whole-constructs',
        root: 'g0',
        graphs: {
          g0: {
            id: 'g0', name: 'root',
            nodes: {
              i0: {
                id: 'i0', type: '#sub',
                dynamic: { mix: { members: ['w0', 'w1'] }, look: { selected: 'text' } },
                values: { 'mix.w0': 0.2, 'mix.w1': 0.8, 'look.words': 'portrait' },
              },
              peer: { id: 'peer', type: '#sub', dynamic: { look: { selected: 'image' } }, values: { 'look.strength': 0.9 } },
            },
            links: {}, nets: {}, reroutes: {}, nextOrdinal: 100,
          },
          sub: {
            id: 'sub', name: 'Detail pass',
            nodes: {
              n: { id: 'n', type: 'Weigh', dynamic: { weights: { members: ['w0'] } }, values: { 'weights.w0': 0.1 } },
              m: { id: 'm', type: 'Mode', dynamic: { mode: { selected: 'image' } }, values: {} },
              spare: { id: 'spare', type: 'Mode', dynamic: { mode: { selected: 'image' } }, values: {} },
              other: { id: 'other', type: 'OtherMode', values: {} },
            },
            links: {}, nets: {}, reroutes: {},
            boundary: {
              body: [
                { kind: 'input', id: 'mix', binds: { kind: 'construct', node: 'n', port: 'weights' } },
                { kind: 'input', id: 'look', binds: { kind: 'construct', node: 'm', port: 'mode' } },
              ],
            },
            nextOrdinal: 100,
          },
        },
        view: {
          graphs: {
            g0: { nodes: { i0: { position: { x: 200, y: 160 } } } },
            sub: { nodes: { n: { position: { x: 400, y: 120 } }, m: { position: { x: 400, y: 340 } }, spare: { position: { x: 700, y: 340 } }, other: { position: { x: 700, y: 120 } } } },
          },
        },
      },
      'WholeConstructs',
    )
  })
  await expect.poll(() => page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()
    return tab !== undefined && 'status' in tab.store && tab.store.doc.lineage === 'lineage-whole-constructs'
  })).toBe(true)
  await identityViewport(page)
})

test('the subgraph node shows the whole group and choice; entering shows definition members, then outer ones', async ({ page }) => {
  await expect.poll(() => widgetRows(page, 'i0')).toEqual([
    { key: 'mix.w0', label: expect.any(String), value: 0.2 },
    { key: 'mix.w1', label: expect.any(String), value: 0.8 },
    // The spare member a link-grown group offers, as on a plain node.
    { key: 'mix.w2', label: expect.any(String), value: 0.5 },
    { key: 'look', label: expect.any(String), value: 'text' },
    { key: 'look.words', label: expect.any(String), value: 'portrait' },
  ])
  await shot(page, 'outside')

  // The subgraph mark on the header enters the subgraph.
  const mark = await subgraphMarkPoint(page, 'i0')
  await page.mouse.dblclick(mark.x, mark.y)
  await openRailPanel(page, 'Boundary')
  await expect(page.getByTestId('boundary-panel')).toBeVisible()
  await identityViewport(page)

  // The definition's own member first, then the outer node's two, with its values.
  await expect.poll(() => widgetRows(page, 'n')).toEqual([
    { key: 'weights.w0', label: expect.any(String), value: 0.1 },
    { key: 'weights.w1', label: expect.any(String), value: 0.2 },
    { key: 'weights.w2', label: expect.any(String), value: 0.8 },
    { key: 'weights.w3', label: expect.any(String), value: 0.5 },
  ])
  // The outer pick reaches the inner choice.
  await expect.poll(() => widgetRows(page, 'm')).toEqual([
    { key: 'title', label: expect.any(String), value: 'Title' },
    { key: 'mode', label: expect.any(String), value: 'text' },
    { key: 'mode.words', label: expect.any(String), value: 'portrait' },
    { key: 'tail', label: expect.any(String), value: 'Tail' },
  ])
  await shot(page, 'entered')

  const title = await widgetPoint(page, 'm', 'title')
  await page.mouse.click(title.x, title.y)
  const text = page.locator('.widget-in-row-field input')
  await expect(text).toHaveValue('Title')
  await text.press('Tab')
  await expect(page.getByRole('option', { name: 'image', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')

  // The inner selector edits only the use it was entered through.
  const innerLeader = await widgetPoint(page, 'm', 'mode')
  await page.mouse.click(innerLeader.x, innerLeader.y)
  const option = page.getByRole('option', { name: 'image', exact: true })
  await expect(option).toBeVisible()
  await shot(page, 'inner-choice-menu')
  await option.click()
  await expect.poll(async () => (await activeDoc(page)).graphs['g0']!.nodes['i0']!.dynamic?.['look']?.selected).toBe('image')
  expect((await activeDoc(page)).graphs['sub']!.nodes['m']!.dynamic?.['mode']?.selected).toBe('image')
  await expect.poll(() => widgetRows(page, 'm')).toEqual([
    { key: 'title', label: expect.any(String), value: 'Title' },
    { key: 'mode', label: expect.any(String), value: 'image' },
    { key: 'mode.strength', label: expect.any(String), value: 0.3 },
    { key: 'tail', label: expect.any(String), value: 'Tail' },
  ])
  // A field the subgraph node does not store yet is still its own: the edit
  // lands outside, and the definition keeps nothing.
  await page.getByTestId('graph-canvas').focus()
  const strength = await widgetPoint(page, 'm', 'mode.strength')
  await page.mouse.click(strength.x, strength.y)
  const editor = page.getByTestId('widget-editor').locator('input')
  await expect(editor).toBeVisible()
  await editor.fill('0.65')
  await editor.press('Enter')
  await expect.poll(async () => (await activeDoc(page)).graphs['g0']!.nodes['i0']!.values['look.strength']).toBe(0.65)
  expect((await activeDoc(page)).graphs['sub']!.nodes['m']!.values).toEqual({})
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await activeDoc(page)).graphs['g0']!.nodes['i0']!.values['look.strength']).toBeUndefined()
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await activeDoc(page)).graphs['g0']!.nodes['i0']!.dynamic?.['look']?.selected).toBe('text')

  await page.getByRole('button', { name: 'Toggle right rail', exact: true }).click()
  const beforeFanout = await activeDoc(page)
  const sourceChoice = await widgetPoint(page, 'inputs', 'look')
  const mismatchedChoice = await widgetPoint(page, 'other', 'mode')
  await page.mouse.move(sourceChoice.x, sourceChoice.y)
  await page.mouse.down()
  await page.mouse.move(mismatchedChoice.x, mismatchedChoice.y, { steps: 12 })
  await page.mouse.up()
  await expect(page.getByText('These choices have different options, so one choice cannot set both.', { exact: true })).toBeVisible()
  expect(await activeDoc(page)).toEqual(beforeFanout)
  await shot(page, 'choice-fanout-refused')
  await page.locator('.dinkster-toast-message').filter({ hasText: 'These choices have different options' }).getByRole('button', { name: 'Dismiss notification' }).click()
  const targetChoice = await widgetPoint(page, 'spare', 'mode')
  await page.mouse.move(sourceChoice.x, sourceChoice.y)
  await page.mouse.down()
  await page.mouse.move(targetChoice.x, targetChoice.y, { steps: 12 })
  await page.mouse.up()
  await expect.poll(async () => boundaryItems((await activeDoc(page)).graphs['sub']!.boundary as Boundary, 'inputs')
    .find((item) => item.id === 'look')?.alsoBinds).toEqual([{ kind: 'construct', node: 'spare', port: 'mode' }])
  await expect.poll(() => widgetRows(page, 'spare')).toContainEqual({ key: 'mode', label: expect.any(String), value: 'text' })
  const canvas = (await page.getByTestId('graph-canvas').boundingBox())!
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height - 140)
  await shot(page, 'choice-fanout')
  await page.getByTestId('graph-canvas').focus()
  await page.keyboard.press('Control+z')
  await expect.poll(() => activeDoc(page)).toEqual(beforeFanout)
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(() => widgetRows(page, 'spare')).toContainEqual({ key: 'mode', label: expect.any(String), value: 'text' })
  const sharedChoice = await widgetPoint(page, 'spare', 'mode')
  await page.mouse.click(sharedChoice.x, sharedChoice.y)
  await page.getByRole('option', { name: 'image', exact: true }).click()
  await expect.poll(() => widgetRows(page, 'm')).toContainEqual({ key: 'mode', label: expect.any(String), value: 'image' })
  await expect.poll(async () => (await activeDoc(page)).graphs['g0']!.nodes['i0']!.dynamic?.['look']?.selected).toBe('image')
  expect((await activeDoc(page)).graphs['g0']!.nodes['peer']).toEqual(beforeFanout.graphs['g0']!.nodes['peer'])
  expect((await activeDoc(page)).graphs['sub']!.nodes).toEqual(beforeFanout.graphs['sub']!.nodes)
  await page.keyboard.press('Control+z')
  await expect.poll(() => widgetRows(page, 'm')).toContainEqual({ key: 'mode', label: expect.any(String), value: 'text' })
  await page.keyboard.press('Control+z')
  await expect.poll(() => activeDoc(page)).toEqual(beforeFanout)

  // Show the spare node's choice on the subgraph node from its own row's
  // menu, which offers the whole choice and not its dropdown as a field.
  const before = (await activeDoc(page)).graphs['sub']!.boundary
  const point = await widgetPoint(page, 'spare', 'mode')
  await page.mouse.click(point.x, point.y, { button: 'right' })
  const item = page.locator('[data-item-id="core.boundary.showWhole.mode"]')
  await expect(item).toContainText('Show Mode on subgraph node')
  await expect(page.locator('[data-item-id="core.widget.subgraphNode.show"]')).toHaveCount(0)
  if (proofDir) await page.screenshot({ path: join(proofDir, 'menu.png') })
  await item.click()
  await expect.poll(async () => boundaryItems((await activeDoc(page)).graphs['sub']!.boundary as Boundary | undefined, 'inputs').map((i) => i.binds)).toEqual([
    { kind: 'construct', node: 'n', port: 'weights' },
    { kind: 'construct', node: 'm', port: 'mode' },
    { kind: 'construct', node: 'spare', port: 'mode' },
  ])

  // A child cannot overlap the whole choice, and the menu explains why.
  const shownPoint = await widgetPoint(page, 'spare', 'mode.strength')
  await page.mouse.click(shownPoint.x, shownPoint.y, { button: 'right' })
  await expect(page.locator('[data-item-id="core.boundary.showWhole.mode"]')).toHaveCount(0)
  const blockedChild = page.locator('[data-item-id="core.widget.subgraphNode.show"]')
  await expect(blockedChild).toHaveAttribute('aria-disabled', 'true')
  await expect(blockedChild).toHaveAttribute('data-tooltip-label', 'This field is already shown as part of "Mode". Remove that first.')
  await shot(page, 'overlapping-child-menu')
  await page.keyboard.press('Escape')

  await expect(page.getByTestId('graph-canvas')).toBeFocused()
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await activeDoc(page)).graphs['sub']!.boundary).toEqual(before)
})

test('group and choice child taps refuse Outputs drops at the pin without changing the document', async ({ page }) => {
  const mark = await subgraphMarkPoint(page, 'i0')
  await page.mouse.dblclick(mark.x, mark.y)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().graphId)).toBe('sub')
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.85 }))
  for (const [nodeId, tap, reason] of [
    ['n', 'weights.w0', /is inside Weights, so it cannot be a subgraph output on its own\./],
    ['m', 'mode.words', /words is part of the Mode choice, so it cannot be a subgraph output on its own\./],
  ] as const) {
    await widgetPoint(page, nodeId, tap)
    const before = await activeDoc(page)
    const points = await page.evaluate(({ nodeId, tap }) => {
      const renderer = window.__dinksterTest!.renderer!
      const scene = renderer.getScene()
      const node = scene.nodes.find((node) => node.id === nodeId)!
      const pin = node.layout.pins.find((pin) => pin.widgetTap && pin.portId === tap)!
      const output = scene.boundaryNodes.find((node) => node.side === 'outputs')!
      const add = output.layout.pins.find((pin) => pin.portId === '__add__')!
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      const viewport = renderer.getViewport()
      const point = (x: number, y: number) => ({ x: rect.left + viewport.x + x * viewport.scale, y: rect.top + viewport.y + y * viewport.scale })
      return { from: point(node.x + node.layout.width, node.y + pin.y), to: point(output.x, output.y + add.y) }
    }, { nodeId, tap })
    await page.mouse.move(points.from.x - 20, points.from.y)
    await page.mouse.move(points.from.x, points.from.y)
    await page.mouse.down()
    await page.mouse.move(points.to.x, points.to.y, { steps: 12 })
    await page.mouse.up()
    await expect(page.getByText(reason)).toBeVisible()
    expect(await activeDoc(page)).toEqual(before)
    await shot(page, `${nodeId}-output-refused`)
  }
})

test('a subgraph node does not offer to clear a variant its definition picks inside', async ({ page }) => {
  await page.evaluate(async () => {
    const shown = (selected?: string) => ({
      id: selected === undefined ? 'bare' : 'picked', name: 'Feather pass',
      nodes: { f: { id: 'f', type: 'Feather', values: {}, ...(selected !== undefined ? { dynamic: { src: { selected } } } : {}) } },
      links: {}, nets: {}, reroutes: {}, nextOrdinal: 100,
      boundary: { body: [{ kind: 'input', id: 'feather', binds: { kind: 'construct', node: 'f', port: 'src' } }] },
    })
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'lineage-definition-pick', root: 'g0',
      graphs: {
        g0: {
          id: 'g0', name: 'root', links: {}, nets: {}, reroutes: {}, nextOrdinal: 100,
          nodes: {
            p: { id: 'p', type: '#picked', values: {}, dynamic: { feather: { selected: 'mask' } } },
            b: { id: 'b', type: '#bare', values: {}, dynamic: { feather: { selected: 'mask' } } },
          },
        },
        picked: shown('image'),
        bare: shown(),
      },
      view: { graphs: { g0: { nodes: { p: { position: { x: 200, y: 160 } }, b: { position: { x: 200, y: 400 } } } } } },
    } as never, 'DefinitionPick')
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.lineage)).toBe('lineage-definition-pick')
  await identityViewport(page)
  const clearOn = async (nodeId: string) => {
    await expect.poll(() => page.evaluate((id) => window.__dinksterTest!.renderer!.getScene().nodes.some((item) => item.id === id), nodeId)).toBe(true)
    const point = await page.evaluate((nodeId) => {
      const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === nodeId)!
      const pin = node.layout.pins.find((item) => item.portId === 'feather')!
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: rect.left + node.x, y: rect.top + node.y + pin.y }
    }, nodeId)
    await page.mouse.click(point.x, point.y, { button: 'right' })
    return page.locator('[data-item-id="core.slot.specialize.clear"]')
  }
  // Cleared, this node would run the definition's variant, so clearing is not offered.
  await expect(await clearOn('p')).toHaveCount(0)
  if (proofDir) await page.screenshot({ path: join(proofDir, 'clear-variant.png') })
  await page.keyboard.press('Escape')
  // Where the definition picks nothing, clearing gives none, as on a plain node.
  await expect(await clearOn('b')).toHaveAttribute('aria-disabled', 'false')
  await page.keyboard.press('Escape')
})

test('entered whole-group file imports reserve space only for their own alias', async ({ page }) => {
  await page.route('**/api/mounts', (route) => route.fulfill({ json: { mounts: [], importMount: 'uploads' } }))
  let refuse!: () => void
  const response = new Promise<void>((resolve) => { refuse = resolve })
  await page.route('**/api/assets/media?*', async (route) => {
    await response
    await route.fulfill({ status: 400, json: { error: 'unsupported-media', message: 'Unsupported image' } })
  })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'FileGroup', displayName: 'File group', category: 'test', source: 'v3', isOutputNode: true,
      body: [{
        kind: 'group', id: 'files', displayName: 'Files',
        value: { kind: 'input', id: 'file', type: { kind: 'concrete', name: 'ASSET' }, optional: true,
          widget: { widgetType: 'ASSET', options: { accept: ['image/png'] }, default: null } },
        keys: { kind: 'numbered', prefix: 'f', start: 0, pad: 0 }, grows: 'link', minMembers: 0, maxMembers: 4,
      }],
    }] as never)
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'lineage-file-import-alias', root: 'g0',
      graphs: {
        g0: { id: 'g0', name: 'root', links: {}, nets: {}, reroutes: {}, nextOrdinal: 100,
          nodes: { i0: { id: 'i0', type: '#sub', values: {}, dynamic: { outer: { members: ['f0'] }, files: { members: ['f0'] } } } } },
        sub: { id: 'sub', name: 'Files', links: {}, nets: {}, reroutes: {}, nextOrdinal: 100,
          nodes: {
            first: { id: 'first', type: 'FileGroup', values: {} },
            second: { id: 'second', type: 'FileGroup', values: {} },
          },
          boundary: { body: [
            { kind: 'input', id: 'outer', binds: { kind: 'construct', node: 'first', port: 'files' } },
            { kind: 'input', id: 'files', binds: { kind: 'construct', node: 'second', port: 'files' } },
          ] },
        },
      },
      view: { graphs: {
        g0: { nodes: { i0: { position: { x: 200, y: 160 } } } },
        sub: { nodes: { first: { position: { x: 430, y: 140 } }, second: { position: { x: 720, y: 140 } } } },
      } },
    } as never, 'FileImports')
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.lineage)).toBe('lineage-file-import-alias')
  await identityViewport(page)
  const mark = await subgraphMarkPoint(page, 'i0')
  await page.mouse.dblclick(mark.x, mark.y)
  await identityViewport(page)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.85 }))
  const point = await widgetPoint(page, 'inputs', 'outer.f0')
  await page.mouse.click(point.x, point.y)
  const quickList = page.locator('[data-editor-surface="asset-quick-list"]')
  await expect(quickList.getByRole('textbox')).toBeVisible()
  const before = await activeDoc(page)
  await quickList.locator('input[type="file"]').setInputFiles({
    name: 'boundary.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
  })
  const status = page.getByTestId('asset-field-import-status')
  await expect(status).toHaveCount(1)
  await expect(status).toBeVisible()
  const statusRows = () => page.evaluate(() => {
    const panel = window.__dinksterTest!.renderer!.getScene().boundaryNodes.find((node) => node.side === 'inputs')!
    const rows = panel.layout.rows as readonly { kind: string; valueKey?: string; height: number }[]
    return rows.flatMap((row) => row.kind === 'fieldStatus' ? [{ key: row.valueKey, height: row.height }] : [])
  })
  await expect.poll(statusRows).toEqual([{ key: 'outer.f0', height: expect.any(Number) }])
  const pendingHeight = (await statusRows())[0]!.height
  if (proofDir) await page.screenshot({ path: join(proofDir, 'file-import-pending.png') })
  refuse()
  await expect(status).toHaveAttribute('data-phase', 'refused')
  await expect.poll(async () => (await statusRows()).map((row) => row.key)).toEqual(['outer.f0'])
  await expect.poll(async () => (await statusRows())[0]!.height).toBeLessThan(pendingHeight)
  expect(await activeDoc(page)).toEqual(before)
  if (proofDir) await page.screenshot({ path: join(proofDir, 'file-import-refused.png') })
  await status.getByRole('button', { name: 'Details', exact: true }).click()
  const details = page.getByRole('dialog', { name: 'File not added', exact: true })
  await expect(details).toBeVisible()
  await expect(details).toContainText('Unsupported image')
  if (proofDir) await page.screenshot({ path: join(proofDir, 'file-import-details.png') })
  await page.keyboard.press('Escape')
  await expect(details).toHaveCount(0)
})
