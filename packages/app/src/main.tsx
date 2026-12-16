import { render } from 'solid-js/web'
import { createSignal } from 'solid-js'
import { syntheticWorkflow } from '@dinkster/core'
import { fetchMediaBlob, uuidv4 } from '@dinkster/client'
import { setCanvasMediaBlobLoader } from '@dinkster/ui'
import { App } from './App.js'
import { projectsPage, Shell, type ShellNavigation } from './Shell.js'
import { readHomeStatus, readInstallationFrontends, readProjectInstallation, type HomeStatus } from './shell-route.js'
import { AppState, isFrozenTab } from './app-state.js'
import { createAppState, currentProjectPerson, recoverBrowserProjectId, restoreProjectEditor } from './project-editor.js'
import { createBootIndicatorElement, startBootIndicator } from './boot-indicator.js'
import { desktopBridge } from './desktop-bridge.js'
import { bindLocale } from './locale.js'
import { AppProductStringsProvider } from './product-strings.js'
import { sharedShellSession } from './shell-session.js'
import { initializeProjectScope, projectIdFromSearch, PROJECT_URL_PARAM, validProjectId } from './projects.js'
import type { CanvasTestHandles } from './test-bridge.js'
import '@dinkster/ui/styles.css'

// The project scope namespaces every per-project storage key and shared
// worker/channel/lock name. It must be fixed before AppState (or anything
// that touches storage) constructs. Under the always-on process the shell
// sets it again before each editor it mounts.
setCanvasMediaBlobLoader((url, signal) =>
  fetchMediaBlob(url, { signal, errorMessage: 'Video rendition unavailable' }).then((r) => r.blob),
)

initializeProjectScope(projectIdFromSearch(globalThis.location?.search ?? ''))

// Show a minimal centered indicator while fonts and window context load.
// It appears only after 150ms (no flash on a fast boot), names what it is
// waiting on after 3s, and is removed the
// moment the real app renders. See docs/shell.md "Boot indicator".
const root = document.getElementById('root')!
// The page starts on the frame colour (index.html); the first drawn content fades in.
const revealRoot = (): void => {
  requestAnimationFrame(() => root.classList.add('root-shown'))
}
let bootIndicator: ReturnType<typeof createBootIndicatorElement> | undefined
let bootMessageTimer: ReturnType<typeof setTimeout> | undefined
let bootMessageRead: AbortController | undefined
const hideBoot = startBootIndicator({
  onShow: () => {
    bootIndicator = createBootIndicatorElement()
    document.body.appendChild(bootIndicator.el)
    revealRoot()
  },
  onShowMessage: () => {
    const indicator = bootIndicator
    if (!indicator) return
    indicator.showWaitingMessage()
    bootMessageRead = new AbortController()
    const signal = bootMessageRead.signal
    const update = async (): Promise<void> => {
      const home = await readHomeStatus(signal)
      if (signal.aborted || bootIndicator !== indicator) return
      indicator.showWaitingMessage(home?.state === 'starting')
      bootMessageTimer = setTimeout(() => { void update() }, 500)
    }
    void update()
  },
  onHide: () => {
    bootMessageRead?.abort()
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
      syntheticWorkflow: typeof syntheticWorkflow
    } & Partial<CanvasTestHandles>
  }
}

