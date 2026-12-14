import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import Wrench from 'lucide-solid/icons/wrench'
import Cpu from 'lucide-solid/icons/cpu'
import X from 'lucide-solid/icons/x'
import Folder from 'lucide-solid/icons/folder'
import { formatByteSize, uuidv4 } from '@dinkster/core'
import { PageLoadError, ProductBrandMark, ProductButton, ProductDialog, ProductDisclosure, ProductErrorBanner, ProductFacts, ProductField,
  ProductFolderPath,
  ProductInlineProblem, ProductLoading, ProductMenu, ProductNotice, ProductPageAnswer, ProductPageLoad, ProductPanel, ProductPanelMessage, ProductProgress, ProductProjectHeader, ProductSegmented } from '@dinkster/ui'
import { createFolderChooser } from './ChooseFolder.js'
import { graphicsCardName } from './graphics-card-name.js'
import { desktopBridge, type WslStatus } from './desktop-bridge.js'
import { windowBarPlatform } from './ShellChrome.js'
import { createWslJob, WslJobProgress } from './wsl-job.js'
import { useAppMessage } from './locale.js'
import { createSetupController, setupJobActive, type SetupJob, type SetupQuery, type UnusableGraphicsCard } from './setup-job.js'
import { ProductRetryButton } from '@dinkster/ui'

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
      if (!disposed) setHostError(false)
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
    (setup.job()?.host?.kind === 'wsl' ||
      /^\\\\(?:wsl\.localhost|wsl\$)\\/i.test(setup.job()?.root ?? ''))
  const isWsl = () => host() === 'wsl' || wslSetupJob()
  const hostReady = () =>
    Boolean(setup.plan()) && !hostChanging() && !hostError() &&
    (!isWsl() || wslSetupJob() ||
      (wslStatus()?.ready === true &&
        wslRoot() !== undefined &&
        (wslRoot() === setup.plan()?.root ||
          (setup.plan()?.root === undefined &&
            setup.plan()?.host?.kind === 'wsl'))))
  const destinationQuery = (plan = setup.plan()!): SetupQuery =>
    plan.root === undefined ? { planId: plan.id } : { root: plan.root }
  const changeHost = async (next: string) => {
    if (busy() || !canChange() || next === host()) return
    if (next === 'wsl') {
      const plan = setup.plan()!
      windowsQuery = {
        ...destinationQuery(plan), channel: plan.channel, ...(plan.variant ? { variant: plan.variant } : {}) }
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
  const [folderBusy, setFolderBusy] = createSignal(false)
  const [folderError, setFolderError] = createSignal<string>()
  const problem = () => (setup.page.error() ? undefined : setup.error()?.message) ?? folderError() ?? setup.job()?.error?.message
  const busy = () => setup.changing() || setup.planning() || setupJobActive(setup.job()) || folderBusy() || hostChanging() || preparation.busy()
  const canChange = () => !setupJobActive(setup.job()) && setup.job()?.state !== 'completed'
  const canStart = () => hostReady() && setup.canStart() && !busy()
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
    void setup.refresh(graphicsWarning() && repairable() ? { ...destinationQuery(plan), channel: plan.channel }
        : undefined,
    )
  }
  const download = () => {
    const plan = setup.plan()!
    return plan.downloadBytes !== null
      ? formatByteSize(plan.downloadBytes)
      : plan.downloadEstimate
        ? message('setup.estimatedBytes', {
            size: formatByteSize(plan.downloadEstimate.bytes),
          })
        : plan.runtimeDownloadBytes !== null
          ? message('setup.runtimeBytes', {
              size: formatByteSize(plan.runtimeDownloadBytes),
            })
          : undefined
  }
  const replanRoot = async (root: string) => {
    const plan = setup.plan()!
    await setup.refresh({
      root,
      channel: plan.channel,
      ...(plan.variant ? { variant: plan.variant } : {}),
    })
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
    return value.total === null
      ? message('setup.progressMeasured', { stage, completed })
      : message('setup.progressTotal', {
          stage,
          completed,
          total: formatByteSize(value.total),
        })
  }
  const progressValue = () => {
    const value = setup.job()?.progress
    return value?.unit === 'bytes' && value.total !== null && value.total > 0
      ? Math.min(1, Math.max(0, value.completed / value.total)) : undefined
  }
  const plan = () => setup.plan()!
  const PlanProblem = () => (
    <Show when={setup.page.error()}>
      {(error) => (
        <ProductInlineProblem message={message('setup.checkFailed')} retryPresentation="text"
      retryPending={setup.page.pending()} onRetry={!(error() instanceof PageLoadError) || (error() as PageLoadError).retryable ? () => setup.refresh() : undefined} />
      )}
    </Show>
  )
  const PendingValue = () => (
    <Show when={setup.page.error()} fallback={
    <Show when={setup.page.loading()}><ProductLoading presentation="value" label={message('setup.checking')} /></Show>
  }><PlanProblem /></Show>
  )

  return (
    <div class="setup-host" data-surface={props.surface} data-testid="setup-form">
      <ProductPageLoad
        page={setup.page}
        read={() => setup.readPlan()}
        loadingLabel={message('setup.loading')}
        arrival="fade"
        feedback={false}
        known={
          <section class="setup-form">
            <Show when={props.surface === 'editor'}><ProductBrandMark /></Show>
            <Show when={props.surface !== 'dialog'}>
          <Show when={props.surface === 'projects'} fallback={<h1 class="dinkster-title">{message('setup.editorTitle')}</h1>}>
            <ProductProjectHeader title={message('projects.setup.title')} />
          </Show>
          </Show>
            <Show when={wslSupported()}>
              <ProductField label={message('installations.host')} layout="responsive">
                {() => (
                  <Show when={setup.plan() && !busy() && canChange()} fallback={<span>{isWsl() ? 'WSL2' : 'Windows'}</span>}>
              <div><ProductSegmented label={message('installations.host')} value={isWsl() ? 'wsl' : 'windows'} options={[
                { value: 'windows', label: 'Windows' },
                { value: 'wsl', label: 'WSL2' },
              ]} onChange={(value) => { void changeHost(value) }} /></div>
            </Show>
                )}
              </ProductField>
            </Show>
            <folderChooser.Content when={!isWsl() && canChange()}>
              <div class="setup-facts">
                <ProductPanel fill="quiet" fit={host() === 'wsl' ? 'message' : undefined}>
                  <div class="dinkster-stack">
                    <Show when={setup.plan() && host() === 'wsl'}>
                      <Show when={hostChanging() && !hostError()}><span role="status">{message('wsl.checking')}</span></Show>
                      <Show when={!hostChanging() && !hostError() && wslStatus()?.available && !preparation.failedRead() && !preparation.unresolvedStart()}>
              <Show when={wslStatus()!.ready} fallback={<ProductNotice tone="status" action={
                <Show when={!busy()}><ProductButton icon={Wrench} onClick={() => { void preparation.start() }}>{message('wsl.prepare')}</ProductButton></Show>
              }>{message('wsl.prepareDescription')}</ProductNotice>}>
                <p>{message('wsl.readyDescription')}</p>
              </Show>
            </Show>
                      <Show when={!hostChanging() && !hostError() && wslStatus() && !wslStatus()!.ready}>
              <Show when={!wslStatus()!.available}>
                <ProductNotice tone="warning" detail={wslStatus()!.detail} action={
                  <Show when={!busy()}><ProductButton icon={RotateCw} onClick={() => { void checkWsl() }}>{message('setup.retry')}</ProductButton></Show>
                }>{message('wsl.unavailable')}</ProductNotice>
              </Show>
              <Show when={wslStatus()!.available && (preparation.failedRead() || preparation.unresolvedStart()) && !busy()}>
                <div class="dinkster-actions"><ProductButton icon={Wrench} onClick={() => { void preparation.start() }}>{message('wsl.prepare')}</ProductButton></div>
              </Show>
            </Show>
                      <WslJobProgress control={preparation} />
                      <Show
                        when={
                          hostError() ||
                          (preparation.failedRead() && preparation.job())
                        }
                      >
                        <ProductPanelMessage tone="error" message={message(hostError() ? 'wsl.statusReadFailed' : 'wsl.operationReadFailed')} action={
                <ProductRetryButton pending={hostChanging() || preparation.changing()} onClick={() => {
                  if (!hostError() && preparation.failedRead() && preparation.job()) return preparation.retry()
                  return checkWsl()
                }} />
              } />
                      </Show>
                    </Show>
                    <Show when={!setup.plan() || hostReady()}>
                      <ProductField
                        label={message('setup.folder')}
                        layout="responsive"
                        description={
                          !setup.plan() ? undefined : isWsl() ? (
                            message('wsl.folderDescription')
                          ) : canChange() && !busy() && (!folderChooser.ready() || folderChooser.available()) ? (
                            <folderChooser.Action label={message('setup.chooseFolder')} disabled={busy()} onClick={() => { void chooseFolder() }} />
                          ) : undefined
                        }
                      >
                        {(attributes) => (
                          <div class="setup-folder-value" data-failed={Boolean(setup.plan() && setup.page.error())}>
                            <ProductPageAnswer page={setup.page} arrival="fade" fallback={<PendingValue />}>
                              <Show when={setup.plan()}>
                                <div id={attributes.id}><Show
                                    when={setupJobActive(setup.job()) ? setup.job()!.root : plan().root
                                    }
                                    fallback={
                                      setup.job()?.folderName ?? plan().folderName
                                    }
                                  >
                                    {(root) => (
                                      <ProductFolderPath value={root()} />
                                    )}
                                  </Show>
                                </div>
                              </Show>
                            </ProductPageAnswer>
                            <Show when={setup.plan()}><PlanProblem /></Show>
                          </div>
                        )}
                      </ProductField>
                    </Show>
                    <Show when={host() === 'wsl' && preparation.unresolvedStart()}><p class="dinkster-description">{message('wsl.unknownStart')}</p></Show>
                  </div>
                </ProductPanel>
                <Show when={!setup.plan() || hostReady()}>
                  <ProductPanel fill="quiet">
                    <dl class="setup-facts-rows">
                      <dt>{message('setup.build')}</dt>
                      <dd>
                        <div>
              <ProductPageAnswer page={setup.page} arrival="fade" fallback={<PendingValue />}>
              <Show when={buildLabel()} fallback={<Show when={!variant()}><span class="dinkster-description">{message('setup.notChosen')}</span></Show>}>{(label) => <span>{label()}</span>}</Show>
              </ProductPageAnswer>
            </div>
                        <Show when={setup.plan() && canChange() && !busy() && plan().variant && (plan().choices?.length ?? 0) > 1}>
                          <ProductMenu
                            fill="quiet"
                            align="end"
                            label={message('setup.changeBuild')}
                            items={(plan().choices ?? []).map((choice) => ({
                              label: choice.label,
                              description: choice.reason,
                              checked: choice.variant === plan().variant,
                              onSelect: () => {
                                void setup.refresh({
                                  ...destinationQuery(),
                                  channel: plan().channel,
                                  variant: choice.variant,
                                })
                              },
                            }))}
                          />
                        </Show>
                        <For each={cardNames()}>{(name) => <p class="dinkster-description">{name}</p>}</For>
                        <Show when={graphicsSelected()}>
                          <For each={cardLines(true)}>
                            {(line) => (
                              <p class="dinkster-description">{line}</p>
                            )}
                          </For>
                        </Show>
                      </dd>
                      <Show when={setup.plan() && download()}>
                        {(size) => (
                          <>
                            <dt>{message('setup.download')}</dt>
                            <dd>
                              <span>
                                {message('setup.downloadSpace', {
                                  size: size(),
                                  free: formatByteSize(plan().freeBytes),
                                })}
                              </span>
                            </dd>
                          </>
                        )}
                      </Show>
                    </dl>
                    <Show when={setup.plan() && variant() === plan().variant && plan().buildDetails}>
                      {(details) => (
                        <ProductDisclosure title={message('setup.details')}>
                          <ProductFacts
                            label={message('setup.buildVersions')}
                            items={[
                              {
                                label: message('setup.python'),
                                value: details().python,
                              },
                              {
                                label: message('setup.pytorch'),
                                value: details().pytorch,
                              },
                              ...(details().graphicsLibrary
                                ? [
                                    {
                                      label: details().graphicsLibrary!.name,
                                      value: details().graphicsLibrary!.version,
                                    },
                                  ]
                                : []),
                              {
                                label: message('shell.applicationTitle'),
                                value: details().dinkster,
                              },
                            ]}
                          />
                        </ProductDisclosure>
                      )}
                    </Show>
                  </ProductPanel>
                </Show>
              </div>
              <Show when={hostReady() && graphicsWarning()}>
                <ProductNotice
                  tone="warning"
                  detail={
                    <For each={cardLines(false)}>
                      {(line) => (
                        <span class="dinkster-message-detail">{line}</span>
                      )}
                    </For>
                  }
                >
                  {message(repairable() ? plan().variant ? kernelRepair() ? 'setup.graphics.cpuKernelRepair' : 'setup.graphics.cpuRepair' : kernelRepair() ? 'setup.graphics.kernelRepair' : 'setup.graphics.repair' : 'setup.graphics.cpu')}
                </ProductNotice>
              </Show>
              <Show when={setup.job()}><div role="status" data-testid="setup-job">
            <strong>{jobLine()}</strong>
            <Show when={setupJobActive(setup.job())}><ProductProgress label={progress() ?? jobLine()} value={progressValue()} /></Show>
            <Show when={setupJobActive(setup.job()) && progress()}><p class="dinkster-description">{progress()}</p></Show>
          </div></Show>
              <Show when={hostReady() && plan().refusal}>
                {(refusal) => (
                  <ProductNotice tone="warning"
            detail={refusal().code === 'library-held' ? message('setup.libraryHeldAction') : undefined}>
            <Show when={refusal().code === 'library-held'} fallback={refusal().message}>
              {message('setup.libraryHeld')}
            </Show>
          </ProductNotice>
                )}
              </Show>
              <Show when={hostReady() && !plan().refusal && !setupJobActive(setup.job()) && plan().downloadBytes === null && plan().downloadEstimate && plan().downloadEstimate!.bytes > plan().freeBytes}>
                <ProductNotice tone="warning">
                  {message('setup.estimatedSpaceWarning', {
                    size: formatByteSize(plan().downloadEstimate!.bytes),
                    free: formatByteSize(plan().freeBytes),
                  })}
                </ProductNotice>
              </Show>
              <Show when={problem()}><ProductNotice tone="error">{problem()}</ProductNotice></Show>
              <div class="dinkster-actions setup-actions">
                <Show
                  when={setupJobActive(setup.job())}
                  fallback={
                    <>
                      <Show
                        when={
                          hostReady() && !busy() && !setup.page.error() &&
                          (setup.error() || plan().refusal ||
                            (canChange() && graphicsWarning() && repairable()))
                        }
                      >
                        <ProductButton icon={RotateCw} onClick={checkAgain}>{message('setup.retry')}</ProductButton>
                      </Show>
                      <Show when={hostReady() && !busy() && canChange() && !plan().variant && !plan().refusal && cpuChoice()}>
                        {(cpu) => (
                          <ProductButton
                            icon={Cpu}
                            onClick={() => {
                              void setup.refresh({
                                ...destinationQuery(),
                                channel: plan().channel,
                                variant: cpu().variant,
                              })
                            }}
                          >
                            {message('setup.useCpu')}
                          </ProductButton>
                        )}
                      </Show>
                      <Show
                        when={
                          !setup.plan() ||
                          (hostReady() && canChange() && plan().variant != null && !plan().refusal && (setup.planning() || setup.page.error() || canStart()))
                        }
                      >
                        <ProductButton icon={Wrench} intent="add" fill="solid" disabled={!canStart()} onClick={() => { if (canStart()) void setup.start() }}>{message('setup.start')}</ProductButton>
                      </Show>
                    </>
                  }
                >
                  <Show when={!setup.changing() && setup.job()?.state !== 'cancelling'}><ProductButton icon={X} onClick={() => void setup.cancel()}>{message('setup.cancel')}</ProductButton></Show>
                </Show>
              </div>
              <Show when={props.surface === 'editor' && setup.job()?.state !== 'completed'}><p class="dinkster-description">{message('setup.editorNote')}</p></Show>
            </folderChooser.Content>
          </section>
        }
      >
        {null}
      </ProductPageLoad>
      <folderChooser.Dialog />
    </div>
  )
}
