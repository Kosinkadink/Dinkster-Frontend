import { createSignal, Show } from 'solid-js'
import { render } from 'solid-js/web'
import {
  attachDomTooltips,
  ProductTooltip,
  ProductWindowChrome,
  ProductWindowIdentity,
  TooltipController,
  type DomTooltipTarget,
} from '@dinkster/ui'

export interface DesktopChromeOptions {
  readonly title: string
  readonly platform: 'darwin' | 'win32' | 'linux'
  readonly theme: 'dark' | 'light'
  readonly qa?: boolean
  readonly development?: boolean
  /** Full screen hides the window buttons, so the bar reserves no room for them. */
  readonly fullScreen?: boolean
}

let dispose: (() => void) | undefined

/** DOM-only chrome adaptation; the host retains navigation and native controls. */
export function install(options: DesktopChromeOptions): void {
  dispose?.()
  let bar: HTMLElement | undefined
  let mounted: HTMLDivElement | undefined
  let clear: (() => void) | undefined
  const [service, setService] = createSignal<'qa' | 'custom'>()
  function reconcile(): void {
    const existing = document.querySelector<HTMLElement>(
      '.dinkster-window-toolbar-host, .topbar, .dinkster-topbar, body > header',
    )
    const kind = existing?.dataset.serviceKind
    setService(kind === 'qa' || kind === 'custom' ? kind : undefined)
    if (
      bar?.isConnected &&
      mounted?.isConnected &&
      (existing === bar || !existing)
    )
      return
    clear?.()
    const mount = document.createElement('div')
    mounted = mount
    if (existing) {
      mount.className = 'dinkster-window-identity-host'
      ;(existing.querySelector('.dinkster-window-toolbar') ?? existing).append(
        mount,
      )
    } else {
      mount.className = 'dinkster-window-fallback'
      mount.dataset.theme = options.theme
      document.body.prepend(mount)
    }
    const tooltips = new TooltipController()
    const [tooltip, setTooltip] = createSignal(tooltips.visible)
    tooltips.register({
      id: 'desktop.identity',
      resolve(target) {
        const dom = target as Partial<DomTooltipTarget>
        return dom.kind === 'dom' && dom.label
          ? { lines: [dom.label] }
          : undefined
      },
    })
    const unsubscribe = tooltips.subscribe(() => setTooltip(tooltips.visible))
    const unmount = render(
      () => (
        <>
          {existing ? (
            <ProductWindowIdentity
              qa={options.qa ?? false}
              development={options.development ?? false}
              service={service()}
            />
          ) : (
            <ProductWindowChrome {...options} />
          )}
          <Show when={tooltip()}>
            {(tip) => <ProductTooltip tip={tip()} label="Context help" />}
          </Show>
        </>
      ),
      mount,
    )
    bar = existing ?? mount.querySelector('header')!
    const detach = attachDomTooltips(mount, tooltips)
    const current = bar
    const previous = {
      desktopChrome: current.getAttribute('data-desktop-chrome'),
      platform: current.getAttribute('data-platform'),
      theme: current.getAttribute('data-theme'),
      fullScreen: current.getAttribute('data-full-screen'),
    }
    current.dataset.desktopChrome = ''
    current.dataset.platform = options.platform
    current.dataset.theme = options.theme
    if (options.fullScreen) current.dataset.fullScreen = ''
    else delete current.dataset.fullScreen
    clear = () => {
      detach()
      unsubscribe()
      tooltips.hide()
      unmount()
      mount.remove()
      for (const [name, value] of Object.entries(previous)) {
        if (value === null) delete current.dataset[name]
        else current.dataset[name] = value
      }
    }
  }
  reconcile()
  const observer = new MutationObserver(reconcile)
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-service-kind'],
  })
  dispose = () => {
    observer.disconnect()
    clear?.()
  }
}
