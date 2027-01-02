import { createEffect, createMemo, createSignal, createUniqueId, For, on, Show, type JSX } from 'solid-js'
import Ellipsis from 'lucide-solid/icons/ellipsis'
import Square from 'lucide-solid/icons/square'
import ExternalLink from 'lucide-solid/icons/external-link'
import HistoryIcon from 'lucide-solid/icons/history'
import Server from 'lucide-solid/icons/server'
import {
  createPageLoad,
  PageLoadError,
  ProductButton,
  ProductRetryButton,
  ProductWaitClock,
  ProductErrorBanner,
  ProductInlineProblem,
  ProductIcon,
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
  ProductTable,
  ProductToast,
  useProductStrings,
} from '@dinkster/ui'
import { activeLocale, formatByteSize } from '@dinkster/core'
import { controlSupervisorEngine, supervisorApi } from '@dinkster/client'
import { useAppMessage } from '../locale.js'
import { dataRead, dataChanged } from '../data-invalidation.js'
import { useSignal } from '../solid-adapter.js'
import { SetupForm, type SetupStatus } from '../SetupForm.js'
import { pageLoadFailure } from '../request-failure.js'
import type { EngineState, PageInstallation, ProjectsSource } from './ProjectsPage.js'
import { InstallationSandbox } from './InstallationSandbox.js'
import { createInstallationJobs, InstallationRepair, InstallationRestore, software, usePieceName, type RecordedSoftware, type Snapshot } from './InstallationRestore.js'
import { availableUpdates, InstallationUpdate, type UpdateReview } from './InstallationUpdate.js'
import { InstallationMove, installationSpaceRead, type InstallationSpace } from './InstallationMove.js'
import { InstallationDevelopment } from './InstallationDevelopment.js'
import { InstallationRemove } from './InstallationRemove.js'
import { RenameDialog } from './RenameDialog.js'
import { setupJobActive, type SetupJob } from '../setup-job.js'
import { isLibraryPauseErrorText } from '../home-recovery.js'
import { desktopBridge } from '../desktop-bridge.js'
import { windowBarPlatform } from '../ShellChrome.js'
import { installationUpdateRead } from '../installation-updates.js'
import { WslModelCopy } from '../wsl-job.js'
import ArchiveRestore from 'lucide-solid/icons/archive-restore'
import CircleArrowUp from 'lucide-solid/icons/circle-arrow-up'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'
import X from 'lucide-solid/icons/x'

interface InstallationFacts {
  readonly current: number | null
  readonly host: { readonly kind: 'local' | 'wsl'; readonly distribution?: string }
  readonly build: { readonly version: string; readonly variant: string; readonly label: string;
    readonly channel?: SetupJob['channel']; readonly source: string } | null
}

function SelectedInstallationHeader(props: { readonly root: string; readonly name: string; readonly status: string; readonly revision?: number | undefined; readonly actions?: JSX.Element }) {
  const message = useAppMessage()
  const strings = useProductStrings()
  const usage = createPageLoad<{ readonly projects: number | null }>()
  const read = createMemo(() => dataRead('', 'installation-usage', [props.root], async () => {
    const root = props.root
    try {
      return await supervisorApi('').installations.usage<{ readonly projects: number | null }>(
        root,
        { logDetail: true },
      )
    } catch (failure) {
      throw pageLoadFailure(failure, message('installations.usageFailed'), message('request.access.usage'))
    }
  }, { live: false }))
  const refresh = () => { void usage.load(read()) }
  createEffect(() => { void props.revision; refresh() })
  const detail = () => {
    if (usage.value() === undefined) return usage.error() ? undefined : strings.loading
    const count = usage.value()?.projects
    return count == null ? undefined : message('installations.usedBy', { count })
  }
  return <ProductProjectHeader title={props.name} icon={Server} subtitle={props.status} detail={detail()}
    actions={props.actions} problem={<Show when={usage.error()}>{(error) => <ProductInlineProblem message={error().message} retryPresentation="text"
      onRetry={!(error() instanceof PageLoadError) || (error() as PageLoadError).retryable ? refresh : undefined} retryPending={usage.pending()} />}</Show>} />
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
    readonly snapshot: Snapshot
    readonly software?: RecordedSoftware
  }[]
}

