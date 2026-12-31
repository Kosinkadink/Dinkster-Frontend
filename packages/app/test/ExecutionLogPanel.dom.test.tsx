// @vitest-environment happy-dom

import { asConnectionId, asLineageId, asPromptId, diag, DinksterNormalizer, type CompileArtifact } from '@dinkster/core'
import { registerCatalog, setLocale } from '@dinkster/core'
import { DinksterConnection, ExecutionStore, type ExecutionState } from '@dinkster/client'
import { render } from 'solid-js/web'
import { createSignal } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExecutionLogPanel, executionLogRows } from '../src/ExecutionLogPanel.js'
import { executionMessages } from '../src/execution-log.js'
import { LogPanel } from '../src/LogPanel.js'

describe('Log scope', () => {
  it('recovers only the current project and workflow journal with an empty live store', async () => {
    const id = asConnectionId('local')
    const clientId = 'project-a:local'
    const connection = new DinksterConnection({ id, clientId, baseUrl: '' })
    vi.spyOn(connection.api.identity, 'authority').mockResolvedValue({
      principalId: 'local', local: true, grants: { local: ['history:read'] }, sessionId: null,
    })
    const run = {
      jobId: 'job', jobRef: 'saved', runId: 'saved', scope: 'local', clientId, workflowName: 'Portrait',
      state: 'completed' as const, submittedAt: 1, finishedAt: 2, executed: 1, cached: 0, skipped: 0, priority: 0,
      sourceDocument: 'original',
    }
    vi.spyOn(connection, 'listHistory').mockResolvedValue({ records: [
      { ...run, jobRef: 'foreign', clientId: 'project-b:local', submittedAt: 5 },
      { ...run, jobRef: 'other', sourceDocument: 'duplicate', submittedAt: 3 }, run,
    ] })
    vi.spyOn(connection, 'fetchAssetText').mockImplementation(async digest => JSON.stringify({ lineage: digest }))
    vi.spyOn(connection, 'fetchRunJournal').mockImplementation(async jobRef => ({
      latestSeq: 2, coalescedBelow: 0, records: [{ name: 'log', seq: 2, payload: {
        type: 'node_event', event: 'log', jobId: 'job', jobRef, clientId, seq: 2,
        data: { level: 'warning', message: `Warning from ${jobRef}`, ts: 1.5 },
      } }],
    }))
    const [lineage, changeWorkflow] = createSignal('original')
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ExecutionLogPanel active={() => undefined} executions={() => []}
      nodeTitle={(_entry, node) => node} historySource={() => ({ connection, id, clientId, lineage: lineage() })} />, root)
    await vi.waitFor(() => expect(root.textContent).toContain('Warning from saved'))
    changeWorkflow('duplicate')
    expect(root.textContent).not.toContain('Warning from saved')
    await vi.waitFor(() => expect(root.textContent).toContain('Warning from other'))
    dispose()
  })

  it('defaults to App without a run and switches to the requested run from a node badge', async () => {
    const [active, setActive] = createSignal<ExecutionState>()
    const [appRequest, setAppRequest] = createSignal<number>()
    const [request, setRequest] = createSignal<{ runtimeNodeIds: readonly string[]; token: number }>()
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <LogPanel
      active={active}
      appScopeRequest={appRequest}
      executions={() => active() ? [active()!] : []}
      nodeTitle={(_run, id) => id}
      filterRequest={request}
      entries={() => [{ timestamp: 1_000, severity: 'info', source: 'App', message: 'Connected to backend' }]}
      onClear={() => undefined}
    />, root)
    await flush()
    expect(root.textContent).toContain('Connected to backend')
    expect(productSelect(root, 'log-scope').dataset['selectedId']).toBe('app')
    await chooseProductOption(root, 'log-scope', 'run')
    expect(root.querySelector('[data-testid="execution-log-run-select"]')).toBeNull()
    expect(root.querySelector('[data-testid="execution-log-empty"]')?.textContent).toContain('No runs yet')
    expect(root.querySelector('[data-testid="execution-log-node-select"]')).toBeNull()
    expect(root.querySelector('[data-testid="execution-log-panel"] [role="group"]')).toBeNull()
    setActive(populated())
    setRequest({ runtimeNodeIds: ['sampler'], token: 1 })
    await flush()
    expect(productSelect(root, 'log-scope').dataset['selectedId']).toBe('run')
    expect(rowsOf(root).map((row) => row.querySelector('.dinkster-log-message')?.textContent))
      .toEqual(['loading checkpoint', 'ErrorCUDA out of memory'])
    expect(root.querySelector('[data-testid="logs-panel"]')?.parentElement?.hidden).toBe(true)
    setAppRequest(1)
    await flush()
    expect(productSelect(root, 'log-scope').dataset['selectedId']).toBe('app')
    expect(root.querySelector('[data-testid="logs-panel"]')?.parentElement?.hidden).toBe(false)
    expect(root.querySelector('[data-testid="execution-log-panel"]')?.parentElement?.hidden).toBe(true)
    await chooseProductOption(root, 'log-scope', 'run')
    expect(rowsOf(root).map((row) => row.querySelector('.dinkster-log-message')?.textContent))
      .toEqual(['loading checkpoint', 'ErrorCUDA out of memory'])
    setAppRequest(2)
    await flush()
    expect(productSelect(root, 'log-scope').dataset['selectedId']).toBe('app')
    setActive({ ...populated(), logs: [...populated().logs] })
    await flush()
    expect(productSelect(root, 'log-scope').dataset['selectedId']).toBe('app')
    setActive(entry({ key: 'c0:run-2', ref: { connection: asConnectionId('c0'), prompt: asPromptId('run-2') },
      logs: [{ level: 'info', message: 'second run selected in Runs', timestamp: 6_000, seq: 1 }] }))
    await flush()
    expect(productSelect(root, 'log-scope').dataset['selectedId']).toBe('run')
    expect(rowsOf(root).map((row) => row.querySelector('.dinkster-log-message')?.textContent))
      .toEqual(['second run selected in Runs'])
    dispose()
  })
})

