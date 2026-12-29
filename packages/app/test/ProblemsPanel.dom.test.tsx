// @vitest-environment happy-dom

import { createSignal as createSolidSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildDinksterRegistry } from '@dinkster/client'
import {
  asGraphDefId,
  asLineageId,
  asNodeId,
  createSignal,
  diag,
  registerCatalog,
  setLocale,
  type Diagnostic,
  type NodeSchema,
  type WorkflowDocument,
} from '@dinkster/core'
import { AppState, type DiagnosticFocusRequest, type Tab } from '../src/app-state.js'
import { ProblemsPanel } from '../src/ProblemsPanel.js'
import { NodeProblemBox } from '../src/NodeProblemBox.js'
import { problemBoxLines } from '../src/problem-box.js'
import type { ProblemFix } from '../src/problem-fixes.js'
import { ModelReviewDialogs } from '../src/ModelReviewDialogs.js'
import { shortcutSuppressed } from '../src/settings.js'
import { useSignal } from '../src/solid-adapter.js'
import { prepareWorkflowApp } from './fixtures/workflow-app.js'

const schema: NodeSchema = {
  type: 'Sampler', displayName: 'KSampler', category: 'test', source: 'v3', isOutputNode: false,
  body: [
    { kind: 'input', id: 'model', displayName: 'Model input', type: { kind: 'concrete', name: 'MODEL' }, optional: false },
    { kind: 'input', id: 'credential', displayName: 'Service credential', type: { kind: 'concrete', name: 'STRING' }, optional: true, secret: true },
  ],
}

const workflow: WorkflowDocument = {
  format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('lineage-dom'), root: asGraphDefId('g0'),
  graphs: {
    g0: {
      id: asGraphDefId('g0'), name: 'root', links: {}, nets: {}, reroutes: {}, nextOrdinal: 2,
      nodes: {
        n1: { id: asNodeId('n1'), type: 'Sampler', title: 'Error sampler', values: {} },
        n2: { id: asNodeId('n2'), type: 'Sampler', title: 'Warning sampler', values: {} },
        n3: { id: asNodeId('n3'), type: 'dev.missing.node', values: {} },
      },
    },
  },
  view: { graphs: {} },
}

const diagnostics: readonly Diagnostic[] = [
  diag('error', 'runtime', 'runtime.exploded', 'a very long runtime message that remains selectable', {
    refs: [{ graphId: 'g0', nodeId: 'n1' }],
    anchor: { occurrence: { instancePath: [], node: asNodeId('n1') } },
    runtime: {
      exceptionType: 'RuntimeError', exceptionMessage: 'exploded',
      hints: [{ code: 'repair', message: 'Select this complete repair hint before collapsing the group.' }],
      traceback: ['traceback line'],
    },
  }),
  diag('warning', 'schema', 'solve.linkMismatch', 'warning detail', {
    refs: [{ graphId: 'g0', nodeId: 'n2', portId: 'model', direction: 'input' }],
    anchor: { port: { node: asNodeId('n2'), port: 'model' as never } },
    runtime: {
      exceptionType: 'Warning', exceptionMessage: 'warning detail',
      hints: [{ code: 'warning-help', message: 'Nested warning guidance.' }],
      traceback: ['warning traceback'],
    },
  }),
]

