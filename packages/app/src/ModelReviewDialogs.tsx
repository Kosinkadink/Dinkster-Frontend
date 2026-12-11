import { Show } from 'solid-js'
import type { AppState } from './app-state.js'
import { ModelDownloadsDialog } from './ModelDownloadsDialog.js'
import { useSignal } from './solid-adapter.js'

export function ModelReviewDialogs(props: { app: AppState }) {
  const request = useSignal(props.app.assetConsent)
  const dismiss = () => props.app.assetConsent.set(undefined)
  return <Show when={(request()?.models?.length ?? 0) > 0}>
    <ModelDownloadsDialog request={request()!} onClose={dismiss} />
  </Show>
}
