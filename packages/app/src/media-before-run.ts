import { assetRenditionUrl } from '@dinkster/client'
import { allRowsOf, asNodeId, asPortId, buildGraphConnectivity, elaborateInterface, elabInputsOf, elabOutputsOf, isAssetRefValue, mirroredInput, parseTypedLiteralWire, supportsOutputRepresentation, type AssetRef, type CompanionSource, type ElaboratedEditor, type ElaboratedInterface, type Json, type OccurrenceNode, type OccurrencePlace, type OccurrenceWalker, type OutputRepresents, valueKeyOf } from '@dinkster/core'

/**
 * The picture of a file chosen upstream, before any run: a node whose output
 * declares `represents` holds the file, and the nodes between it and the
 * reader each add the edit their own fields make.
 */

/** One edit a node makes to the media that passes through it. */
export type MediaEdit =
  /** `length` 0 keeps the rest; `time` counts seconds and `frames` counts frames. */
  | { readonly kind: 'trim'; readonly unit: 'time' | 'frames'; readonly start: number; readonly length: number }
  /** Crop's own fields; the box is worked out against the size when the picture is drawn. */
  | { readonly kind: 'crop'; readonly setBy: 'rectangle' | 'edges'; readonly unit: 'pixels' | 'percent'; readonly numbers: readonly [number, number, number, number]; readonly multipleOf: number }
  /**
   * A frame window: frames resampled to `fps` (0 keeps the source rate), then
   * `count` frames from `start` (0 keeps the rest), then `pick`; `width` and
   * `height` resize the result. Zero follows the other side; an omitted
   * automatic file dimension in a saved window keeps its source size.
   */
  | { readonly kind: 'frames'; readonly start: number; readonly count: number; readonly pick: FramePick; readonly fps: number; readonly width: number | 'source'; readonly height: number | 'source'; readonly fit?: readonly [number, number, number] }

export function pictureFactsMode(rendition: string, edits: readonly MediaEdit[]) {
  if (rendition !== 'video') return 'file'
  return edits.some(edit => edit.kind === 'frames' || (edit.kind === 'trim' && (edit.start !== 0 || edit.length !== 0)))
    ? 'video' : 'preview'
}

/** Which frames of a window are kept. */
export type FramePick =
  | { readonly kind: 'every-nth'; readonly nth: number }
  /** Both ends are kept; one frame keeps the first. */
  | { readonly kind: 'evenly-spaced'; readonly count: number }
  /** The same seed picks the same frames, kept in their own order. */
  | { readonly kind: 'random'; readonly count: number; readonly seed: number }

export interface MediaBeforeRun {
  readonly asset: AssetRef
  /** The `represents` rendition of the output that holds the file, such as `video`. */
  readonly rendition: string
  /** In order from the file to the reader. */
  readonly edits: readonly MediaEdit[]
}

/** The fields of a node's editor, by the editor's own part names, as known before a run. */
export interface MediaEditorParts {
  readonly params?: Readonly<Record<string, unknown>>
  /** A part's stored, default or known wired value; undefined when only a run knows it. */
  readonly field: (part: string) => Json | undefined
  /** The option one of the node's choices is set to. */
  readonly choice: (id: string) => string | undefined
}

/**
 * How an editor's node passes a picture through: the `reads` part its
 * picture comes from, and the edit its fields make (null for none, undefined
 * when only a run knows it).
 */
export interface MediaPassThrough {
  readonly source: string
  /** A folded output may reuse a picture, but must not prepare one. */
  readonly deferFoldedOutput?: boolean
  readonly edit: (parts: MediaEditorParts) => MediaEdit | null | undefined
}

const passThroughs = new Map<string, MediaPassThrough>()
// A walker belongs to one immutable document and resolver. Share the source
// and edits between remounts, never the player, pixels or permissions.
let pictures = new WeakMap<OccurrenceWalker, Map<string, MediaBeforeRun | undefined>>()

/** The declared editor's existing media transform, shared by pictures and facts. */
export const mediaPassThroughOf = (widgetType: string): MediaPassThrough | undefined => passThroughs.get(widgetType)

/** Both current outputs and retained run pictures obey the editor's folded policy. */
export function deferFoldedMediaOutput(elaborated: ElaboratedInterface | undefined, folded: boolean | undefined): boolean {
  return folded === true && elaborated?.items.some(item => item.kind === 'editor' &&
    item.inactiveOption !== true && mediaPassThroughOf(item.widget.widgetType)?.deferFoldedOutput) === true
}

/** Lets a node whose editor has this widget type pass the picture of a chosen file through itself. */
export function registerMediaPassThrough(widgetType: string, through: MediaPassThrough): () => void {
  passThroughs.set(widgetType, through)
  pictures = new WeakMap()
  return () => {
    if (passThroughs.get(widgetType) !== through) return
    passThroughs.delete(widgetType)
    pictures = new WeakMap()
  }
}

const number = (value: Json | undefined): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined

registerMediaPassThrough('TRIM', {
  source: 'video',
  deferFoldedOutput: true,
  edit: ({ field, choice }) => {
    const unit = choice('unit') === 'frames' ? 'frames' : 'time'
    const start = number(field(unit === 'frames' ? 'start_frame' : 'start_time'))
    const length = number(field(unit === 'frames' ? 'frame_count' : 'duration'))
    return start === undefined || length === undefined ? undefined : { kind: 'trim', unit, start, length }
  },
})

