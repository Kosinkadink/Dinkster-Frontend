import type { DinksterConnection, DocsLocaleDescriptor } from '@dinkster/client'
import type { MarkdownAssets } from './Markdown.js'

const mediaDimensions = (url: string, mediaType: string, signal: AbortSignal): Promise<{ width: number; height: number }> =>
  new Promise((resolve, reject) => {
    const media = mediaType.startsWith('image/') ? new Image() : document.createElement('video')
    const cleanup = () => {
      media.removeEventListener('load', loaded)
      media.removeEventListener('loadedmetadata', loaded)
      media.removeEventListener('error', failed)
      signal.removeEventListener('abort', aborted)
      media.removeAttribute('src')
      if (media instanceof HTMLVideoElement) media.load()
    }
    const failed = () => { cleanup(); reject(new Error('Could not decode help media')) }
    const aborted = () => { cleanup(); reject(signal.reason) }
    const loaded = () => {
      const width = media instanceof HTMLImageElement ? media.naturalWidth : media.videoWidth
      const height = media instanceof HTMLImageElement ? media.naturalHeight : media.videoHeight
      if (!(width > 0 && height > 0)) { failed(); return }
      cleanup()
      resolve({ width, height })
    }
    media.addEventListener('load', loaded)
    media.addEventListener('loadedmetadata', loaded)
    media.addEventListener('error', failed)
    signal.addEventListener('abort', aborted, { once: true })
    if (media instanceof HTMLVideoElement) media.preload = 'metadata'
    media.src = url
  })

export async function loadDocsAssets(
  connection: Pick<DinksterConnection, 'fetchDocsAsset'>,
  pack: string,
  assets: DocsLocaleDescriptor['assets'],
  signal: AbortSignal,
  publish: (assets: MarkdownAssets) => void,
): Promise<MarkdownAssets> {
  signal.throwIfAborted()
  let result: MarkdownAssets = Object.fromEntries(Object.entries(assets).map(([source, asset]) =>
    [source, { ...asset, pending: true }]))
  publish(result)
  await Promise.all(Object.entries(assets).map(async ([source, asset]) => {
    let url: string | undefined
    try {
      const blob = await connection.fetchDocsAsset(pack, asset.digest, signal)
      signal.throwIfAborted()
      url = URL.createObjectURL(blob)
      signal.addEventListener('abort', () => URL.revokeObjectURL(url!), { once: true })
      const dimensions = await mediaDimensions(url, asset.mediaType, signal)
      signal.throwIfAborted()
      result = { ...result, [source]: { ...dimensions, ...asset, url } }
    }
    catch {
      if (url !== undefined) URL.revokeObjectURL(url)
      signal.throwIfAborted()
      result = { ...result, [source]: { ...asset } }
    }
    publish(result)
  }))
  return result
}
