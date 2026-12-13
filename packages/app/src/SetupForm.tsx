import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import Wrench from 'lucide-solid/icons/wrench'
import Cpu from 'lucide-solid/icons/cpu'
import X from 'lucide-solid/icons/x'
import Folder from 'lucide-solid/icons/folder'
import { formatByteSize, uuidv4 } from '@dinkster/core'
import { ProductBrandMark, ProductButton, ProductDialog, ProductDisclosure, ProductErrorBanner, ProductFacts, ProductField, ProductMenu, ProductNotice, ProductPageLoad, ProductPanel, ProductPanelMessage, ProductPath, ProductPathInput, ProductProgress, ProductProjectHeader, ProductSegmented } from '@dinkster/ui'
import { createFolderChooser } from './ChooseFolder.js'
import { graphicsCardName } from './graphics-card-name.js'
import { desktopBridge, type WslStatus } from './desktop-bridge.js'
import { windowBarPlatform } from './ShellChrome.js'
import { createWslJob, WslJobProgress } from './wsl-job.js'
import { useAppMessage } from './locale.js'
import { createSetupController, setupJobActive, type SetupJob, type SetupQuery, type UnusableGraphicsCard } from './setup-job.js'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'
import './styles/setup.css'

export type SetupStatus = 'not-set-up' | 'setting-up'