async function bootstrap(): Promise<void> {
  const shellSession = sharedShellSession()
  let project = new URLSearchParams(location.search).get(PROJECT_URL_PARAM)
  try {
    const recovered = await recoverBrowserProjectId(projectIdFromSearch(location.search), shellSession.connection)
    if (validProjectId(project) && recovered !== project) {
      const url = new URL(location.href)
      url.searchParams.set(PROJECT_URL_PARAM, recovered)
      history.replaceState(null, '', url)
      project = recovered
      initializeProjectScope(recovered)
    }
  } catch (error) {
    // An unavailable library must not hide Home's startup or recovery controls.
    console.warn('Browser project recovery could not finish', error)
  }
  const homeRead = projectsPage === undefined ? undefined : readHomeStatus()
  // These reads choose the route, not the project scope or the person on its engine.
  const installationRead = projectsPage !== undefined && validProjectId(project)
    ? readProjectInstallation(project).then((installation) => ({ projectId: project, installation })).catch(() => undefined) : undefined
  const frontendsRead = installationRead === undefined ? undefined : readInstallationFrontends().catch(() => undefined)
  // Canvas measurement must use the same loaded faces as DOM text.
  await Promise.all([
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
  const home = await homeRead
  if (home !== undefined && projectsPage !== undefined) {
    const [initialProject, frontends] = home.libraryPause !== undefined
      ? [undefined, undefined]
      : await Promise.all([installationRead, frontendsRead])
    // The projects page shares the editor's language via the unified ShellSession.
    bindLocale(shellSession.settings, document.documentElement, navigator.language, desktopLocale)
    render(() => <AppProductStringsProvider><Shell home={home} session={shellSession} page={projectsPage!}
      {...(initialProject !== undefined ? { initialProject } : {})}
      {...(frontends !== undefined ? { initialFrontends: frontends } : {})}
      onContentReady={hideBoot} mountEditor={async (projectId, host, shell, projectName, onFrame, currentHome) => {
      const dispose = await startProjectEditor(host, projectId, desktopLocale, desktopWindow, currentHome?.state === 'ready' ? currentHome : await readHomeStatus(), shell, projectName, onFrame)
      return dispose
    }} /></AppProductStringsProvider>, root)
    revealRoot()
    return
  }
  if (validProjectId(project)) await startProjectEditor(root, project, desktopLocale, desktopWindow, home)
  else await startEditor(root, desktopLocale, desktopWindow, undefined)
  hideBoot()
  revealRoot()
}

/** A cold editor cannot read a person's recovery until its engine identifies them. */
async function startProjectEditor(
  host: HTMLElement,
  projectId: string,
  desktopLocale: string | undefined,
  desktopWindow: Parameters<typeof App>[0]['desktopWindow'],
  home: HomeStatus | undefined,
  shell?: ShellNavigation,
  projectName?: string,
  onFrame?: (dispose: () => void) => void,
): Promise<() => void> {
  const recovered = await recoverBrowserProjectId(projectId)
  if (recovered !== projectId) {
    if (shell !== undefined) {
      shell.openProject(recovered)
      return () => {}
    }
    const url = new URL(location.href)
    url.searchParams.set(PROJECT_URL_PARAM, recovered)
    history.replaceState(null, '', url)
    projectId = recovered
    projectName = undefined
  }
  if (home === undefined || home.state === 'ready') {
    const person = await currentProjectPerson()
    initializeProjectScope(projectId, person)
    return (await startEditor(host, desktopLocale, desktopWindow, shell, projectName, await createAppState(), { restoreProject: true, ...(onFrame ? { onFrame } : {}) })).dispose
  }
  initializeProjectScope(projectId, `opening-${uuidv4()}`)
  const pending = await createAppState()
  const original = pending.activeTab()!
  let current = pending
  let disposeEditor = (await startEditor(host, desktopLocale, desktopWindow, shell, projectName, pending, { shareWorkspace: false })).dispose
  let disposed = false
  let restoring = false
  let restored = false
  const backend = pending.backends.get().find((candidate) => candidate.connection === pending.connection)!
  const restore = (): void => {
    if (disposed || restoring || restored || backend.supervisor.get()?.state !== 'ready') return
    restoring = true
    void (async () => {
      const person = await currentProjectPerson()
      if (disposed) return
      const untouched = pending.tabs.get().length === 1 && pending.activeTab() === original && original.store.revision === 0
      const drafts = untouched ? [] : pending.tabs.get().filter((tab) => !isFrozenTab(tab))
        .map((tab) => ({ id: tab.id, title: tab.title, document: tab.store.doc }))
      const active = pending.activeTabId.get()
      disposeEditor()
      initializeProjectScope(projectId, person)
      current = await createAppState()
      restored = true
      try {
        await restoreProjectEditor(current)
      } catch (error) {
        if (disposed) return
        // A worker failure must not strand the cold editor or its typed work.
        console.warn('Shared project recovery unavailable', error)
        current = await createAppState()
      }
      if (disposed) return
      const recovered = current.tabs.get()
      const recoveredActive = current.activeTabId.get()
      for (const tab of drafts) {
        if (disposed) return
        await current.openDocument(tab.document, tab.title)
      }
      if (disposed) return
      if (drafts.length > 0) {
        const ids = new Set(drafts.map((tab) => tab.id))
        current.tabs.set([...current.tabs.get().filter((tab) => ids.has(tab.id)), ...recovered.filter((tab) => !ids.has(tab.id))])
        current.activeTabId.set(current.tabs.get().some((tab) => tab.id === active) ? active : recoveredActive)
      }
      current.flushPersistTabs(true)
      const editor = await startEditor(host, desktopLocale, desktopWindow, shell, projectName, current, { stillWanted: () => !disposed })
      if (disposed) editor.dispose()
      else disposeEditor = editor.dispose
    })().catch((error: unknown) => console.warn('Project recovery could not finish', error))
      .finally(() => { restoring = false })
  }
  const unsubscribe = pending.backendsTick.subscribe(restore)
  restore()
  return () => {
    disposed = true
    unsubscribe()
    disposeEditor()
    current.dispose()
  }
}

/** Build one project's editor into ``host``; the returned disposer ends it. */
async function startEditor(
  host: HTMLElement,
  desktopLocale: string | undefined,
  desktopWindow: Parameters<typeof App>[0]['desktopWindow'],
  shell: ShellNavigation | undefined,
  projectName?: string,
  app: AppState | undefined = undefined,
  options: { readonly shareWorkspace?: boolean; readonly stillWanted?: () => boolean; readonly restoreProject?: boolean; readonly onFrame?: (dispose: () => void) => void } = {},
): Promise<{ readonly app: AppState; readonly dispose: () => void }> {
  app ??= await createAppState()
  if (options.shareWorkspace !== false) app.deferPendingEditsUntilWorkspace()
  const disposeLocale = bindLocale(app.settings, document.documentElement, navigator.language, desktopLocale)
  // Browser tests reach the app as soon as it exists; they wait for
  // readiness through it, not for the kept node tables below.
  if (import.meta.env.MODE === 'test') {
    window.__dinksterTest = { app, semanticDerivations: 0, syntheticWorkflow }
    app.pages.register((await import('../test/fixtures/note-document.js')).testNotes)
  }
  if (options.stillWanted?.() === false) {
    disposeLocale()
    app.dispose()
    return { app, dispose: () => {} }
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
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    disposeRender()
    disposeLocale()
  }
  options.onFrame?.(dispose)
  hideBoot()
  revealRoot()
  void Promise.all([started, opening]).then(() => {
    if (!disposed && options.shareWorkspace !== false) return app.enableWorkspaceAuthority()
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

// Do not hide startup failures: a rejected bootstrap remains an observable
// unhandled rejection, matching the previous failed module-evaluation path.
void bootstrap()
