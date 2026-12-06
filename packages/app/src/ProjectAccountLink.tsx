import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from 'solid-js'
import Save from 'lucide-solid/icons/save'
import Trash2 from 'lucide-solid/icons/trash-2'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import type { AccountProjectChoices, AccountStatus, DinksterConnection, LibraryProject } from '@dinkster/client'
import { createPageLoad, retainedPageRead, invalidatePageReads, ProductPageLoad, ProductButton, ProductConfirmation, ProductDialog, ProductErrorBanner, ProductField, ProductNotice, ProductSelect } from '@dinkster/ui'
import { useAppMessage } from './locale.js'
import { pageLoadFailure } from './request-failure.js'
import { useSignal } from './solid-adapter.js'

type AccountProjectConnection = Pick<DinksterConnection, 'getProject' | 'accountStatus' | 'accountProjects' | 'setProjectAccountLink' | 'principalGeneration'>

export function ProjectAccountLink(props: {
  readonly connection: AccountProjectConnection
  readonly projectId: string
  readonly onClose: () => void
  readonly onSaved: (project: LibraryProject) => void
}) {
  const message = useAppMessage()
  const principal = createMemo(() => useSignal(props.connection.principalGeneration))
  const load = createMemo(() => {
    const connection = props.connection
    const id = props.projectId
    const key = JSON.stringify(['project-account-link', principal()(), id])
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const read = retainedPageRead(connection, key, async () => {
      try {
        const [project, status] = await Promise.all([connection.getProject(id, controller.signal), connection.accountStatus(controller.signal)])
        const choices = status.available && status.signedIn && status.signIn !== 'pending'
          ? await connection.accountProjects(controller.signal) : undefined
        controller.signal.throwIfAborted()
        return { project, status, choices }
      } catch (cause) { throw pageLoadFailure(cause, message('request.projectsLoadFailed')) }
    })
    return { connection, controller, read, page: createPageLoad<Awaited<ReturnType<typeof read>>>() }
  })
  const [project, setProject] = createSignal<LibraryProject>()
  const [status, setStatus] = createSignal<AccountStatus>()
  const [choices, setChoices] = createSignal<AccountProjectChoices>()
  const [selection, setSelection] = createSignal('')
  const loading = () => load().page.pending()
  const [saving, setSaving] = createSignal(false)
  const [removing, setRemoving] = createSignal(false)
  const [error, setError] = createSignal(false)

  createEffect(() => {
    const owner = load()
    setProject(undefined)
    setStatus(undefined)
    setChoices(undefined)
    setSelection('')
    setRemoving(false)
    setSaving(false)
    setError(false)
    untrack(() => { void owner.page.load(owner.read) })
  })
  createEffect(() => {
    const answer = load().page.value()
    if (!answer || untrack(saving)) return
    const first = untrack(project) === undefined
    setProject(answer.project)
    setStatus(answer.status)
    setChoices(answer.choices)
    if (first) {
      const link = answer.project.accountProject
      const listed = answer.choices
      setSelection(link && link.issuer === listed?.issuer && listed.projects.some((item) => item.id === link.id) ? link.id : '')
    }
  })

  const save = async (accountProject: string | null): Promise<void> => {
    const record = project()
    const controller = load().controller
    if (!record || loading() || saving() || !controller || controller.signal.aborted) return
    const connection = props.connection
    setSaving(true)
    setError(false)
    invalidatePageReads(connection)
    try {
      const current = await connection.getProject(record.id, controller.signal)
      if (controller.signal.aborted) return
      if (!record.uid || current.uid !== record.uid || current.revision !== record.revision) throw new Error('Project changed')
      const saved = await connection.setProjectAccountLink(record.id, accountProject, record.revision, controller.signal)
      invalidatePageReads(connection)
      if (!controller.signal.aborted) props.onSaved(saved)
    } catch {
      if (!controller.signal.aborted) {
        setError(true)
        if (!removing()) setProject(undefined)
      }
    } finally {
      if (!controller.signal.aborted) setSaving(false)
    }
  }
  const changed = () => {
    const link = project()?.accountProject
    return selection() !== '' && (link?.id !== selection() || link.issuer !== choices()?.issuer)
  }

  // The nested dialog must not trigger the Projects dialog's backdrop or shortcuts.
  return <div onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}><ProductDialog title={message('projectAccount.title')} pending={saving()} onDismiss={props.onClose}
    action={project() !== undefined && !removing() && choices()?.projects.length
      ? <ProductButton icon={Save} intent="add" fill="solid" pending={saving()} disabled={loading() || !changed() || !project()?.uid} onClick={() => { void save(selection()) }}>{message('projectAccount.save')}</ProductButton>
      : undefined}>
    <Show when={error() && !removing()}><ProductErrorBanner onDismiss={() => setError(false)}>{message('projectAccount.error')}</ProductErrorBanner></Show>
    <ProductPageLoad page={load().page} read={load().read} loadingLabel={message('projectAccount.loading')}>
      <Show when={project()}>{(record) => <>
        <p class="dinkster-description">{message('projectAccount.project', { name: record().name })}</p>
        <ProductNotice>{message('projectAccount.notice')}</ProductNotice>
        <Show when={record().accountProject} fallback={<p class="dinkster-description">{message('projectAccount.unlinked')}</p>}>
          {(link) => <div class="dinkster-stack"><p class="dinkster-description">{message('projectAccount.current')}</p><p class="dinkster-metadata">{link().issuer}</p><p class="dinkster-metadata">{link().id}</p></div>}
        </Show>
        <Show when={removing()} fallback={<>
          <Show when={status()?.signedIn && status()?.signIn !== 'pending'} fallback={<ProductNotice>{message('projectAccount.signIn')}</ProductNotice>}>
            <Show when={choices()?.projects.length} fallback={<ProductNotice>{message('projectAccount.empty')}</ProductNotice>}>
              <ProductField label={message('projectAccount.choice')}>{(attributes) =>
                <ProductSelect {...attributes} value={selection()} disabled={saving()} onChange={setSelection}
                  options={[{ value: '', label: message('projectAccount.choose'), disabled: true }, ...(choices()?.projects ?? []).map((item) => ({ value: item.id, label: item.displayName ?? item.id }))]} />
              }</ProductField>
            </Show>
          </Show>
          <div class="dinkster-actions">
            <Show when={record().accountProject}><ProductButton icon={Trash2} intent="remove" disabled={loading() || saving() || !record().uid} onClick={() => setRemoving(true)}>{message('projectAccount.unlink')}</ProductButton></Show>
          </div>
        </>}>
          <ProductConfirmation actionIcon={Trash2} title={message('projectAccount.unlinkTitle', { name: record().name })} consequence={message('projectAccount.unlinkNotice')} error={error() ? message('projectAccount.error') : undefined} actionLabel={message('projectAccount.unlink')} intent="remove" pending={saving()} onCancel={() => { setError(false); setRemoving(false) }} onConfirm={() => { void save(null) }} />
        </Show>
      </>}</Show>
      <div class="dinkster-actions"><ProductButton icon={RotateCw} disabled={saving()} onClick={() => { void load().page.load(load().read) }}>{message('projectAccount.refresh')}</ProductButton></div>
    </ProductPageLoad>
  </ProductDialog></div>
}
