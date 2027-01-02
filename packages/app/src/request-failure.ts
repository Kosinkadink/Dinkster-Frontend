import { PackInstallError, PackPreparationError, PackSnapshotError, RequestFailure, RuntimeSettingsError, SchemaVersionMismatchError, requestFailureReason } from '@dinkster/client'
import { diag, t, type Diagnostic, type MessageParams } from '@dinkster/core'
import { PageLoadError, type ProductToastItem } from '@dinkster/ui'
import type { AppMessageKey } from './locale.js'

export interface AppFailure {
  readonly key: AppMessageKey
  readonly params?: MessageParams
  readonly retryable: boolean
  readonly detail?: string
  readonly cause?: unknown
}

export type AppToastItem = Omit<ProductToastItem, 'message' | 'detail'> & {
  readonly message: string | AppFailure
  readonly detail?: string | AppFailure
}

export class AppFailureError extends Error {
  constructor(readonly failure: AppFailure) {
    super(failure.key, { cause: failure.cause })
    this.name = 'AppFailureError'
  }
}

const detailListeners = new Set<(detail: string) => void>()
const recordedFailures = new WeakSet<Error>()

/** Technical exceptions belong in Log, independently of the translated summary. */
export function subscribeFailureDetails(listener: (detail: string) => void): () => void {
  detailListeners.add(listener)
  return () => { detailListeners.delete(listener) }
}

export function retainFailureDetail(error: unknown, action?: string): void {
  // Transport failures already have their own Log subscription and privacy policy.
  if (error instanceof RequestFailure || error instanceof RuntimeSettingsError || error instanceof PackInstallError || error instanceof AppFailureError) return
  if (error instanceof PackSnapshotError) { retainFailureDetail(error.cause, action); return }
  if (error instanceof Error) {
    if (recordedFailures.has(error)) return
    recordedFailures.add(error)
  }
  const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (detail) for (const listener of detailListeners) listener(action && action !== detail ? `${action} ${detail}` : detail)
}

/** Problems keeps the keyed explanation after its owner and dedupe fields are copied. */
export function failureDiagnostic(failure: AppFailure, code: string, scope = ''): Diagnostic {
  const { cause: _cause, ...display } = failure
  return diag('error', 'action', code, t(failure.key, failure.params), { data: { appFailure: display, actionScope: scope } })
}

/** Keep application meaning until rendering; transport failures already enter the request Log. */
export function appFailure(error: unknown, key: AppMessageKey = 'request.failure', params?: MessageParams, action?: string): AppFailure {
  retainFailureDetail(error, action ?? (key === 'request.failure' ? undefined : t(key, params)))
  if (error instanceof AppFailureError) return error.failure
  if (error instanceof ProjectNeedsCheckError) return { key: 'projectNeeds.checkFailed', retryable: false, cause: error }
  if (error instanceof PackPreparationError) return {
    key: error.code === 'preparation-stalled' ? 'packPreparation.stalled'
      : error.code === 'preparation-expired' ? 'packPreparation.expired'
      : error.code === 'plan-stale' ? 'search.installExpired'
      : error.code === 'preparation-cancelled' ? 'packPreparation.cancelled' : 'packPreparation.failed',
    retryable: false, cause: error,
  }
  if (error instanceof PackInstallError && error.body?.['error'] === 'preparation-not-found') return { key: 'search.installExpired', retryable: false, cause: error }
  if (error instanceof PackInstallError && error.status === 404) return { key: 'packPreparation.unavailable', retryable: false, cause: error }
  if (error instanceof PackInstallError && error.body?.['error'] === 'managed-generation-required') return { key: 'packPreparation.terminalRequired', retryable: false, cause: error }
  const request = error instanceof RequestFailure ? error : undefined
  const status = request?.status ?? (error instanceof RuntimeSettingsError || error instanceof PackInstallError ? error.status : undefined)
  const denied = status === 401 || status === 403 || request?.code === 'capability-required'
  const unanswered = request !== undefined && status === undefined || error instanceof Error && error.name === 'TimeoutError'
  const explanation = denied ? 'request.reason.access' : key !== 'request.failure' ? key : unanswered ? 'request.reason.unanswered'
    : status !== undefined && status >= 500 ? 'request.reason.server' : key
  return {
    key: explanation,
    ...(explanation === key && params !== undefined ? { params } : {}),
    retryable: !denied && !(error instanceof SchemaVersionMismatchError) &&
      (status === undefined || status === 408 || status === 429 || status >= 500),
    // Do not copy remote prose, response bodies or query values into a control.
    ...(request === undefined ? {} : { detail: request.message }),
    cause: error,
  }
}

