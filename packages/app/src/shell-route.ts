/**
 * Where the one app stands under the always-on process: the projects page or
 * one project's editor, and how a project opens.
 *
 * A project opens in the shared app (a fade, no page load) only when its
 * installation's engine speaks the schema wire version this build speaks and
 * the installation has not chosen a frontend of its own. Otherwise the
 * installation's own frontend opens at the process's installation frontend
 * address with a page load. The check uses the wire version this code speaks,
 * never a declared range. Once the selected frontend is loaded at its own
 * address, Shell reuses it for that installation's compatible projects.
 */
import { DINKSTER_SCHEMA_WIRE_VERSION } from '@dinkster/core'
import { requestFetch, requestFailure, type SupervisorProgress } from '@dinkster/client'
import { createSignal, type Accessor } from 'solid-js'
import { PROJECT_URL_PARAM, validProjectId } from './projects.js'

declare const __DINKSTER_BUILD__: string | undefined

export const FRONTEND_BUILD: string =
  typeof __DINKSTER_BUILD__ === 'string' && __DINKSTER_BUILD__ !== '' ? __DINKSTER_BUILD__ : 'development'

const fetchRequest = requestFetch((url, init) => fetch(url, init))

const [buildAssetMissingSignal, setBuildAssetMissing] = createSignal(false)
let buildAssetListenersInstalled = false

export const buildAssetMissing: Accessor<boolean> = buildAssetMissingSignal

export function checkBuildAsset404(candidateUrl?: string): void {
  if (buildAssetMissingSignal() || typeof fetch !== 'function' || typeof location === 'undefined') return
  const target = candidateUrl ?? import.meta.url
  let parsed: URL
  try {
    parsed = new URL(target, location.origin)
  } catch {
    return
  }
  if (parsed.origin !== location.origin || !parsed.pathname.startsWith('/assets/')) return
  void fetch(parsed.href, { method: 'HEAD', cache: 'no-store' })
    .then((response) => {
      if (response.status === 404) setBuildAssetMissing(true)
    })
    .catch(() => undefined)
}

export function installBuildAssetFailureListeners(): void {
  if (buildAssetListenersInstalled || typeof window === 'undefined') return
  buildAssetListenersInstalled = true
  window.addEventListener(
    'error',
    (event) => {
      const target = event.target
      if (target instanceof HTMLScriptElement && target.src) checkBuildAsset404(target.src)
    },
    true,
  )
  window.addEventListener('vite:preloadError', () => {
    checkBuildAsset404()
  })
}

export type ShellView =
  | { readonly kind: 'projects'; readonly newProject: boolean; readonly installationRoot?: string }
  | { readonly kind: 'editor'; readonly projectId: string }

export interface InstallationFrontend {
  /** The schema wire version the installation's engine speaks; null when unknown. */
  readonly wire: number | null
  /** How it chose a frontend of its own (folder, dev, git, version), or null. */
  readonly selected: string | null
  /** Whether it has a frontend the installation frontend address can serve. */
  readonly available: boolean
}

export interface ProjectInstallation {
  readonly root: string
  readonly engine: string
  readonly installationId?: string
  readonly name?: string
}

/** The always-on process's status fields the shell reads. */
export interface HomeStatus {
  readonly role: 'home'
  readonly homeId?: string
  readonly state: string
  readonly detail?: string
  readonly progress?: SupervisorProgress | undefined
  readonly libraryPause?: 'updating' | 'moving'
  readonly installationFrontend?: string
  readonly frontendBuild?: string
  readonly updating?: boolean
  readonly open?: ProjectInstallation
}

export function sameInstallation(
  a: ProjectInstallation | undefined,
  b: ProjectInstallation | undefined,
): boolean {
  if (a === undefined || b === undefined) return false
  if (a.installationId !== undefined && b.installationId !== undefined) {
    return a.installationId === b.installationId
  }
  return a.root === b.root && a.engine === b.engine
}

export type OpenPath =
  | { readonly kind: 'here' }
  | { readonly kind: 'own'; readonly reason: 'older' | 'development' }
  | { readonly kind: 'unavailable' }

const NEW_PROJECT_PARAM = 'newProject'
const INSTALLATION_PARAM = 'installation'

export function viewFromUrl(url: URL): ShellView {
  const project = url.searchParams.get(PROJECT_URL_PARAM)
  if (project !== null && validProjectId(project)) return { kind: 'editor', projectId: project }
  const installationRoot = url.searchParams.get(INSTALLATION_PARAM)
  return { kind: 'projects', newProject: url.searchParams.has(NEW_PROJECT_PARAM), ...(installationRoot ? { installationRoot } : {}) }
}

/** The address of a view, keeping the current address's other parameters. */
export function urlForView(current: URL, view: ShellView): URL {
  const url = new URL(current.href)
  url.searchParams.delete(PROJECT_URL_PARAM)
  url.searchParams.delete(NEW_PROJECT_PARAM)
  url.searchParams.delete(INSTALLATION_PARAM)
  if (view.kind === 'editor') url.searchParams.set(PROJECT_URL_PARAM, view.projectId)
  else if (view.installationRoot) url.searchParams.set(INSTALLATION_PARAM, view.installationRoot)
  else if (view.newProject) url.searchParams.set(NEW_PROJECT_PARAM, '')
  return url
}

/** How a project on an installation with these facts opens from this build. */
export function openPath(
  facts: InstallationFrontend | undefined,
  wire: number = DINKSTER_SCHEMA_WIRE_VERSION,
): OpenPath {
  // An installation the process cannot describe opens here; its engine says the rest.
  if (facts === undefined) return { kind: 'here' }
  if (facts.selected === null && facts.wire === wire) return { kind: 'here' }
  if (!facts.available) return { kind: 'unavailable' }
  return { kind: 'own', reason: facts.selected === null ? 'older' : 'development' }
}

/** The status of the always-on process serving this page, or undefined when none does. */
export async function readHomeStatus(signal?: AbortSignal): Promise<HomeStatus | undefined> {
  try {
    const response = await fetchRequest('/supervisor/status', {
      cache: 'no-store',
      headers: { 'X-Dinkster-Build': FRONTEND_BUILD },
      ...(signal ? { signal } : {}),
    })
    if (!response.ok) return undefined
    const status = (await response.json()) as { role?: unknown }
    return status.role === 'home' ? (status as HomeStatus) : undefined
  } catch {
    return undefined
  }
}

export async function readInstallationFrontends(): Promise<ReadonlyMap<string, InstallationFrontend>> {
  const response = await fetchRequest('/supervisor/installations', { cache: 'no-store' })
  if (!response.ok) throw await requestFailure(response)
  const body = (await response.json()) as {
    installations: readonly { root: string; frontend: InstallationFrontend }[]
  }
  return new Map(body.installations.map((row) => [row.root, row.frontend]))
}

export async function readProjectInstallation(project: string): Promise<ProjectInstallation | undefined> {
  const response = await fetchRequest(`/supervisor/projects/${encodeURIComponent(project)}/installation`, { cache: 'no-store' })
  if (!response.ok) throw await requestFailure(response)
  const { root, installationId } = await response.json() as { root: string | null; installationId?: unknown }
  if (root === null) return undefined
  if (typeof root !== 'string' || !root) throw new Error('Malformed project installation')
  return {
    root,
    engine: 'main',
    ...(typeof installationId === 'string' && installationId !== '' ? { installationId } : {}),
  }
}
