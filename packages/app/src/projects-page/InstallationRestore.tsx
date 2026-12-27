import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import ArchiveRestore from 'lucide-solid/icons/archive-restore'
import Wrench from 'lucide-solid/icons/wrench'
import X from 'lucide-solid/icons/x'
import {
  createPageLoad, ProductButton, ProductDialog, ProductNotice, ProductPageLoad, ProductPanelMessage, ProductPath, ProductSelect, ProductTable, ProductTableNote,
} from '@dinkster/ui'
import { activeLocale, formatByteSize } from '@dinkster/core'
import { RequestFailure, supervisorApi } from '@dinkster/client'
import type { SetupJob } from '../setup-job.js'
import { setupJobActive } from '../setup-job.js'
import { failureMessage, pageLoadFailure } from '../request-failure.js'
import { useAppMessage } from '../locale.js'
import { useSignal } from '../solid-adapter.js'

export interface InstallationRefusal {
  readonly code: string
  readonly neededBytes?: number
}

export interface DevelopmentSource {
  readonly kind: 'folder' | 'git'
  readonly location: string
  readonly version?: string
  readonly live?: boolean
}

export interface DevelopmentSources {
  readonly engine: DevelopmentSource
  readonly packs: readonly DevelopmentSource[]
  readonly editor: { readonly kind: 'released' | 'folder' | 'git' | 'dev'; readonly location?: string; readonly version?: string }
}

interface PlanRefusals {
  readonly refusal?: InstallationRefusal | null
  readonly refusals?: Readonly<Record<string, InstallationRefusal>>
}

const setup = supervisorApi('').setup
const log = { logDetail: true } as const

async function request<T>(send: () => Promise<T>, onRefusal?: (refused: PlanRefusals) => void): Promise<T> {
  try {
    return await send()
  } catch (failure) {
    if (onRefusal && failure instanceof RequestFailure && failure.status === 409) {
      const body = failure.body as PlanRefusals | undefined
      if (typeof body?.refusal?.code === 'string' || body?.refusals) onRefusal(body)
    }
    throw new Error(failureMessage(failure), { cause: failure })
  }
}

type Operation = Exclude<SetupJob['operation'], 'setup' | undefined>

function startJob(operation: Operation, planId: string): Promise<SetupJob> {
  switch (operation) {
    case 'restore': return setup.startRestore(planId, log)
    case 'remove': return setup.startRemove(planId, log)
    case 'update': return setup.startUpdate(planId, log)
    case 'check': return setup.startCheck(planId, log)
    case 'repair': return setup.startRepair(planId, log)
    case 'cleanup': return setup.startCleanup(planId, log)
    case 'move': return setup.startMove(planId, log)
    case 'development': return setup.startDevelopment(planId, log)
  }
}

export function InstallationRepair(props: {
  root: string; name: string; jobs: ReturnType<typeof createInstallationJobs>; onDismiss: () => void
}) {
  const message = useAppMessage()
  type Review = { plan: { id: string; root: string; version: string; approval: string }; activeJob: SetupJob | null }
  const page = createPageLoad<Review>()
  const read = async () => {
    const review = await request(() => setup.planRepair<Review>(props.root, log))
    if (review.plan.root !== props.root || !review.plan.id || !review.plan.version || !review.plan.approval || setupJobActive(review.activeJob)) {
      throw new Error(message('installations.repair.unavailable'))
    }
    return review
  }
  void page.load(read)
  const disabled = () => !page.value() || page.pending() || Boolean(page.error()) || props.jobs.blocked()
  const repair = async () => {
    if (disabled()) return
    await props.jobs.start({ operation: 'repair', planId: page.value()!.plan.id })
    props.onDismiss()
  }
  return <ProductDialog title={message('installations.repair.title', { name: props.name })} pending={props.jobs.changing()} onDismiss={props.onDismiss}
    action={<ProductButton icon={Wrench} fill="solid" disabled={disabled()} onClick={() => { void repair() }}>{message('installations.repair.action')}</ProductButton>}>
    <ProductPath value={props.root} />
    <ProductPageLoad page={page} read={read} loadingLabel={message('setup.checking')}>
      {(review) => <p>{message('installations.repair.detail', { version: review.plan.version })}</p>}
    </ProductPageLoad>
  </ProductDialog>
}

