import { createEffect, createSignal, onCleanup, Show, untrack } from 'solid-js'
import { ProductButton, ProductErrorBanner, ProductProgress, ProductTextButton, ProductToast } from '@dinkster/ui'
import { formatByteSize } from '@dinkster/core'
import type { DinksterDesktopBridge, WslJob } from './desktop-bridge.js'
import { useAppMessage } from './locale.js'

export const wslJobActive = (job: WslJob | undefined) => job?.state === 'running' || job?.state === 'cancelling'

/** Desktop owns the operation; leaving the view only stops observing it. */
export function createWslJob(bridge: Pick<DinksterDesktopBridge, 'prepareWsl' | 'copyWslModels' | 'wslJob' | 'cancelWslJob'> | undefined, onCompleted: () => void) {
  const [job, setJob] = createSignal<WslJob>()
  const [changing, setChanging] = createSignal(false)
  const [failedRead, setFailedRead] = createSignal(false)
  let disposed = false
  onCleanup(() => { disposed = true })
  const busy = () => changing() || wslJobActive(job()) || failedRead()
  const start = async (operation: 'prepare' | 'copy-models') => {
    if (busy()) return
    setChanging(true)
    setFailedRead(false)
    setJob(undefined)
    try {
      const result = operation === 'prepare' ? await bridge!.prepareWsl!() : await bridge!.copyWslModels!()
      if (!disposed) setJob(result)
    } catch {
      if (!disposed) setFailedRead(true)
    } finally {
      if (!disposed) setChanging(false)
    }
  }
  const cancel = async () => {
    const current = job()
    if (!current || !wslJobActive(current) || current.state === 'cancelling' || changing()) return
    setChanging(true)
    try {
      const result = await bridge!.cancelWslJob!(current.id)
      if (!disposed) { setFailedRead(false); setJob(result) }
    } catch {
      if (!disposed) setFailedRead(true)
    } finally {
      if (!disposed) setChanging(false)
    }
  }
  let completed: string | undefined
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
  return { job, busy, changing, failedRead, start, cancel, retry: () => setFailedRead(false) }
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
  const control = createWslJob(props.bridge, () => setNotification({ message: message('wsl.copyCompleted') }))
  const [dismissed, setDismissed] = createSignal(false)
  createEffect(() => { if (!control.failedRead()) setDismissed(false) })
  return <div class="dinkster-stack">
    <Show when={!control.busy() || control.failedRead() && !control.job()}><ProductTextButton label={message('wsl.copyModels')} disabled={props.disabled || control.failedRead()}
      onClick={() => { void control.start('copy-models') }} /></Show>
    <WslJobProgress control={control} />
    <Show when={control.failedRead() && !dismissed()}><ProductErrorBanner onDismiss={() => setDismissed(true)}>{message('wsl.copyReadFailed')}
      <Show when={control.job()}><ProductTextButton label={message('setup.retry')} onClick={control.retry} /></Show>
    </ProductErrorBanner></Show>
    <ProductToast notification={notification()} onDismiss={() => setNotification(undefined)} />
  </div>
}
