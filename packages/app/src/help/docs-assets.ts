import type { DinksterConnection, DocsLocaleDescriptor } from '@dinkster/client'
import type { MarkdownAssets } from './Markdown.js'

export async function loadDocsAssets(
  connection: Pick<DinksterConnection, 'fetchDocsAsset'>,
  pack: string,
  assets: DocsLocaleDescriptor['assets'],
  signal: AbortSignal,
  publish: (assets: MarkdownAssets) => void,
): Promise<MarkdownAssets> {
  signal.throwIfAborted()
  let result: MarkdownAssets = Object.fromEntries(Object.entries(assets).map(([source, asset]) =>
    [source, { mediaType: asset.mediaType, pending: true }]))
  publish(result)
  await Promise.all(Object.entries(assets).map(async ([source, asset]) => {
    let blob: Blob
    try { blob = await connection.fetchDocsAsset(pack, asset.digest, signal) }
    catch {
      signal.throwIfAborted()
      result = { ...result, [source]: { mediaType: asset.mediaType } }
      publish(result)
      return
    }
    signal.throwIfAborted()
    const url = URL.createObjectURL(blob)
    signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true })
    result = { ...result, [source]: { url, mediaType: asset.mediaType } }
    publish(result)
  }))
  return result
}
