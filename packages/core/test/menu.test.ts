/**
 * Menu registry + core contribution tests: extensions and core use the SAME
 * registry, resolved output is plain data, and ordering is deterministic
 * (group lexicographic, then order, then contribution id).
 */
import { describe, expect, it } from 'vitest'
import {
  createMenuRegistry,
  type MenuActionItem,
  type MenuContext,
  type MenuContribution,
  type MenuItem,
  type MenuTarget,
} from '../src/menus/contract.js'
import { coreMenuContributions } from '../src/menus/core-items.js'
import { coreCommandRegistry } from '../src/commands/core-commands.js'
import { DocumentStore } from '../src/commands/store.js'
import type { GraphDef, WorkflowDocument } from '../src/format/document.js'
import { asGraphDefId, asLineageId, asLinkId, asNodeId, asPortId } from '../src/ids.js'
import { readFileSync } from 'node:fs'
import { registerCatalog, setLocale } from '../src/i18n/index.js'
import { CORE_VIRTUAL_NODE_KINDS } from '../src/virtual-node.js'

for (const locale of ['en', 'zh']) {
  registerCatalog(locale, JSON.parse(readFileSync(new URL(`../../app/src/locales/${locale}.json`, import.meta.url), 'utf8')))
}

function graph(partial: Omit<Partial<GraphDef>, 'id'> & { id: string }): GraphDef {
  return {
    name: 'g',
    nodes: {},
    links: {},
    nets: {},
    reroutes: {},
    nextOrdinal: 100,
    ...partial,
    id: asGraphDefId(partial.id),
  }
}

const node = (id: string, type = 'KSampler', mode?: 'active' | 'muted' | 'bypassed') => ({
  id: asNodeId(id),
  type,
  values: {},
  ...(mode ? { mode } : {}),
})

function docWith(overrides?: Partial<WorkflowDocument>): WorkflowDocument {
  return {
    format: 'dinkster-workflow',
    formatVersion: 1,
    lineage: asLineageId('lin1'),
    root: asGraphDefId('g0'),
    graphs: {
      g0: graph({
        id: 'g0',
        nodes: { n1: node('n1'), n2: node('n2', 'KSampler', 'muted'), s1: node('s1', '#sub1') },
      }),
      sub1: graph({ id: 'sub1', name: 'Sub' }),
    },
    view: { graphs: { g0: { nodes: { n1: { position: { x: 0, y: 0 }, size: { width: 300, height: 200 } } } } } },
    ...overrides,
  }
}

function ctx(target: MenuTarget, extra?: Partial<MenuContext>): MenuContext {
  return {
    doc: docWith(),
    graphId: 'g0',
    target,
    selection: { nodes: [], links: [], reroutes: [] },
    worldX: 10,
    worldY: 20,
    ...extra,
  }
}

function coreRegistry() {
  const registry = createMenuRegistry()
  for (const c of coreMenuContributions()) registry.register(c)
  return registry
}

/** A disconnect from an input of `nodeId`, batched with compacting that node. */
const compacting = (nodeId: string, disconnect: { command: string; params: Record<string, unknown> }) => ({
  command: 'batch',
  params: { invocations: [disconnect, { command: 'dynamic.compact', params: { graphId: 'g0', nodeId } }] },
})

function menuDescendants(items: readonly MenuItem[]): MenuItem[] {
  return items.flatMap((item) => [item, ...menuDescendants(item.children ?? [])])
}

function requireAction(item: MenuItem): MenuActionItem {
  if (!item.action) throw new Error(`expected '${item.id}' to be an action item`)
  return item
}

describe('createMenuRegistry', () => {
  const item = (id: string) => ({ id, label: id, action: { kind: 'host', action: 'noop' } }) as const
  const contrib = (id: string, group: string, order?: number, targets: MenuTarget['kind'][] = ['canvas']): MenuContribution => ({
    id,
    targets,
    group,
    ...(order !== undefined ? { order } : {}),
    resolve: () => [item(`${id}.item`)],
  })

  it('rejects duplicate contribution ids and unregisters cleanly', () => {
    const reg = createMenuRegistry()
    const un = reg.register(contrib('a', '10'))
    expect(() => reg.register(contrib('a', '20'))).toThrow(/already registered/)
    un()
    expect(() => reg.register(contrib('a', '20'))).not.toThrow()
  })

  it('orders by group, then order, then id; merges same-group contributions', () => {
    const reg = createMenuRegistry()
    // Registration order is deliberately scrambled.
    reg.register(contrib('z.late', '10-nav', 5))
    reg.register(contrib('a.early', '10-nav', 1))
    reg.register(contrib('m.edit', '90-edit'))
    reg.register(contrib('b.default', '10-nav')) // order defaults to 0
    const groups = reg.resolve(ctx({ kind: 'canvas' }))
    expect(groups.map((g) => g.group)).toEqual(['10-nav', '90-edit'])
    expect(groups[0]!.items.map((i) => i.id)).toEqual(['b.default.item', 'a.early.item', 'z.late.item'])
  })

  it('filters by target kind and hides empty resolutions', () => {
    const reg = createMenuRegistry()
    reg.register(contrib('canvas.only', '10', 0, ['canvas']))
    reg.register(contrib('node.only', '10', 0, ['node']))
    reg.register({ id: 'hidden', targets: ['canvas'], group: '10', resolve: () => [] })
    const groups = reg.resolve(ctx({ kind: 'canvas' }))
    expect(groups.flatMap((g) => g.items.map((i) => i.id))).toEqual(['canvas.only.item'])
  })

})

