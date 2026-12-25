import { describe, expect, it, vi } from 'vitest'
import { boundaryItems, coreCommandRegistry, documentResolver, DocumentStore, loadDocument, parseDinksterSchema, solveGraphTypes, type Json, type MenuItem, type NodeSchema } from '@dinkster/core'
import { buildScene, defaultTokens, linkDropDestination, type Scene } from '@dinkster/canvas'

vi.mock('lucide-solid', () => ({
  ArrowDown: {}, ArrowLeftRight: {}, ArrowUp: {}, Ban: {}, Camera: {}, Check: {}, Circle: {}, CirclePlay: {}, CircleSlash2: {}, Frame: {}, MessageCircleWarning: {}, Route: {}, Copy: {}, CopyPlus: {}, Dice5: {}, DraftingCompass: {}, Eye: {},
  FolderOpen: {}, Group: {}, Lock: {}, Maximize2: {}, Minimize2: {}, Palette: {}, Pencil: {}, Play: {}, Repeat: {}, RotateCcw: {}, SlidersHorizontal: {}, Square: {}, SquareDashed: {}, Trash2: {}, Ungroup: {}, VolumeX: {}, X: {},
}))

import { menuStep, rootPanelPosition, submenuPanelPosition } from '@dinkster/ui'
import { buildCategoryTree, paletteEntryMatchesLinkDrop, recentFirst } from '../src/NodePalette.js'
import { linkDropInvocations, linkSpliceInvocations, occurrenceDeleteDecision, recordFieldInsertions, rerouteDropInvocations, selectionDeleteInvocation } from '../src/CanvasHost.js'
import { parseNumericCommit } from '../src/WidgetEditor.js'
import { measureNumbers } from '../../canvas/test/number-row.js'

describe('occurrence delete classification', () => {
  const counts = {
    boundaryCount: 0, nodeCount: 0, rerouteCount: 0, groupCount: 0,
  }
  const identity = { kind: 'parent', from: 'a', to: 'b' }

  it('deletes a lone effective delivery through the planner seam', () => {
    expect(occurrenceDeleteDecision({ effectiveLinks: [[identity]], ...counts, drilled: true }))
      .toEqual({ kind: 'occurrence', identity })
  })

  it('refuses a boundary pseudo-node selected with an effective delivery', () => {
    expect(occurrenceDeleteDecision({
      effectiveLinks: [[identity]], ...counts, boundaryCount: 1, drilled: true,
    })).toEqual({ kind: 'mixed' })
  })

  it('refuses definition items selected with an effective delivery', () => {
    expect(occurrenceDeleteDecision({
      effectiveLinks: [[identity], undefined], ...counts, drilled: true,
    })).toEqual({ kind: 'mixed' })
    expect(occurrenceDeleteDecision({
      effectiveLinks: [[identity]], ...counts, nodeCount: 1, drilled: true,
    })).toEqual({ kind: 'mixed' })
    expect(occurrenceDeleteDecision({
      effectiveLinks: [[identity]], ...counts, netViewCount: 1, drilled: true,
    })).toEqual({ kind: 'mixed' })
  })

  it('refuses effective deliveries outside a drilled scene', () => {
    expect(occurrenceDeleteDecision({ effectiveLinks: [[identity]], ...counts, drilled: false }))
      .toEqual({ kind: 'mixed' })
  })

  it('refuses more than one distinct effective delivery', () => {
    expect(occurrenceDeleteDecision({
      effectiveLinks: [[identity], [{ ...identity, to: 'c' }]], ...counts, drilled: true,
    })).toEqual({ kind: 'multi' })
    expect(occurrenceDeleteDecision({
      effectiveLinks: [[identity], [{ ...identity }]], ...counts, drilled: true,
    })).toEqual({ kind: 'occurrence', identity })
  })
})

