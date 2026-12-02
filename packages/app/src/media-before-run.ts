import { asNodeId, asPortId, companionSourceOf, defaultValuesOf, isAssetRefValue, outputsOf, parseTypedLiteralWire, scopeRowsOf, type AssetRef, type EditorSpec, type GraphDef, type Json, type NodeSchema } from '@dinkster/core'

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
  /** A frame window: `count` 0 keeps the rest, `every` keeps every nth frame. */
  | { readonly kind: 'frames'; readonly start: number; readonly count: number; readonly every: number }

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
    if (numbers.some((value) => value === undefined) || multipleOf === undefined) return undefined
    return { kind: 'crop', setBy, unit: field('unit') === 'percent' ? 'percent' : 'pixels',
      numbers: numbers as unknown as readonly [number, number, number, number], multipleOf }
  },
})

/**
 * The chosen file whose picture reaches `inputId` of `nodeId`, with the edits
 * on the way; undefined when only a run knows what arrives there.
 */
export function mediaBeforeRun(graph: GraphDef, resolve: (type: string) => NodeSchema | undefined, at: { readonly nodeId: string; readonly inputId: string }): MediaBeforeRun | undefined {
  const defaultValue = (id: string, input: string): Json | undefined => {
    const node = graph.nodes[id]
    const schema = node === undefined ? undefined : resolve(node.type)
    return schema === undefined ? undefined : (defaultValuesOf(schema) as Readonly<Record<string, Json>>)[input]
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
    const represents = outputsOf(schema).find((output) => output.id === source.output)?.represents
    if (represents !== undefined) {
      if (represents.applies !== undefined && !Object.entries(represents.applies).every(([id, choices]) =>
        choices.includes(producer.dynamic?.[id]?.selected ?? ''))) return undefined
      const value = literal(producer.id, represents.input)
      return isAssetRefValue(value) ? { asset: value as unknown as AssetRef, rendition: represents.rendition, edits: edits.reverse() } : undefined
    }
    const editor = scopeRowsOf(schema.body).find((row): row is EditorSpec => row.kind === 'editor' && passThroughs.has(row.widget.widgetType))
    const through = editor === undefined ? undefined : passThroughs.get(editor.widget.widgetType)!
    const input = through === undefined ? undefined : editor!.widget.reads?.[through.source]
    if (through === undefined || input === undefined) return undefined
    const row = (part: string): string | undefined => editor!.widget.writes?.[part] ?? editor!.widget.reads?.[part]
    const edit = through.edit({
      field: (part) => { const id = row(part); return id === undefined ? undefined : literal(producer.id, id) },
      choice: (id) => producer.dynamic?.[id]?.selected,
    })
    if (edit === undefined) return undefined
    if (edit !== null) edits.push(edit)
    current = { nodeId: producer.id, inputId: input }
  }
}

/** What a file looks like after its edits: the part of its frames that is kept. */
export interface EditedMedia {
  readonly width: number
  readonly height: number
  /** The kept box in the file's own pixels. */
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  /** Seconds into the file where the kept part starts. */
  readonly start: number
  /** Seconds kept; undefined keeps the rest of the file. */
  readonly duration: number | undefined
  /** Every nth frame of the file is kept. */
  readonly every: number
}

/** Whole pixels round halves up, the same way Crop does in a run. */
export const roundHalfUp = (value: number): number => Math.floor(value + 0.5)

/**
 * The box Crop keeps from a picture of `width` x `height`, as a run works it
 * out: the typed box, clipped to the picture, then shrunk toward its own
 * middle to a multiple. A string says why the crop keeps nothing.
 */
export function cropBox(edit: Extract<MediaEdit, { kind: 'crop' }>, width: number, height: number):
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
  return { x, y, width: keptWidth, height: keptHeight }
}

/**
 * Applies the edits to a file of the given size, length and frame rate, the
 * way a run applies them. A string says which edit keeps nothing.
 */
export function applyMediaEdits(facts: { readonly width: number; readonly height: number; readonly duration?: number; readonly fps?: number },
  edits: readonly MediaEdit[]): EditedMedia | string {
  let box = { x: 0, y: 0, width: facts.width, height: facts.height }
  let start = 0
  let duration: number | undefined
  let every = 1
  const fps = facts.fps !== undefined && facts.fps > 0 ? facts.fps : undefined
  for (const edit of edits) {
    if (edit.kind === 'crop') {
      const kept = cropBox(edit, box.width, box.height)
      if (typeof kept === 'string') return kept
      box = { ...kept, x: box.x + kept.x, y: box.y + kept.y }
    } else if (edit.kind === 'trim') {
      if (edit.unit === 'frames' && fps === undefined) return 'the frame rate is not known before a run'
      const seconds = (value: number) => edit.unit === 'frames' ? value / fps! : value
      // A trim after a trim adds its start and replaces the length, as a run does.
      start += seconds(edit.start) * every
      duration = edit.length > 0 ? seconds(edit.length) * every : undefined
    } else {
      if (fps === undefined) return 'the frame rate is not known before a run'
      start += edit.start * every / fps
      duration = edit.count > 0 ? edit.count * every * Math.max(1, edit.every) / fps : duration === undefined ? undefined : Math.max(0, duration - edit.start * every / fps)
      every *= Math.max(1, edit.every)
    }
  }
  if (facts.duration !== undefined && start >= facts.duration) return 'the kept part starts after the end of the video'
  return { width: box.width, height: box.height, box, start, duration, every }
}
