import { createEffect, createMemo, createSignal as createSolidSignal, For, Show, onCleanup, type JSX } from 'solid-js'
import type { ConnectionStatus, ExecutionState, SchemaRegistry } from '@dinkster/client'
import { documentIdentityOf, documentResolver } from '@dinkster/core'
import Minus from 'lucide-solid/icons/minus'
import Plus from 'lucide-solid/icons/plus'
import ExternalLink from 'lucide-solid/icons/external-link'
import ChevronLeft from 'lucide-solid/icons/chevron-left'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import AudioLines from 'lucide-solid/icons/audio-lines'
import Film from 'lucide-solid/icons/film'
import type { NodePreview } from '@dinkster/canvas'
import { resolveNodeOccurrence } from './problem-display.js'
import { ModalSurface } from './ModalSurface.js'
import { executedImageLabel, isPlayableMedia, type ExecutedImage, type ExecutedImageBatch } from './executed-image-inventory.js'
import { VideoPreview } from './VideoPreview.js'
import { AudioTransport } from './AudioTransport.js'
import { fileVideoInspection, type VideoNodePreview } from './video-preview.js'
import { useAppMessage } from './locale.js'
import { ProductButton } from './ProductControls.js'
import { ProductNumberInput } from './ProductNumberInput.js'
import { ProductSlider } from './ProductSlider.js'
import { ProductNotice } from './ProductForm.js'
import { ProductIcon, ProductIconButton, ProductImageUnavailable } from '@dinkster/ui'
import { desktopFileBridge } from './desktop-bridge.js'
import { activeProjectId } from './projects.js'
import { failureMessage } from './request-failure.js'
import './image-compare.css'

export interface ExecutionOutputProvenance {
  readonly backendId: string
  readonly backendLabel: string
  readonly backendAvailable: boolean
  readonly showBackend: boolean
  readonly workflowName: string
  nodeTitle(runtimeId: string): string
}

export function executionOutputProvenance(
  execution: Pick<ExecutionState, 'ref' | 'workflowName' | 'artifact'>,
  backend: {
    readonly label: string
    readonly connection: { readonly status: { get(): ConnectionStatus } }
    readonly registry?: { get(): SchemaRegistry | undefined }
  } | undefined,
  showBackend = false,
): ExecutionOutputProvenance {
  const artifact = execution.artifact
  const snapshot = artifact?.snapshot
  return {
    backendId: String(execution.ref.connection),
    backendLabel: backend?.label ?? 'Removed backend',
    backendAvailable: backend?.connection.status.get() === 'connected',
    showBackend,
    workflowName: execution.workflowName ?? (snapshot && snapshot.graphs[snapshot.root]?.name) ?? 'Run',
    nodeTitle(runtimeId) {
      const identity = documentIdentityOf(runtimeId, artifact?.provenance.toSource)
      const occurrence = snapshot && identity ? resolveNodeOccurrence(snapshot, identity.occurrence) : undefined
      const node = snapshot && occurrence ? snapshot.graphs[occurrence.graphId]?.nodes[occurrence.nodeId] : undefined
      const registry = backend?.registry?.get()
      return node?.title || (node && snapshot && registry ? documentResolver(snapshot, registry.resolve)(node.type)?.displayName : undefined) || 'Output'
    },
  }
}

/** The engine's facts for a saved file, by digest: size, frame count, frame rate and length. */
export type ViewerVideoFacts = (digest: string) => Promise<Partial<Record<'width' | 'height' | 'frames' | 'fps' | 'duration', number>> | undefined>

const clamp = (value: number, count: number): number => Math.max(0, Math.min(Math.trunc(value), Math.max(0, count - 1)))

