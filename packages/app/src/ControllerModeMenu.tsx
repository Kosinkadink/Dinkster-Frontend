import { For, Show } from 'solid-js'
import Check from 'lucide-solid/icons/check'
import { CanvasSeedModeIcon, ProductScrollbar } from '@dinkster/ui'
import type { ControllerMode, Diagnostic } from '@dinkster/core'
import { COLON_SPACE } from '@dinkster/core/display-tokens'
import { ProductButton } from './ProductControls.js'
import { Icon } from './Icon.js'
import { ProductNotice } from './ProductForm.js'
import { useAppMessage } from './locale.js'

/** Shared canvas/card after-run menu; the caller owns placement and dispatch. */
export function ControllerModeMenu(props: {
  readonly ref?: (element: HTMLDivElement) => void
  readonly mode: ControllerMode
  readonly trigger: 'after_generate' | 'after_refresh'
  readonly choice: boolean
  readonly pending?: boolean
  readonly refusal?: Diagnostic | undefined
  readonly onMode: (mode: ControllerMode) => void
}) {
  const message = useAppMessage()
  return <div ref={props.ref} class="dinkster-menu seed-controller-menu" data-testid="seed-controller-menu"
    role="menu" aria-busy={props.pending}>
    <div class="dinkster-menu-note">{message(props.trigger === 'after_refresh' ? 'controller.afterRefresh' : 'product.fieldAfterRun')}</div>
    <For each={[
      { mode: 'fixed' as const, label: message('canvas.hover.controller.fixed') },
      { mode: 'increment' as const, label: message(props.choice ? 'controller.next' : 'canvas.hover.controller.increment') },
      { mode: 'decrement' as const, label: message(props.choice ? 'controller.previous' : 'canvas.hover.controller.decrement') },
      { mode: 'randomize' as const, label: message('canvas.hover.controller.randomize') },
    ]}>{(option) => <ProductButton variant="ghost" type="button" role="menuitemradio"
      aria-checked={props.mode === option.mode} class="dinkster-menu-item seed-controller-option"
      data-testid={`seed-controller-${option.mode}`} disabled={props.pending} onClick={() => props.onMode(option.mode)}>
      <CanvasSeedModeIcon mode={option.mode} choice={props.choice} />
      <span class="dinkster-menu-item-label">{option.label}</span>
      <Show when={props.mode === option.mode}><span class="seed-controller-check"><Icon icon={Check} /></span></Show>
    </ProductButton>}</For>
    <Show when={props.refusal} keyed>{(refusal) => <ProductNotice tone="error" testId="controller-refusal">
      <strong>{refusal.code}</strong>{COLON_SPACE}{refusal.message}
    </ProductNotice>}</Show>
    <ProductScrollbar inside />
  </div>
}
