// @vitest-environment happy-dom

import { buildScene, defaultTokens, layoutNodeBadges, minimizeArrowRect, subgraphBadge } from '@dinkster/canvas'
import { asGraphDefId, asNodeId, asPortId, boundaryItems, documentResolver, registerCatalog, setLocale, type NodeSchema, type WorkflowDocument } from '@dinkster/core'
import { render } from 'solid-js/web'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppState, pushGraph, truncateGraphStack } from '../src/app-state.js'
import { BoundaryPanel } from '../src/BoundaryPanel.js'
import { canvasMeasures } from '../src/canvas-measures.js'
import { prepareWorkflowApp } from './fixtures/workflow-app.js'

const apps: AppState[] = []

const blend: NodeSchema = {
  type: 'BlendTest',
  displayName: 'Blend',
  category: 'test',
  source: 'v3',
  isOutputNode: false,
  body: [
    { kind: 'input', id: 'image', displayName: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
    { kind: 'input', id: 'mask', displayName: 'mask', type: { kind: 'concrete', name: 'MASK' }, optional: true },
    {
      kind: 'input', id: 'strength', displayName: 'strength', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
      widget: { widgetType: 'FLOAT', options: { min: 0, max: 1, step: 0.05 }, default: 0.5 },
    },
    {
      kind: 'input', id: 'mode', displayName: 'mode', type: { kind: 'concrete', name: 'COMBO' }, optional: false,
      widget: { widgetType: 'COMBO', options: { options: ['as is', 'screen'] }, default: 'as is' },
    },
    { kind: 'output', id: 'out', displayName: 'image', type: { kind: 'concrete', name: 'IMAGE' } },
  ],
}

const blendDocument = (): WorkflowDocument => ({
  format: 'dinkster-workflow',
  formatVersion: 1,
  lineage: 'boundary-panel-component',
  root: 'g0',
  graphs: {
    g0: {
      id: 'g0', name: 'root', links: {}, nets: {}, reroutes: {}, nextOrdinal: 3,
      nodes: {
        occ: { id: 'occ', type: '#sub', values: {} },
        occ2: { id: 'occ2', type: '#sub', values: {} },
      },
    },
    sub: {
      id: 'sub', name: 'Soften', links: {}, nets: {}, reroutes: {}, nextOrdinal: 3,
      nodes: {
        n1: { id: 'n1', type: 'BlendTest', values: { strength: 0.45 } },
        n2: { id: 'n2', type: 'BlendTest', title: 'Blur', values: {} },
      },
      boundary: {
        body: [
          { kind: 'input', id: 'image', binds: { kind: 'port', node: 'n1', port: 'image' }, alsoBinds: [{ kind: 'port', node: 'n2', port: 'image' }] },
          { kind: 'input', id: 'mask', binds: { kind: 'port', node: 'n1', port: 'mask' } },
          { kind: 'input', id: 'strength', displayName: 'Strength', binds: { kind: 'port', node: 'n1', port: 'strength' }, promoted: true },
          { kind: 'input', id: 'mode', binds: { kind: 'port', node: 'n1', port: 'mode' }, promoted: true },
          { kind: 'output', id: 'out', binds: { kind: 'port', node: 'n1', port: 'out' } },
        ],
      },
    },
  },
  view: {
    graphs: {
      g0: { nodes: { occ: { position: { x: 0, y: 0 } }, occ2: { position: { x: 300, y: 0 } } } },
      sub: { nodes: { n1: { position: { x: 10, y: 20 } }, n2: { position: { x: 10, y: 300 } } } },
    },
  },
} as unknown as WorkflowDocument)

const mountPanel = async (options: { inside?: boolean; schema?: NodeSchema; document?: WorkflowDocument } = {}) => {
  const app = prepareWorkflowApp(new AppState())
  apps.push(app)
  const backend = app.backends.get()[0]!
  const schema = options.schema ?? blend
  backend.registry.set({
    connection: backend.id,
    hash: 'boundary-panel-test',
    schemas: new Map([[schema.type, schema]]),
    diagnostics: [],
    resolve: (type) => type === schema.type ? schema : undefined,
  })
  expect(await app.openDocument(options.document ?? blendDocument(), 'Boundary component')).toEqual([])
  const tab = app.activeTab()!
  // Drill in through the real occurrence so navigation survives the
  // document-change reconciler (graphStack.length === instancePath.length + 1).
  if (options.inside !== false) pushGraph(tab, 'sub', 'occ')
  const root = document.createElement('div')
  document.body.append(root)
  const unmount = render(() => <BoundaryPanel app={app} />, root)
  return { app, tab, root, unmount }
}

const rowOf = (root: HTMLElement, id: string) =>
  root.querySelector<HTMLElement>(`[data-entry-id="${id}"]`)!
const select = (root: HTMLElement, id: string) => rowOf(root, id).click()
const settings = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-testid="boundary-settings"]')
const idle = (root: HTMLElement) => vi.waitFor(() => expect(root.querySelector('[aria-busy="true"]')).toBeNull())
const itemOf = (app: AppState, id: string) => {
  const boundary = app.activeTab()!.store.doc.graphs.sub!.boundary
  return [...boundaryItems(boundary, 'inputs'), ...boundaryItems(boundary, 'outputs')].find((item) => item.id === id)
}

beforeEach(() => setLocale('en'))
afterEach(() => {
  for (const app of apps.splice(0)) app.dispose()
  vi.restoreAllMocks()
  document.body.replaceChildren()
  localStorage.clear()
})

const delayDispatch = (app: AppState) => {
  const dispatch = app.dispatchTo.bind(app)
  const releases: Array<(accepted: boolean) => void> = []
  vi.spyOn(app, 'dispatchTo').mockImplementation((tab, invocation) => new Promise<ReturnType<AppState['dispatchTo']>>((resolve) => {
    releases.push((accepted) => resolve(accepted ? dispatch(tab, invocation) : {
      ok: false,
      diagnostics: [{ severity: 'error', origin: 'command', code: 'command.refused', message: 'Boundary edit refused for test' }],
    }))
  }) as unknown as ReturnType<AppState['dispatchTo']>)
  return releases
}