/** Each mounted tile owns its request and URL; unmounting cancels and releases both. */
export function ViewerImage(props: {
  readonly image: ExecutedImage
  readonly alt: string
  readonly fit?: boolean
  /** Draws the transparency checker behind the picture. */
  readonly checker?: boolean
  readonly style?: JSX.CSSProperties
  readonly onLoad?: (element: HTMLImageElement) => void
  readonly onError: (message?: string) => void
}) {
  const [url, setUrl] = createSolidSignal(props.image.load === undefined ? props.image.url : '')
  const [color, setColor] = createSolidSignal<string>()
  const [ready, setReady] = createSolidSignal(false)
  createEffect(() => {
    const image = props.image
    setReady(false)
    if (image.load === undefined) { setUrl(image.url); return }
    const controller = new AbortController()
    let ownedUrl: string | undefined
    setUrl('')
    setColor(undefined)
    const load = async () => {
      if (controller.signal.aborted) return
      const result = image.load === undefined
        ? await fetch(image.url, { signal: controller.signal }).then(async (response) => {
            if (!response.ok) throw new Error(`Image unavailable: ${response.status}`)
            return { available: true as const, bytes: await response.arrayBuffer(), mime: response.headers.get('content-type') ?? image.mediaType }
          })
        : await image.load(controller.signal)
      if (controller.signal.aborted) return
      if (!result.available) { props.onError(`${result.reason}: ${result.error}`); return }
      if (!result.mime.startsWith('image/') || result.bytes.byteLength > 64 * 1024 * 1024) {
        props.onError('Image rendition exceeds the preview budget or is not an image.')
        return
      }
      ownedUrl = URL.createObjectURL(new Blob([result.bytes], { type: result.mime }))
      setColor('colorTransform' in result ? result.colorTransform : undefined)
      setUrl(ownedUrl)
    }
    void load().catch((error: unknown) => {
      if (!controller.signal.aborted) props.onError(failureMessage(error, 'Image unavailable.'))
    })
    onCleanup(() => {
      controller.abort()
      if (ownedUrl !== undefined) URL.revokeObjectURL(ownedUrl)
    })
  })
  return <>
    <Show when={!ready()}><span class="output-image-pending" aria-hidden="true" /></Show>
    <Show when={url()}>
      <img src={url()} alt={props.alt} classList={{ fit: props.fit === true, 'dinkster-transparency-checker': props.checker === true }} style={props.style}
        onLoad={(event) => { setReady(true); props.onLoad?.(event.currentTarget) }} onError={() => props.onError()} />
    </Show>
    <Show when={color()}>{(label) => <span class="output-preview-color">Preview color: {label()} (display only)</span>}</Show>
  </>
}

/**
 * A video or a sound in the viewer, with the player a node preview uses. An
 * item a node already plays is played as it is; otherwise its bytes are read
 * and typed by the recorded media type, since the engine serves them untyped.
 */
function ViewerMedia(props: {
  readonly item: ExecutedImage
  readonly onDimensions: (dimensions: { width: number; height: number }) => void
  readonly onDuration: (seconds: number) => void
  readonly onError: (message?: string) => void
  readonly videoFacts?: ViewerVideoFacts | undefined
}) {
  const kind = () => props.item.mediaType.startsWith('video/') ? 'video' as const : 'audio' as const
  const [media, setMedia] = createSolidSignal<NodePreview>()
  createEffect(() => {
    const item = props.item
    if (item.media !== undefined) { setMedia(item.media); return }
    setMedia(undefined)
    const controller = new AbortController()
    let ownedUrl: string | undefined
    // A saved video's frame rate from the engine lets the player step its frames.
    const facts = kind() === 'video' && item.digest !== undefined && props.videoFacts !== undefined
      ? props.videoFacts(item.digest).catch(() => undefined)
      : Promise.resolve(undefined)
    void fetch(item.url, { signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error(`Media unavailable: ${response.status}`)
      const blob = new Blob([await response.arrayBuffer()], { type: item.mediaType })
      const videoInspection = fileVideoInspection(await facts)
      if (controller.signal.aborted) return
      ownedUrl = URL.createObjectURL(blob)
      setMedia({ kind: kind(), mime: item.mediaType, src: ownedUrl, ...(videoInspection === undefined ? {} : { videoInspection }) } as VideoNodePreview)
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) props.onError(failureMessage(error, 'Media unavailable.'))
    })
    onCleanup(() => {
      controller.abort()
      if (ownedUrl !== undefined) URL.revokeObjectURL(ownedUrl)
    })
  })
  return <Show when={media()} keyed fallback={<span class="output-image-pending" aria-hidden="true" />}>
    {(current) => <Show when={kind() === 'video'} fallback={<AudioTransport media={current} interactive decodeWaveform={current.audio === undefined} onDuration={props.onDuration} />}>
      <VideoPreview media={current} autoplay={false} onDimensions={props.onDimensions} />
    </Show>}
  </Show>
}