/** The page observes process-owned work independently of the selected detail or review. */
export function createInstallationJobs(onTerminal: (job: SetupJob) => void) {
  const message = useAppMessage()
  const page = createPageLoad<SetupJob | null>()
  const [changing, setChanging] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [refusal, setRefusal] = createSignal<InstallationRefusal>()
  const [refusals, setRefusals] = createSignal<Readonly<Record<string, InstallationRefusal>>>({})
  const receiveRefusals = (result: PlanRefusals) => {
    setRefusal(result.refusal ?? undefined)
    setRefusals(result.refusals ?? {})
  }
  const [unresolved, setUnresolved] = createSignal(false)
  let disposed = false
  let observed = false
  let discoveryAttempts = 0
  let previousId: string | undefined
  const reconciled = new Set<string>()
  const read = async () => {
    const tracked = page.value()
    if (setupJobActive(tracked)) {
      try {
        return await request(() => setup.installationJob<SetupJob>(tracked!.id, log))
      } catch (failure) {
        const cause = (failure as Error).cause
        if (!(cause instanceof RequestFailure) || cause.status !== 404) throw failure
        // The supervisor's process-owned registry can disappear on restart.
        setError((failure as Error).message)
      }
    }
    if (unresolved()) discoveryAttempts--
    const { activeJob } = await request(() => setup.activeJob<{ activeJob: SetupJob | null }>(log))
    if (unresolved()) {
      if (activeJob && activeJob.id !== previousId) { setUnresolved(false); discoveryAttempts = 0 }
      else if (discoveryAttempts <= 0) throw new Error(message('installations.jobs.unresolved'))
    }
    return setupJobActive(activeJob)
      ? request(() => setup.installationJob<SetupJob>(activeJob!.id, log)) : activeJob
  }
  const refresh = () => page.load(async () => {
    try {
      return await read()
    } catch (failure) {
      if (unresolved()) throw failure
      throw pageLoadFailure((failure as Error).cause ?? failure, message('installations.jobs.readFailed'))
    }
  })
  const blocked = () => changing() || unresolved() || page.pending() || Boolean(page.error()) || setupJobActive(page.value())
  async function start(target: { readonly operation: 'restore' | 'remove' | 'update' | 'repair'; readonly planId: string } | {
    readonly operation: 'check' | 'cleanup'; readonly root: string
  } | {
    readonly operation: 'move'; readonly root: string; readonly destination: string
  } | DevelopmentSources & {
    readonly operation: 'development'; readonly root: string
  }): Promise<boolean> {
    if (blocked()) return false
    setChanging(true)
    setError(undefined)
    setRefusal(undefined)
    setRefusals({})
    let submitted = false
    try {
      let planId: string
      if ('planId' in target) planId = target.planId
      else {
        type Review = { plan: { id: string } & PlanRefusals; activeJob: SetupJob | null }
        const review = await request((): Promise<Review> => {
          switch (target.operation) {
            case 'move': return setup.planMove({ root: target.root, destination: target.destination }, log)
            case 'development': {
              const { operation: _, ...form } = target
              return setup.planDevelopment(form, log)
            }
            case 'check': return setup.planCheck(target.root, log)
            case 'cleanup': return setup.planCleanup(target.root, log)
          }
        })
        if (disposed) return false
        if (setupJobActive(review.activeJob)) {
          await page.load(async () => review.activeJob)
          return false
        }
        if (review.plan.refusal || Object.keys(review.plan.refusals ?? {}).length) {
          receiveRefusals(review.plan)
          return false
        }
        planId = review.plan.id
      }
      submitted = true
      const job = await request(() => startJob(target.operation, planId),
        target.operation === 'move' || target.operation === 'development' || target.operation === 'remove' ? receiveRefusals : undefined)
      if (!disposed) await page.load(async () => job)
      return true
    } catch (failure) {
      // Discover an ambiguous start; repeating POST would reuse unreviewed authority.
      if (!disposed) {
        const cause = (failure as Error).cause
        if (submitted && (!(cause instanceof RequestFailure) || cause.status === undefined || cause.status >= 500)) {
          previousId = page.value()?.id
          discoveryAttempts = 8
          setUnresolved(true)
        }
        await refresh()
        if (!refusal() && !Object.keys(refusals()).length) setError(target.operation === 'restore' ? (failure as Error).message : message('installations.jobs.failed'))
      }
      return false
    } finally {
      if (!disposed) setChanging(false)
    }
  }
  async function cancel() {
    const job = page.value()
    if (changing() || !job?.operation || job.operation === 'setup' || !setupJobActive(job) || job.state === 'cancelling') return
    setChanging(true)
    setError(undefined)
    try {
      const result = await request(() => setup.cancelInstallationJob<SetupJob>(job.id, log))
      if (!disposed) await page.load(async () => result)
    } catch (failure) {
      if (!disposed) {
        await refresh()
        setError(job.operation === 'restore' ? (failure as Error).message : message('installations.jobs.failed'))
      }
    } finally {
      if (!disposed) setChanging(false)
    }
  }
  createEffect(() => {
    const job = page.value()
    if (job === undefined) return
    if (job?.operation && job.operation !== 'setup' && !setupJobActive(job) && !reconciled.has(job.id)) {
      reconciled.add(job.id)
      if (observed) onTerminal(job)
    }
    observed = true
    if ((!setupJobActive(job) && !(unresolved() && discoveryAttempts > 0)) || page.pending() || changing()) return
    const timer = setTimeout(() => { void refresh() }, 750)
    onCleanup(() => clearTimeout(timer))
  })
  onCleanup(() => { disposed = true })
  void refresh()
  return { page, refresh, blocked, changing, unresolved, error, refusal, refusals, dismissError: () => setError(undefined), start, cancel }
}

