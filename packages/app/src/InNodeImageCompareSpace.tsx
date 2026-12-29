import type { PreviewData } from '@dinkster/client'
import { canvasPaintTokens } from '@dinkster/canvas'
import {
  CanvasEditorChoice,
  CanvasEditorControls,
  CanvasEditorLine,
  CanvasEditorNote,
  CanvasEditorPicture,
  ProductSlider,
} from '@dinkster/ui'
import { batch, createEffect, createMemo, createSignal, onCleanup, Show, untrack } from 'solid-js'
import {
  compareOffset,
  compareSize,
  drawImageCompare,
  frameBitmap,
  IMAGE_COMPARE_SIDES,
  maskOverlay,
  type CompareFrame,
  type CompareMode,
  type ComparePicture,
  type ImageCompareSide,
} from './image-compare-frames.js'
import { createEditorVideo } from './InNodeMediaSpaces.js'
import { CompareAudio } from './CompareAudio.js'
import { CompareNumber } from './CompareNumber.js'
import { useAppMessage } from './locale.js'

interface CompareProps {
  readonly frames: Readonly<Record<ImageCompareSide, readonly CompareFrame[]>>
  readonly pictureHeight?: number
  readonly measured?: (height: number) => void
}

export function ImageCompareSpace(props: CompareProps) {
  const a = () => props.frames.image_a[0]?.audio
  const b = () => props.frames.image_b[0]?.audio
  return (
    <Show when={a() || b()} fallback={<ComparePictures {...props} />}>
      <CompareAudio a={a()} b={b()} measured={props.measured} />
    </Show>
  )
}

