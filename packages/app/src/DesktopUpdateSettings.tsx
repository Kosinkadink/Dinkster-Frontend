import { createEffect, createSignal, For, Show } from 'solid-js'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import Download from 'lucide-solid/icons/download'
import Monitor from 'lucide-solid/icons/monitor'
import { formatByteSize } from '@dinkster/core'
import {
  ProductButton,
  ProductDialog,
  ProductDisclosure,
  ProductErrorBanner,
  ProductList,
  ProductListRow,
  ProductLoading,
  ProductIcon,
  ProductNotice,
  ProductProgress,
  ProductSettingsSection,
  ProductSwitch,
} from '@dinkster/ui'
import { desktopBridge, type DesktopInfo } from './desktop-bridge.js'
import { useAppMessage } from './locale.js'

export function DesktopUpdateSettings(props: {
  readonly info: DesktopInfo | undefined
  readonly installations: string
  readonly revision: number
  readonly pending: boolean
  readonly act: (
    action: () => Promise<void>,
    success?: string,
    failure?: string,
  ) => Promise<void>
  readonly onInfo: (info: DesktopInfo) => void
  readonly onCheck: () => void
}) {
  const bridge = desktopBridge()
  const message = useAppMessage()
  const [review, setReview] = createSignal<NonNullable<DesktopInfo['tools']>>()
  const [dismissed, setDismissed] = createSignal<string>()
  const info = () => props.info
  const update = () => info()?.update
  const tools = () => info()?.tools
  const managerEligible = () =>
    tools()?.ownership === 'owned' && !tools()?.restartBlockedReason
  const busy = () =>
    props.pending ||
    ['checking', 'downloading', 'installing', 'health-required'].includes(
      update()?.state ?? '',
    ) ||
    ['checking', 'downloading', 'installing'].includes(tools()?.state ?? '')
  const restartAvailable = () =>
    bridge?.onUpdateRestart && bridge.replyUpdateRestart
  const warning = () =>
    update()?.lastCheckError || tools()?.lastCheckError
      ? update()?.checkedAt || tools()?.checkedAt
        ? 'updatesHub.offline'
        : 'updatesHub.firstCheckFailed'
      : ['failed', 'blocked', 'health-required'].includes(update()?.state ?? '')
        ? `desktopUpdate.${update()!.state}`
        : ['failed', 'blocked'].includes(tools()?.state ?? '')
          ? `desktopUpdate.tools.${tools()!.state}`
          : undefined
  const warningIdentity = () =>
    `${props.revision}:${warning()}:${update()?.checkedAt}:${tools()?.checkedAt}`
  const progress = () => {
    const offer = update()
    return offer?.downloadedBytes != null &&
      offer.totalBytes &&
      offer.totalBytes > 0
      ? Math.min(1, Math.max(0, offer.downloadedBytes / offer.totalBytes))
      : undefined
  }
  const preferences = [
    {
      id: 'automaticChecks',
      label: 'updatesHub.automaticChecks',
      description: 'updatesHub.checkDescription',
      save: bridge?.setAutomaticChecks,
    },
    {
      id: 'automaticDownload',
      label: 'updatesHub.automaticDownload',
      description: 'updatesHub.downloadDescription',
      save: bridge?.setAutomaticDownload,
    },
    {
      id: 'automaticInstall',
      label: 'desktopUpdate.automatic',
      description: 'desktopUpdate.automaticDescription',
      save: bridge?.setAutomaticInstall,
    },
  ] as const
  createEffect(() => {
    if (
      review() &&
      (!managerEligible() ||
        review()!.offerSha256 !== tools()?.offerSha256 ||
        !['available', 'ready', 'blocked', 'failed'].includes(
          tools()?.state ?? '',
        ))
    )
      setReview(undefined)
  })
  return (
    <>
      <Show when={!bridge}>
        <ProductSettingsSection title={<><ProductIcon icon={Monitor} />{message('updatesHub.host')}</>}>
          <ProductNotice>{message('updatesHub.browserHost')}</ProductNotice>
        </ProductSettingsSection>
      </Show>
      <Show when={bridge?.onInfo && bridge.checkForUpdates}>
        <Show
          when={info()}
          fallback={<ProductLoading label={message('updatesHub.loading')} />}
        >
          <Show when={warning() && dismissed() !== warningIdentity()}>
            <ProductErrorBanner
              onDismiss={() => setDismissed(warningIdentity())}
              action={
                <ProductButton disabled={props.pending} onClick={props.onCheck}>
                  {message('updatesHub.retry')}
                </ProductButton>
              }
            >
              {message(warning()!)}
            </ProductErrorBanner>
          </Show>
          <ProductSettingsSection title={<><ProductIcon icon={Monitor} />{message('updatesHub.computer')}</>}>
            <p class="dinkster-settings-note">{message('updatesHub.computerScope')}</p>
            <ProductList variant="plain" label={message('updatesHub.computer')}>
              <ProductListRow
                title={message('desktopUpdate.installed', {
                  version: info()?.appVersion ?? '',
                })}
                description={
                  <>
                    <Show
                      when={
                        update() &&
                        !['failed', 'blocked', 'health-required'].includes(
                          update()!.state,
                        )
                      }
                    >
                      <span role="status">
                        {message(`desktopUpdate.${update()!.state}`, {
                          version: update()?.version ?? '',
                        })}
                      </span>
                    </Show>
                    <Show
                      when={
                        update()?.state === 'available' &&
                        update()?.totalBytes != null
                      }
                    >
                      <span> {formatByteSize(update()!.totalBytes!)}</span>
                    </Show>
                    <Show when={tools()?.state === 'bundled'}>
                      <span>
                        {' '}
                        {message('updatesHub.bundledManager', {
                          version: tools()?.version ?? '',
                        })}
                      </span>
                    </Show>
                  </>
                }
                action={
                  <>
                    <Show
                      when={
                        update()?.state === 'available' &&
                        update()?.offerSha256 &&
                        bridge?.downloadUpdate
                      }
                    >
                      <ProductButton
                        icon={Download}
                        disabled={busy()}
                        onClick={() => {
                          const offer = update()!.offerSha256!
                          void props.act(() => bridge!.downloadUpdate!(offer))
                        }}
                      >
                        {message('updatesHub.download')}
                      </ProductButton>
                    </Show>
                    <Show
                      when={
                        update()?.state === 'ready' &&
                        bridge?.installUpdate &&
                        restartAvailable()
                      }
                    >
                      <ProductButton
                        disabled={busy()}
                        onClick={() =>
                          void props.act(
                            async () => {},
                            message('updatesHub.savedForLater'),
                          )
                        }
                      >
                        {message('desktopUpdate.later')}
                      </ProductButton>
                      <ProductButton
                        icon={RotateCw}
                        fill="solid"
                        disabled={busy()}
                        onClick={() =>
                          void props.act(() => bridge!.installUpdate!())
                        }
                      >
                        {message('desktopUpdate.restart')}
                      </ProductButton>
                    </Show>
                  </>
                }
              />
            </ProductList>
            <Show when={update()?.state === 'downloading'}>
              <ProductProgress
                label={message('desktopUpdate.downloading')}
                value={progress()}
              />
              <Show when={update()?.downloadedBytes != null}>
                <p class="dinkster-description">
                  {update()?.totalBytes
                    ? message('desktopUpdate.bytes', {
                        done: formatByteSize(update()!.downloadedBytes!),
                        total: formatByteSize(update()!.totalBytes!),
                      })
                    : formatByteSize(update()!.downloadedBytes!)}
                </p>
              </Show>
            </Show>
            <Show when={update()?.releaseNotes}>
              {(notes) => (
                <ProductDisclosure title={message('desktopUpdate.notes')}>
                  <p>{notes()}</p>
                </ProductDisclosure>
              )}
            </Show>
            <Show when={tools()?.state !== 'bundled' && tools()}>
              {(current) => (
                <ProductList
                  variant="plain"
                  label={message('desktopUpdate.tools.title')}
                >
                  <ProductListRow
                    title={message('desktopUpdate.tools.title')}
                    description={
                      <>
                        <Show
                          when={
                            current().ownership === 'owned' &&
                            current().runningVersion
                          }
                        >
                          {(version) => (
                            <span>
                              {message('desktopUpdate.tools.running', {
                                version: version(),
                              })}{' '}
                            </span>
                          )}
                        </Show>
                        <Show when={current().version}>
                          {(version) => (
                            <span>
                              {message('desktopUpdate.tools.offered', {
                                version: version(),
                              })}{' '}
                            </span>
                          )}
                        </Show>
                        <Show
                          when={
                            !['failed', 'blocked'].includes(current().state)
                          }
                        >
                          <span>
                            {current().ownership === 'external'
                              ? message('desktopUpdate.tools.adopted')
                              : current().restartBlockedReason
                                ? message(
                                    update()?.state === 'health-required'
                                      ? 'desktopUpdate.health-required'
                                      : 'desktopUpdate.tools.installedOnly',
                                  )
                                : message(
                                    `desktopUpdate.tools.${current().state}`,
                                  )}
                          </span>
                        </Show>
                      </>
                    }
                    action={
                      <Show
                        when={
                          managerEligible() &&
                          ['available', 'ready', 'blocked'].includes(
                            current().state,
                          ) &&
                          current().offerSha256 &&
                          bridge?.downloadAndRestartToolsUpdate &&
                          restartAvailable()
                        }
                      >
                        <ProductButton
                          disabled={busy()}
                          onClick={() => setReview({ ...current() })}
                        >
                          {message('updatesHub.review')}
                        </ProductButton>
                      </Show>
                    }
                  />
                </ProductList>
              )}
            </Show>
          </ProductSettingsSection>
          <ProductDisclosure title={message('updatesHub.preferences')}>
            <For each={preferences.filter((preference) => preference.save)}>
              {(preference) => (
                <div class="dinkster-setting-row">
                  <div class="dinkster-setting-copy">
                    <label for={`desktop-${preference.id}`}>
                      {message(preference.label)}
                    </label>
                    <p id={`desktop-${preference.id}-description`}>
                      {message(preference.description)}
                    </p>
                  </div>
                  <div class="dinkster-setting-control">
                    <ProductSwitch
                      id={`desktop-${preference.id}`}
                      label={message(preference.label)}
                      aria-describedby={`desktop-${preference.id}-description`}
                      checked={info()?.[preference.id] === true}
                      disabled={!info() || props.pending}
                      onChange={(enabled) =>
                        void props.act(
                          async () => {
                            await preference.save!(enabled)
                            if (info())
                              props.onInfo({
                                ...info()!,
                                [preference.id]: enabled,
                              })
                          },
                          message('updatesHub.preferencesSaved'),
                          'desktopUpdate.automaticFailed',
                        )
                      }
                    />
                  </div>
                </div>
              )}
            </For>
            <p class="dinkster-description">{message('updatesHub.approval')}</p>
          </ProductDisclosure>
          <Show when={review()}>
            {(offer) => (
              <ProductDialog
                size="confirmation"
                title={message('updatesHub.managerReview')}
                dismissLabel={message('updatesHub.cancel')}
                onDismiss={() => setReview(undefined)}
                action={
                  <ProductButton
                    icon={Download}
                    fill="solid"
                    disabled={
                      busy() ||
                      !managerEligible() ||
                      offer().offerSha256 !== tools()?.offerSha256
                    }
                    onClick={() => {
                      const identity = offer().offerSha256!
                      setReview(undefined)
                      void props.act(async () => {
                        try {
                          await bridge!.downloadAndRestartToolsUpdate!(identity)
                        } catch (error) {
                          const latest = (await bridge!.info()) as DesktopInfo
                          props.onInfo(latest)
                          if (
                            !latest.tools?.lastRestartError ||
                            latest.tools.state !== 'blocked'
                          )
                            throw error
                        }
                      })
                    }}
                  >
                    {message('updatesHub.downloadRestart')}
                  </ProductButton>
                }
              >
                <p>
                  {message('updatesHub.managerVersions', {
                    current: offer().runningVersion,
                    version: offer().version ?? '',
                  })}
                </p>
                <Show when={offer().detail}>
                  <p>{offer().detail}</p>
                </Show>
                <Show when={offer().totalBytes != null}>
                  <p>
                    {message('updatesHub.downloadSize', {
                      size: formatByteSize(offer().totalBytes!),
                    })}
                  </p>
                </Show>
                <ProductNotice>
                  {props.installations
                    ? message('updatesHub.managerShared', { names: props.installations })
                    : message('updatesHub.managerScope')}
                </ProductNotice>
              </ProductDialog>
            )}
          </Show>
        </Show>
      </Show>
    </>
  )
}
