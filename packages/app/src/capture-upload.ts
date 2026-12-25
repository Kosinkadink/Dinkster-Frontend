import type { MediaAssetRef } from '@dinkster/client'
import type { Backend } from './app-state-persistence.js'

/**
 * A capture control's byte upload, or undefined when this backend cannot take
 * one of `kind` now, which is the control's disabled state. Read it where the
 * host tracks `backendsTick`, which moves when the live catalog's upload
 * limits change, so an open control follows the engine.
 */
export function captureUpload(
  backend: Backend,
  kind: 'media/image' | 'media/audio' | 'media/video',
): ((file: File, signal: AbortSignal) => Promise<MediaAssetRef>) | undefined {
  if (backend.protocol !== 'dinkster') return undefined
  const connection = backend.connection
  if (!connection.uploadAdmission(kind).uploads) return undefined
  return (file, signal) => connection.uploadMediaAsset(file, { scope: 'local', kind, name: file.name, signal })
}
