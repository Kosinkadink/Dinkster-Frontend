import type { AssetRef } from '@dinkster/core'
import { uuidv4 } from '@dinkster/client'
import { AppFailureError } from './request-failure.js'

/** Import refusals retain keyed guidance and the original technical cause. */
export class FileImportError extends AppFailureError {}

export type DesktopPanelPlacement = 'dock' | 'rail' | 'bottom'

export type DesktopWindowContext =
  | { readonly id: string; readonly kind: 'primary' }
  | { readonly id: string; readonly kind: 'workflow'; readonly workflowId: string }
  | { readonly id: string; readonly kind: 'panel'; readonly panelId: string; readonly returnPlacement: DesktopPanelPlacement }

export interface DesktopWindowLayout {
  readonly windows: readonly DesktopWindowContext[]
}

/**
 * A validated dinkster:// request delivered by the desktop shell: identifiers
 * only, never credentials.
 */
export interface DesktopDeepLink {
  readonly projectId: string
  readonly workflowId: string
  readonly backendUrl?: string
}

export interface DesktopConnectionCredentials {
  /** Whether OS-keychain-backed encryption is available for storing secrets. */
  readonly custody: boolean
  /** Profile ids that have a stored credential. */
  readonly profiles: readonly string[]
}

export type DesktopSaveResult =
  | { readonly status: 'saved'; readonly name: string }
  | { readonly status: 'closed' }

export interface DesktopFileImport {
  readonly name: string
  readonly mediaType: string
  readonly kind?: string
  readonly mount?: string
  readonly folder?: string
}

export interface DesktopFileImportProgress {
  readonly phase: 'copying' | 'publishing'
  readonly received: number
  readonly total: number | null
}

export interface WslStatus {
  readonly available: boolean
  readonly ready: boolean
  readonly distribution: string
  readonly detail: string
}

export interface WslJob {
  readonly id: string
  readonly operation: 'prepare' | 'copy-models'
  readonly state: 'running' | 'cancelling' | 'completed' | 'cancelled' | 'failed'
  readonly progress: { readonly stage: string; readonly completed: number; readonly total: number | null }
  readonly result?: WslStatus | string
  readonly error?: string
}

export interface DesktopInfo {
  readonly appVersion: string
  readonly automaticInstall?: boolean
  readonly automaticChecks?: boolean
  readonly automaticDownload?: boolean
  readonly tools?: {
    readonly ownership: 'owned' | 'external'
    readonly restartBlockedReason?: string
    readonly lastRestartError?: string
    readonly runningVersion: string
    readonly state: 'idle' | 'checking' | 'available' | 'bundled' | 'downloading' | 'ready' | 'current' | 'installing' | 'blocked' | 'failed' | 'adopted'
    readonly version?: string
    readonly detail?: string
    readonly totalBytes?: number
    readonly offerSha256?: string
    readonly checkedAt?: string
    readonly lastCheckError?: string
  }
  readonly update: {
    readonly state: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'current' | 'installing' | 'blocked' | 'failed' | 'health-required'
    readonly healthAttempt?: string
    readonly detail: string
    readonly version?: string
    readonly releaseNotes?: string
    readonly downloadedBytes?: number
    readonly totalBytes?: number
    readonly offerSha256?: string
    readonly toolsManifestSha256?: string
    readonly checkedAt?: string
    readonly lastCheckError?: string
  }
}

export interface UpdateRestart {
  readonly protocol: 1
  readonly attempt: string
  readonly phase: 'prepare' | 'confirm' | 'save' | 'commit' | 'abort'
  readonly offerSha256: string
  readonly version: string
  readonly deadline: string
}

/** Native pins the handle to one session, grant, Home, installation and project. */
export interface RunDestinationRow {
  readonly handle: string
  readonly homeLabel: string
  readonly installationLabel: string
  readonly id: string
  readonly uid: string
  readonly name: string
  readonly saved?: { readonly name: string; readonly owner: string; readonly record: string; readonly revision: number }
}

export type RunKey = Pick<RunDestinationRow, 'handle' | 'id' | 'uid'> & { readonly clientId: string; readonly jobId: string }
type RunReceipt = Pick<RunKey, 'clientId' | 'jobId'> & {
  readonly state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'refused' | 'unknown'
}