describe('core contributions', () => {
  it('does not offer or apply bypass to a selection containing Repeat, but still mutes it', () => {
    const original = docWith()
    const doc: WorkflowDocument = { ...original, graphs: { ...original.graphs,
      g0: { ...original.graphs.g0!, nodes: { ...original.graphs.g0!.nodes,
        s1: { ...original.graphs.g0!.nodes.s1!, region: { kind: 'repeat', countPort: '$times' } },
      } },
      sub1: { ...original.graphs.sub1!, nodes: { inner: node('inner') }, boundary: { body: [
        { kind: 'output', id: 'result', binds: { kind: 'port', node: asNodeId('inner'), port: 'value' as never } },
      ] } },
    } }
    const groups = coreRegistry().resolve(ctx({ kind: 'node', nodeId: 's1' }, {
      doc, selection: { nodes: ['n1', 's1'], links: [], reroutes: [] },
    }))
    const mode = groups.find((group) => group.group === '20-mode')!.items[0]!
    expect(mode.children?.map((item) => item.id)).toEqual(['core.node.mode.active', 'core.node.mode.muted'])
    const store = new DocumentStore(doc, coreCommandRegistry())
    expect(store.dispatch({ command: 'node.setMode', params: {
      graphId: 'g0', nodeIds: ['n1', 's1'], mode: 'bypassed',
    } }).ok).toBe(false)
    expect(store.doc).toEqual(doc)
    const mute = requireAction(mode.children![1]!).action
    if (mute.kind !== 'command') throw new Error('Mute must dispatch a command')
    const muted = store.dispatch(mute.invocation)
    expect(muted.diagnostics).toEqual([])
    expect(muted.ok).toBe(true)
    expect(store.doc.graphs.g0!.nodes.s1!.mode).toBe('muted')
    expect(store.doc.graphs.g0!.nodes.n1!.mode).toBe('muted')
    expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(doc)
  })

  it('node menu offers modes with the current mode checked', () => {
    const groups = coreRegistry().resolve(ctx({ kind: 'node', nodeId: 'n2' }))
    const mode = groups.find((g) => g.group === '20-mode')!.items[0]!
    expect(mode).toMatchObject({ id: 'core.node.mode', label: 'Mode' })
    expect(mode.children?.map((i) => `${i.id}:${i.checked}`)).toEqual([
      'core.node.mode.active:false',
      'core.node.mode.muted:true',
      'core.node.mode.bypassed:false',
    ])
    const muted = requireAction(mode.children![1]!)
    expect(muted.action).toEqual({
      kind: 'command',
      invocation: { command: 'node.setMode', params: { graphId: 'g0', nodeIds: ['n2'], mode: 'muted' } },
    })
    expect(mode.icon).toBe('sliders-horizontal')
    expect(muted.icon).toBe('volume-x')
  })

  it('offers make unique only for a multiply-linked subgraph occurrence', () => {
    const base = docWith()
    const shared = docWith({
      graphs: {
        ...base.graphs,
        g0: {
          ...base.graphs.g0!,
          nodes: {
            ...base.graphs.g0!.nodes,
            s2: node('s2', '#sub1'),
          },
        },
      },
    })
    const items = coreRegistry().resolve(ctx({ kind: 'node', nodeId: 's1' }, { doc: shared }))
      .flatMap((group) => group.items)
    expect(items.find((item) => item.id === 'core.node.localize')).toMatchObject({
      label: 'Make unique',
      icon: 'copy-plus',
      action: { kind: 'command', invocation: { command: 'occurrence.localize', params: { graphId: 'g0', nodeId: 's1' } } },
    })
    expect(coreRegistry().resolve(ctx({ kind: 'node', nodeId: 's1' }))
      .flatMap((group) => group.items).some((item) => item.id === 'core.node.localize')).toBe(false)
  })

  it('carries only shortcuts backed by the supplied keybinding registry snapshot', () => {
    const groups = coreRegistry().resolve(ctx({ kind: 'node', nodeId: 'n1' }, {
      shortcuts: { 'edit.delete': 'Delete', 'node.mute': 'Ctrl+M' },
    }))
    const items = menuDescendants(groups.flatMap((group) => group.items))
    expect(items.find((item) => item.id === 'core.node.delete')?.shortcut).toBe('Delete')
    expect(items.find((item) => item.id === 'core.node.mode.muted')?.shortcut).toBe('Ctrl+M')
    expect(items.find((item) => item.id === 'core.node.copy')?.shortcut).toBeUndefined()
  })

  it('mode acts on the whole selection when the target rides it', () => {
    const c = ctx({ kind: 'node', nodeId: 'n1' }, { selection: { nodes: ['n1', 'n2'], links: [], reroutes: [] } })
    const groups = coreRegistry().resolve(c)
    const mode = groups.find((g) => g.group === '20-mode')!.items[0]!
    const active = requireAction(mode.children![0]!)
    expect(active.action.kind).toBe('command')
    if (active.action.kind === 'command')
      expect(active.action.invocation.params).toMatchObject({ nodeIds: ['n1', 'n2'] })
    // Mixed modes: nothing checked.
    expect(mode.children!.every((i) => i.checked === false)).toBe(true)
    // Delete label reflects the count.
    const edit = groups.find((g) => g.group === '90-edit')!
    expect(edit.items.find((item) => item.id === 'core.node.copy')!.label).toBe('Copy selected nodes')
    expect(edit.items.find((item) => item.id === 'core.node.delete')!.label).toBe('Delete 2 nodes')
  })

  it('minimizes or restores the whole selected node set with one command', () => {
    const selection = { nodes: ['n1', 'n2'], links: [], reroutes: [] }
    const initial = coreRegistry().resolve(ctx({ kind: 'node', nodeId: 'n1' }, { selection }))
      .flatMap((group) => group.items)
      .find((item) => item.id === 'core.node.minimize')!
    expect(initial).toMatchObject({
      label: 'Minimize',
      icon: 'minimize-2',
      action: {
        kind: 'command',
        invocation: {
          command: 'view.setNodeCollapsed',
          params: { graphId: 'g0', nodeIds: ['n1', 'n2'], collapsed: true },
        },
      },
    })

    const minimized = docWith({
      view: { graphs: { g0: { nodes: { n1: { collapsed: true }, n2: { collapsed: true } } } } },
    })
    const restore = coreRegistry().resolve(ctx({ kind: 'node', nodeId: 'n1' }, { selection, doc: minimized }))
      .flatMap((group) => group.items)
      .find((item) => item.id === 'core.node.minimize')!
    expect(restore).toMatchObject({
      label: 'Restore',
      icon: 'maximize-2',
      action: {
        kind: 'command',
        invocation: {
          command: 'view.setNodeCollapsed',
          params: { graphId: 'g0', nodeIds: ['n1', 'n2'], collapsed: false },
        },
      },
    })
  })

  it('offers explicit dynamic compaction only for selected nodes with persisted family members', () => {
    const base = docWith()
    const baseGraph = base.graphs.g0!
    const document = docWith({
      graphs: {
        ...base.graphs,
        g0: {
          ...baseGraph,
          nodes: {
            ...baseGraph.nodes,
            n1: { ...baseGraph.nodes.n1!, dynamic: { images: { members: ['m0'], seq: 1 } } },
            n2: {
              ...baseGraph.nodes.n2!,
              dynamic: { mode: { selected: 'batch' }, images: { members: ['m4'], seq: 5 } },
            },
          },
        },
      },
    })
    const selection = { nodes: ['n1', 'n2', 's1'], links: [], reroutes: [] }
    const groups = coreRegistry().resolve(ctx({ kind: 'node', nodeId: 'n1' }, { doc: document, selection }))
    const compact = requireAction(groups.flatMap((group) => group.items)
      .find((entry) => entry.id === 'core.node.compactDynamic')!)
    expect(compact.label).toBe('Clear unused slots on 2 nodes')
    const single = coreRegistry().resolve(ctx({ kind: 'node', nodeId: 'n1' }, { doc: document }))
      .flatMap((group) => group.items).find((entry) => entry.id === 'core.node.compactDynamic')!
    expect(single.label).toBe('Clear unused slots')
    setLocale('zh')
    try {
      const localized = coreRegistry().resolve(ctx({ kind: 'node', nodeId: 'n1' }, { doc: document, selection }))
        .flatMap((group) => group.items).find((entry) => entry.id === 'core.node.compactDynamic')!
      expect(localized.label).toBe('\u6e05\u9664 2 \u4e2a\u8282\u70b9\u4e0a\u672a\u4f7f\u7528\u7684\u63d2\u69fd')
      const localizedSingle = coreRegistry().resolve(ctx({ kind: 'node', nodeId: 'n1' }, { doc: document }))
        .flatMap((group) => group.items).find((entry) => entry.id === 'core.node.compactDynamic')!
      expect(localizedSingle.label).toBe('\u6e05\u9664\u672a\u4f7f\u7528\u7684\u63d2\u69fd')
    } finally {
      setLocale('en')
    }
    expect(compact.action).toEqual({
      kind: 'command',
      invocation: {
        command: 'batch',
        params: {
          invocations: [
            { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'n1', clearRetainedOutputs: true } },
            { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'n2', clearRetainedOutputs: true } },
          ],
        },
      },
    })

    const withoutMembers = docWith({
      graphs: {
        ...base.graphs,
        g0: {
          ...baseGraph,
          nodes: {
            ...baseGraph.nodes,
            n1: {
              ...baseGraph.nodes.n1!,
              dynamic: { images: { seq: 1 }, mode: { selected: 'batch' } },
            },
          },
        },
      },
    })
    expect(coreRegistry().resolve(ctx({ kind: 'node', nodeId: 'n1' }, { doc: withoutMembers }))
      .flatMap((group) => group.items).some((entry) => entry.id === 'core.node.compactDynamic')).toBe(false)
  })

  it('node color offers the shared presets and Default for one node', () => {
    const groups = coreRegistry().resolve(ctx({ kind: 'node', nodeId: 'n1' }))
    const colors = menuDescendants(groups.flatMap((group) => group.items))
      .filter((item) => item.id.startsWith('core.node.color.'))
    expect(colors[0]).toMatchObject({
      checked: true,
      action: {
        kind: 'command',
        invocation: { command: 'view.setNodeColor', params: { graphId: 'g0', nodeId: 'n1', color: null } },
      },
    })
    expect(colors[1]).toMatchObject({
      checked: false,
      action: {
        kind: 'command',
        invocation: { command: 'view.setNodeColor', params: { graphId: 'g0', nodeId: 'n1', color: '#355c7d' } },
      },
    })
  })

  it('node color batches every selected node when the target rides the selection', () => {
    const selection = { nodes: ['n1', 'n2'], links: [], reroutes: [] }
    const groups = coreRegistry().resolve(ctx({ kind: 'node', nodeId: 'n1' }, { selection }))
    const blue = menuDescendants(groups.flatMap((group) => group.items))
      .find((item) => item.id === 'core.node.color.blue')!
    expect(requireAction(blue).action).toEqual({
      kind: 'command',
      invocation: {
        command: 'batch',
        params: {
          invocations: [
            { command: 'view.setNodeColor', params: { graphId: 'g0', nodeId: 'n1', color: '#355c7d' } },
            { command: 'view.setNodeColor', params: { graphId: 'g0', nodeId: 'n2', color: '#355c7d' } },
          ],
        },
      },
    })
  })

  it('open-subgraph appears only for subgraph instances', () => {
    const reg = coreRegistry()
    const plain = reg.resolve(ctx({ kind: 'node', nodeId: 'n1' }))
    expect(plain.some((g) => g.items.some((i) => i.id === 'core.node.openSubgraph'))).toBe(false)
    const sub = reg.resolve(ctx({ kind: 'node', nodeId: 's1' }))
    const nav = sub.find((g) => g.group === '10-nav')!
    expect(nav.items.find((item) => item.id === 'core.node.openSubgraph')).toMatchObject({
      id: 'core.node.openSubgraph',
      action: { kind: 'host', action: 'openSubgraph', params: { nodeId: 's1' } },
    })
    expect(nav.items.find((item) => item.id === 'core.node.toggleSubgraphFrame')).toMatchObject({
      label: 'Open in place',
      action: { kind: 'command', invocation: { command: 'view.setSubgraphFrame', params: { nodeId: 's1', open: true } } },
    })
  })

  it('names a whole choice like its drawn row without changing its stored address', () => {
    for (const displayName of [undefined, '', 'Saved Shape']) {
      const doc = docWith()
      const inside = { ...doc, graphs: { ...doc.graphs,
        sub1: graph({ id: 'sub1', nodes: { crop: node('crop', 'Crop') } }),
      } }
      const groups = coreRegistry().resolve(ctx({ kind: 'widget', nodeId: 'crop', inputId: 'set_by', construct: true }, {
        doc: inside, graphId: 'sub1', resolve: () => ({ type: 'Crop', displayName: 'Crop', source: 'v3', category: 'test', isOutputNode: false,
          body: [{ kind: 'choice', id: 'set_by', ...(displayName === undefined ? {} : { displayName }), required: true, shared: [],
            options: [{ key: 'rectangle', rows: [] }, { key: 'edges', rows: [] }] }],
        }),
      }))
      const show = menuDescendants(groups.flatMap((group) => group.items))
        .find((item) => item.id === 'core.boundary.showWhole.set_by')!
      expect(show.label).toBe(`Show ${displayName || 'set by'} on subgraph node`)
      expect(requireAction(show).action).toEqual({ kind: 'command', invocation: {
        command: 'boundary.showOnSubgraphNode', params: { graphId: 'sub1', node: 'crop', port: 'set_by' },
      } })
    }
  })

  it('removes an exposed inner field and its outside wires even when its value belongs to the parent use', () => {
    for (const keepUnusedPins of [false, true]) {
      const doc = docWith()
      const original: WorkflowDocument = { ...doc, graphs: { ...doc.graphs,
        g0: { ...doc.graphs.g0!, nodes: { ...doc.graphs.g0!.nodes, s2: node('s2', '#sub1') }, links: Object.fromEntries(
          ['s1', 's2'].map((id) => [id, { id: asLinkId(id),
            from: { node: asNodeId('n1'), port: asPortId('out') }, to: { node: asNodeId(id), port: asPortId('radius') } }]),
        ) },
        sub1: graph({ id: 'sub1', keepUnusedPins, nodes: { inner: { ...node('inner'), values: { radius: 1 } } },
          boundary: { body: [{ kind: 'input', id: 'radius', promoted: true, wireHidden: true,
            binds: { kind: 'port', node: asNodeId('inner'), port: asPortId('radius') } }] } }),
      } }
      const groups = coreRegistry().resolve(ctx({ kind: 'widget', nodeId: 'inner', inputId: 'radius',
        address: { port: 'radius' }, owner: { graphId: 'g0', nodeId: 's1', inputId: 'radius' },
      }, { doc: original, graphId: 'sub1' }))
      const remove = groups.flatMap((group) => group.items).find((item) => item.id === 'core.widget.subgraphNode.remove')
      expect(remove).toBeDefined()
      const action = requireAction(remove!).action
      if (action.kind !== 'command') throw new Error('Expected a removal command')
      const store = new DocumentStore(original, coreCommandRegistry())
      expect(store.dispatch(action.invocation).ok).toBe(true)
      expect(store.doc.graphs.sub1!.boundary?.body).toEqual([])
      expect(store.doc.graphs.g0!.links).toEqual({})
      expect(store.doc.graphs.sub1!.nodes).toEqual(original.graphs.sub1!.nodes)
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(original)
    }
  })

  it('offers node help only when the wire marker is present', () => {
    const reg = coreRegistry()
    const absent = reg.resolve(ctx({ kind: 'node', nodeId: 'n1' }))
    expect(absent.flatMap((group) => group.items).some((item) => item.id === 'core.node.help')).toBe(false)
    const available = reg.resolve(ctx({ kind: 'node', nodeId: 'n1' }, {
      nodeHasDocs: true,
      shortcuts: { 'node.help': 'F1' },
    }))
    expect(available.flatMap((group) => group.items).find((item) => item.id === 'core.node.help')).toMatchObject({
      label: 'Help', shortcut: 'F1',
      action: { kind: 'host', action: 'openNodeHelp', params: { nodeId: 'n1' } },
    })
  })

  it('reset-size appears only with a manual size override and clears via command', () => {
    const reg = coreRegistry()
    const sized = reg.resolve(ctx({ kind: 'node', nodeId: 'n1' }))
    const layout = sized.find((g) => g.group === '30-layout')!
    expect(layout.items.find((i) => i.id === 'core.node.resetSize')).toMatchObject({
      id: 'core.node.resetSize',
      action: {
        kind: 'command',
        invocation: { command: 'view.setNodeSize', params: { graphId: 'g0', nodeId: 'n1', size: null } },
      },
    })
    // n2 has no view size; no reset-size item anywhere.
    const unsized = reg.resolve(ctx({ kind: 'node', nodeId: 'n2' }))
    expect(unsized.some((g) => g.items.some((i) => i.id === 'core.node.resetSize'))).toBe(false)
  })

  it('node rename is always offered; Reset Name appears only for a real override', () => {
    const reg = coreRegistry()
    const plain = reg.resolve(ctx({ kind: 'node', nodeId: 'n1' }, { nodeDisplayName: 'K Sampler' }))
    expect(plain.flatMap((g) => g.items).find((i) => i.id === 'core.node.rename')).toMatchObject({
      label: 'Rename...',
      action: { kind: 'host', action: 'renameNode', params: { nodeId: 'n1' } },
    })
    expect(plain.some((g) => g.items.some((i) => i.id === 'core.node.resetName'))).toBe(false)

    const base = docWith()
    const renamedDoc = {
      ...base,
      graphs: {
        ...base.graphs,
        g0: { ...base.graphs.g0!, nodes: { ...base.graphs.g0!.nodes, n1: { ...base.graphs.g0!.nodes.n1!, title: 'Custom' } } },
      },
    }
    const renamed = reg.resolve(ctx(
      { kind: 'node', nodeId: 'n1' },
      { doc: renamedDoc, nodeDisplayName: 'K Sampler' },
    ))
    expect(renamed.flatMap((g) => g.items).find((i) => i.id === 'core.node.resetName')).toMatchObject({
      label: 'Reset name',
      action: {
        kind: 'command',
        invocation: { command: 'node.setTitle', params: { graphId: 'g0', nodeId: 'n1', title: null } },
      },
    })

    const sameDoc = {
      ...renamedDoc,
      graphs: {
        ...renamedDoc.graphs,
        g0: { ...renamedDoc.graphs.g0, nodes: { ...renamedDoc.graphs.g0.nodes, n1: { ...renamedDoc.graphs.g0.nodes.n1!, title: 'K Sampler' } } },
      },
    }
    const same = reg.resolve(ctx(
      { kind: 'node', nodeId: 'n1' },
      { doc: sameDoc, nodeDisplayName: 'K Sampler' },
    ))
    expect(same.some((g) => g.items.some((i) => i.id === 'core.node.resetName'))).toBe(false)
  })

  it('group contributions: add at cursor, rename/color/delete on the group target', () => {
    const reg = coreRegistry()

    // Canvas offers Add Group with cursor-anchored bounds.
    const canvas = reg.resolve(ctx({ kind: 'canvas' }))
    const addGroup = canvas.flatMap((g) => g.items).find((i) => i.id === 'core.canvas.addGroup')!
    expect(addGroup.action).toMatchObject({
      kind: 'command',
      invocation: {
        command: 'view.createGroup',
        params: { graphId: 'g0', title: 'Group', bounds: { x: 10, y: 20, width: 320, height: 220 } },
      },
    })

    // Node target offers grouping the selection as a host action.
    const nodeMenu = reg.resolve(ctx({ kind: 'node', nodeId: 'n1' }, { selection: { nodes: ['n1', 'n2'], links: [], reroutes: [] } }))
    const groupSel = nodeMenu.flatMap((g) => g.items).find((i) => i.id === 'core.node.groupSelection')!
    expect(groupSel.label).toBe('Group')
    expect(groupSel.action).toEqual({ kind: 'host', action: 'groupSelection' })

    // Group target: rename (host), color presets (checked on current), delete.
    const doc = docWith({
      view: {
        graphs: {
          g0: {
            nodes: {},
            groups: {
              grp0: { id: 'grp0', title: 'Stage', bounds: { x: 0, y: 0, width: 100, height: 100 }, color: '#355c7d' },
            },
          },
        },
      },
    })
    const groupMenu = reg.resolve(ctx({ kind: 'group', groupId: 'grp0' }, { doc }))
    const items = menuDescendants(groupMenu.flatMap((g) => g.items))
    expect(items.find((i) => i.id === 'core.group.rename')!.action).toEqual({
      kind: 'host',
      action: 'renameGroup',
      params: { groupId: 'grp0' },
    })
    const blue = items.find((i) => i.id === 'core.group.color.blue')!
    expect(blue.checked).toBe(true)
    expect(blue.action).toMatchObject({
      kind: 'command',
      invocation: { command: 'view.setGroupColor', params: { graphId: 'g0', groupId: 'grp0', color: '#355c7d' } },
    })
    const def = items.find((i) => i.id === 'core.group.color.default')!
    expect(def.checked).toBe(false)
    expect(def.action).toMatchObject({
      invocation: { command: 'view.setGroupColor', params: { color: null } },
    })
    expect(items.find((i) => i.id === 'core.group.delete')!.action).toMatchObject({
      kind: 'command',
      invocation: { command: 'view.removeGroup', params: { graphId: 'g0', groupId: 'grp0' } },
    })

    // Unknown group id resolves to nothing.
    const ghost = reg.resolve(ctx({ kind: 'group', groupId: 'nope' }, { doc }))
    expect(ghost.flatMap((g) => g.items)).toEqual([])
  })

  describe('a member of a group freed from the menu', () => {
    // b stores members image0 and image1 of a group that grows by plugging in;
    // s1 feeds image0 by a wire, s2 feeds image1 by a wire or a named net.
    const memberDoc = (byNet: boolean) => ({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'm', root: 'g0', view: { graphs: {} },
      graphs: { g0: {
        id: 'g0', name: 'g0', reroutes: {}, nextOrdinal: 100,
        nodes: {
          s1: { id: 's1', type: 'Src', values: {} },
          s2: { id: 's2', type: 'Src', values: {} },
          b: { id: 'b', type: 'Batch', values: {}, dynamic: { images: { members: ['image0', 'image1'], seq: 2 } } },
        },
        links: {
          l1: { id: 'l1', from: { node: 's1', port: 'out' }, to: { node: 'b', port: 'images.image0' } },
          ...(byNet ? {} : { l2: { id: 'l2', from: { node: 's2', port: 'out' }, to: { node: 'b', port: 'images.image1' } } }),
        },
        nets: byNet
          ? { n1: { id: 'n1', name: 'pic', source: { node: 's2', port: 'out' }, sinks: [{ node: 'b', port: 'images.image1' }] } }
          : {},
      } },
    }) as unknown as WorkflowDocument
    const freed = { node: 'b', port: 'images.image1' }

    it.each([
      { name: 'Delete link on a wire', byNet: false, target: { kind: 'link', linkId: 'l2', to: freed }, item: 'core.link.delete' },
      { name: 'Delete link on a net wire', byNet: true, target: { kind: 'link', linkId: 'n1:b', netId: 'n1', to: freed }, item: 'core.link.delete' },
      { name: 'turning Connect to net off', byNet: true, target: { kind: 'pin', nodeId: 'b', portId: freed.port, direction: 'in' }, item: 'core.pin.connectToNet.n1' },
      { name: 'Disconnect this input on a net tag', byNet: true, target: { kind: 'net', netId: 'n1', role: 'sink', nodeId: 'b', portId: freed.port }, item: 'core.net.stubDisconnect' },
    ] as const)('$name removes the member, and one undo brings it and its wire back', ({ byNet, target, item }) => {
      const store = new DocumentStore(memberDoc(byNet), coreCommandRegistry())
      const action = coreRegistry()
        .resolve(ctx(target as MenuTarget, { doc: store.doc }))
        .flatMap((group) => group.items)
        .find((candidate) => candidate.id === item) as MenuActionItem
      expect(action.action.kind).toBe('command')
      if (action.action.kind !== 'command') return
      expect(store.dispatch(action.action.invocation).ok).toBe(true)
      const graph = () => store.doc.graphs['g0']!
      expect(graph().nodes['b']!.dynamic?.['images']?.members).toEqual(['image0'])
      store.undo()
      expect(graph().nodes['b']!.dynamic?.['images']?.members).toEqual(['image0', 'image1'])
      if (byNet) expect(graph().nets['n1']!.sinks).toEqual([freed])
      else expect(graph().links['l2']).toBeDefined()
    })
  })

  it('link delete uses link.disconnect for ordinary links and net.disconnectInput for nets', () => {
    const reg = coreRegistry()
    const ordinary = reg.resolve(
      ctx({ kind: 'link', linkId: 'l4', to: { node: 'n2', port: 'model' } }),
    )
    expect(ordinary[0]!.items[0]!.action).toEqual({
      kind: 'command',
      invocation: compacting('n2', { command: 'link.disconnect', params: { graphId: 'g0', linkId: 'l4' } }),
    })
    const net = reg.resolve(
      ctx({ kind: 'link', linkId: 'net:t5:0', netId: 't5', to: { node: 'n2', port: 'ctx' } }),
    )
    expect(net[0]!.items[0]!.action).toEqual({
      kind: 'command',
      invocation: compacting('n2', { command: 'net.disconnectInput', params: { graphId: 'g0', to: { node: 'n2', port: 'ctx' } } }),
    })
  })

  it('fold menus reverse the current document while their painted targets lag', () => {
    const reg = coreRegistry()
    for (const kind of ['section', 'line', 'widget'] as const) {
      const store = new DocumentStore(docWith(), coreCommandRegistry())
      const command = kind === 'section' ? 'view.setSectionCollapsed' : 'view.setLineFolded'
      const params = kind === 'section' ? { sectionId: 'adv' } : { lineKey: 'steps' }
      const field = kind === 'section' ? 'collapsed' : 'folded'
      const stored = () => kind === 'section'
        ? store.doc.view.graphs.g0!.nodes.n1!.sections?.adv?.collapsed
        : store.doc.view.graphs.g0!.nodes.n1!.lines?.steps?.folded
      expect(store.dispatch({ command, params: { graphId: 'g0', nodeId: 'n1', ...params, [field]: true } }).ok).toBe(true)
      for (const painted of [false, true]) {
        const target: MenuTarget = kind === 'section'
          ? { kind, nodeId: 'n1', sectionId: 'adv', collapsed: painted }
          : kind === 'line'
            ? { kind, nodeId: 'n1', key: 'steps', folded: painted }
            : { kind, nodeId: 'n1', inputId: 'steps', line: { key: 'steps', folded: painted } }
        const item = reg.resolve(ctx(target, { doc: store.doc })).flatMap(group => group.items)
          .find(item => item.id === `core.${kind === 'section' ? 'section' : 'line'}.toggle`) as MenuActionItem
        expect(item.label).toBe(kind === 'section'
          ? painted ? 'Collapse section' : 'Expand section'
          : painted ? 'Fold line' : 'Unfold line')
        expect(item.action.kind).toBe('command')
        if (item.action.kind !== 'command') throw new Error('Expected fold command')
        expect(store.dispatch(item.action.invocation).ok).toBe(true)
        expect(stored()).toBe(painted)
      }
      expect(store.undo()).toBe(true)
      expect(stored()).toBe(false)
    }
    for (const collapsedByDefault of [false, true]) {
      const store = new DocumentStore(docWith(), coreCommandRegistry())
      const target: MenuTarget = { kind: 'section', nodeId: 'n1', sectionId: 'adv', collapsed: !collapsedByDefault }
      const resolve: MenuContext['resolve'] = () => ({
        type: 'KSampler', displayName: 'KSampler', source: 'v3', category: 'test', isOutputNode: false,
        body: [{ kind: 'section', id: 'adv', rows: [], collapsedByDefault }],
      })
      for (const collapsed of [collapsedByDefault, !collapsedByDefault]) {
        const item = reg.resolve(ctx(target, { doc: store.doc, resolve })).flatMap(group => group.items)
          .find(item => item.id === 'core.section.toggle') as MenuActionItem
        expect(item.label).toBe(collapsed ? 'Expand section' : 'Collapse section')
        if (item.action.kind !== 'command') throw new Error('Expected section command')
        expect(store.dispatch(item.action.invocation).ok).toBe(true)
        expect(store.doc.view.graphs.g0!.nodes.n1!.sections?.adv?.collapsed).toBe(!collapsed)
      }
      expect(store.undo()).toBe(true)
      expect(store.undo()).toBe(true)
      expect(store.doc.view.graphs.g0!.nodes.n1!.sections?.adv?.collapsed).toBeUndefined()
      expect(reg.resolve(ctx(target, { doc: store.doc, resolve }))[0]!.items[0]!.label)
        .toBe(collapsedByDefault ? 'Expand section' : 'Collapse section')
    }
  })

  it('queue-selection rides the selection and drops unknown nodes', () => {
    const reg = coreRegistry()
    const groups = reg.resolve(
      ctx({ kind: 'node', nodeId: 'n1' }, { selection: { nodes: ['n1', 'n2', 'ghost'], links: [], reroutes: [] } }),
    )
    const item = groups.flatMap((g) => g.items).find((i) => i.id === 'core.node.queueSelection')
    expect(item).toMatchObject({
      label: 'Run up to selection',
      action: { kind: 'host', action: 'queueSelection', params: { nodeIds: ['n1', 'n2'] } },
    })
  })

  it('queue-selection is root-graph only (subgraph occurrences are ambiguous)', () => {
    const reg = coreRegistry()
    const groups = reg.resolve(ctx({ kind: 'node', nodeId: 'n1' }, { graphId: 'sub1' }))
    expect(groups.flatMap((g) => g.items).find((i) => i.id === 'core.node.queueSelection')).toBeUndefined()
  })

  it('omits selection execution only when every selected node is known to be virtual', () => {
    const reg = coreRegistry()
    const schemas = new Map(CORE_VIRTUAL_NODE_KINDS.map((kind) => [kind.id, kind.schema]))
    schemas.set('extension.annotation', { ...CORE_VIRTUAL_NODE_KINDS[0]!.schema, type: 'extension.annotation' })
    const doc = docWith({ graphs: { g0: graph({ id: 'g0', nodes: {
      note: { ...node('note', 'dinkster.note'), virtual: true },
      markdown: { ...node('markdown', 'dinkster.markdown_note'), virtual: true },
      annotation: { ...node('annotation', 'extension.annotation'), virtual: true },
      unknown: { ...node('unknown', 'extension.unknown'), virtual: true },
      unmarked: node('unmarked', 'dinkster.note'),
      runnable: node('runnable'),
    } }) } })
    const runItem = (nodes: string[]) => reg.resolve(ctx({ kind: 'node', nodeId: nodes[0]! }, {
      doc, resolve: (type) => schemas.get(type), selection: { nodes, links: [], reroutes: [] },
    })).flatMap((group) => group.items).find((item) => item.id === 'core.node.queueSelection')
    for (const nodes of [['note'], ['markdown'], ['annotation'], ['note', 'markdown', 'annotation']]) {
      expect(runItem(nodes)).toBeUndefined()
    }
    for (const nodes of [['note', 'runnable'], ['note', 'unknown'], ['unmarked']]) {
      expect(runItem(nodes)).toMatchObject({
        keepWhenDisabled: true,
        action: { kind: 'host', action: 'queueSelection', params: { nodeIds: nodes } },
      })
    }
  })
})

