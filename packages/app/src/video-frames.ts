import { MAX_FORMULA_LIST_LENGTH, asNodeId, asPortId, buildGraphConnectivity, defaultValuesOf, elaborateInterface, elabInputsOf, elabOutputsOf, isAssetRefValue, parseTypedLiteralWire, valueKeyOf, type ElaborateOptions, type ElaboratedEditor, type FileFactName, type Json, type OccurrencePlace, type OccurrenceWalker } from '@dinkster/core'
import { applyMediaEdits, editorEdits, mediaBeforeRun, mediaPassThroughOf, registerMediaPassThrough, type FramePick, type MediaEdit, type MediaEditorParts } from './media-before-run.js'

/** Picture, mask and explicit latent facts from held envelopes, without opening payloads. */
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
    if (height === 0 || width === 0) return undefined
    const description = (meta as Record<string, unknown>)['description']
    let frameSizes: number[] | undefined
    let clipCount: number | undefined
    if (typeof description === 'object' && description !== null &&
        (description as Record<string, unknown>)['kind'] === 'video') {
      const temporal = (description as Record<string, unknown>)['temporal']
      if (typeof temporal === 'object' && temporal !== null) {
        const packing = temporal as Record<string, unknown>, axis = packing['axis']
        if (typeof axis === 'number' && Number.isSafeInteger(axis) && axis >= 0 && axis < shape.length) {
          clipCount = axis === 0 ? Number(shape[0]! > 0) : shape[0]
        }
        if (typeof axis === 'number' && Number.isSafeInteger(axis) && axis >= 0 && axis < shape.length &&
            shape[axis]! <= MAX_FORMULA_LIST_LENGTH) {
          const count = shape[axis]!, sizes = packing['sizes']
          if (Array.isArray(sizes) && sizes.length === count &&
              sizes.every((size): size is number => typeof size === 'number' && Number.isSafeInteger(size) && size >= 0)) {
            frameSizes = [...sizes]
          } else if (sizes === undefined) {
            const first = packing['first'], stride = packing['stride']
            if (typeof first === 'number' && Number.isSafeInteger(first) && first >= 0 &&
                typeof stride === 'number' && Number.isSafeInteger(stride) && stride > 0) {
              frameSizes = Array.from({ length: count }, (_, index) => index === 0 ? first : stride)
            }
          }
        }
      }
    }
    const frames = frameSizes?.reduce((total, size) => total + size, 0)
    return { kind: 'latent', width, height, sizes: [`${width} x ${height}`],
      ...(clipCount === undefined ? {} : { clipCount }),
      ...(frameSizes !== undefined && frames !== undefined && Number.isSafeInteger(frames) ? { frames, frameSizes } : {}) }
  }
  const [frames, height, width] = shape as [number, number, number]
  if (height === 0 || width === 0) return undefined
  return { kind: mask ? 'mask' : 'image', frames, width, height, sizes: [`${width} x ${height}`] }
}

/** One worker evaluation, including its pending reads. A retry constructs a new
 * reader. Only share top-level answers: recursive reads have a cycle guard. */
export function videoFactsReader(walker: OccurrenceWalker, read: NonNullable<ElaborateOptions['fileFacts']>) {
  const answers = new Map<string, ReturnType<typeof videoInputFacts>>()
  return (at: OccurrencePlace, nodeId: string, inputId: string) => {
    const key = JSON.stringify([at.graphId, at.instancePath, nodeId, inputId])
    if (!answers.has(key)) answers.set(key, videoInputFacts(walker, read, { ...at, nodeId, inputId }))
    return answers.get(key)
  }
}

