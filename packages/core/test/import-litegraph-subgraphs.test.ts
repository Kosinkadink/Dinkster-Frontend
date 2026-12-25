import { describe, expect, it } from 'vitest'
import { coreCommandRegistry } from '../src/commands/core-commands.js'
import { DocumentStore } from '../src/commands/store.js'
import { compile, documentResolver } from '../src/compile/compile.js'
import { effectiveOccurrenceTopology } from '../src/compile/effective-topology.js'
import { importLitegraph } from '../src/format/import-litegraph.js'
import { loadDocument } from '../src/format/migrate.js'
import type { Json, JsonObject, WorkflowDocument } from '../src/format/document.js'
import { asConnectionId, asLinkId, asNodeId, asPortId } from '../src/ids.js'
import { classifyFlattenBoundaryRoute, planFlattenBoundaryRoutes } from '../src/lifecycle/planner.js'
import { deriveBoundarySchema } from '../src/schema/derive-boundary.js'
import { elaborateInterface, elabInputsOf, elabOutputsOf } from '../src/schema/elaborate.js'
import type { InputSpec, NodeSchema } from '../src/schema/model.js'
import { boundaryItems } from '../src/format/document.js'
import { PRIMITIVE_SCHEMAS, withPrimitives } from './fixtures/primitive-schemas.js'

const schema: NodeSchema = {
  type: 'Relay', displayName: 'Relay', category: 'test', source: 'v3', isOutputNode: true,
  body: [
    { kind: 'input', id: 'value', type: { kind: 'concrete', name: 'INT' }, optional: false,
      widget: { widgetType: 'INT', options: {}, default: 5 } },
    { kind: 'output', id: 'result', type: { kind: 'concrete', name: 'INT' } },
  ],
}
const resolve = (type: string) => type === 'Relay' ? schema : undefined
const link = (id: number, from: number, fromSlot: number, to: number, toSlot: number) =>
  ({ id, origin_id: from, origin_slot: fromSlot, target_id: to, target_slot: toSlot, type: 'INT' })
const relay = (id = 1) => ({ id, type: 'Relay', inputs: [{ name: 'value', widget: { name: 'value' }, link: 1 }],
  outputs: [{ name: 'result' }], widgets_values: [7] as Json[] })
const definition = (id = 'inner') => ({
  id, name: id, version: 1, nodes: [relay()],
  inputs: [{ id: 'in', name: 'value', type: 'INT', linkIds: [1] }],
  outputs: [{ id: 'out', name: 'result', type: 'INT', linkIds: [2] }],
  links: [link(1, -10, 0, 1, 0), link(2, 1, 0, -20, 0)],
})
const instance = (id: number, type = 'inner', value = 19) => ({ id, type,
  inputs: [{ name: 'value', widget: { name: 'value' } }], outputs: [{ name: 'result' }], widgets_values: [value] })
const imported = (raw: unknown, resolver = resolve): WorkflowDocument => {
  const result = importLitegraph(raw as JsonObject, withPrimitives(resolver), undefined, [], PRIMITIVE_SCHEMAS)
  expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
  expect(result.document).toBeDefined()
  expect(loadDocument(result.document).document).toEqual(result.document)
  return result.document!
}
const prompt = (document: WorkflowDocument, resolver = resolve) => {
  const result = compile({ document, revision: 1, resolve: withPrimitives(resolver), scope: { kind: 'full' },
    connection: asConnectionId('test'), schemaHash: 'test' })
  expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
  if (!result.ok) throw new Error('compile failed')
  return result.artifact.prompt
}

