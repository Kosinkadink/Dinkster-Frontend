import { createSignal, For, Show } from 'solid-js'
import CircleArrowUp from 'lucide-solid/icons/circle-arrow-up'
import { formatByteSize } from '@dinkster/core'
import { RequestFailure, supervisorApi } from '@dinkster/client'
import {
  createPageLoad, ProductButton, ProductCheckbox, ProductDialog, ProductInlineProblem, ProductLoading,
  ProductNotice, ProductPath, ProductProjectSection, ProductRetryButton, ProductSegmented, ProductTable,
} from '@dinkster/ui'
import { useAppMessage } from '../locale.js'
import { failureMessage } from '../request-failure.js'
import { setupJobActive, type SetupJob } from '../setup-job.js'
import type { createInstallationJobs } from './InstallationRestore.js'

type Channel = SetupJob['channel']
type Identity = { version: string | null; digest: string | null } | null
export interface UpdateReview {
  activeJob: SetupJob | null
  plan: {
    id: string
    root: string
    version: string
    sourceChannel: Channel
    channel: Channel
    stale: boolean
    downloadBytes: number | null
    downloadEstimate?: { bytes: number | null }
    downgrade: boolean
    refusal: { message: string } | null
    choices?: { id: string; kind: 'runtime' | 'pack'; name: string; selected: boolean }[]
    restartRequired?: boolean
    components: { kind: 'engine' | 'base' | 'editor' | 'compiler' | 'tools' | 'pack'; name: string; current: Identity; target: Identity; changed: boolean; dependenciesChanged?: boolean; application?: 'launcher' | 'installation'; choiceId?: string | null }[]
    impact: { projects: { name: string; fallback: boolean }[] } | null
  }
}

function installationComponent(row: UpdateReview['plan']['components'][number]) {
  return row.kind !== 'tools' && row.application !== 'launcher'
}

export function availableUpdates(plan: UpdateReview['plan']) {
  // Earlier Home versions offer only one atomic installation update.
  return plan.choices?.length ?? Number(Boolean(plan.components?.some((row) => installationComponent(row) && row.changed)))
}

