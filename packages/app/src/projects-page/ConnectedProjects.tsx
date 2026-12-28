import { createEffect, createSignal, onCleanup, Show } from 'solid-js'
import { asConnectionId } from '@dinkster/core'
import { DinksterConnection } from '@dinkster/client'
import { CanvasEditorPicture, ProductDialog, ProductErrorBanner, ProductMenu, ProductNotice, type ProductMenuItem } from '@dinkster/ui'
import { desktopBridge, type WorkflowOverview } from '../desktop-bridge.js'
import { WorkflowOverviewCanvas } from './WorkflowOverviewCanvas.js'
import { readPersistedBackends } from '../app-state-persistence.js'
import { engineProjectsRead } from '../engine-reads.js'
import { useAppMessage } from '../locale.js'
import { currentProjectPerson } from '../project-editor.js'
import { PROJECT_URL_PARAM } from '../projects.js'
import { readHomeStatus } from '../shell-route.js'
import { useSignal } from '../solid-adapter.js'

type Rows = (ProductMenuItem | { note: string })[]
const inspectionLifetime = 3000

export function ConnectedProjects(props: {
  local: DinksterConnection
  projects: readonly { id: string }[] | undefined
}) {
  const message = useAppMessage()
  const principal = useSignal(props.local.principalGeneration)
  const [groups, setGroups] = createSignal(new Map<string, Rows>())
  const [offers, setOffers] = createSignal<Rows>([])
  const [inspection, setInspection] = createSignal<{ project: string; graph?: WorkflowOverview; failed?: boolean }>()
  let generation = 0
  let stopInspection: (() => void) | undefined
  const dismiss = () => {
    generation++
    stopInspection?.()
    stopInspection = undefined
    setInspection(undefined)
  }
  const desktop = desktopBridge()
  const [openError, setOpenError] = createSignal<string>()
  const remote = desktop?.remoteProjects
  if (remote?.checkInspection && remote.onInspectionInterrupted) {
    const inspect = (handle: string, project: string) => {
      dismiss()
      if (document.hidden) return
      const pending = generation
      const events = new AbortController()
      const unsubscribe = remote.onInspectionInterrupted(dismiss)
      for (const event of ['offline', 'online', 'pagehide']) window.addEventListener(event, dismiss, { signal: events.signal })
      for (const event of ['visibilitychange', 'freeze', 'resume']) document.addEventListener(event, dismiss, { signal: events.signal })

      // Count time in flight against freshness. A stalled check cannot extend the previous deadline.
      let deadline = Date.now() + inspectionLifetime
      let expiry = setTimeout(dismiss, inspectionLifetime)
      let renewal: ReturnType<typeof setTimeout> | undefined
      stopInspection = () => {
        clearTimeout(expiry)
        clearTimeout(renewal)
        events.abort()
        unsubscribe()
      }
      const renew = async () => {
        if (pending !== generation) return
        const started = Date.now()
        if (started >= deadline || document.hidden) return dismiss()
        const current = await remote.checkInspection({ handle }).catch(() => false)
        if (pending !== generation) return
        if (!current || Date.now() >= deadline || document.hidden) return dismiss()
        deadline = started + inspectionLifetime
        clearTimeout(expiry)
        expiry = setTimeout(dismiss, deadline - Date.now())
        renewal = setTimeout(renew, inspectionLifetime / 2)
      }
      setInspection({ project })
      void remote.inspectWorkflow({ handle }).then(graph => {
        if (pending !== generation) return
        if (Date.now() >= deadline || document.hidden) return dismiss()
        setInspection({ project, graph })
        renewal = setTimeout(renew, Math.max(0, deadline - Date.now() - inspectionLifetime / 2))
      }).catch(() => {
        if (pending !== generation) return
        dismiss()
        setInspection({ project, failed: true })
      })
    }
    const refreshOffers = () => {
      dismiss()
      setOffers([])
      const current = generation
      void remote.listHomes().then(({ homes }) => {
        if (current !== generation) return
        const rows: Rows = []
        for (const { handle, label, installationLabel, inspectionProject: project, state } of homes) {
          if (state !== 'ready' || !project) continue
          rows.push({ note: installationLabel ? `${label} / ${installationLabel}` : label }, {
            label: message('machines.inspect', { project }),
            onSelect: () => inspect(handle, project),
          })
        }
        setOffers(rows)
      }).catch(() => {})
    }
    const unsubscribe = remote.onHomesChanged(refreshOffers)
    refreshOffers()
    onCleanup(() => { unsubscribe(); dismiss() })
  }
  const [revision, refresh] = createSignal(0)
  const [hosts, setHosts] = createSignal(new Map<string, string>())
  const [open, setOpen] = createSignal(false)
  createEffect(() => {
    principal(); revision()
    const projects = props.projects
    setHosts(new Map())
    if (!projects) return
    const controller = new AbortController()
    const { signal } = controller
    onCleanup(() => controller.abort())
    void currentProjectPerson(props.local).then(personId => {
      if (signal.aborted) return
      const discovered = new Map<string, string>()
      for (const { id: projectId } of projects) {
        for (const { baseUrl, label } of readPersistedBackends({ personId, projectId }) ?? []) {
          if (!URL.canParse(baseUrl)) continue
          const url = new URL(baseUrl)
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.origin === location.origin) continue
          discovered.set(url.origin, label)
        }
      }
      setHosts(discovered)
    }).catch(() => {})
  })
  createEffect(() => {
    setGroups(new Map())
    if (!open()) return
    const controller = new AbortController()
    const { signal } = controller
    onCleanup(() => controller.abort())
    for (const [baseUrl, label] of hosts()) {
      const show = (items: Rows) => {
        if (!signal.aborted) setGroups(previous => new Map(previous).set(baseUrl, [
          { note: `${label} (${baseUrl})` }, ...items,
        ]))
      }
      show([{ note: message('projects.loading') }])
      void readHomeStatus(signal, baseUrl).then(async home => {
        const homeId = home?.homeId
        if (!homeId || signal.aborted) throw new Error('Home unavailable')
        const remote = new DinksterConnection({ id: asConnectionId(baseUrl), baseUrl, clientId: 'shell' })
        const rows = await engineProjectsRead(remote)()
        const items = rows.flatMap(({ name, id, uid }) => {
          if (!uid) return []
          const label = message('machines.project', { name, id })
          if (desktop) return [{ label, description: message('machines.openOriginal'), onSelect: () => {
            setOpenError(undefined)
            if (!desktop.openConnectedOriginal) {
              setOpenError(message('machines.updateDesktop'))
              return
            }
            void desktop.openConnectedOriginal({ origin: baseUrl, homeId, projectId: id, uid })
              .catch(() => setOpenError(message('machines.openFailed')))
          } }]
          const original = new URL(baseUrl)
          original.searchParams.set(PROJECT_URL_PARAM, id)
          original.searchParams.set('dinksterHome', homeId)
          original.searchParams.set('dinksterUid', uid)
          return [{ label, onSelect: () => {
            window.open(original.href, '_blank', 'noopener,noreferrer')
          } }]
        })
        show(items.length ? items : [{ note: message('projects.empty') }])
      }).catch(() => show([{ note: message('machines.offline') }]))
    }
  })
  const update = () => refresh(n => n + 1)
  window.addEventListener('focus', update)
  onCleanup(() => window.removeEventListener('focus', update))
  return <>
    <Show when={openError()}>
      <ProductErrorBanner onDismiss={() => setOpenError(undefined)}>{openError()}</ProductErrorBanner>
    </Show>
    <Show when={hosts().size || offers().length}>
      <ProductMenu label={message('machines.browse')} triggerTestId="connected-projects"
        heading={hosts().size ? message('machines.browse') : undefined}
        onOpen={() => setOpen(true)} onClose={() => setOpen(false)}
        items={[...groups().values()].flat().concat(offers())} />
    </Show>
    <Show when={inspection()}>
      {view => <ProductDialog title={message('machines.overview', { project: view().project })}
        size="wide" onDismiss={dismiss} testId="workflow-inspection">
        <Show when={!view().failed} fallback={<ProductErrorBanner onDismiss={dismiss}>{message('machines.inspectionUnavailable')}</ProductErrorBanner>}>
          <ProductNotice>{message('machines.readOnly')}</ProductNotice>
          <CanvasEditorPicture loading={!view().graph}>
            <Show when={view().graph} keyed>{graph => <WorkflowOverviewCanvas graph={graph} />}</Show>
          </CanvasEditorPicture>
        </Show>
      </ProductDialog>}
    </Show>
  </>
}
