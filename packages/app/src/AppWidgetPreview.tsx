import { Show, createEffect, createMemo, onCleanup, onMount } from 'solid-js'
import { canvasPaintTokens, createRegistryPainter, defaultTokens, multilineWidgetHeight, widgetValueText, type LayoutRow } from '@dinkster/canvas'
import type { Json, WidgetRegistry } from '@dinkster/core'
import { appViewWidgetPresentation, type ParamRow } from './app-view-rows.js'
import { Markdown } from './help/Markdown.js'
import { parseMarkdown } from './help/markdownParser.js'

export function AppWidgetPreview(props: {
  readonly row: Extract<ParamRow, { kind: 'live' }>
  readonly registry: WidgetRegistry
  readonly facts?: Readonly<Record<string, Json>>
}) {
  const presentation = () => {
    const resolved = appViewWidgetPresentation(props.row, props.registry)
    if (resolved === undefined) return undefined
    const rows = Number.isFinite(resolved.rows) ? Math.max(1, Math.floor(resolved.rows)) : 1
    return { ...resolved, rows }
  }
  const markdown = createMemo(() => presentation()?.view.id === 'core.markdown'
    ? parseMarkdown(typeof props.row.value === 'string' ? props.row.value : '') : [])
  const compositorName = () => props.row.spec?.options['display_name'] ?? 'Compositor'
  let canvas: HTMLCanvasElement | undefined
  let observer: ResizeObserver | undefined

  const paint = (): void => {
    const element = canvas
    if (element === undefined) return
    const resolved = presentation()
    const spec = props.row.spec
    if (resolved === undefined || spec === undefined) return
    const width = Math.max(1, element.clientWidth || element.parentElement?.clientWidth || canvasPaintTokens.preview.appWidgetFallbackWidth)
    const height = resolved.view.id === 'core.text'
      ? multilineWidgetHeight(resolved.rows, defaultTokens)
      : resolved.rows * defaultTokens.rowHeight
    const dpr = window.devicePixelRatio || 1
    element.style.height = `${height}px`
    element.width = Math.max(1, Math.round(width * dpr))
    element.height = Math.max(1, Math.round(height * dpr))
    const ctx = element.getContext('2d')
    if (ctx === null) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)
    ctx.font = `${defaultTokens.fontSize}px ${defaultTokens.fontFamily}`
    ctx.textBaseline = 'middle'
    ctx.globalAlpha = props.row.item.disabled ? canvasPaintTokens.widget.inactiveOpacity : 1
    const row: Extract<LayoutRow, { kind: 'widget' }> = {
      kind: 'widget',
      y: 0,
      height,
      inset: 0,
      inputId: props.row.entry.inputId,
      valueKey: props.row.valueKey,
      label: props.row.item.spec.displayName ?? props.row.entry.inputId,
      type: props.row.item.spec.type,
      viewId: resolved.view.id,
      rows: resolved.rows,
      spec,
      address: props.row.item.address,
      ...(props.row.editor ? { editor: true, socketless: true } : {}),
      ...(props.row.item.parts === undefined ? {} : { parts: props.row.item.parts }),
      ...(props.row.item.spec.optional ? { optional: true } : {}),
      ...(props.row.item.readOnly ? { readOnly: true } : {}),
      ...(props.row.item.disabled ? { disabled: true } : {}),
      ...(props.row.item.inert ? { inert: true } : {}),
      ...(props.row.item.derivedValue !== undefined ? { derivedValue: props.row.item.derivedValue } : {}),
    }
    createRegistryPainter(props.registry)({
      ctx,
      row,
      value: props.row.value,
      x: 0,
      y: 0,
      width,
      rowHeight: defaultTokens.rowHeight,
      connected: props.row.linked,
      tokens: defaultTokens,
      labelHidden: props.row.label === row.label,
      ...(props.facts === undefined ? {} : { facts: props.facts }),
    })
  }

  createEffect(() => {
    props.row.value
    props.row.label
    props.row.linked
    props.facts
    presentation()
    queueMicrotask(paint)
  })
  onMount(() => {
    if (canvas === undefined) return
    observer = new ResizeObserver(paint)
    observer.observe(canvas)
    paint()
  })
  onCleanup(() => {
    observer?.disconnect()
    canvas = undefined
  })

  return (
    <Show when={presentation()}>
      {(resolved) => (
        <Show when={resolved().view.id === 'core.markdown'} fallback={
          <Show when={resolved().view.id === 'core.compositor'} fallback={
            <canvas
              ref={canvas}
              class="app-view-widget-preview"
              data-testid="app-view-widget-preview"
              data-widget-view={resolved().view.id}
              aria-hidden="true"
            />
          }><p class="app-view-readonly" data-widget-view="core.compositor">
            <Show when={props.row.label !== compositorName()}><span>{String(compositorName())}</span></Show>
            {widgetValueText(props.registry, 'core.compositor', props.row.value ?? null, props.row.spec!)}
          </p></Show>
        }>
          <div class="app-view-markdown" data-widget-view="core.markdown"><Markdown blocks={markdown()} /></div>
        </Show>
      )}
    </Show>
  )
}
