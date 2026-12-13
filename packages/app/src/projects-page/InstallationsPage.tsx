import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show, type JSX } from 'solid-js'
import Ellipsis from 'lucide-solid/icons/ellipsis'
import Square from 'lucide-solid/icons/square'
import ExternalLink from 'lucide-solid/icons/external-link'
import {
  createPageLoad,
  retainedPageRead,
  invalidatePageReads,
  PageLoadError,
  ProductButton,
  ProductErrorBanner,
  ProductInlineProblem,
  ProductList,
  ProductListRow,
  ProductMenu,
  ProductPageAnswer,
  ProductPageLoad,
  ProductPanel,
  ProductPanelMessage,
  ProductPath,
  ProductProjectFacts,
  ProductProjectHeader,
  ProductProjectListHeader,
  ProductProjectRows,
  ProductProjectSection,
  ProductProjectsView,
  ProductToast,
  useProductStrings,
} from '@dinkster/ui'
import { activeLocale, formatByteSize } from '@dinkster/core'
import { requestFailure, requestFetch } from '@dinkster/client'
import { useAppMessage } from '../locale.js'
import { useSignal } from '../solid-adapter.js'
import { SetupForm, type SetupStatus } from '../SetupForm.js'
import { pageLoadFailure } from '../request-failure.js'
import type { EngineState, PageInstallation, ProjectsSource } from './ProjectsPage.js'
import { InstallationSandbox } from './InstallationSandbox.js'
import { createInstallationJobs, InstallationRestore } from './InstallationRestore.js'
import { InstallationMove } from './InstallationMove.js'
import { InstallationDevelopment } from './InstallationDevelopment.js'
import { InstallationRemove } from './InstallationRemove.js'
import { RenameDialog } from './RenameDialog.js'
import { setupJobActive, type SetupJob } from '../setup-job.js'
import { isLibraryPauseErrorText } from '../home-recovery.js'
import { desktopBridge } from '../desktop-bridge.js'
import { windowBarPlatform } from '../ShellChrome.js'
import { installationKey, installationReference } from '../shell-route.js'
import { WslModelCopy } from '../wsl-job.js'
import ArchiveRestore from 'lucide-solid/icons/archive-restore'
import CircleArrowUp from 'lucide-solid/icons/circle-arrow-up'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'
import X from 'lucide-solid/icons/x'

const fetchRequest = requestFetch((url, init) => fetch(url, init))

interface InstallationFacts {
  readonly host: { readonly kind: 'local' | 'wsl'; readonly distribution?: string }
  readonly build: { readonly version: string; readonly variant: string; readonly label: string;
    readonly release: string; readonly baseId: string; readonly source: string } | null
}

interface InstallationSpace {
  readonly space: { readonly allocatedBytes: number | null }
}

function SelectedInstallationHeader(props: { readonly root: string; readonly locator?: string | undefined; readonly name: string; readonly status: string; readonly revision?: number | undefined; readonly actions?: JSX.Element }) {
  const message = useAppMessage()
  const strings = useProductStrings()
  const usage = createPageLoad<{ readonly projects: number | null }>()
  const read = createMemo(() => retainedPageRead(fetch, JSON.stringify(['installation-usage', installationKey(props)]), async () => {
    try {
      const response = await fetchRequest(`/supervisor/installations/usage?${new URLSearchParams(installationReference(props))}`, { cache: 'no-store' })
      if (!response.ok) throw await requestFailure(response, true, { logDetail: true })
      return await response.json() as { readonly projects: number | null }
    } catch (failure) {
      throw pageLoadFailure(failure, message('installations.usageFailed'), message('request.access.usage'))
    }
  }))
  const refresh = () => { void usage.load(read()) }
  createEffect(() => { void props.revision; refresh() })
  onMount(() => {
    globalThis.addEventListener('focus', refresh)
    onCleanup(() => globalThis.removeEventListener('focus', refresh))
  })
  const detail = () => {
    if (usage.value() === undefined) return usage.error() ? undefined : strings.loading
    const count = usage.value()?.projects
    return count == null ? undefined : message('installations.usedBy', { count })
  }
  return <ProductProjectHeader title={props.name} subtitle={props.status} detail={detail()}
    actions={props.actions} problem={<Show when={usage.error()}>{(error) => <ProductInlineProblem message={error().message} retryPresentation="text"
      onRetry={!(error() instanceof PageLoadError) || (error() as PageLoadError).retryable ? refresh : undefined} retryDisabled={usage.pending()} />}</Show>} />
}

