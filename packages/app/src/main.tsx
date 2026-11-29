import { render } from 'solid-js/web'
import { syntheticWorkflow } from '@dinkster/core'
import { App } from './App.js'
import { projectsPage, Shell, type ShellNavigation } from './Shell.js'
import { readHomeStatus } from './shell-route.js'
import { AppState } from './app-state.js'
import { openProjectEditor } from './project-editor.js'
import { createBootIndicatorElement, startBootIndicator } from './boot-indicator.js'
import { desktopBridge } from './desktop-bridge.js'
import { bindLocale, bindPersistedLocale } from './locale.js'
import { bindTheme, bindPersistedTheme } from './theme.js'
import { activeProjectId, initializeProjectScope, projectIdFromSearch, PROJECT_URL_PARAM, validProjectId } from './projects.js'
import type { CanvasTestHandles } from './test-bridge.js'
import './fonts.css'
import './styles.css'

// The project scope namespaces every per-project storage key and shared
// worker/channel/lock name. It must be fixed before AppState (or anything
// that touches storage) constructs. Under the always-on process the shell
// sets it again before each editor it mounts.
initializeProjectScope(projectIdFromSearch(globalThis.location?.search ?? ''))
const disposeBootTheme = bindPersistedTheme()

// Show a minimal centered indicator while fonts and window context load.
// It appears only after 150ms (no flash on a fast boot), names what it is
// waiting on after 3s, and is removed the
// moment the real app renders. See docs/shell.md "Boot indicator".
const root = document.getElementById('root')!
// The page starts on the frame colour (index.html); the first drawn content fades in.
const revealRoot = (): void => {
  requestAnimationFrame(() => root.classList.add('root-shown'))
}
let bootEl: HTMLElement | undefined
const hideBoot = startBootIndicator({
  onShow: () => {
    bootEl = createBootIndicatorElement().el
    root.appendChild(bootEl)
    revealRoot()
  },
  onShowMessage: () => {
    const waiting = bootEl?.querySelector<HTMLElement>('.boot-indicator-waiting')
    if (waiting) waiting.hidden = false
  },
  onHide: () => {
    bootEl?.remove()
    bootEl = undefined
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
  const home = projectsPage === undefined ? undefined : await readHomeStatus()
  hideBoot()
  if (home !== undefined && projectsPage !== undefined) {
    // The projects page shares the editor's frame; it follows the persisted theme and language.
    bindPersistedLocale(globalThis.localStorage, document.documentElement, navigator.language, desktopLocale)
    render(() => <Shell home={home} page={projectsPage!} mountEditor={async (projectId, host, shell, projectName) => {
      const app = await openProjectEditor(projectId)
      const { dispose } = await startEditor(host, desktopLocale, desktopWindow, shell, projectName, app)
      await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
      return dispose
    }} />, root)
    revealRoot()
    return
  }
  disposeBootTheme()
  const project = new URLSearchParams(location.search).get(PROJECT_URL_PARAM)
  const app = validProjectId(project) ? await openProjectEditor(project) : new AppState()
  await startEditor(root, desktopLocale, desktopWindow, undefined, undefined, app)
  revealRoot()
}

/** Build one project's editor into ``host``; the returned disposer ends it. */
async function startEditor(
  host: HTMLElement,
  desktopLocale: string | undefined,
  desktopWindow: Parameters<typeof App>[0]['desktopWindow'],
  shell: ShellNavigation | undefined,
  projectName?: string,
  app: AppState = new AppState(),
): Promise<{ readonly app: AppState; readonly dispose: () => void }> {
  const disposeTheme = bindTheme(app.settings)
  const disposeLocale = bindLocale(app.settings, document.documentElement, navigator.language, desktopLocale)
  // Browser tests reach the app as soon as it exists; they wait for
  // readiness through it, not for the kept node tables below.
  if (import.meta.env.MODE === 'test') {
    window.__dinksterTest = { app, semanticDerivations: 0, syntheticWorkflow }
  }
  // Restored tabs draw from the kept node tables on their first frame. The
  // browser store is a cache, so a slow one only costs that, never startup.
  const [, initialProjectName] = await Promise.all([
    Promise.race([app.loadKeptSchemas(), new Promise((resolve) => setTimeout(resolve, 1000))]),
    projectName ?? app.connection.getProject(activeProjectId()).then((project) => project.name, () => undefined),
  ])
  const started = app.start()

  const disposeRender = render(() => <App
    app={app}
    initialProjectName={initialProjectName}
    {...(desktopWindow ? { desktopWindow } : {})}
    {...(shell ? { shell } : {})}
  />, host)
  void started.then(() => app.enableWorkspaceAuthority()).catch((error: unknown) => {
    console.warn('Shared editing could not start', error)
  })
  return {
    app,
    dispose: () => {
      disposeRender()
      disposeLocale()
      disposeTheme()
    },
  }
}

// Do not hide startup failures: a rejected bootstrap remains an observable
// unhandled rejection, matching the previous failed module-evaluation path.
void bootstrap()