function mountPanel(
  panelDiagnostics: () => readonly Diagnostic[] = () => diagnostics,
  compatSkips: () => readonly { readonly packId: string; readonly nodeId: string; readonly reason: string }[] = () => [],
  fixes?: import('../src/ProblemsPanel.js').ProblemFixActions,
) {
  const tab = {
    id: 'tab-dom', store: { doc: workflow },
    graphStack: createSignal<readonly string[]>(['g0']), instancePath: createSignal<readonly string[]>([]),
  } as unknown as Tab
  const diagnosticFocus = createSignal<DiagnosticFocusRequest | undefined>(undefined)
  const app = {
    tabs: createSignal<readonly Tab[]>([tab]),
    activeTabId: createSignal(tab.id),
    tabTargets: createSignal(new Map()),
    diagnosticFocus,
    problemReveal: createSignal<Diagnostic | undefined>(undefined),
    runProblems: createSignal(undefined),
    solveDiagnosticsLoading: createSignal(false),
    workflowChecks: { workflowDependenciesChanged: createSignal(0), missingWorkflowModels: () => undefined },
    compilePreviews: { comparisonCompilesChanged: createSignal(0) },
    modelDownloads: { modelDownloadTasks: createSignal(new Map()) },
    projectNeeds: { projectNeedsReview: createSignal(undefined), projectPackContinuations: createSignal(new Map()) },
    activeTab: () => tab,
    backendForTab: () => ({ id: 'local', baseUrl: '' }),
    registryForTab: () => ({ schemas: new Map([[schema.type, schema]]), resolve: (type: string) => type === 'Sampler' ? schema : undefined }),
    removedNodeNote: () => undefined,
  } as unknown as AppState
  const root = document.createElement('div')
  document.body.append(root)
  const unmount = render(() => (
    <ProblemsPanel app={app} diagnostics={panelDiagnostics} compatSkips={compatSkips}
      {...(fixes === undefined ? {} : { fixes })} />
  ), root)
  return { app, diagnosticFocus, root, unmount }
}

