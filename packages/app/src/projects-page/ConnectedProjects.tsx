import { createEffect, createSignal, onCleanup, Show } from 'solid-js'
import { asConnectionId } from '@dinkster/core'
import { DinksterConnection } from '@dinkster/client'
import { ProductMenu, type ProductMenuItem } from '@dinkster/ui'
import { readPersistedBackends } from '../app-state-persistence.js'
import { engineProjectsRead } from '../engine-reads.js'
import { useAppMessage } from '../locale.js'
import { currentProjectPerson } from '../project-editor.js'
import { PROJECT_URL_PARAM } from '../projects.js'
import { readHomeStatus } from '../shell-route.js'
import { useSignal } from '../solid-adapter.js'

type Rows = (ProductMenuItem | { note: string })[]

export function ConnectedProjects(props: {
  local: DinksterConnection
  projects: readonly { id: string }[] | undefined
}) {
  const message = useAppMessage()
  const principal = useSignal(props.local.principalGeneration)
  const [groups, setGroups] = createSignal(new Map<string, Rows>())
  const [revision, refresh] = createSignal(0)
  createEffect(() => {
    principal(); revision()
    const projects = props.projects
    setGroups(new Map())
    if (!projects) return
    const controller = new AbortController()
    const { signal } = controller
    onCleanup(() => controller.abort())
    void currentProjectPerson(props.local).then(personId => {
      if (signal.aborted) return
      const hosts = new Map<string, string>()
      for (const { id: projectId } of projects) {
        for (const { baseUrl, label } of readPersistedBackends({ personId, projectId }) ?? []) {
          if (!URL.canParse(baseUrl)) continue
          const url = new URL(baseUrl)
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.origin === location.origin) continue
          hosts.set(url.origin, label)
        }
      }
      for (const [baseUrl, label] of hosts) {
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
            const original = new URL(baseUrl)
            original.searchParams.set(PROJECT_URL_PARAM, id)
            original.searchParams.set('dinksterHome', homeId)
            original.searchParams.set('dinksterUid', uid)
            return [{ label: message('machines.project', { name, id }), onSelect: () => {
              window.open(original.href, '_blank', 'noopener,noreferrer')
            } }]
          })
          show(items.length ? items : [{ note: message('projects.empty') }])
        }).catch(() => show([{ note: message('machines.offline') }]))
      }
    }).catch(() => {})
  })
  const update = () => refresh(n => n + 1)
  window.addEventListener('focus', update)
  onCleanup(() => window.removeEventListener('focus', update))
  return <Show when={groups().size}>
    <ProductMenu label={message('machines.browse')} triggerTestId="connected-projects"
      items={[...groups().values()].flat()} />
  </Show>
}