registerMediaPassThrough('CROP', {
  source: 'input',
  deferFoldedOutput: true,
  edit: ({ field, choice }) => {
    const setBy = choice('set_by') ?? 'edges'
    if (setBy !== 'rectangle' && setBy !== 'edges') return undefined
    const numbers = (setBy === 'rectangle' ? ['x', 'y', 'width', 'height'] : ['left', 'top', 'right', 'bottom']).map((part) => number(field(part)))
    const multipleOf = number(field('multiple_of'))
    const unit = field('unit')
    if (numbers.some((value) => value === undefined) || multipleOf === undefined || (unit !== 'pixels' && unit !== 'percent')) return undefined
    return { kind: 'crop', setBy, unit, numbers: numbers as unknown as readonly [number, number, number, number], multipleOf }
  },
})

/** A file editor binds the standalone operations to separate scopes, in execution order. */
export function editorEdits(through: MediaPassThrough, parts: MediaEditorParts): MediaEdit[] | undefined {
  if (!parts.params?.['videoEdits']) {
    const edit = through.edit(parts)
    return edit === undefined ? undefined : edit === null ? [] : [edit]
  }
  const edits: MediaEdit[] = []
  for (const [scope, kind] of [['trim', 'TRIM'], ['crop', 'CROP'], ['frames', 'VIDEO_FRAMES']] as const) {
    if (scope === 'crop' && parts.params['singleRange']) continue
    const soleRange = scope === 'trim' && parts.params['singleRange'] === true
    const window = scope === 'frames' && parts.choice(scope) === 'window'
    if (!soleRange && !window && parts.choice(scope) !== 'on') continue
    const edit = passThroughs.get(kind)?.edit({
      ...parts,
      ...(window ? { params: { ...parts.params, singleRange: false } } : {}),
      field: part => parts.field(scope === 'frames' ? `frames.${part}` : part),
      choice: id => parts.choice(soleRange ? id : `${scope}.${id}`),
    })
    if (edit === undefined) return undefined
    if (soleRange && edit?.kind === 'trim' && edit.start === 0 && edit.length === 0) continue
    if (edit) edits.push(edit)
  }
  return edits
}

/** Where a picture is read: a node's input or output in one occurrence of its graph. */
export type MediaPlace = OccurrencePlace & { readonly nodeId: string } & ({ readonly inputId: string } | { readonly outputId: string })

function mediaInterface(walker: OccurrenceWalker, place: OccurrencePlace, { graph, schema, node }: OccurrenceNode) {
  const incoming = (inputId: string) => walker.arrivingAt({ ...place, nodeId: node.id, inputId })
  const connectivity = buildGraphConnectivity(graph)(node.id)
  return elaborateInterface(schema, node, {
    ...connectivity,
    isInputConnected: id => connectivity.isInputConnected(id) || incoming(id) !== undefined,
  }, {
    incomingValue: id => {
      const source = incoming(id)?.trace?.source
      return source?.kind === 'literal' ? parseTypedLiteralWire(source.value)?.value ?? source.value : undefined
    },
  })
}

/**
 * The chosen file whose picture reaches a node's input or output, with the
 * edits on the way; undefined when only a run knows what arrives there. The
 * trace crosses subgraph walls, so a node shows the same picture whether its
 * subgraph is open in place, open in its own tab, or closed.
 */
export function mediaBeforeRun(walker: OccurrenceWalker, at: MediaPlace): MediaBeforeRun | undefined {
  let known = pictures.get(walker)
  if (!known) pictures.set(walker, known = new Map())
  const key = JSON.stringify([at.graphId, at.instancePath, at.nodeId, 'inputId' in at ? ['input', at.inputId] : ['output', at.outputId]])
  if (!known.has(key)) known.set(key, tracePicture(walker, at))
  return known.get(key)
}

