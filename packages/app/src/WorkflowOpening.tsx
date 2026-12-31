import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js'
import { ProductButton, ProductDialog, ProductLoading } from '@dinkster/ui'
import { useAppMessage } from './locale.js'

export function useWaitSeconds(pending: () => unknown) {
  const [seconds, setSeconds] = createSignal(0)
  createEffect(() => {
    setSeconds(0)
    if (!pending()) return
    const start = performance.now()
    const timer = setInterval(() => setSeconds(Math.floor((performance.now() - start) / 1000)), 1000)
    onCleanup(() => clearInterval(timer))
  })
  return seconds
}

/** Keep the restored editor behind the requested document until it actually opens. */
export function WorkflowOpening(props: { open: (signal: AbortSignal) => Promise<boolean> }) {
  const message = useAppMessage()
  const [state, setState] = createSignal<'opening' | 'failed' | 'closed'>('opening')
  const seconds = useWaitSeconds(() => state() === 'opening')
  let request: AbortController | undefined
  let timer: ReturnType<typeof setTimeout>
  const close = () => {
    request?.abort()
    clearTimeout(timer)
    setState('closed')
  }
  onCleanup(close)
  const load = async () => {
    const attempt = new AbortController()
    request = attempt
    setState('opening')
    timer = setTimeout(() => {
      attempt.abort()
      setState('failed')
    }, 30_000)
    const opened = await props.open(attempt.signal).catch(() => false)
    if (attempt.signal.aborted) return
    clearTimeout(timer)
    setState(opened ? 'closed' : 'failed')
  }
  onMount(() => void load())
  return <Show when={state() !== 'closed'}>
    <ProductDialog title={message('workflow.openSaved')} onDismiss={close}
      action={<Show when={state() === 'failed'}><ProductButton onClick={() => void load()}>{message('common.retry')}</ProductButton></Show>}>
      <Show when={state() !== 'failed'} fallback={<p role="alert">{message('workflow.openError')}</p>}>
        <Show when={seconds() >= 5} fallback={<ProductLoading label={message('workflow.readSaved')} />}>
          <p>{message('workflow.openSlow', { seconds: seconds() })}</p>
        </Show>
      </Show>
    </ProductDialog>
  </Show>
}
