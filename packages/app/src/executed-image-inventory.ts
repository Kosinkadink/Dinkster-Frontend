import { defaultRenditionOf, type ExecutionState, type RenditionResult, type ThumbnailSize, type ValueDescriptor } from '@dinkster/client'
import { parseAssetTypeId } from '@dinkster/core'
import type { NodePreview } from '@dinkster/canvas'
import { imageBatchCount, imageThumbnail, type ListNesting, type PeekValues } from './peek-preview.js'
import type { AssetView } from './asset-view.js'

export interface ExecutedImageBatch {
  readonly count: number
  /** Present for a list of pictures: the steps at which a new inner list starts. */
  readonly listStarts?: readonly number[]
  /** Present for a list of lists of pictures: its shape. */
  readonly nesting?: ListNesting
  imageAt(index: number): ExecutedImage
}

export interface ExecutedImage {
  readonly asset?: AssetView
  readonly size?: number
  readonly key: string
  readonly runtimeId: string
  readonly outputId: string
  readonly descriptorIndex: number
  readonly url: string
  readonly kind: 'asset' | 'rendition' | 'artifact'
  readonly mediaType: string
  readonly descriptor?: ValueDescriptor
  readonly listPath?: readonly number[]
  readonly batchIndex?: number
  readonly load?: (signal: AbortSignal, size?: ThumbnailSize) => Promise<RenditionResult>
  readonly name?: string
  readonly digest?: string
  readonly virtualPath?: string
  /** A video or sound a node preview already plays; the viewer plays it as it is instead of reading `url`. */
  readonly media?: NodePreview
}

interface MediaAssetRef {
  readonly digest: string
  readonly size?: number
  readonly mediaType: string
  readonly name?: string
  readonly virtualPath?: string
}

const CAS_DIGEST = /^blake3:[0-9a-f]{64}$/

function mediaAssetRefsInOrder(descriptor: unknown): readonly MediaAssetRef[] {
  const refs: MediaAssetRef[] = []
  const visited = new WeakSet<object>()
  const stack: unknown[] = [descriptor]
  while (stack.length > 0) {
    const value = stack.pop()
    if (typeof value !== 'object' || value === null || Array.isArray(value) || visited.has(value)) continue
    visited.add(value)
    const item = value as Record<string, unknown>
    const typeId = item['typeId']
    const meta = typeof item['meta'] === 'object' && item['meta'] !== null && !Array.isArray(item['meta'])
      ? item['meta'] as Record<string, unknown>
      : undefined
    const digest = typeof meta?.['digest'] === 'string' ? meta['digest'] : undefined
    const mediaType = typeof meta?.['mediaType'] === 'string' ? meta['mediaType'] : undefined
    if (
      typeof typeId === 'string' &&
      (typeId === 'ASSET' || parseAssetTypeId(typeId) !== undefined) &&
      digest !== undefined && CAS_DIGEST.test(digest) && mediaType !== undefined && /^(image|video)\//.test(mediaType)
    ) {
      const name = typeof meta?.['name'] === 'string' ? meta['name'] : undefined
      const virtualPath = typeof meta?.['virtualPath'] === 'string' ? meta['virtualPath'] : undefined
      const size = meta?.['size']
      refs.push({ digest, mediaType, ...(typeof size === 'number' && size >= 0 && Number.isSafeInteger(size) && { size }),
        ...(name === undefined ? {} : { name }), ...(virtualPath === undefined ? {} : { virtualPath }) })
    }
    const elements = item['elements']
    if (Array.isArray(elements)) {
      for (let index = elements.length - 1; index >= 0; index--) stack.push(elements[index])
    }
  }
  return refs
}