afterEach(() => {
  document.getSelection()?.removeAllRanges()
  document.body.replaceChildren()
  setLocale('en')
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('ProblemsPanel browser interactions', () => {
  it('keeps named failed opens independently expandable and translates the retained rows', async () => {
    const app = prepareWorkflowApp(new AppState())
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => {
      const entries = useSignal(app.problems)
      return <ProblemsPanel app={app} diagnostics={entries} compatSkips={() => []} />
    }, root)
    try {
      await app.openDocument({ format: 'invalid' }, 'Landscape.json')
      await app.openDocument({ format: 'also-invalid' }, 'Portrait.json')
      const actions = root.querySelector('[data-group="actions"]')!
      expect(actions.textContent).toContain('The workflow document Landscape.json could not be opened.')
      expect(actions.textContent).toContain('The workflow document Portrait.json could not be opened.')
      const details = actions.querySelectorAll<HTMLDetailsElement>('.dinkster-problem-details details')
      expect(details).toHaveLength(2)
      expect([...details].map((entry) => entry.open)).toEqual([false, false])
      details[0]!.open = true
      details[0]!.dispatchEvent(new Event('toggle'))
      expect(details[0]!.querySelector('code')?.textContent).toBe('not a recognizable workflow document')
      expect(details[1]!.open).toBe(false)
      expect(actions.querySelectorAll('[data-testid="problem-box-copy-action-details"]')).toHaveLength(2)
      setLocale('zh')
      expect(actions.textContent).toContain('\u65e0\u6cd5\u6253\u5f00\u5de5\u4f5c\u6d41\u6587\u6863 Landscape.json\u3002')
      expect(actions.textContent).toContain('\u65e0\u6cd5\u6253\u5f00\u5de5\u4f5c\u6d41\u6587\u6863 Portrait.json\u3002')
      const translatedDetails = actions.querySelectorAll<HTMLDetailsElement>('.dinkster-problem-details details')
      expect(translatedDetails[0]!.querySelector('code')?.textContent).toBe('not a recognizable workflow document')
      expect([...translatedDetails].map((entry) => entry.open)).toEqual([true, false])
    } finally { unmount(); app.dispose(); root.remove() }
  })

  it('keeps declared fix buttons short and shows their full words only through help', () => {
    for (const [label, description, buttonLabel, help] of [
      ['Use the project default.', undefined, 'Use the project default.', undefined],
      ['Use the project defaults.', undefined, 'Fix', 'Use the project defaults.'],
      ['Use 12', 'Keeps the field inside its range.', 'Use 12', 'Keeps the field inside its range.'],
      ['Use the project defaults.', 'Keeps the field inside its range.', 'Fix', 'Use the project defaults.\nKeeps the field inside its range.'],
    ] as const) {
      const fix: ProblemFix = { key: 'rule', state: 'offered', offered: {
        kind: 'rule', rule: 0, label, ...(description === undefined ? {} : { description }),
        message: 'Outside the range.', severity: 'warning', fields: [], cause: '', stamp: '',
        part: { graphId: 'g0', nodeId: 'n1', prefix: '', steps: [] },
      } }
      const root = document.createElement('div')
      document.body.append(root)
      const unmount = render(() => <NodeProblemBox nodeId="n1" nodeTitle="Sampler" x={0} y={0} maxWidth={300} minWidth={200}
        lines={[{ key: 'rule', kind: 'warning', message: 'Outside the range.', actions: [], fix }]}
        onPointLine={() => {}} onAction={() => {}} />, root)
      try {
        expect(root.querySelector('[data-testid="problem-box-apply-problem-fix"]')?.textContent).toBe(buttonLabel)
        const info = root.querySelector<HTMLButtonElement>('button[aria-label="Context help"]')
        expect(info === null).toBe(help === undefined)
        expect(root.querySelector('[role="tooltip"]')).toBeNull()
        if (help !== undefined) {
          info!.click()
          expect(root.querySelector('[role="tooltip"]')?.textContent).toBe(help.replace('\n', ''))
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
          expect(root.querySelector('[role="tooltip"]')).toBeNull()
        }
      } finally { unmount(); root.remove() }
    }
  })

  it('groups engine and shared-session notices above missing files and keeps the failed check action', () => {
    const panel = mountPanel(() => [
      diag('error', 'compile', 'compile.schema.unknown', 'Missing node'),
      diag('error', 'validation', 'asset.availability.missing', 'Missing image'),
      diag('warning', 'schema', 'pack.inferenceUnavailable', 'Pack could not start'),
      diag('error', 'collab', 'collab.session', 'Changes are not reaching others'),
      diag('warning', 'schema', 'project.needsCheck', 'Check failed', { data: { backendId: 'local' } }),
    ])
    const headings = [...panel.root.querySelectorAll('summary')].map((entry) => entry.textContent)
    expect(headings).toEqual(['Stops Run1', 'Problems with Dinkster3', 'Files not found1'])
    const notices = panel.root.querySelector('[data-group="dinkster"]')!
    expect(notices.textContent).toContain('Pack could not start')
    expect(notices.textContent).toContain('Changes are not reaching others')
    expect(notices.querySelector('button')?.textContent).toBe('Check again')
    panel.unmount()
  })

  it('names an unavailable node without its stored id or type id', () => {
    const panel = mountPanel(() => [diag('error', 'compile', 'compile.schema.unknown', "unknown node type 'dev.missing.node'", {
      refs: [{ graphId: 'g0', nodeId: 'n3' }], anchor: { occurrence: { instancePath: [], node: asNodeId('n3') } },
    }), diag('warning', 'schema', 'schema.unresolvedType', 'dev.missing.node is not installed on Local', {
      data: { nodeType: 'dev.missing.node' },
    })])
    expect(panel.root.textContent).toContain('This node is not available.')
    expect(panel.root.textContent).not.toMatch(/dev\.missing\.node|\bn3\b/u)
    panel.unmount()
  })

  it('translates list refusals in Problems and the node box without reading engine prose', () => {
    const problems = ['validation.list-into-scalar', 'validation.scalar-into-list',
      'solve.listIntoScalar', 'solve.scalarIntoList'].map((code) => diag(
      'error', 'validation', code, 'Engine log details, not editor wording.', {
        anchor: { occurrence: { instancePath: [], node: asNodeId('n1') },
          port: { node: asNodeId('n1'), port: 'model' as never } },
        data: { inputName: 'Model input', senderName: 'Chosen sender' },
      },
    ))
    const panel = mountPanel(() => problems)
    const box = document.createElement('div')
    document.body.append(box)
    const unmountBox = render(() => <NodeProblemBox nodeId="n1" nodeTitle="Error sampler"
      x={0} y={0} maxWidth={400} minWidth={200}
      lines={problemBoxLines(problems.map((diagnostic) => ({ kind: 'error', row: 'model', diagnostic })),
        [{ key: 'model', name: 'Model input', field: false }], (row) => row)}
      onPointLine={() => {}} onAction={() => {}} />, box)
    for (const [locale, sentences] of [
      ['en', ['Model input needs one value, but Chosen sender sends a list.', 'Model input needs a list, but Chosen sender sends one value.']],
      ['zh', ['Model input \u9700\u8981\u4e00\u4e2a\u503c\uff0c\u4f46 Chosen sender \u53d1\u9001\u7684\u662f\u4e00\u4e2a\u5217\u8868\u3002',
        'Model input \u9700\u8981\u4e00\u4e2a\u5217\u8868\uff0c\u4f46 Chosen sender \u53d1\u9001\u7684\u662f\u4e00\u4e2a\u503c\u3002']],
    ] as const) {
      setLocale(locale)
      // Problems lists the engine's repeat of a list refusal the editor already shows once.
      for (const [root, count] of [[panel.root, 1], [box, 2]] as const) {
        for (const sentence of sentences) expect(root.textContent?.split(sentence)).toHaveLength(count + 1)
        expect(root.textContent).not.toContain('Engine log details')
      }
    }
    unmountBox()
    panel.unmount()
  })

  it('shortens an index warning only where the box and Problems name its field', () => {
    for (const [locale, full, short] of [
      ['en', 'The index is outside the list.', 'Outside the list.'],
      ['zh', '\u7d22\u5f15\u8d85\u51fa\u5217\u8868\u8303\u56f4\u3002', '\u8d85\u51fa\u5217\u8868\u8303\u56f4\u3002'],
    ] as const) {
      setLocale(locale)
      const problems = [true, false].map((named) => diag('warning', 'schema', 'node.rule.failed', full, {
        anchor: { occurrence: { instancePath: [], node: asNodeId('n1') },
          ...(named ? { port: { node: asNodeId('n1'), port: 'model' as never } } : {}) },
        data: { rule: named ? 0 : 1, nodeMessage: full },
      }))
      const panel = mountPanel(() => problems)
      const box = document.createElement('div')
      document.body.append(box)
      const unmountBox = render(() => <NodeProblemBox nodeId="n1" nodeTitle="Error sampler"
        x={0} y={0} maxWidth={400} minWidth={200}
        lines={problemBoxLines(problems.map((diagnostic, index) => ({ kind: 'warning', diagnostic,
          ...(index === 0 ? { row: 'model' } : {}) })),
          [{ key: 'model', name: 'Model input', field: false }], (row) => row)}
        onPointLine={() => {}} onAction={() => {}} />, box)
      for (const root of [panel.root, box]) {
        expect(root.querySelector('[data-row="model"] .problem-box-message')?.textContent).toBe(short)
        expect(root.querySelector('.problem-box-line:not([data-row]) .problem-box-message')?.textContent).toBe(full)
      }
      expect(problems.map((problem) => problem.message)).toEqual([full, full])
      unmountBox()
      panel.unmount()
    }
  })

  it('keeps a repair focused through stale messages and returns focus to the panel when it disappears', async () => {
    const offered = diag('warning', 'environment', 'automatic.numberOutsideLimits', 'Stored value 14 is outside the allowed values.', {
      refs: [{ graphId: 'g0', nodeId: 'n1' }], data: { problemFixKey: 'number-fix' },
    })
    const [list, setList] = createSolidSignal<readonly Diagnostic[]>([offered])
    let remove = false
    const { root, unmount } = mountPanel(list, () => [], {
      all: () => ({ label: 'Fix all', run: () => { setList([]) } }),
      forProblem: () => ({ label: 'Use 12', run: () => {
        setList(remove ? [] : [{ ...offered, message: 'Could not apply this fix. The workflow changed.' }])
      } }),
    })
    const repair = () => root.querySelector<HTMLButtonElement>('[data-testid="problem-box-apply-problem-fix"]')!
    const button = repair()
    button.focus()
    button.click()
    await Promise.resolve()
    expect(root.textContent).toContain('Could not apply this fix. The workflow changed.')
    expect(repair()).toBe(button)
    expect(document.activeElement).toBe(button)
    remove = true
    button.click()
    await Promise.resolve()
    const panel = root.querySelector('[data-testid="problems-panel"]')!
    expect(root.querySelector('.dinkster-problem-block')).toBeNull()
    expect(document.activeElement).toBe(panel)

    setList([offered])
    const editor = document.createElement('input')
    document.body.append(editor)
    editor.focus()
    repair().click()
    await Promise.resolve()
    expect(document.activeElement).toBe(editor)
    unmount()
  })

  it('keeps missing models separate from media and opens the exact model from its problem line', async () => {
    const app = prepareWorkflowApp(new AppState())
    const backend = app.addBackend('http://model-problems:8000', 'Models', false, 'dinkster')!
    if (backend.protocol !== 'dinkster') throw new Error('native backend required')
    const asset = { digest: 'blake3:' + 'a'.repeat(64), name: 'same.safetensors', size: 10,
      mediaType: 'application/octet-stream', virtualPath: 'models/same.safetensors' }
    const media = { ...asset, name: 'portrait.png', mediaType: 'image/png' }
    const loader: NodeSchema = { ...schema, type: 'Loader', body: ['first', 'repeated', 'exact', 'vae', 'image'].map((id) => ({
      kind: 'input', id, optional: false, type: { kind: 'concrete', name: 'ASSET' },
      widget: { widgetType: 'ASSET', kind: id === 'image' ? 'image' : id === 'vae' ? 'model/vae' : 'model/checkpoint', options: {} },
    })) }
    backend.registry.set({ connection: backend.id, schemas: new Map([[loader.type, loader]]), diagnostics: [],
      hash: 'models', resolve: (type) => type === loader.type ? loader : undefined })
    vi.spyOn(backend.connection.status, 'get').mockReturnValue('connected')
    vi.spyOn(backend.connection, 'guessAssets').mockResolvedValue([])
    vi.spyOn(backend.connection.api.models, "modelPresence").mockImplementation(async (wanted) =>
      wanted.map((model) => ({ ...model, status: 'missing', plannable: true })))
    vi.spyOn(backend.connection, 'checkAssetAvailability').mockResolvedValue([
      { digest: asset.digest, status: 'missing' }, { digest: media.digest, status: 'missing' },
    ])
    vi.spyOn(backend.connection.api.models, "downloads").mockResolvedValue({ instance: 'test', jobs: [] })
    vi.spyOn(backend.connection.api.models, "planDownload").mockResolvedValue({ status: 'destination-required' })
    vi.spyOn(backend.connection, 'fetchModelSettings').mockResolvedValue({
      settings: { version: 1, locations: [], downloadLocation: null }, locations: [],
      revision: 'current', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
    })
    await app.openDocument({ ...workflow, lineage: 'grouped-models', graphs: { g0: { ...workflow.graphs.g0!, nodes: {
      n1: { id: asNodeId('n1'), type: 'Loader', values: { first: 'same.safetensors', repeated: 'same.safetensors', exact: asset, vae: 'same.safetensors', image: media } },
    } } } }, 'Image starter')
    const tab = app.activeTab()!
    app.setTabTarget(tab.id, backend.id)
    await vi.waitFor(() => expect(app.workflowChecks.missingWorkflowModels(tab)?.models).toHaveLength(3))
    const root = document.createElement('div')
    document.body.append(root)
    const unmount = render(() => {
      const entries = useSignal(app.problems)
      return <><ProblemsPanel app={app} diagnostics={entries} compatSkips={() => []} /><ModelReviewDialogs app={app} /></>
    }, root)
    try {
      const grouped = root.querySelector<HTMLDetailsElement>('[data-group="models"] details')!
      expect(grouped.open).toBe(true)
      expect(grouped.querySelector('summary')?.textContent).toContain('Models not found')
      expect(grouped.textContent).toContain('same.safetensors')
      expect(grouped.textContent).not.toContain('portrait.png')
      expect(root.querySelector('[data-group="files"]')?.textContent).toContain('portrait.png')
      const mediaLine = [...root.querySelectorAll('[data-testid="problem-box-line"]')].find((row) => row.textContent?.includes('portrait.png'))!
      expect(mediaLine.querySelector('.problem-box-message')?.textContent).toBe('portrait.png is missing on Models.')
      expect(mediaLine.querySelector('[data-testid="name-chip"]')?.textContent).toBe('image')
      const mediaProblem = app.problems.get().find((entry) => entry.code === 'asset.availability.missing' && entry.data?.['input'] === 'image')!
      expect(mediaProblem.data).toMatchObject({ graph: 'g0', node: 'n1', input: 'image', index: 0 })
      expect(app.logs.get().some((entry) => entry.message === 'portrait.png is missing on Models: g0/n1/image [1]. (asset.availability.missing)')).toBe(true)
      grouped.querySelector<HTMLElement>('.dinkster-problem-block')!.click()
      expect(app.diagnosticFocus.get()?.anchor?.occurrence?.node).toBe('n1')
      const exactLine = grouped.querySelector('[data-row="exact"]')!
      exactLine.querySelector<HTMLButtonElement>('[data-testid="problem-box-locate-asset"]')!.click()
      expect(app.diagnosticFocus.get()?.openAssetInput).toBe('exact')
      const requirement = { name: asset.name, kind: 'model/checkpoint', asset }
      const downloads = app.modelDownloads.modelDownloadsFor(backend)
      downloads.ensure([requirement])
      downloads.setSource(requirement, 'https://huggingface.co/example/model/resolve/main/same.safetensors')
      expect(exactLine.querySelector('button')?.textContent).toBe('Download')
      exactLine.querySelector<HTMLButtonElement>('[data-testid="problem-box-review-model"]')!.click()
      await vi.waitFor(() => expect(root.querySelector('dialog')?.textContent).toContain('Image starter needs 3 models'))
      expect(app.assetConsent.get()?.models?.map((row) => [row.requirement.kind, row.requirement.asset?.digest])).toEqual([
        ['model/checkpoint', undefined], ['model/vae', undefined], ['model/checkpoint', asset.digest],
      ])
      expect(app.assetConsent.get()?.retry).toBeUndefined()
      expect(app.store.executions.get().size).toBe(0)
      expect(app.assetConsent.get()?.focusedModel).toEqual({ name: asset.name, kind: 'model/checkpoint', asset })
    } finally { unmount(); app.dispose() }
  })

  it('shows loading for the first answer but retains existing rows during a refresh', () => {
    registerCatalog('de-DE', {
      'shell.panel.problems.title': '[Probleme]',
      'problems.emptyWorkflow': '[Keine Probleme.]',
    })
    const [current, setCurrent] = createSolidSignal<readonly Diagnostic[]>([])
    const { app, root, unmount } = mountPanel(current)
    app.solveDiagnosticsLoading.set(true)
    expect(root.textContent).toContain('Loading problems...')
    expect(root.textContent).not.toContain('No problems in this workflow')
    app.solveDiagnosticsLoading.set(false)
    expect(root.textContent).toContain('No problems in this workflow')
    setLocale('de-DE')
    expect(root.querySelector('[data-testid="problems-panel"]')!.getAttribute('aria-label')).toBe('[Probleme]')
    expect(root.textContent).toContain('[Keine Probleme.]')
    setCurrent(diagnostics)
    const row = root.querySelector('.dinkster-problem-block')
    expect(row?.textContent).toContain('a very long runtime message that remains selectable')
    app.solveDiagnosticsLoading.set(true)
    expect(root.querySelector('.dinkster-problem-block')).toBe(row)
    expect(row?.textContent).toContain('a very long runtime message that remains selectable')
    expect(root.textContent).not.toContain('Loading problems...')
    app.solveDiagnosticsLoading.set(false)
    expect(root.querySelector('.dinkster-problem-block')).toBe(row)
    unmount()
  })

  it('navigates node blocks and copies their hidden diagnostic details from the menu', () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(writeText)
    const { diagnosticFocus, root, unmount } = mountPanel()
    const blocks = root.querySelectorAll<HTMLElement>('.dinkster-problem-block')
    expect([...blocks].map((block) => block.querySelector('strong')!.textContent)).toEqual(['Error sampler', 'Warning sampler'])
    expect(blocks[1]!.textContent).toContain('Model input')
    expect(root.textContent).not.toContain('runtime.exploded')
    expect(root.textContent).not.toContain('traceback line')
    blocks[1]!.click()
    expect(diagnosticFocus.get()?.anchor?.occurrence).toEqual({ instancePath: [], node: 'n2' })
    blocks[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
    const copy = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === 'Copy details')!
    copy.click()
    expect(JSON.parse(writeText.mock.calls[0]![0])).toEqual([diagnostics[0]])
    expect(document.querySelector('[role="menu"]')).toBeNull()
    unmount()
  })

  it('routes missing-asset and secret-refusal actions to their inputs without editing the document', () => {
    const missing = diag('warning', 'validation', 'asset.availability.missing', 'Missing exact file', {
      anchor: { occurrence: { instancePath: [], node: asNodeId('n2') } },
      data: { input: 'image', digest: 'blake3:' + 'a'.repeat(64) },
    })
    const refused = diag('error', 'runtime', 'runtime.execution', 'The service refused this secret.', {
      anchor: { occurrence: { instancePath: [], node: asNodeId('n1') } },
      runtime: { exceptionType: 'execution', exceptionMessage: 'The service refused this secret.', traceback: [],
        hints: [{ code: 'secret-rejected', message: 'The service refused this secret.', inputId: 'credential' }] },
    })
    const { root, diagnosticFocus, unmount } = mountPanel(() => [missing, refused])
    const replacement = [...root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent === 'Replace secret')!
    expect(replacement).toBeDefined()
    replacement.click()
    expect(diagnosticFocus.get()).toMatchObject({ anchor: refused.anchor, openField: 'credential' })
    const button = [...root.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent === 'Choose')!
    expect(button).toBeDefined()
    button.click()
    expect(diagnosticFocus.get()).toMatchObject({ anchor: missing.anchor, openAssetInput: 'image' })
    expect(workflow.graphs['g0']!.nodes['n2']!.values).toEqual({})
    unmount()
  })

  it('preserves selected problem text and leaves copy native inside Problems', () => {
    const { diagnosticFocus, root, unmount } = mountPanel()
    const summary = root.querySelector<HTMLElement>('.problem-box-message')!
    summary.click()
    const range = document.createRange()
    range.selectNodeContents(summary)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const selected = selection.toString()

    const selectStart = new Event('selectstart', { bubbles: true, cancelable: true })
    const pointerDown = new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
    const pointerMove = new PointerEvent('pointermove', { bubbles: true, cancelable: true })
    const pointerUp = new PointerEvent('pointerup', { bubbles: true, cancelable: true })
    summary.dispatchEvent(selectStart)
    summary.dispatchEvent(pointerDown)
    summary.dispatchEvent(pointerMove)
    summary.dispatchEvent(pointerUp)
    expect([selectStart, pointerDown, pointerMove, pointerUp].every((event) => !event.defaultPrevented)).toBe(true)
    expect(selection.toString()).toBe(selected)
    expect(diagnosticFocus.get()).toMatchObject({ anchor: diagnostics[0]!.anchor })

    let canvasCopies = 0
    const routeCanvasCopy = (event: KeyboardEvent): void => {
      if (shortcutSuppressed(event)) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
        canvasCopies += 1
        event.preventDefault()
      }
    }
    window.addEventListener('keydown', routeCanvasCopy)
    const problemsCopy = new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true })
    summary.dispatchEvent(problemsCopy)
    expect(problemsCopy.defaultPrevented).toBe(false)
    expect(canvasCopies).toBe(0)

    const canvas = document.createElement('div')
    document.body.append(canvas)
    canvas.tabIndex = 0
    canvas.focus()
    expect(document.activeElement).toBe(canvas)
    const canvasCopy = new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true, cancelable: true })
    canvas.dispatchEvent(canvasCopy)
    expect(canvasCopy.defaultPrevented).toBe(false)
    expect(canvasCopies).toBe(0)

    selection.removeAllRanges()
    const canvasCopyWithoutTextSelection = new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true, cancelable: true })
    canvas.dispatchEvent(canvasCopyWithoutTextSelection)
    expect(canvasCopyWithoutTextSelection.defaultPrevented).toBe(true)
    expect(canvasCopies).toBe(1)
    window.removeEventListener('keydown', routeCanvasCopy)
    unmount()
  })
})
