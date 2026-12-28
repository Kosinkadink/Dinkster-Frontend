/**
 * Node-badge popover: presentation for the error, subgraph, and deprecation
 * badge branches.
 *
 * The host owns policy: when to open (badge hit-testing in the controller),
 * when to force-close (stale context after document/graph changes), and what
 * the action buttons DO (graph navigation and execution-log access).
 * This component owns the rendered content, focus-on-mount, and focus-scoped
 * closure; content data arrives through resolver props (host wrappers over
 * the framework-free badge-info.ts helpers), resolved lazily at render.
 */

import { ProductScrollbar, productGeometry } from '@dinkster/ui'
import { createSignal, For, Show } from 'solid-js'
import type { BadgeRect, NodeBadge, SceneNode, Viewport } from '@dinkster/canvas'
import Check from 'lucide-solid/icons/check'
import { replacementGuidance, type DeprecationBadgeInfo, type SubgraphBadgeInfo } from './badge-info.js'
import type { NodeProblemKind } from './problem-display.js'
import { ProductEmptyState } from './ProductSurfaces.js'
import { ProductButton } from './ProductControls.js'
import { useAppMessage } from './locale.js'

/** Where and on what the popover opened; anchored in canvas-pane CSS px. */
export interface BadgeAnchor {
  readonly x: number
  readonly y: number
  readonly priceAnchor?: { above: number; right: number; left: number; below: number } | undefined
  readonly nodeId: string
  readonly badge: NodeBadge
}

export function badgePosition(rect: BadgeRect, vp: Viewport, node?: SceneNode) {
  return {
    x: rect.x * vp.scale + vp.x,
    y: (rect.y + rect.height) * vp.scale + vp.y + 6,
    priceAnchor: node ? {
      above: rect.y * vp.scale + vp.y - 6,
      right: (node.x + node.layout.width) * vp.scale + vp.x + 6,
      left: node.x * vp.scale + vp.x - 6,
      below: (node.y + node.layout.height) * vp.scale + vp.y + 6,
    } : undefined,
  }
}