/** Read the file's held facts after the edits on its path, without decoding pictures. */
export function videoInputFacts(walker: OccurrenceWalker, read: NonNullable<ElaborateOptions['fileFacts']>,
  at: OccurrencePlace & { readonly nodeId: string; readonly inputId: string },
  visiting = new Set<string>()): ReturnType<NonNullable<ElaborateOptions['inputFacts']>> {
  const key = JSON.stringify([at.graphId, at.instancePath, at.nodeId, at.inputId])
  if (visiting.has(key) || visiting.size >= 64) return undefined
  const next = new Set(visiting).add(key)
  const source = walker.sourceOf({ ...at, endpoint: { node: asNodeId(at.nodeId), tap: asPortId(at.inputId) } })
  const value = source?.kind === 'literal' ? parseTypedLiteralWire(source.value)?.value ?? source.value : undefined
  if (isAssetRefValue(value)) return read(value.digest)
  const chosen = mediaBeforeRun(walker, at)
  const editFacts = (facts: ReturnType<typeof read>, edits: readonly MediaEdit[], video?: boolean): ReturnType<typeof read> => {
    if (!facts?.width || !facts.height) return undefined
    const edited = applyMediaEdits({ ...facts, width: facts.width, height: facts.height,
      ...(facts.frames === undefined ? {} : { frameCount: facts.frames }) }, edits, video)
    if (typeof edited === 'string') return undefined
    const frames = edited.frames?.length ?? facts.frames
    return { width: edited.width, height: edited.height,
      ...(frames === undefined ? {} : { frames }),
      ...(edited.fps === undefined ? {} : { fps: edited.fps }),
      ...(frames !== undefined && edited.fps ? { duration: frames / edited.fps } : {}) }
  }
  if (chosen) return editFacts(read(chosen.asset.digest), chosen.edits, chosen.rendition === 'video')
  if (source?.kind !== 'producer') return undefined
  const place = { graphId: source.graphId ?? at.graphId, instancePath: source.instancePath ?? at.instancePath }
  const found = walker.nodeOf({ ...place, nodeId: source.node })
  if (!found) return undefined
  const { graph, node: producer, schema } = found
  const defaults = (input: string): Json | undefined => defaultValuesOf(schema)[input] as Json | undefined
  const incomingFacts = new Map<string, ReturnType<NonNullable<ElaborateOptions['inputFacts']>>>()
  const inputFacts = (path: string) => {
    if (!incomingFacts.has(path)) incomingFacts.set(path, videoInputFacts(walker, read, { ...place, nodeId: producer.id, inputId: path }, next))
    return incomingFacts.get(path)
  }
  const incomingValues = new Map<string, Json | undefined>()
  const incomingValue = (path: string): Json | undefined => {
    if (incomingValues.has(path)) return incomingValues.get(path)
    const found = walker.sourceOf({ ...place, endpoint: { node: asNodeId(producer.id), tap: asPortId(path) } })
    const value = found?.kind === 'literal' ? (parseTypedLiteralWire(found.value)?.value ?? found.value) as Json : undefined
    incomingValues.set(path, value)
    return value
  }
  const connectivity = buildGraphConnectivity(graph)(producer.id)
  const elab = elaborateInterface(schema, producer, connectivity, { inputFacts, incomingValue, fileFacts: read })
  const output = elabOutputsOf(elab).find(item => item.address.port === source.output && item.kept === undefined && item.wireable !== false)
  if (output?.mediaFacts) return output.mediaFacts
  const editor = elab.items.find((item): item is ElaboratedEditor =>
    item.kind === 'editor' && item.inactiveOption !== true && mediaPassThroughOf(item.widget.widgetType) !== undefined)
  const through = editor && mediaPassThroughOf(editor.widget.widgetType)
  if (editor && through) {
    const from = editor.parts.reads[through.source]
    const facts = from === undefined ? undefined : inputFacts(from)
    const pendingControls = new Set<string>()
    const parts: MediaEditorParts = {
      field: part => {
        const path = editor.parts.writes[part] ?? editor.parts.reads[part]
        if (path === undefined) return undefined
        if (connectivity.isInputConnected(path)) {
          const value = incomingValue(path)
          if (value === undefined) pendingControls.add(part)
          return value
        }
        const row = elabInputsOf(elab).find(item => valueKeyOf(item) === path)
        return producer.values[path] ?? incomingValue(path)
          ?? (row?.automatic?.state === 'worked-out' ? row.automatic.value : defaults(path))
      },
      choice: id => producer.dynamic?.[id]?.selected,
      params: editor.widget.options,
    }
    const edits = editorEdits(through, parts)
    if (facts && edits !== undefined) {
      if (!edits.length) return facts
      if (!facts.pending?.length) return editFacts(facts, edits)
    }
    if (facts && Object.values(facts).some(value => typeof value === 'number' && !Number.isFinite(value))) return undefined
    const resizeParts = parts.params?.['videoEdits'] ? ['frames.width', 'frames.height']
      : through.edit === videoFramesEdit ? ['width', 'height'] : []
    if (facts && !facts.pending?.length && pendingControls.size > 0 &&
        [...pendingControls].every(part => resizeParts.includes(part))) {
      // Resize does not affect the selected frames or their rate.
      const temporalEdits = editorEdits(through, { ...parts, field: part => pendingControls.has(part) ? 0 : parts.field(part) })
      const temporalFacts = temporalEdits && editFacts(facts, temporalEdits)
      if (temporalFacts) {
        const { width: _width, height: _height, ...known } = temporalFacts
        return { ...known, pending: ['width', 'height'] }
      }
    }
    if (!facts?.pending?.length && !(facts && pendingControls.size > 0)) return undefined
  }
  if (!editor && output?.spec.represents) return inputFacts(output.spec.represents.input)
  // Only produced media can supply these facts at runtime. File failures stay unavailable.
  return output?.spec.type.kind === 'concrete' && ['VIDEO', 'IMAGE'].includes(output.spec.type.name)
    ? { pending: ['width', 'height', 'frames', 'fps', 'duration'] as FileFactName[] } : undefined
}

/** The Window's automatic values use the source's rate, length and size. */
export function videoFramesEdit({ field, choice, params }: MediaEditorParts): Extract<MediaEdit, { kind: 'frames' }> | undefined {
  const number = (part: string): number | undefined => {
    const value: Json | undefined = field(part)
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined
  }
  const start = params?.['singleRange'] ? 0 : number('start_frame')
  let count = params?.['singleRange'] ? number('max_output_frames') : number('frame_count')
  const fps = number('fps')
  const width = number('width'), height = number('height')
  if (start === undefined || count === undefined || fps === undefined || width === undefined || height === undefined) return undefined
  const kind = choice('pick') ?? choice('frames.pick') ?? 'every-frame'
  let pick: FramePick
  if (kind === 'every-frame') {
    pick = { kind: 'every-nth', nth: 1 }
  } else if (kind === 'every-nth') {
    const nth = number('pick.nth')
    if (nth === undefined) return undefined
    pick = { kind, nth }
  } else if (kind === 'evenly-spaced' || kind === 'random') {
    const requested = number('pick.count')
    if (requested === undefined) return undefined
    const samples = params?.['singleRange'] && count ? Math.min(requested, count) : requested
    if (params?.['singleRange']) count = 0
    if (kind === 'random') {
      const seed = number('pick.seed')
      if (seed === undefined) return undefined
      pick = { kind, count: samples, seed }
    } else pick = { kind, count: samples }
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