function tracePicture(walker: OccurrenceWalker, at: MediaPlace): MediaBeforeRun | undefined {
  const literal = (place: OccurrencePlace, nodeId: string, tap: string): Json | undefined => {
    const source = walker.sourceOf({ ...place, endpoint: { node: asNodeId(nodeId), tap: asPortId(tap) } })
    return source?.kind === 'literal' ? (parseTypedLiteralWire(source.value)?.value ?? source.value) as Json : undefined
  }
  const edits: MediaEdit[] = []
  const visited = new Set<string>()
  let imageRendition: 'decoded-image' | 'decoded-image-rgb' | undefined
  let place: OccurrencePlace = { graphId: at.graphId, instancePath: at.instancePath }
  let current: { readonly nodeId: string } & ({ readonly inputId: string } | { readonly outputId: string }) = at
  for (;;) {
    const source = walker.sourceOf({ ...place, endpoint: 'inputId' in current
      ? { node: asNodeId(current.nodeId), tap: asPortId(current.inputId) }
      : { node: asNodeId(current.nodeId), port: asPortId(current.outputId) } })
    if (source?.kind === 'literal') {
      const value = parseTypedLiteralWire(source.value)?.value ?? source.value
      return isAssetRefValue(value) && (value.mediaType.startsWith('image/') || (!imageRendition && value.mediaType.startsWith('video/')))
        ? { asset: value as unknown as AssetRef, rendition: imageRendition ?? (value.mediaType.startsWith('video/') ? 'video' : 'image'), edits: edits.reverse() }
        : undefined
    }
    if (source?.kind !== 'producer') return undefined
    const at = { graphId: source.graphId ?? place.graphId, instancePath: source.instancePath ?? place.instancePath }
    const key = JSON.stringify([at.graphId, at.instancePath, source.node, source.output])
    if (visited.has(key)) return undefined
    visited.add(key)
    const found = walker.nodeOf({ ...at, nodeId: source.node })
    if (found === undefined) return undefined
    const { node: producer, schema } = found
    const rows = allRowsOf(schema.body)
    const passesMedia = rows.some(row => row.kind === 'editor' && passThroughs.has(row.widget.widgetType))
    // A generated picture has no chosen file to trace, regardless of its active rows.
    if (!passesMedia && !rows.some(row => row.kind === 'output' && (row.represents !== undefined || row.mirror !== undefined))) return undefined
    const elaborated = mediaInterface(walker, at, found)
    const port = elabOutputsOf(elaborated).find((output) => output.address.port === source.output && output.kept === undefined && output.wireable !== false)
    if (!port) return undefined
    const output = port.spec
    if (output.mirror !== undefined) {
      const inputId = mirroredInput(schema, elaborated, port)
      if (inputId === undefined) return undefined
      place = at
      current = { nodeId: producer.id, inputId }
      continue
    }
    if (output.type.kind === 'concrete' && !['IMAGE', 'MASK', 'VIDEO'].includes(output.type.name)) return undefined
    const choice = (id: string): string | undefined => producer.dynamic?.[id]?.selected
    // The editor in the options the node's choices are set to; its parts are
    // the flattened ids of the rows it names in its own scope.
    const editor = passesMedia
      ? elaborated.items.find((item): item is ElaboratedEditor =>
        item.kind === 'editor' && item.inactiveOption !== true && passThroughs.has(item.widget.widgetType))
      : undefined
    const through = editor === undefined ? undefined : passThroughs.get(editor.widget.widgetType)!
    const row = (part: string): string | undefined => editor!.parts.writes[part] ?? editor!.parts.reads[part]
    const operations = through && editorEdits(through, {
      params: editor!.widget.options,
      field: (part) => { const id = row(part); return id === undefined ? undefined : literal(at, producer.id, id) },
      choice,
    })
    if (through !== undefined && operations === undefined) return undefined
    const input = through === undefined ? undefined : editor!.parts.reads[through.source]
    const value = input === undefined ? undefined : literal(at, producer.id, input)
    for (const edit of operations?.reverse() ?? []) {
      if (edit.kind !== 'frames' || !isAssetRefValue(value)) {
        edits.push(edit)
        continue
      }
      // Tracing has no file facts yet. Defer the file's automatic size until
      // applyMediaEdits, without treating an explicit zero as an omission.
      const side = (part: 'width' | 'height') => {
        const id = row(`frames.${part}`) ?? row(part)
        return id && elabInputsOf(elaborated).some(input => valueKeyOf(input) === id && input.automatic?.state === 'default')
          ? 'source' : edit[part]
      }
      edits.push({ ...edit, width: side('width'), height: side('height') })
    }
    const represents = output.represents
    if (represents !== undefined && typeof represents.rendition === 'string') {
      if (represents.applies !== undefined && !Object.entries(represents.applies).every(([id, choices]) =>
        choices.includes(choice(id) ?? ''))) return undefined
      if (supportsOutputRepresentation(represents)) {
        // Keep cannot recover alpha discarded anywhere along the wire.
        if (imageRendition !== 'decoded-image-rgb') imageRendition = represents.rendition
        place = at
        current = { nodeId: producer.id, inputId: represents.input }
        continue
      }
      if (imageRendition !== undefined) return undefined
      // A file row can instead carry a wired VIDEO. Follow that editor source
      // upstream without falling back to the dormant file behind the wire.
      const file = represents.input === input ? value : literal(at, producer.id, represents.input)
      if (isAssetRefValue(file)) return { asset: file as unknown as AssetRef, rendition: represents.rendition, edits: edits.reverse() }
      if (represents.input !== input) return undefined
    }
    if (input === undefined) return undefined
    if (isAssetRefValue(value) && !imageRendition) return { asset: value as unknown as AssetRef,
      rendition: value.mediaType.startsWith('video/') ? 'video' : 'image', edits: edits.reverse() }
    place = at
    current = { nodeId: producer.id, inputId: input }
  }
}

/**
 * The file a producer's output stands for, such as Load Image's chosen file,
 * read in the producer's own occurrence; undefined when the output stands for
 * no file under the choices the node is set to, or only a run knows it.
 */
