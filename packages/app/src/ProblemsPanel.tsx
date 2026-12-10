import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, Show } from 'solid-js'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import Eye from 'lucide-solid/icons/eye'
import Download from 'lucide-solid/icons/download'
import Check from 'lucide-solid/icons/check'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import X from 'lucide-solid/icons/x'
import type { LucideIcon } from 'lucide-solid'
import { asNodeId, canonicalJson, diag, documentResolver, messageName, messageParts, subgraphDefIdOf, tNames, type Diagnostic, type ImportedNodePackResolution, type MessageName, type NodeSchema } from '@dinkster/core'
import { problemBoxLineKey, problemBoxLines } from './problem-box.js'
import { problemFields } from './problem-fields.js'
import { sameExecutionDocument, WorkflowViewWorker } from './workflow-view-worker.js'
import { problemBoxViewLines } from './NodeProblemBox.js'
import type { CompatSkip, PackInferenceUnavailable, PackInstallPlan, PackPreparationProgress } from '@dinkster/client'
import { currentGraphId, diagnosticFocusTarget, isReadOnlyTab, viewInstancePath, type AppState, type DiagnosticFocusRequest } from './app-state.js'
import { compilerProblemMessage, groupNodeProblems, type NodeProblemGroup } from './problem-display.js'
import { useAppMessage, useAppNames, useModelKindLabel } from './locale.js'
import { failureMessage, ProjectNeedsCheckError } from './request-failure.js'
import { ProductButton } from './ProductControls.js'
import type { useSelectionContext } from './selection-context.js'
import { contextProblems } from './problem-context.js'
import { PackPreparationStatus } from './PackPreparationStatus.js'
import { ProductActionFooter, ProductNotice } from './ProductForm.js'
import { useSignal } from './solid-adapter.js'
import { isProjectBackend } from './desktop-bridge.js'
import { activeProjectId } from './projects.js'
import { copyText, ProductCommandBlock, ProductIcon, ProductLoading, ProductProblems, type ProductProblemBlock, type ProductRole } from '@dinkster/ui'
import { DinksterPackGroup, isDinksterPack, packDisplayName } from './pack-display.js'

export function activateProblem(app: AppState, diagnostic: Diagnostic,
  editor: Pick<DiagnosticFocusRequest, 'openField' | 'openAssetInput'> = {}): void {
  const target = diagnosticFocusTarget(app.tabs.get(), app.activeTabId.get(), diagnostic)
  if (!target || !diagnostic.anchor) return
  app.activeTabId.set(target.tab.id)
  app.diagnosticFocus.set({
    tab: target.tab,
    anchor: diagnostic.anchor,
    diagnostic,
    ...editor,
    ...(editor.openAssetInput !== undefined && typeof diagnostic.data?.['digest'] === 'string'
      ? { missingAssetDigest: diagnostic.data['digest'] } : {}),
    ...(diagnostic.anchor.occurrence === undefined ? { portInstancePath: target.plan.instancePath } : {}),
  })
}

export interface ProblemFixAction {
  readonly label: string
  readonly icon?: LucideIcon | undefined
  readonly labels?: readonly string[]
  readonly message?: string | undefined
  readonly intent?: ProductRole | undefined
  readonly disabled?: boolean
  readonly run: () => void | Promise<void>
}

export interface ProblemFixActions {
  readonly forProblem: (diagnostic: Diagnostic) => ProblemFixAction | undefined
  readonly all: (diagnostics: readonly Diagnostic[]) => ProblemFixAction | undefined
}

export interface ProblemsPanelProps {
  readonly app: AppState
  readonly initialSelectionOnly?: boolean | undefined
  readonly onSelectionOnlyChange?: (selectionOnly: boolean) => void
  readonly diagnostics: () => readonly Diagnostic[]
  readonly compatSkips: () => readonly CompatSkip[]
  readonly packInferenceUnavailable?: () => readonly PackInferenceUnavailable[]
  readonly importedNodes?: () => readonly ImportedNodePackResolution[]
  readonly selection?: ReturnType<typeof useSelectionContext>
  readonly fixes?: ProblemFixActions
}