describe('BoundaryPanel rows and settings', () => {
  it.each(['direct', 'background'] as const)('uses existing frame clearance for %s wall-label edits', async (mode) => {
    const source = blendDocument()
    const workflow = { ...source, graphs: { ...source.graphs, g0: { ...source.graphs.g0!, nodes: {
      ...source.graphs.g0!.nodes,
      exact: { id: asNodeId('exact'), type: '#sub', values: {} },
      right: { id: asNodeId('right'), type: '#sub', values: {} },
    } } }, view: { graphs: { ...source.view.graphs,
      g0: { nodes: {
        occ: { position: { x: 200, y: 100 }, frame: { open: true, width: 900, height: 800, origin: { x: 250, y: 100 } } },
        occ2: { position: { x: 1200, y: 100 }, frame: { open: true, width: 900, height: 800 } },
        exact: { position: { x: 2200, y: 100 }, frame: { open: true, width: 900, height: 800, origin: { x: 160, y: 100 } } },
        right: { position: { x: 3200, y: 100 }, frame: { open: true, height: 800, origin: { x: 250, y: 100 } } },
      } },
    } } }
    const { app, tab, unmount } = await mountPanel({ document: workflow })
    const dispatch = mode === 'direct' ? app.dispatchTo.bind(app) : app.dispatchEditInBackground.bind(app)
    const scene = () => buildScene({ document: tab.store.doc, graphId: 'g0',
      resolve: app.registryForTab(tab)!.resolve, tokens: defaultTokens,
      ...canvasMeasures(() => app.widgetRegistryForTab(tab)) })
    const before = tab.store.doc
    const original = scene()
    const positions = (value: ReturnType<typeof scene>) => value.nodes.filter((node) => node.source !== undefined)
      .map((node) => ({ id: node.id, x: node.x, y: node.y }))
    expect((await dispatch(tab, { command: 'boundary.renameItem', params: {
      graphId: 'sub', side: 'outputs', itemId: 'out', displayName: 'a much longer wall label',
    } })).ok).toBe(true)
    const after = scene()
    expect(positions(after)).toEqual(positions(original))
    const roomy = after.nodes.find((node) => node.id === 'occ')!
    expect({ x: roomy.x, width: roomy.layout.width }).toEqual({ x: 200, width: 900 })
    // The 24-character label reaches the 140-unit cap plus 20 units of padding.
    const exact = after.nodes.find((node) => node.id === 'exact')!
    expect({ x: exact.x, width: exact.layout.width }).toEqual({ x: 2200, width: 900 })
    for (const id of ['occ2', 'right']) {
      const tightBefore = original.nodes.find((node) => node.id === id)!
      const tightAfter = after.nodes.find((node) => node.id === id)!
      expect(tightAfter.x).toBeLessThan(tightBefore.x)
      expect(tightAfter.x + tightAfter.layout.width).toBe(tightBefore.x + tightBefore.layout.width + tightBefore.x - tightAfter.x)
    }
    const renamed = tab.store.doc
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc.view).toEqual(before.view)
    expect(tab.store.doc.graphs.sub!.boundary).toEqual(before.graphs.sub!.boundary)
    expect(tab.store.redo()).toBe(true)
    expect(tab.store.doc.view).toEqual(renamed.view)
    expect(positions(scene())).toEqual(positions(original))
    unmount()
  })

  it.each((['direct', 'background'] as const).flatMap((mode) => [false, true].flatMap((repeat) =>
    (['inputs', 'outputs'] as const).map((side) => ({ mode, repeat, side })))))(
    'keeps open shared frame contents fixed through $mode $side wall edits and Undo with Repeat $repeat', async ({ mode, repeat, side }) => {
    const source = blendDocument()
    const workflow = { ...source, graphs: { ...source.graphs,
      g0: { ...source.graphs.g0!, nodes: Object.fromEntries(Object.entries(source.graphs.g0!.nodes).map(([id, node]) =>
        [id, { ...node, ...(repeat ? { region: { kind: 'repeat' as const, countPort: asPortId('$times') } } : {}) }])) },
      sub: { ...source.graphs.sub!,
      nodes: { ...source.graphs.sub!.nodes, nest: { id: asNodeId('nest'), type: '#inner', values: {} } }, boundary: {
      body: [{ kind: 'output' as const, id: asPortId('out'), displayName: 'value',
        binds: { kind: 'port' as const, node: asNodeId('n1'), port: asPortId('out') } }],
    } }, inner: { ...source.graphs.sub!, id: asGraphDefId('inner'), boundary: { body: [] } } }, view: { ...source.view, graphs: { ...source.view.graphs,
      g0: { nodes: Object.fromEntries(Object.entries(source.view.graphs.g0!.nodes).map(([id, view]) =>
        [id, { ...view, frame: { open: true, width: 600, height: 800 } }])) },
      sub: { nodes: { ...source.view.graphs.sub!.nodes,
        nest: { position: { x: 30, y: 500 }, frame: { open: true, width: 420, height: 500 } } } },
      inner: source.view.graphs.sub!,
    } } }
    const { app, tab, unmount } = await mountPanel({ document: workflow })
    const dispatch = mode === 'direct' ? app.dispatchTo.bind(app) : app.dispatchEditInBackground.bind(app)
    const scene = () => buildScene({ document: tab.store.doc, graphId: 'g0',
      resolve: app.registryForTab(tab)!.resolve, tokens: defaultTokens,
      ...canvasMeasures(() => app.widgetRegistryForTab(tab)) })
    const positions = () => scene().nodes.filter((node) => node.source !== undefined)
      .map((node) => ({ id: node.id, x: node.x, y: node.y }))
    const before = tab.store.doc
    const original = positions()
    const frames = () => scene().nodes.filter((node) => node.frame !== undefined)
      .map((node) => ({ id: node.id, y: node.y, height: node.layout.height }))
    const originalFrames = frames()
    const headers = () => scene().nodes.filter((node) => node.source === undefined && node.frame !== undefined)
      .map((node) => ({ id: node.id, arrow: minimizeArrowRect(node),
        marks: layoutNodeBadges(node, [subgraphBadge(2)], { tokens: defaultTokens }),
        controls: node.layout.pins.filter((pin) => pin.repeatControl !== undefined)
          .map((pin) => ({ id: pin.portId, x: node.x + pin.x!, y: node.y + pin.y })),
        rows: node.layout.rows.flatMap((row) => row.kind === 'widget' && row.repeatPin === undefined
          ? [{ x: node.x + row.inset, y: node.y + row.y, width: row.width }] : []),
      }))
    const originalHeaders = headers()
    const edges = () => scene().nodes.filter((node) => node.source === undefined && node.frame !== undefined)
      .map((node) => side === 'inputs' ? node.x + node.layout.width : node.x)
    const oppositeEdges = edges()
    expect(original).toHaveLength(10)
    expect((await dispatch(tab, { command: 'boundary.addItem', params: {
      graphId: 'sub', side, node: 'n2', port: side === 'inputs' ? 'image' : 'out', itemId: 'second', displayName: 'value 2',
    } })).ok).toBe(true)
    expect(positions()).toEqual(original)
    expect(frames()).toEqual(originalFrames)
    expect(edges()).toEqual(oppositeEdges)
    if (!repeat) expect(headers()).toEqual(originalHeaders)
    const added = tab.store.doc
    expect((await dispatch(tab, { command: 'boundary.renameItem', params: {
      graphId: 'sub', side, itemId: 'second', displayName: 'a much longer wall label',
    } })).ok).toBe(true)
    expect(positions()).toEqual(original)
    expect(frames()).toEqual(originalFrames)
    const renamed = tab.store.doc
    const widths = scene().nodes.filter((node) => node.frame !== undefined).map((node) => node.layout.width)
    const removed = await dispatch(tab, { command: 'boundary.unbind', params: {
      graphId: 'sub', side, itemId: 'second', node: 'n2', port: side === 'inputs' ? 'image' : 'out',
    } })
    expect(removed.ok, JSON.stringify(removed.diagnostics)).toBe(true)
    expect(positions()).toEqual(original)
    expect(scene().nodes.filter((node) => node.frame !== undefined).map((node) => node.layout.width)).toEqual(widths)
    for (const expected of [renamed, added, before]) {
      expect(tab.store.undo()).toBe(true)
      expect(tab.store.doc.graphs.sub!.boundary).toEqual(expected.graphs.sub!.boundary)
      expect(tab.store.doc.view).toEqual(expected.view)
      expect(positions()).toEqual(original)
    }
    unmount()
  })

  it('opens an existing broken row with its explanation and keeps valid rows editable', async () => {
    const source = blendDocument()
    const sub = source.graphs.sub!
    const workflow: WorkflowDocument = { ...source, graphs: { ...source.graphs, sub: { ...sub, boundary: {
      body: sub.boundary!.body.map((row) => row.kind === 'input' && row.id === 'mask'
        ? { ...row, binds: { kind: 'port', node: asNodeId('n1'), port: asPortId('removed') } }
        : row),
    } } } }
    const { root, unmount } = await mountPanel({ document: workflow })
    select(root, 'mask')
    expect(root.querySelector('[data-testid="boundary-diag"]')?.textContent).toContain('removed')
    select(root, 'strength')
    expect(root.querySelector('[data-testid="boundary-settings"]')?.textContent).toContain('Strength')
    expect(root.querySelector<HTMLInputElement>('[data-testid="boundary-help-input"]')!.disabled).toBe(false)
    unmount()
  })

  it('edits help and Show for a whole choice and removes its complete exposure in one undo step', async () => {
    const schema: NodeSchema = { ...blend, body: blend.body.map((row) => row.kind === 'input' && row.id === 'mode'
      ? { kind: 'choice', id: 'mode', options: [{ key: 'a', rows: [] }, { key: 'b', rows: [] }], shared: [], required: true }
      : row) }
    const source = blendDocument()
    const sub = source.graphs.sub!
    const workflow = { ...source, graphs: { ...source.graphs, sub: { ...sub, boundary: {
      body: sub.boundary!.body.map((row) => row.kind === 'input' && row.id === 'mode'
        ? { kind: 'input', id: 'mode', binds: { kind: 'construct', node: 'n1', port: 'mode' } }
        : row),
    } } } } as WorkflowDocument
    const { app, tab, root, unmount } = await mountPanel({ schema, document: workflow })
    select(root, 'mode')
    const wire = root.querySelector<HTMLInputElement>('[data-testid="boundary-wire-drawn"]')!
    expect(wire.checked).toBe(true)
    wire.click()
    await idle(root)
    expect(itemOf(app, 'mode')?.wireHidden).toBe(true)
    expect(tab.store.undo()).toBe(true)
    await idle(root)
    expect(itemOf(app, 'mode')?.wireHidden).toBeUndefined()
    const help = root.querySelector<HTMLInputElement>('[data-testid="boundary-help-input"]')!
    help.value = 'Choose the treatment'
    help.dispatchEvent(new Event('input', { bubbles: true }))
    help.dispatchEvent(new Event('change', { bubbles: true }))
    await idle(root)
    expect(itemOf(app, 'mode')?.tooltip).toBe('Choose the treatment')
    const show = root.querySelector<HTMLButtonElement>('[data-testid="boundary-show-select"]')!
    show.click()
    const linked = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((element) => element.textContent?.includes('image is plugged in'))
    expect(linked).toBeDefined()
    linked!.click()
    await idle(root)
    expect(itemOf(app, 'mode')?.visible).toEqual({ formula: 'linked(image)' })
    const beforeRemove = tab.store.doc
    root.querySelector<HTMLButtonElement>('[data-testid="boundary-remove"]')!.click()
    await idle(root)
    expect(root.querySelector('.dinkster-confirmation')).toBeNull()
    expect(itemOf(app, 'mode')).toBeUndefined()
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc).toEqual(beforeRemove)
    unmount()
  })

  it('hides a named shared button immediately, preserves pending and refusal protections, and undoes only its exposure', async () => {
    const schema: NodeSchema = { ...blend, body: [...blend.body,
      { kind: 'button', id: 'reset', label: 'Reset strength', steps: [{ step: 'set', field: 'strength', value: { formula: '0.5' } }] },
    ] }
    const source = blendDocument()
    const sub = source.graphs.sub!
    const workflow: WorkflowDocument = { ...source, graphs: { ...source.graphs, sub: { ...sub, boundary: {
      body: [...sub.boundary!.body, { kind: 'button', id: 'reset', node: asNodeId('n1'), button: 'reset' }],
    } } } }
    const { app, tab, root, unmount } = await mountPanel({ schema, document: workflow })
    select(root, 'reset')
    const button = (name: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent?.trim() === name)!
    const before = tab.store.doc
    const releases = delayDispatch(app)
    button('Remove row').click()
    expect(root.querySelector('.dinkster-confirmation')).toBeNull()
    expect(root.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(button('Remove row').disabled).toBe(true)
    button('Remove row').click()
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(releases).toHaveLength(1)
    expect(tab.store.doc).toBe(before)
    expect(app.toastNotifications.get()).toEqual([])
    releases.shift()!(false)
    await idle(root)
    expect(root.querySelector('[data-testid="boundary-notice"]')?.textContent).toBe('Boundary edit refused for test')
    expect(tab.store.doc).toBe(before)
    expect(app.toastNotifications.get()).toEqual([])
    button('Remove row').click()
    releases.shift()!(true)
    await idle(root)
    expect(tab.store.doc.graphs.sub!.boundary!.body).not.toContainEqual({ kind: 'button', id: 'reset', node: 'n1', button: 'reset' })
    expect(boundaryItems(tab.store.doc.graphs.sub!.boundary, 'inputs')).toEqual(boundaryItems(before.graphs.sub!.boundary, 'inputs'))
    expect(tab.store.doc.graphs.sub!.nodes).toEqual(before.graphs.sub!.nodes)
    const toast = app.toastNotifications.get().at(-1)!
    expect(toast.message).toBe('Hidden "Reset strength"')
    expect(toast.action?.label).toBe('Undo')
    toast.action!.onSelect()
    expect(tab.store.doc).toEqual(before)
    unmount()
  })

  it('lists the rows in stored order with the inner node, and shows the selected row in one settings area', async () => {
    const { app, tab, root, unmount } = await mountPanel()
    expect(root.querySelector('[data-testid="boundary-title"]')?.textContent).toBe('Soften')
    expect(root.querySelector('[data-testid="boundary-used-in"]')?.textContent).toBe('used in 2 places')
    const rows = [...root.querySelectorAll<HTMLElement>('[data-entry-id]')]
    expect(rows.map((row) => [row.dataset.entryId, row.dataset.side])).toEqual([
      ['image', 'input'], ['mask', 'input'], ['strength', 'input'], ['mode', 'input'], ['out', 'output'],
    ])
    expect(rowOf(root, 'strength').textContent).toBe('StrengthBlend')
    expect(rowOf(root, 'image').textContent).toBe('imageBlend')
    expect(settings(root)).toBeNull()
    expect(root.querySelector('[data-testid="boundary-pick"]')).not.toBeNull()

    select(root, 'strength')
    expect(rowOf(root, 'strength').getAttribute('aria-selected')).toBe('true')
    expect(app.boundaryFocus.get()).toEqual({ tabId: tab.id, graphId: 'sub', item: 'strength' })
    expect(settings(root)!.dataset.boundaryId).toBe('strength')
    expect(root.querySelector('[data-testid="boundary-show-on-canvas"]')?.textContent).toBe('strength on Blend')
    expect(root.querySelector('[data-testid="boundary-empty-rule"]')).toBeNull()

    select(root, 'mask')
    expect(rowOf(root, 'strength').getAttribute('aria-selected')).toBe('false')
    expect(root.querySelectorAll('[data-testid="boundary-settings"]')).toHaveLength(1)
    expect(root.querySelector('[data-testid="boundary-empty-rule"]')?.textContent).toBe('May be left empty. The nodes inside decide that.')
    expect(root.querySelector('[data-testid="boundary-limit-min"]')).toBeNull()
    select(root, 'image')
    expect(root.querySelector('[data-testid="boundary-empty-rule"]')?.textContent).toBe('Must be plugged in. The nodes inside decide that.')
    select(root, 'out')
    expect(settings(root)!.textContent).toContain('From')
    expect(root.querySelector('[data-testid="boundary-show-select"]')).toBeNull()
    unmount()
  })

  it('retains a refused name draft, prevents duplicate commits and clears only after accepted retry', async () => {
    const { app, tab, root, unmount } = await mountPanel()
    select(root, 'strength')
    const releases = delayDispatch(app)
    const input = () => root.querySelector<HTMLInputElement>('[data-testid="boundary-name-input"]')!
    input().value = '  Mix  '
    input().dispatchEvent(new Event('change', { bubbles: true }))
    input().dispatchEvent(new Event('blur'))
    expect(input().disabled).toBe(true)
    expect(input().value).toBe('  Mix  ')
    expect(itemOf(app, 'strength')!.displayName).toBe('Strength')
    releases[0]!(false)
    await vi.waitFor(() => expect(input().disabled).toBe(false))
    expect(input().value).toBe('  Mix  ')
    expect(root.querySelector('[data-testid="boundary-notice"]')?.textContent).toBe('Boundary edit refused for test')
    expect(releases).toHaveLength(1)
    input().dispatchEvent(new Event('blur'))
    releases[1]!(true)
    await vi.waitFor(() => expect(input().value).toBe('Mix'))
    expect(root.querySelector('[data-testid="boundary-notice"]')).toBeNull()
    expect(itemOf(app, 'strength')!.displayName).toBe('Mix')
    expect(tab.store.undo()).toBe(true)
    expect(itemOf(app, 'strength')!.displayName).toBe('Strength')
    unmount()
  })

  it.each([false, true])('does not clear a newer pending draft after navigation (old acceptance: %s)', async (accepted) => {
    const { app, tab, root, unmount } = await mountPanel()
    select(root, 'strength')
    const releases = delayDispatch(app)
    const input = () => root.querySelector<HTMLInputElement>('[data-testid="boundary-name-input"]')!
    input().value = 'Old draft'
    input().dispatchEvent(new Event('change', { bubbles: true }))
    truncateGraphStack(tab, 1)
    pushGraph(tab, 'sub', 'occ')
    expect(input().value).toBe('Strength')
    expect(input().disabled).toBe(false)
    input().value = 'New draft'
    input().dispatchEvent(new Event('change', { bubbles: true }))
    releases[0]!(accepted)
    await Promise.resolve()
    expect(input().value).toBe('New draft')
    expect(input().disabled).toBe(true)
    expect(root.querySelector('[data-testid="boundary-notice"]')).toBeNull()
    releases[1]!(true)
    await vi.waitFor(() => expect(input().disabled).toBe(false))
    expect(input().value).toBe('New draft')
    expect(itemOf(app, 'strength')!.displayName).toBe('New draft')
    unmount()
  })

  it('edits and clears a label, and Escape drops a draft without an edit', async () => {
    const { app, root, unmount } = await mountPanel()
    select(root, 'mode')
    const input = () => root.querySelector<HTMLInputElement>('[data-testid="boundary-name-input"]')!
    expect(root.querySelector(`label[for="${input().id}"]`)?.textContent).toBe('Label')
    expect(input().value).toBe('')
    expect(input().placeholder).toBe('mode')

    input().value = 'Blend mode'
    input().dispatchEvent(new Event('change', { bubbles: true }))
    await idle(root)
    expect(itemOf(app, 'mode')!.displayName).toBe('Blend mode')
    expect(rowOf(root, 'mode').textContent).toContain('Blend mode')

    input().focus()
    input().value = 'Discarded draft'
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(input().value).toBe('Blend mode')
    expect(itemOf(app, 'mode')!.displayName).toBe('Blend mode')

    input().value = '   '
    input().dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => expect(itemOf(app, 'mode')!.displayName).toBeUndefined())
    unmount()
  })

  it('sets help text, limits, a default and a condition, each as one undo step', async () => {
    const { app, tab, root, unmount } = await mountPanel()
    select(root, 'strength')
    const change = async (testId: string, value: string) => {
      const input = root.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!
      input.value = value
      input.dispatchEvent(new InputEvent('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
      await idle(root)
    }
    await change('boundary-help-input', 'How much of the blur is mixed in')
    expect(itemOf(app, 'strength')!.tooltip).toBe('How much of the blur is mixed in')

    await change('boundary-limit-min', '0.1')
    await change('boundary-limit-max', '0.8')
    expect(itemOf(app, 'strength')!.limits).toEqual({ min: 0.1, max: 0.8 })
    expect(settings(root)!.textContent).toContain('inside allows 0 to 1')

    await change('boundary-default-input', '0.6')
    expect(tab.store.doc.graphs.sub!.nodes.n1!.values.strength).toBe(0.6)

    root.querySelector<HTMLButtonElement>('[data-testid="boundary-show-select"]')!.click()
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')].filter((option) => option.closest('[data-testid="boundary-panel"]') === null)
    expect(options.map((option) => option.textContent)).toEqual([
      'Always', 'When image is plugged in', 'When mask is plugged in', 'When mode is plugged in', 'When mode is as is', 'When mode is screen', 'Its own rule',
    ])
    options[2]!.click()
    await idle(root)
    expect(itemOf(app, 'strength')!.visible).toEqual({ formula: 'linked(mask)' })
    expect(rowOf(root, 'strength').querySelector('[data-mark="condition"]')).not.toBeNull()

    expect(tab.store.undo()).toBe(true)
    expect(itemOf(app, 'strength')!.visible).toBeUndefined()
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc.graphs.sub!.nodes.n1!.values.strength).toBe(0.45)
    expect(tab.store.undo()).toBe(true)
    expect(itemOf(app, 'strength')!.limits).toEqual({ min: 0.1 })
    unmount()
  })

  it('shows the Formula box only on Its own rule, with the rule in plain words', async () => {
    const { tab, root, unmount } = await mountPanel()
    select(root, 'strength')
    const choice = () => root.querySelector<HTMLButtonElement>('[data-testid="boundary-show-select"]')!.textContent
    const box = () => root.querySelector<HTMLInputElement>('[data-testid="boundary-show-formula"]')
    const rule = () => root.querySelector<HTMLElement>('[data-testid="boundary-show-rule"]')
    const setVisible = (formula: string) =>
      expect(tab.store.dispatch({ command: 'boundary.setVisible', params: { graphId: 'sub', itemId: 'strength', formula } }).ok).toBe(true)
    expect(choice()).toBe('Always')
    expect(box()).toBeNull()
    setVisible('linked(mask)')
    expect(choice()).toBe('When mask is plugged in')
    expect(box()).toBeNull()
    setVisible('mode == "screen"')
    expect(choice()).toBe('When mode is screen')
    expect(box()).toBeNull()

    setVisible('not linked(mask) or (mode != "as is" and linked(image))')
    expect(choice()).toBe('Its own rule')
    expect(box()!.value).toBe('not linked(mask) or (mode != "as is" and linked(image))')
    expect(rule()!.textContent).toBe('When mask is not plugged in or (mode is not as is and image is plugged in)')
    setVisible('not (linked(mask) and mode == "screen")')
    expect(rule()!.textContent).toBe('When mask is not plugged in or mode is not screen')
    setVisible('len(mode) > 2')
    expect(box()!.value).toBe('len(mode) > 2')
    expect(rule()).toBeNull()
    unmount()
  })

  it('edits one Show condition, preserving saved state for invalid and cancelled drafts', async () => {
    const { app, tab, root, unmount } = await mountPanel()
    select(root, 'strength')
    root.querySelector<HTMLButtonElement>('[data-testid="boundary-show-select"]')!.click()
    ;[...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === 'Its own rule')!.click()
    const input = () => root.querySelector<HTMLInputElement>('[data-testid="boundary-show-formula"]')!
    const draft = (value: string) => {
      input().focus()
      input().value = value
      input().dispatchEvent(new InputEvent('input', { bubbles: true }))
    }
    const stored = 'linked(mask) and mode == "screen"'
    draft(stored)
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await idle(root)
    expect(itemOf(app, 'strength')!.visible).toEqual({ formula: stored })
    input().dispatchEvent(new Event('change', { bubbles: true }))
    await idle(root)
    expect(tab.store.undo()).toBe(true)
    expect(itemOf(app, 'strength')!.visible).toBeUndefined()
    expect(tab.store.redo()).toBe(true)

    draft('missing > 0')
    input().blur()
    await idle(root)
    expect(itemOf(app, 'strength')!.visible).toEqual({ formula: stored })
    expect(input().value).toBe('missing > 0')
    expect(input().getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(input().getAttribute('aria-describedby')!)!.textContent)
      .toBe('This condition cannot be used: unknown name "missing".')
    root.querySelector<HTMLInputElement>('[data-testid="boundary-wire-drawn"]')!.click()
    await idle(root)
    expect(itemOf(app, 'strength')!.wireHidden).toBe(true)
    app.tabs.set(app.tabs.get().map((current) => current.id === tab.id ? { ...current, title: 'Renamed workflow' } : current))
    expect(input().value).toBe('missing > 0')
    expect(input().getAttribute('aria-invalid')).toBe('true')
    expect(tab.store.undo()).toBe(true)
    expect(input().value).toBe('missing > 0')
    expect(input().getAttribute('aria-invalid')).toBe('true')
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await idle(root)
    expect(input().value).toBe(stored)
    expect(input().hasAttribute('aria-invalid')).toBe(false)

    draft('linked(')
    input().blur()
    await idle(root)
    expect(input().getAttribute('aria-invalid')).toBe('true')
    select(root, 'mask')
    select(root, 'strength')
    expect(input().value).toBe(stored)
    expect(input().hasAttribute('aria-invalid')).toBe(false)

    root.querySelector<HTMLButtonElement>('[data-testid="boundary-show-select"]')!.click()
    ;[...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === 'When image is plugged in')!.click()
    await idle(root)
    expect(itemOf(app, 'strength')!.visible).toEqual({ formula: 'linked(image)' })
    expect(root.querySelector('[data-testid="boundary-show-formula"]')).toBeNull()
    root.querySelector<HTMLButtonElement>('[data-testid="boundary-show-select"]')!.click()
    ;[...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === 'Its own rule')!.click()
    expect(input().value).toBe('linked(image)')
    draft('')
    input().blur()
    await idle(root)
    expect(itemOf(app, 'strength')!.visible).toBeUndefined()
    expect(tab.store.undo()).toBe(true)
    expect(itemOf(app, 'strength')!.visible).toEqual({ formula: 'linked(image)' })
    unmount()
  })

  it('refuses a limit wider than the inner field with a sentence naming its range', async () => {
    const { app, root, unmount } = await mountPanel()
    select(root, 'strength')
    const max = root.querySelector<HTMLInputElement>('[data-testid="boundary-limit-max"]')!
    max.value = '2'
    max.dispatchEvent(new InputEvent('input', { bubbles: true }))
    max.dispatchEvent(new Event('change', { bubbles: true }))
    await idle(root)
    expect(itemOf(app, 'strength')!.limits).toBeUndefined()
    const notice = root.querySelector<HTMLElement>('[data-testid="boundary-notice"]')!
    expect(notice.getAttribute('role')).toBe('status')
    expect(notice.textContent).toContain('never widen it')
    expect(notice.textContent).toContain('0 to 1')
    unmount()
  })

  it('shows a row problem in words with a warning mark', async () => {
    const { app, tab, root, unmount } = await mountPanel()
    expect(tab.store.dispatch({ command: 'boundary.setVisible', params: { graphId: 'sub', itemId: 'strength', formula: 'linked(mask)' } }).ok).toBe(true)
    expect(tab.store.dispatch({
      command: 'boundary.unbind', params: { graphId: 'sub', side: 'inputs', itemId: 'mask', node: 'n1', port: 'mask' },
    }).ok).toBe(true)
    expect(rowOf(root, 'strength').querySelector('[data-mark="problem"]')).not.toBeNull()
    select(root, 'strength')
    const problem = root.querySelector<HTMLElement>('[data-testid="boundary-diag"]')!
    expect(problem.getAttribute('role')).toBe('alert')
    expect(problem.dataset.code).toBe('boundary.visibleBroken')
    expect(problem.textContent).toContain('reads an input that is no longer on the subgraph node')
    expect(root.querySelector<HTMLButtonElement>('[data-testid="boundary-show-select"]')!.textContent).toBe('Its own rule')
    expect(root.querySelector<HTMLInputElement>('[data-testid="boundary-show-formula"]')!.value).toBe('linked(mask)')
    expect(app.boundaryFocus.get()?.item).toBe('strength')
    unmount()
  })

  it('removes disconnected pins from the entered view without moving either open frame body, with one Undo', async () => {
    const original = blendDocument()
    const source: WorkflowDocument = { ...original, graphs: { ...original.graphs, sub: { ...original.graphs.sub!,
      keepUnusedPins: true,
      boundary: { body: [...original.graphs.sub!.boundary!.body, ...Array.from({ length: 4 }, (_, index) => ({
        kind: 'output' as const, id: asPortId(`unused${index}`), displayName: 'a much longer unused result',
        binds: { kind: 'unbound' as const, type: { kind: 'concrete' as const, name: 'IMAGE' } },
      }))] },
    } }, view: { ...original.view, graphs: { ...original.view.graphs, g0: { nodes: {
      occ: { position: { x: 100, y: 80 }, frame: { open: true } },
      occ2: { position: { x: 800, y: 120 }, frame: { open: true } },
    } } } } }
    const { app, tab, root, unmount } = await mountPanel({ document: source })
    const positions = () => buildScene({ document: tab.store.doc, graphId: 'g0',
      resolve: documentResolver(tab.store.doc, app.registryForTab(tab)!.resolve), tokens: defaultTokens,
      ...canvasMeasures(() => app.widgetRegistryForTab(tab)),
    }).nodes.map((node) => ({ id: node.id, x: node.x, y: node.y }))
    const before = tab.store.doc
    const painted = positions()
    app.boundaryRemoval.set({ tabId: tab.id, graphId: 'sub' })
    await idle(root)
    expect(root.querySelector('.dinkster-confirmation')).toBeNull()
    for (let index = 0; index < 4; index++) expect(itemOf(app, `unused${index}`)).toBeUndefined()
    expect(positions()).toEqual(painted)
    expect(tab.store.doc.graphs.sub!.nodes).toEqual(before.graphs.sub!.nodes)
    const toast = app.toastNotifications.get().at(-1)!
    expect(toast.message).toBe('Removed 4 pins in 2 places')
    expect(toast.action?.label).toBe('Undo')
    toast.action!.onSelect()
    expect(tab.store.doc).toEqual(before)
    expect(positions()).toEqual(painted)
    unmount()
  })

  it('removes a complete shared row immediately and restores its fan-out with the toast Undo', async () => {
    const { app, tab, root, unmount } = await mountPanel()
    const before = tab.store.doc
    select(root, 'image')
    expect(root.querySelector('[data-testid="boundary-show-on-canvas"]')?.textContent).toBe('image on Blend, and 1 more')
    root.querySelector<HTMLButtonElement>('[data-testid="boundary-remove"]')!.click()
    await idle(root)
    expect(root.querySelector('.dinkster-confirmation')).toBeNull()
    expect(itemOf(app, 'image')).toBeUndefined()
    expect(settings(root)).toBeNull()
    const toast = app.toastNotifications.get().at(-1)!
    expect(toast.message).toBe('Removed in 2 places')
    expect(toast.action?.label).toBe('Undo')
    toast.action!.onSelect()
    expect(itemOf(app, 'image')).toMatchObject({ binds: { node: 'n1' }, alsoBinds: [{ node: 'n2' }] })
    expect(tab.store.doc).toEqual(before)
    expect(tab.store.dispatch({ command: 'node.remove', params: { graphId: 'g0', nodeIds: ['occ2'] } }).ok).toBe(true)
    select(root, 'mask')
    root.querySelector<HTMLButtonElement>('[data-testid="boundary-remove"]')!.click()
    await idle(root)
    expect(root.querySelector('[data-testid="boundary-remove-confirm"]')).toBeNull()
    expect(itemOf(app, 'mask')).toBeUndefined()
    expect(app.toastNotifications.get().at(-1)!.message).toBe('Removed in 1 place')
    app.toastNotifications.get().at(-1)!.action!.onSelect()
    expect(itemOf(app, 'mask')).toMatchObject({ binds: { node: 'n1', port: 'mask' } })
    unmount()
  })

  it.each([0, 1, 3])('counts %s definition uses, not inner bindings, in removal toasts', async (count) => {
    const source = blendDocument()
    const workflow: WorkflowDocument = { ...source, graphs: { ...source.graphs,
      g0: { ...source.graphs.g0!, nodes: Object.fromEntries(Array.from({ length: count }, (_, index) => {
        const id = asNodeId(index === 0 ? 'occ' : `other${index}`)
        return [id, { id, type: '#sub', values: {} }]
      })) },
      sub: { ...source.graphs.sub!, keepUnusedPins: true, boundary: { body: [
        ...source.graphs.sub!.boundary!.body,
        ...Array.from({ length: 4 }, (_, index) => ({ kind: 'output' as const, id: asPortId(`unused${index}`),
          binds: { kind: 'unbound' as const, type: { kind: 'concrete' as const, name: 'IMAGE' } } })),
      ] } },
    } }
    const { app, tab, root, unmount } = await mountPanel({ document: workflow, inside: count > 0 })
    const before = tab.store.doc
    if (count > 0) {
      select(root, 'image')
      root.querySelector<HTMLButtonElement>('[data-testid="boundary-remove"]')!.click()
      await idle(root)
      expect(app.toastNotifications.get().at(-1)!.message).toBe(count > 1 ? 'Removed in 3 places' : 'Removed in 1 place')
      app.toastNotifications.get().at(-1)!.action!.onSelect()
      expect(tab.store.doc).toEqual(before)
    }
    app.boundaryRemoval.set({ tabId: tab.id, graphId: 'sub' })
    await idle(root)
    expect(app.toastNotifications.get().at(-1)!.message).toBe(count > 1 ? 'Removed 4 pins in 3 places' : 'Removed 4 pins')
    app.toastNotifications.get().at(-1)!.action!.onSelect()
    expect(tab.store.doc).toEqual(before)
    unmount()
  })

  it('routes the destination through canonical canvas focus without editing', async () => {
    const { app, tab, root, unmount } = await mountPanel()
    select(root, 'strength')
    const revision = tab.store.revision
    root.querySelector<HTMLButtonElement>('[data-testid="boundary-show-on-canvas"]')!.click()
    expect(tab.store.revision).toBe(revision)
    expect(app.diagnosticFocus.get()).toMatchObject({
      tab,
      anchor: { port: { node: 'n1', port: 'strength' } },
      portInstancePath: ['occ'],
    })
    unmount()
  })

  it('offers a definition prompt and opens through the real occurrence without editing the document', async () => {
    const { app, tab, root, unmount } = await mountPanel({ inside: false })
    const revision = tab.store.revision
    expect(root.querySelector('[data-testid="boundary-prompt"]')?.textContent).toContain('Open a subgraph definition')
    const open = root.querySelector<HTMLButtonElement>('[data-testid="boundary-prompt"] button')!
    expect(open.textContent).toBe('Open Soften')
    open.click()
    expect(tab.graphStack.get()).toEqual(['g0', 'sub'])
    expect(tab.instancePath.get()).toEqual(['occ'])
    expect(tab.store.revision).toBe(revision)
    expect(root.querySelector('[data-testid="boundary-prompt"]')).toBeNull()
    expect(root.querySelector('[data-entry-id]')).not.toBeNull()

    await app.createWorkflow()
    expect(root.querySelector('[data-testid="boundary-prompt"]')?.textContent).toContain('Open a subgraph on the canvas')
    expect(root.querySelector('[data-testid="boundary-prompt"] button')).toBeNull()
    unmount()
  })

  it('shows the rows of the one selected subgraph node outside, and Goes to opens the subgraph', async () => {
    const { app, tab, root, unmount } = await mountPanel({ inside: false })
    app.canvasSelection.set({ nodes: ['occ2'], links: [], groups: [] })
    expect(root.querySelector('[data-testid="boundary-panel"]')?.getAttribute('data-outside')).toBe('true')
    select(root, 'strength')
    const name = root.querySelector<HTMLInputElement>('[data-testid="boundary-name-input"]')!
    name.value = 'Mix'
    name.dispatchEvent(new Event('change', { bubbles: true }))
    await idle(root)
    expect(itemOf(app, 'strength')!.displayName).toBe('Mix')
    expect(tab.graphStack.get()).toEqual(['g0'])
    root.querySelector<HTMLButtonElement>('[data-testid="boundary-show-on-canvas"]')!.click()
    expect(tab.graphStack.get()).toEqual(['g0', 'sub'])
    expect(tab.instancePath.get()).toEqual(['occ2'])

    truncateGraphStack(tab, 1)
    app.canvasSelection.set({ nodes: ['occ', 'occ2'], links: [], groups: [] })
    expect(root.querySelector('[data-testid="boundary-prompt"]')).not.toBeNull()
    unmount()
  })

  it('moves the selection with the arrow keys', async () => {
    const { app, root, unmount } = await mountPanel()
    select(root, 'image')
    rowOf(root, 'image').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(app.boundaryFocus.get()?.item).toBe('mask')
    expect(document.activeElement).toBe(rowOf(root, 'mask'))
    unmount()
  })

  it('reads only in a frozen execution view', async () => {
    const { tab, app, root, unmount } = await mountPanel()
    select(root, 'strength')
    Object.defineProperty(tab, 'execution', { value: { backendId: 'proof', executionId: 'proof' }, configurable: true })
    app.tabs.set([...app.tabs.get()])
    expect(root.querySelector('[data-testid="boundary-frozen"]')?.getAttribute('role')).toBe('status')
    for (const testId of ['boundary-name-input', 'boundary-help-input', 'boundary-show-select', 'boundary-remove']) {
      expect([testId, root.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)?.disabled]).toEqual([testId, true])
    }
    expect(root.querySelector('[data-testid="boundary-show-on-canvas"]')!.hasAttribute('disabled')).toBe(false)
    unmount()
  })

  it('moves a row by dragging its body, in one undo step, and Escape puts it back', async () => {
    const { tab, root, unmount } = await mountPanel()
    const order = () => tab.store.doc.graphs.sub!.boundary!.body.map((entry) => 'id' in entry ? entry.id : entry.kind)
    // Without layout, the drop target is the element under the pointer and its box.
    const mask = rowOf(root, 'mask')
    vi.spyOn(mask, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 124, left: 0, right: 300, height: 24, width: 300, x: 0, y: 100, toJSON: () => ({}) })
    vi.spyOn(document, 'elementFromPoint').mockImplementation(() => mask.querySelector('.boundary-tree-label'))
    const drag = (id: string, end: (target: EventTarget) => void) => {
      const row = rowOf(root, id)
      row.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 10, clientY: 300, bubbles: true }))
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 10, clientY: 290 }))
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 10, clientY: 105 }))
      expect(root.querySelector('.boundary-tree-slot')).not.toBeNull()
      end(window)
    }

    drag('out', (target) => target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(root.querySelector('.boundary-tree-slot')).toBeNull()
    expect(order()).toEqual(['image', 'mask', 'strength', 'mode', 'out'])

    const revision = tab.store.revision
    drag('out', (target) => target.dispatchEvent(new PointerEvent('pointerup', {})))
    await idle(root)
    expect(order()).toEqual(['image', 'out', 'mask', 'strength', 'mode'])
    expect(tab.store.revision).toBe(revision + 1)
    expect([...root.querySelectorAll<HTMLElement>('[data-entry-id]')].map((row) => row.dataset.entryId)).toEqual(['image', 'out', 'mask', 'strength', 'mode'])
    expect(tab.store.undo()).toBe(true)
    expect(order()).toEqual(['image', 'mask', 'strength', 'mode', 'out'])
    unmount()
  })

  it('creates a shared line by dragging fields together and reorders its first field without splitting it', async () => {
    const { tab, root, unmount } = await mountPanel()
    const box = { top: 100, bottom: 124, left: 0, right: 300, height: 24, width: 300, x: 0, y: 100, toJSON: () => ({}) }
    const dragTo = async (id: string, target: HTMLElement) => {
      vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(box)
      const line = target.closest<HTMLElement>('.boundary-tree-line')
      if (line !== null) vi.spyOn(line, 'getBoundingClientRect').mockReturnValue(box)
      vi.spyOn(document, 'elementFromPoint').mockReturnValue(target.querySelector('.boundary-tree-label'))
      rowOf(root, id).dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 10, clientY: 300, bubbles: true }))
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 10, clientY: 290 }))
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 280, clientY: 112 }))
      window.dispatchEvent(new PointerEvent('pointerup', {}))
      await idle(root)
    }
    const rows = () => tab.store.doc.graphs.sub!.boundary!.body.flatMap((entry) => entry.kind === 'line' ? [entry.rows.map((row) => row.id)] : [])
    await dragTo('mode', rowOf(root, 'strength'))
    expect(rows()).toEqual([['strength', 'mode']])
    await dragTo('strength', rowOf(root, 'mode'))
    expect(rows()).toEqual([['mode', 'strength']])
    expect(tab.store.undo()).toBe(true)
    expect(rows()).toEqual([['strength', 'mode']])
    unmount()
  })

  it('adds, names and removes a section, which keeps its rows where it was', async () => {
    const { app, tab, root, unmount } = await mountPanel()
    const body = () => tab.store.doc.graphs.sub!.boundary!.body
    root.querySelector<HTMLButtonElement>('[data-testid="boundary-add-section"]')!.click()
    await idle(root)
    expect(body().map((entry) => entry.kind)).toEqual(['input', 'input', 'input', 'input', 'section', 'output'])
    expect(app.boundaryFocus.get()?.item).toBe('section:section1')
    expect(settings(root)!.dataset.sectionId).toBe('section1')

    const name = root.querySelector<HTMLInputElement>('[data-testid="boundary-section-name"]')!
    name.value = 'Look'
    name.dispatchEvent(new Event('change', { bubbles: true }))
    await idle(root)
    expect(body()[4]).toMatchObject({ kind: 'section', id: 'section1', displayName: 'Look' })

    // Alt with Down moves mode into the open section below it.
    select(root, 'mode')
    rowOf(root, 'mode').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }))
    await idle(root)
    expect(body().map((entry) => 'id' in entry ? entry.id : entry.kind)).toEqual(['image', 'mask', 'strength', 'section1', 'out'])
    expect(body()[3]).toMatchObject({ kind: 'section', rows: [{ kind: 'input', id: 'mode' }] })

    rowOf(root, 'section:section1').querySelector<HTMLElement>('.boundary-tree-header')!.click()
    root.querySelector<HTMLButtonElement>('[data-testid="boundary-section-remove"]')!.click()
    await idle(root)
    expect(body().map((entry) => 'id' in entry ? entry.id : entry.kind)).toEqual(['image', 'mask', 'strength', 'mode', 'out'])
    unmount()
  })

  it('names an inner pin in From as the node draws it, never by its stored id', async () => {
    // Like Math Expression's INT output: a pin with no display name draws its id in lowercase words.
    const schema: NodeSchema = { ...blend, body: blend.body.map((row) => row.kind === 'output'
      ? { kind: 'output', id: 'IMAGE_OUT', type: { kind: 'concrete', name: 'IMAGE' } }
      : row) }
    const document = blendDocument()
    const sub = document.graphs.sub!
    const workflow: WorkflowDocument = { ...document, graphs: { ...document.graphs, sub: { ...sub, boundary: {
      body: sub.boundary!.body.map((row) => row.kind === 'output'
        ? { ...row, binds: { kind: 'port', node: asNodeId('n1'), port: asPortId('IMAGE_OUT') } }
        : row),
    } } } }
    const { root, unmount } = await mountPanel({ schema, document: workflow })
    select(root, 'out')
    expect(root.querySelector('[data-testid="boundary-show-on-canvas"]')?.textContent).toBe('image out on Blend')
    unmount()
  })

  it('shows one empty state when nothing is on the subgraph node', async () => {
    const { tab, root, unmount } = await mountPanel()
    for (const [side, itemId, node] of [['inputs', 'image', 'n2'], ['inputs', 'image', 'n1'], ['inputs', 'mask', 'n1'], ['inputs', 'strength', 'n1'], ['inputs', 'mode', 'n1'], ['outputs', 'out', 'n1']] as const) {
      expect(tab.store.dispatch({ command: 'boundary.unbind', params: { graphId: 'sub', side, itemId, node, port: itemId } }).ok).toBe(true)
    }
    const empty = root.querySelectorAll<HTMLElement>('[data-testid="boundary-empty"]')
    expect(empty).toHaveLength(1)
    expect(empty[0]!.getAttribute('role')).toBe('status')
    unmount()
  })
})