interface InstallationHistory {
  readonly current: number | null
  readonly history: readonly {
    readonly id: number
    readonly kind?: 'activation' | 'import'
    readonly buildKind?: 'development'
    readonly generation: number
    readonly reason: string
    readonly timestamp: string
    readonly snapshot: { readonly engine: { readonly version: string } }
  }[]
}

function SelectedInstallationHistory(props: { readonly root: string; readonly locator?: string | undefined; readonly revision?: number | undefined; readonly onRestore: (entry: number, time: string) => void; readonly disabled: boolean }) {
  const message = useAppMessage()
  const locale = useSignal(activeLocale)
  const page = createPageLoad<InstallationHistory>()
  const read = createMemo(() => retainedPageRead(fetch, JSON.stringify(['installation-history', installationKey(props)]), async () => {
    try {
      const response = await fetchRequest(`/supervisor/installations/history?${new URLSearchParams(installationReference(props))}`, { cache: 'no-store' })
      if (!response.ok) throw await requestFailure(response)
      return await response.json() as InstallationHistory
    } catch (failure) {
      throw pageLoadFailure(failure, message('installations.history.readFailed'))
    }
  }))
  const refresh = () => { void page.load(read()) }
  createEffect(() => { void props.revision; refresh() })
  onMount(() => {
    globalThis.addEventListener('focus', refresh)
    onCleanup(() => globalThis.removeEventListener('focus', refresh))
  })
  const title = (entry: InstallationHistory['history'][number]) => {
    if (entry.buildKind === 'development') return message('installations.history.development')
    const reason = entry.kind === 'import' ? 'import' : entry.reason
    const key = `installations.history.event.${reason}`
    const label = message(key, { version: entry.snapshot.engine.version })
    return label === key ? message('installations.history.recorded', { version: entry.snapshot.engine.version }) : label
  }

  return <ProductPageLoad page={page} read={read()} loadingLabel={message('installations.history.loading')}>
    {() => <Show when={page.value()?.history.length}>
      <ProductProjectSection title={message('installations.history.title')}>
        <ProductPanel fill="quiet">
          <ProductList variant="plain" label={message('installations.history.title')}>
            <For each={[...(page.value()?.history ?? [])].reverse()}>{(entry) => <ProductListRow title={title(entry)}
              description={<time dateTime={entry.timestamp}>{new Date(entry.timestamp).toLocaleString(locale().tag, { dateStyle: 'medium', timeStyle: 'short' })}</time>}
              trailing={entry.kind !== 'import' && entry.generation === page.value()?.current ? message('installations.history.current') : undefined}
              action={entry.kind !== 'import' && entry.generation === page.value()?.current ? undefined : <Show when={!props.disabled && !page.pending() && !page.error()}><ProductButton density="panel" icon={ArchiveRestore}
                onClick={() => props.onRestore(entry.id, entry.timestamp)}>{message('installations.restore.title')}</ProductButton></Show>} />}</For>
          </ProductList>
        </ProductPanel>
      </ProductProjectSection>
    </Show>}
  </ProductPageLoad>
}

