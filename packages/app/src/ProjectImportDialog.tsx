import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js'
import type { LucideIcon } from 'lucide-solid'
import Check from 'lucide-solid/icons/check'
import Folder from 'lucide-solid/icons/folder'
import Search from 'lucide-solid/icons/search'
import type { DinksterConnection, LibraryProject, LibraryRecord } from '@dinkster/client'
import { createPageLoad, retainedPageRead, ProductPageLoad, ProductButton, ProductIcon, ProductList, ProductListRow, ProductSearchInput, ProductScrollbar } from '@dinkster/ui'
import { ProductSelect } from './ProductSelect.js'
import { ProductEmptyState } from './ProductSurfaces.js'
import { formatCollectionDate } from './collections.js'
import { useAppMessage } from './locale.js'
import { pageLoadFailure } from './request-failure.js'
import { useSignal } from './solid-adapter.js'

export interface ProjectImportKind {
  readonly title: string
  readonly icon: LucideIcon
  readonly label: string
  readonly searchLabel: string
  readonly emptyLabel: (project: string) => string
}

export function readImportProjects(connection: Pick<DinksterConnection, 'listProjects' | 'principalGeneration'>, currentProject: string, signal?: AbortSignal) {
  return retainedPageRead(connection, JSON.stringify(['import-projects', connection.principalGeneration.get(), currentProject]), async (): Promise<readonly LibraryProject[]> => {
    const projects: LibraryProject[] = []
    const cursors = new Set<string>()
    let cursor: string | undefined
    do {
      const page = await connection.listProjects(cursor, signal)
      signal?.throwIfAborted()
      projects.push(...page.items.filter((project) => !project.deleted && project.id !== currentProject))
      cursor = page.cursor ?? undefined
      if (cursor !== undefined && cursors.has(cursor)) throw new Error('Project list did not advance')
      if (cursor !== undefined) cursors.add(cursor)
    } while (cursor !== undefined)
    return projects.sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? '') || a.name.localeCompare(b.name))
  })
}

