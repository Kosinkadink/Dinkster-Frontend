import { createEffect, createSignal, onCleanup, Show } from 'solid-js'
import { Portal } from 'solid-js/web'
import type { CommandInvocation, CommandOutcome } from '@dinkster/core'
import type { AppState, Tab } from './app-state.js'
import type { ParamRow } from './app-view-rows.js'
import { AppWidgetPreview } from './AppWidgetPreview.js'
import { ProductButton } from './ProductControls.js'
import { WidgetEditor, type WidgetEditorState } from './WidgetEditor.js'
import { useSignal } from './solid-adapter.js'
import { useAppMessage } from './locale.js'

export const exposedModalEditor = (kind: string | undefined): boolean =>
  kind === 'PAINTER' || kind === 'BOUNDING_BOX' || kind === 'VIDEO_EDIT'

export interface ExposedWidgetEditorSession {
  readonly tab: Tab
  readonly current: () => boolean
  readonly dispatchEdit?: (invocation: CommandInvocation) => CommandOutcome | Promise<CommandOutcome>
}

export function ExposedWidgetEditorField(props: {
  readonly app: AppState
  readonly row: Extract<ParamRow, { kind: 'live' }>
  readonly labelId: string
  readonly open: () => ExposedWidgetEditorSession
}) {
  const message = useAppMessage()
  let button!: HTMLButtonElement
  let layer!: HTMLDivElement
  let live = true
  let clickAway: (() => unknown) | undefined
  const tick = useSignal(props.app.backendsTick)
  const [opened, setOpened] = createSignal<ReturnType<typeof props.open> & { readonly ed: WidgetEditorState }>()
  onCleanup(() => { live = false })
  const close = () => {
    setOpened(undefined)
    queueMicrotask(() => { if (live && button.isConnected) button.focus() })
  }
  createEffect(() => {
    tick()
    const owner = opened()
    if (owner === undefined) return
    if (!owner.current()) { close(); return }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); clickAway?.() }
    }
    const outside = (event: PointerEvent) => {
      if (!layer.contains(event.target as Node) && !button.contains(event.target as Node)) clickAway?.()
    }
    document.addEventListener('keydown', key)
    document.addEventListener('pointerdown', outside, true)
    onCleanup(() => {
      document.removeEventListener('keydown', key)
      document.removeEventListener('pointerdown', outside, true)
    })
  })
  return <>
    <ProductButton ref={button} class="app-view-widget-action" type="button" aria-label={message('choiceList.editLabel', { label: props.row.label })}
      aria-describedby={props.labelId}
      aria-haspopup="dialog" aria-expanded={opened() !== undefined} data-testid="exposed-widget-editor"
      onClick={() => {
        if (opened()) { clickAway?.(); return }
        const owner = props.open()
        if (!owner.current()) return
        const row = props.row
        const rect = button.getBoundingClientRect()
        setOpened({ ...owner, ed: {
          tab: owner.tab, graphId: row.entry.graphId, label: row.label,
          target: { kind: 'input', nodeId: row.entry.nodeId, valueKey: row.valueKey,
            ...(row.item.parts === undefined ? {} : { parts: row.item.parts }),
            ...(row.item.materialize === undefined ? {} : { materialize: row.item.materialize }) },
          spec: row.spec, declaredType: row.item.spec.type, initial: row.value, multiline: false,
          rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
        } })
      }}>
      <AppWidgetPreview row={props.row} registry={props.app.widgetRegistry} />
    </ProductButton>
    <Show when={opened()} keyed>{(owner) => <Portal>
      <div ref={layer} class="dinkster-root palette-layer widget-popover-layer"
        onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
        <WidgetEditor app={props.app} ed={owner.ed} viewport={() => ({ x: 0, y: 0, scale: 1 })}
          dispatchEdit={(invocation) => {
            if (!live || !owner.current()) return { ok: false, diagnostics: [] }
            return owner.dispatchEdit?.(invocation) ?? props.app.dispatchEditTo(owner.tab, invocation)
          }} bindClickAway={(handler) => { clickAway = handler }} onClose={close} />
      </div>
    </Portal>}</Show>
  </>
}
