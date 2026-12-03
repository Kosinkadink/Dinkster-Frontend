import { asNodeId, asPortId, companionSourceOf, effectiveWidgetDefault, elaborateInterface, elabInputsOf, isAssetRefValue, outputsOf, parseTypedLiteralWire, type AssetRef, type ElaboratedEditor, type GraphDef, type Json, type NodeSchema, valueKeyOf } from '@dinkster/core'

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
   * `height` (0 keeps the size) resize the result.
   */
  | { readonly kind: 'frames'; readonly start: number; readonly count: number; readonly pick: FramePick; readonly fps: number; readonly width: number; readonly height: number }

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
  readonly edit: (parts: MediaEditorParts) => MediaEdit | null | undefined
}

const passThroughs = new Map<string, MediaPassThrough>()

/** Lets a node whose editor has this widget type pass the picture of a chosen file through itself. */
export function registerMediaPassThrough(widgetType: string, through: MediaPassThrough): () => void {
  passThroughs.set(widgetType, through)
  return () => { if (passThroughs.get(widgetType) === through) passThroughs.delete(widgetType) }
}

const number = (value: Json | undefined): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined

registerMediaPassThrough('TRIM', {
  source: 'video',
  edit: ({ field, choice }) => {
    const unit = choice('unit') === 'frames' ? 'frames' : 'time'
    const start = number(field(unit === 'frames' ? 'start_frame' : 'start_time'))
    const length = number(field(unit === 'frames' ? 'frame_count' : 'duration'))
    return start === undefined || length === undefined ? undefined : { kind: 'trim', unit, start, length }
  },
})

