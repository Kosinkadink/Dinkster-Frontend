/**
 * Node preview content and contain-fit geometry. The host decides what to
 * show; layout owns the in-body region that drawing and hit-testing share.
 */

import { canvasPaintTokens } from './tokens.js'

/** Ring-addressed live animation cycled by the render loop. */
export interface NodePreviewAnimation {
  /** Ring slot -> decoded frame; undefined slots have not arrived yet. */
  readonly frames: ReadonlyArray<CanvasImageSource | undefined>
  /** Display rate in frames per second; always positive. */
  readonly fps: number
}

type Vector3State = { x: number; y: number; z: number }

export interface Model3dTransform {
  position: Vector3State
  quaternion: Vector3State & { w: number }
  scale: Vector3State
}

export interface Model3dCameraState {
  position: Vector3State
  target: Vector3State
  zoom: number
  cameraType: 'perspective' | 'orthographic'
  quaternion?: Vector3State & { w: number }
  useCustomUp?: boolean
  customUp?: Vector3State
  fov?: number
  aspect?: number
  near?: number
  far?: number
  frustum?: { left: number; right: number; top: number; bottom: number }
}

/**
 * A value the host draws by its kind in DOM over the preview area: text
 * that can be selected, numbers, a json tree, or the facts of a kind with no
 * picture. The canvas paints only the area and the caption row.
 */
export type NodeValueContent =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'json'; readonly json: unknown }
  | { readonly kind: 'lines'; readonly lines: readonly string[] }
  | { readonly kind: 'facts'; readonly rows: readonly (readonly [string, string])[]; readonly message: string }
  /** `empty`: the value has nothing to draw, said in the shared message box as the audio row says it. */
  | { readonly kind: 'message'; readonly message: string; readonly empty?: true }
  /**
   * Regions drawn one frame at a time on the picture they were made for or,
   * without one, inside a dashed frame of that picture's size. `background`
   * gives frame `index`'s picture as an object URL the caller revokes.
   */
  | { readonly kind: 'regions'; readonly frame: { readonly width: number; readonly height: number };
    readonly frames: readonly (readonly NodeValueRegion[])[];
    readonly background?: (index: number, signal: AbortSignal) => Promise<string | undefined> }
  /**
   * Points drawn as numbered dots, one frame at a time, the same way as
   * regions. A point hidden in a frame is undefined there and keeps its number.
   */
  | { readonly kind: 'points'; readonly frame: { readonly width: number; readonly height: number };
    readonly frames: readonly (readonly ({ readonly x: number; readonly y: number } | undefined)[])[];
    readonly background?: (index: number, signal: AbortSignal) => Promise<string | undefined> }

/** One region as a value preview draws it, in the pixels of the picture it was made for. */
export interface NodeValueRegion {
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly label?: string
  readonly score?: number
  /** The region's mask over the whole picture: row-major bits (least significant first) or float32 values, base64. */
  readonly mask?: { readonly kind: 'packed' | 'soft'; readonly shape: readonly [number, number]; readonly data: string }
  /** Every extra property, as text or as a list of colours drawn as swatches. */
  readonly properties: readonly (readonly [string, string | { readonly colors: readonly string[] }])[]
}

