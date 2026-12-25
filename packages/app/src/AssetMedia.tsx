import { formatMediaDimensions } from './media-dimensions.js'
import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js'
import { formatByteSize } from '@dinkster/core'
import { formatMediaClock, ProductImage, ProductLoading } from '@dinkster/ui'
import type { AssetView } from './asset-view.js'
import type { MediaAudioPreferences } from './media-audio-preferences.js'
import type { ViewerVideoFacts } from './ExecutedImageViewer.js'
import { useAppMessage } from './locale.js'
import { originalVideoPreview, type VideoPlaybackMemory } from './video-preview.js'
import { VideoPreview } from './VideoPreview.js'

export type OriginalFacts = NonNullable<Awaited<ReturnType<ViewerVideoFacts>>>

export function AssetMotion(props: {
  mime: string
  asset: AssetView
  digest: string
  name: string
  facts?: ViewerVideoFacts | undefined
  audioPreferences?: MediaAudioPreferences
  playback?: ReturnType<VideoPlaybackMemory['for']>
  onFacts: (facts: OriginalFacts) => void
}) {
  const message = useAppMessage()
  const [preview, setPreview] = createSignal<Awaited<ReturnType<typeof originalVideoPreview>>>()
  const [failed, setFailed] = createSignal(false)
  createEffect(() => {
    const asset = props.asset
    const request = new AbortController()
    const signal = AbortSignal.any([request.signal, asset.signal])
    const facts = props.facts?.(props.digest).catch(() => undefined)
    let image: ImageBitmap | undefined
    const release = () => { setPreview(); image?.close() }
    setFailed(false)
    asset.signal.addEventListener('abort', release, { once: true })
    void facts?.then(known => { if (!signal.aborted && known) props.onFacts(known) })
    void originalVideoPreview(asset.url, props.mime, facts, asset.transport, signal, props.mime !== 'image/gif' ? undefined : async reader => {
      const blob = await asset.blob(reader, 'thumbnail')
      if (!blob) throw new Error('GIF poster unavailable')
      return blob
    }).then(value => {
      if (signal.aborted) { value.image?.close(); return }
      image = value.image
      setPreview(value)
    }).catch(() => { if (!signal.aborted) setFailed(true) })
    onCleanup(() => { request.abort(); asset.signal.removeEventListener('abort', release); release() })
  })
  return <Show when={preview()} keyed fallback={<Show when={failed()} fallback={<ProductLoading label={message('preview.loading.video')} />}>
    <span role="status">{message('preview.unavailable.video')}</span>
  </Show>}>{media => <Show when={media.kind === 'video'} fallback={
    <ProductImage src={undefined} image={media.image} place="preview" alt={message('assets.preview.alt', { name: props.name })} />
  }><VideoPreview media={media} audioPreferences={props.audioPreferences} autoplay={false} playback={props.playback} /></Show>}</Show>
}

export const mediaClock = (seconds: number): string => formatMediaClock(seconds, seconds)
export const mediaFrameRate = (fps: number, message: ReturnType<typeof useAppMessage>) =>
  message('videoPreview.fps', { rate: Number(fps.toFixed(3)) })

export function mediaFormat(type: string | undefined): string {
  switch (type?.toLowerCase()) {
    case 'mkv': case 'matroska': case 'video/x-matroska': return 'MKV'
    case 'mp4': case 'video/mp4': return 'MP4'
    case 'webm': case 'video/webm': return 'WebM'
    case 'mov': case 'video/quicktime': return 'MOV'
    default: return type && /^(image|audio)\//.test(type) ? type.split('/')[1]!.toUpperCase() : ''
  }
}

export function MediaFacts(props: {
  mediaType: string
  format: string
  size?: number | undefined
  dimensions?: OriginalFacts | undefined
  duration?: number | undefined
  fps?: number | undefined
}) {
  const message = useAppMessage()
  const rows = () => {
    const { width, height } = props.dimensions ?? {}
    const kind = /^(image|video|audio|text)\//.exec(props.mediaType)?.[1] ?? 'file'
    return [
      [message('assets.fact.fileType'), !props.format && kind === 'video' ? message('assets.kind.video') :
        message('assets.fileType', { format: props.format, kind: message(`assets.fileType.${kind}`) }).trim()],
      [message('assets.fact.resolution'), width && height ? formatMediaDimensions(width, height) : undefined],
      [message('assets.fact.size'), props.size === undefined ? undefined : formatByteSize(props.size)],
      [message('outputs.media.length'), props.duration ? mediaClock(props.duration) : undefined],
      [message('assets.fact.frameRate'), props.fps ? mediaFrameRate(props.fps, message) : undefined],
    ].filter(row => row[1] !== undefined)
  }
  return <For each={rows()}>{row => <div><dt>{row[0]}</dt><dd>{row[1]}</dd></div>}</For>
}