/** Native binds the handle to either owner execution or a single shared revision. */
export interface RemoteRuns {
  listDestinations(): Promise<{ readonly items: readonly RunDestinationRow[] }>
  submit(input: RunKey & ({ readonly graph: object; readonly targets: readonly string[] } | { graph?: never; targets?: never })): Promise<RunReceipt>
  lookup(input: RunKey): Promise<RunReceipt & { outputs?: Record<string, Record<string, string | number | boolean | null>> }>
  onChanged(listener: () => void): () => void
}

export interface WorkflowOverview {
  nodes: { label: string; x: number; y: number }[]
  links: { from: number; to: number }[]
}

export interface DinksterDesktopBridge {
  openAccountSignIn?(): Promise<void>
  readonly remoteRuns?: RemoteRuns
  readonly remoteProjects?: {
    listHomes(): Promise<{ homes: { handle: string; label: string; installationLabel?: string; inspectionProject?: string; state: 'ready' | 'offline' | 'revoked' }[] }>
    inspectWorkflow(input: { handle: string }): Promise<WorkflowOverview>
    checkInspection(input: { handle: string }): Promise<boolean>
    onInspectionInterrupted(listener: () => void): () => void
    onHomesChanged(listener: () => void): () => void
  }
  openHomeSetup?(): Promise<void>
  signInHomeSetup?(): Promise<void>
  wslStatus?(): Promise<WslStatus>
  prepareWsl?(): Promise<WslJob>
  wslProjectRoot?(id: string): Promise<string>
  /** Undefined means the native folder picker was closed without choosing. */
  copyWslModels?(): Promise<WslJob | undefined>
  wslJob?(id: string): Promise<WslJob>
  cancelWslJob?(id: string): Promise<WslJob>
  saveFile?(bytes: Uint8Array, suggestedName: string): Promise<DesktopSaveResult>
  locale(): Promise<string>
  info(): Promise<unknown>
  onInfo?(listener: (info: DesktopInfo) => void): () => void
  checkForUpdates?(): Promise<void>
  downloadUpdate?(offerSha256: string): Promise<void>
  installUpdate?(): Promise<void>
  setAutomaticChecks?(enabled: boolean): Promise<void>
  setAutomaticDownload?(enabled: boolean): Promise<void>
  setAutomaticInstall?(enabled: boolean): Promise<void>
  checkForToolsUpdates?(): Promise<void>
  downloadAndRestartToolsUpdate?(offerSha256: string): Promise<void>
  reportUpdateHealth?(health: {protocol: 1; attempt: string; projectId: string}): Promise<void>
  onUpdateRestart?(listener: (request: UpdateRestart) => void): () => void
  replyUpdateRestart?(reply: Pick<UpdateRestart, 'protocol' | 'attempt'> & {
    phase: Exclude<UpdateRestart['phase'], 'abort'>
    documentRevision: string
    result: 'ready' | 'dirty' | 'blocked' | 'saved' | 'save-all' | 'later'
  }): Promise<void>
  fileCapabilities(backendUrl: string): Promise<{ readonly nativeFolderChoice: boolean; readonly reveal: boolean; readonly resolvePath?: boolean; readonly importFile?: boolean; readonly importProgress?: boolean }>
  chooseDirectory(backendUrl: string): Promise<string | undefined>
  revealFile?(backendUrl: string, asset: { readonly digest: string; readonly scope: 'local'; readonly project: string }, location?: { readonly storage: 'vault' } | { readonly storage: 'mount'; readonly virtualPath: string }): Promise<{ readonly mode: 'selected' | 'folder' }>
  revealModelLocation?(backendUrl: string, location: string): Promise<void>
  resolveDroppedFile?(backendUrl: string, file: File): Promise<
    | { readonly status: 'resolved'; readonly asset: AssetRef }
    | { readonly status: 'refused'; readonly reason: 'not-resolvable' | 'not-native-file' | 'unsupported-backend' }
  >
  importFile?(backendUrl: string, file: File, destination: DesktopFileImport, transfer?: { readonly id: string; onProgress(progress: DesktopFileImportProgress): void }): Promise<
    | { readonly status: 'imported'; readonly asset: AssetRef }
    | { readonly status: 'refused'; readonly reason: 'not-native-file' | 'unsupported-backend' }
  >
  cancelFileImport?(id: string): Promise<void>
  windowContext(): Promise<DesktopWindowContext>
  windowLayout(): Promise<DesktopWindowLayout>
  openWorkflowWindow(workflowId: string, x?: number, y?: number): Promise<void>
  openPanelWindow(panelId: string, returnPlacement: DesktopPanelPlacement): Promise<void>
  redockWindow(): Promise<void>
  /** Rebind this workspace window to a project: reloads it into the new scope. */
  switchProject(projectId: string): Promise<void>
  /** Open an additional workspace window bound to a project. */
  openProjectWindow(projectId: string): Promise<void>
  openConnectedOriginal?(selection: { origin: string; homeId: string; projectId: string; uid: string }): Promise<void>
  /**
   * Store (secret string), replace, or clear (null) the credential for a
   * connection profile. The secret is encrypted in the main process and is
   * never readable back from the renderer; the desktop shell injects it as
   * an Authorization header for the profile's exact origin.
   */
  setConnectionCredential(profileId: string, url: string | undefined, secret: string | null): Promise<void>
  /**
   * Clear a deleted profile's credential and permanently refuse later sets
   * for its id, so an in-flight save from another window cannot recreate an
   * unmanageable credential. Removal only; token clearing uses
   * setConnectionCredential with a null secret.
   */
  retireConnectionProfile(profileId: string): Promise<void>
  connectionCredentials(): Promise<DesktopConnectionCredentials>
  /** Drain deep links queued for this window. */
  takeDeepLinks(): Promise<readonly DesktopDeepLink[]>
  onWindowLayout(listener: (layout: DesktopWindowLayout) => void): () => void
  onDeepLinkPending(listener: () => void): () => void
}

