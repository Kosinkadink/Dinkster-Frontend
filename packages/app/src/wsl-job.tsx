import { createEffect, createSignal, onCleanup, Show, untrack, type Signal } from 'solid-js'
import { ProductButton, ProductErrorBanner, ProductPanelMessage, ProductProgress, ProductTextButton, ProductToast } from '@dinkster/ui'
import { formatByteSize } from '@dinkster/core'
import type { DinksterDesktopBridge, WslJob } from './desktop-bridge.js'
import { useAppMessage } from './locale.js'

export const wslJobActive = (job: WslJob | undefined) => job?.state === 'running' || job?.state === 'cancelling'

const nativeJobs = new WeakMap<object, {
  unresolvedStart: Signal<boolean>
  jobs: Partial<Record<'prepare' | 'copy-models', {
    job: Signal<WslJob | undefined>
    changing: Signal<boolean>
    failedRead: Signal<boolean>
  }>>
}>()

/** Desktop owns the operation; leaving the view only stops observing it. */
export function createWslJob(bridge: Pick<DinksterDesktopBridge, 'prepareWsl' | 'copyWslModels' | 'wslJob' | 'cancelWslJob'> | undefined, operation: 'prepare' | 'copy-models', onCompleted: () => void) {
  const native = (bridge && nativeJobs.get(bridge)) || { unresolvedStart: createSignal(false), jobs: {} }
  const jobs = native.jobs
  // Native starts can outlive a view, including a lost reply with no job ID.
  const state = jobs[operation] ??= {
    job: createSignal<WslJob>(), changing: createSignal(false), failedRead: createSignal(false),
  }
  if (bridge) nativeJobs.set(bridge, native)
  const [job, setJob] = state.job
  const [changing, setChanging] = state.changing
  const [failedRead, setFailedRead] = state.failedRead
  const [unresolvedStart, setUnresolvedStart] = native.unresolvedStart
  const busy = () => unresolvedStart() || changing() || wslJobActive(job()) || failedRead()
  const start = async () => {
    if (busy()) return
    setUnresolvedStart(true)
    setChanging(true)
    setFailedRead(false)
    setJob(undefined)
    try {
      const result = operation === 'prepare' ? await bridge!.prepareWsl!() : await bridge!.copyWslModels!()
      setJob(result)
      setUnresolvedStart(false)
    } catch {
      setFailedRead(true)
    } finally {
      setChanging(false)
    }
  }
  const cancel = async () => {
    const current = job()
    if (!current || !wslJobActive(current) || current.state === 'cancelling' || changing()) return
    setChanging(true)
    try {
      const result = await bridge!.cancelWslJob!(current.id)
      setFailedRead(false); setJob(result)
    } catch {
      setFailedRead(true)
    } finally {
      setChanging(false)
    }
  }
  let completed = job()?.state === 'completed' ? job()!.id : undefined
  createEffect(() => {
    const current = job()
    if (current?.state === 'completed' && current.id !== completed) {
      completed = current.id
      untrack(onCompleted)
    }
    if (!current || !wslJobActive(current) || changing() || failedRead()) return
    let stale = false
    const timer = setTimeout(() => {
      void bridge!.wslJob!(current.id).then((result) => {
        if (!stale) setJob(result)
      }).catch(() => { if (!stale) setFailedRead(true) })
    }, 750)
    onCleanup(() => { stale = true; clearTimeout(timer) })
  })
  return { job, busy, changing, failedRead, unresolvedStart, start, cancel, retry: () => setFailedRead(false) }
}

export function WslJobProgress(props: { readonly control: ReturnType<typeof createWslJob> }) {
  const message = useAppMessage()
  const job = props.control.job
  const [dismissed, setDismissed] = createSignal<string>()
  const label = () => {
    const current = job()!
    if (current.state !== 'running') return message(`wsl.state.${current.state}`)
    const key = `wsl.stage.${current.progress.stage}`
    const stage = message(key)
    return stage === key ? message('wsl.working') : stage
  }
  const bytes = () => {
    const progress = job()!.progress
    if (!['downloading-distribution', 'copying-models'].includes(progress.stage)) return undefined
    return progress.total === null ? formatByteSize(progress.completed)
      : `${formatByteSize(progress.completed)} / ${formatByteSize(progress.total)}`
  }
  return <Show when={job()}><div class="dinkster-stack" role="status">
    <Show when={job()?.state !== 'failed'} fallback={<Show when={dismissed() !== job()?.id}>
      <ProductErrorBanner onDismiss={() => setDismissed(job()?.id)}>{label()}</ProductErrorBanner>
    </Show>}><span>{label()}</span></Show>
    <Show when={wslJobActive(job())}>
      <ProductProgress label={label()} value={job()!.progress.total && job()!.progress.total! > 0
        ? Math.min(1, Math.max(0, job()!.progress.completed / job()!.progress.total!)) : undefined} />
      <Show when={bytes()}>{(value) => <span class="dinkster-description">{value()}</span>}</Show>
      <div class="dinkster-actions"><ProductButton disabled={props.control.changing() || job()?.state === 'cancelling'}
        onClick={() => { void props.control.cancel() }}>{message('setup.cancel')}</ProductButton></div>
    </Show>
  </div></Show>
}

export function WslModelCopy(props: { readonly bridge: Pick<DinksterDesktopBridge, 'copyWslModels' | 'wslJob' | 'cancelWslJob'>; readonly disabled: boolean }) {
  const message = useAppMessage()
  const [notification, setNotification] = createSignal<{ message: string }>()
  const control = createWslJob(props.bridge, 'copy-models', () => setNotification({ message: message('wsl.copyCompleted') }))
  const [startErrorDismissed, setStartErrorDismissed] = createSignal(false)
  createEffect(() => { if (!control.failedRead()) setStartErrorDismissed(false) })
  return <div class="dinkster-stack">
    <Show when={control.unresolvedStart()}><p class="dinkster-description">{message('wsl.unknownStart')}</p></Show>
    <Show when={!props.disabled && !control.busy()}><ProductTextButton label={message('wsl.copyModels')}
      onClick={() => { void control.start() }} /></Show>
    <WslJobProgress control={control} />
    <Show when={control.failedRead() && control.job()}><ProductPanelMessage tone="error" message={message('wsl.copyProgressReadFailed')}
      action={<ProductTextButton label={message('common.tryAgain')} onClick={control.retry} />} /></Show>
    <Show when={control.failedRead() && !control.job() && !startErrorDismissed()}>
      <ProductErrorBanner onDismiss={() => setStartErrorDismissed(true)}>{message('wsl.copyReadFailed')}</ProductErrorBanner>
    </Show>
    <ProductToast notification={notification()} onDismiss={() => setNotification(undefined)} />
  </div>
}