/** Match durable history's preview-first choice using only already retained media. */
export function executionThumbnail(execution: ExecutionState): { readonly digest: string; readonly mediaType: string } | undefined {
  for (const artifact of execution.artifacts) {
    for (const item of [artifact.preview, artifact]) {
      if (item !== undefined && CAS_DIGEST.test(item.digest) && /^(image|video)\//.test(item.mediaType)) return item
    }
  }
  for (const outputs of Object.values(execution.outputs)) {
    for (const descriptor of Object.values(outputs)) {
      const asset = mediaAssetRefsInOrder(descriptor)[0]
      if (asset !== undefined) return asset
    }
  }
  return undefined
}

/** A finished run's saved files that are not pictures, once each. */
export function executedFiles(execution: ExecutionState): ExecutionState['artifacts'] {
  const seen = new Set<string>()
  return execution.artifacts.filter((artifact) => {
    if (artifact.mediaType.startsWith('image/') || seen.has(artifact.digest)) return false
    seen.add(artifact.digest)
    return true
  })
}

export function executedImageInventory(
  execution: ExecutionState,
  options: {
    readonly runtimeIds?: readonly string[]
    readonly assetUrlForExecution: (ref: ExecutionState['ref'], digest: string) => string
    readonly values?: PeekValues | undefined
  },
): readonly ExecutedImage[] {
  const allowed = options.runtimeIds === undefined ? undefined : new Set(options.runtimeIds)
  const images: ExecutedImage[] = []
  for (const runtimeId of Object.keys(execution.outputs).sort()) {
    if (allowed !== undefined && !allowed.has(runtimeId)) continue
    const outputs = execution.outputs[runtimeId]!
    for (const outputId of Object.keys(outputs).sort()) {
      const pending: { descriptor: ValueDescriptor; listPath: readonly number[] }[] = []
      const root = outputs[outputId] as ValueDescriptor | undefined
      if (root !== undefined) pending.push({ descriptor: root, listPath: [] })
      while (pending.length > 0) {
        const { descriptor, listPath } = pending.pop()!
        for (let index = (descriptor.elements?.length ?? 0) - 1; index >= 0; index--) {
          pending.push({ descriptor: descriptor.elements![index]!, listPath: [...listPath, index] })
        }
        const count = descriptor.typeId === 'IMAGE' ? imageBatchCount(descriptor) : undefined
        const values = options.values
        if (count !== undefined && values !== undefined) {
          const query = { jobId: execution.ref.prompt, nodeId: runtimeId, outputId,
            ...(listPath.length === 0 ? {} : { element: listPath }),
          }
          for (let batchIndex = 0; batchIndex < count; batchIndex++) images.push({
            key: `${execution.key}:rendition:${runtimeId}:${outputId}:${listPath.join('.')}:${batchIndex}`,
            runtimeId, outputId, descriptorIndex: 0, batchIndex,
            ...(listPath.length === 0 ? {} : { listPath }),
            get url() { return values.imageUrl?.(query, batchIndex) ?? '' },
            kind: 'rendition', mediaType: 'image/png',
            load: async (signal, size) => {
              const peek = await values.peek(query, { signal })
              if (!peek.available) return peek
              const thumbnail = size && imageThumbnail(peek.renditions)
              const rendition = thumbnail ?? defaultRenditionOf(peek.renditions.filter((item) =>
                item.kind !== 'thumbnail' && item.mime === 'image/png' && (count === 1 || item.parameters?.includes('batch') === true)))
              if (rendition === undefined) return {
                available: false, status: 406, reason: 'no-rendition', error: 'No PNG rendition supports this image batch.',
              }
              return values.rendition(query, rendition.kind, {
                signal, descriptor: peek.descriptor,
                ...(thumbnail && size ? { size } : {}),
                ...(rendition.parameters?.includes('batch') === true ? { batch: batchIndex } : {}),
                ...(rendition.version === undefined ? {} : { rendererVersion: rendition.version }),
              })
            },
          })
        }
      }
      for (const [descriptorIndex, ref] of mediaAssetRefsInOrder(outputs[outputId]).filter((ref) => ref.mediaType.startsWith('image/')).entries()) {
        images.push({
          key: `${execution.key}:asset:${runtimeId}:${outputId}:${descriptorIndex}:${ref.digest}`,
          runtimeId,
          outputId,
          descriptorIndex,
          url: options.assetUrlForExecution(execution.ref, ref.digest),
          kind: 'asset',
          ...ref,
        })
      }
    }
  }
  for (const [index, artifact] of (execution.artifacts ?? []).entries()) {
    if (allowed !== undefined && !allowed.has(artifact.nodeId)) continue
    if (!artifact.mediaType.startsWith('image/') || !CAS_DIGEST.test(artifact.digest) || artifact.preview !== undefined) continue
    if (images.some((image) => image.kind === 'asset' && image.runtimeId === artifact.nodeId && image.digest === artifact.digest)) continue
    images.push({
      key: `${execution.key}:artifact:${artifact.nodeId}:${index}:${artifact.digest}`,
      runtimeId: artifact.nodeId, outputId: 'saved file', descriptorIndex: index,
      url: options.assetUrlForExecution(execution.ref, artifact.digest),
      kind: 'artifact', mediaType: artifact.mediaType, digest: artifact.digest,
      name: artifact.name, virtualPath: artifact.virtualPath, size: artifact.size,
    })
  }
  return images
}

/** Whether the viewer plays this item as a video or a sound rather than showing a picture. */
export const isPlayableMedia = (mediaType: string): boolean => /^(video|audio)\//.test(mediaType)

/** A finished run's saved videos and sounds, as viewer items that follow its pictures. */
export function executedMediaItems(
  execution: ExecutionState,
  assetUrlForExecution: (ref: ExecutionState['ref'], digest: string) => string,
): readonly ExecutedImage[] {
  return executedFiles(execution).filter((file) => isPlayableMedia(file.mediaType) && CAS_DIGEST.test(file.digest)).map((file, index) => ({
    key: `${execution.key}:media:${file.nodeId}:${file.digest}`,
    runtimeId: file.nodeId, outputId: 'saved file', descriptorIndex: index,
    url: assetUrlForExecution(execution.ref, file.digest),
    kind: 'artifact', mediaType: file.mediaType, digest: file.digest,
    name: file.name, virtualPath: file.virtualPath, size: file.size,
  }))
}

export function executedImageLabel(image: ExecutedImage, index: number, total: number): string {
  const identity = image.name ?? image.digest ?? image.outputId
  const noun = image.mediaType.startsWith('video/') ? 'Video' : image.mediaType.startsWith('audio/') ? 'Sound' : 'Image'
  if (image.kind === 'artifact') return `${noun} ${index + 1} of ${total}, node ${image.runtimeId}, saved file ${image.descriptorIndex + 1}, ${identity}`
  return `${noun} ${index + 1} of ${total}, node ${image.runtimeId}, output ${image.outputId}, descriptor ${image.descriptorIndex + 1}, ${identity}`
}
