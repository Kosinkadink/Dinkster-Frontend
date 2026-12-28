import {
  createSignal,
  diag,
  t,
  type Diagnostic,
  type Signal,
} from '@dinkster/core'
import type { Tab } from './app-state.js'
import type { EditorSplitStore } from './editor-split-store.js'
import type { ProblemsStore } from './problems.js'
import {
  focusGroup,
  focusedGroup,
  layoutGroups,
  moveTabToGroup,
  repairEditorLayout,
  setActiveTab,
} from './editor-layout.js'
import { createPageTabHost, isPageTab, type PageTab } from './page-tabs.js'

export type AppTab = Tab | PageTab

/** Shell tabs besides workflows; workflow persistence and execution keep only real workflows. */
export function createAppPageTabs(state: {
  readonly tabs: Signal<readonly Tab[]>
  readonly activeTabId: Signal<string>
  readonly editorSplits: EditorSplitStore
  readonly problems: Pick<ProblemsStore, 'report' | 'clear'>
}) {
  const recordProblems = Symbol('document-tab-record')
  const tabs = createSignal<readonly AppTab[]>(state.tabs.get())
  const unsubscribe = state.tabs.subscribe((workflows) => {
    const byId = new Map(workflows.map((tab) => [tab.id, tab]))
    const previous = tabs.get()
    const retained = new Set(previous.map((tab) => tab.id))
    const ordered = workflows.filter((tab) => retained.has(tab.id))
    let index = 0
    tabs.set([
      ...previous.flatMap((tab): AppTab[] => {
        if (isPageTab(tab)) return [tab]
        return byId.has(tab.id) ? [ordered[index++]!] : []
      }),
      ...workflows.filter((tab) => !retained.has(tab.id)),
    ])
  })
  // Prune closed groups before the focused group adopts a new tab.
  const currentLayout = () => {
    const layout = repairEditorLayout(
      state.editorSplits.layout.get(),
      tabs.get().map((tab) => tab.id),
    )
    const active = state.activeTabId.get()
    const owner = layoutGroups(layout.root).find((group) => group.tabIds.includes(active))
    return owner ? focusGroup(layout, owner.id) : layout
  }
  const placeNewTab = (id: string, groupId?: string) => {
    const before = currentLayout()
    const layout = repairEditorLayout(
      groupId ? focusGroup(before, groupId) : before,
      [...tabs.get().map((tab) => tab.id), id],
    )
    state.editorSplits.layout.set(setActiveTab(layout, layout.focusedGroupId, id))
  }
  const host = createPageTabHost<Tab>({
    tabs: () => tabs.get(),
    setTabs: (next, openedId) => {
      const active = state.activeTabId.get()
      if (openedId !== undefined) placeNewTab(openedId)
      else if (
        tabs.get().some((tab) => tab.id === active) &&
        !next.some((tab) => tab.id === active)
      ) {
        const remaining = repairEditorLayout(
          currentLayout(),
          next.map((tab) => tab.id),
        )
        state.editorSplits.layout.set(remaining)
        state.activeTabId.set(focusedGroup(remaining).activeTabId)
      }
      tabs.set(next)
      const workflows = next.filter((tab): tab is Tab => !isPageTab(tab))
      const previous = state.tabs.get()
      if (
        workflows.length !== previous.length ||
        workflows.some((tab, index) => tab !== previous[index])
      )
        state.tabs.set(workflows)
    },
    activeId: () => state.activeTabId.get(),
    setActiveId: (id) => state.activeTabId.set(id),
    reportUnrecorded: (titles) => {
      if (titles.length === 0) state.problems.clear(recordProblems)
      else
        state.problems.report(recordProblems, [
          diag(
            'warning',
            'command',
            // The Problems panel shows browser-storage notices for this prefix.
            'workspace.recovery.documentTabs',
            t('documentTabs.notRecorded', { title: titles.join(', ') }),
          ),
        ])
    },
    onReplace: (page, workflow) => {
      const ids = tabs.get().map((tab) => tab.id)
      const layout = repairEditorLayout(state.editorSplits.layout.get(), ids)
      const group = layoutGroups(layout.root).find((group) =>
        group.tabIds.includes(page.id),
      )!
      const withWorkflow = repairEditorLayout(layout, [
        ...new Set([...ids, workflow.id]),
      ])
      state.editorSplits.layout.set(
        repairEditorLayout(
          moveTabToGroup(
            withWorkflow,
            workflow.id,
            group.id,
            group.tabIds.indexOf(page.id),
          ),
          ids.filter((id) => id !== page.id).concat(workflow.id),
        ),
      )
    },
  })
  return {
    ...host,
    placeNewTab,
    changed: tabs,
    dispose: () => {
      unsubscribe()
      host.dispose()
    },
  }
}
