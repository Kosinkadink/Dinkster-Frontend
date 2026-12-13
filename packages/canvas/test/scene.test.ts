/**
 * Scene building tests against recorded schemas and golden workflows,
 * including subgraph instances rendered
 * through their boundary-derived schema, exactly like backend nodes.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  asConnectionId,
  asGraphDefId,
  asLineageId,
  asLinkId,
  asNetId,
  asNodeId,
  asPortId,
  asRerouteId,
  canonicalTypeIdOf,
  documentResolver,
  elabInputsOf,
  createLocalSession,
  connectSharedSession,
  coreCommandRegistry,
  compile,
  importLitegraph,
  DocumentStore,
  effectiveOccurrenceTopology,
  occurrenceDynamicView,
  planOccurrenceLinkMutation,
  parseDinksterSchema,
  loadDocument,
  lookupSitesOf,
  type Json,
  type NodeProgress,
  type NodeSchema,
  type OccurrenceLinkEndpoint,
  effectiveWidgetDefault,
  formatWidgetValue,
  normalizedComboOptions,
  registerCatalog,
  stampEnvironment,
  type TypeExpr,
  type WorkflowDocument,
  boundaryOf,
  boundaryItems,
} from '@dinkster/core'
import { historicalSchemas as schemas } from './historical-schemas.js'
import { buildScene, boundaryFieldNode, boundaryPositions, boundaryNodesInGroup, nodesInGroup, nodeStatesForGraph, scenesEqual, updateSceneNodePositions, updateSceneNodeValues, replacementInputType, NET_STUB_GAP, NET_STUB_HEIGHT, NET_STUB_PAD_X, type Scene } from '../src/scene.js'
import { canvasPaintTokens, defaultTokens, presentedType } from '../src/tokens.js'
import { TITLE_START, type TextMeasurer, type WidgetMeasure } from '../src/layout.js'
import { CanvasRenderer } from '../src/renderer.js'
import { layoutNodeBadges, subgraphBadge } from '../src/badges.js'
import { hitTestPin } from '../src/hit.js'
import { commandForScene } from '../src/interaction.js'
import english from '../../app/src/locales/en.json'
import { boundarySample, resolveBoundarySample } from '../../core/test/fixtures/boundary-sample.js'

registerCatalog('en', english)

const coreRoot = join(dirname(fileURLToPath(import.meta.url)), '../../core')
const readJson = (rel: string): unknown => JSON.parse(readFileSync(join(coreRoot, rel), 'utf8'))

const measure: TextMeasurer = (text) => text.length * 6
const widgetMeasure: WidgetMeasure = (spec) =>
  spec.options['multiline'] === true ? { viewId: 'core.text', rows: 2 } : { viewId: 'core.line', rows: 1 }

it('starts picture-editor previews folded and preserves an explicitly opened preview after reload', () => {
  const kinds = ['trim', 'crop', 'webcam', 'audioRecord']
  const document = loadDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'picture-editor-fold', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Root', nextOrdinal: 4, links: {}, nets: {}, reroutes: {},
      nodes: Object.fromEntries(kinds.map((kind) => [kind, { id: kind, type: kind, values: {} }])) } },
    view: { graphs: {} },
  } as never).document as WorkflowDocument
  const resolve = (type: string): NodeSchema | undefined => kinds.includes(type) ? {
    type, displayName: type, category: 'test', outputNode: false,
    body: [{ kind: 'editor', id: 'edit', widget: { widgetType: type, options: { unfolded: true } } }],
  } as unknown as NodeSchema : undefined
  const scene = (document: WorkflowDocument) => buildScene({ document, graphId: 'g0', resolve,
    tokens: defaultTokens, measure, widgetMeasure: (spec) => ({ viewId: `core.${spec.widgetType}`, rows: 1 }) })
  expect(scene(document).nodes.map((node) => [node.id, node.previewFolded])).toEqual([
    ['trim', true], ['crop', true], ['webcam', true], ['audioRecord', undefined],
  ])
  const store = new DocumentStore(document, coreCommandRegistry())
  expect(store.dispatch({ command: 'view.setPreviewFolded', params: { graphId: 'g0', nodeId: 'trim', folded: false } }).ok).toBe(true)
  const loaded = loadDocument(JSON.parse(JSON.stringify(store.doc))).document as WorkflowDocument
  expect(scene(loaded).nodes.find((node) => node.id === 'trim')!.previewFolded).toBeUndefined()
  expect(scene(loaded).nodes.find((node) => node.id === 'crop')!.previewFolded).toBe(true)
})

it('draws open-frame bindings only between visible sockets while retaining construct ownership', () => {
  const sample = boundarySample(1)
  const document: WorkflowDocument = { ...sample, view: { graphs: {
    root: { nodes: { first: { position: { x: 460, y: 170 }, frame: { open: true } } } },
    detail: { nodes: { sample: { position: { x: 200, y: 160 } } } },
  } } }
  const scene = buildScene({ document, graphId: 'root', resolve: documentResolver(document, resolveBoundarySample),
    tokens: defaultTokens, measure, widgetMeasure })
  const frame = scene.nodes.find((node) => node.id === 'first')!
  const visible = scene.links.filter((link) => link.source?.frameId === frame.id && !link.hidden)
  expect(visible).toHaveLength(15)
  for (const [port, item, side] of [
    ['mode.picture', 'mode', 'inputs'], ['mode.mix', 'mode', 'inputs'], ['source.gain', 'source', 'inputs'],
    ['outputs.o0', 'outputs', 'outputs'], ['outputs.o1', 'outputs', 'outputs'], ['outputs.o2', 'outputs', 'outputs'],
  ] as const) {
    const link = visible.find((link) => side === 'inputs'
      ? link.from.kind === 'port' && link.from.node === frame.id && link.from.port === port
      : link.to.kind === 'port' && link.to.node === frame.id && link.to.port === port)!
    expect(link).toBeDefined()
    const inner = side === 'inputs' ? link.to : link.from
    expect(inner).toMatchObject({ kind: 'port', port })
    const invocation = commandForScene(scene, { command: 'link.disconnect', params: { graphId: 'root', linkId: link.id } }, document)
    expect(invocation).toMatchObject({ command: 'boundary.unbind', params: {
      graphId: 'detail', side, itemId: item, kind: 'construct', node: 'sample', port: item,
    } })
    const store = new DocumentStore(document, coreCommandRegistry())
    expect(store.dispatch(invocation).ok).toBe(true)
    expect(boundaryItems(store.doc.graphs.detail!.boundary, side).some((entry) => entry.id === item)).toBe(false)
  }
  for (const link of visible) {
    for (const [end, direction, x, y] of [
      [link.from, 'out', link.x1, link.y1], [link.to, 'in', link.x2, link.y2],
    ] as const) {
      expect(end.kind).toBe('port')
      if (end.kind !== 'port') continue
      const node = scene.nodes.find((node) => node.id === end.node)!
      const side = node.id === frame.id ? direction === 'in' ? 'out' : 'in' : direction
      const pin = node.layout.pins.find((pin) => pin.direction === side && pin.portId === end.port && !pin.widgetTap)
      expect(pin, `${link.id}: ${end.node}.${end.port}`).toBeDefined()
      expect([x, y]).toEqual([node.x + (pin!.innerX ?? pin!.x ?? (side === 'in' ? 0 : node.layout.width)), node.y + pin!.y])
    }
  }
  for (const port of ['layers', 'nested', 'mode', 'outputs']) {
    expect(scene.links.find((link) => link.source?.frameId === frame.id && link.boundaryBinding?.kind === 'construct' &&
      link.boundaryBinding.port === port)).toMatchObject({ hidden: true, boundaryBinding: { node: 'sample', port } })
  }
})

it('sizes a frame opened in place to its body wherever the body sits', () => {
  const sample = boundarySample(1)
  const detail = sample.graphs.detail!
  // A kept unconnected pin keeps its saved height in the body, here well above the node.
  const kept = { kind: 'input', id: 'kept', binds: { kind: 'unbound', type: { kind: 'concrete', name: 'IMAGE' } } }
  const frameAt = (body: { x: number; y: number }) => {
    const document = { ...sample, graphs: { ...sample.graphs, detail: { ...detail,
      boundary: { ...detail.boundary, body: [...detail.boundary!.body, kept] } } },
    view: { graphs: {
      root: { nodes: { first: { position: { x: 460, y: 170 }, frame: { open: true } } } },
      detail: { nodes: { sample: { position: body } }, boundaryPinHeights: { inputs: { kept: body.y - 400 } } },
    } } } as WorkflowDocument
    const scene = buildScene({ document, graphId: 'root', resolve: documentResolver(document, resolveBoundarySample),
      tokens: defaultTokens, measure, widgetMeasure })
    const frame = scene.nodes.find((node) => node.id === 'first')!
    const inner = scene.nodes.find((node) => node.source?.frameId === frame.id)!
    const pin = frame.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === 'kept')!.y
    expect(pin).toBeGreaterThan(frame.layout.headerHeight)
    expect(pin).toBeLessThan(inner.y - frame.y)
    return { width: frame.layout.width, height: frame.layout.height, x: inner.x - frame.x, y: inner.y - frame.y, pin }
  }
  // Imported bodies keep their authored coordinates, often thousands of units from zero.
  expect(frameAt({ x: 4200, y: 4160 })).toEqual(frameAt({ x: 200, y: 160 }))
  expect(frameAt({ x: -3800, y: -3840 })).toEqual(frameAt({ x: 200, y: 160 }))
})

it('draws supplied growing frame bindings without connecting the hollow spare', () => {
  const image: TypeExpr = { kind: 'concrete', name: 'IMAGE' }
  const schema: NodeSchema = { type: 'Growing', displayName: 'Growing', category: 'test', source: 'v3', isOutputNode: true,
    body: [{ kind: 'group', id: 'items', grows: 'link', minMembers: 1,
      keys: { kind: 'numbered', prefix: 'input', start: 0, pad: 0 },
      value: { kind: 'input', id: 'value', type: image, optional: false } }] }
  const source: NodeSchema = { ...schema, type: 'Source', body: [{ kind: 'output', id: 'image', type: image }] }
  const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'growing-frame', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 2, nets: {}, reroutes: {}, nodes: {
      use: { id: 'use', type: '#detail', values: {}, dynamic: { items: { members: ['input0'], seq: 1 } } },
      source: { id: 'source', type: 'Source', values: {} },
    }, links: { image: { id: 'image', from: { node: 'source', port: 'image' }, to: { node: 'use', port: 'items.input0' } } } },
    detail: { id: 'detail', name: 'Detail', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
      inner: { id: 'inner', type: 'Growing', values: {} },
    }, boundary: { body: [{ kind: 'input', id: 'items', binds: { kind: 'construct', node: 'inner', port: 'items' } }] } },
  }, view: { graphs: { root: { nodes: { use: { position: { x: 400, y: 100 }, frame: { open: true } } } } } } })
  if (!loaded.document) throw new Error(JSON.stringify(loaded.diagnostics))
  const document = loaded.document
  const scene = buildScene({ document, graphId: 'root', tokens: defaultTokens, measure, widgetMeasure,
    resolve: documentResolver(document, (type) => type === schema.type ? schema : type === source.type ? source : undefined) })
  const frame = scene.nodes.find((node) => node.id === 'use')!
  const spare = frame.layout.pins.find((pin) => pin.ghost)!
  expect(spare.portId).toBe('items.input1')
  const bindings = scene.links.filter((link) => !link.hidden && link.boundary && link.from.kind === 'port' && link.from.node === frame.id)
  expect(bindings.map((link) => link.from.kind === 'port' ? link.from.port : undefined)).toEqual(['items.input0'])
})

it('shows only outside members on an entered growing wall with a definition-owned prefix', () => {
  const image: TypeExpr = { kind: 'concrete', name: 'IMAGE' }
  const growing: NodeSchema = { type: 'Growing', displayName: 'Growing', category: 'test', source: 'v3', isOutputNode: true,
    body: [{ kind: 'group', id: 'items', grows: 'link', minMembers: 1,
      keys: { kind: 'numbered', prefix: 'input', start: 0, pad: 0 },
      value: { kind: 'input', id: 'value', type: image, optional: false } }] }
  const source: NodeSchema = { ...growing, type: 'Source', body: [{ kind: 'output', id: 'image', type: image }] }
  for (const count of [2, 4]) {
    const members = Array.from({ length: count }, (_, i) => `input${i}`)
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'prefix-wall', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 10, nets: {}, reroutes: {}, nodes: {
        use: { id: 'use', type: '#detail', values: {}, dynamic: { items: { members, seq: count } } },
        source: { id: 'source', type: 'Source', values: {} },
      }, links: Object.fromEntries(members.map((member) => [member, {
        id: member, from: { node: 'source', port: 'image' }, to: { node: 'use', port: `items.${member}` },
      }])) },
      detail: { id: 'detail', name: 'Detail', nextOrdinal: 10, nets: {}, reroutes: {}, nodes: {
        inner: { id: 'inner', type: 'Growing', values: {}, dynamic: { items: { members: ['input0'], seq: 1 } } },
        local: { id: 'local', type: 'Source', values: {} },
      }, links: { localWire: { id: 'localWire', from: { node: 'local', port: 'image' }, to: { node: 'inner', port: 'items.input0' } } },
      boundary: { body: [{ kind: 'input', id: 'items', binds: { kind: 'construct', node: 'inner', port: 'items' } }] } },
    }, view: { graphs: {} } })
    if (!loaded.document) throw new Error(JSON.stringify(loaded.diagnostics))
    const document = loaded.document
    const resolve = documentResolver(document, (type) => type === growing.type ? growing : type === source.type ? source : undefined)
    const scene = buildScene({ document, graphId: 'detail', resolve, tokens: defaultTokens, measure, widgetMeasure,
      occurrence: { owner: { instancePath: [], node: asNodeId('use') }, plannerAvailable: true },
      occurrenceView: occurrenceDynamicView(document, resolve, [asNodeId('use')]),
    })
    const wall = scene.boundaryNodes.find((node) => node.side === 'inputs')!
    expect(wall.layout.pins.filter((pin) => pin.familyMember && !pin.ghost).map((pin) => pin.address.port))
      .toEqual(members.map((member) => `items.${member}`))
    expect(wall.layout.pins.filter((pin) => pin.familyMember && pin.ghost).map((pin) => pin.address.port)).toEqual([`items.input${count}`])
    expect(wall.layout.rows.find((row) => row.kind === 'section' && row.sectionId === 'group:items'))
      .toMatchObject({ count })
    expect(wall.layout.pins.filter((pin) => pin.familyMember).map((pin) => pin.label))
      .toEqual(Array.from({ length: count + 1 }, (_, i) => `input ${i + 1}`))
    expect(scene.links.filter((link) => link.boundary).map((link) => link.to))
      .toEqual(members.map((_, i) => ({ kind: 'port', node: 'inner', port: `items.input${i + 1}` })))
    expect(scene.links.find((link) => link.id === 'localWire')?.to).toMatchObject({ node: 'inner', port: 'items.input0' })
  }
})

it('keeps inactive wall connections dimmed and warns only the wired use until Undo restores them', () => {
  const image: TypeExpr = { kind: 'concrete', name: 'IMAGE' }
  const schema = (type: string, body: NodeSchema['body']): NodeSchema => ({
    type, displayName: type, category: 'test', source: 'v3', isOutputNode: false, body,
  })
  const schemas = [
    schema('Source', [{ kind: 'output', id: 'image', type: image }]),
    { ...schema('Receiver', [{ kind: 'input', id: 'image', type: image, optional: true }]), isOutputNode: true },
    schema('Choice', [{ kind: 'choice', id: 'mode', default: 'picture', required: true, shared: [], options: [
      { key: 'picture', rows: [{ kind: 'input', id: 'image', type: image, optional: true }] },
      { key: 'empty', rows: [] },
    ] }]),
  ]
  const base = (type: string) => schemas.find((schema) => schema.type === type)
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'retained-wall-wire', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, nodes: {
      source: { id: 'source', type: 'Source', values: {} },
      receiver: { id: 'receiver', type: 'Receiver', values: {} },
      wired: { id: 'wired', type: '#body', values: {} }, peer: { id: 'peer', type: '#body', values: {} },
    }, links: {
      outside: { id: 'outside', from: { node: 'source', port: 'image' }, to: { node: 'wired', port: 'picture' } },
      result: { id: 'result', from: { node: 'wired', port: 'result' }, to: { node: 'receiver', port: 'image' } },
    } },
    body: { id: 'body', name: 'Picture tools', keepUnusedPins: true, nextOrdinal: 1, nets: {}, reroutes: {}, links: {},
      nodes: {
        choice: { id: 'choice', type: 'Choice', values: {}, dynamic: { mode: { selected: 'picture' } } },
        image: { id: 'image', type: 'Source', values: {} },
      },
      boundary: { body: [
        { kind: 'input', id: 'picture', displayName: 'Picture', binds: { kind: 'port', node: 'choice', port: 'mode.image' } },
        { kind: 'output', id: 'result', displayName: 'Result', binds: { kind: 'port', node: 'image', port: 'image' } },
      ] },
    },
  }, view: { graphs: {} } }).document!
  const store = new DocumentStore(document, coreCommandRegistry())
  const build = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, base), tokens: defaultTokens, measure, widgetMeasure })
  const before = build()
  expect(store.dispatch({ command: 'dynamic.selectOption', params: { graphId: 'body', nodeId: 'choice', construct: 'mode', option: 'empty' } }).ok).toBe(true)
  const after = build()
  expect(after.links.find((link) => link.id === 'outside')).toMatchObject({ dimmed: true })
  expect(after.nodes.find((node) => node.id === 'wired')!.layout.pins.find((pin) => pin.portId === 'picture')!.kept).toBeDefined()
  expect(after.nodes.find((node) => node.id === 'peer')!.layout.pins.some((pin) => pin.portId === 'picture')).toBe(false)
  expect(after.diagnostics.filter((diagnostic) => diagnostic.code === 'boundary.branchInactive')).toMatchObject([
    { severity: 'warning', anchor: { port: { node: 'wired', port: 'picture' } } },
  ])
  const entered = buildScene({ document: store.doc, graphId: 'body', resolve: documentResolver(store.doc, base),
    tokens: defaultTokens, measure, widgetMeasure,
    occurrence: { owner: { instancePath: [], node: asNodeId('wired') }, plannerAvailable: true } })
  expect(entered.nodes.find((node) => node.id === 'choice')!.layout.pins.find((pin) => pin.portId === 'mode.image')!.kept).toBeDefined()
  expect(entered.links.some((link) => link.dimmed && link.to.kind === 'port' && link.to.node === 'choice')).toBe(true)
  const result = compile({ document: store.doc, revision: 1, resolve: base, scope: { kind: 'full' },
    connection: asConnectionId('retained-wall-wire'), schemaHash: 'retained-wall-wire' })
  const diagnostics = result.ok ? result.artifact.diagnostics : result.diagnostics
  expect(diagnostics.filter((diagnostic) => diagnostic.code === 'boundary.branchInactive').map((diagnostic) =>
    [diagnostic.severity, diagnostic.refs?.[0]?.nodeId, diagnostic.refs?.[0]?.portId])).toEqual([['warning', 'wired', 'picture']])
  expect(store.undo()).toBe(true)
  expect(build().links).toEqual(before.links)
  expect(store.doc.graphs).toEqual(document.graphs)
  expect(store.dispatch({ command: 'node.remove', params: { graphId: 'body', nodeIds: ['image'] } }).ok).toBe(true)
  const missing = build()
  expect(missing.links.find((link) => link.id === 'result')).toMatchObject({ dimmed: true })
  expect(missing.nodes.find((node) => node.id === 'wired')!.layout.pins.find((pin) => pin.portId === 'result')!.kept).toBeDefined()
  expect(missing.nodes.find((node) => node.id === 'peer')!.layout.pins.some((pin) => pin.portId === 'result')).toBe(true)
  expect(missing.diagnostics.filter((diagnostic) => diagnostic.code === 'boundary.danglingNode')).toMatchObject([
    { severity: 'warning', anchor: { port: { node: 'wired', port: 'result' } } },
  ])
  const absent = compile({ document: store.doc, revision: 2, resolve: base, scope: { kind: 'full' },
    connection: asConnectionId('retained-wall-wire'), schemaHash: 'retained-wall-wire', graphFeatures: ['absentInput'] })
  if (!absent.ok) throw new Error(JSON.stringify(absent.diagnostics))
  expect(absent.artifact.prompt['receiver']!.inputs['image']).toEqual({ $absent: { reason: expect.any(String) } })
  const required = compile({ document: store.doc, revision: 2, scope: { kind: 'full' },
    resolve: (type) => type === 'Receiver' ? { ...base(type)!, body: [{ kind: 'input', id: 'image', type: image, optional: false }] } : base(type),
    connection: asConnectionId('retained-wall-wire'), schemaHash: 'required-wall-wire', graphFeatures: ['absentInput'] })
  if (required.ok) throw new Error('The only requested output requires a missing value')
  expect(required.diagnostics.filter((diagnostic) => diagnostic.severity === 'error').map((diagnostic) => diagnostic.code)).toEqual(['compile.run.allSkipped'])
  expect(required.diagnostics.some((diagnostic) => diagnostic.code === 'compile.input.skipped')).toBe(true)
  expect(store.undo()).toBe(true)
  expect(build().links).toEqual(before.links)
  expect(store.doc.graphs).toEqual(document.graphs)
  expect(store.dispatch({ command: 'node.remove', params: { graphId: 'body', nodeIds: ['choice'] } }).ok).toBe(true)
  expect(build().links.find((link) => link.id === 'outside')).toMatchObject({ dimmed: true })
  const missingInput = compile({ document: store.doc, revision: 3, resolve: base, scope: { kind: 'full' },
    connection: asConnectionId('retained-wall-wire'), schemaHash: 'missing-input' })
  if (!missingInput.ok) throw new Error(JSON.stringify(missingInput.diagnostics))
  expect(missingInput.artifact.prompt['receiver']!.inputs['image']).toEqual(['wired.image', 0])
  expect(store.undo()).toBe(true)
  expect(store.doc.graphs).toEqual(document.graphs)
  expect(store.dispatch({ command: 'boundary.unbind', params: { graphId: 'body', side: 'outputs', itemId: 'result',
    node: 'image', port: 'image', keepItem: true, retainType: image } }).ok).toBe(true)
  const unbound = build()
  expect(unbound.links.find((link) => link.id === 'result')).toMatchObject({ dimmed: true, drivesValue: false })
  expect(unbound.diagnostics.filter((diagnostic) => diagnostic.code === 'boundary.outputUnbound')).toMatchObject([
    { severity: 'warning', anchor: { port: { node: 'wired', port: 'result' } }, message: expect.stringContaining('Result') },
  ])
  expect(unbound.diagnostics.filter((diagnostic) => diagnostic.code === 'boundary.outputUnbound')).toHaveLength(1)
  expect(unbound.nodes.find((node) => node.id === 'peer')!.layout.pins.some((pin) => pin.portId === 'result')).toBe(true)
  expect(store.doc.graphs.root!.links).toEqual(document.graphs.root!.links)
  expect(store.undo()).toBe(true)
  expect(build().links).toEqual(before.links)
  expect(store.redo()).toBe(true)
  expect(build().links).toEqual(unbound.links)
  expect(store.dispatch({ command: 'boundary.setBinding', params: { graphId: 'body', side: 'outputs', itemId: 'result',
    node: 'image', port: 'image' } }).ok).toBe(true)
  expect(build().links).toEqual(before.links)
  expect(build().diagnostics.some((diagnostic) => diagnostic.code === 'boundary.outputUnbound')).toBe(false)
})

it('keeps a shared input live after one nested destination is deleted', () => {
  const image: TypeExpr = { kind: 'concrete', name: 'IMAGE' }
  const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: true,
    body: [{ kind: 'input', id: 'value', type: image, optional: true }, { kind: 'output', id: 'value', type: image }] }
  const match: TypeExpr = { kind: 'variable', templateId: 'T', allowedTypes: [image, { kind: 'concrete', name: 'MASK' }] }
  const constrained: NodeSchema = { ...schema, type: 'Constrained', body: [
    { kind: 'input', id: 'value', type: match, optional: true }, { kind: 'output', id: 'value', type: match },
  ] }
  const resolve = (type: string) => type === schema.type ? schema : type === constrained.type ? constrained : undefined
  for (const removedGraph of ['inner', 'outer']) for (const deadFirst of [true, false]) {
    const targets = ['any', 'plain'].map((node) => ({ kind: 'port' as const, node, port: 'value' }))
    if (!deadFirst) targets.reverse()
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'shared-live-target', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, nodes: {
        source: { id: 'source', type: 'Pass', values: {} }, use: { id: 'use', type: '#outer', values: {} },
        sink: { id: 'sink', type: 'Pass', values: {} },
      }, links: {
        feed: { id: 'feed', from: { node: 'source', port: 'value' }, to: { node: 'use', port: 'image' } },
        result: { id: 'result', from: { node: 'use', port: 'result' }, to: { node: 'sink', port: 'value' } },
      } },
      outer: { id: 'outer', name: 'Outer', keepUnusedPins: true, nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
        any: { id: 'any', type: '#inner', title: 'Any', values: {} }, plain: { id: 'plain', type: 'Constrained', values: {} },
      }, boundary: { body: [
        { kind: 'input', id: 'image', binds: targets[0], alsoBinds: [targets[1]] },
        { kind: 'output', id: 'result', binds: { kind: 'port', node: 'any', port: 'result' } },
      ] } },
      inner: { id: 'inner', name: 'Any', keepUnusedPins: true, nextOrdinal: 1, nets: {}, reroutes: {}, links: {},
        nodes: { leaf: { id: 'leaf', type: 'Pass', values: {} } }, boundary: { body: [
          { kind: 'input', id: 'value', binds: { kind: 'port', node: 'leaf', port: 'value' } },
          { kind: 'output', id: 'result', binds: { kind: 'port', node: 'leaf', port: 'value' } },
        ] } },
    }, view: { graphs: {} } })
    if (!loaded.document) throw new Error(JSON.stringify(loaded.diagnostics))
    const document = loaded.document
    const store = new DocumentStore(document, coreCommandRegistry())
    const build = (entered = false) => buildScene({ document: store.doc, graphId: entered ? 'outer' : 'root',
      resolve: documentResolver(store.doc, resolve),
      tokens: defaultTokens, measure, widgetMeasure,
      ...(entered ? { occurrence: { owner: { instancePath: [], node: asNodeId('use') }, plannerAvailable: true } } : {}),
    })
    const before = build()
    expect(store.dispatch({ command: 'node.remove', params: { graphId: removedGraph, nodeIds: [removedGraph === 'inner' ? 'leaf' : 'any'] } }).ok).toBe(true)
    const after = build()
    const feed = after.links.find((link) => link.id === 'feed')!
    expect(feed).toBeDefined()
    expect(feed.dimmed).not.toBe(true)
    expect(after.nodes.find((node) => node.id === 'use')!.layout.pins.find((pin) => pin.portId === 'image')!.kept).toBeUndefined()
    const entered = build(true)
    const live = entered.links.find((link) => link.to.kind === 'port' && link.to.node === 'plain')!
    expect(live).toBeDefined()
    expect(live.dimmed).not.toBe(true)
    expect(entered.boundaryNodes.find((node) => node.side === 'inputs')!.layout.pins.find((pin) => pin.portId === 'image')!.type).toEqual(image)
    if (removedGraph === 'inner') expect(entered.links.find((link) => link.to.kind === 'port' && link.to.node === 'any')).toMatchObject({ dimmed: true })
    const compiled = compile({ document: store.doc, revision: 1, resolve,
      connection: asConnectionId('shared-live-target'), schemaHash: 'shared-live-target', scope: { kind: 'full' }, graphFeatures: ['absentInput'] })
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics))
    expect(compiled.artifact.prompt['use.plain']!.inputs['value']).toEqual(['source', 0])
    expect(store.doc.graphs.root!.links).toEqual(document.graphs.root!.links)
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs).toEqual(document.graphs)
    expect(build().links).toEqual(before.links)
    expect(store.redo()).toBe(true)
    expect(build().links).toEqual(after.links)
  }
})

it('resets a live wall input after its retained output loses the inside path', () => {
  const image: TypeExpr = { kind: 'concrete', name: 'IMAGE' }
  const variable: TypeExpr = { kind: 'variable', templateId: 'T' }
  const schema = (type: string, body: NodeSchema['body']): NodeSchema => ({
    type, displayName: type, category: 'test', source: 'v3', isOutputNode: false, body,
  })
  const schemas = [
    schema('Source', [{ kind: 'output', id: 'image', type: image }]),
    schema('Receiver', [{ kind: 'input', id: 'image', type: image, optional: false }]),
    schema('Pass', [{ kind: 'input', id: 'value', type: variable, optional: false }, { kind: 'output', id: 'value', type: variable }]),
  ]
  const base = (type: string) => schemas.find((schema) => schema.type === type)
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'retained-output-reset', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, nodes: {
      source: { id: 'source', type: 'Source', values: {} },
      receiver: { id: 'receiver', type: 'Receiver', values: {} },
      box: { id: 'box', type: '#body', values: {} },
    }, links: {
      feed: { id: 'feed', from: { node: 'source', port: 'image' }, to: { node: 'box', port: 'input' } },
      result: { id: 'result', from: { node: 'box', port: 'output' }, to: { node: 'receiver', port: 'image' } },
    } },
    body: { id: 'body', name: 'Pass through', keepUnusedPins: true, nextOrdinal: 1, nets: {}, reroutes: {}, links: {},
      nodes: { pass: { id: 'pass', type: 'Pass', values: {} } },
      boundary: { body: [
        { kind: 'input', id: 'input', binds: { kind: 'port', node: 'pass', port: 'value' } },
        { kind: 'output', id: 'output', binds: { kind: 'port', node: 'pass', port: 'value' } },
      ] },
    },
  }, view: { graphs: {} } }).document!
  const store = new DocumentStore(document, coreCommandRegistry())
  const build = (entered = false) => buildScene({ document: store.doc, graphId: entered ? 'body' : 'root',
    resolve: documentResolver(store.doc, base), tokens: defaultTokens, measure, widgetMeasure,
    ...(entered ? { occurrence: { owner: { instancePath: [], node: asNodeId('box') }, plannerAvailable: true } } : {}),
  })
  const wallType = (port = 'input') => build().nodes.find((node) => node.id === 'box')!.layout.pins.find((pin) => pin.portId === port)!.type
  const inputType = () => wallType()
  expect(inputType()).toEqual(image)
  expect(store.dispatch({ command: 'boundary.unbind', params: { graphId: 'body', side: 'outputs', itemId: 'output',
    node: 'pass', port: 'value', keepItem: true, retainType: { kind: 'variable', templateId: 'pass:T' } } }).ok).toBe(true)
  expect(inputType()).toEqual(image)
  expect(store.dispatch({ command: 'link.disconnect', params: { graphId: 'root', linkId: 'feed' } }).ok).toBe(true)
  expect(inputType()).toMatchObject({ kind: 'variable' })
  expect(build(true).nodes.find((node) => node.id === 'pass')!.layout.pins.filter((pin) => pin.portId === 'value')
    .map((pin) => pin.type.kind)).toEqual(['variable', 'variable'])
  expect(wallType('output')).toEqual(image)
  expect(build().links.find((link) => link.id === 'result')).toMatchObject({ dimmed: true, drivesValue: false, fromType: image })
  expect(build().diagnostics.filter((diagnostic) => diagnostic.code === 'boundary.outputUnbound')).toHaveLength(1)
  expect(store.dispatch({ command: 'view.setSubgraphFrame', params: { graphId: 'root', nodeId: 'box', open: true } }).ok).toBe(true)
  expect(inputType()).toMatchObject({ kind: 'variable' })
  expect(wallType('output')).toEqual(image)
  expect(build().links.find((link) => link.id === 'result')).toMatchObject({ dimmed: true, fromType: image })
  expect(store.undo()).toBe(true)
  expect(inputType()).toEqual(image)
  expect(store.redo()).toBe(true)
  expect(inputType()).toMatchObject({ kind: 'variable' })
  // A live export still carries the exterior receiver's constraint inward.
  expect(store.dispatch({ command: 'boundary.setBinding', params: { graphId: 'body', side: 'outputs', itemId: 'output',
    node: 'pass', port: 'value' } }).ok).toBe(true)
  expect(inputType()).toEqual(image)
  expect(build(true).nodes.find((node) => node.id === 'pass')!.layout.pins.filter((pin) => pin.portId === 'value')
    .map((pin) => pin.type)).toEqual([image, image])
})

it('colours projected wall wires from their solved producer without specializing Any', () => {
  const image: TypeExpr = { kind: 'concrete', name: 'IMAGE' }
  const variable: TypeExpr = { kind: 'variable', templateId: 'T' }
  for (const sourceType of [variable, { kind: 'wildcard' } as TypeExpr]) {
    const schema = (type: string, body: NodeSchema['body']): NodeSchema => ({
      type, displayName: type, category: 'test', source: 'v3', isOutputNode: false, body,
    })
    const schemas = [
      schema('Source', [{ kind: 'output', id: 'out', type: sourceType }]),
      schema('Pass', [{ kind: 'input', id: 'in', type: variable, optional: false }, { kind: 'output', id: 'out', type: variable }]),
      schema('Sink', [{ kind: 'input', id: 'in', type: image, optional: false }]),
    ]
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'wall-wire-types', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, nodes: {
        source: { id: 'source', type: 'Source', values: {} }, use: { id: 'use', type: '#body', values: {} },
        ordinarySource: { id: 'ordinarySource', type: 'Source', values: {} },
        ordinaryPass: { id: 'ordinaryPass', type: 'Pass', values: {} }, ordinarySink: { id: 'ordinarySink', type: 'Sink', values: {} },
      }, links: {
        wall: { id: 'wall', from: { node: 'source', port: 'out' }, to: { node: 'use', port: 'input' } },
        ordinary: { id: 'ordinary', from: { node: 'ordinarySource', port: 'out' }, to: { node: 'ordinaryPass', port: 'in' } },
        demand: { id: 'demand', from: { node: 'ordinaryPass', port: 'out' }, to: { node: 'ordinarySink', port: 'in' } },
      } },
      body: { id: 'body', name: 'Body', nextOrdinal: 1, nets: {}, reroutes: {}, nodes: {
        pass: { id: 'pass', type: 'Pass', values: {} }, sink: { id: 'sink', type: 'Sink', values: {} },
      }, links: { demand: { id: 'demand', from: { node: 'pass', port: 'out' }, to: { node: 'sink', port: 'in' } } },
      boundary: { body: [{ kind: 'input', id: 'input', binds: { kind: 'port', node: 'pass', port: 'in' } }] } },
    }, view: { graphs: { root: { nodes: { use: { frame: { open: true } } } } } } }).document!
    const resolve = documentResolver(document, (type) => schemas.find((schema) => schema.type === type))
    const open = buildScene({ document, graphId: 'root', resolve, tokens: defaultTokens, measure, widgetMeasure })
    const entered = buildScene({ document, graphId: 'body', resolve, tokens: defaultTokens, measure, widgetMeasure,
      occurrence: { owner: { instancePath: [], node: asNodeId('use') }, plannerAvailable: true },
    })
    const expected = sourceType.kind === 'wildcard' ? undefined : 'IMAGE'
    expect(open.links.find((link) => link.id === 'ordinary')?.typeName).toBe(expected)
    for (const scene of [open, entered]) {
      const wire = scene.links.find((link) => link.boundary === true && link.to.kind === 'port')!
      expect(wire.typeName).toBe(expected)
      expect(wire.fromType).toEqual(sourceType.kind === 'wildcard' ? sourceType : image)
    }
  }
})

it('keeps duplicate wall pins individually targetable and fans their wires without moving earlier pins', () => {
  const type: TypeExpr = { kind: 'concrete', name: 'INT' }
  const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'in', type, optional: true }, { kind: 'output', id: 'out', type }] }
  for (const repeat of [false, true]) {
    const doc = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'wall-spacing', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
        use: { id: 'use', type: '#body', values: {}, ...(repeat ? { region: { kind: 'repeat', countPort: '$times' } } : {}) },
      } },
      body: { id: 'body', name: 'Body', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, boundary: { body: [
        { kind: 'input', id: 'enter', binds: { kind: 'port', node: 'inner', port: 'in' } },
        { kind: 'output', id: 'leave', binds: { kind: 'port', node: 'inner', port: 'out' } },
      ] }, nodes: { inner: { id: 'inner', type: 'Pass', values: {} }, other: { id: 'other', type: 'Pass', values: {} } } },
    }, view: { graphs: { root: { nodes: { use: { position: { x: 100, y: 80 }, frame: { open: true } } } },
      body: { nodes: { inner: { position: { x: 120, y: 95 } }, other: { position: { x: 320, y: 95 } } } } } } }).document!
    const store = new DocumentStore(doc, coreCommandRegistry())
    const build = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, () => schema),
      tokens: defaultTokens, measure, widgetMeasure })
    const before = build().nodes.find((node) => node.frame)!
    for (const side of ['inputs', 'outputs'] as const) {
      expect(store.dispatch({ command: 'boundary.addItem', params: {
        graphId: 'body', side, node: side === 'inputs' ? 'other' : 'inner', port: side === 'inputs' ? 'in' : 'out',
      } }).ok).toBe(true)
    }
    const scene = build()
    const frame = scene.nodes.find((node) => node.frame)!
    for (const direction of ['in', 'out'] as const) {
      const pins = frame.layout.pins.filter((pin) => pin.direction === direction && pin.repeatControl === undefined && pin.portId !== '$times')
      expect(pins).toHaveLength(2)
      expect(pins[0]!.y).toBe(before.layout.pins.find((pin) => pin.portId === pins[0]!.portId)!.y)
      expect(pins[1]!.y - pins[0]!.y).toBe(26)
      for (const pin of pins) {
        const x = frame.x + (pin.x ?? (direction === 'in' ? 0 : frame.layout.width))
        expect(hitTestPin(scene, x, frame.y + pin.y)).toMatchObject({ node: { id: 'use' }, portId: pin.portId })
        const wire = scene.links.find((link) => direction === 'in'
          ? link.from.kind === 'port' && link.from.node === 'use' && link.from.port === pin.portId
          : link.to.kind === 'port' && link.to.node === 'use' && link.to.port === pin.portId)!
        expect(direction === 'in' ? wire.y1 : wire.y2).toBe(frame.y + pin.y)
        expect(pin.y).toBeLessThan(frame.layout.height)
      }
    }
    expect(store.undo()).toBe(true)
    expect(store.undo()).toBe(true)
    expect(build().nodes.find((node) => node.frame)!.layout.pins).toEqual(before.layout.pins)
  }
})

it('fits closed subgraph titles beside their controls when resized or minimized', () => {
  const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: false,
    body: [
      { kind: 'input', id: 'value', type: { kind: 'concrete', name: 'INT' }, optional: false },
      { kind: 'output', id: 'value', type: { kind: 'concrete', name: 'INT' } },
      { kind: 'output', id: 'list', type: { kind: 'list', element: { kind: 'concrete', name: 'INT' } } },
    ] }
  for (const repeat of [false, true]) {
    for (const occurrences of [1, 12]) {
      const doc = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'title-width', root: 'root', graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: occurrences, nets: {}, reroutes: {}, links: {
          wire: { id: 'wire', from: { node: 'source', port: 'list' }, to: { node: 'frame0', port: 'value' } },
        }, nodes: { source: { id: 'source', type: 'Pass', values: {} },
          ...Object.fromEntries(Array.from({ length: occurrences }, (_, index) => [`frame${index}`, {
            id: `frame${index}`, type: '#body', values: { $times: 2 },
            ...(repeat ? { region: { kind: 'repeat', countPort: '$times' } } : {}),
          }])) } },
        body: { id: 'body', name: 'Repeat values', nextOrdinal: 1, nets: {}, reroutes: {}, links: {},
          nodes: { inner: { id: 'inner', type: 'Pass', values: {} } }, boundary: { body: [
            { kind: 'input', id: 'value', binds: { kind: 'port', node: 'inner', port: 'value' } },
            { kind: 'output', id: 'result', binds: { kind: 'port', node: 'inner', port: 'value' } },
          ] } },
      }, view: { graphs: { root: { nodes: { frame0: { position: { x: 0, y: 0 } } } } } } }).document!
      const store = new DocumentStore(doc, coreCommandRegistry())
      const build = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, () => schema),
        tokens: defaultTokens, measure, widgetMeasure }).nodes.find((node) => node.id === 'frame0')!
      const before = build()
      const badges = [subgraphBadge(occurrences), ...(repeat
        ? [{ id: 'core.repeat', glyph: 'Repeat', placement: 'title' as const, color: defaultTokens.colors.label }] : [])]
      const marks = layoutNodeBadges(before, badges, { tokens: defaultTokens, measureLabel: (text) => measure(text, 'label') })
      const titleRight = before.x + TITLE_START + measure(before.layout.title, 'title')
      expect(titleRight + canvasPaintTokens.node.titleBadgeGap).toBeLessThanOrEqual(Math.min(...marks.map((mark) => mark.x)))
      if (repeat) {
        expect(store.dispatch({ command: 'region.setPortRole', params: {
          graphId: 'root', nodeId: 'frame0', side: 'input', portId: 'value', role: 'element',
        } }).ok).toBe(true)
        expect(build().layout.width).toBe(before.layout.width)
      }
      expect(store.dispatch({ command: 'view.setNodeSize', params: {
        graphId: 'root', nodeId: 'frame0', size: { width: defaultTokens.nodeMinWidth, height: 0 },
      } }).ok).toBe(true)
      expect(build().layout.width).toBe(before.layout.width)
      expect(store.dispatch({ command: 'view.setNodeCollapsed', params: {
        graphId: 'root', nodeIds: ['frame0'], collapsed: true,
      } }).ok).toBe(true)
      expect(build().layout.width).toBe(before.layout.width)
    }
  }
})

it('names a Repeat frame that nothing leaves and gives it the reason as an error, not an unrecognized look', () => {
  const schema: NodeSchema = { type: 'Amount', displayName: 'Amount', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } }] }
  const doc = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'silent-repeat', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
      frame: { id: 'frame', type: '#body', values: { $times: 3 }, region: { kind: 'repeat', countPort: '$times' } },
    } },
    body: { id: 'body', name: 'Detail', nextOrdinal: 2, nets: {}, reroutes: {}, links: {}, boundary: { body: [] },
      nodes: { inner: { id: 'inner', type: 'Amount', values: {} } } },
  }, view: { graphs: { root: { nodes: { frame: { position: { x: 100, y: 100 } } } } } } }).document!
  const scene = buildScene({ document: doc, graphId: 'root', resolve: documentResolver(doc, () => schema),
    tokens: defaultTokens, measure, widgetMeasure })
  const frame = scene.nodes.find((node) => node.id === 'frame')!
  expect(frame.layout.title).toBe('Detail')
  expect(frame.unrecognized).toBeUndefined()
  expect(scene.diagnostics).toContainEqual(expect.objectContaining({
    code: 'doc.region.outputRequired', severity: 'error', refs: [{ graphId: 'root', nodeId: 'frame' }],
  }))
})

it('uses occurrence output types for Repeat choices, pins and outgoing wires, retaining unknown types', () => {
  const integer = { kind: 'concrete', name: 'INT' } as const
  const variable = { kind: 'variable', templateId: 'T' } as const
  const source: NodeSchema = { type: 'Source', displayName: 'Source', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'out', type: integer }] }
  const pass: NodeSchema = { ...source, type: 'Pass', body: [
    { kind: 'input', id: 'in', type: variable, optional: false },
    { kind: 'output', id: 'out', type: variable, optional: true },
  ] }
  for (const [list, known] of [[true, true], [false, true], [false, false]]) for (const open of [false, true]) {
    const producer: NodeSchema = { ...pass, type: 'Producer', body: [
      { kind: 'input', id: 'in', type: variable, optional: false },
      { kind: 'output', id: 'out', type: list ? { kind: 'list', element: variable } : variable },
    ] }
    const delivered: NodeSchema = { ...source, body: [{ kind: 'output', id: 'out', type: known ? integer : variable }] }
    const resolve = (type: string) => [delivered, pass, producer].find((schema) => schema.type === type)
    const doc = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'repeat-list-choice', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 4, nets: {}, reroutes: {}, nodes: {
        source: { id: 'source', type: 'Source', values: {} },
        repeat: { id: 'repeat', type: '#body', values: { $times: 2 }, region: { kind: 'repeat', countPort: '$times' } },
        sink: { id: 'sink', type: 'Pass', values: {} },
      }, links: {
        incoming: { id: 'incoming', from: { node: 'source', port: 'out' }, to: { node: 'repeat', port: 'input' } },
        leaving: { id: 'leaving', from: { node: 'repeat', port: 'result' }, to: { node: 'sink', port: 'in' } },
      } },
      body: { id: 'body', name: 'Body', nextOrdinal: 4, nets: {}, reroutes: {}, nodes: {
        producer: { id: 'producer', type: 'Producer', values: {} }, gate: { id: 'gate', type: 'Pass', values: {} },
      }, links: { wire: { id: 'wire', from: { node: 'producer', port: 'out' }, to: { node: 'gate', port: 'in' } } },
      boundary: { body: [
        { kind: 'input', id: 'input', binds: { kind: 'port', node: 'producer', port: 'in' } },
        { kind: 'output', id: 'result', binds: { kind: 'port', node: 'gate', port: 'out' } },
      ] } },
    }, view: { graphs: { root: { nodes: { repeat: { position: { x: 300, y: 100 }, frame: { open } } } } } } }).document!
    const store = new DocumentStore(doc, coreCommandRegistry())
    for (const role of ['gather', 'compact', 'last', ...(list ? ['flatten'] as const : [])] as const) {
      expect(store.dispatch({ command: 'region.setOutputRole', params: {
        graphId: 'root', nodeId: 'repeat', outputId: 'result', role,
      } }).ok).toBe(true)
      const scene = buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, resolve),
        tokens: defaultTokens, measure, widgetMeasure })
      const pin = scene.nodes.find((node) => node.id === 'repeat')!.layout.pins.find((pin) => pin.direction === 'out' && pin.portId === 'result')!
      const typeName = !known ? undefined : role === 'gather' || role === 'compact'
        ? list ? 'list<list<INT>>' : 'list<INT>' : list ? 'list<INT>' : 'INT'
      const wire = scene.links.find((link) => link.id === 'leaving')!
      expect(canonicalTypeIdOf(pin.type)).toBe(typeName)
      expect(wire.typeName).toBe(typeName)
      expect(wire.fromType).toEqual(pin.type)
      expect(presentedType(defaultTokens, pin.type).color).toBe(known
        ? presentedType(defaultTokens, integer).color : defaultTokens.colors.linkDefault)
      expect(pin.repeatChoice).toEqual({ value: role, choices: [
        { value: 'gather', label: 'collect into a list' },
        { value: 'compact', label: 'collect, skipping empty rounds' },
        ...(list ? [{ value: 'flatten', label: "join the rounds' lists" }] : []),
        { value: 'last', label: 'last value' },
      ] })
    }
  }
})

it('draws collected lists as present unless an incoming region value may be absent', () => {
  const integer = { kind: 'concrete', name: 'INT' } as const
  const source: NodeSchema = { type: 'Source', displayName: 'Source', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'out', type: integer }] }
  const gate: NodeSchema = { ...source, type: 'Gate', body: [
    { kind: 'input', id: 'in', type: integer, optional: false },
    { kind: 'output', id: 'out', type: integer, optional: true },
  ] }
  const pass: NodeSchema = { ...source, type: 'Pass', body: [
    { kind: 'input', id: 'in', type: integer, optional: false },
    { kind: 'output', id: 'out', type: integer },
  ] }
  const resolve = (type: string) => [source, gate, pass].find((schema) => schema.type === type)
  for (const kind of ['repeat', 'map'] as const) for (const role of ['gather', 'compact', 'last'] as const) {
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'collection-presence', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 7, nets: {}, reroutes: {}, nodes: {
        source: { id: 'source', type: 'Source', values: {} },
        gate: { id: 'gate', type: 'Gate', values: {} },
        bypass: { id: 'bypass', type: 'Gate', values: {}, mode: 'bypassed' },
        pass: { id: 'pass', type: 'Pass', values: {} },
        present: { id: 'present', type: '#body', values: {}, region: { kind, ...(kind === 'repeat' ? { countPort: '$times' } : { elementPorts: ['input'] }), outputRoles: { result: { kind: role } } } },
        missing: { id: 'missing', type: '#body', values: {}, region: { kind, ...(kind === 'repeat' ? { countPort: '$times' } : { elementPorts: ['input'] }), outputRoles: { result: { kind: role } } } },
        sink: { id: 'sink', type: 'Gate', values: {} },
      }, links: {
        beforeBypass: { id: 'beforeBypass', from: { node: 'source', port: 'out' }, to: { node: 'bypass', port: 'in' } },
        incoming: { id: 'incoming', from: { node: 'bypass', port: 'out' }, to: { node: 'present', port: 'input' } },
        beforePass: { id: 'beforePass', from: { node: 'gate', port: 'out' }, to: { node: 'pass', port: 'in' } },
        maybe: { id: 'maybe', from: { node: 'pass', port: 'out' }, to: { node: 'missing', port: 'input' } },
        result: { id: 'result', from: { node: 'present', port: 'result' }, to: { node: 'sink', port: 'in' } },
      } },
      body: { id: 'body', name: 'Body', nextOrdinal: 1, nets: {}, reroutes: {}, links: {},
        nodes: { gate: { id: 'gate', type: 'Gate', values: {} } }, boundary: { body: [
          { kind: 'input', id: 'input', binds: { kind: 'port', node: 'gate', port: 'in' } },
          { kind: 'output', id: 'result', binds: { kind: 'port', node: 'gate', port: 'out' } },
        ] } },
    }, view: { graphs: { root: { nodes: {} }, body: { nodes: {} } } } })
    expect(loaded.diagnostics).toEqual([])
    const doc = loaded.document!
    const scene = buildScene({ document: doc, graphId: 'root', resolve: documentResolver(doc, resolve),
      tokens: defaultTokens, measure, widgetMeasure })
    const expected = role === 'last' || (kind === 'map' && role === 'gather')
    expect(scene.links.find((link) => link.id === 'result')?.maybeAbsent === true, `${kind}/${role}`).toBe(expected)
    for (const id of ['present', 'missing']) {
      const output = scene.nodes.find((node) => node.id === id)!.layout.pins.find((pin) => pin.direction === 'out' && pin.portId === 'result')!
      expect(output.maybeAbsent === true, `${id}/${kind}/${role}`).toBe(id === 'missing' || expected)
    }
    const mutedDoc = { ...doc, graphs: { ...doc.graphs, root: { ...doc.graphs.root!, nodes: {
      ...doc.graphs.root!.nodes, source: { ...doc.graphs.root!.nodes.source!, mode: 'muted' as const },
    } } } }
    const muted = buildScene({ document: mutedDoc, graphId: 'root', resolve: documentResolver(mutedDoc, resolve),
      tokens: defaultTokens, measure, widgetMeasure })
    expect(muted.links.find((link) => link.id === 'result')?.maybeAbsent, `muted/${kind}/${role}`).toBe(true)
  }
})

it.each([false, true])('joins both boundary wire legs without changing the definition when Repeat is %s', (repeat) => {
  const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: false,
    body: [
      { kind: 'input', id: 'in', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
      { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'IMAGE' } },
    ] }
  const images: NodeSchema = { ...schema, type: 'Images', body: [
    { kind: 'output', id: 'out', type: { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } } },
  ] }
  const resolve = (type: string) => type === 'Pass' ? schema : type === 'Images' ? images : undefined
  const doc = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'frames', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 10, nets: {}, reroutes: {}, nodes: {
      source: { id: 'source', type: repeat ? 'Images' : 'Pass', values: {} },
      first: { id: 'first', type: '#body', values: {}, ...(repeat ? { region: {
        kind: 'repeat', countPort: '$times', outputRoles: { result: { kind: 'last' } },
      } } : {}) },
      second: { id: 'second', type: '#body', values: {} },
    }, links: { wire: { id: 'wire', from: { node: 'source', port: 'out' }, to: { node: 'first', port: 'image' } } } },
    body: { id: 'body', name: 'Detail', nextOrdinal: 2, nets: {}, reroutes: {}, links: {},
      nodes: { inner: { id: 'inner', type: 'Pass', values: {} } }, boundary: { body: [
        { kind: 'input', id: 'image', binds: { kind: 'port', node: 'inner', port: 'in' } },
        { kind: 'output', id: 'result', binds: { kind: 'port', node: 'inner', port: 'out' } },
      ] } },
  }, view: { graphs: {
    root: { nodes: { first: { position: { x: 350, y: 75 }, frame: { open: true, width: 1, height: 1 } }, second: { position: { x: 950, y: 150 } } } },
    body: { nodes: { inner: { position: { x: -120, y: 80 } } } },
  } } }).document!
  const stored = JSON.stringify(doc)
  const scene = buildScene({ document: doc, graphId: 'root', resolve: documentResolver(doc, resolve),
    tokens: defaultTokens, measure, widgetMeasure })
  const frame = scene.nodes.find((node) => node.id === 'first')!
  const child = scene.nodes.find((node) => node.source?.nodeId === 'inner')!
  if (repeat) {
    const entering = frame.layout.rows.find((row) => row.kind === 'widget' && row.repeatPin?.side === 'in')!
    const leaving = frame.layout.rows.find((row) => row.kind === 'widget' && row.repeatPin?.side === 'out')!
    expect(entering).toMatchObject({ derivedValue: 'broadcast', spec: { default: 'element' } })
    expect(leaving).toMatchObject({ derivedValue: 'last', spec: { default: 'gather' } })
  }
  expect(frame.frame?.graphId).toBe('body')
  expect(scene.nodes.find((node) => node.id === 'second')!.frame).toBeUndefined()
  expect(child.source).toMatchObject({ graphId: 'body', nodeId: 'inner', instancePath: ['first'], frameId: 'first' })
  expect(child.x).toBeGreaterThan(frame.x)
  expect(child.y).toBeGreaterThan(frame.y + frame.layout.headerHeight)
  expect(child.x + child.layout.width).toBeLessThan(frame.x + frame.layout.width)
  expect(child.y + child.layout.height).toBeLessThan(frame.y + frame.layout.height)
  const outer = scene.links.find((link) => link.id === 'wire')!
  const inner = scene.links.find((link) => link.boundary && link.to.kind === 'port' && link.to.node === child.id)!
  const wallWidth = repeat ? canvasPaintTokens.region.wallWidth : 0
  expect(outer.x2).toBe(frame.x)
  expect([outer.x2 + wallWidth, outer.y2]).toEqual([inner.x1, inner.y1])
  expect([inner.x2, inner.y2]).toEqual([child.x, child.y + child.layout.pins.find((pin) => pin.direction === 'in')!.y])
  expect(hitTestPin(scene, outer.x2, outer.y2)).toMatchObject({ node: { id: frame.id }, portId: 'image' })
  const leaving = scene.links.find((link) => link.boundary && link.from.kind === 'port' && link.from.node === child.id)!
  expect(leaving.x2).toBe(frame.x + frame.layout.width - wallWidth)
  expect(JSON.stringify(doc)).toBe(stored)
  const store = new DocumentStore(doc, coreCommandRegistry())
  const disconnect = planOccurrenceLinkMutation(store.doc, resolve, { kind: 'disconnect',
    owner: { instancePath: [], node: asNodeId('first') }, bodyGraph: 'body', link: inner.effectiveIdentity! })!
  expect(disconnect.ok).toBe(true)
  if (!disconnect.ok) return
  expect(store.dispatch(disconnect.invocation).ok).toBe(true)
  const detached = buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, resolve),
    tokens: defaultTokens, measure, widgetMeasure })
  expect(detached.links.some((link) => link.boundary && link.to.kind === 'port' && link.to.node === child.id)).toBe(false)
  expect(detached.links.find((link) => link.id === 'wire')!.y2).toBe(outer.y2)
  expect(detached.nodes.find((node) => node.id === frame.id)!.layout.pins.find((pin) => pin.portId === 'image')!.y)
    .toBe(frame.layout.pins.find((pin) => pin.portId === 'image')!.y)
  expect(store.undo()).toBe(true)
  if (repeat) {
    expect(store.dispatch({ command: 'region.setOutputRole', params: {
      graphId: 'root', nodeId: 'first', outputId: 'result', role: 'gather',
    } }).ok).toBe(true)
    const changed = buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, resolve),
      tokens: defaultTokens, measure, widgetMeasure })
    expect(changed.nodes.find((node) => node.id === frame.id)).toMatchObject({
      x: frame.x, y: frame.y, layout: { width: frame.layout.width, height: frame.layout.height },
    })
    expect(changed.nodes.find((node) => node.id === child.id)).toMatchObject({ x: child.x, y: child.y })
    expect(store.undo()).toBe(true)
  }
  expect(store.dispatch({ command: 'view.setNodeCollapsed', params: { graphId: 'root', nodeIds: ['first'], collapsed: true } }).ok).toBe(true)
  const folded = buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, resolve),
    tokens: defaultTokens, measure, widgetMeasure })
  expect(folded.nodes.some((node) => node.source !== undefined)).toBe(false)
  expect(folded.nodes.find((node) => node.id === 'first')!.frame).toBeUndefined()
  expect(store.doc.view.graphs.root!.nodes.first!.frame?.open).toBe(true)
  expect(store.undo()).toBe(true)
  expect(buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, resolve),
    tokens: defaultTokens, measure, widgetMeasure }).nodes.some((node) => node.source?.nodeId === 'inner')).toBe(true)
})

it('removes a disconnected output span and its parent delivery only in the edited use, with one undo', () => {
  const type = { kind: 'concrete', name: 'IMAGE' } as const
  const schema: NodeSchema = { type: 'Pass', displayName: 'Pass', category: 'test', source: 'v3', isOutputNode: true,
    body: [{ kind: 'input', id: 'in', type, optional: false }, { kind: 'output', id: 'out', type }] }
  const native = (name: string) => name === 'Pass' ? schema : undefined
  const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'output-span', root: 'root', graphs: {
    root: { id: 'root', name: 'Root', nextOrdinal: 10, nets: {}, reroutes: {}, nodes: {
      first: { id: 'first', type: '#body', values: {} }, second: { id: 'second', type: '#body', values: {} },
      sink: { id: 'sink', type: 'Pass', values: {} }, other: { id: 'other', type: 'Pass', values: {} },
    }, links: {
      firstWire: { id: 'firstWire', from: { node: 'first', port: 'result' }, to: { node: 'sink', port: 'in' } },
      secondWire: { id: 'secondWire', from: { node: 'second', port: 'result' }, to: { node: 'other', port: 'in' } },
    } },
    body: { id: 'body', name: 'Body', nextOrdinal: 10, nets: {}, reroutes: {}, links: {},
      nodes: { inner: { id: 'inner', type: 'Pass', values: {} } }, boundary: { body: [
        { kind: 'output', id: 'result', binds: { kind: 'port', node: 'inner', port: 'out' } },
      ] } },
  }, view: { graphs: { root: { nodes: {
    first: { position: { x: 0, y: 0 }, frame: { open: true, width: 400, height: 300 } },
  } } } } }).document!
  const store = new DocumentStore(document, coreCommandRegistry())
  const scene = () => buildScene({ document: store.doc, graphId: 'root', resolve: documentResolver(store.doc, native),
    tokens: defaultTokens, measure, widgetMeasure })
  const before = scene()
  const span = before.links.find((link) => link.boundary && link.to.kind === 'port' && link.to.node === 'first')!
  const plan = planOccurrenceLinkMutation(store.doc, native, { kind: 'disconnect',
    owner: { instancePath: [], node: asNodeId('first') }, bodyGraph: 'body', link: span.effectiveIdentity! })
  expect(plan.ok).toBe(true)
  if (!plan.ok) throw new Error(JSON.stringify(plan.diagnostics))
  expect(store.dispatch(plan.invocation).ok).toBe(true)
  expect(scene().links.map((link) => link.id)).toEqual(['secondWire'])
  expect(scene().diagnostics).toEqual([])
  expect(scene().nodes.find((node) => node.id === 'first')!.layout.pins)
    .toEqual(before.nodes.find((node) => node.id === 'first')!.layout.pins)
  expect(store.doc.graphs.body).toEqual(document.graphs.body)
  for (const node of ['first', 'second']) {
    const entered = buildScene({ document: store.doc, graphId: 'body', resolve: documentResolver(store.doc, native),
      tokens: defaultTokens, measure, widgetMeasure,
      occurrence: { owner: { instancePath: [], node: asNodeId(node) }, plannerAvailable: true } })
    expect(entered.links.map((link) => link.id)).toEqual(node === 'first' ? [] : ['boundary:outputs:result'])
  }
  expect(store.undo()).toBe(true)
  expect(scene().links).toEqual(before.links)
})

function sceneOf(workflow: string, graphId = 'g0') {
  const doc = loadDocument(readJson(`fixtures/workflows/${workflow}.json`)).document as WorkflowDocument
  return buildScene({
    document: doc,
    graphId,
    resolve: documentResolver(doc, (t) => schemas.get(t)),
    tokens: defaultTokens,
    measure,
    widgetMeasure,
  })
}

describe('buildScene', () => {
  it('keeps a detached retained-output warning on its definition, not a same-named root node', () => {
    const wire = readJson('test/fixtures/flow_schemas.json') as Record<string, Parameters<typeof parseDinksterSchema>[1]>
    const unpack = parseDinksterSchema('dinkster.utilities.unpack', wire['dinkster.utilities.unpack']!).schema!
    const sink = parseDinksterSchema('dinkster.utilities.has_value', wire['dinkster.utilities.has_value']!).schema!
    const graph = (id: string, count: number) => ({ id, name: id, nextOrdinal: 2, nets: {}, reroutes: {},
      nodes: { unpack: { id: 'unpack', type: unpack.type, values: { count } },
        sink: { id: 'sink', type: sink.type, values: {} } },
      links: { tail: { id: 'tail', from: { node: 'unpack', port: 'items.2' }, to: { node: 'sink', port: 'value' } } },
    })
    const document = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'detached-warning', root: 'root',
      graphs: { root: graph('root', 3), body: graph('body', 1) }, view: { graphs: {} },
    }).document!
    const scene = (doc: WorkflowDocument, graphId: string) => buildScene({ document: doc, graphId,
      resolve: (type) => type === unpack.type ? unpack : type === sink.type ? sink : undefined,
      tokens: defaultTokens, measure, widgetMeasure })
    const warning = (result: Scene) => result.diagnostics.filter((d) => d.code === 'elab.group.retainedOutputs')
    const detached = warning(scene(document, 'body'))
    expect(detached).toHaveLength(1)
    expect(detached[0]!.refs).toEqual([{ graphId: 'body', nodeId: 'unpack' }])
    expect(detached[0]!.anchor).toBeUndefined()
    expect(warning(scene(document, 'root'))).toEqual([])
    expect(warning(scene({ ...document, root: asGraphDefId('body') }, 'body'))[0]!.anchor)
      .toEqual({ occurrence: { instancePath: [], node: 'unpack' } })
  })

  it.each([1, 2] as const)('keeps renamed shared fields equivalent to their plain declaration through fallback and links at depth %s', (depth) => {
    const leaf = ['red', 'green', 'blue', 'alpha']
    const middle = ['r', 'g', 'b', 'a']
    const outer = depth === 1 ? middle : ['tint', 'shade', 'light', 'opacity']
    const values = (ids: readonly string[], numbers: readonly number[]) => Object.fromEntries(ids.map((id, index) => [id, numbers[index]!]))
    const FLOAT = { kind: 'concrete' as const, name: 'FLOAT' }
    const fields = leaf.map((id, index) => ({ kind: 'input' as const, id, type: FLOAT, optional: false,
      tooltip: `Channel ${id}`, widget: { widgetType: 'FLOAT', options: { min: 0, max: 1, step: 0.01 }, default: (index + 1) / 100 } }))
    const sample: NodeSchema = { type: 'Channels', displayName: 'Channels', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'row', rows: fields }, { kind: 'output', id: 'result', type: FLOAT }] }
    const literal: NodeSchema = { ...sample, type: 'Literal', body: [
      { ...fields[0]!, id: 'value' }, { kind: 'output', id: 'value', type: FLOAT, knownValue: { input: 'value' } },
    ] }
    const native = (type: string) => type === 'Channels' ? sample : type === 'Literal' ? literal
      : type === 'Runtime' ? { ...literal, body: [{ kind: 'output' as const, id: 'value', type: FLOAT }] }
      : type === 'Sink' ? { ...sample, body: [{ ...fields[0]!, id: 'number' }] } : undefined
    const graph = (id: string, nodes: unknown, body?: unknown) => ({ id, name: id, nodes, links: {}, nets: {}, reroutes: {}, nextOrdinal: 100,
      ...(body === undefined ? {} : { boundary: { body } }) })
    const boundary = (ids: readonly string[], target: string, ports: readonly string[]) => [
      { kind: 'line', rows: ids.map((id, index) => ({ kind: 'input', id, promoted: true, binds: { kind: 'port', node: target, port: ports[index] } })) },
      { kind: 'output', id: 'result', binds: { kind: 'port', node: target, port: 'result' } },
    ]
    const original = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'shared-channels', root: 'root', graphs: {
      root: graph('root', {
        first: { id: 'first', type: depth === 1 ? '#detail' : '#portrait', values: values(outer, [0.2, 0.17, 0.37, 0.57]) },
        second: { id: 'second', type: depth === 1 ? '#detail' : '#portrait', values: values(outer, [0.8, 0.81, 0.61, 0.41]) },
        outside: { id: 'outside', type: 'Literal', values: { value: 0.93 } }, sink: { id: 'sink', type: 'Sink', values: {} },
      }),
      detail: graph('detail', { sample: { id: 'sample', type: 'Channels', values: values(leaf, [0.3, 0.31, 0.32, 0.33]) } }, boundary(middle, 'sample', leaf)),
      ...(depth === 2 ? { portrait: graph('portrait', { detail: { id: 'detail', type: '#detail', values: values(middle, [0.6, 0.62, 0.64, 0.66]) } },
        boundary(outer, 'detail', middle)) } : {}),
    }, view: { graphs: {} } }).document!
    const storeFor = (doc: WorkflowDocument) => new DocumentStore(doc, coreCommandRegistry(), 200, undefined, () => ({
      kind: 'initial', schemaResolverFor: (current) => documentResolver(current, native),
    }))
    const store = storeFor(original)
    expect(store.dispatch({ command: 'link.connect', params: { graphId: 'root', from: { node: 'first', port: 'result' },
      to: { node: 'sink', port: 'number' } } }).ok).toBe(true)
    const initial = store.doc
    const check = (current: WorkflowDocument, first: readonly number[], linked?: 'literal' | 'runtime', defaults = [0.3, 0.31, 0.32, 0.33]) => {
      const resolve = documentResolver(current, native)
      const compiled = compile({ document: current, revision: 1, resolve: native, scope: { kind: 'full' },
        connection: asConnectionId('shared-channels'), schemaHash: 'shared-channels' })
      expect(compiled.ok, JSON.stringify(!compiled.ok && compiled.diagnostics)).toBe(true)
      if (!compiled.ok) throw new Error('shared fields did not compile')
      const suffix = depth === 1 ? '.sample' : '.detail.sample'
      expect(compiled.artifact.prompt[`first${suffix}`]!.inputs).toEqual({ ...values(leaf, first),
        ...(linked === 'runtime' ? { red: ['outside', 0] } : {}) })
      expect(compiled.artifact.prompt[`second${suffix}`]!.inputs).toEqual(values(leaf, [0.8, 0.81, 0.61, 0.41]))
      expect(compiled.artifact.prompt.sink!.inputs.number).toEqual([`first${suffix}`, 0])
      for (const [id, expected] of [['first', first], ['second', [0.8, 0.81, 0.61, 0.41]]] as const) {
        const path = [asNodeId(id), ...(depth === 1 ? [] : [asNodeId('detail')])]
        const scene = buildScene({ document: current, graphId: 'detail', resolve, tokens: defaultTokens, measure, widgetMeasure,
          occurrence: { owner: { instancePath: path.slice(0, -1), node: path.at(-1)! }, plannerAvailable: true },
          occurrenceView: occurrenceDynamicView(current, resolve, path),
        })
        const panel = scene.boundaryNodes.find((node) => node.side === 'inputs')!
        const rows = panel.layout.rows.filter((row) => row.kind === 'widget')
        expect(rows.map((row) => row.valueKey)).toEqual(middle)
        const plain = { ...current, graphs: { ...current.graphs, root: { ...current.graphs.root!, nodes: {
          plain: { id: asNodeId('plain'), type: 'Channels', values: values(leaf, expected) },
        }, links: {} } } }
        const reference = buildScene({ document: plain, graphId: 'root', resolve: documentResolver(plain, native), tokens: defaultTokens, measure, widgetMeasure })
          .nodes[0]!.layout.rows.filter((row) => row.kind === 'widget')
        for (const [index, row] of rows.entries()) {
          const spec = reference[index]!.spec
          // A promoted input is optional and inherits the definition's stored default.
          expect(row.optional).toBe(true)
          expect(row.spec).toEqual({ ...spec, default: defaults[index], ...(spec.representations === undefined ? {} : {
            representations: { ...spec.representations, representations: spec.representations.representations.map((representation) => ({
              ...representation, widget: { ...representation.widget, default: defaults[index] },
            })) },
          }) })
        }
        expect(rows.map((row) => [row.label, row.type, row.readOnly, row.disabled, row.height]))
          .toEqual(reference.map((row) => [row.label, row.type, row.readOnly, row.disabled, row.height]))
        const face = buildScene({ document: current, graphId: 'root', resolve, tokens: defaultTokens, measure, widgetMeasure })
          .nodes.find((node) => node.id === id)!
        const shared = face.layout.rows.filter((row) => row.kind === 'widget')
        expect(shared.map((row) => row.valueKey)).toEqual(outer)
        expect(new Set(shared.map((row) => row.y)).size).toBe(1)
        expect(shared.map((row) => [row.inset, row.width, row.height]))
          .toEqual(reference.map((row) => [row.inset, row.width, row.height]))
        const receiving = scene.nodes.find((node) => node.id === 'sample')!
        const inner = receiving.layout.rows.filter((row) => row.kind === 'widget')
        expect(inner.map((row) => row.valueKey)).toEqual(leaf)
        expect(new Set(inner.map((row) => row.y)).size).toBe(1)
        expect(inner.map((row) => [row.inset, row.width, row.height]))
          .toEqual(reference.map((row) => [row.inset, row.width, row.height]))
        for (const [index, row] of inner.entries()) {
          expect(row).toMatchObject({ readOnly: true, boundaryOwned: true })
          expect(row.familyOwner).toMatchObject({ graphId: 'root', nodeId: id, valueKey: outer[index] })
          expect(receiving.node.values[leaf[index]!] ?? row.spec.default).toBe(id === 'first' && index === 0 && linked !== undefined ? 0.2 : expected[index])
        }
        expect(panel.fields!.wired).toEqual(id === 'first' && linked !== undefined
          ? { r: linked === 'literal' ? { value: 0.93 } : {} } : {})
        const shown = boundaryFieldNode(panel)!.node.values
        for (const [index, row] of rows.entries()) {
          expect(row.familyOwner).toMatchObject({ graphId: 'root', nodeId: id, valueKey: outer[index] })
          expect(row.inset + (row.width ?? panel.layout.width - row.inset * 2)).toBeLessThanOrEqual(panel.layout.width)
          if (index > 0) expect(rows[index - 1]!.y + rows[index - 1]!.height).toBeLessThanOrEqual(row.y)
          if (id === 'first' && index === 0 && linked !== undefined) {
            expect(panel.fields!.wired.r).toEqual(linked === 'literal' ? { value: 0.93 } : {})
          } else expect(shown[middle[index]!] ?? row.spec.default).toBe(expected[index])
        }
      }
      expect(current.graphs.root!.nodes.second).toEqual(original.graphs.root!.nodes.second)
    }
    check(initial, [0.2, 0.17, 0.37, 0.57])
    expect(store.dispatch({ command: 'node.setValues', params: { graphId: 'root', nodeId: 'first', values: {}, unset: outer } }).ok).toBe(true)
    const fallback = store.doc
    check(fallback, depth === 1 ? [0.3, 0.31, 0.32, 0.33] : [0.6, 0.62, 0.64, 0.66])
    check(loadDocument(JSON.parse(JSON.stringify(fallback))).document!, depth === 1 ? [0.3, 0.31, 0.32, 0.33] : [0.6, 0.62, 0.64, 0.66])
    if (depth === 2) {
      expect(store.dispatch({ command: 'node.setValues', params: { graphId: 'portrait', nodeId: 'detail', values: {}, unset: middle } }).ok).toBe(true)
      check(store.doc, [0.3, 0.31, 0.32, 0.33])
    }
    expect(store.dispatch({ command: 'node.setValues', params: { graphId: 'detail', nodeId: 'sample', values: {}, unset: leaf } }).ok).toBe(true)
    check(store.doc, [0.01, 0.02, 0.03, 0.04], undefined, [0.01, 0.02, 0.03, 0.04])
    for (let index = 0; index < depth + 1; index++) expect(store.undo()).toBe(true)
    expect(store.doc).toEqual(initial)
    for (let index = 0; index < depth + 1; index++) expect(store.redo()).toBe(true)
    check(loadDocument(JSON.parse(JSON.stringify(store.doc))).document!, [0.01, 0.02, 0.03, 0.04], undefined, [0.01, 0.02, 0.03, 0.04])
    for (const kind of ['literal', 'runtime'] as const) {
      const doc = kind === 'literal' ? initial : { ...initial, graphs: { ...initial.graphs, root: { ...initial.graphs.root!, nodes: {
        ...initial.graphs.root!.nodes, outside: { ...initial.graphs.root!.nodes.outside!, type: 'Runtime' },
      } } } } as WorkflowDocument
      const wired = storeFor(doc)
      expect(wired.dispatch({ command: 'link.connect', params: { graphId: 'root', from: { node: 'outside', port: 'value' },
        to: { node: 'first', port: outer[0]! } } }).ok).toBe(true)
      const connected = wired.doc
      check(connected, [kind === 'literal' ? 0.93 : 0.2, 0.17, 0.37, 0.57], kind)
      check(loadDocument(JSON.parse(JSON.stringify(connected))).document!, [kind === 'literal' ? 0.93 : 0.2, 0.17, 0.37, 0.57], kind)
      const link = Object.values(connected.graphs.root!.links).find((link) => 'node' in link.to && link.to.node === 'first')!
      expect(wired.dispatch({ command: 'link.disconnect', params: { graphId: 'root', linkId: link.id } }).ok).toBe(true)
      const disconnected = wired.doc
      check(wired.doc, [0.2, 0.17, 0.37, 0.57])
      expect(wired.undo()).toBe(true)
      expect(wired.doc).toEqual(connected)
      expect(wired.redo()).toBe(true)
      expect(wired.doc).toEqual(disconnected)
      expect(wired.doc.graphs.root!.nodes).toEqual(doc.graphs.root!.nodes)
      expect(wired.doc.graphs.root!.links).toEqual(doc.graphs.root!.links)
      expect(wired.doc.graphs.detail).toEqual(original.graphs.detail)
      expect(wired.doc.graphs.portrait).toEqual(original.graphs.portrait)
    }
  })
  it('preserves record fields on direct and rerouted wires into a generic input', () => {
    const record: TypeExpr = { kind: 'record', name: 'Settings', fields: [
      { id: 'seed-id', name: 'noise', type: { kind: 'concrete', name: 'INT' }, optional: false },
      { id: 'label-id', name: 'label', type: { kind: 'concrete', name: 'STRING' }, optional: true },
    ] }
    const source: NodeSchema = { type: 'Make', displayName: 'Make', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'record', type: record }] }
    const sink: NodeSchema = { ...source, type: 'Sink', body: [{ kind: 'input', id: 'value', type: { kind: 'wildcard' }, optional: false }] }
    const loaded = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'record-wires', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Root', nextOrdinal: 3, nodes: {
        make: { id: 'make', type: 'Make', values: {} }, sink: { id: 'sink', type: 'Sink', values: {} },
        other: { id: 'other', type: 'Sink', values: {} },
      }, links: {
        direct: { id: 'direct', from: { node: 'make', port: 'record' }, to: { node: 'sink', port: 'value' } },
        first: { id: 'first', from: { node: 'make', port: 'record' }, to: { reroute: 'r0' } },
        middle: { id: 'middle', from: { reroute: 'r0' }, to: { reroute: 'r1' } },
        last: { id: 'last', from: { reroute: 'r1' }, to: { node: 'other', port: 'value' } },
      }, nets: {}, reroutes: { r0: { id: 'r0' }, r1: { id: 'r1' } } } },
      view: { graphs: {} },
    })
    expect(loaded.diagnostics).toEqual([])
    const scene = buildScene({ document: loaded.document!, graphId: 'g0', resolve: (type) => type === 'Make' ? source : sink,
      tokens: defaultTokens, measure, widgetMeasure })
    expect(scene.links.map((link) => [link.id, link.fromType])).toEqual([
      ['direct', record], ['first', record], ['middle', record], ['last', record],
    ])
    const graph = loaded.document!.graphs.g0!
    const document = { ...loaded.document!, graphs: { g0: { ...graph, links: {}, reroutes: {}, boundary: { body: [
      { kind: 'input' as const, id: 'incoming', binds: { kind: 'port' as const, node: asNodeId('sink'), port: asPortId('value') } },
      { kind: 'output' as const, id: 'outgoing', binds: { kind: 'port' as const, node: asNodeId('make'), port: asPortId('record') } },
    ] } } } }
    const bound = { ...sink, body: [{ kind: 'input' as const, id: 'value', type: record, optional: false }] }
    const inside = buildScene({ document, graphId: 'g0', resolve: documentResolver(document, (type) => type === 'Make' ? source : bound),
      tokens: defaultTokens, measure, widgetMeasure })
    expect(inside.links.map((link) => [link.id, link.fromType])).toEqual([
      ['boundary:inputs:incoming', record], ['boundary:outputs:outgoing', record],
    ])

    const subset: TypeExpr = { kind: 'record', name: 'Subset', fields: [
      { id: 'other-seed', name: 'noise', type: { kind: 'concrete', name: 'INT' }, optional: false },
    ] }
    const otherRecord: TypeExpr = { kind: 'record', name: 'Other', fields: [
      ...subset.fields,
      { id: 'strength', name: 'strength', type: { kind: 'concrete', name: 'FLOAT' }, optional: true },
    ] }
    const occurrenceLoad = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'record-occurrences', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 4, nodes: {
          make: { id: 'make', type: 'Make', values: {} }, other: { id: 'other', type: 'Other', values: {} },
          first: { id: 'first', type: '#body', values: {} }, second: { id: 'second', type: '#body', values: {} },
        }, links: {
          start: { id: 'start', from: { node: 'make', port: 'record' }, to: { reroute: 'r0' } },
          middle: { id: 'middle', from: { reroute: 'r0' }, to: { reroute: 'r1' } },
          end: { id: 'end', from: { reroute: 'r1' }, to: { node: 'first', port: 'incoming' } },
          otherLink: { id: 'otherLink', from: { node: 'other', port: 'record' }, to: { node: 'second', port: 'incoming' } },
        }, nets: {}, reroutes: { r0: { id: 'r0' }, r1: { id: 'r1' } } },
        body: { id: 'body', name: 'Body', nextOrdinal: 1,
          nodes: { sink: { id: 'sink', type: 'Sink', values: {} } }, links: {}, nets: {}, reroutes: {},
          boundary: { body: [{ kind: 'input', id: 'incoming', binds: { kind: 'port', node: 'sink', port: 'value' } }] },
        },
      }, view: { graphs: {} },
    })
    expect(occurrenceLoad.diagnostics).toEqual([])
    const occurrences = occurrenceLoad.document!
    const parentRecord = (node: string, current = occurrences, linkId = 'boundary:inputs:incoming') => buildScene({
      document: current, graphId: 'body', tokens: defaultTokens, measure, widgetMeasure,
      resolve: documentResolver(current, (type) => type === 'Make' ? source : type === 'Other'
        ? { ...source, type: 'Other', body: [{ kind: 'output', id: 'record', type: otherRecord }] }
        : { ...sink, body: [{ kind: 'input', id: 'value', type: subset, optional: false }] }),
      occurrence: { owner: { instancePath: [], node: asNodeId(node) }, plannerAvailable: true },
    }).links.find((link) => link.id === linkId)?.fromType
    expect(parentRecord('first')).toEqual(record)
    expect(parentRecord('second')).toEqual(otherRecord)
    const disconnected = { ...occurrences, graphs: { ...occurrences.graphs,
      root: { ...occurrences.graphs.root!, links: {} },
    } }
    expect(parentRecord('first', disconnected)).toEqual(subset)
    const junction: WorkflowDocument = { ...occurrences, graphs: { ...occurrences.graphs,
      body: { ...occurrences.graphs.body!,
        reroutes: { junction: { id: asRerouteId('junction') } },
        links: { feed: { id: asLinkId('feed'), from: { reroute: asRerouteId('junction') },
          to: { node: asNodeId('sink'), port: asPortId('value') } } },
        boundary: boundaryOf([{ id: 'incoming', binds: {
          kind: 'port', node: asNodeId('sink'), port: asPortId('value'), viaReroute: asRerouteId('junction'),
        } }], []),
      },
    } }
    expect(parentRecord('first', junction)).toEqual(record)
    expect(parentRecord('second', junction)).toEqual(otherRecord)
    expect(parentRecord('first', junction, 'feed')).toEqual(record)
    expect(parentRecord('second', junction, 'feed')).toEqual(otherRecord)
    const chain: WorkflowDocument = { ...junction, graphs: { ...junction.graphs,
      body: { ...junction.graphs.body!,
        reroutes: { ...junction.graphs.body!.reroutes, tail: { id: asRerouteId('tail') } },
        links: {
          middle: { id: asLinkId('middle'), from: { reroute: asRerouteId('junction') }, to: { reroute: asRerouteId('tail') } },
          feed: { ...junction.graphs.body!.links.feed!, from: { reroute: asRerouteId('tail') } },
        },
      },
    } }
    expect(parentRecord('first', chain, 'feed')).toEqual(record)
    expect(parentRecord('second', chain, 'feed')).toEqual(otherRecord)
    const locallyDriven: WorkflowDocument = { ...chain, graphs: { ...chain.graphs,
      body: { ...chain.graphs.body!,
        nodes: { ...chain.graphs.body!.nodes, local: { id: asNodeId('local'), type: 'Other', values: {} } },
        links: { ...chain.graphs.body!.links,
          local: { id: asLinkId('local'), from: { node: asNodeId('local'), port: asPortId('record') },
            to: { reroute: asRerouteId('junction') } },
        },
      },
    } }
    expect(parentRecord('first', locallyDriven, 'feed')).toEqual(otherRecord)
  })

  it('keeps mapped Save wires on their real inputs through folding and undo', () => {
    const schema: NodeSchema = {
      type: 'Save', displayName: 'Save', category: 'test', source: 'v3', isOutputNode: true,
      body: [
        { kind: 'input', id: 'destination', optional: true, type: { kind: 'concrete', name: 'MOUNT' } },
        { kind: 'input', id: 'filename', optional: false, type: { kind: 'concrete', name: 'STRING' } },
        { kind: 'editor', id: 'save', widget: { widgetType: 'SAVE_TARGET', options: {}, writes: { mount: 'destination', name: 'filename' } } },
      ],
    }
    const source: NodeSchema = { ...schema, type: 'Source', body: [
      { kind: 'output', id: 'disk', type: { kind: 'concrete', name: 'MOUNT' } },
      { kind: 'output', id: 'path', type: { kind: 'concrete', name: 'STRING' } },
    ] }
    const loaded = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'mapped-save', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Save', nextOrdinal: 3, nodes: {
        save: { id: 'save', type: 'Save', values: { destination: 'archive', filename: 'portraits/final' } },
        source: { id: 'source', type: 'Source', values: {} },
      }, links: {
        mount: { id: 'mount', from: { node: 'source', port: 'disk' }, to: { node: 'save', port: 'destination' } },
        name: { id: 'name', from: { node: 'source', port: 'path' }, to: { node: 'save', port: 'filename' } },
      }, nets: {}, reroutes: {} } },
      view: { graphs: { g0: { nodes: { save: { position: { x: 400, y: 0 } }, source: { position: { x: 0, y: 0 } } } } } },
    })
    const session = createLocalSession(loaded.document!, coreCommandRegistry())
    const scene = () => buildScene({ document: session.doc, graphId: 'g0', resolve: (type) => type === 'Save' ? schema : source,
      tokens: defaultTokens, measure, widgetMeasure: () => ({ viewId: 'core.saveTarget', rows: 1 }) })
    const folded = scene()
    const pins = folded.nodes.find((node) => node.id === 'save')!.layout.pins
    expect(pins.map((pin) => pin.portId)).toEqual(['destination', 'filename'])
    expect(pins[1]!.y - pins[0]!.y).toBe(7)
    const graph = session.doc.graphs.g0
    expect(session.dispatch({ command: 'view.setEditorUnfolded', params: { graphId: 'g0', nodeId: 'save', valueKey: 'save', unfolded: true } }).ok).toBe(true)
    const open = scene()
    expect(open.links.map((link) => link.id)).toEqual(folded.links.map((link) => link.id))
    expect(open.nodes.find((node) => node.id === 'save')!.layout.pins.map((pin) => pin.portId)).toEqual(['destination', 'filename'])
    expect(session.doc.graphs.g0).toEqual(graph)
    expect(session.undo()).toBe(true)
    expect(scene()).toEqual(folded)
  })

  it('keeps one saved preview height as switches add rows, including after reopening and resizing', () => {
    const schema: NodeSchema = {
      type: 'Video', displayName: 'Video', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'choice', id: 'frames', default: 'off', required: true, shared: [], options: [
          { key: 'off', rows: [] },
          { key: 'on', rows: ['start', 'length', 'step'].map((id) => ({ kind: 'input', id,
            type: { kind: 'concrete', name: 'INT' }, optional: false, widget: { widgetType: 'INT', options: {} } })) },
        ] },
        { kind: 'output', id: 'video', type: { kind: 'concrete', name: 'VIDEO' }, preview: true },
      ],
    }
    const doc = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'preview-height', root: 'root',
      graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
        nodes: { video: { id: 'video', type: 'Video', values: {} } } } },
      view: { graphs: { root: { nodes: { video: { position: { x: 0, y: 0 } } } } } },
    }).document!
    let session = createLocalSession(doc, coreCommandRegistry())
    const layout = () => CanvasRenderer.sceneWithBodyRegions(buildScene({ document: session.doc, graphId: 'root',
      resolve: () => schema, tokens: defaultTokens, measure, widgetMeasure }), undefined, defaultTokens,
      { video: { kind: 'video', src: 'clip.webm', width: 640, height: 360 } }).nodes[0]!.layout
    const natural = layout()
    expect(session.dispatch({ command: 'view.setNodeSize', params: { graphId: 'root', nodeId: 'video',
      size: { width: 460, height: natural.height - natural.preview!.height + 273 }, previewHeight: 273 } }).ok).toBe(true)
    const off = layout()
    const toggle = (option: string) => expect(session.dispatch({ command: 'dynamic.selectOption',
      params: { graphId: 'root', nodeId: 'video', construct: 'frames', option } }).ok).toBe(true)
    expect(off.preview!.height).toBe(273)
    toggle('on')
    const on = layout()
    expect(on.preview!.height).toBe(273)
    expect(on.height).toBeGreaterThan(off.height)
    session = createLocalSession(loadDocument(JSON.parse(JSON.stringify(session.doc))).document!, coreCommandRegistry())
    expect(layout().preview!.height).toBe(273)
    expect(session.dispatch({ command: 'view.setNodeSize', params: { graphId: 'root', nodeId: 'video',
      size: { width: 460, height: on.height + 41 }, previewHeight: 314 } }).ok).toBe(true)
    toggle('off')
    expect(layout().preview!.height).toBe(314)
    expect(layout().height).toBe(off.height + 41)
    expect(session.undo()).toBe(true)
    expect(layout().preview!.height).toBe(314)
    expect(session.undo()).toBe(true)
    expect(layout().preview!.height).toBe(273)
    expect(session.dispatch({ command: 'view.setPreviewFolded', params: { graphId: 'root', nodeId: 'video', folded: true } }).ok).toBe(true)
    toggle('off')
    expect(layout().preview!.compact).toBe(true)
    expect(session.dispatch({ command: 'view.setPreviewFolded', params: { graphId: 'root', nodeId: 'video', folded: false } }).ok).toBe(true)
    expect(layout().preview!.height).toBe(273)
    expect(layout().height).toBe(off.height)
    expect(session.dispatch({ command: 'view.setNodeCollapsed', params: { graphId: 'root', nodeIds: ['video'], collapsed: true } }).ok).toBe(true)
    toggle('on')
    expect(session.dispatch({ command: 'view.setNodeCollapsed', params: { graphId: 'root', nodeIds: ['video'], collapsed: false } }).ok).toBe(true)
    expect(layout().preview!.height).toBe(273)
    expect(layout().height).toBe(on.height)
  })

  it('gives folded editors, sections and field lines their height back through one-step undo and redo, sized or not', async () => {
    const base = loadDocument(readJson('fixtures/workflows/exec-basic.json')).document as WorkflowDocument
    const editorViews = [
      ['CURVE', 'core.curve', 3], ['WEBCAM', 'core.webcam', 1],
      ['AUDIO_RECORD', 'core.audioRecord', 1], ['LOAD_3D', 'core.load3d', 1],
      ['CAMERA_ANGLE', 'core.cameraAngle', 1], ['COMPARE_IMAGES', 'core.imageCompare', 1],
    ] as const
    for (const kind of ['local', 'shared']) for (const sized of [false, true]) for (const startsOpen of [false, true]) {
      const schema: NodeSchema = {
        type: 'Fold heights', displayName: 'Fold heights', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'section', id: 'outer', rows: [
          ...editorViews.map(([widgetType], index) => ({
            kind: 'input' as const, id: `editor${index}`, optional: false, type: { kind: 'concrete' as const, name: widgetType },
            widget: { widgetType, options: { unfolded: startsOpen } },
          })),
          { kind: 'section', id: 'inner', collapsedByDefault: startsOpen, rows: [{
            kind: 'input', id: 'tail', optional: false, type: { kind: 'concrete', name: 'INT' },
            widget: { widgetType: 'INT', options: {} },
          }] },
          { kind: 'group', id: 'extras', keys: { kind: 'named', names: ['first', 'second'] }, grows: 'button', minMembers: 0,
            value: { kind: 'input', id: 'value', optional: false, type: { kind: 'concrete', name: 'INT' }, widget: { widgetType: 'INT', options: {} } } },
          { kind: 'row', rows: ['first', 'last'].map((id) => ({ kind: 'input', id, optional: false,
            type: { kind: 'concrete', name: 'INT' }, widget: { widgetType: 'INT', options: {} } })) },
        ] }],
      }
      const graph = base.graphs.g0!
      const document = {
        ...base, graphs: { ...base.graphs, g0: { ...graph, nodes: {
          n0: { ...graph.nodes.n0!, type: schema.type, values: {}, dynamic: { extras: { members: ['first', 'second'] } } },
        }, links: {} } },
        view: { ...base.view, graphs: { g0: { nodes: { n0: { position: { x: 100, y: 100 } } } } } },
      } as WorkflowDocument
      const layoutFor = (doc: WorkflowDocument) => buildScene({
        document: doc, graphId: 'g0', resolve: () => schema, tokens: defaultTokens, measure,
        widgetMeasure: (spec) => {
          const editor = editorViews.find(([type]) => type === spec.widgetType)
          return editor ? { viewId: editor[1], rows: editor[2] } : { viewId: 'core.number', rows: 1 }
        },
      }).nodes[0]!.layout
      const options = { nodeHeightFor: (doc: WorkflowDocument) => layoutFor(doc).minHeight }
      let receive: Parameters<Parameters<typeof connectSharedSession>[0]['onEvent']>[0] = () => {}
      const session = kind === 'local' ? createLocalSession(document, coreCommandRegistry(), options)
        : await connectSharedSession({
          sessionId: 'fold-heights',
          fetchSnapshot: async () => ({ revision: 0, document }), fetchOps: async () => ({ kind: 'ops', ops: [] }),
          postOp: () => new Promise(() => {}), putSnapshot: async () => ({ kind: 'ok' }),
          sendPresence: () => {}, onEvent: (listener) => { receive = listener; return () => {} }, close: () => {},
        }, coreCommandRegistry(), { ...options, actorId: 'fold-heights' })
      const scene = () => layoutFor(session.doc)
      const natural = scene()
      const storedSize = { width: 473, height: natural.height + 73 }
      if (sized) expect(session.dispatch({ command: 'view.setNodeSize', params: { graphId: 'g0', nodeId: 'n0', size: storedSize } }).ok).toBe(true)
      const checkFold = (command: string, params: Record<string, string | boolean>) => {
        const beforeDoc = session.doc
        const before = scene()
        expect(session.dispatch({ command, params: { graphId: 'g0', nodeId: 'n0', ...params } }).ok).toBe(true)
        const afterDoc = session.doc
        const after = scene()
        const delta = after.minHeight - before.minHeight
        expect(delta).not.toBe(0)
        expect(after.height - before.height).toBe(delta)
        expect(session.doc.view.graphs.g0!.nodes.n0!.size).toEqual(sized
          ? { width: storedSize.width, height: storedSize.height + after.minHeight - natural.minHeight }
          : undefined)
        expect(session.undo()).toBe(true)
        expect(session.doc).toEqual(beforeDoc)
        expect(scene()).toEqual(before)
        expect(session.redo()).toBe(true)
        expect(session.doc).toEqual(afterDoc)
        expect(scene()).toEqual(after)
      }
      for (const [index] of editorViews.entries()) {
        checkFold('view.setEditorUnfolded', { valueKey: `editor${index}`, unfolded: !startsOpen })
        checkFold('view.setEditorUnfolded', { valueKey: `editor${index}`, unfolded: startsOpen })
      }
      if (!startsOpen) checkFold('view.setEditorUnfolded', { valueKey: 'editor3', unfolded: true })
      for (const section of ['placement', 'animation']) {
        checkFold('view.setSectionCollapsed', { sectionId: `editor3.${section}`, collapsed: false })
        checkFold('view.setSectionCollapsed', { sectionId: `editor3.${section}`, collapsed: true })
      }
      if (!startsOpen) checkFold('view.setEditorUnfolded', { valueKey: 'editor3', unfolded: false })
      checkFold('view.setSectionCollapsed', { sectionId: 'inner', collapsed: !startsOpen })
      checkFold('view.setSectionCollapsed', { sectionId: 'inner', collapsed: startsOpen })
      checkFold('view.setSectionCollapsed', { sectionId: 'group:extras', collapsed: true })
      checkFold('view.setSectionCollapsed', { sectionId: 'group:extras', collapsed: false })
      checkFold('view.setLineFolded', { lineKey: 'first', folded: false })
      checkFold('view.setLineFolded', { lineKey: 'first', folded: true })
      checkFold('view.setSectionCollapsed', { sectionId: 'outer', collapsed: true })
      checkFold('view.setSectionCollapsed', { sectionId: 'outer', collapsed: false })
      const openHeight = scene().height
      checkFold('view.setSectionCollapsed', { sectionId: 'outer', collapsed: true })
      const foldedHeight = scene().height
      const foldedSize = session.doc.view.graphs.g0!.nodes.n0!.size
      if (kind === 'shared') {
        receive({ kind: 'op', op: {
          opId: 'peer#1', actorId: 'peer', baseRevision: 0, revision: 1, timestamp: 1,
          patch: [{ op: 'replace', path: ['view', 'graphs', 'g0', 'nodes', 'n0', 'position'], value: { x: 111, y: 222 } }],
        } })
        expect(session.doc.view.graphs.g0!.nodes.n0!.position).toEqual({ x: 111, y: 222 })
        expect(scene().height).toBe(foldedHeight)
        expect(session.doc.view.graphs.g0!.nodes.n0!.size).toEqual(foldedSize)
        expect(session.undo()).toBe(true)
        expect(scene().height).toBe(openHeight)
        expect(session.redo()).toBe(true)
        expect(scene().height).toBe(foldedHeight)
      }
      if (sized) {
        storedSize.height += 41
        expect(session.dispatch({ command: 'view.setNodeSize', params: {
          graphId: 'g0', nodeId: 'n0', size: { width: storedSize.width, height: foldedHeight + 41 },
        } }).ok).toBe(true)
        checkFold('view.setSectionCollapsed', { sectionId: 'outer', collapsed: false })
        expect(scene().height).toBe(openHeight + 41)
        checkFold('view.setSectionCollapsed', { sectionId: 'outer', collapsed: true })
      }
      if ('close' in session && typeof session.close === 'function') session.close()
    }
  })

  it('lists an automatic value that cannot be worked out as a warning on its field, until a value is fixed', () => {
    const base = loadDocument(readJson('fixtures/workflows/exec-basic.json')).document as WorkflowDocument
    const automatic = (type: string): NodeSchema | undefined => {
      const schema = schemas.get(type)
      if (type !== 'EmptyImage' || schema === undefined) return schema
      return { ...schema, body: schema.body.map((row) => row.kind !== 'input' ? row
        : row.id === 'batch_size' ? { ...row, automatic: { formula: 'width / 0' } }
        : row.id === 'color' ? { ...row, automatic: { formula: 'width' } } : row) }
    }
    const sceneWith = (values: Record<string, Json>) => {
      const graph = base.graphs.g0!
      const doc = { ...base, graphs: { ...base.graphs, g0: { ...graph, nodes: { ...graph.nodes, n0: { ...graph.nodes.n0!, values } } } } }
      return buildScene({ document: doc, graphId: 'g0', resolve: documentResolver(doc, automatic), tokens: defaultTokens, measure, widgetMeasure })
    }
    const warnings = (scene: Scene) => scene.diagnostics.filter((d) => d.code === 'automatic.default')
    const failing = warnings(sceneWith({ width: 64, height: 64 }))
    expect(failing).toHaveLength(1)
    expect(failing[0]!.severity).toBe('warning')
    expect(failing[0]!.anchor).toEqual({ port: { node: 'n0', port: 'batch_size' } })
    expect(failing[0]!.message).toBe('Could not work out batch size. Using the default, 1.')
    expect(warnings(sceneWith({ width: 64, height: 64, batch_size: 2 }))).toHaveLength(0)
  })

  it('lists removed and retyped record selections on their fields until explicitly reselected', () => {
    const integer: TypeExpr = { kind: 'concrete', name: 'INT' }
    const text: TypeExpr = { kind: 'concrete', name: 'STRING' }
    const selected = (type: string) => JSON.stringify({ path: ['seed-id'], name: 'seed', type: { kind: 'concrete', types: [type] } })
    const saved = selected('INT')
    const document = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'record-warnings', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nextOrdinal: 3, links: {}, nets: {}, reroutes: {}, nodes: {
        read: { id: 'read', type: 'Read', values: { field: saved } },
        change: { id: 'change', type: 'Change', values: { field: saved } },
      } } }, view: { graphs: { g0: { nodes: {} } } },
    }).document!
    const sceneWith = (fields: Extract<TypeExpr, { kind: 'record' }>['fields'], selection = saved, wired: boolean | 'rerouted' = false) => {
      const record: TypeExpr = { kind: 'record', name: 'settings', fields }
      const schema = (type: string): NodeSchema => ({
        type, displayName: type, category: 'Records', source: 'v3', isOutputNode: false,
        body: [
          { kind: 'input', id: 'record', type: record, optional: false },
          { kind: 'input', id: 'field', type: text, optional: false },
          ...(type === 'Read' ? [] : [{ kind: 'input' as const, id: 'value', optional: false,
            type: { kind: 'record_field' as const, input: 'record', index: 'field' } }]),
          { kind: 'output', id: type === 'Read' ? 'value' : 'record', type: type === 'Read'
            ? { kind: 'record_field', input: 'record', index: 'field' } : record },
        ],
      })
      const graph = document.graphs.g0!
      const current = { ...document, graphs: { g0: { ...graph, nodes: Object.fromEntries(Object.entries(graph.nodes)
        .map(([id, node]) => [id, { ...node, values: { field: selection } }])),
        reroutes: wired === 'rerouted' ? { r: { id: asRerouteId('r') } } : {},
        links: wired === 'rerouted' ? {
          read: { id: asLinkId('read'), from: { node: asNodeId('read'), port: asPortId('value') }, to: { reroute: asRerouteId('r') } },
          tail: { id: asLinkId('tail'), from: { reroute: asRerouteId('r') }, to: { node: asNodeId('change'), port: asPortId('value') } },
        } : wired ? { read: { id: asLinkId('read'), from: { node: asNodeId('read'), port: asPortId('value') },
          to: { node: asNodeId('change'), port: asPortId('value') } } } : {},
      } } }
      return buildScene({ document: current, graphId: 'g0', resolve: schema, tokens: defaultTokens, measure, widgetMeasure })
    }
    const warnings = (scene: Scene) => scene.diagnostics.filter((diagnostic) => diagnostic.code === 'record-field-removed')
    const normal = sceneWith([{ id: 'seed-id', name: 'noise', type: integer, optional: false }])
    expect(warnings(normal)).toEqual([])
    const valueEditor = (scene: Scene) => scene.nodes.find((node) => node.id === 'change')?.layout.rows
      .find((row) => row.kind === 'widget' && row.inputId === 'value')
    expect(valueEditor(normal)).toMatchObject({ kind: 'widget', type: integer })
    for (const name of ['FLOAT', 'BOOLEAN']) {
      const type: TypeExpr = { kind: 'concrete', name }
      expect(valueEditor(sceneWith([{ id: 'seed-id', name: 'seed', type, optional: false }], selected(name))))
        .toMatchObject({ kind: 'widget', type })
    }
    expect(valueEditor(sceneWith([{ id: 'seed-id', name: 'seed', type: { kind: 'concrete', name: 'IMAGE' }, optional: false }], selected('IMAGE'))))
      .toBeUndefined()
    const removed = warnings(sceneWith([{ id: 'different-id', name: 'seed', type: text, optional: false }]))
    expect(removed.map((diagnostic) => [diagnostic.severity, diagnostic.message, diagnostic.anchor?.port]))
      .toEqual(['read', 'change'].map((node) => ['warning', 'Record field "seed" was removed.', { node, port: 'field' }]))
    const retyped = [{ id: 'seed-id', name: 'seed', type: text, optional: false }]
    expect(warnings(sceneWith(retyped)).map((diagnostic) => diagnostic.message))
      .toEqual(['Record field "seed" changed from INT to STRING.', 'Record field "seed" changed from INT to STRING.'])
    expect(warnings(sceneWith(retyped, selected('STRING')))).toEqual([])
    const output = (scene: Scene) => scene.nodes.find((node) => node.id === 'read')?.layout.pins
      .find((pin) => pin.direction === 'out' && pin.widgetTap !== true && pin.portId === 'value')
    expect(output(sceneWith([]))).toBeUndefined()
    expect(output(sceneWith(retyped))).toBeUndefined()
    for (const fields of [[], retyped]) {
      for (const wired of [true, 'rerouted'] as const) {
        const retained = sceneWith(fields, saved, wired)
        expect(valueEditor(retained)).toMatchObject({ optional: true })
        expect(output(retained)).toMatchObject({ type: integer, inactive: true, maybeAbsent: true })
        expect(output(retained)?.kept).toContain('seed')
        for (const link of retained.links) expect(link).toMatchObject({ dimmed: true, maybeAbsent: true })
        const read = retained.nodes.find((node) => node.id === 'read')!
        expect(hitTestPin(retained, read.x + read.layout.width, read.y + output(retained)!.y)).toBeUndefined()
        expect(retained.nodes.find((node) => node.id === 'change')?.layout.pins
          .find((pin) => pin.direction === 'out' && pin.widgetTap !== true && pin.portId === 'record')?.kept).toBeUndefined()
      }
    }
    const reselected = sceneWith(retyped, selected('STRING'), true)
    expect(valueEditor(reselected)).toMatchObject({ kind: 'widget', type: text })
    expect(output(reselected)).toMatchObject({ type: text })
    expect(output(reselected)?.kept).toBeUndefined()
    expect(reselected.links.find((link) => link.id === 'read')?.dimmed).toBeUndefined()
    expect(document.graphs.g0!.nodes.read!.values.field).toBe(saved)
  })

  it('selects nested record fields one level at a time through one saved value and undo', () => {
    const atom = { kind: 'concrete', types: ['INT'] }
    const inner = { kind: 'record', types: ['pack.settings'], fields: [
      { id: 'seed-id', name: 'seed', type: atom, optional: false },
      { id: 'other-id', name: 'other', type: atom, optional: false },
    ] }
    const selected = (path: string[], name: string, type: unknown) => JSON.stringify({ path, name, type })
    const whole = selected(['settings-id'], 'settings', inner)
    const seed = selected(['settings-id', 'seed-id'], 'settings / seed', atom)
    const other = selected(['settings-id', 'other-id'], 'settings / other', atom)
    const parsed = parseDinksterSchema('Read', { body: [
      { kind: 'input', id: 'record', required: true, type: { kind: 'record', types: ['pack.bundle'], fields: [
        { id: 'settings-id', name: 'settings', type: inner, optional: false },
        { id: 'number-id', name: 'number', type: atom, optional: false },
      ] } },
      { kind: 'input', id: 'field', pin: false, type: { kind: 'concrete', types: ['COMBO'] }, default: JSON.stringify(['settings-id']),
        widget: { type: 'COMBO', options: [
          { value: whole, label: 'settings' }, { value: seed, label: 'settings / seed' },
          { value: other, label: 'settings / other' },
          { value: selected(['number-id'], 'number', atom), label: 'number' },
        ] } },
      { kind: 'output', id: 'value', type: { kind: 'record_field', input: 'record', index: 'field' } },
    ] } as never)
    expect(parsed.diagnostics).toEqual([])
    const document = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'nested-picker', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nextOrdinal: 2, links: {}, nets: {}, reroutes: {},
        nodes: { read: { id: 'read', type: 'Read', values: { field: whole } } } } }, view: { graphs: {} },
    }).document!
    const session = createLocalSession(document, coreCommandRegistry())
    let schema = parsed.schema!
    const scene = () => buildScene({ document: session.doc, graphId: 'g0', resolve: () => schema,
      tokens: defaultTokens, measure, widgetMeasure: () => ({ viewId: 'core.select', rows: 1 }) })
    const rows = () => scene().nodes[0]!.layout.rows.filter((row) => row.kind === 'widget')
    const start = rows()
    expect(start).toHaveLength(2)
    expect(start.map((row) => row.label)).toEqual(['field', ''])
    expect(start.map((row) => row.name)).toEqual(['Field of record', 'Field of settings'])
    expect(new Set(start.map((row) => row.valueKey)).size).toBe(2)
    expect(start.map((row) => row.familyOwner?.valueKey)).toEqual(['field', 'field'])
    expect(normalizedComboOptions(start[0]!.spec).map((option) => option.label)).toEqual(['settings', 'number'])
    expect(formatWidgetValue(effectiveWidgetDefault(start[0]!.spec), start[0]!.spec)).toBe('settings')
    expect(normalizedComboOptions(start[1]!.spec).map((option) => option.label).slice(1)).toEqual(['seed', 'other'])
    expect(start[1]!.derivedValue).toBe(whole)
    const choose = (value: Json) => session.dispatch({ command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'read', inputId: 'field', value,
    } })
    expect(choose(other).ok).toBe(true)
    expect(rows()[1]!.derivedValue).toBe(other)
    expect(scene().nodes[0]!.elaborated!.items.find((item) => item.kind === 'output')!.spec.type)
      .toEqual({ kind: 'concrete', name: 'INT' })
    expect(session.doc.graphs.g0!.nodes.read!.values).toEqual({ field: other })
    expect(session.undo()).toBe(true)
    expect(rows()[1]!.derivedValue).toBe(whole)
    expect(session.redo()).toBe(true)
    expect(rows()[1]!.derivedValue).toBe(other)
    expect(choose(whole).ok).toBe(true)
    expect(scene().nodes[0]!.elaborated!.items.find((item) => item.kind === 'output')!.spec.type.kind).toBe('record')
    expect(choose(selected(['number-id'], 'number', atom)).ok).toBe(true)
    expect(rows()).toHaveLength(1)
    expect(choose(seed).ok).toBe(true)
    const changeField = (depth: 'parent' | 'child', remove: boolean) => {
      schema = { ...parsed.schema!, body: parsed.schema!.body.map((item) => {
        if (item.kind !== 'input' || item.id !== 'record' || item.type.kind !== 'record') return item
        return { ...item, type: { ...item.type, fields: item.type.fields.flatMap((field) => {
          if (field.id !== 'settings-id') return [field]
          if (depth === 'parent') return remove ? [] : [{ ...field, type: { kind: 'concrete', name: 'STRING' } }]
          if (field.type.kind !== 'record') return [field]
          return [{ ...field, type: { ...field.type, fields: field.type.fields.flatMap((child) =>
            child.id !== 'seed-id' ? [child] : remove ? [] : [{ ...child, type: { kind: 'concrete', name: 'STRING' } }]) } }]
        }) } }
      }) }
    }
    for (const depth of ['child', 'parent'] as const) {
      for (const remove of [true, false]) {
        changeField(depth, remove)
        const row = rows().at(-1)!
        expect(rows()).toHaveLength(depth === 'parent' ? 1 : 2)
        expect(row.derivedValue).toBe(seed)
        expect(normalizedComboOptions(row.spec).find((option) => option.value === seed)?.label)
          .toBe(depth === 'parent' ? 'settings / seed (removed)' : 'seed (removed)')
        const warnings = scene().diagnostics.filter((diagnostic) => diagnostic.code === 'record-field-removed')
        expect(warnings).toHaveLength(1)
        expect(warnings[0]!.refs?.[0]?.valueKey).toBe(depth === 'parent' ? 'field' : '$record/field/1')
        expect(session.doc.graphs.g0!.nodes.read!.values).toEqual({ field: seed })
      }
    }
    const emptyParsed = parseDinksterSchema('Read', { body: [
      { kind: 'input', id: 'record', required: true, type: { kind: 'record', types: ['pack.bundle'], fields: [] } },
      { kind: 'input', id: 'field', pin: false, type: { kind: 'concrete', types: ['COMBO'] }, default: '[]', widget: { type: 'COMBO' } },
      { kind: 'output', id: 'value', type: { kind: 'record_field', input: 'record', index: 'field' } },
    ] } as never)
    expect(emptyParsed.diagnostics).toEqual([])
    const emptyBody = emptyParsed.schema!.body
    schema = { ...parsed.schema!, body: emptyBody }
    expect(rows()).toHaveLength(1)
    expect(rows()[0]!.disabled).not.toBe(true)
    expect(normalizedComboOptions(rows()[0]!.spec).find((option) => option.value === seed)?.label).toBe('settings / seed (removed)')
    expect(choose('[]').ok).toBe(true)
    const emptyRow = rows()[0]!
    expect(rows()).toHaveLength(1)
    expect(emptyRow.label).toBe('field')
    expect(emptyRow.disabled).toBe(true)
    expect(emptyRow.inert).toBe(true)
    expect(emptyRow.disabledReason).toBeUndefined()
    expect(emptyRow.derivedValue).toBe('')
    expect(emptyRow.spec.options['placeholder']).toBe('No fields')
    expect(normalizedComboOptions(emptyRow.spec)).toEqual([])
    expect(scene().diagnostics).toEqual([])
    const emptyOutput = scene().nodes[0]!.layout.pins.find((pin) => pin.direction === 'out' && pin.portId === 'value')
    expect(emptyOutput).toBeDefined()
    expect(emptyOutput!.type).toEqual({ kind: 'wildcard' })
    expect(emptyOutput!.kept).toBeUndefined()
    const oldField: TypeExpr = { kind: 'record_field', input: 'oldRecord', index: 'oldField' }
    const freshField: TypeExpr = { kind: 'record_field', input: 'record', index: 'field' }
    for (const elements of [[oldField, freshField], [freshField, oldField]]) {
      schema = { ...schema, body: [
        ...emptyBody.filter((item) => item.kind !== 'output'),
        { kind: 'input', id: 'oldRecord', type: { kind: 'record', name: 'pack.old', fields: [] }, optional: false },
        { kind: 'input', id: 'oldField', type: { kind: 'concrete', name: 'COMBO' }, optional: false,
          widget: { widgetType: 'COMBO', options: {}, default: seed } },
        { kind: 'output', id: 'value', type: { kind: 'tuple', elements } },
      ] }
      const output = scene().nodes[0]!.elaborated!.items.find((item) => item.kind === 'output')!
      expect(output.kind === 'output' && output.kept).toContain('was removed')
      expect(output.spec.hidden).toBe(true)
    }
    schema = { ...schema, body: [...emptyBody, { kind: 'input', id: 'replacement', optional: false,
      type: { kind: 'record_field', input: 'record', index: 'field' } }] }
    const replacement = scene().nodes[0]!.elaborated!.items.find((item) => item.kind === 'input' && item.spec.id === 'replacement')!
    expect(replacement.kind === 'input' && replacement.spec.optional).toBe(true)
    schema = parsed.schema!
    expect(rows()[0]!.disabled).not.toBe(true)
    expect(rows()[0]!.inert).not.toBe(true)
    expect(scene().diagnostics).toEqual([])
    expect(rows()).toHaveLength(1)
    expect(normalizedComboOptions(rows()[0]!.spec).find((option) => option.value === '[]')?.label).toBe('number')
    const promoted = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'promoted-picker', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, nodes: {
          first: { id: 'first', type: '#body', values: { choice: seed } },
          second: { id: 'second', type: '#body', values: { choice: whole } },
        } },
        body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
          nodes: { read: { id: 'read', type: 'Read', values: { field: whole } } },
          boundary: { body: [{ kind: 'input', id: 'choice', promoted: true,
            binds: { kind: 'port', node: 'read', port: 'field' } }] },
        },
      }, view: { graphs: {} },
    })
    expect(promoted.diagnostics).toEqual([])
    const promotedSession = createLocalSession(promoted.document!, coreCommandRegistry())
    const promotedScene = (owner?: string) => buildScene({ document: promotedSession.doc,
      graphId: owner === undefined ? 'root' : 'body',
      resolve: documentResolver(promotedSession.doc, (type) => type === 'Read' ? parsed.schema : undefined),
      tokens: defaultTokens, measure, widgetMeasure: () => ({ viewId: 'core.select', rows: 1 }),
      ...(owner === undefined ? {} : { occurrence: {
        owner: { instancePath: [], node: asNodeId(owner) }, plannerAvailable: true,
      } }),
    })
    for (const [id, value] of [['first', seed], ['second', whole]] as const) {
      const outer = promotedScene().nodes.find((node) => node.id === id)!
      const outerRows = outer.layout.rows.filter((row) => row.kind === 'widget')
      expect(outerRows).toHaveLength(2)
      expect(outerRows[1]!.derivedValue).toBe(value)
      expect(outerRows.map((row) => row.familyOwner?.valueKey)).toEqual(['choice', 'choice'])
      const panel = promotedScene(id).boundaryNodes.find((node) => node.side === 'inputs')!
      const fields = panel.layout.rows.filter((row) => row.kind === 'widget')
      expect(fields).toHaveLength(2)
      expect(fields[1]!.derivedValue).toBe(value)
      expect(fields.map((row) => row.familyOwner)).toEqual(fields.map(() => ({
        graphId: 'root', nodeId: id, construct: 'choice', valueKey: 'choice',
      })))
    }
    const panelRow = promotedScene('first').boundaryNodes.find((node) => node.side === 'inputs')!
      .layout.rows.filter((row) => row.kind === 'widget')[1]!
    const owner = panelRow.familyOwner!
    expect(promotedSession.dispatch({ command: 'node.setValue', params: {
      graphId: owner.graphId, nodeId: owner.nodeId, inputId: owner.valueKey!, value: other,
    } }).ok).toBe(true)
    expect(promotedSession.doc.graphs.root!.nodes.first!.values).toEqual({ choice: other })
    expect(promotedSession.doc.graphs.root!.nodes.second!.values).toEqual({ choice: whole })
    expect(promotedSession.doc.graphs.body!.nodes.read!.values).toEqual({ field: whole })
    expect(promotedSession.undo()).toBe(true)
    expect(promotedSession.doc.graphs.root!.nodes.first!.values).toEqual({ choice: seed })
  })

  it('keeps numeric edit scenes equal to a fresh build and declines value-dependent presentation', () => {
    const previous = loadDocument(readJson('fixtures/workflows/exec-basic.json')).document as WorkflowDocument
    const graph = previous.graphs.g0!
    const old = graph.nodes.n0!
    const current = { ...previous, graphs: { ...previous.graphs, g0: { ...graph, nodes: {
      ...graph.nodes, n0: { ...old, values: { ...old.values, width: 137 } },
    } } } } as WorkflowDocument
    const resolve = (type: string) => schemas.get(type)
    const input = { graphId: 'g0', resolve, tokens: defaultTokens, measure, widgetMeasure }
    const before = buildScene({ ...input, document: previous })
    const updated = updateSceneNodeValues(before, previous, current, 'g0', resolve)
    expect(updated).toBeDefined()
    expect(updated).toEqual(buildScene({ ...input, document: current }))
    expect(updated!.nodes[1]).toBe(before.nodes[1])
    expect(updated!.nodes[0]!.layout).toBe(before.nodes[0]!.layout)
    const oldSchema = resolve(old.type)!
    const changedSchema = { ...oldSchema, body: [{ kind: 'section' as const, id: 'shown', visible: { formula: 'width > 100' }, rows: oldSchema.body }] }
    expect(updateSceneNodeValues(before, previous, current, 'g0', (type) => type === old.type ? changedSchema : resolve(type))).toBeUndefined()
    const deleted = { ...current, graphs: { ...current.graphs, g0: { ...current.graphs.g0!, nodes: {
      ...graph.nodes, n0: { ...old, values: {} },
    } } } } as WorkflowDocument
    expect(updateSceneNodeValues(before, previous, deleted, 'g0', resolve)).toBeUndefined()
  })

  it('reuses semantic layout while reprojecting node position geometry', () => {
    const previous = loadDocument(readJson('fixtures/workflows/exec-basic.json')).document as WorkflowDocument
    const previousGraph = previous.view.graphs.g0!
    const current = {
      ...previous,
      view: {
        ...previous.view,
        graphs: {
          ...previous.view.graphs,
          g0: {
            ...previousGraph,
            nodes: {
              ...previousGraph.nodes,
              n0: { ...previousGraph.nodes.n0, position: { x: 137, y: 251 } },
            },
          },
        },
      },
    } as WorkflowDocument
    const resolve = documentResolver(previous, (type) => schemas.get(type))
    const input = { graphId: 'g0', resolve, tokens: defaultTokens, measure, widgetMeasure }
    const before = buildScene({ ...input, document: previous })
    const updated = updateSceneNodePositions(before, previous, current, 'g0')
    const rebuilt = buildScene({ ...input, document: current })

    expect(updated).toEqual(rebuilt)
    expect(updated!.nodes.find((node) => node.id === 'n0')!.layout)
      .toBe(before.nodes.find((node) => node.id === 'n0')!.layout)
    expect(updated!.links[0]).toMatchObject({
      x1: rebuilt.links[0]!.x1,
      y1: rebuilt.links[0]!.y1,
      x2: rebuilt.links[0]!.x2,
      y2: rebuilt.links[0]!.y2,
    })

    const withStubs = {
      ...before,
      netStubs: [
        {
          id: 'offset', netId: 'net', name: 'net', role: 'source' as const, nodeId: 'n0', portId: 'out0',
          pinX: 10, pinY: 20, x: 30, y: 40, width: 50, height: 18,
        },
        {
          id: 'absolute', netId: 'net', name: 'net', role: 'source' as const, nodeId: 'n0', portId: 'out0',
          pinX: 10, pinY: 20, x: 30, y: 40, width: 50, height: 18, authoredAbsolute: true as const,
        },
      ],
    }
    const updatedStubs = updateSceneNodePositions(withStubs, previous, current, 'g0')!.netStubs
    expect(updatedStubs[0]).toMatchObject({ pinX: 67, pinY: 151, x: 87, y: 171 })
    expect(updatedStubs[1]).toMatchObject({ pinX: 67, pinY: 151, x: 30, y: 40 })

    const grouped = { ...previous, view: { ...previous.view, graphs: { ...previous.view.graphs, g0: {
      ...previousGraph, groups: { region: { id: 'region', title: 'Region', bounds: { x: 100, y: 200, width: 600, height: 900 } } },
    } } } } as WorkflowDocument
    const joined = { ...grouped, view: { ...grouped.view, graphs: { ...grouped.view.graphs, g0: {
      ...grouped.view.graphs.g0!, nodes: current.view.graphs.g0!.nodes,
      groupMembership: { nodes: { n0: 'region' }, reroutes: {}, groups: {}, boundary: {} },
    } } } } as WorkflowDocument
    const groupedScene = buildScene({ ...input, document: grouped })
    const joinedScene = updateSceneNodePositions(groupedScene, grouped, joined, 'g0')
    expect(joinedScene).toEqual(buildScene({ ...input, document: joined }))
    const { groupMembership: _membership, ...unjoinedView } = joined.view.graphs.g0!
    const unjoined = { ...joined, view: { ...joined.view, graphs: { ...joined.view.graphs, g0: unjoinedView } } }
    expect(updateSceneNodePositions(joinedScene!, joined, unjoined, 'g0'))
      .toEqual(buildScene({ ...input, document: unjoined }))
  })

  it('declines position reuse when scene-building document inputs change', () => {
    const previous = loadDocument(readJson('fixtures/workflows/exec-basic.json')).document as WorkflowDocument
    const before = buildScene({
      document: previous,
      graphId: 'g0',
      resolve: documentResolver(previous, (type) => schemas.get(type)),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
    })
    const graphChanged = { ...previous, graphs: { ...previous.graphs } } as WorkflowDocument
    const occurrenceChanged = { ...previous, occurrenceTopologies: {} } as WorkflowDocument
    const graphView = previous.view.graphs.g0!
    const layoutChanged = {
      ...previous,
      view: {
        ...previous.view,
        graphs: {
          ...previous.view.graphs,
          g0: {
            ...graphView,
            nodes: {
              ...graphView.nodes,
              n0: { ...graphView.nodes.n0, size: { width: 300, height: 200 } },
            },
          },
        },
      },
    } as WorkflowDocument

    expect(updateSceneNodePositions(before, previous, graphChanged, 'g0')).toBeUndefined()
    expect(updateSceneNodePositions(before, previous, occurrenceChanged, 'g0')).toBeUndefined()
    expect(updateSceneNodePositions(before, previous, layoutChanged, 'g0')).toBeUndefined()
  })

  it('invalidates positioned scene reuse when a graph mutates in place', () => {
    const doc = structuredClone(loadDocument(readJson('fixtures/workflows/exec-basic.json')).document) as WorkflowDocument
    const generation = {}
    const input = {
      document: doc,
      graphId: 'g0',
      resolve: documentResolver(doc, (type) => schemas.get(type)),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
      layoutGeneration: generation,
    }
    expect(buildScene(input).nodes.map((node) => node.id).sort()).toEqual(['n0', 'n1'])

    delete (doc.graphs.g0!.nodes as Record<string, unknown>)['n1']

    expect(buildScene(input).nodes.map((node) => node.id)).toEqual(['n0'])
  })

  it('exec-basic: two nodes, one link with pin-anchored endpoints', () => {
    const scene = sceneOf('exec-basic')
    expect(scene.nodes.map((n) => n.id).sort()).toEqual(['n0', 'n1'])
    expect(scene.links).toHaveLength(1)
    const link = scene.links[0]!
    const from = scene.nodes.find((n) => n.id === 'n0')!
    const to = scene.nodes.find((n) => n.id === 'n1')!
    expect(link.x1).toBe(from.x + from.layout.width)
    expect(link.x2).toBe(to.x)
    const fromPin = from.layout.pins.find((p) => p.direction === 'out' && p.portId === 'out0')!
    expect(link.y1).toBe(from.y + fromPin.y)
    expect(link.typeName).toBe('IMAGE')
  })

  it('exec-subgraph: the instance renders via its boundary-derived schema', () => {
    const scene = sceneOf('exec-subgraph')
    const instance = scene.nodes.find((n) => n.id === 'n0')!
    expect(instance.isSubgraph).toBe(true)
    expect(instance.unrecognized).toBeUndefined()
    expect(instance.missingSchema).toBeUndefined()
    // Promoted widget input + boundary output are real pins/rows.
    expect(instance.layout.pins.some((p) => p.direction === 'in' && p.portId === 'color')).toBe(true)
    expect(instance.layout.pins.some((p) => p.direction === 'out' && p.portId === 'image')).toBe(true)
    // The link from the instance's boundary output resolves like any node's.
    expect(scene.links).toHaveLength(1)
    expect(scene.links[0]!.from).toMatchObject({ kind: 'port', port: 'image' })
  })

  it('centers a folded line on drawn boundary wires, not hidden ones, without carrying its fold to the face', () => {
    const field = (id: string): Extract<NodeSchema['body'][number], { kind: 'input' }> => ({ kind: 'input', id, optional: false,
      type: { kind: 'concrete', name: 'INT' }, widget: { widgetType: 'INT', options: {} } })
    const schema: NodeSchema = { type: 'Fields', displayName: 'Fields', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'row', rows: [field('first'), field('last')] }] }
    const document = structuredClone(loadDocument(readJson('fixtures/workflows/exec-subgraph.json')).document!)
    ;(document.graphs.g1!.nodes as Record<string, unknown>).n0 = { id: 'n0', type: 'Fields', values: { first: 7, last: 19 } }
    ;(document.graphs.g1 as { boundary: unknown }).boundary = { body: [
      { kind: 'input', id: 'first', promoted: true, wireHidden: true, binds: { kind: 'port', node: 'n0', port: 'first' } },
      { kind: 'input', id: 'last', promoted: true, binds: { kind: 'port', node: 'n0', port: 'last' } },
    ] }
    const resolve = documentResolver(document, (type) => type === 'Fields' ? schema : schemas.get(type))
    const scene = (graphId: string) => buildScene({ document, graphId, resolve, tokens: defaultTokens, measure, widgetMeasure })
    for (const hidden of [true, false]) {
      const item = boundaryItems(document.graphs.g1!.boundary!, 'inputs')[0]!
      ;(item as { wireHidden: boolean }).wireHidden = hidden
      const inner = scene('g1')
      const layout = inner.nodes[0]!.layout
      const row = layout.rows[0]!
      const center = row.y + defaultTokens.rowHeight / 2
      const lastPin = layout.pins.find((pin) => pin.portId === 'last' && pin.direction === 'in')!
      expect(lastPin.y).toBe(hidden ? center : center + canvasPaintTokens.node.box.clusterPitch.two / 2)
      expect(inner.links.find((link) => link.to.kind === 'port' && link.to.port === 'first')?.hidden === true).toBe(hidden)
      const face = scene('g0').nodes.find((node) => node.id === 'n0')!.layout
      expect(face.lines).toBeUndefined()
      expect(face.rows[0]!.y).not.toBe(face.rows[1]!.y)
    }
  })

  it('keeps a wireless carried input on its frame wall but hides unrelated wireless inputs', () => {
    const type = { kind: 'concrete', name: 'INT' } as const
    const schema: NodeSchema = { type: 'Work', displayName: 'Work', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'first', type, optional: false },
        { kind: 'input', id: 'other', type, optional: false },
        { kind: 'output', id: 'next', type },
      ] }
    const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'wireless-carry', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
        loop: { id: 'loop', type: '#body', values: { $times: 3, first: 1, other: 7 }, region: {
          kind: 'repeat', countPort: '$times', statePorts: ['first'], outputRoles: { next: { kind: 'state', statePort: 'first' } },
        } },
      } },
      body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
        nodes: { work: { id: 'work', type: 'Work', values: {} } }, boundary: { body: [
          { kind: 'input', id: 'first', displayName: 'Starting value', promoted: true, wireHidden: true,
            binds: { kind: 'port', node: 'work', port: 'first' } },
          { kind: 'input', id: 'other', promoted: true, wireHidden: true, binds: { kind: 'port', node: 'work', port: 'other' } },
          { kind: 'output', id: 'next', binds: { kind: 'port', node: 'work', port: 'next' } },
        ] } },
    }, view: { graphs: { root: { nodes: { loop: { position: { x: 0, y: 0 }, frame: { open: true } } } } } } }).document!
    const stored = JSON.stringify(document)
    const scene = buildScene({ document, graphId: 'root', resolve: documentResolver(document, () => schema),
      tokens: defaultTokens, measure, widgetMeasure })
    const frame = scene.nodes.find((node) => node.id === 'loop')!
    expect(frame.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === 'first')).toMatchObject({
      label: 'Starting value', x: 0, innerX: canvasPaintTokens.region.wallWidth,
    })
    expect(frame.layout.pins.some((pin) => pin.direction === 'in' && pin.portId === 'other')).toBe(false)
    expect(JSON.stringify(document)).toBe(stored)
  })

  it('inner subgraph definitions render standalone by graph id', () => {
    const scene = sceneOf('exec-subgraph', 'g1')
    expect(scene.nodes.map((n) => n.id)).toEqual(['n0'])
    expect(scene.nodes[0]!.isSubgraph).toBe(false)
  })

  it('marks a resolver-missing node type as unrecognized', () => {
    const doc = structuredClone(
      loadDocument(readJson('fixtures/workflows/exec-basic.json')).document,
    ) as WorkflowDocument
    ;(doc.graphs.g0!.nodes.n0 as { type: string }).type = 'TotallyUnknownNode'
    ;(doc.view.graphs.g0!.nodes.n0 as { collapsed?: boolean }).collapsed = true
    const scene = buildScene({
      document: doc,
      graphId: 'g0',
      resolve: (t) => schemas.get(t),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
    })
    expect(scene.nodes.find((n) => n.id === 'n0')).toMatchObject({
      unrecognized: true,
      missingSchema: true,
      layout: { minimized: true, rows: [] },
    })
    const node = scene.nodes.find((n) => n.id === 'n0')!
    const link = scene.links.find((candidate) => candidate.from.kind === 'port' && candidate.from.node === 'n0')!
    expect(link).toMatchObject({
      x1: node.x + node.layout.width,
      y1: node.y + node.layout.headerHeight / 2,
    })
  })

  it('missing-schema title provenance uses node.type as the original name', () => {
    const doc = structuredClone(
      loadDocument(readJson('fixtures/workflows/exec-basic.json')).document,
    ) as WorkflowDocument
    const node = doc.graphs.g0!.nodes.n0! as { type: string; title?: string }
    node.type = 'TotallyUnknownNode'
    node.title = 'Custom'
    const renamed = buildScene({
      document: doc, graphId: 'g0', resolve: () => undefined,
      tokens: defaultTokens, measure, widgetMeasure,
    }).nodes.find((candidate) => candidate.id === 'n0')!
    expect(renamed.layout).toMatchObject({ title: 'Custom', titleRenamed: true })

    node.title = node.type
    const same = buildScene({
      document: doc, graphId: 'g0', resolve: () => undefined,
      tokens: defaultTokens, measure, widgetMeasure,
    }).nodes.find((candidate) => candidate.id === 'n0')!
    expect(same.layout).toMatchObject({ title: 'TotallyUnknownNode', titleRenamed: false })
  })

  it('a node waiting for definitions shows its type id without the pack part', () => {
    const doc = structuredClone(
      loadDocument(readJson('fixtures/workflows/exec-basic.json')).document,
    ) as WorkflowDocument
    const node = doc.graphs.g0!.nodes.n0! as { type: string; title?: string }
    const titleOf = (type: string, schemasPending: boolean) => {
      node.type = type
      return buildScene({
        document: doc, graphId: 'g0', resolve: () => undefined, schemasPending,
        tokens: defaultTokens, measure, widgetMeasure,
      }).nodes.find((candidate) => candidate.id === 'n0')!.layout
    }
    expect(titleOf('dinkster.video.save_video', true)).toMatchObject({ title: 'save_video', titleRenamed: false })
    expect(titleOf('KSampler', true).title).toBe('KSampler')
    expect(titleOf('visual.', true).title).toBe('visual.')
    // A missing node keeps the whole id, which names the pack to install.
    expect(titleOf('dinkster.video.save_video', false).title).toBe('dinkster.video.save_video')
    node.title = 'Custom'
    expect(titleOf('dinkster.video.save_video', true)).toMatchObject({ title: 'Custom', titleRenamed: true })
  })

  it('an unresolved node keeps its stored values as read-only fallback rows', () => {
    const doc = structuredClone(
      loadDocument(readJson('fixtures/workflows/exec-basic.json')).document,
    ) as unknown as { graphs: { g0: { nodes: Record<string, { type: string }> } } }
    doc.graphs.g0.nodes['n0']!.type = 'TotallyUnknownNode'
    const scene = buildScene({
      document: doc as unknown as WorkflowDocument,
      graphId: 'g0',
      resolve: (t) => schemas.get(t),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
    })
    const rows = scene.nodes.find((n) => n.id === 'n0')!.layout.rows
    const fallback = rows.filter((r) => r.kind === 'fallback')
    expect(fallback.map((r) => [r.label, r.text])).toEqual([
      ['width', '64'],
      ['height', '64'],
      ['batch_size', '1'],
      ['color', '0'],
    ])
    const stored = loadDocument({ ...doc, view: { graphs: {} }, graphs: { g0: { ...doc.graphs.g0, links: {}, nets: {}, reroutes: {}, nodes: {
      n0: { id: 'n0', type: 'Make', values: { field_73656564: 7, field_67756964616e6365: 13 } },
    } } } }).document!
    const schema = parseDinksterSchema('Make', { signature: 'make-fields', body: [
      { kind: 'input', id: 'field_73656564', label: 'renamed seed', type: { kind: 'concrete', types: ['INT'] } },
      { kind: 'input', id: 'field_67756964616e6365', label: 'guidance', type: { kind: 'concrete', types: ['INT'] } },
    ] } as never).schema!
    const environment = stampEnvironment(stored, { resolve: () => schema })
    const reopened = loadDocument(JSON.parse(JSON.stringify({ ...stored, environment }))).document!
    const missingRows = (document: WorkflowDocument) => buildScene({ document, graphId: 'g0', resolve: () => undefined,
      tokens: defaultTokens, measure, widgetMeasure }).nodes[0]!.layout.rows.filter((row) => row.kind === 'fallback')
    expect(missingRows(reopened).map((row) => [row.valueKey, row.label, row.text])).toEqual([
      ['field_73656564', 'renamed seed', '7'], ['field_67756964616e6365', 'guidance', '13'],
    ])
    expect(missingRows(stored).map((row) => row.label)).toEqual(['Field 1', 'Field 2'])
    expect(reopened.graphs).toEqual(stored.graphs)
    const inputPins = (document: WorkflowDocument) => buildScene({ document, graphId: 'g0', resolve: () => undefined,
      tokens: defaultTokens, measure, widgetMeasure }).nodes[0]!.layout.pins.filter((pin) => pin.direction === 'in')
    expect(inputPins(reopened).map((pin) => [pin.portId, pin.label])).toEqual([
      ['field_73656564', 'renamed seed'], ['field_67756964616e6365', 'guidance'],
    ])
    const imported = importLitegraph({ nodes: [{ id: 0, type: 'MissingImageEffect',
      inputs: [{ name: 'source_image', type: 'IMAGE', link: null }, { name: 'strength', type: 'FLOAT', link: null }],
      widgets_values_named: { strength: 0.375 },
    }], links: [] }, () => undefined).document!
    const reloaded = loadDocument(JSON.parse(JSON.stringify(imported))).document!
    expect(inputPins(reloaded).map((pin) => pin.portId)).toEqual(['source_image', 'strength'])
    expect(reloaded.graphs.g0!.nodes.n0!.values).toEqual({ strength: 0.375 })
    expect(reloaded.graphs).toEqual(imported.graphs)
  })

  it('an unresolved node keeps its manual size override (never snaps back to natural size)', () => {
    const doc = structuredClone(
      loadDocument(readJson('fixtures/workflows/exec-basic.json')).document,
    ) as unknown as {
      graphs: { g0: { nodes: Record<string, { type: string }> } }
      view: { graphs: Record<string, { nodes: Record<string, { size?: { width: number; height: number } }> }> }
    }
    doc.graphs.g0.nodes['n0']!.type = 'TotallyUnknownNode'
    const viewNodes = (doc.view.graphs['g0'] ??= { nodes: {} }).nodes
    viewNodes['n0'] = { ...viewNodes['n0'], size: { width: 333, height: 222 } }
    const scene = buildScene({
      document: doc as unknown as WorkflowDocument,
      graphId: 'g0',
      resolve: (t) => schemas.get(t),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
    })
    const n0 = scene.nodes.find((n) => n.id === 'n0')!
    expect(n0.missingSchema).toBe(true)
    expect(n0.layout.width).toBe(333)
    expect(n0.layout.height).toBe(222)
  })

  it('an unresolved node infers pins from its links so link geometry stays attached', () => {
    const doc = structuredClone(
      loadDocument(readJson('fixtures/workflows/exec-basic.json')).document,
    ) as unknown as { graphs: { g0: { nodes: Record<string, { type: string }> } } }
    // Break BOTH ends: producer n0 and consumer n1 lose their schemas.
    doc.graphs.g0.nodes['n0']!.type = 'TotallyUnknownNode'
    doc.graphs.g0.nodes['n1']!.type = 'AlsoUnknown'
    const scene = buildScene({
      document: doc as unknown as WorkflowDocument,
      graphId: 'g0',
      resolve: (t) => schemas.get(t),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
    })
    const n0 = scene.nodes.find((n) => n.id === 'n0')!
    const n1 = scene.nodes.find((n) => n.id === 'n1')!
    const out = n0.layout.pins.find((p) => p.portId === 'out0')!
    const inp = n1.layout.pins.find((p) => p.portId === 'images')!
    expect(out.direction).toBe('out')
    expect(inp.direction).toBe('in')
    // The link between the two unresolved nodes survives, anchored on both pins.
    const link = scene.links.find((l) => l.id === 'l2')!
    expect(link.x1).toBe(n0.x + n0.layout.width)
    expect(link.y1).toBe(n0.y + out.y)
    expect(link.x2).toBe(n1.x)
    expect(link.y2).toBe(n1.y + inp.y)
  })

  it('an unresolved subgraph instance (missing definition) keeps values, pins, and links from outside', () => {
    const doc = structuredClone(
      loadDocument(readJson('fixtures/workflows/exec-subgraph.json')).document,
    ) as unknown as { graphs: { g0: { nodes: Record<string, { type: string }> } } }
    // The exterior view of a subgraph whose definition graph is gone: the
    // boundary-derived schema cannot resolve, but the instance must stay
    // recognizable - not an opaque shell.
    doc.graphs.g0.nodes['n0']!.type = '#gone'
    const scene = buildScene({
      document: doc as unknown as WorkflowDocument,
      graphId: 'g0',
      resolve: documentResolver(doc as unknown as WorkflowDocument, (t) => schemas.get(t)),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
    })
    const instance = scene.nodes.find((n) => n.id === 'n0')!
    expect(instance.unrecognized).toBe(true)
    expect(instance.missingSchema).toBe(true)
    expect(instance.isSubgraph).toBe(true)
    // The stored promoted-widget value survives as a read-only fallback row.
    const fallback = instance.layout.rows.filter((r) => r.kind === 'fallback')
    expect(fallback.map((r) => [r.label, r.text])).toEqual([['color', '123']])
    // The boundary-output link infers its pin so the noodle stays attached.
    const out = instance.layout.pins.find((p) => p.portId === 'image')!
    expect(out.direction).toBe('out')
    const link = scene.links[0]!
    expect(link.x1).toBe(instance.x + instance.layout.width)
    expect(link.y1).toBe(instance.y + out.y)
  })

  it('substitutes a link-resolved MatchType into every scene pin sharing its template', () => {
    const producer: NodeSchema = {
      type: 'ImageProducer',
      displayName: 'Image Producer',
      category: 'test',
      source: 'v3',
      isOutputNode: false,
      body: [{ kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' } }],
    }
    const match: NodeSchema = {
      type: 'Match',
      displayName: 'Match',
      category: 'test',
      source: 'v3',
      isOutputNode: false,
      body: [
        {
          kind: 'input', id: 'in', optional: false,
          type: {
            kind: 'variable', templateId: 'T',
            allowedTypes: [{ kind: 'concrete', name: 'IMAGE' }, { kind: 'concrete', name: 'MASK' }],
          },
        },
        {
          kind: 'output', id: 'out',
          type: {
            kind: 'variable', templateId: 'T',
            allowedTypes: [{ kind: 'concrete', name: 'IMAGE' }, { kind: 'concrete', name: 'MASK' }],
          },
        },
        {
          kind: 'output', id: 'list',
          type: {
            kind: 'list',
            element: {
              kind: 'variable', templateId: 'T',
              allowedTypes: [{ kind: 'concrete', name: 'IMAGE' }, { kind: 'concrete', name: 'MASK' }],
            },
          },
        },
      ],
    }
    const doc: WorkflowDocument = {
      format: 'dinkster-workflow',
      formatVersion: 1,
      lineage: asLineageId('lin-match'),
      root: asGraphDefId('g0'),
      graphs: {
        g0: {
          id: asGraphDefId('g0'),
          name: 'match',
          nodes: {
            producer: { id: asNodeId('producer'), type: producer.type, values: {} },
            match: { id: asNodeId('match'), type: match.type, values: {} },
          },
          links: {
            link: {
              id: asLinkId('link'),
              from: { node: asNodeId('producer'), port: asPortId('image') },
              to: { node: asNodeId('match'), port: asPortId('in') },
            },
          },
          nets: {},
          reroutes: {},
          nextOrdinal: 1,
        },
      },
      view: { graphs: {} },
    }
    const scene = buildScene({
      document: doc,
      graphId: 'g0',
      resolve: (type) => (type === producer.type ? producer : type === match.type ? match : undefined),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
    })
    const pins = scene.nodes.find((node) => node.id === 'match')!.layout.pins

    expect(pins.find((pin) => pin.portId === 'in')!.type).toEqual({ kind: 'concrete', name: 'IMAGE' })
    expect(pins.find((pin) => pin.portId === 'out')!.type).toEqual({ kind: 'concrete', name: 'IMAGE' })
    expect(pins.find((pin) => pin.portId === 'list')!.type).toEqual({
      kind: 'list',
      element: { kind: 'concrete', name: 'IMAGE' },
    })
    for (const pin of pins) {
      expect(pin.matchVariable).toBe('T')
      const declared = match.body.find((item) =>
        (item.kind === 'input' || item.kind === 'output') && item.id === pin.portId)
      if (declared?.kind !== 'input' && declared?.kind !== 'output') throw new Error(`missing declared pin '${pin.portId}'`)
      expect(pin.matchConstraint).toEqual(declared.type)
    }
    expect(scene.links[0]!.typeName).toBe('IMAGE')
    expect(replacementInputType(scene.nodes.find((node) => node.id === 'match')!, 'in')).toEqual({
      kind: 'variable', templateId: 'T',
      allowedTypes: [{ kind: 'concrete', name: 'IMAGE' }, { kind: 'concrete', name: 'MASK' }],
    })
  })

  it('projects parent input constraints into each drilled MatchType occurrence', () => {
    const variable = { kind: 'variable' as const, templateId: 'input_type' }
    const listMaker: NodeSchema = {
      type: 'ListMaker',
      displayName: 'List Maker',
      category: 'test',
      source: 'v3',
      isOutputNode: false,
      body: [
        {
          kind: 'group',
          id: 'items',
          value: { kind: 'input', id: 'value', type: variable, optional: false },
          keys: { kind: 'numbered', prefix: 'value', start: 0, pad: 0 },
          grows: 'link',
          minMembers: 1,
          maxMembers: 8,
        },
        { kind: 'output', id: 'result', type: { kind: 'list', element: variable } },
      ],
    }
    const producer = (name: string): NodeSchema => ({
      type: `${name}Producer`,
      displayName: `${name} Producer`,
      category: 'test',
      source: 'v3',
      isOutputNode: false,
      body: [{ kind: 'output', id: 'value', type: { kind: 'concrete', name } }],
    })
    const image = producer('IMAGE')
    const latent = producer('LATENT')
    const document: WorkflowDocument = {
      format: 'dinkster-workflow',
      formatVersion: 1,
      lineage: asLineageId('lin-match-occurrences'),
      root: asGraphDefId('root'),
      graphs: {
        root: {
          id: asGraphDefId('root'),
          name: 'root',
          nodes: {
            image: { id: asNodeId('image'), type: image.type, values: {} },
            latent: { id: asNodeId('latent'), type: latent.type, values: {} },
            first: { id: asNodeId('first'), type: '#body', values: {} },
            second: { id: asNodeId('second'), type: '#body', values: {} },
          },
          links: {
            latentDelivery: {
              id: asLinkId('latentDelivery'),
              from: { node: asNodeId('latent'), port: asPortId('value') },
              to: { node: asNodeId('second'), port: asPortId('input') },
            },
          },
          nets: {
            image: {
              id: asNetId('image'),
              name: 'image',
              source: { node: asNodeId('image'), port: asPortId('value') },
              sinks: [{ node: asNodeId('first'), port: asPortId('input') }],
            },
          },
          reroutes: {},
          nextOrdinal: 1,
        },
        body: {
          id: asGraphDefId('body'),
          name: 'body',
          nodes: {
            match: {
              id: asNodeId('match'),
              type: listMaker.type,
              values: {},
              dynamic: { items: { members: ['value0', 'value1'], seq: 2 } },
            },
          },
          links: {},
          nets: {},
          reroutes: {},
          boundary: boundaryOf(
            [{
              id: 'input',
              binds: {
                kind: 'port',
                node: asNodeId('match'),
                port: asPortId('items.value0'),
              },
            }],
            [{ id: 'output', binds: { kind: 'port', node: asNodeId('match'), port: asPortId('result') } }],
          ),
          nextOrdinal: 1,
        },
      },
      view: { graphs: {} },
    }
    const resolve = documentResolver(document, (type) =>
      type === listMaker.type ? listMaker : type === image.type ? image : type === latent.type ? latent : undefined,
    )
    const occurrencePins = (node: 'first' | 'second', current = document) =>
      buildScene({
        document: current,
        graphId: asGraphDefId('body'),
        resolve: documentResolver(current, (type) =>
          type === listMaker.type ? listMaker : type === image.type ? image : type === latent.type ? latent : undefined,
        ),
        tokens: defaultTokens,
        measure,
        widgetMeasure,
        occurrence: { owner: { instancePath: [], node: asNodeId(node) }, plannerAvailable: true },
      }).nodes.find((item) => item.id === 'match')!.layout.pins

    expect(resolve('#body')).toBeDefined()
    const expectOccurrenceType = (pins: ReturnType<typeof occurrencePins>, name: string) => {
      for (const id of ['items.value0', 'items.value1']) {
        expect(pins.find((pin) => pin.portId === id)?.type).toEqual({ kind: 'concrete', name })
      }
      expect(pins.find((pin) => pin.portId === 'result')?.type).toEqual({
        kind: 'list',
        element: { kind: 'concrete', name },
      })
    }
    expectOccurrenceType(occurrencePins('first'), 'IMAGE')
    expectOccurrenceType(occurrencePins('second'), 'LATENT')

    const disconnected: WorkflowDocument = {
      ...document,
      graphs: {
        ...document.graphs,
        root: {
          ...document.graphs.root!,
          nets: {},
        },
      },
    }
    const reverted = occurrencePins('first', disconnected)
    for (const id of ['items.value0', 'items.value1']) {
      expect(reverted.find((pin) => pin.portId === id)?.type).toEqual(variable)
    }
    expect(reverted.find((pin) => pin.portId === 'result')?.type).toEqual({ kind: 'list', element: variable })
    expectOccurrenceType(occurrencePins('second', disconnected), 'LATENT')
  })

  it('projects MatchType constraints through two occurrence levels without crossing siblings', () => {
    const variable = { kind: 'variable' as const, templateId: 'T' }
    const match: NodeSchema = {
      type: 'NestedMatch',
      displayName: 'Nested Match',
      category: 'test',
      source: 'v3',
      isOutputNode: false,
      body: [
        { kind: 'input', id: 'in', type: variable, optional: false },
        { kind: 'output', id: 'out', type: variable },
      ],
    }
    const producer = (name: string): NodeSchema => ({
      type: `Nested${name}Producer`,
      displayName: `${name} Producer`,
      category: 'test',
      source: 'v3',
      isOutputNode: false,
      body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name } }],
    })
    const image = producer('IMAGE')
    const latent = producer('LATENT')
    const document: WorkflowDocument = {
      format: 'dinkster-workflow',
      formatVersion: 1,
      lineage: asLineageId('lin-nested-match-occurrences'),
      root: asGraphDefId('root'),
      graphs: {
        root: {
          id: asGraphDefId('root'),
          name: 'root',
          nodes: {
            image: { id: asNodeId('image'), type: image.type, values: {} },
            latent: { id: asNodeId('latent'), type: latent.type, values: {} },
            first: { id: asNodeId('first'), type: '#outer', values: {} },
            second: { id: asNodeId('second'), type: '#outer', values: {} },
          },
          links: {
            first: {
              id: asLinkId('first'),
              from: { node: asNodeId('image'), port: asPortId('out') },
              to: { node: asNodeId('first'), port: asPortId('input') },
            },
            second: {
              id: asLinkId('second'),
              from: { node: asNodeId('latent'), port: asPortId('out') },
              to: { node: asNodeId('second'), port: asPortId('input') },
            },
          },
          nets: {},
          reroutes: {},
          nextOrdinal: 1,
        },
        outer: {
          id: asGraphDefId('outer'),
          name: 'outer',
          nodes: { inner: { id: asNodeId('inner'), type: '#body', values: {} } },
          links: {},
          nets: {},
          reroutes: {},
          boundary: boundaryOf(
            [{ id: 'input', binds: { kind: 'port', node: asNodeId('inner'), port: asPortId('input') } }],
            [{ id: 'output', binds: { kind: 'port', node: asNodeId('inner'), port: asPortId('output') } }],
          ),
          nextOrdinal: 1,
        },
        body: {
          id: asGraphDefId('body'),
          name: 'body',
          nodes: { match: { id: asNodeId('match'), type: match.type, values: {} } },
          links: {},
          nets: {},
          reroutes: {},
          boundary: boundaryOf(
            [{ id: 'input', binds: { kind: 'port', node: asNodeId('match'), port: asPortId('in') } }],
            [{ id: 'output', binds: { kind: 'port', node: asNodeId('match'), port: asPortId('out') } }],
          ),
          nextOrdinal: 1,
        },
      },
      view: { graphs: {} },
    }
    const preview: NodeSchema = { ...image, type: 'Preview', body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: false }] }
    const schema = (type: string) => [match, image, latent, preview].find((item) => item.type === type)
    const occurrencePins = (outer: 'first' | 'second', current = document) =>
      buildScene({
        document: current,
        graphId: asGraphDefId('body'),
        resolve: documentResolver(current, schema),
        tokens: defaultTokens,
        measure,
        widgetMeasure,
        occurrence: {
          owner: { instancePath: [asNodeId(outer)], node: asNodeId('inner') },
          plannerAvailable: true,
        },
      }).nodes.find((node) => node.id === 'match')!.layout.pins
    const expectType = (pins: ReturnType<typeof occurrencePins>, name: string) => {
      expect(pins.find((pin) => pin.portId === 'in')?.type).toEqual({ kind: 'concrete', name })
      expect(pins.find((pin) => pin.portId === 'out')?.type).toEqual({ kind: 'concrete', name })
    }

    expectType(occurrencePins('first'), 'IMAGE')
    expectType(occurrencePins('second'), 'LATENT')

    const disconnected: WorkflowDocument = {
      ...document,
      graphs: {
        ...document.graphs,
        root: {
          ...document.graphs.root!,
          links: { second: document.graphs.root!.links.second! },
        },
      },
    }
    const first = occurrencePins('first', disconnected)
    expect(first.find((pin) => pin.portId === 'in')?.type).toEqual(variable)
    expect(first.find((pin) => pin.portId === 'out')?.type).toEqual(variable)
    expectType(occurrencePins('second', disconnected), 'LATENT')

    const root = disconnected.graphs.root!
    const outputOnly: WorkflowDocument = { ...disconnected, graphs: { ...disconnected.graphs, root: { ...root,
      nodes: { ...root.nodes, preview: { id: asNodeId('preview'), type: preview.type, values: {} } },
      links: { ...root.links, consumer: { id: asLinkId('consumer'), from: { node: asNodeId('first'), port: asPortId('output') },
        to: { node: asNodeId('preview'), port: asPortId('image') } } },
    } } }
    expectType(occurrencePins('first', outputOnly), 'IMAGE')
    expectType(occurrencePins('second', outputOnly), 'LATENT')

    // The outside wire stays plugged in when only its delivery inside is detached.
    const detached: WorkflowDocument = { ...document, occurrenceTopologies: { first: {
      owner: { instancePath: [], node: asNodeId('first') }, bodyGraph: asGraphDefId('outer'), links: {}, nextOrdinal: 0,
      suppressedDeliveries: [{ kind: 'projectedLeg', delivery: { kind: 'link', graph: document.root, linkId: asLinkId('first') },
        route: [{ graph: asGraphDefId('outer'), boundaryId: 'input', binding: { kind: 'port', node: asNodeId('inner'), port: asPortId('input') } }] }],
    } }, graphs: { ...document.graphs, root: { ...document.graphs.root!,
      nodes: { ...document.graphs.root!.nodes, outside: { id: asNodeId('outside'), type: match.type, values: {} } },
      links: { ...document.graphs.root!.links, consumer: { id: asLinkId('consumer'), from: { node: asNodeId('first'), port: asPortId('output') },
        to: { node: asNodeId('outside'), port: asPortId('in') } } },
    } } }
    const reset = occurrencePins('first', detached)
    expect(reset.find((pin) => pin.portId === 'in')?.type).toEqual(variable)
    expect(reset.find((pin) => pin.portId === 'out')?.type).toEqual(variable)
    expectType(occurrencePins('second', detached), 'LATENT')
    const open: WorkflowDocument = { ...detached, view: { graphs: { root: { nodes: {
      first: { position: { x: 100, y: 100 }, frame: { open: true } },
    } } } } }
    const framePins = buildScene({ document: open, graphId: open.root, resolve: documentResolver(open, schema),
      tokens: defaultTokens, measure, widgetMeasure }).nodes.find((node) => node.id === 'first')!.layout.pins
    expect(framePins.find((pin) => pin.portId === 'input')?.type).toEqual({ kind: 'concrete', name: 'IMAGE' })
    expect(framePins.find((pin) => pin.portId === 'output')?.type.kind).toBe('variable')
  })

  it('keeps independent member and inner-node types through renamed boundaries and history', () => {
    const variable = { kind: 'variable', templateId: 'T' } as const
    const schema = (type: string, body: NodeSchema['body']): NodeSchema => ({
      type, displayName: type, category: 'test', source: 'v3', isOutputNode: true, body,
    })
    const registry = [schema('Members', [{ kind: 'group', id: 'items', independentTypes: true,
      member: [{ kind: 'input', id: 'in', type: variable, optional: false }, { kind: 'output', id: 'out', type: variable }],
      keys: { kind: 'named', names: ['a', 'b'] }, grows: 'button', minMembers: 0, maxMembers: 2 }]),
    schema('Match', [{ kind: 'input', id: 'in', type: variable, optional: false }, { kind: 'output', id: 'out', type: variable }]),
    ...['IMAGE', 'LATENT', 'INT'].map((name) => ({ ...schema(name, [{ kind: 'output', id: 'out', type: { kind: 'concrete', name } }]), isOutputNode: false }))]
    const resolve = (type: string) => registry.find((item) => item.type === type)
    const node = (id: string, type: string, extra = {}) => ({ id, type, values: {}, ...extra })
    const graph = (id: string, nodes: Record<string, unknown>, body?: unknown[]) => ({
      id, name: id, nodes, links: {}, nets: {}, reroutes: {}, nextOrdinal: 100, ...(body ? { boundary: { body } } : {}),
    })
    const bind = (kind: string, id: string, node: string, port: string, binding = 'port') => ({ kind, id, binds: { kind: binding, node, port } })
    for (const depth of [1, 2]) {
      const groupId = depth === 1 ? 'rows' : 'entries'
      const inputId = depth === 1 ? 'value' : 'amount'
      const root = graph('root', { image: node('image', 'IMAGE'), latent: node('latent', 'LATENT'), integer: node('integer', 'INT'),
        first: node('first', depth === 1 ? '#detail' : '#portrait', { dynamic: { [groupId]: { members: ['a', 'b'] } } }),
        second: node('second', depth === 1 ? '#detail' : '#portrait', { dynamic: { [groupId]: { members: ['a', 'b'] } } }) })
      const deliveries = [['image', 'first', `${groupId}.a.in`], ['latent', 'first', `${groupId}.b.in`], ['integer', 'first', inputId],
        ['latent', 'second', `${groupId}.a.in`], ['image', 'second', `${groupId}.b.in`], ['image', 'second', inputId]]
      root.links = Object.fromEntries(deliveries.map(([source, target, port], index) => [`wire${index}`, {
        id: `wire${index}`, from: { node: source, port: 'out' }, to: { node: target, port },
      }]))
      const document = { format: 'dinkster-workflow', formatVersion: 1, lineage: 'types', root: 'root', view: { graphs: {} }, graphs: {
        root, detail: graph('detail', { members: node('members', 'Members'), match: node('match', 'Match') }, [
          bind('input', 'rows', 'members', 'items', 'construct'), bind('input', 'value', 'match', 'in'), bind('output', 'result', 'match', 'out')]),
        ...(depth === 2 ? { portrait: graph('portrait', { detail: node('detail', '#detail') }, [
          bind('input', 'entries', 'detail', 'rows', 'construct'), bind('input', 'amount', 'detail', 'value'), bind('output', 'result', 'detail', 'result')]) } : {}),
      } } as unknown as WorkflowDocument
      const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined, () => ({
        kind: 'initial', schemaResolverFor: (doc) => documentResolver(doc, resolve),
      }))
      const types = (doc: WorkflowDocument, occurrence: string) => {
        const path = (depth === 1 ? [occurrence] : [occurrence, 'detail']).map(asNodeId)
        const scene = buildScene({ document: doc, graphId: asGraphDefId('detail'), resolve: documentResolver(doc, resolve),
          tokens: defaultTokens, measure, widgetMeasure, occurrenceView: occurrenceDynamicView(doc, resolve, path),
          occurrence: { owner: { instancePath: path.slice(0, -1), node: path.at(-1)! }, plannerAvailable: true } })
        expect(scene.diagnostics).toEqual([])
        const panel = scene.boundaryNodes.find((node) => node.side === 'inputs')!
        for (const link of scene.links) {
          if (link.from.kind !== 'boundary' || link.from.item !== 'rows' || link.to.kind !== 'port') continue
          const port = `rows${link.to.port.slice('items'.length)}`
          const row = panel.layout.rows.find((row) => row.kind === 'ports' && row.input?.portId === port)
          expect(link.from.port).toBe(port)
          expect(row).toBeDefined()
          expect(link.y1).toBe(panel.y + row!.y + row!.height / 2)
        }
        const members = scene.nodes.find((item) => item.id === 'members')!
        const match = scene.nodes.find((item) => item.id === 'match')!
        return [...['items.a.in', 'items.a.out', 'items.b.in', 'items.b.out'].map((port) => members.layout.pins.find((pin) => pin.portId === port)?.type),
          ...['in', 'out'].map((port) => match.layout.pins.find((pin) => pin.portId === port)?.type)]
      }
      const concrete = (...names: string[]) => names.map((name) => ({ kind: 'concrete', name }))
      const check = (doc: WorkflowDocument, firstB = 'LATENT') => {
        expect(types(doc, 'first')).toEqual(concrete('IMAGE', 'IMAGE', firstB, firstB, 'INT', 'INT'))
        expect(types(doc, 'second')).toEqual(concrete('LATENT', 'LATENT', 'IMAGE', 'IMAGE', 'IMAGE', 'IMAGE'))
        const compiled = compile({ document: doc, revision: 1, resolve, scope: { kind: 'full' }, connection: asConnectionId('types'), schemaHash: 'types' })
        expect(compiled.ok, JSON.stringify(!compiled.ok && compiled.diagnostics)).toBe(true)
        if (!compiled.ok) throw new Error('type projection failed')
        for (const [owner, a, b, value] of [['first', 'image', firstB === 'IMAGE' ? 'image' : 'latent', 'integer'], ['second', 'latent', 'image', 'image']]) {
          const prefix = depth === 1 ? `${owner}.` : `${owner}.detail.`
          expect(compiled.artifact.prompt[`${prefix}members`]!.inputs).toEqual({ 'items.a.in': [a, 0], 'items.b.in': [b, 0] })
          expect(compiled.artifact.prompt[`${prefix}match`]!.inputs).toEqual({ in: [value, 0] })
        }
      }
      check(store.doc)
      expect(store.dispatch({ command: 'link.connect', params: { graphId: 'root', from: { node: 'image', port: 'out' },
        to: { node: 'first', port: `${groupId}.b.in` } } }).ok).toBe(true)
      check(store.doc, 'IMAGE')
      expect(store.undo()).toBe(true)
      check(store.doc)
      expect(store.redo()).toBe(true)
      check(store.doc, 'IMAGE')
      check(loadDocument(JSON.parse(JSON.stringify(store.doc))).document!, 'IMAGE')
      expect(store.dispatch({ command: 'link.disconnect', params: { graphId: 'root', linkId: 'wire0' } }).ok).toBe(true)
      expect(types(store.doc, 'first').slice(0, 2)).toEqual([expect.objectContaining({ kind: 'variable' }), expect.objectContaining({ kind: 'variable' })])
      expect(types(store.doc, 'first').slice(2)).toEqual(concrete('IMAGE', 'IMAGE', 'INT', 'INT'))
      expect(types(store.doc, 'second')).toEqual(concrete('LATENT', 'LATENT', 'IMAGE', 'IMAGE', 'IMAGE', 'IMAGE'))
      expect(store.undo()).toBe(true)
      check(store.doc, 'IMAGE')
      const owner = { instancePath: depth === 1 ? [] : [asNodeId('first')], node: asNodeId(depth === 1 ? 'first' : 'detail') }
      const projected = effectiveOccurrenceTopology(store.doc, resolve, owner).projectedParentLinks
        .find((link) => 'node' in link.to.endpoint && link.to.endpoint.node === 'members' &&
          'port' in link.to.endpoint && link.to.endpoint.port === 'items.a.in')!
      const disconnect = planOccurrenceLinkMutation(store.doc, resolve, {
        kind: 'disconnect', owner, bodyGraph: 'detail', link: projected.identity,
      })
      expect(disconnect.ok).toBe(true)
      if (!disconnect.ok) throw new Error(JSON.stringify(disconnect.diagnostics))
      const disconnected = store.dispatch(disconnect.invocation)
      expect(disconnected.ok, JSON.stringify(disconnected.diagnostics)).toBe(true)
      expect(store.doc.graphs.root!.links.wire0).toEqual(document.graphs.root!.links.wire0)
      expect(types(store.doc, 'first').slice(0, 2)).toEqual([expect.objectContaining({ kind: 'variable' }), expect.objectContaining({ kind: 'variable' })])
      expect(types(store.doc, 'first').slice(2)).toEqual(concrete('IMAGE', 'IMAGE', 'INT', 'INT'))
      expect(types(store.doc, 'second')).toEqual(concrete('LATENT', 'LATENT', 'IMAGE', 'IMAGE', 'IMAGE', 'IMAGE'))
      expect(store.undo()).toBe(true)
      check(store.doc, 'IMAGE')
      expect(store.redo()).toBe(true)
      expect(types(loadDocument(JSON.parse(JSON.stringify(store.doc))).document!, 'first').slice(0, 2))
        .toEqual([expect.objectContaining({ kind: 'variable' }), expect.objectContaining({ kind: 'variable' })])
      const throughAncestors = (endpoint: OccurrenceLinkEndpoint): OccurrenceLinkEndpoint => {
        if (depth === 1) return endpoint
        if (endpoint.kind !== 'boundary') throw new Error('boundary route missing')
        return { ...endpoint, occurrence: { instancePath: [], node: asNodeId('first') },
          address: { port: asPortId(endpoint.address.port.replace(/^rows\./, 'entries.')) }, route: [
            { graph: asGraphDefId('portrait'), boundaryId: 'entries', binding: { kind: 'construct', node: asNodeId('detail'), port: asPortId('rows') } },
            ...endpoint.route,
          ] }
      }
      if (projected.to.source.kind !== 'occurrence') throw new Error('boundary route missing')
      const connect = planOccurrenceLinkMutation(store.doc, resolve, { kind: 'connect', owner, bodyGraph: 'detail',
        from: { kind: 'body', endpoint: { node: asNodeId('match'), port: asPortId('out') } }, to: throughAncestors(projected.to.source.endpoint) })
      expect(connect.ok).toBe(true)
      if (!connect.ok) throw new Error(JSON.stringify(connect.diagnostics))
      const connected = store.dispatch(connect.invocation)
      expect(connected.ok, JSON.stringify(connected.diagnostics)).toBe(true)
      const connectedInputs = (doc: WorkflowDocument) => {
        expect(types(doc, 'first')).toEqual(concrete('INT', 'INT', 'IMAGE', 'IMAGE', 'INT', 'INT'))
        expect(types(doc, 'second')).toEqual(concrete('LATENT', 'LATENT', 'IMAGE', 'IMAGE', 'IMAGE', 'IMAGE'))
        const run = compile({ document: doc, revision: 1, resolve, scope: { kind: 'full' }, connection: asConnectionId('types'), schemaHash: 'types' })
        expect(run.ok, JSON.stringify(!run.ok && run.diagnostics)).toBe(true)
        if (!run.ok) throw new Error('persisted construct route failed')
        const prefix = depth === 1 ? 'first.' : 'first.detail.'
        expect(run.artifact.prompt[`${prefix}members`]!.inputs).toEqual({ 'items.a.in': [`${prefix}match`, 0], 'items.b.in': ['image', 0] })
      }
      connectedInputs(store.doc)
      expect(store.undo()).toBe(true)
      expect(types(store.doc, 'first').slice(0, 2)).toEqual([expect.objectContaining({ kind: 'variable' }), expect.objectContaining({ kind: 'variable' })])
      expect(store.redo()).toBe(true)
      connectedInputs(loadDocument(JSON.parse(JSON.stringify(store.doc))).document!)
      const b = effectiveOccurrenceTopology(store.doc, resolve, owner).projectedParentLinks
        .find((link) => 'port' in link.to.endpoint && link.to.endpoint.port === 'items.b.in')!
      const removeB = planOccurrenceLinkMutation(store.doc, resolve, { kind: 'disconnect', owner, bodyGraph: 'detail', link: b.identity })
      expect(removeB.ok).toBe(true)
      if (!removeB.ok) throw new Error(JSON.stringify(removeB.diagnostics))
      expect(store.dispatch(removeB.invocation).ok).toBe(true)
      const target = throughAncestors(projected.to.source.endpoint)
      if (target.kind !== 'boundary') throw new Error('member route missing')
      const local = effectiveOccurrenceTopology(store.doc, resolve, owner).links.find((link) => link.identity.kind === 'occurrence')!
      const rewire = planOccurrenceLinkMutation(store.doc, resolve, { kind: 'rewire', owner, bodyGraph: 'detail', link: local.identity,
        to: { ...target, address: { port: asPortId(target.address.port.replace('.a.in', '.b.in')) } } })
      expect(rewire.ok).toBe(true)
      if (!rewire.ok) throw new Error(JSON.stringify(rewire.diagnostics))
      expect(store.dispatch(rewire.invocation).ok).toBe(true)
      const rewiredInputs = (doc: WorkflowDocument) => {
        expect(types(doc, 'first').slice(0, 2)).toEqual([expect.objectContaining({ kind: 'variable' }), expect.objectContaining({ kind: 'variable' })])
        expect(types(doc, 'first').slice(2)).toEqual(concrete('INT', 'INT', 'INT', 'INT'))
        const run = compile({ document: doc, revision: 1, resolve, scope: { kind: 'full' }, connection: asConnectionId('types'), schemaHash: 'types' })
        expect(run.ok, JSON.stringify(!run.ok && run.diagnostics)).toBe(true)
        if (!run.ok) throw new Error('member rewire failed')
        const prefix = depth === 1 ? 'first.' : 'first.detail.'
        expect(run.artifact.prompt[`${prefix}members`]!.inputs).toEqual({ 'items.b.in': [`${prefix}match`, 0] })
      }
      rewiredInputs(store.doc)
      expect(store.undo()).toBe(true)
      expect(types(store.doc, 'first').slice(0, 2)).toEqual(concrete('INT', 'INT'))
      expect(store.redo()).toBe(true)
      rewiredInputs(loadDocument(JSON.parse(JSON.stringify(store.doc))).document!)

      const aliased = JSON.parse(JSON.stringify(document))
      aliased.graphs.detail.nodes.alias = node('alias', 'Members')
      aliased.graphs.detail.boundary.body[0].alsoBinds = [{ kind: 'construct', node: 'alias', port: 'items' }]
      aliased.graphs.root.nodes.observer = node('observer', 'Match')
      aliased.graphs.root.links.outgoing = { id: 'outgoing', from: { node: 'first', port: `${groupId}.a.out` }, to: { node: 'observer', port: 'in' } }
      const outgoing = effectiveOccurrenceTopology(aliased, resolve, owner).projectedParentLinks
        .filter((link) => 'node' in link.to.endpoint && link.to.endpoint.node === 'observer')
      expect(outgoing.map((link) => link.from.endpoint)).toEqual([{ node: 'members', port: 'items.a.out' }])
      const outputStore = new DocumentStore(aliased, coreCommandRegistry(), 200, undefined, () => ({
        kind: 'initial', schemaResolverFor: (doc) => documentResolver(doc, resolve),
      }))
      const matchDriver = effectiveOccurrenceTopology(outputStore.doc, resolve, owner).projectedParentLinks
        .find((link) => 'node' in link.to.endpoint && link.to.endpoint.node === 'match')!
      const unlink = planOccurrenceLinkMutation(outputStore.doc, resolve, { kind: 'disconnect', owner, bodyGraph: 'detail', link: matchDriver.identity })
      expect(unlink.ok).toBe(true)
      if (!unlink.ok) throw new Error(JSON.stringify(unlink.diagnostics))
      expect(outputStore.dispatch(unlink.invocation).ok).toBe(true)
      const source = outgoing[0]!.from.source
      if (source.kind !== 'occurrence') throw new Error('output boundary route missing')
      const route = planOccurrenceLinkMutation(outputStore.doc, resolve, { kind: 'connect', owner, bodyGraph: 'detail', from: throughAncestors(source.endpoint),
        to: { kind: 'body', endpoint: { node: asNodeId('match'), port: asPortId('in') } } })
      expect(route.ok).toBe(true)
      if (!route.ok) throw new Error(JSON.stringify(route.diagnostics))
      const routed = outputStore.dispatch(route.invocation)
      expect(routed.ok, JSON.stringify(routed.diagnostics)).toBe(true)
      const outputInputs = (doc: WorkflowDocument) => {
        expect(types(doc, 'first')).toEqual(concrete('IMAGE', 'IMAGE', 'LATENT', 'LATENT', 'IMAGE', 'IMAGE'))
        expect(types(doc, 'second')).toEqual(concrete('LATENT', 'LATENT', 'IMAGE', 'IMAGE', 'IMAGE', 'IMAGE'))
        const run = compile({ document: doc, revision: 1, resolve, scope: { kind: 'full' }, connection: asConnectionId('types'), schemaHash: 'types' })
        expect(run.ok, JSON.stringify(!run.ok && run.diagnostics)).toBe(true)
        if (!run.ok) throw new Error('persisted construct output failed')
        const prefix = depth === 1 ? 'first.' : 'first.detail.'
        expect(run.artifact.prompt[`${prefix}match`]!.inputs).toEqual({ in: [`${prefix}members`, 0] })
        expect(run.artifact.prompt.observer!.inputs).toEqual({ in: [`${prefix}members`, 0] })
      }
      outputInputs(outputStore.doc)
      expect(outputStore.undo()).toBe(true)
      expect(types(outputStore.doc, 'first').slice(4)).toEqual([expect.objectContaining({ kind: 'variable' }), expect.objectContaining({ kind: 'variable' })])
      expect(outputStore.redo()).toBe(true)
      outputInputs(loadDocument(JSON.parse(JSON.stringify(outputStore.doc))).document!)
    }
  })
})

describe('sections in scenes', () => {
  // Live object_info emits no sections yet, so this uses a synthetic schema:
  // [a] [Advanced: w(INT widget), b, out x], plus a Producer feeding it.
  const sectionedSchema: NodeSchema = {
    type: 'Sectioned',
    displayName: 'Sectioned',
    category: 'test',
    source: 'v3',
    isOutputNode: false,
    body: [
      { kind: 'input', id: 'a', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
      {
        kind: 'section',
        id: 'advanced',
        displayName: 'Advanced',
        rows: [
          {
            kind: 'input',
            id: 'w',
            type: { kind: 'concrete', name: 'INT' },
            optional: false,
            widget: { widgetType: 'INT', options: {} },
          },
          { kind: 'input', id: 'b', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
          { kind: 'output', id: 'x', type: { kind: 'concrete', name: 'IMAGE' } },
        ],
      },
    ],
  }
  const producerSchema: NodeSchema = {
    type: 'Producer',
    displayName: 'Producer',
    category: 'test',
    source: 'v3',
    isOutputNode: false,
    body: [{ kind: 'output', id: 'out0', type: { kind: 'concrete', name: 'IMAGE' } }],
  }
  const consumerSchema: NodeSchema = {
    type: 'Consumer',
    displayName: 'Consumer',
    category: 'test',
    source: 'v3',
    isOutputNode: false,
    body: [{ kind: 'input', id: 'value', type: { kind: 'concrete', name: 'INT' }, optional: false }],
  }
  const synthetic = new Map([
    ['Sectioned', sectionedSchema],
    ['Producer', producerSchema],
    ['Consumer', consumerSchema],
  ])

  function sectionedScene(collapsed: boolean, tapLinked = false, drilled = false, minimized = false) {
    const doc: WorkflowDocument = {
      format: 'dinkster-workflow',
      formatVersion: 1,
      lineage: asLineageId('lin1'),
      root: asGraphDefId('g0'),
      graphs: {
        g0: {
          id: asGraphDefId('g0'),
          name: 'g',
          nodes: {
            p0: { id: asNodeId('p0'), type: 'Producer', values: {} },
            s0: { id: asNodeId('s0'), type: 'Sectioned', values: {} },
            c0: { id: asNodeId('c0'), type: 'Consumer', values: {} },
          },
          links: {
            l1: { id: asLinkId('l1'), from: { node: asNodeId('p0'), port: asPortId('out0') }, to: { node: asNodeId('s0'), port: asPortId('b') } },
            ...(tapLinked ? {
              tap: { id: asLinkId('tap'), from: { node: asNodeId('s0'), tap: asPortId('w') }, to: { node: asNodeId('c0'), port: asPortId('value') } },
            } : {}),
          },
          nets: {
            t2: {
              id: asNetId('t2'),
              name: 'count',
              source: { node: asNodeId('p0'), port: asPortId('out0') },
              sinks: [{ node: asNodeId('s0'), port: asPortId('w') }],
            },
            t3: {
              id: asNetId('t3'),
              name: 'sinkless',
              source: { node: asNodeId('s0'), port: asPortId('x') },
              sinks: [],
            },
          },
          reroutes: {},
          nextOrdinal: 100,
        },
      },
      view: {
        graphs: {
          g0: {
            nodes: {
              p0: { position: { x: 0, y: 0 } },
              c0: { position: { x: 800, y: 0 } },
              s0: {
                position: { x: 400, y: 0 },
                ...(collapsed ? { sections: { advanced: { collapsed: true } } } : {}),
                ...(minimized ? { collapsed: true } : {}),
              },
            },
          },
        },
      },
    }
    if (drilled) {
      ;(doc as any).root = 'root'
      ;(doc as any).graphs.root = {
        id: 'root', name: 'Root',
        nodes: { instance: { id: 'instance', type: '#g0', values: {} } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
      }
      ;(doc as any).view.graphs.root = { nodes: { instance: { position: { x: 0, y: 0 } } } }
    }
    return buildScene({
      document: doc,
      graphId: 'g0',
      resolve: (t) => synthetic.get(t),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
      ...(drilled ? { occurrence: { owner: { instancePath: [], node: asNodeId('instance') }, plannerAvailable: true } } : {}),
    })
  }

  it('expanded: section row renders in place with all member rows and pins', () => {
    const s0 = sectionedScene(false).nodes.find((n) => n.id === 's0')!
    expect(s0.layout.rows.map((r) => r.kind)).toEqual(['ports', 'section', 'widget', 'ports'])
    expect(s0.layout.pins.map((p) => `${p.direction}:${p.portId}`).sort()).toEqual([
      'in:a',
      'in:b',
      'in:w',
      'out:w',
      'out:x',
    ])
  })

  it('minimized Advanced, widget-tap, and named-net endpoints remain resolvable and audit clean', () => {
    const scene = sectionedScene(false, true, false, true)
    const node = scene.nodes.find((candidate) => candidate.id === 's0')!
    const anchorY = node.y + node.layout.headerHeight / 2
    expect(node.layout).toMatchObject({ minimized: true, rows: [] })
    expect(node.layout.pins.map((pin) => `${pin.direction}:${pin.portId}`).sort()).toEqual([
      'in:a',
      'in:b',
      'in:w',
      'out:w',
      'out:x',
    ])
    expect(node.layout.pins.every((pin) => node.y + pin.y === anchorY)).toBe(true)
    for (const link of scene.links) {
      if ((link.from.kind === 'port' || link.from.kind === 'widgetTap') && link.from.node === node.id) {
        expect({ x: link.x1, y: link.y1 }).toEqual({ x: node.x + node.layout.width, y: anchorY })
      }
      if (link.to.kind === 'port' && link.to.node === node.id) {
        expect({ x: link.x2, y: link.y2 }).toEqual({ x: node.x, y: anchorY })
      }
    }
    for (const stub of scene.netStubs.filter((candidate) => candidate.nodeId === node.id)) {
      expect(stub.pinY).toBe(anchorY)
      expect(stub.pinX).toBe(stub.role === 'source' ? node.x + node.layout.width : node.x)
    }
  })

  it('collapsed via view override: member rows hide, height shrinks', () => {
    const open = sectionedScene(false).nodes.find((n) => n.id === 's0')!
    const closed = sectionedScene(true).nodes.find((n) => n.id === 's0')!
    expect(closed.layout.rows.map((r) => r.kind)).toEqual(['ports', 'section'])
    expect(closed.layout.height).toBeLessThan(open.layout.height)
    expect(closed.elaborated?.items.flatMap((item) =>
      item.kind === 'input' && item.apiName !== undefined ? [item.apiName] : [],
    )).toEqual(['a', 'w', 'b'])
    // The folded field still has a row to check its stored value against.
    const fieldIds = (node: typeof open) => node.fieldRows?.flatMap((row) => row.kind === 'widget' ? [row.inputId] : [])
    expect(fieldIds(open)).toBeUndefined()
    expect(fieldIds(closed)).toEqual(['w'])
    expect(fieldIds(sectionedScene(false, false, false, true).nodes.find((n) => n.id === 's0')!)).toEqual(['w'])
  })

  it('link and named-net noodles into a collapsed section anchor on its closed row', () => {
    const scene = sectionedScene(true)
    const s0 = scene.nodes.find((n) => n.id === 's0')!
    const header = s0.layout.rows.find((r) => r.kind === 'section')!
    const pinY = (portId: string) => s0.y + s0.layout.pins.find((p) => p.portId === portId && p.direction === 'in')!.y
    // Both hidden inputs gather on the closed row, as a cluster.
    for (const portId of ['b', 'w']) {
      expect(pinY(portId)).toBeGreaterThan(s0.y + header.y)
      expect(pinY(portId)).toBeLessThan(s0.y + header.y + header.height)
    }
    expect(pinY('b')).not.toBe(pinY('w'))
    // Ordinary link into hidden port b.
    const link = scene.links.find((l) => l.id === 'l1')!
    expect(link.x2).toBe(s0.x)
    expect(link.y2).toBe(pinY('b'))
    // Named-net noodle into hidden widget input w.
    const netLink = scene.links.find((l) => l.netId === 't2')!
    expect(netLink.y2).toBe(pinY('w'))
  })

  it('connected widget tap in a collapsed section keeps a header pin and noodle anchor', () => {
    const scene = sectionedScene(true, true)
    const s0 = scene.nodes.find((n) => n.id === 's0')!
    const header = s0.layout.rows.find((r) => r.kind === 'section')!
    const tapPin = s0.layout.pins.find((p) => p.direction === 'out' && p.portId === 'w' && p.widgetTap === true)!
    const tapLink = scene.links.find((l) => l.id === 'tap')!
    const anchorY = s0.y + tapPin.y

    expect(anchorY).toBeGreaterThan(s0.y + header.y)
    expect(anchorY).toBeLessThan(s0.y + header.y + header.height)
    expect(tapLink.from).toEqual({ kind: 'widgetTap', node: 's0', input: 'w' })
    expect(tapLink.x1).toBe(s0.x + s0.layout.width)
    expect(tapLink.y1).toBe(anchorY)
  })

  it('unconnected widget tap in a collapsed section emits no output anchor', () => {
    const s0 = sectionedScene(true).nodes.find((n) => n.id === 's0')!
    expect(s0.layout.pins.some((p) => p.direction === 'out' && p.portId === 'w' && p.widgetTap === true)).toBe(false)
  })

  it('keeps definition net views on collapsed-section ports in a drilled occurrence', () => {
    const scene = sectionedScene(true, false, true)
    expect(scene.netStubs).toEqual(expect.arrayContaining([
      expect.objectContaining({ netId: 't3', role: 'source', nodeId: 's0', portId: 'x' }),
      expect.objectContaining({ netId: 't2', role: 'sink', nodeId: 's0', portId: 'w' }),
    ]))
  })
})

describe('nodeStatesForGraph', () => {
  it('maps direct runtime ids and aggregates subgraph instance occurrences', () => {
    const scene = sceneOf('exec-subgraph')
    const states: Record<string, NodeProgress> = {
      'n0.n0': { state: 'running', value: 0.5, max: 10 },
      n1: { state: 'pending' },
    }
    const mapped = nodeStatesForGraph(states, scene)
    expect(mapped['n1']).toEqual({ state: 'pending' })
    // The instance aggregates its inner occurrence.
    expect(mapped['n0']).toEqual({ state: 'running', value: 0.5 })
  })

  it('error anywhere inside an instance dominates the aggregate', () => {
    const scene = sceneOf('exec-subgraph')
    const mapped = nodeStatesForGraph({ 'n0.n0': { state: 'error' } }, scene)
    expect(mapped['n0']).toEqual({ state: 'error' })
  })
})

describe('nodeStatesForGraph with resolved runtime ids', () => {
  it('preserves progress for a non-subgraph node resolving to one exact id', () => {
    const scene = sceneOf('exec-subgraph')
    const mapped = nodeStatesForGraph(
      { exact: { state: 'running', value: 0.4 } },
      scene,
      (nodeId) => (nodeId === 'n1' ? ['exact'] : []),
    )
    expect(mapped['n1']).toEqual({ state: 'running', value: 0.4 })
  })

  it('aggregates several resolved ids by severity', () => {
    const scene = sceneOf('exec-subgraph')
    const mapped = nodeStatesForGraph(
      { failed: { state: 'error' }, complete: { state: 'done' } },
      scene,
      (nodeId) => (nodeId === 'n1' ? ['failed', 'complete'] : []),
    )
    expect(mapped['n1']).toEqual({ state: 'error' })
  })

  it('omits a node when resolution is empty', () => {
    const scene = sceneOf('exec-subgraph')
    expect(nodeStatesForGraph({ n1: { state: 'done' } }, scene, () => [])).not.toHaveProperty('n1')
  })

  it('always aggregates resolved ids for a subgraph node', () => {
    const scene = sceneOf('exec-subgraph')
    const mapped = nodeStatesForGraph(
      { innerA: { state: 'running', value: 0.2 }, innerB: { state: 'running', value: 0.6 } },
      scene,
      (nodeId, isSubgraph) => (nodeId === 'n0' && isSubgraph ? ['innerA', 'innerB'] : []),
    )
    expect(mapped['n0']).toEqual({ state: 'running', value: 0.4 })
  })

  it('excludes completed occurrence values from running progress', () => {
    const scene = sceneOf('exec-subgraph')
    const mapped = nodeStatesForGraph(
      { active: { state: 'running', value: 0.4 }, complete: { state: 'done', value: 1 } },
      scene,
      (nodeId, isSubgraph) => (nodeId === 'n0' && isSubgraph ? ['active', 'complete'] : []),
    )
    expect(mapped['n0']).toEqual({ state: 'running', value: 0.4 })
  })

  it('omits aggregate value when no running occurrence reports progress', () => {
    const scene = sceneOf('exec-subgraph')
    const mapped = nodeStatesForGraph(
      { active: { state: 'running' }, complete: { state: 'done', value: 1 } },
      scene,
      (nodeId, isSubgraph) => (nodeId === 'n0' && isSubgraph ? ['active', 'complete'] : []),
    )
    expect(mapped['n0']).toEqual({ state: 'running' })
  })

  it('FR6 non-finite child progress values are excluded from the aggregate', () => {
    const scene = sceneOf('exec-subgraph')
    const invalidValues = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]
    const resolve = (ids: string[]) => nodeStatesForGraph(
      Object.fromEntries(ids.map((id, index) => [id, { state: 'running', value: index === 0 ? 0.5 : invalidValues[index - 1] } as NodeProgress])),
      scene,
      (nodeId, isSubgraph) => (nodeId === 'n0' && isSubgraph ? ids : []),
    )['n0']
    expect(resolve(['finite', 'nan', 'positive-infinity', 'negative-infinity'])).toEqual({ state: 'running', value: 0.5 })
    const onlyNaN = nodeStatesForGraph(
      { invalid: { state: 'running', value: Number.NaN } }, scene,
      (nodeId, isSubgraph) => (nodeId === 'n0' && isSubgraph ? ['invalid'] : []),
    )
    expect(onlyNaN['n0']).toEqual({ state: 'running' })
    for (const value of invalidValues) {
      const onlyInvalid = nodeStatesForGraph(
        { invalid: { state: 'running', value } }, scene,
        (nodeId, isSubgraph) => (nodeId === 'n0' && isSubgraph ? ['invalid'] : []),
      )
      expect(onlyInvalid['n0']).toEqual({ state: 'running' })
    }
  })

})

describe('named nets in scenes', () => {
  // Producer.out0 feeds two consumers through net 'latents'; the view decides
  // whether that renders as noodles or as collapsed endpoint tags.
  const producer: NodeSchema = {
    type: 'Producer',
    displayName: 'Producer',
    category: 'test',
    source: 'v3',
    isOutputNode: false,
    body: [{ kind: 'output', id: 'out0', type: { kind: 'concrete', name: 'LATENT' } }],
  }
  const consumer: NodeSchema = {
    type: 'Consumer',
    displayName: 'Consumer',
    category: 'test',
    source: 'v3',
    isOutputNode: false,
    body: [{ kind: 'input', id: 'in0', type: { kind: 'concrete', name: 'LATENT' }, optional: false }],
  }
  const synthetic = new Map([
    ['Producer', producer],
    ['Consumer', consumer],
  ])

  function netScene(collapsed: boolean, name = 'latents', guideNets?: readonly string[]) {
    const doc: WorkflowDocument = {
      format: 'dinkster-workflow',
      formatVersion: 1,
      lineage: asLineageId('lin1'),
      root: asGraphDefId('g0'),
      graphs: {
        g0: {
          id: asGraphDefId('g0'),
          name: 'g',
          nodes: {
            p0: { id: asNodeId('p0'), type: 'Producer', values: {} },
            c1: { id: asNodeId('c1'), type: 'Consumer', values: {} },
            c2: { id: asNodeId('c2'), type: 'Consumer', values: {} },
          },
          links: {},
          nets: {
            t9: {
              id: asNetId('t9'),
              name,
              source: { node: asNodeId('p0'), port: asPortId('out0') },
              sinks: [
                { node: asNodeId('c1'), port: asPortId('in0') },
                { node: asNodeId('c2'), port: asPortId('in0') },
              ],
            },
          },
          reroutes: {},
          nextOrdinal: 100,
        },
      },
      view: {
        graphs: {
          g0: {
            nodes: {
              p0: { position: { x: 0, y: 0 } },
              c1: { position: { x: 500, y: 0 } },
              c2: { position: { x: 500, y: 300 } },
            },
            ...(collapsed ? { collapsedNets: ['t9'] } : {}),
            ...(guideNets !== undefined ? { guideNets } : {}),
          },
        },
      },
    }
    return buildScene({
      document: doc,
      graphId: 'g0',
      resolve: (t) => synthetic.get(t),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
    })
  }

  it('visible net: one labeled noodle per sink plus authorable endpoint views', () => {
    const scene = netScene(false)
    expect(scene.netStubs).toHaveLength(3)
    const netLinks = scene.links.filter((l) => l.netId === 't9')
    expect(netLinks).toHaveLength(2)
    expect(netLinks.map((l) => l.id).sort()).toEqual(['t9:0', 't9:1'])
    expect(netLinks.every((l) => l.netName === 'latents')).toBe(true)
    expect(netLinks.every((l) => l.typeName === 'LATENT')).toBe(true)
  })

  it('anchors offset tag geometry to the owning node so tags follow node moves', () => {
    const base = netScene(false)
    const p0 = base.nodes.find((n) => n.id === 'p0')!
    const c1 = base.nodes.find((n) => n.id === 'c1')!
    const doc = {
      format: 'dinkster-workflow' as const,
      formatVersion: 1 as const,
      lineage: asLineageId('lin1'),
      root: asGraphDefId('g0'),
      graphs: {
        g0: {
          id: asGraphDefId('g0'), name: 'g',
          nodes: Object.fromEntries(base.nodes.map((n) => [n.id, n.node])),
          links: {},
          nets: { t9: { id: asNetId('t9'), name: 'latents', source: { node: asNodeId('p0'), port: asPortId('out0') }, sinks: [{ node: asNodeId('c1'), port: asPortId('in0') }] } },
          reroutes: {}, nextOrdinal: 100,
        },
      },
      view: { graphs: { g0: { nodes: Object.fromEntries(base.nodes.map((n) => [n.id, { position: { x: n.x, y: n.y } }])) } } },
      ext: {
        'dinkster.netViews': [
          { graphId: 'g0', netId: 't9', role: 'source', offset: { x: 30, y: -10 } },
          { graphId: 'g0', netId: 't9', role: 'sink', to: { node: 'c1', port: 'in0' }, offset: { x: -25, y: 40 } },
        ],
      },
    } satisfies WorkflowDocument
    const scene = buildScene({ document: doc, graphId: 'g0', resolve: (t) => synthetic.get(t), tokens: defaultTokens, measure, widgetMeasure })
    const source = scene.netStubs.find((stub) => stub.role === 'source')!
    const sink = scene.netStubs.find((stub) => stub.role === 'sink')!
    expect(source).toMatchObject({ x: p0.x + 30, y: p0.y - 10, authored: true })
    expect(source.authoredAbsolute).toBeUndefined()
    expect(sink).toMatchObject({ x: c1.x - 25, y: c1.y + 40, authored: true })
    expect(sink.authoredAbsolute).toBeUndefined()
  })

  it('collapsed net: hidden noodles for connectivity, one source tag + one tag per sink', () => {
    const scene = netScene(true)
    // The links stay in the scene so pin styling, widget suppression, and
    // gestures treat sinks as connected; `hidden` keeps them unpainted.
    const netLinks = scene.links.filter((l) => l.netId === 't9')
    expect(netLinks).toHaveLength(2)
    expect(netLinks.every((l) => l.hidden === true)).toBe(true)
    expect(scene.netStubs).toHaveLength(3)
    const roles = scene.netStubs.map((s) => `${s.role}:${s.nodeId}`).sort()
    expect(roles).toEqual(['sink:c1', 'sink:c2', 'source:p0'])
    expect(scene.netStubs.every((s) => s.name === 'latents' && s.typeName === 'LATENT')).toBe(true)
  })

  it('legacy guide entries add no scene adornment', () => {
    const guided = netScene(true, 'latents', ['t9'])
    expect(guided).toEqual(netScene(true))
  })

  it('tag geometry: source tags sit right of the pin, sink tags left, centered on it', () => {
    const scene = netScene(true)
    const p0 = scene.nodes.find((n) => n.id === 'p0')!
    const source = scene.netStubs.find((s) => s.role === 'source')!
    const sourceWidth = measure('latents', 'label') + NET_STUB_PAD_X * 2
    const sinkWidth = measure('latents', 'label') + NET_STUB_PAD_X * 2
    expect(source.width).toBe(sourceWidth)
    expect(source.pinX).toBe(p0.x + p0.layout.width)
    expect(source.x).toBe(source.pinX + NET_STUB_GAP)
    expect(source.y).toBe(source.pinY - NET_STUB_HEIGHT / 2)

    const c1 = scene.nodes.find((n) => n.id === 'c1')!
    const sink = scene.netStubs.find((s) => s.nodeId === 'c1')!
    expect(sink.pinX).toBe(c1.x)
    expect(sink.x).toBe(sink.pinX - NET_STUB_GAP - sinkWidth)
  })
})

describe('solver verdicts on scene edges', () => {
  // A proven type conflict must be marked on the noodle itself. 'unknown'
  // verdicts (wildcard endpoints) deliberately stay unmarked - only
  // demonstrated incompatibility earns error paint.
  const typed = (name: string): { kind: 'concrete'; name: string } => ({ kind: 'concrete', name })
  const producerOf = (type: string, out: string): NodeSchema => ({
    type: `P${out}`, displayName: type, category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'out', type: typed(type) }],
  })
  const sink: NodeSchema = {
    type: 'SinkLatent', displayName: 'Sink', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'in', type: typed('LATENT'), optional: false }],
  }
  const imageSink: NodeSchema = {
    type: 'SinkImage', displayName: 'Image sink', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'input', id: 'in', type: typed('IMAGE'), optional: false }],
  }
  const variable = { kind: 'variable' as const, templateId: 'T' }
  const variableSwitch: NodeSchema = {
    type: 'VariableSwitch', displayName: 'Variable switch', category: 'test', source: 'v3', isOutputNode: false,
    body: [
      { kind: 'input', id: 'in', type: variable, optional: false },
      { kind: 'output', id: 'out', type: variable },
    ],
  }
  const synthetic = new Map<string, NodeSchema>([
    ['PIMG', producerOf('IMAGE', 'IMG')],
    ['PLAT', producerOf('LATENT', 'LAT')],
    ['SinkLatent', sink],
    ['SinkImage', imageSink],
    ['VariableSwitch', variableSwitch],
  ])

  function verdictScene(kind: 'link' | 'net' | 'variable') {
    const conn =
      kind === 'link'
        ? {
            links: {
              bad: { id: asLinkId('bad'), from: { node: asNodeId('img'), port: asPortId('out') }, to: { node: asNodeId('c1'), port: asPortId('in') } },
              good: { id: asLinkId('good'), from: { node: asNodeId('lat'), port: asPortId('out') }, to: { node: asNodeId('c2'), port: asPortId('in') } },
            },
            nets: {},
          }
        : kind === 'net'
          ? {
            links: {},
            nets: {
              n: {
                id: asNetId('n'),
                name: 'feed',
                source: { node: asNodeId('img'), port: asPortId('out') },
                sinks: [
                  { node: asNodeId('c1'), port: asPortId('in') },
                  { node: asNodeId('cImage'), port: asPortId('in') },
                ],
              },
            },
          }
          : {
              links: {
                intoVariable: { id: asLinkId('intoVariable'), from: { node: asNodeId('img'), port: asPortId('out') }, to: { node: asNodeId('sw'), port: asPortId('in') } },
                outOfVariable: { id: asLinkId('outOfVariable'), from: { node: asNodeId('sw'), port: asPortId('out') }, to: { node: asNodeId('c1'), port: asPortId('in') } },
              },
              nets: {},
            }
    const doc: WorkflowDocument = {
      format: 'dinkster-workflow',
      formatVersion: 1,
      lineage: asLineageId('lin1'),
      root: asGraphDefId('g0'),
      graphs: {
        g0: {
          id: asGraphDefId('g0'),
          name: 'g',
          nodes: {
            img: { id: asNodeId('img'), type: 'PIMG', values: {} },
            lat: { id: asNodeId('lat'), type: 'PLAT', values: {} },
            c1: { id: asNodeId('c1'), type: 'SinkLatent', values: {} },
            c2: { id: asNodeId('c2'), type: 'SinkLatent', values: {} },
            cImage: { id: asNodeId('cImage'), type: 'SinkImage', values: {} },
            sw: { id: asNodeId('sw'), type: 'VariableSwitch', values: {} },
          },
          ...conn,
          reroutes: {},
          nextOrdinal: 100,
        },
      },
      view: { graphs: { g0: { nodes: {}, ...(kind === 'net' ? { collapsedNets: ['n'] } : {}) } } },
    }
    return buildScene({
      document: doc,
      graphId: 'g0',
      resolve: (t) => synthetic.get(t),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
    })
  }

  it('solves region occurrences through their list contract', () => {
    const image = typed('IMAGE')
    const listImage = { kind: 'list' as const, element: image }
    const source: NodeSchema = {
      type: 'ListSource', displayName: 'List source', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'images', type: listImage }],
    }
    const bodyNode: NodeSchema = {
      type: 'BodyNode', displayName: 'Body node', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'image', type: image, optional: false },
        { kind: 'output', id: 'image', type: image },
      ],
    }
    const listSink: NodeSchema = {
      type: 'ListSink', displayName: 'List sink', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'input', id: 'images', type: listImage, optional: false }],
    }
    const doc: WorkflowDocument = {
      format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('region-solve'), root: asGraphDefId('root'),
      graphs: {
        root: {
          id: asGraphDefId('root'), name: 'Root',
          nodes: {
            source: { id: asNodeId('source'), type: source.type, values: {} },
            loopA: { id: asNodeId('loopA'), type: '#body', values: {}, region: { kind: 'map', elementPorts: ['item'] } },
            loopB: { id: asNodeId('loopB'), type: '#body', values: {}, region: { kind: 'map', elementPorts: ['item'] } },
            sink: { id: asNodeId('sink'), type: listSink.type, values: {} },
          },
          links: {
            intoLoop: { id: asLinkId('intoLoop'), from: { node: asNodeId('source'), port: asPortId('images') }, to: { node: asNodeId('loopA'), port: asPortId('item') } },
            betweenLoops: { id: asLinkId('betweenLoops'), from: { node: asNodeId('loopA'), port: asPortId('result') }, to: { node: asNodeId('loopB'), port: asPortId('item') } },
            outOfLoop: { id: asLinkId('outOfLoop'), from: { node: asNodeId('loopB'), port: asPortId('result') }, to: { node: asNodeId('sink'), port: asPortId('images') } },
          },
          nets: {}, reroutes: {}, nextOrdinal: 4,
        },
        body: {
          id: asGraphDefId('body'), name: 'Body',
          nodes: { work: { id: asNodeId('work'), type: bodyNode.type, values: {} } },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
          boundary: boundaryOf(
            [{ id: asPortId('item'), binds: { kind: 'port', node: asNodeId('work'), port: asPortId('image') } }],
            [{ id: asPortId('result'), binds: { kind: 'port', node: asNodeId('work'), port: asPortId('image') } }],
          ),
        },
      },
      view: { graphs: { root: { nodes: {} }, body: { nodes: {} } } },
    }
    const base = (type: string) => [source, bodyNode, listSink].find((schema) => schema.type === type)
    const scene = buildScene({
      document: doc, graphId: 'root', resolve: documentResolver(doc, base),
      tokens: defaultTokens, measure, widgetMeasure,
    })

    expect(scene.diagnostics.filter((diagnostic) =>
      diagnostic.code === 'solve.listIntoScalar' || diagnostic.code === 'solve.scalarIntoList')).toEqual([])
    expect(scene.links.map((link) => link.mismatch)).toEqual([undefined, undefined, undefined])
    const loopPins = scene.nodes.find((node) => node.id === 'loopA')!.layout.pins
    expect(loopPins.find((pin) => pin.portId === 'item')?.type).toEqual(listImage)
    expect(loopPins.find((pin) => pin.portId === 'result')?.type).toEqual(listImage)

    const drilled = buildScene({
      document: doc, graphId: 'body', resolve: documentResolver(doc, base),
      tokens: defaultTokens, measure, widgetMeasure,
      occurrence: { owner: { instancePath: [], node: asNodeId('loopB') }, plannerAvailable: true },
    })
    expect(drilled.diagnostics.filter((diagnostic) =>
      diagnostic.code === 'solve.listIntoScalar' || diagnostic.code === 'solve.scalarIntoList')).toEqual([])
  })

  it('an incompatible link is marked mismatch; a compatible one is not', () => {
    const scene = verdictScene('link')
    const bad = scene.links.find((l) => l.id === 'bad')!
    expect(bad.mismatch).toBe(true)
    expect(bad.mismatchKind).toBe('warning')
    expect(bad.diagnostics).toEqual([
      expect.objectContaining({ code: 'solve.linkMismatch', message: 'Sink: in needs latent data, but IMAGE sends an image.' }),
    ])
    const good = scene.links.find((l) => l.id === 'good')!
    expect(good.mismatch).toBeUndefined()
    expect(good.diagnostics).toBeUndefined()
    // The same conflict also rides the generic diagnostics channel.
    expect(scene.diagnostics.some((d) => d.severity === 'warning' || d.severity === 'error')).toBe(true)
  })

  it('a net fan-out attributes diagnostics only to the mismatched sink', () => {
    const scene = verdictScene('net')
    const [bad, good] = scene.links.filter((l) => l.netId === 'n')
    expect(bad).toMatchObject({
      mismatch: true,
      mismatchKind: 'warning',
      diagnostics: [expect.objectContaining({ code: 'solve.linkMismatch' })],
    })
    expect(good!.mismatch).toBeUndefined()
    expect(good!.diagnostics).toBeUndefined()
    expect(scene.netStubs.find((stub) => stub.role === 'source')!.mismatch).toBe(true)
    expect(scene.netStubs.find((stub) => stub.role === 'source')!.mismatchKind).toBe('warning')
    expect(scene.netStubs.find((stub) => stub.nodeId === 'c1')!.mismatch).toBe(true)
    expect(scene.netStubs.find((stub) => stub.nodeId === 'c1')!.mismatchKind).toBe('warning')
    expect(scene.netStubs.find((stub) => stub.nodeId === 'cImage')!.mismatch).toBeUndefined()
  })

  it('a variable conflict is retained on every contributing mismatch noodle', () => {
    const links = verdictScene('variable').links
    expect(links).toHaveLength(2)
    for (const link of links) {
      expect(link.mismatch).toBe(true)
      expect(link.mismatchKind).toBe('warning')
      expect(link.diagnostics).toEqual([
        expect.objectContaining({ code: 'solve.varConflict', message: 'Variable switch: in receives an image, but its output feeds in of Sink, which needs latent data.' }),
      ])
    }
  })
})

describe('groups', () => {

  it('initializes legacy membership with full bounds and keeps stored membership independent of bounds', () => {
    const scene = sceneOf('subgraph')
    const group = scene.groups[0]!
    expect(nodesInGroup(scene, group).sort()).toEqual(['n0', 'n1'])
    const stored = { ...scene, groupMembership: { nodes: { n0: group.id }, reroutes: {}, groups: {}, boundary: {} } }
    expect(nodesInGroup(stored, group)).toEqual(['n0'])
    expect(nodesInGroup(stored, { ...group, x: -5_000, y: -5_000, width: 10, height: 10 })).toEqual(['n0'])
  })

})

describe('boundary pseudo-nodes', () => {
  it('shows every accepted kind on unwired input and matching outputs, and the source kind once wired', () => {
    const media: NodeSchema = {
      type: 'Media', displayName: 'Media', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'typeChoice', id: 'input', typeVariable: 'T', required: true, default: 'image', rows: [], variants: [
        { key: 'image', type: { kind: 'concrete', name: 'IMAGE' }, rows: [] },
        { key: 'mask', type: { kind: 'concrete', name: 'MASK' }, rows: [] },
        { key: 'video', type: { kind: 'concrete', name: 'VIDEO' }, rows: [] },
      ] }, { kind: 'output', id: 'result', type: { kind: 'variable', templateId: 'T' } },
      { kind: 'output', id: 'list', type: { kind: 'list', element: { kind: 'variable', templateId: 'T' } } },
      { kind: 'output', id: 'size', type: { kind: 'concrete', name: 'INT' } }],
    }
    const source: NodeSchema = { ...media, type: 'Source', body: [
      { kind: 'output', id: 'mask', type: { kind: 'concrete', name: 'MASK' } },
    ] }
    const document = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'unwired-kinds', root: 'root',
      graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 2, nets: {}, reroutes: {}, links: {}, nodes: {
        source: { id: 'source', type: 'Source', values: {} },
        media: { id: 'media', type: 'Media', values: {}, dynamic: { input: { selected: 'mask' } } },
      } } }, view: { graphs: {} },
    }).document!
    const resolve = (type: string) => type === 'Media' ? media : source
    const store = new DocumentStore(document, coreCommandRegistry([], resolve))
    const pin = (id = 'input') => buildScene({ document: store.doc, graphId: 'root', resolve,
      tokens: defaultTokens, measure, widgetMeasure }).nodes.find(node => node.id === 'media')!.layout.pins
      .find(pin => pin.portId === id)!
    expect(pin().type).toEqual({ kind: 'union', names: ['IMAGE', 'MASK', 'VIDEO'] })
    expect(pin('result').type).toEqual({ kind: 'union', names: ['IMAGE', 'MASK', 'VIDEO'] })
    expect(pin('list').type).toEqual({ kind: 'list', element: { kind: 'union', names: ['IMAGE', 'MASK', 'VIDEO'] } })
    expect(pin('size').type).toEqual({ kind: 'concrete', name: 'INT' })
    expect(store.dispatch({ command: 'link.connect', params: { graphId: 'root',
      from: { node: 'source', port: 'mask' }, to: { node: 'media', port: 'input' } } }).ok).toBe(true)
    expect(pin().type).toEqual({ kind: 'concrete', name: 'MASK' })
    expect(pin('result').type).toEqual({ kind: 'concrete', name: 'MASK' })
    expect(pin('list').type).toEqual({ kind: 'list', element: { kind: 'concrete', name: 'MASK' } })
    expect(store.undo()).toBe(true)
    expect(pin().type).toEqual({ kind: 'union', names: ['IMAGE', 'MASK', 'VIDEO'] })
    expect(pin('result').type).toEqual({ kind: 'union', names: ['IMAGE', 'MASK', 'VIDEO'] })
  })

  it('keeps type-choice input names consistent after boundary replacement and Undo', () => {
    const schema: NodeSchema = {
      type: 'Picture', displayName: 'Picture', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'typeChoice', id: 'input', required: true, rows: [], variants: [
        { key: 'image', type: { kind: 'concrete', name: 'IMAGE' }, rows: [] },
        { key: 'mask', type: { kind: 'concrete', name: 'MASK' }, rows: [] },
      ] }],
    }
    for (const keepUnusedPins of [false, true]) for (const displayName of [undefined, 'My picture']) {
      const document = loadDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'boundary-names', root: 'root',
        graphs: {
          root: { id: 'root', name: 'Root', nodes: { use: { id: 'use', type: '#body', values: {} } },
            links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 },
          body: { id: 'body', name: 'Body', nodes: { work: { id: 'work', type: 'Picture', values: {},
            dynamic: { input: { selected: 'image' } } } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
            keepUnusedPins, boundary: { body: [
              { kind: 'input', id: 'original', displayName: 'Original picture', binds: { kind: 'port', node: 'work', port: 'input' } },
              { kind: 'input', id: 'replacement', ...(displayName === undefined ? {} : { displayName }),
                binds: { kind: 'unbound', type: { kind: 'concrete', name: 'IMAGE' } } },
            ] } },
        }, view: { graphs: {} },
      }).document!
      const store = new DocumentStore(document, coreCommandRegistry())
      const labels = (graphId: string) => {
        const scene = buildScene({ document: store.doc, graphId,
          resolve: documentResolver(store.doc, (type) => type === schema.type ? schema : undefined),
          tokens: defaultTokens, measure, widgetMeasure })
        const pins = graphId === 'root' ? scene.nodes.find((node) => node.id === 'use')!.layout.pins
          : scene.boundaryNodes.find((node) => node.side === 'inputs')!.layout.pins
        return pins.filter((pin) => pin.portId !== '__add__').map((pin) => [pin.portId, pin.label])
      }
      const before = labels('root')
      expect(labels('body')).toEqual(before)
      expect(store.dispatch({ command: 'batch', params: { invocations: [
        { command: 'boundary.unbind', params: { graphId: 'body', side: 'inputs', itemId: 'original', node: 'work', port: 'input' } },
        { command: 'boundary.addBinding', params: { graphId: 'body', itemId: 'replacement', node: 'work', port: 'input' } },
      ] } }).ok).toBe(true)
      expect(labels('root')).toEqual([['replacement', displayName ?? 'input']])
      expect(labels('body')).toEqual([['replacement', displayName ?? 'input']])
      expect(store.undo()).toBe(true)
      expect(labels('root')).toEqual(before)
      expect(labels('body')).toEqual(before)
    }
  })

  it.each(['local', 'shared'] as const)('keeps %s panels fixed through graph edits and undo without changing an opened document', async (kind) => {
    const doc = loadDocument(readJson('fixtures/workflows/exec-subgraph.json')).document as WorkflowDocument
    const options = {
      boundaryPositionsFor: (document: WorkflowDocument, graphId: string) => boundaryPositions({
        document, graphId,
        resolve: documentResolver(document, (type) => schemas.get(type)),
        tokens: defaultTokens, measure, widgetMeasure,
      }),
    }
    const session = kind === 'local'
      ? createLocalSession(doc, coreCommandRegistry(), options)
      : await connectSharedSession({
        sessionId: 'panels',
        fetchSnapshot: async () => ({ revision: 0, document: doc }),
        fetchOps: async () => ({ kind: 'ops', ops: [] }),
        postOp: () => new Promise(() => {}),
        putSnapshot: async () => ({ kind: 'ok' }),
        sendPresence: () => {}, onEvent: () => () => {}, close: () => {},
      }, coreCommandRegistry(), { ...options, actorId: 'panels' })
    const scene = () => buildScene({
      document: session.doc, graphId: 'g1',
      resolve: documentResolver(session.doc, (type) => schemas.get(type)),
      tokens: defaultTokens, measure, widgetMeasure,
    })
    const panels = () => scene().boundaryNodes.map(({ side, x, y }) => ({ side, x, y }))
    const original = panels()
    expect(session.doc).toEqual(doc)
    expect(session.canUndo).toBe(false)
    expect(session.dispatch({ command: 'node.move', params: {
      graphId: 'g1', positions: { n0: { x: -300, y: -100 } },
    } }).ok).toBe(true)
    expect(panels()).toEqual(original)
    expect(session.undo()).toBe(true)
    expect(session.doc.view.graphs.g1!.nodes.n0!.position).toEqual({ x: 100, y: 100 })
    expect(panels()).toEqual(original)
    expect(session.canUndo).toBe(false)
    expect(session.redo()).toBe(true)
    expect(panels()).toEqual(original)
    expect(session.dispatch({ command: 'subgraph.import', params: {
      graphs: { g2: { ...doc.graphs.g1!, id: 'g2' } },
      view: { g2: doc.view.graphs.g1! },
    } as unknown as Json }).ok).toBe(true)
    expect(session.doc.view.graphs.g2!.boundary).toEqual(session.doc.view.graphs.g1!.boundary)
    expect(session.undo()).toBe(true)
    expect(session.doc.graphs.g2).toBeUndefined()
    while (session.canUndo) expect(session.undo()).toBe(true)
    expect(session.dispatch({ command: 'view.moveBoundaryNode', params: {
      graphId: 'g1', side: 'inputs', position: { x: 200, y: 300 },
    } }).ok).toBe(true)
    expect(panels().find(({ side }) => side === 'inputs')).toEqual({ side: 'inputs', x: 200, y: 300 })
    expect(session.undo()).toBe(true)
    expect(panels()).toEqual(original)
    expect(session.redo()).toBe(true)
    expect(panels().find(({ side }) => side === 'inputs')).toEqual({ side: 'inputs', x: 200, y: 300 })
    const before = scene()
    const beforeView = session.doc.view.graphs.g1!
    const input = before.boundaryNodes.find((node) => node.side === 'inputs')!
    const output = before.boundaryNodes.find((node) => node.side === 'outputs')!
    expect(session.dispatch({ command: 'boundary.renameItem', params: {
      graphId: 'g1', side: 'inputs', itemId: 'color', displayName: 'A much longer color input name to make this box grow',
    } }).ok).toBe(true)
    const grown = scene().boundaryNodes.find((node) => node.side === 'inputs')!
    expect(grown.layout.width).toBeGreaterThan(input.layout.width)
    expect(grown.x + grown.layout.width).toBe(input.x + input.layout.width)
    expect(grown.y).toBe(input.y)
    expect(session.doc.view.graphs.g1!.nodes).toEqual(beforeView.nodes)
    expect(session.dispatch({ command: 'boundary.renameItem', params: {
      graphId: 'g1', side: 'outputs', itemId: 'image', displayName: 'A much longer image output name to make this box grow',
    } }).ok).toBe(true)
    const grownOutput = scene().boundaryNodes.find((node) => node.side === 'outputs')!
    expect(grownOutput.layout.width).toBeGreaterThan(output.layout.width)
    expect(grownOutput.x).toBe(output.x)
    expect(session.dispatch({ command: 'view.moveBoundaryNode', params: {
      graphId: 'g1', side: 'inputs', position: { x: -700, y: 220 },
    } }).ok).toBe(true)
    expect(panels().find(({ side }) => side === 'inputs')).toEqual({ side: 'inputs', x: -700, y: 220 })
    expect(session.undo()).toBe(true)
    expect(session.undo()).toBe(true)
    expect(session.undo()).toBe(true)
    expect(scene().boundaryNodes).toEqual(before.boundaryNodes)
    expect(session.doc.view.graphs.g1).toEqual(beforeView)
    if ('close' in session && typeof session.close === 'function') session.close()
  })

  /** exec-subgraph fixture, optionally with saved boundary view positions. */
  function g1SceneWith(boundary?: {
    inputs?: { position: { x: number; y: number } }
    outputs?: { position: { x: number; y: number } }
  }) {
    const doc = loadDocument(readJson('fixtures/workflows/exec-subgraph.json')).document as WorkflowDocument
    const patched: WorkflowDocument = boundary
      ? {
          ...doc,
          view: {
            ...doc.view,
            graphs: { ...doc.view.graphs, g1: { ...doc.view.graphs['g1']!, boundary } },
          },
        }
      : doc
    return buildScene({
      document: patched,
      graphId: 'g1',
      resolve: documentResolver(patched, (t) => schemas.get(t)),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
    })
  }

  it.each(['map', 'repeat'] as const)('shows the immediate round and preserves entered pin names for %s', (kind) => {
    const original = loadDocument(readJson('fixtures/workflows/exec-subgraph.json')).document as WorkflowDocument
    const document = structuredClone(original)
    ;(document.graphs.g0!.nodes as Record<string, unknown>).n0 = {
      ...document.graphs.g0!.nodes.n0!,
      region: { kind, elementPorts: ['color'] },
    }
    ;(document as any).occurrenceTopologies = {
      n0: {
        owner: { instancePath: [], node: 'n0' }, bodyGraph: 'g1', nextOrdinal: 1,
        links: {
          l0: {
            id: 'l0',
            from: { kind: 'body', endpoint: { node: '$region', port: 'index' } },
            to: { kind: 'body', endpoint: { node: 'n0', port: 'width' } },
          },
        },
      },
    }
    const drilled = buildScene({
      document,
      graphId: 'g1',
      resolve: documentResolver(document, (type) => schemas.get(type)),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
      occurrence: { owner: { instancePath: [], node: asNodeId('n0') }, plannerAvailable: true },
    })
    const index = drilled.boundaryNodes.find((node) => node.side === 'inputs')!.layout.pins.find((pin) => pin.regionIndex)
    expect(index).toMatchObject({
      portId: '@region:index', direction: 'out',
      type: { kind: 'concrete', name: 'INT' },
    })
    expect(drilled.boundaryNodes.find((node) => node.side === 'inputs')!.layout.rows).toContainEqual(expect.objectContaining({
      output: expect.objectContaining({ portId: '@region:index', label: kind === 'repeat' ? 'counter' : 'round', regionIndex: true }),
    }))
    expect(drilled.links).toContainEqual(expect.objectContaining({
      from: { kind: 'boundary', side: 'inputs', item: '@region:index' },
      to: { kind: 'port', node: 'n0', port: 'width' },
      effectiveIdentity: { kind: 'occurrence', owner: { instancePath: [], node: 'n0' }, linkId: 'l0' },
    }))

    const ordinary = buildScene({
      document: original,
      graphId: 'g1',
      resolve: documentResolver(original, (type) => schemas.get(type)),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
      occurrence: { owner: { instancePath: [], node: asNodeId('n0') }, plannerAvailable: true },
    })
    expect(ordinary.boundaryNodes.flatMap((node) => node.layout.pins).some((pin) => pin.regionIndex)).toBe(false)
    if (kind === 'repeat') {
      expect(drilled.boundaryNodes.find((node) => node.side === 'outputs')!.layout.rows).toContainEqual(expect.objectContaining({
        input: expect.objectContaining({ portId: '@region:until', label: 'until', regionUntil: true }),
      }))
      const labels = (scene: Scene) => scene.boundaryNodes.flatMap((node) => node.layout.rows
        .flatMap((row) => row.kind !== 'ports' ? [] : [row.input, row.output]
          .flatMap((pin) => pin === undefined || pin.regionIndex || pin.regionUntil ? [] : [[node.side, pin.portId, pin.label]])))
      expect(labels(drilled)).toEqual(labels(ordinary))
    }
    expect(sceneOf('exec-subgraph').boundaryNodes).toEqual([])
  })

  it('initializes fully enclosed legacy boundary panels as group members', () => {
    const scene = g1SceneWith({ inputs: { position: { x: 100, y: 100 } } })
    const inputs = scene.boundaryNodes.find((node) => node.side === 'inputs')!
    const group = {
      id: 'group', title: 'Boundary', x: inputs.x - 10, y: inputs.y - 10,
      width: inputs.layout.width + 20, height: inputs.layout.height + 20,
    }
    expect(boundaryNodesInGroup({ ...scene, groups: [group] }, group)).toContain('inputs')
  })

  it('a definition derives Inputs (pins face out) and Outputs (pins face in)', () => {
    const scene = g1SceneWith()
    expect(scene.boundaryNodes.map((b) => b.side).sort()).toEqual(['inputs', 'outputs'])
    const inputs = scene.boundaryNodes.find((b) => b.side === 'inputs')!
    const outputs = scene.boundaryNodes.find((b) => b.side === 'outputs')!
    expect(inputs.layout.title).toBe('Inputs')
    expect(outputs.layout.title).toBe('Outputs')
    // The Inputs panel FEEDS the graph, so its pin is an output; symmetric
    // for the Outputs panel. Pin portId is the boundary item id; each panel
    // ends with the blank "expose..." slot.
    expect(inputs.layout.pins).toHaveLength(2)
    expect(inputs.layout.pins[0]).toMatchObject({ portId: 'color', direction: 'out' })
    expect(inputs.layout.pins[1]).toMatchObject({ portId: '__add__', direction: 'out', ghost: true })
    expect(outputs.layout.pins).toHaveLength(2)
    expect(outputs.layout.pins[0]).toMatchObject({ portId: 'image', direction: 'in' })
    expect(outputs.layout.pins[1]).toMatchObject({ portId: '__add__', direction: 'in', ghost: true })
  })

  it('pin types mirror the derived instance schema (inside == outside)', () => {
    const scene = g1SceneWith()
    const inputs = scene.boundaryNodes.find((b) => b.side === 'inputs')!
    const outputs = scene.boundaryNodes.find((b) => b.side === 'outputs')!
    // #g1's derived schema: promoted INT widget input 'color', IMAGE output.
    expect(inputs.layout.pins[0]!.type).toEqual({ kind: 'concrete', name: 'INT' })
    expect(outputs.layout.pins[0]!.type).toEqual({ kind: 'concrete', name: 'IMAGE' })
  })

  it('binding noodles are synthetic, boundary-flagged, and pin-anchored on both ends', () => {
    const scene = g1SceneWith()
    const bLinks = scene.links.filter((l) => l.boundary)
    expect(bLinks.map((l) => l.id).sort()).toEqual(['boundary:inputs:color', 'boundary:outputs:image'])

    const inputs = scene.boundaryNodes.find((b) => b.side === 'inputs')!
    const inLink = bLinks.find((l) => l.id === 'boundary:inputs:color')!
    expect(inLink.from).toEqual({ kind: 'boundary', side: 'inputs', item: 'color' })
    expect(inLink.to).toMatchObject({ kind: 'port', node: 'n0', port: 'color' })
    // From: the Inputs panel's right edge at its pin row.
    expect(inLink.x1).toBe(inputs.x + inputs.layout.width)
    expect(inLink.y1).toBe(inputs.y + inputs.layout.pins[0]!.y)
    // To: the inner node's left edge at the bound (widget-backed) pin - the
    // binding itself keeps that pin alive.
    const n0 = scene.nodes.find((n) => n.id === 'n0')!
    const innerIn = n0.layout.pins.find((p) => p.direction === 'in' && p.portId === 'color')!
    expect(inLink.x2).toBe(n0.x)
    expect(inLink.y2).toBe(n0.y + innerIn.y)

    const outputs = scene.boundaryNodes.find((b) => b.side === 'outputs')!
    const outLink = bLinks.find((l) => l.id === 'boundary:outputs:image')!
    expect(outLink.from).toMatchObject({ kind: 'port', node: 'n0', port: 'out0' })
    expect(outLink.to).toEqual({ kind: 'boundary', side: 'outputs', item: 'image' })
    const innerOut = n0.layout.pins.find((p) => p.direction === 'out' && p.portId === 'out0')!
    expect(outLink.x1).toBe(n0.x + n0.layout.width)
    expect(outLink.y1).toBe(n0.y + innerOut.y)
    expect(outLink.x2).toBe(outputs.x)
    expect(outLink.y2).toBe(outputs.y + outputs.layout.pins[0]!.y)
    expect(outLink.typeName).toBe('IMAGE')
  })

  it('projects an output widget-tap binding from the exact widget pin', () => {
    const doc = loadDocument(readJson('fixtures/workflows/exec-subgraph.json')).document as WorkflowDocument
    const g1 = doc.graphs['g1']!
    const patched = {
      ...doc,
      graphs: {
        ...doc.graphs,
        g1: {
          ...g1,
          boundary: boundaryOf(
            boundaryItems(g1.boundary, 'inputs'),
            [{ id: asPortId('color'), binds: { kind: 'widgetTap', node: asNodeId('n0'), tap: asPortId('color') } }],
          ),
        },
      },
    } as unknown as WorkflowDocument
    const scene = buildScene({
      document: patched,
      graphId: 'g1',
      resolve: documentResolver(patched, (t) => schemas.get(t)),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
    })
    const n0 = scene.nodes.find((node) => node.id === 'n0')!
    const tap = n0.layout.pins.find((pin) =>
      pin.direction === 'out' && pin.portId === 'color' && pin.widgetTap === true,
    )!
    const link = scene.links.find((candidate) => candidate.id === 'boundary:outputs:color')!

    expect(link.from).toEqual({ kind: 'widgetTap', node: 'n0', input: 'color' })
    expect(link.to).toEqual({ kind: 'boundary', side: 'outputs', item: 'color' })
    expect(link.typeName).toBe('INT')
    expect(link.x1).toBe(n0.x + n0.layout.width)
    expect(link.y1).toBe(n0.y + tap.y)
  })

  it('default positions flank the content; Inputs left, Outputs right', () => {
    const scene = g1SceneWith()
    const n0 = scene.nodes.find((n) => n.id === 'n0')!
    const inputs = scene.boundaryNodes.find((b) => b.side === 'inputs')!
    const outputs = scene.boundaryNodes.find((b) => b.side === 'outputs')!
    expect(inputs.x + inputs.layout.width).toBeLessThan(n0.x)
    expect(outputs.x).toBeGreaterThan(n0.x + n0.layout.width)
    expect(inputs.y).toBe(n0.y)
    expect(outputs.y).toBe(n0.y)
  })

  it('fan-out (alsoBinds) renders one noodle per binding from the same boundary pin', () => {
    const doc = loadDocument(readJson('fixtures/workflows/exec-subgraph.json')).document as WorkflowDocument
    const g1 = doc.graphs['g1']!
    const item = boundaryItems(g1.boundary, 'inputs')[0]! // 'color' -> n0/color
    const patched: WorkflowDocument = {
      ...doc,
      graphs: {
        ...doc.graphs,
        g1: {
          ...g1,
          boundary: boundaryOf(
            [{ ...item, alsoBinds: [{ kind: 'port', node: 'n0', port: 'width' } as (typeof item)['binds']] }],
            boundaryItems(g1.boundary, 'outputs'),
          ),
        },
      },
    } as WorkflowDocument
    const scene = buildScene({
      document: patched,
      graphId: 'g1',
      resolve: documentResolver(patched, (t) => schemas.get(t)),
      tokens: defaultTokens,
      measure,
      widgetMeasure,
    })
    const bLinks = scene.links.filter((l) => l.boundary && l.id.startsWith('boundary:inputs:color'))
    expect(bLinks.map((l) => l.id).sort()).toEqual(['boundary:inputs:color', 'boundary:inputs:color:1'])
    // Both noodles leave the SAME boundary pin...
    expect(bLinks[1]!.x1).toBe(bLinks[0]!.x1)
    expect(bLinks[1]!.y1).toBe(bLinks[0]!.y1)
    // ...and land on distinct inner pins, both kept alive by the binding.
    expect(bLinks.map((l) => l.to)).toEqual([
      { kind: 'port', node: 'n0', port: 'color' },
      { kind: 'port', node: 'n0', port: 'width' },
    ])
    const n0 = scene.nodes.find((n) => n.id === 'n0')!
    for (const port of ['color', 'width']) {
      expect(n0.layout.pins.some((p) => p.direction === 'in' && p.portId === port)).toBe(true)
    }
    expect(bLinks[0]!.y2).not.toBe(bLinks[1]!.y2)
  })

  it.each([false, true])('anchors a junction boundary at the retained reroute rather than the schema-authority port (linked: %s)', (linked) => {
    const original = loadDocument(readJson('fixtures/workflows/exec-subgraph.json')).document!
    const body = original.graphs.g1!
    const r = asRerouteId('junction')
    const doc: WorkflowDocument = { ...original, graphs: { ...original.graphs,
      g0: { ...original.graphs.g0!,
        nodes: { ...original.graphs.g0!.nodes, source: { id: asNodeId('source'), type: 'IntegerSource', values: {} } },
        links: { ...original.graphs.g0!.links, ...(linked ? { drive: { id: asLinkId('drive'),
          from: { node: asNodeId('source'), port: asPortId('number') }, to: { node: asNodeId('n0'), port: asPortId('color') } } } : {}) },
      }, g1: { ...body,
      reroutes: { junction: { id: r } },
      links: { feed: { id: asLinkId('feed'), from: { reroute: r }, to: { node: asNodeId('n0'), port: asPortId('color') } } },
      boundary: boundaryOf([{ ...boundaryItems(body.boundary, 'inputs')[0]!, binds: {
        kind: 'port', node: asNodeId('n0'), port: asPortId('color'), viaReroute: r,
      } }], boundaryItems(body.boundary, 'outputs')),
    } }, view: { ...original.view, graphs: { ...original.view.graphs, g1: {
      ...original.view.graphs.g1!, reroutes: { junction: { position: { x: -80, y: 95 } } },
    } } } }
    const integerSource: NodeSchema = { type: 'IntegerSource', displayName: 'Integer source', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'number', type: { kind: 'concrete', name: 'INT' } }] }
    const before = JSON.stringify(doc)
    for (const occurrence of [undefined, { owner: { instancePath: [], node: asNodeId('n0') }, plannerAvailable: true }]) {
      const scene = buildScene({ document: doc, graphId: 'g1', resolve: documentResolver(doc, (type) => type === 'IntegerSource' ? integerSource : schemas.get(type)),
        tokens: defaultTokens, measure, widgetMeasure, ...(occurrence ? { occurrence } : {}) })
      const binding = scene.links.find((link) => link.id === 'boundary:inputs:color')!
      expect(binding.to).toEqual({ kind: 'reroute', reroute: 'junction' })
      expect([binding.x2, binding.y2]).toEqual([-80, 95])
      expect(binding.effectiveIdentity?.kind).toBe(linked && occurrence ? 'parentLeg' : undefined)
      expect(scene.links.find((link) => link.id === 'feed')).toMatchObject({
        from: { kind: 'reroute', reroute: 'junction' }, to: { kind: 'port', node: 'n0', port: 'color' },
      })
      expect(scene.reroutes.map((reroute) => reroute.id)).toEqual(['junction'])
    }
    expect(JSON.stringify(doc)).toBe(before)
  })

  it('draws only the local delivery when it replaces a promoted boundary value', () => {
    const original = loadDocument(readJson('fixtures/workflows/exec-subgraph.json')).document!
    const source: NodeSchema = { type: 'IntegerSource', displayName: 'Integer source', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'number', type: { kind: 'concrete', name: 'INT' } }] }
    const doc: WorkflowDocument = { ...original, graphs: { ...original.graphs, g1: { ...original.graphs.g1!,
      nodes: { ...original.graphs.g1!.nodes, source: { id: asNodeId('source'), type: source.type, values: {} } },
      links: { drive: { id: asLinkId('drive'), from: { node: asNodeId('source'), port: asPortId('number') },
        to: { node: asNodeId('n0'), port: asPortId('color') } } },
    } } }
    const resolve = documentResolver(doc, (type) => type === source.type ? source : schemas.get(type))
    const definition = buildScene({ document: doc, graphId: 'g1', resolve, tokens: defaultTokens, measure, widgetMeasure })
    expect(definition.links.some((link) => link.id === 'boundary:inputs:color')).toBe(true)
    const occurrence = { owner: { instancePath: [], node: asNodeId('n0') }, plannerAvailable: true }
    const local = buildScene({ document: doc, graphId: 'g1', resolve, tokens: defaultTokens, measure, widgetMeasure, occurrence })
    expect(local.links.filter((link) => link.to.kind === 'port' && link.to.node === 'n0' && link.to.port === 'color')
      .map((link) => link.from)).toEqual([{ kind: 'port', node: 'source', port: 'number' }])
    const unwired = buildScene({ document: original, graphId: 'g1', resolve: documentResolver(original, (type) => schemas.get(type)),
      tokens: defaultTokens, measure, widgetMeasure, occurrence })
    expect(unwired.links.some((link) => link.id === 'boundary:inputs:color')).toBe(true)
  })

  it('saved view positions win over defaults, per side', () => {
    const scene = g1SceneWith({ inputs: { position: { x: -321, y: 77 } } })
    const inputs = scene.boundaryNodes.find((b) => b.side === 'inputs')!
    const outputs = scene.boundaryNodes.find((b) => b.side === 'outputs')!
    expect({ x: inputs.x, y: inputs.y }).toEqual({ x: -321, y: 77 })
    // The unsaved side still gets its default placement.
    const n0 = scene.nodes.find((n) => n.id === 'n0')!
    expect(outputs.x).toBeGreaterThan(n0.x + n0.layout.width)
    // Binding noodles follow the saved position.
    const inLink = scene.links.find((l) => l.id === 'boundary:inputs:color')!
    expect(inLink.x1).toBe(-321 + inputs.layout.width)
    expect(inLink.y1).toBe(77 + inputs.layout.pins[0]!.y)
  })
})

