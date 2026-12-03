import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js'
import Pencil from 'lucide-solid/icons/pencil'
import Plus from 'lucide-solid/icons/plus'
import ArrowLeftRight from 'lucide-solid/icons/arrow-left-right'
import FolderOpen from 'lucide-solid/icons/folder-open'
import type { DinksterConnection, LibraryProject } from '@dinkster/client'
import { uuidv4 } from '@dinkster/core'
import { PageLoadError, ProductButton as SharedProductButton, ProductErrorBanner, ProductInlineProblem, ProductToast } from '@dinkster/ui'
import { ProjectAccountLink } from './ProjectAccountLink.js'
import { ProductActionFooter } from './ProductForm.js'
import { ProductButton, ProductTextInput } from './ProductControls.js'
import { ProductListRow } from './ProductSurfaces.js'
import { activeProjectId, migrateBrowserProjects } from './projects.js'
import { useAppMessage } from './locale.js'
import { failureMessage, pageLoadFailure } from './request-failure.js'

/** The engine owns project records; switching reloads the window's device scope. */
export function ProjectsDialog(props: {
  readonly connection: Pick<DinksterConnection, 'listProjects' | 'registerProject' | 'renameProject' | 'getProject' | 'accountStatus' | 'accountProjects' | 'setProjectAccountLink'>
  readonly onSwitch: (projectId: string) => void
  readonly onOpenWindow?: (projectId: string) => void
  /** Opened to create a project: the name field takes focus once it can be typed in. */
  readonly focusNewProject?: boolean
}) {
  const message = useAppMessage()
  const currentConnection = createMemo(() => props.connection)
  const [projects, setProjects] = createSignal<readonly LibraryProject[]>([])
  const [loading, setLoading] = createSignal(true)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [loadError, setLoadError] = createSignal<PageLoadError>()
  const [reload, setReload] = createSignal(0)
  const [notification, setNotification] = createSignal<{ message: string }>()
  const [draft, setDraft] = createSignal('')
  const [renamingId, setRenamingId] = createSignal<string>()
  const [renameDraft, setRenameDraft] = createSignal('')
  const [accountAvailable, setAccountAvailable] = createSignal(false)
  const [accountProjectId, setAccountProjectId] = createSignal<string>()
  let lifetime: AbortController | undefined
  let previousConnection: typeof props.connection | undefined
  let newProjectName!: HTMLInputElement

  const readProjects = async (connection: typeof props.connection, signal: AbortSignal): Promise<void> => {
    const items: LibraryProject[] = []
    const cursors = new Set<string>()
    let cursor: string | undefined
    do {
      const page = await connection.listProjects(cursor, signal)
      if (signal.aborted || props.connection !== connection) return
      items.push(...page.items.filter((project) => !project.deleted))
      cursor = page.cursor ?? undefined
      if (cursor !== undefined && cursors.has(cursor)) throw new Error('Project list did not advance')
      if (cursor !== undefined) cursors.add(cursor)
    } while (cursor !== undefined)
    setProjects(items)
  }

  createEffect(() => {
    reload()
    const connection = currentConnection()
    const controller = new AbortController()
    lifetime = controller
    onCleanup(() => controller.abort())
    setLoading(true)
    setLoadError(undefined)
    if (previousConnection !== connection) {
      previousConnection = connection
      setProjects([])
      setBusy(false)
      setError(undefined)
      setNotification(undefined)
      setDraft('')
      setRenameDraft('')
      setRenamingId(undefined)
      setAccountAvailable(false)
      setAccountProjectId(undefined)
    }
    void connection.accountStatus(controller.signal).then((account) => {
      if (!controller.signal.aborted) setAccountAvailable(account.available)
    }, () => {})
    void (async () => {
      try {
        await migrateBrowserProjects(connection, globalThis.localStorage, controller.signal)
        await readProjects(connection, controller.signal)
      } catch (cause) {
        if (!controller.signal.aborted) setLoadError(pageLoadFailure(cause, message('request.projectsLoadFailed'), message('request.access.project')))
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    })()
  })

  createEffect(() => {
    if (props.focusNewProject && !loading()) newProjectName.focus()
  })

  const mutate = async (action: (connection: typeof props.connection, signal: AbortSignal) => Promise<void>): Promise<void> => {
    const controller = lifetime
    if (loading() || busy() || controller === undefined || controller.signal.aborted) return
    const connection = props.connection
    setBusy(true)
    setError(undefined)
    try {
      await action(connection, controller.signal)
      if (controller.signal.aborted || props.connection !== connection) return
      await readProjects(connection, controller.signal)
    } catch (cause) {
      if (controller.signal.aborted || props.connection !== connection) return
      // Reload revisions after a conflict so the next rename can use fresh data.
      try { await readProjects(connection, controller.signal) } catch { /* Keep the original failure. */ }
      if (!controller.signal.aborted) setError(failureMessage(cause, message('request.projectUpdateFailed')))
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  const create = (): void => {
    const name = draft().trim()
    if (name.length === 0) return
    void mutate(async (connection, signal) => {
      await connection.registerProject(`p-${uuidv4()}`, name, {}, signal)
      if (signal.aborted || props.connection !== connection) return
      setDraft('')
      setNotification({ message: 'Project created' })
    })
  }
  const commitRename = (): void => {
    const project = projects().find((entry) => entry.id === renamingId())
    const name = renameDraft().trim()
    if (project === undefined || name.length === 0) return
    if (project.name === name) { setRenamingId(undefined); return }
    void mutate(async (connection, signal) => {
      await connection.renameProject(project.id, name, project.revision, signal)
      if (signal.aborted || props.connection !== connection) return
      setRenamingId(undefined)
      setNotification({ message: 'Project renamed' })
    })
  }

  return (
    <div class="projects-dialog" data-testid="projects-dialog">
      <Show when={accountProjectId()}>{(id) => <ProjectAccountLink connection={props.connection} projectId={id()} onClose={() => setAccountProjectId(undefined)} onSaved={(saved) => {
        setAccountProjectId(undefined)
        setNotification({ message: message('projectAccount.saved') })
        setProjects((items) => items.map((item) => item.id === saved.id ? saved : item))
      }} />}</Show>
      <ProductToast notification={notification()} onDismiss={() => setNotification(undefined)} />
      <p class="projects-dialog-intro">
        {message('projectsDialog.description')}
      </p>
      <div class="projects-dialog-results" aria-busy={loading()}>
      <Show when={error()}>{(message) => <ProductErrorBanner onDismiss={() => setError(undefined)}>{message()}</ProductErrorBanner>}</Show>
      <Show when={loading()}><p class="dinkster-settings-note" role="status">{message('projectsDialog.loading')}</p></Show>
      <Show when={loadError()} keyed>{(failure) => <p class="dinkster-settings-note">
        <ProductInlineProblem message={failure.message} retryDisabled={busy()} onRetry={failure.retryable ? () => setReload((value) => value + 1) : undefined} />
      </p>}</Show>
      <ul class="projects-dialog-list">
        <For each={projects()}>{(project) => (
          <li data-project-id={project.id}>
            <ProductListRow primary={<Show
              when={renamingId() === project.id}
              fallback={<span>{project.name}{' '}<Show when={project.id === activeProjectId()}><span class="projects-dialog-current">Current</span></Show></span>}
            >
              <ProductTextInput
                type="text"
                aria-label={`Rename ${project.name}`}
                value={renameDraft()}
                disabled={busy()}
                onInput={(event) => setRenameDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commitRename()
                  if (event.key === 'Escape') { event.stopPropagation(); setRenamingId(undefined) }
                }}
                onBlur={commitRename}
                ref={(el) => queueMicrotask(() => el.focus())}
              />
            </Show>}>
              <ProductActionFooter>
                <Show when={accountAvailable() && project.uid}><SharedProductButton disabled={busy()} onClick={() => { setNotification(undefined); setAccountProjectId(project.id) }}>{message('projectAccount.title')}</SharedProductButton></Show>
                <ProductButton icon={Pencil} size="compact" type="button" disabled={busy()} onClick={() => { setRenameDraft(project.name); setRenamingId(project.id) }}>Rename</ProductButton>
                <Show when={props.onOpenWindow}><ProductButton icon={Plus} size="compact" type="button" disabled={busy()} onClick={() => props.onOpenWindow!(project.id)}>New window</ProductButton></Show>
                <ProductButton icon={ArrowLeftRight} size="compact" type="button" disabled={busy() || project.id === activeProjectId()} onClick={() => props.onSwitch(project.id)}>Switch</ProductButton>
              </ProductActionFooter>
            </ProductListRow>
          </li>
        )}</For>
      </ul>
      </div>
      <ProductActionFooter>
        <ProductTextInput ref={newProjectName} type="text" placeholder="New project name" aria-label="New project name" value={draft()} disabled={loading() || busy()} onInput={(event) => setDraft(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === 'Enter') create() }} />
        <ProductButton icon={FolderOpen} type="button" variant="primary" data-testid="projects-create" loading={busy()} disabled={loading() || error() !== undefined || draft().trim().length === 0} onClick={create}>Create project</ProductButton>
      </ProductActionFooter>
    </div>
  )
}
