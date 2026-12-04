import { createSignal, onCleanup, Show } from 'solid-js'
import Trash2 from 'lucide-solid/icons/trash-2'
import { formatByteSize } from '@dinkster/core'
import type { DinksterConnection, FolderDeletion, FolderRemovalPreview } from '@dinkster/client'
import { createPageLoad, ProductConfirmationDialog, ProductField, ProductPageLoad, ProductTextInput } from '@dinkster/ui'
import { useAppMessage } from './locale.js'
import { failureMessage } from './request-failure.js'

export function DeleteFolderDialog(props: {
  readonly folder: FolderRemovalPreview
  readonly name: string
  readonly connection: Pick<DinksterConnection, 'folderRemovals' | 'deleteFolder'>
  readonly blocked: (folder: FolderRemovalPreview) => string | undefined
  readonly onDeleted: (folder: FolderRemovalPreview, result: FolderDeletion) => Promise<void>
  readonly onCancel: () => void
}) {
  const message = useAppMessage()
  const page = createPageLoad<{ readonly folder: FolderRemovalPreview; readonly revision: number }>()
  const read = async () => {
    const preview = await props.connection.folderRemovals(props.folder.id)
    const folder = preview.folders.find((row) => row.id === props.folder.id)
    if (!folder) throw new Error(message('storagePanel.delete.unavailable'))
    return { folder, revision: preview.revision }
  }
  void page.load(read)
  const [confirmation, setConfirmation] = createSignal('')
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal<string>()
  let current = true
  onCleanup(() => { current = false })
  const folder = () => page.value()?.folder ?? props.folder
  const blocked = () => props.blocked(folder())
  const disabled = () => !page.value() || page.pending() || !!page.error() || !!blocked() ||
    folder().files === null || folder().bytes === null ||
    !folder().createdByProject && confirmation() !== props.name
  const remove = async () => {
    if (disabled() || pending()) return
    setPending(true)
    setError(undefined)
    try {
      const preview = page.value()!
      const result = await props.connection.deleteFolder(preview.folder.id, preview.revision,
        preview.folder.createdByProject ? undefined : preview.folder.name)
      if (current) await props.onDeleted(preview.folder, result)
    } catch (cause) {
      if (current) setError(failureMessage(cause))
    } finally { if (current) setPending(false) }
  }
  return <ProductConfirmationDialog title={message('storagePanel.delete.title', { folder: props.name })}
    consequence={<span class="dinkster-stack">
      <span class="dinkster-list-row-detail dinkster-mono" dir="ltr">{folder().path}</span>
      <span>{page.value() && !blocked() ? message(folder().createdByProject ? 'storagePanel.delete.consequence' : 'storagePanel.delete.unproven', {
        count: folder().files ?? 0, bytes: formatByteSize(folder().bytes ?? 0),
      }) : message('storagePanel.delete.checking')}</span>
    </span>}
    actionIcon={Trash2} actionLabel={message('storagePanel.delete.action')} intent="remove"
    disabled={disabled()} pending={pending()} error={error() ?? blocked()}
    onConfirm={() => void remove()} onCancel={props.onCancel}>
    <Show when={page.value()} fallback={<ProductPageLoad page={page} read={read} loadingLabel={message('storagePanel.delete.checking')}>{undefined}</ProductPageLoad>}>
      <Show when={!folder().createdByProject}>
        <ProductField label={message('storagePanel.delete.confirmName')}>{(attributes) =>
          <ProductTextInput {...attributes} value={confirmation()} disabled={pending()} autocomplete="off"
            onInput={(event) => setConfirmation(event.currentTarget.value)} />
        }</ProductField>
      </Show>
    </Show>
  </ProductConfirmationDialog>
}