const clock = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

export function ExecutedImageFacts(props: {
  readonly image: ExecutedImage
  readonly pictureCount?: number
  readonly backendLabel?: string | undefined
  readonly dimensions?: { readonly width: number; readonly height: number } | undefined
  /** A sound's length in seconds. */
  readonly length?: number | undefined
  readonly onReveal?: (() => void) | undefined
  readonly revealing?: boolean | undefined
}) {
  const message = useAppMessage()
  return (
    <dl class="output-facts">
      <div><dt>Type</dt><dd>{props.image.mediaType.split('/').at(-1)?.toUpperCase()}</dd></div>
      <Show when={props.image.batchIndex !== undefined && (props.pictureCount ?? 0) > 1}><div><dt>{message('assets.selection.picture')}</dt><dd>{message('outputs.image.position', { index: props.image.batchIndex! + 1, count: props.pictureCount! })}</dd></div></Show>
      <Show when={props.dimensions}>{(dimensions) => <div><dt>{message('assets.fact.size')}</dt><dd>{dimensions().width} x {dimensions().height}</dd></div>}</Show>
      <Show when={(props.length ?? 0) > 0}><div><dt>{message('outputs.media.length')}</dt><dd>{clock(props.length!)}</dd></div></Show>
      <Show when={props.backendLabel}><div><dt>Backend</dt><dd>{props.backendLabel}</dd></div></Show>
      <Show when={props.image.name}><div><dt>Name</dt><dd>{props.image.name}</dd></div></Show>
      <Show when={props.image.virtualPath}>{(virtualPath) => <div><dt>{message('outputFile.writtenPath')}</dt><dd>
        <For each={virtualPath().split('/')}>{(segment, index) => <>{index() > 0 && <><span>/</span><wbr /></>}{segment}</>}</For>
      </dd></div>}</Show>
      <Show when={props.onReveal}><div><dt>{message('outputFile.file')}</dt><dd><ProductButton icon={ExternalLink} size="compact" type="button" disabled={props.revealing} onClick={() => props.onReveal?.()}>{message('outputFile.showInFolder')}</ProductButton></dd></div></Show>
    </dl>
  )
}