declare global {
  interface Window {
    dinksterDesktop?: DinksterDesktopBridge | DesktopFileBridge
  }
}

export type DesktopFileBridge = Pick<DinksterDesktopBridge, 'saveFile' | 'fileCapabilities' | 'chooseDirectory' | 'revealFile' | 'revealModelLocation' | 'resolveDroppedFile' | 'importFile' | 'cancelFileImport'>

export function desktopSaveBridge(): { saveFile(bytes: Uint8Array, suggestedName: string): Promise<DesktopSaveResult> } | undefined {
  const saveFile = window.dinksterDesktop?.saveFile
  return typeof saveFile === 'function' ? { saveFile } : undefined
}

export function desktopBridge(): DinksterDesktopBridge | undefined {
  const bridge = window.dinksterDesktop
  return bridge && 'locale' in bridge && typeof bridge.locale === 'function' &&
    'info' in bridge && typeof bridge.info === 'function' ? bridge : undefined
}

export function desktopFileBridge(): DesktopFileBridge | undefined {
  const bridge = window.dinksterDesktop
  return typeof bridge?.fileCapabilities === 'function' ? bridge : undefined
}

/** Match the selected backend and progress support used by native imports. */
export async function nativeFileImportAvailable(backendUrl: string, progress = false): Promise<boolean> {
  const bridge = desktopFileBridge()
  if (!bridge?.importFile || (progress && !bridge.cancelFileImport)) return false
  try {
    const capabilities = await bridge.fileCapabilities(new URL(backendUrl || '/', window.location.href).href)
    return capabilities.importFile === true && (!bridge.cancelFileImport || capabilities.importProgress === true)
  } catch {
    return false
  }
}

export function isProjectBackend(baseUrl: string, projectId: string): boolean {
  return new URL(window.location.href).searchParams.get('dinksterProject') === projectId &&
    new URL(baseUrl || '/', window.location.href).origin === window.location.origin
}

export function isNativeProjectBackend(baseUrl: string, projectId: string): boolean {
  return desktopFileBridge() !== undefined && isProjectBackend(baseUrl, projectId)
}

function nativeAssetRef(value: unknown): AssetRef | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const asset = value as AssetRef
  if (Object.keys(asset).length !== 5 || !/^blake3:[a-f0-9]{64}$/.test(asset.digest) ||
      typeof asset.name !== 'string' || asset.name === '' || /[/\\\0]/.test(asset.name) ||
      !Number.isSafeInteger(asset.size) || asset.size < 0 ||
      typeof asset.mediaType !== 'string' || asset.mediaType === '' || typeof asset.virtualPath !== 'string') return undefined
  if (asset.virtualPath === '') return asset
  const segments = asset.virtualPath.split('/')
  return segments.length >= 3 && segments[0] === 'mounts' && segments.at(-1) === asset.name &&
    !/[\\\0]/.test(asset.virtualPath) && segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..')
    ? asset : undefined
}

