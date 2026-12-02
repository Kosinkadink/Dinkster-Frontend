import { asNodeId, asPortId, companionSourceOf, defaultValuesOf, isAssetRefValue, parseTypedLiteralWire, type ElaborateOptions, type GraphDef, type Json, type NodeSchema } from '@dinkster/core'
import { applyMediaEdits, mediaBeforeRun, registerMediaPassThrough, type FramePick, type MediaEdit, type MediaEditorParts } from './media-before-run.js'

/** Read the file's held facts after the edits on its path, without decoding pictures. */
export function videoInputFacts(graph: GraphDef, resolve: (type: string) => NodeSchema | undefined,
  read: NonNullable<ElaborateOptions['fileFacts']>, nodeId: string, inputId: string): ReturnType<typeof read> {
  const source = companionSourceOf(graph, { node: asNodeId(nodeId), tap: asPortId(inputId) }, undefined, (id, input) => {
    const node = graph.nodes[id], schema = node && resolve(node.type)
    return schema ? defaultValuesOf(schema)[input] as Json | undefined : undefined
  }, resolve)
  const value = source?.kind === 'literal' ? parseTypedLiteralWire(source.value)?.value ?? source.value : undefined
  if (isAssetRefValue(value)) return read(value.digest)
  const chosen = mediaBeforeRun(graph, resolve, { nodeId, inputId })
  if (!chosen) return undefined
  const facts = read(chosen.asset.digest)
  if (!facts?.width || !facts.height) return undefined
  const edited = applyMediaEdits({ ...facts, width: facts.width, height: facts.height,
    ...(facts.frames === undefined ? {} : { frameCount: facts.frames }) }, chosen.edits)
  if (typeof edited === 'string') return undefined
  const frames = edited.frames?.length ?? facts.frames
  return { width: edited.width, height: edited.height,
    ...(frames === undefined ? {} : { frames }),
    ...(edited.fps === undefined ? {} : { fps: edited.fps }),
    ...(frames !== undefined && edited.fps ? { duration: frames / edited.fps } : {}) }
}

/** The Window's automatic values use the source's rate, length and size. */
export function videoFramesEdit({ field, choice }: MediaEditorParts): Extract<MediaEdit, { kind: 'frames' }> | undefined {
  const number = (part: string): number | undefined => {
    const value: Json | undefined = field(part)
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined
  }
  const start = number('start_frame'), count = number('frame_count'), fps = number('fps')
  const width = number('width'), height = number('height')
  if (start === undefined || count === undefined || fps === undefined || width === undefined || height === undefined) return undefined
  const kind = choice('pick') ?? choice('frames.pick') ?? 'every-nth'
  let pick: FramePick
  if (kind === 'every-nth') {
    const nth = number('pick.nth')
    if (nth === undefined) return undefined
    pick = { kind, nth }
  } else if (kind === 'evenly-spaced' || kind === 'random') {
    const count = number('pick.count')
    if (count === undefined) return undefined
    if (kind === 'random') {
      const seed = number('pick.seed')
      if (seed === undefined) return undefined
      pick = { kind, count, seed }
    } else pick = { kind, count }
  } else return undefined
  return { kind: 'frames', start, count, pick, fps, width, height }
}

registerMediaPassThrough('VIDEO_FRAMES', { source: 'video', edit: videoFramesEdit })
