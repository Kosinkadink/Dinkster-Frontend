// A workflow loaded with an unresolved node feeding the executed output must
// refuse to queue with an explanation, not the bare compile diagnostics
// (issue #142): the Problems panel keeps saying WHY the run was refused, and
// the per-pass duplicate diagnostics for one node collapse to a single entry.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { asNodeId, type DinksterNodesPayload } from '@dinkster/core'
import { buildDinksterRegistry, type LookupEntry } from '@dinkster/client'
import type { AppState } from '../src/app-state.js'
import { historicalRegistry } from './historical-schemas.js'
import { createWorkflowApp } from './fixtures/workflow-app.js'

;(globalThis as { location?: unknown }).location = { protocol: 'http:', host: 'test' }

const here = dirname(fileURLToPath(import.meta.url))
const workflowText = readFileSync(join(here, 'fixtures/unresolved-output-dependency.json'), 'utf8')
let app: AppState | undefined

afterEach(() => {
  app?.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('queueing a loaded workflow whose output depends on an unresolved node', () => {
  it('refuses with one diagnostic per unresolved node explaining the refusal', async () => {
    app = createWorkflowApp(null)
    const backend = app.backends.get()[0]!
    backend.registry.set(historicalRegistry(backend.id))
    const submit = vi.fn()
    ;(backend.connection as unknown as { submit: unknown }).submit = submit

    expect(await app.importWorkflowFile({
      name: 'unresolved-output-dependency.json',
      text: async () => workflowText,
    })).toBe(true)
    const tab = app.activeTab()!

    // Open-time and refused-queue messages name the missing type and backend.
    const openTime = app.problems.get().filter((problem) => problem.code === 'schema.unresolvedType')
    expect(openTime).toHaveLength(1)
    expect(openTime[0]!.message).toBe(`comfy.Morphology is not installed on ${backend.label}`)

    await app.queue(tab)
    expect(submit).not.toHaveBeenCalled()

    const unknown = app.problems.get().filter((problem) => problem.code === 'compile.schema.unknown')
    expect(unknown).toHaveLength(1)
    expect(unknown[0]!.severity).toBe('error')
    expect(unknown[0]!.message).toBe(`comfy.Morphology is not installed on ${backend.label}`)
    expect(unknown[0]!.anchor?.occurrence).toEqual({ instancePath: [], node: 'n1' })
  })
})

it('requires retained-target validation answers, allows retry, and leaves suggestions and ordinary Run alone', async () => {
  app = createWorkflowApp(null)
  const backend = app.addBackend('/api/packs/install/targets/retained', 'Target', false, 'dinkster', 'temporary')!
  const payload = {
    dinkster: { version: 'test', schemaWire: 2 }, packs: {}, nodes: {
      Picker: { displayName: 'Picker', outputNode: true, body: [
        { kind: 'input', id: 'choice', type: { kind: 'concrete', types: ['COMBO'] }, default: 'kept',
          widget: { type: 'COMBO', options: { lookup: 'pack.options', args: [] } } },
        { kind: 'input', id: 'amount', type: { kind: 'concrete', types: ['FLOAT'] }, default: 1,
          widget: { type: 'NUMBER', max: { lookup: 'pack.limit', args: [] } } },
        { kind: 'input', id: 'text', type: { kind: 'concrete', types: ['STRING'] }, default: 'self-contained',
          widget: { type: 'STRING', completions: [{ items: { lookup: 'pack.suggestions', args: [] } }] } },
      ] },
      Plain: { displayName: 'Plain', outputNode: true, body: [
        { kind: 'input', id: 'source', sent: false, pin: false,
          type: { kind: 'concrete', types: ['FLOAT'] }, default: 3,
          automatic: { lookup: 'pack.limit', args: [] }, widget: { type: 'NUMBER', min: 0 } },
        { kind: 'input', id: 'text', type: { kind: 'concrete', types: ['STRING'] }, default: 'plain',
          widget: { type: 'STRING', completions: [{ items: { lookup: 'pack.suggestions', args: ['source'] } }] } },
      ] },
      Source: { displayName: 'Source', body: [
        { kind: 'output', id: 'value', type: { kind: 'concrete', types: ['FLOAT'] } },
      ] },
    },
  } satisfies DinksterNodesPayload
  backend.registry.set(buildDinksterRegistry(backend.id, payload))
  app.backends.get()[0]!.registry.set(buildDinksterRegistry(app.backends.get()[0]!.id, payload))
  expect(await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'lookup-run', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Root', nodes: {
      n0: { id: 'n0', type: 'Picker', values: { choice: 'kept', amount: 1 } },
      n1: { id: 'n1', type: 'Plain', values: {} },
      n2: { id: 'n2', type: 'Source', values: {} },
    }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 3 } }, view: { graphs: {} },
  }, 'Lookup Run')).toEqual([])
  const tab = app.activeTab()!
  app.setTabTarget(tab.id, backend.id)
  vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
  backend.supervisor.set({ protocol: 1, role: 'home', state: 'ready', instance: 'retained', homeId: 'home',
    selectionEpoch: 1, open: { root: '/retained', engine: 'main', installationId: 'environment' } })
  const project = { id: 'film', uid: 'film-uid', name: 'Film', root: '/retained',
    generation: backend.connection.principalGeneration.get(), preparationInstance: 'retained',
    destination: { homeId: 'home', selection: '1', principalId: 'person', ownerId: 'person', environmentId: 'environment', snapshot: '1' } }
  app.machines.bind(tab, backend, project)
  let answer: LookupEntry | undefined = { state: 'unavailable', reason: 'failed' }
  vi.spyOn(backend.lookups, 'entry').mockImplementation(call => call.function === 'pack.suggestions' ? undefined
    : answer?.state === 'ready' ? { state: 'ready', answer: call.function === 'pack.options' ? ['kept'] : 2 } : answer)
  const submit = vi.spyOn(backend.connection, 'submit').mockResolvedValue({ ok: false, diagnostics: [] })
  const source = { kind: 'input', id: 'source', sent: false, pin: false,
    type: { kind: 'concrete', types: ['FLOAT'] }, default: 3,
    automatic: { lookup: 'pack.limit', args: [] }, widget: { type: 'NUMBER', min: 0 } } as const
  const amount = payload.nodes.Picker.body[1]!
  for (const body of [payload.nodes.Picker.body,
    [source, { ...amount, widget: { type: 'NUMBER', max: { formula: 'source * 2' } } }],
    [source, { ...amount, automatic: { formula: 'source * 2' }, widget: { type: 'NUMBER', min: 0 } }],
  ]) {
    backend.registry.set(buildDinksterRegistry(backend.id, { ...payload,
      nodes: { ...payload.nodes, Picker: { ...payload.nodes.Picker, body } } }))
    expect(backend.registry.get()!.resolve('Picker')).toBeDefined()
    for (const values of [{ choice: 'kept', amount: 1 }, {}]) {
      expect(tab.store.dispatch({ command: 'node.setValues', params: { graphId: 'g0', nodeId: 'n0', values,
        unset: Object.keys(values).length ? [] : ['choice', 'amount'],
      } }).ok).toBe(true)
      // A fixed automatic value does not consume its formula's lookup.
      if ('automatic' in body.at(-1)! && Object.keys(values).length) {
        answer = { state: 'unavailable', reason: 'failed' }
        await app.queue(tab)
        expect(submit).toHaveBeenCalledTimes(1)
        expect(submit.mock.calls[0]![0].prompt.n0!.inputs).toEqual({ amount: 1 })
        submit.mockClear()
        continue
      }
      for (answer of [undefined, { state: 'unavailable', reason: 'failed' }, { state: 'loading' },
        { state: 'loading', answer: 2 }, { state: 'stale', answer: 2, reason: 'failed' },
        { state: 'paused' }] satisfies (LookupEntry | undefined)[]) {
        await app.queue(tab)
        expect(submit).not.toHaveBeenCalled()
        expect(app.problems.get()).toContainEqual(expect.objectContaining({ code: 'submit.lookupRequired', severity: 'error',
          message: expect.stringContaining('Retry the lookup') }))
      }
    }
    answer = { state: 'ready', answer: null }
    await app.queue(tab)
    expect(submit).toHaveBeenCalledTimes(1)
    submit.mockClear()
  }
  const runtimeSource = { ...source, automatic: { lookup: 'pack.limit', args: ['arg'] } }
  for (const required of [true, false]) {
    for (const automatic of [true, false]) {
      const value = automatic
        ? { ...amount, automatic: { formula: 'source * 2' }, widget: { type: 'NUMBER', min: 0 } }
        : { ...amount, widget: { type: 'NUMBER', [required ? 'max' : 'unit']: { formula: 'source * 2' } } }
      if (!required && automatic) continue
      backend.registry.set(buildDinksterRegistry(backend.id, { ...payload, nodes: { ...payload.nodes,
        Picker: { ...payload.nodes.Picker, body: [{ ...amount, id: 'arg' }, runtimeSource, value] },
      } }))
      expect(tab.store.dispatch({ command: 'link.connect', params: { graphId: 'g0',
        from: { node: 'n2', port: 'value' }, to: { node: 'n0', port: 'arg' },
      } }).ok).toBe(true)
      for (const values of [{ amount: 9 }, {}]) {
        expect(tab.store.dispatch({ command: 'node.setValues', params: { graphId: 'g0', nodeId: 'n0', values,
          unset: Object.keys(values).length ? [] : ['amount'],
        } }).ok).toBe(true)
        for (answer of [{ state: 'unavailable', reason: 'failed' }, { state: 'ready', answer: 2 }] satisfies LookupEntry[]) {
          await app.queue(tab)
          // A runtime argument cannot be repaired by retrying an editor lookup.
          if (required && !(automatic && Object.keys(values).length)) {
            expect(submit).not.toHaveBeenCalled()
            expect(app.problems.get()).toContainEqual(expect.objectContaining({ code: 'submit.lookupRequired' }))
          } else expect(submit).toHaveBeenCalledTimes(1)
          submit.mockClear()
        }
      }
      const linkId = Object.keys(tab.store.doc.graphs.g0!.links)[0]!
      expect(tab.store.dispatch({ command: 'link.disconnect', params: { graphId: 'g0', linkId } }).ok).toBe(true)
    }
  }
  backend.registry.set(buildDinksterRegistry(backend.id, payload))
  answer = { state: 'ready', answer: null }
  await app.queue(tab)
  expect(submit).toHaveBeenCalledTimes(1)
  expect(submit.mock.calls[0]![0].prompt.n0!.inputs).toMatchObject({ choice: 'kept', amount: 1 })
  answer = { state: 'unavailable', reason: 'failed' }
  await app.queue(tab, { kind: 'partial', targets: [{ instancePath: [], node: asNodeId('n1') }] })
  expect(submit).toHaveBeenCalledTimes(2)
  const { preparationInstance: _preparationInstance, ...ordinary } = project
  app.machines.bind(tab, backend, ordinary)
  await app.queue(tab)
  expect(submit).toHaveBeenCalledTimes(3)
})