function SelectedInstallationHistory(props: { readonly root: string; readonly revision?: number | undefined; readonly onRestore: (entry: number, time: string) => void; readonly disabled: boolean; readonly action?: JSX.Element }) {
  const message = useAppMessage()
  const pieceName = usePieceName()
  const locale = useSignal(activeLocale)
  const page = createPageLoad<InstallationHistory>()
  const read = createMemo(() => dataRead('', 'installation-history', [props.root], async () => {
    try {
      return await supervisorApi('').installations.history<InstallationHistory>(props.root)
    } catch (failure) {
      throw pageLoadFailure(failure, message('installations.history.readFailed'))
    }
  }, { live: false }))
  const refresh = () => { void page.load(read()) }
  createEffect(() => { void props.revision; refresh() })
  const timeline = createMemo(() => {
    let previous: ReadonlyMap<string, string> | undefined
    return new Map((page.value()?.history ?? []).map((entry) => {
      const { pieces } = software(entry.snapshot, entry.software)
      const before = previous
      previous = pieces
      const rows = [...new Set([...pieces.keys(), ...before?.keys() ?? []])].map((key) => {
        const from = before?.get(key)
        const to = pieces.get(key)
        return { key, from, to, changed: before !== undefined && from !== to }
      })
      const changed = rows.filter((row) => row.changed)
      return [entry, { rows, changed }] as const
    }))
  })
  const versions = (row: { from: string | undefined; to: string | undefined; changed: boolean }) => {
    const absent = message('installations.restore.notInstalled')
    return row.changed ? `${row.from ?? absent} \u2192 ${row.to ?? absent}` : row.to
  }
  const title = (entry: InstallationHistory['history'][number]) => {
    if (entry.buildKind === 'development') return message('installations.history.development')
    const reason = entry.kind === 'import' ? 'import' : entry.reason
    const key = `installations.history.event.${reason}`
    const label = message(key, { version: entry.snapshot.engine.version })
    return label === key ? message('installations.history.recorded', { version: entry.snapshot.engine.version }) : label
  }

  return <>
    <Show when={!page.value()}>{props.action}</Show>
    <ProductPageLoad page={page} read={read()} loadingLabel={message('installations.history.loading')}>
    {() => <ProductProjectSection title={message('installations.history.title')} icon={HistoryIcon} aside={props.action} asideAfterTitle>
      <Show when={page.value()?.history.length} fallback={<ProductPanelMessage tone="empty" message={message('installations.history.empty')} />}>
        <ProductPanel fill="quiet">
          <ProductList variant="timeline" label={message('installations.history.title')}>
            <For each={[...timeline().keys()].reverse()}>{(entry) => {
              const [expanded, setExpanded] = createSignal(false)
              const current = () => entry.kind !== 'import' && entry.generation === page.value()?.current
              const changes = () => timeline().get(entry)!.changed
              const label = () => entry.reason === 'update' && !entry.buildKind && changes().length && changes()[0]?.key !== 'dinkster'
                ? message('installations.history.softwareUpdated') : title(entry)
              return <ProductListRow title={label()} expanded={expanded()} onToggle={setExpanded} current={current()}
                description={<>
                  <Show when={changes()[0]}>{(row) => <>{pieceName(row().key)} {versions(row())}
                    {changes().length > 1 ? ` ${message('installations.history.more', { count: changes().length - 1 })}` : ''}{' \u00b7 '}</>}</Show>
                  <time dateTime={entry.timestamp}>{new Date(entry.timestamp).toLocaleString(locale().tag, { dateStyle: 'medium', timeStyle: 'short' })}</time>
                </>}
                trailing={current() ? message('installations.history.current') : undefined}
                action={<Show when={!current() && !props.disabled && !page.pending() && !page.error()}><ProductButton density="panel" icon={ArchiveRestore}
                  onClick={() => props.onRestore(entry.id, entry.timestamp)}>{message('installations.restore.title')}</ProductButton></Show>}>
                <ProductTable variant="quiet" label={label()} rows={timeline().get(entry)!.rows} columns={[
                  { label: message('installations.restore.software'), cell: (row) => pieceName(row.key) },
                  { label: message('installations.version'), cell: versions },
                ]} />
              </ProductListRow>
            }}</For>
          </ProductList>
        </ProductPanel>
      </Show>
    </ProductProjectSection>}
    </ProductPageLoad>
  </>
}