const regionSchema: NodeSchema = {
  type: 'RegionBody',
  displayName: 'Region Body',
  category: 'test',
  source: 'v3',
  isOutputNode: false,
  body: [
    { kind: 'input', id: 'item_in', type: { kind: 'concrete', name: 'INT' }, optional: false },
    { kind: 'input', id: 'state_in', type: { kind: 'concrete', name: 'INT' }, optional: false },
    { kind: 'input', id: 'capture_in', type: { kind: 'concrete', name: 'INT' }, optional: false },
    { kind: 'output', id: 'gather_out', type: { kind: 'concrete', name: 'INT' } },
    { kind: 'output', id: 'state_out', type: { kind: 'concrete', name: 'INT' } },
    { kind: 'output', id: 'flat_out', type: { kind: 'concrete', name: 'INT' }, isList: true },
    { kind: 'output', id: 'continue_out', type: { kind: 'concrete', name: 'BOOLEAN' } },
  ],
}

const mountRegionPanel = async (occurrence = 'fold') => {
  const app = prepareWorkflowApp(new AppState())
  apps.push(app)
  const backend = app.backends.get()[0]!
  backend.registry.set({
    connection: backend.id,
    hash: 'region-panel-test',
    schemas: new Map([[regionSchema.type, regionSchema]]),
    diagnostics: [],
    resolve: (type) => type === regionSchema.type ? regionSchema : undefined,
  })
  expect((await app.openDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'region-panel', root: 'root',
    graphs: {
      root: {
        id: 'root', name: 'root', links: {}, nets: {}, reroutes: {}, nextOrdinal: 3,
        nodes: {
          fold: {
            id: 'fold', type: '#body', values: { item: [], state: 0 },
            region: {
              kind: 'fold', elementPorts: ['item'], statePorts: ['state'],
              outputRoles: { stateResult: { kind: 'state', statePort: 'state' }, flattened: { kind: 'flatten' } },
            },
          },
          while: {
            id: 'while', type: '#body', values: { state: 0 },
            region: {
              kind: 'while', statePorts: ['state'],
              outputRoles: { stateResult: { kind: 'state', statePort: 'state' } },
              continueOutput: 'continue', maxIterations: 10,
            },
          },
          repeat: {
            id: 'repeat', type: '#body', values: { $times: 3, state: 0 },
            region: {
              kind: 'repeat', countPort: '$times', statePorts: ['state'],
              outputRoles: { stateResult: { kind: 'state', statePort: 'state' } },
            },
          },
        },
      },
      body: {
        id: 'body', name: 'Region body', links: {}, nets: {}, reroutes: {}, nextOrdinal: 2,
        nodes: { n1: { id: 'n1', type: 'RegionBody', values: {} } },
        boundary: {
          body: [
            { kind: 'input', id: 'item', displayName: 'Item', binds: { kind: 'port', node: 'n1', port: 'item_in' } },
            { kind: 'input', id: 'state', displayName: 'State', binds: { kind: 'port', node: 'n1', port: 'state_in' } },
            { kind: 'input', id: 'capture', displayName: 'Capture', binds: { kind: 'port', node: 'n1', port: 'capture_in' } },
            { kind: 'output', id: 'gathered', displayName: 'Gathered', binds: { kind: 'port', node: 'n1', port: 'gather_out' } },
            { kind: 'output', id: 'stateResult', displayName: 'State Result', binds: { kind: 'port', node: 'n1', port: 'state_out' } },
            { kind: 'output', id: 'flattened', displayName: 'Flattened', binds: { kind: 'port', node: 'n1', port: 'flat_out' } },
            { kind: 'output', id: 'continue', displayName: 'Continue', binds: { kind: 'port', node: 'n1', port: 'continue_out' } },
          ],
        },
      },
    },
    view: {
      graphs: {
        root: { nodes: { fold: { position: { x: 0, y: 0 } }, while: { position: { x: 200, y: 0 } } } },
        body: { nodes: { n1: { position: { x: 20, y: 20 } } } },
      },
    },
  }, 'Region panel'))).toEqual([])
  const tab = app.activeTab()!
  pushGraph(tab, 'body', occurrence)
  const root = document.createElement('div')
  document.body.append(root)
  const unmount = render(() => <BoundaryPanel app={app} />, root)
  return { app, tab, root, unmount }
}