interface PackInstallReview {
  readonly current: () => boolean
  readonly phase: 'planning' | 'review' | 'applying' | 'error'
  readonly plan?: PackInstallPlan
  readonly error?: string
  readonly checkFailed?: boolean
  readonly apply?: () => Promise<void>
}

export function ProblemsPanel(props: ProblemsPanelProps) {
  const message = useAppMessage()
  const names = useAppNames()
  const tabs = useSignal(props.app.tabs)
  const activeTabId = useSignal(props.app.activeTabId)
  const diagnosticsLoading = useSignal(props.app.solveDiagnosticsLoading)
  const runRequest = useSignal(props.app.runProblems)
  const dependenciesChanged = useSignal(props.app.workflowDependenciesChanged)
  const comparisonChanged = useSignal(props.app.comparisonCompilesChanged)
  const runDiagnostics = createMemo(() => {
    dependenciesChanged(); comparisonChanged(); props.diagnostics()
    const request = runRequest()
    const tab = tabs().find((candidate) => candidate.id === activeTabId())
    return request !== undefined && tab?.id === request.tabId && sameExecutionDocument(request.document, tab.store.doc)
      ? props.app.missingRunAssets(tab).diagnostics : undefined
  })
  const [selectionOnly, setSelectionOnly] = createSignal(props.initialSelectionOnly ?? false)
  createEffect(() => props.onSelectionOnlyChange?.(selectionOnly()))
  const [modelsExpanded, setModelsExpanded] = createSignal(false)
  const modelListId = createUniqueId()
  const modelKindLabel = useModelKindLabel()
  const selectedContext = () => {
    const view = props.selection?.()
    return view !== undefined && view.context.kind !== 'document' && view.context.kind !== 'subgraph' ? view : undefined
  }
  const filterDiagnostics = (diagnostics: readonly Diagnostic[]): readonly Diagnostic[] => {
    if (!selectionOnly()) return diagnostics
    const view = selectedContext()
    return view === undefined ? [] : contextProblems(view.context, diagnostics, view)
  }
  const missingPacks = createMemo(() => {
    if (runDiagnostics() !== undefined) return []
    const packs = new Map<string, ImportedNodePackResolution[]>()
    for (const node of props.importedNodes?.() ?? []) {
      if (node.status !== 'installable' || node.pack === undefined) continue
      if (filterDiagnostics([diag('warning', 'schema', 'pack.missing', node.sourceClass, {
        refs: [{ graphId: node.graphId, nodeId: node.nodeId }],
      })]).length === 0) continue
      const nodes = packs.get(node.pack) ?? []
      nodes.push(node)
      packs.set(node.pack, nodes)
    }
    return [...packs].sort(([left], [right]) => left.localeCompare(right))
  })
  const [install, setInstall] = createSignal<PackInstallReview>()
  const [progress, setProgress] = createSignal<PackPreparationProgress>()
  let preparationController: AbortController | undefined
  createEffect(() => {
    activeTabId()
    tabs()
    props.importedNodes?.()
    if (install() && !install()!.current()) { preparationController?.abort(); setInstall(undefined) }
  })
  onCleanup(() => { preparationController?.abort(); setInstall(undefined) })
  const planInstall = async (selectedPack?: string) => {
    const tab = props.app.activeTab()
    if (!tab) return
    const backend = props.app.backendForTab(tab)
    const document = canonicalJson(tab.store.doc)
    const revision = tab.store.revision
    const current = () => {
      const live = props.app.liveTabContinuing(tab.store)
      return live !== undefined && props.app.activeTab() === live &&
        props.app.backendForTab(live) === backend && live.store.revision === revision &&
        canonicalJson(live.store.doc) === document
    }
    const request = { current, phase: 'planning' as const }
    preparationController?.abort()
    const controller = new AbortController()
    preparationController = controller
    setProgress(undefined)
    setInstall(request)
    try {
      const packs = missingPacks().filter(([pack]) => selectedPack === undefined || pack === selectedPack).map(([pack, nodes]) => {
        const versions = new Set(nodes.map((node) => node.version))
        const version = nodes[0]?.version
        if (versions.size !== 1 || !version) throw new Error(message('problems.importedPacks.versionConflict'))
        return { pack, version }
      })
      if (isProjectBackend(backend.baseUrl, activeProjectId())) {
        await props.app.checkProjectNeeds(backend, packs, () => install() === request && current())
        if (install() === request && current()) {
          const needs = props.app.projectNeedsReview.get()
          if (needs?.backend !== backend || !needs.current()) throw new Error(message('projectNeeds.changed'))
          setInstall(undefined)
          props.app.modalPanel.set('')
        }
        return
      }
      const plan = await backend.connection.planPackInstall(packs, controller.signal, (value) => {
        if (install() !== request || !current()) { controller.abort(); return }
        setProgress(value)
      })
      if (install() !== request || !current()) return
      const confirmation = plan.confirmation
      if (confirmation === undefined) {
        setInstall({ current, phase: 'review', plan })
        return
      }
      const review = { current, phase: 'review' as const, plan, apply: async () => {
        if (install() !== review || !current()) { setInstall(undefined); return }
        const applying = { current, phase: 'applying' as const, plan }
        setInstall(applying)
        try {
          await backend.connection.applyPackInstall(confirmation)
          await props.app.refreshBackendSchemas(backend)
          if (install() === applying) setInstall(undefined)
        } catch (error) {
          if (install() === applying && current()) setInstall({ current, phase: 'error', error: failureMessage(error) })
        }
      } }
      setInstall(review)
    } catch (error) {
      if (install() === request && current()) setInstall({ current, phase: 'error', error: failureMessage(error), checkFailed: error instanceof ProjectNeedsCheckError })
    }
  }
  let panel!: HTMLElement
  const runFix = async (action: ProblemFixAction): Promise<void> => {
    const focused = document.activeElement
    const target = focused?.closest<HTMLElement>('.dinkster-context-menu') ?? panel
    const ownsFocus = focused !== null && panel.contains(focused)
    await action.run()
    if (ownsFocus && (document.activeElement === document.body || !focused.isConnected)) {
      ;(target.isConnected ? target : panel).focus({ preventScroll: true })
    }
  }
  const packDiagnostics = createMemo(() => [
    ...props.compatSkips().map((skip) => diag('info', 'schema', 'pack.compatSkipped', `${skip.packId}: ${skip.nodeId} - ${skip.reason}`)),
    ...(props.packInferenceUnavailable?.() ?? []).map((pack) => diag(
      'warning', 'schema', 'pack.inferenceUnavailable', `${pack.pack}: ${pack.reason}`,
      { data: { providers: pack.providers } },
    )),
  ])
  const missingModels = createMemo(() => {
    if (runDiagnostics() !== undefined) return undefined
    const diagnostics = filterDiagnostics(props.diagnostics())
    if (!diagnostics.some((entry) => entry.code === 'model.availability.missing' || entry.code === 'asset.availability.missing')) return undefined
    const tab = tabs().find((candidate) => candidate.id === activeTabId())
    if (!tab) return undefined
    const missing = props.app.missingWorkflowModels(tab)
    if (!missing?.models.length) return undefined
    const entries = missing.diagnostics.filter((entry) => diagnostics.includes(entry))
    return entries.length ? { tab, models: missing.models, diagnostics: entries } : undefined
  })
  const listedDiagnostics = createMemo(() => {
    const run = runDiagnostics()
    if (run !== undefined) return run
    const folded = new Set(missingModels()?.diagnostics)
    return filterDiagnostics([...props.diagnostics(), ...packDiagnostics()]).filter((entry) => !folded.has(entry) && entry.code !== 'project.needsCheck')
  })
  const projectChecks = () => runDiagnostics() !== undefined ? [] : props.diagnostics().filter((entry) => entry.code === 'project.needsCheck')
  const projectBlock = (): ProductProblemBlock[] => projectChecks().length === 0 ? [] : [{
    key: 'project-needs-check', title: message('problems.scope.project'), lines: projectChecks().map((entry) => ({
      key: String(entry.data?.['backendId']), kind: 'warning', working: entry.data?.['checking'] === true,
      message: message(entry.data?.['checking'] === true ? 'projectNeeds.checking' : 'projectNeeds.checkFailed'),
      actions: entry.data?.['checking'] === true ? [] : [{ id: 'check-project-needs', label: message('problemFix.checkAgain'), icon: RotateCw }],
    })),
  }]
  const groups = createMemo(() => {
    const tab = tabs().find((candidate) => candidate.id === activeTabId())
    return tab === undefined ? [] : groupNodeProblems(listedDiagnostics(), tab.store.doc, currentGraphId(tab), viewInstancePath(tab))
  })
  const problemReveal = useSignal(props.app.problemReveal)
  createEffect(() => {
    if (problemReveal() !== undefined) {
      setSelectionOnly(false)
      props.app.runProblems.set(undefined)
    }
  })
  const reveal = createMemo(() => {
    const diagnostic = problemReveal()
    if (diagnostic === undefined) return undefined
    const matches = (candidate: Diagnostic) => candidate.origin === diagnostic.origin &&
      candidate.code === diagnostic.code && candidate.message === diagnostic.message
    const group = groups().find((group) => group.lines.some((line) => matches(line.diagnostic)))
    const line = group?.lines.find((line) => matches(line.diagnostic))
    return group === undefined || line === undefined ? undefined : { key: group.key, lineKey: problemBoxLineKey(line) }
  })
  const [fieldTick, setFieldTick] = createSignal(0)
  const fieldWorker = new WorkflowViewWorker(() => new Worker(new URL('./problem-fields-worker-entry.ts', import.meta.url), { type: 'module' }),
    problemFields, () => setFieldTick((tick) => tick + 1), { executionOnly: true })
  onCleanup(() => fieldWorker.dispose())
  const emptySchemas = new Map<string, NodeSchema>()
  const fields = createMemo(() => {
    fieldTick()
    const tab = tabs().find((candidate) => candidate.id === activeTabId())
    if (tab === undefined) { fieldWorker.dispose(); return undefined }
    const input = { document: tab.store.doc, schemas: props.app.registryForTab(tab)?.schemas ?? emptySchemas,
      groups: groups().map((group) => ({ ...group, lines: group.lines.map(({ row }) => row === undefined ? {} : { row }) })) }
    const snapshot = fieldWorker.snapshot(tab.id, input, JSON.stringify(input.groups))
    // Names may remain visible while checking, but pending fields offer no new actions.
    return snapshot
  })
  const blocks = createMemo(() => {
    const tab = tabs().find((candidate) => candidate.id === activeTabId())
    if (tab === undefined) return []
    const doc = tab.store.doc
    const registry = props.app.registryForTab(tab)
    const resolve = documentResolver(doc, (type) => registry?.resolve(type))
    const evaluated = fields()
    return groups().map((group): ProductProblemBlock => {
      const graph = doc.graphs[group.graphId]
      const node = group.nodeId === undefined ? undefined : graph?.nodes[group.nodeId]
      const field = evaluated?.result?.get(group.key)
      const rows = (field?.rows ?? []).map((row) => ({ ...row,
        name: row.record === undefined ? row.name : message('canvas.record.fieldOf', { record: row.record }),
        field: row.field && evaluated?.pending !== true,
      }))
      const lines = problemBoxLines(group.lines, rows, () => '', (line) => {
        const compilerMessage = compilerProblemMessage(line.diagnostic, doc, registry)
        if (compilerMessage !== undefined) return compilerMessage
        const prefix = group.nodeId === undefined || line.row === undefined ? undefined : `${group.nodeId}.${line.row}: `
        return prefix !== undefined && line.diagnostic.message.startsWith(prefix)
          ? line.diagnostic.message.slice(prefix.length) : line.diagnostic.message
      }, { document: doc, resolve, readOnly: isReadOnlyTab(tab), ...(group.nodeId === undefined ? {} : {
        occurrence: { instancePath: (group.instancePath ?? []).map(asNodeId), node: asNodeId(group.nodeId) },
      }) }).map((line) => {
        const key = line.problem.diagnostic.data?.['problemFixKey']
        return typeof key === 'string' ? { ...line, key } : line
      }).sort((a, b) => Number(b.kind === 'error') - Number(a.kind === 'error'))
      const view = problemBoxViewLines(lines, message, names).map((line, index) => {
        const diagnostic = lines[index]!.problem.diagnostic
        const fix = props.fixes?.forProblem(diagnostic)
        return fix === undefined ? { ...line, kind: diagnostic.severity === 'info' ? 'info' as const : line.kind }
          : { ...line, message: fix.message ?? line.message, actions: fix.disabled ? [] : [{ id: 'apply-problem-fix', label: fix.label, icon: fix.icon, intent: fix.intent,
            ...(fix.labels === undefined ? {} : { labels: fix.labels }) }] }
      })
      const groupId = group.nodeId === undefined ? undefined : doc.view.graphs[group.graphId]?.groupMembership?.nodes[group.nodeId]
      const parents = (field?.parents ?? []).map((parent) => parent || message('executionLog.field.node'))
      const containingGroup = groupId === undefined ? undefined : doc.view.graphs[group.graphId]?.groups?.[groupId]?.title
      // Subgraphs and the workflow are named; a group is plain text.
      const graphName = graph?.name ? messageName(group.graphId === doc.root ? 'workflow' : 'subgraph', graph.name) : undefined
      const path: readonly (string | MessageName)[] =
        [...parents.map((parent) => messageName('subgraph', parent)), ...(containingGroup ? [containingGroup] : [])]
      const where = path.length > 0 ? path : group.graphId === doc.root || graphName === undefined ? [] : [graphName]
      const context = where.length === 0 ? undefined : messageParts(...where.flatMap((part, index) => index === 0 ? [part] : [' / ', part]))
      const unreadable = node === undefined ? undefined : registry?.unreadableNodes?.get(node.type)
      // A node with no title and no readable definition is named only by its type id, which Problems never shows.
      const definition = node === undefined ? undefined : subgraphDefIdOf(node.type)
      const name = definition === undefined ? node?.title || field?.name || unreadable?.displayName
        : doc.graphs[definition]?.name || field?.name
      return { key: group.key,
        title: name === undefined ? message(node === undefined ? 'problems.scope.workflow' : 'executionLog.field.node')
          : definition === undefined ? name : [messageName('subgraph', name)],
        ...(context === undefined ? {} : { context: tNames('problems.inGroup', { group: context }) }),
        ...(group.places === undefined ? {} : { detail: message('problems.places', { count: group.places }) }), lines: view }
    })
  })
  const diagnosticFor = (group: NodeProblemGroup, diagnostic = group.lines[0]?.diagnostic): Diagnostic | undefined => {
    if (diagnostic === undefined || group.nodeId === undefined) return diagnostic
    return { ...diagnostic, anchor: { ...diagnostic.anchor,
      occurrence: { instancePath: (group.instancePath ?? []).map(asNodeId), node: asNodeId(group.nodeId) } } }
  }
  const fixAll = () => {
    if (blocks().length === 0 || missingPacks().length > 0 || missingModels() !== undefined) return undefined
    const action = props.fixes?.all([...new Set(groups().flatMap((group) => group.lines.map((line) => line.diagnostic)))])
    return action === undefined || action.disabled ? undefined : { label: action.label, icon: action.icon, run: () => void runFix(action) }
  }

  const missingPack = ([pack, nodes]: ReturnType<typeof missingPacks>[number]) => <section class="problem" data-pack={pack}>
    <h3>{packDisplayName(pack)}</h3>
    <ul><For each={nodes}>{(node) => <li>
      <span>{node.sourceClass}</span>
      <code>{node.graphId}/{node.nodeId}</code>
      <span class="imported-pack-status">{message('problems.importedPacks.installable')}</span>
    </li>}</For></ul>
    <ProductButton icon={Eye} variant="secondary" size="compact" disabled={install()?.phase === 'planning' || install()?.phase === 'applying'}
      onClick={() => void planInstall(pack)}>{message('problems.importedPacks.planOne')}</ProductButton>
  </section>

  return (
    <section ref={panel} class="rail-section" aria-label={message('shell.panel.problems.title')} tabIndex={-1} data-testid="problems-panel" data-native-text-scope>
      <Show when={!diagnosticsLoading()} fallback={<ProductLoading label={message('problems.loading')} />}>
      <ProductProblems label={message('shell.panel.problems.title')} scope={runDiagnostics() !== undefined || selectionOnly() ? 'selection' : 'workflow'}
        workflowLabel={message('problems.scope.workflow')} selectionLabel={message(runDiagnostics() !== undefined ? 'problems.scope.run' : 'problems.scope.selection')}
        emptyLabel={missingPacks().length > 0 || missingModels() !== undefined ? '' : message(selectionOnly() ? 'problems.emptySelection' : 'problems.emptyWorkflow')}
        showOnCanvasLabel={message('problems.action.showOnCanvas')} copyDetailsLabel={message('problems.action.copyDetails')}
        blocks={[...projectBlock(), ...blocks()]} fixAll={fixAll()} onScopeChange={(scope) => {
          props.app.runProblems.set(undefined)
          setSelectionOnly(scope === 'selection')
        }}
        reveal={reveal()} onReveal={() => props.app.problemReveal.set(undefined)}
        onActivate={(block) => {
          const group = groups().find((candidate) => candidate.key === block.key)
          const diagnostic = group === undefined ? undefined : diagnosticFor(group)
          if (diagnostic !== undefined) activateProblem(props.app, diagnostic)
        }}
        onCopyDetails={(block) => {
          const group = groups().find((candidate) => candidate.key === block.key)
          if (group !== undefined) void copyText(JSON.stringify(group.lines.map((line) => line.diagnostic), null, 2))
        }}
        onAction={(block, line, action) => {
          if (action === 'check-project-needs') { void props.app.retryProjectNeeds(line.key); return }
          const group = groups().find((candidate) => candidate.key === block.key)
          const problem = group?.lines.find((candidate) => candidate.diagnostic.data?.['problemFixKey'] === line.key ||
            problemBoxLineKey(candidate) === line.key)
          if (group === undefined || problem === undefined) return
          if (action === 'apply-problem-fix') {
            const fix = props.fixes?.forProblem(problem.diagnostic)
            if (fix !== undefined && !fix.disabled) void runFix(fix)
            return
          }
          if (action === 'trust-machine') {
            props.app.openMachineTrust(problem.diagnostic.data!['machine'] as string)
            return
          }
          const diagnostic = diagnosticFor(group, problem.diagnostic)!
          const tab = diagnosticFocusTarget(props.app.tabs.get(), props.app.activeTabId.get(), diagnostic)?.tab
          if (tab === undefined) return
          if (action === 'clear-unused-slots') {
            if (group.nodeId !== undefined) props.app.clearUnusedSlots(tab, group.graphId, [group.nodeId], group.instancePath)
          } else if (action === 'repeat-items' || action === 'use-one-item' || action === 'put-in-list') props.app.repairListInput(tab, diagnostic, action)
          else if (action === 'remove-wires') props.app.removeProblemWires(tab, diagnostic)
          else if (action === 'review-model') props.app.reviewModelDownload(tab, diagnostic)
          else if (action === 'model-management' || action === 'model-storage') props.app.openModelStorage(tab, diagnostic)
          else if (action === 'edit-field' || action === 'set-secret' || action === 'replace-secret') {
            activateProblem(props.app, diagnostic, line.row === undefined ? {} : { openField: line.row })
          } else {
            const input = diagnostic.data?.['input']
            activateProblem(props.app, diagnostic, typeof input === 'string' ? { openAssetInput: input } : {})
          }
        }} />
      <Show when={missingPacks().length > 0}>
        <section class="problems-group imported-packs-report" data-testid="imported-packs-report" data-severity="warning">
          <div class="problems-group-header">
            <span class="problems-group-title">{message('problems.importedPacks.title')}</span>
            <span class="problems-group-count">{missingPacks().length}</span>
          </div>
          <p>{message('problems.importedPacks.hint')}</p>
          <Show when={missingPacks().some(([pack]) => isDinksterPack(pack))}>
            <DinksterPackGroup count={missingPacks().filter(([pack]) => isDinksterPack(pack)).length} open={!missingPacks().some(([pack]) => !isDinksterPack(pack))}>
              <For each={missingPacks().filter(([pack]) => isDinksterPack(pack))}>{missingPack}</For>
            </DinksterPackGroup>
          </Show>
          <For each={missingPacks().filter(([pack]) => !isDinksterPack(pack))}>{missingPack}</For>
          <Show when={install()?.plan}>{(plan) => (
            <div class="problem-detail" data-testid="pack-install-review">
              <p>{message(plan().commands === undefined ? 'problems.importedPacks.reviewHint' : 'problems.importedPacks.terminalHint')}</p>
              <pre>{plan().review}</pre>
              <Show when={plan().commands}>{(commands) => <div class="dinkster-command-list">
                <For each={commands()}>{(command) => <ProductCommandBlock value={command} copy={async (text) => {
                  const review = install()
                  if (!review?.current()) throw new Error(message('projectNeeds.changed'))
                  try {
                    await copyText(text)
                    if (install() === review && review.current()) setInstall({ current: review.current, phase: 'review', plan: plan() })
                  } catch (error) {
                    if (install() === review && review?.current()) setInstall({ ...review, error: message('problems.importedPacks.copyFailed') })
                    throw error
                  }
                }} />}</For>
              </div>}</Show>
            </div>
          )}</Show>
          <Show when={install()?.error}>{(error) => (
            <ProductNotice tone={install()?.checkFailed ? 'warning' : 'error'}>{error()}</ProductNotice>
          )}</Show>
          <Show when={install()?.phase === 'planning' || install()?.phase === 'applying'}>
            <ProductNotice tone="status">{install()?.phase === 'applying'
              ? message('problems.importedPacks.applying') : <PackPreparationStatus progress={progress()} />}</ProductNotice>
          </Show>
          <ProductActionFooter>
            <Show when={install()?.phase === 'review'} fallback={
              <ProductButton icon={Eye} variant="secondary" size="compact"
                disabled={install()?.phase === 'planning' || install()?.phase === 'applying'}
                onClick={() => void planInstall()}>{message('problems.importedPacks.plan')}</ProductButton>
            }>
              <Show when={install()?.apply}>
                <ProductButton icon={Check} variant="primary" size="compact"
                  onClick={() => void install()?.apply?.()}>{message('problems.importedPacks.confirm')}</ProductButton>
              </Show>
            </Show>
            <Show when={install()?.phase === 'review' || install()?.phase === 'planning'}>
              <ProductButton icon={X} variant="ghost" size="compact"
                onClick={() => { preparationController?.abort(); setInstall(undefined) }}>{message('problems.importedPacks.cancel')}</ProductButton>
            </Show>
          </ProductActionFooter>
        </section>
      </Show>
      <Show when={missingModels()}>{(missing) => (
        <section class="problems-models" data-testid="workflow-model-problems">
          <div class="problems-models-header">
            <ProductButton variant="ghost" size="compact" class="problems-models-toggle"
              aria-expanded={modelsExpanded()} aria-controls={modelListId} onClick={() => setModelsExpanded((open) => !open)}>
              <ProductIcon icon={ChevronRight} />
              <span>{message(missing().models.length === 1 ? 'problems.modelsMissingOne' : 'problems.modelsMissing', { count: missing().models.length })}</span>
            </ProductButton>
            <ProductButton icon={Download} variant="secondary" size="compact" onClick={() => props.app.reviewModelDownload(missing().tab)}>
              {message('problems.action.reviewModel')}
            </ProductButton>
          </div>
          <div id={modelListId} class="problems-models-list" hidden={!modelsExpanded()}>
            <For each={missing().diagnostics}>{(diagnostic) => (
              <ProductButton variant="ghost" size="compact" class="problems-models-item" onClick={() => activateProblem(props.app, diagnostic)}>
                <span>{diagnostic.data!['name'] as string}</span>
                <span class="dinkster-model-download-meta">{modelKindLabel(diagnostic.data!['kind'] as string)}</span>
              </ProductButton>
            )}</For>
          </div>
        </section>
      )}</Show>
      </Show>
    </section>
  )
}