function InstallationSoftware(props: {
  root: string
  revision: number
  disabled: boolean
  onUpdate: (review: UpdateReview) => void
  onRestore: (entry: number, time: string) => void
  overview?: { name: string; history: boolean; toggle: () => void; current: boolean; status?: string | undefined }
  openFolder?: boolean
  children?: JSX.Element
}) {
  const message = useAppMessage()
  const strings = useProductStrings()
  const bridge = desktopBridge()
  const page = createPageLoad<InstallationFacts>()
  const space = createPageLoad<InstallationSpace>()
  const update = createPageLoad<UpdateReview>()
  const [folderError, setFolderError] = createSignal<string>()
  const [openingFolder, setOpeningFolder] = createSignal(false)
  const overview = props.overview !== undefined
  const copyModels = !overview && bridge?.copyWslModels && bridge.wslJob && bridge.cancelWslJob
    ? <WslModelCopy bridge={bridge} disabled={props.disabled} /> : undefined
  const openFolder = async () => {
    setOpeningFolder(true)
    try {
      await supervisorApi('').installations.openFolder(props.root, { logDetail: true })
      setFolderError(undefined)
    } catch {
      setFolderError(message('installations.folderFailed'))
    } finally {
      setOpeningFolder(false)
    }
  }
  const read = createMemo(() => dataRead('', 'installation-facts', [props.root], async () => {
    try {
      return await supervisorApi('').installations.facts<InstallationFacts>(props.root)
    } catch (failure) {
      throw pageLoadFailure(failure, message('installations.factsReadFailed'))
    }
  }))
  const readSpace = createMemo(() => installationSpaceRead(props.root, message))
  const facts = page.value
  createEffect(() => {
    void props.revision
    void page.load(read())
    if (!overview) void space.load(readSpace())
  })
  createEffect(() => {
    if (!page.pending() && !page.error() && facts()?.build?.source === 'published') {
      // Facts choose the generation before a refreshed row joins its shared plan.
      const readUpdate = installationUpdateRead(props.root, facts()!.current)
      void update.load(() => readUpdate())
    }
  })
  const available = createMemo(() => {
    const review = update.value()
    if (facts()?.build?.source !== 'published' || page.pending() || page.error() || update.pending() || update.error()
      || !review || review.plan.root !== props.root || review.plan.stale !== false || review.plan.refusal !== null
      || setupJobActive(review.activeJob)) return 0
    return availableUpdates(review.plan)
  })
  const ReviewAction = () => <Show when={!props.disabled && available() > 0}>
    <ProductButton density="panel" intent="add" icon={CircleArrowUp} onClick={() => props.onUpdate(update.value()!)}>
      {message(available() === 1 ? 'installations.update.one' : 'installations.update.many', { count: available() })}
    </ProductButton>
  </Show>
  const History = () => <SelectedInstallationHistory root={props.root} revision={props.revision} disabled={props.disabled}
    action={<ReviewAction />} onRestore={props.onRestore} />
  if (props.overview) return <ProductListRow dataAttributes={{ 'data-environment': '', 'data-installation-root': props.root }} title={props.overview.name}
    leading={<ProductIcon icon={Server} />} trailing={props.overview.current ? message('installations.current') : undefined} description={<>
      <ProductPath value={props.root} /><br />
      {facts()?.build?.channel ? `${message(`setup.channel.${facts()!.build!.channel}`)} \u00b7 ` : ''}
      {props.overview.status ?? (page.pending() || update.pending() ? <>{message('setup.checking')}<ProductWaitClock /></> : page.error() || update.error() ? message('installations.update.failed')
        : facts()?.build?.source !== 'published' ? facts()?.build?.label ?? message('installations.noSelectedBuild')
        : update.value()?.plan.refusal?.message ?? (update.value()?.plan.stale ? message('installations.update.cached')
          : available() || setupJobActive(update.value()?.activeJob) ? facts()?.build?.version : message('installations.update.same')))}
    </>} action={<div class="dinkster-actions">
      <Show when={!props.overview.status && !page.pending() && !update.pending() && (page.error() ?? update.error())}>
        {(error) => <Show when={!(error() instanceof PageLoadError) || (error() as PageLoadError).retryable}>
          <ProductRetryButton disabled={props.disabled} onClick={() => page.load(read())} />
        </Show>}
      </Show>
      <ProductButton density="panel" icon={HistoryIcon} aria-expanded={props.overview.history} onClick={props.overview.toggle}>{message('installations.history.title')}</ProductButton>
      <ReviewAction />
    </div>} status={<Show when={props.overview.history}><SelectedInstallationHistory root={props.root} revision={props.revision}
      disabled={props.disabled} onRestore={props.onRestore} /></Show>} />
  const FactProblem = () => <Show when={page.error()}>
    {(error) => <ProductInlineProblem message={error().message} retryPresentation="text"
      onRetry={!(error() instanceof PageLoadError) || (error() as PageLoadError).retryable ? () => { void page.load(read()) } : undefined}
      retryPending={page.pending()} />}
  </Show>
  const FactValue = (props: { primary?: boolean; children: (value: InstallationFacts) => JSX.Element }) => <ProductPageAnswer page={page} arrival="none" fallback={
    <Show when={page.error()} fallback={<span class="dinkster-project-fact-detail" role="status">{strings.loading}<Show when={props.primary}><ProductWaitClock /></Show></span>}>
      <span class="dinkster-project-fact-detail">{message('installations.factsNotLoaded')}</span>
    </Show>
  }>{(value) => props.children(value)}</ProductPageAnswer>
  const SpaceProblem = () => <Show when={space.error()}>{(error) => <ProductInlineProblem message={error().message} retryPresentation="text"
    onRetry={!(error() instanceof PageLoadError) || (error() as PageLoadError).retryable ? () => { void space.load(readSpace()) } : undefined}
    retryPending={space.pending()} />}</Show>
  const primaryFacts = createMemo(() => [
        { label: message('installations.folder'), value: <ProductPath value={props.root} />, action: <Show when={props.openFolder && !openingFolder()}>
          <ProductButton density="panel" icon={ExternalLink} onClick={() => { void openFolder() }}>{message('projects.facts.showInFolder')}</ProductButton>
        </Show> },
        { label: message('installations.host'), value: <FactValue primary>{(facts) => facts.host.kind === 'wsl' ? message('wsl.hostDescription') : message('resources.thisComputer')}</FactValue>,
          get note() { return page.error() ? <FactProblem /> : undefined } },
        { label: message('setup.build'), value: <FactValue>{(facts) => facts.build?.label ?? message('installations.noSelectedBuild')}</FactValue> },
  ])
  const modelCopyFact = createMemo(() => ({ label: message('wsl.models'), value: message('wsl.modelsOnLinux'),
    get visible() { return facts()?.host.kind === 'wsl' }, note: copyModels, noteAlign: 'value' as const }))
  const secondaryFacts = createMemo(() => [
        ...(facts()?.build?.channel ? [{ label: message('installations.update.channel'), value: message(`setup.channel.${facts()!.build!.channel}`) }] : []),
        { label: message('installations.version'), value: <FactValue>{(facts) => facts.build?.version ?? message('installations.noSelectedBuild')}</FactValue> },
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
    {props.children}
    <History />
  </>
}

type InstallationSource = Pick<ProjectsSource, 'installations' | 'readIdentity' | 'readRevision'>

export function InstallationUpdates(props: { source: InstallationSource; refreshRevision: number; installationRoot?: string | undefined; onInventory?: (names: readonly string[]) => void }) {
  return <InstallationsView source={props.source} updatesRevision={props.refreshRevision} installationRoot={props.installationRoot} onInventory={props.onInventory} />
}

export function InstallationsView(props: {
  readonly source: InstallationSource
  readonly updatesRevision?: number
  readonly onInventory?: ((names: readonly string[]) => void) | undefined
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
    return dataRead(identity.owner, 'installations', [identity.key], () => props.source.installations(), { live: false })
  })
  const refresh = () => page.load(read())
  const [chosen, setChosen] = createSignal<string>()
  const [settingUp, setSettingUp] = createSignal(false)
  const [setupHost, setSetupHost] = createSignal<'wsl'>()
  const bridge = desktopBridge()
  const platform = windowBarPlatform(() => document.documentElement)
  const canSetupWsl = () => platform() === 'win32' && Boolean(bridge?.wslStatus && bridge.prepareWsl && bridge.wslProjectRoot && bridge.wslJob && bridge.cancelWslJob)
  const [narrowDetail, setNarrowDetail] = createSignal(false)
  const [updating, setUpdating] = createSignal<{ root: string; name: string; review?: UpdateReview }>()
  const [repairing, setRepairing] = createSignal<{ root: string; name: string }>()
  const [restoring, setRestoring] = createSignal<{ root: string; name: string; entry: number; time: string }>()
  const [moving, setMoving] = createSignal<{ root: string; name: string }>()
  const [developing, setDeveloping] = createSignal<{ root: string; name: string }>()
  const [removing, setRemoving] = createSignal<{ root: string; name: string; running: boolean }>()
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
    dataChanged('', 'installation-usage', 'installation-history', 'installation-facts', 'installation-update', 'installation-space', 'installation-sandbox', 'installation-sandbox-running', 'installation-sandbox-packs', 'installation-addresses')
    dataChanged(source().readIdentity?.().owner ?? source(), 'installations')
    setRevisions((previous) => new Map(previous).set(job.root, (previous.get(job.root) ?? 0) + 1))
    if (job.operation === 'move' && job.state === 'completed' && job.installation && chosen() === job.root) {
      setChosen(job.installation.root)
    }
    if (job.state === 'completed') {
      const name = page.value()?.all.find((row) => row.root === job.root)?.name || job.root
      setNotification({ message: job.operation === 'update' || job.operation === 'restore'
        ? message(`installations.${job.operation}.success`, { name }) : `${job.root}: ${jobStatus(job)}` })
    }
    void refresh()
  })
  const maintenanceJob = () => {
    const job = jobs.page.value()
    return job?.operation && job.operation !== 'setup' ? job : undefined
  }
  const jobFor = (root: string) => maintenanceJob()?.root === root ? maintenanceJob() : undefined
  const rowDetail = (row: PageInstallation) => {
    const job = jobFor(row.root)
    if (!job || (job.state === 'completed' && (job.operation === 'update' || job.operation === 'restore'))) return stateLabel(row)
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
  const selected = () => page.value()?.all.find((row) => row.root === chosen()) ?? page.value()?.all[0]
  createEffect(() => {
    if (chosen() === undefined) setChosen(page.value()?.all[0]?.root)
  })
  const showSetup = () => settingUp() || page.value()?.settingUp || page.value()?.all.length === 0
  const state = (installation: PageInstallation) => {
    const found = page.value()
    if (!found?.engine) return 'unknown'
    return found.open?.root === installation.root && found.open.engine === installation.engine ? found.engine : 'stopped'
  }
  const stateLabel = (installation: PageInstallation) => message(`installations.state.${state(installation)}`)
  const canStop = (installation: PageInstallation) => state(installation) === 'starting' || state(installation) === 'ready'
  const actionsAvailable = () => !updating() && !repairing() && !engineChanging() && !page.pending() && !page.error() && !jobs.blocked()
  async function changeEngine(installation: PageInstallation, operation: 'stop' | 'restart') {
    if (!canStop(installation) || engineChanging() || page.pending() || page.error() || jobs.blocked()) return
    setEngineChanging(true)
    setEngineError(undefined)
    try {
      await controlSupervisorEngine(operation)
      setNotification({ message: message(`installations.${operation}.completed`) })
    } catch {
      setEngineError(message(`installations.${operation}.failed`))
    } finally {
      dataChanged(source().readIdentity?.().owner ?? source(), 'installations')
      await refresh()
      setEngineChanging(false)
    }
  }
  createEffect(() => { void props.updatesRevision; void refresh() })
  createEffect(() => {
    const found = page.value()
    if (found) props.onEngine?.({
      ...(found.engine ? { state: found.engine } : {}),
      ...(found.open ? { open: found.open } : {}),
      notSetUp: found.all.length === 0,
    })
  })

  const JobsReadFailure = () => <Show when={jobs.page.error()}>{(error) => <ProductPanelMessage tone="error" message={error().message}
    action={!(error() instanceof PageLoadError) || (error() as PageLoadError).retryable
      ? <ProductRetryButton pending={jobs.page.pending()} onClick={() => jobs.refresh()} /> : undefined} />}</Show>

  const [history, setHistory] = createSignal<string>()
  // Installation IDs belong to one manager's inventory, not to individual engines.
  const installations = createMemo(() => {
    const inventory = page.value()
    const rows = new Map<string, PageInstallation>()
    for (const row of inventory?.all ?? []) {
      const id = inventory?.installationIds?.get(row.root) ?? row.root
      if (!rows.has(id) || row.root === inventory?.open?.root) rows.set(id, row)
    }
    const root = props.installationRoot ?? inventory?.open?.root
    return [...rows.entries()].sort(([, first], [, second]) => Number(second.root === root) - Number(first.root === root))
  })
  createEffect(() => props.onInventory?.(installations().map(([, row]) => row.name)))
  const JobErrors = () => <>
    <Show when={!restoring() && !moving() && !developing() && !removing() && jobs.error()}>{(error) => <ProductErrorBanner onDismiss={jobs.dismissError}>{error()}</ProductErrorBanner>}</Show>
    <Show when={maintenanceJob()?.id !== dismissedJob() && maintenanceJob()?.error}>{(error) =>
      <ProductErrorBanner onDismiss={() => setDismissedJob(maintenanceJob()?.id)}>{maintenanceJob()?.operation === 'restore'
        ? error().message
        : maintenanceJob()?.operation === 'move' && (error().code === 'library-busy' || isLibraryPauseErrorText(error().detail)) && error().detail
        ? error().detail!
        : `${maintenanceJob()!.root}: ${jobStatus(maintenanceJob()!)}`}</ProductErrorBanner>}</Show>
  </>
  return <>
    <Show when={props.updatesRevision === undefined} fallback={
      <ProductProjectSection title={message('projects.place.installations')} icon={Server}>
        <p class="dinkster-description">{message('installations.updatesScope')}</p>
        <JobsReadFailure />
        <JobErrors />
        <ProductPageLoad page={page} read={read()} loadingLabel={message('installations.loading')}>
          <Show when={page.value()?.all.length} fallback={<ProductPanelMessage tone="empty" message={message('installations.empty')} />}>
            <ProductPanel fill="quiet">
              <ProductList label={message('projects.place.installations')} variant="plain">
                <For each={installations()}>{([id, row]) => <InstallationSoftware root={row.root}
                  revision={(revisions().get(row.root) ?? 0) + readRevision()() + (props.updatesRevision ?? 0)}
                  disabled={!actionsAvailable()} overview={{ name: row.name, history: history() === id,
                    current: row.root === (props.installationRoot ?? page.value()?.open?.root),
                    toggle: () => setHistory(history() === id ? undefined : id),
                    status: setupJobActive(jobFor(row.root)) ? rowDetail(row) : undefined }}
                  onUpdate={(review) => setUpdating({ root: row.root, name: row.name, review })}
                  onRestore={(entry, time) => setRestoring({ root: row.root, name: row.name, entry, time })} />}</For>
              </ProductList>
            </ProductPanel>
          </Show>
        </ProductPageLoad>
      </ProductProjectSection>
    }>
    <ProductProjectsView
      narrowPanel={page.error() && !page.value() || showSetup() || developing() || narrowDetail() ? 'detail' : 'list'}
      back={{ label: message('projects.place.installations'), disabled: Boolean(developing()) && jobs.changing(), onSelect: () => { setDeveloping(undefined); setSettingUp(false); setNarrowDetail(false) } }}
      list={<>
        <ProductProjectListHeader id={heading} title={message('projects.place.installations')}
          newLabel={message('setup.start')} onNew={showSetup() ? undefined : () => { if (developing() && jobs.changing()) return; setDeveloping(undefined); setSetupHost(undefined); setSettingUp(true); setNarrowDetail(true) }} />
        <ProductPageAnswer page={page}>
          <Show when={!page.error() && page.value()?.all.length === 0}>
            <ProductPanelMessage tone="empty" message={message('installations.empty')} />
          </Show>
          <ProductProjectRows labelledBy={heading} loadingLabel={message('installations.loading')}
            projects={page.value()?.all.map((row) => {
              const job = jobFor(row.root)
              const value = job?.progress
              return { id: row.root, name: row.name, detail: rowDetail(row),
                state: job?.state === 'failed' ? 'failed' as const : setupJobActive(job) ? 'opening' as const : undefined,
                progress: setupJobActive(job) ? { label: rowDetail(row), value: value?.total && value.total > 0 ? Math.min(1, Math.max(0, value.completed / value.total)) : undefined } : undefined }
            })}
            action={(row) => <Show when={jobFor(row.id) && setupJobActive(jobFor(row.id)) && !jobs.changing() && jobFor(row.id)?.state !== 'cancelling'}>
              <ProductButton density="panel" icon={X}
                onClick={() => { void jobs.cancel() }}>{message('setup.cancel')}</ProductButton>
            </Show>}
            selected={showSetup() ? undefined : developing()?.root ?? selected()?.root}
            onSelect={(root) => { if (developing() && jobs.changing()) return; setDeveloping(undefined); setChosen(root); setSettingUp(false); setNarrowDetail(true) }} />
        </ProductPageAnswer>
      </>}
    >
      <ProductPageLoad page={page} read={read()} loadingLabel={message('installations.loading')} arrival="fade">
        <Show when={!selected() || showSetup() || developing()}><JobsReadFailure /></Show>
        <Show when={engineError()}>{(error) => <ProductErrorBanner onDismiss={() => setEngineError(undefined)}>{error()}</ProductErrorBanner>}</Show>
        <JobErrors />
        <Show when={!showSetup()} fallback={
          <SetupForm surface="projects" initialHost={setupHost()} onStatusChange={props.onSetupStatusChange} onInstallation={(installation) => {
            setChosen(installation.root)
            setSettingUp(false)
            void refresh()
          }} />
        }>
          <Show when={developing()} keyed fallback={<Show when={selected()}>
            {(installation) => <div class="projects-page-detail installations-page-detail">
              <Show when={installation().root} keyed>{(root) => <>
                <SelectedInstallationHeader root={root} name={installation().name} status={stateLabel(installation())} revision={(revisions().get(root) ?? 0) + readRevision()()}
                  actions={<Show when={actionsAvailable()}>
                    <ProductMenu label={message('installations.menu')} icon={Ellipsis} iconOnly items={[{
                      label: message('projects.menu.rename'),
                      onSelect: () => setRenaming(installation()),
                    }, 'separator', {
                      label: message('installations.update.action'),
                      onSelect: () => setUpdating({ root, name: installation().name }),
                    }, ...(['check', 'cleanup'] as const).map((operation) => ({
                      label: message(`installations.${operation}.action`),
                      onSelect: () => { void jobs.start({ operation, root }) },
                    })), {
                      label: message('installations.repair.action'),
                      onSelect: () => setRepairing({ root, name: installation().name }),
                    }, {
                      label: message('installations.move.action'),
                      onSelect: () => setMoving({ root, name: installation().name }),
                    }, {
                      label: message('installations.development.title'),
                      onSelect: () => { setDeveloping({ root, name: installation().name }); setNarrowDetail(true) },
                    }, {
                      label: message('installations.remove.action'), intent: 'remove',
                      onSelect: () => setRemoving({ root, name: installation().name, running: canStop(installation()) }),
                    }]} />
                    <Show when={canStop(installation())}><ProductButton
                      icon={Square}
                      onClick={() => { void changeEngine(installation(), 'stop') }}>{message('installations.stop.action')}</ProductButton></Show>
                  </Show>} />
                <JobsReadFailure />
                <InstallationSoftware root={root} revision={(revisions().get(root) ?? 0) + readRevision()()} openFolder={page.value()?.openFolder === true}
                  disabled={engineChanging() || page.pending() || Boolean(page.error()) || jobs.blocked()}
                  onUpdate={(review) => setUpdating({ root, name: installation().name, review })}
                  onRestore={(entry, time) => setRestoring({ root, name: installation().name, entry, time })}>
                <InstallationSandbox root={root} engine={installation().engine}
                  onSetupWsl={canSetupWsl() && actionsAvailable() ? () => { setSetupHost('wsl'); setSettingUp(true); setNarrowDetail(true) } : undefined}
                  restartDisabled={engineChanging() || page.pending() || Boolean(page.error()) || jobs.blocked()}
                  onRestart={canStop(installation()) ? () => changeEngine(installation(), 'restart') : undefined} />
                </InstallationSoftware>
              </>}</Show>
            </div>}
          </Show>}>{(target) => <InstallationDevelopment root={target.root} name={target.name} jobs={jobs}
            onDismiss={() => setDeveloping(undefined)} />}</Show>
        </Show>
      </ProductPageLoad>
    </ProductProjectsView>
    </Show>
    <Show when={updating()} keyed>{(target) => <InstallationUpdate {...target} jobs={jobs} onDismiss={() => setUpdating(undefined)} />}</Show>
    <Show when={repairing()} keyed>{(target) => <InstallationRepair {...target} jobs={jobs} onDismiss={() => setRepairing(undefined)} />}</Show>
    <Show when={restoring()} keyed>{(target) => <InstallationRestore root={target.root} name={target.name} entry={target.entry} time={target.time} jobs={jobs}
      onDismiss={() => setRestoring(undefined)} />}</Show>
    <Show when={moving()} keyed>{(target) => <InstallationMove root={target.root} name={target.name} jobs={jobs}
      onDismiss={() => setMoving(undefined)} />}</Show>
    <Show when={removing()} keyed>{(target) => <InstallationRemove root={target.root} name={target.name} running={target.running} jobs={jobs}
      onDismiss={() => setRemoving(undefined)} />}</Show>
    <Show when={renaming()} keyed>{(target) => <RenameDialog title={message('installations.rename.title')} name={target.name}
      onDismiss={() => setRenaming(undefined)} onSave={async (name) => {
        await supervisorApi('').installations.rename(target.root, name)
        dataChanged(source().readIdentity?.().owner ?? source(), 'installations')
        await refresh()
      }} />}</Show>
    <ProductToast notification={notification()} onDismiss={() => setNotification(undefined)} />
  </>
}
