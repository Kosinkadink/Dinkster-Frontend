import type { AssetBrowserItem } from './types.js'
import { formatByteSize, t } from '@dinkster/core'
import type { AppFailure } from '../request-failure.js'

/**
 * The asset picker's persisted grid/list mode key, shared across all its
 * embeddings and handed to the common collection surface as its modeKey.
 */
export const VIEW_PREFERENCE_KEY = 'dinkster.assetBrowser.view.v1'

export const missingAssetText = (name: string, backend: string): string => t('assets.missingOn', { name, backend })

export function isBrowserPreviewable(item: Pick<AssetBrowserItem, 'kind' | 'mediaType' | 'digest' | 'availability'>): boolean {
  if ((item.availability !== undefined && item.availability !== 'available') || !item.digest || !item.mediaType || !item.mediaType.startsWith('image/')) return false
  return item.kind === undefined || item.kind.startsWith('media/')
}

export function mediaAcceptsFile(accept: readonly string[], mediaType: string, name = ''): boolean {
  return accept.some((pattern) => pattern.startsWith('.')
    ? name.toLowerCase().endsWith(pattern.toLowerCase())
    : mediaType !== '' && (pattern === mediaType || pattern === '*/*' ||
      (pattern.endsWith('/*') && mediaType.startsWith(pattern.slice(0, -1)))))
}

/** Semantic media scope implied by an unambiguous MIME accept list. */
export function mediaKindForAccept(accept: readonly string[]): string | undefined {
  if (accept.length === 0) return undefined
  const family = accept[0]?.split('/', 1)[0]
  if (family === undefined || !['image', 'audio', 'video'].includes(family)) return undefined
  return accept.every((value) => value.startsWith(`${family}/`)) ? `media/${family}` : undefined
}

export function assetKindMatches(actual: string, requested: string): boolean {
  const canonical = (kind: string) => kind === 'model/upscale' ? 'model/upscaler' : kind
  return requested.endsWith('/*') ? actual.startsWith(requested.slice(0, -1)) : canonical(actual) === canonical(requested)
}

export function isCompatible(item: AssetBrowserItem, accept: readonly string[], kind?: string): boolean {
  if (item.folder || !item.digest || !item.mediaType) return false
  if (accept.length > 0 && !mediaAcceptsFile(accept, item.mediaType, item.name)) return false
  if (kind) {
    // Mounted image/audio/video rows currently carry mediaType but no kind.
    // Derive only the unambiguous media family needed by media/* widget
    // declarations; an explicit backend kind remains authoritative and
    // application/* entries never acquire guessed model semantics.
    const mediaFamily = item.mediaType.slice(0, item.mediaType.indexOf('/'))
    const effectiveKind = item.kind ?? (
      ['image', 'audio', 'video'].includes(mediaFamily) ? `media/${mediaFamily}` : undefined
    )
    if (!effectiveKind || !assetKindMatches(effectiveKind, kind)) return false
  }
  return true
}

/**
 * The complete AssetRef descriptor an item would commit, or undefined when
 * any required field is missing or malformed. Pickable and committable are
 * the SAME question by construction: every caller that renders a pickable
 * row and every caller that commits derives from THIS - so a row can
 * never look pickable while its commit would silently no-op or write an
 * invalid ref. Size must be a real byte count (safe non-negative integer,
 * matching the ASSET widget validator), not merely present.
 */
export function committableAssetRef(
  item: AssetBrowserItem,
): { digest: string; name: string; size: number; mediaType: string; virtualPath: string } | undefined {
  if ((item.availability !== undefined && item.availability !== 'available') || item.folder || !item.digest || !item.mediaType) return undefined
  if (typeof item.size !== 'number' || !Number.isSafeInteger(item.size) || item.size < 0) return undefined
  return { digest: item.digest, name: item.name, size: item.size, mediaType: item.mediaType, virtualPath: item.virtualPath ?? '' }
}

/** Canonical ASSET value shape derived from the existing commit gate. */
export type CanonicalAssetRef = NonNullable<ReturnType<typeof committableAssetRef>>

/**
 * Host presentation of mount-source discovery. `undefined` sources mean the
 * request has not settled; an empty array means it settled with nothing
 * browsable. Collapsing those two states into one is exactly the bug that
 * showed "loading readable mounts..." forever after a successful empty
 * (or failed) discovery.
 */
export type AssetSourcesStatus = 'loading' | 'error' | 'empty' | 'ready'
export function assetSourcesStatus(sources: readonly unknown[] | undefined, error: string | undefined): AssetSourcesStatus {
  if (error !== undefined) return 'error'
  if (sources === undefined) return 'loading'
  return sources.length === 0 ? 'empty' : 'ready'
}

/**
 * Both the chooser entry point and import validation use the opened engine's
 * policy. Only an engine whose catalog says it takes no uploads (false) turns
 * uploads off; before the catalog arrives, the engine judges each upload.
 */
export function assetUploadPolicy(kind: string | undefined, limits: Readonly<Record<string, number>> | null | false | undefined): {
  readonly uploads: boolean
  readonly maxBytes: number | undefined
  readonly label: string | undefined
} {
  if (limits === false) return { uploads: false, maxBytes: undefined, label: undefined }
  const media = kind === 'media/image' || kind === 'media/audio' || kind === 'media/video' || kind === 'media/model3d'
  const maxBytes = limits === null || limits === undefined ? undefined
    : limits[media || kind === 'data/latent' ? kind! : 'generic']
  return { uploads: true, maxBytes, label: maxBytes === undefined ? undefined : formatByteSize(maxBytes) }
}

/** This policy applies to byte uploads, not authorized native copies or mounted files. */
export function assetUploadSizeProblem(file: Pick<File, 'name' | 'size'>, kind: string | undefined, policy: ReturnType<typeof assetUploadPolicy>): AppFailure | undefined {
  if (policy.maxBytes === undefined || file.size <= policy.maxBytes) return undefined
  return {
    key: kind === 'media/image' ? 'assets.import.limitImages' : kind === 'media/video' ? 'assets.import.limitVideos'
      : kind === 'media/audio' ? 'assets.import.limitAudio' : kind === 'media/model3d' ? 'assets.import.limitModels'
        : kind === 'data/latent' ? 'assets.import.limitLatents' : 'assets.import.limitFiles',
    params: { name: file.name, size: formatByteSize(file.size), limit: policy.label ?? formatByteSize(policy.maxBytes) },
    retryable: false,
  }
}