/** Decoded content or an explicit pending/unavailable placeholder. */
export interface NodePreview {
  readonly file?: { name: string; size?: number; virtualPath?: string; mediaType: string; digest: string }
  readonly sourceSize?: { width: number; height: number }
  readonly kind?: 'image' | 'video' | 'audio' | 'model3d' | 'value'
  /** The displayed output's kind, including media represented by an empty value row. */
  readonly typeId?: string
  /** What a `value` preview holds; the host draws it. */
  readonly value?: NodeValueContent
  /** The facts line on the caption row, in place of the picture's size. */
  readonly caption?: string
  readonly image?: CanvasImageSource
  /** Live sampling animation; `image` stays the newest frame fallback. */
  readonly animation?: NodePreviewAnimation
  /** Host-owned DOM media source. Canvas only paints its region/status. */
  readonly src?: string
  /** A transient playback URL can outlive its preview cache entry in a viewer. */
  readonly sourceLease?: { readonly retain: () => () => void; readonly release: () => void; readonly authority: AbortSignal | undefined }
  readonly mime?: string
  /** Original model format and host-owned, explicitly granted sidecar URLs. */
  readonly model3d?: {
    readonly format?: string
    readonly resources?: Readonly<Record<string, string>>
    readonly pointCloud?: boolean
    readonly camera?: Model3dCameraState
    readonly transform?: Model3dTransform
  }
  /** Bounded audio transport supplied by the host's preview loader. */
  readonly audio?: {
    readonly identity: string
    readonly meta: Readonly<Record<string, unknown>>
    readonly canScrub?: boolean
    readonly canSelectBatch?: boolean
    readonly initialBatch?: number
    readonly load: (start: number, batch: number, signal: AbortSignal) => Promise<{
      readonly start: number
      readonly duration: number
      readonly window?: ArrayBuffer
      readonly waveform?: ArrayBuffer
      readonly diagnostics: readonly string[]
    }>
  }
  /** Server-declared display conversion, never applied to the source value. */
  readonly colorTransform?: string
  /** The export name may be a suggestion. Only file facts identify a saved source. */
  readonly download?: {
    readonly src: string
    readonly name: string
    readonly file?: NodePreview['file']
    readonly authority?: AbortSignal | undefined
    readonly digest?: string
    readonly mediaType?: string
    readonly previewOnly?: true
    readonly load?: (signal: AbortSignal) => Promise<Blob>
  }
  readonly width?: number
  readonly height?: number
  readonly status?: 'loading' | 'unavailable' | 'failed'
  readonly statusMessage?: string
  readonly statusCaption?: string
  /** Keep the initial file's picture space fixed while its selection and decode finish. */
  readonly reservePanel?: true
  /** Total image count for a list or pageable execution output. */
  readonly count?: number
  /** Zero-based page for a pageable execution output. */
  readonly index?: number
  /** Space below the picture for the host's saved-file caption strip. */
  readonly savedCaptionHeight?: number
  /** The host draws this picture's stepping, Download and Open in its caption row. */
  readonly captionControls?: true
  /** Recipe-proven imagery retained from an older run, or a locally
   * computed mirror estimate standing in until real output arrives. */
  readonly state?: 'cached' | 'estimate'
}

/** node id -> preview panel content. */
export type PreviewMap = Readonly<Record<string, NodePreview>>

/** Complete caption facts, shared by painting and hover when some do not fit. */
export function previewCaptionParts(preview: NodePreview): string[] {
  const state = preview.state === 'cached' ? 'from earlier' : preview.state === 'estimate' ? '\u2248 before running' : undefined
  const count = (preview.count ?? 0) > 1 ? `${(preview.index ?? 0) + 1}/${preview.count}` : undefined
  const dimensions = preview.status === undefined && Number.isFinite(preview.width) && (preview.width ?? 0) > 0 &&
    Number.isFinite(preview.height) && (preview.height ?? 0) > 0
    ? `${Math.round(preview.width!)} x ${Math.round(preview.height!)}` : undefined
  const color = preview.colorTransform === undefined ? undefined : `Preview color: ${preview.colorTransform}`
  return [state, count, preview.caption ?? dimensions, color].filter((part): part is string => part !== undefined)
}

/** One unambiguous text or scalar result projected into a node body. */
export interface NodeOutputText {
  readonly text: string
  /** Generated facts about a value, rather than the value's own text. */
  readonly summary?: true
  /** Reserve the result box without claiming that an unknown value is empty. */
  readonly unknown?: true
  /** Existing execution value is no longer proven current for this document. */
  readonly stale?: true
  /** A schema-declared mirror could not render the current value. */
  readonly error?: true
}

/** node id -> automatic Standard-view text or scalar result surface. */
export type OutputTextMap = Readonly<Record<string, NodeOutputText>>

/**
 * Ready media takes priority over text such as the frame rate in a
 * minimized node's independently opened preview.
 */
export function minimizedStripContent(
  preview: NodePreview | undefined,
  text: NodeOutputText | undefined,
): 'media' | 'text' | undefined {
  if (preview?.status === undefined &&
      (preview?.image !== undefined || preview?.src !== undefined || preview?.audio !== undefined)) return 'media'
  return text === undefined ? undefined : 'text'
}

/**
 * True when a preview has something to open under its caption row: a
 * decoded picture, or a ready video, audio or 3D player the host mounts. A
 * pending or failed preview is only its caption row, which says so, except
 * for an executed output (it has a page index) or a list, whose host
 * controls (the pager, the output viewer, the original's download) need the
 * panel to stay.
 */
export function previewHasPanel(preview: NodePreview): boolean {
  return (preview.status === undefined && (preview.image !== undefined || preview.src !== undefined || preview.value !== undefined)) ||
    preview.reservePanel === true || preview.index !== undefined || (preview.count ?? 0) > 1 || preview.download !== undefined
}

export interface PreviewRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Split a preview into its top caption and media, reserving any bottom strip. */
export function splitPreviewRect(
  rect: PreviewRect,
  captionHeight: number,
  footerHeight = 0,
): { readonly media: PreviewRect; readonly caption: PreviewRect } {
  const height = Math.max(0, Math.min(rect.height, captionHeight))
  return {
    media: { x: rect.x, y: rect.y + height, width: rect.width, height: Math.max(0, rect.height - height - footerHeight) },
    caption: { x: rect.x, y: rect.y, width: rect.width, height },
  }
}