export interface Snapshot {
  readonly engine: { readonly version: string }
  readonly metadata?: Readonly<Record<string, string>>
}

export type RecordedSoftware = readonly {
  kind: 'engine' | 'editor' | 'compiler' | 'base' | 'pack'
  name: string
  version: string | null
  digest: string | null
}[]

interface Availability {
  availableLocally: boolean
  downloadRequired: readonly { artifact: string; size?: number | null }[]
  unavailableExact: readonly { kind: string; artifact: string; pack?: string }[]
}

interface RestorePlan {
  readonly exact: boolean
  readonly restartRequired?: boolean
  readonly nextUpdateChannel?: SetupJob['channel']
  readonly affectedProjects?: readonly { name: string }[] | null
  readonly currentSoftware?: RecordedSoftware | null
  readonly requestedSoftware?: RecordedSoftware
  readonly availability?: Availability
  readonly alternatives: readonly { readonly planId: string; readonly approval: string; readonly snapshot: Snapshot; software?: RecordedSoftware; availability?: Availability }[]
}

interface RestoreCheck {
  readonly plan: RestorePlan
  readonly now: Snapshot | undefined
  readonly recorded: Snapshot | undefined
}

interface Software {
  /** Versions a person recognizes, by piece: Dinkster, the editor, Python, PyTorch and each node pack. */
  readonly pieces: ReadonlyMap<string, string>
  /** Every other installed Python package. */
  readonly packages: ReadonlyMap<string, string>
}

const parsed = <T,>(text: string | undefined): T | undefined => {
  try { return text === undefined ? undefined : JSON.parse(text) as T } catch { return undefined }
}

export function software(snapshot: Snapshot, recorded?: RecordedSoftware): Software {
  const metadata = snapshot.metadata ?? {}
  const pieces = new Map<string, string>([['dinkster', snapshot.engine.version]])
  const packages = new Map<string, string>()
  for (const wheel of parsed<{ wheels?: readonly { filename?: unknown }[] }>(metadata['installed-wheels.json'])?.wheels ?? []) {
    if (typeof wheel.filename !== 'string') continue
    const [name, version] = wheel.filename.split('-')
    if (name && version) packages.set(name.toLowerCase().replaceAll('_', '-'), version)
  }
  const python = parsed<{ python?: unknown }>(metadata['base-manifest.json'])?.python
  for (const [piece, value] of [['editor', packages.get('dinkster-frontend')], ['compiler', packages.get('dinkster-workflow')], ['python', python], ['pytorch', packages.get('torch')]] as const) {
    if (typeof value === 'string') pieces.set(piece, value)
  }
  for (const name of ['dinkster', 'dinkster-frontend', 'dinkster-workflow', 'torch']) packages.delete(name)
  for (const row of parsed<{ packs?: readonly { pack?: unknown; version?: unknown }[] }>(metadata['dinkster.lock'])?.packs ?? []) {
    if (typeof row.pack !== 'string' || typeof row.version !== 'string') continue
    pieces.set(`pack:${row.pack}`, row.version)
    packages.delete(row.pack)
  }
  for (const row of recorded ?? []) {
    const key = row.kind === 'engine' ? 'dinkster' : row.kind === 'pack' ? `pack:${row.name}` : row.kind
    const digest = row.digest?.split(':').pop()?.slice(0, 12)
    const version = row.kind === 'base' && digest ? `${row.version ?? row.name} (${digest})` : row.version ?? digest
    if (version) pieces.set(key, version)
  }
  return { pieces, packages }
}