describe('scenesEqual', () => {

  it('a changed node position compares unequal', () => {
    const a = sceneOf('exec-basic')
    const b = JSON.parse(JSON.stringify(a)) as Scene
    expect(scenesEqual(a, b)).toBe(true)
    ;(b.nodes[0] as { x: number }).x += 1
    expect(scenesEqual(a, b)).toBe(false)
  })

  it('an added or removed link compares unequal', () => {
    const a = sceneOf('exec-basic')
    const b = JSON.parse(JSON.stringify(a)) as Scene
    ;(b as unknown as { links: unknown[] }).links = b.links.slice(1)
    expect(scenesEqual(a, b)).toBe(false)
  })

})

describe('an editor on the Inputs panel', () => {
  it('keeps incoming sources on their concrete numbered member and carries automatic tap values', () => {
    const FLOAT = { kind: 'concrete' as const, name: 'FLOAT' }
    const field = (id: string) => ({ kind: 'input' as const, id, type: FLOAT, optional: false,
      widget: { widgetType: 'FLOAT', options: {}, default: 0 } })
    const schema: NodeSchema = { type: 'Grouped', displayName: 'Grouped', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'group', id: 'items', grows: 'button', minMembers: 0, maxMembers: 4,
        keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 }, member: [field('amount')] }] }
    const source: NodeSchema = { ...schema, type: 'Source', body: [field('base'),
      { ...field('amount'), automatic: { formula: 'base * 2' } }] }
    const loaded = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'member-sources', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 10, nets: {}, reroutes: {}, nodes: {
        first: { id: 'first', type: '#detail', values: {}, dynamic: { exposed: { members: ['item0'] } } },
        source: { id: 'source', type: 'Source', values: { base: 5 } },
      }, links: { incoming: { id: 'incoming', from: { node: 'source', tap: 'amount' }, to: { node: 'first', port: 'exposed.item0.amount' } } } },
      detail: { id: 'detail', name: 'Detail', nextOrdinal: 10, nets: {}, reroutes: {}, nodes: {
        sample: { id: 'sample', type: 'Grouped', values: {}, dynamic: { items: { members: ['item0'] } } },
        other: { id: 'other', type: 'Grouped', values: {}, dynamic: { items: { members: ['item0'] } } },
        local: { id: 'local', type: 'Source', values: { amount: 0.9 } },
      }, links: { localWire: { id: 'localWire', from: { node: 'local', tap: 'amount' }, to: { node: 'sample', port: 'items.item0.amount' } } },
      boundary: { body: [
        { kind: 'input', id: 'exposed', binds: { kind: 'construct', node: 'sample', port: 'items' } },
        { kind: 'input', id: 'items', binds: { kind: 'construct', node: 'other', port: 'items' } },
      ] } },
    }, view: { graphs: {} } })
    if (!loaded.document) throw new Error(JSON.stringify(loaded.diagnostics))
    const document = loaded.document
    const resolve = documentResolver(document, (type) => type === 'Grouped' ? schema : type === 'Source' ? source : undefined)
    const scene = buildScene({ document, graphId: 'detail', resolve, tokens: defaultTokens, measure, widgetMeasure,
      fieldStatus: { '@boundary:inputs': { 'exposed.item0.amount': 23, 'exposed.item1.amount': 41, 'items.item0.amount': 59 } },
      occurrence: { owner: { instancePath: [], node: asNodeId('first') }, plannerAvailable: true },
      occurrenceView: occurrenceDynamicView(document, resolve, [asNodeId('first')]),
    })
    const panel = scene.boundaryNodes.find((node) => node.side === 'inputs')!
    expect(panel.fields!.wired['exposed.item0.amount']).toEqual({ value: 0.9 })
    expect(panel.fields!.wired['exposed.item1.amount']).toEqual({ value: 10 })
    expect(panel.layout.rows.filter((row) => row.kind === 'fieldStatus').map((row) => [row.valueKey, row.height]))
      .toEqual([['exposed.item0.amount', 23], ['exposed.item1.amount', 41], ['items.item0.amount', 59]])
    expect(document.graphs.root!.nodes.first!.values).toEqual({})
  })

  it('keeps shared-line notes, unknown text and empty rows local to each entered construct', () => {
    const INT = { kind: 'concrete' as const, name: 'INT' }
    const schema: NodeSchema = { type: 'Noted', displayName: 'Noted', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'choice', id: 'pack', required: true, default: 'a', shared: [], options: [{ key: 'a', rows: [
        { kind: 'row', rows: [
          { kind: 'input', id: 'seed', type: INT, optional: false, widget: { widgetType: 'INT', options: {}, default: 3 } },
          { kind: 'input', id: 'other', type: INT, optional: false, widget: { widgetType: 'INT', options: {}, default: 9 } },
          { kind: 'note', id: 'result', text: { formula: 'fixed(seed * 2, 0)' }, unknown: 'Linked seed' },
        ] },
        { kind: 'note', id: 'pending', text: { formula: 'str(1 // 0)' }, unknown: 'Waiting' },
        { kind: 'note', id: 'empty', text: '' },
      ] }] }],
    }
    const source: NodeSchema = { ...schema, type: 'Source', body: [
      { kind: 'input', id: 'value', type: INT, optional: false, widget: { widgetType: 'INT', options: {}, default: 47 } },
      { kind: 'output', id: 'value', type: INT, knownValue: { input: 'value' } },
    ] }
    const native = (type: string) => type === 'Noted' ? schema : type === 'Literal' ? source
      : type === 'Runtime' ? { ...source, body: [{ kind: 'output' as const, id: 'value', type: INT }] } : undefined
    const bind = (id: string, node: string, port: string) => ({ kind: 'input', id, binds: { kind: 'construct', node, port } })
    const graph = (id: string, nodes: unknown, body?: unknown) => ({ id, name: id, nodes, links: {}, nets: {}, reroutes: {}, nextOrdinal: 100,
      ...(body ? { boundary: { body } } : {}) })
    for (const depth of [1, 2]) {
      const key = depth === 1 ? 'bundle' : 'outer'
      const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'entered-notes', root: 'root', graphs: {
        root: graph('root', { ...Object.fromEntries([['first', 21, 4], ['second', 13, 7]].map(([id, seed, other]) => [id, {
          id, type: depth === 1 ? '#detail' : '#portrait', values: { [`${key}.seed`]: seed, [`${key}.other`]: other },
        }])), outside: { id: 'outside', type: 'Literal', values: { value: 47 } } }),
        detail: graph('detail', { sample: { id: 'sample', type: 'Noted', values: { 'pack.seed': 5 } } }, [bind('bundle', 'sample', 'pack')]),
        ...(depth === 2 ? { portrait: graph('portrait', { detail: { id: 'detail', type: '#detail', values: { 'bundle.seed': 7 } } },
          [bind('outer', 'detail', 'bundle')]) } : {}),
      }, view: { graphs: {} } }).document!
      const store = new DocumentStore(document, coreCommandRegistry(), 200, undefined, () => ({
        kind: 'initial', schemaResolverFor: (current) => documentResolver(current, native),
      }))
      const check = (current: WorkflowDocument, firstSeed: number, linked?: 'literal' | 'runtime') => {
        const resolve = documentResolver(current, native)
        for (const [id, seed, other] of [['first', firstSeed, 4], ['second', 13, 7]] as const) {
          const path = [asNodeId(id), ...(depth === 1 ? [] : [asNodeId('detail')])]
          const scene = buildScene({ document: current, graphId: 'detail', resolve, tokens: defaultTokens, measure, widgetMeasure,
            occurrence: { owner: { instancePath: path.slice(0, -1), node: path.at(-1)! }, plannerAvailable: true },
            occurrenceView: occurrenceDynamicView(current, resolve, path),
          })
          const panel = scene.boundaryNodes.find((node) => node.side === 'inputs')!
          const notes = panel.layout.rows.filter((row) => row.kind === 'note')
          expect(notes.map((row) => [row.text, row.unknown ?? false])).toEqual([
            id === 'first' && linked !== undefined ? ['Linked seed', true] : [String(seed * 2), false], ['Waiting', true], ['', false],
          ])
          expect(notes.every((row) => row.height > 0)).toBe(true)
          if (id !== 'first' || linked === undefined) {
            const plain = { ...current, graphs: { ...current.graphs, root: { ...current.graphs.root!, nodes: {
              plain: { id: asNodeId('plain'), type: 'Noted', values: { 'pack.seed': seed, 'pack.other': other } },
            }, links: {} } } }
            const reference = buildScene({ document: plain, graphId: 'root', resolve: documentResolver(plain, native),
              tokens: defaultTokens, measure, widgetMeasure }).nodes[0]!.layout.rows.filter((row) => row.kind === 'note')
            expect(notes.map((row) => [row.text, row.unknown ?? false, row.height]))
              .toEqual(reference.map((row) => [row.text, row.unknown ?? false, row.height]))
          }
          const fields = panel.layout.rows.filter((row) => row.kind === 'widget').filter((row) => row.valueKey !== 'bundle')
          expect(fields.map((row) => [row.valueKey, row.familyOwner])).toEqual([
            ['bundle.seed', { graphId: 'root', nodeId: id, construct: 'pack.seed', valueKey: `${key}.seed` }],
            ['bundle.other', { graphId: 'root', nodeId: id, construct: 'pack.other', valueKey: `${key}.other` }],
          ])
          expect([fields[0]!.y, fields[1]!.y]).toEqual([notes[0]!.y, notes[0]!.y])
          const cells = [fields[0]!, fields[1]!, notes[0]!]
          for (const [index, cell] of cells.entries()) {
            const right = cell.inset + (cell.width ?? panel.layout.width - cell.inset * 2)
            expect(cell.inset).toBeGreaterThanOrEqual(0)
            expect(right).toBeGreaterThan(cell.inset)
            expect(right).toBeLessThanOrEqual(panel.layout.width)
            if (index > 0) {
              const previous = cells[index - 1]!
              expect(previous.inset + previous.width!).toBeLessThanOrEqual(cell.inset)
            }
          }
          expect(notes[0]!.y + notes[0]!.height).toBeLessThanOrEqual(notes[1]!.y)
          expect(notes[1]!.y + notes[1]!.height).toBeLessThanOrEqual(notes[2]!.y)
          expect(notes[2]!.y + notes[2]!.height).toBeLessThanOrEqual(panel.layout.height)
          const face = boundaryFieldNode(panel)!
          expect(face.node.values['bundle.other']).toBe(other)
          if (id === 'first' && linked !== undefined) expect(panel.fields!.wired['bundle.seed']).toEqual(linked === 'literal' ? { value: 47 } : {})
          else expect(face.node.values).toMatchObject({ 'bundle.seed': seed, 'bundle.other': other })
          expect(scene.nodes.find((node) => node.id === 'sample')!.layout.rows.filter((row) => row.kind === 'note')
            .map((row) => [row.text, row.unknown ?? false])).toEqual(notes.map((row) => [row.text, row.unknown ?? false]))
        }
        expect(current.graphs.detail).toEqual(document.graphs.detail)
        expect(current.graphs.portrait).toEqual(document.graphs.portrait)
      }
      check(document, 21)
      expect(store.dispatch({ command: 'node.setValue', params: { graphId: 'root', nodeId: 'first', inputId: `${key}.seed`, value: 31 } }).ok).toBe(true)
      const edited = store.doc
      check(edited, 31)
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(document)
      check(store.doc, 21)
      expect(store.redo()).toBe(true)
      expect(store.doc).toEqual(edited)
      check(loadDocument(JSON.parse(JSON.stringify(edited))).document!, 31)
      expect(store.dispatch({ command: 'node.setValues', params: { graphId: 'root', nodeId: 'first', values: {}, unset: [`${key}.seed`] } }).ok).toBe(true)
      check(store.doc, depth === 1 ? 5 : 7)
      check(loadDocument(JSON.parse(JSON.stringify(store.doc))).document!, depth === 1 ? 5 : 7)
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(edited)
      for (const kind of ['literal', 'runtime'] as const) {
        const current = kind === 'literal' ? edited : { ...edited, graphs: { ...edited.graphs, root: { ...edited.graphs.root!, nodes: {
          ...edited.graphs.root!.nodes, outside: { ...edited.graphs.root!.nodes.outside!, type: 'Runtime' },
        } } } } as WorkflowDocument
        const wired = new DocumentStore(current, coreCommandRegistry(), 200, undefined, () => ({
          kind: 'initial', schemaResolverFor: (doc) => documentResolver(doc, native),
        }))
        expect(wired.dispatch({ command: 'link.connect', params: { graphId: 'root', from: { node: 'outside', port: 'value' },
          to: { node: 'first', port: `${key}.seed` } } }).ok).toBe(true)
        const connected = wired.doc
        check(connected, kind === 'literal' ? 47 : 31, kind)
        check(loadDocument(JSON.parse(JSON.stringify(connected))).document!, kind === 'literal' ? 47 : 31, kind)
        const linkId = Object.keys(connected.graphs.root!.links)[0]!
        expect(wired.dispatch({ command: 'link.disconnect', params: { graphId: 'root', linkId } }).ok).toBe(true)
        check(wired.doc, 31)
        expect(wired.undo()).toBe(true)
        expect(wired.doc).toEqual(connected)
        check(wired.doc, kind === 'literal' ? 47 : 31, kind)
        expect(wired.redo()).toBe(true)
        check(wired.doc, 31)
      }
    }
  })

  it.each(['formula', 'lookup'] as const)('keeps evaluated %s labels and explicit names on entered fields', (calculation) => {
    const { schema, diagnostics } = parseDinksterSchema('Calculated', { body: [
      { kind: 'input', id: 'seed', type: { kind: 'concrete', types: ['INT'] }, default: 5, widget: { type: 'INT' } },
      { kind: 'input', id: 'steps', type: { kind: 'concrete', types: ['INT'] }, default: 9, widget: { type: 'INT' },
        label: { formula: '"Steps " + fixed(seed, 0)' }, visible: { formula: 'seed > 10' },
        automatic: calculation === 'formula' ? { formula: 'seed * 2' } : { lookup: 'steps_for', args: ['seed'] } },
    ] })
    if (!schema) throw new Error(JSON.stringify(diagnostics))
    const node = (id: string, type: string, values: Record<string, number>) => ({ id, type, values })
    const bind = (id: string, node: string, port: string) => ({ kind: 'input', id, promoted: true, binds: { kind: 'port', node, port } })
    const graph = (id: string, nodes: unknown, body?: unknown) => ({ id, name: id, nodes, links: {}, nets: {}, reroutes: {}, nextOrdinal: 100,
      ...(body ? { boundary: { body } } : {}) })
    for (const depth of [1, 2]) {
      for (const renamed of [false, true]) {
        const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'calculated-inputs', root: 'root', graphs: {
          root: graph('root', { first: node('first', depth === 1 ? '#detail' : '#portrait', { [depth === 1 ? 'start' : 'control']: 21 }),
            second: node('second', depth === 1 ? '#detail' : '#portrait', { [depth === 1 ? 'start' : 'control']: 13 }) }),
          detail: graph('detail', { sample: node('sample', 'Calculated', { seed: 3 }) }, [bind('start', 'sample', 'seed'),
            { ...bind('total', 'sample', 'steps'), ...(renamed ? { displayName: 'Custom total' } : {}) }]),
          ...(depth === 2 ? { portrait: graph('portrait', { detail: node('detail', '#detail', { start: 7 }) },
            [bind('control', 'detail', 'start'), bind('result', 'detail', 'total')]) } : {}),
        }, view: { graphs: {} } }).document!
        const resolve = documentResolver(document, (type) => type === 'Calculated' ? schema : undefined)
        for (const [id, seed, total] of [['first', 21, 42], ['second', 13, 26]] as const) {
          const path = [asNodeId(id), ...(depth === 1 ? [] : [asNodeId('detail')])]
          const scene = buildScene({ document, graphId: 'detail', resolve, tokens: defaultTokens, measure, widgetMeasure,
            occurrence: { owner: { instancePath: path.slice(0, -1), node: path.at(-1)! }, plannerAvailable: true },
            occurrenceView: occurrenceDynamicView(document, resolve, path),
            lookupAnswers: (_lookup, args) => ({ state: 'ready', answer: Number(args[0]) * 2 }),
          })
          const panel = scene.boundaryNodes.find((item) => item.side === 'inputs')!
          const field = elabInputsOf(boundaryFieldNode(panel)!.elaborated!).find((field) => field.spec.id === 'total')!
          const row = panel.layout.rows.find((row) => row.kind === 'widget' && row.valueKey === 'total')
          expect(row).toMatchObject({ label: renamed ? 'Custom total' : `Steps ${seed}`, automatic: { state: 'worked-out', value: total },
            familyOwner: { graphId: 'root', nodeId: id, valueKey: depth === 1 ? 'total' : 'result' } })
          expect(field.spec.displayName).toBe(renamed ? 'Custom total' : `Steps ${seed}`)
          if (calculation === 'lookup') expect(field.automatic).toMatchObject({
            call: { nodeType: 'Calculated', lookup: 'steps_for', args: [seed] },
          })
        }
      }
    }
  })

  it('requests a hidden lookup that sizes an exposed construct even when it has no widgets yet', () => {
    const { schema, diagnostics } = parseDinksterSchema('Counted', { body: [
      ...['count', 'unrelated'].map((id) => ({ kind: 'input', id, type: { kind: 'concrete', types: ['INT'] },
        pin: false, default: 0, automatic: { lookup: `pack.${id}`, args: [] } })),
      { kind: 'group', id: 'items', grows: { count: 'count' }, minMembers: 0, maxMembers: 4,
        keys: { numbered: { prefix: 'item', start: 1, pad: 0 } },
        value: { kind: 'input', id: 'value', type: { kind: 'concrete', types: ['FLOAT'] }, default: 0.5,
          widget: { type: 'FLOAT' } } },
    ] })
    if (!schema) throw new Error(JSON.stringify(diagnostics))
    for (const depth of [1, 2]) {
      const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'counted-lookup', root: 'root',
        graphs: {
          root: { id: 'root', name: 'Root', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, nodes: {
            first: { id: 'first', type: depth === 1 ? '#detail' : '#portrait', values: {} },
          } },
          detail: { id: 'detail', name: 'Detail', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, nodes: {
            sample: { id: 'sample', type: 'Counted', values: {} },
          }, boundary: { body: [{ kind: 'input', id: 'list', binds: { kind: 'construct', node: 'sample', port: 'items' } }] } },
          ...(depth === 1 ? {} : { portrait: { id: 'portrait', name: 'Portrait', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, nodes: {
            detail: { id: 'detail', type: '#detail', values: {} },
          }, boundary: { body: [{ kind: 'input', id: 'outer', binds: { kind: 'construct', node: 'detail', port: 'list' } }] } } }),
        }, view: { graphs: {} },
      }).document!
      const resolve = documentResolver(document, (type) => type === 'Counted' ? schema : undefined)
      const path = [asNodeId('first'), ...(depth === 1 ? [] : [asNodeId('detail')])]
      for (const ready of [false, true]) {
        const scene = buildScene({ document, graphId: 'detail', resolve, tokens: defaultTokens, measure, widgetMeasure,
          occurrence: { owner: { instancePath: path.slice(0, -1), node: path.at(-1)! }, plannerAvailable: true },
          occurrenceView: occurrenceDynamicView(document, resolve, path),
          lookupAnswers: () => ready ? { state: 'ready', answer: 2 } : undefined,
        })
        const panel = scene.boundaryNodes.find((node) => node.side === 'inputs')!
        expect(boundaryFieldNode(panel)?.elaborated?.lookupDependencies?.map((site) => [site.call.lookup, site.call.nodeType]))
          .toEqual([['pack.count', 'Counted']])
        expect(panel.layout.rows.filter((row) => row.kind === 'widget').map((row) => row.valueKey))
          .toEqual(ready ? ['list.item1', 'list.item2'] : [])
      }
    }
  })

  it('shows the entered occurrence group keys in a separately promoted picker', () => {
    const { schema, diagnostics } = parseDinksterSchema('GroupPicker', { body: [
      { kind: 'group', id: 'layers', grows: 'button', keys: { named: ['base', 'red', 'blue', 'gold'] },
        value: { kind: 'input', id: 'weight', type: { kind: 'concrete', types: ['INT'] }, default: 1 } },
      { kind: 'input', id: 'pick', type: { kind: 'concrete', types: ['COMBO'] },
        widget: { type: 'COMBO', options: { formula: 'keys(layers)' } } },
    ] })
    if (!schema) throw new Error(JSON.stringify(diagnostics))
    const graph = (id: string, nodes: unknown, body?: unknown) => ({ id, name: id, nodes,
      links: {}, nets: {}, reroutes: {}, nextOrdinal: 10, ...(body ? { boundary: { body } } : {}) })
    const bind = (id: string, node: string, port: string, kind: 'port' | 'construct') => ({
      kind: 'input', id, ...(kind === 'port' ? { promoted: true } : {}), binds: { kind, node, port },
    })
    for (const depth of [1, 2]) {
      const group = depth === 1 ? 'stack' : 'list'
      const document = loadDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'entered-group-options', root: 'root',
        graphs: {
          root: graph('root', {
            first: { id: 'first', type: depth === 1 ? '#detail' : '#portrait', values: {}, dynamic: { [group]: { members: ['gold', 'red'] } } },
            second: { id: 'second', type: depth === 1 ? '#detail' : '#portrait', values: {}, dynamic: { [group]: { members: ['blue', 'gold'] } } },
          }),
          detail: graph('detail', { sample: { id: 'sample', type: 'GroupPicker', values: {}, dynamic: { layers: { members: [] } } } },
            [bind('stack', 'sample', 'layers', 'construct'), bind('selection', 'sample', 'pick', 'port')]),
          ...(depth === 1 ? {} : { portrait: graph('portrait', { detail: { id: 'detail', type: '#detail', values: {}, dynamic: { stack: { members: ['base'] } } } },
            [bind('list', 'detail', 'stack', 'construct'), bind('chosen', 'detail', 'selection', 'port')]) }),
        }, view: { graphs: {} },
      }).document!
      const resolve = documentResolver(document, type => type === 'GroupPicker' ? schema : undefined)
      for (const [id, keys] of [['first', ['gold', 'red']], ['second', ['blue', 'gold']]] as const) {
        const path = [asNodeId(id), ...(depth === 1 ? [] : [asNodeId('detail')])]
        const scene = buildScene({ document, graphId: 'detail', resolve, tokens: defaultTokens, measure,
          widgetMeasure: () => ({ viewId: 'core.select', rows: 1 }),
          occurrence: { owner: { instancePath: path.slice(0, -1), node: path.at(-1)! }, plannerAvailable: true },
          occurrenceView: occurrenceDynamicView(document, resolve, path),
        })
        const panel = scene.boundaryNodes.find(node => node.side === 'inputs')!
        expect(panel.layout.rows.find(row => row.kind === 'widget' && row.valueKey === 'selection')).toMatchObject({
          spec: { options: { options: depth === 1 ? keys : ['base', ...keys] } },
          familyOwner: { graphId: 'root', nodeId: id, valueKey: depth === 1 ? 'selection' : 'chosen' },
        })
      }
    }
  })

  it('shows native lookup options for the entered occurrence through renamed boundaries', () => {
    const { schema, diagnostics } = parseDinksterSchema('Picker', { body: [
      { kind: 'input', id: 'category', type: { kind: 'concrete', types: ['COMBO'] }, pin: false, sent: false,
        widget: { type: 'COMBO', options: ['intrinsic', 'sd', 'sdxl'] } },
      { kind: 'input', id: 'lora', type: { kind: 'concrete', types: ['COMBO'] },
        widget: { type: 'COMBO', options: { lookup: 'pack.loras', args: ['category'] } } },
      ...['flatSeed', 'branchSeed'].map((id) => ({ kind: 'input', id,
        type: { kind: 'concrete', types: ['STRING'] }, pin: false, default: 'fallback',
        widget: { type: 'STRING', multiline: false }, automatic: { lookup: `pack.${id}`, args: [] } })),
      { kind: 'input', id: 'dependent', type: { kind: 'concrete', types: ['COMBO'] },
        widget: { type: 'COMBO', options: { formula: '[flatSeed]' } } },
      { kind: 'choice', id: 'mode', default: 'a', options: ['a', 'b'].map((key) => ({ key, rows: [
        { kind: 'input', id: `${key}Adapter`, type: { kind: 'concrete', types: ['COMBO'] },
          widget: { type: 'COMBO', options: key === 'a' ? { formula: '[branchSeed]' } : { lookup: 'pack.b', args: [] } } },
        ...(key === 'a' ? [{ kind: 'input', id: 'unshown', type: { kind: 'concrete', types: ['STRING'] },
          pin: false, visible: { formula: 'branchSeed != ""' } }] : []),
      ] })) },
    ] })
    if (schema === undefined) throw new Error(JSON.stringify(diagnostics))
    for (const [depth, flat] of [[1, true], [2, true], [1, false], [2, false]] as const) {
      const document = loadDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'panel-lookup', root: 'root',
        graphs: {
          root: { id: 'root', name: 'Root', nextOrdinal: 3, links: {}, nets: {}, reroutes: {}, nodes: {
            first: { id: 'first', type: depth === 1 ? '#detail' : '#portrait', values: depth === 1 ? { kind: 'sd', pick: 'kept' } : { category: 'sd', list: 'kept' }, dynamic: { mode: { selected: 'b' } } },
            second: { id: 'second', type: depth === 1 ? '#detail' : '#portrait', values: depth === 1 ? { kind: 'sdxl' } : { category: 'sdxl' } },
          } },
          detail: { id: 'detail', name: 'Detail', nextOrdinal: 2, links: {}, nets: {}, reroutes: {},
            nodes: { sample: { id: 'sample', type: 'Picker', values: { category: 'sdxl' } } },
            boundary: { body: [...(flat ? ['kind', 'pick', 'dependent'] : []).map((id, i) => ({ kind: 'input', id, promoted: true, binds: { kind: 'port', node: 'sample', port: i === 0 ? 'category' : i === 1 ? 'lora' : 'dependent' } })),
              { kind: 'input', id: 'mode', binds: { kind: 'construct', node: 'sample', port: 'mode' } }] } },
          ...(depth === 1 ? {} : { portrait: { id: 'portrait', name: 'Portrait', nextOrdinal: 2, links: {}, nets: {}, reroutes: {},
            nodes: { detail: { id: 'detail', type: '#detail', values: { kind: 'sdxl' } } },
            boundary: { body: [...(flat ? ['category', 'list', 'dependent'] : []).map((id, i) => ({ kind: 'input', id, promoted: true, binds: { kind: 'port', node: 'detail', port: i === 0 ? 'kind' : i === 1 ? 'pick' : 'dependent' } })),
              { kind: 'input', id: 'mode', binds: { kind: 'construct', node: 'detail', port: 'mode' } }] } } }),
        }, view: { graphs: {} },
      }).document as WorkflowDocument
      const resolve = documentResolver(document, (type) => type === 'Picker' ? schema : undefined)
      for (const [node, category] of [['first', 'sd'], ['second', 'sdxl']] as const) {
        const path = [asNodeId(node), ...(depth === 1 ? [] : [asNodeId('detail')])]
        const scene = buildScene({ document, graphId: 'detail', resolve, tokens: defaultTokens, measure,
          widgetMeasure: () => ({ viewId: 'core.select', rows: 1 }),
          occurrence: { owner: { instancePath: path.slice(0, -1), node: path.at(-1)! }, plannerAvailable: true },
          occurrenceView: occurrenceDynamicView(document, resolve, path),
          lookupAnswers: (lookup, args) => ({ state: 'ready', answer: lookup === 'pack.loras'
            ? [`${args[0]}-one`, `${args[0]}-two`] : lookup.endsWith('Seed') ? lookup : [lookup] }),
        })
        const panel = scene.boundaryNodes.find((item) => item.side === 'inputs')!
        const face = boundaryFieldNode(panel)!
        expect(face.elaborated?.lookupDependencies?.map((site) => site.call.lookup)).toEqual([
          ...(flat ? ['pack.flatSeed'] : []), ...(node === 'second' ? ['pack.branchSeed'] : []),
        ])
        if (flat) {
          expect(panel.layout.rows.find((row) => row.kind === 'widget' && row.valueKey === 'pick')).toMatchObject({
            spec: { options: { options: [`${category}-one`, `${category}-two`] } },
          })
          expect(panel.layout.rows.find((row) => row.kind === 'widget' && row.valueKey === 'dependent')).toMatchObject({
            spec: { options: { options: ['pack.flatSeed'] } },
          })
          expect(elabInputsOf(face.elaborated!).find((item) => item.spec.id === 'pick')?.looked?.options).toMatchObject({
            state: 'ready', call: { lookup: 'pack.loras', args: [category], nodeType: 'Picker' },
          })
        }
        expect(elabInputsOf(face.elaborated!).filter((item) => item.spec.id.startsWith('mode.')).map((item) => item.spec.id))
          .toEqual([`mode.${node === 'first' ? 'b' : 'a'}Adapter`, ...(node === 'second' ? ['mode.unshown'] : [])])
        expect(lookupSitesOf(face.elaborated!.items).map((site) => site.call.lookup))
          .toEqual([...(flat ? ['pack.loras'] : []), ...(node === 'first' ? ['pack.b'] : [])])
        for (const site of [...lookupSitesOf(face.elaborated!.items), ...(face.elaborated!.lookupDependencies ?? [])]) {
          expect(site.call.nodeType).toBe('Picker')
        }
        expect(panel.layout.rows.find((row) => row.kind === 'widget' && row.valueKey === `mode.${node === 'first' ? 'b' : 'a'}Adapter`)).toMatchObject({
          spec: { options: { options: [node === 'first' ? 'pack.b' : 'pack.branchSeed'] } },
        })
        const cold = buildScene({ document, graphId: 'detail', resolve, tokens: defaultTokens, measure,
          widgetMeasure: () => ({ viewId: 'core.select', rows: 1 }),
          occurrence: { owner: { instancePath: path.slice(0, -1), node: path.at(-1)! }, plannerAvailable: true },
          occurrenceView: occurrenceDynamicView(document, resolve, path), lookupAnswers: () => undefined,
        })
        const coldFace = boundaryFieldNode(cold.boundaryNodes.find((item) => item.side === 'inputs')!)!
        expect(coldFace.elaborated?.lookupDependencies?.map((site) => site.call.lookup)).toEqual([
          ...(flat ? ['pack.flatSeed'] : []), ...(node === 'second' ? ['pack.branchSeed'] : []),
        ])
        expect(lookupSitesOf(coldFace.elaborated!.items).map((site) => [site.call.lookup, site.call.nodeType]))
          .toEqual([...(flat ? [['pack.loras', 'Picker']] : []), ...(node === 'first' ? [['pack.b', 'Picker']] : [])])
      }
    }
  })

  const recorder: NodeSchema = {
    type: 'Rec', displayName: 'Rec', category: 'test', outputNode: false,
    body: [{ kind: 'input', id: 'clip', type: { kind: 'concrete', name: 'AUDIO_RECORD' }, widget: { widgetType: 'AUDIO_RECORD', options: { unfolded: true } } }],
  } as unknown as NodeSchema
  const editorMeasure: WidgetMeasure = (spec) => spec.widgetType === 'AUDIO_RECORD' ? { viewId: 'core.audioRecord', rows: 1 } : undefined
  const panelOf = (inputsPanel?: Json) => {
    const document = loadDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'panel-editor', root: 'g0',
      graphs: {
        g0: { id: 'g0', name: 'Root', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, nodes: { outer: { id: 'outer', type: '#g1', values: {} } } },
        g1: {
          id: 'g1', name: 'Sub', nextOrdinal: 2, links: {}, nets: {}, reroutes: {},
          nodes: { inner: { id: 'inner', type: 'Rec', values: {} } },
          boundary: { body: [{ kind: 'input', id: 'clip', promoted: true, binds: { kind: 'port', node: 'inner', port: 'clip' } }] },
        },
      },
      view: { graphs: {
        g0: { nodes: { outer: { position: { x: 0, y: 0 }, editors: { clip: { unfolded: true } } } } },
        g1: { nodes: { inner: { position: { x: 300, y: 0 } } }, ...(inputsPanel === undefined ? {} : { inputsPanel }) },
      } },
    } as never).document as WorkflowDocument
    const scene = buildScene({
      document, graphId: 'g1', resolve: documentResolver(document, (type) => type === 'Rec' ? recorder : undefined),
      tokens: defaultTokens, measure: (text) => text.length * 6, widgetMeasure: editorMeasure,
    })
    return scene.boundaryNodes.find((bnode) => bnode.side === 'inputs')!.layout
  }

  it('starts folded whatever the declaration or the node outside says, and unfolds under its field from the panel\'s own state', () => {
    const folded = panelOf()
    expect(folded.rows.some((row) => row.kind === 'editorSpace')).toBe(false)
    const open = panelOf({ editors: { clip: { unfolded: true } } })
    const field = open.rows.findIndex((row) => row.kind === 'widget' && row.valueKey === 'clip')
    const space = open.rows[field + 1]
    expect(open.rows[field]).toMatchObject({ unfolded: true })
    if (space?.kind !== 'editorSpace') throw new Error('expected the editor space under its field')
    expect(space).toMatchObject({ valueKey: 'clip', viewId: 'core.audioRecord', y: open.rows[field]!.y + open.rows[field]!.height })
    expect(space.rowAbove).toBe(open.rows[field]!.height)
    // The panel grows downward by the space; the add slot moves below it.
    expect(open.height - folded.height).toBe(space.height)
    expect(open.width).toBeGreaterThanOrEqual(canvasPaintTokens.node.editorSpace.minWidth + space.inset * 2)
  })
})