describe('LiteGraph subgraphs', () => {
  it('resolves renamed boundary ports before replacing nodes without retained source schemas', () => {
    const target: NodeSchema = { ...schema, type: 'NativeRelay', body: [
      { kind: 'input', id: 'newValue', type: { kind: 'concrete', name: 'INT' }, optional: false,
        widget: { widgetType: 'INT', options: {}, default: 5 } },
      { kind: 'output', id: 'newResult', type: { kind: 'concrete', name: 'INT' } },
    ] }
    const targetResolve = (type: string) => type === target.type ? target : undefined
    const raw = { nodes: [instance(10)], links: [], definitions: { subgraphs: [definition()] } }
    const original = structuredClone(raw)
    const result = importLitegraph(raw as JsonObject, targetResolve, undefined, [{ schema: target, rule: {
      from: 'Relay', cases: [{ to: target.type,
        inputs: { newValue: { kind: 'copy', input: 'value' } }, outputs: { newResult: 'result' } }],
    } }])
    expect(result.diagnostics).toEqual([])
    const body = result.document!.graphs.inner!
    expect(body.nodes.n1).toMatchObject({ type: 'NativeRelay', values: { newValue: 7 } })
    expect(boundaryItems(body.boundary, 'inputs')[0]!.binds).toEqual({ kind: 'port', node: 'n1', port: 'newValue' })
    expect(boundaryItems(body.boundary, 'outputs')[0]!.binds).toEqual({ kind: 'port', node: 'n1', port: 'newResult' })
    expect(prompt(result.document!, targetResolve)['n10.n1']!.inputs).toEqual({ newValue: 19 })
    expect(raw).toEqual(original)

    const multiple: NodeSchema = { ...target, body: [
      { kind: 'input', id: 'newOther', type: { kind: 'concrete', name: 'INT' }, optional: false,
        widget: { widgetType: 'INT', options: {} } }, ...target.body,
    ] }
    for (const widgets of [[640, 384], { value: 640, other: 384 }]) {
      const imported = importLitegraph({ nodes: [{ id: 1, type: 'Relay', widgets_values: widgets }], links: [] },
        (type) => type === multiple.type ? multiple : undefined, undefined, [{ schema: multiple, rule: {
          from: 'Relay', cases: [{ to: multiple.type, inputs: {
            newOther: { kind: 'copy', input: 'other' }, newValue: { kind: 'copy', input: 'value' },
          }, outputs: { newResult: 'result' } }],
        } }])
      if (Array.isArray(widgets)) {
        expect(imported.document!.graphs.g0!.nodes.n1).toMatchObject({ type: 'Relay', values: {},
          ext: { 'importer.rawWidgetValues': [640, 384], 'importer.unmarkedWidgets': true } })
        expect(imported.diagnostics.map((item) => item.code)).toContain('import.translation.unmarkedWidgets')
        const ordered = importLitegraph({ nodes: [{ id: 1, type: 'Relay', widgets_values: widgets }], links: [] },
          (type) => type === multiple.type ? multiple : undefined, undefined, [{ schema: multiple, rule: {
            from: 'Relay', migration: { historicalInputs: ['value', 'other'] }, cases: [{ to: multiple.type, inputs: {
              newOther: { kind: 'copy', input: 'other' }, newValue: { kind: 'copy', input: 'value' },
            }, outputs: { newResult: 'result' } }],
          } }])
        expect(ordered.document!.graphs.g0!.nodes.n1).toMatchObject({ type: multiple.type,
          values: { newValue: 640, newOther: 384 } })
        expect(ordered.diagnostics).toEqual([])
      } else {
        expect(imported.document!.graphs.g0!.nodes.n1).toMatchObject({ type: multiple.type,
          values: { newValue: 640, newOther: 384 } })
        expect(imported.diagnostics).toEqual([])
      }
    }
  })

  it('keeps an obsolete exposed input unbound without breaking valid boundary inputs', () => {
    const raw = { nodes: [instance(10)], links: [], definitions: { subgraphs: [{
      ...definition(),
      nodes: [{ ...relay(), inputs: [
        { name: 'value', widget: { name: 'value' }, link: 1 },
        { name: 'obsolete', link: 3 },
      ] }],
      inputs: [
        { id: 'in', name: 'value', type: 'INT', linkIds: [1] },
        { id: 'stale', name: 'obsolete', type: 'INT', linkIds: [3] },
      ],
      links: [link(1, -10, 0, 1, 0), link(2, 1, 0, -20, 0), link(3, -10, 1, 1, 1)],
    }] } }
    const original = structuredClone(raw)
    const result = importLitegraph(raw as JsonObject, resolve)
    expect(result.diagnostics.map(item => item.code)).toContain('import.subgraphs.obsoleteInput')
    expect(result.diagnostics.map(item => item.code)).not.toContain('import.subgraphs.boundaryUnresolved')
    const body = result.document!.graphs['inner']!
    expect(boundaryItems(body.boundary, 'inputs')[1]!.binds).toEqual({ kind: 'unbound', type: { kind: 'concrete', name: 'INT' } })
    expect(deriveBoundarySchema(body, resolve).diagnostics.filter(item => item.severity === 'error')).toEqual([])
    expect(prompt(result.document!)['n10.n1']!.inputs).toEqual({ value: 19 })
    expect(raw).toEqual(original)

    const unknown = importLitegraph(raw as JsonObject, () => undefined)
    expect(unknown.diagnostics.map(item => item.code)).not.toContain('import.subgraphs.obsoleteInput')
    expect(unknown.diagnostics.map(item => item.code)).toContain('import.subgraphs.boundaryUnresolved')

    const connected = { ...raw, nodes: [{ ...instance(10), inputs: [
      { name: 'value', widget: { name: 'value' } },
      { name: 'obsolete', link: 10 },
    ] }, relay(20)], links: [link(10, 20, 0, 10, 1)] }
    const linked = importLitegraph(connected as JsonObject, resolve)
    expect(linked.diagnostics.map(item => item.code)).not.toContain('import.subgraphs.obsoleteInput')
    expect(linked.diagnostics.map(item => item.code)).toContain('import.subgraphs.boundaryUnresolved')

    for (const [includeInputs, socketLink] of [[true, null], [true, undefined], [false, undefined]] as const) {
      const nodes = [{ ...instance(10), inputs: includeInputs ? [
        { name: 'value', widget: { name: 'value' } },
        { name: 'obsolete', link: socketLink },
      ] : undefined }, relay(20)]
      for (const nested of [false, true]) {
        const graph = { nodes, links: [link(10, 20, 0, 10, 1)] }
        const authored = nested ? {
          ...raw, nodes: [instance(30, 'outer')], definitions: { subgraphs: [
            ...raw.definitions.subgraphs,
            { ...definition('outer'), ...graph, inputs: [], outputs: [] },
          ] },
        } : { ...raw, ...graph }
        const fromTopology = importLitegraph(authored as JsonObject, resolve)
        expect(fromTopology.diagnostics.map(item => item.code)).not.toContain('import.subgraphs.obsoleteInput')
        expect(fromTopology.diagnostics.map(item => item.code)).toContain('import.subgraphs.boundaryUnresolved')
      }
      const otherSlot = importLitegraph({ ...raw, nodes, links: [link(10, 20, 0, 10, 0)] } as JsonObject, resolve)
      expect(otherSlot.diagnostics.map(item => item.code)).toContain('import.subgraphs.obsoleteInput')
      expect(otherSlot.diagnostics.map(item => item.code)).not.toContain('import.subgraphs.boundaryUnresolved')
    }

    const sparse = importLitegraph({ ...raw, nodes: [
      { ...instance(10), inputs: [{ name: 'obsolete' }] }, relay(20),
    ], links: [link(10, 20, 0, 10, 0)] } as JsonObject, resolve)
    expect(sparse.diagnostics.map(item => item.code)).not.toContain('import.subgraphs.obsoleteInput')
    expect(sparse.diagnostics.map(item => item.code)).toContain('import.subgraphs.boundaryUnresolved')

    const dormant = importLitegraph({ ...raw, nodes: [] } as JsonObject, resolve)
    expect(dormant.diagnostics.map(item => item.code)).not.toContain('import.subgraphs.obsoleteInput')
    expect(dormant.diagnostics.map(item => item.code)).toContain('import.subgraphs.boundaryUnresolved')
  })

  it.each([false, true])('maps a scalar sink after a generated map crosses a subgraph boundary (unresolved input: %s)', (unresolved) => {
    const source: NodeSchema = {
      type: 'ListSource', displayName: 'Source', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'values', type: { kind: 'list', element: { kind: 'concrete', name: 'INT' } } }],
    }
    const sink: NodeSchema = {
      type: 'SaveValue', displayName: 'Save', category: 'test', source: 'v3', isOutputNode: true,
      body: [
        { kind: 'input', id: 'value', type: { kind: 'concrete', name: 'INT' }, optional: false },
        { kind: 'choice', id: 'mode', required: true, default: 'auto', shared: [], options: [{ key: 'auto', rows: [] }] },
        { kind: 'output', id: 'value', type: { kind: 'concrete', name: 'INT' } },
      ],
    }
    const resolver = (type: string) => type === 'ListSource' ? source : type === 'SaveValue' ? sink : resolve(type)
    const doc = imported({
      nodes: [
        { id: 10, type: 'inner', outputs: [{ name: 'result', links: [1] }] },
        { id: 20, type: 'SaveValue', inputs: [{ name: 'value', link: 1 }], outputs: [{ name: 'value' }], widgets_values: ['auto'] },
      ],
      links: [link(1, 10, 0, 20, 0)],
      definitions: { subgraphs: [{
        id: 'inner', name: 'inner', version: 1,
        inputs: unresolved ? [{ id: 'unresolved', name: 'missing', type: 'INT', linkIds: [3] }] : [],
        outputs: [{ id: 'out', name: 'result', type: 'INT', linkIds: [2] }],
        nodes: [
          { id: 1, type: 'ListSource', outputs: [{ name: 'values', links: [1] }] },
          { ...relay(2), outputs: [{ name: 'result', links: [2] }] },
          ...(unresolved ? [{ id: 3, type: 'UnknownInput', inputs: [{ name: 'missing', link: 3 }] }] : []),
        ],
        links: [link(1, 1, 0, 2, 0), link(2, 2, 0, -20, 0), ...(unresolved ? [link(3, -10, 0, 3, 0)] : [])],
      }] },
    }, resolver)
    expect(doc.graphs.g0!.nodes.n20!.region).toMatchObject({ kind: 'repeat', elementPorts: ['value'] })
    expect(boundaryItems(doc.graphs['list-map-n20']!.boundary, 'outputs')[0]!.id).toBe('output.value')
    if (unresolved) return
    const result = compile({ document: doc, revision: 1, resolve: resolver, scope: { kind: 'full' },
      connection: asConnectionId('test'), schemaHash: 'list-boundary', graphFeatures: ['regions', 'typedLiteral'] })
    expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
    if (result.ok) expect(result.artifact.dinksterGraph!.nodes.n20).toHaveProperty('region')
  })

  it('maps UUID ports, widget values, output indices and fan-out through a reusable definition', () => {
    const def = definition()
    def.nodes.push(relay(2))
    def.links.push(link(3, -10, 0, 2, 0))
    def.inputs[0]!.linkIds.push(3)
    const raw = { nodes: [instance(1), instance(2, 'inner', 31)], links: [], definitions: { subgraphs: [def] } }
    const doc = imported(raw)
    expect(doc.graphs['inner']!.boundary).toEqual({
      body: [
        { kind: 'input', id: 'in', displayName: 'value', promoted: true,
          binds: { kind: 'port', node: 'n1', port: 'value' }, alsoBinds: [{ kind: 'port', node: 'n2', port: 'value' }] },
        { kind: 'output', id: 'out', displayName: 'result', binds: { kind: 'port', node: 'n1', port: 'result' } },
      ],
    })
    expect(doc.graphs.g0!.nodes.n1!.type).toBe('#inner')
    expect(doc.graphs.g0!.nodes.n1!.values).toEqual({ in: 19 })
    expect(doc.graphs.g0!.nodes.n2!.values).toEqual({ in: 31 })
    expect(doc.graphs['inner']!.nodes.n1!.values).toEqual({ value: 7 })
    expect(Object.values(prompt(doc)).map((node) => node.inputs['value']).sort()).toEqual([19, 19, 31, 31])
    expect(imported(raw)).toEqual(doc)
  })

  it('compiles named instance values through boundary IDs without changing sibling values or child fallbacks', () => {
    const raw = { nodes: [
      { ...instance(10), widgets_values: undefined, widgets_values_named: { value: 19 } },
      { ...instance(20, 'inner', 47), widgets_values_named: { value: 31 } },
      { ...instance(30), widgets_values: undefined, widgets_values_named: { in: 43 } },
      { ...instance(40), widgets_values: [] },
    ], links: [], definitions: { subgraphs: [definition()] } }
    const original = structuredClone(raw)
    const doc = imported(raw)
    const compiled = prompt(doc)
    expect(compiled['n10.n1']!.inputs['value']).toBe(19)
    expect(compiled['n20.n1']!.inputs['value']).toBe(31)
    expect(compiled['n30.n1']!.inputs['value']).toBe(43)
    expect(compiled['n40.n1']!.inputs['value']).toBe(7)
    expect(raw).toEqual(original)
  })

  it('uses the listed promoted widget without dropping unlisted input deliveries', () => {
    const toggle: NodeSchema = {
      type: 'Toggle', displayName: 'Toggle', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'input', id: 'enabled', type: { kind: 'concrete', name: 'BOOLEAN' }, optional: false,
        widget: { widgetType: 'BOOLEAN', options: {}, default: false } }],
    }
    const def = { ...definition(), inputs: [{ id: 'in', name: 'value', type: 'INT', linkIds: [1767] }],
      links: [link(1767, -10, 0, 1, 0), link(2, 1, 0, -20, 0)] }
    const raw = { nodes: [instance(10)], links: [], definitions: { subgraphs: [{ ...def,
      nodes: [...def.nodes, { id: 2, type: 'Toggle', inputs: [{ name: 'enabled', widget: { name: 'enabled' }, link: 368 }], widgets_values: [false] }],
      links: [{ ...link(368, -10, 0, 2, 0), type: 'BOOLEAN' }, ...def.links],
    }] } }
    const resolver = (type: string) => type === 'Toggle' ? toggle : resolve(type)
    const original = JSON.parse(JSON.stringify(raw))
    const result = importLitegraph(raw as unknown as JsonObject, resolver)
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      severity: 'warning', code: 'import.subgraphs.boundaryTypeConflict',
      data: { graphId: 'inner', boundaryId: 'in', rowName: 'value', promotedLink: 1767, conflictingLinks: [368] },
    }))
    expect(raw).toEqual(original)
    const doc = imported(raw, resolver)
    const body = doc.graphs['inner']!
    expect(boundaryItems(body.boundary, 'inputs')[0]).toMatchObject({ promoted: true,
      binds: { kind: 'port', node: 'n1', port: 'value' },
      alsoBinds: [{ kind: 'port', node: 'n2', port: 'enabled' }],
    })
    const derived = deriveBoundarySchema(body, resolver)
    expect(derived.schema!.body[0]).toMatchObject({ type: { kind: 'concrete', name: 'INT' },
      widget: { widgetType: 'INT', default: 7 } })
    expect(Object.keys(body.nodes).sort()).toEqual(['n1', 'n2'])
    expect(body.nodes.n2!.values).toEqual({ enabled: false })
    expect(doc.ext!['importer.litegraphDefinitions']).toEqual(raw.definitions)
    expect(raw.definitions.subgraphs[0]!.links[0]!.id).toBe(368)
    const compiled = prompt(doc, resolver)
    expect(compiled['n10.n1']!.inputs['value']).toBe(19)
    expect(compiled['n10.n2']!.inputs['enabled']).toBe(19)
    const matching = JSON.parse(JSON.stringify(raw))
    matching.definitions.subgraphs[0].links[0].type = 'INT'
    expect(importLitegraph(matching, resolver).diagnostics.map((item) => item.code))
      .not.toContain('import.subgraphs.boundaryTypeConflict')
  })

  it('retains recursive definition catalogs and nested instances', () => {
    const decorated: NodeSchema = { ...schema, body: [
      { ...schema.body[0] as InputSpec, tooltip: 'Value help', optional: true, onAbsent: 'fail',
        acceptsStorage: true, visible: { formula: 'value > 10' },
        labelFormula: { formula: '"Value " + str(value)' },
        ext: { 'fixture.row': { inherited: 'value' } },
        widget: { widgetType: 'INT', options: { min: 0, max: 50 }, default: 5 } },
      { kind: 'output', id: 'result', type: { kind: 'concrete', name: 'INT' },
        preview: true, optional: true, tooltip: 'Result help', knownValue: { input: 'value' } },
    ] }
    const resolver = (type: string) => type === 'Relay' ? decorated : undefined
    const outer = { ...definition('outer'), nodes: [instance(1)], definitions: { subgraphs: [definition()] } }
    const doc = imported({ nodes: [instance(1, 'outer')], links: [], definitions: { subgraphs: [outer] } }, resolver)
    expect(Object.keys(doc.graphs).sort()).toEqual(['g0', 'inner', 'outer'])
    expect(doc.graphs['outer']!.nodes.n1!.type).toBe('#inner')
    expect(doc.graphs.g0!.nodes.n1!.type).toBe('#outer')
    expect(prompt(doc, resolver)['n1.n1.n1']!.inputs['value']).toBe(19)
    const derived = documentResolver(doc, resolver)('#outer')!
    for (const value of [7, 19]) {
      const elab = elaborateInterface(derived, { values: { in: value } })
      const input = elabInputsOf(elab).find((row) => row.spec.id === 'in')!
      expect(input.spec.hidden === true).toBe(value < 10)
      expect(input.spec.displayName).toBe('value')
      expect(input.spec).toMatchObject({ tooltip: 'Value help', onAbsent: 'fail', acceptsStorage: true,
        ext: { 'fixture.row': { inherited: 'value' } }, widget: { options: { min: 0, max: 50 } } })
      expect(elabOutputsOf(elab).find((row) => row.spec.id === 'out')!.spec).toMatchObject({
        preview: true, optional: true, tooltip: 'Result help', knownValue: { input: 'in' },
      })
    }
  })

  it('retains nested definitions when boundary node schemas are unavailable', () => {
    const outer = { ...definition('outer'), nodes: [instance(1)], definitions: { subgraphs: [definition()] } }
    const result = importLitegraph(
      { nodes: [instance(1, 'outer')], links: [], definitions: { subgraphs: [outer] } } as JsonObject,
      () => undefined,
    )
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    expect(result.diagnostics.map((item) => item.code)).toContain('import.schema.missing')
    expect(result.diagnostics.map((item) => item.code)).toContain('import.subgraphs.boundaryUnresolved')
    expect(Object.keys(result.document!.graphs).sort()).toEqual(['g0', 'inner', 'outer'])
    expect(result.document!.graphs['outer']!.nodes.n1!.type).toBe('#inner')
    expect(result.document!.graphs.g0!.nodes.n1!.type).toBe('#outer')
  })

  it('preserves a boundary port that is incompatible with an available schema', () => {
    const incompatibleSchema: NodeSchema = {
      ...schema,
      body: [{ ...schema.body[0] as InputSpec, id: 'current_value' }, schema.body[1]!],
    }
    const result = importLitegraph(
      { nodes: [instance(1)], links: [], definitions: { subgraphs: [definition()] } } as JsonObject,
      (type) => type === 'Relay' ? incompatibleSchema : undefined,
    )
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    expect(result.diagnostics.filter((item) => item.code === 'import.subgraphs.boundaryUnresolved')).toHaveLength(1)
    expect(result.diagnostics.map((item) => item.code)).not.toContain('import.subgraphs.inlined')
    expect(Object.keys(result.document!.graphs).sort()).toEqual(['g0', 'inner'])
    expect(result.document!.graphs.g0!.nodes.n1!.type).toBe('#inner')
    expect(result.document!.graphs['inner']!.nodes.n1!.type).toBe('Relay')
  })

  it.each([false, true])('preserves nested input junction boundaries without inlining shared definitions (linked: %s)', (linked) => {
    const outer = { ...definition('outer'), nodes: [instance(1), { id: 2, type: 'Reroute',
      inputs: [{ name: '', link: 1 }], outputs: [{ name: '' }] }],
    links: [link(1, -10, 0, 2, 0), link(2, 2, 0, 1, 0), link(3, 1, 0, -20, 0)] }
    const raw = { nodes: [
      { ...instance(1, 'outer'), inputs: [{ name: 'value', widget: { name: 'value' }, link: linked ? 10 : null }] },
      { ...instance(2, 'outer', 31), inputs: [{ name: 'value', widget: { name: 'value' }, link: linked ? 20 : null }] },
      ...(linked ? [
        { ...relay(7), inputs: [{ name: 'value', widget: { name: 'value' }, link: null }], widgets_values: [37] },
        { ...relay(8), inputs: [{ name: 'value', widget: { name: 'value' }, link: null }], widgets_values: [53] },
      ] : []),
    ], links: linked ? [link(10, 7, 0, 1, 0), link(20, 8, 0, 2, 0)] : [], definitions: { subgraphs: [outer, definition()] } }
    const result = importLitegraph(raw as unknown as JsonObject, resolve)
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    expect(Object.keys(result.document!.graphs).sort()).toEqual(['g0', 'inner', 'outer'])
    expect(boundaryItems(result.document!.graphs.outer!.boundary, 'inputs')[0]!.binds).toEqual({ kind: 'port', node: 'n1', port: 'in', viaReroute: 'r2' })
    expect(Object.values(result.document!.graphs.outer!.links)).toEqual([
      expect.objectContaining({ from: { reroute: 'r2' }, to: { node: 'n1', port: 'in' } }),
    ])
    expect(result.diagnostics.map((item) => item.code)).not.toContain('import.subgraphs.inlined')
    expect(result.document!.graphs.g0!.nodes.n1!.values).toEqual({ in: 19 })
    expect(result.document!.graphs.g0!.nodes.n2!.values).toEqual({ in: 31 })
    const compiled = prompt(result.document!)
    expect(compiled['n1.n1.n1']!.inputs.value).toEqual(linked ? ['n7', 0] : 19)
    expect(compiled['n2.n1.n1']!.inputs.value).toEqual(linked ? ['n8', 0] : 31)
  })

  it('retains native bends on both boundaries without changing the compiled connection', () => {
    const def = { ...definition(), nodes: [{ ...relay(), flags: { pinned: true } }],
      reroutes: [{ id: 1, pos: [30, 40] }, { id: 2, pos: [50, 60] }],
      links: definition().links.map((wire) => ({ ...wire, parentId: wire.id })) }
    const sink = { ...relay(9), inputs: [{ name: 'value', link: 10 }] }
    const doc = imported({ nodes: [instance(1), sink], links: [link(10, 1, 0, 9, 0)], definitions: { subgraphs: [def] } })
    expect(doc.view.graphs.inner!.nodes.n1!.pinned).toBe(true)
    expect(boundaryItems(doc.graphs.inner!.boundary, 'inputs')[0]!.binds.viaReroute).toBe('rn1')
    expect(boundaryItems(doc.graphs.inner!.boundary, 'outputs')[0]!.binds.viaReroute).toBe('rn2')
    const compiled = prompt(doc)
    expect(compiled['n1.n1']!.inputs.value).toBe(19)
    expect(compiled.n9!.inputs.value).toEqual(['n1.n1', 0])
  })

  it('resolves output reroute chains while preserving unrelated internal links', () => {
    const def = { ...definition(), nodes: [relay(), relay(2),
      { id: 3, type: 'Reroute', pos: [100, 200], inputs: [{ name: '', link: 3 }], outputs: [{ name: '' }] },
      { id: 4, type: 'Reroute', pos: [300, 400], inputs: [{ name: '', link: 4 }], outputs: [{ name: '' }] },
    ], links: [link(1, -10, 0, 1, 0), link(2, 1, 0, 2, 0),
      link(3, 2, 0, 3, 0), link(4, 3, 0, 4, 0), link(5, 4, 0, -20, 0)] }
    const sink = { ...relay(9), inputs: [{ name: 'value', link: 10 }] }
    const doc = imported({ nodes: [instance(1), sink], links: [link(10, 1, 0, 9, 0)],
      definitions: { subgraphs: [def] } })
    expect(boundaryItems(doc.graphs.inner!.boundary, 'outputs')[0]!.binds).toEqual({ kind: 'port', node: 'n2', port: 'result', viaReroute: 'r4' })
    expect(Object.values(doc.graphs.inner!.links).map(({ from, to }) => ({ from, to }))).toEqual([
      { from: { node: 'n1', port: 'result' }, to: { node: 'n2', port: 'value' } },
      { from: { node: 'n2', port: 'result' }, to: { reroute: 'r3' } },
      { from: { reroute: 'r3' }, to: { reroute: 'r4' } },
    ])
    expect(doc.view.graphs.inner!.reroutes).toEqual({
      r3: { position: { x: 100, y: 200 } }, r4: { position: { x: 300, y: 400 } },
    })
    const compiled = prompt(doc)
    expect(compiled['n1.n1']!.inputs.value).toBe(19)
    expect(compiled['n1.n2']!.inputs.value).toEqual(['n1.n1', 0])
    expect(compiled.n9!.inputs.value).toEqual(['n1.n2', 0])
  })

  it.each([false, true])('preserves input boundary reroute fanout and occurrence-specific upstream drivers (linked: %s)', (linked) => {
    const def = { ...definition(), nodes: [
      { ...relay(), inputs: [{ name: 'value', widget: { name: 'value' }, link: 3 }] },
      { ...relay(2), inputs: [{ name: 'value', widget: { name: 'value' }, link: 4 }] },
      { id: 3, type: 'Reroute', pos: [110, 210], inputs: [{ name: '', link: 1 }], outputs: [{ name: '' }] },
      { id: 4, type: 'Reroute', pos: [310, 410], inputs: [{ name: '', link: 2 }], outputs: [{ name: '' }] },
    ], links: [link(1, -10, 0, 3, 0), link(2, 3, 0, 4, 0),
      link(3, 4, 0, 1, 0), link(4, 3, 0, 2, 0), link(5, 2, 0, -20, 0)] }
    const sourceA = { ...relay(7), inputs: [{ name: 'value', widget: { name: 'value' }, link: null }], widgets_values: [37] }
    const sourceB = { ...relay(8), inputs: [{ name: 'value', widget: { name: 'value' }, link: null }], widgets_values: [53] }
    const doc = imported({ nodes: [sourceA, sourceB,
      { ...instance(10), inputs: [{ name: 'value', link: linked ? 10 : null }] },
      { ...instance(20, 'inner', 31), inputs: [{ name: 'value', link: linked ? 20 : null }] },
    ], links: linked ? [link(10, 7, 0, 10, 0), link(20, 8, 0, 20, 0)] : [], definitions: { subgraphs: [def] } })
    expect(Object.keys(doc.graphs.inner!.nodes)).toEqual(['n1', 'n2'])
    expect(Object.keys(doc.graphs.inner!.reroutes)).toEqual(['r3', 'r4'])
    expect(Object.values(doc.graphs.inner!.links).map(({ from, to }) => ({ from, to }))).toEqual([
      { from: { reroute: 'r3' }, to: { reroute: 'r4' } },
      { from: { reroute: 'r4' }, to: { node: 'n1', port: 'value' } },
      { from: { reroute: 'r3' }, to: { node: 'n2', port: 'value' } },
    ])
    expect(doc.view.graphs.inner!.reroutes).toEqual({
      r3: { position: { x: 110, y: 210 } }, r4: { position: { x: 310, y: 410 } },
    })
    expect(Object.values(doc.graphs.g0!.links).map(({ from, to }) => ({ from, to }))).toEqual(linked ? [
      { from: { node: 'n7', port: 'result' }, to: { node: 'n10', port: 'in' } },
      { from: { node: 'n8', port: 'result' }, to: { node: 'n20', port: 'in' } },
    ] : [])
    const before = JSON.stringify(doc)
    const compiled = prompt(doc)
    expect(compiled.n7!.inputs.value).toBe(37)
    expect(compiled.n8!.inputs.value).toBe(53)
    for (const innerNode of ['n1', 'n2']) {
      expect(compiled[`n10.${innerNode}`]!.inputs.value).toEqual(linked ? ['n7', 0] : 19)
      expect(compiled[`n20.${innerNode}`]!.inputs.value).toEqual(linked ? ['n8', 0] : 31)
    }
    expect(Object.keys(compiled).sort()).toEqual(['n10.n1', 'n10.n2', 'n20.n1', 'n20.n2', 'n7', 'n8'])
    expect(JSON.stringify(doc)).toBe(before)
    const reopened = loadDocument(JSON.parse(before)).document!
    expect(reopened).toEqual(doc)
    expect(prompt(reopened)).toEqual(compiled)
    if (linked) {
      const owner = { instancePath: [], node: doc.graphs.g0!.nodes.n10!.id }
      const topology = effectiveOccurrenceTopology(doc, resolve, owner)
      expect(topology.diagnostics).toEqual([])
      expect(topology.projectedParentLinks).toHaveLength(1)
      expect(topology.projectedParentLinks[0]!.to.endpoint).toEqual({ reroute: 'r3' })
      const identity = topology.projectedParentLinks[0]!.identity
      expect(identity.kind).toBe('parentLeg')
      if (identity.kind !== 'parentLeg') throw new Error('missing projected parent identity')
      const suppressed: WorkflowDocument = { ...doc, occurrenceTopologies: {
        n10: { owner, bodyGraph: doc.graphs.inner!.id, links: {}, nextOrdinal: 0,
          suppressedDeliveries: [{ kind: 'projectedLeg', delivery: identity.delivery, route: identity.route }] },
      } }
      expect(loadDocument(suppressed).document).toEqual(suppressed)
      const isolated = prompt(suppressed)
      for (const innerNode of ['n1', 'n2']) {
        expect(isolated[`n10.${innerNode}`]!.inputs.value).toBe(19)
        expect(isolated[`n20.${innerNode}`]!.inputs.value).toEqual(['n8', 0])
      }
    }
  })

  it.each([false, true])('preserves mixed direct and junction input fanout in authored order (direct first: %s)', (directFirst) => {
    const def = { ...definition(), nodes: [relay(), relay(2), relay(5),
      { id: 3, type: 'Reroute', pos: [110, 210], inputs: [{ name: '', link: 1 }], outputs: [{ name: '' }] },
      { id: 4, type: 'Reroute', pos: [310, 410], inputs: [{ name: '', link: 4 }], outputs: [{ name: '' }] },
    ], links: [
      ...(directFirst ? [link(6, -10, 0, 5, 0)] : []),
      link(1, -10, 0, 3, 0), link(2, 3, 0, 1, 0),
      link(4, -10, 0, 4, 0), link(5, 4, 0, 2, 0),
      ...(!directFirst ? [link(6, -10, 0, 5, 0)] : []), link(7, 2, 0, -20, 0),
    ] }
    const doc = imported({ nodes: [
      { ...relay(7), inputs: [{ name: 'value', link: null }], widgets_values: [37] },
      { ...instance(10), inputs: [{ name: 'value', link: 10 }] }, instance(20, 'inner', 31),
    ], links: [link(10, 7, 0, 10, 0)], definitions: { subgraphs: [def] } })
    const direct = { kind: 'port', node: 'n5', port: 'value' }
    const junctions = [
      { kind: 'port', node: 'n1', port: 'value', viaReroute: 'r3' },
      { kind: 'port', node: 'n2', port: 'value', viaReroute: 'r4' },
    ]
    const item = boundaryItems(doc.graphs.inner!.boundary, 'inputs')[0]!
    expect([item.binds, ...(item.alsoBinds ?? [])]).toEqual(directFirst ? [direct, ...junctions] : [...junctions, direct])
    expect(Object.keys(doc.graphs.inner!.nodes)).toEqual(['n1', 'n2', 'n5'])
    expect(Object.values(doc.graphs.inner!.links).map(({ from, to }) => ({ from, to }))).toEqual([
      { from: { reroute: 'r3' }, to: { node: 'n1', port: 'value' } },
      { from: { reroute: 'r4' }, to: { node: 'n2', port: 'value' } },
    ])
    expect(doc.view.graphs.inner!.reroutes).toEqual({ r3: { position: { x: 110, y: 210 } }, r4: { position: { x: 310, y: 410 } } })
    const before = JSON.stringify(doc)
    const compiled = prompt(doc)
    for (const node of ['n1', 'n2', 'n5']) {
      expect(compiled[`n10.${node}`]!.inputs.value).toEqual(['n7', 0])
      expect(compiled[`n20.${node}`]!.inputs.value).toBe(31)
    }
    const owner = { instancePath: [], node: doc.graphs.g0!.nodes.n10!.id }
    const topology = effectiveOccurrenceTopology(doc, resolve, owner)
    expect(topology.diagnostics).toEqual([])
    expect(topology.projectedParentLinks.map((link) => link.to.endpoint)).toEqual(directFirst
      ? [expect.objectContaining({ node: 'n5', port: 'value' }), { reroute: 'r3' }, { reroute: 'r4' }]
      : [{ reroute: 'r3' }, { reroute: 'r4' }, expect.objectContaining({ node: 'n5', port: 'value' })])
    const identity = topology.projectedParentLinks.find((link) => 'reroute' in link.to.endpoint && link.to.endpoint.reroute === 'r4')!.identity
    if (identity.kind !== 'parentLeg') throw new Error('missing projected parent identity')
    const suppressed: WorkflowDocument = { ...doc, occurrenceTopologies: {
      n10: { owner, bodyGraph: doc.graphs.inner!.id, links: {}, nextOrdinal: 0,
        suppressedDeliveries: [{ kind: 'projectedLeg', delivery: identity.delivery, route: identity.route }] },
    } }
    expect(loadDocument(suppressed).document).toEqual(suppressed)
    const isolated = prompt(suppressed)
    expect(isolated['n10.n1']!.inputs.value).toEqual(['n7', 0])
    expect(isolated['n10.n2']!.inputs.value).toBe(19)
    expect(isolated['n10.n5']!.inputs.value).toEqual(['n7', 0])
    for (const node of ['n1', 'n2', 'n5']) expect(isolated[`n20.${node}`]!.inputs.value).toBe(31)
    expect(JSON.stringify(doc)).toBe(before)
    expect(prompt(loadDocument(JSON.parse(before)).document!)).toEqual(compiled)
  })

  it('migrates legacy proxy widgets without interpreting missing host values as overrides', () => {
    const def = { ...definition(), inputs: [], links: [link(2, 1, 0, -20, 0)] }
    const node = { ...instance(1), inputs: [], properties: { proxyWidgets: [['1', 'value']] }, widgets_values: [] }
    const doc = imported({ nodes: [node], links: [], definitions: { subgraphs: [def] } })
    expect(boundaryItems(doc.graphs['inner']!.boundary, 'inputs')[0]!.promoted).toBe(true)
    expect(doc.graphs.g0!.nodes.n1!.values).toEqual({})
    expect(doc.graphs['inner']!.nodes.n1!.values).toEqual({ value: 7 })
  })

  it.each(['audio', 'missing'])('maps sparse instance socket %s independently of promoted widget order', (socket) => {
    const def = definition()
    def.nodes.push(relay(2), relay(3))
    def.inputs.push(
      { id: 'duration', name: 'duration', type: 'INT', linkIds: [3] },
      { id: 'audio', name: 'audio', type: 'INT', linkIds: [4] },
    )
    def.links.push(link(3, -10, 1, 2, 0), link(4, -10, 2, 3, 0))
    const doc = imported({ nodes: [
      { ...instance(1), inputs: [
        { name: 'value', widget: { name: 'value' } }, { name: socket, link: 9 },
      ], widgets_values: [19, 360, 71] },
      { ...relay(4), inputs: [], widgets_values: [53] },
    ], links: [link(9, 4, 0, 1, 1)], definitions: { subgraphs: [def] } })
    if (socket === 'missing') {
      const result = compile({ document: doc, revision: 1, resolve, scope: { kind: 'full' },
        connection: asConnectionId('test'), schemaHash: 'test' })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'compile.boundary.missingInput' }))
      return
    }
    const compiled = prompt(doc)
    expect(compiled['n1.n1']!.inputs['value']).toBe(19)
    expect(compiled['n1.n2']!.inputs['value']).toBe(360)
    expect(compiled['n1.n3']!.inputs['value']).toEqual(['n4', 0])
    expect(doc.graphs.g0!.nodes.n1!.values).toEqual({ in: 19, duration: 360, audio: 71 })
  })

  it.each([
    ['inputs', 'missing', false], ['inputs', 'shared', false],
    ['outputs', 'missing', false], ['outputs', 'shared', false], ['outputs', 'second', false],
    ['inputs', 'missing', true], ['inputs', 'shared', true],
    ['outputs', 'missing', true], ['outputs', 'shared', true], ['outputs', 'second', true],
  ] as const)('resolves %s socket %s only by a unique boundary identity (full: %s)', (side, socket, full) => {
    const def = definition()
    def.nodes.push(relay(2))
    def[side][0]!.name = 'shared'
    def[side].push({ id: 'second', name: 'shared', type: 'INT', linkIds: [3] })
    def.links.push(side === 'inputs' ? link(3, -10, 1, 2, 0) : link(3, 2, 0, -20, 1))
    const host = { ...instance(1),
      inputs: side === 'inputs'
        ? [{ name: socket, link: 9 }, ...(full ? [{ name: 'second' }] : [])]
        : [{ name: 'value', widget: { name: 'value' } }],
      outputs: side === 'outputs'
        ? [{ name: socket, links: [9] }, ...(full ? [{ name: 'out' }] : [])]
        : [{ name: 'result' }],
      widgets_values: [19, 31],
    }
    const external = { ...relay(4), inputs: side === 'outputs' ? [{ name: 'value', link: 9 }] : [], widgets_values: [53] }
    const raw = { nodes: [host, external], definitions: { subgraphs: [def] },
      links: [side === 'inputs' ? link(9, 4, 0, 1, 0) : link(9, 1, 0, 4, 0)],
    }
    if (socket === 'second') {
      expect(prompt(imported(raw))['n4']!.inputs['value']).toEqual(['n1.n2', 0])
      return
    }
    if (side === 'outputs') {
      const result = importLitegraph(raw as JsonObject, resolve)
      expect(result.diagnostics).toContainEqual(expect.objectContaining({ severity: 'error', code: 'import.link.outputSlot' }))
      return
    }
    const doc = imported(raw)
    const result = compile({ document: doc, revision: 1, resolve, scope: { kind: 'full' },
      connection: asConnectionId('test'), schemaHash: 'test' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: 'compile.boundary.missingInput',
    }))
  })

  it('keeps modern promoted seed values separate from implicit controller entries', () => {
    const controlled: NodeSchema = { ...schema, body: [
      { ...schema.body[0] as InputSpec, kind: 'input', id: 'value', type: { kind: 'concrete', name: 'INT' }, optional: false,
        widget: { widgetType: 'INT', options: {}, controller: 'after_generate' } }, schema.body[1]!,
    ] }
    const resolver = (type: string) => type === 'Relay' ? controlled : undefined
    const def = definition()
    def.nodes[0]!.widgets_values.push('fixed')
    const doc = imported({ nodes: [instance(1)], links: [], definitions: { subgraphs: [def] } }, resolver)
    expect(doc.graphs.g0!.nodes.n1!.values).toEqual({ in: 19 })
    expect(doc.graphs['inner']!.nodes.n1!.controllers).toEqual({ value: 'fixed' })
    expect(prompt(doc, resolver)['n1.n1']!.inputs['value']).toBe(19)
  })

  it.each(['INT', 'FLOAT'])('imports repeated output links only with matching declared types (%s)', (type) => {
    const def = definition()
    def.links.push({ ...link(3, 1, 0, -20, 0), type })
    def.outputs[0]!.linkIds = [3]
    const raw = { nodes: [instance(10), { ...relay(20), inputs: [{ name: 'value', link: 9 }] }],
      links: [link(9, 10, 0, 20, 0)], definitions: { subgraphs: [def] } }
    const before = JSON.stringify(raw)
    if (type !== 'INT') {
      const result = importLitegraph(raw as JsonObject, resolve)
      expect(result.document).toBeUndefined()
      expect(result.diagnostics).toContainEqual(expect.objectContaining({
        severity: 'error', code: 'import.subgraphs.boundaryUnsupported',
      }))
      expect(JSON.stringify(raw)).toBe(before)
      return
    }
    const doc = imported(raw)
    expect(boundaryItems(doc.graphs.inner!.boundary, 'outputs')[0]!.binds).toEqual({ kind: 'port', node: 'n1', port: 'result' })
    expect(prompt(doc).n20!.inputs.value).toEqual(['n10.n1', 0])
    expect(JSON.stringify(raw)).toBe(before)
  })

  it.each([false, true])('resolves materialized native family members through imported boundaries (grouped: %s)', (grouped) => {
    const amount = { kind: 'input' as const, id: 'amount', type: { kind: 'concrete' as const, name: 'INT' }, optional: false }
    const family: NodeSchema = { ...schema, type: 'Family', body: [
      { kind: 'group', id: 'items',
        ...(grouped
          ? { member: [amount, { kind: 'input' as const, id: 'other', type: { kind: 'concrete' as const, name: 'INT' }, optional: true }] }
          : { value: amount }),
        keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 }, grows: 'link', minMembers: 1, maxMembers: 5 },
      schema.body[1]!,
    ] }
    const resolver = (type: string) => type === 'Family' ? family : resolve(type)
    const def = { ...definition(), nodes: [{ id: 1, type: 'Family',
      inputs: [{ name: grouped ? 'items.item2.amount' : 'items.item2', link: 1 }], outputs: [{ name: 'result' }] }] }
    const result = importLitegraph({ nodes: [{ ...instance(1), inputs: [{ name: 'value' }], widgets_values: [] },
      { id: 3, type: 'PrimitiveNode', widgets_values: [29], outputs: [{ name: 'INT' }] }],
      links: [[3, 3, 0, 1, 0, 'INT']], definitions: { subgraphs: [def] } } as JsonObject, withPrimitives(resolver), undefined, [], PRIMITIVE_SCHEMAS)
    expect(result.diagnostics.filter((item) => item.severity !== 'info')).toEqual([])
    const doc = result.document!
    const port = grouped ? 'items.item2.amount' : 'items.item2'
    expect(boundaryItems(doc.graphs.inner!.boundary, 'inputs')[0]!.binds).toEqual({ kind: 'port', node: 'n1', port })
    expect(deriveBoundarySchema(doc.graphs.inner!, resolver).diagnostics).toEqual([])
    const compiled = prompt(doc, resolver)
    expect(compiled['n1.n1']!.inputs).toEqual({ [port]: 29 })
    expect(prompt(loadDocument(JSON.parse(JSON.stringify(doc))).document!, resolver)).toEqual(compiled)
    const flattenPlan = planFlattenBoundaryRoutes(doc.graphs.inner!, resolver, doc.graphs.g0!.nodes.n1!, doc.graphs.g0!)
    expect(flattenPlan.boundaryPlan).toEqual([
      { side: 'input', id: 'in', route: 'plain' },
      { side: 'output', id: 'out', route: 'plain' },
    ])
    expect(flattenPlan.statePlan.status).toBe('ready')
    const body = doc.graphs.inner!
    const missingMember = deriveBoundarySchema({ ...body, nodes: { ...body.nodes,
      n1: { ...body.nodes.n1!, dynamic: { items: { members: ['item1'], seq: 2 } } },
    } }, resolver)
    expect(missingMember.schema?.body.find((row) => 'id' in row && row.id === 'in')).toMatchObject({
      kind: 'input', unavailable: { code: 'boundary.memberMissing' }, sent: false,
    })
    expect(missingMember.schema?.body.find((row) => 'id' in row && row.id === 'out')).toMatchObject({
      kind: 'output', type: { kind: 'concrete', name: 'INT' },
    })
    expect(missingMember.diagnostics.some((item) => item.severity === 'error')).toBe(true)
  })

  it('resolves a nested group member beneath an outer group', () => {
    const family: NodeSchema = { ...schema, type: 'NestedFamily', body: [
      { kind: 'group', id: 'outer', keys: { kind: 'numbered', prefix: 'row', start: 0, pad: 0 }, grows: 'link', minMembers: 1, maxMembers: 1,
        member: [{ kind: 'group', id: 'inner', keys: { kind: 'numbered', prefix: 'sub', start: 0, pad: 0 }, grows: 'link', minMembers: 1, maxMembers: 4,
          value: { kind: 'input', id: 'amount', type: { kind: 'concrete', name: 'INT' }, optional: false } }] },
      schema.body[1]!,
    ] }
    const resolver = (type: string) => type === family.type ? family : resolve(type)
    const base = imported({ nodes: [{ ...instance(1), inputs: [{ name: 'value' }], widgets_values: [] },
      { id: 3, type: 'PrimitiveNode', widgets_values: [29], outputs: [{ name: 'INT' }] }],
      links: [[3, 3, 0, 1, 0, 'INT']], definitions: { subgraphs: [definition()] } })
    const inner = base.graphs.inner!
    const doc = { ...base, graphs: { ...base.graphs, inner: { ...inner,
      nodes: { n1: { ...inner.nodes.n1!, type: family.type, values: {}, dynamic: {
        outer: { members: ['row0'], seq: 1 },
        'outer.row0.inner': { members: ['sub2'], seq: 3 },
      } } },
      boundary: { body: [{ kind: 'input', id: 'in', binds: {
        kind: 'port', node: 'n1', port: 'outer.row0.inner.sub2',
      } }, ...inner.boundary!.body.filter((entry) => entry.kind !== 'input')] },
    } } } as unknown as WorkflowDocument
    const body = doc.graphs.inner!
    const elaborated = elaborateInterface(family, body.nodes.n1!, undefined, { promoteGhosts: false })
    expect(elaborated.diagnostics).toEqual([])
    expect(elabInputsOf(elaborated).filter((input) => input.apiName !== undefined).map((input) => input.address))
      .toEqual([{ port: 'outer.row0.inner.sub2' }])
    expect(deriveBoundarySchema(body, resolver).diagnostics).toEqual([])
    expect(prompt(doc, resolver)['n1.n1']!.inputs).toEqual({ 'outer.row0.inner.sub2': 29 })
    const reopened = loadDocument(JSON.parse(JSON.stringify(doc))).document!
    expect(prompt(reopened, resolver)).toEqual(prompt(doc, resolver))
    expect(classifyFlattenBoundaryRoute(body, boundaryItems(body.boundary, 'inputs')[0]!, resolver, 'input')).toBe('plain')
    const flattenPlan = planFlattenBoundaryRoutes(body, resolver, doc.graphs.g0!.nodes.n1!, doc.graphs.g0!)
    expect(flattenPlan.boundaryPlan).toEqual([
      { side: 'input', id: 'in', route: 'plain' },
      { side: 'output', id: 'out', route: 'plain' },
    ])
    expect(flattenPlan.statePlan.status, JSON.stringify(flattenPlan.statePlan)).toBe('ready')
    if (flattenPlan.statePlan.status === 'ready') {
      expect(flattenPlan.statePlan.nodes[0]!.dynamic).toEqual(body.nodes.n1!.dynamic)
    }
    const missingMember = { ...body, nodes: { n1: { ...body.nodes.n1!, dynamic: {
      outer: { members: ['row0'], seq: 1 },
      'outer.row0.inner': { members: ['sub1'], seq: 3 },
    } } } } as unknown as typeof body
    const missingSchema = deriveBoundarySchema(missingMember, resolver).schema
    expect(missingSchema?.body.find((row) => 'id' in row && row.id === 'in')).toMatchObject({
      kind: 'input', unavailable: { code: 'boundary.memberMissing' }, sent: false,
    })
    expect(missingSchema?.body.find((row) => 'id' in row && row.id === 'out')).toMatchObject({
      kind: 'output', type: { kind: 'concrete', name: 'INT' },
    })
    expect(planFlattenBoundaryRoutes(missingMember, resolver, doc.graphs.g0!.nodes.n1!, doc.graphs.g0!).statePlan.status)
      .toBe('refused')
  })

  it.each([2, 4])('preserves mode %s without executing a structural producer', (mode) => {
    const def = { ...definition(), nodes: [{ id: 1, type: 'PrimitiveNode', widgets_values: [7], outputs: [{ name: 'INT' }] }],
      inputs: [], links: [link(2, 1, 0, -20, 0)] }
    const target = { ...relay(2), inputs: [{ name: 'value', widget: { name: 'value' }, link: 1 }], widgets_values: [53] }
    const doc = imported({ nodes: [{ ...instance(1), inputs: [], widgets_values: [], mode }, target],
      links: [[1, 1, 0, 2, 0, 'INT']], definitions: { subgraphs: [def] } })
    expect(doc.graphs.g0!.nodes.n1!.mode).toBe(mode === 2 ? 'muted' : 'bypassed')
    expect(prompt(doc)).toEqual({ n2: expect.objectContaining({ inputs: { value: 53 } }) })
  })

  it('preserves disconnected boundary slots before connected slots without shifting deliveries', () => {
    const def = {
      ...definition(),
      inputs: [
        { id: 'unused-in', name: 'unused', type: 'FLOAT', linkIds: [] },
        { id: 'in', name: 'value', type: 'INT', linkIds: [1] },
      ],
      outputs: [
        { id: 'unused-out', name: 'unused', type: 'FLOAT', linkIds: [] },
        { id: 'out', name: 'result', type: 'INT', linkIds: [2] },
      ],
      links: [link(1, -10, 1, 1, 0), link(2, 1, 0, -20, 1)],
    }
    const host = (id: number, value: number) => ({
      ...instance(id, 'inner', value),
      inputs: [{ name: 'unused' }, { name: 'value', widget: { name: 'value' } }],
      outputs: [{ name: 'unused' }, { name: 'result' }],
    })
    const raw = {
      nodes: [host(1, 11), host(2, 29), relay(3), relay(4)],
      links: [[1, 1, 1, 3, 0, 'INT'], [2, 2, 1, 4, 0, 'INT']],
      definitions: { subgraphs: [def] },
    }
    const source = JSON.stringify(raw)
    const doc = imported(raw)
    expect(JSON.stringify(raw)).toBe(source)
    const body = doc.graphs.inner!
    expect(boundaryItems(body.boundary, 'inputs').map((item) => item.id)).toEqual(['unused-in', 'in'])
    expect(boundaryItems(body.boundary, 'outputs').map((item) => item.id)).toEqual(['unused-out', 'out'])
    const derived = deriveBoundarySchema(body, resolve)
    expect(derived.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    expect(derived.schema!.body.filter((item) => item.kind === 'input' || item.kind === 'output')
      .map((item) => [item.kind, item.id, item.type])).toEqual([
      ['input', 'unused-in', { kind: 'concrete', name: 'FLOAT' }],
      ['input', 'in', { kind: 'concrete', name: 'INT' }],
      ['output', 'unused-out', { kind: 'concrete', name: 'FLOAT' }],
      ['output', 'out', { kind: 'concrete', name: 'INT' }],
    ])
    expect(Object.keys(body.nodes)).toEqual(['n1'])
    expect(body.nodes.n1!.type).toBe('Relay')
    expect(body.links).toEqual({})
    expect(doc.graphs.g0!.links.l1).toMatchObject({ from: { node: 'n1', port: 'out' }, to: { node: 'n3', port: 'value' } })
    expect(doc.graphs.g0!.links.l2).toMatchObject({ from: { node: 'n2', port: 'out' }, to: { node: 'n4', port: 'value' } })
    const before = JSON.stringify(doc)
    const compiled = prompt(doc)
    expect(compiled['n1.n1']!.inputs.value).toBe(11)
    expect(compiled['n2.n1']!.inputs.value).toBe(29)
    expect(compiled.n3!.inputs.value).toEqual(['n1.n1', 0])
    expect(compiled.n4!.inputs.value).toEqual(['n2.n1', 0])
    expect(JSON.stringify(doc)).toBe(before)
    expect(prompt(loadDocument(JSON.parse(before)).document!)).toEqual(compiled)
  })

  it.each([
    { value: false, controllers: { in: 'fixed' }, warnings: [] },
    { value: true, controllers: { in: 'randomize' }, warnings: [] },
    { value: null, controllers: {}, warnings: [] },
  ])('decodes promoted controller $value without shifting the following literal', ({ value, controllers, warnings }) => {
    const seeded: NodeSchema = { ...schema, body: [
      { kind: 'input', id: 'value', type: { kind: 'concrete', name: 'INT' }, optional: false,
        widget: { widgetType: 'INT', options: {}, default: 5, controller: 'after_generate' } },
      { kind: 'output', id: 'result', type: { kind: 'concrete', name: 'INT' } },
    ] }
    const resolver = (type: string) => type === 'Relay' ? seeded : undefined
    const raw = { nodes: [{ ...instance(10), widgets_values: [value, 29],
      properties: { proxyWidgets: [['1', '$$canvas-image-preview'], ['1', 'control_after_generate'], ['-1', 'value']] } }], links: [],
      definitions: { subgraphs: [{ ...definition(), nodes: [{ ...relay(), widgets_values: [7, 'decrement'] }] }] } }
    const before = JSON.stringify(raw)
    const result = importLitegraph(raw as JsonObject, resolver)
    expect(result.diagnostics.map((item) => item.code)).toEqual(warnings)
    expect(result.document!.graphs.g0!.nodes.n10!.controllers).toEqual(controllers)
    expect(result.document!.graphs.g0!.nodes.n10!.values).toEqual({ in: 29 })
    expect(result.document!.graphs.inner!.nodes.n1!.controllers).toEqual({ value: 'decrement' })
    expect(prompt(result.document!, resolver)['n10.n1']!.inputs.value).toBe(29)
    const reopened = loadDocument(JSON.parse(JSON.stringify(result.document))).document!
    expect(reopened.graphs.g0!.nodes.n10!.controllers).toEqual(controllers)
    expect(prompt(reopened, resolver)['n10.n1']!.inputs.value).toBe(29)
    expect(JSON.stringify(raw)).toBe(before)
  })

  it('preserves primitive proxy values independently through structural output boundaries', () => {
    const def = { ...definition(), inputs: [], nodes: [
      { id: 1, type: 'PrimitiveNode', pos: [61, 29], outputs: [{ name: 'INT', type: 'INT' }], widgets_values: [7, 'fixed'] },
    ], links: [link(2, 1, 0, -20, 0)] }
    const host = (id: number, value: Json, mode: string) => ({ ...instance(id), inputs: [], widgets_values: [value, mode],
      properties: { proxyWidgets: [['1', 'value'], ['1', 'control_after_generate']] } })
    const raw = { nodes: [host(1, 11, 'increment'), host(2, 29, 'randomize'), relay(3), relay(4),
      { ...host(5, 41, 'decrement'), widgets_values: [] }, relay(6), host(7, null, 'fixed'), relay(8)],
      links: [[1, 1, 0, 3, 0, 'INT'], [2, 2, 0, 4, 0, 'INT'], [3, 5, 0, 6, 0, 'INT'], [4, 7, 0, 8, 0, 'INT']], definitions: { subgraphs: [def] } }
    const source = JSON.stringify(raw)
    const doc = imported(raw)
    expect(JSON.stringify(raw)).toBe(source)
    expect(doc.graphs.inner!.nodes).toEqual({ n1: {
      id: 'n1', type: 'dinkster.utilities.primitive_int', values: { value: 7 }, controllers: { value: 'fixed' },
      ext: { 'importer.inputs': { type: 'dinkster.utilities.primitive_int', labels: { value: 'value' } } },
    } })
    expect(doc.graphs.inner!.links).toEqual({})
    expect(boundaryItems(doc.graphs.inner!.boundary, 'inputs')).toEqual([{
      kind: 'input', id: 'proxy-primitive-1', displayName: 'value', binds: { kind: 'port', node: 'n1', port: 'value' }, promoted: true,
    }])
    expect(doc.view.graphs.inner!.nodes.n1!.position).toEqual({ x: 61, y: 29 })
    expect(doc.graphs.g0!.nodes.n1!.values).toEqual({ 'proxy-primitive-1': 11 })
    expect(doc.graphs.g0!.nodes.n2!.values).toEqual({ 'proxy-primitive-1': 29 })
    expect(doc.graphs.g0!.nodes.n1!.controllers).toEqual({ 'proxy-primitive-1': 'increment' })
    expect(doc.graphs.g0!.nodes.n2!.controllers).toEqual({ 'proxy-primitive-1': 'randomize' })
    expect(doc.graphs.g0!.nodes.n5!.values).toEqual({})
    const before = JSON.stringify(doc)
    const compiled = prompt(doc)
    expect(Object.keys(compiled).sort()).toEqual(['n3', 'n4', 'n6', 'n8'])
    expect(compiled.n3!.inputs.value).toBe(11)
    expect(compiled.n4!.inputs.value).toBe(29)
    expect(compiled.n6!.inputs.value).toBe(7)
    expect(compiled.n8!.inputs.value).toBeNull()
    expect(JSON.stringify(doc)).toBe(before)
    expect(prompt(loadDocument(JSON.parse(before)).document!)).toEqual(compiled)
    const store = new DocumentStore(doc, coreCommandRegistry())
    const linked = JSON.parse(before) as WorkflowDocument
    const root = linked.graphs.g0!
    const driven = { ...linked, graphs: { ...linked.graphs, g0: { ...root,
      nodes: { ...root.nodes, n9: { ...root.nodes.n3!, id: asNodeId('n9'), values: { value: 53 } } },
      links: { ...root.links, l9: { id: asLinkId('l9'),
        from: { node: asNodeId('n9'), port: asPortId('result') },
        to: { node: asNodeId('n1'), port: asPortId('proxy-primitive-1') } } },
    } } }
    expect(prompt(driven).n3!.inputs.value).toEqual(['n9', 0])
    expect(store.dispatch({ command: 'node.remove', params: { graphId: 'inner', nodeIds: ['n1'] } }).ok).toBe(true)
    expect(store.doc.graphs.inner!.nodes).toEqual({})
    expect(store.undo()).toBe(true)
    expect(store.doc.graphs.inner).toEqual(doc.graphs.inner)
    expect(prompt(store.doc)).toEqual(compiled)
  })

  it.each([['value', '2'], ['1: 2: value', undefined]])('resolves nested legacy widget %s without confusing identical names', (name, sourceId) => {
    const inner = definition()
    inner.nodes.push(relay(2))
    inner.inputs.push({ id: 'in2', name: 'value_1', type: 'INT', linkIds: [3] })
    inner.links.push(link(3, -10, 1, 2, 0))
    const nested = { ...instance(1), inputs: [{ name: 'value' }, { name: 'value_1' }], widgets_values: [] }
    const outer = { ...definition('outer'), nodes: [nested], inputs: [], links: [link(2, 1, 0, -20, 0)] }
    const host = { ...instance(1, 'outer', 37), inputs: [], properties: {
      proxyWidgets: [[...['1', name], ...(sourceId ? [sourceId] : [])]],
    } }
    const doc = imported({ nodes: [host], definitions: { subgraphs: [outer, inner] } })
    const compiled = prompt(doc)
    expect(compiled['n1.n1.n1']!.inputs['value']).toBe(7)
    expect(compiled['n1.n1.n2']!.inputs['value']).toBe(37)
  })

  it.each([0, 1, 2])('keeps virtual canvas preview proxy %s out of serialized widget positions and executable boundaries', (index) => {
    const def = definition()
    def.nodes.push(relay(2))
    const proxies = [['1', 'value'], ['2', 'value']]
    proxies.splice(index, 0, ['1', '$$canvas-image-preview'])
    const raw = { nodes: [{ ...instance(10), inputs: [], widgets_values: [17, 29],
      properties: { proxyWidgets: proxies } }], definitions: { subgraphs: [def] } }
    const before = JSON.stringify(raw)
    const result = importLitegraph(raw as unknown as JsonObject, resolve)
    expect(result.diagnostics).toEqual([])
    const doc = result.document!
    expect(deriveBoundarySchema(doc.graphs.inner!, resolve).schema).toBeDefined()
    expect(boundaryItems(doc.graphs.inner!.boundary, 'inputs')).toHaveLength(2)
    expect(Object.values(doc.graphs.inner!.nodes).map((node) => node.type)).toEqual(['Relay', 'Relay'])
    const compiled = prompt(doc)
    expect(compiled['n10.n1']!.inputs['value']).toBe(17)
    expect(compiled['n10.n2']!.inputs['value']).toBe(29)
    expect(doc.graphs.g0!.nodes.n10!.ext!['importer.subgraphWidgets']).toEqual({ values: [17, 29], proxies })
    expect(JSON.stringify(raw)).toBe(before)
  })

  it('maps a net delivery across a boundary without leaving a synthetic source', () => {
    const target = relay()
    target.inputs[0]!.link = 3
    const def = { ...definition(), nodes: [target,
      { id: 2, type: 'SetNode', inputs: [{ name: '*', type: 'INT', link: 1 }], outputs: [{ name: 'INT', type: 'INT', links: [] }], widgets_values: ['shared'] },
      { id: 3, type: 'GetNode', outputs: [{ name: 'INT', type: 'INT', links: [3] }], widgets_values: ['shared'] },
    ], links: [link(1, -10, 0, 2, 0), link(2, 1, 0, -20, 0), link(3, 3, 0, 1, 0)] }
    const doc = imported({ nodes: [instance(1), relay(2)], links: [[1, 2, 0, 1, 0, 'INT']], definitions: { subgraphs: [def] } })
    expect(boundaryItems(doc.graphs['inner']!.boundary, 'inputs')[0]!.binds).toEqual({ kind: 'port', node: 'n1', port: 'value' })
    expect(prompt(doc)['n1.n1']!.inputs['value']).toEqual(['n2', 0])
  })

  it('maps distinct custom virtual boundary IDs without changing real edges', () => {
    const def = { ...definition(), inputNode: { id: 41 }, outputNode: { id: '42' },
      links: [link(1, 41, 0, 1, 0), link(2, 1, 0, 42, 0)] }
    const doc = imported({ nodes: [instance(1)], definitions: { subgraphs: [def] } })
    expect(prompt(doc)['n1.n1']!.inputs['value']).toBe(19)
    expect(boundaryItems(doc.graphs['inner']!.boundary, 'outputs')[0]!.binds).toEqual({ kind: 'port', node: 'n1', port: 'result' })
  })

})