function SelectedInstallationFacts(props: { readonly root: string; readonly locator?: string | undefined; readonly revision?: number | undefined; readonly openFolder: boolean; readonly disabled: boolean; readonly onUpdate: (planId: string) => void }) {
  const message = useAppMessage()
  const strings = useProductStrings()
  const bridge = desktopBridge()
  const page = createPageLoad<InstallationFacts>()
  const space = createPageLoad<InstallationSpace>()
  const update = createPageLoad<{ readonly plan: { readonly id: string; readonly version: string;
    readonly engineRelease: string; readonly baseId: string; readonly refusal: unknown }; readonly activeJob: SetupJob | null }>()
  const [folderError, setFolderError] = createSignal<string>()
  const [openingFolder, setOpeningFolder] = createSignal(false)
  const copyModels = bridge?.copyWslModels && bridge.wslJob && bridge.cancelWslJob
    ? <WslModelCopy bridge={bridge} disabled={props.disabled} /> : undefined
  const openFolder = async () => {
    setOpeningFolder(true)
    try {
      const response = await fetchRequest('/supervisor/installations/folder', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(installationReference(props)),
      })
      if (!response.ok) throw await requestFailure(response, true, { logDetail: true })
      setFolderError(undefined)
    } catch {
      setFolderError(message('installations.folderFailed'))
    } finally {
      setOpeningFolder(false)
    }
  }
  const read = createMemo(() => retainedPageRead(fetch, JSON.stringify(['installation-facts', installationKey(props)]), async () => {
    try {
      const response = await fetchRequest(`/supervisor/installations/facts?${new URLSearchParams(installationReference(props))}`, { cache: 'no-store' })
      if (!response.ok) throw await requestFailure(response)
      return await response.json() as InstallationFacts
    } catch (failure) {
      throw pageLoadFailure(failure, message('installations.factsReadFailed'))
    }
  }))
  const readSpace = createMemo(() => retainedPageRead(fetch, JSON.stringify(['installation-space', installationKey(props)]), async () => {
    try {
      const response = await fetchRequest(`/supervisor/installations/space?${new URLSearchParams(installationReference(props))}`, { cache: 'no-store' })
      if (!response.ok) throw await requestFailure(response, true, { logDetail: true })
      return await response.json() as InstallationSpace
    } catch (failure) {
      throw pageLoadFailure(failure, message('installations.sizeFailed'), message('request.access.installationSize'))
    }
  }))
  const refresh = () => { void page.load(read()); void space.load(readSpace()) }
  createEffect(() => { void props.revision; refresh() })
  createEffect(on(() => page.value(), (facts) => {
    if (facts?.build?.source !== 'published') return
    void update.load(async () => {
      const response = await fetchRequest(`/supervisor/installations/update?${new URLSearchParams(installationReference(props))}`, { cache: 'no-store' })
      if (!response.ok) throw await requestFailure(response)
      return await response.json()
    })
  }))
  onMount(() => {
    globalThis.addEventListener('focus', refresh)
    onCleanup(() => globalThis.removeEventListener('focus', refresh))
  })

  const facts = page.value
  const FactProblem = () => <Show when={page.error()}>
    {(error) => <ProductInlineProblem message={error().message} retryPresentation="text"
      onRetry={!(error() instanceof PageLoadError) || (error() as PageLoadError).retryable ? () => { void page.load(read()) } : undefined}
      retryDisabled={page.pending()} />}
  </Show>
  const FactValue = (props: { primary?: boolean; children: (value: InstallationFacts) => JSX.Element }) => <ProductPageAnswer page={page} arrival="none" fallback={
    <Show when={page.error()} fallback={<span class="dinkster-project-fact-detail" role="status">{strings.loading}</span>}>
      <Show when={props.primary} fallback={<span class="dinkster-project-fact-detail">{message('installations.factsNotLoaded')}</span>}><FactProblem /></Show>
    </Show>
  }>{(value) => <>{props.children(value)}<Show when={page.error() && props.primary}>{' '}<FactProblem /></Show></>}</ProductPageAnswer>
  const SpaceProblem = () => <Show when={space.error()}>{(error) => <ProductInlineProblem message={error().message} retryPresentation="text"
    onRetry={!(error() instanceof PageLoadError) || (error() as PageLoadError).retryable ? () => { void space.load(readSpace()) } : undefined}
    retryDisabled={space.pending()} />}</Show>
  const primaryFacts = createMemo(() => [
        { label: message('installations.folder'), value: <ProductPath value={props.root} />, action: <Show when={props.openFolder && !openingFolder()}>
          <ProductButton density="panel" icon={ExternalLink} onClick={() => { void openFolder() }}>{message('projects.facts.showInFolder')}</ProductButton>
        </Show> },
        { label: message('installations.host'), value: <FactValue primary>{(facts) => facts.host.kind === 'wsl' ? message('wsl.hostDescription') : message('resources.thisComputer')}</FactValue> },
        { label: message('setup.build'), value: <FactValue>{(facts) => facts.build?.label ?? message('installations.noSelectedBuild')}</FactValue> },
  ])
  const modelCopyFact = createMemo(() => ({ label: message('wsl.models'), value: message('wsl.modelsOnLinux'),
    get visible() { return facts()?.host.kind === 'wsl' }, note: copyModels, noteAlign: 'value' as const }))
  const secondaryFacts = createMemo(() => [
        { label: message('installations.version'), reserveAction: true, value: <FactValue>{(facts) => facts.build?.version ?? message('installations.noSelectedBuild')}</FactValue>,
          action: <Show when={facts()?.build?.source === 'published' && !props.disabled && !page.pending() && !page.error()
            && !update.pending() && !update.error() && !update.value()?.plan.refusal && !setupJobActive(update.value()?.activeJob)
            && update.value() && (update.value()!.plan.engineRelease !== facts()!.build!.release || update.value()!.plan.baseId !== facts()!.build!.baseId)}>
            <ProductButton density="panel" icon={CircleArrowUp}
              onClick={() => props.onUpdate(update.value()!.plan.id)}>{message('installations.update.to', { version: update.value()!.plan.version })}</ProductButton>
          </Show> },
        { label: message('installations.size'), value: <ProductPageAnswer page={space} arrival="none" fallback={
          <Show when={space.error()} fallback={<span class="dinkster-project-fact-detail" role="status">{message('installations.sizeLoading')}</span>}><SpaceProblem /></Show>
        }>{(result) => <>{result.space.allocatedBytes === null ? message('installations.sizeUnknown') : formatByteSize(result.space.allocatedBytes)}{' '}<SpaceProblem /></>}</ProductPageAnswer>,
          info: message('installations.sizeInfo') },
  ])
  return <>
    <Show when={folderError()}>{(error) => <ProductErrorBanner onDismiss={() => setFolderError(undefined)}>{error()}</ProductErrorBanner>}</Show>
    <div aria-busy={page.pending() || space.pending()}>
    <ProductProjectFacts label={message('installations.facts')} columns={[
      [...primaryFacts(), ...(copyModels ? [modelCopyFact()] : [])], secondaryFacts(),
    ]} />
    </div>
  </>
}

