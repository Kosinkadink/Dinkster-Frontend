import { createSignal, onCleanup, Show, type JSX } from 'solid-js'
import RefreshCw from 'lucide-solid/icons/refresh-cw'
import CircleArrowUp from 'lucide-solid/icons/circle-arrow-up'
import { activeLocale } from '@dinkster/core'
import {
  ProductButton,
  ProductErrorBanner,
  ProductProjectHeader,
  ProductProjectsView,
  ProductToast,
} from '@dinkster/ui'
import { desktopBridge, type DesktopInfo } from './desktop-bridge.js'
import { DesktopUpdateSettings } from './DesktopUpdateSettings.js'
import { useAppMessage } from './locale.js'
import { useSignal } from './solid-adapter.js'
import { dataChanged } from './data-invalidation.js'
import { desktopInstallationUpdates } from './installation-updates.js'

export function UpdatesView(props: {
  readonly installations: (
    refreshRevision: () => number,
    onInventory: (names: readonly string[]) => void,
  ) => JSX.Element
}) {
  const message = useAppMessage()
  const locale = useSignal(activeLocale)
  const bridge = desktopBridge()
  const [info, setInfo] = createSignal<DesktopInfo>()
  const [pending, setPending] = createSignal(false)
  const [failure, setFailure] = createSignal<{
    key: string
    retry: () => void
  }>()
  const [toast, setToast] = createSignal<{ message: string }>()
  const [revision, setRevision] = createSignal(0)
  const [names, setNames] = createSignal<readonly string[]>([])
  let initialInfo: Promise<void> | undefined
  if (bridge?.onInfo) {
    onCleanup(bridge.onInfo(setInfo))
    initialInfo = bridge.info().then(
      (value) => {
        if (!info() && (value as DesktopInfo)?.update)
          setInfo(value as DesktopInfo)
      },
      () => {
        setFailure({
          key: 'desktopUpdate.failed',
          retry: () => {
            void check()
          },
        })
      },
    )
  }
  const act = async (
    action: () => Promise<void>,
    success?: string,
    failureKey = 'updatesHub.actionFailed',
  ) => {
    if (pending()) return
    setPending(true)
    setToast(undefined)
    try {
      await action()
      setFailure(undefined)
      if (success) setToast({ message: success })
    } catch {
      setFailure({
        key: failureKey,
        retry: () => {
          void act(action, success, failureKey)
        },
      })
    } finally {
      setPending(false)
    }
  }
  const check = () =>
    act(async () => {
      if (bridge) dataChanged('', 'installation-facts', 'installation-update')
      const installationCheck = desktopInstallationUpdates()?.check()
      setRevision((value) => value + 1)
      if (!info() && bridge) {
        await initialInfo
        if (!info()) {
          const latest = (await bridge.info()) as DesktopInfo
          if (!info() && latest?.update) setInfo(latest)
        }
      }
      const tools = info()?.tools
      const checkManager =
        tools?.ownership === 'owned' && !tools.restartBlockedReason
      const results = await Promise.allSettled([
        installationCheck,
        bridge?.checkForUpdates?.(),
        checkManager && bridge?.checkForToolsUpdates?.(),
      ])
      if (bridge) {
        const latest = (await bridge.info()) as DesktopInfo
        if (latest?.update) {
          setInfo(latest)
          if (
            latest.update.lastCheckError ||
            latest.tools?.lastCheckError ||
            latest.update.state === 'failed' ||
            latest.tools?.state === 'failed'
          )
            return
          for (const result of results)
            if (result.status === 'rejected') throw result.reason
          if (checkManager) setToast({ message: message('updatesHub.checked') })
        }
      }
    })
  const checked = () => {
    const at = [info()?.update.checkedAt, info()?.tools?.checkedAt]
      .filter(
        (value): value is string =>
          value !== undefined && Number.isFinite(Date.parse(value)),
      )
      .sort()[0]
    return at && Number.isFinite(Date.parse(at))
      ? message('updatesHub.lastChecked', {
          time: new Intl.DateTimeFormat(locale().tag, {
            dateStyle: 'medium',
            timeStyle: 'short',
          }).format(new Date(at)),
        })
      : message('updatesHub.notChecked')
  }
  return (
    <ProductProjectsView>
      <ProductProjectHeader
        title={message('updatesHub.title')}
        icon={CircleArrowUp}
        subtitle={message('updatesHub.scope')}
        detail={bridge ? checked() : undefined}
        actions={
          <ProductButton
            icon={RefreshCw}
            pending={pending()}
            onClick={() => void check()}
          >
            {message('desktopUpdate.check')}
          </ProductButton>
        }
      />
      <Show when={failure()}>
        {(problem) => (
          <ProductErrorBanner
            onDismiss={() => setFailure(undefined)}
            action={
              <ProductButton
                disabled={pending()}
                onClick={() => problem().retry()}
              >
                {message('updatesHub.retry')}
              </ProductButton>
            }
          >
            {message(problem().key)}
          </ProductErrorBanner>
        )}
      </Show>
      <DesktopUpdateSettings
        info={info()}
        installations={new Intl.ListFormat(locale().tag).format(names())}
        revision={revision()}
        pending={pending()}
        act={act}
        onInfo={setInfo}
        onCheck={() => {
          void check()
        }}
      />
      {props.installations(revision, setNames)}
      <ProductToast
        notification={toast()}
        onDismiss={() => setToast(undefined)}
      />
    </ProductProjectsView>
  )
}