const entry = (over: Partial<ExecutionState> = {}): ExecutionState => ({
  ref: { connection: asConnectionId('c0'), prompt: asPromptId('run-1') },
  key: 'c0:run-1',
  artifact: {
    snapshot: { lineage: asLineageId('lineage-1') },
    scope: { kind: 'full' },
    prompt: {},
  } as unknown as CompileArtifact,
  status: 'running',
  nodes: {},
  regions: {},
  outputs: {},
  artifacts: [],
  artifactsHydrated: false,
  previews: {},
  activities: [],
  errors: [],
  logs: [],
  logsDropped: 0,
  queuedAt: 1_000,
  ...over,
} as unknown as ExecutionState)

const populated = (): ExecutionState => entry({
  status: 'error',
  endedAt: 5_000,
  logs: [
    { level: 'info', message: 'loading checkpoint', timestamp: 2_000, runtimeNodeId: 'sampler', seq: 1 },
    { level: 'warning', message: 'low vram', timestamp: 3_000, origin: 'logging', seq: 2 },
    { level: 'info', message: 'decoding latents', timestamp: 4_000, runtimeNodeId: 'decoder', seq: 3 },
  ],
  errors: [
    diag('error', 'runtime', 'runtime.OOM', 'CUDA out of memory', { data: { runtimeId: 'sampler' } }),
  ],
})

function mount(props: {
  executions?: () => readonly ExecutionState[]
  active?: () => ExecutionState | undefined
  onFocusNode?: (execution: ExecutionState, id: string) => void
  onShowProjects?: () => void
  filterRequest?: () => { readonly runtimeNodeIds: readonly string[]; readonly token: number } | undefined
  onFilterApplied?: (token: number) => void
}): HTMLElement {
  const active = props.active ?? (() => undefined)
  const root = document.createElement('div')
  document.body.append(root)
  render(() => (
    <ExecutionLogPanel
      executions={props.executions ?? (() => active() === undefined ? [] : [active()!])}
      active={active}
      nodeTitle={(_execution, id) => `Title of ${id}`}
      {...(props.onFocusNode !== undefined ? { onFocusNode: props.onFocusNode } : {})}
      {...(props.onShowProjects !== undefined ? { onShowProjects: props.onShowProjects } : {})}
      {...(props.filterRequest !== undefined ? { filterRequest: props.filterRequest } : {})}
      {...(props.onFilterApplied !== undefined ? { onFilterApplied: props.onFilterApplied } : {})}
    />
  ), root)
  return root
}