export function representedFileOf(walker: OccurrenceWalker, source: Extract<CompanionSource, { kind: 'producer' }>, at: OccurrencePlace):
  { readonly value: Json; readonly represents: OutputRepresents } | undefined {
  const place = { graphId: source.graphId ?? at.graphId, instancePath: source.instancePath ?? at.instancePath }
  const found = walker.nodeOf({ ...place, nodeId: source.node })
  // Generated outputs cannot represent a file under any choice. Avoid rebuilding
  // connectivity and elaborating their producers on every progress frame.
  if (found === undefined || !allRowsOf(found.schema.body).some(row => row.kind === 'output' && row.represents !== undefined)) return undefined
  const represents = elabOutputsOf(mediaInterface(walker, place, found))
    .find((output) => output.address.port === source.output)?.spec.represents
  if (represents === undefined) return undefined
  if (represents.applies !== undefined && !Object.entries(represents.applies).every(([id, choices]) =>
    choices.includes(found.node.dynamic?.[id]?.selected ?? ''))) return undefined
  const chosen = walker.sourceOf({ ...place, endpoint: { node: asNodeId(found.node.id), tap: asPortId(represents.input) } })
  return chosen?.kind === 'literal' ? { value: (parseTypedLiteralWire(chosen.value)?.value ?? chosen.value) as Json, represents } : undefined
}

/** What a file looks like after its edits. */
export interface EditedMedia {
  readonly width: number
  readonly height: number
  /** The kept box in the file's own pixels. */
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  /** The file's frames that are kept, by index from 0; undefined when no edit changes the frames. */
  readonly frames: readonly number[] | undefined
  /** The rate the kept frames play at; undefined when not known. */
  readonly fps: number | undefined
  /** Audio cuts on the original clock, before rounding to kept pictures. */
  readonly sourceTrim?: { offset: number; duration: number }
  /** Canonical VIDEO operations for the same edit, rendered by the engine. */
  readonly videoEdits?: readonly Json[]
}

export function editedMediaUrl(url: string, media: EditedMedia): string {
  return media.videoEdits === undefined ? url : assetRenditionUrl(url, 'video', { edits: JSON.stringify(media.videoEdits) })
}

export interface LocalVideoWindow {
  readonly offset: number
  readonly duration: number
  readonly firstPicture?: number
  readonly sourceDuration: number
  readonly width: number
  readonly height: number
  readonly box: EditedMedia['box']
}

/** A native audio clock can only follow one contiguous, unretimed source interval. */
export function localVideoWindow(facts: Partial<Record<'nativeClock' | 'frames' | 'duration' | 'fps' | 'width' | 'height', number>>,
  media: EditedMedia, edits: readonly MediaEdit[], surface: 'editor' | 'output' = 'editor'): LocalVideoWindow | undefined {
  if (facts.nativeClock !== 1) return
  // Only the output transport tracks the audio cut separately from the first picture.
  if (surface === 'output' && media.sourceTrim) {
    const pictures = contiguousVideoWindow(facts, media, [])
    if (!pictures) return
    return { ...pictures, ...media.sourceTrim, firstPicture: pictures.offset - media.sourceTrim.offset }
  }
  return contiguousVideoWindow(facts, media, edits)
}

function contiguousVideoWindow(facts: Parameters<typeof localVideoWindow>[0], media: EditedMedia, edits: readonly MediaEdit[]): LocalVideoWindow | undefined {
  const { fps, frames, duration, width, height } = facts
  if (!fps || !frames || !duration || !width || !height || fps !== media.fps) return
  const aligned = (seconds: number) => Math.abs(seconds * fps - Math.round(seconds * fps)) < 1e-6
  if (edits.some(edit => edit.kind === 'frames'
    ? edit.pick.kind !== 'every-nth' || edit.pick.nth !== 1 || edit.fps !== 0 && edit.fps !== fps
    : edit.kind === 'trim' && edit.unit === 'time' && (!aligned(edit.start) || !aligned(edit.length)))) return
  const first = media.frames?.[0] ?? 0, count = media.frames?.length ?? frames
  if (!count || first < 0 || first + count > frames || media.frames?.some((at, i) => at !== first + i)) return
  return { offset: first / fps, duration: count / fps, sourceDuration: duration, width, height, box: media.box }
}

/** Reuse a decoded sample only when both its pixels and relative timing stay identical. */
export function videoSampleKey(url: string, facts: Parameters<typeof localVideoWindow>[0] & { readonly unevenFrames?: number }, media: EditedMedia, edits: readonly MediaEdit[]):
  ((index: number) => string | undefined) | undefined {
  if (facts.unevenFrames !== 0) return
  const window = contiguousVideoWindow(facts, media, edits)
  if (!window) return
  const presentation = media.videoEdits?.filter(edit => typeof edit === 'object' && edit !== null && ('crop' in edit || 'scale' in edit))
  return index => {
    const count = media.frames?.length ?? facts.frames!
    if (!Number.isSafeInteger(index) || index < 0 || index >= count) return
    return JSON.stringify([url, media.frames?.[index] ?? index, index, media.fps, media.box, media.width, media.height, presentation])
  }
}

/** Whole pixels round halves up, the same way Crop does in a run. */
export const roundHalfUp = (value: number): number => Math.floor(value + 0.5)

/**
 * The box Crop keeps from a picture of `width` x `height`, as a run works it
 * out: the typed box, clipped to the picture, then shrunk toward its own
 * middle to a multiple; a video's cut is then evened as the engine does.
 * A string says why the crop keeps nothing.
 */