export function usePieceName() {
  const message = useAppMessage()
  return (key: string) => {
    if (key === 'compiler' || key === 'base') return message(`installations.update.${key}`)
    if (!key.startsWith('pack:')) return message(`installations.restore.piece.${key}`)
    const words = key.slice('pack:'.length).replace(/^dinkster-/, '').replaceAll('-', ' ')
    return message('installations.restore.piece.pack', { name: words.charAt(0).toUpperCase() + words.slice(1) })
  }
}

const pieceOrder = ['dinkster', 'editor', 'compiler', 'base', 'python', 'pytorch']
const byVersion = (left: string | undefined, right: string | undefined) => (left ?? '').localeCompare(right ?? '', undefined, { numeric: true })

interface Change {
  readonly key: string
  readonly now: string | undefined
  readonly after: string | undefined
  /** The recorded version that is no longer available and is replaced. */
  readonly gone?: string | undefined
  readonly packages?: number
}

export function InstallationRestore(props: {
  readonly root: string
  readonly name: string
  readonly entry: number
  readonly time: string
  readonly jobs: ReturnType<typeof createInstallationJobs>
  readonly onDismiss: () => void
}) {
  const message = useAppMessage()
  const locale = useSignal(activeLocale)
  const page = createPageLoad<RestoreCheck>()
  const [choice, setChoice] = createSignal('')
  const [outcome, setOutcome] = createSignal<'refused' | 'changed' | 'unconfirmed'>()
  const read = async (): Promise<RestoreCheck> => {
    try {
      const [{ plan }, record] = await Promise.all([
        request(() => setup.planRestore<{ plan: RestorePlan }>(props.root, props.entry, log)),
        request(() => supervisorApi('').installations.history<{ current: number | null; history: readonly { id: number; kind?: string; generation: number; snapshot: Snapshot }[] }>(props.root, log)),
      ])
      return {
        plan,
        now: record.history.find((entry) => entry.kind !== 'import' && entry.generation === record.current)?.snapshot,
        recorded: record.history.find((entry) => entry.id === props.entry)?.snapshot,
      }
    } catch (failure) {
      throw pageLoadFailure((failure as Error).cause ?? failure, message('installations.restore.readFailed'))
    }
  }
  const view = createMemo(() => {
    const check = page.value()
    if (!check) return undefined
    const now = check.plan.currentSoftware !== null && check.now ? software(check.now, check.plan.currentSoftware) : undefined
    const recorded = check.recorded && software(check.recorded, check.plan.requestedSoftware)
    const alternatives = check.plan.alternatives.map((alternative) => ({ alternative, software: software(alternative.snapshot, alternative.software) }))
    const keys = [...new Set([now, recorded, ...alternatives.map((row) => row.software)].flatMap((side) => side ? [...side.pieces.keys()] : []))]
      .sort((left, right) => {
        const rank = (key: string) => key.startsWith('pack:') ? pieceOrder.length : pieceOrder.indexOf(key)
        return rank(left) - rank(right) || left.localeCompare(right)
      })
    // Each replacement is a whole installation; the choice sits on the first piece where they differ.
    const varying = keys.filter((key) => new Set(alternatives.map((row) => row.software.pieces.get(key))).size > 1)
    const choiceKey = varying[0]
    if (choiceKey) alternatives.sort((left, right) => byVersion(left.software.pieces.get(choiceKey), right.software.pieces.get(choiceKey)))
    return { check, now, recorded, alternatives, keys, varying, choiceKey }
  })
  createEffect(() => {
    setChoice(view()?.alternatives[0]?.alternative.planId ?? '')
  })
  const selected = () => view()?.alternatives.find((row) => row.alternative.planId === choice())
  const value = (version: string | undefined, known: boolean) => version ?? message(known ? 'installations.restore.notInstalled' : 'installations.restore.unknown')
  const changes = createMemo((): readonly Change[] => {
    const current = view()
    const after = selected()
    if (!current || !after) return []
    const rows: Change[] = current.keys.flatMap((key) => {
      const now = current.now?.pieces.get(key)
      const next = after.software.pieces.get(key)
      const recorded = current.recorded?.pieces.get(key)
      const gone = !current.check.plan.exact && recorded !== undefined && recorded !== next ? recorded : undefined
      return now === next && key !== current.choiceKey && !gone ? [] : [{ key, now, after: next, gone }]
    })
    const names = new Set([...current.now?.packages.keys() ?? [], ...after.software.packages.keys()])
    const packages = [...names].filter((name) => current.now?.packages.get(name) !== after.software.packages.get(name)).length
    return packages ? [...rows, { key: 'other', now: undefined, after: undefined, packages }] : rows
  })
  const pieceName = usePieceName()
  const restorable = () => Boolean(view()?.alternatives.length && changes().length)
  const plan = () => page.value()?.plan
  const availability = () => selected()?.alternative.availability
  const downloads = () => availability()?.downloadRequired ?? []
  const disabled = () => !restorable() || !selected() || page.pending() || Boolean(page.error()) || props.jobs.changing() || props.jobs.blocked()
    || Boolean(availability()?.unavailableExact.length) || plan()?.currentSoftware === null
  let before: string | undefined
  const started = () => {
    const job = props.jobs.page.value()
    return job?.operation === 'restore' && job.root === props.root && job.id !== before
  }
  createEffect(() => { if (outcome() === 'unconfirmed' && started()) props.onDismiss() })
  const restore = async () => {
    const alternative = selected()?.alternative
    if (!alternative || disabled()) return
    const reviewed = page.value()!.plan.alternatives.map((row) => row.approval).join()
    before = props.jobs.page.value()?.id
    setOutcome(undefined)
    if (await props.jobs.start({ operation: 'restore', planId: alternative.planId })) return props.onDismiss()
    // An unanswered start may still have begun; only the page's job discovery can tell.
    const unconfirmed = props.jobs.unresolved()
    props.jobs.dismissError()
    if (started()) return props.onDismiss()
    await page.load(read)
    if (started()) return props.onDismiss()
    const current = page.value()
    if (page.error() || !current) return
    setOutcome(unconfirmed ? 'unconfirmed' : current.plan.alternatives.map((row) => row.approval).join() === reviewed ? 'refused' : 'changed')
  }
  void page.load(read)
  const [usage, setUsage] = createSignal<number | null>(null)
  const projects = () => {
    const affected = plan()?.affectedProjects
    return affected === undefined ? usage() : affected?.length ?? null
  }
  const [channel, setChannel] = createSignal<SetupJob['channel']>()
  void request(() => supervisorApi('').installations.facts<{ build: { channel?: SetupJob['channel'] } | null }>(props.root, log))
    .then((facts) => setChannel(facts.build?.channel), () => undefined)
  createEffect(() => {
    if (!plan() || plan()?.affectedProjects !== undefined) return
    void request(() => supervisorApi('').installations.usage<{ projects: number | null }>(props.root, log))
      .then((result) => setUsage(result.projects), () => undefined)
  })
  const time = () => new Date(props.time).toLocaleString(locale().tag, { dateStyle: 'medium', timeStyle: 'short' })
  const button = () => <ProductButton icon={ArchiveRestore} fill="solid" disabled={disabled()} onClick={() => { void restore() }}>{message(downloads().length ? 'installations.restore.download' : 'installations.restore.apply')}</ProductButton>
  return <ProductDialog title={message('installations.restore.dialogTitle', { time: time() })} pending={props.jobs.changing()} onDismiss={props.onDismiss} size="wide"
    action={!view() || restorable() ? button() : undefined}>
    <Show when={restorable()}>
      <p class="dinkster-description">{projects() === null
        ? message('installations.restore.explanation', { name: props.name })
        : message('installations.restore.explanationUsed', { name: props.name, count: projects()! })}</p>
      <Show when={plan()?.nextUpdateChannel ?? channel()}>{(saved) => <p class="dinkster-description">{message('installations.restore.channel', { channel: message(`setup.channel.${saved()}`) })}</p>}</Show>
      <Show when={plan()?.restartRequired}><p class="dinkster-description">{message('installations.restore.restart', { name: props.name })}</p></Show>
    </Show>
    <Show when={plan()?.affectedProjects === null}><ProductNotice tone="warning">{message('installations.restore.impactUnknown')}</ProductNotice></Show>
    <Show when={plan()?.affectedProjects?.length}><p class="dinkster-description">{plan()?.affectedProjects?.map((project) => project.name).join(', ')}</p></Show>
    <Show when={plan()?.currentSoftware === null}><ProductNotice tone="warning">{message('installations.restore.currentUnknown')}</ProductNotice></Show>
    <For each={plan()?.availability?.unavailableExact}>{(item) => <ProductNotice tone="warning">
      {item.kind === 'live source' ? message('installations.restore.liveSource')
        : item.kind === 'pack-source' ? message('installations.restore.packSource', { name: item.pack ?? item.artifact })
          : message('installations.restore.missing', { name: item.artifact })}
    </ProductNotice>}</For>
    <Show when={restorable() && !plan()?.exact}><ProductNotice tone="warning">{message('installations.restore.substitution')}</ProductNotice></Show>
    <Show when={restorable() && availability()?.availableLocally}><p class="dinkster-description">{message('installations.restore.local')}</p></Show>
    <Show when={restorable() && downloads().length}>
      <ProductTable variant="quiet" label={message('installations.restore.required')} rows={downloads()} columns={[
        { label: message('installations.restore.required'), cell: (row) => row.artifact },
        { label: message('installations.size'), cell: (row) => row.size == null ? message('installations.restore.unknown') : formatByteSize(row.size) },
      ]} />
    </Show>
    <Show when={!page.error() && !page.pending() && restorable() && outcome()}>{(line) => <ProductPanelMessage tone="error" message={message(`installations.restore.outcome.${line()}`)} />}</Show>
    <ProductPageLoad page={page} read={read} loadingLabel={message('installations.restore.loading')}>
      {() => <Show when={view()?.alternatives.length} fallback={<ProductPanelMessage tone="error" message={message('installations.restore.unavailable')} />}>
        <Show when={changes().length} fallback={<p class="dinkster-description">{message('installations.restore.same')}</p>}>
          <ProductTable variant="quiet" label={message('installations.restore.changes')} rows={changes()} columns={[
            { label: message('installations.restore.software'), cell: (row) => <>
              {row.key === 'other' ? message('installations.restore.piece.other') : pieceName(row.key)}
              <Show when={row.gone}>{(gone) => <ProductTableNote tone="warning">{message('installations.restore.gone', { version: gone() })}</ProductTableNote>}</Show>
            </> },
            { label: message('installations.restore.now'), cell: (row) => row.key === 'other' ? undefined : value(row.now, Boolean(view()?.now)) },
            { label: message('installations.restore.after'), cell: (row) => row.key === 'other'
              ? message('installations.restore.packages', { count: row.packages ?? 0 })
              : <Show when={row.key === view()?.choiceKey && view()!.alternatives.length > 1} fallback={value(row.after, true)}>
                <ProductSelect aria-label={message('installations.restore.choose', { name: pieceName(row.key) })} value={choice()}
                  disabled={page.pending() || props.jobs.changing()} onChange={setChoice}
                  options={view()!.alternatives.map((option, _, all) => {
                    const [first, ...rest] = view()!.varying.map((key) => value(option.software.pieces.get(key), true))
                    const shared = all.some((other) => other !== option && value(other.software.pieces.get(view()!.choiceKey!), true) === first)
                    return { value: option.alternative.planId, label: shared && rest.length ? `${first} (${rest.join(', ')})` : first! }
                  })} />
              </Show> },
          ]} />
        </Show>
      </Show>}
    </ProductPageLoad>
    <Show when={view() && !restorable()}>
      <div class="dinkster-dialog-actions"><ProductButton icon={X} disabled={props.jobs.changing()} onClick={props.onDismiss}>{message('common.cancel')}</ProductButton></div>
    </Show>
  </ProductDialog>
}
