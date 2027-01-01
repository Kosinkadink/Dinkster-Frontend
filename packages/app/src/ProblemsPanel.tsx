import type { ComponentProps } from 'solid-js'
import type { PanelDescriptor } from './panels.js'
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js'
import Eye from 'lucide-solid/icons/eye'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'
import ArrowLeftRight from 'lucide-solid/icons/arrow-left-right'
import X from 'lucide-solid/icons/x'
import type { LucideIcon } from 'lucide-solid'
import { asNodeId, canonicalJson, diag, diagnosticBlocksExecution, documentResolver, messageName, messageParts, subgraphDefIdOf, tNames, type Diagnostic, type ImportedNodePackResolution, type MessageName, type NodeSchema } from '@dinkster/core'
import { problemBoxLineKey, problemBoxLines } from './problem-box.js'
import { problemFields } from './problem-fields.js'
import { WORKFLOW_PRIORITY_READERS } from './workflow-thread.js'
import { sameExecutionDocument, WorkflowViewWorker } from './workflow-view-worker.js'
import { usedSchemasForMap } from './workflow-worker-snapshot.js'
import { problemBoxViewLines } from './NodeProblemBox.js'
import type { CompatSkip, PackInferenceUnavailable, PackPreparationProgress } from '@dinkster/client'
import { currentGraphId, diagnosticFocusTarget, isReadOnlyTab, viewInstancePath, type AppState, type DiagnosticFocusRequest, type ProjectNeedsReview, type ProjectPackInstallationReview } from './app-state.js'
import { compilerProblemMessage, groupNodeProblems, type NodeProblemGroup } from './problem-display.js'
import { useAppMessage, useAppNames } from './locale.js'
import { AppFailureError, failureMessage, ProjectNeedsCheckError } from './request-failure.js'
import { ProductButton } from './ProductControls.js'
import { PackPreparationStatus } from './PackPreparationStatus.js'
import { ProductActionFooter, ProductNotice } from './ProductForm.js'
import { useSignal } from './solid-adapter.js'
import { isProjectBackend } from './desktop-bridge.js'
import { activeProjectId } from './projects.js'
import { copyText, ProductButton as SharedButton, ProductCodeBlock, ProductDisclosure, ProductLoading, ProductProblems, type ProductProblemBlock, type ProductRole } from '@dinkster/ui'
import { packDisplayName } from './pack-display.js'

export function activateProblem(app: AppState, diagnostic: Diagnostic,
  editor: Pick<DiagnosticFocusRequest, 'openField' | 'openAssetInput' | 'openConversionReview'> = {}): void {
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
  readonly description?: string | undefined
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
  readonly diagnostics: () => readonly Diagnostic[]
  readonly compatSkips: () => readonly CompatSkip[]
  readonly packInferenceUnavailable?: () => readonly PackInferenceUnavailable[]
  readonly importedNodes?: () => readonly ImportedNodePackResolution[]
  readonly fixes?: ProblemFixActions
}

interface PackInstallReview {
  readonly current: () => boolean
  readonly phase: 'planning' | 'review' | 'applying' | 'error'
  readonly pack?: string
  readonly managed?: boolean
  readonly prepared?: ProjectPackInstallationReview
  readonly error?: string
  readonly checkFailed?: boolean
  readonly apply?: () => Promise<void>
  readonly separate?: () => Promise<void>
}

interface ProviderLookup {
  readonly nodeType: string
  readonly current: () => boolean
  readonly busy: boolean
  readonly providers?: readonly { readonly pack: string; readonly version: string }[]
  readonly error?: string
}

