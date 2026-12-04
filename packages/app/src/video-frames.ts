import { asNodeId, asPortId, companionSourceOf, defaultValuesOf, isAssetRefValue, parseTypedLiteralWire, type ElaborateOptions, type GraphDef, type Json, type NodeSchema } from '@dinkster/core'
import { applyMediaEdits, mediaBeforeRun, registerMediaPassThrough, type FramePick, type MediaEdit, type MediaEditorParts } from './media-before-run.js'

/** Picture, mask and spatial latent facts from held envelopes, without opening payloads. */
export function pictureDescriptorFacts(descriptor: unknown): ReturnType<NonNullable<ElaborateOptions['inputFacts']>> {
  if (typeof descriptor !== 'object' || descriptor === null) return undefined
  const data = descriptor as Record<string, unknown>
  if (data['typeId'] === 'list<IMAGE>' || data['typeId'] === 'list<MASK>' || data['typeId'] === 'list<LATENT>') {
    const elements = data['elements']
    if (!Array.isArray(elements) || data['elementsTruncated'] === true || elements.length !== data['length']) return undefined
    const kind = data['typeId'] === 'list<MASK>' ? 'mask' : data['typeId'] === 'list<LATENT>' ? 'latent' : 'image'
    const facts = elements.map(pictureDescriptorFacts)
    if (facts.some((item) => item?.kind !== kind || item.sizes?.length !== 1)) return undefined
    return { kind, sizes: facts.flatMap((item) => item!.sizes!) }
  }
  const mask = data['typeId'] === 'MASK'
  const latent = data['typeId'] === 'LATENT'
  if (!mask && !latent && data['typeId'] !== 'IMAGE') return undefined
  const meta = data['meta']
  if (typeof meta !== 'object' || meta === null) return undefined
  const shape = (meta as Record<string, unknown>)['shape']
  if (!Array.isArray(shape) || (latent ? shape.length < 4 : shape.length !== (mask ? 3 : 4)) ||
      !shape.every((part): part is number => typeof part === 'number' && Number.isSafeInteger(part) && part >= 0)) return undefined
  if (latent) {
    const height = shape.at(-2) as number, width = shape.at(-1) as number
    return height > 0 && width > 0 ? { kind: 'latent', width, height, sizes: [`${width} x ${height}`] } : undefined
  }
  const [frames, height, width] = shape as [number, number, number]
  if (height === 0 || width === 0) return undefined
  return { kind: mask ? 'mask' : 'image', frames, width, height, sizes: [`${width} x ${height}`] }
}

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
export function videoFramesEdit({ field, choice, params }: MediaEditorParts): Extract<MediaEdit, { kind: 'frames' }> | undefined {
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
  const fitTo = choice('fit_to') ?? choice('frames.fit_to') ?? 'nothing'
  if (fitTo === 'nothing') return { kind: 'frames', start, count, pick, fps, width, height }
  const rules = params?.['fit_rules']
  const rule = fitTo === 'custom' ? [number('fit_to.size_multiple'), number('fit_to.frame_step'), number('fit_to.frame_extra')]
    : typeof rules === 'object' && rules !== null && !Array.isArray(rules) && typeof fitTo === 'string' ? (rules as Record<string, unknown>)[fitTo] : undefined
  if (!Array.isArray(rule) || rule.length !== 3 || !rule.every((value): value is number => typeof value === 'number' && Number.isSafeInteger(value)) ||
      rule[0]! < 1 || rule[1]! < 1 || rule[2]! < 0 || rule[2]! >= rule[1]!) return undefined
  return { kind: 'frames', start, count, pick, fps, width, height, fit: rule as [number, number, number] }
}

registerMediaPassThrough('VIDEO_FRAMES', { source: 'video', edit: videoFramesEdit })
