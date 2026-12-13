import type { NodePreview } from '@dinkster/canvas'
import type { DinksterValuesClient, RenditionOptions, RenditionResult } from '@dinkster/client'
import type { NodeViewState } from '@dinkster/core'
import { fetchPeekRendition, type PeekCandidate } from './peek-preview.js'

export type VideoPreferences = NonNullable<NodeViewState['video']>
export const DEFAULT_VIDEO_PREFERENCES: VideoPreferences = { loop: true, muted: true, autoplay: true }

export interface VideoPlaybackState {
  current?: {
    readonly index: number
    readonly position: number
    readonly playing: boolean
    readonly level: number
    readonly preferences: VideoPreferences
  }
}

/** Playback belongs to the view and source, not a temporarily mounted player. */
export class VideoPlaybackMemory {
  private readonly states = new Map<string, VideoPlaybackState>()

  for(source: string): VideoPlaybackState {
    let state = this.states.get(source)
    if (state === undefined) {
      state = {}
      this.states.set(source, state)
    }
    return state
  }
}

type PeekMedia = Awaited<ReturnType<typeof fetchPeekRendition>>
export interface VideoInspection {
  readonly container?: string
  readonly duration?: number
  readonly fps?: number
  /** The original video's size, before any preview rendition scaled it. */
  readonly width?: number
  readonly height?: number
  readonly frameCount?: number
  readonly frameCountKind?: string
  readonly index: number
  readonly count: number
  readonly canSelectFrame: boolean
  readonly thumbnailCount?: number
  readonly notice?: string
  /** Saved originals are independent of whether an item's browser rendition plays. */
  download?(index: number): NodePreview['download']
  request(kind: 'frame' | 'thumbs', options: RenditionOptions): Promise<RenditionResult>
  select(index: number, signal?: AbortSignal): Promise<PeekMedia & { readonly inspection: VideoInspection }>
  /** The first frame of video `index` as a still picture, for a strip of the videos in a list. */
  poster?(index: number, signal?: AbortSignal): Promise<RenditionResult>
}

export type VideoNodePreview = NodePreview & { readonly videoInspection?: VideoInspection }
export const videoInspectionOf = (preview: NodePreview): VideoInspection | undefined =>
  (preview as VideoNodePreview).videoInspection

const positive = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined

/** A saved file's engine facts, as an inspection that steps the video element at the file's frame rate. */
export function fileVideoInspection(
  facts: Partial<Record<'width' | 'height' | 'frames' | 'fps' | 'duration', number>> | undefined,
): VideoInspection | undefined {
  const fps = facts?.fps !== undefined && facts.fps > 0 ? facts.fps : undefined
  if (fps === undefined) return undefined
  return {
    fps,
    ...(facts?.duration === undefined ? {} : { duration: facts.duration }),
    ...(facts?.width === undefined || facts.height === undefined ? {} : { width: facts.width, height: facts.height }),
    ...(facts?.frames === undefined ? {} : { frameCount: facts.frames, frameCountKind: 'exact' }),
    index: 0, count: 1, canSelectFrame: false,
    request: async () => ({ available: false, status: 406, reason: 'unadvertised-rendition', error: 'A saved file has no frame pictures' }),
    select: async () => { throw new Error('A saved file is one video') },
  }
}

export function videoTiming(meta: Readonly<Record<string, unknown>> | undefined): {
  readonly duration?: number; readonly fps?: number; readonly frameCount?: number; readonly frameCountKind?: string
  readonly width?: number; readonly height?: number
} {
  const effective = meta?.effective
  if (typeof effective !== 'object' || effective === null || Array.isArray(effective)) return {}
  const fields = effective as Record<string, unknown>
  const rational = (value: unknown): number | undefined => {
    if (!Array.isArray(value) || value.length !== 2) return undefined
    const n = positive(value[0]), d = positive(value[1])
    return n === undefined || d === undefined ? undefined : positive(n / d)
  }
  const duration = rational(fields.duration), fps = rational(fields.fps)
  const count = positive(fields.frame_count)
  const width = positive(fields.width), height = positive(fields.height)
  return {
    ...(width === undefined || height === undefined || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ? {} : { width, height }),
    ...(duration === undefined ? {} : { duration }),
    ...(fps === undefined ? {} : { fps }),
    ...(count === undefined || !Number.isSafeInteger(count) ? {} : { frameCount: count }),
    ...(typeof fields.frame_count_kind === 'string' && fields.frame_count_kind.length > 0
      ? { frameCountKind: fields.frame_count_kind } : {}),
  }
}