const rowsOf = (root: HTMLElement): HTMLElement[] =>
  [...root.querySelectorAll<HTMLElement>('[data-testid="execution-log-row"]')]

const flush = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
}

const productSelect = (root: HTMLElement, testId: string): HTMLButtonElement =>
  root.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!

const chooseProductOption = async (root: HTMLElement, testId: string, optionId: string): Promise<void> => {
  productSelect(root, testId).click()
  await flush()
  document.querySelector<HTMLElement>(`[role="option"][data-option-id="${optionId}"]`)!.click()
  await flush()
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  })
})

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  setLocale('en')
})

describe('executionLogRows', () => {
  it('replaces each operation with its own result at completion time, including after replay', () => {
    const store = new ExecutionStore()
    const connection = asConnectionId('local')
    const ref = { connection, prompt: asPromptId('job') }
    const normalizer = new DinksterNormalizer(connection)
    const send = (seq: number, data: Record<string, unknown>, event = 'log') => {
      for (const item of normalizer.normalize({ type: 'node_event', jobId: 'job', nodeId: 'node', event, seq, data })) store.apply(item)
    }
    const sample = { level: 'info', operationId: 's', operationKind: 'sampling', operationState: 'running', message: 'Start', ts: 10 }
    const load = { ...sample, operationId: 'l', operationKind: 'loading' }
    send(1, sample)
    send(2, load)
    send(3, { step: 3, total: 8, text: 'Sampling' }, 'progress')
    const current = () => store.get(ref)!
    expect(executionMessages(current()).logs.map((line) => line.message)).toEqual(['Sampling, step 3 of 8', 'Start'])
    expect(executionLogRows(current())).toHaveLength(2)
    expect(executionLogRows({ ...current(), status: 'cancelled', endedAt: 42_000 }).map((row) => row.message))
      .toEqual(['Stopped at step 3 of 8', 'Start (no completion reported)'])
    send(4, { ...sample, level: 'warning', message: 'Check', ts: 12 })
    send(5, { ...load, message: 'Loaded', operationState: 'completed', ts: 16 })
    send(7, { ...sample, message: '8 steps, 37s', operationState: 'completed', ts: 47 })
    send(1, sample)
    send(6, { step: 8, total: 8 }, 'progress')
    send(8, { ...sample, operationId: 'retry', ts: 50 })
    expect(executionLogRows(current()).map((row) => [row.message, row.timestamp])).toEqual([
      ['8 steps, 37s', 47_000], ['Loaded', 16_000], ['Check', 12_000], ['Start', 50_000],
    ])
    send(9, { step: 1, total: 5, text: 'Retry' }, 'progress')
    send(6, { step: 8, total: 8 }, 'progress')
    expect(executionLogRows(current()).at(-1)?.progress).toMatchObject({ step: 1, total: 5 })
    send(10, { ...sample, operationId: 'newer', ts: 51 })
    send(11, { step: 2, total: 6, text: 'Sampling' }, 'progress')
    send(12, { ...sample, operationId: 'retry', operationState: 'completed', message: 'Done', ts: 52 })
    expect(executionMessages(current()).logs.slice(-2).map((line) => line.message)).toEqual(['Done', 'Sampling, step 2 of 6'])
    expect(executionLogRows(current()).at(-1)?.progress).toMatchObject({ step: 2, total: 6 })
  })

  it('keeps thirty wire console rewrites in one literal ordinary row without consuming more records', async () => {
    const store = new ExecutionStore()
    const connection = asConnectionId('console')
    const ref = { connection, prompt: asPromptId('console-run') }
    const normalizer = new DinksterNormalizer(connection)
    const [active, setActive] = createSignal<ExecutionState>()
    const send = (seq: number, message: string, data: Record<string, unknown> = {}) => {
      for (const event of normalizer.normalize({ type: 'node_event', jobId: 'console-run', runId: 'run',
        nodeId: 'sampler', event: 'log', seq, data: { level: 'info', origin: 'stderr', ts: seq, message, ...data } })) store.apply(event)
    }
    send(2, '0% |   |', { rewriteId: 'console-line' })
    setActive(store.get(ref))
    const root = mount({ active })
    await flush()
    const row = rowsOf(root)[0]!
    const time = row.querySelector('time')!.textContent
    send(3, 'a later ordinary line')
    for (let index = 1; index < 30; index++) send(index + 3, `${index}% |#  | <raw>`, { rewriteId: 'console-line' })
    send(9, 'stale replay', { rewriteId: 'console-line' })
    setActive(store.get(ref))
    await flush()
    expect(rowsOf(root)).toHaveLength(2)
    expect(rowsOf(root)[0]).toBe(row)
    expect(row.querySelector('.execution-log-console')?.textContent).toBe('29% |#  | <raw>')
    expect(row.querySelector('time')!.textContent).toBe(time)
    expect(row.dataset['level']).toBe('info')
    expect(root.querySelector('[role="progressbar"]')).toBeNull()
    expect(store.get(ref)!.logsDropped).toBe(0)
    send(33, 'other stream', { rewriteId: 'console-line', origin: 'stdout' })
    expect(store.get(ref)!.logs).toHaveLength(3)
    for (let seq = 34; seq < 2034; seq++) send(seq, `ordinary ${seq}`)
    const dropped = store.get(ref)!.logsDropped
    send(2034, 'evicted rewrite must stay discarded', { rewriteId: 'console-line' })
    expect(store.get(ref)!.logs).toHaveLength(2000)
    expect(store.get(ref)!.logsDropped).toBe(dropped)
    expect(store.get(ref)!.logs.some((log) => log.message === 'evicted rewrite must stay discarded')).toBe(false)
  })

  it('orders progress between same-millisecond logs and diagnostics at run end', () => {
    const rows = executionLogRows(entry({
      endedAt: 2_500,
      logs: [
        { level: 'info', message: 'early', timestamp: 2_000, seq: 1 },
        { level: 'info', message: 'after progress', timestamp: 2_000, seq: 2 },
        { level: 'info', message: 'late', timestamp: 3_000, seq: 3 },
      ],
      progressReports: { sampler: { step: 3, total: 7, startedAt: 2_000, updatedAt: 2_100, afterLogSeq: 1 } },
      errors: [diag('error', 'runtime', 'runtime.X', 'failed')],
    }))
    expect(rows.map((row) => row.source === 'progress' ? 'progress' : row.message)).toEqual(['early', 'progress', 'after progress', 'failed', 'late'])
  })
})

