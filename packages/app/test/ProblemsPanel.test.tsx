import { renderToString } from 'solid-js/web'
import { describe, expect, it } from 'vitest'
import { asGraphDefId, asLineageId, asNodeId, createSignal, diag, type NodeSchema, type WorkflowDocument } from '@dinkster/core'
import type { AppState, DiagnosticFocusRequest, Tab } from '../src/app-state.js'
import { activateProblem, ProblemsPanel } from '../src/ProblemsPanel.js'

const schema: NodeSchema = {
  type: 'Sampler', displayName: 'KSampler', category: 'test', source: 'v3', isOutputNode: false,
  body: [{ kind: 'input', id: 'model', displayName: 'Model input', type: { kind: 'concrete', name: 'MODEL' }, optional: false }],
}
const document: WorkflowDocument = {
  format: 'dinkster-workflow', formatVersion: 1, lineage: asLineageId('lineage-a'), root: asGraphDefId('g0'),
  graphs: { g0: { id: asGraphDefId('g0'), name: 'root', links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
    nodes: { n1: { id: asNodeId('n1'), type: 'Sampler', title: 'My sampler', values: {} } },
  } }, view: { graphs: {} },
}
const tab = { id: 'tab-a', store: { doc: document }, graphStack: createSignal<readonly string[]>(['g0']),
  instancePath: createSignal<readonly string[]>([]) } as unknown as Tab
const diagnosticFocus = createSignal<DiagnosticFocusRequest | undefined>(undefined)
const app = {
  tabs: createSignal<readonly Tab[]>([tab]), activeTabId: createSignal(tab.id), diagnosticFocus,
  tabTargets: createSignal(new Map()), backendForTab: () => ({ id: 'local', baseUrl: '' }),
  problemReveal: createSignal(undefined),
  runProblems: createSignal(undefined),
  solveDiagnosticsLoading: createSignal(false),
  workflowChecks: { workflowDependenciesChanged: createSignal(0), missingWorkflowModels: () => undefined },
  compilePreviews: { comparisonCompilesChanged: createSignal(0) },
  modelDownloads: { modelDownloadTasks: createSignal(new Map()) },
  projectNeeds: { projectNeedsReview: createSignal(undefined), projectPackContinuations: createSignal(new Map()) },
  activeTab: () => tab, registryForTab: () => ({ schemas: new Map([[schema.type, schema]]), resolve: (type: string) => type === 'Sampler' ? schema : undefined }),
} as unknown as AppState

describe('ProblemsPanel', () => {
  it('solver diagnostic activation requests focus while an anchorless row stays inert', () => {
    const solver = diag('warning', 'schema', 'solve.linkMismatch', 'types do not match', {
      anchor: { port: { node: asNodeId('n1'), port: 'model' as never } },
    })
    diagnosticFocus.set(undefined)
    activateProblem(app, solver)
    expect(diagnosticFocus.get()).toMatchObject({ tab, anchor: solver.anchor })
    diagnosticFocus.set(undefined)
    activateProblem(app, diag('warning', 'schema', 'solve.general', 'no canvas location'))
    expect(diagnosticFocus.get()).toBeUndefined()
  })

  it('keeps advisory reasons visible without showing provider data or diagnostic codes', () => {
    const reason = 'No live native sampling worker is registered.'
    const html = renderToString(() => <ProblemsPanel app={app} diagnostics={() => []}
      compatSkips={() => [{ packId: 'comfy', nodeId: 'CreateList', reason: 'Unsupported dynamic input' }]}
      packInferenceUnavailable={() => [{ pack: 'pack.degraded', reason, providers: [{ registry: 'sampler', id: 'euler' }] }]} />)
    const text = html.replace(/<[^>]*>/g, '')
    expect(text).toContain('comfy: Unsupported dynamic input')
    expect(text).not.toContain('CreateList')
    expect(text).toContain(reason)
    expect(text).not.toContain('pack.inferenceUnavailable')
    expect(text).not.toContain('pack.compatSkipped')
    expect(text).not.toContain('euler')
    expect(text).not.toContain('No problems in this workflow')
  })

  it('uses drawn subgraph names in headings and paths while keeping ordinary node titles', () => {
    const nested: WorkflowDocument = { ...document, graphs: {
      g0: { ...document.graphs.g0!,
        nodes: { outer: { id: asNodeId('outer'), type: '#outer', title: 'Stale outer', values: {} } } },
      outer: { ...document.graphs.g0!, id: asGraphDefId('outer'), name: 'Outer tools',
        nodes: { inner: { id: asNodeId('inner'), type: '#inner', title: 'Stale inner', values: {} } } },
      inner: { ...document.graphs.g0!, id: asGraphDefId('inner'), name: 'Detail tools' },
    } }
    const nestedTab = { ...tab, store: { doc: nested } } as Tab
    const nestedApp = { ...app, tabs: createSignal<readonly Tab[]>([nestedTab]), activeTab: () => nestedTab } as AppState
    const diagnostics = [
      diag('error', 'schema', 'test.subgraph', 'This subgraph needs attention.', {
        anchor: { occurrence: { instancePath: [asNodeId('outer')], node: asNodeId('inner') } },
      }),
      diag('error', 'schema', 'test.node', 'This node needs attention.', {
        anchor: { occurrence: { instancePath: [asNodeId('outer'), asNodeId('inner')], node: asNodeId('n1') } },
      }),
    ]
    const html = renderToString(() => <ProblemsPanel app={nestedApp} diagnostics={() => diagnostics} compatSkips={() => []} />)
    const text = html.replace(/<[^>]*>/g, '')
    expect(text).toContain('Outer tools')
    expect(text).toContain('Detail tools')
    expect(text).toContain('My sampler')
    expect(text).not.toContain('Stale outer')
    expect(text).not.toContain('Stale inner')
  })
})
