import { uuidv4 } from '@dinkster/core'
import { createSignal, onCleanup } from 'solid-js'
import type { AppState, Tab } from './app-state.js'
import type { DesktopWindowLayout, DinksterDesktopBridge } from './desktop-bridge.js'
import { assignWorkflow, retainedWorkflowTime, retainWorkflow, scopedSharedName, workflowOwner, workspaceFocus } from './projects.js'

type Request = { kind: 'offer' | 'ready' | 'focus'; from: string; to: string; id: string; token: string; backend: string }

/** Only placement changes hands. Both stores stay subscribed to the document authority. */
export function workspaceViews(app: AppState, host: DinksterDesktopBridge, self: string, layout: DesktopWindowLayout) {
  const channel = new BroadcastChannel(scopedSharedName(`dinkster-views:${import.meta.url}`))
  const [revision, update] = createSignal(0)
  const refresh = () => update(n => n + 1)
  const pending = new Map<string, Request>()
  const offers = new Map<string, Request>()
  const initial = layout.windows.filter(w => w.kind === 'primary')
  const first = initial[0]?.id === self
  const owns = (id: string) => {
    revision()
    return (workflowOwner(id) ?? initial[0]?.id) === self
  }
  app.ownsWorkspaceTab = owns
  app.claimWorkspaceTab = id => { assignWorkflow(id, self); refresh() }
  const restored = workspaceFocus()
  for (const tab of app.tabs.get()) {
    const owner = workflowOwner(tab.id)
    // A missing owner can be a deliberately closed workspace. Reopen only on request.
    if (first && owner === null) assignWorkflow(tab.id, self)
    if (owns(tab.id)) void app.workflowChecks.refreshWorkflowAssets(tab)
  }
  if (restored && owns(restored) && app.tabs.get().some(tab => tab.id === restored)) app.activeTabId.set(restored)
  const live = (id: string) => app.tabs.get().find(tab => tab.id === id && app.sharedViewReady(tab))
  const reply = () => {
    for (const [id, offer] of offers) {
      const tab = live(id)
      if (!tab || app.backendForTab(tab).baseUrl !== offer.backend) continue
      offers.delete(id)
      channel.postMessage({ ...offer, kind: 'ready', from: self, to: offer.from })
    }
  }
  const focus = (id: string) => {
    const tab = live(id)
    if (owns(id) && tab) {
      app.activeTabId.set(id)
      void app.workflowChecks.refreshWorkflowAssets(tab)
    }
  }
  const commit = async (request: Request) => {
    const move = pending.get(request.id)
    if (!move || move.token !== request.token || move.to !== request.from) return
    const tab = live(move.id)
    if (!tab || !owns(tab.id) || !await host.focusWorkspace(move.to)) return
    if (pending.get(move.id) !== move || tab !== live(move.id) || !owns(tab.id) ||
      app.backendForTab(tab).baseUrl !== move.backend) return
    pending.delete(move.id)
    app.flushPersistTabs(true)
    assignWorkflow(move.id, move.to)
    app.workflowChecks.sessionReleased(tab.id, tab)
    refresh()
    channel.postMessage({ ...move, kind: 'focus' })
  }
  channel.onmessage = ({ data }: MessageEvent<Request | { kind: 'join'; from: string }>) => {
    if (data.kind === 'join') {
      for (const move of pending.values()) if (move.to === data.from) channel.postMessage(move)
    } else if (data.to === self) {
      if (data.kind === 'offer') { offers.set(data.id, data); reply() }
      if (data.kind === 'ready') void commit(data).catch(console.error)
      if (data.kind === 'focus') { refresh(); focus(data.id) }
    }
  }
  const changed = app.tabs.subscribe(reply)
  const active = app.activeTabId.subscribe(id => { if (id && owns(id)) workspaceFocus(id) })
  app.focusWorkspaceTab = id => {
    const target = workflowOwner(id)
    if (!target || target === self) app.activeTabId.set(id)
    else void host.focusWorkspace(target).then(async found => {
      if (!found && (await host.windowLayout()).windows.some(window => window.id === target)) return
      if (app.disposed || workflowOwner(id) !== target) return
      if (found) channel.postMessage({ kind: 'focus', from: self, to: target, id })
      else { assignWorkflow(id, self); refresh(); focus(id) }
    })
  }
  window.addEventListener('storage', refresh)
  onCleanup(host.onWorkspaceClose(async save => {
    if (!await app.prepareWorkspaceClose(save)) return false
    const closedAt = Date.now()
    for (const tab of app.tabs.get()) {
      if (owns(tab.id) && app.isTabDirty(tab.id)) retainWorkflow(tab.id, closedAt)
    }
    return true
  }))
  channel.postMessage({ kind: 'join', from: self })
  onCleanup(() => {
    changed(); active(); pending.clear(); channel.close()
    window.removeEventListener('storage', refresh)
  })
  return {
    owns,
    retained(tabs: readonly Tab[], current: DesktopWindowLayout) {
      revision()
      const open = new Set(current.windows.map(window => window.id))
      return tabs.flatMap(tab => {
        const owner = workflowOwner(tab.id)
        if (!owner || owner === self || open.has(owner)) return []
        const openedAt = retainedWorkflowTime(tab.id)
        return openedAt ? [{ title: tab.title, openedAt, open: () => app.focusWorkspaceTab?.(tab.id) }] : []
      }).sort((a, b) => b.openedAt - a.openedAt)
    },
    async move(tab: Tab, x?: number, y?: number) {
      if (!owns(tab.id) || !live(tab.id)) return
      app.flushPersistTabs(true)
      const to = await host.workflowDestination(x, y)
      if (!to || app.disposed || !owns(tab.id) || !live(tab.id)) return
      const move: Request = { kind: 'offer', from: self, to, id: tab.id, token: uuidv4(), backend: app.backendForTab(tab).baseUrl }
      pending.set(tab.id, move)
      channel.postMessage(move)
      setTimeout(() => { if (pending.get(tab.id) === move) pending.delete(tab.id) }, 15000)
    },
  }
}
