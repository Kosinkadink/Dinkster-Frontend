import { PackSnapshotError, PrincipalsError, RequestFailure, RuntimeSettingsError, SchemaVersionMismatchError, requestFailureReason } from '@dinkster/client'
import { t } from '@dinkster/core'
import { PageLoadError } from '@dinkster/ui'

export type SchemaFailureReason = 'older' | 'newer' | 'incompatible' | 'access' | 'unanswered' | 'server' | 'unreadable' | 'packs'

export class ProjectNeedsCheckError extends Error {
  constructor() { super(t('projectNeeds.checkFailed')) }
}

export function schemaLoadFailure(error: unknown): { readonly reason: SchemaFailureReason; readonly message: string } {
  let reason: SchemaFailureReason = 'unreadable'
  if (error instanceof PackSnapshotError) reason = 'packs'
  else if (error instanceof SchemaVersionMismatchError) {
    reason = !error.hasVersionHeader || typeof error.serverWire !== 'number' || !Number.isFinite(error.serverWire)
      ? 'incompatible' : error.serverWire < error.clientWire ? 'older' : error.serverWire > error.clientWire ? 'newer' : 'incompatible'
  } else if (error instanceof RequestFailure) {
    reason = error.status === undefined ? 'unanswered' : error.status === 401 || error.status === 403 ? 'access' : 'server'
  } else if (error instanceof Error && error.name === 'TimeoutError') reason = 'unanswered'
  const detail = error instanceof PackSnapshotError ? error.cause : error
  const message = detail instanceof RequestFailure
    ? failureReason(detail) ?? t('request.reason.server')
    : detail instanceof Error ? detail.message : 'Node definitions could not be loaded.'
  return { reason, message }
}

export function pageLoadFailure(error: unknown, sentence: string, accessDeniedSentence = t('request.reason.access')): PageLoadError {
  const accessDenied = (error instanceof RequestFailure || error instanceof PrincipalsError || error instanceof RuntimeSettingsError) && (error.status === 401 || error.status === 403)
  const message = sentence.replace(/[.\u3002]$/, '')
  return new PageLoadError(accessDenied ? accessDeniedSentence.replace(/[.\u3002]$/, '') : message, !accessDenied)
}

export function failureMessage(error: unknown, sentence = t('request.failure')): string {
  if (error instanceof ProjectNeedsCheckError) return error.message
  const reason = failureReason(error)
  if (reason !== undefined && (
    reason.startsWith('Library update ') ||
    reason.startsWith('Library move ') ||
    reason.startsWith('This library cannot be opened because native file locking is unavailable:') ||
    reason.startsWith('This library moved to ') ||
    reason.startsWith('Lost the library connection.') ||
    reason.startsWith('The library is still in use')
  )) return reason
  if (reason === undefined) return sentence
  if (sentence === '' || sentence === t('request.failure')) return reason
  return `${sentence}${/[.!?\u3002\uff01\uff1f]$/.test(sentence.trimEnd()) ? ' ' : '. '}${reason}`
}

export function failureReason(error: unknown): string | undefined {
  if (error instanceof SchemaVersionMismatchError) return error.message
  return requestFailureReason(error, {
    unanswered: t('request.reason.unanswered'),
    access: t('request.reason.access'),
    server: t('request.reason.server'),
  })
}

export function folderFailureMessage(error: unknown, onFailure?: (detail: string) => void, count = 1): string {
  const detail = error instanceof RequestFailure ? error.serverMessage ?? error.message
    : error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (detail) onFailure?.(detail)
  if (/not a directory|not a folder|ENOTDIR/i.test(detail)) return t('storagePanel.notFolder', { count })
  if (/permission denied|not allowed to read|EACCES|EPERM/i.test(detail)) return t('storagePanel.readDenied', { count })
  return t('storagePanel.unreachable', { count })
}

export function folderWriteFailureMessage(detail: string): string {
  const reason = /read-only file system|read-only disk|EROFS/i.test(detail) ? 'storagePanel.readOnlyDisk'
    : /permission denied|not allowed to write|access is denied|EACCES|EPERM/i.test(detail) ? 'storagePanel.writeDenied'
    : 'storagePanel.writeFailed'
  return `${t('storagePanel.cannotSave')} ${t(reason)}`
}