/** True when both preview dimensions are finite and positive. Decoded image
 * metadata is external data: NaN passes every `<= 0` guard and would poison
 * rect geometry (and through it scene visual bounds). */
const usableDims = (p: Pick<NodePreview, 'width' | 'height'>): boolean =>
  Number.isFinite(p.width) && (p.width ?? 0) > 0 && Number.isFinite(p.height) && (p.height ?? 0) > 0

/**
 * The animation frame on display at `timeMs`, cycling the ring at its fps.
 * Empty ring slots fall back to the nearest earlier filled slot (frames
 * arrive a few at a time), and a fully empty ring yields undefined.
 */
export function animationFrameAt(
  animation: NodePreviewAnimation,
  timeMs: number,
): CanvasImageSource | undefined {
  const count = animation.frames.length
  if (count < 1 || !Number.isFinite(timeMs)) return undefined
  const slot = Math.floor((Math.max(0, timeMs) / 1000) * animation.fps) % count
  for (let back = 0; back < count; back++) {
    const frame = animation.frames[(slot - back + count) % count]
    if (frame !== undefined) return frame
  }
  return undefined
}

/** Contain-fit placement of the source image inside the panel rect. The
 * source scales up as well as down so a low-resolution preview fills the
 * panel instead of floating at its native size. */
export function containRect(rect: PreviewRect, preview: Pick<NodePreview, 'width' | 'height'>): PreviewRect {
  if (!usableDims(preview)) return rect
  const width = preview.width!
  const height = preview.height!
  const scale = Math.min(rect.width / width, rect.height / height)
  const w = width * scale
  const h = height * scale
  return { x: rect.x + (rect.width - w) / 2, y: rect.y + (rect.height - h) / 2, width: w, height: h }
}

/** Decoded file dimensions, independent of an element's CSS layout. */
export function imageDimensions(image: CanvasImageSource): { width: number; height: number } {
  return 'naturalWidth' in image
    ? { width: image.naturalWidth, height: image.naturalHeight }
    : 'videoWidth' in image
      ? { width: image.videoWidth, height: image.videoHeight }
      : 'displayWidth' in image
        ? { width: image.displayWidth, height: image.displayHeight }
        : { width: typeof image.width === 'number' ? image.width : image.width.baseVal.value,
            height: typeof image.height === 'number' ? image.height : image.height.baseVal.value }
}

/** Fit the whole picture, or the whole upstream kept region, inside its frame. */
export function paintContainedImage(ctx: CanvasRenderingContext2D, image: CanvasImageSource, rect: PreviewRect, sourceBox?: PreviewRect): void {
  const fit = containRect(rect, sourceBox ?? imageDimensions(image))
  if (sourceBox === undefined) ctx.drawImage(image, fit.x, fit.y, fit.width, fit.height)
  else ctx.drawImage(image, sourceBox.x, sourceBox.y, sourceBox.width, sourceBox.height, fit.x, fit.y, fit.width, fit.height)
}

/** Fit the drawing without changing the search preview's surrounding text. */
export function searchNodePreviewViewport(node: { readonly width: number; readonly height: number }, width: number, height = Infinity) {
  const { inset, maxScale } = canvasPaintTokens.preview.search
  const scale = Math.min(maxScale, Math.max(1, width - inset * 2) / node.width, Math.max(1, height - inset * 2) / node.height)
  return {
    width,
    height: Math.ceil(node.height * scale + inset * 2),
    x: (width - node.width * scale) / 2,
    y: inset,
    scale,
  }
}

/**
 * Geometry of a picture's caption row when the host draws its controls:
 * where they may start (after the arrow and "Preview" label), and how wide
 * the chevrons, count and icon buttons are together. Widths of text come
 * from `labelWidth` and `countWidth`, measured in the caption's fonts.
 */
export function pictureCaptionControls(
  captionHeight: number,
  labelWidth: number,
  parts: { readonly countWidth?: number | undefined; readonly download: boolean; readonly open: boolean },
): { readonly start: number; readonly width: number } {
  const caption = canvasPaintTokens.preview.caption
  const controls = caption.controls
  const button = captionHeight - controls.buttonInset * 2
  const items = [
    ...(parts.countWidth === undefined ? [] : [button, parts.countWidth + controls.countPadding * 2, button]),
    ...(parts.download ? [button] : []),
    ...(parts.open ? [button] : []),
  ]
  return {
    start: caption.padLeft + canvasPaintTokens.node.section.arrowHalfWidth * 2 + caption.gap + labelWidth + caption.gap,
    width: items.reduce((sum, item) => sum + item, 0) + Math.max(0, items.length - 1) * controls.gap + controls.buttonInset,
  }
}
