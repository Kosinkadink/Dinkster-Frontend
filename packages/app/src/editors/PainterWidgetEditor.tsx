import { canvasPaintTokens } from '@dinkster/canvas'
import { Check, CircleX, Eraser, Images, X } from 'lucide-solid'
import { defaultRenditionOf, UploadRefusal, uploadAdmission } from '@dinkster/client'
import { asNodeId, asPortId, buildRerouteIndex, isAssetRefValue, occurrenceWalker, portRefKey, type CompanionSource } from '@dinkster/core'
import { ProductColorInput, ProductScrollbar } from '@dinkster/ui'
import { createEffect, createMemo, createSignal, onCleanup, onMount, Show, type Component } from 'solid-js'
import { viewInstancePath } from '../app-state.js'
import { liveExactnessFor } from '../companion-display.js'
import { ProductButton, ProductFileInput } from '../ProductControls.js'
import { ProductActionFooter, ProductField, ProductNotice } from '../ProductForm.js'
import { ProductNumberInput } from '@dinkster/ui'
import { useAppMessage } from '../locale.js'
import { AppFailureError, failureMessage } from '../request-failure.js'
import { activeProjectId } from '../projects.js'
import { useSignal } from '../solid-adapter.js'
import { UploadDestination } from '../UploadDestination.js'
import { readUploadDestination, saveUploadDestination } from '../upload-destination.js'
import { producerValue } from '../in-node-editor-source.js'
import { useAsset } from '../asset-view.js'
import { editorPlace, partRow, WidgetEditorController, type WidgetEditorImplementationProps, type WidgetEditorProps } from '../WidgetEditorController.js'