export function ExecutedImageViewer(props: {
  readonly images: readonly ExecutedImage[]
  readonly batch?: ExecutedImageBatch | undefined
  readonly initialIndex: number
  readonly initialMode?: 'single' | 'grid' | 'side-by-side'
  readonly provenance: ExecutionOutputProvenance
  readonly backendUrl?: string | undefined
  readonly videoFacts?: ViewerVideoFacts | undefined
  readonly onRequestClose: () => void
}) {
  const pageZoom = Math.max(1, Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1)
  const compactLayout = window.innerWidth / pageZoom <= 700
  const count = () => props.batch?.count ?? props.images.length
  const imageAt = (index: number) => props.batch?.imageAt(index) ?? props.images[index]
  const [index, setIndex] = createSolidSignal(clamp(props.initialIndex, count()))
  const [rightIndex, setRightIndex] = createSolidSignal(clamp(props.initialIndex + 1, count()))
  const [mode, setMode] = createSolidSignal<'single' | 'grid' | 'slider' | 'side-by-side'>(count() > 1 ? props.initialMode ?? 'single' : 'single')
  const [split, setSplit] = createSolidSignal(50)
  const [gridPage, setGridPage] = createSolidSignal(Math.floor(index() / 4))
  const gridImages = createMemo(() => Array.from({ length: Math.min(4, Math.max(0, count() - gridPage() * 4)) }, (_, slot) => {
    const index = gridPage() * 4 + slot
    return { image: imageAt(index)!, index }
  }))
  const [scale, setScale] = createSolidSignal<'fit' | number>('fit')
  const [failedKeys, setFailedKeys] = createSolidSignal<ReadonlyMap<string, string>>(new Map())
  const [naturalSizes, setNaturalSizes] = createSolidSignal<ReadonlyMap<string, { readonly width: number; readonly height: number }>>(new Map())
  const [lengths, setLengths] = createSolidSignal<ReadonlyMap<string, number>>(new Map())
  const current = createMemo(() => imageAt(clamp(index(), count())))
  const currentPlays = () => isPlayableMedia(current()?.mediaType ?? '')
  // Comparing lines up two pictures; a list with a video or a sound shows one item at a time or the grid.
  const comparable = createMemo(() => props.batch !== undefined || props.images.every((image) => !isPlayableMedia(image.mediaType)))
  const right = createMemo(() => imageAt(clamp(rightIndex(), count())))
  const message = useAppMessage()
  const [canReveal, setCanReveal] = createSolidSignal(false)
  const [revealing, setRevealing] = createSolidSignal(false)
  const [revealFailed, setRevealFailed] = createSolidSignal(false)
  createEffect(() => {
    const image = current()
    const backendUrl = props.backendUrl
    const available = props.provenance.backendAvailable
    const bridge = desktopFileBridge()
    let currentRequest = true
    onCleanup(() => { currentRequest = false })
    setCanReveal(false)
    setRevealFailed(false)
    if (!available || backendUrl === undefined || !image?.virtualPath ||
      !/^blake3:[a-f0-9]{64}$/.test(image.digest ?? '') || !bridge?.revealFile) return
    const url = new URL(backendUrl || '/', window.location.href).href
    void bridge.fileCapabilities(url).then((capabilities) => {
      if (currentRequest) setCanReveal(capabilities.reveal === true)
    }).catch(() => undefined)
  })
  const reveal = async (): Promise<void> => {
    const image = current()
    const backendUrl = props.backendUrl
    const bridge = desktopFileBridge()
    if (!canReveal() || revealing() || backendUrl === undefined || !image?.digest || !bridge?.revealFile) return
    setRevealing(true)
    setRevealFailed(false)
    try {
      await bridge.revealFile(new URL(backendUrl || '/', window.location.href).href, {
        digest: image.digest, scope: 'local', project: activeProjectId(),
      })
    } catch {
      setRevealFailed(true)
    } finally {
      setRevealing(false)
    }
  }
  const select = (next: number): void => {
    setIndex(clamp(next, count()))
    setMode('single')
  }
  const markFailed = (key: string, message = 'Image unavailable'): void => {
    setFailedKeys((current) => new Map([...current].slice(-63)).set(key, message))
  }
  const recordSize = (image: ExecutedImage, element: HTMLImageElement): void => {
    setNaturalSizes((current) => new Map([...current].slice(-63)).set(image.key, { width: element.naturalWidth, height: element.naturalHeight }))
  }
  const imageStyle = (image: ExecutedImage): JSX.CSSProperties => {
    const value = scale()
    const size = naturalSizes().get(image.key)
    if (value === 'fit' || size === undefined) return {}
    return {
      width: `${size.width * value / 100}px`,
      height: `${size.height * value / 100}px`,
      'max-width': 'none',
    }
  }
  const page = (delta: number): void => select(index() + delta)
  let previousButton: HTMLButtonElement | undefined
  let nextButton: HTMLButtonElement | undefined
  createEffect(() => {
    if (index() >= count()) setIndex(Math.max(0, count() - 1))
  })

  const CompareSide = (side: { readonly name: 'Left' | 'Right' }) => {
    const selected = () => side.name === 'Left' ? index() : rightIndex()
    const change = (next: number) => side.name === 'Left' ? setIndex(clamp(next, count())) : setRightIndex(clamp(next, count()))
    return <div class="output-compare-selection" role="group" aria-label={`${side.name} batch selection`}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLInputElement) return
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault(); event.stopPropagation(); change(selected() + (event.key === 'ArrowRight' ? 1 : -1))
        }
      }}>
      <strong>{side.name}</strong>
      <ProductButton icon={ChevronLeft} size="compact" type="button" aria-label={`Previous ${side.name.toLowerCase()} image`} disabled={selected() === 0} onClick={() => change(selected() - 1)}>Previous</ProductButton>
      <label>Image <ProductNumberInput ariaLabel={`${side.name} image number`} integer min={1} max={count()} value={selected() + 1}
        normalizeCommit={(raw) => {
          const parsed = raw.trim() === '' ? NaN : Number(raw)
          return String(Number.isFinite(parsed) ? clamp(parsed - 1, count()) + 1 : selected() + 1)
        }} onCommit={(raw) => change(Number(raw) - 1)} /></label>
      <span>of {count()}</span>
      <ProductButton icon={ChevronRight} size="compact" type="button" aria-label={`Next ${side.name.toLowerCase()} image`} disabled={selected() >= count() - 1} onClick={() => change(selected() + 1)}>Next</ProductButton>
    </div>
  }

  return (
    <ModalSurface
      title={props.provenance.workflowName}
      ariaLabel="Execution output viewer"
      modalId="execution-images"
      testId="output-viewer"
      style={{
        '--output-page-zoom': String(pageZoom),
        // The shown video's shape, which sizes its picture so the controls sit right under it.
        ...(() => {
          const image = current()
          const size = image !== undefined && isPlayableMedia(image.mediaType) ? naturalSizes().get(image.key) : undefined
          return size === undefined ? {} : { '--viewer-video-aspect': `${size.width} / ${size.height}` }
        })(),
        width: `min(1120px, calc(100vw / ${pageZoom} - 24px))`,
        height: `min(820px, calc(100vh / ${pageZoom} - 24px))`,
      }}
      onRequestClose={props.onRequestClose}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement) return
        if (mode() !== 'single') return
        if (event.key === 'ArrowLeft') { event.preventDefault(); page(-1) }
        if (event.key === 'ArrowRight') { event.preventDefault(); page(1) }
      }}
    >
      <div class="output-viewer-toolbar" role="toolbar" aria-label="Image viewer controls">
        <Show when={count() > 1}>
        <ProductButton size="compact" type="button" aria-pressed={mode() === 'single'} onClick={() => setMode('single')}>Single</ProductButton>
        <ProductButton size="compact" type="button" aria-label="Show all images" aria-pressed={mode() === 'grid'} onClick={() => { setGridPage(Math.floor(index() / 4)); setMode('grid') }}>Grid</ProductButton>
        <Show when={comparable()}>
        <ProductButton size="compact" type="button" aria-pressed={mode() === 'slider'} onClick={() => setMode('slider')}>Compare slider</ProductButton>
        <ProductButton size="compact" type="button" aria-pressed={mode() === 'side-by-side'} onClick={() => setMode('side-by-side')}>Side by side</ProductButton>
        </Show>
        </Show>
        <Show when={mode() === 'single'}>
          <Show when={count() > 1}>
          {/* An end has no button there rather than a greyed one; pressing up to an end keeps focus on the other button. */}
          <Show when={index() > 0}>
            <ProductButton ref={previousButton} icon={ChevronLeft} size="compact" type="button" aria-label="Previous image" onClick={() => { page(-1); if (index() <= 0) queueMicrotask(() => nextButton?.focus()) }}>Previous</ProductButton>
          </Show>
          <span data-testid="output-viewer-position" aria-live="polite">{index() + 1} / {count()}</span>
          <Show when={index() < count() - 1}>
            <ProductButton ref={nextButton} icon={ChevronRight} size="compact" type="button" aria-label="Next image" onClick={() => { page(1); if (index() >= count() - 1) queueMicrotask(() => previousButton?.focus()) }}>Next</ProductButton>
          </Show>
          </Show>
          <Show when={!currentPlays()}>
          <ProductButton size="compact" type="button" aria-label="Fit image" aria-pressed={scale() === 'fit'} onClick={() => setScale('fit')}>Fit</ProductButton>
          <ProductButton size="compact" type="button" aria-label="100%" aria-pressed={scale() === 100} onClick={() => setScale(100)}>100%</ProductButton>
          <ProductIconButton label={message('canvas.corner.zoomOut')} icon={Minus} onClick={() => setScale((value) => Math.max(25, (value === 'fit' ? 100 : value) - 25))} />
          <ProductIconButton label={message('canvas.corner.zoomIn')} icon={Plus} onClick={() => setScale((value) => Math.min(400, (value === 'fit' ? 100 : value) + 25))} />
          </Show>
        </Show>
        <Show when={mode() === 'grid' && count() > 4}>
          <Show when={gridPage() > 0}><ProductButton icon={ChevronLeft} size="compact" type="button" onClick={() => setGridPage((page) => page - 1)}>{message('appView.images.previousShort')}</ProductButton></Show>
          <span>{gridPage() * 4 + 1}<Show when={gridPage() * 4 + 1 < count()}>-{Math.min(count(), gridPage() * 4 + 4)}</Show> of {count()}</span>
          <Show when={(gridPage() + 1) * 4 < count()}><ProductButton icon={ChevronRight} size="compact" type="button" onClick={() => setGridPage((page) => page + 1)}>{message('appView.images.nextShort')}</ProductButton></Show>
        </Show>
      </div>
      <Show when={mode() === 'slider' || mode() === 'side-by-side'}>
        <div class="output-compare-controls"><CompareSide name="Left" /><CompareSide name="Right" /></div>
        <Show when={mode() === 'slider'}>
          <label class="output-compare-range">Compare split: {split()}%
            <ProductSlider min={0} max={100} value={split()} ariaLabel="Compare split" onInput={setSplit} />
          </label>
        </Show>
        <div class="output-compare-stage" classList={{ slider: mode() === 'slider' }} data-testid="output-compare-stage">
          <For each={[current, right]}>{(image, side) => <Show when={image()} keyed>{(selected) =>
            <figure style={mode() === 'slider' && side() === 0 ? { 'clip-path': `inset(0 ${100 - split()}% 0 0)`, 'z-index': 1 } : {}}>
              <Show when={!failedKeys().has(selected.key)} fallback={<span role="alert">{failedKeys().get(selected.key)}</span>}>
              <ViewerImage image={selected} alt={`${side() === 0 ? 'Left' : 'Right'} image ${selected.batchIndex === undefined ? (side() === 0 ? index() : rightIndex()) + 1 : selected.batchIndex + 1}`}
                fit onLoad={(element) => recordSize(selected, element)} onError={(message) => markFailed(selected.key, message)} />
              </Show>
            </figure>
          }</Show>}</For>
        </div>
      </Show>
      <Show when={mode() === 'single' || mode() === 'grid'}>
      <Show when={mode() === 'grid'} fallback={
        <Show when={current()} keyed fallback={<div class="output-viewer-unavailable" role="alert">No execution images are available.</div>}>
          {(image) => (
            <div class="output-viewer-single" classList={{ compact: compactLayout }}>
              <div class="output-viewer-stage" data-testid="output-viewer-image" data-scale={isPlayableMedia(image.mediaType) ? undefined : scale()}
                data-media={isPlayableMedia(image.mediaType) ? image.mediaType.split('/')[0] : undefined}>
                <Show
                  when={!failedKeys().has(image.key)}
                  fallback={<div class="output-viewer-unavailable" role="alert"><strong>{failedKeys().get(image.key)}</strong><Show when={image.name}><span>{image.name}</span></Show></div>}
                >
                  <Show when={isPlayableMedia(image.mediaType)} fallback={
                    <ViewerImage
                      image={image}
                      alt={executedImageLabel(image, index(), count())}
                      fit={scale() === 'fit'}
                      checker
                      style={imageStyle(image)}
                      onLoad={(element) => recordSize(image, element)}
                      onError={(message) => markFailed(image.key, message)}
                    />
                  }>
                    <ViewerMedia item={image}
                      onDimensions={(size) => { if (size.width > 0 && size.height > 0) setNaturalSizes((current) => new Map([...current].slice(-63)).set(image.key, size)) }}
                      onDuration={(seconds) => setLengths((current) => new Map([...current].slice(-63)).set(image.key, seconds))}
                      onError={(message) => markFailed(image.key, message)} videoFacts={props.videoFacts} />
                  </Show>
                </Show>
              </div>
              <aside class="output-viewer-details" aria-label="Selected output identity">
                <h3>{props.provenance.nodeTitle(image.runtimeId)}<Show when={count() > 1}><span class="output-viewer-grid-identity"> {message('outputs.image.position', { index: index() + 1, count: count() })}</span></Show></h3>
                <ExecutedImageFacts image={image} pictureCount={props.batch?.count ?? props.images.filter((entry) => entry.runtimeId === image.runtimeId && entry.outputId === image.outputId).length} backendLabel={props.provenance.showBackend ? props.provenance.backendLabel : undefined} dimensions={naturalSizes().get(image.key)} length={lengths().get(image.key)} revealing={revealing()} {...(canReveal() ? { onReveal: () => void reveal() } : {})} />
                <Show when={revealFailed()}><ProductNotice tone="error">{message('outputFile.revealFailed')}</ProductNotice></Show>
              </aside>
            </div>
          )}
        </Show>
      }>
        <div class="output-viewer-grid" data-testid="output-viewer-grid" role="list" aria-label={`${count()} execution images`}>
          <For each={gridImages()}>{({ image, index: itemIndex }) => (
            <div role="listitem">
              <ProductButton
                size="compact"
                type="button"
                aria-label={executedImageLabel(image, itemIndex, count())}
                aria-pressed={itemIndex === index()}
                onClick={() => select(itemIndex)}
              >
                <span class="output-viewer-grid-preview" data-media={isPlayableMedia(image.mediaType) ? '' : undefined}>
                  <Show when={!isPlayableMedia(image.mediaType)} fallback={<ProductIcon icon={image.mediaType.startsWith('video/') ? Film : AudioLines} />}>
                  <Show when={!failedKeys().has(image.key)} fallback={<ProductImageUnavailable />}>
                    <ViewerImage image={image} alt="" checker onLoad={(element) => recordSize(image, element)} onError={(message) => markFailed(image.key, message)} />
                  </Show>
                  </Show>
                </span>
                <span class="output-viewer-grid-position">{props.provenance.nodeTitle(image.runtimeId)}</span>
                <span class="output-viewer-grid-identity">{message('outputs.image.position', { index: itemIndex + 1, count: count() })}</span>
                <Show when={image.name}><span class="output-viewer-grid-identity">{image.name}</span></Show>
              </ProductButton>
            </div>
          )}</For>
        </div>
      </Show>
      </Show>
    </ModalSurface>
  )
}
