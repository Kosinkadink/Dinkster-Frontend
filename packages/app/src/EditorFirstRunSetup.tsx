import { createEffect, createSignal, Show } from 'solid-js'
import { fetchSupervisorInstallations } from '@dinkster/client'
import { createPageLoad, ProductScrollbar } from '@dinkster/ui'
import { SetupForm, type SetupStatus } from './SetupForm.js'
import { setupInProgress } from './setup-job.js'
import { readHomeStatus } from './shell-route.js'
import { PROJECT_URL_PARAM } from './projects.js'

/**
 * Standalone first run and explicitly requested catalog recovery share setup.
 * Opening a project never implies permission to set up an installation.
 */
export function EditorFirstRunSetup(props: {
  readonly backendUrl: string
  readonly requested?: boolean
  readonly onComplete?: () => void
  readonly onStatusChange?: (status: SetupStatus | undefined) => void
}) {
  const [completed, setCompleted] = createSignal(false)
  const firstRun = createPageLoad<boolean>()
  const read = async (backendUrl: string) => {
    if (new URLSearchParams(location.search).has(PROJECT_URL_PARAM)) return false
    const url = new URL(backendUrl || '/', location.href)
    if (url.origin !== location.origin || url.pathname.replace(/\/$/, '') !== '') return false
    try {
      const state = await readHomeStatus()
      if (state === undefined || state.open) return false
      const installations = await fetchSupervisorInstallations({ allowNonOk: true })
      if (!installations.ok || !Array.isArray(installations.data?.installations)) return false
      return installations.data.installations.length === 0 || await setupInProgress()
    } catch {
      return false
    }
  }
  createEffect(() => {
    const backendUrl = props.backendUrl
    void firstRun.load(() => read(backendUrl), { loading: false })
  })
  const visible = () => (props.requested === true || !firstRun.pending() && firstRun.value() === true) && !completed()
  return <Show when={visible()}>
    <div class="editor-first-run-setup" data-canvas-centre><SetupForm surface="editor" onStatusChange={props.onStatusChange} onInstallation={() => { setCompleted(true); props.onComplete?.() }} /></div>
    <ProductScrollbar />
  </Show>
}