/** The projects page and empty editor use the same process-owned setup job. */
export function SetupForm(props: {
  readonly surface: 'projects' | 'editor' | 'dialog'
  readonly initialHost?: 'wsl' | undefined
  readonly onInstallation?: (installation: NonNullable<SetupJob['installation']>) => void
  readonly onStatusChange?: ((status: SetupStatus | undefined) => void) | undefined
}) {
  const message = useAppMessage()
  const setup = createSetupController({
    onInstallation: (installation) => props.onInstallation?.(installation),
  })
  const bridge = desktopBridge()
  const platform = windowBarPlatform(() => document.documentElement)
  const wslSupported = () => platform() === 'win32' && Boolean(bridge?.wslStatus && bridge.prepareWsl && bridge.wslProjectRoot && bridge.wslJob && bridge.cancelWslJob)
  const [host, setHost] = createSignal('windows')
  const [wslStatus, setWslStatus] = createSignal<WslStatus>()
  const [wslRoot, setWslRoot] = createSignal<string>()
  const [hostChanging, setHostChanging] = createSignal(false)
  const [hostError, setHostError] = createSignal(false)
  let windowsQuery: SetupQuery = {}
  let wslId: string | undefined
  let disposed = false
  onCleanup(() => { disposed = true })
  const checkWsl = async () => {
    if (hostChanging()) return
    setHostChanging(true)
    setHostError(false)
    setWslRoot(undefined)
    try {
      const status = await bridge!.wslStatus!()
      if (disposed) return
      setWslStatus(status)
      if (status.ready) {
        wslId ??= uuidv4()
        const root = await bridge!.wslProjectRoot!(wslId)
        if (disposed) return
        setWslRoot(root)
        await setup.refresh({ root })
      }
    } catch {
      if (!disposed) setHostError(true)
    } finally {
      if (!disposed) setHostChanging(false)
    }
  }
  const preparation = createWslJob(bridge, 'prepare', () => { void checkWsl() })
  if (preparation.busy()) {
    setHost('wsl')
    void checkWsl()
  }
  let initialHostChosen = false
  createEffect(() => {
    if (!initialHostChosen && props.initialHost === 'wsl' && wslSupported()) {
      initialHostChosen = true
      setHost('wsl')
      void checkWsl()
    }
  })
  const wslSetupJob = () => (setupJobActive(setup.job()) || setup.job()?.state === 'completed') &&
    (setup.job()?.host?.kind === 'wsl' || /^\\\\(?:wsl\.localhost|wsl\$)\\/i.test(setup.job()?.root ?? ''))
  const isWsl = () => host() === 'wsl' || wslSetupJob()
  const hostReady = () => !hostChanging() && !hostError() && (!isWsl() || wslSetupJob() ||
    wslStatus()?.ready === true && wslRoot() !== undefined &&
    (wslRoot() === setup.plan()?.root || setup.plan()?.root === undefined && setup.plan()?.host?.kind === 'wsl'))
  const destinationQuery = (plan = setup.plan()!): SetupQuery => plan.root === undefined ? { planId: plan.id } : { root: plan.root }
  const changeHost = async (next: string) => {
    if (busy() || !canChange() || next === host()) return
    if (next === 'wsl') {
      const plan = setup.plan()!
      windowsQuery = { ...destinationQuery(plan), channel: plan.channel, ...(plan.variant ? { variant: plan.variant } : {}) }
      setHost('wsl')
      await checkWsl()
    } else {
      setHost('windows')
      setHostChanging(true)
      setHostError(false)
      await setup.refresh(windowsQuery)
      if (!disposed) setHostChanging(false)
    }
  }
  createEffect(() => {
    props.onStatusChange?.(setupJobActive(setup.job()) ? 'setting-up' : 'not-set-up')
    onCleanup(() => props.onStatusChange?.(undefined))
  })
  const folderChooser = createFolderChooser()
  const [typedRoot, setTypedRoot] = createSignal<string>()
  createEffect(() => setTypedRoot(setup.plan()?.root))
  const [folderBusy, setFolderBusy] = createSignal(false)
  const [folderError, setFolderError] = createSignal<string>()
  const problem = () => (setup.page.error() ? undefined : setup.error()?.message) ?? folderError() ?? setup.job()?.error?.message
  const busy = () => setup.changing() || setup.planning() || setupJobActive(setup.job()) || folderBusy() || hostChanging() || preparation.busy()
  const canChange = () => !setupJobActive(setup.job()) && setup.job()?.state !== 'completed'
  const variant = () => setupJobActive(setup.job()) ? setup.job()!.variant : setup.plan()?.variant
  const choice = () => setup.plan()?.choices?.find((choice) => choice.variant === variant())
  const graphicsVendor = () => setupJobActive(setup.job()) ? choice()?.vendor : setup.plan()?.graphicsVendor
  const buildLabel = () => {
    const plan = setup.plan()
    const job = setup.job()
    return setupJobActive(job) && job!.variant !== plan?.variant
      ? plan?.choices?.find((choice) => choice.variant === job!.variant)?.label
      : plan?.buildLabel
  }
  const cardNames = () => {
    const plan = setup.plan()
    if (graphicsVendor() === null) return []
    const assigned = choice()?.gpus ?? (variant() === plan?.variant ? plan?.gpus : undefined)
    const counts = new Map<string, number>()
    for (const card of plan?.detectedCards ?? []) {
      if (!assigned?.includes(card.id) || (graphicsVendor() && (card.vendor ?? 'nvidia') !== graphicsVendor())) continue
      if (!card.name) continue
      counts.set(card.name, (counts.get(card.name) ?? 0) + 1)
    }
    return [...counts].map(([name, count]) => count > 1 ? `${count} x ${graphicsCardName(name)}` : graphicsCardName(name))
      .filter((name) => name !== buildLabel())
  }
  const repairable = () => setup.plan()?.unusableCards?.some((card) =>
    card.reason === 'driver-too-old' || card.reason === 'detection-tool-missing' || card.reason === 'detection-tool-failed') ?? false
  const kernelRepair = () => setup.plan()?.unusableCards?.some((card) => card.driverSource === 'kernel' && card.reason === 'driver-too-old') ?? false
  const graphicsSelected = () => Boolean(graphicsVendor())
  const graphicsWarning = () => !graphicsSelected() && Boolean(setup.plan()?.unusableCards?.length)
  const cpuChoice = () => setup.plan()?.choices?.find((choice) => choice.vendor === null)
  const cardLines = (description: boolean) => {
    const groups = new Map<string, { card: UnusableGraphicsCard; count: number }>()
    for (const card of setup.plan()?.unusableCards ?? []) {
      if (description && card.reason === 'no-published-build') continue
      const key = JSON.stringify([card.name, card.vendor, card.reason, card.minimumDriver, card.driver, card.driverSource, card.tool])
      const group = groups.get(key)
      if (group) group.count++
      else groups.set(key, { card, count: 1 })
    }
    return [...groups.values()].map(({ card, count }) => {
      const vendor = card.vendor ? { nvidia: 'NVIDIA', amd: 'AMD', intel: 'Intel' }[card.vendor] : ''
      const name = graphicsCardName(card.name ?? '') || message(vendor ? 'setup.graphics.unnamedVendor' : 'setup.graphics.unnamed', { vendor })
      const params = {
        name: count > 1 ? `${count} x ${name}` : name,
        vendor, minimum: card.minimumDriver ?? '', driver: card.driver ?? '',
        system: message(`setup.graphics.system.${setup.plan()?.system}`),
      }
      if (card.vendor === 'intel' && card.reason === 'driver-too-old' && card.driverSource !== 'kernel') {
        if (!card.minimumDriver) return message(description ? 'setup.graphics.unused.driverRequirementUnknown' : 'setup.graphics.driverRequirementUnknown', params)
        if (!description && setup.plan()?.system === 'linux') return message('setup.graphics.driverRequirement', params)
      }
      if (card.reason === 'driver-too-old' && (card.driverSource === 'kernel' || !card.minimumDriver)) {
        const kind = card.driverSource === 'kernel' ? 'kernel' : 'driver'
        const suffix = !card.minimumDriver ? '-unknown' : !description && card.driver ? '-known' : ''
        return message(`setup.graphics.${description ? 'unused' : 'warning'}.${kind}${suffix}`, params)
      }
      const reason = description && card.reason.startsWith('detection-tool-') ? 'detection-unchecked' : card.reason
      const suffix = !vendor && reason === 'no-published-build' ? '-unknown'
        : !description && reason === 'detection-tool-missing' && card.vendor === 'nvidia' ? '-nvidia'
        : !description && reason === 'driver-too-old' && card.driver ? '-known' : ''
      return message(`setup.graphics.${description ? 'unused' : 'warning'}.${reason}${suffix}`, params)
    })
  }
  const checkAgain = () => {
    const plan = setup.plan()!
    void setup.refresh(graphicsWarning() && repairable() ? { ...destinationQuery(plan), channel: plan.channel } : undefined)
  }
  const download = () => {
    const plan = setup.plan()!
    return plan.downloadBytes !== null ? formatByteSize(plan.downloadBytes)
      : plan.downloadEstimate ? message('setup.estimatedBytes', { size: formatByteSize(plan.downloadEstimate.bytes) })
      : plan.runtimeDownloadBytes !== null ? message('setup.runtimeBytes', { size: formatByteSize(plan.runtimeDownloadBytes) })
      : undefined
  }
  const replanRoot = async (root: string) => {
    const plan = setup.plan()!
    await setup.refresh({ root, channel: plan.channel, ...(plan.variant ? { variant: plan.variant } : {}) })
  }
  const chooseFolder = async () => {
    setFolderError(undefined)
    setFolderBusy(true)
    try {
      const selected = await folderChooser.choose(setup.plan()!.root)
      if (selected) await replanRoot(selected)
    } catch (failure) {
      setFolderError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setFolderBusy(false)
    }
  }
  const jobLine = () => {
    const job = setup.job()!
    return message(`setup.state.${job.state}`)
  }
  const progress = () => {
    const value = setup.job()?.progress
    if (!value) return undefined
    const key = `setup.stage.${value.stage}`
    const translated = message(key)
    const stage = translated === key ? message('setup.stage.unknown') : translated
    if (value.unit !== 'bytes') return stage
    const completed = formatByteSize(value.completed)
    return value.total === null ? message('setup.progressMeasured', { stage, completed })
      : message('setup.progressTotal', { stage, completed, total: formatByteSize(value.total) })
  }
  const progressValue = () => {
    const value = setup.job()?.progress
    return value?.unit === 'bytes' && value.total !== null && value.total > 0
      ? Math.min(1, Math.max(0, value.completed / value.total)) : undefined
  }

  return (
    <div class="setup-host" data-surface={props.surface} data-testid="setup-form">
      <ProductPageLoad page={setup.page} read={() => setup.readPlan()} loadingLabel={message('setup.loading')} arrival="fade">
      <Show when={setup.plan()}>
        {(plan) => <section class="setup-form">
          <Show when={props.surface === 'editor'}><ProductBrandMark /></Show>
          <Show when={props.surface !== 'dialog'}>
          <Show when={props.surface === 'projects'} fallback={<h1 class="dinkster-title">{message('setup.editorTitle')}</h1>}>
            <ProductProjectHeader title={message('projects.setup.title')} />
          </Show>
          </Show>
          <Show when={wslSupported()}><ProductField label={message('installations.host')} layout="responsive">{() =>
            <Show when={!busy() && canChange()} fallback={<span>{isWsl() ? 'WSL2' : 'Windows'}</span>}>
              <div><ProductSegmented label={message('installations.host')} value={isWsl() ? 'wsl' : 'windows'} options={[
                { value: 'windows', label: 'Windows' },
                { value: 'wsl', label: 'WSL2' },
              ]} onChange={(value) => { void changeHost(value) }} /></div>
            </Show>
          }</ProductField></Show>
          <folderChooser.Content when={!isWsl() && canChange()}>
          <div class="setup-facts">
          <ProductPanel fill="quiet">
          <div class="dinkster-stack">
          <Show when={host() === 'wsl'}>
            <Show when={hostChanging()}><span role="status">{message('wsl.checking')}</span></Show>
            <Show when={!hostChanging() && !hostError() && wslStatus()?.available && !preparation.failedRead() && !preparation.unresolvedStart()}>
              <p>{message(wslStatus()!.ready ? 'wsl.readyDescription' : 'wsl.prepareDescription')}</p>
            </Show>
            <Show when={!hostChanging() && !hostError() && wslStatus() && !wslStatus()!.ready}>
              <Show when={wslStatus()!.available} fallback={<>
                <ProductNotice tone="warning">{message('wsl.unavailable')}</ProductNotice>
                <p class="dinkster-description">{wslStatus()!.detail}</p>
                <Show when={!busy()}><div class="dinkster-actions"><ProductButton icon={RotateCw} onClick={() => { void checkWsl() }}>{message('setup.retry')}</ProductButton></div></Show>
              </>}>
                <Show when={!busy()}><div class="dinkster-actions"><ProductButton icon={Wrench} onClick={() => { void preparation.start() }}>{message('wsl.prepare')}</ProductButton></div></Show>
              </Show>
            </Show>
            <WslJobProgress control={preparation} />
            <Show when={hostError() || preparation.failedRead() && preparation.job()}>
              <ProductPanelMessage tone="error" message={message(hostError() ? 'wsl.statusReadFailed' : 'wsl.operationReadFailed')} action={
                <ProductButton density="panel" icon={RotateCcw} disabled={hostChanging()} onClick={() => {
                  if (!hostError() && preparation.failedRead() && preparation.job()) preparation.retry()
                  else void checkWsl()
                }}>{message('common.tryAgain')}</ProductButton>
              } />
            </Show>
          </Show>
          <Show when={hostReady()}>
          <ProductField label={message('setup.folder')} layout="responsive"
            description={isWsl() ? message('wsl.folderDescription') : canChange() && !busy() && (!folderChooser.ready() || folderChooser.available())
              ? <folderChooser.Action label={message('setup.chooseFolder')} disabled={busy()} onClick={() => { void chooseFolder() }} /> : undefined}>{(attributes) =>
            <Show when={isWsl() || busy() || !canChange() || plan().root === undefined} fallback={
            <ProductPathInput {...attributes} aria-label={message('setup.folder')} value={typedRoot() ?? plan().root!}
              readOnly={folderChooser.available()}
              onInput={(event) => setTypedRoot(event.currentTarget.value)}
              onChange={(event) => {
                const root = event.currentTarget.value.trim()
                setTypedRoot(root)
                if (!root || root === plan().root) return
                setFolderBusy(true)
                void replanRoot(root).finally(() => setFolderBusy(false))
              }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} />
            }><div id={attributes.id}><Show when={setupJobActive(setup.job()) ? setup.job()!.root : typedRoot() ?? plan().root}
              fallback={setup.job()?.folderName ?? plan().folderName}>{(root) => <ProductPath value={root()} />}</Show></div></Show>
          }</ProductField>
          </Show>
          <Show when={host() === 'wsl' && preparation.unresolvedStart()}><p class="dinkster-description">{message('wsl.unknownStart')}</p></Show>
          </div>
          </ProductPanel>
          <Show when={hostReady()}>
          <ProductPanel fill="quiet">
          <dl class="setup-facts-rows">
            <Show when={plan().buildLabel || graphicsWarning() || setupJobActive(setup.job())}><dt>{message('setup.build')}</dt>
            <dd><div>
              <Show when={buildLabel()} fallback={<Show when={!variant()}><span class="dinkster-description">{message('setup.notChosen')}</span></Show>}>{(label) => <span>{label()}</span>}</Show>
            </div>
              <Show when={canChange() && !busy() && plan().variant && (plan().choices?.length ?? 0) > 1}><ProductMenu fill="quiet" align="end" label={message('setup.changeBuild')} items={(plan().choices ?? []).map((choice) => ({
                label: choice.label,
                description: choice.reason,
                checked: choice.variant === plan().variant,
                onSelect: () => { void setup.refresh({ ...destinationQuery(), channel: plan().channel, variant: choice.variant }) },
              }))} /></Show>
              <For each={cardNames()}>{(name) => <p class="dinkster-description">{name}</p>}</For>
              <Show when={graphicsSelected()}><For each={cardLines(true)}>{(line) => <p class="dinkster-description">{line}</p>}</For></Show>
            </dd></Show>
            <Show when={download()}>{(size) => <><dt>{message('setup.download')}</dt><dd><span>{message('setup.downloadSpace', { size: size(), free: formatByteSize(plan().freeBytes) })}</span></dd></>}</Show>
          </dl>
          <Show when={variant() === plan().variant && plan().buildDetails}>{(details) =>
            <ProductDisclosure title={message('setup.details')}>
              <ProductFacts label={message('setup.buildVersions')} items={[
                { label: message('setup.python'), value: details().python },
                { label: message('setup.pytorch'), value: details().pytorch },
                ...(details().graphicsLibrary ? [{ label: details().graphicsLibrary!.name, value: details().graphicsLibrary!.version }] : []),
                { label: message('shell.applicationTitle'), value: details().dinkster },
              ]} />
            </ProductDisclosure>
          }</Show>
          </ProductPanel>
          </Show>
          </div>
          <Show when={hostReady() && graphicsWarning()}><ProductNotice tone="warning" detail={
            <For each={cardLines(false)}>{(line) => <span class="dinkster-message-detail">{line}</span>}</For>
          }>
            {message(repairable() ? plan().variant ? kernelRepair() ? 'setup.graphics.cpuKernelRepair' : 'setup.graphics.cpuRepair' : kernelRepair() ? 'setup.graphics.kernelRepair' : 'setup.graphics.repair' : 'setup.graphics.cpu')}
          </ProductNotice></Show>
          <Show when={setup.job()}><div class="setup-job" role="status">
            <strong>{jobLine()}</strong>
            <Show when={setupJobActive(setup.job())}><ProductProgress label={progress() ?? jobLine()} value={progressValue()} /></Show>
            <Show when={setupJobActive(setup.job()) && progress()}><p class="dinkster-description">{progress()}</p></Show>
          </div></Show>
          <Show when={hostReady() && plan().refusal}>{(refusal) => <ProductNotice tone="warning"
            detail={refusal().code === 'library-held' ? message('setup.libraryHeldAction') : undefined}>
            <Show when={refusal().code === 'library-held'} fallback={refusal().message}>
              {message('setup.libraryHeld')}
            </Show>
          </ProductNotice>}</Show>
          <Show when={hostReady() && !plan().refusal && !setupJobActive(setup.job()) && plan().downloadBytes === null && plan().downloadEstimate && plan().downloadEstimate!.bytes > plan().freeBytes}>
            <ProductNotice tone="warning">{message('setup.estimatedSpaceWarning', { size: formatByteSize(plan().downloadEstimate!.bytes), free: formatByteSize(plan().freeBytes) })}</ProductNotice>
          </Show>
          <Show when={problem()}><ProductNotice tone="error">{problem()}</ProductNotice></Show>
          <div class="dinkster-actions setup-actions">
            <Show when={setupJobActive(setup.job())} fallback={
              <>
                <Show when={hostReady() && !busy() && (setup.error() || plan().refusal || canChange() && graphicsWarning() && repairable())}><ProductButton icon={RotateCw} onClick={checkAgain}>{message('setup.retry')}</ProductButton></Show>
                <Show when={hostReady() && !busy() && canChange() && !plan().variant && !plan().refusal && cpuChoice()}>{(cpu) => <ProductButton icon={Cpu} onClick={() => { void setup.refresh({ ...destinationQuery(), channel: plan().channel, variant: cpu().variant }) }}>{message('setup.useCpu')}</ProductButton>}</Show>
                <Show when={hostReady() && setup.canStart() && !busy() && typedRoot() === plan().root}><ProductButton icon={Wrench} intent="add" fill="solid" onClick={() => { if (hostReady()) void setup.start() }}>{message('setup.start')}</ProductButton></Show>
              </>
            }><Show when={!setup.changing() && setup.job()?.state !== 'cancelling'}><ProductButton icon={X} onClick={() => void setup.cancel()}>{message('setup.cancel')}</ProductButton></Show></Show>
          </div>
          <Show when={props.surface === 'editor' && setup.job()?.state !== 'completed'}><p class="dinkster-description">{message('setup.editorNote')}</p></Show>
          </folderChooser.Content>
        </section>}
      </Show>
      </ProductPageLoad>
      <folderChooser.Dialog />
    </div>
  )
}