export function ProblemsPanel(props: ProblemsPanelProps) {
  const message = useAppMessage()
  const names = useAppNames()
  const tabs = useSignal(props.app.tabs)
  const activeTabId = useSignal(props.app.activeTabId)
  const tabTargets = useSignal(props.app.tabTargets)
  const diagnosticsLoading = useSignal(props.app.solveDiagnosticsLoading)
  const runRequest = useSignal(props.app.runProblems)
  const dependenciesChanged = useSignal(props.app.workflowChecks.workflowDependenciesChanged)
  const comparisonChanged = useSignal(props.app.compilePreviews.comparisonCompilesChanged)
  const modelDownloadsChanged = useSignal(props.app.modelDownloads.modelDownloadTasks)
  const projectNeeds = useSignal(props.app.projectNeeds.projectNeedsReview)
  const continuations = useSignal(props.app.projectNeeds.projectPackContinuations)
  const tabContinuation = () => continuations().get(activeTabId())
  const projectBackend = () => {
    const tab = props.app.activeTab()
    return tab !== undefined && isProjectBackend(props.app.backendForTab(tab).baseUrl, activeProjectId())
  }
  const installFailure = (error: unknown) => failureMessage(error)
  const runDiagnostics = createMemo(() => {
    dependenciesChanged(); comparisonChanged(); props.diagnostics()
    const request = runRequest()
    const tab = tabs().find((candidate) => candidate.id === activeTabId())
    return request !== undefined && tab?.id === request.tabId && sameExecutionDocument(request.document, tab.store.doc)
      ? props.app.workflowChecks.missingRunAssets(tab).diagnostics : undefined
  })
  const missingPacks = createMemo(() => {
    // An installed target awaiting sign-in must not offer another installation.
    if (tabContinuation()) return []
    const review = projectNeeds()
    return review !== undefined && isProjectBackend(review.backend.baseUrl, review.project.id)
      ? [...new Set(review.changes.map(({ pack }) => pack))].sort() : []
  })
  const unresolvedTypes = createMemo(() => {
    const review = projectNeeds()
    const tab = props.app.activeTab()
    const saved = tab && review?.backend === props.app.backendForTab(tab) && review.current() && review.needs.unreadable !== undefined
      ? (review.needs.nodeNeeds ?? []).filter((node) => node.status === 'unknown').map((node) => node.node) : []
    return [...new Set([...saved, ...(props.importedNodes?.() ?? [])
      .filter((node) => node.status !== 'installed' && !node.type.startsWith('#')).map((node) => node.type)])].sort()
  })
  const [providerLookup, setProviderLookup] = createSignal<ProviderLookup>()
  let providerController: AbortController | undefined
  const [install, setInstall] = createSignal<PackInstallReview>()
  const [progress, setProgress] = createSignal<PackPreparationProgress>()
  let preparationController: AbortController | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  const [documentTick, setDocumentTick] = createSignal(0)
  createEffect(() => {
    const tab = tabs().find((candidate) => candidate.id === activeTabId())
    const unsub = tab?.store.document?.subscribe(() => setDocumentTick((tick) => tick + 1))
    if (unsub !== undefined) onCleanup(unsub)
  })
  createEffect(() => {
    const lookup = providerLookup()
    const tab = props.app.activeTab()
    if (!lookup || !tab) return
    const backend = props.app.backendForTab(tab)
    const invalidate = () => { providerController?.abort(); setProviderLookup(undefined) }
    onCleanup(backend.connection.principalGeneration.subscribe(invalidate))
    onCleanup(backend.registry.subscribe(invalidate))
  })
  createEffect(() => {
    activeTabId()
    tabs()
    props.importedNodes?.()
    // An edit keeps the tab and its imported nodes, so the review must also follow the document.
    documentTick()
    if (install() && !install()!.current()) { preparationController?.abort(); setInstall(undefined) }
    if (providerLookup() && !providerLookup()!.current()) { providerController?.abort(); setProviderLookup(undefined) }
  })
  onCleanup(() => { providerController?.abort(); preparationController?.abort(); clearTimeout(expiry); setInstall(undefined) })
  const lookupProviders = async (nodeType: string): Promise<void> => {
    const tab = props.app.activeTab()
    if (!tab || isReadOnlyTab(tab) || !projectBackend() || tabContinuation()) return
    const backend = props.app.backendForTab(tab)
    const revision = tab.store.revision
    const document = tab.store.doc
    const registry = props.app.registryForTab(tab)
    const generation = backend.connection.principalGeneration.get()
    const current = (): boolean => {
      const live = props.app.liveTabContinuing(tab.store)
      return live !== undefined && props.app.activeTab() === live && props.app.backendForTab(live) === backend &&
        live.store.revision === revision && live.store.doc === document &&
        backend.connection.principalGeneration.get() === generation && props.app.registryForTab(live) === registry &&
        unresolvedTypes().includes(nodeType)
    }
    providerController?.abort()
    const controller = new AbortController()
    providerController = controller
    const request: ProviderLookup = { nodeType, current, busy: true }
    setProviderLookup(request)
    try {
      const providers = await backend.connection.api.packs.providers(nodeType, controller.signal)
      if (!controller.signal.aborted && providerLookup() === request && current())
        setProviderLookup({ ...request, busy: false, providers })
    } catch (error) {
      if (!controller.signal.aborted && providerLookup() === request && current())
        setProviderLookup({ ...request, busy: false, error: installFailure(error) })
    }
  }
  const prepareManaged = async (needs: ProjectNeedsReview, pack: string | undefined, scope: 'every-project' | 'only-project',
    current: () => boolean, controller: AbortController): Promise<void> => {
    clearTimeout(expiry)
    const request: PackInstallReview = { current, phase: 'planning', managed: true, ...(pack === undefined ? {} : { pack }) }
    setInstall(request)
    try {
      const prepared = await props.app.projectNeeds.reviewProjectPackInstallation(needs, controller.signal, (value) => {
        if (install() === request && current()) setProgress(value)
      }, scope)
      if (install() !== request || !current()) return
      if (performance.now() >= prepared.expiresAt) throw new AppFailureError({ key: 'search.installExpired', retryable: false })
      const review: PackInstallReview = { ...request, phase: 'review', prepared, apply: async () => {
        if (install() !== review || !current()) return
        clearTimeout(expiry)
        if (performance.now() >= prepared.expiresAt) {
          setInstall({ ...request, phase: 'error', error: message('search.installExpired') })
          return
        }
        const applying: PackInstallReview = { ...request, phase: 'applying' }
        setInstall(applying)
        try {
          await props.app.projectNeeds.applyReviewedProjectPacks(needs, prepared)
          if (install() === applying) setInstall(undefined)
        } catch (error) {
          if (install() === applying) setInstall({ ...request, phase: 'error', error: installFailure(error) })
        }
      }, separate: async () => {
        if (install() === review && current()) await prepareManaged(needs, pack, 'only-project', current, controller)
      } }
      setInstall(review)
      if (scope === 'only-project' || prepared.affectedProjects?.length === 0) await review.apply?.()
      else expiry = setTimeout(() => {
        if (install() === review) setInstall({ ...request, phase: 'error', error: message('search.installExpired') })
      }, Math.min(prepared.expiresAt - performance.now(), 2_147_483_647))
    } catch (error) {
      if (install() === request && current()) setInstall({ ...request, phase: 'error', error: installFailure(error) })
    }
  }
  const planInstall = async (selectedPack?: string, selectedVersion?: string) => {
    if (tabContinuation()) return
    if (selectedVersion === undefined && install()?.managed && install()?.phase === 'review' && install()?.pack === selectedPack) {
      preparationController?.abort()
      clearTimeout(expiry)
      setInstall(undefined)
      return
    }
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
    const managed = isProjectBackend(backend.baseUrl, activeProjectId())
    const request: PackInstallReview = { current, phase: 'planning', managed, ...(selectedPack === undefined ? {} : { pack: selectedPack }) }
    preparationController?.abort()
    clearTimeout(expiry)
    const controller = new AbortController()
    preparationController = controller
    setProgress(undefined)
    setInstall(request)
    try {
      const previous = projectNeeds()
      const packs = selectedPack !== undefined && selectedVersion !== undefined ? [{ pack: selectedPack, version: selectedVersion }]
        : missingPacks().filter((pack) => selectedPack === undefined || pack === selectedPack)
        .map((pack) => ({ pack, version: previous?.current()
          ? previous.requested?.find((selection) => selection.pack === pack)?.version ?? null : null }))
      await props.app.projectNeeds.checkProjectNeeds(backend, packs, () => install() === request && current())
      if (install() === request && current()) {
        const needs = props.app.projectNeeds.projectNeedsReview.get()
        if (needs?.backend !== backend || !needs.current()) throw new AppFailureError({ key: 'projectNeeds.changed', retryable: false })
        if (managed) {
          if (needs.changes.length === 0) {
            await props.app.projectNeeds.enableReviewedProjectPacks(needs)
            if (install() === request) setInstall(undefined)
            return
          }
          await prepareManaged(needs, selectedPack, 'every-project', current, controller)
          return
        }
        setInstall(undefined)
        props.app.modalPanel.set('')
      }
    } catch (error) {
      if (install() === request && current()) setInstall({ ...request, phase: 'error', error: installFailure(error), checkFailed: error instanceof ProjectNeedsCheckError })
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
    ...props.compatSkips().map((skip) => diag('info', 'schema', 'pack.compatSkipped', `${packDisplayName(skip.packId)}: ${skip.reason}`, { data: { ...skip } })),
    ...(props.packInferenceUnavailable?.() ?? []).map((pack) => diag(
      'warning', 'schema', 'pack.inferenceUnavailable', `${pack.pack}: ${pack.reason}`,
      { data: { providers: pack.providers } },
    )),
  ])
  const listedDiagnostics = createMemo(() => {
    tabTargets()
    const tab = tabs().find((entry) => entry.id === activeTabId())
    const backend = tab ? props.app.backendForTab(tab) : undefined
    return [...new Set([...props.diagnostics(), ...packDiagnostics(), ...(runDiagnostics() ?? [])])]
      .filter((entry) => entry.origin !== 'action' && entry.code !== 'project.needsCheck' &&
        !entry.code.startsWith('workspace.recovery.') &&
        !(entry.code === 'project.needs' && entry.data?.['backendId'] !== backend?.id) &&
        !(entry.code === 'project.needs' && projectNeeds()?.changes.length && projectBackend()))
  })
  const failedActions = () => props.diagnostics().filter((entry) => entry.origin === 'action')
  const actionKey = (entry: Diagnostic): string => JSON.stringify([entry.code, entry.data?.['actionScope']])
  const actionBlocks = (): ProductProblemBlock[] => failedActions().map((entry) => ({
    key: actionKey(entry), group: 'actions', title: '', notice: true,
    lines: [{
      key: actionKey(entry), kind: 'error', message: compilerProblemMessage(entry, undefined, undefined) ?? entry.message,
      actions: [
        ...((entry.data?.['appFailure'] as { detail?: string } | undefined)?.detail
          ? [{ id: 'copy-action-details', label: message('problems.action.copyDetails') }] : []),
        { id: 'dismiss-action', label: message('problems.action.dismiss'), icon: X },
      ],
    }],
  }))
  const expandedDetails = new WeakSet<Diagnostic>()
  const diagnosticDetails = (block: ProductProblemBlock) => {
    const entries = block.group === 'actions'
      ? failedActions().filter((candidate) => actionKey(candidate) === block.key)
      : groups().find((candidate) => candidate.key === block.key)?.lines.map((line) => line.diagnostic) ?? []
    return <For each={entries}>{(entry) => {
      const detail = (entry.data?.['appFailure'] as { detail?: string } | undefined)?.detail ??
        (entry.data?.['appMessage'] !== undefined && typeof entry.data['detail'] === 'string' ? entry.data['detail'] : undefined)
      return <Show when={detail}>{(value) => <div class="dinkster-problem-details">
        <ProductDisclosure title={message('runs.details')} open={expandedDetails.has(entry)}
          onToggle={(open) => { if (open) expandedDetails.add(entry); else expandedDetails.delete(entry) }}>
          <ProductCodeBlock value={value()} />
        </ProductDisclosure>
      </div>}</Show>
    }}</For>
  }
  const recoveryProblems = () => props.diagnostics().filter((entry) => entry.code.startsWith('workspace.recovery.'))
  const recoveryBlock = (): ProductProblemBlock[] => recoveryProblems().length === 0 ? [] : [{
    key: 'workflow-recovery', group: 'dinkster', title: '', notice: true, lines: recoveryProblems().map((entry) => ({
      key: entry.data?.['recoveredTabId'] === undefined ? entry.code : `${entry.code}:${entry.data['recoveredTabId']}`,
      kind: 'warning', message: entry.message,
      actions: entry.code === 'workspace.recovery.storageFailed' ? [{ id: 'save-recovery', label: message('command.workflow.save') }] : [],
    })),
  }]
  const projectChecks = () => props.diagnostics().filter((entry) => entry.code === 'project.needsCheck')
  const projectBlock = (): ProductProblemBlock[] => projectChecks().length === 0 ? [] : [{
    key: 'project-needs-check', group: 'dinkster', title: message('problems.scope.project'), lines: projectChecks().map((entry) => ({
      key: String(entry.data?.['backendId']), kind: 'warning', working: entry.data?.['checking'] === true,
      message: message(entry.data?.['checking'] === true ? 'projectNeeds.checking' : 'projectNeeds.checkFailed'),
      actions: entry.data?.['checking'] === true ? [] : [{ id: 'check-project-needs', label: message('problemFix.checkAgain'), icon: RotateCw }],
    })),
  }]
  const groups = createMemo(() => {
    documentTick()
    const tab = tabs().find((candidate) => candidate.id === activeTabId())
    if (tab === undefined) return []
    const categories = new Map<string | undefined, Diagnostic[]>()
    for (const diagnostic of listedDiagnostics()) {
      const missing = diagnostic.code === 'asset.availability.missing' || diagnostic.code === 'widget.ASSET.unresolvedImport'
      const model = diagnostic.code === 'model.availability.missing' ||
        missing && String(diagnostic.data?.['kind'] ?? diagnostic.data?.['expectedKind'] ?? '').startsWith('model/')
      const engine = diagnostic.origin === 'collab' || diagnostic.origin === 'extension' ||
        /^(?:pack\.|backend\.|supervisor\.)/u.test(diagnostic.code)
      const category = model ? 'models' : missing ? 'files'
        : engine ? 'dinkster' : diagnostic.origin === 'runtime' ? 'run' : diagnosticBlocksExecution(diagnostic) ? 'stops' : undefined
      const entries = categories.get(category) ?? []
      entries.push(diagnostic)
      categories.set(category, entries)
    }
    return [...categories].flatMap(([category, diagnostics]) =>
      groupNodeProblems(diagnostics, tab.store.doc, currentGraphId(tab), viewInstancePath(tab)).map((group) =>
        ({ ...group, category, key: JSON.stringify([category, group.key]) })))
  })
  const problemReveal = useSignal(props.app.problemReveal)
  createEffect(() => {
    if (problemReveal() !== undefined) {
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
  const fieldWorker = new WorkflowViewWorker(undefined,
    problemFields, () => setFieldTick((tick) => tick + 1), {
      executionOnly: true,
      ...(props.app.workflowThreads === undefined ? {} : {
        thread: { pool: props.app.workflowThreads, kind: 'problemFields', priority: WORKFLOW_PRIORITY_READERS },
      }),
    })
  onCleanup(() => fieldWorker.dispose())
  const emptySchemas = new Map<string, NodeSchema>()
  const fields = createMemo(() => {
    documentTick()
    fieldTick()
    const tab = tabs().find((candidate) => candidate.id === activeTabId())
    if (tab === undefined) { fieldWorker.dispose(); return undefined }
    const registry = props.app.registryForTab(tab)
    const input = { document: tab.store.doc, schemas: usedSchemasForMap(tab.store.doc, registry?.schemas ?? emptySchemas, props.app.virtualNodeSchemas?.()),
      authoritativeSchemas: registry !== undefined,
      typeAcceptance: registry?.resolve.typeAcceptance?.(), groups: groups().map(({ members: _members, ...group }) => ({
        ...group,
        lines: group.lines.map((line) => {
          // Ownership belongs to the page; Symbol owners cannot cross a worker boundary.
          const { owner: _owner, ...diagnostic } = line.diagnostic as Diagnostic & { owner?: unknown }
          return { ...line, diagnostic }
        }),
      })) }
    // Keep the last field actions mounted during a scan. Repairs recheck the live document on click.
    return fieldWorker.snapshot(tab.id, input, JSON.stringify(input.groups)).result
  })
  const blocks = createMemo(() => {
    documentTick()
    modelDownloadsChanged()
    const tab = tabs().find((candidate) => candidate.id === activeTabId())
    if (tab === undefined) return []
    const doc = tab.store.doc
    const registry = props.app.registryForTab(tab)
    const missingModels = props.app.workflowChecks.missingWorkflowModels(tab)?.models
    const resolve = documentResolver(doc, (type) => registry?.resolve(type))
    const evaluated = fields()
    return groups().map((group): ProductProblemBlock => {
      const graph = doc.graphs[group.graphId]
      const node = group.nodeId === undefined ? undefined : graph?.nodes[group.nodeId]
      const field = evaluated?.get(group.key)
      const rows = (field?.rows ?? []).map((row) => ({ ...row,
        name: row.record === undefined ? row.name : message('canvas.record.fieldOf', { record: row.record }),
      }))
      const lines = problemBoxLines(group.lines, rows, () => '', (line) => {
        const compilerMessage = compilerProblemMessage(line.diagnostic, doc, registry, (type) => props.app.removedNodeNote(tab, type))
        if (compilerMessage !== undefined) return compilerMessage
        const prefix = group.nodeId === undefined || line.row === undefined ? undefined : `${group.nodeId}.${line.row}: `
        return prefix !== undefined && line.diagnostic.message.startsWith(prefix)
          ? line.diagnostic.message.slice(prefix.length) : line.diagnostic.message
      }, { document: doc, resolve, readOnly: isReadOnlyTab(tab),
        wireCounts: field?.wireCounts ?? new Map(),
        listRepairs: field?.listRepairs ?? new Map(), ...(group.nodeId === undefined ? {} : {
        occurrence: { instancePath: (group.instancePath ?? []).map(asNodeId), node: asNodeId(group.nodeId) },
      }) }).map((line) => {
        const key = line.problem.diagnostic.data?.['problemFixKey']
        return typeof key === 'string' ? { ...line, key } : line
      }).sort((a, b) => Number(b.kind === 'error') - Number(a.kind === 'error'))
      const view = problemBoxViewLines(lines, message, names).map((line, index) => {
        const diagnostic = lines[index]!.problem.diagnostic
        const decline = diagnostic.data?.['conversionDecline'] as { kind?: string } | undefined
        if (decline?.kind === 'review') return { ...line, actions: [
          { id: 'review-conversion', label: message('conversion.review'), icon: ArrowLeftRight },
        ] }
        if (diagnostic.code === 'schema.unresolvedType' && decline?.kind === 'registryUnavailable') {
          const pending = useSignal(props.app.backendForTab(tab).comfyTranslationsLoading)
          return { ...line, actions: [{ id: 'retry-conversion', label: message('product.tryAgain'),
            icon: pending() ? undefined : RotateCcw, pending: pending(), disabled: isReadOnlyTab(tab) }] }
        }
        const fix = props.fixes?.forProblem(diagnostic)
        if (fix === undefined && (group.category === 'files' || group.category === 'models')) {
          const data = diagnostic.data
          const requirement = missingModels?.find((model) =>
            model.name === data?.['name'] && model.kind === data?.['kind'] && model.asset?.digest === data?.['digest'])
          const state = requirement === undefined ? undefined
            : props.app.modelDownloads.modelDownloadStateFor(props.app.backendForTab(tab), requirement).get()
          const source = state?.source ?? (state?.plan !== undefined && 'source' in state.plan ? state.plan.source : undefined) ?? state?.job?.source
          const action = line.actions.find((action) => action.id === (source === undefined ? 'locate-asset' : 'review-model'))
          return { ...line, actions: action === undefined ? line.actions : [{ ...action,
            label: message(source === undefined ? 'problems.action.choose' : 'problems.action.download') }] }
        }
        return fix === undefined ? { ...line, kind: diagnostic.severity === 'info' ? 'info' as const : line.kind }
          : { ...line, message: fix.message ?? line.message, actions: fix.disabled ? [] : [{ id: 'apply-problem-fix', label: fix.label, icon: fix.icon, intent: fix.intent, description: fix.description,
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
      const importedName = group.lines.map((line) => line.diagnostic.data?.['nodeName']).find((name) => typeof name === 'string')
      const definition = node === undefined ? undefined : subgraphDefIdOf(node.type)
      const name = group.members !== undefined ? message('problems.nodes', { count: group.members.length })
        : definition === undefined ? node?.title || field?.name || unreadable?.displayName || importedName
        : doc.graphs[definition]?.name || field?.name
      return { key: group.key, ...(group.category === undefined ? {} : { group: group.category }),
        ...(group.members === undefined ? {} : { count: group.members.length }),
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
  const [conversionNodesOpen, setConversionNodesOpen] = createSignal(false)
  createEffect(() => { activeTabId(); setConversionNodesOpen(false) })
  const conversionDetails = (block: ProductProblemBlock) => {
    const group = () => groups().find((candidate) => candidate.key === block.key)
    const unavailable = () => group()?.lines.some((line) => line.diagnostic.code === 'schema.unresolvedType' &&
      (line.diagnostic.data?.['conversionDecline'] as { kind?: string } | undefined)?.kind === 'registryUnavailable')
    return <Show when={unavailable() && group()?.members}><Show keyed when={tabs().find((tab) => tab.id === activeTabId())}>{(tab) => {
      return <div class="dinkster-problem-details">
        <Show when={group()?.members}>{(members) => <ProductDisclosure open={conversionNodesOpen()} onToggle={setConversionNodesOpen}
          title={message('problems.showNodes', { count: members().length })}>
          <For each={members()}>{(member) => {
            const node = member.nodeId === undefined ? undefined : tab.store.doc.graphs[member.graphId]?.nodes[member.nodeId]
            const name = node?.title || member.lines[0]?.diagnostic.data?.['nodeName'] || message('executionLog.field.node')
            return <SharedButton density="panel" onClick={() => {
              const diagnostic = diagnosticFor(member)
              if (diagnostic !== undefined) activateProblem(props.app, diagnostic)
            }}>{String(name)}</SharedButton>
          }}</For>
        </ProductDisclosure>}</Show>
      </div>
    }}</Show></Show>
  }
  const fixAll = () => {
    if (blocks().length === 0 || missingPacks().length > 0) return undefined
    const action = props.fixes?.all([...new Set(groups().flatMap((group) => group.lines.map((line) => line.diagnostic)))])
    return action === undefined || action.disabled ? undefined : { label: action.label, icon: action.icon, run: () => void runFix(action) }
  }

  const packBlocks = (): ProductProblemBlock[] => {
    const tab = tabs().find((candidate) => candidate.id === activeTabId())
    if (tab === undefined) return []
    return missingPacks().map((pack) => ({
      key: `pack:${pack}`, group: 'packs', title: packDisplayName(pack),
      lines: [{ key: pack, kind: 'warning', message: message('projectNeeds.title'),
        actions: [{ id: 'plan-pack', label: message(projectBackend()
          ? 'problems.action.install' : 'problems.importedPacks.planOne'), icon: projectBackend() ? undefined : Eye,
          pressed: install()?.managed && install()?.pack === pack && install()?.phase === 'review',
          disabled: install()?.phase === 'planning' || install()?.phase === 'applying' ||
            props.app.projectNeeds.projectPackInstallations.has(props.app.backendForTab(tab)) }] }],
    }))
  }
  const providerBlocks = (): ProductProblemBlock[] => {
    const tab = tabs().find((candidate) => candidate.id === activeTabId())
    if (!tab || unresolvedTypes().length === 0 || isReadOnlyTab(tab) || tabContinuation()) return []
    return unresolvedTypes().map((nodeType) => ({
      key: `provider:${nodeType}`, group: 'packs', title: nodeType,
      lines: [{ key: nodeType, kind: 'warning', message: '', actions: projectBackend() ? [{
        id: 'find-providers', label: message('problems.providers.lookup'), icon: Eye,
        disabled: providerLookup()?.busy || install()?.phase === 'planning' || install()?.phase === 'applying',
      }] : [] }],
    }))
  }
  const allBlocks = createMemo(() => [...recoveryBlock(), ...blocks(), ...packBlocks(), ...providerBlocks(), ...projectBlock(), ...actionBlocks()])
  const installationDetails = () => <div class="dinkster-problem-details">
    <Show when={install()?.error}>{(error) => <ProductNotice tone="error">{error()}</ProductNotice>}</Show>
    <Show when={install()?.phase === 'planning' || install()?.phase === 'applying'}>
      <p role="status">{install()?.phase === 'applying' ? message('problems.importedPacks.applying') : <PackPreparationStatus progress={progress()} />}</p>
    </Show>
    <Show when={install()?.phase === 'review' && install()?.prepared}>{(prepared) =>
      <div class="dinkster-problem-choice">
        <p>{prepared().affectedProjects === null ? message('projectNeeds.environmentUnknownPacks', {
          subject: install()?.pack === undefined ? message('problems.packSubject', { count: missingPacks().length }) : packDisplayName(install()!.pack!),
        }) : message('projectNeeds.environmentSharedPacks', {
          subject: install()?.pack === undefined ? message('problems.packSubject', { count: missingPacks().length }) : packDisplayName(install()!.pack!),
          count: prepared().affectedProjects!.length, names: prepared().affectedProjects!.map((project) => project.name).join(', '),
        })}</p>
        <div class="dinkster-actions">
          <SharedButton fill="solid" density="panel" onClick={() => void install()?.apply?.()}>{message('problems.action.install')}</SharedButton>
          <SharedButton density="panel" onClick={() => void install()?.separate?.()}>{message('problems.action.installSeparately')}</SharedButton>
        </div>
        <p>{message('projectNeeds.environmentSeparate')}</p>
      </div>
    }</Show>
  </div>
  const providerDetails = (block: ProductProblemBlock) => <Show when={providerLookup() && block.key === `provider:${providerLookup()!.nodeType}`}>
    <div class="dinkster-problem-details">
      <Show when={providerLookup()?.busy}><ProductLoading label={message('problems.providers.loading')} /></Show>
      <Show when={providerLookup()?.error}>{(error) => <ProductNotice tone="error" onDismiss={() => setProviderLookup(undefined)}>{error()}</ProductNotice>}</Show>
      <Show when={providerLookup()?.providers}>{(providers) => <>
        <p>{message(providers().length === 0 ? 'problems.providers.empty' : 'problems.providers.candidates')}</p>
        <For each={providers()}>{(provider) => <SharedButton density="panel"
          disabled={install()?.phase === 'planning' || install()?.phase === 'applying'}
          onClick={() => {
            const lookup = providerLookup()
            if (!lookup?.current()) return
            setProviderLookup(undefined)
            void planInstall(provider.pack, provider.version)
          }}>{message('problems.providers.review', provider)}</SharedButton>}</For>
      </>}</Show>
      <SharedButton density="panel" onClick={() => {
        providerController?.abort(); setProviderLookup(undefined)
      }}>{message('problems.importedPacks.cancel')}</SharedButton>
    </div>
  </Show>

  return (
    <section ref={panel} class="rail-section" aria-label={message('shell.panel.problems.title')} tabIndex={-1} data-testid="problems-panel" data-native-text-scope>
      <Show when={tabContinuation()}>{(pending) => <ProductNotice tone={pending().error ? 'warning' : 'status'}>
        <p>{pending().error ?? message('projectNeeds.reconnectingInstalled')}</p>
        <Show when={!pending().busy}><SharedButton density="panel" onClick={() => void pending().retry()}>{message('projectNeeds.retryReconnect')}</SharedButton></Show>
      </ProductNotice>}</Show>
      <Show when={!diagnosticsLoading() || allBlocks().length > 0} fallback={<ProductLoading label={message('problems.loading')} />}>
      <ProductProblems label={message('shell.panel.problems.title')}
        emptyLabel={message('problems.emptyWorkflow')}
        showOnCanvasLabel={message('problems.action.showOnCanvas')} copyDetailsLabel={message('problems.action.copyDetails')}
        groups={[
          ...(recoveryProblems().length > 0 ? [{ key: 'dinkster', title: message('problems.group.dinkster'), kind: 'info' as const }] : []),
          { key: 'stops', title: message('problems.group.stops'), kind: 'error' },
          { key: 'actions', title: message('problems.group.actions'), kind: 'error' },
          ...(recoveryProblems().length === 0 ? [{ key: 'dinkster', title: message('problems.group.dinkster'), kind: 'info' as const }] : []),
          { key: 'files', title: message('problems.group.files') },
          { key: 'models', title: message('problems.group.models') },
          { key: 'packs', title: message('problems.group.packs'), ...(missingPacks().length > 0 && projectBackend() ? { action: {
            label: message('problems.action.installAll'), run: () => void planInstall(),
            pressed: install()?.managed === true && install()?.pack === undefined && install()?.phase === 'review',
            disabled: install()?.phase === 'planning' || install()?.phase === 'applying' ||
              props.app.projectNeeds.projectPackInstallations.has(props.app.backendForTab(props.app.activeTab()!)),
          } } : {}) },
          { key: 'run', title: message('problems.group.run'), open: false },
        ]}
        blocks={allBlocks()} fixAll={fixAll()}
        groupDetails={(group) => <Show when={group.key === 'packs'}>
          <Show when={unresolvedTypes().length > 0}><div class="dinkster-problem-details"><p>{message(projectBackend()
            ? 'problems.providers.hint' : 'problems.importedPacks.hint')}</p></div></Show>
          <Show when={install()?.managed && install()?.pack === undefined}>{installationDetails()}</Show>
        </Show>}
        details={(block) => <>{diagnosticDetails(block)}{conversionDetails(block)}{providerDetails(block)}<Show when={install()?.managed && block.key === `pack:${install()?.pack}`}>{installationDetails()}</Show></>}
        reveal={reveal()} onReveal={() => props.app.problemReveal.set(undefined)}
        onActivate={(block) => {
          const group = groups().find((candidate) => candidate.key === block.key)
          const diagnostic = group === undefined ? undefined : diagnosticFor(group)
          if (diagnostic !== undefined) activateProblem(props.app, diagnostic)
        }}
        onCopyDetails={(block) => {
          const group = groups().find((candidate) => candidate.key === block.key)
          if (group !== undefined) return copyText(JSON.stringify(group.lines.map((line) => line.diagnostic), null, 2))
        }}
        onAction={(block, line, action) => {
          if (action === 'dismiss-action') {
            const entry = failedActions().find((candidate) => actionKey(candidate) === line.key)
            props.app.problems.keep((problem) => problem !== entry)
            return
          }
          if (action === 'copy-action-details') {
            const entry = failedActions().find((candidate) => actionKey(candidate) === line.key)
            void copyText((entry?.data?.['appFailure'] as { detail?: string } | undefined)?.detail ?? '')
            return
          }
          if (action === 'save-recovery') {
            const ids = recoveryProblems().find((entry) => entry.code === line.key)?.data?.['tabIds']
            if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') void props.app.saveWorkflow(id)
            return
          }
          if (action === 'find-providers') { void lookupProviders(line.key); return }
          if (action === 'plan-pack') { void planInstall(line.key); return }
          if (action === 'check-project-needs') { void props.app.projectNeeds.retryProjectNeeds(line.key); return }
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
          if (action === 'retry-conversion') {
            const tab = props.app.activeTab()
            if (tab !== undefined && !isReadOnlyTab(tab)) void props.app.retryComfyTranslations(props.app.backendForTab(tab))
            return
          }
          const diagnostic = diagnosticFor(group, problem.diagnostic)!
          if (action === 'review-conversion') {
            activateProblem(props.app, diagnostic, { openConversionReview: true })
            return
          }
          const tab = diagnosticFocusTarget(props.app.tabs.get(), props.app.activeTabId.get(), diagnostic)?.tab
          if (tab === undefined) return
          if (action === 'clear-unused-slots') {
            if (group.nodeId !== undefined) props.app.clearUnusedSlots(tab, group.graphId, [group.nodeId], group.instancePath)
          } else if (action === 'repeat-items' || action === 'use-one-item' || action === 'put-in-list') props.app.repairListInput(tab, diagnostic, action)
          else if (action === 'remove-wires') props.app.removeProblemWires(tab, diagnostic)
          else if (action === 'review-model') props.app.modelDownloads.reviewModelDownload(tab, problem.diagnostic)
          else if (action === 'model-management' || action === 'model-storage') props.app.modelDownloads.openModelStorage(tab, diagnostic)
          else if (action === 'edit-field' || action === 'set-secret' || action === 'replace-secret') {
            activateProblem(props.app, diagnostic, line.row === undefined ? {} : { openField: line.row })
          } else {
            const input = diagnostic.data?.['input']
            activateProblem(props.app, diagnostic, typeof input === 'string' ? { openAssetInput: input } : {})
          }
        }} />
      <Show when={missingPacks().length > 0 && !projectBackend()}>
        <section class="problems-group imported-packs-report" data-testid="imported-packs-report" data-severity="warning">
          <Show when={install()?.error}>{(error) => (
            <ProductNotice tone={install()?.checkFailed ? 'warning' : 'error'}>{error()}</ProductNotice>
          )}</Show>
          <Show when={install()?.phase === 'planning' || install()?.phase === 'applying'}>
            <ProductNotice tone="status">{install()?.phase === 'applying'
              ? message('problems.importedPacks.applying') : <PackPreparationStatus progress={progress()} />}</ProductNotice>
          </Show>
          <ProductActionFooter>
            <ProductButton icon={Eye} variant="secondary" size="compact"
              disabled={install()?.phase === 'planning' || install()?.phase === 'applying'}
              onClick={() => void planInstall()}>{message('problems.importedPacks.plan')}</ProductButton>
            <Show when={install()?.phase === 'review' || install()?.phase === 'planning'}>
              <ProductButton icon={X} variant="ghost" size="compact"
                onClick={() => { preparationController?.abort(); setInstall(undefined) }}>{message('problems.importedPacks.cancel')}</ProductButton>
            </Show>
          </ProductActionFooter>
        </section>
      </Show>
      </Show>
    </section>
  )
}

export function problemsPanel(context: {
  message: (key: string) => string
  indicator: NonNullable<PanelDescriptor['indicator']>
  props: () => ComponentProps<typeof ProblemsPanel>
}): PanelDescriptor {
  return {
    id: 'problems',
    get title() { return context.message('shell.panel.problems.title') },
    placement: 'rail',
    allowedPlacements: ['dock', 'rail', 'bottom', 'floating', 'window'],
    order: 20,
    indicator: context.indicator,
    component: () => <ProblemsPanel {...context.props()} />,
  }
}