/** Retain the job's selectors, not original asset URLs, for every inspection. */
export async function videoInspectionFor(
  initial: PeekMedia,
  values: DinksterValuesClient,
  candidates: readonly PeekCandidate[],
  validate?: Parameters<typeof fetchPeekRendition>[3],
  signal?: AbortSignal,
  downloadFor?: (nodeId: string) => NodePreview['download'],
): Promise<VideoInspection | undefined> {
  if (initial.video === undefined) return undefined
  signal?.throwIfAborted()
  const jobId = initial.video.query.jobId
  const videoCandidates = candidates.filter((candidate) => candidate.mediaKind === 'video' ||
    (candidate.node === initial.node && candidate.output === initial.output))
  const entries = await Promise.all(videoCandidates.map(async (candidate) => {
    // Every video of a list, through nested lists, outer items first: the
    // same order fetchPeekRendition steps through.
    let visited = 0
    const items = async (element: readonly number[]): Promise<(readonly number[])[]> => {
      const peek = await values.peek({ jobId, nodeId: candidate.node, outputId: candidate.output, ...(element.length === 0 ? {} : { element: [...element] }) },
        signal === undefined ? undefined : { signal })
      if (!peek.available || peek.descriptor.length === undefined || element.length >= 32) return [element]
      const found: (readonly number[])[] = []
      for (let index = 0; index < peek.descriptor.length; index++) {
        if (++visited > 4096) throw new Error('Video list preview has too many items')
        found.push(...await items([...element, index]))
      }
      return found
    }
    return { candidate, items: await items([]) }
  }))
  signal?.throwIfAborted()
  const count = entries.reduce((sum, entry) => sum + entry.items.length, 0)
  const placeOf = (selected: number) => {
    if (!Number.isSafeInteger(selected) || selected < 0) return undefined
    let offset = selected
    for (const entry of entries) {
      if (offset < entry.items.length) return { candidate: entry.candidate, offset, element: entry.items[offset]! }
      offset -= entry.items.length
    }
    return undefined
  }
  const make = (result: PeekMedia, index: number): VideoInspection => {
    const capability = (kind: 'frame' | 'thumbs') => result.video?.renditions.find(
      (rendition) => rendition.kind === kind && rendition.parameters?.includes(kind) === true,
    )
    const thumbs = capability('thumbs')
    const defaultCount = Number(thumbs?.defaults?.['thumbs'])
    const limit = thumbs?.limits?.['maxCount'] ?? defaultCount
    const thumbnailCount = Number.isSafeInteger(defaultCount) && defaultCount > 0 && Number.isSafeInteger(limit) && limit > 0
      ? Math.min(defaultCount, limit) : undefined
    return {
      ...videoTiming(result.video?.descriptor.meta),
      ...(typeof result.video?.descriptor.meta?.container === 'string' ? { container: result.video.descriptor.meta.container } : {}),
      index, count,
      download: (selected) => {
        const place = placeOf(selected)
        return place?.element.length === 0 ? downloadFor?.(place.candidate.node) : undefined
      },
      ...(result.video?.notice === undefined ? {} : { notice: result.video.notice }),
      canSelectFrame: capability('frame') !== undefined,
      ...(thumbnailCount === undefined ? {} : { thumbnailCount }),
      request: (kind, options) => {
        const info = capability(kind)
        if (result.video === undefined || info === undefined) {
          return Promise.resolve({ available: false, status: 406, reason: 'unadvertised-rendition', error: `${kind} selector is not advertised` })
        }
        return values.rendition(result.video.query, kind, {
          ...options, descriptor: result.video.descriptor,
          ...(info.version === undefined ? {} : { rendererVersion: info.version }),
        })
      },
      poster: async (selected, signal) => {
        const place = placeOf(selected)
        if (place === undefined) throw new Error('Video selection is out of range')
        const { candidate, element } = place
        const query = { jobId, nodeId: candidate.node, outputId: candidate.output, ...(element.length === 0 ? {} : { element: [...element] }) }
        const options = signal === undefined ? {} : { signal }
        const peek = await values.peek(query, options)
        const info = peek.available ? peek.renditions.find((entry) => entry.kind === 'frame' && entry.parameters?.includes('frame') === true) : undefined
        if (!peek.available || info === undefined) {
          return { available: false, status: 406, reason: 'unadvertised-rendition', error: 'frame selector is not advertised' }
        }
        return values.rendition(query, 'frame', { ...options, frame: 0, descriptor: peek.descriptor,
          ...(info.version === undefined ? {} : { rendererVersion: info.version }) })
      },
      select: async (selected, signal) => {
        if (!Number.isSafeInteger(selected) || selected < 0 || selected >= count) throw new Error('Video selection is out of range')
        let offset = selected
        for (const entry of entries) {
          if (offset < entry.items.length) {
            const result = await fetchPeekRendition(values, jobId, [entry.candidate], validate, {
              elementIndex: offset, ...(signal === undefined ? {} : { signal }),
            })
            return { ...result, inspection: make(result, selected) }
          }
          offset -= entry.items.length
        }
        throw new Error('Video selection unavailable')
      },
    }
  }
  let index = 0
  for (const entry of entries) {
    if (entry.candidate.node === initial.node && entry.candidate.output === initial.output) break
    index += entry.items.length
  }
  return make(initial, index)
}
