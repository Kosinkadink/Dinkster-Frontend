import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js'
import type { AssetLocation, DinksterConnection } from '@dinkster/client'
import { Copy, ExternalLink } from 'lucide-solid'
import { copyText, PageLoadError, ProductMenu, ProductPanelMessage, ProductButton as SharedButton } from '@dinkster/ui'
import { desktopFileBridge } from './desktop-bridge.js'
import { ProductButton } from './ProductControls.js'
import { ProductNotice } from './ProductForm.js'
import { useAppMessage } from './locale.js'
import { pageLoadFailure } from './request-failure.js'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'

export function AssetFileLocation(props: {
  readonly connection: Pick<DinksterConnection, 'fetchAssetLocationDetails'>
  readonly backendUrl: string
  readonly backendLabel?: string | undefined
  readonly digest: string
  readonly name?: string | undefined
  readonly project: string
  readonly compact?: boolean
  readonly isCurrent?: () => boolean
}) {
  const message = useAppMessage()
  const [locations, setLocations] = createSignal<readonly AssetLocation[]>([])
  const [canReveal, setCanReveal] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  const [loadError, setLoadError] = createSignal<PageLoadError>()
  let section!: HTMLElement
  let generation = 0
  const load = async () => {
    const request = generation
    setLoadError(undefined)
    try {
      const locations = await props.connection.fetchAssetLocationDetails(props.digest)
      if (request === generation) setLocations(locations)
    } catch (cause) {
      if (request === generation) setLoadError(pageLoadFailure(cause, message('panel.assetsLoadFailed')))
    }
  }
  createEffect(() => {
    const digest = props.digest
    const url = new URL(props.backendUrl || '/', window.location.href).href
    const project = props.project
    const request = ++generation
    onCleanup(() => { generation++ })
    setLocations([])
    setCanReveal(false)
    setBusy(false)
    setError('')
    setLoadError(undefined)
    if (!/^blake3:[a-f0-9]{64}$/.test(digest) || !project) return
    void load()
    const bridge = desktopFileBridge()
    if (bridge?.fileCapabilities && bridge.revealFile) {
      void bridge.fileCapabilities(url).then((capabilities) => {
        if (request === generation) setCanReveal(capabilities.reveal)
      }).catch(() => undefined)
    }
  })
  const act = async (path?: string, location?: AssetLocation): Promise<void> => {
    if (busy() || props.isCurrent?.() === false) return
    const request = generation
    const identity = { digest: props.digest, scope: 'local' as const, project: props.project }
    const url = new URL(props.backendUrl || '/', window.location.href).href
    setBusy(true)
    setError('')
    try {
      if (path !== undefined) await copyText(path)
      else if (canReveal()) {
        const bridge = desktopFileBridge()!
        if (location) await bridge.revealFile!(url, identity, location.storage === 'mount'
          ? { storage: 'mount', virtualPath: location.virtualPath } : { storage: 'vault' })
        else await bridge.revealFile!(url, identity)
      }
    } catch (failure) {
      if (request === generation) setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      if (request === generation) setBusy(false)
    }
  }
  return <section ref={section} class="runtime-settings-body asset-file-location" data-testid="asset-file-location">
    <Show when={!props.compact && props.backendLabel}>{(machine) => <p>{message('assetLocation.machine', { machine: machine() })}</p>}</Show>
    <Show when={loadError()} keyed>{(failure) => <ProductPanelMessage tone="error" message={failure.message}
      action={failure.retryable ? <SharedButton density="panel" icon={RotateCcw} onClick={() => void load()}>{message('common.tryAgain')}</SharedButton> : undefined} />}</Show>
    <Show when={error()}><ProductNotice tone="error">{error()}</ProductNotice></Show>
    <Show when={canReveal()}><Show when={props.compact} fallback={<ProductButton icon={ExternalLink} type="button" disabled={busy()} onClick={() => void act()}>{message('assetLocation.reveal')}</ProductButton>}>
      <Show when={locations().length > 0}>
        <Show when={locations().length > 1} fallback={<SharedButton density="panel" icon={ExternalLink} disabled={busy()} onClick={() => void act(undefined, locations()[0]!)}>{message('assets.selection.reveal')}</SharedButton>}>
          <ProductMenu label={message('assets.selection.reveal')} density="panel" icon={ExternalLink} disabled={busy()}
            fitTo={() => section.closest<HTMLElement>('.asset-selection-summary') ?? section}
            items={locations().map((location) => ({
              label: location.storage === 'mount' ? location.mount : props.name ?? location.path.split(/[/\\]/).at(-1)!,
              description: location.storage === 'mount' ? location.virtualPath.split('/').slice(2).join('/') : location.path,
              descriptionMono: true, disabled: busy(), onSelect: () => void act(undefined, location),
            }))} />
        </Show>
      </Show>
    </Show></Show>
    <Show when={props.compact} fallback={<For each={locations()}>{(location) => <div class="asset-file-location-path">
        <code>{location.path}</code>
        <ProductButton icon={Copy} type="button" disabled={busy()} onClick={() => void act(location.path)}>{message('assetLocation.copy')}</ProductButton>
    </div>}</For>}>
      <Show when={locations().length > 0}>
        <Show when={locations().length > 1} fallback={<SharedButton density="panel" icon={Copy} disabled={busy()} onClick={() => void act(locations()[0]!.path)}>{message('assets.selection.copyPath')}</SharedButton>}>
          <ProductMenu label={message('assets.selection.copyPath')} density="panel" icon={Copy} disabled={busy()}
            fitTo={() => section.closest<HTMLElement>('.asset-selection-summary') ?? section}
            items={locations().map((location) => ({
              label: location.storage === 'mount' ? location.mount : props.name ?? location.path.split(/[/\\]/).at(-1)!,
              description: location.storage === 'mount' ? location.virtualPath.split('/').slice(2).join('/') : location.path,
              descriptionMono: true, disabled: busy(), onSelect: () => void act(location.path),
            }))} />
        </Show>
      </Show>
    </Show>
  </section>
}