/** Missing native support or an explicit unsupported/native-file refusal permits streaming. */
export async function importNativeAsset(backendUrl: string, file: File, destination: DesktopFileImport, isCurrent: () => boolean, transfer?: {
  readonly signal: AbortSignal
  readonly onProgress?: (progress: DesktopFileImportProgress) => void
}): Promise<AssetRef | undefined> {
  transfer?.signal.throwIfAborted()
  const bridge = desktopFileBridge()
  if (!isCurrent() || !bridge?.importFile) return undefined
  if (transfer?.onProgress && !bridge.cancelFileImport) return undefined
  let cancel: (() => void) | undefined
  let active = true
  try {
    const url = new URL(backendUrl || '/', window.location.href).href
    let pending: ReturnType<NonNullable<DesktopFileBridge['importFile']>>
    if (transfer && bridge.cancelFileImport) {
      const id = uuidv4()
      pending = bridge.importFile(url, file, destination, {
        id,
        onProgress: (progress) => {
          if (active && !transfer.signal.aborted && isCurrent()) transfer.onProgress?.(progress)
        },
      })
      const cancelFileImport = bridge.cancelFileImport
      cancel = () => { void cancelFileImport(id).catch(() => {}) }
      transfer.signal.addEventListener('abort', cancel, { once: true })
      // Invocation precedes cancellation so Stop cannot arrive before the transfer exists.
      if (transfer.signal.aborted) cancel()
    } else {
      pending = bridge.importFile(url, file, destination)
    }
    const result = await pending
    transfer?.signal.throwIfAborted()
    if (!isCurrent()) return undefined
    if (result?.status === 'refused' && Object.keys(result).length === 2 &&
        ['not-native-file', 'unsupported-backend'].includes(result.reason)) return undefined
    if (result?.status === 'imported' && Object.keys(result).length === 2) {
      const asset = nativeAssetRef(result.asset)
      if (asset !== undefined) return asset
    }
  } catch (cause) {
    transfer?.signal.throwIfAborted()
    throw new FileImportError({ key: 'assets.import.nativeFailed', retryable: false, cause })
  } finally {
    active = false
    if (cancel) transfer?.signal.removeEventListener('abort', cancel)
  }
  throw new FileImportError({ key: 'assets.import.nativeInvalid', retryable: false })
}

/** Only an explicit refusal permits the caller to offer byte upload. */
export async function resolveDroppedAsset(backendUrl: string, file: File, isCurrent: () => boolean): Promise<AssetRef | undefined> {
  const bridge = desktopFileBridge()
  if (!bridge?.resolveDroppedFile) return undefined
  const url = new URL(backendUrl || '/', window.location.href).href
  try {
    const capabilities = await bridge.fileCapabilities(url)
    if (typeof capabilities?.nativeFolderChoice !== 'boolean' || typeof capabilities.reveal !== 'boolean' ||
        (capabilities.resolvePath !== undefined && typeof capabilities.resolvePath !== 'boolean')) throw new Error('Invalid native capability response')
    if (!isCurrent() || capabilities.resolvePath !== true) return undefined
    const result = await bridge.resolveDroppedFile(url, file)
    if (!isCurrent()) return undefined
    if (result?.status === 'refused' && Object.keys(result).length === 2 &&
        ['not-resolvable', 'not-native-file', 'unsupported-backend'].includes(result.reason)) return undefined
    if (result?.status === 'resolved' && Object.keys(result).length === 2) {
      const asset = nativeAssetRef(result.asset)
      if (asset !== undefined && asset.virtualPath !== '') return asset
    }
  } catch (cause) {
    // Native errors may contain private server details; keep the renderer message keyed.
    throw new FileImportError({ key: 'assets.import.resolveFailed', retryable: false, cause })
  }
  throw new FileImportError({ key: 'assets.import.resolveInvalid', retryable: false })
}
