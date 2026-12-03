import { createEffect, createSignal, Show } from 'solid-js'
import { createPageLoad, ProductLoading } from '@dinkster/ui'
import { SetupForm, type SetupStatus } from './SetupForm.js'
import { setupInProgress } from './setup-job.js'
import { readHomeStatus } from './shell-route.js'
import { useAppMessage } from './locale.js'

/** The empty editor and catalog recovery share the process-owned setup flow. */
export function EditorFirstRunSetup(props: {
  readonly backendUrl: string
  readonly requested?: boolean
  readonly onComplete?: () => void
  readonly onStatusChange?: (status: SetupStatus | undefined) => void
}) {
  const message = useAppMessage()
  const [completed, setCompleted] = createSignal(false)
  const firstRun = createPageLoad<boolean>()
  createEffect(() => {
    const backendUrl = props.backendUrl
    void firstRun.load(async () => {
      const url = new URL(backendUrl || '/', location.href)
      if (url.origin !== location.origin || url.pathname.replace(/\/$/, '') !== '') return false
      try {
        const state = await readHomeStatus()
        if (state === undefined || state.open) return false
        const installations = await fetch('/supervisor/installations', { cache: 'no-store' })
        if (!installations.ok) return false
        const rows = await installations.json()
        if (!Array.isArray(rows.installations)) return false
        return rows.installations.length === 0 || await setupInProgress()
      } catch {
        return false
      }
    }, { retainValue: false })
  })
  const visible = () => props.requested === true || firstRun.value() === true
  return <Show when={!completed() && (visible() || firstRun.loading())}>
    <div class="editor-first-run-setup" data-canvas-centre>
      <Show when={!props.requested && firstRun.loading()}>
        <div class="dinkster-page-load-loading"><ProductLoading label={message('setup.loading')} /></div>
      </Show>
      <Show when={visible()}><SetupForm surface="editor" onStatusChange={props.onStatusChange} onInstallation={() => { setCompleted(true); props.onComplete?.() }} /></Show>
    </div>
  </Show>
}
