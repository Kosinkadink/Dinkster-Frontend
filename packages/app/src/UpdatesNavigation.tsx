import { createSignal, onCleanup, Show } from 'solid-js'
import CircleArrowUp from 'lucide-solid/icons/circle-arrow-up'
import { ProductButton, ProductWindowAction } from '@dinkster/ui'
import { desktopBridge, type DesktopInfo } from './desktop-bridge.js'
import { useAppMessage } from './locale.js'
import { desktopInstallationUpdates } from './installation-updates.js'
import { useSignal } from './solid-adapter.js'

export function UpdatesNavigation(props: {
  readonly onOpen: () => void
  readonly current?: boolean
  readonly toolbar?: boolean
}) {
  const message = useAppMessage()
  const bridge = desktopBridge()
  const discovery = desktopInstallationUpdates()
  const installationCount = discovery ? useSignal(discovery.available) : () => 0
  const [info, setInfo] = createSignal<DesktopInfo>()
  if (bridge?.onInfo) {
    onCleanup(bridge.onInfo(setInfo))
    void bridge.info().then(
      (value) => {
        if (!info() && (value as DesktopInfo)?.update)
          setInfo(value as DesktopInfo)
      },
      () => {},
    )
  }
  const label = () => {
    const update = info()?.update
    if (update?.state === 'ready') return message('updatesHub.restartReady')
    if (update?.state === 'downloading' && update.totalBytes) return message('updatesHub.downloading', {
      percent: Math.round(Math.min(1, (update.downloadedBytes ?? 0) / update.totalBytes) * 100),
    })
    const tools = info()?.tools
    const count = installationCount() + Number(update?.state === 'available')
      + Number(tools?.ownership === 'owned' && tools.state === 'available')
    return count ? message('updatesHub.available', { count }) : message('updatesHub.title')
  }
  return (
    <Show
      when={props.toolbar}
      fallback={
        <ProductButton
          icon={CircleArrowUp}
          aria-pressed={props.current}
          data-testid="updates-navigation"
          onClick={() => props.onOpen()}
        >
          {label()}
        </ProductButton>
      }
    >
      <ProductWindowAction
        icon={CircleArrowUp}
        showIcon
        label={label()}
        data-testid="updates-navigation"
        onClick={() => props.onOpen()}
      />
    </Show>
  )
}
