import { prepareWorkflowApp } from './fixtures/workflow-app.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDinksterRegistry, type MountSettings } from '@dinkster/client'
import { buildScene, defaultTokens } from '@dinkster/canvas'
import { connectSharedSession, coreCommandRegistry, countWork, messagePlainText, planClipboardPaste, resolveImportedNodePacks, storedSaveTargetFixes, serializeSelection, type CommandOutcome, type DinksterNodesPayload, type JsonObject, builtInWidgetLooks } from '@dinkster/core'
import { pasteClipboardIntoTab } from '../src/clipboard-paste.js'
import { AppState, restoreNavigation } from '../src/app-state.js'
import { createActionHost } from '../src/button-presses.js'
import { createWorkflowApp } from './fixtures/workflow-app.js'
import { WorkflowViewWorker } from '../src/workflow-view-worker.js'
import { compilerProblemMessage, uniqueProblemDiagnostics } from '../src/problem-display.js'

;(globalThis as { location?: unknown }).location = { protocol: 'http:', host: 'test' }

const payload = {
  schemaVersion: 1, epoch: 1, dinkster: { version: 'migration-test', schemaWire: 2 }, packs: {},
  nodes: {
    Current: {
      displayName: 'Current', category: 'test',
      body: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 7 }],
      replacements: [{ from: 'Previous', cases: [{ to: 'Current', inputs: { amount: { kind: 'copy', input: 'oldAmount' } } }] }],
    },
  },
} satisfies DinksterNodesPayload

const document = () => ({
  format: 'dinkster-workflow', formatVersion: 1, lineage: 'migration-test', root: 'g0',
  graphs: { g0: {
    id: 'g0', name: 'root', nextOrdinal: 2, nets: {}, reroutes: {},
    nodes: {
      first: { id: 'first', type: 'Previous', values: { oldAmount: 11 } },
      second: { id: 'second', type: 'Previous', values: { oldAmount: 29 } },
    },
    links: { lost: { id: 'lost', from: { node: 'first', port: 'discarded' }, to: { node: 'second', port: 'font_color' } } },
  } },
  view: { graphs: { g0: { nodes: {
    first: { position: { x: 100, y: 100 } }, second: { position: { x: 450, y: 150 } },
  } } } },
})

function loadSchemas(app: AppState, catalog = payload): void {
  const backend = app.backends.get()[0]!
  backend.registry.set(buildDinksterRegistry(backend.id, catalog))
}

