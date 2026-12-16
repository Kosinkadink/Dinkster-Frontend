import type { ComponentProps } from 'solid-js'
import Database from 'lucide-solid/icons/database'
import type { PanelDescriptor } from './panels.js'
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from 'solid-js'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import MemoryStick from 'lucide-solid/icons/memory-stick'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'
import { ProductRetryButton } from '@dinkster/ui'
import type { DinksterConnection, MemoryGovernorDevice, MemoryStatus, RuntimeSettings } from '@dinkster/client'
import { formatByteProgress, formatByteSize } from '@dinkster/core'
import { PERCENT_SIGN } from '@dinkster/core/display-tokens'
import { createActionFailure, createPageLoad, ProductButton, ProductDisclosure, ProductErrorBanner, ProductFacts, ProductIcon, ProductPageLoad, ProductPageRefreshProblem, ProductPanelMessage, ProductReservedControl, ProductResourceUsage, type ProductResourceSample, type ProductResourceSegment, ProductScrollbar } from '@dinkster/ui'
import { dataRead, dataChanged } from './data-invalidation.js'
import { observeMemoryStatus } from './memory-status.js'
import { graphicsCardName } from './graphics-card-name.js'
import { useSignal } from './solid-adapter.js'
import { runtimeSettingsRead } from './engine-reads.js'
import { ResourceLimits } from './ResourceLimits.js'
import { useAppMessage } from './locale.js'
import { failureMessage, pageLoadFailure } from './request-failure.js'

interface ResourceBackend {
  readonly id: string
  readonly label: string
  readonly connection: DinksterConnection
}

/** System memory in use, from the reading the engine's RAM thresholds apply to. */
const ramUsed = (status: MemoryStatus): number | undefined => status.ramHeadroom ? Math.max(0, status.ramHeadroom.totalBytes - status.ramHeadroom.availableBytes) : undefined
const cardUsed = (device: MemoryGovernorDevice): number | undefined => device.measured === null ? undefined : Math.max(0, device.measured.totalBytes - (device.measured.driverFreeBytes ?? device.measured.freeBytes))

export function ResourcesPanel(props: { readonly backends: readonly ResourceBackend[]; readonly activeBackendId: string; readonly focusBackend?: { readonly id: string } | undefined }) {
  return <><div class="dinkster-resources" data-testid="resources-panel">
    <For each={props.backends}>{(backend) => {
      const principal = useSignal(backend.connection.principalGeneration)
      const owner = createMemo(() => ({ backend, principal: principal() }))
      return <Show when={owner()} keyed>{(current) => <BackendResources backend={current.backend} multiple={props.backends.length > 1} initiallyOpen={backend.id === props.activeBackendId} focusBackend={props.focusBackend} />}</Show>
    }}</For>
  </div><ProductScrollbar /></>
}

