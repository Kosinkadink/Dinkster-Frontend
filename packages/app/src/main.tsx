import { render } from 'solid-js/web'
import { createEffect, createRoot, createSignal, onCleanup } from 'solid-js'
import { countWorkUntilDone, syntheticWorkflow, t } from '@dinkster/core'
import { fetchMediaBlob } from '@dinkster/client'
import { ProductRetryButton, ProductWaitClock, setCanvasMediaBlobLoader } from '@dinkster/ui'
import { App } from './App.js'
import { projectsPage, Shell, type ShellNavigation } from './Shell.js'
import { readHomeStatus, readInstallationFrontends, readProjectInstallation, requestSupervisorSnapshot } from './shell-route.js'
import { AppState } from './app-state.js'
import { createAppState, currentProjectPerson, restoreProjectEditor } from './project-editor.js'
import { createBootIndicatorElement, startBootIndicator } from './boot-indicator.js'
import { desktopBridge, type DesktopInfo } from './desktop-bridge.js'
import { engineProjectRead } from './engine-reads.js'
import { listenForUpdateRestart } from './update-restart.js'
import { bindLocale, bindPersistedLocale } from './locale.js'
import { AppProductStringsProvider } from './product-strings.js'
import { sharedShellSession } from './shell-session.js'
import { initializeProjectScope, initializeWorkspace, projectIdFromSearch, PROJECT_URL_PARAM, validProjectId } from './projects.js'
import type { CanvasTestHandles } from './test-bridge.js'
import '@dinkster/ui/styles.css'

// The project scope namespaces every per-project storage key and shared
// worker/channel/lock name. It must be fixed before AppState (or anything
// that touches storage) constructs. Under the always-on process the shell
// sets it again before each editor it mounts.
setCanvasMediaBlobLoader((url, signal) =>
  fetchMediaBlob(url, { signal, errorMessage: 'Video rendition unavailable' }).then((r) => r.blob),
)

const homeSetup = new URLSearchParams(location.search).get('homeSetup') === '1'
if (!homeSetup) initializeProjectScope(projectIdFromSearch(globalThis.location?.search ?? ''))

// Show a minimal centered indicator while fonts and window context load.
// It appears only after 150ms (no flash on a fast boot), names what it is
// waiting on after 3s, and is removed the
// moment the real app renders. See docs/shell.md "Boot indicator".
const root = document.getElementById('root')!
const editors = new Set<AppState>()
// The page starts on the frame colour (index.html); the first drawn content fades in.
const revealRoot = (): void => {
  requestAnimationFrame(() => root.classList.add('root-shown'))
}
let bootIndicator: ReturnType<typeof createBootIndicatorElement> | undefined
let bootMessageTimer: ReturnType<typeof setTimeout> | undefined
let bootMessageRead: AbortController | undefined
let disposeClock: (() => void) | undefined
const homeRead = homeSetup || projectsPage === undefined ? undefined : requestSupervisorSnapshot()
const hideBoot = startBootIndicator({
  onShow: () => {
    bootIndicator = createBootIndicatorElement()
    disposeClock = render(() => <ProductWaitClock />, bootIndicator.clock)
    document.body.appendChild(bootIndicator.el)
    revealRoot()
  },
  onShowMessage: () => {
    const indicator = bootIndicator
    if (!indicator || homeSetup) return
    indicator.showWaitingMessage(false, !!homeRead)
    bootMessageRead = new AbortController()
    const signal = bootMessageRead.signal
    const update = async (): Promise<void> => {
      const home = await readHomeStatus(signal)
      if (signal.aborted || bootIndicator !== indicator) return
      indicator.showWaitingMessage(home?.state === 'starting')
      bootMessageTimer = setTimeout(() => { void update() }, 500)
    }
    // Follow the initial decision rather than issuing a second stalled probe.
    void Promise.resolve(homeRead).then((snapshot) => {
      if (!signal.aborted && snapshot?.probe.kind !== 'unreachable') void update()
    })
  },
  onHide: () => {
    bootMessageRead?.abort()
    disposeClock?.()
    clearTimeout(bootMessageTimer)
    bootIndicator?.el.remove()
    bootIndicator = undefined
  },
})

// The explicit test build exposes mutable app/canvas handles to Playwright.
// Ordinary development and production builds do not publish this bridge.
declare global {
  interface Window {
    __dinksterTestDefaultProtocol?: 'v1'
    __dinksterTest?: {
      app: AppState
      semanticDerivations: number
      countWorkUntilDone: typeof countWorkUntilDone
      syntheticWorkflow: typeof syntheticWorkflow
    } & Partial<CanvasTestHandles>
  }
}

