import { onMount, type JSX } from 'solid-js'
import ChevronLeft from 'lucide-solid/icons/chevron-left'
import { ProductIconButton } from '@dinkster/ui'
import { useAppMessage } from './locale.js'

/**
 * A page a panel opened in place of its first page. The panel's header keeps
 * the panel's name; the page draws one line under it, a back arrow button and
 * the page's name, then its content. Escape anywhere in the page goes back
 * one level, unless a control inside used it first (menus, choices, inline
 * editors). A page inside a page is another PanelPage whose `from` names the
 * page it returns to.
 */
export function PanelPage(props: {
  readonly title: string
  /** Where the arrow goes back to: the panel's name, or the page above. */
  readonly from: string
  readonly onBack: () => void
  readonly children: JSX.Element
}) {
  const message = useAppMessage()
  let root!: HTMLDivElement
  let title!: HTMLHeadingElement
  // Focus starts on the page (unless the page took it itself), so Escape and
  // Tab work at once instead of from a control the page replaced.
  onMount(() => queueMicrotask(() => { if (root.isConnected && !root.contains(document.activeElement)) title.focus() }))
  return (
    <div ref={root} class="panel-page" onKeyDown={(event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      props.onBack()
    }}>
      <div class="panel-page-line">
        <ProductIconButton icon={ChevronLeft} fill="outline" label={message('shell.panel.backTo', { panel: props.from })} onClick={() => props.onBack()} />
        <h2 ref={title} class="dinkster-heading panel-page-title" tabindex="-1">{props.title}</h2>
      </div>
      {props.children}
    </div>
  )
}
