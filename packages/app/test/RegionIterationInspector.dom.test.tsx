import { render } from 'solid-js/web'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DinksterValuesClient, ExecutionState, ValuePeekOptions, ValuePeekResult, ValueQuery } from '@dinkster/client'
import { asGraphDefId, asLineageId, asNodeId, registerCatalog, setLocale, type CompileArtifact, type WorkflowDocument } from '@dinkster/core'
import { RegionIterationInspector } from '../src/RegionIterationInspector.js'

let root: HTMLDivElement
let dispose: (() => void) | undefined
beforeEach(() => {
  setLocale('en')
  root = document.createElement('div')
  document.body.append(root)
})
afterEach(() => {
  dispose?.()
  dispose = undefined
  root.remove()
  setLocale('en')
})

const workflow: WorkflowDocument = {
  format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('lineage'), root: asGraphDefId('root'),
  graphs: {
    root: {
      id: asGraphDefId('root'), name: 'Root', links: {}, nets: {}, reroutes: {}, nextOrdinal: 2,
      nodes: { outer: { id: asNodeId('outer'), type: '#body', values: {}, region: { kind: 'map', elementPorts: [] } } },
    },
    body: {
      id: asGraphDefId('body'), name: 'Body', links: {}, nets: {}, reroutes: {}, nextOrdinal: 3,
      nodes: {
        source: { id: asNodeId('source'), type: 'Source', title: 'Renamed source', values: {} },
        sink: { id: asNodeId('sink'), type: 'Sink', values: {} },
      },
    },
  },
  view: { graphs: {} },
} as WorkflowDocument

const execution: ExecutionState = {
  ref: { connection: 'backend', prompt: 'job-7' }, key: 'backend:job-7', status: 'completed',
  artifact: {
    connection: 'backend', prompt: {
      'outer.source': { class_type: 'Source', inputs: {}, outputIds: ['value'] },
      'outer.sink': { class_type: 'Sink', inputs: {} },
    },
    provenance: {
      fromSource: { outer: ['outer'] },
      toSource: { 'outer.source': 'outer.source', 'outer.sink': 'outer.sink' },
    },
  } as unknown as CompileArtifact,
  nodes: {
    'outer[0]/source': { state: 'running', value: 0.375, outputs: { value: { typeId: 'INT', value: 4 } } },
    'outer[0]/sink': { state: 'done' },
    'outer[1]/source': { state: 'cached', outputs: { value: { typeId: 'INT', value: 4 } } },
  },
  regions: { outer: { kind: 'map', binding: 'zip', iterations: 2, finishedIterations: 2 } },
  outputs: {}, artifacts: [], artifactsHydrated: true, previews: {}, activities: [], logs: [], logsDropped: 0,
  errors: [], queuedAt: 1,
} as unknown as ExecutionState

const mount = (peek: DinksterValuesClient['peek'] | undefined, currentExecution = execution): void => {
  dispose = render(() => <RegionIterationInspector
    execution={currentExecution}
    regionOccurrence={{ instancePath: [], node: asNodeId('outer') }}
    document={workflow}
    resolveSchema={(type) => type === 'Sink' ? {
      type, displayName: 'Output sink', category: '', source: 'v3', isOutputNode: false, body: [],
    } : {
      type, displayName: 'Source', category: '', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'value', displayName: 'Result', labelFormula: { formula: '"Selected result"' }, type: { kind: 'concrete', name: 'INT' } }],
    }}
    values={peek === undefined ? undefined : { peek } as DinksterValuesClient}
  />, root)
}

