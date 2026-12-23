import { RequestFailure, UploadRefusal, type AssetUploadDestination, type AssetUploadProgress, type DinksterConnection, type MediaAssetRef } from '@dinkster/client'
import { FileImportError, importNativeAsset, resolveDroppedAsset, type DesktopFileImportProgress } from '../desktop-bridge.js'
import { model3dMimeFor } from '../model3d-mime.js'
import { classifyDroppedFile, transportCandidate } from '../file-drop.js'
import { assetUploadFailure, mediaAcceptsFile } from './helpers.js'

/** Native totals mark staging; only native progress reports the publication boundary. */
export type AssetFileImportProgress = (
  | (DesktopFileImportProgress & { readonly transport: 'native' })
  | { readonly transport: 'browser'; readonly phase: 'copying'; readonly received: number; readonly total: number | null }
) & { readonly mount?: string }

function importName(name: string): string {
  const basename = (name.split(/[\\/]/).filter(Boolean).at(-1) ?? name).trim().replace(/[\u0000-\u001f\u007f]/g, '')
  const bounded = Array.from(basename).slice(0, 255).join('')
  return bounded === '' || bounded === '.' || bounded === '..' ? 'upload' : bounded
}

/** Resolve mounted files first; missing native support or an explicit refusal permits byte upload. */
export async function importAssetFile(
  file: File,
  options: {
    readonly baseUrl: string
    readonly connection: Pick<DinksterConnection, 'uploadMediaAsset' | 'uploadLatentAsset' | 'uploadNamedAsset'>
    readonly accept: readonly string[]
    readonly kind: string | undefined
    /** The shared byte classifier can supply the MIME the browser omitted. */
    readonly mediaType?: string
    readonly destination: AssetUploadDestination
    readonly current: () => boolean
    readonly signal: AbortSignal
    readonly onDestination?: (mount: string) => void
    readonly onProgress?: (progress: AssetFileImportProgress) => void
  },
): Promise<{ readonly asset: MediaAssetRef; readonly existing: boolean } | undefined> {
  const { accept, kind, current, signal, connection } = options
  signal.throwIfAborted()
  let mediaType = options.mediaType ?? file.type
  if (!options.mediaType && transportCandidate(file) && accept.includes('video/*')) {
    const result = await classifyDroppedFile(file)
    mediaType = result.kind === 'video' ? result.mediaType : ''
  }
  const effectiveType = model3dMimeFor(file.name, mediaType) ?? mediaType
  const media = kind === 'media/video' && effectiveType === 'image/gif' ? 'media/image'
    : kind === 'media/image' || kind === 'media/audio' || kind === 'media/video' || kind === 'media/model3d' ? kind : undefined
  const latent = kind === 'data/latent'
  const existing = await resolveDroppedAsset(options.baseUrl, file, current)
  signal.throwIfAborted()
  if (!current()) return undefined
  if (existing && accept.length > 0 && !mediaAcceptsFile(accept, existing.mediaType, existing.name)) {
    throw new FileImportError({ key: 'assets.import.incompatible', retryable: false })
  }
  if (!existing && accept.length > 0 && !mediaAcceptsFile(accept, effectiveType, file.name) && !(latent && file.type === '')) {
    throw new FileImportError({ key: effectiveType ? 'assets.import.unsupportedType' : 'assets.import.unknownType',
      ...(effectiveType ? { params: { type: effectiveType } } : {}), retryable: false })
  }
  const choice = options.destination
  // The upload endpoint resolves the project's default without a folder-list read.
  const mount = latent || existing ? undefined : choice.mount
  signal.throwIfAborted()
  if (!current()) return undefined
  if (mount) options.onDestination?.(mount)
  const destination = {
    ...(mount ? { mount } : {}),
    ...(choice.folder ? { folder: choice.folder } : {}),
  }
  const name = importName(file.name)
  const imported = existing
    ? undefined
    : await importNativeAsset(
        options.baseUrl,
        file,
        {
          name,
          mediaType: latent ? 'application/x-comfy-latent' : effectiveType || 'application/octet-stream',
          ...(media !== undefined ? { kind: media } : {}),
          ...(latent ? { kind: 'data/latent' } : destination),
        },
        current,
        {
          signal,
          ...(options.onProgress
            ? {
                onProgress: (progress: DesktopFileImportProgress) => {
                  options.onProgress?.({ ...progress, transport: 'native', ...(mount ? { mount } : {}) })
                },
              }
            : {}),
        },
      )
  signal.throwIfAborted()
  if (!current()) return undefined
  const transfer = {
    signal,
    ...(options.onProgress
      ? {
          onProgress: ({ sent, total }: AssetUploadProgress) => {
            if (!signal.aborted && current())
              options.onProgress?.({ transport: 'browser', phase: 'copying', received: sent, total, ...(mount ? { mount } : {}) })
          },
        }
      : {}),
  }
  // Byte uploads alone pass the engine's admission, which refuses before sending.
  const upload = async (): Promise<MediaAssetRef> => {
    try {
      return media !== undefined
        ? await connection.uploadMediaAsset(file, { scope: 'local', kind: media, mediaType: effectiveType, name, ...destination, ...transfer })
        : latent
          ? await connection.uploadLatentAsset(file, { scope: 'local', name, ...transfer })
          : await connection.uploadNamedAsset(file, { scope: 'local', name, ...destination, ...transfer })
    } catch (error) {
      // The refusal stays the cause, so a keyed projection can read its code, kind and cap.
      if (error instanceof UploadRefusal) throw new FileImportError(assetUploadFailure(file, error))
      if (error instanceof RequestFailure && error.code === 'asset-media-unsupported-media') throw new FileImportError({
        key: 'assets.import.malformedMedia', params: { name: file.name }, retryable: false, cause: error,
      })
      throw error
    }
  }
  const asset = existing ?? imported ?? await upload()
  signal.throwIfAborted()
  return current() ? { asset, existing: existing !== undefined } : undefined
}
