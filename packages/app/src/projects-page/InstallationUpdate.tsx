import { For, Show } from 'solid-js'
import CircleArrowUp from 'lucide-solid/icons/circle-arrow-up'
import { formatByteSize } from '@dinkster/core'
import { supervisorApi } from '@dinkster/client'
import {
  createPageLoad, ProductButton, ProductDialog, ProductInlineProblem, ProductLoading,
  ProductNotice, ProductPath, ProductProjectSection, ProductRetryButton, ProductSegmented, ProductTable,
} from '@dinkster/ui'
import { useAppMessage } from '../locale.js'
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
    downgrade: boolean
    refusal: { message: string } | null
    components: { kind: 'engine' | 'base' | 'editor' | 'compiler' | 'tools' | 'pack'; name: string; current: Identity; target: Identity; changed: boolean; application?: 'launcher' | 'installation' }[]
    impact: { projects: { name: string; fallback: boolean }[] } | null
  }
}

export function installationComponent(row: UpdateReview['plan']['components'][number]) {
  return row.kind !== 'tools' && row.application !== 'launcher'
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
  const read = (channel?: Channel) => page.load(() => supervisorApi('').setup.planUpdate<UpdateReview>(props.root, channel, { logDetail: true }))
  if (props.review) void page.load(async () => props.review!)
  else void read()
  const plan = () => page.value()?.plan
  const switching = () => plan()?.channel !== plan()?.sourceChannel
  const changed = () => switching() || plan()?.components?.some((row) => installationComponent(row) && row.changed)
  const blocked = () => page.pending() || page.error() || props.jobs.blocked() || setupJobActive(page.value()?.activeJob)
    || !changed() || plan()?.root !== props.root || plan()?.stale !== false || plan()?.refusal !== null
    || !plan()?.components?.length || (switching() && !plan()?.impact?.projects)
  const apply = async () => {
    if (blocked()) return
    await props.jobs.start({ operation: 'update', planId: plan()!.id })
    props.onDismiss()
  }
  const identity = (value: Identity) => value?.version ?? value?.digest?.split(':').pop()?.slice(0, 12) ?? '-'
  return <ProductDialog title={message('installations.update.title', { name: props.name })} pending={props.jobs.changing()} onDismiss={props.onDismiss} growth="down"
    action={<ProductButton icon={CircleArrowUp} fill="solid" disabled={Boolean(blocked())} onClick={() => { void apply() }}>
      {message(switching() ? 'installations.update.switch' : 'installations.update.apply')}
    </ProductButton>}>
    <ProductPath value={props.root} />
    <Show when={page.pending()}><ProductLoading label={message('setup.checking')} /></Show>
    <Show when={!page.pending() && (page.error() || !plan()?.components)}>
      <ProductInlineProblem message={plan()?.refusal?.message ?? message('installations.update.failed')} onRetry={() => read()} />
    </Show>
    <Show when={!page.pending() && !page.error() && plan()?.components && plan()}>{(offer) => <>
      <ProductProjectSection title={message('installations.update.current', { channel: message(`setup.channel.${offer().sourceChannel}`) })}>
        <ProductSegmented label={message('setup.channel')} value={offer().channel} options={[
          { value: 'stable', label: message('setup.channel.stable') },
          { value: 'nightly', label: message('setup.channel.nightly') },
        ]} onChange={(channel) => {
          if (!props.jobs.changing() && (channel === 'stable' || channel === 'nightly')) void read(channel)
        }} />
      </ProductProjectSection>
      <Show when={offer().refusal}>{(problem) => <ProductNotice tone="warning">{problem().message}</ProductNotice>}</Show>
      <Show when={offer().stale}><ProductNotice tone="warning" action={
        <ProductRetryButton pending={page.pending()} onClick={() => read(offer().channel)} />
      }>{message('installations.update.cached')}</ProductNotice></Show>
      <Show when={!offer().stale && !offer().refusal && !changed()}><p>{message('installations.update.same')}</p></Show>
      <Show when={offer().downgrade}><ProductNotice tone="warning">{message('installations.update.older')}</ProductNotice></Show>
      <ProductTable variant="quiet" label={message('installations.update.changes')} rows={offer().components.filter(installationComponent)} columns={[
        { label: message('installations.restore.software'), cell: (row) => message(`installations.update.${row.kind}`, { name: row.name }) },
        { label: message('installations.restore.now'), cell: (row) => identity(row.current) },
        { label: message('installations.update.after'), cell: (row) => identity(row.target) },
      ]} />
      <For each={offer().components.filter((row) => row.kind === 'tools' && row.target)}>{(row) =>
        <p class="dinkster-description">{message('installations.update.tools', { version: identity(row.target) })}</p>}
      </For>
      <Show when={changed()}><p>{offer().downloadBytes == null ? message('installations.update.unknown')
        : message('installations.update.bytes', { size: formatByteSize(offer().downloadBytes!) })}</p></Show>
      <Show when={switching()}>
        <Show when={offer().impact?.projects} fallback={<ProductNotice tone="warning">{message('installations.update.noImpact')}</ProductNotice>}>
          {(projects) => <ProductProjectSection title={message('installations.update.projects', { count: projects().length })}>
            <For each={projects()}>{(project) => <p>{project.fallback ? message('installations.update.fallback', { name: project.name }) : project.name}</p>}</For>
          </ProductProjectSection>}
        </Show>
      </Show>
    </>}</Show>
  </ProductDialog>
}