async function bootstrap(): Promise<void> {
  if (homeSetup) {
    const { HomeSetup } = await import('./HomeSetup.js')
    bindPersistedLocale(undefined, document.documentElement, navigator.language)
    hideBoot()
    render(() => <AppProductStringsProvider><HomeSetup /></AppProductStringsProvider>, root)
    revealRoot()
    return
  }
  const shellSession = sharedShellSession()
  const project = new URLSearchParams(location.search).get(PROJECT_URL_PARAM)
  // These reads choose the route, not the project scope or the person on its engine.
  const installationRead = projectsPage !== undefined && validProjectId(project)
    ? readProjectInstallation(project).then((installation) => ({ projectId: project, installation })).catch(() => undefined) : undefined
  const frontendsRead = installationRead === undefined ? undefined : readInstallationFrontends().catch(() => undefined)
  // Wait for the other faces even if one fails so canvas and DOM agree on metrics.
  await Promise.allSettled([
    document.fonts.load('400 13px "Noto Sans"'),
    document.fonts.load('600 13px "Noto Sans"'),
    document.fonts.load('italic 600 13px "Noto Sans"'),
    document.fonts.load('400 13px "Noto Sans Mono"'),
  ])
  const desktop = desktopBridge()
  const desktopLocale = await desktop?.locale()
  const desktopWindow = desktop
    ? { context: await desktop.windowContext(), layout: await desktop.windowLayout() }
    : undefined
  const snapshot = await homeRead
  if (snapshot?.probe.kind === 'unreachable') throw new Error(snapshot.probe.error)
  const home = snapshot?.home
  const params = new URLSearchParams(location.search)
  if (params.has('dinksterHome') || params.has('dinksterUid')) {
    const original = home?.homeId && home.homeId === params.get('dinksterHome') && validProjectId(project)
      ? await engineProjectRead(shellSession.connection, project)().catch(() => undefined) : undefined
    if (!original?.uid || original.uid !== params.get('dinksterUid')) {
      bindLocale(shellSession.settings, document.documentElement, navigator.language, desktopLocale)
      hideBoot()
      root.textContent = t('machines.changed')
      revealRoot()
      return
    }
    const url = new URL(location.href)
    url.searchParams.delete('dinksterHome')
    url.searchParams.delete('dinksterUid')
    history.replaceState(history.state, '', url)
  }
  if (desktop) listenForUpdateRestart(desktop, editors)
  if (home !== undefined && projectsPage !== undefined) {
    const [initialProject, frontends] = home.libraryPause !== undefined
      ? [undefined, undefined]
      : await Promise.all([installationRead, frontendsRead])
    // The projects page shares the editor's language via the unified ShellSession.
    bindLocale(shellSession.settings, document.documentElement, navigator.language, desktopLocale)
    render(() => <AppProductStringsProvider><Shell home={home} session={shellSession} page={projectsPage!}
      {...(initialProject !== undefined ? { initialProject } : {})}
      {...(frontends !== undefined ? { initialFrontends: frontends } : {})}
      onContentReady={hideBoot} mountEditor={async (projectId, host, shell, projectName, onFrame) => {
      const dispose = await startProjectEditor(host, projectId, desktopLocale, desktopWindow, shell, projectName, onFrame)
      return dispose
    }} /></AppProductStringsProvider>, root)
    revealRoot()
    return
  }
  if (validProjectId(project)) await startProjectEditor(root, project, desktopLocale, desktopWindow)
  else {
    await initializeWorkspace(projectIdFromSearch(location.search), desktopWindow?.context.id)
    await startEditor(root, desktopLocale, desktopWindow, undefined)
  }
  hideBoot()
  revealRoot()
}