describe('BoundaryPanel region occurrence context', () => {
  it('keeps Repeat controls on the canvas while retaining older region panel controls', async () => {
    const { tab, root, unmount } = await mountRegionPanel('repeat')
    expect(root.querySelector('[data-testid="region-panel"]')).toBeNull()
    for (const row of ['item', 'state', 'capture', 'gathered', 'stateResult', 'flattened', 'continue']) {
      select(root, row)
      expect(root.querySelector('.region-role-controls')).toBeNull()
    }
    truncateGraphStack(tab, 1)
    pushGraph(tab, 'body', 'while')
    expect(root.querySelector('[data-testid="region-max-iterations"]')).not.toBeNull()
    select(root, 'continue')
    expect(root.querySelector('[data-role-choice="continue"]')).not.toBeNull()
    select(root, 'capture')
    expect(root.querySelector<HTMLButtonElement>('[data-role-choice="state"]')!.disabled).toBe(false)
    select(root, 'gathered')
    root.querySelector<HTMLButtonElement>('[data-state-port="state"]')!.click()
    await vi.waitFor(() => expect(tab.store.doc.graphs.root!.nodes.while!.region?.outputRoles?.gathered)
      .toEqual({ kind: 'state', statePort: 'state' }))
    unmount()
  })

  it('awaits occurrence edits and keeps stale refusal out of another occurrence', async () => {
    const { app, tab, root, unmount } = (await mountRegionPanel())
    const releases = delayDispatch(app)
    const cross = () => root.querySelector<HTMLButtonElement>('[data-region-binding="cross"]')!
    cross().click()
    expect(cross().disabled).toBe(true)
    expect(tab.store.doc.graphs.root!.nodes.fold!.region?.binding).toBeUndefined()
    releases[0]!(false)
    await vi.waitFor(() => expect(root.querySelector('[data-testid="region-notice"]')?.textContent).toBe('Boundary edit refused for test'))
    expect(cross().disabled).toBe(false)
    cross().click()
    releases[1]!(true)
    await vi.waitFor(() => expect(cross().disabled).toBe(false))
    expect(tab.store.doc.graphs.root!.nodes.fold!.region?.binding).toBe('cross')
    expect(tab.store.doc.graphs.root!.nodes.while!.region?.binding).toBeUndefined()
    expect(root.querySelector('[data-testid="region-notice"]')).toBeNull()
    cross().click()
    truncateGraphStack(tab, 1)
    pushGraph(tab, 'body', 'while')
    const max = root.querySelector<HTMLInputElement>('[data-testid="region-max-iterations"]')!
    max.value = '17'
    max.dispatchEvent(new Event('change', { bubbles: true }))
    releases[2]!(false)
    await Promise.resolve()
    expect(cross().disabled).toBe(true)
    expect(root.querySelector('[data-testid="region-notice"]')).toBeNull()
    releases[3]!(true)
    await vi.waitFor(() => expect(cross().disabled).toBe(false))
    expect(tab.store.doc.graphs.root!.nodes.while!.region?.maxIterations).toBe(17)
    expect(root.querySelector('[data-testid="region-notice"]')).toBeNull()
    unmount()
  })

  it('dispatches exact region commands from each editing control', async () => {
    const { app, tab, root, unmount } = (await mountRegionPanel())
    const dispatch = vi.spyOn(app, 'dispatchTo')
    const click = async (selector: string, row?: string) => {
      if (row !== undefined) select(root, row)
      root.querySelector<HTMLButtonElement>(selector)!.click()
      await vi.waitFor(() => expect(root.querySelector('[aria-busy="true"]')).toBeNull())
    }
    await click('[data-region-input="capture"][data-role-choice="element"]', 'capture')
    expect(dispatch).toHaveBeenLastCalledWith(tab, { command: 'region.setPortRole', params: {
      graphId: 'root', nodeId: 'fold', side: 'input', portId: 'capture', role: 'element',
    } })
    await click('[data-region-output="gathered"][data-role-choice="compact"]', 'gathered')
    expect(dispatch).toHaveBeenLastCalledWith(tab, { command: 'region.setOutputRole', params: {
      graphId: 'root', nodeId: 'fold', outputId: 'gathered', role: 'compact',
    } })
    await click('[data-region-output="stateResult"][data-state-port="state"]', 'stateResult')
    expect(dispatch).toHaveBeenLastCalledWith(tab, { command: 'region.setOutputRole', params: {
      graphId: 'root', nodeId: 'fold', outputId: 'stateResult', role: 'state', statePort: 'state',
    } })
    await click('[data-region-output="continue"][data-role-choice="continue"]', 'continue')
    expect(dispatch).toHaveBeenLastCalledWith(tab, { command: 'region.setContinueOutput', params: {
      graphId: 'root', nodeId: 'fold', outputId: 'continue',
    } })
    await click('[data-region-binding="broadcast"]')
    expect(dispatch).toHaveBeenLastCalledWith(tab, { command: 'region.setBinding', params: {
      graphId: 'root', nodeId: 'fold', binding: 'broadcast',
    } })
    const max = root.querySelector<HTMLInputElement>('[data-testid="region-max-iterations"]')!
    max.value = '12'
    max.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => expect(root.querySelector('[aria-busy="true"]')).toBeNull())
    expect(dispatch).toHaveBeenLastCalledWith(tab, { command: 'region.setMaxIterations', params: {
      graphId: 'root', nodeId: 'fold', maxIterations: 12,
    } })
    max.value = ''
    max.dispatchEvent(new InputEvent('input', { bubbles: true }))
    max.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => expect(root.querySelector('[aria-busy="true"]')).toBeNull())
    expect(dispatch).toHaveBeenLastCalledWith(tab, { command: 'region.setMaxIterations', params: {
      graphId: 'root', nodeId: 'fold', maxIterations: null,
    } })
    unmount()
  })

  it('updates mounted role explanations when the host locale changes', async () => {
    registerCatalog('de-DE', {
      'boundary.region.output.compact': 'Sammelt nur vorhandene Iterationswerte.',
      'boundary.region.output.compact.title': 'Kompakte Ausgabe',
      'boundary.region.output.explanation': '{role} - {explanation}',
    })
    const { root, unmount } = (await mountRegionPanel())
    select(root, 'gathered')
    const compact = root.querySelector<HTMLElement>('[data-region-output="gathered"][data-role-choice="compact"]')!
    expect(compact.getAttribute('data-tooltip-label')).toContain('Compact output')

    setLocale('de-DE')
    await vi.waitFor(() => expect(compact.getAttribute('data-tooltip-label'))
      .toBe('Kompakte Ausgabe - Sammelt nur vorhandene Iterationswerte.'))
    unmount()
  })

  it('disables maximum iterations in a frozen execution view', async () => {
    const mounted = (await mountRegionPanel())
    select(mounted.root, 'item')
    Object.defineProperty(mounted.tab, 'execution', { value: { backendId: 'proof', executionId: 'proof' }, configurable: true })
    mounted.app.tabs.set([...mounted.app.tabs.get()])
    expect(mounted.root.querySelector('[data-testid="boundary-frozen"]')?.getAttribute('role')).toBe('status')
    expect(mounted.root.querySelector<HTMLInputElement>('[data-testid="region-max-iterations"]')!.disabled).toBe(true)
    expect(mounted.root.querySelector('[data-testid="boundary-show-on-canvas"]')!.hasAttribute('disabled')).toBe(false)
    const roles = [...mounted.root.querySelectorAll<HTMLButtonElement>('.region-role-controls button')]
    expect(roles).toHaveLength(3)
    expect(roles.every((button) => button.disabled)).toBe(true)
    mounted.unmount()
  })

  it('distinguishes two occurrences and surfaces a while broadcast refusal legibly', async () => {
    const { tab, root, unmount } = (await mountRegionPanel('while'))
    root.querySelector<HTMLButtonElement>('[data-region-binding="broadcast"]')!.click()
    await vi.waitFor(() => expect(root.querySelector('[data-testid="region-notice"]')).not.toBeNull())
    expect(tab.store.doc.graphs.root!.nodes.while!.region?.binding).toBeUndefined()
    const notice = root.querySelector<HTMLElement>('[data-testid="region-notice"]')!
    expect(notice.getAttribute('role')).toBe('status')
    expect(notice.textContent).toContain('while cannot use broadcast binding')
    expect(tab.store.doc.graphs.root!.nodes.fold!.region?.binding).toBeUndefined()
    unmount()
  })

  it('fails closed for desynchronized or deleted occurrences while ordinary boundary editing remains', async () => {
    const desync = (await mountRegionPanel())
    desync.tab.graphStack.update((stack) => [...stack, 'body'])
    expect(desync.root.querySelector('[data-testid="region-panel"]')).toBeNull()
    expect(desync.root.querySelector('[data-testid="boundary-panel"]')).not.toBeNull()
    expect(desync.root.querySelectorAll('[data-entry-id]')).toHaveLength(7)
    desync.unmount()

    const deleted = (await mountRegionPanel())
    expect(deleted.tab.store.dispatch({ command: 'node.remove', params: { graphId: 'root', nodeIds: ['fold'] } }).ok).toBe(true)
    expect(deleted.root.querySelector('[data-testid="region-panel"]')).toBeNull()
    expect(deleted.tab.graphStack.get()).toEqual(['root'])
    deleted.unmount()
  })
})
