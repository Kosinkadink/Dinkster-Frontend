import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack, type JSX } from 'solid-js'
import type { AssetLocation, DinksterConnection } from '@dinkster/client'
import { ExternalLink } from 'lucide-solid'
import { copyText, createActionFailure, createPageLoad, PageLoadError, ProductInlineProblem, ProductLoading, ProductMenu, ProductPanelMessage, ProductPath, ProductButton as SharedButton, useProductStrings } from '@dinkster/ui'
import { dataRead, watchData, retainStoreInvalidation } from './data-invalidation.js'
import { desktopFileBridge } from './desktop-bridge.js'
import { ProductButton } from './ProductControls.js'
import { useAppMessage } from './locale.js'
import { failureMessage, pageLoadFailure } from './request-failure.js'
import { useSignal } from './solid-adapter.js'
import { ProductRetryButton } from '@dinkster/ui'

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
  readonly children?: (paths: JSX.Element, actions: JSX.Element) => JSX.Element
}) {
  const message = useAppMessage()
  const strings = useProductStrings()
  const locationsPage = createPageLoad<readonly AssetLocation[]>()
  const revealPage = createPageLoad<boolean>()
  const locations = () => locationsPage.value() ?? []
  const canReveal = () => revealPage.value() === true
  const [busy, setBusy] = createSignal(false)
  const revealFailure = createActionFailure()
  const principal = createMemo(() => useSignal(props.connection.principalGeneration))
  const identity = createMemo(() => ({ connection: props.connection, principal: principal()(), digest: props.digest,
    url: new URL(props.backendUrl || '/', window.location.href).href, project: props.project, bridge: desktopFileBridge() }))
  const readLocations = createMemo(() => {
    const { connection, principal, digest, project } = identity()
    return dataRead(connection, 'asset-locations', [principal, digest, project], async () => {
      if (!/^blake3:[a-f0-9]{64}$/.test(digest) || !project) return []
      try {
        return await connection.fetchAssetLocationDetails(digest)
      } catch (cause) { throw pageLoadFailure(cause, message('assets.selection.locationFailed')) }
    }, { live: false })
  })
  const readReveal = createMemo(() => {
    const { connection, principal, digest, url, project, bridge } = identity()
    if (bridge && !bridges.has(bridge)) bridges.set(bridge, ++nextBridge)
    return dataRead(connection, 'asset-reveal', [principal, url, project, bridge ? bridges.get(bridge) : null], async () => {
      if (!/^blake3:[a-f0-9]{64}$/.test(digest) || !project) return false
      return bridge?.revealFile ? bridge.fileCapabilities(url).then((capabilities) => capabilities.reveal).catch(() => false) : false
    }, { live: false })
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
    revealFailure.clear()
    untrack(() => {
      void locationsPage.load(locReq, { loading: props.compact !== true })
      void revealPage.load(revReq, { loading: false })
    })
  })
  createEffect(() => {
    const connection = props.connection
    onCleanup(retainStoreInvalidation(connection))
    onCleanup(watchData(readLocations(), () => { void load() }))
  })
  const act = async (path?: string, location?: AssetLocation, anchor?: HTMLButtonElement): Promise<void> => {
    const owner = identity()
    if (busy() || props.isCurrent?.() === false || owner.principal !== owner.connection.principalGeneration.get() || owner.bridge !== desktopFileBridge()) return
    const request = generation
    const assetIdentity = { digest: props.digest, scope: 'local' as const, project: props.project }
    const url = new URL(props.backendUrl || '/', window.location.href).href
    setBusy(true)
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
      if (path !== undefined) throw failure
      if (request === generation) {
        const reason = failureMessage(failure, message('outputFile.revealFailed'))
        revealFailure.show(anchor ?? section.querySelector<HTMLButtonElement>('button[aria-haspopup]')!, reason)
      }
    } finally {
      if (request === generation) setBusy(false)
    }
  }
  const compactPending = () => props.compact === true && locationsPage.value() === undefined && locationsPage.pending() && !locationsPage.error()
  const paths = () => <For each={locations()}>{(location) => <div class="asset-file-location-path"><ProductPath plain={props.compact === true} value={location.path} disabled={busy()} copy={() => act(location.path)} /></div>}</For>
  const facts = () => <Show when={locations().length > 0}><dt>{message('assets.fact.fileLocation')}</dt><dd>{paths()}</dd></Show>
  const actions = <section ref={section} class="runtime-settings-body asset-file-location" data-testid="asset-file-location" data-compact={props.compact ? 'true' : undefined}>
    <Show when={!props.compact && props.backendLabel}>{(machine) => <p>{message('assetLocation.machine', { machine: machine() })}</p>}</Show>
    <Show when={compactPending()}><span class="asset-file-location-pending" role="status">{message('assets.selection.locationPending')}</span></Show>
    <Show when={!props.compact && locationsPage.loading()}><ProductLoading label={strings.loading} /></Show>
    <Show when={locationsPage.error()} keyed>{(failure) =>
      <Show when={props.compact} fallback={<ProductPanelMessage tone="error" message={failure.message}
        action={!(failure instanceof PageLoadError) || failure.retryable ? <ProductRetryButton pending={locationsPage.pending()} onClick={loadLocations} /> : undefined} />}>
        <ProductInlineProblem message={failure.message}
          onRetry={!(failure instanceof PageLoadError) || failure.retryable ? loadLocations : undefined}
          retryPending={locationsPage.pending()} />
      </Show>
    }</Show>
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
    {!props.children ? (props.compact ? <dl>{facts()}</dl> : paths()) : undefined}
  </section>
  return props.children ? props.children(facts(), actions) : actions
}