describe('named net contributions', () => {
  // g0 carries one net 'ctx' (n1.out0 -> n2.ctx); sub1 carries its own net.
  function netDoc(collapsed = false): WorkflowDocument {
    return docWith({
      graphs: {
        g0: graph({
          id: 'g0',
          nodes: { n1: node('n1'), n2: node('n2'), n3: node('n3') },
          nets: {
            t5: {
              id: 't5' as never,
              name: 'ctx',
              source: { node: 'n1' as never, port: 'out0' as never },
              sinks: [{ node: 'n2' as never, port: 'ctx' as never }],
            },
          },
        }),
        sub1: graph({
          id: 'sub1',
          name: 'Sub',
          nodes: { m1: node('m1') },
          nets: {
            u7: {
              id: 'u7' as never,
              name: 'inner',
              source: { node: 'm1' as never, port: 'out0' as never },
              sinks: [],
            },
          },
        }),
      },
      view: { graphs: collapsed ? { g0: { nodes: {}, collapsedNets: ['t5'] } } : {} },
    })
  }

  it('hides every creation and management item when the capability is disabled', () => {
    const reg = coreRegistry()
    const options = { doc: netDoc(), features: { namedNets: false } }
    const targets = [
      { kind: 'pin', nodeId: 'n1', portId: 'out0', direction: 'out' },
      { kind: 'pin', nodeId: 'n2', portId: 'ctx', direction: 'in' },
      { kind: 'link', linkId: 'net:t5:0', netId: 't5', to: { node: 'n2', port: 'ctx' } },
      { kind: 'net', netId: 't5', role: 'sink', nodeId: 'n2', portId: 'ctx' },
    ] as const
    for (const target of targets) {
      const ids = reg.resolve(ctx(target, options)).flatMap((group) => group.items.map((item) => item.id))
      expect(ids.filter((id) => id.includes('Net') || id.startsWith('core.net.'))).toEqual([])
    }
  })

  it('output pins offer promote-to-net as a host action; input pins do not', () => {
    const reg = coreRegistry()
    const out = reg.resolve(ctx({ kind: 'pin', nodeId: 'n1', portId: 'out0', direction: 'out' }, { doc: netDoc() }))
    const promote = out.flatMap((g) => g.items).find((i) => i.id === 'core.pin.promoteToNet')
    expect(promote).toMatchObject({
      action: { kind: 'host', action: 'promoteToNet', params: { source: { node: 'n1', port: 'out0' } } },
    })
    const inn = reg.resolve(ctx({ kind: 'pin', nodeId: 'n2', portId: 'ctx', direction: 'in' }, { doc: netDoc() }))
    expect(inn.flatMap((g) => g.items).some((i) => i.id === 'core.pin.promoteToNet')).toBe(false)
  })

  it('input pins list only this graph definition\'s nets, checked when connected', () => {
    const reg = coreRegistry()
    const items = reg
      .resolve(ctx({ kind: 'pin', nodeId: 'n2', portId: 'ctx', direction: 'in' }, { doc: netDoc() }))
      .flatMap((g) => g.items)
      .filter((i) => i.id.startsWith('core.pin.connectToNet.'))
    // Exactly ONE net: g0's 'ctx'. sub1's 'inner' must not leak across the boundary.
    expect(items.map((i) => i.id)).toEqual(['core.pin.connectToNet.t5'])
    expect(items[0]).toMatchObject({ checked: true })
    // Connected input: the item disconnects instead of re-connecting.
    expect(items[0]!.action).toEqual({
      kind: 'command',
      invocation: compacting('n2', { command: 'net.disconnectInput', params: { graphId: 'g0', to: { node: 'n2', port: 'ctx' } } }),
    })
    // Unconnected input on another node: same net, connect action.
    const other = reg
      .resolve(ctx({ kind: 'pin', nodeId: 'n3', portId: 'ctx', direction: 'in' }, { doc: netDoc() }))
      .flatMap((g) => g.items)
      .find((i) => i.id === 'core.pin.connectToNet.t5')!
    expect(other.checked).toBe(false)
    expect(other.action).toEqual({
      kind: 'command',
      invocation: { command: 'net.connectInput', params: { graphId: 'g0', netId: 't5', to: { node: 'n3', port: 'ctx' } } },
    })
    // The net's own source node is never offered its own net (self-loop).
    const self = reg
      .resolve(ctx({ kind: 'pin', nodeId: 'n1', portId: 'in0', direction: 'in' }, { doc: netDoc() }))
      .flatMap((g) => g.items)
    expect(self.some((i) => i.id === 'core.pin.connectToNet.t5')).toBe(false)
  })

  it('net-derived noodles offer a display submenu/rename/delete; the current mode is checked', () => {
    const reg = coreRegistry()
    const target = { kind: 'link', linkId: 'net:t5:0', netId: 't5', to: { node: 'n2', port: 'ctx' } } as const
    const items = reg.resolve(ctx(target, { doc: netDoc() })).flatMap((g) => g.items)
    const display = items.find((i) => i.id === 'core.net.display')!
    expect(display.label).toBe("Display for 'ctx'")
    expect(display.children!.map((c) => c.id)).toEqual([
      'core.net.display.noodle',
      'core.net.display.tags',
    ])
    expect(display.children!.map((c) => c.label)).toEqual(['Show wires', 'Hide wires'])
    expect(display.children!.map((c) => c.checked)).toEqual([true, false])
    expect(display.children![1]!.action).toEqual({
      kind: 'command',
      invocation: { command: 'view.setNetDisplay', params: { graphId: 'g0', netId: 't5', mode: 'tags' } },
    })
    expect(items.find((i) => i.id === 'core.net.rename')).toMatchObject({
      action: { kind: 'host', action: 'renameNet', params: { netId: 't5' } },
    })
    expect(items.find((i) => i.id === 'core.net.delete')).toMatchObject({
      action: { kind: 'command', invocation: { command: 'net.remove', params: { graphId: 'g0', netId: 't5' } } },
    })

    const collapsedItems = reg
      .resolve(ctx({ kind: 'net', netId: 't5', role: 'source', nodeId: 'n1', portId: 'out0' }, { doc: netDoc(true) }))
      .flatMap((g) => g.items)
    const collapsedDisplay = collapsedItems.find((i) => i.id === 'core.net.display')!
    expect(collapsedDisplay.children!.map((c) => c.checked)).toEqual([false, true])
  })

  it('collapsed sink tags disconnect just their own sink; source tags cannot', () => {
    const reg = coreRegistry()
    const sink = reg
      .resolve(ctx({ kind: 'net', netId: 't5', role: 'sink', nodeId: 'n2', portId: 'ctx' }, { doc: netDoc(true) }))
      .flatMap((g) => g.items)
    expect(sink.find((i) => i.id === 'core.net.stubDisconnect')).toMatchObject({
      action: {
        kind: 'command',
        invocation: compacting('n2', { command: 'net.disconnectInput', params: { graphId: 'g0', to: { node: 'n2', port: 'ctx' } } }),
      },
    })
    const source = reg
      .resolve(ctx({ kind: 'net', netId: 't5', role: 'source', nodeId: 'n1', portId: 'out0' }, { doc: netDoc(true) }))
      .flatMap((g) => g.items)
    expect(source.some((i) => i.id === 'core.net.stubDisconnect')).toBe(false)
  })

  it('endpoint tags offer Reset Tag Position only while their placement is authored', () => {
    const reg = coreRegistry()
    const source = { kind: 'net', netId: 't5', role: 'source', nodeId: 'n1', portId: 'out0' } as const
    const sink = { kind: 'net', netId: 't5', role: 'sink', nodeId: 'n2', portId: 'ctx' } as const
    const items = (doc: WorkflowDocument, target: typeof source | typeof sink) =>
      reg.resolve(ctx(target, { doc })).flatMap((g) => g.items)

    // Default placement (no authored entries): nothing to reset.
    expect(items(netDoc(true), source).some((i) => i.id === 'core.net.stubResetPosition')).toBe(false)
    expect(items(netDoc(true), sink).some((i) => i.id === 'core.net.stubResetPosition')).toBe(false)

    // An authored sink entry offers the reset on that sink tag only.
    const authored: WorkflowDocument = {
      ...netDoc(true),
      ext: { 'dinkster.netViews': [
        { graphId: 'g0', netId: 't5', role: 'sink', to: { node: 'n2', port: 'ctx' }, offset: { x: 12, y: 34 } },
      ] },
    }
    expect(items(authored, source).some((i) => i.id === 'core.net.stubResetPosition')).toBe(false)
    expect(items(authored, sink).find((i) => i.id === 'core.net.stubResetPosition')).toMatchObject({
      label: 'Reset tag position',
      action: {
        kind: 'command',
        invocation: {
          command: 'net.resetView',
          params: { graphId: 'g0', netId: 't5', role: 'sink', to: { node: 'n2', port: 'ctx' } },
        },
      },
    })

    // An authored source entry addresses the source role without a PortRef.
    const authoredSource: WorkflowDocument = {
      ...netDoc(true),
      ext: { 'dinkster.netViews': [{ graphId: 'g0', netId: 't5', role: 'source', offset: { x: 5, y: 6 } }] },
    }
    expect(items(authoredSource, source).find((i) => i.id === 'core.net.stubResetPosition')).toMatchObject({
      action: {
        kind: 'command',
        invocation: { command: 'net.resetView', params: { graphId: 'g0', netId: 't5', role: 'source' } },
      },
    })

    // The capability gate hides the item even when authored.
    const gated = reg
      .resolve(ctx(sink, { doc: authored, features: { namedNets: false } }))
      .flatMap((g) => g.items)
    expect(gated.some((i) => i.id === 'core.net.stubResetPosition')).toBe(false)
  })
})