registerMediaPassThrough('CROP', {
  source: 'input',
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

/**
 * The chosen file whose picture reaches `inputId` of `nodeId`, with the edits
 * on the way; undefined when only a run knows what arrives there.
 */
export function mediaBeforeRun(graph: GraphDef, resolve: (type: string) => NodeSchema | undefined, at: { readonly nodeId: string; readonly inputId: string }): MediaBeforeRun | undefined {
  // An unwired field with nothing stored holds what the node shows for it: an
  // automatic field's value in use, else its widget's default, in the scope
  // the node's choices make active.
  const defaultValue = (id: string, tap: string): Json | undefined => {
    const node = graph.nodes[id]
    const schema = node === undefined ? undefined : resolve(node.type)
    const input = schema === undefined ? undefined : elabInputsOf(elaborateInterface(schema, node!)).find((item) => valueKeyOf(item) === tap)
    if (input === undefined) return undefined
    return input.derivedValue ?? input.automatic?.value ?? (input.spec.widget === undefined ? undefined : effectiveWidgetDefault(input.spec.widget))
  }
  const literal = (nodeId: string, tap: string): Json | undefined => {
    const source = companionSourceOf(graph, { node: asNodeId(nodeId), tap: asPortId(tap) }, undefined, defaultValue, resolve)
    return source?.kind === 'literal' ? (parseTypedLiteralWire(source.value)?.value ?? source.value) as Json : undefined
  }
  const edits: MediaEdit[] = []
  const visited = new Set<string>()
  let current = { nodeId: at.nodeId, inputId: at.inputId }
  for (;;) {
    const source = companionSourceOf(graph, { node: asNodeId(current.nodeId), tap: asPortId(current.inputId) }, undefined, defaultValue, resolve)
    if (source?.kind !== 'producer' || visited.has(source.node)) return undefined
    visited.add(source.node)
    const producer = graph.nodes[source.node]
    const schema = producer === undefined ? undefined : resolve(producer.type)
    if (producer === undefined || schema === undefined) return undefined
    const choice = (id: string): string | undefined => producer.dynamic?.[id]?.selected
    // The editor in the options the node's choices are set to; its parts are
    // the flattened ids of the rows it names in its own scope.
    const editor = elaborateInterface(schema, producer).items.find((item): item is ElaboratedEditor =>
      item.kind === 'editor' && item.inactiveOption !== true && passThroughs.has(item.widget.widgetType))
    const through = editor === undefined ? undefined : passThroughs.get(editor.widget.widgetType)!
    const row = (part: string): string | undefined => editor!.parts.writes[part] ?? editor!.parts.reads[part]
    const edit = through?.edit({
      field: (part) => { const id = row(part); return id === undefined ? undefined : literal(producer.id, id) },
      choice,
    })
    if (through !== undefined && edit === undefined) return undefined
    if (edit) edits.push(edit)
    const represents = outputsOf(schema).find((output) => output.id === source.output)?.represents
    if (represents !== undefined) {
      if (represents.applies !== undefined && !Object.entries(represents.applies).every(([id, choices]) =>
        choices.includes(choice(id) ?? ''))) return undefined
      // The node that holds the file adds its own edit; its file input is not followed as a wire.
      const value = literal(producer.id, represents.input)
      return isAssetRefValue(value) ? { asset: value as unknown as AssetRef, rendition: represents.rendition, edits: edits.reverse() } : undefined
    }
    const input = through === undefined ? undefined : editor!.parts.reads[through.source]
    if (input === undefined) return undefined
    current = { nodeId: producer.id, inputId: input }
  }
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
  const all = Array.from({ length }, (_, index) => index)
  if (pick.kind === 'every-nth') return all.filter((index) => index % Math.max(1, Math.floor(pick.nth)) === 0)
  const count = Math.min(length, Math.max(0, Math.floor(pick.count)))
  if (pick.kind === 'evenly-spaced') {
    return count === 1 ? [Math.floor(length / 2)] : Array.from({ length: count }, (_, index) => roundHalfEven(index * (length - 1) / (count - 1)))
  }
  // MT19937 seeded with one 32-bit word, then the first `count` of a
  // permutation by NumPy's legacy shuffle with masked rejection sampling.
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

/**
 * Applies the edits to a file of the given size, length and frame rate, the
 * way a run applies them. A string says which edit keeps nothing.
 */
export function applyMediaEdits(facts: { readonly width: number; readonly height: number; readonly duration?: number; readonly fps?: number; readonly frameCount?: number },
  edits: readonly MediaEdit[]): EditedMedia | string {
  let box = { x: 0, y: 0, width: facts.width, height: facts.height }
  let size = { width: facts.width, height: facts.height }
  let fps = facts.fps !== undefined && facts.fps > 0 ? facts.fps : undefined
  const video = facts.fps !== undefined || facts.duration !== undefined || facts.frameCount !== undefined
  const sourceCount = facts.frameCount ?? (fps !== undefined && facts.duration !== undefined ? Math.round(facts.duration * fps) : undefined)
  let frames: number[] | undefined
  // A trim after a trim adds its start to the earlier one and replaces its length, as a run does.
  let trimmed: { readonly before: number[]; start: number; length: number } | undefined
  const windowOf = ({ before, start, length }: NonNullable<typeof trimmed>): number[] => {
    const rate = fps!
    const from = start < 0 ? Math.max(0, before.length / rate + start) : start
    const end = length > 0 ? from + length : Infinity
    return before.filter((_, index) => index / rate >= from - 1e-9 && index / rate < end - 1e-9)
  }
  const current = (): number[] | string => {
    if (trimmed !== undefined) {
      frames = windowOf(trimmed)
      trimmed = undefined
    }
    if (frames !== undefined) return frames
    if (sourceCount === undefined || fps === undefined) return 'the length of the video is not known before a run'
    return Array.from({ length: sourceCount }, (_, index) => index)
  }
  const trim = (start: number, length: number): string | undefined => {
    // Trim Video at start 0 keeping the rest passes the video on unchanged.
    if (start === 0 && length === 0) return undefined
    if (trimmed !== undefined) {
      trimmed.start += start
      trimmed.length = length
      return undefined
    }
    const before = current()
    if (typeof before === 'string') return before
    trimmed = { before, start, length }
    return undefined
  }
  for (const edit of edits) {
    if (edit.kind === 'crop') {
      const kept = cropBox(edit, size.width, size.height, video)
      if (typeof kept === 'string') return kept
      const scaleX = box.width / size.width
      const scaleY = box.height / size.height
      box = { x: box.x + kept.x * scaleX, y: box.y + kept.y * scaleY, width: kept.width * scaleX, height: kept.height * scaleY }
      size = { width: kept.width, height: kept.height }
    } else if (edit.kind === 'trim' && edit.unit === 'time') {
      const failed = trim(edit.start, edit.length)
      if (failed !== undefined) return failed
    } else if (edit.kind === 'trim') {
      // Trim Video turns frames into a time window over what reaches it: a
      // start past the end keeps the last frame and a count stops at the end
      // when not strict.
      const before = trimmed !== undefined ? windowOf(trimmed) : current()
      if (typeof before === 'string') return before
      const start = Math.min(edit.start, Math.max(before.length - 1, 0))
      const count = edit.length > 0 ? Math.min(edit.length, before.length - start) : 0
      const failed = trim(start / fps!, count / fps!)
      if (failed !== undefined) return failed
    } else {
      let before = current()
      if (typeof before === 'string') return before
      if (edit.fps > 0) {
        const rate = fps!
        const sampled = Math.ceil(before.length * edit.fps / rate)
        before = Array.from({ length: sampled }, (_, index) => before[Math.min(before.length - 1, Math.floor(index * rate / edit.fps))] as number)
        fps = edit.fps
      }
      const window = before.slice(edit.start, edit.count > 0 ? edit.start + edit.count : undefined)
      const picked = pickFrames(window.length, edit.pick)
      frames = picked.map((index) => window[index] as number)
      fps = edit.pick.kind === 'every-nth' ? fps! / Math.max(1, Math.floor(edit.pick.nth)) : window.length > 0 ? fps! * picked.length / window.length : fps
      size = { width: edit.width > 0 ? edit.width : size.width, height: edit.height > 0 ? edit.height : size.height }
    }
    if (frames !== undefined && frames.length === 0) return 'the edits keep no frames'
  }
  if (trimmed !== undefined) {
    const kept = current()
    if (typeof kept === 'string') return kept
  }
  if (frames !== undefined && frames.length === 0) return 'the edits keep no frames'
  return { width: size.width, height: size.height, box, frames, fps }
}
