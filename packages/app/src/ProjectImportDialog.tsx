import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js'
import type { LucideIcon } from 'lucide-solid'
import Check from 'lucide-solid/icons/check'
import Folder from 'lucide-solid/icons/folder'
import Search from 'lucide-solid/icons/search'
import type { DinksterConnection, LibraryProject, LibraryRecord } from '@dinkster/client'
import { PageLoadError, ProductButton, ProductIcon, ProductList, ProductListRow, ProductPanelMessage, ProductSearchInput, ProductScrollbar } from '@dinkster/ui'
import { ProductSelect } from './ProductSelect.js'
import { ProductEmptyState } from './ProductSurfaces.js'
import { formatCollectionDate } from './collections.js'
import { useAppMessage } from './locale.js'
import { pageLoadFailure } from './request-failure.js'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'

export interface ProjectImportKind {
  readonly title: string
  readonly icon: LucideIcon
  readonly label: string
  readonly searchLabel: string
  readonly emptyLabel: (project: string) => string
}

export async function listImportProjects(connection: Pick<DinksterConnection, 'listProjects'>, currentProject: string, signal?: AbortSignal): Promise<readonly LibraryProject[]> {
  const projects: LibraryProject[] = []
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    const page = await connection.listProjects(cursor, signal)
    projects.push(...page.items.filter((project) => !project.deleted && project.id !== currentProject))
    cursor = page.cursor ?? undefined
    if (cursor !== undefined && cursors.has(cursor)) throw new Error('Project list did not advance')
    if (cursor !== undefined) cursors.add(cursor)
  } while (cursor !== undefined)
  return projects.sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? '') || a.name.localeCompare(b.name))
}

/** The modal shell owns its title/close action; each kind supplies only its list identity and copy operation. */
export function ProjectImportDialog(props: {
  readonly connection: Pick<DinksterConnection, 'listProjects' | 'listLibrary'>
  readonly project: string
  readonly kind: ProjectImportKind
  readonly onCopy: (record: LibraryRecord) => Promise<void>
}) {
  const message = useAppMessage()
  const [projects, setProjects] = createSignal<readonly LibraryProject[]>([])
  const [projectsReady, setProjectsReady] = createSignal(false)
  const [selected, setSelected] = createSignal('')
  const [query, setQuery] = createSignal('')
  const [records, setRecords] = createSignal<readonly LibraryRecord[]>([])
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal<PageLoadError>()
  const [retry, setRetry] = createSignal(0)
  const [added, setAdded] = createSignal<ReadonlySet<string>>(new Set())
  const [pending, setPending] = createSignal<ReadonlySet<string>>(new Set())
  const [refused, setRefused] = createSignal<ReadonlySet<string>>(new Set())
  let live = true
  onCleanup(() => { live = false })

  createEffect(() => {
    retry()
    const connection = props.connection
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    setProjectsReady(false)
    setLoading(true)
    setError(undefined)
    void listImportProjects(connection, props.project, controller.signal).then((items) => {
      if (controller.signal.aborted) return
      setProjects(items)
      setSelected((previous) => items.some((item) => item.id === previous) ? previous : items[0]?.id ?? '')
      setProjectsReady(true)
    }, (cause: unknown) => {
      if (!controller.signal.aborted) { setError(pageLoadFailure(cause, message('request.projectsLoadFailed'), message('request.access.project'))); setLoading(false) }
    })
  })

  createEffect(() => {
    if (!projectsReady()) return
    const project = selected()
    const search = query()
    const kind = props.kind
    const connection = props.connection
    let current = true
    onCleanup(() => { current = false })
    setRecords([])
    if (project === '') { setLoading(false); return }
    setLoading(true)
    setError(undefined)
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const items: LibraryRecord[] = []
          const cursors = new Set<string>()
          let cursor: string | undefined
          do {
            const page = await connection.listLibrary({ scope: 'local', project, label: kind.label, query: search, limit: 200, ...(cursor === undefined ? {} : { cursor }) })
            if (!current) return
            items.push(...page.records)
            cursor = page.cursor
            if (cursor !== undefined && cursors.has(cursor)) throw new Error('Library list did not advance')
            if (cursor !== undefined) cursors.add(cursor)
          } while (cursor !== undefined)
          setRecords(items)
        } catch (cause) {
          if (current) setError(pageLoadFailure(cause, message('projectImport.readFailed'), message('request.access.project')))
        } finally {
          if (current) setLoading(false)
        }
      })()
    }, 120)
    onCleanup(() => clearTimeout(timer))
  })

  const add = async (record: LibraryRecord): Promise<void> => {
    if (pending().has(record.id) || added().has(record.id)) return
    setPending((previous) => new Set([...previous, record.id]))
    setRefused((previous) => new Set([...previous].filter((id) => id !== record.id)))
    try {
      await props.onCopy(record)
      if (live) setAdded((previous) => new Set([...previous, record.id]))
    } catch {
      if (live) setRefused((previous) => new Set([...previous, record.id]))
    } finally {
      if (live) setPending((previous) => new Set([...previous].filter((id) => id !== record.id)))
    }
  }

  return <div class="project-import" data-testid="project-import">
    <Show when={projectsReady()}>
    <div class="project-import-controls">
      <ProductSelect options={projects().map((project) => ({ id: project.id, label: project.name, value: project.id }))}
        selectedId={selected()} ariaLabel={message('projectImport.project')}
        selectedLabel={<span class="project-import-project"><ProductIcon icon={Folder} /><span>{projects().find((project) => project.id === selected())?.name}</span></span>}
        onSelect={(option) => { setSelected(option.value); setQuery('') }} />
      <div class="project-import-search">
        <ProductIcon icon={Search} />
        <ProductSearchInput clearLabel={message('common.clearSearch')} aria-label={props.kind.searchLabel} placeholder={props.kind.searchLabel} value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)} />
      </div>
    </div>
    </Show>
    <div class="project-import-results" aria-busy={loading()}>
      <Show when={!error()} fallback={<ProductPanelMessage tone="error" message={error()?.message}
        action={error()?.retryable ? <ProductButton density="panel" icon={RotateCcw} onClick={() => setRetry((value) => value + 1)}>{message('common.tryAgain')}</ProductButton> : undefined} />}>
        <Show when={!loading()} fallback={<ProductEmptyState tone="loading" title={message('projectImport.loading')} />}>
          <Show when={records().length > 0} fallback={<ProductEmptyState title={props.kind.emptyLabel(projects().find((project) => project.id === selected())?.name ?? '')} />}>
            <ProductList label={props.kind.title} variant="grouped">
              <For each={records()}>{(record) => <ProductListRow title={<strong>{record.name}</strong>} leading={<ProductIcon icon={props.kind.icon} />}
                description={<>{message('projectImport.saved', { date: formatCollectionDate(record.created * 1000) })}
                  <Show when={refused().has(record.id)}><span class="project-import-error" role="alert">{message('projectImport.copyFailed')}</span></Show>
                </>}
                action={<Show when={!added().has(record.id)} fallback={<span class="project-import-added"><ProductIcon icon={Check} />{message('projectImport.added')}</span>}>
                  <ProductButton icon={props.kind.icon} intent="add" pending={pending().has(record.id)} disabled={pending().has(record.id)} onClick={() => void add(record)}>{message('projectImport.add')}</ProductButton>
                </Show>} />}</For>
            </ProductList>
          </Show>
        </Show>
      </Show>
    </div>
    <ProductScrollbar />
  </div>
}