export type SchemaFailureReason = 'older' | 'newer' | 'incompatible' | 'access' | 'unanswered' | 'server' | 'unreadable' | 'packs'

export class ProjectNeedsCheckError extends Error {
  constructor() { super(t('projectNeeds.checkFailed')) }
}

export function schemaLoadFailure(error: unknown): { readonly reason: SchemaFailureReason; readonly failure: AppFailure } {
  let reason: SchemaFailureReason = 'unreadable'
  if (error instanceof PackSnapshotError) reason = 'packs'
  else if (error instanceof SchemaVersionMismatchError) {
    reason = !error.hasVersionHeader || typeof error.serverWire !== 'number' || !Number.isFinite(error.serverWire)
      ? 'incompatible' : error.serverWire < error.clientWire ? 'older' : error.serverWire > error.clientWire ? 'newer' : 'incompatible'
  } else if (error instanceof RequestFailure) {
    reason = error.status === 401 || error.status === 403 || error.code === 'capability-required' ? 'access' : error.status === undefined ? 'unanswered' : 'server'
  } else if (error instanceof Error && error.name === 'TimeoutError') reason = 'unanswered'
  const detail = error instanceof PackSnapshotError ? error.cause : error
  return { reason, failure: {
    ...appFailure(detail, 'catalog.nodesUnavailable'),
    ...(detail instanceof SchemaVersionMismatchError ? { detail: detail.message } : {}),
    cause: error,
  } }
}

export function pageLoadFailure(error: unknown, sentence: string, accessDeniedSentence = t('request.reason.access')): PageLoadError {
  const accessDenied = appFailure(error, 'request.failure', undefined, sentence).key === 'request.reason.access'
  return new PageLoadError(accessDenied ? accessDeniedSentence : sentence, !accessDenied)
}

export function failureMessage(error: unknown, sentence = t('request.failure')): string {
  retainFailureDetail(error, sentence === t('request.failure') ? undefined : sentence)
  if (error instanceof ProjectNeedsCheckError) return t('projectNeeds.checkFailed')
  const reason = failureReason(error)
  if (reason === undefined || reason === sentence) return sentence
  if (sentence === '' || sentence === t('request.failure')) return reason
  return `${sentence}${/[.!?\u3002\uff01\uff1f]$/.test(sentence.trimEnd()) ? ' ' : '. '}${reason}`
}

export function failureReason(error: unknown): string | undefined {
  if (error instanceof AppFailureError) return t(error.failure.key, error.failure.params)
  if (error instanceof PackPreparationError || error instanceof PackInstallError) return t(appFailure(error).key)
  if (error instanceof SchemaVersionMismatchError) return t('catalog.nodesUnavailable')
  return requestFailureReason(error, {
    unanswered: t('request.reason.unanswered'),
    access: t('request.reason.access'),
    server: t('request.reason.server'),
  })
}

export function folderFailureMessage(error: unknown, onFailure?: (detail: string) => void, count = 1): string {
  const detail = error instanceof RequestFailure ? error.serverMessage ?? error.message
    : error instanceof Error ? error.message : ''
  if (detail) onFailure?.(detail)
  const code = error instanceof RequestFailure ? error.folderErrorCode : error
  if (code === 'folder-missing') return t('storagePanel.missingFolder', { count })
  if (code === 'not-a-folder') return t('storagePanel.notFolder', { count })
  if (code === 'permission-denied') return t('storagePanel.readDenied', { count })
  if (code === 'read-only-volume') return t('storagePanel.readOnlyDisk')
  return t('storagePanel.unreachable', { count })
}

export function folderWriteFailureMessage(code: string | undefined): string {
  if (code === 'folder-missing' || code === 'not-a-folder') return folderFailureMessage(code)
  const reason = code === 'read-only-volume' ? 'storagePanel.readOnlyDisk'
    : code === 'permission-denied' ? 'storagePanel.writeDenied'
    : 'storagePanel.writeFailed'
  return t(reason)
}