describe('reviewed fixes', () => {
  const deletionScene = (links: Scene['links']): Scene => ({
    graphId: 'g0', nodes: [], links, reroutes: [],
    netStubs: [], groups: [], boundaryNodes: [], diagnostics: [],
  })
  const deletionDef = (overrides: Record<string, unknown> = {}) => ({
    id: 'g0', name: 'g0', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
    ...overrides,
  }) as any

  it.each([
    {
      name: 'ordinary link',
      links: [{
        id: 'l1', from: { kind: 'port', node: 'source', port: 'out' },
        to: { kind: 'port', node: 'target', port: 'images.image1' },
        x1: 0, y1: 0, x2: 1, y2: 1,
      }],
      expectedDelete: { linkIds: ['l1'], netSinks: [] },
    },
    {
      name: 'named-net sink',
      links: [{
        id: 'net1:target', netId: 'net1',
        from: { kind: 'port', node: 'source', port: 'out' },
        to: { kind: 'port', node: 'target', port: 'images.image1' },
        x1: 0, y1: 0, x2: 1, y2: 1,
      }],
      expectedDelete: {
        linkIds: [],
        netSinks: [{ node: 'target', port: 'images.image1' }],
      },
    },
  ] as const)('selected $name deletion compacts its destination in the same batch', ({ links, expectedDelete }) => {
    expect(selectionDeleteInvocation({
      graphId: 'g0', def: deletionDef(), scene: deletionScene(links as any),
      nodeIds: [], selectedLinks: [links[0].id],
    })).toEqual({
      command: 'batch',
      params: { invocations: [
        {
          command: 'graph.deleteItems',
          params: {
            graphId: 'g0', nodeIds: [], ...expectedDelete,
            rerouteIds: [],
          },
        },
        { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'target' } },
      ] },
    })
  })

  it('selected boundary deletion unbinds and compacts in the same batch', () => {
    const links = [{
      id: 'boundary:inputs:images', boundary: true,
      from: { kind: 'boundary', side: 'inputs', item: 'images' },
      to: { kind: 'port', node: 'target', port: 'images.image1' },
      x1: 0, y1: 0, x2: 1, y2: 1,
    }]
    expect(selectionDeleteInvocation({
      graphId: 'g0', def: deletionDef(), scene: deletionScene(links as any),
      nodeIds: [], selectedLinks: [links[0]!.id],
    })).toEqual({
      command: 'batch',
      params: { invocations: [
        {
          command: 'boundary.unbind',
          params: {
            graphId: 'g0', side: 'inputs', itemId: 'images',
            node: 'target', port: 'images.image1',
          },
        },
        { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'target' } },
      ] },
    })
  })

  it('selected widget-output boundary deletion unbinds the exact tap', () => {
    const links = [{
      id: 'boundary:outputs:amount', boundary: true,
      from: { kind: 'widgetTap', node: 'source', input: 'amount' },
      to: { kind: 'boundary', side: 'outputs', item: 'amount' },
      x1: 0, y1: 0, x2: 1, y2: 1,
    }]
    expect(selectionDeleteInvocation({
      graphId: 'g0', def: deletionDef(), scene: deletionScene(links as any),
      nodeIds: [], selectedLinks: [links[0]!.id],
    })).toEqual({
      command: 'boundary.unbind',
      params: {
        graphId: 'g0', side: 'outputs', itemId: 'amount', node: 'source', tap: 'amount',
      },
    })
  })

  it('executes selected-link deletion and compaction as one undoable store transaction', () => {
    const graph = deletionDef({
      nodes: {
        source: { id: 'source', type: 'Source', values: {} },
        target: {
          id: 'target', type: 'Target', values: {},
          dynamic: { images: { members: ['image1'], seq: 1 } },
        },
      },
      links: {
        l1: {
          id: 'l1', from: { node: 'source', port: 'out' },
          to: { node: 'target', port: 'images.image1' },
        },
      },
    })
    const store = new DocumentStore({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'delete-compaction', root: 'g0',
      graphs: { g0: graph }, view: { graphs: {} },
    } as any, coreCommandRegistry())
    const invocation = selectionDeleteInvocation({
      graphId: 'g0', def: graph,
      scene: deletionScene([{
        id: 'l1', from: { kind: 'port', node: 'source', port: 'out' },
        to: { kind: 'port', node: 'target', port: 'images.image1' },
        x1: 0, y1: 0, x2: 1, y2: 1,
      }] as any),
      nodeIds: [], selectedLinks: ['l1'],
    })!
    expect(store.dispatch(invocation).ok).toBe(true)
    expect(store.doc.graphs.g0!.links).toEqual({})
    expect(store.doc.graphs.g0!.nodes.target!.dynamic).toEqual({ images: { seq: 1 } })
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.g0!.links.l1!.to).toEqual({
      node: 'target', port: 'images.image1',
    })
    expect(store.doc.graphs.g0!.nodes.target!.dynamic).toEqual({
      images: { members: ['image1'], seq: 1 },
    })
  })

  it.each(['source-node', 'sink-node', 'sink-noodle'] as const)(
    'normalizes overlapping %s and net-view deletion into one successful undo step',
    (kind) => {
      const graph = deletionDef({
        nextOrdinal: 2,
        nodes: {
          source: { id: 'source', type: 'Source', values: {} },
          target: { id: 'target', type: 'Target', values: {} },
        },
        nets: {
          net1: {
            id: 'net1', name: 'shared', source: { node: 'source', port: 'out' },
            sinks: [{ node: 'target', port: 'in' }],
          },
        },
      })
      const netLink = {
        id: 'net1:0', netId: 'net1',
        from: { kind: 'port', node: 'source', port: 'out' },
        to: { kind: 'port', node: 'target', port: 'in' },
        x1: 0, y1: 0, x2: 1, y2: 1,
      } as const
      const view = kind === 'source-node'
        ? {
            id: 'source-view', netId: 'net1', name: 'shared', role: 'source' as const,
            nodeId: 'source', portId: 'out', pinX: 0, pinY: 0, x: 1, y: 1, width: 50, height: 18,
          }
        : {
            id: 'sink-view', netId: 'net1', name: 'shared', role: 'sink' as const,
            nodeId: 'target', portId: 'in', pinX: 0, pinY: 0, x: 1, y: 1, width: 50, height: 18,
          }
      const store = new DocumentStore({
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'delete-net-view', root: 'g0',
        graphs: { g0: graph }, view: { graphs: {} },
      } as any, coreCommandRegistry())
      const invocation = selectionDeleteInvocation({
        graphId: 'g0', def: graph, scene: deletionScene([netLink] as any),
        nodeIds: kind === 'source-node' ? ['source'] : kind === 'sink-node' ? ['target'] : [],
        selectedLinks: kind === 'sink-noodle' ? ['net1:0'] : [],
        selectedNetViews: [view],
      })!
      const outcome = store.dispatch(invocation)
      expect(outcome.diagnostics).toEqual([])
      expect(outcome.ok).toBe(true)
      if (kind === 'source-node') expect(store.doc.graphs.g0!.nets).toEqual({})
      else expect(store.doc.graphs.g0!.nets.net1!.sinks).toEqual([])
      expect(store.undo()).toBe(true)
      expect(store.doc.graphs.g0!.nets.net1!.sinks).toEqual([{ node: 'target', port: 'in' }])
    },
  )

  it('source deletion uses authoritative widget-tap links and collapsed nets', () => {
    const invocation = selectionDeleteInvocation({
      graphId: 'g0',
      def: deletionDef({
        links: {
          tap: {
            id: 'tap', from: { node: 'source', tap: 'value' },
            to: { node: 'tap-target', port: 'images.image1' },
          },
        },
        nets: {
          net1: {
            id: 'net1', name: 'net', source: { node: 'source', port: 'out' },
            sinks: [{ node: 'net-target', port: 'images.image1' }],
          },
        },
      }),
      scene: deletionScene([]), nodeIds: ['source'], selectedLinks: [],
    }) as any
    expect(invocation.params.invocations.slice(1)).toEqual([
      { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'tap-target' } },
      { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'net-target' } },
    ])
  })

  it('mixed source and boundary selection suppresses stale unbind and compacts surviving fan-out', () => {
    const boundaryLink = {
      id: 'boundary:inputs:value', boundary: true,
      from: { kind: 'boundary', side: 'inputs', item: 'value' },
      to: { kind: 'port', node: 'source', port: 'in' },
      x1: 0, y1: 0, x2: 1, y2: 1,
    }
    const invocation = selectionDeleteInvocation({
      graphId: 'g0',
      def: deletionDef({
        boundary: {
          body: [
            {
              kind: 'input',
              id: 'value', binds: { kind: 'port', node: 'source', port: 'in' },
              alsoBinds: [{ kind: 'port', node: 'target', port: 'images.image1' }],
            },
          ],
        },
      }),
      scene: deletionScene([boundaryLink] as any),
      nodeIds: ['source'], selectedLinks: [boundaryLink.id],
    }) as any
    expect(invocation.params.invocations).toEqual([
      {
        command: 'graph.deleteItems',
        params: {
          graphId: 'g0', nodeIds: ['source'], linkIds: [], netSinks: [],
          rerouteIds: [],
        },
      },
      { command: 'dynamic.compact', params: { graphId: 'g0', nodeId: 'target' } },
    ])
  })

  it('FR14 keyboard navigation skips disabled menu items', () => {
    const item = (id: string, disabled = false): MenuItem => ({
      id,
      label: id,
      action: { kind: 'host', action: 'noop' },
      ...(disabled ? { disabled: true } : {}),
    })
    const flat = [item('a'), item('b', true), item('c')].map((entry) => ({ item: entry, sep: false }))
    expect(menuStep(flat, 0, 1)).toBe(2)
    expect(menuStep(flat, 2, -1)).toBe(0)
    expect(menuStep(flat, 2, 1)).toBe(2)
  })

  it('cascading menus flip left near the viewport edge and remain contained', () => {
    expect(submenuPanelPosition(
      { width: 180, height: 240 },
      { left: 780, top: 550, right: 800 },
      { width: 820, height: 600 },
    )).toEqual({ x: 596, y: 352 })
    expect(submenuPanelPosition(
      { width: 180, height: 240 },
      { left: 20, top: 10, right: 40 },
      { width: 820, height: 600 },
    )).toEqual({ x: 44, y: 10 })
  })

  it('positions oversized root and submenu content by its viewport-capped height', () => {
    expect(rootPanelPosition(
      { width: 180, height: 900 },
      { x: 450, y: 110 },
      { width: 500, height: 120 },
    )).toEqual({ x: 312, y: 8 })
    expect(submenuPanelPosition(
      { width: 180, height: 900 },
      { left: 450, top: 95, right: 470 },
      { width: 500, height: 120 },
    )).toEqual({ x: 266, y: 8 })
  })

  it('FR15 numeric commits reject empty, whitespace, invalid, and non-finite values', () => {
    for (const raw of ['', '   ', 'abc', '1e999', 'Infinity']) {
      expect(parseNumericCommit(raw, 'decimal')).toEqual({ ok: false, error: 'Enter a number.' })
    }
  })

  it('FR15 numeric commits require exact integers and preserve valid floats', () => {
    expect(parseNumericCommit('2.5', 'integer')).toEqual({
      ok: false,
      error: 'Enter a whole number.',
    })
    expect(parseNumericCommit(' 2.5 ', 'decimal')).toEqual({ ok: true, value: 2.5 })
  })

  it('FR16 empty-query recency ordering includes entries beyond the search limit', () => {
    const entries = Array.from({ length: 250 }, (_, index) => ({ type: `type-${index}` }))
    const result = recentFirst(entries, (entry) => entry.type, ['type-225'], 200)
    expect(result[0]?.type).toBe('type-225')
    expect(result).toHaveLength(200)
  })

  it('builds slash categories as a counted, sorted folder tree with an uncategorized fallback', () => {
    expect(buildCategoryTree(['image/load', 'image/save', 'audio/load', ''])).toEqual({
      folders: [
        { name: 'audio', path: 'audio', count: 1, children: [{ name: 'load', path: 'audio/load', count: 1, children: [] }] },
        { name: 'image', path: 'image', count: 2, children: [
          { name: 'load', path: 'image/load', count: 1, children: [] },
          { name: 'save', path: 'image/save', count: 1, children: [] },
        ] },
      ],
      uncategorized: 1,
    })
  })

  it('composes a node splice as disconnect plus both compatible connections', () => {
    const schema: NodeSchema = {
      type: 'test.convert', displayName: 'Convert', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'in', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
        { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'IMAGE' } },
      ],
    }
    expect(linkSpliceInvocations('g0', 'n9', schema, {
      linkId: 'l2', position: { x: 10, y: 20 },
      fromType: { kind: 'concrete', name: 'IMAGE' }, toType: { kind: 'concrete', name: 'IMAGE' },
      fixedFrom: { node: 'n1', port: 'out' }, fixedInto: { node: 'n2', port: 'in' },
    })).toEqual([
      { command: 'link.disconnect', params: { graphId: 'g0', linkId: 'l2' } },
      { command: 'link.connect', params: { graphId: 'g0', from: { node: 'n1', port: 'out' }, to: { node: 'n9', port: 'in' } } },
      { command: 'link.connect', params: { graphId: 'g0', from: { node: 'n9', port: 'out' }, to: { node: 'n2', port: 'in' } } },
    ])
  })

  it('inserts a reader configured to a fitting nested field and restores the old driver in one undo', () => {
    const atom = (name: string) => ({ kind: 'concrete', types: [name] })
    const field = (id: string, name: string, type: unknown) => ({ id, name, type, optional: false })
    const record = (name: string, fields: unknown[]) => ({ kind: 'record', types: [name], fields })
    const inner = record('pack.settings', [field('seed-id', 'seed', atom('INT')), field('steps-id', 'steps', atom('INT'))])
    const bundle = record('pack.bundle', [field('label-id', 'label', atom('STRING')), field('settings-id', 'settings', inner)])
    const choice = (path: string[], name: string, type: unknown) => JSON.stringify({ path, name, type })
    const label = choice(['label-id'], 'label', atom('STRING'))
    const seed = choice(['settings-id', 'seed-id'], 'settings / seed', atom('INT'))
    const steps = choice(['settings-id', 'steps-id'], 'settings / steps', atom('INT'))
    const decode = (type: string, body: unknown[], role?: string) => {
      const result = parseDinksterSchema(type, { body, ...(role ? { editorRole: role } : {}) } as never)
      expect(result.diagnostics).toEqual([])
      return result.schema!
    }
    const source = decode('Source', [{ kind: 'output', id: 'out', type: bundle }])
    // The type and port names deliberately do not use the generated reader's usual spelling.
    const reader = decode('catalog.reader', [
      { kind: 'input', id: 'bundle', type: bundle, required: true },
      { kind: 'input', id: 'pick', type: atom('COMBO'), required: true, pin: false, default: label,
        widget: { type: 'COMBO', options: [
          { value: label, label: 'label' },
          { value: choice(['settings-id'], 'settings', inner), label: 'settings' },
          { value: seed, label: 'settings / seed' }, { value: steps, label: 'settings / steps' },
        ] } },
      { kind: 'output', id: 'selected', type: { kind: 'record_field', input: 'bundle', index: 'pick' }, optional: true },
    ], 'record-read')
    const sink = decode('Sink', [{ kind: 'input', id: 'number', type: atom('INT'), required: true }])
    const catalog = [source, reader, sink]
    const graph = deletionDef({ nodes: {
      source: { id: 'source', type: source.type, values: {} },
      old: { id: 'old', type: 'Int', values: { value: 47 } },
      sink: { id: 'sink', type: sink.type, values: { untouched: 83 } },
    }, links: { prior: { id: 'prior', from: { node: 'old', port: 'out' }, to: { node: 'sink', port: 'number' } } } })
    const store = new DocumentStore({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'record-insertion', root: 'g0',
      graphs: { g0: graph }, view: { graphs: {} },
    } as any, coreCommandRegistry())
    const before = store.doc
    const args = {
      schemas: catalog, fromType: source.body[0]!.kind === 'output' ? source.body[0]!.type : { kind: 'wildcard' as const },
      toType: { kind: 'concrete' as const, name: 'INT' }, graphId: 'g0', nodeId: 'n1',
      from: { node: 'source', port: 'out' }, to: { node: 'sink', port: 'number' }, position: { x: 311, y: 173 },
    }
    const choices = recordFieldInsertions(args)
    expect(choices.map((entry) => entry.label)).toEqual(['settings / seed', 'settings / steps'])
    expect(store.doc).toBe(before)
    expect(recordFieldInsertions({ ...args, toType: { kind: 'concrete', name: 'STRING' } }).map((entry) => entry.label)).toEqual(['label'])
    expect(recordFieldInsertions({ ...args, toType: { kind: 'concrete', name: 'IMAGE' } })).toEqual([])
    expect(recordFieldInsertions({ ...args, fromType: { kind: 'concrete', name: 'DICT' } })).toEqual([])
    expect(recordFieldInsertions({ ...args, schemas: [source, { ...reader, editorRole: 'record-change' }, sink] })).toEqual([])
    expect(recordFieldInsertions({ ...args, toType: { kind: 'concrete', name: 'FLOAT' },
      acceptance: { atoms: { FLOAT: ['INT'] }, assetDecoders: [], batchMerges: [] },
    }).map((entry) => entry.label)).toEqual(['settings / seed', 'settings / steps'])
    expect(store.dispatch(choices[1]!.invocation).ok).toBe(true)
    const inserted = store.doc.graphs.g0!
    expect(inserted.nodes.n1!.values.pick).toBe(steps)
    expect(inserted.nodes.source).toEqual(before.graphs.g0!.nodes.source)
    expect(inserted.nodes.old).toEqual(before.graphs.g0!.nodes.old)
    expect(inserted.nodes.sink).toEqual(before.graphs.g0!.nodes.sink)
    expect(Object.values(inserted.links).map((link) => [link.from, link.to])).toEqual([
      [{ node: 'source', port: 'out' }, { node: 'n1', port: 'bundle' }],
      [{ node: 'n1', port: 'selected' }, { node: 'sink', port: 'number' }],
    ])
    const solved = solveGraphTypes(inserted, (type) => catalog.find((schema) => schema.type === type))
    expect([...solved.linkVerdicts.values()]).toEqual(['ok', 'ok'])
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.g0!.nodes).toEqual(before.graphs.g0!.nodes)
    expect(store.doc.graphs.g0!.links).toEqual(before.graphs.g0!.links)
    expect(store.doc.view).toEqual(before.view)
    expect(store.undo()).toBe(false)
  })

  it('refuses a splice when either dangling side has unresolved type metadata', () => {
    const schema: NodeSchema = {
      type: 'test.convert', displayName: 'Convert', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'in', type: { kind: 'concrete', name: 'comfy.IMAGE' }, optional: false },
        { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'comfy.IMAGE' } },
      ],
    }
    expect(linkSpliceInvocations('g0', 'n9', schema, {
      linkId: 'l2', position: { x: 10, y: 20 },
      fromType: { kind: 'wildcard' }, toType: { kind: 'concrete', name: 'comfy.IMAGE' },
      fixedFrom: { node: 'n1', port: 'out' }, fixedInto: { node: 'n2', port: 'in' },
    })).toEqual([])
    expect(linkSpliceInvocations('g0', 'n9', schema, {
      linkId: 'l2', position: { x: 10, y: 20 },
      fromType: { kind: 'concrete', name: 'comfy.IMAGE' }, toType: { kind: 'variable', templateId: 'unknown' },
      fixedFrom: { node: 'n1', port: 'out' }, fixedInto: { node: 'n2', port: 'in' },
    })).toEqual([])
  })

  it('composes dropped-link reroute insertion and connection in one batch payload', () => {
    expect(rerouteDropInvocations('g0', 'r4', { x: 3, y: 4 }, {
      seeking: 'in', anchorType: { kind: 'concrete', name: 'IMAGE' }, anchorX: 0, anchorY: 0,
      fixedFrom: { node: 'n1', port: 'out' },
    })).toEqual([
      { command: 'reroute.add', params: { graphId: 'g0', position: { x: 3, y: 4 } } },
      { command: 'link.connect', params: { graphId: 'g0', from: { node: 'n1', port: 'out' }, to: { reroute: 'r4' } } },
    ])
  })

  it('targets a constrained group member and output in both noodle directions', () => {
    const matchType = {
      kind: 'variable' as const,
      templateId: 'MatchType',
      allowedTypes: ['comfy.IMAGE', 'comfy.MASK', 'comfy.LATENT'].map((name) => ({ kind: 'concrete' as const, name })),
    }
    const batch: NodeSchema = {
      type: 'test.batch', displayName: 'Batch', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        {
          kind: 'group', id: 'values', value: { kind: 'input', id: 'value', type: matchType, optional: false },
          keys: { kind: 'numbered', prefix: 'value', start: 1, pad: 0 }, grows: 'link', minMembers: 0, maxMembers: 50,
        },
        { kind: 'output', id: 'value', type: matchType },
      ],
    }
    expect(linkDropInvocations({
      seeking: 'in', anchorType: { kind: 'concrete', name: 'comfy.MASK' }, anchorX: 0, anchorY: 0,
      fixedFrom: { node: 'source', port: 'mask' },
    }, 'g0', 'batch', batch)).toEqual([
      { command: 'dynamic.materialize', params: { graphId: 'g0', nodeId: 'batch', frames: [{ construct: 'values', members: ['value1'], seq: 1 }] } },
      { command: 'link.connect', params: { graphId: 'g0', from: { node: 'source', port: 'mask' }, to: { node: 'batch', port: 'values.value1' } } },
    ])
    expect(linkDropInvocations({
      seeking: 'out', anchorType: { kind: 'concrete', name: 'comfy.LATENT' }, anchorX: 0, anchorY: 0,
      fixedInto: { node: 'sink', port: 'latent' },
    }, 'g0', 'batch', batch)).toEqual([
      { command: 'link.connect', params: { graphId: 'g0', from: { node: 'batch', port: 'value' }, to: { node: 'sink', port: 'latent' } } },
    ])
    expect(linkDropInvocations({
      seeking: 'in', anchorType: { kind: 'concrete', name: 'AUDIO' }, anchorX: 0, anchorY: 0,
      fixedFrom: { node: 'source', port: 'audio' },
    }, 'g0', 'batch', batch)).toEqual([])
  })

  it('inserts a wire-drop result across nested frame edges in one undo step', () => {
    const schema: NodeSchema = { type: 'Amount', displayName: 'Amount', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', name: 'INT' }, optional: false },
        { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] }
    const graph = (id: string, nodes: Record<string, unknown>) => ({ id, name: id, nodes, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 })
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'drop-frame', root: 'root', graphs: {
      root: graph('root', { source: { id: 'source', type: 'Amount', values: {} }, frame: { id: 'frame', type: '#body', values: {} } }),
      body: graph('body', { nested: { id: 'nested', type: '#leaf', values: {} } }),
      leaf: graph('leaf', { inner: { id: 'inner', type: 'Amount', values: {} } }),
    }, view: { graphs: {
      root: { nodes: { frame: { frame: { open: true } } } }, body: { nodes: { nested: { frame: { open: true } } } },
    } } }).document!
    for (const outward of [false, true]) {
      const store = new DocumentStore(document, coreCommandRegistry())
      const scene = buildScene({ document, graphId: 'root', resolve: documentResolver(document, () => schema),
        tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: measureNumbers() })
      const frame = scene.nodes.find((node) => node.frame?.graphId === 'leaf')!
      const inner = scene.nodes.find((node) => node.source?.nodeId === 'inner')!
      const graphId = outward ? 'root' : 'leaf'
      const nodeId = 'n1'
      const fixedFrom = { node: outward ? inner.id : 'source', port: 'out' }
      const click = outward ? { x: frame.x + frame.layout.width + 300, y: frame.y + 75 }
        : { x: frame.x + 40, y: frame.y + frame.layout.height - 15 }
      const drop = { seeking: 'in' as const, anchorType: { kind: 'concrete' as const, name: 'INT' }, anchorX: 0, anchorY: 0,
        fixedFrom, destination: linkDropDestination(scene, click, fixedFrom) }
      expect(drop.destination.graphId).toBe(graphId)
      expect(linkDropDestination(scene, { x: frame.x, y: click.y }, fixedFrom).graphId).toBe(outward ? 'body' : 'leaf')
      expect(linkDropDestination(scene, { x: frame.x + 40, y: frame.y + frame.layout.height - 15 },
        { node: inner.id, port: 'out' }).graphId).toBe('leaf')
      const invocations = [{ command: 'node.add', params: { graphId, type: schema.type, values: {}, position: { x: 57, y: 93 } } },
        ...linkDropInvocations(drop, graphId, nodeId, schema, scene, document)]
      expect(store.dispatch({ command: 'batch', params: { invocations } as unknown as Json }).ok).toBe(true)
      expect(store.doc.graphs[graphId]!.nodes[nodeId]?.type).toBe(schema.type)
      expect(store.doc.view.graphs[graphId]?.nodes[nodeId]?.position).toEqual({ x: 57, y: 93 })
      const side = outward ? 'outputs' : 'inputs'
      expect(boundaryItems(store.doc.graphs.leaf!.boundary, side)[0]?.binds).toEqual({ kind: 'port', node: outward ? 'inner' : nodeId, port: outward ? 'out' : 'amount' })
      expect(boundaryItems(store.doc.graphs.body!.boundary, side)[0]?.binds).toMatchObject({ kind: 'port', node: 'nested' })
      expect(Object.values(store.doc.graphs.root!.links).map((link) => ({ from: link.from, to: link.to }))).toEqual([
        outward ? { from: { node: 'frame', port: 'out' }, to: { node: nodeId, port: 'amount' } }
          : { from: { node: 'source', port: 'out' }, to: { node: 'frame', port: 'amount' } },
      ])
      expect(store.undo()).toBe(true)
      expect(store.doc.graphs[graphId]!.nodes[nodeId]).toBeUndefined()
      expect(store.doc.graphs.leaf!.boundary).toBeUndefined()
      expect(store.doc.graphs.body!.boundary).toBeUndefined()
      expect(store.doc.graphs.root!.links).toEqual({})
      expect(store.doc.view).toEqual(document.view)
      const rejected = new DocumentStore(document, coreCommandRegistry())
      expect(rejected.dispatch({ command: 'batch', params: { invocations: [...invocations,
        { command: 'link.connect', params: { graphId: 'root', from: { node: 'missing', port: 'out' }, to: { node: 'source', port: 'amount' } } },
      ] } as unknown as Json }).ok).toBe(false)
      expect(rejected.doc).toEqual(document)
    }
  })

  it('excludes a schema whose only compatible port is outside the fresh choice option', () => {
    const schema: NodeSchema = {
      type: 'test.branches', displayName: 'Branches', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'choice', id: 'mode', shared: [], required: true,
        options: [
          { key: 'mask', rows: [{ kind: 'input', id: 'value', type: { kind: 'concrete', name: 'comfy.MASK' }, optional: false }] },
          { key: 'image', rows: [{ kind: 'input', id: 'value', type: { kind: 'concrete', name: 'comfy.IMAGE' }, optional: false }] },
        ],
      }],
    }
    const entry = {
      type: schema.type, name: schema.displayName, category: schema.category,
      kind: 'node' as const, schema, fields: [],
    }
    expect(paletteEntryMatchesLinkDrop(entry, {
      seeking: 'in', anchorType: { kind: 'concrete', name: 'comfy.IMAGE' }, anchorX: 0, anchorY: 0,
      fixedFrom: { node: 'source', port: 'image' },
    })).toBe(false)
    expect(paletteEntryMatchesLinkDrop(entry, {
      seeking: 'in', anchorType: { kind: 'concrete', name: 'comfy.MASK' }, anchorX: 0, anchorY: 0,
      fixedFrom: { node: 'source', port: 'mask' },
    })).toBe(true)
  })
})
