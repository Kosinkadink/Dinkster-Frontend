import { ProductScrollbar } from '@dinkster/ui'
import { canvasPaintTokens } from '@dinkster/canvas'
import { Check, X } from 'lucide-solid'
import { boundingBoxKind, type BoundingBox } from '@dinkster/widgets'
import { defaultRenditionOf } from '@dinkster/client'
import { asNodeId, asPortId, occurrenceWalker } from '@dinkster/core'
import { createEffect, createSignal, For, onCleanup, onMount, Show, type Component } from 'solid-js'
import { producerValue } from '../in-node-editor-source.js'
import { ProductButton, ProductTextInput } from '../ProductControls.js'
import { ProductActionFooter, ProductField, ProductNotice, productFieldIds } from '../ProductForm.js'
import { useAppMessage } from '../locale.js'
import { editorPlace, partRow, WidgetEditorController, type WidgetEditorImplementationProps, type WidgetEditorProps } from '../WidgetEditorController.js'

const fields = ['x', 'y', 'width', 'height'] as const

const BoundingBoxImplementation: Component<WidgetEditorImplementationProps> = (props) => {
  const ed = props.editor.ed
  const message = useAppMessage()
  const initial = boundingBoxKind.valueSchema.validate(ed.initial) ? ed.initial : boundingBoxKind.defaultValue(ed.spec!)
  const [draft, setDraft] = createSignal<Record<keyof BoundingBox, string>>({
    x: String(initial.x), y: String(initial.y), width: String(initial.width), height: String(initial.height),
  })
  const box = (): BoundingBox => ({ x: Number(draft().x), y: Number(draft().y), width: Number(draft().width), height: Number(draft().height) })
  const valid = (): boolean => {
    return fields.every((field) => draft()[field].trim() !== '') && boundingBoxKind.validate(box(), ed.spec!).length === 0
  }
  const [preview, setPreview] = createSignal<ImageBitmap>()
  const [loading, setLoading] = createSignal(false)
  const abort = new AbortController()
  const revision = ed.tab.store.revision
  let canvas!: HTMLCanvasElement
  onCleanup(() => { abort.abort(); preview()?.close() })
  onMount(() => {
    void (async () => {
      const target = ed.target
      if (target.kind !== 'input') return
      const app = props.editor.app
      const at = editorPlace(ed, target)
      const resolve = app.registryForTab(ed.tab)?.resolve
      const imageRow = partRow(target, 'image')
      const source = resolve === undefined || imageRow === undefined ? undefined
        : occurrenceWalker(ed.tab.store.doc, resolve).sourceOf({ ...at, endpoint: { node: asNodeId(at.nodeId), tap: asPortId(imageRow) } })
      const producer = source?.kind === 'producer' ? producerValue(app, ed.tab, source, at, abort.signal) : undefined
      if (producer === undefined) return
      const { values, query } = producer
      const current = () => producer.current() && ed.tab.store.revision === revision
      setLoading(true)
      const peek = await values.peek(query, { signal: abort.signal })
      if (!peek.available || peek.descriptor.typeId !== 'IMAGE' || !current()) return
      const rendition = defaultRenditionOf(peek.renditions.filter((entry) => entry.mime === 'image/png'))
      if (!rendition) return
      await values.read(query, peek.descriptor, async () => {
        const result = await values.rendition(query, rendition.kind, { signal: abort.signal, descriptor: peek.descriptor,
          ...(rendition.parameters?.includes('batch') ? { batch: 0 } : {}),
          ...(rendition.version === undefined ? {} : { rendererVersion: rendition.version }) })
        if (!result.available || result.mime !== 'image/png' || result.bytes.byteLength > 64 * 1024 * 1024 || !current()) return
        const bitmap = await createImageBitmap(new Blob([result.bytes], { type: result.mime }))
        if (!current() || bitmap.width < 1 || bitmap.height < 1 || bitmap.width > 4096 || bitmap.height > 4096) { bitmap.close(); return }
        try {
          await values.read(query, peek.descriptor, async () => {
            if (!current()) return
            canvas.width = bitmap.width; canvas.height = bitmap.height
            setPreview(bitmap)
          })
        } finally { if (preview() !== bitmap) bitmap.close() }
      })
    })().catch(() => {}).finally(() => { if (!abort.signal.aborted) setLoading(false) })
  })
  createEffect(() => {
    const image = preview()
    const region = box()
    if (!image) return
    const context = canvas?.getContext('2d')
    if (!context) return
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0)
    if (!valid()) return
    const x = Math.min(region.x, image.width - 1)
    const y = Math.min(region.y, image.height - 1)
    const width = Math.min(region.width, image.width - x)
    const height = Math.min(region.height, image.height - y)
    context.fillStyle = canvasPaintTokens.editor.boundingBox.outsideColor
    context.beginPath()
    context.rect(0, 0, image.width, image.height)
    context.rect(x, y, width, height)
    context.fill('evenodd')
    context.strokeStyle = canvasPaintTokens.editor.boundingBox.strokeColor
    context.lineWidth = Math.max(canvasPaintTokens.editor.boundingBox.strokeMinWidth, image.width / canvasPaintTokens.editor.boundingBox.strokeImageScale)
    context.strokeRect(x, y, width, height)
  })
  const commit = (): void => { if (valid()) void props.commitValue(box()) }
  props.editor.bindClickAway?.(props.close)
  onCleanup(() => { props.editor.bindClickAway?.(undefined) })

  return <div ref={props.bindPopover} class="widget-editor floating-surface widget-editor-popover" data-testid="bounding-box-editor" data-editor-surface="popover" role="dialog" aria-label={message('boundingBoxWidget.title')}>
    <props.header />
    <canvas ref={canvas} class="bounding-box-preview" classList={{ 'is-ready': preview() !== undefined }} role="img" aria-label={message('boundingBoxWidget.preview')} />
    <Show when={!preview()}><ProductNotice tone="info">{loading() ? message('boundingBoxWidget.loading') : message('boundingBoxWidget.sourceUnavailable')}</ProductNotice></Show>
    <For each={fields}>{(field) => {
      const id = `bounding-box-${field}`
      return <ProductField controlId={id} label={message(`boundingBoxWidget.${field}`)} layout="compact">
        <ProductTextInput id={id} aria-labelledby={productFieldIds(id).label} value={draft()[field]} inputmode="numeric" disabled={props.commitPending()}
          ref={(element) => { if (field === 'x') queueMicrotask(() => { if (element.isConnected) { element.focus(); element.select() } }) }}
          onInput={(event) => { const value = event.currentTarget.value; setDraft((previous) => ({ ...previous, [field]: value })) }} />
      </ProductField>
    }}</For>
    <Show when={!valid()}><ProductNotice tone="error">{message('boundingBoxWidget.invalid')}</ProductNotice></Show>
    <ProductActionFooter>
      <ProductButton icon={X} type="button" onClick={props.close}>{message('common.cancel')}</ProductButton>
      <ProductButton icon={Check} type="button" variant="primary" disabled={!valid() || props.commitPending()} onClick={commit}>{message('boundingBoxWidget.apply')}</ProductButton>
    </ProductActionFooter>
    <ProductScrollbar inside />
  </div>
}

export const BoundingBoxWidgetEditor: Component<WidgetEditorProps> = (props) => (
  <WidgetEditorController {...props} implementation={BoundingBoxImplementation} />
)