function BackendResources(props: { readonly backend: ResourceBackend; readonly multiple: boolean; readonly initiallyOpen: boolean; readonly focusBackend: { readonly id: string } | undefined }) {
  const message = useAppMessage()
  const connection = () => props.backend.connection
  const connectionState = useSignal(connection().status)
  const principalGeneration = useSignal(connection().principalGeneration)
  const [open, setOpen] = createSignal(props.initiallyOpen)
  const [detailsOpen, setDetailsOpen] = createSignal(false)
  const [limitsOpen, setLimitsOpen] = createSignal(false)
  const [status, setStatus] = createSignal<MemoryStatus>()
  const page = createPageLoad<true>()
  const detailPage = createPageLoad<true>()
  const settingsPage = createPageLoad<RuntimeSettings>()
  const [details, setDetails] = createSignal<MemoryStatus['consumerDetails']>()
  const [settings, setSettings] = createSignal<RuntimeSettings>()
  const [error, setError] = createSignal('')
  const unloadFailure = createActionFailure()
  const [pending, setPending] = createSignal(false)
  const [clock, setClock] = createSignal(Date.now())
  const [receivedAt, setReceivedAt] = createSignal(0)
  const [history, setHistory] = createSignal<Readonly<Record<string, readonly ProductResourceSample[]>>>({})
  let controller: ReturnType<typeof observeMemoryStatus> | undefined
  let finishStatus: (cause?: unknown) => void = () => {}
  let finishDetails: (cause?: unknown) => void = () => {}
  const read = (refresh = true) => {
    const result = new Promise<true>((resolve, reject) => {
      finishStatus = (cause) => {
        if (cause !== undefined) reject(pageLoadFailure(cause, message('request.resourcesLoadFailed')))
        else if (status() !== undefined) resolve(true)
      }
      if (!refresh) finishStatus()
    })
    if (refresh) controller?.refresh()
    return result
  }
  const readDetails = () => {
    const result = new Promise<true>((resolve, reject) => {
      finishDetails = (cause) => {
        if (cause !== undefined) reject(pageLoadFailure(cause, message('resources.modelDetailsLoadFailed')))
        else resolve(true)
      }
    })
    controller?.refreshDetails()
    return result
  }
  const runtime = runtimeSettingsRead(connection())
  const readSettings = dataRead(connection(), 'runtime-settings', [connection().principalGeneration.get()], async () => {
    try { return await runtime() }
    catch (cause) { throw pageLoadFailure(cause, message('request.settingsLoadFailed')) }
  }, { live: false })
  createEffect(() => {
    const next = settingsPage.value()
    if (next) setSettings(next)
  })
  if (open()) {
    void page.load(() => read(false))
    void detailPage.load(readDetails)
  }
  const stale = () => connectionState() !== 'connected' || clock() - receivedAt() > 6000
  const showReadings = () => open() && (connectionState() === 'connected' || page.value() !== undefined)
  const cards = () => Object.keys(status()?.memoryGovernor ?? {}).filter((device) => (device.startsWith('vram:') || device.startsWith('cuda:')) && status()!.memoryGovernor![device]!.measured !== null)
  const usedOfTotal = (used: number, total: number) => {
    const pair = formatByteProgress(used, total)
    return <span class="dinkster-resource-total"><strong>{pair.received}</strong> <span>{message('resources.ofTotal', { total: pair.total })}</span></span>
  }
  const aggregate = () => {
    const rows = cards().map((device) => status()!.memoryGovernor![device]!)
    if (rows.length === 0) return undefined
    return usedOfTotal(rows.reduce((sum, row) => sum + cardUsed(row)!, 0), rows.reduce((sum, row) => sum + row.measured!.totalBytes, 0))
  }
  const accept = (next: MemoryStatus, isDetails: boolean, receivedAt = Date.now()): void => {
    if (isDetails) {
      setDetails(next.consumerDetails)
      finishDetails()
      if (detailPage.error()) void detailPage.load(() => Promise.resolve(true))
      if (status() !== undefined) return
    }
    setStatus(next)
    finishStatus()
    if (page.error()) void page.load(() => Promise.resolve(true))
    setReceivedAt(receivedAt)
    setClock(Date.now())
    if (connectionState() !== 'connected') return
    setHistory((previous) => Object.fromEntries(Object.entries({ ...(next.memoryGovernor ?? {}), ram: undefined }).flatMap(([device, row]) => {
      const used = row === undefined ? ramUsed(next) : cardUsed(row)
      if (used === undefined) return []
      const samples = (previous[device] ?? []).filter((sample) => sample.timestamp > Date.now() - 120_000)
      if (Date.now() - (samples.at(-1)?.timestamp ?? 0) >= 1000) samples.push({ timestamp: Date.now(), used })
      return [[device, samples.slice(-120)]]
    })))
    if (!isDetails && open()) controller?.refreshDetails()
  }
  onMount(() => {
    controller = observeMemoryStatus(connection(), accept, (cause, isDetails) => {
      if (isDetails) {
        finishDetails(cause)
        if (!detailPage.pending()) void detailPage.load(() => Promise.reject(pageLoadFailure(cause, message('resources.modelDetailsLoadFailed'))))
      } else {
        finishStatus(cause)
        if (!page.pending()) void page.load(() => Promise.reject(pageLoadFailure(cause, message('request.resourcesLoadFailed'))))
      }
    })
    if (open()) void detailPage.load(readDetails)
    controller.setExpanded('resources', open())
    void settingsPage.load(readSettings)
    const timer = setInterval(() => setClock(Date.now()), 1000)
    onCleanup(() => { controller?.dispose(); clearInterval(timer) })
  })
  createEffect(() => {
    if (props.focusBackend?.id !== props.backend.id) return
    untrack(() => {
      setOpen(true)
      if (!page.value() && !page.pending()) void page.load(read)
      if (!detailPage.value() && !detailPage.pending()) void detailPage.load(readDetails)
      controller?.setExpanded('resources', true)
    })
  })
  const toggle = () => {
    const next = !open()
    setOpen(next)
    if (next && !page.value() && !page.pending()) void page.load(read)
    if (next && !detailPage.value() && !detailPage.pending()) void detailPage.load(readDetails)
    controller?.setExpanded('resources', next)
  }
  const act = async (run: () => Promise<unknown>, anchor?: HTMLButtonElement): Promise<void> => {
    if (pending() || stale()) return
    setPending(true)
    setError('')
    unloadFailure.clear()
    try {
      await run()
      accept(await connection().api.memory.status(), false)
      controller?.refreshDetails()
    } catch (cause) {
      const reason = failureMessage(cause, message('request.resourcesSaveFailed'))
      if (anchor) unloadFailure.show(anchor, reason)
      else setError(reason)
    }
    finally { setPending(false) }
  }
  const limit = (device: string) => status()?.acceleratorPolicy?.devices[device]?.governorAdmission.effectiveBudgetBytes ?? status()?.memoryGovernor?.[device]?.budgetBytes ?? undefined
  const models = (device: string) => Object.entries(details() ?? {}).flatMap(([consumer, items]) => items.filter((item) => (item.bytesByResidency[device] ?? 0) > 0).map((item) => ({ key: JSON.stringify([consumer, item.itemId]), consumer, item, bytes: item.bytesByResidency[device]! })))
  const segments = (device: string): readonly ProductResourceSegment[] => {
    const row = status()!.memoryGovernor![device]!
    const used = cardUsed(row)
    if (used === undefined) return []
    const reserved = row.measured?.torchReservedBytes
    const allocated = row.measured?.torchAllocatedBytes
    const loaded = details() === undefined ? undefined : models(device).reduce((sum, model) => sum + model.bytes, 0)
    const held = reserved === undefined || allocated === undefined ? undefined : reserved - allocated
    if (!detailPage.value()) return [
      { label: message('resources.models'), value: undefined, tone: 'models' },
      ...(held === undefined || held < 0 || held > used ? [] : [{ label: message('resources.heldUnused'), value: held, tone: 'held' as const }]),
      { label: message('resources.otherMemory'), value: undefined, tone: 'other' },
    ]
    const known: ProductResourceSegment[] = [
      ...(loaded === undefined ? [] : [{ label: message('resources.models'), value: loaded, tone: 'models' as const }]),
      ...(held === undefined ? [] : [{ label: message('resources.heldUnused'), value: held, tone: 'held' as const }]),
    ]
    const accounted = known.reduce((sum, part) => sum + part.value!, 0)
    if (known.length === 0 || known.some((part) => part.value! < 0) || accounted > used) return [{ label: message('resources.used'), value: used, tone: 'other' }]
    return [...known, { label: message('resources.otherMemory'), value: used - accounted, tone: 'other' }]
  }
  const loadedModels = () => Object.values(details() ?? {}).flat().filter((item) => Object.values(item.bytesByResidency).some((bytes) => bytes > 0))
  const unload = () => Object.keys(status()?.memoryGovernor ?? {}).filter((device) => Object.keys(status()!.memoryGovernor![device]!.consumers).length > 0)
  const hasLimits = () => settings() !== undefined && ['memory-budgets', 'memory-headroom', 'aimdo-policy'].some((category) => settings()!.settings[category] !== undefined)
  const reserveCards = () => props.multiple || hasLimits()
  const LoadedModels = (modelProps: { readonly device: string; readonly heading: string; readonly feedback: boolean }) =>
    <ProductPageLoad page={detailPage} read={readDetails} reserve="list" reserveKey={{ owner: connection(), key: JSON.stringify(['loaded-models', principalGeneration(), modelProps.device]) }} presentation="inline" feedback={modelProps.feedback} arrival="none" loadingLabel={message('resources.modelDetailsLoading')}
      initialReservation={<div class="dinkster-resource-models"><div class="dinkster-resource-models-heading">{modelProps.heading}</div><For each={Array.from({ length: 5 }, () => ({}))}>{() => <div class="dinkster-resource-model"><span>{message('resources.models')}</span><span>{formatByteSize(0)}</span><span class="dinkster-resource-model-action"><span aria-hidden="true">{message('resources.unload')}</span><ProductButton density="panel" icon={MemoryStick} disabled>{message('resources.unload')}</ProductButton></span></div>}</For></div>}>
    <Show when={details() !== undefined && models(modelProps.device).length > 0}>
      <div class="dinkster-resource-models">
      <div class="dinkster-resource-models-heading">{modelProps.heading}</div>
      <For each={models(modelProps.device).map((model) => model.key)}>{(key) => {
        const model = () => models(modelProps.device).find((entry) => entry.key === key)!
        return <div class="dinkster-resource-model"><span data-tooltip-label={model().item.displayName} data-tooltip-visible-label>{model().item.displayName}</span><span>{formatByteSize(model().bytes)}</span><span class="dinkster-resource-model-action"><span aria-hidden="true">{message('resources.unload')}</span><Show when={model().item.inUse === true} fallback={<ProductButton density="panel" icon={MemoryStick} disabled={pending() || stale() || detailPage.pending() || !!detailPage.error()} aria-label={message('memory.action.unloadModel', { model: model().item.displayName })} onClick={(event) => {
          if (detailPage.pending() || detailPage.error()) return
          const selected = model()
          void act(() => connection().api.memory.trim(modelProps.device, selected.consumer, selected.item.itemId), event.currentTarget)
        }}>{message('resources.unload')}</ProductButton>}><span>{message('resources.inUse')}</span></Show></span></div>
      }}</For>
      </div>
    </Show>
    </ProductPageLoad>
  const cache = () => status()?.executionCache
  const ramSegments = (used: number): readonly ProductResourceSegment[] => {
    const loaded = details() === undefined ? undefined : models('ram').reduce((sum, model) => sum + model.bytes, 0)
    const known: ProductResourceSegment[] = [
      ...(loaded === undefined ? [] : [{ label: message('resources.models'), value: loaded, tone: 'models' as const }]),
      ...(cache() === undefined ? [] : [{ label: message('resources.cached'), value: cache()!.ramBytes, tone: 'held' as const }]),
    ]
    const accounted = known.reduce((sum, part) => sum + part.value!, 0)
    if (known.length === 0 || accounted > used) return [{ label: message('resources.used'), value: used, tone: 'other' }]
    return [...known, { label: message('resources.otherMemory'), value: used - accounted, tone: 'other' }]
  }
  const size = (bytes: number | null | undefined, empty: string) => bytes === null || bytes === undefined ? message(empty) : formatByteSize(bytes)
  const diskUsed = (disk: NonNullable<MemoryStatus['executionCache']>['disk']) => disk.budgetBytes === null ? size(disk.usedBytes, 'resources.notKnown')
    // A small disk cache under a large budget keeps its own unit instead of rounding to 0.
    : <span class="dinkster-resource-total"><strong>{formatByteSize(disk.usedBytes ?? 0)}</strong> <span>{message('resources.ofTotal', { total: formatByteSize(disk.budgetBytes) })}</span></span>
  const SystemMemory = () => <section class="dinkster-resource-card" aria-label={message('resources.systemMemory')}>
    <header class="dinkster-resource-card-heading"><div class="dinkster-read-heading"><strong>{message('resources.systemMemory')}</strong></div>
      <Show when={status()?.ramHeadroom}>{usedOfTotal(ramUsed(status()!)!, status()!.ramHeadroom!.totalBytes)}</Show>
    </header>
    <Show when={status()?.ramHeadroom}>{(reading) => <ProductResourceUsage label={message('resources.systemMemory')} total={reading().totalBytes} used={ramUsed(status()!)!} segments={ramSegments(ramUsed(status()!)!)}
      samples={history()['ram'] ?? []} now={clock()} format={formatByteSize} historyLabel={message('resources.history')} limitLabel={message('resources.limit')} compact={cards().length > 0} />}</Show>
    <ProductFacts label={message('resources.resultCache')} items={[
      // With a reading, the usage bar already shows the cached results.
      ...(cache() === undefined || status()?.ramHeadroom ? [] : [{ label: message('resources.cachedResults'), value: formatByteSize(cache()!.ramBytes) }]),
      ...(cache() === undefined ? [] : [{ label: message('resources.cacheLimit'), value: size(cache()!.capBytes, 'resources.noLimit') }]),
      ...(status()?.ramHeadroom ? [
        { label: message('resources.dropRunningBelow'), value: formatByteSize(status()!.ramHeadroom!.activeBytes) },
        { label: message('resources.dropIdleBelow'), value: formatByteSize(status()!.ramHeadroom!.inactiveBytes) },
        { label: message('resources.freeNow'), value: formatByteSize(status()!.ramHeadroom!.availableBytes) },
      ] : []),
      ...(cache() === undefined ? [] : [
        { label: message('resources.diskCache'), value: message(cache()!.disk.enabled ? 'runtimeSettings.page.on' : 'runtimeSettings.page.off') },
        { label: message('resources.diskCacheUsed'), value: diskUsed(cache()!.disk) },
      ]),
    ]} />
    <LoadedModels device="ram" heading={message('resources.loadedInSystemMemory')} feedback={false} />
  </section>
  const ResourceCards = (cardProps: { readonly sizing?: boolean }) => <div class="dinkster-stack">
        <For each={cardProps.sizing ? ['sizing'] : cards()}>{(device, index) => {
          const row = (): MemoryGovernorDevice => cardProps.sizing ? {
            budgetBytes: null, reservedBytes: 0, consumerFootprintBytes: 0, availableBytes: null, consumers: {},
            measured: { freeBytes: 1, totalBytes: 1 },
          } : status()!.memoryGovernor![device]!
          const name = () => graphicsCardName(row().measured?.gpuName ?? device)
          return <section class="dinkster-resource-card" aria-label={name()}>
            <header class="dinkster-resource-card-heading"><div class="dinkster-read-heading"><strong>{name()}<Show when={cards().length > 1}><span class="dinkster-metadata"> {message('resources.cardPosition', { number: index() + 1, count: cards().length })}</span></Show></strong>
              <Show when={index() === 0}><ProductPageRefreshProblem page={detailPage} read={readDetails} message={message('request.refreshFailed')} /></Show>
            </div><Show when={cardUsed(row()) !== undefined}>{usedOfTotal(cardUsed(row())!, row().measured!.totalBytes)}</Show>
            </header>
            <Show when={row().measured}>{(measured) => <ProductResourceUsage label={message('resources.cardMemory', { name: name() })} total={measured().totalBytes} used={cardUsed(row())!} unknownLabel={!cardProps.sizing && detailPage.error() ? message('resources.notKnown') : undefined} segments={cardProps.sizing ? [
              { label: message('resources.models'), value: undefined, tone: 'models' },
              { label: message('resources.otherMemory'), value: undefined, tone: 'other' },
            ] : segments(device)} samples={history()[device] ?? []} now={clock()} {...(limit(device) === undefined ? {} : { limit: limit(device)! })} format={formatByteSize} historyLabel={message('resources.history')} limitLabel={message('resources.limit')} compact={!cardProps.sizing && cards().length > 1} />}</Show>
            <dl class="dinkster-resource-live">
              <Show when={row().measured?.gpuUtilizationPercent !== undefined}><div><dt>{message('resources.busyLabel')}</dt><dd>{row().measured!.gpuUtilizationPercent!}{PERCENT_SIGN}</dd></div></Show>
              <Show when={row().measured?.gpuTemperatureCelsius !== undefined}><div><dt>{message('resources.temperatureLabel')}</dt><dd>{message('resources.temperature', { value: row().measured!.gpuTemperatureCelsius! })}</dd></div></Show>
              <Show when={row().measured?.gpuPowerMilliwatts !== undefined}><div><dt>{message('resources.powerLabel')}</dt><dd>{message('resources.power', { value: (row().measured!.gpuPowerMilliwatts! / 1000).toFixed(0) })}</dd></div></Show>
            </dl>
            <LoadedModels device={device} heading={message('resources.loadedOnCard')} feedback={index() === 0 && detailPage.value() === undefined} />
          </section>
        }}</For>
      </div>
  return <section class="dinkster-resource-backend" data-backend={props.backend.id}>
    <div class="dinkster-resource-backend-toggle dinkster-read-heading"><ProductButton disabled={connectionState() !== 'connected'} aria-expanded={showReadings()} onClick={toggle}>
      <span class="dinkster-resource-backend-name"><Show when={props.multiple}><span class="dinkster-resource-backend-chevron" data-connected={connectionState() === 'connected'}><ProductIcon icon={ChevronRight} /></span></Show><i class="dinkster-resource-state" data-connected={connectionState() === 'connected'} aria-hidden="true" /><strong>{props.backend.label}</strong></span>
      <span class="dinkster-metadata">{connectionState() !== 'connected' ? message('resources.disconnected') : props.multiple ? aggregate() : null}</span>
    </ProductButton><ProductPageRefreshProblem page={page} read={read} message={message('request.refreshFailed')} /></div>
    <Show when={connectionState() !== 'connected' && page.value() === undefined}><ProductPanelMessage tone="warning" message={message('panel.engineNotConnected')}
      action={<ProductRetryButton pending={connectionState() === 'connecting'} onClick={() => connection().connect()} />} /></Show>
    <Show when={showReadings()}>
      <ProductPageLoad page={page} read={read} reserve={reserveCards() ? 'list' : undefined} reserveKey={{ owner: connection(), key: JSON.stringify(['resource-cards', principalGeneration()]) }} initialReservation={reserveCards() ? <ResourceCards sizing /> : undefined} feedback={page.value() === undefined} presentation="inline" arrival="none" loadingLabel={message('resources.loading')}>
      <div class="dinkster-stack">
        <Show when={cards().length > 0}><ResourceCards /></Show>
        <Show when={status() && cards().length === 0}><div class="dinkster-resource-work"><ProductFacts label={message('resources.work')} items={[{ label: message('resources.running'), value: status()!.queue.running.length }, { label: message('resources.queued'), value: status()!.queue.queued }]} /></div></Show>
        <Show when={status()?.ramHeadroom || cache()}><SystemMemory /></Show>
        <Show when={error()}><ProductErrorBanner onDismiss={() => setError('')}>{error()}</ProductErrorBanner></Show>
        <unloadFailure.Notice />
        <Show when={status() && stale()}><ProductPanelMessage tone="warning" message={message('resources.stale')} /></Show>
      </div>
      </ProductPageLoad>
      <ProductPageLoad page={detailPage} read={readDetails} reserve="heading" presentation="inline" feedback={page.value() !== undefined && !page.error() && cards().length === 0} loadingLabel={message('resources.modelDetailsLoading')} arrival="none">
        <Show when={details() !== undefined}><div class="dinkster-resource-footer">
          <span class="dinkster-metadata">{loadedModels().every((item) => item.inUse !== undefined) ? message('resources.loadedAndInUse', { loaded: loadedModels().length, inUse: loadedModels().filter((item) => item.inUse === true).length }) : message('resources.loadedCount', { loaded: loadedModels().length })}</span>
          <ProductReservedControl visible={unload().length > 0}><ProductButton density="panel" icon={MemoryStick} disabled={stale() || pending() || detailPage.pending() || !!detailPage.error()} onClick={(event) => {
            if (detailPage.pending() || detailPage.error()) return
            void act(async () => { for (const device of unload()) await connection().api.memory.trim(device) }, event.currentTarget)
          }}>{message('resources.unloadUnused')}</ProductButton></ProductReservedControl>
        </div></Show>
      </ProductPageLoad>
        <div class="dinkster-resource-folds">
        <ProductPageLoad page={page} read={read} reserve={detailsOpen() || cards().length === 0 ? undefined : 'heading'} presentation="inline" feedback={false} loadingLabel={message('resources.loading')} arrival="none">
        <Show when={cards().length > 0}>
          <ProductDisclosure title={message('resources.details')} onToggle={setDetailsOpen}>
            <For each={cards()}>{(device) => {
              const row = () => status()!.memoryGovernor![device]!
              return <div class="dinkster-stack">
                <Show when={cards().length > 1}><strong>{graphicsCardName(row().measured?.gpuName ?? device)}</strong></Show>
                <ProductFacts label={message('resources.cardDetails', { device })} items={[
                  ...(row().peakUsedBytes === undefined || row().peakUsedBytes === null ? [] : [{ label: message('resources.peak'), value: <span class="dinkster-resource-peak"><ProductButton icon={RotateCcw} fill="quiet" disabled={stale() || pending()} onClick={() => void act(() => connection().api.memory.resetPeak(device))}>{message('resources.reset')}</ProductButton>{formatByteSize(row().peakUsedBytes!)}</span> }]),
                  ...(row().measured === null ? [] : [{ label: message('resources.freeOnCard'), value: formatByteSize(row().measured!.driverFreeBytes ?? row().measured!.freeBytes) }]),
                  ...(row().availableBytes === null ? [] : [{ label: message('resources.freeUnderLimit'), value: formatByteSize(row().availableBytes!) }]),
                  ...(row().measured?.torchReservedBytes === undefined ? [] : [{ label: message('resources.heldByBackend'), value: formatByteSize(row().measured!.torchReservedBytes!) }]),
                ]} />
              </div>
            }}</For>
            <For each={Object.keys(status()?.memoryGovernor ?? {}).filter((device) => device === 'ram')}>{(device) => {
              const measured = () => status()!.memoryGovernor![device]!.measured
              return <ProductFacts label={message('resources.systemMemory')} items={[
                ...(measured()?.processRssBytes === undefined ? [] : [{ label: message('resources.backendSystemMemory'), value: formatByteSize(measured()!.processRssBytes!) }]),
                ...(measured()?.pinnedHostBytes === undefined ? [] : [{ label: message('resources.lockedSystemMemory'), value: formatByteSize(measured()!.pinnedHostBytes!) }]),
              ]} />
            }}</For>
            <p class="dinkster-metadata">{message('resources.otherMemoryDescription')}</p>
          </ProductDisclosure>
        </Show>
        </ProductPageLoad>
        <ProductPageLoad page={settingsPage} read={readSettings} reserve={limitsOpen() ? undefined : 'heading'} presentation="inline" feedback={page.value() !== undefined} loadingLabel={message('runtimeSettings.engine.loading')} arrival="none">
        <Show when={hasLimits()}>
          <ProductDisclosure title={message('resources.limits')} onToggle={setLimitsOpen}>
            <ResourceLimits connection={connection()} settings={settings()!} devicesPage={page} readDevices={read} stale={stale() || settingsPage.pending() || !!settingsPage.error()} onSaved={(next) => { dataChanged(connection(), 'runtime-settings'); setSettings(next) }}
              devices={cards().map((id, index) => ({ id, label: message('resources.cardNumber', { number: index + 1 }) }))} />
          </ProductDisclosure>
        </Show>
        </ProductPageLoad>
        </div>
    </Show>
  </section>
}

export function memoryPanel(context: {
  message: (key: string) => string
  props: () => ComponentProps<typeof ResourcesPanel>
}): PanelDescriptor {
  return {
    id: 'memory',
    get title() { return context.message('shell.panel.memory.title') },
    icon: Database,
    get description() { return context.message('shell.panel.memory.description') },
    get ariaLabel() { return context.message('shell.panel.memory.ariaLabel') },
    placement: 'dock',
    allowedPlacements: ['dock', 'rail', 'bottom', 'floating', 'window'],
    order: 35,
    toggleTestId: 'memory-sidebar-toggle',
    component: () => <ResourcesPanel {...context.props()} />,
  }
}