/** The modal shell owns its title/close action; each kind supplies only its list identity and copy operation. */
export function ProjectImportDialog(props: {
  readonly connection: Pick<DinksterConnection, 'listProjects' | 'listLibrary' | 'principalGeneration'>
  readonly project: string
  readonly kind: ProjectImportKind
  readonly onCopy: (record: LibraryRecord) => Promise<void>
}) {
  const message = useAppMessage()
  const [selected, setSelected] = createSignal('')
  const [query, setQuery] = createSignal('')
  const [retry, setRetry] = createSignal(0)
  const [added, setAdded] = createSignal<ReadonlySet<string>>(new Set())
  const [pending, setPending] = createSignal<ReadonlySet<string>>(new Set())
  const [refused, setRefused] = createSignal<ReadonlySet<string>>(new Set())
  let live = true
  onCleanup(() => { live = false })
  const authority = createMemo(() => ({ connection: props.connection, principal: useSignal(props.connection.principalGeneration)(), project: props.project, label: props.kind.label }))
  const [projects, setProjects] = createSignal<readonly LibraryProject[]>()
  createEffect(() => {
    authority()
    setProjects(undefined); setSelected(''); setQuery(''); setAdded(new Set<string>()); setPending(new Set<string>()); setRefused(new Set<string>())
  })
  const projectLoad = createMemo(() => {
    retry()
    const owner = authority()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const page = createPageLoad<readonly LibraryProject[]>()
    const fresh = page.load(readImportProjects(owner.connection, owner.project, controller.signal))
    return { page, fresh }
  })
  const load = createMemo(() => {
    const owner = authority()
    const { page: projectsPage, fresh: projectsFresh } = projectLoad()
    const { connection } = owner
    const requested = selected()
    const search = query()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const recordsPage = createPageLoad<readonly LibraryRecord[]>()
    const choose = (items: readonly LibraryProject[]) => items.some((item) => item.id === requested) ? requested : items[0]?.id ?? ''
    const startRecords = (project: string) => {
      const read = retainedPageRead(connection, JSON.stringify(['project-import-records', owner.principal, owner.project, project, owner.label, search]), async (): Promise<readonly LibraryRecord[]> => {
        const records: LibraryRecord[] = []
        if (!project) return records
        try {
          const cursors = new Set<string>()
          let cursor: string | undefined
          do {
            const page = await connection.listLibrary({ scope: 'local', project, label: owner.label, query: search, limit: 200, ...(cursor === undefined ? {} : { cursor }) })
            controller.signal.throwIfAborted()
            records.push(...page.records)
            cursor = page.cursor
            if (cursor !== undefined && cursors.has(cursor)) throw new Error('Library list did not advance')
            if (cursor !== undefined) cursors.add(cursor)
          } while (cursor !== undefined)
        } catch (cause) {
          throw pageLoadFailure(cause, message('projectImport.readFailed'), message('request.access.project'))
        }
        return records
      })
      return { project, fresh: recordsPage.load(read) }
    }
    const knownProjects = untrack(projectsPage.value)
    const known = knownProjects === undefined ? undefined : startRecords(choose(knownProjects))
    const knownRecords = untrack(recordsPage.value)
    const page = createPageLoad<{ projects: readonly LibraryProject[]; records: readonly LibraryRecord[]; project: string }>(knownProjects && knownRecords ? { projects: knownProjects, records: knownRecords, project: known!.project } : undefined)
    const fresh = (async () => {
      await projectsFresh
      controller.signal.throwIfAborted()
      if (projectsPage.error()) throw pageLoadFailure(projectsPage.error(), message('request.projectsLoadFailed'), message('request.access.project'))
      const projects = projectsPage.value()!
      const project = choose(projects)
      const records = known?.project === project ? known : startRecords(project)
      await records.fresh
      controller.signal.throwIfAborted()
      if (recordsPage.error()) throw recordsPage.error()
      return { projects, records: recordsPage.value()!, project }
    })()
    const read = () => fresh
    void page.load(read)
    return { page, projectsPage, read }
  })
  const page = () => load().page
  createEffect(() => {
    const answer = load().projectsPage.value()
    if (answer) setProjects(answer)
  })
  const records = () => page().value()?.records ?? []
  const projectId = () => page().value()?.project ?? (selected() || projects()?.[0]?.id || '')

  const add = async (record: LibraryRecord): Promise<void> => {
    if (pending().has(record.id) || added().has(record.id)) return
    const owner = authority()
    setPending((previous) => new Set([...previous, record.id]))
    setRefused((previous) => new Set([...previous].filter((id) => id !== record.id)))
    try {
      await props.onCopy(record)
      if (live && owner === authority()) setAdded((previous) => new Set([...previous, record.id]))
    } catch {
      if (live && owner === authority()) setRefused((previous) => new Set([...previous, record.id]))
    } finally {
      if (live && owner === authority()) setPending((previous) => new Set([...previous].filter((id) => id !== record.id)))
    }
  }

  return <div class="project-import" data-testid="project-import">
    <div class="project-import-controls">
      <Show when={projects()}>
      <ProductSelect options={projects()!.map((project) => ({ id: project.id, label: project.name, value: project.id }))}
        selectedId={projectId()} ariaLabel={message('projectImport.project')}
        selectedLabel={<span class="project-import-project"><ProductIcon icon={Folder} /><span>{projects()?.find((project) => project.id === projectId())?.name}</span></span>}
        onSelect={(option) => { setSelected(option.value); setQuery('') }} />
      <div class="project-import-search">
        <ProductIcon icon={Search} />
        <ProductSearchInput clearLabel={message('common.clearSearch')} aria-label={props.kind.searchLabel} placeholder={props.kind.searchLabel} value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)} />
      </div>
      </Show>
    </div>
    <div class="project-import-results" aria-busy={page().pending()}>
      <ProductPageLoad page={page()} read={() => { setRetry((value) => value + 1); return load().read() }} loadingLabel={message('projectImport.loading')}>
        <div>
          <Show when={records().length > 0} fallback={<ProductEmptyState title={props.kind.emptyLabel(projects()?.find((project) => project.id === page().value()?.project)?.name ?? '')} />}>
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
        </div>
      </ProductPageLoad>
    </div>
    <ProductScrollbar />
  </div>
}
