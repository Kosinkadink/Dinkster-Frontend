import {
  batch,
  createComponent,
  createEffect,
  createRoot,
  getOwner,
  on,
  onCleanup,
  Show,
  untrack,
  type Accessor,
  type JSX,
} from 'solid-js'
import { uuidv4 } from '@dinkster/core'
import type { WorkflowTabItem } from './WorkflowTabs.js'
import {
  readScopedJsonArray,
  writeScopedJsonArray,
} from './scoped-browser-storage.js'

export interface PageTab extends WorkflowTabItem {
  readonly editorKind: 'page'
  readonly pageId: string
  readonly parameters?: unknown
  /** Present on every tab of a document page. */
  readonly document?: PageDocument
}

export const isPageTab = (tab: WorkflowTabItem): tab is PageTab =>
  tab.editorKind === 'page'

export interface PageTabContext<T extends WorkflowTabItem> {
  readonly tab: PageTab
  readonly close: () => void
  readonly replaceWithWorkflow: (workflow: T) => boolean
}

interface PageKind {
  readonly id: string
  readonly icon: NonNullable<WorkflowTabItem['icon']>
  readonly enabled?: Accessor<boolean>
}

/** A page with at most one tab, which does not come back after a reload. */
export interface PageTabDescriptor<T extends WorkflowTabItem> extends PageKind {
  readonly document?: never
  readonly title: string
  readonly component: (context: PageTabContext<T>) => JSX.Element
}

/** One open document of a document page: what its tab shows and keeps. */
export interface PageDocument {
  readonly title: Accessor<string>
  /**
   * How to reopen this document after a reload, as JSON: an id, view
   * state, or a short local draft. The host records it in browser storage
   * whenever it changes and refuses one over DOCUMENT_SNAPSHOT_LIMIT
   * characters, telling the person that tab will not come back. Large or
   * server-owned content stays in the kind's own store; the snapshot keeps
   * only its reference.
   */
  readonly snapshot: Accessor<unknown>
  readonly dirty?: Accessor<boolean>
  /** Runs for Save while this document's tab is active and dirty. */
  readonly save?: () => void | Promise<void>
}

/**
 * A page that opens a new tab each time and brings its tabs back after a
 * reload. `document` runs inside the tab's own reactive root, which ends
 * when the tab closes; it receives the data passed to `open` for a new
 * document or the saved snapshot for a restored one, and returns undefined
 * for data it cannot read, which is then forgotten.
 */
export interface DocumentPageDescriptor<
  T extends WorkflowTabItem,
  D extends PageDocument = PageDocument,
> extends PageKind {
  document(data: unknown): D | undefined
  component(context: PageTabContext<T> & { readonly document: D }): JSX.Element
}

type AnyPageDescriptor<T extends WorkflowTabItem> =
  | PageTabDescriptor<T>
  | DocumentPageDescriptor<T>

/** Characters of JSON one recorded document may take in browser storage. */
export const DOCUMENT_SNAPSHOT_LIMIT = 16 * 1024
const DOCUMENT_TABS_KEY = 'dinkster.documentTabs'
const RECORD_DELAY_MS = 400

interface DocumentEntry {
  readonly id: string
  readonly page: string
  readonly snapshot: unknown
  readonly active?: true
}

const isDocumentEntry = (entry: unknown): entry is DocumentEntry =>
  typeof (entry as DocumentEntry | null)?.id === 'string' &&
  typeof (entry as DocumentEntry | null)?.page === 'string' &&
  (entry as DocumentEntry).id.startsWith(
    `page:${(entry as DocumentEntry).page}:`,
  )