describe('RegionIterationInspector', () => {
  it('shows plain round values without exposing internal identity or reuse details', async () => {
    const peek = vi.fn(async (query: ValueQuery): Promise<ValuePeekResult> => ({
      available: true,
      descriptor: { typeId: 'INT', fingerprint: `${query.nodeId}:value`, value: query.nodeId.includes('[1]') ? 19 : 4 },
      renditions: [],
    }))
    mount(peek)
    await vi.waitFor(() => expect(root.querySelector('.region-iteration-value')?.textContent).toBe('Typewhole numberValue4'))
    expect(root.textContent).not.toMatch(/outer\[|Fingerprint|source:value/)
    expect(root.textContent).toContain('2 observed of 2 iterations')
    expect(root.textContent).toContain('Renamed source')
    expect(root.querySelector('.region-iteration-summary')?.textContent).toBe('Body')
    expect(root.querySelector('[role="combobox"][aria-label="Output"]')?.textContent).toBe('Selected result')
    expect(root.textContent).toContain('Running')
    expect(root.textContent).toContain('Progress: 38%')
    expect(root.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('0.375')

    const iterationSelect = root.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Iteration"]')!
    iterationSelect.click()
    ;[...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((entry) => entry.textContent === 'Iteration 2')!.click()
    await vi.waitFor(() => expect(root.querySelector('.region-iteration-value')?.textContent).toBe('Typewhole numberValue19'))
    expect(root.textContent).not.toMatch(/Cached|coalesced|Executed/)
    expect(peek).toHaveBeenLastCalledWith(
      { jobId: 'job-7', nodeId: 'outer[1]/source', outputId: 'value' },
      { signal: expect.any(AbortSignal) },
    )

    iterationSelect.click()
    ;[...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((entry) => entry.textContent === 'Iteration 1')!.click()
    await vi.waitFor(() => expect(root.textContent).toContain('Renamed source'))
    root.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Node"]')!.click()
    ;[...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((entry) => entry.textContent === 'Output sink')!.click()
    expect(root.textContent).toContain('This body node has no inspectable outputs.')
  })

  it('aborts stale reads and renders structured refusals from the current selection', async () => {
    let resolveOld!: (result: ValuePeekResult) => void
    const peek = vi.fn((query: ValueQuery, _options?: ValuePeekOptions): Promise<ValuePeekResult> => query.nodeId.endsWith('[0]/source')
      ? new Promise((resolve) => { resolveOld = resolve })
      : Promise.resolve({ available: false, reason: 'not-retained', status: 410, error: 'Value is no longer retained' }))
    mount(peek, {
      ...execution,
      nodes: { ...execution.nodes, 'outer[1]/source': { state: 'skipped' }, 'outer[2]/source': { state: 'error' } },
      errors: [{ severity: 'error', origin: 'runtime', code: 'runtime.execution', message: 'division by zero', data: { runtimeId: 'outer[2]/source' } }],
      regions: { outer: { ...execution.regions['outer']!, iterationStates: { 0: 'completed', 1: 'cancelled', 2: 'failed' } } },
    })
    await vi.waitFor(() => expect(peek).toHaveBeenCalledTimes(1))
    const firstSignal = peek.mock.calls[0]![1]?.signal
    root.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Iteration"]')!.click()
    ;[...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((entry) => entry.textContent === 'Iteration 2')!.click()
    expect(firstSignal?.aborted).toBe(true)
    await vi.waitFor(() => expect(root.textContent).toContain('Stopped when iteration 3 failed.'))
    expect(root.textContent).toContain('Cancelled')
    expect(root.textContent).not.toContain('This value is no longer kept.')
    expect(root.textContent).not.toMatch(/Running|Skipped/)
    expect(root.querySelector('.region-iteration-value')).toBeNull()
    resolveOld({ available: true, descriptor: { typeId: 'INT', fingerprint: 'stale', value: 99 }, renditions: [] })
    await Promise.resolve()
    expect(root.textContent).not.toContain('stale')
    root.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Iteration"]')!.click()
    ;[...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((entry) => entry.textContent === 'Iteration 3')!.click()
    await vi.waitFor(() => expect(root.textContent).toContain('division by zero'))
    expect(root.textContent).toContain('Failed')
    expect(root.textContent).not.toContain('This value is no longer kept.')
  })

  it('does not invent a failed sibling for cancellation and keeps retained completed and cached values selectable', async () => {
    mount(async (query: ValueQuery): Promise<ValuePeekResult> => query.nodeId.includes('[1]') || query.nodeId.includes('[2]')
      ? { available: true, descriptor: { typeId: 'INT', fingerprint: query.nodeId, value: query.nodeId.includes('[1]') ? 19 : 7 }, renditions: [] }
      : { available: false, reason: 'not-retained', status: 410, error: 'Value is no longer retained' }, {
      ...execution,
      status: 'cancelled',
      nodes: {
        'outer[0]/source': { state: 'skipped' },
        'outer[1]/source': { state: 'cached', outputs: { value: { typeId: 'INT', value: 19 } } },
        'outer[2]/source': { state: 'done', outputs: { value: { typeId: 'INT', value: 7 } } },
        'outer[3]/source': { state: 'skipped' },
      },
      regions: { outer: { kind: 'repeat', binding: 'zip', iterations: 4, iterationStates: { 0: 'cancelled', 1: 'cancelled', 2: 'cancelled', 3: 'cancelled' } } },
    })
    await vi.waitFor(() => expect(root.textContent).toContain('This iteration was cancelled.'))
    expect(root.textContent).not.toMatch(/failed|no longer kept/i)
    expect(root.querySelector('.region-iteration-value')).toBeNull()

    for (const [index, value] of [[2, 19], [3, 7]]) {
      root.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Iteration"]')!.click()
      ;[...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((entry) => entry.textContent === `Iteration ${index}`)!.click()
      await vi.waitFor(() => expect(root.querySelector('.region-iteration-value')?.textContent).toBe(`Typewhole numberValue${value}`))
      expect(root.textContent).not.toContain('This iteration was cancelled.')
    }
    root.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Iteration"]')!.click()
    ;[...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((entry) => entry.textContent === 'Iteration 4')!.click()
    await vi.waitFor(() => expect(root.textContent).toContain('This iteration was cancelled.'))
    expect(root.textContent).not.toMatch(/failed|no longer kept/i)
    expect(root.querySelector('.region-iteration-value')).toBeNull()
  })

  it('keeps an absent lifecycle total unknown instead of deriving it from observed iterations', () => {
    mount(undefined, {
      ...execution,
      nodes: {
        'outer[0]/source': execution.nodes['outer[0]/source']!,
        'outer[3]/source': execution.nodes['outer[1]/source']!,
      },
      regions: { outer: { kind: 'map', binding: 'zip', iterations: null } },
    })
    expect(root.textContent).toContain('2 iterations observed; total unknown')
    expect(root.textContent).not.toContain('2 observed of 2 iterations')
  })

  it('updates the mounted title and state when the host locale changes', async () => {
    registerCatalog('de-DE', {
      'regionInspector.title': 'Iterationsprufung',
      'regionInspector.state.running': 'Wird ausgefuhrt',
    })
    mount(undefined)
    expect(root.textContent).toContain('Iteration inspection')
    expect(root.textContent).toContain('Running')

    setLocale('de-DE')
    await vi.waitFor(() => expect(root.textContent).toContain('Iterationsprufung'))
    expect(root.textContent).toContain('Wird ausgefuhrt')
  })
})