function ComparePictures(props: CompareProps) {
  const message = useAppMessage()
  const [split, setSplit] = createSignal<number>(canvasPaintTokens.editor.imageCompare.initialSplit)
  const [selected, setSelected] = createSignal<Record<ImageCompareSide, number>>({ image_a: 0, image_b: 0 })
  let canvas: HTMLCanvasElement | undefined
  let picture: HTMLDivElement | undefined
  const shown = (side: ImageCompareSide) => {
    const available = props.frames[side]
    return available.find((frame) => (frame.frameIndex ?? 0) === selected()[side]) ?? available[0]
  }
  const count = () => IMAGE_COMPARE_SIDES.filter((side) => props.frames[side].length > 0).length
  const [choice, setChoice] = createSignal<CompareMode>('wipe')
  const [zoom, setZoom] = createSignal(100)
  // Store the inspection point in picture fractions, independent of pane size and zoom.
  const [pan, setPan] = createSignal({ x: 0, y: 0 })
  const changeZoom = (value: number) => batch(() => {
    setZoom(value)
    setInspecting(value > 100)
    if (value === 100) setPan({ x: 0, y: 0 })
  })
  const [alternate, setAlternate] = createSignal(false)
  const [locked, setLocked] = createSignal(false)
  const [position, setPosition] = createSignal(0)
  const mask = (side: ImageCompareSide) => shown(side)?.mask || shown(side)?.stream?.startsWith('mask_')
  const modes = (): CompareMode[] => {
    const result: CompareMode[] = ['wipe', 'pair', 'blink']
    if (mask('image_a') && mask('image_b')) result.push('overlap', 'aOnly', 'bOnly')
    else if ((mask('image_a') || mask('image_b')) && !videos().length) result.push('overlay')
    return result
  }
  const label = (kind: CompareMode) => message(`inNodeCompare.${kind}`)
  const videos = () => IMAGE_COMPARE_SIDES.flatMap((side) => shown(side)?.video ?? [])
  const mode = createMemo(() => count() === 2 && modes().includes(choice()) ? choice() : 'wipe')
  const limit = () =>
    Math.min(
      ...videos().map((v) =>
        locked() ? (v.count ?? Math.ceil(v.duration! * v.sourceFps!)) - 1 : Math.max(0, v.duration! - 1 / v.sourceFps!),
      ),
    )
  const video = (side: ImageCompareSide) => {
    const source = createMemo(() => shown(side)?.video)
    const { transport } = createEditorVideo({
      inspectAt: () => locked() ? Math.min(position(), limit()) : `${Math.min(position(), limit())}s`,
      get source() {
        return source()
      },
    })
    return {
      transport,
      frame: createMemo(() => {
        const source = transport.picture()
        if (!source) return
        const { x, y, width, height } = source.sourceBox
        const result = document.createElement('canvas')
        result.width = width
        result.height = height
        result.getContext('2d')!.drawImage(source.image, x, y, width, height, 0, 0, width, height)
        return result
      }),
    }
  }
  const players = { image_a: video('image_a'), image_b: video('image_b') }
  const videoError = () => IMAGE_COMPARE_SIDES.some((side) => shown(side)?.video && players[side].transport.error())
  const [ending, setEnding] = createSignal<ImageCompareSide>()
  const [requested, setRequested] = createSignal<Partial<Record<ImageCompareSide, {
    source: CompareFrame
    picture: ReturnType<typeof players.image_a.transport.picture>
  }>>>({})
  const videoPending = () => ending() !== undefined || IMAGE_COMPARE_SIDES.some((side) =>
    shown(side)?.video && (players[side].transport.pending() || !players[side].transport.picture()
      || requested()[side]?.source === shown(side) && requested()[side]?.picture === players[side].transport.picture()))
  const request = (side: ImageCompareSide, value: number, index: boolean) => {
    const player = players[side].transport
    setRequested((previous) => ({ ...previous, [side]: { source: shown(side)!, picture: player.picture() } }))
    if (index) player.seek(value)
    else player.seekTime(value)
  }
  // A decoded side is only a candidate until the entire latest seek has settled.
  const pair = createMemo((previous: {
    sources: readonly (CompareFrame | undefined)[]
    images: Partial<Record<ImageCompareSide, HTMLCanvasElement>>
  } | undefined) => {
    const sources = IMAGE_COMPARE_SIDES.map(shown)
    const same = previous?.sources.every((source, index) => source === sources[index])
    if (videoPending() || videoError()) return same ? previous : { sources, images: {} }
    const images: Partial<Record<ImageCompareSide, HTMLCanvasElement>> = {}
    for (const side of IMAGE_COMPARE_SIDES) {
      if (!shown(side)?.video) continue
      const image = players[side].frame()
      if (!image) return same ? previous : { sources, images: {} }
      images[side] = image
    }
    return { sources, images }
  })
  const [inspecting, setInspecting] = createSignal(false)
  const [detail, setDetail] = createSignal<Partial<Record<ImageCompareSide, ImageBitmap>>>()
  createEffect(() => {
    setDetail(undefined)
    if (!inspecting() || videoPending() || videoError()) return
    const selected = pair()
    const controller = new AbortController()
    const { signal } = controller
    const images: Partial<Record<ImageCompareSide, ImageBitmap>> = {}
    const close = () => {
      controller.abort()
      for (const image of Object.values(images)) image.close()
    }
    onCleanup(close)
    // Resolve the settled pair's decoded identity, including variable-rate endpoints.
    const reads = IMAGE_COMPARE_SIDES.map(async (side) => {
      const video = shown(side)?.video, preview = selected?.images[side]
      if (!video?.inspection || !preview) return
      const { width, height } = video.media
      if (width === preview.width && height === preview.height) return
      const player = players[side].transport
      const index = player.confirmedFrame(), time = player.position()
      // Fast timestamp seeks can return pixels without a decoded ordinal.
      const frame = index ?? `${time}s` as const
      const result = await video.inspection.request('frame', { frame, signal }, true)
      if (signal.aborted) return
      if (!result.available || (index === undefined ? result.frameTime !== time : result.frameIndex !== index)
        || result.mime !== 'image/png') throw new Error('Frame unavailable')
      const image = await createImageBitmap(new Blob([result.bytes], { type: result.mime }))
      if (signal.aborted || image.width !== width || image.height !== height) {
        image.close()
        throw new Error('Frame size changed')
      }
      images[side] = image
    })
    void Promise.all(reads).then(() => { if (!signal.aborted) setDetail(images) }, close)
  })
  const seek = (value: number, inspect = true) => batch(() => {
    setInspecting(inspect)
    setEnding(undefined)
    // The slider rounds fractional maxima. Restore the exact endpoint before selecting it.
    const last = value >= Number(limit().toFixed(12))
    value = Math.max(0, Math.min(last ? limit() : value, limit()))
    setPosition(value)
    if (!locked() && last) {
      const side = IMAGE_COMPARE_SIDES.find((side) => {
        const source = shown(side)?.video
        return source && Math.max(0, source.duration! - 1 / source.sourceFps!) === limit()
      })
      if (side !== undefined) {
        const source = shown(side)!.video!
        const count = source.inspection?.frameCountKind === 'exact' ? source.count : undefined
        setEnding(side)
        request(side, count === undefined ? source.duration! : count - 1, count !== undefined)
        return
      }
    }
    for (const side of IMAGE_COMPARE_SIDES) {
      if (!shown(side)?.video) continue
      request(side, value, locked())
    }
  })
  createEffect(() => {
    const side = ending()
    if (side === undefined) return
    const player = players[side].transport
    if (player.pending() || player.error() || !player.picture() || player.picture() === requested()[side]?.picture) return
    // Variable-rate media's final timestamp need not be duration minus a nominal frame.
    untrack(() => batch(() => {
      for (const other of IMAGE_COMPARE_SIDES) {
        if (other !== side && shown(other)?.video) request(other, player.position(), false)
      }
      setEnding(undefined)
    }))
  })
  createEffect(() => {
    shown('image_a'); shown('image_b')
    setEnding(undefined)
  })
  createEffect(() => {
    if (position() > limit()) seek(limit())
  })
  createEffect(() => {
    if (mode() !== 'blink') return
    const timer = setInterval(() => setAlternate((value) => !value), 600)
    onCleanup(() => clearInterval(timer))
  })
  // Each side's picture, with the frame it was made from; a replaced picture is closed.
  const loaded: Partial<Record<ImageCompareSide, { readonly frame: PreviewData; readonly image: ImageBitmap }>> = {}
  const wanted: Partial<Record<ImageCompareSide, PreviewData>> = {}
  const [revision, refresh] = createSignal(0)
  const still = (side: ImageCompareSide) => (loaded[side]?.frame === shown(side) ? loaded[side]?.image : undefined)
  const mismatch = () => {
    revision()
    const a = shown('image_a')?.video?.media ?? still('image_a')
    const b = shown('image_b')?.video?.media ?? still('image_b')
    return a && b && (a.width !== b.width || a.height !== b.height)
  }
  const overlay = createMemo(() => {
    revision()
    const a = still('image_a'),
      b = still('image_b')
    if (a && b && !mismatch() && ['overlap', 'aOnly', 'bOnly', 'overlay'].includes(mode()))
      return maskOverlay(a, b, mode(), !!mask('image_a'))
  })
  // Scene updates can publish the same decoded pair many times. Repaint only
  // when a side's pixels or the presentation change.
  const imageFor = (side: ImageCompareSide) => createMemo(() => {
    revision()
    return shown(side)?.video ? detail()?.[side] ?? pair()?.images[side] : still(side)
  })
  const sides = { image_a: imageFor('image_a'), image_b: imageFor('image_b') }
  const pictureHeight = createMemo(() => props.pictureHeight)
  const extent = (target: HTMLCanvasElement) => {
    const pane = mode() === 'pair' ? target.width / 2 : target.width
    let width = 0, height = 0
    for (const side of IMAGE_COMPARE_SIDES) {
      const image = sides[side]()
      if (!image) continue
      const size = compareSize(image, pane, target.height, zoom() / 100)
      width = Math.max(width, size.width)
      height = Math.max(height, size.height)
    }
    return { pane, width, height }
  }
  const redraw = (): void => {
    if (canvas === undefined) return
    // Drawn at twice the picture's size, so it stays sharp when the canvas is zoomed in.
    const w = Math.max(1, Math.round(canvas.clientWidth * 2))
    const h = Math.max(1, Math.round((pictureHeight() ?? picture?.clientHeight ?? 0) * 2))
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    const images: Partial<Record<ImageCompareSide, ComparePicture>> = {}
    const tint = overlay()
    if (tint) images.image_a = tint
    else
      for (const side of IMAGE_COMPARE_SIDES) {
        if (mode() === 'blink' && alternate() !== (side === 'image_b')) continue
        const image = sides[side]()
        if (image) images[side] = image
      }
    const { width, height } = extent(canvas)
    drawImageCompare(
      canvas,
      images,
      split(),
      {
        color: canvasPaintTokens.editor.imageCompare.dividerColor,
        width: canvasPaintTokens.editor.imageCompare.dividerWidth * 2,
      },
      { pair: mode() === 'pair', zoom: zoom() / 100, x: pan().x * width, y: pan().y * height },
    )
  }
  createEffect(redraw)
  createEffect(() => {
    for (const side of IMAGE_COMPARE_SIDES) {
      const frame = shown(side)
      if (frame === wanted[side]) continue
      if (frame === undefined) delete wanted[side]
      else wanted[side] = frame
      if (frame === undefined || frame.video) continue
      void frameBitmap(frame).then((image) => {
        if (image === undefined) return
        // A frame replaced while it loaded is not drawn.
        if (wanted[side] !== frame) {
          image.close()
          return
        }
        loaded[side]?.image.close()
        loaded[side] = { frame, image }
        if (props.pictureHeight === undefined && picture !== undefined) {
          const first = loaded.image_a?.image ?? loaded.image_b?.image
          if (first !== undefined) picture.style.aspectRatio = `${first.width} / ${first.height}`
        }
        refresh((value) => value + 1)
      })
    }
  })
  onCleanup(() => {
    for (const side of IMAGE_COMPARE_SIDES) {
      delete wanted[side]
      loaded[side]?.image.close()
    }
  })
  let drag: { id: number; divider: boolean; x: number; y: number; offset: number } | undefined
  const [overDivider, setOverDivider] = createSignal(false)
  const pointer = (event: PointerEvent): void => {
    if (!canvas || count() < 2 || (drag && drag.id !== event.pointerId)) return
    const box = canvas.getBoundingClientRect()
    if (!box.width || !box.height) return
    const x = event.clientX - box.left
    const offset = x - box.width * split() / 100
    const near = Math.abs(offset) <= canvasPaintTokens.editor.imageCompare.dividerHitRadius
    const divider = mode() === 'wipe' && (zoom() === 100 || near || event.shiftKey)
    setOverDivider(drag?.divider ?? divider)
    if (event.type === 'pointerdown') {
      if (event.button !== 0 || drag || (!divider && zoom() === 100)) return
      canvas.setPointerCapture(event.pointerId)
      drag = { id: event.pointerId, divider, x: event.clientX, y: event.clientY, offset: near ? offset : 0 }
      if (!divider) return
    }
    if (!drag) return
    if (drag.divider) {
      setSplit(Math.round(Math.max(0, Math.min(1, (x - drag.offset) / box.width)) * 100))
      return
    }
    const { pane, width, height } = extent(canvas)
    if (!width || !height) return
    const dx = (event.clientX - drag.x) * canvas.width / box.width
    const dy = (event.clientY - drag.y) * canvas.height / box.height
    drag.x = event.clientX
    drag.y = event.clientY
    // Start from the visible edge even if a mode change clipped the inspection point.
    const move = (fraction: number, delta: number, size: number, visible: number) => {
      const current = compareOffset(fraction * size, size, visible)
      return compareOffset(current + delta, size, visible) / size
    }
    setPan({ x: move(pan().x, dx, width, pane), y: move(pan().y, dy, height, canvas.height) })
  }
  const frameLabel = (frame: PreviewData) =>
    message('inNodeCompare.frame', { index: (frame.frameIndex ?? 0) + 1, count: frame.frameCount ?? 1 })
  return (
    <>
      <CanvasEditorPicture
        resizeLabel={message('inNodeEditor.pictureHeight')}
        loading={!videoError() && videoPending()}
        ref={(element) => {
          picture = element
          const observer = new ResizeObserver(redraw)
          observer.observe(element)
          onCleanup(() => observer.disconnect())
        }}
        message={
          videoError()
            ? message('videoPreview.cannotShowFrame')
            : count() === 0
              ? message('inNodeEditor.notKnown')
              : undefined
        }
      >
        <canvas
          class="node-image-compare"
          classList={{ 'dinkster-transparency-checker': count() > 0 }}
          aria-busy={!videoError() && videoPending()}
          data-images={count()}
          data-pan={zoom() > 100 && !(mode() === 'wipe' && overDivider())}
          data-wipe={mode() === 'wipe'}
          role="img"
          aria-label={message('imageCompareWidget.preview')}
          ref={(element) => {
            canvas = element
          }}
          onPointerDown={pointer}
          onPointerMove={pointer}
          onLostPointerCapture={(event) => { if (drag?.id === event.pointerId) drag = undefined }}
          onDblClick={() => changeZoom(100)}
        />
      </CanvasEditorPicture>
      <CanvasEditorControls measured={props.measured}>
        <Show when={count() === 2}>
          <CanvasEditorLine>
            <CanvasEditorChoice
              label={message('inNodeCompare.view')}
              value={label(mode())}
              options={modes().map(label)}
              onChange={(value) => setChoice(modes().find((kind) => label(kind) === value)!)}
            />
          </CanvasEditorLine>
          <CanvasEditorLine>
            <CompareNumber
              initial={100}
              label={message('inNodeCompare.zoom')}
              unit="%"
              value={zoom()}
              min={100}
              max={1600}
              step={25}
              onChange={changeZoom}
            />
          </CanvasEditorLine>
          <Show when={mismatch() || (videos().length === 2 && videos()[0]!.sourceFps !== videos()[1]!.sourceFps)}>
            <CanvasEditorNote>{message('inNodeCompare.mismatch')}</CanvasEditorNote>
          </Show>
        </Show>
        <Show when={videos().length > 0}>
          <CanvasEditorLine>
            <CanvasEditorChoice
              label={message('inNodeCompare.lock')}
              value={message(locked() ? 'inNodeCompare.index' : 'inNodeCompare.time')}
              options={[message('inNodeCompare.time'), message('inNodeCompare.index')]}
              onChange={(value) => {
                setLocked(value === message('inNodeCompare.index'))
                seek(0)
              }}
            />
          </CanvasEditorLine>
          <CanvasEditorLine>
            <CompareNumber
              initial={0}
              label={message(locked() ? 'inNodeCompare.index' : 'inNodeCompare.time')}
              value={position()}
              min={0}
              max={limit()}
              step={locked() ? 1 : 0.01}
              precision={locked() ? 0 : 2}
              onChange={(value) => seek(locked() ? Math.round(value) : value)}
            />
          </CanvasEditorLine>
          <ProductSlider
            variant="media"
            ariaLabel={message('videoPreview.position')}
            min={0}
            max={limit()}
            step={locked() ? 1 : 0.01}
            value={position()}
            onInput={(value) => seek(value, false)}
            onCommit={(value) => seek(value)}
          />
        </Show>
        <Show when={count() === 2 && mode() === 'wipe'}>
          <CanvasEditorLine>
            <CompareNumber
              initial={canvasPaintTokens.editor.imageCompare.initialSplit}
              label={message('inNodeCompare.divider')}
              value={split()}
              min={0}
              max={100}
              step={1}
              onChange={(value) => setSplit(Math.round(value))}
            />
          </CanvasEditorLine>
        </Show>
        {IMAGE_COMPARE_SIDES.map((side) => (
          <Show when={props.frames[side].length > 1}>
            <CanvasEditorLine>
              <CanvasEditorChoice
                label={message(`imageCompareWidget.${side}`)}
                value={frameLabel(shown(side)!)}
                options={props.frames[side].map(frameLabel)}
                onChange={(label) => {
                  const frame = props.frames[side].find((entry) => frameLabel(entry) === label)
                  if (frame !== undefined) setSelected((previous) => ({ ...previous, [side]: frame.frameIndex ?? 0 }))
                }}
              />
            </CanvasEditorLine>
          </Show>
        ))}
      </CanvasEditorControls>
    </>
  )
}
