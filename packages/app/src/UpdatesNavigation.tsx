import { createSignal, onCleanup, Show } from 'solid-js'
import CircleArrowUp from 'lucide-solid/icons/circle-arrow-up'
import { ProductButton, ProductWindowAction } from '@dinkster/ui'
import { desktopBridge, type DesktopInfo } from './desktop-bridge.js'
import { useAppMessage } from './locale.js'

export function UpdatesNavigation(props: {
  readonly onOpen: () => void
  readonly current?: boolean
  readonly toolbar?: boolean
}) {
  const message = useAppMessage()
  const bridge = desktopBridge()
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
  const label = () =>
    info()?.update.state === 'ready'
      ? message('updatesHub.restartReady')
      : message('updatesHub.title')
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
        label={label()}
        data-testid="updates-navigation"
        onClick={() => props.onOpen()}
      />
    </Show>
  )
}