export function InstallationUpdate(props: {
  root: string
  name: string
  review?: UpdateReview
  jobs: ReturnType<typeof createInstallationJobs>
  onDismiss: () => void
}) {
  const message = useAppMessage()
  const page = createPageLoad<UpdateReview>()
  const [selection, setSelection] = createSignal<string[]>()
  const [channel, setChannel] = createSignal<Channel | undefined>(props.review?.plan.channel)
  const read = (channel?: Channel, selected?: string[]) => {
    setChannel(channel)
    setSelection(selected)
    if (selected?.length === 0) return
    return page.load(async () => {
      const review = await supervisorApi('').setup.planUpdate<UpdateReview>(props.root, channel, { logDetail: true, ...(selected ? { selected } : {}) })
      if (selected) {
        const accepted = review.plan.choices?.filter((item) => item.selected)
        if (review.plan.channel !== channel || accepted?.length !== selected.length || !accepted.every((item) => selected.includes(item.id))) {
          throw new Error(message('installations.update.failed'))
        }
      }
      return review
    })
  }
  if (props.review) void page.load(async () => props.review!)
  else void read()
  const plan = () => page.value()?.plan
  const downloadBytes = () => plan()?.downloadEstimate ? plan()!.downloadEstimate!.bytes : plan()?.downloadBytes
  const switching = () => plan()?.channel !== plan()?.sourceChannel
  const picked = () => selection() ?? plan()?.choices?.filter((choice) => choice.selected).map((choice) => choice.id)
  const reviewed = () => !page.pending() && !page.error()
  const selectionRefused = () => page.error() instanceof RequestFailure
    && (page.error() as RequestFailure).status === 409 && (page.error() as RequestFailure).code === 'update-failed'
  const refusalMessage = () => {
    // Only extract bounded package/version tokens from the known dependency refusal, never arbitrary remote diagnostics.
    const dependency = (page.error() as RequestFailure | undefined)?.serverMessage?.match(
      /^Engine ([0-9][A-Za-z0-9.+-]{0,63}) requires ([a-z0-9][a-z0-9-]{0,127}) >= ([0-9][A-Za-z0-9.+-]{0,63}) \(selected: ([A-Za-z0-9.+-]{1,64})\)\. Check the registry and retry with the required pack update\.$/,
    )
    return dependency ? message('installations.update.requiredPack', {
      engine: dependency[1]!, pack: dependency[2]!, minimum: dependency[3]!, selected: dependency[4]!,
    }) : message('installations.update.selectionRefused')
  }
  const changed = () => switching() || Boolean(plan() && availableUpdates(plan()!))
  const blocked = () => page.pending() || page.error() || props.jobs.blocked() || setupJobActive(page.value()?.activeJob)
    || (!switching() && picked()?.length === 0) || !changed() || plan()?.root !== props.root || plan()?.stale !== false || plan()?.refusal !== null
    || !plan()?.components?.length || (switching() && !plan()?.impact?.projects)
  const apply = async () => {
    if (blocked()) return
    await props.jobs.start({ operation: 'update', planId: plan()!.id })
    props.onDismiss()
  }
  const identity = (value: Identity, other: Identity) => {
    const digest = value?.digest?.split(':').pop()?.slice(0, 12)
    return value?.version && value.version === other?.version && digest && value.digest !== other.digest
      ? `${value.version} (${digest})` : value?.version ?? digest ?? '-'
  }
  return <ProductDialog title={message('installations.update.title', { name: props.name })} pending={props.jobs.changing()} onDismiss={props.onDismiss} size="wide"
    action={<ProductButton icon={CircleArrowUp} fill="solid" disabled={Boolean(blocked())} onClick={() => { void apply() }}>
      {message(switching() ? 'installations.update.switch' : plan()?.choices ? 'installations.update.download' : 'installations.update.apply')}
    </ProductButton>}>
    <ProductPath value={props.root} />
    <Show when={page.pending()}><ProductLoading label={message('setup.checking')} /></Show>
    <Show when={!page.pending() && selectionRefused()}>
      <ProductNotice tone="warning">{refusalMessage()}</ProductNotice>
    </Show>
    <Show when={!page.pending() && !selectionRefused() && (page.error() || !plan()?.components)}>
      <ProductInlineProblem message={failureMessage(page.error(), message('installations.update.failed'))} onRetry={() => read(channel(), selection())} />
    </Show>
    <Show when={plan()?.components && plan()}>{(offer) => <>
      <ProductProjectSection title={message('installations.update.current', { channel: message(`setup.channel.${offer().sourceChannel}`) })}>
        <ProductSegmented label={message('setup.channel')} value={channel() ?? offer().channel} options={[
          { value: 'stable', label: message('setup.channel.stable') },
          { value: 'nightly', label: message('setup.channel.nightly') },
        ]} onChange={(channel) => {
          if (!page.pending() && !props.jobs.changing() && (channel === 'stable' || channel === 'nightly')) void read(channel)
        }} />
      </ProductProjectSection>
      <Show when={reviewed()}>
      <Show when={offer().refusal}>{(problem) => <ProductNotice tone="warning">{problem().message}</ProductNotice>}</Show>
      <Show when={offer().stale}><ProductNotice tone="warning" action={
        <ProductRetryButton pending={page.pending()} onClick={() => read(offer().channel, selection())} />
      }>{message('installations.update.cached')}</ProductNotice></Show>
      <Show when={!offer().stale && !offer().refusal && !changed()}><p>{message('installations.update.same')}</p></Show>
      <Show when={offer().downgrade && (switching() || picked()?.length !== 0)}><ProductNotice tone="warning">{message('installations.update.older')}</ProductNotice></Show>
      </Show>
      <Show when={!switching() && offer().choices?.length}>
        <ProductProjectSection title={message('installations.update.choose')}>
          <For each={offer().choices}>{(choice) => <ProductCheckbox
            label={choice.kind === 'runtime' ? message('installations.update.runtime') : message('installations.update.pack', { name: choice.name })}
            checked={picked()?.includes(choice.id) ?? false} disabled={page.pending() || props.jobs.changing() || offer().stale || Boolean(offer().refusal)}
            onChange={(event) => {
              const ids = picked() ?? []
              void read(offer().channel, event.currentTarget.checked ? [...ids, choice.id] : ids.filter((id) => id !== choice.id))
            }} />}</For>
          <Show when={!picked()?.length}><p>{message('installations.update.select')}</p></Show>
        </ProductProjectSection>
      </Show>
      <Show when={reviewed() && (switching() || picked()?.length !== 0)}>
      <ProductTable variant="quiet" label={message('installations.update.changes')} rows={offer().components.filter((row) => installationComponent(row)
        && (!offer().choices || switching() || row.choiceId && picked()?.includes(row.choiceId)))} columns={[
        { label: message('installations.restore.software'), cell: (row) => message(`installations.update.${row.kind}`, { name: row.name }) },
        { label: message('installations.restore.now'), cell: (row) => identity(row.current, row.target) },
        { label: message('installations.update.after'), cell: (row) => row.dependenciesChanged && row.current?.version === row.target?.version
          ? message('installations.update.dependencies', { version: identity(row.target, row.current) }) : identity(row.target, row.current) },
      ]} />
      <Show when={offer().restartRequired}><p class="dinkster-description">{message('installations.update.restart', { name: props.name })}</p></Show>
      <Show when={changed()}><p class="dinkster-description">{downloadBytes() == null ? message('installations.update.unknown')
        : message('installations.update.bytes', { size: formatByteSize(downloadBytes()!) })}</p></Show>
      <Show when={switching() || offer().impact?.projects || (offer().choices && changed())}>
        <Show when={offer().impact?.projects} fallback={<ProductNotice tone="warning">{message(switching() ? 'installations.update.noImpact' : 'installations.restore.impactUnknown')}</ProductNotice>}>
          {(projects) => <p class="dinkster-description">{message('installations.update.projects', { count: projects().length })}
            {projects().length ? ': ' : ''}{projects().map((project) => project.fallback ? message('installations.update.fallback', { name: project.name }) : project.name).join(', ')}
          </p>}
        </Show>
      </Show>
      </Show>
    </>}</Show>
  </ProductDialog>
}