const PainterImplementation: Component<WidgetEditorImplementationProps> = (props) => {
  const message = useAppMessage()
  const ed = props.editor.ed
  const backend = props.editor.app.backendForTab(ed.tab)
  const backends = useSignal(props.editor.app.backends)
  // Apply saves the painting as a byte upload, so it follows the engine's live upload admission.
  const uploadLimits = backend.protocol === 'dinkster' ? useSignal(backend.connection.uploadLimits) : () => false as const
  const uploads = (): boolean => uploadAdmission(uploadLimits(), 'media/image').uploads
  const project = activeProjectId()
  const [destination, setDestination] = createSignal(readUploadDestination(String(backend.id), project))
  const [destinationAvailable, setDestinationAvailable] = createSignal(false)
  const target = ed.target
  const graphId = target.kind === 'input' ? target.familyOwner?.graphId ?? ed.graphId : ed.graphId
  const graph = ed.tab.store.doc.graphs[graphId]
  const node = target.kind === 'input'
    ? graph?.nodes[target.familyOwner?.nodeId ?? target.nodeId]
    : undefined
  // The rows the painter reads, by the part names its widget declares.
  const rowOf = (part: string): string | undefined => partRow(target, part)
  const dimension = (part: string): number => {
    const row = rowOf(part)
    const value = (row === undefined ? undefined : node?.values[row]) ?? canvasPaintTokens.editor.painter.defaultDimension
    return typeof value === 'number' && Number.isSafeInteger(value) && 64 <= value && 4096 >= value ? value : canvasPaintTokens.editor.painter.defaultDimension
  }
  let width = dimension('width')
  let height = dimension('height')
  const [color, setColor] = createSignal<string>(canvasPaintTokens.editor.painter.initialColor)
  const [size, setSize] = createSignal<number>(canvasPaintTokens.editor.painter.initialBrushSize)
  const [erase, setErase] = createSignal(false)
  const [busy, setBusy] = createSignal(true)
  const [error, setError] = createSignal<string>()
  let base!: HTMLCanvasElement
  let canvas!: HTMLCanvasElement
  let fileInput!: HTMLInputElement
  let live = true
  let baseReady = false
  let ready = false
  let sourceCurrent = (): boolean => true
  let point: { x: number; y: number } | undefined
  const abort = new AbortController()
  const principal = backend.connection.principalGeneration.get()
  const principalNow = useSignal(backend.connection.principalGeneration)
  const initialAsset = createMemo(() => isAssetRefValue(ed.initial) ? useAsset(backend.connection, ed.initial.digest) : undefined)
  createEffect(() => {
    const asset = initialAsset()
    const invalidate = () => {
      abort.abort()
      ready = baseReady = false
      base?.getContext('2d')?.clearRect(0, 0, width, height)
      canvas?.getContext('2d')?.clearRect(0, 0, width, height)
      setError(message('painterWidget.stale'))
    }
    if (principalNow() !== principal || (isAssetRefValue(ed.initial) && !asset)) invalidate()
    asset?.signal.addEventListener('abort', invalidate, { once: true })
    onCleanup(() => asset?.signal.removeEventListener('abort', invalidate))
  })
  const at = target.kind === 'input' ? editorPlace(ed, target) : undefined
  // Where each row's value comes from in the painted node's own occurrence.
  const sourcesNow = (): ((row: string) => CompanionSource | undefined) => {
    const resolve = props.editor.app.registryForTab?.(ed.tab)?.resolve
    const walker = at === undefined || resolve === undefined ? undefined : occurrenceWalker(ed.tab.store.doc, resolve)
    return (row) => at === undefined ? undefined
      : walker?.sourceOf({ ...at, endpoint: { node: asNodeId(at.nodeId), tap: asPortId(row) } })
  }
  const inputState = (): string => {
    const currentGraph = ed.tab.store.doc.graphs[graphId]
    const currentNode = target.kind === 'input'
      ? currentGraph?.nodes[target.familyOwner?.nodeId ?? target.nodeId] : undefined
    const sourceOf = sourcesNow()
    const keys = target.kind === 'input'
      ? [...new Set([target.valueKey, ...Object.values(target.parts?.reads ?? {}), ...Object.values(target.parts?.writes ?? {})])] : []
    return JSON.stringify([currentNode?.type, keys.map((key) => [key, currentNode?.values[key], sourceOf(key)])],
      (_key, value: unknown) => isAssetRefValue(value) ? value.digest : value)
  }
  const inputsAtOpen = inputState()
  let checkedStore = ed.tab.store
  let checkedRevision = checkedStore.revision
  let inputsUnchanged = true
  const current = (): boolean => {
    if (!live || abort.signal.aborted || backend.connection.principalGeneration.get() !== principal || props.editor.app.backendForTab(ed.tab).connection !== backend.connection ||
      activeProjectId() !== project) return false
    if (checkedStore !== ed.tab.store || checkedRevision !== ed.tab.store.revision) {
      checkedStore = ed.tab.store
      checkedRevision = checkedStore.revision
      inputsUnchanged = inputState() === inputsAtOpen
    }
    return inputsUnchanged && sourceCurrent()
  }
  ed.contentCurrent = current
  const requireCurrent = (): void => {
    if (!current()) throw new AppFailureError({ key: 'painterWidget.stale', retryable: false })
  }
  onCleanup(() => { live = false; abort.abort() })
  props.editor.bindClickAway?.(props.close)
  onCleanup(() => { props.editor.bindClickAway?.(undefined) })

  const drawImage = async (blob: Blob): Promise<void> => {
    const image = await createImageBitmap(blob)
    try {
      requireCurrent()
      const context = canvas.getContext('2d')
      if (!context) throw new AppFailureError({ key: 'painterWidget.unavailable', retryable: false })
      context.clearRect(0, 0, width, height)
      context.drawImage(image, 0, 0, width, height)
      ready = baseReady
    } finally { image.close() }
  }
  onMount(() => {
    void (async () => {
      if (backend.protocol !== 'dinkster' || !canvas.getContext('2d')) throw new AppFailureError({ key: 'painterWidget.unavailable', retryable: false })
      const sourceOf = sourcesNow()
      const imageRow = rowOf('image')
      const colorRow = rowOf('bg_color')
      const imageSource = imageRow === undefined ? undefined : sourceOf(imageRow)
      const colorSource = colorRow === undefined ? undefined : sourceOf(colorRow)
      if (graph && node) {
        const index = buildRerouteIndex(graph)
        for (const input of [imageRow, colorRow]) {
          if (input === undefined) continue
          const key = portRefKey({ node: node.id, port: asPortId(input) })
          if ((index.inputDriverOf.has(key) || index.netSourceOf.has(key)) && sourceOf(input) === undefined) {
            throw new AppFailureError({ key: 'painterWidget.sourceUnavailable', retryable: false })
          }
        }
      }
      const source = imageSource ?? (colorSource?.kind === 'producer' ? colorSource : undefined)
      let background = colorSource?.kind === 'literal' ? colorSource.value
        : (colorRow === undefined ? undefined : node?.values[colorRow]) ?? canvasPaintTokens.editor.painter.backgroundColor
      if (source !== undefined) {
        const unavailable = (): Error => { return new AppFailureError({ key: 'painterWidget.sourceUnavailable', retryable: false }) }
        const compiled = props.editor.app.compilePreviews.compileTabCached(ed.tab)
        const execution = props.editor.app.executionForTab(ed.tab)
        const schemaHash = compiled?.ok ? compiled.artifact.schemaHash : undefined
        const producer = source.kind !== 'producer' || at === undefined || schemaHash === undefined || !execution?.artifact ? undefined
          : producerValue(props.editor.app, ed.tab, source, at, abort.signal, () => compiled)
        if (producer === undefined) throw unavailable()
        const { values, query } = producer
        const ran = execution!.artifact!
        const path = viewInstancePath(ed.tab) ?? []
        // Later edits that leave the painted inputs alone keep the picture, while the run still matches them.
        sourceCurrent = () => {
          const navigation = viewInstancePath(ed.tab)
          const fresh = props.editor.app.compilePreviews.compileTabCached(ed.tab)
          return backend.connection.values() === values && props.editor.app.executionForTab(ed.tab)?.key === execution!.key && fresh?.ok === true
            && fresh.artifact.schemaHash === schemaHash && navigation?.length === path.length
            && navigation.every((id, index) => id === path[index])
            && liveExactnessFor(fresh.artifact, ran)?.(query.nodeId) === true
        }
        const peek = await values.peek(query, { signal: abort.signal })
        if (!peek.available) throw unavailable()
        if (imageSource === undefined) {
          if (peek.descriptor.typeId !== 'COLOR' || typeof peek.descriptor.value !== 'string') throw unavailable()
          background = peek.descriptor.value
        } else {
        if (peek.descriptor.typeId !== 'IMAGE') throw unavailable()
        const rendition = defaultRenditionOf(peek.renditions.filter((entry) => entry.mime === 'image/png'))
        if (!rendition) throw unavailable()
        // The native IMAGE PNG renderer defaults to the first frame, as does Painter.
        await values.read(query, peek.descriptor, async () => {
          requireCurrent()
          const result = await values.rendition(query, rendition.kind, { signal: abort.signal, descriptor: peek.descriptor,
            ...(rendition.parameters?.includes('batch') ? { batch: 0 } : {}),
            ...(rendition.version === undefined ? {} : { rendererVersion: rendition.version }) })
          requireCurrent()
          if (!result?.available || result.mime !== 'image/png' || result.bytes.byteLength > 64 * 1024 * 1024) throw unavailable()
          const bitmap = await createImageBitmap(new Blob([result.bytes], { type: result.mime }))
          try {
            // Native decode may outlive the connection; check its lifetime before drawing.
            await values.read(query, peek.descriptor, async () => {
              requireCurrent()
              if (bitmap.width < 1 || bitmap.height < 1 || bitmap.width > 4096 || bitmap.height > 4096) throw unavailable()
              width = bitmap.width; height = bitmap.height
              base.width = canvas.width = width; base.height = canvas.height = height
              base.getContext('2d')!.drawImage(bitmap, 0, 0)
            })
          } finally { bitmap.close() }
        })
        }
      }
      if (imageSource === undefined) {
        const context = base.getContext('2d')!
        context.fillStyle = typeof background === 'string' ? background : canvasPaintTokens.editor.painter.backgroundColor
        context.fillRect(0, 0, width, height)
      }
      baseReady = true
      const initial = ed.initial
      if (initial !== undefined && initial !== null && initial !== '') {
        const ref = typeof initial === 'object' && !Array.isArray(initial) ? initial as Record<string, unknown> : undefined
        const local = ref?.verification === 'unverified' && typeof ref.localBinding === 'string' && ref.localBinding !== '' && !('digest' in ref)
          && typeof ref.name === 'string' && typeof ref.mediaType === 'string' && typeof ref.virtualPath === 'string'
          && typeof ref.size === 'number' && Number.isSafeInteger(ref.size) && ref.size >= 0
        if (!ref || !(local || isAssetRefValue(initial))) throw new AppFailureError({ key: 'painterWidget.unavailable', retryable: false })
        const load = async () => {
          requireCurrent()
          const bytes = local
            ? await backend.connection.fetchLocalAssetBytes(ref.localBinding as string, abort.signal)
            : await initialAsset()?.bytes(abort.signal)
          requireCurrent()
          if (!bytes) throw new AppFailureError({ key: 'painterWidget.unavailable', retryable: false })
          await drawImage(new Blob([bytes], { type: ref.mediaType as string }))
        }
        await load()
      }
      ready = true
    })().catch((reason: unknown) => { if (live) setError(failureMessage(reason, message('painterWidget.unavailable'))) })
      .finally(() => { if (live) setBusy(false) })
  })
  const pickFile = async (file: File): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      if (!baseReady) throw new AppFailureError({ key: 'painterWidget.sourceUnavailable', retryable: false })
      await drawImage(file)
    }
    catch (reason) { if (live) setError(failureMessage(reason, message('painterWidget.unavailable'))) }
    finally { if (live) setBusy(false) }
  }
  const stroke = (event: PointerEvent): void => {
    if (!ready || busy() || !current()) return
    if (event.type === 'pointerdown') {
      if (event.button !== 0) return
      canvas.setPointerCapture(event.pointerId)
      point = undefined
    } else if (!canvas.hasPointerCapture(event.pointerId)) return
    event.preventDefault()
    const bounds = canvas.getBoundingClientRect()
    const next = { x: (event.clientX - bounds.left) * width / bounds.width, y: (event.clientY - bounds.top) * height / bounds.height }
    const context = canvas.getContext('2d')!
    context.globalCompositeOperation = erase() ? 'destination-out' : 'source-over'
    context.strokeStyle = color()
    context.fillStyle = color()
    context.lineWidth = size()
    context.lineCap = 'round'
    if (point) {
      context.beginPath(); context.moveTo(point.x, point.y); context.lineTo(next.x, next.y); context.stroke()
    } else {
      context.beginPath(); context.arc(next.x, next.y, size() / 2, 0, Math.PI * 2); context.fill()
    }
    context.globalCompositeOperation = 'source-over'
    point = next
  }
  const apply = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      requireCurrent()
      if (!baseReady) throw new AppFailureError({ key: 'painterWidget.sourceUnavailable', retryable: false })
      if (!ready || backend.protocol !== 'dinkster') throw new AppFailureError({ key: 'painterWidget.unavailable', retryable: false })
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value
        ? resolve(value) : reject(new AppFailureError({ key: 'painterWidget.unavailable', retryable: false })), 'image/png'))
      requireCurrent()
      const choice = destination()
      const ref = await backend.connection.uploadMediaAsset(new File([blob], 'painting.png', { type: 'image/png' }),
        { scope: 'local', kind: 'media/image', name: 'painting.png', signal: abort.signal,
          ...(choice.mount ? { mount: choice.mount } : {}), ...(choice.folder ? { folder: choice.folder } : {}) })
      requireCurrent()
      try { saveUploadDestination(String(backend.id), project, choice) } catch { /* Storage failure does not discard a successful upload. */ }
      props.commitValue(ref)
    } catch (reason) { if (live) setError(reason instanceof UploadRefusal ? message('painterWidget.noUploads') : failureMessage(reason, message('painterWidget.unavailable'))) }
    finally { if (live) setBusy(false) }
  }

  return <div class="widget-editor painter-widget-editor" data-testid="painter-editor">
    <div class="painter-content">
    <div class="painter-toolbar">
      <ProductField controlId="painter-color" label={message('painterWidget.color')} layout="compact">
        <ProductColorInput id="painter-color" value={color()} disabled={busy()} onChange={setColor} />
      </ProductField>
      <ProductField controlId="painter-size" label={message('painterWidget.size')} layout="compact">
        <ProductNumberInput id="painter-size" value={size()} min={1} max={512} integer disabled={busy()} onCommit={(raw) => setSize(Math.max(1, Math.min(512, Number(raw) || 1)))} />
      </ProductField>
      <ProductButton data-toggle="" icon={Eraser} disabled={busy()} aria-pressed={erase()} onClick={() => setErase(!erase())}>{message('painterWidget.erase')}</ProductButton>
      <ProductButton icon={CircleX} disabled={busy()} onClick={() => { canvas.getContext('2d')?.clearRect(0, 0, width, height); ready = baseReady; if (baseReady) setError(undefined) }}>{message('painterWidget.clear')}</ProductButton>
      <ProductButton icon={Images} disabled={busy()} onClick={() => fileInput.click()}>{message('painterWidget.choose')}</ProductButton>
      <ProductFileInput ref={fileInput} accept="image/*" onChange={(event) => {
        const file = event.currentTarget.files?.[0]
        if (file) void pickFile(file)
        event.currentTarget.value = ''
      }} />
    </div>
    <div class="painter-stage">
    <canvas ref={base} width={width} height={height} class="painter-base" aria-hidden="true" />
    <canvas ref={canvas} width={width} height={height} class="painter-canvas" data-editor-interactive
      aria-label={message('painterWidget.canvas')} role="img" onPointerDown={stroke} onPointerMove={stroke}
      onPointerUp={(event) => { if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId); point = undefined }}
      onPointerCancel={() => { point = undefined }} onLostPointerCapture={() => { point = undefined }} />
    </div>
    <UploadDestination connection={backend.connection} machine={backend.label} multipleMachines={backends().length > 1} value={destination()} disabled={busy()} onChange={setDestination} onAvailabilityChange={setDestinationAvailable} />
    <Show when={error() ?? (uploads() ? undefined : message('painterWidget.noUploads'))}>{(detail) => <ProductNotice tone="error">{detail()}</ProductNotice>}</Show>
    </div>
    <ProductScrollbar />
    <ProductActionFooter>
      <ProductButton icon={X} onClick={props.close}>{message('common.cancel')}</ProductButton>
      <ProductButton icon={Check} variant="primary" disabled={!destinationAvailable() || !uploads() || busy()} loading={busy()} onClick={() => void apply()}>{message('common.apply')}</ProductButton>
    </ProductActionFooter>
    <ProductScrollbar inside />
  </div>
}

export const PainterWidgetEditor: Component<WidgetEditorProps> = (props) => {
  const message = useAppMessage()
  return <WidgetEditorController {...props} implementation={PainterImplementation}
    modal={{ type: 'PAINTER', title: props.ed.label, help: <>{message('painterWidget.help')}</> }} />
}