/** Home identifies the person and serves saved work even without an engine. */
async function startProjectEditor(
  host: HTMLElement,
  projectId: string,
  desktopLocale: string | undefined,
  desktopWindow: Parameters<typeof App>[0]['desktopWindow'],
  shell?: ShellNavigation,
  projectName?: string,
  onFrame?: (dispose: () => void) => void,
): Promise<() => void> {
  await initializeWorkspace(projectId, desktopWindow?.context.id)
  const person = await currentProjectPerson()
  initializeProjectScope(projectId, person)
  const project = await engineProjectRead(sharedShellSession().connection, projectId)()
  const app = await createAppState(project.uid ? { projectId, personId: person, projectUid: project.uid } : undefined)
  const editor = await startEditor(host, desktopLocale, desktopWindow, shell, projectName, app, { restoreProject: true, ...(onFrame ? { onFrame } : {}) })
  const desktop = desktopBridge()
  if (!desktop?.reportUpdateHealth) return editor.dispose
  // Updates keeps this editor mounted. A report interrupted by navigation needs
  // a fresh authority check when the project becomes current again.
  return createRoot(stop => {
    createEffect(() => {
      const view = shell?.view()
      if (view && (view.kind !== 'editor' || view.projectId !== projectId || shell?.opening())) return
      let active = true
      onCleanup(() => { active = false })
      void desktop.info().then(async info => {
        if (!active) return
        const update = (info as DesktopInfo)?.update
        if (update?.state !== 'health-required' || !update.healthAttempt) return stop()
        const project = await engineProjectRead(sharedShellSession().connection, projectId)()
        if (!active || project.id !== projectId) return
        await editor.app.enableWorkspaceAuthority()
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        if (active && editors.has(editor.app) && !editor.app.disposed && host.isConnected) {
          await desktop.reportUpdateHealth?.({ protocol: 1, attempt: update.healthAttempt, projectId })
          stop()
        }
      }).catch(() => { /* Only a new project activation may retry a refused report. */ })
    })
    return () => {
      stop()
      editor.dispose()
    }
  })
}

/** Build one project's editor into ``host``; the returned disposer ends it. */
async function startEditor(
  host: HTMLElement,
  desktopLocale: string | undefined,
  desktopWindow: Parameters<typeof App>[0]['desktopWindow'],
  shell: ShellNavigation | undefined,
  projectName?: string,
  app: AppState | undefined = undefined,
  options: { readonly restoreProject?: boolean; readonly onFrame?: (dispose: () => void) => void } = {},
): Promise<{ readonly app: AppState; readonly dispose: () => void }> {
  app ??= await createAppState()
  app.deferPendingEditsUntilWorkspace()
  const disposeLocale = bindLocale(app.settings, document.documentElement, navigator.language, desktopLocale)
  // Browser tests reach the app as soon as it exists; they wait for
  // readiness through it, not for the kept node tables below.
  if (import.meta.env.MODE === 'test') {
    window.__dinksterTest = { app, semanticDerivations: 0, syntheticWorkflow, countWorkUntilDone }
    app.pages.register((await import('../test/fixtures/note-document.js')).testNotes)
  }
  const [projectOpening, setProjectOpening] = createSignal(options.restoreProject === true)
  let disposed = false
  const emptyWorkspace = app.tabs.get().every((tab) =>
    Object.values(tab.store.doc.graphs).every((graph) => Object.keys(graph.nodes).length === 0))
  const started = app.start()
  const opening = options.restoreProject ? restoreProjectEditor(app) : Promise.resolve(app)
  void opening.then(() => { if (!disposed) setProjectOpening(false) }, () => {})
  // Empty canvases need document authority, not a synchronous node-table build.
  const emptyFrame = options.restoreProject && emptyWorkspace
    ? opening.then(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }), () => undefined)
    : undefined
  void app.loadKeptSchemas(emptyFrame, started).catch((error: unknown) => console.warn('Kept node tables unavailable', error))

  const disposeRender = render(() => <App
    app={app}
    projectOpening={projectOpening()}
    awaitNodeTables
    initialProjectName={projectName}
    {...(desktopWindow ? { desktopWindow } : {})}
    {...(shell ? { shell } : {})}
  />, host)
  editors.add(app)
  const stopNavigationGuard = shell?.registerNavigationGuard?.(crossOrigin => app.prepareForNavigation(crossOrigin))
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    stopNavigationGuard?.()
    editors.delete(app)
    disposeRender()
    disposeLocale()
  }
  options.onFrame?.(dispose)
  hideBoot()
  revealRoot()
  void Promise.all([started, opening]).then(() => {
    if (!disposed) return app.enableWorkspaceAuthority()
  }).catch((error: unknown) => {
    console.warn('Shared editing could not start', error)
  })
  try {
    await opening
  } catch (error) {
    app.recordHostLog('error', 'startup', error instanceof Error ? error.stack ?? error.message : String(error))
    dispose()
    throw error
  }
  return { app, dispose }
}

void bootstrap().catch((error: unknown) => {
  console.error('Dinkster startup failed', error)
  hideBoot()
  root.replaceChildren()
  render(() => <AppProductStringsProvider>
    <div class="boot-indicator">
      <div class="boot-indicator-inner">
        <p role="alert">{t('startup.failed')}</p>
        <ProductRetryButton onClick={() => location.reload()} />
      </div>
    </div>
  </AppProductStringsProvider>, root)
  revealRoot()
})