export function InstallationsView(props: {
  readonly source: Pick<ProjectsSource, 'installations' | 'readIdentity' | 'readRevision'>
  readonly installationRoot?: string | undefined
  readonly onEngine?: (engine: { state?: EngineState; open?: PageInstallation; notSetUp: boolean }) => void
  readonly onSetupStatusChange?: (status: SetupStatus | undefined) => void
}) {
  const message = useAppMessage()
  const heading = createUniqueId()
  const page = createPageLoad<Awaited<ReturnType<ProjectsSource['installations']>>>()
  const source = createMemo(() => props.source)
  const readRevision = createMemo(() => source().readRevision ? useSignal(source().readRevision!) : () => 0)
  const read = createMemo(() => {
    readRevision()()
    const identity = source().readIdentity?.() ?? { owner: source(), key: '' }
    return retainedPageRead(identity.owner, JSON.stringify(['installations', identity.key]), () => props.source.installations())
  })
  const refresh = () => page.load(read())
  const [chosen, setChosen] = createSignal<string>()
  const [settingUp, setSettingUp] = createSignal(false)
  const [setupHost, setSetupHost] = createSignal<'wsl'>()
  const bridge = desktopBridge()
  const platform = windowBarPlatform(() => document.documentElement)
  const canSetupWsl = () => platform() === 'win32' && Boolean(bridge?.wslStatus && bridge.prepareWsl && bridge.wslProjectRoot && bridge.wslJob && bridge.cancelWslJob)
  const [narrowDetail, setNarrowDetail] = createSignal(false)
  const [restoring, setRestoring] = createSignal<PageInstallation & { entry: number; time: string }>()
  const [moving, setMoving] = createSignal<PageInstallation>()
  const [developing, setDeveloping] = createSignal<PageInstallation>()
  const [removing, setRemoving] = createSignal<PageInstallation & { running: boolean }>()
  const [renaming, setRenaming] = createSignal<PageInstallation>()
  const [dismissedJob, setDismissedJob] = createSignal<string>()
  const [notification, setNotification] = createSignal<{ message: string }>()
  const [engineChanging, setEngineChanging] = createSignal(false)
  const [engineError, setEngineError] = createSignal<string>()
  const [revisions, setRevisions] = createSignal<ReadonlyMap<string, number>>(new Map())
  createEffect(on(() => props.installationRoot, (root) => {
    if (!root) return
    setChosen(root)
    setSettingUp(false)
    setDeveloping(undefined)
    setNarrowDetail(true)
  }))
  const jobStatus = (job: SetupJob) => {
    if (job.state === 'completed' && (job.operation === 'check' || job.operation === 'cleanup')) {
      const status = job.result?.status
      const known = job.operation === 'check' ? ['clean', 'drift'] : ['complete', 'deferred', 'disabled', 'coalesced']
      return message(`installations.${job.operation}.result.${status && known.includes(status) ? status : 'unknown'}`)
    }
    return message(`installations.${job.operation}.state.${job.state}`)
  }
  const jobs = createInstallationJobs((job) => {
    invalidatePageReads(fetch)
    invalidatePageReads(source().readIdentity?.().owner ?? source())
    const key = installationKey(job)
    setRevisions((previous) => new Map(previous).set(key, (previous.get(key) ?? 0) + 1))
    if (job.operation === 'move' && job.state === 'completed' && job.installation && (chosen() === key || chosen() === job.root)) {
      setChosen(installationKey(job.installation))
    }
    if (job.state === 'completed') setNotification({ message: `${job.root}: ${jobStatus(job)}` })
    void refresh()
  })
  const maintenanceJob = () => {
    const job = jobs.page.value()
    return job?.operation && job.operation !== 'setup' ? job : undefined
  }
  const jobFor = (key: string) => {
    const job = maintenanceJob()
    return job && installationKey(job) === key ? job : undefined
  }
  const rowDetail = (row: PageInstallation) => {
    const job = jobFor(installationKey(row))
    if (!job) return stateLabel(row)
    const value = job.progress
    const status = jobStatus(job)
    if (job.operation === 'move' && setupJobActive(job) && value) {
      const completed = value.unit === 'bytes' ? formatByteSize(value.completed) : String(value.completed)
      const total = value.total === null ? undefined : value.unit === 'bytes' ? formatByteSize(value.total) : String(value.total)
      return message(total === undefined ? 'installations.move.progressUnknown' : 'installations.move.progress', { status, completed, total: total ?? '' })
    }
    return setupJobActive(job) && value?.total && value.total > 0
      ? `${status} - ${Math.round(Math.min(1, Math.max(0, value.completed / value.total)) * 100)}%` : status
  }
  const selected = () => page.value()?.all.find((row) => installationKey(row) === chosen() || row.root === chosen()) ?? page.value()?.all[0]
  createEffect(() => {
    const first = page.value()?.all[0]
    if (chosen() === undefined && first) setChosen(installationKey(first))
  })
  const showSetup = () => settingUp() || page.value()?.settingUp || page.value()?.all.length === 0
  const state = (installation: PageInstallation) => {
    const found = page.value()
    if (!found?.engine) return 'unknown'
    return found.open && installationKey(found.open) === installationKey(installation) && found.open.engine === installation.engine ? found.engine : 'stopped'
  }
  const stateLabel = (installation: PageInstallation) => message(`installations.state.${state(installation)}`)
  const canStop = (installation: PageInstallation) => state(installation) === 'starting' || state(installation) === 'ready'
  const actionsAvailable = () => !engineChanging() && !page.pending() && !page.error() && !jobs.blocked()
  async function changeEngine(installation: PageInstallation, operation: 'stop' | 'restart') {
    if (!canStop(installation) || engineChanging() || page.pending() || page.error() || jobs.blocked()) return
    setEngineChanging(true)
    setEngineError(undefined)
    try {
      const response = await fetchRequest(`/supervisor/engine/${operation}`, { method: 'POST', cache: 'no-store' })
      if (!response.ok) throw await requestFailure(response, true, { logDetail: true })
      setNotification({ message: message(`installations.${operation}.completed`) })
    } catch {
      setEngineError(message(`installations.${operation}.failed`))
    } finally {
      invalidatePageReads(source().readIdentity?.().owner ?? source())
      await refresh()
      setEngineChanging(false)
    }
  }
  createEffect(() => { read(); void refresh() })
  createEffect(() => {
    const found = page.value()
    if (found) props.onEngine?.({
      ...(found.engine ? { state: found.engine } : {}),
      ...(found.open ? { open: found.open } : {}),
      notSetUp: found.all.length === 0,
    })
  })
  onMount(() => {
    const reread = () => { void refresh() }
    globalThis.addEventListener('focus', reread)
    onCleanup(() => globalThis.removeEventListener('focus', reread))
  })

  const JobsReadFailure = () => <Show when={jobs.page.error()}>{(error) => <ProductPanelMessage tone="error" message={error().message}
    action={!(error() instanceof PageLoadError) || (error() as PageLoadError).retryable
      ? <ProductButton density="panel" icon={RotateCcw} disabled={jobs.page.pending()} onClick={() => { void jobs.refresh() }}>{message('common.tryAgain')}</ProductButton> : undefined} />}</Show>

  return <>
    <ProductProjectsView
      narrowPanel={page.error() && !page.value() || showSetup() || developing() || narrowDetail() ? 'detail' : 'list'}
      back={{ label: message('projects.place.installations'), disabled: Boolean(developing()) && jobs.changing(), onSelect: () => { setDeveloping(undefined); setSettingUp(false); setNarrowDetail(false) } }}
      list={<>
        <ProductProjectListHeader id={heading} title={message('projects.place.installations')}
          newLabel={message('setup.start')} onNew={showSetup() ? undefined : () => { if (developing() && jobs.changing()) return; setDeveloping(undefined); setSetupHost(undefined); setSettingUp(true); setNarrowDetail(true) }} />
        <ProductPageAnswer page={page}>
          <Show when={!page.error() && page.value()?.all.length === 0}>
            <ProductPanelMessage message={message('installations.empty')} />
          </Show>
          <ProductProjectRows labelledBy={heading} loadingLabel={message('installations.loading')}
            projects={page.value()?.all.map((row) => {
              const job = jobFor(installationKey(row))
              const value = job?.progress
              return { id: installationKey(row), name: row.name, detail: rowDetail(row),
                state: job?.state === 'failed' ? 'failed' as const : setupJobActive(job) ? 'opening' as const : undefined,
                progress: setupJobActive(job) ? { label: rowDetail(row), value: value?.total && value.total > 0 ? Math.min(1, Math.max(0, value.completed / value.total)) : undefined } : undefined }
            })}
            action={(row) => <Show when={jobFor(row.id) && setupJobActive(jobFor(row.id)) && !jobs.changing() && jobFor(row.id)?.state !== 'cancelling'}>
              <ProductButton density="panel" icon={X}
                onClick={() => { void jobs.cancel() }}>{message('setup.cancel')}</ProductButton>
            </Show>}
            selected={showSetup() ? undefined : developing() ? installationKey(developing()!) : selected() ? installationKey(selected()!) : undefined}
            onSelect={(root) => { if (developing() && jobs.changing()) return; setDeveloping(undefined); setChosen(root); setSettingUp(false); setNarrowDetail(true) }} />
        </ProductPageAnswer>
      </>}
    >
      <ProductPageLoad page={page} read={read()} loadingLabel={message('installations.loading')} arrival="fade">
        <Show when={!selected() || showSetup() || developing()}><JobsReadFailure /></Show>
        <Show when={engineError()}>{(error) => <ProductErrorBanner onDismiss={() => setEngineError(undefined)}>{error()}</ProductErrorBanner>}</Show>
        <Show when={!restoring() && !moving() && !developing() && !removing() && jobs.error()}>{(error) => <ProductErrorBanner onDismiss={jobs.dismissError}>{error()}</ProductErrorBanner>}</Show>
        <Show when={maintenanceJob()?.id !== dismissedJob() && maintenanceJob()?.error}>{(error) =>
          <ProductErrorBanner onDismiss={() => setDismissedJob(maintenanceJob()?.id)}>{maintenanceJob()?.operation === 'restore'
            ? error().message
            : maintenanceJob()?.operation === 'move' && (error().code === 'library-busy' || isLibraryPauseErrorText(error().detail)) && error().detail
            ? error().detail!
            : `${maintenanceJob()!.root}: ${jobStatus(maintenanceJob()!)}`}</ProductErrorBanner>}</Show>
        <Show when={!showSetup()} fallback={
          <SetupForm surface="projects" initialHost={setupHost()} onStatusChange={props.onSetupStatusChange} onInstallation={(installation) => {
            setChosen(installationKey(installation))
            setSettingUp(false)
            void refresh()
          }} />
        }>
          <Show when={developing()} keyed fallback={<Show when={selected()}>
            {(installation) => <div class="projects-page-detail installations-page-detail">
              <Show when={installationKey(installation())} keyed>{(key) => <>
                <SelectedInstallationHeader root={installation().root} locator={installation().locator} name={installation().name} status={stateLabel(installation())} revision={revisions().get(key)}
                  actions={<Show when={actionsAvailable()}>
                    <ProductMenu label={message('installations.menu')} icon={Ellipsis} iconOnly items={[{
                      label: message('projects.menu.rename'),
                      onSelect: () => setRenaming(installation()),
                    }, 'separator', ...(['update', 'check', 'cleanup'] as const).map((operation) => ({
                      label: message(`installations.${operation}.action`),
                      onSelect: () => { void jobs.start({ operation, ...installationReference(installation()) }) },
                    })), {
                      label: message('installations.move.action'),
                      onSelect: () => setMoving(installation()),
                    }, {
                      label: message('installations.development.title'),
                      onSelect: () => { setDeveloping(installation()); setNarrowDetail(true) },
                    }, {
                      label: message('installations.remove.action'), intent: 'remove',
                      onSelect: () => setRemoving({ ...installation(), running: canStop(installation()) }),
                    }]} />
                    <Show when={canStop(installation())}><ProductButton
                      icon={Square}
                      onClick={() => { void changeEngine(installation(), 'stop') }}>{message('installations.stop.action')}</ProductButton></Show>
                  </Show>} />
                <JobsReadFailure />
                <SelectedInstallationFacts root={installation().root} locator={installation().locator} revision={revisions().get(key)} openFolder={page.value()?.openFolder === true}
                  disabled={engineChanging() || page.pending() || Boolean(page.error()) || jobs.blocked()}
                  onUpdate={(planId) => { void jobs.start({ operation: 'update', planId }) }} />
                <InstallationSandbox root={installation().root} locator={installation().locator} engine={installation().engine}
                  onSetupWsl={canSetupWsl() && actionsAvailable() ? () => { setSetupHost('wsl'); setSettingUp(true); setNarrowDetail(true) } : undefined}
                  restartDisabled={engineChanging() || page.pending() || Boolean(page.error()) || jobs.blocked()}
                  onRestart={canStop(installation()) ? () => changeEngine(installation(), 'restart') : undefined} />
                <SelectedInstallationHistory root={installation().root} locator={installation().locator} revision={revisions().get(key)} disabled={engineChanging() || jobs.blocked()}
                  onRestore={(entry, time) => setRestoring({ ...installation(), entry, time })} />
              </>}</Show>
            </div>}
          </Show>}>{(target) => <InstallationDevelopment root={target.root} locator={target.locator} name={target.name} jobs={jobs}
            onDismiss={() => setDeveloping(undefined)} />}</Show>
        </Show>
      </ProductPageLoad>
      <Show when={restoring()} keyed>{(target) => <InstallationRestore root={target.root} locator={target.locator} name={target.name} entry={target.entry} time={target.time} jobs={jobs}
        onDismiss={() => setRestoring(undefined)} />}</Show>
      <Show when={moving()} keyed>{(target) => <InstallationMove root={target.root} locator={target.locator} name={target.name} jobs={jobs}
        onDismiss={() => setMoving(undefined)} />}</Show>
      <Show when={removing()} keyed>{(target) => <InstallationRemove root={target.root} locator={target.locator} name={target.name} running={target.running} jobs={jobs}
        onDismiss={() => setRemoving(undefined)} />}</Show>
      <Show when={renaming()} keyed>{(target) => <RenameDialog title={message('installations.rename.title')} name={target.name}
        onDismiss={() => setRenaming(undefined)} onSave={async (name) => {
          const response = await fetchRequest('/supervisor/installations/name', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...installationReference(target), name }),
          })
          if (!response.ok) throw await requestFailure(response)
          invalidatePageReads(source().readIdentity?.().owner ?? source())
          await refresh()
        }} />}</Show>
    </ProductProjectsView>
    <ProductToast notification={notification()} onDismiss={() => setNotification(undefined)} />
  </>
}
