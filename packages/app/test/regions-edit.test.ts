import { afterEach, expect, it, vi } from 'vitest'
import { buildDinksterRegistry } from '@dinkster/client'
import type { DinksterNodesPayload, JsonObject } from '@dinkster/core'
import { createWorkflowApp } from './fixtures/workflow-app.js'
import { registerEditAmender } from '../src/editors/widget-editors.js'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('captures a regions field without an open picture, with the switch and capture in one undo step', async () => {
  vi.stubGlobal('location', { protocol: 'http:', host: 'test' })
  const app = createWorkflowApp(null)
  try {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { dinkster: { version: 'test', schemaWire: 2 }, nodes: {
      'test.source': { schemaVersion: 2, nodeType: 'test.source', displayName: 'Source', body: [
        { kind: 'input', id: 'value', type: { kind: 'concrete', types: ['REGION'] }, required: false },
      ] },
      'test.boxes': { schemaVersion: 2, nodeType: 'test.boxes', displayName: 'Boxes', body: [
        { kind: 'input', id: 'source', type: { kind: 'concrete', types: ['REGION'] }, required: false },
        { kind: 'input', id: 'keep', type: { kind: 'concrete', types: ['BOOLEAN'] }, default: false },
        { kind: 'state', id: 'areas', type: { kind: 'concrete', types: ['JSON'] }, default: null },
        { kind: 'state', id: 'baseline', type: { kind: 'concrete', types: ['JSON'] }, default: null },
        { kind: 'state', id: 'follow', type: { kind: 'concrete', types: ['STRING'] }, default: '', partOfRun: false },
        { kind: 'input', id: 'width', type: { kind: 'concrete', types: ['INT'] }, default: 640 },
        { kind: 'input', id: 'height', type: { kind: 'concrete', types: ['INT'] }, default: 480 },
        { kind: 'editor', id: 'another_picture', widget: { type: 'REGIONS',
          reads: { incoming: 'source', keep: 'keep', frame_width: 'width', frame_height: 'height' },
          writes: { regions: 'areas', last_incoming: 'baseline', follow_run: 'follow' } } },
      ] },
    } } as DinksterNodesPayload))
    const incoming = { frames: [[{ box: { x: 17, y: 29, width: 123, height: 61 }, label: 'sign',
      mask: { kind: 'packed', shape: [2, 3], data: 'rA==' }, score: 0.83, id: 'sign-1', properties: { custom: 'preserved' } }]], image_size: [480, 640] }
    const original: JsonObject = { format: 'dinkster-workflow', formatVersion: 1, lineage: 'boxes', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nextOrdinal: 3, nets: {}, reroutes: {},
        links: { wire: { id: 'wire', from: { node: 'data', tap: 'value' }, to: { node: 'boxes', port: 'source' } } },
        nodes: { data: { id: 'data', type: 'test.source', values: { value: incoming } },
          boxes: { id: 'boxes', type: 'test.boxes', values: {} } } } },
      view: { graphs: { g0: { nodes: { boxes: { position: { x: 100, y: 100 } } } } } },
    }
    expect(await app.openDocument(original, 'Boxes')).toEqual([])
    const tab = app.activeTab()!
    expect(backend.registry.get()?.diagnostics).toEqual([])
    const switchTo = (value: boolean) => app.dispatchEditTo(tab, { command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'boxes', inputId: 'keep', value } })
    expect((await switchTo(true)).ok).toBe(true)
    expect(tab.store.doc.graphs['g0']!.nodes['boxes']!.values).toMatchObject({ keep: true, areas: incoming, baseline: incoming })
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc.graphs['g0']!.nodes['boxes']!.values).toEqual({})
    expect((await switchTo(true)).ok).toBe(true)
    expect((await switchTo(false)).ok).toBe(true)
    expect(tab.store.doc.graphs['g0']!.nodes['boxes']!.values).toMatchObject({ keep: false, areas: incoming, baseline: null, follow: '' })
  } finally { app.dispose() }
})

it('adds the command a registered editor kind it has never seen returns for an edit to its node, in one undo step', async () => {
  vi.stubGlobal('location', { protocol: 'http:', host: 'test' })
  const app = createWorkflowApp(null)
  const unregister = registerEditAmender('pack.stamp', {
    changedMessage: 'inNodeRegions.editChanged', failedMessage: 'inNodeRegions.readFailed',
    amend: ({ target, after, editor }) => after.values['mode'] === 'on'
      ? Promise.resolve({ command: 'node.setValues', params: { ...target, values: { [editor.parts.writes['stamp']!]: 'stamped' } } })
      : undefined,
  })
  try {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { dinkster: { version: 'test', schemaWire: 2 }, nodes: {
      'test.stamped': { schemaVersion: 2, nodeType: 'test.stamped', displayName: 'Stamped', body: [
        { kind: 'input', id: 'mode', type: { kind: 'concrete', types: ['STRING'] }, default: 'off' },
        { kind: 'state', id: 'stamp', type: { kind: 'concrete', types: ['STRING'] }, default: '' },
        { kind: 'editor', id: 'stamper', widget: { type: 'pack.stamp', reads: { mode: 'mode' }, writes: { stamp: 'stamp' } } },
      ] },
    } } as DinksterNodesPayload))
    expect(await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'stamped', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nextOrdinal: 2, nets: {}, reroutes: {}, links: {},
        nodes: { n: { id: 'n', type: 'test.stamped', values: {} } } } },
      view: { graphs: { g0: { nodes: { n: { position: { x: 0, y: 0 } } } } } } }, 'Stamped')).toEqual([])
    const tab = app.activeTab()!
    const values = () => tab.store.doc.graphs['g0']!.nodes['n']!.values
    const set = (value: string) => app.dispatchEditTo(tab, { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'n', inputId: 'mode', value } })
    expect((await set('quiet')).ok).toBe(true)
    expect(values()).toEqual({ mode: 'quiet' })
    expect((await set('on')).ok).toBe(true)
    expect(values()).toEqual({ mode: 'on', stamp: 'stamped' })
    expect(tab.store.undo()).toBe(true)
    expect(values()).toEqual({ mode: 'quiet' })
  } finally { unregister(); app.dispose() }
})