export function BadgePopover(props: {
  anchor: BadgeAnchor
  problems: (nodeId: string, kind: NodeProblemKind) => readonly string[]
  subgraphInfo: (nodeId: string) => SubgraphBadgeInfo | undefined
  deprecationInfo: (nodeId: string) => DeprecationBadgeInfo | undefined
  onOpenSubgraph: (nodeId: string) => void
  onApplyReplacement?: (nodeId: string) => void
  onClose: () => void
}) {
  const message = useAppMessage()
  const [position, setPosition] = createSignal({ x: props.anchor.x, y: props.anchor.y })
  const place = (el: HTMLElement) => {
    const { badge, priceAnchor, x } = props.anchor
    const pane = el.offsetParent
    if (badge.price && priceAnchor && pane) {
      const toolbar = parseFloat(getComputedStyle(el).getPropertyValue('--canvas-toolbar-bottom')) || 0
      const { width, height } = el.getBoundingClientRect()
      const aligned = Math.max(0, Math.min(x, pane.clientWidth - width))
      const top = priceAnchor.above - height
      const side = priceAnchor.right + width <= pane.clientWidth ? priceAnchor.right : priceAnchor.left - width
      if (top >= toolbar) setPosition({ x: aligned, y: top })
      else setPosition({
        x: side >= 0 ? side : aligned,
        y: Math.max(toolbar, Math.min(side >= 0 ? priceAnchor.above : priceAnchor.below, pane.clientHeight - height)),
      })
    }
    el.focus()
  }
  return (
    <div
      class="badge-popover"
      data-testid="badge-popover"
      data-badge={props.anchor.badge.id}
      tabindex="-1"
      role={props.anchor.badge.price ? 'dialog' : undefined}
      aria-label={props.anchor.badge.price ? message('canvas.price.estimate') : undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !props.anchor.badge.price) return
        event.preventDefault()
        event.stopPropagation()
        props.onClose()
      }}
      ref={(el) => queueMicrotask(() => place(el))}
      use:productGeometry={{ left: `${position().x}px`, top: `${position().y}px` }}
      onFocusOut={(e) => {
        // Stay open while focus moves within the popover (buttons).
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) props.onClose()
      }}
    >
      <Show when={props.anchor.badge.price}>
        {(price) => <>
          <div class="badge-popover-title">{message('canvas.price.estimate')}</div>
          <p class="badge-popover-line">{price().exact}</p>
        </>}
      </Show>
      <Show when={props.anchor.badge.id.startsWith('core.problem.')}>
        {(() => {
          const kind = props.anchor.badge.id.slice('core.problem.'.length) as NodeProblemKind
          return <>
            <div class="badge-popover-title">{message(kind === 'error' ? 'badge.errorsForNode' : 'badge.warningsForNode', { node: props.anchor.nodeId })}</div>
            <For each={props.problems(props.anchor.nodeId, kind)} fallback={<ProductEmptyState title={message('badge.noDetails')} />}>
              {(message) => <p class="badge-popover-line badge-problem" data-testid="badge-problem-detail">{message}</p>}
            </For>
          </>
        })()}
      </Show>
      <Show when={props.anchor.badge.id === 'core.subgraph'}>
        <Show when={props.subgraphInfo(props.anchor.nodeId)} fallback={<ProductEmptyState title={message('badge.definitionMissing')} />}>
          {(info) => (
            <>
              <div class="badge-popover-title">{message('badge.subgraph.title', { name: info().name })}</div>
              <p class="badge-popover-line">
                {message(info().nodeCount === 1 ? 'badge.subgraph.oneNode' : 'badge.subgraph.nodes', { count: info().nodeCount })}
              </p>
              <ProductButton size="compact"
                data-testid="badge-open-subgraph"
                // mousedown, not click: fires before the popover blurs.
                onMouseDown={(e) => {
                  e.preventDefault()
                  props.onOpenSubgraph(props.anchor.nodeId)
                }}
              >
                {message('canvas.hover.toolbox.open')}
              </ProductButton>
            </>
          )}
        </Show>
      </Show>
      <Show when={props.anchor.badge.id === 'core.deprecated' || props.anchor.badge.id === 'core.conversionReview'}>
        <Show when={props.deprecationInfo(props.anchor.nodeId)} fallback={<ProductEmptyState title={message('badge.nodeMissing')} />}>
          {(info) => (
            <>
              <div class="badge-popover-title">{info().name}</div>
              <Show when={props.anchor.badge.id === 'core.deprecated' && !info().unresolved}>
                <p class="badge-popover-line">{message('conversion.retiring')}</p>
              </Show>
              <Show when={props.anchor.badge.id === 'core.deprecated' && !info().unresolved && info().deprecation}>
                {(dep) => (
                  <p class="badge-popover-line" data-testid="badge-deprecation-message">
                    {dep().message}
                    {dep().since ? message('badge.since', { since: dep().since! }) : ''}
                  </p>
                )}
              </Show>
              <Show when={info().item?.status !== 'cycle' && info().item}>{(item) => (
                <>
                  <Show when={item().hops.length > 0}>
                    <p class="badge-popover-line" data-testid="badge-replace-target">
                      {message('conversion.target', { name: info().targetName! })}
                    </p>
                  </Show>
                  <For each={item().hops}>{(hop) => (
                    <Show when={hop.rule.note}>{(note) => <p class="badge-popover-line">{note()}</p>}</Show>
                  )}</For>
                  <For each={item().diagnostics}>{(entry) => <p class="badge-popover-line">{entry.message}</p>}</For>
                  <Show when={item().hops.length > 0 && props.onApplyReplacement}>
                    <ProductButton icon={Check} size="compact" data-testid="badge-apply-replacement"
                      onClick={() => props.onApplyReplacement?.(props.anchor.nodeId)}>
                      {message('conversion.convert')}
                    </ProductButton>
                  </Show>
                </>
              )}</Show>
              <Show when={props.anchor.badge.id === 'core.deprecated'}>
                <p class="badge-popover-line" data-testid="badge-replace-pointer">
                  {replacementGuidance(info(), message)}
                </p>
              </Show>
            </>
          )}
        </Show>
      </Show>
      <ProductScrollbar inside />
    </div>
  )
}
