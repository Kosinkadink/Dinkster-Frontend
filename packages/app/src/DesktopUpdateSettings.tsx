import { createSignal, onCleanup, Show } from 'solid-js'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import RefreshCw from 'lucide-solid/icons/refresh-cw'
import { formatByteSize } from '@dinkster/core'
import { ProductButton, ProductDisclosure, ProductErrorBanner, ProductProgress, ProductSettingsSection, ProductSwitch } from '@dinkster/ui'
import { desktopBridge, type DesktopInfo } from './desktop-bridge.js'
import { useAppMessage } from './locale.js'

export function DesktopUpdateSettings() {
  const bridge = desktopBridge()
  if (!bridge?.onInfo || !bridge.checkForUpdates) return null
  const message = useAppMessage()
  const [info, setInfo] = createSignal<DesktopInfo>()
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal<'desktop' | 'tools' | 'automatic'>()
  const [later, setLater] = createSignal<string>()
  const update = () => info()?.update
  const tools = () => info()?.tools
  const restartAvailable = () => bridge.onUpdateRestart && bridge.replyUpdateRestart
  const receive = (next: DesktopInfo) => {
    setInfo(next)
    setFailed(next.tools?.state === 'failed' ? 'tools' : next.update.state === 'failed' ? 'desktop' : undefined)
  }
  onCleanup(bridge.onInfo(receive))
  void bridge.info().then((initial) => {
    if (!info() && (initial as DesktopInfo)?.update) receive(initial as DesktopInfo)
  }, () => { if (!info()) setFailed('desktop') })
  const busy = () => pending() || ['checking', 'downloading', 'installing', 'health-required'].includes(update()?.state ?? '') || ['checking', 'downloading', 'installing'].includes(tools()?.state ?? '')
  const act = async (kind: 'desktop' | 'tools' | 'automatic', action: () => Promise<void>) => {
    if (busy()) return
    setPending(true)
    setFailed(undefined)
    try {
      await action()
    } catch { setFailed(kind) }
    finally { setPending(false) }
  }
  const progress = () => {
    const { downloadedBytes, totalBytes } = update()!
    return downloadedBytes != null && totalBytes && totalBytes > 0
      ? Math.min(1, Math.max(0, downloadedBytes / totalBytes)) : undefined
  }
  return <ProductSettingsSection title={message('desktopUpdate.title')}>
    <Show when={failed()}>{(kind) => <ProductErrorBanner onDismiss={() => setFailed(undefined)}>{message(kind() === 'tools' ? 'desktopUpdate.tools.failed' : kind() === 'automatic' ? 'desktopUpdate.automaticFailed' : 'desktopUpdate.failed')}</ProductErrorBanner>}</Show>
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
        <Show when={update()?.state === 'ready' && bridge.installUpdate && restartAvailable() && later() !== update()?.version}
          fallback={<ProductButton icon={RefreshCw} disabled={busy()} onClick={() => void act('desktop', async () => { setLater(undefined); await bridge.checkForUpdates!() })}>{message('desktopUpdate.check')}</ProductButton>}>
          <ProductButton disabled={busy()} onClick={() => setLater(update()?.version)}>{message('desktopUpdate.later')}</ProductButton>
          <ProductButton icon={RotateCw} disabled={busy()} onClick={() => void act('desktop', () => bridge.installUpdate!())}>{message('desktopUpdate.restart')}</ProductButton>
        </Show>
      </div>
    </div>
    <Show when={bridge.setAutomaticInstall}>
      <div class="dinkster-setting-row">
        <div class="dinkster-setting-copy">
          <label for="desktop-automatic-install">{message('desktopUpdate.automatic')}</label>
          <p id="desktop-automatic-install-description">{message('desktopUpdate.automaticDescription')}</p>
        </div>
        <div class="dinkster-setting-control">
          <ProductSwitch id="desktop-automatic-install" label={message('desktopUpdate.automatic')} aria-describedby="desktop-automatic-install-description" checked={info()?.automaticInstall === true} disabled={!info() || busy()} onChange={(enabled) => void act('automatic', async () => {
            await bridge.setAutomaticInstall!(enabled)
            setInfo((current) => current && { ...current, automaticInstall: enabled })
          })} />
        </div>
      </div>
    </Show>
    <Show when={tools() && bridge.checkForToolsUpdates}>
      <div class="dinkster-setting-row">
        <div class="dinkster-setting-copy">
          <strong>{message('desktopUpdate.tools.title')}</strong>
          <Show when={tools()!.runningVersion}>{(version) => <p>{message('desktopUpdate.tools.running', { version: version() })}</p>}</Show>
          <Show when={tools()!.version}>{(version) => <p>{message('desktopUpdate.tools.offered', { version: version() })}</p>}</Show>
          <Show when={tools()!.state !== 'failed'}><p role="status">{message(`desktopUpdate.tools.${tools()!.state}`)}</p></Show>
        </div>
        <div class="dinkster-setting-control">
          <ProductButton icon={RefreshCw} disabled={busy() || tools()!.state === 'adopted'} onClick={() => void act('tools', () => bridge.checkForToolsUpdates!())}>{message('desktopUpdate.check')}</ProductButton>
          <Show when={tools()!.state === 'ready' && bridge.installToolsUpdate && restartAvailable()}>
            <ProductButton icon={RotateCw} disabled={busy()} onClick={() => void act('tools', () => bridge.installToolsUpdate!())}>{message('desktopUpdate.restart')}</ProductButton>
          </Show>
        </div>
      </div>
    </Show>
  </ProductSettingsSection>
}
