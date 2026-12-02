import type { Json } from '@dinkster/core'
import { registerMediaPassThrough, type FramePick, type MediaEdit, type MediaEditorParts } from './media-before-run.js'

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
