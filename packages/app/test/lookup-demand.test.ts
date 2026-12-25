/**
 * What a finished run's automatic values do to the answers the editor keeps:
 * a call the run got another answer from is asked again, and nothing else is.
 */
import { describe, expect, it } from 'vitest'
import { createLookupClient } from '@dinkster/client'
import { EMPTY_CONNECTIVITY, asConnectionId, asPortId, compile, coreCommandRegistry, documentResolver, DocumentStore, elaborateInterface, elabInputsOf, loadDocument, parseDinksterSchema, type NodeSchema } from '@dinkster/core'
import { LookupDemand, lookupAnswersOf, recordRunAnswers } from '../src/lookup-demand.js'
import { buildParamRows } from '../src/app-view-rows.js'
import { boundarySample } from '../../core/test/fixtures/boundary-sample.js'
import { withPrimitives } from '../../core/test/fixtures/primitive-schemas.js'
import { createWidgetRegistry, registerCoreWidgets, widgetRegistrationDoors } from '@dinkster/widgets'

const widgets = createWidgetRegistry()
registerCoreWidgets(widgetRegistrationDoors(widgets))

describe('recorded run answers', () => {
  it('keeps linked remote selections read-only and restores each occurrence after disconnect and reload', () => {
    const { schema: picker } = parseDinksterSchema('Picker', { body: [
      { kind: 'input', id: 'category', type: { kind: 'concrete', types: ['COMBO'] }, pin: false, sent: false,
        widget: { type: 'COMBO', options: ['intrinsic', 'sd', 'sdxl'] } },
      { kind: 'input', id: 'lora', type: { kind: 'concrete', types: ['COMBO'] },
        widget: { type: 'COMBO', options: { lookup: 'pack.loras', args: ['category'] } } },
    ] } as never)
    const { schema: source } = parseDinksterSchema('AdapterSource', { body: [
      { kind: 'output', id: 'adapter', type: { kind: 'concrete', types: ['COMBO'] } },
    ] } as never)
    const resolve = withPrimitives((type) => type === 'Picker' ? { ...picker!, isOutputNode: true }
      : type === 'AdapterSource' ? source : undefined)
    const binding = (id: string, node: string, port: string) => ({
      kind: 'input', id, binds: { kind: 'port', node, port }, promoted: true,
    })
    for (const depth of [0, 1, 2] as const) for (const literal of [true, false]) {
      const original = boundarySample(depth)
      const selection = depth === 0 ? 'lora' : depth === 1 ? 'pick' : 'list'
      const category = depth === 1 ? 'kind' : 'category'
      const doc = { ...original, graphs: {
        root: { ...original.graphs.root!, nodes: {
          first: { id: 'first', type: depth === 0 ? 'Picker' : depth === 1 ? '#detail' : '#portrait',
            values: { [category]: 'sd', [selection]: 'kept-first' } },
          second: { id: 'second', type: depth === 0 ? 'Picker' : depth === 1 ? '#detail' : '#portrait',
            values: { [category]: 'sdxl', [selection]: 'kept-second' } },
          outside: { id: 'outside', type: literal ? 'dinkster.utilities.primitive_choice' : 'AdapterSource',
            values: literal ? { value: 'outside-literal' } : {} },
        } },
        ...(depth > 0 ? { detail: { ...original.graphs.detail!, nodes: {
          sample: { id: 'sample', type: 'Picker', values: { category: 'sd' } },
        }, boundary: { body: [binding('kind', 'sample', 'category'), binding('pick', 'sample', 'lora')] } } } : {}),
        ...(depth === 2 ? { portrait: { ...original.graphs.portrait!, nodes: {
          detail: { id: 'detail', type: '#detail', values: { kind: 'sdxl' } },
        }, boundary: { body: [binding('category', 'detail', 'kind'), binding('list', 'detail', 'pick')] } } } : {}),
      } } as unknown as typeof original
      const store = new DocumentStore(doc, coreCommandRegistry(), 200, undefined, () => ({
        kind: 'initial', schemaResolverFor: (current) => documentResolver(current, resolve),
      }))
      for (const nodeId of ['first', 'second']) expect(store.dispatch({ command: 'params.expose', params: {
        graphId: 'root', nodeId, inputId: selection,
      } }).ok).toBe(true)
      const baseline = store.doc
      const answers = (_lookup: string, args: readonly unknown[]) => ({ state: 'ready' as const, answer: [`${args[0]}-only`] })
      const check = (document = store.doc, linked = false) => {
        expect(buildParamRows(document, resolve, widgets, answers).map((row) => {
          if (row.kind !== 'live') throw new Error(row.reason)
          return [row.entry.nodeId, row.entry.inputId, row.value, row.linked, row.spec!.options.options]
        })).toEqual([
          ['first', selection, 'kept-first', linked, ['sd-only']],
          ['second', selection, 'kept-second', false, ['sdxl-only']],
        ])
        const result = compile({ document, revision: 1, resolve, scope: { kind: 'full' },
          connection: asConnectionId('linked-options'), schemaHash: 'linked-options', lookupAnswers: answers })
        expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
        if (!result.ok) throw new Error('linked remote selection did not compile')
        const suffix = depth === 0 ? '' : depth === 1 ? '.sample' : '.detail.sample'
        expect(result.artifact.prompt[`first${suffix}`]!.inputs).toEqual({
          lora: linked ? literal ? 'outside-literal' : ['outside', 0] : 'kept-first',
        })
        expect(result.artifact.prompt[`second${suffix}`]!.inputs).toEqual({ lora: 'kept-second' })
        expect(document.graphs.detail).toEqual(doc.graphs.detail)
        expect(document.graphs.portrait).toEqual(doc.graphs.portrait)
      }
      check()
      expect(store.dispatch({ command: 'link.connect', params: { graphId: 'root',
        from: { node: 'outside', port: literal ? 'value' : 'adapter' }, to: { node: 'first', port: selection },
      } }).ok).toBe(true)
      const wired = store.doc
      check(wired, true)
      check(loadDocument(JSON.parse(JSON.stringify(wired))).document!, true)
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual({ ...baseline, graphs: { ...baseline.graphs,
        root: { ...baseline.graphs.root!, nextOrdinal: wired.graphs.root!.nextOrdinal },
      } })
      check()
      expect(store.redo()).toBe(true)
      expect(store.doc).toEqual(wired)
      check(wired, true)
      expect(store.dispatch({ command: 'link.disconnect', params: {
        graphId: 'root', linkId: Object.values(wired.graphs.root!.links)[0]!.id,
      } }).ok).toBe(true)
      check()
      const disconnected = store.doc
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(wired)
      check(store.doc, true)
      expect(store.redo()).toBe(true)
      expect(store.doc).toEqual(disconnected)
      check(loadDocument(JSON.parse(JSON.stringify(disconnected))).document!)
    }
  })

  it('keeps remote option answers and stored selections occurrence-local through boundary edits and failed refreshes', async () => {
    const { schema: parsed } = parseDinksterSchema('Picker', { body: [
      { kind: 'input', id: 'category', type: { kind: 'concrete', types: ['COMBO'] },
        pin: false, sent: false, widget: { type: 'COMBO', options: ['intrinsic', 'sd', 'sdxl', 'broken'] } },
      { kind: 'input', id: 'lora', type: { kind: 'concrete', types: ['COMBO'] },
        widget: { type: 'COMBO', options: { lookup: 'pack.loras', args: ['category'] } } },
    ] } as never)
    const schema: NodeSchema = { ...parsed!, isOutputNode: true, body: parsed!.body.map((row) => row.kind === 'input'
      ? { ...row, displayName: row.id === 'category' ? 'Model family' : 'Selected adapter',
        tooltip: row.id === 'category' ? 'Family used to request adapters' : 'Keep this adapter while refreshing',
        visible: true, readOnly: false, disabled: false }
      : row) }
    const resolve = (type: string) => type === 'Picker' ? schema : undefined
    const binding = (id: string, node: string, port: string) => ({
      kind: 'input', id, binds: { kind: 'port', node, port }, promoted: true,
    })
    for (const level of [0, 1, 2] as const) {
      const category = level === 1 ? 'kind' : 'category'
      const selection = level === 0 ? 'lora' : level === 1 ? 'pick' : 'list'
      const original = boundarySample(level)
      const doc = { ...original, graphs: {
        root: { ...original.graphs.root!, nodes: Object.fromEntries(['first', 'second'].map((id) => [id, {
          id, type: level === 0 ? 'Picker' : level === 1 ? '#detail' : '#portrait',
          values: { [category]: id === 'first' ? 'sd' : 'sdxl', [selection]: `kept-${id}` },
        }])) },
        ...(level > 0 ? { detail: { ...original.graphs.detail!, nodes: {
          sample: { id: 'sample', type: 'Picker', values: { category: 'sd' } },
        }, boundary: { body: [binding('kind', 'sample', 'category'), binding('pick', 'sample', 'lora')] } } } : {}),
        ...(level === 2 ? { portrait: { ...original.graphs.portrait!, nodes: {
          detail: { id: 'detail', type: '#detail', values: { kind: 'sdxl' } },
        }, boundary: { body: [binding('category', 'detail', 'kind'), binding('list', 'detail', 'pick')] } } } : {}),
      } } as unknown as typeof original
      const store = new DocumentStore(doc, coreCommandRegistry(), 200, undefined, () => ({
        kind: 'initial', schemaResolverFor: (current) => documentResolver(current, resolve),
      }))
      for (const nodeId of ['first', 'second']) expect(store.dispatch({ command: 'params.expose', params: {
        graphId: 'root', nodeId, inputId: selection,
      } }).ok).toBe(true)
      const baseline = store.doc
      const pending: { args: readonly string[]; answer: (status: number, body: unknown) => void; aborted: boolean }[] = []
      const client = createLookupClient({ baseUrl: '', fetchFn: (_url, init) => {
        const call = JSON.parse(String(init?.body)) as { nodeType: string; function: string; args: string[] }
        expect(call.nodeType).toBe('Picker')
        expect(call.function).toBe('pack.loras')
        return new Promise<Response>((resolve) => {
          const request = { args: call.args, aborted: false, answer: (status: number, body: unknown) =>
            resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) }
          init?.signal?.addEventListener('abort', () => { request.aborted = true })
          pending.push(request)
        })
      } })
      const demand = new LookupDemand(client)
      const answers = lookupAnswersOf(client)
      const draw = (document = store.doc) => {
        const derived = documentResolver(document, resolve)
        demand.show(['first', 'second'].map((id) => {
          const node = document.graphs.root!.nodes[id]!
          const elaborated = elaborateInterface(derived(node.type)!, node, EMPTY_CONNECTIVITY, { lookupAnswers: answers })
          const rows = elabInputsOf(elaborated)
          const categoryDefault = level === 2 ? document.graphs.portrait!.nodes.detail!.values.kind ?? 'sd' : 'sd'
          const reference = elabInputsOf(elaborateInterface(schema, { values: {
            category: node.values[category] ?? categoryDefault, lora: node.values[selection]!,
          } }, EMPTY_CONNECTIVITY, { lookupAnswers: answers }))
          expect(rows.map((row) => row.spec.id)).toEqual([category, selection])
          rows.forEach((row, index) => {
            const { outer: _scope, lookupScope: _lookupScope, ...spec } = row.spec
            const expected = reference[index]!.spec
            expect(spec).toEqual({ ...expected, id: row.spec.id,
              ...(level === 0 ? {} : { optional: true,
                ...(index === 0 ? { widget: { ...expected.widget!, default: categoryDefault } } : {}) }),
            })
            expect([row.readOnly, row.disabled, row.disabledReason]).toEqual([
              reference[index]!.readOnly, reference[index]!.disabled, reference[index]!.disabledReason,
            ])
            const looked = reference[index]!.looked
            expect(row.looked).toEqual(level === 0 || looked?.options === undefined || !('call' in looked.options) ? looked : {
              ...looked, options: { ...looked.options, call: { ...looked.options.call, nodeType: 'Picker' } },
            })
          })
          return { nodeType: node.type, node: id,
            items: elaborated.items }
        }))
        return buildParamRows(document, resolve, widgets, answers).map((row) => {
          if (row.kind !== 'live') throw new Error('remote option row is unavailable')
          expect(row.entry.graphId).toBe('root')
          expect(row.entry.inputId).toBe(selection)
          return { node: row.entry.nodeId, value: row.value, state: row.item.looked!.options!.state,
            options: row.spec!.options['options'] }
        })
      }
      const checkPrompt = (document = store.doc, firstValue = 'kept-first') => {
        const result = compile({ document, revision: store.revision, resolve,
          scope: { kind: 'full' }, connection: asConnectionId('lookup-ownership'), schemaHash: 'lookup-ownership', lookupAnswers: answers })
        expect(result.ok, JSON.stringify(!result.ok && result.diagnostics)).toBe(true)
        if (!result.ok) throw new Error('remote option document did not compile')
        const suffix = level === 0 ? '' : level === 1 ? '.sample' : '.detail.sample'
        expect(result.artifact.prompt).toEqual({
          [`first${suffix}`]: { class_type: 'Picker', inputs: { lora: firstValue }, outputIds: [] },
          [`second${suffix}`]: { class_type: 'Picker', inputs: { lora: 'kept-second' }, outputIds: [] },
        })
      }
      const settle = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve() }
      try {
        expect(draw().map((row) => [row.node, row.value, row.state])).toEqual([
          ['first', 'kept-first', 'loading'], ['second', 'kept-second', 'loading'],
        ])
        checkPrompt()
        await settle()
        expect(pending.map((request) => request.args[0]).sort()).toEqual(['sd', 'sdxl'])
        const oldFirst = pending.find((request) => request.args[0] === 'sd')!
        const sibling = pending.find((request) => request.args[0] === 'sdxl')!
        sibling.answer(200, { answer: ['sdxl-only'] })
        await settle()
        expect(draw()[1]).toEqual({ node: 'second', value: 'kept-second', state: 'ready', options: ['sdxl-only'] })
        expect(store.dispatch({ command: 'node.setValue', params: { graphId: 'root', nodeId: 'first', inputId: category, value: 'broken' } }).ok).toBe(true)
        const edited = store.doc
        draw()
        await settle()
        expect(oldFirst.aborted).toBe(true)
        oldFirst.answer(200, { answer: ['late-old-sd'] })
        await settle()
        const broken = pending.find((request) => request.args[0] === 'broken')!
        broken.answer(504, { error: 'lookup-timeout' })
        await settle()
        expect(draw()).toEqual([
          { node: 'first', value: 'kept-first', state: 'unavailable', options: undefined },
          { node: 'second', value: 'kept-second', state: 'ready', options: ['sdxl-only'] },
        ])
        checkPrompt()
        expect(store.undo()).toBe(true)
        expect(store.doc).toEqual(baseline)
        draw()
        await settle()
        const fresh = pending.filter((request) => request.args[0] === 'sd').at(-1)!
        expect(fresh).not.toBe(oldFirst)
        fresh.answer(200, { answer: ['sd-fresh'] })
        await settle()
        expect(draw()[0]).toEqual({ node: 'first', value: 'kept-first', state: 'ready', options: ['sd-fresh'] })
        demand.refresh('Picker', 'first', { lookup: 'pack.loras', args: ['sd'] })
        await settle()
        const refresh = pending.filter((request) => request.args[0] === 'sd').at(-1)!
        expect(refresh).not.toBe(fresh)
        refresh.answer(504, { error: 'lookup-timeout' })
        await settle()
        expect(draw()).toEqual([
          { node: 'first', value: 'kept-first', state: 'stale', options: ['sd-fresh'] },
          { node: 'second', value: 'kept-second', state: 'ready', options: ['sdxl-only'] },
        ])
        expect(store.doc).toEqual(baseline)
        expect(pending.filter((request) => request.args[0] === 'sdxl')).toHaveLength(1)
        checkPrompt()
        expect(store.redo()).toBe(true)
        expect(store.doc).toEqual(edited)
        const reopened = loadDocument(JSON.parse(JSON.stringify(store.doc))).document!
        expect(reopened).toEqual(edited)
        expect(reopened.graphs.root!.nodes.first!.values).toEqual({ [category]: 'broken', [selection]: 'kept-first' })
        expect(reopened.graphs.root!.nodes.second!.values).toEqual({ [category]: 'sdxl', [selection]: 'kept-second' })
        checkPrompt(reopened)
        client.invalidate(['pack.loras'])
        draw(reopened)
        await settle()
        const reopenedFirst = pending.filter((request) => request.args[0] === 'broken').at(-1)!
        const reopenedSecond = pending.filter((request) => request.args[0] === 'sdxl').at(-1)!
        expect(reopenedFirst).not.toBe(broken)
        expect(reopenedSecond).not.toBe(sibling)
        reopenedFirst.answer(200, { answer: ['broken-fresh'] })
        reopenedSecond.answer(200, { answer: ['sdxl-reopened'] })
        await settle()
        expect(draw(reopened)).toEqual([
          { node: 'first', value: 'kept-first', state: 'ready', options: ['broken-fresh'] },
          { node: 'second', value: 'kept-second', state: 'ready', options: ['sdxl-reopened'] },
        ])
        checkPrompt(reopened)

        expect(store.dispatch({ command: 'node.setValue', params: { graphId: 'root', nodeId: 'second', inputId: category, value: 'broken' } }).ok).toBe(true)
        const beforeShared = pending.length
        expect(draw().map((row) => row.options)).toEqual([['broken-fresh'], ['broken-fresh']])
        await settle()
        expect(pending).toHaveLength(beforeShared)
        client.invalidate(['pack.loras'])
        draw()
        await settle()
        expect(pending).toHaveLength(beforeShared + 1)
        const shared = pending.at(-1)!
        expect(shared.args).toEqual(['broken'])
        expect(store.dispatch({ command: 'node.setValue', params: { graphId: 'root', nodeId: 'first', inputId: category, value: 'sd' } }).ok).toBe(true)
        draw()
        await settle()
        expect(shared.aborted).toBe(false)
        shared.answer(200, { answer: ['still-second'] })
        await settle()
        const separate = pending.at(-1)!
        expect(separate).not.toBe(shared)
        expect(separate.args).toEqual(['sd'])
        separate.answer(200, { answer: ['only-first'] })
        await settle()
        expect(draw()).toEqual([
          { node: 'first', value: 'kept-first', state: 'ready', options: ['only-first'] },
          { node: 'second', value: 'kept-second', state: 'ready', options: ['still-second'] },
        ])
        checkPrompt()
        expect(store.undo()).toBe(true)
        expect(store.undo()).toBe(true)
        expect(store.doc).toEqual(edited)
        expect(store.dispatch({ command: 'node.setValue', params: { graphId: 'root', nodeId: 'second', inputId: category, value: 'broken' } }).ok).toBe(true)
        client.setPartition({ backend: '', epoch: 2, principal: 0 })
        const beforeCold = pending.length
        draw()
        await settle()
        expect(pending).toHaveLength(beforeCold + 1)
        const cold = pending.at(-1)!
        expect(cold.args).toEqual(['broken'])
        expect(store.dispatch({ command: 'node.setValue', params: { graphId: 'root', nodeId: 'first', inputId: category, value: 'sd' } }).ok).toBe(true)
        draw()
        await settle()
        expect(cold.aborted).toBe(false)
        cold.answer(200, { answer: ['cold-second'] })
        await settle()
        const coldFirst = pending.at(-1)!
        expect(coldFirst.args).toEqual(['sd'])
        coldFirst.answer(200, { answer: ['cold-first'] })
        await settle()
        expect(draw()).toEqual([
          { node: 'first', value: 'kept-first', state: 'ready', options: ['cold-first'] },
          { node: 'second', value: 'kept-second', state: 'ready', options: ['cold-second'] },
        ])
        expect(pending).toHaveLength(beforeCold + 2)
        checkPrompt()
        expect(store.undo()).toBe(true)
        expect(store.undo()).toBe(true)
        expect(store.doc).toEqual(edited)
        expect(draw()).toEqual([
          { node: 'first', value: 'kept-first', state: 'ready', options: ['cold-second'] },
          { node: 'second', value: 'kept-second', state: 'loading', options: undefined },
        ])
        await settle()
        const undoSecond = pending.at(-1)!
        expect(undoSecond.args).toEqual(['sdxl'])
        undoSecond.answer(200, { answer: ['undo-second'] })
        await settle()
        expect(draw()).toEqual([
          { node: 'first', value: 'kept-first', state: 'ready', options: ['cold-second'] },
          { node: 'second', value: 'kept-second', state: 'ready', options: ['undo-second'] },
        ])
        checkPrompt()
        const beforeSelection = store.doc
        expect(store.dispatch({ command: 'node.setValue', params: {
          graphId: 'root', nodeId: 'first', inputId: selection, value: 'edited-first',
        } }).ok).toBe(true)
        expect(draw()).toEqual([
          { node: 'first', value: 'edited-first', state: 'ready', options: ['cold-second'] },
          { node: 'second', value: 'kept-second', state: 'ready', options: ['undo-second'] },
        ])
        checkPrompt(store.doc, 'edited-first')
        const afterSelection = store.doc
        expect(store.undo()).toBe(true)
        expect(store.doc).toEqual(beforeSelection)
        checkPrompt()
        expect(store.redo()).toBe(true)
        expect(store.doc).toEqual(afterSelection)
        const reopenedSelection = loadDocument(JSON.parse(JSON.stringify(store.doc))).document!
        expect(reopenedSelection).toEqual(afterSelection)
        expect(draw(reopenedSelection)).toEqual([
          { node: 'first', value: 'edited-first', state: 'ready', options: ['cold-second'] },
          { node: 'second', value: 'kept-second', state: 'ready', options: ['undo-second'] },
        ])
        checkPrompt(reopenedSelection, 'edited-first')
        expect(store.doc.graphs.detail).toEqual(doc.graphs.detail)
        expect(store.doc.graphs.portrait).toEqual(doc.graphs.portrait)
        if (level > 0) {
          expect(store.dispatch({ command: 'node.setValues', params: {
            graphId: 'root', nodeId: 'first', values: {}, unset: [category],
          } }).ok).toBe(true)
          expect(draw()[0]).toEqual({ node: 'first', value: 'edited-first', state: 'ready',
            options: level === 2 ? ['undo-second'] : ['cold-first'] })
          checkPrompt(store.doc, 'edited-first')
          if (level === 2) {
            expect(store.dispatch({ command: 'node.setValues', params: {
              graphId: 'portrait', nodeId: 'detail', values: {}, unset: ['kind'],
            } }).ok).toBe(true)
            expect(draw()[0]).toEqual({ node: 'first', value: 'edited-first', state: 'ready', options: ['cold-first'] })
            expect(draw()[1]).toEqual({ node: 'second', value: 'kept-second', state: 'ready', options: ['undo-second'] })
            checkPrompt(store.doc, 'edited-first')
            expect(store.undo()).toBe(true)
            expect(draw()[0]).toEqual({ node: 'first', value: 'edited-first', state: 'ready', options: ['undo-second'] })
          }
          expect(store.undo()).toBe(true)
          expect(store.doc).toEqual(afterSelection)
          expect(draw()[0]).toEqual({ node: 'first', value: 'edited-first', state: 'ready', options: ['cold-second'] })
        }
      } finally {
        demand.dispose()
        client.dispose()
      }
    }
  })

  it('requests hidden lookup dependencies with native declarations and waits for their answers at both boundary depths', async () => {
    const field = (id: string, automatic?: { lookup: string; args: { formula: string }[] }): NodeSchema['body'][number] => ({
      kind: 'input', id, type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
      widget: { widgetType: 'FLOAT', options: {}, default: 0.1 }, ...(automatic === undefined ? {} : { automatic }),
    })
    const schema: NodeSchema = {
      type: 'Boundary sample', displayName: 'Treatment', category: 'test', source: 'v3', isOutputNode: false,
      body: [field('radius'), field('seed', { lookup: 'pack.seed', args: [{ formula: 'radius' }] }),
        field('unrelated', { lookup: 'pack.unrelated', args: [{ formula: '999' }] }),
        field('strength', { lookup: 'pack.double', args: [{ formula: 'seed' }] })],
    }
    for (const level of [1, 2] as const) {
      const original = boundarySample(level)
      const detail = original.graphs.detail!
      const portrait = original.graphs.portrait
      const doc = { ...original, graphs: { ...original.graphs,
        detail: { ...detail, nodes: { sample: { ...detail.nodes.sample!, values: {}, dynamic: {} } }, boundary: { body: detail.boundary!.body.filter((row) => row.kind === 'input' && ['radius', 'strength'].includes(row.id)) } },
        ...(portrait === undefined ? {} : { portrait: { ...portrait,
          nodes: { detail: { ...portrait.nodes.detail!, values: {} } },
          boundary: { body: portrait.boundary!.body.filter((row) => row.kind === 'input' && ['radius', 'strength'].includes(row.id)) },
        } }),
      } }
      const calls: { nodeType: string; function: string; args: number[] }[] = []
      const pending: Array<() => void> = []
      const client = createLookupClient({ baseUrl: '', fetchFn: async (_url, init) => {
        const call = JSON.parse(String(init?.body)) as typeof calls[number]
        calls.push(call)
        return new Promise<Response>((resolve) => pending.push(() => resolve(new Response(JSON.stringify({ answer: call.function === 'pack.seed' ? call.args[0] : call.args[0]! * 2 }), {
          status: 200, headers: { 'content-type': 'application/json' },
        }))))
      } })
      const demand = new LookupDemand(client)
      const derived = documentResolver(doc, (type) => type === schema.type ? schema : undefined)(level === 1 ? '#detail' : '#portrait')!
      const draw = (radius: number, fixed = false, open = false) => {
        const elaborated = elaborateInterface(derived, { values: { radius, ...(fixed ? { strength: 0.9 } : {}) } }, EMPTY_CONNECTIVITY, { lookupAnswers: lookupAnswersOf(client) })
        demand.show([{ nodeType: derived.type, node: 'outer', items: elaborated.items,
          ...(elaborated.lookupDependencies === undefined ? {} : { lookupDependencies: elaborated.lookupDependencies }),
          ...(open ? { openField: 'strength' } : {}),
        }])
        const item = elabInputsOf(elaborated).find((item) => item.spec.id === 'strength')!
        return open ? item.automaticIfEmptied : item.automatic
      }
      const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve() }
      for (const radius of [0.8, 0.2]) {
        expect(draw(radius)).toMatchObject({ state: 'not-known', reason: 'argument-unknown' })
        await settle()
        expect(calls.at(-1)).toMatchObject({ nodeType: 'Boundary sample', function: 'pack.seed', args: [radius] })
        expect(pending).toHaveLength(1)
        pending.shift()!()
        await settle()
        expect(draw(radius)).toMatchObject({ state: 'loading' })
        await settle()
        expect(calls.at(-1)).toMatchObject({ nodeType: 'Boundary sample', function: 'pack.double', args: [radius] })
        expect(pending).toHaveLength(1)
        pending.shift()!()
        await settle()
        expect(draw(radius)).toMatchObject({ state: 'worked-out', value: radius * 2 })
      }
      expect(calls.map((call) => call.function)).toEqual(['pack.seed', 'pack.double', 'pack.seed', 'pack.double'])
      expect(draw(0.6, true)).toBeUndefined()
      await settle()
      expect(calls).toHaveLength(4)
      expect(draw(0.6, true, true)).toMatchObject({ state: 'not-known' })
      await settle()
      expect(calls.at(-1)).toMatchObject({ nodeType: 'Boundary sample', function: 'pack.seed', args: [0.6] })
      demand.dispose()
      client.dispose()

      const quietDoc = { ...doc, graphs: { ...doc.graphs,
        detail: { ...doc.graphs.detail!, boundary: { body: doc.graphs.detail!.boundary!.body.map((row) => row.kind === 'input' && row.id === 'strength' ? { ...row, id: 'amount' } : row) } },
        ...(doc.graphs.portrait === undefined ? {} : { portrait: { ...doc.graphs.portrait,
          boundary: { body: doc.graphs.portrait.boundary!.body.map((row) => row.kind === 'input' && row.id === 'strength' && row.binds.kind === 'port'
            ? { ...row, id: 'mix', binds: { ...row.binds, port: asPortId('amount') } } : row) },
        } }),
      } }
      for (const [formula, expected] of [
        ['"Ready" if True else fixed(seed, 1)', 'Ready'],
        ['"Wired" if linked(seed) else "Unwired"', 'Unwired'],
        ['fixed(seed, 1) if True else "Ready"', '0.7'],
      ]) {
        const quietSchema = { ...schema, body: schema.body.map((row) => {
          if (row.kind !== 'input' || row.id !== 'strength') return row
          const { automatic: _automatic, ...field } = row
          return { ...field, labelFormula: { formula: formula! } }
        }) }
        const asked: unknown[] = []
        const quietClient = createLookupClient({ baseUrl: '', fetchFn: async (_url, init) => {
          asked.push(JSON.parse(String(init?.body)))
          return new Response(JSON.stringify({ answer: 0.7 }), { status: 200, headers: { 'content-type': 'application/json' } })
        } })
        const quietDemand = new LookupDemand(quietClient)
        const quietDerived = documentResolver(quietDoc, (type) => type === schema.type ? quietSchema : undefined)(level === 1 ? '#detail' : '#portrait')!
        const quietDraw = () => {
          const elaborated = elaborateInterface(quietDerived, { values: {} }, EMPTY_CONNECTIVITY, { lookupAnswers: lookupAnswersOf(quietClient) })
          quietDemand.show([{ nodeType: quietDerived.type, node: 'quiet', items: elaborated.items,
            ...(elaborated.lookupDependencies === undefined ? {} : { lookupDependencies: elaborated.lookupDependencies }),
          }])
          return elabInputsOf(elaborated).find((item) => item.spec.id === (level === 1 ? 'amount' : 'mix'))!.spec.displayName
        }
        quietDraw()
        await settle()
        expect(quietDraw()).toBe(expected)
        expect(asked).toEqual(expected === '0.7' ? [{ nodeType: 'Boundary sample', function: 'pack.seed', args: [0.1] }] : [])
        quietDemand.dispose()
        quietClient.dispose()
      }
    }
  })

  it('asks again only for the call whose field the run worked out to another value', async () => {
    const asked: unknown[] = []
    const answers: Record<string, unknown> = { sd: 99, sdxl: 30 }
    const client = createLookupClient({
      baseUrl: '',
      fetchFn: async (_url, init) => {
        const { args } = JSON.parse(String(init?.body)) as { args: [string] }
        asked.push(args[0])
        return new Response(JSON.stringify({ answer: answers[args[0]] }), { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })
    const call = (category: string) => ({ nodeType: 'dev.rate', node: category, function: 'pack.rate_of', args: [category] })
    await client.request(call('sd'))
    await client.request(call('sdxl'))
    answers['sd'] = 25
    recordRunAnswers(client, [
      { runtimeNodeId: 'n0', inputId: 'fps', lookup: 'pack.rate_of', args: ['sd'] },
      { runtimeNodeId: 'n1', inputId: 'fps', lookup: 'pack.rate_of', args: ['sdxl'] },
      { runtimeNodeId: 'n3', inputId: 'fps', lookup: 'pack.rate_of', args: ['sdxl'] },
    ], [
      // n0 got another answer; n1 got the one kept; n2 made no call the editor kept;
      // n3's default says nothing of the answer; n1's other field made no call.
      { runtimeNodeId: 'n0', inputId: 'fps', value: 25, workedOut: true },
      { runtimeNodeId: 'n1', inputId: 'fps', value: 30, workedOut: true },
      { runtimeNodeId: 'n2', inputId: 'fps', value: 12, workedOut: true },
      { runtimeNodeId: 'n3', inputId: 'fps', value: 24, workedOut: false },
      { runtimeNodeId: 'n1', inputId: 'other', value: 24, workedOut: true },
      { runtimeNodeId: 'n1', inputId: 'fps', value: 71, source: 'round-seed', roundNumbers: [2] },
    ])
    expect(await client.request(call('sd'))).toEqual({ state: 'ready', answer: 25 })
    expect(await client.request(call('sdxl'))).toEqual({ state: 'ready', answer: 30 })
    expect(asked).toEqual(['sd', 'sdxl', 'sd'])
  })

  it('asks an old call shown on screen once, without cancelling it as the scene is drawn again', async () => {
    const pending: Array<(answer: unknown) => void> = []
    let aborted = 0
    const client = createLookupClient({
      baseUrl: '',
      fetchFn: (_url, init) => new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { aborted += 1; reject(new DOMException('aborted', 'AbortError')) })
        pending.push((answer) => resolve(new Response(JSON.stringify({ answer }), { status: 200, headers: { 'content-type': 'application/json' } })))
      }),
    })
    const schema: NodeSchema = {
      type: 'dev.rate', displayName: 'Rate', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'input', id: 'fps', type: { kind: 'concrete', name: 'INT' }, optional: false,
        widget: { widgetType: 'INT', options: {}, default: 24 }, automatic: { lookup: 'pack.rate_of', args: [{ formula: '100' }] } }],
    }
    const demand = new LookupDemand(client)
    const show = () => demand.show([{ nodeType: 'dev.rate', node: 'n0',
      items: elaborateInterface(schema, { values: {} }, EMPTY_CONNECTIVITY, { lookupAnswers: lookupAnswersOf(client) }).items }])
    const settle = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve() }
    show()
    await settle()
    pending.shift()!(99)
    await settle()
    expect(client.entry({ function: 'pack.rate_of', args: [100] })).toEqual({ state: 'ready', answer: 99 })
    client.answerRecorded({ function: 'pack.rate_of', args: [100] }, 25)
    // Every change the client reports draws the scene again.
    show()
    await settle()
    show()
    show()
    await settle()
    expect([pending.length, aborted]).toEqual([1, 0])
    pending.shift()!(25)
    await settle()
    expect(client.entry({ function: 'pack.rate_of', args: [100] })).toEqual({ state: 'ready', answer: 25 })
  })
})