export function cropBox(edit: Extract<MediaEdit, { kind: 'crop' }>, width: number, height: number, video = false):
  { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | string {
  let [first, second, third, fourth] = edit.numbers
  if (edit.unit === 'percent') {
    first = first * width / 100; third = third * width / 100
    second = second * height / 100; fourth = fourth * height / 100
  }
  const typed = edit.setBy === 'rectangle'
    ? [roundHalfUp(first), roundHalfUp(second), roundHalfUp(first) + roundHalfUp(third), roundHalfUp(second) + roundHalfUp(fourth)]
    : [roundHalfUp(first), roundHalfUp(second), width - roundHalfUp(third), height - roundHalfUp(fourth)]
  const left = Math.max(0, typed[0]!); const top = Math.max(0, typed[1]!)
  const right = Math.min(width, typed[2]!); const bottom = Math.min(height, typed[3]!)
  if (right <= left || bottom <= top) return `the crop keeps nothing of the ${width} x ${height} picture`
  const multiple = Math.max(1, Math.floor(edit.multipleOf))
  const snap = (start: number, end: number, size: number): [number, number] => {
    const length = end - start
    const kept = Math.min(size, Math.max(multiple, Math.floor(length / multiple) * multiple))
    const from = Math.min(Math.max(0, start + Math.floor((length - kept) / 2)), size - kept)
    return [from, kept]
  }
  const [x, keptWidth] = snap(left, right, width)
  const [y, keptHeight] = snap(top, bottom, height)
  if (!video) return { x, y, width: keptWidth, height: keptHeight }
  // A video cut moves the corner down to even pixels and evens the size, the
  // engine's crop_rectangle; a cut that evens to nothing keeps the whole frame.
  const evenX = Math.floor(Math.min(x, width - 1) / 2) * 2
  const evenY = Math.floor(Math.min(y, height - 1) / 2) * 2
  const clippedWidth = Math.min(keptWidth, width - evenX)
  const clippedHeight = Math.min(keptHeight, height - evenY)
  if (evenX === 0 && evenY === 0 && clippedWidth === width && clippedHeight === height) return { x: 0, y: 0, width, height }
  const evenWidth = Math.floor(clippedWidth / 2) * 2
  const evenHeight = Math.floor(clippedHeight / 2) * 2
  return evenWidth > 0 && evenHeight > 0 ? { x: evenX, y: evenY, width: evenWidth, height: evenHeight } : { x: 0, y: 0, width, height }
}

/** Rounds halves to the even neighbour, as Python's `round` does. */
const roundHalfEven = (value: number): number => {
  const floor = Math.floor(value)
  const fraction = value - floor
  return fraction > 0.5 || (fraction === 0.5 && floor % 2 !== 0) ? floor + 1 : floor
}

/**
 * The positions a window of `length` frames keeps, in order, as a run picks
 * them, with ComfyUI's Sample Video Frame arithmetic: evenly spaced positions
 * round halves to even and one frame keeps the middle; a random pick is
 * NumPy's `RandomState(seed % (2**32 - 1)).choice(length, count, replace=False)`, sorted.
 */
export function pickFrames(length: number, pick: FramePick): number[] {
  if (pick.kind === 'every-nth') {
    const step = Math.max(1, Math.floor(pick.nth))
    return Array.from({ length: Math.ceil(length / step) }, (_, index) => index * step)
  }
  const count = Math.min(length, Math.max(0, Math.floor(pick.count)))
  if (pick.kind === 'evenly-spaced') {
    return count === 1 ? [Math.floor(length / 2)] : Array.from({ length: count }, (_, index) => roundHalfEven(index * (length - 1) / (count - 1)))
  }
  // MT19937 seeded with one 32-bit word, then the first `count` of a
  // permutation by NumPy's legacy shuffle with masked rejection sampling.
  const all = Array.from({ length }, (_, index) => index)
  const modulus = 4294967295n
  const state = new Uint32Array(624)
  state[0] = Number(((BigInt(Math.trunc(pick.seed)) % modulus) + modulus) % modulus)
  for (let index = 1; index < 624; index++) {
    const previous = state[index - 1]!
    state[index] = Math.imul(1812433253, previous ^ (previous >>> 30)) + index
  }
  let position = 624
  const next = (): number => {
    if (position === 624) {
      for (let index = 0; index < 624; index++) {
        const mixed = (state[index]! & 0x80000000) | (state[(index + 1) % 624]! & 0x7fffffff)
        state[index] = state[(index + 397) % 624]! ^ (mixed >>> 1) ^ (mixed & 1 ? 0x9908b0df : 0)
      }
      position = 0
    }
    let value = state[position++]!
    value ^= value >>> 11
    value ^= (value << 7) & 0x9d2c5680
    value ^= (value << 15) & 0xefc60000
    return (value ^ (value >>> 18)) >>> 0
  }
  for (let index = length - 1; index > 0; index--) {
    let mask = index
    for (const shift of [1, 2, 4, 8, 16]) mask |= mask >>> shift
    let other: number
    do other = (next() & mask) >>> 0; while (other > index)
    ;[all[index], all[other]] = [all[other]!, all[index]!]
  }
  return all.slice(0, count).sort((a, b) => a - b)
}

/** An exact fraction, as the engine counts seconds; a number is read from its shortest decimal, as Python's `Fraction(str(x))`. */
type Ratio = readonly [bigint, bigint]
const gcd = (a: bigint, b: bigint): bigint => { a = a < 0n ? -a : a; while (b) [a, b] = [b, a % b]; return a }
const ratio = (num: bigint, den: bigint): Ratio => { const g = gcd(num, den) || 1n; return den < 0n ? [-num / g, -den / g] : [num / g, den / g] }
const ratioOf = (value: number): Ratio => {
  const [mantissa, exponent = '0'] = String(value).toLowerCase().split('e')
  const [whole, fraction = ''] = mantissa!.split('.')
  const shift = BigInt(Number(exponent) - fraction.length)
  const digits = BigInt(whole! + fraction)
  return shift >= 0n ? ratio(digits * 10n ** shift, 1n) : ratio(digits, 10n ** -shift)
}
const plus = (a: Ratio, b: Ratio): Ratio => ratio(a[0] * b[1] + b[0] * a[1], a[1] * b[1])
const times = (a: Ratio, b: Ratio): Ratio => ratio(a[0] * b[0], a[1] * b[1])
const below = (a: Ratio, b: Ratio): boolean => a[0] * b[1] < b[0] * a[1]
const floorOf = (a: Ratio): number => { const q = a[0] / a[1]; return Number(a[0] < 0n && q * a[1] !== a[0] ? q - 1n : q) }
/**
 * The rate frames are placed at: the nearest fraction to `fps` with a
 * denominator of at most 1001 (Python's `Fraction.limit_denominator`), which
 * recovers 24000/1001 and 30000/1001 from their decimals. The engine's
 * `picture_rate` in `dinkster_values/file_facts.py` (Dinkster) follows the same
 * rule to count frames that sit off this spacing; change both together.
 */
function pictureRate(fps: number): Ratio {
  const exact = ratioOf(fps)
  const limit = 1001n
  if (exact[1] <= limit) return exact
  let [p0, q0, p1, q1] = [0n, 1n, 1n, 0n]
  let [n, d] = exact
  for (;;) {
    const a = n / d
    const q2 = q0 + a * q1
    if (q2 > limit) break
    ;[p0, q0, p1, q1] = [p1, q1, p0 + a * p1, q2]
    ;[n, d] = [d, n - a * d]
  }
  const k = (limit - q0) / q1
  return 2n * d * (q0 + k * q1) <= exact[1] ? ratio(p1, q1) : ratio(p0 + k * p1, q0 + k * q1)
}
const half: Ratio = [1n, 2n]
const zero: Ratio = [0n, 1n]

/**
 * Applies the edits to a file of the given size, length and frame rate, the
 * way a run applies them. A string says which edit keeps nothing.
 * A known media kind takes precedence over timing facts: stills have frames too.
 *
 * Trims follow the run step by step: Trim Video turns frames into seconds
 * over the frames that reach it (round(duration * fps)), and a trim at
 * start 0 keeping the rest passes the video on. The engine resolves each
 * trim against what the trims before it kept, as trim_window does: a start
 * before 0 counts from that end, it keeps `min(duration, what is left)` from
 * the start, and the frames whose times fall in that window, compared in the
 * stream's ticks when the file's facts give them. When the facts say some
 * frames sit off even spacing, a trim gives only a run knows.
 */
export function applyMediaEdits(facts: { readonly width: number; readonly height: number; readonly duration?: number; readonly fps?: number; readonly frameCount?: number; readonly tickRate?: number; readonly startTime?: number; readonly unevenFrames?: number },
  edits: readonly MediaEdit[], video = facts.fps !== undefined || facts.duration !== undefined || facts.frameCount !== undefined): EditedMedia | string {
  let box = { x: 0, y: 0, width: facts.width, height: facts.height }
  let size = { width: facts.width, height: facts.height }
  const videoEdits: Json[] = []
  let fps = facts.fps !== undefined && facts.fps > 0 ? facts.fps : undefined
  const sourceCount = facts.frameCount ?? (fps !== undefined && facts.duration !== undefined ? Math.round(facts.duration * fps) : undefined)
  // The frames a trim works over (source indices at `fps`), their duration,
  // and the one trim a run holds on them.
  let base: number[] | undefined
  let baseDuration: Ratio | undefined = facts.duration !== undefined ? ratioOf(facts.duration)
    : sourceCount !== undefined && fps !== undefined ? ratio(BigInt(sourceCount) * pictureRate(fps)[1], pictureRate(fps)[0]) : undefined
  // The window the trims so far keep, in seconds of the frames above.
  let held: { start: Ratio; length: Ratio } | undefined
  let changed = false
  const unknownLength = 'the length of the video is not known before a run'
  // Bound retained index arrays, not the source clock or the position of a cut.
  const indexBytes = 64 * 1024 * 1024
  const tooMany = 'the frame selection is too large to preview before a run'
  const current = () => {
    const length = base?.length ?? sourceCount
    if (length === undefined || !Number.isSafeInteger(length)) return unknownLength
    if (held === undefined) return { start: 0, length }
    const rate = pictureRate(fps!)
    const start = held.start
    const end = plus(start, held.length)
    const time = (index: number): Ratio => ratio(BigInt(index) * rate[1], rate[0])
    // Presentation times are monotone, including when multiple pictures share a tick.
    const boundary = (before: (index: number) => boolean) => {
      let lo = 0, hi = length
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2)
        if (before(mid)) lo = mid + 1
        else hi = mid
      }
      return lo
    }
    if (facts.tickRate === undefined || base !== undefined) {
      const first = boundary((index) => below(time(index), start))
      return { start: first, length: boundary((index) => below(time(index), end)) - first }
    }
    // The engine compares stream ticks from where the stream starts: each
    // bound truncated to a tick, each frame at its own tick as the encoder
    // stamps it.
    const ticks = ratioOf(facts.tickRate)
    const origin = ratioOf(facts.startTime ?? 0)
    const tick = (seconds: Ratio): number => floorOf(times(plus(origin, seconds), ticks))
    const first = tick(start)
    const last = tick(end)
    const startTick = floorOf(plus(times(origin, ticks), half))
    const at = (index: number) => startTick + floorOf(plus(times(time(index), ticks), half))
    const from = boundary((index) => at(index) < first)
    return { start: from, length: boundary((index) => at(index) < last) - from }
  }
  const trim = (start: number, length: number): string | undefined => {
    if (start === 0 && length === 0) return undefined
    if (fps === undefined) return unknownLength
    if (base === undefined && (facts.unevenFrames ?? 0) > 0) return 'the frames of this video are not evenly spaced, so only a run knows which frames a trim keeps'
    if (baseDuration === undefined) return unknownLength
    // The engine's trim_window on what the trims before kept.
    const from = held?.start ?? zero, available = held?.length ?? baseDuration
    let offset = ratioOf(start)
    if (below(offset, zero)) offset = below(plus(available, offset), zero) ? zero : plus(available, offset)
    const left = below(offset, available) ? plus(available, times(offset, [-1n, 1n])) : zero
    const wanted = ratioOf(length)
    const selected = length > 0 && below(wanted, left) ? wanted : left
    if (!below(zero, selected)) return 'the edits keep no frames'
    held = { start: plus(from, offset), length: selected }
    changed = true
    return undefined
  }
  for (const edit of edits) {
    if (edit.kind === 'crop') {
      const cut = cropBox(edit, size.width, size.height, video)
      if (typeof cut === 'string') return cut
      if (video) videoEdits.push({ crop: cut })
      const scaleX = box.width / size.width
      const scaleY = box.height / size.height
      box = { x: box.x + cut.x * scaleX, y: box.y + cut.y * scaleY, width: cut.width * scaleX, height: cut.height * scaleY }
      size = { width: cut.width, height: cut.height }
    } else if (edit.kind === 'trim' && edit.unit === 'time') {
      const failed = trim(edit.start, edit.length)
      if (failed !== undefined) return failed
      if (edit.start !== 0 || edit.length !== 0) videoEdits.push({ trim: { start_time: edit.start, duration: edit.length } })
    } else if (edit.kind === 'trim') {
      if (fps === undefined) return unknownLength
      const rate = pictureRate(fps)
      // Trim Video counts what reaches it as round(duration * fps); not
      // strict, a start past the end keeps the last frame and a count stops at the end.
      const duration = held === undefined ? baseDuration : held.length
      let start = edit.start
      let count = edit.length
      if (duration !== undefined) {
        const total = floorOf(plus(times(duration, rate), half))
        start = Math.min(start, Math.max(total - 1, 0))
        if (count > 0) count = Math.min(count, total - start)
      }
      const startTime = Number(BigInt(start) * rate[1]) / Number(rate[0])
      const length = Number(BigInt(count) * rate[1]) / Number(rate[0])
      const failed = trim(startTime, length)
      if (failed !== undefined) return failed
      if (startTime !== 0 || length !== 0) videoEdits.push({ trim: { start_time: startTime, duration: length } })
    } else {
      const before = current()
      if (typeof before === 'string') return before
      const count = edit.pick.kind === 'every-nth' ? edit.count * Math.max(1, Math.floor(edit.pick.nth)) : edit.count
      if (edit.start !== 0 || (count !== 0 && count !== before.length) || (edit.fps !== 0 && edit.fps !== fps)
        || edit.pick.kind !== 'every-nth' || edit.pick.nth !== 1) {
        videoEdits.push({ frames: { start_frame: edit.start, frame_count: count, pick: edit.pick, fps: edit.fps } })
      }
      const rate = fps!
      const sampled = edit.fps > 0 ? Math.ceil(before.length * edit.fps / rate) : before.length
      const length = Math.max(0, Math.min(count || sampled, sampled - edit.start))
      const kept = edit.pick.kind === 'every-nth' ? Math.ceil(length / Math.max(1, Math.floor(edit.pick.nth))) : Math.min(length, edit.pick.count)
      const permutation = edit.pick.kind === 'random' ? length : 0
      if (!Number.isSafeInteger(length) || ((base?.length ?? 0) + permutation + 2 * kept) * 8 > indexBytes) return tooMany
      const picked = pickFrames(length, edit.pick)
      base = picked.map((index) => {
        const at = edit.start + index
        const source = before.start + (edit.fps > 0 ? Math.min(before.length - 1, Math.floor(at * rate / edit.fps)) : at)
        return base?.[source] ?? source
      })
      if (edit.fps > 0) fps = edit.fps
      fps = edit.pick.kind === 'every-nth' ? fps! / Math.max(1, Math.floor(edit.pick.nth)) : length > 0 ? fps! * picked.length / length : fps
      baseDuration = fps !== undefined && fps > 0 ? ratio(BigInt(base.length) * pictureRate(fps)[1], pictureRate(fps)[0]) : undefined
      held = undefined
      changed = true
      // Fit the unrounded ratio once, then center-crop in source pixels as the resize kernel does.
      const multiple = edit.fit?.[0] ?? 1
      const fit = (value: number) => roundHalfUp(value / multiple) * multiple
      const w = edit.width === 'source' ? size.width : edit.width
      const h = edit.height === 'source' ? size.height : edit.height
      const width = fit(w || (h ? size.width * h / size.height : size.width))
      const height = fit(h || (w ? size.height * w / size.width : size.height))
      if (!width || !height) return 'The fitted frame size is too small.'
      if (width !== size.width || height !== size.height) {
        const beforeAspect = size.width / size.height, afterAspect = width / height
        const x = beforeAspect > afterAspect ? roundHalfEven((size.width - size.width * (afterAspect / beforeAspect)) / 2) : 0
        const y = beforeAspect < afterAspect ? roundHalfEven((size.height - size.height * (beforeAspect / afterAspect)) / 2) : 0
        // The asset rendition accepts crop and scale, and crop-mode scale rejects odd sizes.
        if (x || y) videoEdits.push({ crop: { x, y, width: size.width - 2 * x, height: size.height - 2 * y } })
        videoEdits.push({ scale: { width, height, fit: 'stretch', interpolation: 'bilinear' } })
        const dx = x * box.width / size.width, dy = y * box.height / size.height
        box = { x: box.x + dx, y: box.y + dy, width: box.width - 2 * dx, height: box.height - 2 * dy }
        size = { width, height }
      }
      if (edit.fit) {
        const [, step, extra] = edit.fit
        const kept = base.length - ((base.length - extra) % step + step) % step
        if (kept < Math.max(1, extra)) return 'The video has too few frames for this rule.'
        if (kept !== base.length) videoEdits.push({ frames: { frame_count: kept } })
        base = base.slice(0, kept)
        baseDuration = fps !== undefined && fps > 0 ? ratio(BigInt(base.length) * pictureRate(fps)[1], pictureRate(fps)[0]) : undefined
      }
      if (base.length === 0) return 'the edits keep no frames'
    }
  }
  const rendition = video ? { videoEdits } : {}
  if (!changed) return { width: size.width, height: size.height, box, frames: undefined, fps, ...rendition }
  const span = current()
  if (typeof span === 'string') return span
  if (span.length === 0) return 'the edits keep no frames'
  if (span.length * 8 > indexBytes) return tooMany
  const frames = base === undefined ? Array.from({ length: span.length }, (_, i) => span.start + i)
    : held === undefined ? base : base.slice(span.start, span.start + span.length)
  return { width: size.width, height: size.height, box, frames, fps, ...rendition,
    ...(video && held && !base && { sourceTrim: {
      offset: Number(held.start[0]) / Number(held.start[1]), duration: Number(held.length[0]) / Number(held.length[1]),
    } }) }
}

