import { For, Show } from 'solid-js'
import { formatByteSize } from '@dinkster/core'
import { ProductButton, ProductDialog, ProductFacts } from '@dinkster/ui'
import Download from 'lucide-solid/icons/download'
import type { AppState } from './app-state.js'
import { useAppMessage } from './locale.js'
import { ModelDownloadsDialog } from './ModelDownloadsDialog.js'
import { useSignal } from './solid-adapter.js'

export function ModelReviewDialogs(props: { app: AppState }) {
  const request = useSignal(props.app.assetConsent)
  const message = useAppMessage()
  const dismiss = () => props.app.assetConsent.set(undefined)
  const privateInput = () => request()?.assets.some(asset => asset.kind === 'input/private')
  const assets = () => (request()?.assets ?? []).filter(asset => !privateInput() || asset.kind === 'input/private')
  return <Show when={(request()?.models?.length ?? 0) > 0} fallback={
    <Show when={assets().some(asset => asset.worker)}>
      <ProductDialog title={message('machines.transfers')} onDismiss={dismiss} pending={request()?.busy ?? false}
        action={<ProductButton icon={Download} fill="solid" disabled={request()?.busy || assets().some(asset => !asset.review || !asset.fetchable)}
          onClick={() => void request()?.retry?.(assets().map(asset => asset.review!))}>
          {message(privateInput() ? 'machines.send' : 'machines.download')}
        </ProductButton>}>
        <For each={assets()}>{asset => <ProductFacts label={asset.name} items={[
          { label: message('machines.file'), value: asset.name },
          { label: message('modelDownloads.from'), value: asset.kind === 'input/private' ? message('machines.private') : asset.sources.join(', ') || message('machines.noSource') },
          { label: message('assets.fact.size'), value: asset.size === undefined ? message('machines.unknown') : formatByteSize(asset.size) },
          { label: message('modelDownloads.saveTo'), value: asset.worker ?? message('machines.local') },
          { label: message('machines.digest'), value: asset.digest },
          ...(!asset.fetchable || asset.detail ? [{ label: message('machines.unavailable', { worker: asset.name }), value: asset.detail || message('machines.noSource') }] : []),
        ]} />}</For>
      </ProductDialog>
    </Show>
  }>
    <ModelDownloadsDialog request={request()!} onClose={dismiss} />
  </Show>
}