describe('native open-time replacement', () => {
  let app: AppState
  beforeEach(() => { app = createWorkflowApp(null) })
  afterEach(() => { app.dispose(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('maps saved choices on a local definition and its renamed promoted override without replacing either', async () => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: {
      Current: { displayName: 'Current', body: [
        { kind: 'input', id: 'flag', type: { kind: 'concrete', types: ['BOOLEAN'] }, default: false },
      ], replacements: [{ from: 'Current', migration: { historicalInputs: ['flag'] }, cases: [{
        to: 'Current', inputs: { flag: { kind: 'value', input: 'flag',
          transform: { kind: 'enumRename', map: { keep: true, discard: false } } } },
      }] }] },
    } }))
    const base = document()
    const graph = { ...base.graphs.g0, links: {} }
    const view = { nodes: { first: base.view.graphs.g0.nodes.first } }
    expect(await app.openDocument({ ...base, graphs: {
      g0: { ...graph, nodes: { first: { id: 'first', type: '#local', values: { preserve: 'discard' } } } },
      local: { ...graph, id: 'local', nodes: { first: { id: 'first', title: 'My edit', type: 'Current', values: { flag: 'keep' } } },
        boundary: { body: [{ kind: 'input', id: 'preserve', promoted: true, binds: { kind: 'port', node: 'first', port: 'flag' } }] } },
    }, view: { graphs: { g0: view, local: view } } }, 'Saved copy')).toEqual([])
    const { graphs } = app.activeTab()!.store.doc
    expect(graphs.g0!.nodes.first).toMatchObject({ type: '#local', values: { preserve: false } })
    expect(graphs.local!.nodes.first).toMatchObject({ title: 'My edit', values: { flag: true } })
  })

  it('names an unconverted source node and explains its declined rule instead of asking for installation', async () => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: {
      Paste: { displayName: 'Paste back', body: [], replacements: [{
        from: 'BatchUncropAdvanced', fromVersion: 'obsolete',
        cases: [{ to: 'Paste', when: { kind: 'valueEquals', input: 'old_selector', value: false } }],
      }, {
        from: 'BatchUncropAdvanced', sourceBody: [{ kind: 'input', id: 'use_combined_mask',
          type: { kind: 'concrete', types: ['BOOLEAN'] }, default: false,
        }], cases: [{ to: 'Paste', when: { kind: 'valueEquals', input: 'use_combined_mask', value: false } }],
      }, ...[false, true].map((mask) => ({ from: 'AlternativeSource', sourceBody: [{ kind: 'input' as const,
        id: 'use_combined_mask', type: { kind: 'concrete' as const, types: ['BOOLEAN'] }, default: false,
      }], cases: [{ to: 'Paste', when: { kind: 'valueEquals' as const, input: 'use_combined_mask', value: mask } }],
      })), { from: 'AmbiguousSource', cases: [{ to: 'Paste', warning: 'Review this conversion.' }] }] },
      Other: { displayName: 'Other native', body: [], replacements: [{
        from: 'AmbiguousSource', cases: [{ to: 'Other', warning: 'Review this conversion.' }],
      }] },
      Composite: { displayName: 'Composite', body: [
        { kind: 'input', id: 'left', type: { kind: 'concrete', types: ['INT'] } },
        { kind: 'input', id: 'top', type: { kind: 'concrete', types: ['INT'] } },
      ], replacements: [{ from: 'ImageCompositeMasked', cases: [{ to: 'Composite', inputs: {
        left: { kind: 'copy', input: 'x' }, top: { kind: 'copy', input: 'y' },
      } }] }] },
    } }))
    const imported = (mask: boolean) => ({ nodes: [{ id: 1, type: 'BatchUncropAdvanced', title: 'Batch Uncrop Advanced',
      pos: [100, 120], inputs: [{ name: 'use_combined_mask', type: 'BOOLEAN' }], widgets_values: { use_combined_mask: mask },
    }], links: [] })
    expect(await app.openDocument(imported(true), 'Combined mask')).toEqual([])
    const tab = app.activeTab()!
    const problem = app.problems.get().find((entry) => entry.owner === tab.id && entry.code === 'schema.unresolvedType')!
    expect(problem.refs).toEqual([{ graphId: 'g0', nodeId: 'n1' }])
    expect(problem.blocksExecution).toBe(true)
    expect(problem.data?.['nodeName']).toBe('Batch Uncrop Advanced')
    expect(messagePlainText(compilerProblemMessage(problem, tab.store.doc, backend.registry.get())!))
      .toBe('Not converted: no match while use_combined_mask is on.')
    expect(uniqueProblemDiagnostics(app.problems.get().filter((entry) => entry.owner === tab.id), tab.store.doc)).toEqual([problem])
    expect(tab.store.doc.graphs.g0!.nodes.n1!.type).toBe('BatchUncropAdvanced')
    for (const unavailable of [true, false]) {
      backend.comfyTranslationsUnavailable.set(unavailable)
      expect(await app.openDocument({ nodes: Array.from({ length: 10 }, (_, index) => ({
        id: index + 1, type: 'UnknownSource', title: `Unknown source ${index + 1}`,
        pos: [100 + index * 200, 120], widgets_values: { amount: 17 },
      })), links: [] }, 'Unknown sources')).toEqual([])
      const unknown = app.activeTab()!
      const lines = uniqueProblemDiagnostics(app.problems.get().filter((entry) => entry.owner === unknown.id), unknown.store.doc)
      expect(lines.map((entry) => messagePlainText(compilerProblemMessage(entry, unknown.store.doc, backend.registry.get())!)))
        .toEqual(Array(10).fill(unavailable ? 'Not converted: conversion rules could not be loaded.' : 'Not converted: Dinkster has no node for this.'))
      expect(lines.map((entry) => entry.data?.['nodeName']))
        .toEqual(Array.from({ length: 10 }, (_, index) => `Unknown source ${index + 1}`))
    }
    expect(await app.openDocument(imported(false), 'Separate mask')).toEqual([])
    const converted = app.activeTab()!
    expect(converted.store.doc.graphs.g0!.nodes.n1!.type).toBe('Paste')
    expect(app.problems.get().filter((entry) => entry.owner === converted.id && entry.code === 'schema.unresolvedType')).toEqual([])
    expect(await app.openDocument({ nodes: [{ id: 1, type: 'AlternativeSource', pos: [100, 120],
      widgets_values: { use_combined_mask: true },
    }], links: [] }, 'Alternative rule')).toEqual([])
    const alternative = app.activeTab()!
    expect(alternative.store.doc.graphs.g0!.nodes.n1!.type).toBe('Paste')
    expect(app.problems.get().filter((entry) => entry.owner === alternative.id)).toEqual([])
    expect(await app.openDocument({ nodes: [{ id: 1, type: 'ImageCompositeMasked', pos: [100, 120],
      widgets_values: [17, 9],
    }], links: [] }, 'Unmarked saved values')).toEqual([])
    const unmarked = app.activeTab()!
    expect(unmarked.store.doc.graphs.g0!.nodes.n1!.type).toBe('ImageCompositeMasked')
    expect(unmarked.store.doc.graphs.g0!.nodes.n1!.ext?.['importer.rawWidgetValues']).toEqual([17, 9])
    const lines = uniqueProblemDiagnostics(app.problems.get().filter((entry) => entry.owner === unmarked.id), unmarked.store.doc)
    expect(lines.map((entry) => [entry.data?.['nodeName'],
      messagePlainText(compilerProblemMessage(entry, unmarked.store.doc, backend.registry.get())!)]))
      .toEqual([['ImageCompositeMasked', 'Not converted: its saved values could not be matched to fields.']])
    app.settings.set('execution.reviewUpgrades', true)
    expect(await app.openDocument(imported(false), 'Review conversion')).toEqual([])
    const review = app.activeTab()!
    const reviewLines = uniqueProblemDiagnostics(app.problems.get().filter((entry) => entry.owner === review.id), review.store.doc)
    expect(reviewLines.map((entry) => messagePlainText(compilerProblemMessage(entry, review.store.doc, backend.registry.get())!)))
      .toEqual(['Not converted: waiting for your review.'])
    expect(review.store.doc.graphs.g0!.nodes.n1!.type).toBe('BatchUncropAdvanced')
    const plans = app.scanTabReplacements(review)
    expect(plans).toHaveLength(1)
    expect(plans[0]?.safe).toBe(true)
    expect(await app.applyReplacements(review, plans)).toBe(true)
    expect(review.store.doc.graphs.g0!.nodes.n1!.type).toBe('Paste')
    expect(app.problems.get().filter((entry) => entry.owner === review.id)).toEqual([])
    expect(await app.openDocument({ nodes: [{ id: 1, type: 'AmbiguousSource', title: 'Ambiguous source',
      pos: [100, 120], widgets_values: {},
    }], links: [] }, 'Competing conversions')).toEqual([])
    const ambiguous = app.activeTab()!
    const ambiguousLines = uniqueProblemDiagnostics(app.problems.get().filter((entry) => entry.owner === ambiguous.id), ambiguous.store.doc)
    expect(ambiguousLines.map((entry) => messagePlainText(compilerProblemMessage(entry, ambiguous.store.doc, backend.registry.get())!)))
      .toEqual(['Not converted: more than one conversion fits.'])
    expect(ambiguous.store.doc.graphs.g0!.nodes.n1!.type).toBe('AmbiguousSource')
  })

  it('retries conversion rules in place without reopening the workflow or resetting personal edits', async () => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: {
      Current: { body: [
        { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] } },
        { kind: 'output', id: 'value', type: { kind: 'concrete', types: ['INT'] } },
      ] },
    } }))
    backend.comfyTranslationsUnavailable.set(true)
    expect(await app.openDocument({ nodes: [
      { id: 1, type: 'OldAmount', title: 'First amount', pos: [100, 120], widgets_values: { oldAmount: 17 },
        outputs: [{ name: 'oldValue', type: 'INT', links: [1] }] },
      { id: 2, type: 'OldAmount', title: 'Second amount', pos: [400, 120], widgets_values: { oldAmount: 29 },
        inputs: [{ name: 'oldAmount', type: 'INT', link: 1 }] },
      { id: 3, type: 'NoRule', title: 'Keep this', pos: [700, 120], widgets_values: { other: 41 } },
      { id: 4, type: 'OldAmount', title: 'Keep undecoded values', pos: [1000, 120], widgets_values: [61] },
    ], links: [[1, 1, 0, 2, 0, 'INT']] }, 'Retry rules')).toEqual([])
    const tab = app.activeTab()!
    expect(tab.store.dispatch({ command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'n1', inputId: 'oldAmount', value: 53,
    } }).ok).toBe(true)
    const before = tab.store.doc
    const fetch = vi.spyOn(backend.connection, 'fetchComfyTranslations').mockRejectedValueOnce(new Error('offline'))
    await app.retryComfyTranslations(backend)
    expect(tab.store.doc).toBe(before)
    expect(backend.comfyTranslationsUnavailable.get()).toBe(true)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    fetch.mockImplementationOnce(async () => { await gate; return [{ schema: backend.registry.get()!.resolve('Current')!,
      rule: { from: 'OldAmount', cases: [{ to: 'Current', inputs: { amount: { kind: 'copy', input: 'oldAmount' } },
        outputs: { value: 'oldValue' } }] },
    }] })
    const pending = app.retryComfyTranslations(backend)
    expect(backend.comfyTranslationsLoading.get()).toBe(true)
    await app.retryComfyTranslations(backend)
    expect(tab.store.dispatch({ command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'n1', inputId: 'oldAmount', value: 67,
    } }).ok).toBe(true)
    const edited = tab.store.doc
    release()
    await pending
    await app.settleWorkflow(tab)
    expect(app.activeTab()).toBe(tab)
    expect(tab.store.doc.graphs.g0!.nodes.n1).toMatchObject({ type: 'Current', title: 'First amount', values: { amount: 67 } })
    expect(tab.store.doc.graphs.g0!.nodes.n2).toMatchObject({ type: 'Current', title: 'Second amount', values: { amount: 29 } })
    expect(tab.store.doc.graphs.g0!.nodes.n3).toEqual(before.graphs.g0!.nodes.n3)
    expect(tab.store.doc.graphs.g0!.nodes.n4).toEqual(before.graphs.g0!.nodes.n4)
    expect(Object.values(tab.store.doc.graphs.g0!.links)).toMatchObject([
      { from: { node: 'n1', port: 'value' }, to: { node: 'n2', port: 'amount' } },
    ])
    expect(tab.store.doc.view).toEqual(before.view)
    expect(app.problems.get().filter((entry) => entry.owner === tab.id && entry.code === 'schema.unresolvedType')
      .map((entry) => entry.refs?.[0]?.nodeId)).toEqual(['n3', 'n4'])
    expect(app.problems.get().filter((entry) => entry.owner === tab.id &&
      entry.refs?.some((ref) => ref.nodeId === 'n1' || ref.nodeId === 'n2'))).toEqual([])
    expect(backend.comfyTranslationsLoading.get()).toBe(false)
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes).toEqual(edited.graphs.g0!.nodes)
    expect(tab.store.doc.graphs.g0!.links).toEqual(edited.graphs.g0!.links)
    await app.settleWorkflow(tab)
    expect(tab.store.doc.graphs.g0!.nodes).toEqual(edited.graphs.g0!.nodes)

    const join = { schema: backend.registry.get()!.resolve('Current')!, rule: {
      kind: 'join' as const, from: 'OldPass', apply: 'automatic' as const,
      sourceBody: [
        { kind: 'input', id: 'oldAmount', type: { kind: 'concrete', types: ['INT'] } },
        { kind: 'output', id: 'oldValue', type: { kind: 'concrete', types: ['INT'] } },
      ], joins: [{ input: 'oldAmount', output: 'oldValue' }],
    } }
    const legacy = { nodes: [
      { id: 0, type: 'Current', pos: [-200, 120], widgets_values: { amount: 17 },
        outputs: [{ name: 'value', type: 'INT', links: [2] }] },
      { id: 1, type: 'OldPass', title: 'Source pass', pos: [100, 120], widgets_values: [],
        inputs: [{ name: 'oldAmount', type: 'INT', link: 2 }],
        outputs: [{ name: 'oldValue', type: 'INT', links: [1] }] },
      { id: 2, type: 'Current', pos: [400, 120], widgets_values: { amount: -3 },
        inputs: [{ name: 'amount', type: 'INT', link: 1 }] },
    ], links: [[1, 1, 0, 2, 0, 'INT'], [2, 0, 0, 1, 0, 'INT']] }
    backend.comfyTranslations.set([join])
    backend.comfyTranslationsUnavailable.set(false)
    expect(await app.openDocument(legacy, 'Index available')).toEqual([])
    const first = app.activeTab()!
    await app.settleWorkflow(first)
    const expected = first.store.doc
    expect(expected.graphs.g0!.nodes.n1).toBeUndefined()
    expect(expected.graphs.g0!.nodes.n0!.values.amount).toBe(17)
    expect(Object.values(expected.graphs.g0!.links)).toMatchObject([
      { from: { node: 'n0', port: 'value' }, to: { node: 'n2', port: 'amount' } },
    ])
    backend.comfyTranslations.set([])
    backend.comfyTranslationsUnavailable.set(true)
    expect(await app.openDocument(legacy, 'Index unavailable')).toEqual([])
    const incomplete = app.activeTab()!
    const saved = incomplete.store.doc
    expect(saved.ext?.['importer.incompleteTranslation']).toEqual([['g0', 'n1', 'OldPass']])
    fetch.mockResolvedValueOnce([join])
    await app.retryComfyTranslations(backend)
    await app.settleWorkflow(incomplete)
    expect(incomplete.store.doc).toEqual(expected)
    expect(app.problems.get().filter((entry) => entry.owner === incomplete.id)).toEqual([])
    expect(app.adjustments.undoAdjustments(incomplete.id)).toBe(true)
    expect(incomplete.store.doc.graphs).toEqual(saved.graphs)
    fetch.mockResolvedValueOnce([join])
    await app.retryComfyTranslations(backend)
    expect(incomplete.store.doc.graphs).toEqual(saved.graphs)
    expect(app.problems.get().find((entry) => entry.owner === incomplete.id && entry.data?.['nodeType'] === 'OldPass')
      ?.data?.['conversionDecline']).toEqual({ kind: 'unavailable' })
    expect(await app.openDocument(saved, 'Saved native document')).toEqual([])
    const native = app.activeTab()!
    await app.settleWorkflow(native)
    const nativeBefore = native.store.doc
    fetch.mockResolvedValueOnce([join])
    await app.retryComfyTranslations(backend)
    await app.settleWorkflow(native)
    expect(native.store.doc).toBe(nativeBefore)

    const { Window } = await import('happy-dom')
    vi.stubGlobal('document', new Window().document)
    const input = (id: string, type = 'INT') => ({ kind: 'input' as const, id, type: { kind: 'concrete' as const, types: [type] } })
    const output = (id: string, type = 'INT') => ({ kind: 'output' as const, id, type: { kind: 'concrete' as const, types: [type] } })
    const repeat = { schema: backend.registry.get()!.resolve('Current')!, rule: {
      kind: 'repeat' as const, from: 'Close', open: 'Open', pairing: { kind: 'link' as const, input: 'flow', output: 'flow' },
      openBody: [output('flow', 'FLOW_CONTROL'), output('value')],
      sourceBody: [input('flow', 'FLOW_CONTROL'), input('processed'), output('result')],
      cases: [{ when: { kind: 'inputTypeIs' as const, node: 'close' as const, input: 'processed', type: 'INT' },
        repeat: { count: { kind: 'constant' as const, value: 3 }, index: [{ node: 'open' as const, output: 'value' }],
          outputs: [{ id: 'result', source: { node: 'close' as const, input: 'processed' }, mode: 'last' as const,
            target: { node: 'close' as const, output: 'result' } }] } }, { unsupported: 'The source kind is not proved.' }],
    } }
    const loop = { nodes: [
      { id: 1, type: 'Open', pos: [100, 120], widgets_values: [], outputs: [{ name: 'flow' }, { name: 'value' }] },
      { id: 2, type: 'Current', pos: [400, 120], inputs: [{ name: 'amount', link: 2 }], outputs: [{ name: 'value' }] },
      { id: 3, type: 'Close', pos: [700, 120], widgets_values: [],
        inputs: [{ name: 'flow', link: 1 }, { name: 'processed', link: 3 }], outputs: [{ name: 'result' }] },
      { id: 4, type: 'Current', pos: [1000, 120], inputs: [{ name: 'amount', link: 4 }] },
    ], links: [[1, 1, 0, 3, 0, 'FLOW_CONTROL'], [2, 1, 1, 2, 0, 'INT'], [3, 2, 0, 3, 1, 'INT'], [4, 3, 0, 4, 0, 'INT']] }
    backend.comfyTranslations.set([repeat])
    expect(await app.openDocument(loop, 'Loop index available')).toEqual([])
    const initialLoop = app.activeTab()!
    await app.settleWorkflow(initialLoop)
    expect(initialLoop.store.doc.graphs.g0!.nodes.n3!.region, JSON.stringify(app.problems.get().filter((entry) => entry.owner === initialLoop.id)))
      .toMatchObject({ kind: 'repeat' })
    expect(Object.values(initialLoop.store.doc.graphs.g0!.nodes.n3!.values)).toContain(3)
    backend.comfyTranslations.set([])
    backend.comfyTranslationsUnavailable.set(true)
    expect(await app.openDocument(loop, 'Loop index unavailable')).toEqual([])
    const lateLoop = app.activeTab()!
    fetch.mockResolvedValueOnce([repeat])
    await app.retryComfyTranslations(backend)
    await app.settleWorkflow(lateLoop)
    expect(lateLoop.store.doc).toEqual(initialLoop.store.doc)
    expect(app.problems.get().filter((entry) => entry.owner === lateLoop.id)).toEqual([])
  })

  it.each([false, true, 'pending', 'preparation'] as const)('reconverts a missing imported type without resetting edits or renaming native nodes, deferred=%s', async (deferred) => {
    const backend = app.backends.get()[0]!
    const catalog = { ...payload, packs: {
      previews: { version: '2', displayName: 'Previews' },
    }, nodes: {
      Preview: { pack: 'previews', body: [
        { kind: 'input', id: 'input', type: { kind: 'concrete', types: ['INT'] } },
        { kind: 'input', id: 'background', type: { kind: 'concrete', types: ['INT'] } },
        { kind: 'output', id: 'output', type: { kind: 'concrete', types: ['INT'] } },
        { kind: 'state', id: 'frame_rate', type: { kind: 'concrete', types: ['FLOAT'] }, default: 24 },
      ], replacements: [{ from: 'ComfyPreview', fromSignature: 'preview-v1', cases: [{ to: 'Preview',
        inputs: { input: { kind: 'copy', input: 'amount' } }, outputs: { output: 'amount' },
      }] }] },
      Source: { body: [{ kind: 'output', id: 'value', type: { kind: 'concrete', types: ['INT'] } }] },
    } }
    backend.registry.set(buildDinksterRegistry(backend.id, catalog))
    const complete = backend.registry.get()!
    if (deferred === true) backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: {} }))
    if (deferred === 'pending' || deferred === 'preparation') vi.useFakeTimers()
    if (deferred === 'pending') backend.schemaState.set({ status: 'loading' })
    let release!: () => void
    let started!: () => void
    const blocked = new Promise<void>((resolve) => { started = resolve })
    const gate = new Promise<void>((resolve) => { release = resolve })
    const prepare = app.prepareEditInBackground.bind(app)
    let held = false
    if (deferred === 'preparation') vi.spyOn(app, 'prepareEditInBackground').mockImplementation(async (...args) => {
      const result = await prepare(...args)
      if (!held && (args[1].command === 'node.replace' || args[1].command === 'batch')) {
        held = true
        started()
        await gate
      }
      return result
    })
    const source = document()
    const imported = { 'importer.comfyTranslation': { sourceClass: 'ComfyPreview', pack: 'previews' } }
    const saved = { ...source, environment: { nodes: {
      RetiredPreview: { signature: 'preview-v1' }, OtherRetiredPreview: { signature: 'different-preview' },
    } }, graphs: { g0: { ...source.graphs.g0,
      nodes: {
        source: { id: 'source', type: 'Source', values: {} },
        first: { id: 'first', type: 'RetiredPreview', title: 'My preview', values: { amount: 29 }, ext: imported },
        second: { id: 'second', type: 'RetiredPreview', values: { amount: 71 } },
        recorded: { id: 'recorded', type: 'RetiredPreview', values: { amount: 41 }, ext: {
          'importer.inputs': { type: 'ComfyPreview', labels: { amount: 'amount' } },
        } },
        converted: { id: 'converted', type: 'RetiredPreview', values: { input: 53, background: 17, frame_rate: 12 }, ext: {
          ...imported, 'importer.inputs': { type: 'RetiredPreview', labels: { input: 'input', background: 'background' } },
        } },
        older: { id: 'older', type: 'RetiredPreview', values: { amount: 67 }, ext: {
          ...imported, 'importer.inputs': { type: 'RetiredPreview', labels: { amount: 'amount' } },
        } },
        guarded: { id: 'guarded', type: 'OtherRetiredPreview', values: { input: 83 }, ext: {
          ...imported, 'importer.inputs': { type: 'OtherRetiredPreview', labels: { input: 'input' } },
        } },
        unavailable: { id: 'unavailable', type: 'MissingPreview', values: {}, ext: {
          'importer.comfyTranslation': { sourceClass: 'UnknownPreview', pack: 'previews' },
        } },
      },
      links: {
        edited: { id: 'edited', from: { node: 'source', port: 'value' }, to: { node: 'first', port: 'amount' } },
        convertedInput: { id: 'convertedInput', from: { node: 'source', port: 'value' }, to: { node: 'converted', port: 'input' } },
        convertedOutput: { id: 'convertedOutput', from: { node: 'converted', port: 'output' }, to: { node: 'second', port: 'amount' } },
        olderInput: { id: 'olderInput', from: { node: 'source', port: 'value' }, to: { node: 'older', port: 'amount' } },
        olderOutput: { id: 'olderOutput', from: { node: 'older', port: 'amount' }, to: { node: 'unavailable', port: 'amount' } },
      },
      boundary: { body: [
        { kind: 'input', id: 'background', binds: { kind: 'port', node: 'converted', port: 'background' } },
        { kind: 'output', id: 'result', binds: { kind: 'port', node: 'converted', port: 'output' } },
      ] },
    } } }
    const opened = app.openDocument(saved, 'Saved import')
    if (deferred === 'preparation') {
      await blocked
      backend.schemaState.set({ status: 'loading' })
      release()
    }
    expect(await opened).toEqual([])
    const tab = app.activeTab()!
    if (deferred === true) {
      expect(tab.store.doc.graphs.g0!.nodes.first!.type).toBe('RetiredPreview')
      backend.registry.set(complete)
    }
    if (deferred === 'pending' || deferred === 'preparation') {
      await vi.runAllTimersAsync()
      expect(tab.store.doc.graphs.g0!.nodes.first!.type).toBe('RetiredPreview')
      expect(tab.store.dispatch({ command: 'node.setValue', params: {
        graphId: 'g0', nodeId: 'first', inputId: 'amount', value: 97,
      } }).ok).toBe(true)
      backend.schemaState.set({ status: 'ready' })
      vi.useRealTimers()
    }
    await vi.waitFor(() => expect(app.adjustments.adjustmentNoticeState(tab.id)).toBe('ready'))
    const graph = tab.store.doc.graphs.g0!
    expect(graph.nodes.first).toMatchObject({ type: 'Preview', title: 'My preview',
      values: { input: deferred === 'pending' || deferred === 'preparation' ? 97 : 29 } })
    expect(graph.links.edited!.to).toEqual({ node: 'first', port: 'input' })
    expect(tab.store.doc.view.graphs.g0!.nodes.first!.position).toEqual({ x: 100, y: 100 })
    expect(graph.nodes.second).toEqual(saved.graphs.g0.nodes.second)
    expect(graph.nodes.recorded).toMatchObject({ type: 'Preview', values: { input: 41 } })
    expect(graph.nodes.converted).toMatchObject({ type: 'Preview', values: { input: 53, background: 17, frame_rate: 12 } })
    expect(graph.links.convertedInput).toEqual(saved.graphs.g0.links.convertedInput)
    expect(graph.links.convertedOutput).toEqual(saved.graphs.g0.links.convertedOutput)
    expect(graph.nodes.older).toMatchObject({ type: 'Preview', values: { input: 67 } })
    expect(graph.links.olderInput!.to).toEqual({ node: 'older', port: 'input' })
    expect(graph.links.olderOutput!.from).toEqual({ node: 'older', port: 'output' })
    expect(graph.nodes.guarded).toEqual(saved.graphs.g0.nodes.guarded)
    expect(graph.boundary).toEqual(saved.graphs.g0.boundary)
    const registry = backend.registry.get()!
    expect(resolveImportedNodePacks(tab.store.doc, registry.resolve, registry.packs)
      .filter((node) => node.status === 'installable')).toEqual([])
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.first!.type).toBe('RetiredPreview')
    expect(tab.store.doc.graphs.g0!.links.edited!.to).toEqual({ node: 'first', port: 'amount' })
    expect(tab.store.redo()).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.first!.type).toBe('Preview')
    expect(tab.store.undo()).toBe(true)
    backend.registry.set(buildDinksterRegistry(backend.id, { ...catalog, epoch: 2, nodes: {
      ...catalog.nodes,
      OtherPreview: { body: [], replacements: [{ from: 'UnknownPreview', cases: [{ to: 'OtherPreview' }] }] },
      NativePreview: { body: [], replacements: [{ from: 'RetiredPreview', cases: [{ to: 'NativePreview' }] }] },
    } }))
    await vi.waitFor(() => expect(tab.store.doc.graphs.g0!.nodes.unavailable!.type).toBe('OtherPreview'))
    expect(tab.store.doc.graphs.g0!.nodes.first!.type).toBe('RetiredPreview')
    expect(tab.store.doc.graphs.g0!.nodes.second).toEqual(saved.graphs.g0.nodes.second)
    expect(tab.store.doc.graphs.g0!.nodes.converted).toEqual(saved.graphs.g0.nodes.converted)
  })

  it.each([false, true])('imports dependent pass-through replacements together and restores their original wires with one undo, shared=%s', async (shared) => {
    const backend = app.backends.get()[0]!
    const mask = { kind: 'concrete', types: ['MASK'] }
    const integer = { kind: 'concrete', types: ['INT'] }
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: {
      ...(shared ? {
        OldSource: { body: [{ kind: 'output', id: 'mask', type: mask }] },
        OldSink: { body: [{ kind: 'input', id: 'mask', type: mask }] },
      } : {}),
      Source: { body: [{ kind: 'output', id: 'mask', type: mask }], replacements: [{
        from: 'OldSource', sourceBody: [{ kind: 'output', id: 'mask', type: mask }],
        cases: [{ to: 'Source', nodes: { helper: { type: 'Relay' } },
          links: [{ from: 'mask', to: 'helper:image' }], outputs: { 'helper:mask': 'mask' } }],
      }] },
      Relay: { body: [{ kind: 'input', id: 'image', type: mask }, { kind: 'output', id: 'mask', type: mask }] },
      Info: { body: [{ kind: 'input', id: 'image', type: mask }, { kind: 'output', id: 'width', type: integer }],
        replacements: [{ from: 'OldInfo', sourceBody: [
          { kind: 'input', id: 'mask', type: mask }, { kind: 'output', id: 'mask', type: mask },
          { kind: 'output', id: 'width', type: integer },
        ], cases: [{ to: 'Info', inputs: { image: { kind: 'copy', input: 'mask' } },
          outputs: { width: 'width' }, joins: [{ input: 'mask', output: 'mask' }],
        }] }],
      },
      Sink: { outputNode: true, body: [{ kind: 'input', id: 'image', type: mask }], replacements: [{
        from: 'OldSink', sourceBody: [{ kind: 'input', id: 'mask', type: mask }],
        cases: [{ to: 'Sink', inputs: { image: { kind: 'copy', input: 'mask' } } }],
      }] },
      NumberSink: { outputNode: true, body: [{ kind: 'input', id: 'value', type: integer }] },
    } }))
    const source = { nodes: [
      { id: 1, type: 'OldInfo', pos: [0, 0], inputs: [{ name: 'mask', link: 1 }],
        outputs: [{ name: 'mask', links: [2, 3] }, { name: 'width', links: [4] }] },
      { id: 2, type: 'OldSource', pos: [600, 0], size: [100, 40], outputs: [{ name: 'mask', links: [1] }] },
      { id: 3, type: 'OldSink', pos: [920, 0], size: [200, 100], inputs: [{ name: 'mask', link: 2 }] },
      { id: 4, type: 'OldSink', pos: [1240, 0], inputs: [{ name: 'mask', link: 3 }] },
      { id: 5, type: 'NumberSink', pos: [1560, 0], inputs: [{ name: 'value', link: 4 }] },
    ], groups: [
      { title: 'Source', bounding: [580, -50, 140, 110] },
      { title: 'Empty', bounding: [900, -50, 200, 200] },
    ], links: [[1, 2, 0, 1, 0, 'MASK'], [2, 1, 0, 3, 0, 'MASK'], [3, 1, 0, 4, 0, 'MASK'], [4, 1, 1, 5, 0, 'INT']] }
    if (shared) source.nodes.splice(0, 2, source.nodes[1]!, source.nodes[0]!)
    app.settings.set('execution.reviewUpgrades', shared)
    expect(await app.openDocument(source, 'Mask information')).toEqual([])
    let tab = app.activeTab()!
    let session: Awaited<ReturnType<typeof connectSharedSession>> | undefined
    if (shared) {
      const resolve = backend.registry.get()!.resolve
      const original = tab.store.doc
      session = await connectSharedSession({
        sessionId: 'mask-replacements',
        fetchSnapshot: async () => ({ revision: 0, document: original }),
        onEvent: () => () => {}, close: () => {}, sendPresence: () => {},
        postOp: async () => { throw new Error('Offline test connection') },
        fetchOps: async () => { throw new Error('Offline test connection') },
      }, coreCommandRegistry([], resolve), { actorId: 'mask-editor', schemaResolverFor: () => resolve })
      tab = { ...tab, store: session }
      app.tabs.set(app.tabs.get().map((current) => current.id === tab.id ? tab : current))
      const items = app.scanTabReplacements(tab)
      expect(items.every((item) => item.safe), JSON.stringify(items)).toBe(true)
      expect(await app.applyReplacements(tab, items), JSON.stringify(app.problems.get())).toBe(true)
    }
    expect(Object.values(tab.store.doc.graphs.g0!.nodes).map((node) => node.type).sort(), JSON.stringify(app.problems.get()))
      .toEqual(['Info', 'NumberSink', 'Relay', 'Sink', 'Sink', 'Source'])
    for (const node of source.nodes) {
      expect(tab.store.doc.view.graphs.g0!.nodes[`n${node.id}`]!.position).toEqual({ x: node.pos[0], y: node.pos[1] })
    }
    const scene = buildScene({ document: tab.store.doc, graphId: 'g0', resolve: backend.registry.get()!.resolve,
      tokens: defaultTokens, measure: (text) => text.length * 8,
      widgetMeasure: Object.assign(() => ({ viewId: 'core.line', rows: 1 }), { representations: builtInWidgetLooks }) })
    const helper = scene.nodes.find((node) => node.id === 'n2:helper')!
    const view = tab.store.doc.view.graphs.g0!
    expect(view.groupMembership?.nodes).toEqual({ n2: 'grp0', 'n2:helper': 'grp0' })
    expect(view.groups!.grp1!.bounds).toEqual({ x: 900, y: -50, width: 200, height: 200 })
    const bounds = view.groups!.grp0!.bounds
    expect(bounds.x + bounds.width).toBeGreaterThanOrEqual(helper.x + helper.layout.width)
    expect(bounds.y + bounds.height).toBeGreaterThanOrEqual(helper.y + helper.layout.height)
    for (const node of scene.nodes.filter((node) => node !== helper)) {
      expect(helper.x >= node.x + node.layout.width || helper.x + helper.layout.width <= node.x ||
        helper.y >= node.y + node.layout.height || helper.y + helper.layout.height <= node.y, node.id).toBe(true)
    }
    const compiled = app.compileTab(tab)!
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true)
    if (compiled.ok) {
      expect(compiled.artifact.prompt.n1!.inputs.image).toEqual(['n2%3Ahelper', 0])
      expect(compiled.artifact.prompt.n3!.inputs.image).toEqual(['n2%3Ahelper', 0])
      expect(compiled.artifact.prompt.n4!.inputs.image).toEqual(['n2%3Ahelper', 0])
      expect(compiled.artifact.prompt['n2%3Ahelper']!.inputs.image).toEqual(['n2', 0])
      expect(compiled.artifact.prompt.n5!.inputs.value).toEqual(['n1', 0])
    }
    expect(tab.store.undo()).toBe(true)
    expect(Object.values(tab.store.doc.graphs.g0!.nodes).map((node) => node.type).sort())
      .toEqual(['NumberSink', 'OldInfo', 'OldSink', 'OldSink', 'OldSource'])
    expect(tab.store.doc.graphs.g0!.links.l2!.from).toEqual({ node: 'n1', port: 'mask' })
    expect(tab.store.doc.graphs.g0!.links.l3!.from).toEqual({ node: 'n1', port: 'mask' })
    expect(tab.store.canUndo).toBe(false)
    expect(tab.store.redo()).toBe(true)
    expect(app.compileTab(tab)!.ok).toBe(true)
    session?.close()
  })

  it.each([
    [false, false], [true, false], [false, true], [true, true],
  ])('imports the deprecated resize with size and image links intact, nested=%s, stale metadata=%s', async (nested, staleMetadata) => {
    const resizeApp = prepareWorkflowApp(new AppState())
    const backend = resizeApp.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: {
      Source: { body: [{ kind: 'output', id: 'IMAGE', type: { kind: 'concrete', types: ['IMAGE'] } }] },
      Sink: { outputNode: true, body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', types: ['IMAGE'] } }] },
      ImageScaleToMaxDimension: {
        body: [
          { kind: 'input', id: 'image', type: { kind: 'concrete', types: ['IMAGE'] } },
          { kind: 'input', id: 'largest_size', type: { kind: 'concrete', types: ['INT'] }, default: 512, widget: { type: 'INT' } },
          { kind: 'input', id: 'upscale_method', type: { kind: 'concrete', types: ['COMBO'] }, default: 'nearest-exact', widget: { type: 'COMBO', options: ['nearest-exact', 'lanczos'] } },
          { kind: 'output', id: 'IMAGE', type: { kind: 'concrete', types: ['IMAGE'] } },
        ],
        replacements: [{ from: 'ResizeImagesByLongerEdge', cases: [{
          to: 'ImageScaleToMaxDimension', inputs: {
            image: { kind: 'copy', input: 'images' },
            largest_size: { kind: 'copy', input: 'longer_edge' },
            upscale_method: { kind: 'constant', value: 'lanczos' },
          }, outputs: { IMAGE: 'images' },
        }] }],
      },
    } }))
    if (staleMetadata) backend.comfyTranslations.set([{
      schema: backend.registry.get()!.resolve('ImageScaleToMaxDimension')!,
      rule: { from: 'ResizeImagesByLongerEdge', cases: [{
        to: 'ImageScaleToMaxDimension', inputs: {
          largest_size: { kind: 'constant', value: 29 },
        },
      }] },
    }])
    const graph: JsonObject = {
      nodes: [
        { id: 1, type: 'Source', pos: [0, 0], outputs: [{ name: 'IMAGE', links: [1] }] },
        { id: 2, type: 'ResizeImagesByLongerEdge', pos: [300, 0], properties: { ver: '0.5.1' },
          widgets_values: [1536], inputs: [{ name: 'images', link: 1 }, { name: 'longer_edge', widget: { name: 'longer_edge' } }],
          outputs: [{ name: 'images', links: [2] }] },
        { id: 3, type: 'Sink', pos: [600, 0], inputs: [{ name: 'image', link: 2 }] },
      ], links: [[1, 1, 0, 2, 0, 'IMAGE'], [2, 2, 0, 3, 0, 'IMAGE']],
    }
    const source: JsonObject = nested ? { nodes: [{ id: 4, type: 'inner' }], links: [], definitions: { subgraphs: [
      { ...graph, id: 'inner', name: 'inner', inputs: [], outputs: [] },
    ] } } : graph
    const original = JSON.stringify(source)
    expect((await resizeApp.openDocument(source, 'Deprecated resize'))).toEqual([])
    const tab = resizeApp.activeTab()!
    const imported = tab.store.doc.graphs[nested ? 'inner' : 'g0']!
    expect(imported.nodes.n2!.type).toBe('ImageScaleToMaxDimension')
    expect(imported.nodes.n2!.values).toEqual({ largest_size: 1536, upscale_method: 'lanczos' })
    expect(Object.values(imported.links)).toEqual([
      { id: 'l1', from: { node: 'n1', port: 'IMAGE' }, to: { node: 'n2', port: 'image' } },
      { id: 'l2', from: { node: 'n2', port: 'IMAGE' }, to: { node: 'n3', port: 'image' } },
    ])
    const compiled = resizeApp.compileTab(tab)!
    expect(compiled.ok, JSON.stringify(compiled)).toBe(true)
    if (compiled.ok) expect(Object.values(compiled.artifact.prompt).find((node) => node.class_type === 'ImageScaleToMaxDimension')!.inputs)
      .toMatchObject({ largest_size: 1536, upscale_method: 'lanczos' })
    expect(tab.store.doc.ext!['importer.comfyWorkflow']).toEqual(source)
    expect(JSON.stringify(source)).toBe(original)
    await vi.waitFor(() => expect(resizeApp.adjustments.adjustmentNotices.get().has(tab.id)).toBe(true))
    expect(resizeApp.adjustments.adjustmentNotices.get().get(tab.id)!.adjustments).toHaveLength(1)
    expect(resizeApp.adjustments.undoAdjustments(tab.id)).toBe(true)
    const restored = tab.store.doc.graphs[nested ? 'inner' : 'g0']!
    expect(restored.nodes.n2!.type).toBe('ResizeImagesByLongerEdge')
    expect(restored.nodes.n2!.values).toEqual({ longer_edge: 1536 })
    expect(restored.links.l1!.to).toEqual({ node: 'n2', port: 'images' })
    expect(restored.links.l2!.from).toEqual({ node: 'n2', port: 'images' })
    expect(resizeApp.adjustments.adjustmentNoticeState(tab.id)).toBe('undone')
    resizeApp.dispose()
  })

  it('keeps historical defaults and loss details when opening a deferred legacy replacement', async () => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: {
      Current: {
        body: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 8, widget: { type: 'INT' } }],
        replacements: [{ from: 'Previous', sourceBody: [
          { kind: 'input', id: 'oldAmount', type: { kind: 'concrete', types: ['INT'] }, default: 6, widget: { type: 'INT' } },
        ], cases: [{ to: 'Current', inputs: { amount: { kind: 'copy', input: 'oldAmount' } },
          warning: 'The timing window is not preserved.' }] }],
      },
    } }))
    expect(await app.openDocument({ nodes: [
      { id: 1, type: 'Previous' },
      { id: 2, type: 'Previous', widgets_values: { oldAmount: 29 } },
    ], links: [] }, 'Historical defaults')).toEqual([])
    const tab = app.activeTab()!
    expect(Object.values(tab.store.doc.graphs.g0!.nodes).map((node) => node.values.amount)).toEqual([6, 29])
    expect(app.adjustments.adjustmentNotices.get().get(tab.id)!.adjustments.map((entry) => entry.details)).toEqual([
      ['The timing window is not preserved.'], ['The timing window is not preserved.'],
    ])
  })

  it.each([false, true].flatMap((available) => ['none', 'unrelated', 'covered'].map((coverage) => ({ available, coverage }))))(
    'applies lossy plans together with schemas initially available=$available, coverage=$coverage', async ({ available, coverage }) => {
    const warning = coverage === 'covered' ? 'The unused color wire is not kept.'
      : coverage === 'unrelated' ? 'The transparency mask was not kept.' : ''
    const catalog = { ...payload, nodes: { Current: { ...payload.nodes.Current!, replacements: [{ from: 'Previous', cases: [{
      to: 'Current', inputs: { amount: { kind: 'copy' as const, input: 'oldAmount' } },
      discardInputs: ['font_color'], warning,
      ...(coverage === 'covered' ? { warningInputs: ['font_color'] } : {}),
    }] }] } } }
    expect(app.registry.get()).toBeUndefined()
    if (available) loadSchemas(app, catalog)
    const original = document()
    expect((await app.openDocument(original, 'Historical document'))).toEqual([])
    const tab = app.activeTab()!
    if (!available) {
      expect(tab.store.doc.graphs.g0!.nodes.first!.type).toBe('Previous')
      loadSchemas(app, catalog)
    }
    await expect.poll(() => [tab.store.doc.graphs.g0!.nodes.first!.type, tab.store.doc.graphs.g0!.nodes.second!.type])
      .toEqual(['Current', 'Current'])
    const graph = tab.store.doc.graphs.g0!
    expect([graph.nodes.first!.type, graph.nodes.second!.type]).toEqual(['Current', 'Current'])
    expect([graph.nodes.first!.values, graph.nodes.second!.values]).toEqual([{ amount: 11 }, { amount: 29 }])
    expect(graph.links).toEqual({})
    await vi.waitFor(() => expect(app.adjustments.adjustmentNotices.get().has(tab.id)).toBe(true))
    const notice = app.adjustments.adjustmentNotices.get().get(tab.id)!
    expect(notice.adjustments).toHaveLength(2)
    expect(notice.adjustments.map((entry) => entry.anchor?.occurrence?.node)).toEqual(['first', 'second'])
    expect(notice.adjustments.flatMap((entry) => entry.details)).toEqual([
      ...(warning ? [warning] : []),
      'Its wire from discarded was removed.',
      ...(warning ? [warning] : []),
      ...(coverage === 'covered' ? [] : ['Its wire into font color was removed.']),
    ])
    expect(JSON.stringify(app.exportDocument(tab.id))).not.toContain('was removed')
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.first!.type).toBe('Previous')
    expect(tab.store.doc.graphs.g0!.links.lost).toEqual(original.graphs.g0.links.lost)
    expect(tab.store.canUndo).toBe(false)
    loadSchemas(app)
    expect(tab.store.doc.graphs.g0!.nodes.second!.type).toBe('Previous')
    expect(tab.store.redo()).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.second!.values).toEqual({ amount: 29 })
    app.adjustments.clearAdjustmentNotice(tab.id)
    expect(app.adjustments.adjustmentNotices.get().has(tab.id)).toBe(false)
  })

  it('replans an open-time replacement after an edit arrives during evaluation', async () => {
    await app.openDocument(document(), 'Historical document')
    const tab = app.activeTab()!
    let release!: () => void
    let began!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const started = new Promise<void>((resolve) => { began = resolve })
    const prepare = tab.store.prepareDispatchAsync!.bind(tab.store)
    let hold = true
    vi.spyOn(tab.store as { prepareDispatchAsync: typeof prepare }, 'prepareDispatchAsync').mockImplementation((invocation, evaluate) =>
      prepare(invocation, async (...args) => {
        if (hold && invocation.command !== 'dynamic.storeStartState') { hold = false; began(); await blocked }
        return evaluate(...args)
      }))
    loadSchemas(app)
    await started
    expect(tab.store.dispatch({ command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'first', inputId: 'oldAmount', value: 47,
    } }).ok).toBe(true)
    release()
    await vi.waitFor(() => expect(tab.store.doc.graphs.g0!.nodes.first!.values).toEqual({ amount: 47 }))
    expect(tab.store.doc.graphs.g0!.nodes.second!.values).toEqual({ amount: 29 })
    await vi.waitFor(() => expect(app.adjustments.adjustmentNotices.get().has(tab.id)).toBe(true))
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.first!.values).toEqual({ oldAmount: 47 })
    expect(tab.store.doc.graphs.g0!.links.lost).toEqual(document().graphs.g0.links.lost)
  })

  it('reports no missing node while an open-time replacement is still upgrading when the catalog is republished', async () => {
    await app.openDocument(document(), 'Historical document')
    const tab = app.activeTab()!
    let release!: () => void
    let began!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const started = new Promise<void>((resolve) => { began = resolve })
    const prepare = tab.store.prepareDispatchAsync!.bind(tab.store)
    let hold = true
    vi.spyOn(tab.store as { prepareDispatchAsync: typeof prepare }, 'prepareDispatchAsync').mockImplementation((invocation, evaluate) =>
      prepare(invocation, async (...args) => {
        if (hold && invocation.command !== 'dynamic.storeStartState') { hold = false; began(); await blocked }
        return evaluate(...args)
      }))
    loadSchemas(app)
    await started
    // A localized or refetched catalog publishes a new registry for the same nodes.
    loadSchemas(app)
    const missing = () => app.problems.get().filter((problem) => problem.owner === tab.id && problem.code === 'schema.unresolvedType')
    expect(missing()).toEqual([])
    release()
    await vi.waitFor(() => expect(tab.store.doc.graphs.g0!.nodes.first!.type).toBe('Current'))
    expect(missing()).toEqual([])
  })

  it('corrects stored numbers on open once schemas arrive and preserves recorded Undo and Redo', async () => {
    const backend = app.backends.get()[0]!
    const numbers = { ...payload, nodes: { Current: { body: [
      { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 0,
        widget: { type: 'NUMBER', min: 0, max: 20, step: 4 } },
    ] } } }
    const source = document()
    const input = { ...source, graphs: { g0: { ...source.graphs.g0, links: {}, nodes: {
      first: { id: 'first', type: 'Current', values: { amount: 14 } },
      second: { id: 'second', type: 'Current', values: { amount: 29 } },
    } } } }
    await app.openDocument(input, 'Numbers before schemas')
    const tab = app.activeTab()!
    const values = () => Object.values(tab.store.doc.graphs.g0!.nodes).map((node) => node.values.amount)
    expect(values()).toEqual([14, 29])
    backend.registry.set(buildDinksterRegistry(backend.id, numbers))
    await vi.waitFor(() => expect(values()).toEqual([12, 20]))
    expect(app.adjustments.adjustmentNotices.get().get(tab.id)!.adjustments.map((item) => item.count)).toEqual([1, 1])
    expect(tab.store.undo()).toBe(true)
    expect(values()).toEqual([14, 29])
    expect(tab.store.canUndo).toBe(false)
    expect(tab.store.redo()).toBe(true)
    expect(values()).toEqual([12, 20])
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect(values()).toEqual([14, 29])
    expect(app.scanTabNumberFixes(tab)).toEqual([])
    await app.openDocument(input, 'Really opened again')
    const reopened = app.activeTab()!
    await vi.waitFor(() => expect(Object.values(reopened.store.doc.graphs.g0!.nodes).map((node) => node.values.amount)).toEqual([12, 20]))
    app.settings.set('automaticFixes.numberOutsideLimits', 'ask')
    await app.openDocument(input, 'Ask before correcting')
    expect(Object.values(app.activeTab()!.store.doc.graphs.g0!.nodes).map((node) => node.values.amount)).toEqual([14, 29])
    expect(app.scanTabNumberFixes(app.activeTab()!)).toHaveLength(2)
    expect(app.adjustments.adjustmentNotices.get().has(app.activeTab()!.id)).toBe(false)
  })

  it.each(['apply', 'ask'] as const)('uses newly decoded file limits with the %s correction policy and preserves undo', async (policy) => {
    const backend = app.backends.get()[0]!
    const asset = { digest: `blake3:${'d'.repeat(64)}`, name: 'wrong.txt', size: 42,
      mediaType: 'application/octet-stream', virtualPath: '' }
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    let release!: (value: unknown) => void
    let started!: () => void
    const began = new Promise<void>((resolve) => { started = resolve })
    vi.spyOn(backend.connection, 'fetchAssetMetadata').mockImplementation(async () => {
      started()
      return new Promise((resolve) => { release = resolve })
    })
    vi.spyOn(backend.connection, 'checkAssetAvailability').mockResolvedValue([{ digest: asset.digest, status: 'available' }])
    vi.spyOn(backend.connection, 'fetchAssetLocations').mockResolvedValue([])
    backend.fileFacts.reset(true)
    app.settings.set('automaticFixes.numberOutsideLimits', policy)
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: { Current: { body: [
      { kind: 'input', id: 'image', type: { kind: 'concrete', types: ['ASSET'] }, widget: { type: 'ASSET', accept: ['image/*'] } },
      { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 0,
        widget: { type: 'NUMBER', min: 0, max: { formula: 'width(image)' }, step: 4 } },
    ] } } }))
    const source = document()
    await app.openDocument({ ...source, graphs: { g0: { ...source.graphs.g0, links: {}, nodes: {
      first: { id: 'first', type: 'Current', values: { image: asset, amount: 40 } },
    } } } }, 'Decoded numeric limit')
    const tab = app.activeTab()!
    const amount = () => tab.store.doc.graphs.g0!.nodes.first!.values.amount
    await began
    expect(amount()).toBe(40)
    expect(app.scanTabNumberFixes(tab)).toEqual([])
    release({ digest: asset.digest, metadata: { facts: { width: 13, height: 7 } } })
    await vi.waitFor(() => expect(backend.fileFacts.read(asset.digest)?.width).toBe(13))
    if (policy === 'apply') {
      await vi.waitFor(() => expect(amount()).toBe(12))
      expect(app.adjustments.adjustmentNotices.get().has(tab.id)).toBe(true)
    } else {
      await vi.waitFor(() => expect(app.scanTabNumberFixes(tab)).toHaveLength(1))
      expect(amount()).toBe(40)
      expect(app.adjustments.adjustmentNotices.get().has(tab.id)).toBe(false)
      await app.problemFixes.apply(tab, app.problemFixes.scan(tab))
      expect(amount()).toBe(12)
    }
    expect(tab.store.undo()).toBe(true)
    expect(amount()).toBe(40)
    expect(tab.store.canUndo).toBe(false)
  })

  it('converts sibling fields with a direct unit edit and replays both values without running steps again', async () => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: { Current: { body: [
      { kind: 'input', id: 'unit', type: { kind: 'concrete', types: ['COMBO'] }, default: 'pixels',
        widget: { type: 'COMBO', options: ['pixels', 'percent'] }, onEdit: [
          { step: 'set', field: 'amount', value: { formula: 'amount / 2 if unit == "percent" and previous(unit) == "pixels" else amount * 2' } },
          { step: 'set', field: 'offset', value: { formula: 'amount + offset' } },
        ] },
      { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['FLOAT'] }, default: 0,
        widget: { type: 'NUMBER', min: 0 }, onEdit: [{ step: 'set', field: 'offset', value: { value: 999 } }] },
      { kind: 'input', id: 'offset', type: { kind: 'concrete', types: ['FLOAT'] }, default: 0,
        widget: { type: 'NUMBER', min: 0 } },
      { kind: 'input', id: 'remembered', type: { kind: 'concrete', types: ['FLOAT'] }, default: 0,
        widget: { type: 'NUMBER', min: 0 } },
    ] } } }))
    const source = document()
    await app.openDocument({ ...source, graphs: { g0: { ...source.graphs.g0, links: {}, nodes: {
      first: { id: 'first', type: 'Current', values: { unit: 'pixels', amount: 120, offset: 7 } },
    } } } }, 'Unit conversion')
    const tab = app.activeTab()!
    const values = () => tab.store.doc.graphs.g0!.nodes.first!.values
    expect(values()).toEqual({ unit: 'pixels', amount: 120, offset: 7 })
    const analyzed = await app.prepareEditInBackground(tab, { command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'first', inputId: 'unit', value: 'percent',
    } })
    expect(analyzed.ok).toBe(true)
    expect(analyzed.analysis?.parts.map(({ field, steps }) => ({ field, steps: steps.length }))).toEqual([{ field: 'unit', steps: 2 }])
    expect(values()).toEqual({ unit: 'pixels', amount: 120, offset: 7 })
    if (!analyzed.ok) return
    expect(analyzed.document.graphs.g0!.nodes.first!.values).toEqual({ unit: 'percent', amount: 60, offset: 127 })
    expect(analyzed.commit().ok).toBe(true)
    expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 127 })
    expect(tab.store.undo()).toBe(true)
    expect(values()).toEqual({ unit: 'pixels', amount: 120, offset: 7 })
    expect(tab.store.canUndo).toBe(false)
    expect((await app.dispatchEditTo(tab, { command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'first', inputId: 'unit', value: 'percent',
    } })).ok).toBe(true)
    expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 127 })
    expect(tab.store.undo()).toBe(true)
    expect(values()).toEqual({ unit: 'pixels', amount: 120, offset: 7 })
    expect(tab.store.canUndo).toBe(false)
    expect(tab.store.redo()).toBe(true)
    expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 127 })
    // The same edit inside a batch, as a picture sends it with the size it knows.
    expect(tab.store.undo()).toBe(true)
    expect((await app.dispatchEditTo(tab, { command: 'batch', params: { invocations: [{ command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'first', inputId: 'unit', value: 'percent' } }] } })).ok).toBe(true)
    expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 127 })
    const backToPixels = { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'first', inputId: 'unit', value: 'pixels' } }
    backend.keptRegistry.set(backend.registry.get())
    const online = await app.prepareEditInBackground(tab, backToPixels)
    expect(online.ok).toBe(true)
    expect(online.analysis?.parts).toHaveLength(1)
    backend.registry.set(undefined)
    if (online.ok) expect(online.commit().ok).toBe(false)
    const offline = await app.prepareEditInBackground(tab, backToPixels)
    expect(offline.ok).toBe(true)
    expect(offline.analysis).toEqual({ parts: [], numberFixes: [] })
    expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 127 })

    backend.registry.set(backend.keptRegistry.get())
    expect(tab.store.undo()).toBe(true)
    const original = values()
    app.editCompanions.add((owner, _invocation, after) => owner === tab ? { command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'first', inputId: 'remembered', value: after.graphs.g0!.nodes.first!.values.amount!,
    } } : undefined)
    const automatic = await app.prepareEditInBackground(tab, { command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'first', inputId: 'unit', value: 'percent',
    } }, 'automatic')
    expect(automatic.ok).toBe(true)
    if (!automatic.ok) return
    expect(automatic.commit().ok).toBe(true)
    expect(values()).toEqual({ ...original, unit: 'percent' })
    expect(tab.store.undo()).toBe(true)
    expect(values()).toEqual(original)
    const directParams = { graphId: 'g0', nodeId: 'first', inputId: 'unit', value: 'percent' }
    const direct = app.prepareEditInBackground(tab, { command: 'node.setValue', params: directParams })
    directParams.value = 'pixels'
    const captured = await direct
    expect(captured.ok).toBe(true)
    if (!captured.ok) return
    expect(captured.commit().ok).toBe(true)
    expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 127, remembered: 120 })
    expect(tab.store.undo()).toBe(true)
    expect(values()).toEqual(original)
    let release!: () => void
    let began!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const started = new Promise<void>((resolve) => { began = resolve })
    const prepare = tab.store.prepareDispatchAsync!.bind(tab.store)
    let hold = true
    const gate = vi.spyOn(tab.store as { prepareDispatchAsync: typeof prepare }, 'prepareDispatchAsync').mockImplementation((invocation, evaluate) =>
      prepare(invocation, async (...args) => {
        if (hold && invocation.historyGroup?.continuation === true) { hold = false; began(); await blocked }
        return evaluate(...args)
      }))
    const params = { graphId: 'g0', nodeId: 'first', inputId: 'unit', value: 'percent' }
    const first = app.dispatchEditInBackground(tab, { command: 'node.setValue', params })
    let acceptedBeforeCorrection: CommandOutcome | undefined
    void first.then((outcome) => { acceptedBeforeCorrection = outcome })
    expect(app.pendingStoredValue(tab, 'g0', 'first', 'unit')).toBe('percent')
    params.value = 'pixels'
    const second = app.dispatchEditInBackground(tab, backToPixels)
    await started
    const submittedCompanions = [...app.editCompanions]
    app.editCompanions.clear()
    expect((await second).ok).toBe(true)
    expect(values()).toEqual({ ...original, unit: 'pixels' })
    release()
    expect(acceptedBeforeCorrection?.ok).toBe(true)
    expect((await first).ok).toBe(true)
    expect((await second).ok).toBe(true)
    await app.settleWorkflow(tab)
    expect(values()).toEqual({ unit: 'pixels', amount: 120, offset: 187, remembered: 60 })
    for (const companion of submittedCompanions) app.editCompanions.add(companion)
    expect(tab.store.undo()).toBe(true)
    expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 127, remembered: 120 })
    expect(tab.store.undo()).toBe(true)
    expect(values()).toEqual(original)
    expect(tab.store.canUndo).toBe(false)
    const refused = app.dispatchEditInBackground(tab, { command: 'unknown', params: {} })
    const following = app.dispatchEditInBackground(tab, { command: 'node.setValue', params: { ...params, value: 'percent' } })
    expect((await refused).ok).toBe(false)
    expect((await following).ok).toBe(true)
    await app.settleWorkflow(tab)
    expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 127, remembered: 120 })
    gate.mockRestore()

    app.commands.get('edit.undo')!.run()
    expect(values()).toEqual(original)
    let releaseCorrection!: () => void
    let beganCorrection!: () => void
    const blockedCorrection = new Promise<void>((resolve) => { releaseCorrection = resolve })
    const startedCorrection = new Promise<void>((resolve) => { beganCorrection = resolve })
    const correctionGate = vi.spyOn(tab.store as { prepareDispatchAsync: typeof prepare }, 'prepareDispatchAsync').mockImplementation((invocation, evaluate) =>
      prepare(invocation, async (...args) => {
        if (invocation.historyGroup?.continuation === true) { beganCorrection(); await blockedCorrection }
        return evaluate(...args)
      }))
    const interrupted = app.dispatchEditInBackground(tab, { command: 'node.setValue', params: { ...params, value: 'percent' } })
    await startedCorrection
    let completed = false
    const settled = app.settleWorkflow(tab).then(() => { completed = true })
    expect((await interrupted).ok).toBe(true)
    expect(completed).toBe(false)
    expect(values()).toEqual({ ...original, unit: 'percent' })
    app.commands.get('edit.undo')!.run()
    expect(values()).toEqual(original)
    releaseCorrection()
    await settled
    expect(values()).toEqual(original)
    app.commands.get('edit.redo')!.run()
    await vi.waitFor(() => expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 127, remembered: 120 }))
    correctionGate.mockRestore()
    app.commands.get('edit.undo')!.run()
    expect(values()).toEqual(original)
    let releaseUndo!: () => void
    let beganUndo!: () => void
    const blockedUndo = new Promise<void>((resolve) => { releaseUndo = resolve })
    const startedUndo = new Promise<void>((resolve) => { beganUndo = resolve })
    let holdUndo = true
    vi.spyOn(tab.store as { prepareDispatchAsync: typeof prepare }, 'prepareDispatchAsync').mockImplementation((invocation, evaluate) =>
      prepare(invocation, async (...args) => {
        if (holdUndo) { holdUndo = false; beganUndo(); await blockedUndo }
        return evaluate(...args)
      }))
    const undone = app.dispatchEditInBackground(tab, { command: 'node.setValue', params: { ...params, value: 'percent' } })
    await startedUndo
    const undo = app.commands.get('edit.undo')!
    const redo = app.commands.get('edit.redo')!
    expect(undo.enabled!()).toBe(true)
    expect(redo.enabled!()).toBe(false)
    undo.run()
    expect(values()).toEqual(original)
    expect(undo.enabled!()).toBe(false)
    expect(redo.enabled!()).toBe(true)
    const companions = [...app.editCompanions]
    app.editCompanions.clear()
    const unchanged = { command: 'node.setValue', params: { ...params, value: 'pixels' } }
    expect((await app.dispatchTo(tab, { command: 'unknown', params: {} })).ok).toBe(false)
    expect((await app.dispatchTo(tab, unchanged)).ok).toBe(true)
    expect((await app.dispatchEditTo(tab, { command: 'unknown', params: {} })).ok).toBe(false)
    expect((await app.dispatchEditTo(tab, unchanged)).ok).toBe(true)
    expect(redo.enabled!()).toBe(true)
    for (const companion of companions) app.editCompanions.add(companion)
    redo.run()
    expect(values()).toEqual(original)
    releaseUndo()
    expect((await undone).ok).toBe(false)
    await app.settleWorkflow(tab)
    expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 127, remembered: 120 })
    expect(redo.enabled!()).toBe(false)
    undo.run()
    expect(values()).toEqual(original)
    expect(undo.enabled!()).toBe(false)
    expect(redo.enabled!()).toBe(true)

    redo.run()
    expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 127, remembered: 120 })
    const queuedPixels = app.dispatchEditInBackground(tab, backToPixels)
    const queuedPercent = app.dispatchEditInBackground(tab, { command: 'node.setValue', params: { ...params, value: 'percent' } })
    undo.run()
    undo.run()
    expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 127, remembered: 120 })
    undo.run()
    expect(values()).toEqual(original)
    expect((await queuedPixels).ok).toBe(false)
    expect((await queuedPercent).ok).toBe(false)
    redo.run()
    expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 127, remembered: 120 })
    redo.run()
    redo.run()
    await app.settleWorkflow(tab)
    expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 307, remembered: 120 })
    expect(redo.enabled!()).toBe(false)
    undo.run()
    expect(values()).toEqual({ unit: 'pixels', amount: 120, offset: 187, remembered: 60 })
    undo.run()
    expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 127, remembered: 120 })

    const abandoned = app.dispatchEditInBackground(tab, backToPixels)
    undo.run()
    tab.instancePath.set([...tab.instancePath.get()])
    expect(redo.enabled!()).toBe(true)
    redo.run()
    expect((await abandoned).ok).toBe(false)
    await app.settleWorkflow(tab)
    expect(values()).toEqual({ unit: 'pixels', amount: 120, offset: 187, remembered: 60 })

    const cancelled = app.dispatchEditInBackground(tab, { command: 'node.setValue', params: { ...params, value: 'percent' } })
    undo.run()
    expect((await cancelled).ok).toBe(false)
    expect((await app.dispatchEditInBackground(tab, { command: 'unknown', params: {} })).ok).toBe(false)
    app.editCompanions.clear()
    expect((await app.dispatchEditInBackground(tab, unchanged)).ok).toBe(true)
    for (const companion of companions) app.editCompanions.add(companion)
    expect(redo.enabled!()).toBe(true)
    redo.run()
    await app.settleWorkflow(tab)
    expect(values()).toEqual({ unit: 'percent', amount: 60, offset: 307, remembered: 120 })

    const olderMove = app.dispatchEditInBackground(tab, { command: 'node.move', params: {
      graphId: 'g0', positions: { first: { x: 111, y: 222 } },
    } })
    undo.run()
    const newerMove = app.dispatchEditInBackground(tab, { command: 'node.move', params: {
      graphId: 'g0', positions: { first: { x: 333, y: 444 } },
    } })
    undo.run()
    expect((await olderMove).ok).toBe(false)
    expect((await newerMove).ok).toBe(false)
    redo.run()
    expect(redo.enabled!()).toBe(false)
    await app.settleWorkflow(tab)
    expect(tab.store.doc.view.graphs.g0!.nodes.first!.position).toEqual({ x: 333, y: 444 })
    expect(redo.enabled!()).toBe(false)
    undo.run()
    expect(tab.store.doc.view.graphs.g0!.nodes.first!.position).toEqual({ x: 100, y: 100 })
  })

  it('uses the active placement edit action, including inherited and explicitly cleared nested actions', async () => {
    for (const nested of [false, true]) {
      const prefix = nested ? 'mode.shape' : 'shape'
      const convert = (fields: readonly string[]) => fields.map((field) => ({ step: 'set', field: `${prefix}.${field}`,
        value: { formula: `${prefix}.${field} * 100 / 640 if ${prefix}.unit == "percent" else ${prefix}.${field} * 640 / 100` } }))
      const numeric = (id: string) => ({ kind: 'input', id, type: { kind: 'concrete', types: ['FLOAT'] },
        default: 0, widget: { type: 'NUMBER', min: 0 } })
      const shape = { kind: 'choice', id: 'shape', default: 'rectangle', shared: [
        { kind: 'input', id: 'unit', type: { kind: 'concrete', types: ['COMBO'] }, default: 'pixels',
          widget: { type: 'COMBO', options: ['pixels', 'percent'] },
          onEdit: [{ step: 'set', field: 'marker', value: { formula: 'marker + 1' } }] },
      ], options: [
        { key: 'rectangle', rows: [{ kind: 'use', id: 'unit', onEdit: convert(['x', 'width']) }, numeric('x'), numeric('width')] },
        { key: 'edges', rows: [{ kind: 'use', id: 'unit', onEdit: convert(['left', 'right']) }, numeric('left'), numeric('right')] },
        { key: 'inherit', rows: [{ kind: 'use', id: 'unit' }] },
        { key: 'clear', rows: [{ kind: 'use', id: 'unit', onEdit: [] }] },
      ] }
      const backend = app.backends.get()[0]!
      backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: { Current: { body: [numeric('marker'),
        ...(nested ? [{ kind: 'choice', id: 'mode', default: 'keep', shared: [shape], options: [
          { key: 'keep', rows: [{ kind: 'use', id: 'shape', inside: [{ kind: 'use', id: 'unit' }] }] },
          { key: 'clear', rows: [{ kind: 'use', id: 'shape', inside: [{ kind: 'use', id: 'unit', onEdit: [] }] }] },
        ] }] : [shape]),
      ] } } }))
      for (const selected of ['rectangle', 'edges', 'inherit', 'clear']) {
        for (const outer of nested ? ['keep', 'clear'] : ['keep']) {
          const original = { marker: 7, [`${prefix}.unit`]: 'pixels',
            ...(selected === 'rectangle' ? { [`${prefix}.x`]: 128, [`${prefix}.width`]: 416 } : {}),
            ...(selected === 'edges' ? { [`${prefix}.left`]: 32, [`${prefix}.right`]: 96 } : {}) }
          const source = document()
          await app.openDocument({ ...source, graphs: { g0: { ...source.graphs.g0, links: {}, nodes: {
            first: { id: 'first', type: 'Current', values: original,
              dynamic: { [prefix]: { selected }, ...(nested ? { mode: { selected: outer } } : {}) } },
          } } }, view: { graphs: { g0: { nodes: { first: source.view.graphs.g0.nodes.first } } } } }, 'Placed unit')
          const tab = app.activeTab()!
          const values = () => tab.store.doc.graphs.g0!.nodes.first!.values
          const converted = { ...original, [`${prefix}.unit`]: 'percent',
            ...(outer !== 'clear' && selected === 'rectangle' ? { [`${prefix}.x`]: 20, [`${prefix}.width`]: 65 } : {}),
            ...(outer !== 'clear' && selected === 'edges' ? { [`${prefix}.left`]: 5, [`${prefix}.right`]: 15 } : {}),
            ...(outer !== 'clear' && selected === 'inherit' ? { marker: 8 } : {}) }
          const result = await app.dispatchEditTo(tab, { command: 'node.setValue', params: {
            graphId: 'g0', nodeId: 'first', inputId: `${prefix}.unit`, value: 'percent',
          } })
          expect(result.ok).toBe(true)
          expect(result.diagnostics).toEqual([])
          expect(values()).toEqual(converted)
          expect(tab.store.undo()).toBe(true)
          expect(values()).toEqual(original)
          expect(tab.store.canUndo).toBe(false)
          expect(tab.store.redo()).toBe(true)
          expect(values()).toEqual(converted)
          expect((await app.dispatchEditTo(tab, { command: 'node.setValue', params: {
            graphId: 'g0', nodeId: 'first', inputId: `${prefix}.unit`, value: 'pixels',
          } })).ok).toBe(true)
          expect(values()).toEqual({ ...original,
            ...(outer !== 'clear' && selected === 'inherit' ? { marker: 9 } : {}) })
        }
      }
    }
  })

  it('converts exposed choice edits in their occurrence and reports only unavailable conversions locally', async () => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: { Current: { body: [
      { kind: 'state', id: 'last_width', type: { kind: 'concrete', types: ['INT'] }, partOfRun: false },
      { kind: 'choice', id: 'mode', default: 'mask', shared: [], options: [
        { key: 'mask', rows: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 7, widget: { type: 'NUMBER', min: 0 } }] },
        { key: 'edges', rows: [
          { kind: 'input', id: 'remaining', type: { kind: 'concrete', types: ['INT'] }, default: 0, widget: { type: 'NUMBER', min: 0 } },
          { kind: 'input', id: 'copied', type: { kind: 'concrete', types: ['INT'] }, default: 0, widget: { type: 'NUMBER', min: 0 } },
        ] },
        { key: 'other', rows: [{ kind: 'input', id: 'unavailable', type: { kind: 'concrete', types: ['INT'] } }] }],
      onEdit: [
        { step: 'set', field: 'mode.remaining', value: { formula: "last_width - mode.amount if previous(mode) == 'mask' and mode == 'edges' else mode.remaining" } },
        { step: 'set', field: 'mode.copied', value: { formula: 'mode.amount + 2' } },
        { step: 'set', field: 'mode.amount', value: { formula: "last_width - mode.remaining if previous(mode) == 'edges' and mode == 'mask' else mode.amount" } },
        { step: 'keep', fields: ['mode.unavailable'], when: { formula: "mode == 'other'" }, reason: 'This mode has no box to convert.' },
      ] },
    ] } } }))
    for (const background of [false, true]) {
      for (const width of [320, undefined]) {
        const source = document()
        const inner = { ...source.graphs.g0, id: 'inner', links: {}, nodes: {
          crop: { id: 'crop', type: 'Current', values: width === undefined ? {} : { last_width: width }, dynamic: { mode: { selected: 'mask' } } },
        }, boundary: { body: [{ kind: 'input', id: 'renamed', binds: { kind: 'construct', node: 'crop', port: 'mode' } }] } }
        await app.openDocument({ ...source, graphs: {
          g0: { ...source.graphs.g0, links: {}, nodes: {
            first: { id: 'first', type: '#outer', values: { 'choice.amount': 19, 'choice.remaining': 83 }, dynamic: { choice: { selected: 'mask' } } },
            second: { id: 'second', type: '#outer', values: { 'choice.amount': 41 }, dynamic: { choice: { selected: 'mask' } } },
          } },
          outer: { ...inner, id: 'outer', nodes: { use: { id: 'use', type: '#inner', values: {} } },
            boundary: { body: [{ kind: 'input', id: 'choice', binds: { kind: 'construct', node: 'use', port: 'renamed' } }] } },
          inner,
        } } as never, 'Shared choice action')
        const tab = app.activeTab()!
        const before = tab.store.doc
        const edit = { command: 'dynamic.selectOption', params: { graphId: 'g0', nodeId: 'first', construct: 'choice', option: 'edges' } }
        let outcome: CommandOutcome
        if (background) {
          restoreNavigation(tab, ['g0', 'outer', 'inner'], ['first', 'use'])
          const prepare = tab.store.prepareDispatchAsync!.bind(tab.store)
          let release!: () => void
          let began!: () => void
          const blocked = new Promise<void>((resolve) => { release = resolve })
          const started = new Promise<void>((resolve) => { began = resolve })
          let hold = true
          const gate = vi.spyOn(tab.store as { prepareDispatchAsync: typeof prepare }, 'prepareDispatchAsync').mockImplementation((invocation, evaluate) =>
            prepare(invocation, async (...args) => {
              if (hold) { hold = false; began(); await blocked }
              return evaluate(...args)
            }))
          const pending = app.dispatchEditInBackground(tab, edit)
          await started
          restoreNavigation(tab, ['g0', 'outer', 'inner'], ['second', 'use'])
          expect(tab.store.doc).toEqual(before)
          release()
          outcome = await pending
          await app.settleWorkflow(tab)
          gate.mockRestore()
          restoreNavigation(tab, ['g0'], [])
        } else outcome = await app.dispatchEditTo(tab, edit)
        expect(outcome.ok).toBe(true)
        expect(app.problems.get().filter((problem) => problem.code === 'onEdit.result')).toEqual([])
        const after = tab.store.doc
        expect(after.graphs.g0!.nodes.first!.dynamic?.choice?.selected).toBe('edges')
        expect(after.graphs.g0!.nodes.first!.values['choice.amount']).toBe(19)
        expect(after.graphs.g0!.nodes.first!.values['choice.remaining']).toBe(width === undefined ? 83 : 301)
        expect(after.graphs.g0!.nodes.first!.values['choice.copied']).toBe(21)
        expect(app.conversionNotices.get().filter((notice) => notice.tab === tab)).toEqual(width === undefined
          ? [expect.objectContaining({ graphId: 'g0', nodeId: 'first', labels: ['remaining'] })] : [])
        expect(after.graphs.g0!.nodes.second).toEqual(before.graphs.g0!.nodes.second)
        expect(after.graphs.outer).toEqual(before.graphs.outer)
        expect(after.graphs.inner).toEqual(before.graphs.inner)
        if (width === undefined) {
          await app.dispatchEditTo(tab, { command: 'node.setValue', params: {
            graphId: 'g0', nodeId: 'first', inputId: 'choice.copied', value: 47,
          } })
          expect(app.conversionNotices.get().filter((notice) => notice.tab === tab)).toEqual([])
          expect(tab.store.undo()).toBe(true)
          expect(tab.store.doc).toEqual(after)
        }
        expect(tab.store.undo()).toBe(true)
        expect(tab.store.doc).toEqual(before)
        expect(app.conversionNotices.get().filter((notice) => notice.tab === tab)).toEqual([])
        expect(tab.store.canUndo).toBe(false)
        expect(tab.store.redo()).toBe(true)
        expect(tab.store.doc).toEqual(after)
        await app.dispatchEditTo(tab, { command: 'dynamic.selectOption', params: {
          graphId: 'g0', nodeId: 'first', construct: 'choice', option: 'other',
        } })
        expect(tab.store.doc.graphs.g0!.nodes.first!.values).toEqual(after.graphs.g0!.nodes.first!.values)
        expect(app.conversionNotices.get().filter((notice) => notice.tab === tab)).toEqual([])
        expect(app.problems.get().filter((problem) => problem.code === 'onEdit.result')).toEqual([])
        expect(tab.store.undo()).toBe(true)
        expect(tab.store.doc).toEqual(after)
        expect(app.conversionNotices.get().filter((notice) => notice.tab === tab)).toEqual([])
        if (width !== undefined) {
          await app.dispatchEditTo(tab, { command: 'node.setValue', params: {
            graphId: 'g0', nodeId: 'first', inputId: 'choice.remaining', value: 113,
          } })
          await app.dispatchEditTo(tab, { command: 'dynamic.selectOption', params: {
            graphId: 'g0', nodeId: 'first', construct: 'choice', option: 'mask',
          } })
          expect(tab.store.doc.graphs.g0!.nodes.first!.values['choice.amount']).toBe(207)
          expect(tab.store.doc.graphs.g0!.nodes.first!.values['choice.remaining']).toBe(113)
        }
        if (background) {
          restoreNavigation(tab, ['g0', 'outer', 'inner'], ['first', 'use'])
          const pending = app.dispatchEditInBackground(tab, edit)
          expect(tab.store.dispatch({ command: 'node.remove', params: { graphId: 'g0', nodeIds: ['first'] } }).ok).toBe(true)
          const removed = tab.store.doc
          expect((await pending).ok).toBe(false)
          expect(tab.store.doc).toBe(removed)
          expect(app.editFailure.get()?.message).toBe('Could not apply that change. Nothing changed. Try again.')
          expect(app.problems.get().some((problem) => problem.code === 'command.candidate.stale')).toBe(false)
          restoreNavigation(tab, ['g0'], [])
        }
      }
    }
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: { Current: { body: [
      { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 7, widget: { type: 'NUMBER', min: 0 },
        onEdit: [{ step: 'set', field: 'amount', value: { formula: 'missing_name + 1' } }] },
    ] } } }))
    await app.openDocument({ ...document(), graphs: { g0: { ...document().graphs.g0, links: {}, nodes: {
      first: { id: 'first', type: 'Current', values: { amount: 7 } },
    } } } } as never, 'Bad formula')
    const outcome = await app.dispatchEditTo(app.activeTab()!, { command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'first', inputId: 'amount', value: 11,
    } })
    expect(outcome.ok).toBe(true)
    expect(app.activeTab()!.store.doc.graphs.g0!.nodes.first!.values['amount']).toBe(11)
    expect(outcome.diagnostics).toEqual([])
    expect(app.problems.get().filter((problem) => problem.origin === 'command')).toEqual([])
    expect(app.problemFixes.diagnostics(app.activeTab()!)).toEqual([])
    await vi.waitFor(() => expect(app.conversionNotices.get()).toEqual([
      expect.objectContaining({ refused: true, labels: ['amount'] }),
    ]))
    await app.dispatchEditTo(app.activeTab()!, { command: 'node.setTitle', params: {
      graphId: 'g0', nodeId: 'first', title: 'Example',
    } })
    expect(app.conversionNotices.get()).toEqual([])
  })

  it.each([false, true])('shows current crop field problems after refused conversion and clears them on manual correction, background=%s', async (background) => {
    const number = (id: string, min: number | { formula: string }) => ({
      kind: 'input', id, type: { kind: 'concrete', types: ['FLOAT'] }, default: 0,
      widget: { type: 'NUMBER', min },
    })
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: { Crop: {
      displayName: 'Crop image', body: [{ kind: 'choice', id: 'set_by', default: 'mask', options: [
        { key: 'mask', rows: [] },
        { key: 'rectangle', rows: [number('x', { formula: '1 - set_by.width' }), number('y', { formula: '1 - set_by.height' }),
          number('width', 1), number('height', 1)] },
      ], onEdit: ['x', 'y', 'width', 'height'].map((field) => ({
        step: 'set', field: `set_by.${field}`, value: { formula: '0' },
      })) }],
    } } } as never))
    const source = document()
    await app.openDocument({ ...source, view: { graphs: {} }, graphs: { g0: { ...source.graphs.g0, links: {}, nodes: {
      crop: { id: 'crop', type: 'Crop', values: {}, dynamic: { set_by: { selected: 'mask' } } },
    } } } } as never, 'Current crop problems')
    const tab = app.activeTab()!
    const edit = async (invocation: Parameters<AppState['dispatchEditTo']>[1]) => {
      const result = await (background ? app.dispatchEditInBackground(tab, invocation) : app.dispatchEditTo(tab, invocation))
      expect(result.ok).toBe(true)
      await app.settleWorkflow(tab)
    }
    await edit({ command: 'dynamic.selectOption', params: { graphId: 'g0', nodeId: 'crop', construct: 'set_by', option: 'rectangle' } })
    expect(tab.store.doc.graphs.g0!.nodes.crop!.dynamic?.set_by?.selected).toBe('rectangle')
    expect(tab.store.doc.graphs.g0!.nodes.crop!.values).toEqual({})
    expect(app.problems.get()).toEqual([])
    expect(app.problemFixes.diagnostics(tab).map((problem) => problem.data?.['nodeMessage'])).toEqual([
      'x is 0. Use 1 or more.', 'y is 0. Use 1 or more.', 'width is 0. Use 1 or more.', 'height is 0. Use 1 or more.',
    ])
    await edit({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'crop', inputId: 'set_by.width', value: 180 } })
    expect(app.problemFixes.diagnostics(tab).map((problem) => problem.data?.['nodeMessage'])).toEqual([
      'y is 0. Use 1 or more.', 'height is 0. Use 1 or more.',
    ])
    await edit({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'crop', inputId: 'set_by.height', value: 96 } })
    expect(tab.store.doc.graphs.g0!.nodes.crop!.values).toEqual({ 'set_by.width': 180, 'set_by.height': 96 })
    expect(app.problems.get()).toEqual([])
    expect(app.problemFixes.diagnostics(tab)).toEqual([])
  })

  it('checks isolated placements and pastes without revisiting unrelated node interfaces', async () => {
    loadSchemas(app)
    const source = document()
    const nodes = Object.fromEntries(Array.from({ length: 110 }, (_, i) => {
      const id = `old${i}`
      return [id, { id, type: 'Current', values: { amount: i } }]
    }))
    expect(await app.openDocument({ ...source, graphs: { g0: {
      ...source.graphs.g0, nextOrdinal: 110, nodes, links: {},
    } }, view: { graphs: {} } }, 'Large')).toEqual([])
    // Count main-thread work only. Without Worker, asset readers also run inline.
    vi.stubGlobal('Worker', class { postMessage() {} terminate() {} })
    const tab = app.activeTab()!
    const position = { x: 45, y: 70 }
    const added = tab.store.predictedNodeId('g0')!
    const placed = countWork(() => app.dispatchEditTo(tab, { command: 'node.add', params: {
      graphId: 'g0', type: 'Current', position, values: { amount: 17 },
    } }))
    expect((await placed.result).ok).toBe(true)
    expect(placed.counts.interfaceRequests).toBeLessThan(20)
    const copy = serializeSelection(tab.store.doc, 'g0', { nodes: [added], reroutes: [] })!
    const plan = planClipboardPaste(tab.store.doc, 'g0', copy, { x: 280, y: 50 })!
    const pasted = countWork(() => app.dispatchEditTo(tab, plan.invocation))
    expect((await pasted.result).ok).toBe(true)
    expect(pasted.counts.interfaceRequests).toBeLessThan(20)
    expect(tab.store.doc.graphs.g0!.nodes[plan.nodeIds[0]!]!.values.amount).toBe(17)
  })

  it('joins numeric corrections to a personal edit without correcting unrelated existing causes', async () => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: { Current: { body: [
      { kind: 'input', id: 'cap', type: { kind: 'concrete', types: ['INT'] }, default: 20,
        widget: { type: 'NUMBER', min: 0 } },
      { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 0,
        widget: { type: 'NUMBER', min: 0, max: { formula: 'cap' }, step: 4 } },
    ] } } }))
    const source = document()
    await app.openDocument({ ...source, graphs: { g0: { ...source.graphs.g0, links: {}, nodes: {
      first: { id: 'first', type: 'Current', values: { amount: 16, cap: 20 } },
    } } } }, 'Personal edit')
    const tab = app.activeTab()!
    const values = () => tab.store.doc.graphs.g0!.nodes.first!.values
    const edit = (cap: number) => ({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'first', inputId: 'cap', value: cap } })
    const analyzed = await app.prepareEditInBackground(tab, edit(13))
    expect(analyzed.ok).toBe(true)
    expect(analyzed.analysis?.numberFixes.map(({ valueKey, before, after }) => ({ valueKey, before, after })))
      .toEqual([{ valueKey: 'amount', before: 16, after: 12 }])
    expect(values()).toEqual({ amount: 16, cap: 20 })
    if (!analyzed.ok) return
    expect(analyzed.commit().ok).toBe(true)
    expect(values()).toEqual({ amount: 12, cap: 13 })
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect(values()).toEqual({ amount: 16, cap: 13 })
    expect(app.scanTabNumberFixes(tab)).toEqual([])
    expect(tab.store.undo()).toBe(true)
    expect(values()).toEqual({ amount: 12, cap: 13 })
    expect(tab.store.undo()).toBe(true)
    expect(values()).toEqual({ amount: 16, cap: 20 })
    expect(tab.store.canUndo).toBe(false)
    app.adjustments.clearAdjustmentNotice(tab.id)
    expect((await app.dispatchEditTo(tab, { command: 'batch', params: { invocations: [edit(13)] } })).ok).toBe(true)
    expect(values()).toEqual({ amount: 12, cap: 13 })
    expect(tab.store.undo()).toBe(true)
    expect(values()).toEqual({ amount: 16, cap: 20 })
    expect(tab.store.canUndo).toBe(false)
    expect(tab.store.redo()).toBe(true)
    expect(values()).toEqual({ amount: 12, cap: 13 })
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect(values()).toEqual({ amount: 16, cap: 13 })
    expect(app.scanTabNumberFixes(tab)).toEqual([])
    app.adjustments.clearAdjustmentNotice(tab.id)
    app.settings.set('automaticFixes.numberOutsideLimits', 'ask')
    expect((await app.dispatchEditTo(tab, edit(9))).ok).toBe(true)
    expect(values()).toEqual({ amount: 16, cap: 9 })
    expect(app.adjustments.adjustmentNotices.get().has(tab.id)).toBe(false)
    app.settings.set('automaticFixes.numberOutsideLimits', 'apply')
    const added = tab.store.predictedNodeId('g0')!
    const addition = await app.prepareEditInBackground(tab, { command: 'node.add', params: {
      graphId: 'g0', type: 'Current', position: { x: 20, y: 40 }, values: { amount: 14, cap: 20 },
    } })
    expect(addition.ok).toBe(true)
    expect(addition.analysis?.numberFixes.map(({ owner, before, after }) => ({ owner, before, after })))
      .toEqual([{ owner: { graphId: 'g0', nodeId: added, valueKey: 'amount' }, before: 14, after: 12 }])
    expect((await app.dispatchEditTo(tab, { command: 'node.add', params: {
      graphId: 'g0', type: 'Current', position: { x: 20, y: 40 }, values: { amount: 14, cap: 20 },
    } })).ok).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes[added]!.values).toEqual({ amount: 12, cap: 20 })
    expect(values()).toEqual({ amount: 16, cap: 9 })
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes[added]).toBeUndefined()
    const text = JSON.stringify(serializeSelection(tab.store.doc, 'g0', { nodes: ['first'], reroutes: [] }))
    const pasted = tab.store.predictedNodeId('g0')!
    expect(await pasteClipboardIntoTab({
      readText: async () => text, graphId: 'g0', anchor: { x: 50, y: 60 },
      tabStillOpen: () => true, frozen: () => false, currentGraphId: () => 'g0', graphStillOwned: () => true,
      doc: () => tab.store.doc,
      dispatch: async (invocation) => (await app.dispatchEditTo(tab, invocation)).ok,
      onPasted: () => {},
    })).toBe('pasted')
    expect(tab.store.doc.graphs.g0!.nodes[pasted]!.values).toEqual({ amount: 8, cap: 9 })
    expect(values()).toEqual({ amount: 16, cap: 9 })
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes[pasted]).toBeUndefined()
    expect(values()).toEqual({ amount: 16, cap: 9 })
    const pending = app.dispatchEditTo(tab, edit(5))
    expect(tab.store.dispatch(edit(7)).ok).toBe(true)
    expect((await pending).ok).toBe(false)
    expect(values()).toEqual({ amount: 16, cap: 7 })
  })

  it('offers one correction per subgraph occurrence without an extra definition correction', async () => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: { Current: {
      displayName: 'Numbers', category: 'test', body: [
        { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 0,
          widget: { type: 'NUMBER', min: 0, max: 12 } },
      ],
    } } }))
    app.settings.set('automaticFixes.numberOutsideLimits', 'ask')
    const source = document()
    await app.openDocument({ ...source, graphs: {
      g0: { ...source.graphs.g0, links: {}, nodes: {
        left: { id: 'left', type: '#detail', title: 'First detail', values: {} },
        right: { id: 'right', type: '#detail', title: 'Second detail', values: {} },
      } },
      detail: { id: 'detail', name: 'Detail pass', links: {}, nets: {}, reroutes: {}, nextOrdinal: 2,
        boundary: { body: [] }, nodes: { inner: { id: 'inner', type: 'Current', values: { amount: 14 } } } },
    } }, 'Repeated detail')
    const diagnostics = app.problemFixes.diagnostics(app.activeTab()!)
    expect(diagnostics.map((entry) => entry.anchor?.occurrence)).toEqual([
      { node: 'inner', instancePath: ['left'] }, { node: 'inner', instancePath: ['right'] },
    ])
  })

  it('shares offered numeric corrections across views, refuses a stale batch, and undoes the rechecked batch together', async () => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: { Current: {
      displayName: 'Numbers', category: 'test', body: [
        { kind: 'input', id: 'cap', type: { kind: 'concrete', types: ['INT'] }, default: 20, widget: { type: 'NUMBER', min: 0 } },
        { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 0,
          widget: { type: 'NUMBER', min: 0, max: { formula: 'cap' }, step: 4 } },
      ],
    } } }))
    app.settings.set('automaticFixes.numberOutsideLimits', 'ask')
    const source = document()
    await app.openDocument({ ...source, graphs: { g0: { ...source.graphs.g0, links: {}, nodes: {
      first: { id: 'first', type: 'Current', values: { amount: 14, cap: 20 } },
      second: { id: 'second', type: 'Current', values: { amount: 29, cap: 20 } },
    } } } }, 'Shared corrections')
    const tab = app.activeTab()!
    const values = () => Object.values(tab.store.doc.graphs.g0!.nodes).map((node) => node.values)
    const offered = app.problemFixes.scan(tab)
    expect(offered.map((fix) => fix.offered.kind === 'number' ? fix.offered.after : fix.offered.kind === 'rule' ? fix.offered.label : undefined)).toEqual([12, 20])
    expect(tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'first', inputId: 'cap', value: 9 } }).ok).toBe(true)
    // Reading the second surface must not silently replace the first surface's offer.
    await app.problemFixes.apply(tab, app.problemFixes.scan(tab))
    expect(values()).toEqual([{ amount: 14, cap: 9 }, { amount: 29, cap: 20 }])
    expect(app.problemFixes.diagnostics(tab).map((problem) => problem.message)).toEqual([
      'Numbers: amount: Could not apply this fix. The workflow changed.',
      'Numbers: amount: Could not apply this fix. The workflow changed.',
    ])
    for (const fix of offered) app.problemFixes.recheck(tab, fix.key)
    await app.problemFixes.apply(tab, app.problemFixes.scan(tab))
    expect(values()).toEqual([{ amount: 8, cap: 9 }, { amount: 20, cap: 20 }])
    expect(app.problemFixes.diagnostics(tab)).toEqual([])
    expect(tab.store.undo()).toBe(true)
    expect(values()).toEqual([{ amount: 14, cap: 9 }, { amount: 29, cap: 20 }])
  })

  it.each([undefined, 'error', 'warning'] as const)('keeps declared severity %s while offering and applying fixes as one stale-checked undo step', async (severity) => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: { Current: {
      displayName: 'Resize', body: ['width', 'cap', 'amount'].map((id) => ({
        kind: 'input', id, type: { kind: 'concrete', types: ['INT'] }, default: 0,
        ...(id === 'amount' ? { widget: { type: 'NUMBER', min: 0, max: 20, step: 4 } } : {}),
      })),
      validate: [{ check: { formula: 'width <= cap' }, message: 'Width exceeds cap.', fixLabel: 'Use less than the cap',
        ...(severity === undefined ? {} : { severity }),
        fix: [{ step: 'set', field: 'width', value: { formula: 'cap - 1' } }] }],
    } } }))
    app.settings.set('automaticFixes.numberOutsideLimits', 'ask')
    const source = document()
    await app.openDocument({ ...source, graphs: { g0: { ...source.graphs.g0, links: {}, nodes: {
      first: { id: 'first', type: 'Current', values: { width: 17, cap: 9, amount: 14 } },
    } } } }, 'Declared fixes')
    const tab = app.activeTab()!
    const values = () => tab.store.doc.graphs.g0!.nodes.first!.values
    const diagnostics = app.problemFixes.diagnostics(tab)
    const rule = diagnostics.find((diagnostic) => diagnostic.code === 'node.rule.failed')!
    const numeric = diagnostics.find((diagnostic) => diagnostic.code === 'automatic.numberOutsideLimits')!
    expect(rule.message).toBe('Resize: Width exceeds cap.')
    expect(rule.severity).toBe(severity ?? 'warning')
    app.settings.set('automaticFixes.numberOutsideLimits', 'apply')
    const ruleFix = app.problemFixes.forProblem(tab, rule)?.offered
    expect(ruleFix?.kind === 'rule' ? ruleFix.label : undefined).toBe('Use less than the cap')
    expect(app.problemFixes.forProblem(tab, numeric)).toBeUndefined()
    expect(values()).toEqual({ width: 17, cap: 9, amount: 14 })
    app.settings.set('automaticFixes.numberOutsideLimits', 'ask')
    const offers = app.problemFixes.scan(tab)
    tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'first', inputId: 'cap', value: 8 } })
    await app.problemFixes.apply(tab, offers, { noWait: true })
    expect(values()).toEqual({ width: 17, cap: 8, amount: 14 })
    expect(app.problemFixes.diagnostics(tab).every((diagnostic) => diagnostic.message.includes('The workflow changed.'))).toBe(true)
    for (const fix of offers) app.problemFixes.recheck(tab, fix.key)
    await app.problemFixes.apply(tab, app.problemFixes.scan(tab), { noWait: true })
    expect(values()).toEqual({ width: 7, cap: 8, amount: 12 })
    expect(app.problemFixes.diagnostics(tab)).toEqual([])
    expect(tab.store.undo()).toBe(true)
    expect(values()).toEqual({ width: 17, cap: 8, amount: 14 })
    expect(tab.store.redo()).toBe(true)
    expect(values()).toEqual({ width: 7, cap: 8, amount: 12 })
    expect(app.adjustments.adjustmentNotices.get().has(tab.id)).toBe(false)
  })

  it('corrects a late lookup limit once, independently of the personal Ask me choice and an earlier edit', async () => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: { Current: {
      displayName: 'Numbers', category: 'test', body: [
        { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 0,
          widget: { type: 'NUMBER', min: 0, max: { lookup: 'test.limit', args: [] }, step: 4 } },
        { kind: 'input', id: 'unrelated', type: { kind: 'concrete', types: ['INT'] }, default: 0,
          widget: { type: 'NUMBER', min: 0, max: 100, step: 4 } },
      ],
    }, Known: {
      displayName: 'Known limit', category: 'test', body: [
        { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 0,
          widget: { type: 'NUMBER', min: 0, max: { lookup: 'test.knownLimit', args: [] }, step: 4 } },
      ],
    } } }))
    app.settings.set('automaticFixes.numberOutsideLimits', 'ask')
    const source = document()
    await app.openDocument({ ...source, graphs: { g0: { ...source.graphs.g0, links: {}, nodes: {
      first: { id: 'first', type: 'Current', values: { amount: 29, unrelated: 29 } },
    } } } }, 'Late limit')
    const tab = app.activeTab()!
    const amount = () => tab.store.doc.graphs.g0!.nodes.first!.values.amount
    expect(app.scanTabNumberFixes(tab).map((fix) => fix.valueKey)).toEqual(['unrelated'])
    expect(amount()).toBe(29)
    tab.store.dispatch({ command: 'node.move', params: { graphId: 'g0', positions: { first: { x: 280, y: 190 } } } })
    let limit = 20
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ answer: limit }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })))
    const call = { nodeType: 'Current', node: 'first', function: 'test.limit', args: [] }
    await backend.lookups.request(call)
    await vi.waitFor(() => expect(amount()).toBe(20))
    expect(app.adjustments.adjustmentNotices.get().get(tab.id)!.adjustments.map((change) => change.details)).toEqual([['amount: 29 to 20']])
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect(amount()).toBe(29)
    expect(tab.store.doc.view.graphs.g0!.nodes.first!.position).toEqual({ x: 280, y: 190 })
    await backend.lookups.request(call)
    expect(amount()).toBe(29)
    expect(app.scanTabNumberFixes(tab).map((fix) => fix.valueKey)).toEqual(['unrelated'])
    expect(tab.store.doc.graphs.g0!.nodes.first!.values.unrelated).toBe(29)
    limit = 16
    await backend.lookups.request(call, { refresh: true })
    await vi.waitFor(() => expect(amount()).toBe(16))
    expect(app.adjustments.adjustmentNotices.get().get(tab.id)!.adjustments.map((change) => change.details)).toEqual([['amount: 29 to 16']])
    expect(tab.store.doc.graphs.g0!.nodes.first!.values.unrelated).toBe(29)
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect(amount()).toBe(29)
    expect(tab.store.doc.view.graphs.g0!.nodes.first!.position).toEqual({ x: 280, y: 190 })

    await backend.lookups.request({ ...call, function: 'test.knownLimit' })
    await app.openDocument({ ...source, lineage: 'known-limit', graphs: { g0: { ...source.graphs.g0, links: {}, nodes: {
      first: { id: 'first', type: 'Known', values: { amount: 29 } },
    } } } }, 'Already known')
    const knownTab = app.activeTab()!
    expect(app.scanTabNumberFixes(knownTab).map((fix) => fix.after)).toEqual([16])
    await backend.lookups.request({ ...call, function: 'test.unrelated' })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(knownTab.store.doc.graphs.g0!.nodes.first!.values.amount).toBe(29)
    expect(app.adjustments.adjustmentNotices.get().has(knownTab.id)).toBe(false)

    const refreshedPayload = { ...payload, epoch: 2, nodes: {
      Current: { displayName: 'Numbers', category: 'test', body: [
        { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 0,
          widget: { type: 'NUMBER', min: 0, max: { lookup: 'test.limit', args: [] }, step: 4 } },
        { kind: 'input', id: 'unrelated', type: { kind: 'concrete', types: ['INT'] }, default: 0,
          widget: { type: 'NUMBER', min: 0, max: 100, step: 4 } },
      ] },
      Known: { displayName: 'Known limit', category: 'test', body: [
        { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 0,
          widget: { type: 'NUMBER', min: 0, max: 8, step: 4 } },
      ] },
    } }
    backend.registry.set(buildDinksterRegistry(backend.id, refreshedPayload))
    await vi.waitFor(() => expect(knownTab.store.doc.graphs.g0!.nodes.first!.values.amount).toBe(8))
    expect(amount()).toBe(29)
    expect(tab.store.doc.graphs.g0!.nodes.first!.values.unrelated).toBe(29)
    const tightenedPayload = { ...refreshedPayload, epoch: 3, nodes: { ...refreshedPayload.nodes,
      Known: { ...refreshedPayload.nodes.Known, body: [{ kind: 'input', id: 'amount',
        type: { kind: 'concrete', types: ['INT'] }, default: 0, widget: { type: 'NUMBER', min: 0, max: 4, step: 4 } }] },
    } }
    backend.registry.set(buildDinksterRegistry(backend.id, tightenedPayload))
    await vi.waitFor(() => expect(knownTab.store.doc.graphs.g0!.nodes.first!.values.amount).toBe(4))
    expect(app.adjustments.undoAdjustments(knownTab.id)).toBe(true)
    expect(knownTab.store.doc.graphs.g0!.nodes.first!.values.amount).toBe(29)
    backend.registry.set(buildDinksterRegistry(backend.id, { ...tightenedPayload, epoch: 4 }))
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(knownTab.store.doc.graphs.g0!.nodes.first!.values.amount).toBe(29)
    expect(amount()).toBe(29)
    expect(tab.store.doc.graphs.g0!.nodes.first!.values.unrelated).toBe(29)
  })

  it.each([false, true])('removes personally edited numeric adjustments without disturbing the others, undone=%s', async (undone) => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: { Current: {
      body: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 0,
        widget: { type: 'NUMBER', min: 0, max: 20, step: 4 } }],
    } } }))
    const source = document()
    await app.openDocument({ ...source, graphs: { g0: { ...source.graphs.g0, links: {}, nodes: {
      first: { id: 'first', type: 'Current', values: { amount: 14 } },
      second: { id: 'second', type: 'Current', values: { amount: 29 } },
    } } } }, 'Numbers')
    const tab = app.activeTab()!
    await vi.waitFor(() => expect(app.adjustments.adjustmentNotices.get().get(tab.id)?.adjustments).toHaveLength(2))
    if (undone) expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    tab.store.dispatch({ command: 'node.move', params: { graphId: 'g0', positions: { first: { x: 280, y: 190 } } } })
    expect(app.adjustments.adjustmentNotices.get().get(tab.id)!.adjustments).toHaveLength(2)
    const personal = undone ? 12 : 8
    tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'first', inputId: 'amount', value: personal } })
    await vi.waitFor(() => expect(app.adjustments.adjustmentNotices.get().get(tab.id)!.adjustments.map((entry) => entry.nodeId)).toEqual(['second']))
    expect(undone ? app.adjustments.redoAdjustments(tab.id) : app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.first!.values.amount).toBe(personal)
    expect(tab.store.doc.graphs.g0!.nodes.second!.values.amount).toBe(undone ? 20 : 29)
    // Ordinary history still restores the notice action, then the personal edit.
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.first!.values.amount).toBe(undone ? 14 : 12)
    tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'second', inputId: 'amount', value: 4 } })
    await vi.waitFor(() => expect(app.adjustments.adjustmentNotices.get().has(tab.id)).toBe(false))
  })

  it('groups missing save targets and refuses a changed aggregate before storing mixed fixes once', async () => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: { Current: { body: [
      { kind: 'input', id: 'target', type: { kind: 'concrete', types: ['SAVE_TARGET'] },
        required: false, widget: { type: 'SAVE_TARGET', suffix: '.png' } },
      { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 0,
        widget: { type: 'NUMBER', min: 0, max: 20, step: 4 } },
    ] } } }))
    app.settings.set('automaticFixes.numberOutsideLimits', 'ask')
    let mounts: MountSettings = { mounts: [{ id: 'ready', mode: 'readwrite', state: 'ready' }],
      mountChangesAllowed: false }
    const fetchMounts = vi.spyOn(backend.connection, 'fetchMountSettings').mockImplementation(async () => mounts)
    vi.spyOn(backend.connection, 'fetchModelSettings').mockResolvedValue({
      settings: { version: 1, downloadLocation: null, locations: [] }, locations: [],
      revision: 'initial', project: 'default', changesAllowed: false,
      restartRequired: false, pendingRemovals: [],
    })
    const source = document()
    await app.openDocument({ ...source, graphs: { g0: { ...source.graphs.g0, links: {}, nodes: {
      first: { id: 'first', type: 'Current', values: { target: { mount: 'absent', prefix: 'renders/portrait' }, amount: 14 } },
      second: { id: 'second', type: 'Current', values: { target: { mount: 'ready', prefix: 'movie' }, amount: 8 } },
    } } } }, 'Save targets')
    const tab = app.activeTab()!
    const diagnostics = () => app.problemFixes.diagnostics(tab)
    await vi.waitFor(() => expect(diagnostics().filter((problem) => problem.code === 'saveTarget.mountsMissing')).toHaveLength(1))
    const groupProblem = () => diagnostics().find((problem) => problem.code === 'saveTarget.mountsMissing')!
    expect(app.problemFixes.forProblem(tab, groupProblem())?.offered).toMatchObject({ kind: 'save-targets', defaultReady: false })
    expect(groupProblem().message).toContain('"absent" is missing and this project has no output mount.')
    mounts = { ...mounts, activeOutputMount: 'offline', mounts: [...mounts.mounts,
      { id: 'offline', mode: 'readwrite', state: 'offline' }] }
    backend.connection.ingest({ type: 'mounts_changed' })
    await vi.waitFor(() => expect(groupProblem().message).toContain('"absent" is missing and this project\'s output mount "offline" is not available.'))
    mounts = { ...mounts, activeOutputMount: 'ready', mounts: mounts.mounts.map((mount) =>
      mount.id === 'ready' ? { ...mount, saveError: 'permission-denied' } : mount) }
    backend.connection.ingest({ type: 'mounts_changed' })
    await vi.waitFor(() => expect(groupProblem().message).toContain('output mount "ready" is not available.'))
    expect(app.problemFixes.forProblem(tab, groupProblem())?.offered).toMatchObject({ kind: 'save-targets', defaultReady: false })
    const beforeUnavailable = tab.store.doc
    await app.problemFixes.apply(tab, app.problemFixes.scan(tab).filter((fix) => fix.offered.kind === 'save-targets'))
    expect(tab.store.doc).toEqual(beforeUnavailable)
    mounts = { ...mounts, mounts: mounts.mounts.map((mount) =>
      mount.id === 'ready' ? { id: 'ready', mode: 'readwrite', state: 'ready' } : mount) }
    backend.connection.ingest({ type: 'mounts_changed' })
    await vi.waitFor(() => expect(app.problemFixes.forProblem(tab, groupProblem())?.offered).toMatchObject({ kind: 'save-targets', defaultReady: true }))
    app.problemFixes.recheck(tab, 'save-targets')
    await vi.waitFor(() => expect(app.problemFixes.forProblem(tab, groupProblem())?.state).toBe('offered'))
    const offered = app.problemFixes.scan(tab)
    expect(tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'second', inputId: 'target',
      value: { mount: 'other', prefix: 'personal/movie' } } }).ok).toBe(true)
    const changed = tab.store.doc
    await app.problemFixes.apply(tab, offered)
    expect(tab.store.doc).toEqual(changed)
    expect(app.problemFixes.scan(tab).every((fix) => fix.state === 'stale')).toBe(true)
    for (const fix of offered) app.problemFixes.recheck(tab, fix.key)
    await vi.waitFor(() => expect(app.problemFixes.scan(tab).map((fix) => fix.state)).toEqual(['offered', 'offered']))
    const fresh = app.problemFixes.scan(tab)
    let release!: (settings: MountSettings) => void
    fetchMounts.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    const storing = app.problemFixes.apply(tab, fresh, { noWait: true })
    expect(app.problemFixes.scan(tab).map((fix) => fix.state)).toEqual(['storing', 'storing'])
    await app.problemFixes.apply(tab, fresh, { noWait: true })
    expect(tab.store.doc).toEqual(changed)
    release(mounts)
    await storing
    expect(tab.store.doc.graphs.g0!.nodes.first!.values).toEqual({ target: { prefix: 'renders/portrait' }, amount: 12 })
    expect(tab.store.doc.graphs.g0!.nodes.second!.values).toEqual({ target: { prefix: 'personal/movie' }, amount: 8 })
    expect(app.adjustments.adjustmentNotices.get().has(tab.id)).toBe(false)
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc).toEqual(changed)
    mounts = { ...mounts, mounts: [...mounts.mounts,
      { id: 'absent', mode: 'readwrite', state: 'ready' },
      { id: 'other', mode: 'readwrite', state: 'ready' }] }
    await app.problemFixes.apply(tab, app.problemFixes.scan(tab), { noWait: true })
    expect(tab.store.doc).toEqual(changed)
    expect(diagnostics().some((problem) => problem.code === 'saveTarget.mountsMissing')).toBe(false)
    mounts = { ...mounts, mounts: mounts.mounts.filter((mount) => mount.id === 'ready') }
    backend.connection.ingest({ type: 'mounts_changed' })
    await vi.waitFor(() => expect(diagnostics().filter((problem) => problem.code === 'saveTarget.mountsMissing')).toHaveLength(1))
    fetchMounts.mockRejectedValueOnce(new Error('Mount snapshot unavailable'))
    await app.problemFixes.apply(tab, app.problemFixes.scan(tab).filter((fix) => fix.offered.kind === 'save-targets'))
    expect(tab.store.doc).toEqual(changed)
    const unavailable = diagnostics().find((problem) => problem.code === 'saveTarget.mountsMissing')!
    expect(app.problemFixes.forProblem(tab, unavailable)?.state).toBe('stale')
    fetchMounts.mockRejectedValueOnce(new Error('Mount snapshot still unavailable'))
    app.problemFixes.recheck(tab, 'save-targets')
    await vi.waitFor(() => expect(app.problemFixes.forProblem(tab, diagnostics().find((problem) => problem.code === 'saveTarget.mountsMissing')!)?.state).toBe('stale'))
    expect(tab.store.doc).toEqual(changed)
    mounts = { ...mounts, activeOutputMount: 'new-output', mounts: [...mounts.mounts,
      { id: 'new-output', mode: 'readwrite', state: 'ready' }] }
    const stopScanning = app.problemFixes.changed.subscribe(() => { diagnostics() })
    try {
      app.problemFixes.recheck(tab, 'save-targets')
      await vi.waitFor(() => expect(app.problemFixes.forProblem(tab, diagnostics().find((problem) => problem.code === 'saveTarget.mountsMissing')!)?.state).toBe('offered'))
    } finally { stopScanning() }
  })

  it('stores a save-target-only fix and undoes it without an automatic-adjustment notice', async () => {
    const backend = app.backends.get()[0]!
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: { Current: {
      body: [{ kind: 'input', id: 'target', type: { kind: 'concrete', types: ['SAVE_TARGET'] },
        required: false, widget: { type: 'SAVE_TARGET', suffix: '.png' } }],
    } } }))
    const source = document()
    await app.openDocument({ ...source, graphs: { g0: { ...source.graphs.g0, links: {}, nodes: {
      first: { id: 'first', type: 'Current', values: { target: { mount: 'absent', prefix: 'renders/portrait' } } },
    } } } }, 'Save target')
    const tab = app.activeTab()!
    const original = tab.store.doc
    const place = { tab, graphId: 'g0', nodeId: 'first', button: '' }
    const readyMounts = () => new Set(['ready'])
    const fixes = storedSaveTargetFixes(original, place, createActionHost(app, undefined, place), readyMounts())
    expect(await app.applyProblemFixes(tab, [], false, { saveTargets: { fixes, readyMounts } })).toMatchObject({ kind: 'done' })
    expect(tab.store.doc.graphs.g0!.nodes.first!.values.target).toEqual({ prefix: 'renders/portrait' })
    expect(app.adjustments.adjustmentNotices.get().has(tab.id)).toBe(false)
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc).toEqual(original)
  })

  it('stores numeric fixes atomically, keeps later field edits on notice Undo, and does not repeat undone causes', async () => {
    const backend = app.backends.get()[0]!
    const numericPayload = { ...payload, nodes: { Current: { displayName: 'Numbers', category: 'test', body: [
      { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 0,
        widget: { type: 'NUMBER', min: 0, max: 20, step: 4 } },
      { kind: 'input', id: 'other', type: { kind: 'concrete', types: ['FLOAT'] }, default: 0,
        widget: { type: 'NUMBER', min: 0, max: 10, step: 0.1 } },
    ] } } }
    backend.registry.set(buildDinksterRegistry(backend.id, numericPayload))
    app.settings.set('automaticFixes.numberOutsideLimits', 'ask')
    const source = document()
    await app.openDocument({ ...source, graphs: { g0: { ...source.graphs.g0, links: {}, nodes: {
      first: { id: 'first', type: 'Current', values: { amount: 14, other: 12.5 } },
      second: { id: 'second', type: 'Current', values: { amount: 29, other: 7.53 } },
    } } } }, 'Numbers')
    const tab = app.activeTab()!
    const values = () => Object.values(tab.store.doc.graphs.g0!.nodes).map((node) => node.values)
    const offered = app.scanTabNumberFixes(tab)
    expect(tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'first', inputId: 'amount', value: 18 } }).ok).toBe(true)
    expect(await app.applyProblemFixes(tab, offered)).toMatchObject({ kind: 'failed', message: 'Could not apply this fix. The workflow changed.' })
    expect(values()).toEqual([{ amount: 18, other: 12.5 }, { amount: 29, other: 7.53 }])
    expect(app.adjustments.adjustmentNotices.get().has(tab.id)).toBe(false)
    const stop = tab.store.onOp((op) => {
      if (op.origin !== 'batch') return
      stop()
      tab.store.dispatch({ command: 'node.move', params: { graphId: 'g0', positions: { first: { x: 280, y: 190 } } } })
    })
    expect(await app.applyProblemFixes(tab, app.scanTabNumberFixes(tab), true)).toMatchObject({ kind: 'done' })
    expect(values()).toEqual([{ amount: 16, other: 10 }, { amount: 20, other: 7.53 }])
    expect(app.adjustments.adjustmentNotices.get().get(tab.id)!.adjustments.map((change) => change.details)).toEqual([
      ['amount: 18 to 16'], ['other: 12.5 to 10'], ['amount: 29 to 20'],
    ])
    // Editing one corrected field keeps only that field, not the whole node.
    expect(tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'first', inputId: 'amount', value: 8 } }).ok).toBe(true)
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect(values()).toEqual([{ amount: 8, other: 12.5 }, { amount: 29, other: 7.53 }])
    expect(tab.store.doc.view.graphs.g0!.nodes.first!.position).toEqual({ x: 280, y: 190 })
    expect(app.adjustments.adjustmentNotices.get().get(tab.id)!.undone!.kept).toBe(1)
    expect(app.scanTabNumberFixes(tab)).toEqual([])
    expect(app.adjustments.redoAdjustments(tab.id)).toBe(true)
    expect(values()).toEqual([{ amount: 8, other: 10 }, { amount: 20, other: 7.53 }])
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    app.adjustments.clearAdjustmentNotice(tab.id)
    expect(app.scanTabNumberFixes(tab)).toEqual([])
    // A newer declaration is a different cause, even if it chooses the same endpoint.
    backend.registry.set(buildDinksterRegistry(backend.id, { ...numericPayload, nodes: { Current: {
      ...numericPayload.nodes.Current, body: numericPayload.nodes.Current.body.map((row) => row.id === 'amount'
        ? { ...row, widget: { ...row.widget, max: 16 } } : row),
    } } }))
    await vi.waitFor(() => expect(values()[1]!.amount).toBe(16))
    expect(app.adjustments.adjustmentNotices.get().get(tab.id)!.adjustments.map((change) => change.details)).toEqual([['amount: 29 to 16']])
    app.adjustments.clearAdjustmentNotice(tab.id)
    expect(tab.store.undo()).toBe(true)
    expect(values()[1]!.amount).toBe(29)
    expect(await app.applyProblemFixes(tab, app.scanTabNumberFixes(tab), true)).toMatchObject({ kind: 'done' })
    tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'second', inputId: 'amount', value: 25 } })
    expect(await app.applyProblemFixes(tab, app.scanTabNumberFixes(tab), true)).toMatchObject({ kind: 'done' })
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect(values()[1]!.amount).toBe(25)

    const nested = { ...source, lineage: 'nested-numbers', graphs: {
      g0: { ...source.graphs.g0, links: {}, nodes: {
        first: { id: 'first', type: '#g1', values: { shown: 14 } },
        second: { id: 'second', type: '#g1', values: { shown: 18 } },
      } },
      g1: { ...source.graphs.g0, id: 'g1', links: {}, nodes: {
        inner: { id: 'inner', type: 'Current', values: { amount: 8, other: 7.53 } },
      }, boundary: { body: [{ kind: 'input', id: 'shown',
        binds: { kind: 'port', node: 'inner', port: 'amount' }, promoted: true }] } },
    } }
    await app.openDocument(nested, 'Two uses')
    const nestedTab = app.activeTab()!
    const nestedFixes = app.scanTabNumberFixes(nestedTab)
    expect(await app.applyProblemFixes(nestedTab, nestedFixes, true)).toMatchObject({ kind: 'done' })
    expect(Object.values(nestedTab.store.doc.graphs.g0!.nodes).map((node) => node.values)).toEqual([{ shown: 12 }, { shown: 16 }])
    expect(nestedTab.store.doc.graphs.g1!.nodes.inner!.values).toEqual({ amount: 8, other: 7.53 })
    expect(app.adjustments.undoAdjustments(nestedTab.id)).toBe(true)
    expect(nestedTab.store.doc.graphs).toEqual(nested.graphs)
    expect(app.scanTabNumberFixes(nestedTab)).toEqual([])
    expect(app.scanTabProblemFixes(nestedTab, nestedTab.store.doc, { keptOnly: true })
      .filter(fix => fix.part.nodeId === 'inner').map(fix => fix.part.instancePath)).toEqual([['first'], ['second']])
    await app.openDocument({ ...nested, lineage: 'inherited-numbers', graphs: {
      ...nested.graphs, g0: { ...nested.graphs.g0, nodes: {
        first: { id: 'first', type: '#g1', values: {} },
        second: { id: 'second', type: '#g1', values: {} },
      } }, g1: { ...nested.graphs.g1, nodes: {
        inner: { id: 'inner', type: 'Current', values: { amount: 14, other: 7.53 } },
      } },
    } }, 'Inherited numbers')
    const inheritedTab = app.activeTab()!
    expect(await app.applyProblemFixes(inheritedTab, app.scanTabNumberFixes(inheritedTab), true)).toMatchObject({ kind: 'done' })
    expect(Object.values(inheritedTab.store.doc.graphs.g0!.nodes).map((node) => node.values)).toEqual([{}, {}])
    expect(inheritedTab.store.doc.graphs.g1!.nodes.inner!.values.amount).toBe(12)
    expect(app.adjustments.adjustmentNotices.get().get(inheritedTab.id)!.adjustments).toHaveLength(1)
    expect(app.adjustments.undoAdjustments(inheritedTab.id)).toBe(true)
    expect(inheritedTab.store.doc.graphs.g1!.nodes.inner!.values.amount).toBe(14)
    expect(app.scanTabNumberFixes(inheritedTab)).toEqual([])
    expect(app.scanTabProblemFixes(inheritedTab, inheritedTab.store.doc, { keptOnly: true })
      .map(fix => fix.part)).toMatchObject([{ graphId: 'g1', nodeId: 'inner', instancePath: [] }])

    backend.registry.set(buildDinksterRegistry(backend.id, { ...numericPayload, nodes: { Current: {
      displayName: 'Numbers', category: 'test', body: [
        { kind: 'input', id: 'limit', type: { kind: 'concrete', types: ['INT'] }, default: 20, widget: { type: 'NUMBER', min: 0 } },
        { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['INT'] }, default: 0,
          widget: { type: 'NUMBER', min: 0, max: { formula: 'limit' }, step: 4 } },
      ],
    } } }))
    await app.openDocument({ ...nested, lineage: 'shared-limits', graphs: {
      g0: { ...nested.graphs.g0, nodes: {
        first: { id: 'first', type: '#g1', values: { cap: 20 } },
        second: { id: 'second', type: '#g1', values: { cap: 20 } },
      } }, g1: { ...nested.graphs.g1, nodes: {
        inner: { id: 'inner', type: 'Current', values: { amount: 29, limit: 20 } },
      }, boundary: { body: [{ kind: 'input', id: 'cap',
        binds: { kind: 'port', node: 'inner', port: 'limit' }, promoted: true }] } },
    } }, 'Shared limits')
    const sharedTab = app.activeTab()!
    const sharedOffers = app.scanTabNumberFixes(sharedTab)
    sharedTab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'second', inputId: 'cap', value: 16 } })
    expect(await app.applyProblemFixes(sharedTab, sharedOffers)).toMatchObject({ kind: 'failed', message: 'Could not apply this fix. The workflow changed.' })
    expect(await app.applyProblemFixes(sharedTab, app.scanTabNumberFixes(sharedTab))).toMatchObject({ kind: 'failed' })
    expect(sharedTab.store.doc.graphs.g1!.nodes.inner!.values.amount).toBe(29)
  })

  it.each(['planning', 'preparation'] as const)('rechecks upgrades after background %s without overwriting intervening authority', async (boundary) => {
    loadSchemas(app)
    for (const change of ['document', 'registry', 'rules', 'review'] as const) {
      if (change === 'rules') {
        const backend = app.backends.get()[0]!
        backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: {
          Current: { ...(payload.nodes as Record<string, JsonObject>).Current!, replacements: [] },
        } }))
        expect(app.registerReplacementRule('core', { from: 'Previous', cases: [{
          to: 'Current', inputs: { amount: { kind: 'copy', input: 'oldAmount' } },
        }] })).toEqual([])
      }
      let resume!: () => void
      let started!: () => void
      const gate = new Promise<void>((resolve) => { resume = resolve })
      const planning = new Promise<void>((resolve) => { started = resolve })
      const original = WorkflowViewWorker.prototype.snapshot
      let held = false
      const prepare = app.prepareEditInBackground.bind(app)
      const spy = boundary === 'preparation' ? vi.spyOn(app, 'prepareEditInBackground').mockImplementation(async (...args) => {
        const result = await prepare(...args)
        if (!held && (args[1].command === 'node.replace' || args[1].command === 'batch')) {
          held = true
          started()
          await gate
        }
        return result
      }) : vi.spyOn(WorkflowViewWorker.prototype, 'snapshot').mockImplementation(function (this: typeof WorkflowViewWorker.prototype, key, input, signature, read) {
        const result = original.call(this, key, input, signature, read)
        if (held || !('extraRules' in input)) return result
        held = true
        started()
        return { ...result, completion: gate }
      })
      const opened = app.openDocument({ ...document(), lineage: `pending-${change}` }, 'Pending upgrade')
      await planning
      const tab = app.activeTab()!
      expect(tab.store.doc.graphs.g0!.nodes.first!.type).toBe('Previous')
      if (change === 'document') expect(tab.store.dispatch({ command: 'node.setValue', params: {
        graphId: 'g0', nodeId: 'first', inputId: 'oldAmount', value: 71,
      } }).ok).toBe(true)
      if (change === 'registry') app.backends.get()[0]!.registry.set(buildDinksterRegistry(app.backends.get()[0]!.id, {
        ...payload, nodes: { Current: { ...(payload.nodes as Record<string, JsonObject>).Current!, replacements: [{ from: 'Previous', cases: [{
          to: 'Current', inputs: { amount: { kind: 'constant', value: 83 } },
        }] }] } },
      }))
      if (change === 'rules') expect(app.registerReplacementRule('pack', { from: 'Previous', cases: [{
        to: 'Current', inputs: { amount: { kind: 'constant', value: 83 } },
      }] })).toEqual([])
      if (change === 'review') app.settings.set('execution.reviewUpgrades', true)
      resume()
      await opened
      if (change === 'review') {
        await expect.poll(() => app.problems.get().some((entry) => entry.owner === tab.id && entry.code === 'schema.unresolvedType')).toBe(true)
        expect(tab.store.doc.graphs.g0!.nodes.first!.type).toBe('Previous')
        expect(tab.store.canUndo).toBe(false)
        expect(app.adjustments.adjustmentNotices.get().has(tab.id)).toBe(false)
      } else {
        await expect.poll(() => tab.store.doc.graphs.g0!.nodes.first!.values).toEqual({ amount: change === 'document' ? 71 : 83 })
        expect(tab.store.doc.graphs.g0!.nodes.second!.values).toEqual({ amount: change === 'document' ? 29 : 83 })
        expect(tab.store.undo()).toBe(true)
        expect(tab.store.doc.graphs.g0!.nodes.first!.values).toEqual({ oldAmount: change === 'document' ? 71 : 11 })
        expect(tab.store.doc.graphs.g0!.nodes.second!.values).toEqual({ oldAmount: 29 })
      }
      spy.mockRestore()
      loadSchemas(app)
    }
  })

  it('holds migrations only in opt-in review and applies through the existing command', async () => {
    loadSchemas(app)
    app.settings.set('execution.reviewUpgrades', true)
    const source = document()
    expect((await app.openDocument({ ...source, graphs: { g0: { ...source.graphs.g0, nodes: {
      ...source.graphs.g0.nodes, unrelated: { id: 'unrelated', type: 'StillMissing', values: {} },
    } } } }, 'Review'))).toEqual([])
    const tab = app.activeTab()!
    const missing = () => app.problems.get().filter((problem) => problem.owner === tab.id && problem.code === 'schema.unresolvedType')
      .map((problem) => problem.data?.['nodeType']).sort()
    expect(missing()).toEqual(['Previous', 'StillMissing'])
    expect(tab.store.doc.graphs.g0!.nodes.first!.type).toBe('Previous')
    expect(app.adjustments.adjustmentNotices.get().has(tab.id)).toBe(false)
    const items = app.scanTabReplacements(tab)
    expect(items).toHaveLength(2)
    expect(await app.applyReplacements(tab, items.filter((item) => item.nodeId === 'first'))).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.first!.values).toEqual({ amount: 11 })
    expect(missing()).toEqual(['Previous', 'StillMissing'])
    expect(await app.applyReplacements(tab, app.scanTabReplacements(tab))).toBe(true)
    expect(missing()).toEqual(['StillMissing'])
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.second!.type).toBe('Previous')
    expect(missing()).toEqual(['Previous', 'StillMissing'])
    expect(tab.store.redo()).toBe(true)
    expect(missing()).toEqual(['StillMissing'])
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.first!.type).toBe('Previous')
    expect(missing()).toEqual(['Previous', 'StillMissing'])
    expect(tab.store.canUndo).toBe(false)
  })

  it('takes back every upgrade in one step, keeps later edits, and keeps a node whose upgraded value the user changed', async () => {
    loadSchemas(app)
    const original = document()
    await app.openDocument(original, 'Historical document')
    const tab = app.activeTab()!
    await vi.waitFor(() => expect(app.adjustments.adjustmentNoticeState(tab.id)).toBe('ready'))
    expect(tab.store.dispatch({ command: 'node.move', params: {
      graphId: 'g0', positions: { first: { x: 280, y: 190 } },
    } }).ok).toBe(true)
    expect(app.adjustments.adjustmentNoticeState(tab.id)).toBe('ready')
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    const graph = () => tab.store.doc.graphs.g0!
    expect([graph().nodes.first!.values, graph().nodes.second!.values]).toEqual([{ oldAmount: 11 }, { oldAmount: 29 }])
    expect(graph().links.lost).toEqual(original.graphs.g0.links.lost)
    expect(tab.store.doc.view.graphs.g0!.nodes.first!.position).toEqual({ x: 280, y: 190 })
    expect(app.adjustments.adjustmentNoticeState(tab.id)).toBe('undone')
    // The notice's Undo is one ordinary undo step: undoing it puts both upgrades back at once.
    expect(tab.store.undo()).toBe(true)
    expect([graph().nodes.first!.type, graph().nodes.second!.type]).toEqual(['Current', 'Current'])
    expect(app.adjustments.adjustmentNoticeState(tab.id)).toBe('ready')
    expect(tab.store.dispatch({ command: 'node.setValues', params: {
      graphId: 'g0', nodeId: 'second', values: { amount: 30 },
    } }).ok).toBe(true)
    // The user's own edit of an upgraded value: Undo takes back the other node and keeps this one as edited.
    expect(app.adjustments.adjustmentNoticeState(tab.id)).toBe('ready')
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect([graph().nodes.first!.type, graph().nodes.second!.type]).toEqual(['Previous', 'Current'])
    expect([graph().nodes.first!.values, graph().nodes.second!.values]).toEqual([{ oldAmount: 11 }, { amount: 30 }])
    expect(graph().links.lost).toBeUndefined()
    expect(app.adjustments.adjustmentNoticeState(tab.id)).toBe('undone')
    expect(app.adjustments.adjustmentNotices.get().get(tab.id)!.undone!.kept).toBe(1)
    expect(app.adjustments.redoAdjustments(tab.id)).toBe(true)
    expect([graph().nodes.first!.type, graph().nodes.first!.values]).toEqual(['Current', { amount: 11 }])
    expect(graph().nodes.second!.values).toEqual({ amount: 30 })
    expect(app.adjustments.adjustmentNoticeState(tab.id)).toBe('ready')
  })

  it('puts back a replaced removed choice on its own and keeps the one the user changed since on the same node', async () => {
    const choice = (id: string) => ({ kind: 'choice', id, displayName: id, required: true, shared: [],
      options: [{ key: 'a', rows: [] }, { key: 'b', rows: [] }] })
    loadSchemas(app)
    app.registerSchemas([{ type: 'Picker', displayName: 'Picker', category: 'test', source: 'v3', isOutputNode: false,
      body: [choice('mode'), choice('style')] } as never])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'removed-choices', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, nodes: {
        p: { id: 'p', type: 'Picker', values: {}, dynamic: { mode: { selected: 'gone' }, style: { selected: 'old' } } },
      } } },
      view: { graphs: { g0: { nodes: {} } } },
    }, 'Removed choices')
    const tab = app.activeTab()!
    const dynamic = () => tab.store.doc.graphs.g0!.nodes.p!.dynamic
    await vi.waitFor(() => expect(app.adjustments.adjustmentNoticeState(tab.id)).toBe('ready'))
    expect(dynamic()).toEqual({ mode: { selected: 'a' }, style: { selected: 'a' } })
    expect(app.adjustments.adjustmentNotices.get().get(tab.id)!.adjustments[0]!.details).toEqual([
      'mode: gone was removed; a is used', 'style: old was removed; a is used',
    ])
    expect(tab.store.dispatch({ command: 'dynamic.selectOption', params: {
      graphId: 'g0', nodeId: 'p', construct: 'style', option: 'b',
    } }).ok).toBe(true)
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect(dynamic()).toEqual({ mode: { selected: 'gone' }, style: { selected: 'b' } })
    expect(app.adjustments.adjustmentNotices.get().get(tab.id)!.undone!.kept).toBe(1)
    expect(app.adjustments.redoAdjustments(tab.id)).toBe(true)
    expect(dynamic()).toEqual({ mode: { selected: 'a' }, style: { selected: 'b' } })
    // Once the user changed every adjustment since, Undo puts nothing back and reports both kept.
    expect(tab.store.dispatch({ command: 'dynamic.selectOption', params: {
      graphId: 'g0', nodeId: 'p', construct: 'mode', option: 'b',
    } }).ok).toBe(true)
    const edited = tab.store.doc
    expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    expect(tab.store.doc).toBe(edited)
    expect(app.adjustments.adjustmentNoticeState(tab.id)).toBe('undone')
    expect(app.adjustments.adjustmentNotices.get().get(tab.id)!.undone!.kept).toBe(2)
  })

  it.each(['refused', 'closed', 'replaced', 'later edit', 'accepted'])('publishes the notice only for a batch stored in the open tab: %s', async (completion) => {
    await app.openDocument(document(), 'Historical document')
    const tab = app.activeTab()!
    const dispatch = app.dispatchTo.bind(app)
    const prepare = app.prepareEditInBackground.bind(app)
    let finish!: () => void
    let began!: () => void
    const started = new Promise<void>((resolve) => { began = resolve })
    let delivered!: ReturnType<typeof prepare>
    vi.spyOn(app, 'prepareEditInBackground').mockImplementation(async (owner, invocation, origin) => {
      const prepared = await prepare(owner, invocation, origin)
      // Only the upgrade batch is held; storing start choices on load passes through.
      if (invocation.command !== 'batch') return prepared
      delivered = new Promise((resolve) => {
        finish = () => {
          if (completion === 'refused') resolve({ ok: false, diagnostics: [] })
          else if (!prepared.ok || completion !== 'later edit') resolve(prepared)
          else resolve({ ...prepared, commit: () => {
            const outcome = prepared.commit()
            expect((dispatch(owner, { command: 'node.move', params: { graphId: 'g0', positions: { first: { x: 900, y: 300 } } } }) as CommandOutcome).ok).toBe(true)
            return outcome
          } })
        }
      })
      began()
      return delivered
    })
    loadSchemas(app)
    await started
    expect(app.adjustments.adjustmentNotices.get().has(tab.id)).toBe(false)
    expect(tab.store.doc.graphs.g0!.nodes.first!.type).toBe('Previous')
    if (completion === 'closed') app.closeTab(tab.id)
    if (completion === 'replaced') {
      app.settings.set('execution.reviewUpgrades', true)
      await app.openDocument(document(), 'Replacement')
    }
    await finish()
    await delivered
    await Promise.resolve()
    await Promise.resolve()
    const published = completion === 'accepted' || completion === 'later edit'
    expect(app.adjustments.adjustmentNotices.get().has(tab.id)).toBe(published)
    // A move made after the batch touches nothing it changed, so Undo still takes the batch back.
    if (published) expect(app.adjustments.undoAdjustments(tab.id)).toBe(true)
    if (completion === 'replaced') expect(app.activeTab()!.store.doc.graphs.g0!.nodes.first!.type).toBe('Previous')
  })

})