/** Where a wired Points value comes from: a value known now, or the node output a finished run holds. */
export type PointsBeforeRun = { readonly value: Json } | { readonly producer: Extract<CompanionSource, { kind: 'producer' }> }

/**
 * A Points value wired into `at`, known before a run when it was placed in a
 * Points node's picture (or is a stored value); otherwise the node that gives
 * it, whose output a finished run holds.
 */
export function pointsBeforeRun(walker: OccurrenceWalker, at: OccurrencePlace & { readonly nodeId: string; readonly inputId: string }): PointsBeforeRun | undefined {
  const source = walker.sourceOf({ ...at, endpoint: { node: asNodeId(at.nodeId), tap: asPortId(at.inputId) } })
  if (source?.kind === 'literal') return { value: (parseTypedLiteralWire(source.value)?.value ?? source.value) as Json }
  if (source?.kind !== 'producer') return undefined
  const found = walker.nodeOf({ graphId: source.graphId ?? at.graphId, instancePath: source.instancePath ?? at.instancePath, nodeId: source.node })
  if (found === undefined) return undefined
  const { node: producer, schema } = found
  const elaborated = elaborateInterface(schema, producer)
  // A picture that places points alone writes them to its "points" part.
  const editor = elaborated.items.find((item): item is ElaboratedEditor => item.kind === 'editor' && item.inactiveOption !== true
    && item.widget.options['points'] === true)
  const row = editor?.parts.writes['points']
  if (row === undefined) return { producer: source }
  const input = elabInputsOf(elaborated).find((item) => valueKeyOf(item) === row)
  const value = producer.values[row] ?? input?.spec.ext?.['default']
  return value === undefined ? undefined : { value: value as Json }
}