describe('ExecutionLogPanel', () => {
  it('offers Projects for an installation mismatch, not for an ordinary run error', async () => {
    const normalizer = new DinksterNormalizer(asConnectionId('c0'))
    const [active, setActive] = createSignal<ExecutionState>()
    const onShowProjects = vi.fn()
    const root = mount({ active, onShowProjects })
    for (const kind of ['project-environment', 'internal']) {
      const store = new ExecutionStore()
      for (const event of normalizer.normalize({ type: 'job_state', jobId: 'run-1',
        state: 'failed', error: { kind, message: 'Project "Portrait" runs on another installation. Open it from Projects to run it there.' },
      })) store.apply(event)
      setActive(store.get({ connection: asConnectionId('c0'), prompt: asPromptId('run-1') }))
      await flush()
      const button = [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Projects')
      if (kind === 'project-environment') {
        expect(root.textContent).toContain('Project "Portrait" runs on another installation.')
        expect(button).toBeDefined()
        button!.click()
        expect(onShowProjects).toHaveBeenCalledOnce()
      } else expect(button).toBeUndefined()
    }
  })

  it('updates one progress line at its original position and settles it on success or stopping', async () => {
    const [active, setActive] = createSignal(entry({
      nodes: { sampler: { state: 'running' } },
      progressReports: { sampler: { step: 4, total: 13, text: 'Sampling', startedAt: 1000, updatedAt: 2000, initialStep: 1 } },
      logs: [{ level: 'info', message: 'A later message', timestamp: 2500, seq: 1 }],
    }))
    const root = mount({ active })
    await flush()
    expect(rowsOf(root)).toHaveLength(2)
    expect(rowsOf(root)[0]!.textContent).toContain('Sampling, step 4 of 13')
    expect(rowsOf(root)[0]!.textContent).toContain('3.0 steps per s')
    expect(rowsOf(root)[0]!.textContent).toContain('about 3s left')
    expect(rowsOf(root)[1]!.textContent).toContain('A later message')
    const progressRow = rowsOf(root)[0]
    setActive({ ...active(), progressReports: {
      sampler: { step: 4, total: 0, text: 'Loading', startedAt: 1000, updatedAt: 2000 },
    } })
    await flush()
    expect(rowsOf(root)[0]!.querySelector('.dinkster-log-message')!.textContent!.match(/Loading/g)).toHaveLength(1)
    expect(rowsOf(root)[0]!.textContent).not.toContain('left')
    expect(root.querySelector('[role="progressbar"]')).toBeNull()
    setActive({ ...active(), progressReports: {
      sampler: { step: 1, total: 8, startedAt: 1000, updatedAt: 1000, initialStep: 1 },
    } })
    await flush()
    expect(rowsOf(root)[0]!.textContent).not.toContain('left')
    setActive({ ...active(), progressReports: {
      sampler: { step: 7, total: 13, startedAt: 1000, updatedAt: 8000, initialStep: 1 },
    } })
    await flush()
    expect(rowsOf(root)).toHaveLength(2)
    expect(rowsOf(root)[0]).toBe(progressRow)
    expect(rowsOf(root)[0]!.textContent).toContain('Step 7 of 13')
    expect(rowsOf(root)[0]!.textContent).toContain('1.2 s per step')
    expect(rowsOf(root)[0]!.textContent).toContain('about 7s left')
    expect(rowsOf(root)[0]!.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe(String(7 / 13))
    root.querySelector<HTMLButtonElement>('[data-testid="execution-log-level-warning"]')!.click()
    await flush()
    expect(rowsOf(root)).toHaveLength(0)
    root.querySelector<HTMLButtonElement>('[data-testid="execution-log-level-all"]')!.click()
    setActive({ ...active(), nodes: { sampler: { state: 'done' } }, progressReports: {
      sampler: { step: 13, total: 13, text: 'Final', startedAt: 1000, updatedAt: 11000, endedAt: 12000 },
    } })
    await flush()
    expect(rowsOf(root)[0]!.textContent).toContain('13 steps, 11s')
    expect(rowsOf(root)[0]!.textContent).not.toContain('left')
    expect(rowsOf(root)[0]!.textContent).not.toContain('Final')
    expect(root.querySelector('[role="progressbar"]')).toBeNull()
    setActive({ ...active(), status: 'cancelled', endedAt: 7000, nodes: { sampler: { state: 'skipped' } }, progressReports: {
      sampler: { step: 5, total: 13, text: 'Waiting', startedAt: 1000, updatedAt: 6000 },
      decoder: { text: 'Decoding', startedAt: 3000, updatedAt: 5000 },
    } })
    await flush()
    expect(rowsOf(root)[0]!.textContent).toContain('Stopped at step 5 of 13')
    expect(rowsOf(root)[0]!.textContent).not.toContain('left')
    expect(rowsOf(root)[0]!.textContent).not.toContain('Waiting')
    expect(rowsOf(root)[2]!.textContent).toContain('Stopped at step 0')
    expect(root.querySelector('[role="progressbar"]')).toBeNull()
  })

  it('updates mounted chrome without changing selected execution, filters, rows, or raw values', async () => {
    registerCatalog('de-DE', {
      'executionLog.action.jumpLatest': '[Zum neuesten Eintrag]',
      'executionLog.aria.contents': '[Ausfuhrungsprotokoll]',
      'executionLog.aria.levelFilters': '[Stufenfilter]',
      'executionLog.aria.records': '[Protokolleintrage]',
      'executionLog.field.node': '[Knoten]',
      'executionLog.field.run': '[Lauf]',
      'executionLog.level.error': '[FEHLER]',
      'executionLog.level.info': '[INFO]',
      'executionLog.level.warning': '[WARNUNG]',
      'executionLog.notice.discarded': '{count, plural, one {[# ALTER EINTRAG]} other {[# ALTE EINTRAGE]}}',
      'executionLog.option.allNodes': '[Alle Knoten]',
      'executionLog.option.current': '[Aktuell]',
      'executionLog.run.label': '[{prompt} :: {status}]',
      'executionLog.run.suffix': ' :: {status}',
      'executionLog.status.error': '[STATUS-FEHLER]',
      'executionLog.title.showNode': '[Knoten {id} auf Leinwand zeigen]',
      'raw diagnostic Nachricht': '[UBERSETZTE DIAGNOSE]',
      'raw log Nachricht': '[UBERSETZTER PROTOKOLLEINTRAG]',
      stdout: '[AUSGABE]',
      'Title of sampler': '[UBERSETZTER KNOTEN]',
    })
    const pinned = populated()
    const selected = entry({
      key: 'c0:raw-prompt-INK',
      ref: { connection: asConnectionId('c0'), prompt: asPromptId('raw-prompt-INK') },
      workflowName: 'Portrait fix',
      status: 'error',
      logsDropped: 2,
      logs: [
        { level: 'info', message: 'raw log Nachricht', timestamp: 2_000, runtimeNodeId: 'sampler', origin: 'stdout', seq: 1 },
        { level: 'warning', message: 'raw warning Nachricht', timestamp: 3_000, runtimeNodeId: 'decoder', seq: 2 },
      ],
      errors: [diag('error', 'runtime', 'runtime.raw', 'raw diagnostic Nachricht', { data: { runtimeId: 'sampler' } })],
    })
    const onFocusNode = vi.fn()
    const root = mount({ executions: () => [pinned, selected], active: () => pinned, onFocusNode })
    await flush()
    const panel = root.querySelector('[data-testid="execution-log-panel"]')
    const runSelect = productSelect(root, 'execution-log-run-select')
    await chooseProductOption(root, 'execution-log-run-select', selected.key)
    const nodeSelect = productSelect(root, 'execution-log-node-select')
    await chooseProductOption(root, 'execution-log-node-select', 'sampler')
    root.querySelector<HTMLButtonElement>('[data-testid="execution-log-level-error"]')!.click()
    await flush()
    const rows = rowsOf(root)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.textContent).toContain('raw diagnostic Nachricht')

    const list = root.querySelector<HTMLElement>('[data-testid="execution-log-list"]')!
    Object.defineProperties(list, {
      clientHeight: { configurable: true, value: 100 },
      scrollHeight: { configurable: true, value: 600 },
    })
    list.scrollTop = 0
    list.dispatchEvent(new Event('scroll'))
    list.dispatchEvent(new Event('scroll'))
    await flush()
    expect(root.querySelector('[data-testid="execution-log-resume"]')).not.toBeNull()

    setLocale('de-DE')
    await flush()

    expect(root.querySelector('[data-testid="execution-log-panel"]')).toBe(panel)
    expect(runSelect.dataset['selectedId']).toBe(selected.key)
    expect(nodeSelect.dataset['selectedId']).toBe('sampler')
    expect(root.querySelector('[data-testid="execution-log-level-error"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(rowsOf(root)).toHaveLength(rows.length)
    rowsOf(root).forEach((row, index) => expect(row).toBe(rows[index]))
    expect(runSelect.getAttribute('aria-label')).toBe('[Lauf]')
    expect(nodeSelect.getAttribute('aria-label')).toBe('[Knoten]')
    expect(root.querySelector('[data-testid="execution-log-panel"]')?.getAttribute('aria-label')).toBe('[Ausfuhrungsprotokoll]')
    expect(root.querySelector('[data-testid="execution-log-list"]')?.getAttribute('aria-label')).toBe('[Protokolleintrage]')
    expect(root.querySelector('[data-testid="execution-log-resume"]')?.textContent).toContain('[Zum neuesten Eintrag]')
    expect(root.querySelector('[data-testid="execution-log-truncated"]')?.textContent).toBe('[2 ALTE EINTRAGE]')
    expect(runSelect.textContent).toContain('Portrait fix :: [STATUS-FEHLER]')
    expect(runSelect.textContent).not.toContain('raw-prompt-INK')
    expect(rows[0]!.textContent).toContain('[FEHLER]')
    expect(rows[0]!.textContent).toContain('Title of sampler')
    expect(rows[0]!.textContent).toContain('raw diagnostic Nachricht')
    expect(root.querySelector('[data-testid="execution-log-node"]')?.getAttribute('data-tooltip-label'))
      .toBe('[Knoten Title of sampler auf Leinwand zeigen]')
    expect(onFocusNode).not.toHaveBeenCalled()

    root.querySelector<HTMLButtonElement>('[data-testid="execution-log-level-all"]')!.click()
    await flush()
    const rawLogRow = rowsOf(root).find((row) => row.textContent?.includes('raw log Nachricht'))
    expect(rawLogRow?.textContent).toContain('Title of sampler')
    expect(rawLogRow?.dataset['origin']).toBe('stdout')
  })

  it('renders merged rows with level, node title, and origin', async () => {
    const root = mount({ active: () => populated() })
    await flush()
    const rows = rowsOf(root)
    expect(rows).toHaveLength(4)
    expect(rows.map((row) => row.dataset['level'])).toEqual(['info', 'warning', 'info', 'error'])
    expect(rows[3]!.dataset['source']).toBe('diagnostic')
    expect(rows[1]!.dataset['origin']).toBe('logging')
    expect(rows[0]!.querySelector('.dinkster-log-source')?.textContent).toBe('Title of sampler')
    expect(rows[3]!.textContent).toContain('CUDA out of memory')
  })

  it('selects All, Warnings or Errors including diagnostic-backed errors', async () => {
    const root = mount({ active: () => populated() })
    await flush()
    const all = root.querySelector<HTMLButtonElement>('[data-testid="execution-log-level-all"]')!
    root.querySelector<HTMLButtonElement>('[data-testid="execution-log-level-warning"]')!.click()
    await flush()
    expect(all.getAttribute('aria-pressed')).toBe('false')
    expect(rowsOf(root).map((row) => row.dataset['level'])).toEqual(['warning'])

    root.querySelector<HTMLButtonElement>('[data-testid="execution-log-level-error"]')!.click()
    await flush()
    expect(rowsOf(root).map((row) => row.dataset['level'])).toEqual(['error'])

    all.click()
    await flush()
    expect(rowsOf(root).map((row) => row.dataset['level'])).toEqual(['info', 'warning', 'info', 'error'])
  })

  it('node filter keeps only that node, spanning log and diagnostic rows', async () => {
    const root = mount({ active: () => populated() })
    await flush()
    const select = productSelect(root, 'execution-log-node-select')
    select.click()
    await flush()
    expect([...document.querySelectorAll<HTMLElement>('[role="option"]')].map((option) => option.dataset['optionId'])).toEqual(['', 'sampler', 'decoder'])
    document.querySelector<HTMLElement>('[role="option"][data-option-id="sampler"]')!.click()
    await flush()
    const rows = rowsOf(root)
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => row.dataset['source'])).toEqual(['log', 'diagnostic'])
  })

  it('clicking a node chip asks the host to focus that node', async () => {
    const onFocusNode = vi.fn()
    const execution = populated()
    const root = mount({ active: () => execution, onFocusNode })
    await flush()
    rowsOf(root)[0]!.querySelector<HTMLButtonElement>('[data-testid="execution-log-node"]')!.click()
    expect(onFocusNode).toHaveBeenCalledWith(execution, 'sampler')
  })

  it('reports discarded records when the buffer overflowed', async () => {
    const root = mount({ active: () => populated() })
    expect(root.querySelector('[data-testid="execution-log-truncated"]')).toBeNull()
    const overflowed = entry({
      logs: [{ level: 'info', message: 'tail', timestamp: 9_000, seq: 1 }],
      logsDropped: 25,
    })
    const rerooted = mount({ active: () => overflowed })
    expect(rerooted.querySelector('[data-testid="execution-log-truncated"]')?.textContent)
      .toContain('25 earlier lines were dropped')
  })

  it('pinning a run in the selector shows that run instead of the active one', async () => {
    const pinned = entry({
      key: 'c0:run-2',
      queuedAt: 6_000,
      workflowName: 'Newer workflow',
      ref: { connection: asConnectionId('c0'), prompt: asPromptId('run-2') },
      logs: [{ level: 'info', message: 'from pinned run', timestamp: 2_000, seq: 1 }],
    })
    const activeRun = populated()
    const [executions] = createSignal<readonly ExecutionState[]>([activeRun, pinned])
    const root = mount({ executions, active: () => activeRun })
    await flush()
    expect(rowsOf(root)[0]!.textContent).toContain('from pinned run')
    productSelect(root, 'execution-log-run-select').click()
    await flush()
    expect([...document.querySelectorAll('[role="option"]')].map((option) => option.getAttribute('data-option-id')))
      .toEqual(['c0:run-2', activeRun.key])
    document.querySelector<HTMLElement>(`[data-option-id="${activeRun.key}"]`)!.click()
    await flush()
    expect(rowsOf(root)[0]!.textContent).toContain('loading checkpoint')
    await chooseProductOption(root, 'execution-log-run-select', 'c0:run-2')
    const rows = rowsOf(root)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.textContent).toContain('from pinned run')
  })

  it('a filter request selects the current run and that node, and repeats re-apply', async () => {
    const activeRun = populated()
    const applied: number[] = []
    const [request, setRequest] = createSignal<{ runtimeNodeIds: readonly string[]; token: number } | undefined>(undefined)
    const root = mount({ active: () => activeRun, filterRequest: request, onFilterApplied: (token) => applied.push(token) })
    await flush()
    expect(rowsOf(root)).toHaveLength(4)

    setRequest({ runtimeNodeIds: ['sampler'], token: 1 })
    await flush()
    const select = productSelect(root, 'execution-log-node-select')
    expect(select.dataset['selectedId']).toBe('sampler')
    expect(rowsOf(root).every((row) => row.textContent!.includes('Title of sampler'))).toBe(true)
    expect(applied).toEqual([1])

    // The user widens the filter by hand; a NEW request for the SAME node
    // narrows it again (the token distinguishes repeats).
    await chooseProductOption(root, 'execution-log-node-select', '')
    expect(rowsOf(root)).toHaveLength(4)
    setRequest({ runtimeNodeIds: ['sampler'], token: 2 })
    await flush()
    expect(select.dataset['selectedId']).toBe('sampler')
    expect(applied).toEqual([1, 2])
  })

  it('a multi-occurrence request filters to the whole set until a manual selection', async () => {
    const activeRun = populated()
    const [request, setRequest] = createSignal<{ runtimeNodeIds: readonly string[]; token: number } | undefined>(undefined)
    const root = mount({ active: () => activeRun, filterRequest: request })
    await flush()
    expect(rowsOf(root)).toHaveLength(4)

    setRequest({ runtimeNodeIds: ['sampler', 'decoder'], token: 1 })
    await flush()
    const select = productSelect(root, 'execution-log-node-select')
    expect(select.dataset['selectedId']).toBe('__focused_group__')
    expect(select.textContent).toContain('Focused node (2 occurrences)')
    const grouped = rowsOf(root)
    expect(grouped.length).toBeGreaterThan(0)
    expect(grouped.every((row) =>
      row.textContent!.includes('Title of sampler') || row.textContent!.includes('Title of decoder'))).toBe(true)

    registerCatalog('de-DE', {
      'executionLog.option.focusedNode': '{count, plural, one {[FOKUS # VORKOMMEN]} other {[FOKUS # VORKOMMEN]}}',
    })
    setLocale('de-DE')
    await flush()
    expect(select.dataset['selectedId']).toBe('__focused_group__')
    expect(select.textContent).toContain('[FOKUS 2 VORKOMMEN]')
    rowsOf(root).forEach((row, index) => expect(row).toBe(grouped[index]))

    // Manually picking one node clears the grouped filter.
    await chooseProductOption(root, 'execution-log-node-select', 'decoder')
    expect(select.dataset['selectedId']).toBe('decoder')
    expect(rowsOf(root).every((row) => row.textContent!.includes('Title of decoder'))).toBe(true)
  })

  it('keeps a requested node with no rows selectable and clearable', async () => {
    const activeRun = populated()
    const [request, setRequest] = createSignal<{ runtimeNodeIds: readonly string[]; token: number } | undefined>(undefined)
    const root = mount({ active: () => activeRun, filterRequest: request })
    setRequest({ runtimeNodeIds: ['missing-node'], token: 1 })
    await flush()
    const select = productSelect(root, 'execution-log-node-select')

    expect(select.dataset['selectedId']).toBe('missing-node')
    expect(rowsOf(root)).toHaveLength(0)
    await chooseProductOption(root, 'execution-log-node-select', '')

    expect(select.dataset['selectedId']).toBe('')
    expect(rowsOf(root)).toHaveLength(4)
  })
})