/** Pages share tab order and selection, but never need a workflow document. */
export function createPageTabHost<T extends WorkflowTabItem>(state: {
  readonly tabs: Accessor<readonly (T | PageTab)[]>
  /** Only a foreground open needs placement. Restored tabs keep their saved slots. */
  readonly setTabs: (tabs: readonly (T | PageTab)[], openedId?: string) => void
  readonly activeId: Accessor<string>
  readonly setActiveId: (id: string) => void
  /** Titles of open documents that will not come back after a reload. */
  readonly reportUnrecorded: (titles: readonly string[]) => void
  readonly onReplace?: (page: PageTab, workflow: T) => void
}) {
  const pages = new Map<string, AnyPageDescriptor<T>>()
  const registrations = new Set<() => void>()
  /** Open documents, each with the root that ends its reactive work. */
  const documents = new Map<string, () => void>()
  /** Recorded documents whose kind is not registered, enabled, or open yet. */
  let pending: DocumentEntry[] = []
  let recording = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let written = ''
  let unrecorded = ''
  /** A host that is ending leaves its tabs, and so the saved layout, alone. */
  let ending = false

  const documentTabs = (): PageTab[] =>
    state
      .tabs()
      .filter(
        (tab): tab is PageTab =>
          isPageTab(tab) && tab.document !== undefined && documents.has(tab.id),
      )
  /** Undefined for a snapshot that is not JSON or over the limit. */
  const entryOf = (tab: PageTab): DocumentEntry | undefined =>
    untrack(() => {
      try {
        const snapshot = tab.document!.snapshot()
        const size = JSON.stringify(snapshot)?.length
        if (size === undefined || size > DOCUMENT_SNAPSHOT_LIMIT)
          return undefined
        return {
          id: tab.id,
          page: tab.pageId,
          snapshot,
          ...(state.activeId() === tab.id ? { active: true as const } : {}),
        }
      } catch {
        return undefined
      }
    })
  const flush = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    if (!recording) return
    let refused: string[] = []
    const tabs = untrack(documentTabs)
    const entries = tabs.flatMap((tab) => {
      const entry = entryOf(tab)
      if (entry === undefined) refused.push(tab.title)
      return entry === undefined ? [] : [entry]
    })
    const all = [...entries, ...pending]
    const json = JSON.stringify(all)
    if (json !== written) {
      if (writeScopedJsonArray(DOCUMENT_TABS_KEY, isDocumentEntry, () => all))
        written = json
      // Nothing written this time: every open document's latest state is lost.
      else refused = untrack(() => tabs.map((tab) => tab.title))
    }
    const report = JSON.stringify(refused)
    if (report !== unrecorded) {
      unrecorded = report
      state.reportUnrecorded(refused)
    }
  }
  /** Coalesces bursts such as typing into one write. */
  const record = (): void => {
    if (!recording || timer !== undefined) return
    timer = setTimeout(flush, RECORD_DELAY_MS)
  }

  /** Builds a document tab; undefined when its kind cannot read `data`. */
  const load = (
    pageId: string,
    page: DocumentPageDescriptor<T>,
    data: unknown,
    id: string,
  ): PageTab | undefined =>
    createRoot((dispose) => {
      const document = page.document(data)
      if (document === undefined) {
        dispose()
        return undefined
      }
      createEffect(on(document.snapshot, record, { defer: true }))
      documents.set(id, dispose)
      return {
        id,
        get title() {
          return document.title()
        },
        icon: page.icon,
        editorKind: 'page',
        pageId,
        document,
      }
    })
  /** Ends documents whose tabs left; a closed document is forgotten. */
  const settle = (): void => {
    const open = new Set(state.tabs().map((tab) => tab.id))
    for (const [id, dispose] of documents)
      if (!open.has(id)) {
        documents.delete(id)
        dispose()
      }
    record()
  }
  const close = (id: string): void => {
    const before = state.tabs()
    const index = before.findIndex((tab) => tab.id === id)
    if (index < 0) return
    const remaining = before.filter((tab) => tab.id !== id)
    batch(() => {
      state.setTabs(remaining)
      settle()
      if (state.activeId() === id)
        state.setActiveId(
          remaining[Math.min(index, remaining.length - 1)]?.id ?? '',
        )
    })
  }
  /** Closes a kind's tabs but keeps its documents recorded for later. */
  const unload = (pageId: string): void => {
    const tabs = state
      .tabs()
      .filter((tab): tab is PageTab => isPageTab(tab) && tab.pageId === pageId)
    for (const tab of tabs) {
      const dispose = documents.get(tab.id)
      if (dispose === undefined) continue
      const entry = recording ? entryOf(tab) : undefined
      if (entry !== undefined) pending.push(entry)
      documents.delete(tab.id)
      dispose()
    }
    if (!ending) for (const tab of tabs) close(tab.id)
    flush()
  }
  const restore = (pageId?: string): void => {
    if (!recording) return
    const restored: PageTab[] = []
    let active: string | undefined
    const open = new Set(state.tabs().map((tab) => tab.id))
    pending = pending.filter((entry) => {
      if (pageId !== undefined && entry.page !== pageId) return true
      const page = pages.get(entry.page)
      if (page?.document === undefined) return true
      if (page.enabled?.() === false) return true
      if (open.has(entry.id)) return false
      const tab = load(entry.page, page, entry.snapshot, entry.id)
      if (tab === undefined) return false
      restored.push(tab)
      if (entry.active) active = tab.id
      return false
    })
    if (restored.length > 0)
      batch(() => {
        state.setTabs([...state.tabs(), ...restored])
        if (active !== undefined) state.setActiveId(active)
      })
    record()
  }
  const onPageHide = (): void => flush()

  const replaceWithWorkflow = (page: PageTab, workflow: T): boolean => {
    const before = state.tabs()
    // A late picker result must not replace a reopened instance of its page.
    if (
      !before.includes(page) ||
      isPageTab(workflow) ||
      before.some(
        (tab) => tab.id === workflow.id && isPageTab(tab) && tab !== page,
      )
    )
      return false
    // Workflow opening can publish its tab before the page receives it.
    // Keep that workflow once, at the page's position among its neighbours.
    batch(() => {
      state.onReplace?.(page, workflow)
      state.setTabs(
        before
          .filter((tab) => tab.id !== workflow.id || tab === page)
          .map((tab) => (tab === page ? workflow : tab)),
      )
      settle()
      state.setActiveId(workflow.id)
    })
    return true
  }
  const opened = (pageId: string): PageTab | undefined =>
    state
      .tabs()
      .find((tab): tab is PageTab => isPageTab(tab) && tab.pageId === pageId)
  /**
   * A page opened without `activate` joins the tab row behind the shown tab.
   * A document page opens a new document from `parameters` every time.
   */
  const open = (
    pageId: string,
    parameters?: unknown,
    activate = true,
  ): PageTab | undefined => {
    const page = pages.get(pageId)
    if (!page || page.enabled?.() === false) return undefined
    let tab: PageTab | undefined
    if (page.document !== undefined) {
      tab = load(pageId, page, parameters, `page:${pageId}:${uuidv4()}`)
      if (tab === undefined) return undefined
    } else {
      const existing = opened(pageId)
      if (existing) {
        if (activate) state.setActiveId(existing.id)
        return existing
      }
      const id = `page:${pageId}`
      if (state.tabs().some((tab) => tab.id === id))
        throw new Error(`page tab id already in use: ${id}`)
      tab = {
        id,
        get title() {
          return page.title
        },
        icon: page.icon,
        editorKind: 'page',
        pageId,
        parameters,
      }
    }
    const added = tab
    batch(() => {
      state.setTabs([...state.tabs(), added], activate ? added.id : undefined)
      if (activate) state.setActiveId(added.id)
    })
    record()
    return added
  }
  function register(page: PageTabDescriptor<T>): () => void
  function register<D extends PageDocument>(
    page: DocumentPageDescriptor<T, D>,
  ): () => void
  function register(page: AnyPageDescriptor<T>): () => void {
    if (pages.has(page.id))
      throw new Error(`page already registered: ${page.id}`)
    pages.set(page.id, page)
    const dispose = createRoot((dispose) => {
      createEffect(() => {
        if (page.enabled?.() === false) untrack(() => unload(page.id))
        else untrack(() => restore(page.id))
      })
      return dispose
    })
    let registered = true
    const unregister = () => {
      if (!registered) return
      registered = false
      dispose()
      registrations.delete(unregister)
      pages.delete(page.id)
      unload(page.id)
    }
    registrations.add(unregister)
    if (getOwner()) onCleanup(unregister)
    return unregister
  }
  return {
    ...state,
    /** Every change of the tab list goes through here, so closed documents end. */
    setTabs: (tabs: readonly (T | PageTab)[]): void => {
      state.setTabs(tabs)
      settle()
    },
    register,
    open,
    opened,
    close,
    replaceWithWorkflow,
    descriptor: (id: string) => pages.get(id),
    /**
     * Brings back this project's recorded documents and keeps recording
     * them. Only the window that owns the project's tab row calls this, so
     * other windows never overwrite the record.
     */
    restoreDocuments: (): void => {
      if (recording) return
      recording = true
      pending = readScopedJsonArray(DOCUMENT_TABS_KEY, isDocumentEntry)
      written = JSON.stringify(pending)
      globalThis.window?.addEventListener('pagehide', onPageHide)
      restore()
      // A kind that registers later gets its documents back without focus.
      pending = pending.map(({ active: _active, ...entry }) => entry)
    },
    dispose: () => {
      ending = true
      for (const unregister of registrations) unregister()
      flush()
      globalThis.window?.removeEventListener('pagehide', onPageHide)
    },
  }
}

export function PageTabPanel<T extends WorkflowTabItem>(props: {
  readonly host: ReturnType<typeof createPageTabHost<T>>
  readonly tab: PageTab
}) {
  return (
    <Show when={props.tab} keyed>
      {(tab) => {
        const page = props.host.descriptor(tab.pageId)
        if (!page) return undefined
        const context: PageTabContext<T> = {
          tab,
          close: () => {
            if (props.host.tabs().includes(tab)) props.host.close(tab.id)
          },
          replaceWithWorkflow: (workflow) =>
            props.host.replaceWithWorkflow(tab, workflow),
        }
        return page.document !== undefined
          ? tab.document &&
              createComponent(page.component, {
                ...context,
                document: tab.document,
              })
          : createComponent(page.component, context)
      }}
    </Show>
  )
}
