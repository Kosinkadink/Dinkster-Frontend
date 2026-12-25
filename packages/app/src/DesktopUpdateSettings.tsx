import { createSignal, onCleanup, Show } from 'solid-js'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import RefreshCw from 'lucide-solid/icons/refresh-cw'
import { formatByteSize } from '@dinkster/core'
import { ProductButton, ProductDisclosure, ProductErrorBanner, ProductProgress, ProductSettingsSection } from '@dinkster/ui'
import { desktopBridge, type DesktopInfo } from './desktop-bridge.js'
import { useAppMessage } from './locale.js'

export function DesktopUpdateSettings() {
  const bridge = desktopBridge()
  if (!bridge?.onInfo || !bridge.checkForUpdates) return null
  const message = useAppMessage()
  const [info, setInfo] = createSignal<DesktopInfo>()
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const [later, setLater] = createSignal<string>()
  const update = () => info()?.update
  const receive = (next: DesktopInfo) => {
    setInfo(next)
    setFailed(next.update.state === 'failed')
  }
  onCleanup(bridge.onInfo(receive))
  void bridge.info().then((initial) => {
    if (!info() && (initial as DesktopInfo)?.update) receive(initial as DesktopInfo)
  }, () => { if (!info()) setFailed(true) })
  const busy = () => pending() || ['checking', 'downloading', 'installing', 'health-required'].includes(update()?.state ?? '')
  const act = async (restart: boolean) => {
    if (busy()) return
    setPending(true)
    setFailed(false)
    setLater(undefined)
    try {
      if (restart) await bridge.installUpdate!()
      else await bridge.checkForUpdates!()
    } catch { setFailed(true) }
    finally { setPending(false) }
  }
  const progress = () => {
    const { downloadedBytes, totalBytes } = update()!
    return downloadedBytes != null && totalBytes && totalBytes > 0
      ? Math.min(1, Math.max(0, downloadedBytes / totalBytes)) : undefined
  }
  return <ProductSettingsSection title={message('desktopUpdate.title')}>
    <Show when={failed()}><ProductErrorBanner onDismiss={() => setFailed(false)}>{message('desktopUpdate.failed')}</ProductErrorBanner></Show>
    <div class="dinkster-setting-row">
      <div class="dinkster-setting-copy">
        <Show when={info()}>{(current) => <strong>{message('desktopUpdate.installed', { version: current().appVersion })}</strong>}</Show>
        <Show when={update()}>{(offer) => <>
          <Show when={offer().state !== 'failed'}>
            <p role="status">{message(`desktopUpdate.${offer().state}`, { version: offer().version ?? '' })}</p>
          </Show>
          <Show when={offer().state === 'downloading'}>
            <ProductProgress label={message('desktopUpdate.downloading')} value={progress()} />
            <Show when={offer().downloadedBytes != null}><p>{offer().totalBytes
              ? message('desktopUpdate.bytes', { done: formatByteSize(offer().downloadedBytes!), total: formatByteSize(offer().totalBytes!) })
              : formatByteSize(offer().downloadedBytes!)}</p></Show>
          </Show>
          <Show when={offer().releaseNotes}>{(notes) => <ProductDisclosure title={message('desktopUpdate.notes')}><p>{notes()}</p></ProductDisclosure>}</Show>
        </>}</Show>
      </div>
      <div class="dinkster-setting-control">
        <Show when={update()?.state === 'ready' && bridge.installUpdate && bridge.onUpdateRestart && bridge.replyUpdateRestart && later() !== update()?.version}
          fallback={<ProductButton icon={RefreshCw} disabled={busy()} onClick={() => void act(false)}>{message('desktopUpdate.check')}</ProductButton>}>
          <ProductButton disabled={busy()} onClick={() => setLater(update()?.version)}>{message('desktopUpdate.later')}</ProductButton>
          <ProductButton icon={RotateCw} disabled={busy()} onClick={() => void act(true)}>{message('desktopUpdate.restart')}</ProductButton>
        </Show>
      </div>
    </div>
  </ProductSettingsSection>
}
