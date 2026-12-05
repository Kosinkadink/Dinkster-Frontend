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
    resolveSchema={(type) => type === 'Sink' ? { displayName: 'Output sink' } : undefined}
    values={peek === undefined ? undefined : { peek } as DinksterValuesClient}
  />, root)
}

describe('RegionIterationInspector', () => {
  it('shows round values without runtime identities or fingerprints and preserves absent-output states', async () => {
    const runtimeOuter = 'n1-window-2f0edea2-854d-45ad-b422-64c9c21cfc6d'
    const runtimeSource = 'n0-window-2f0edea2-854d-45ad-b422-64c9c21cfc6d'
    const fingerprint = 'deadbeef0123456789012345678901234567890123'
    const peek = vi.fn(async (query: ValueQuery): Promise<ValuePeekResult> => ({
      available: true,
      descriptor: { typeId: 'INT', fingerprint, value: query.nodeId.includes('[0]') ? '0' : '4738922659102268481' },
      renditions: [],
    }))
    mount(peek, {
      ...execution,
      artifact: {
        ...execution.artifact!,
        prompt: { [`${runtimeOuter}.${runtimeSource}`]: execution.artifact!.prompt['outer.source'] },
        provenance: {
          fromSource: { outer: [runtimeOuter] },
          toSource: { [`${runtimeOuter}.${runtimeSource}`]: 'outer.source', [`${runtimeOuter}.sink`]: 'outer.sink' },
        },
      } as unknown as CompileArtifact,
      regions: { [runtimeOuter]: { kind: 'repeat', binding: 'zip', iterations: 2, finishedIterations: 2 } },
      nodes: {
        [`${runtimeOuter}[0]/${runtimeSource}`]: execution.nodes['outer[0]/source']!,
        [`${runtimeOuter}[0]/sink`]: execution.nodes['outer[0]/sink']!,
        [`${runtimeOuter}[1]/${runtimeSource}`]: execution.nodes['outer[1]/source']!,
      },
    })
    await vi.waitFor(() => expect(root.querySelector('[data-state="available"]')?.textContent).toContain('Value0'))
    expect(root.textContent).toContain('whole number')
    expect(root.textContent).toContain('Body')
    expect(root.textContent).not.toMatch(/window-|[0-9a-f]{8}-[0-9a-f-]{27}|fingerprint/i)
    expect(root.textContent).not.toContain(fingerprint)
    expect(root.textContent).toContain('2 observed of 2 iterations')
    expect(root.textContent).toContain('Renamed source')
    expect(root.textContent).toContain('Running')
    expect(root.textContent).toContain('Progress: 38%')
    expect(root.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('0.375')

    const iterationSelect = root.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Round"]')!
    iterationSelect.click()
    ;[...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((entry) => entry.textContent === 'Round 2 of 2')!.click()
    await vi.waitFor(() => expect(root.textContent).toContain('4738922659102268481'))
    expect(root.textContent).toContain('Completed')
    expect(root.textContent).not.toMatch(/window-|fingerprint|cached|coalesced/i)
    expect(root.textContent).not.toContain(fingerprint)
    expect(iterationSelect.getAttribute('aria-expanded')).toBe('false')
    expect(peek).toHaveBeenLastCalledWith(
      { jobId: 'job-7', nodeId: `${runtimeOuter}[1]/${runtimeSource}`, outputId: 'value' },
      { signal: expect.any(AbortSignal) },
    )

    iterationSelect.click()
    ;[...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((entry) => entry.textContent === 'Round 1 of 2')!.click()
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
    mount(peek)
    await vi.waitFor(() => expect(peek).toHaveBeenCalledTimes(1))
    const firstSignal = peek.mock.calls[0]![1]?.signal
    root.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Round"]')!.click()
    ;[...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')].find((entry) => entry.textContent === 'Round 2 of 2')!.click()
    expect(firstSignal?.aborted).toBe(true)
    await vi.waitFor(() => expect(root.textContent).toContain('Value is no longer retained'))
    resolveOld({ available: true, descriptor: { typeId: 'INT', fingerprint: 'stale', value: 99 }, renditions: [] })
    await Promise.resolve()
    expect(root.textContent).not.toContain('stale')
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
