import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js'
import type { AssetLocation, DinksterConnection } from '@dinkster/client'
import { Copy, ExternalLink } from 'lucide-solid'
import { copyText, createActionFailure, createPageLoad, retainedPageRead, invalidatePageReads, PageLoadError, ProductInlineProblem, ProductLoading, ProductMenu, ProductPanelMessage, ProductButton as SharedButton, useProductStrings } from '@dinkster/ui'
import { desktopFileBridge } from './desktop-bridge.js'
import { ProductButton } from './ProductControls.js'
import { ProductNotice } from './ProductForm.js'
import { useAppMessage } from './locale.js'
import { pageLoadFailure } from './request-failure.js'
import { useSignal } from './solid-adapter.js'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'

const bridges = new WeakMap<object, number>()
let nextBridge = 0

export function AssetFileLocation(props: {
  readonly connection: Pick<DinksterConnection, 'fetchAssetLocationDetails' | 'principalGeneration' | 'onMountsChanged'>
  readonly backendUrl: string
  readonly backendLabel?: string | undefined
  readonly digest: string
  readonly name?: string | undefined
  readonly project: string
  readonly compact?: boolean
  readonly isCurrent?: () => boolean
}) {
  const message = useAppMessage()
  const strings = useProductStrings()
  const locationsPage = createPageLoad<readonly AssetLocation[]>()
  const revealPage = createPageLoad<boolean>()
  const locations = () => locationsPage.value() ?? []
  const canReveal = () => revealPage.value() === true
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  const revealFailure = createActionFailure()
  const principal = createMemo(() => useSignal(props.connection.principalGeneration))
  const identity = createMemo(() => ({ connection: props.connection, principal: principal()(), digest: props.digest,
    url: new URL(props.backendUrl || '/', window.location.href).href, project: props.project, bridge: desktopFileBridge() }))
  const readLocations = createMemo(() => {
    const { connection, principal, digest, project } = identity()
    return retainedPageRead(connection, JSON.stringify(['asset-locations', principal, digest, project]), async () => {
      if (!/^blake3:[a-f0-9]{64}$/.test(digest) || !project) return []
      try {
        return await connection.fetchAssetLocationDetails(digest)
      } catch (cause) { throw pageLoadFailure(cause, message('assets.selection.locationFailed')) }
    })
  })
  const readReveal = createMemo(() => {
    const { connection, principal, digest, url, project, bridge } = identity()
    if (bridge && !bridges.has(bridge)) bridges.set(bridge, ++nextBridge)
    return retainedPageRead(connection, JSON.stringify(['asset-reveal', principal, url, project, bridge ? bridges.get(bridge) : null]), async () => {
      if (!/^blake3:[a-f0-9]{64}$/.test(digest) || !project) return false
      return bridge?.revealFile ? bridge.fileCapabilities(url).then((capabilities) => capabilities.reveal).catch(() => false) : false
    })
  })
  let section!: HTMLElement
  let generation = 0
  const loadLocations = () => locationsPage.load(readLocations(), { loading: props.compact !== true })
  const load = () => Promise.all([
    locationsPage.load(readLocations(), { loading: props.compact !== true }),
    revealPage.load(readReveal(), { loading: false }),
  ])
  createEffect(() => {
    const locReq = readLocations()
    const revReq = readReveal()
    generation++
    onCleanup(() => { generation++ })
    setBusy(false)
    setError('')
    revealFailure.clear()
    untrack(() => {
      void locationsPage.load(locReq, { loading: props.compact !== true })
      void revealPage.load(revReq, { loading: false })
    })
  })
  createEffect(() => {
    const connection = props.connection
    onCleanup(connection.onMountsChanged(() => { invalidatePageReads(connection, true); void load() }))
  })
  const act = async (path?: string, location?: AssetLocation, anchor?: HTMLButtonElement): Promise<void> => {
    const owner = identity()
    if (busy() || props.isCurrent?.() === false || owner.principal !== owner.connection.principalGeneration.get() || owner.bridge !== desktopFileBridge()) return
    const request = generation
    const assetIdentity = { digest: props.digest, scope: 'local' as const, project: props.project }
    const url = new URL(props.backendUrl || '/', window.location.href).href
    setBusy(true)
    setError('')
    revealFailure.clear()
    try {
      if (path !== undefined) await copyText(path)
      else if (canReveal()) {
        const bridge = owner.bridge!
        if (location) await bridge.revealFile!(url, assetIdentity, location.storage === 'mount'
          ? { storage: 'mount', virtualPath: location.virtualPath } : { storage: 'vault' })
        else await bridge.revealFile!(url, assetIdentity)
      }
    } catch (failure) {
      if (request === generation) {
        const reason = failure instanceof Error ? failure.message : String(failure)
        if (path !== undefined) setError(reason)
        else revealFailure.show(anchor ?? section.querySelector<HTMLButtonElement>('button[aria-haspopup]')!, reason)
      }
    } finally {
      if (request === generation) setBusy(false)
    }
  }
  const compactPending = () => props.compact === true && locationsPage.value() === undefined && locationsPage.pending()
  return <section ref={section} class="runtime-settings-body asset-file-location" data-testid="asset-file-location" data-compact={props.compact ? 'true' : undefined}>
    <Show when={!props.compact && props.backendLabel}>{(machine) => <p>{message('assetLocation.machine', { machine: machine() })}</p>}</Show>
    <Show when={compactPending()}><span class="asset-file-location-pending" role="status">{message('assets.selection.locationPending')}</span></Show>
    <Show when={!props.compact && locationsPage.loading()}><ProductLoading label={strings.loading} /></Show>
    <Show when={locationsPage.error()} keyed>{(failure) =>
      <Show when={props.compact} fallback={<ProductPanelMessage tone="error" message={failure.message}
        action={!(failure instanceof PageLoadError) || failure.retryable ? <SharedButton density="panel" icon={RotateCcw} disabled={locationsPage.pending()} onClick={() => void loadLocations()}>{message('common.tryAgain')}</SharedButton> : undefined} />}>
        <ProductInlineProblem message={failure.message}
          onRetry={!(failure instanceof PageLoadError) || failure.retryable ? () => void loadLocations() : undefined}
          retryDisabled={locationsPage.pending()} />
      </Show>
    }</Show>
    <Show when={error()}><ProductNotice tone="error">{error()}</ProductNotice></Show>
    <revealFailure.Notice />
    <Show when={canReveal()}><Show when={props.compact} fallback={<ProductButton icon={ExternalLink} type="button" disabled={busy()} onClick={(event) => void act(undefined, undefined, event.currentTarget)}>{message('assetLocation.reveal')}</ProductButton>}>
      <Show when={locations().length > 0}>
        <Show when={locations().length > 1} fallback={<SharedButton density="panel" icon={ExternalLink} disabled={busy()} onClick={(event) => void act(undefined, locations()[0]!, event.currentTarget)}>{message('assets.selection.reveal')}</SharedButton>}>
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
