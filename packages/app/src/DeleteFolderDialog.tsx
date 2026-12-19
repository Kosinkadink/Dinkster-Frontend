import { createSignal, onCleanup, Show } from 'solid-js'
import Trash2 from 'lucide-solid/icons/trash-2'
import { formatByteSize } from '@dinkster/core'
import type { DinksterConnection, FolderDeletion, FolderRemovalPreview } from '@dinkster/client'
import { createPageLoad, ProductConfirmationDialog, ProductFullPath, ProductNotice, ProductPageLoad } from '@dinkster/ui'
import { useAppMessage } from './locale.js'
import { appFailure, AppFailureError, type AppFailure } from './request-failure.js'

export function DeleteFolderDialog(props: {
  readonly folder: FolderRemovalPreview
  readonly name: string
  readonly trackingOnly?: boolean
  readonly location?: string | undefined
  readonly connection: Pick<DinksterConnection, 'folderRemovals'> & {
    readonly api: { readonly mounts: Pick<DinksterConnection['api']['mounts'], 'deleteFolder' | 'forgetFolder'> }
  }
  readonly blocked: (folder: FolderRemovalPreview) => string | undefined
  readonly onDeleted: (folder: FolderRemovalPreview, result: FolderDeletion) => Promise<void>
  readonly onCancel: () => void
}) {
  const message = useAppMessage()
  const page = createPageLoad<{ readonly folder: FolderRemovalPreview; readonly revision: number }>()
  const read = async () => {
    try {
      const preview = await props.connection.folderRemovals(props.folder.id)
      const folder = preview.folders.find((row) => row.id === props.folder.id)
      if (!folder) throw new AppFailureError({ key: 'storagePanel.delete.unavailable', retryable: true })
      return { folder, revision: preview.revision }
    } catch (cause) {
      throw new AppFailureError(appFailure(cause, 'storagePanel.delete.unavailable'))
    }
  }
  const previewFailure = () => {
    const cause = page.error()
    if (!cause) return undefined
    const failure = appFailure(cause, 'storagePanel.delete.unavailable')
    return { ...failure, message: message(failure.key, failure.params) }
  }
  void page.load(read)
  const [pending, setPending] = createSignal(false)
  const [failure, setFailure] = createSignal<AppFailure>()
  let current = true
  onCleanup(() => { current = false })
  const folder = () => page.value()?.folder ?? props.folder
  const blocked = () => props.trackingOnly
    ? folder().usedBy.length ? message('storagePanel.delete.usedBy', { projects: folder().usedBy.map((project) => `"${project.name}"`).join(', ') }) : undefined
    : !folder().createdByProject ? message('storagePanel.delete.notMade') : props.blocked(folder())
  const disabled = () => !page.value() || page.pending() || !!page.error() || !!blocked() || failure()?.retryable === false ||
    !props.trackingOnly && (folder().files === null || folder().bytes === null)
  const remove = async () => {
    if (disabled() || pending()) return
    setPending(true)
    setFailure(undefined)
    try {
      const preview = page.value()!
      const result = props.trackingOnly
        ? await props.connection.api.mounts.forgetFolder(preview.folder.id, preview.revision, props.location)
        : await props.connection.api.mounts.deleteFolder(preview.folder.id, preview.revision)
      if (current) await props.onDeleted(preview.folder, result)
    } catch (cause) {
      if (current) setFailure(appFailure(cause))
    } finally { if (current) setPending(false) }
  }
  return <ProductConfirmationDialog title={message(props.trackingOnly ? 'storagePanel.forget.title' : 'storagePanel.delete.title', { folder: props.name })}
    consequence={<span class="dinkster-stack">
      <span class="dinkster-list-row-detail dinkster-mono"><ProductFullPath value={folder().path} /></span>
      <span>{props.trackingOnly ? message('storagePanel.forget.consequence') : page.value() && !blocked() ? message('storagePanel.delete.consequence', {
        count: folder().files ?? 0, bytes: formatByteSize(folder().bytes ?? 0),
      }) : message('storagePanel.delete.checking')}</span>
    </span>}
    actionIcon={props.trackingOnly ? undefined : Trash2} actionLabel={message(props.trackingOnly ? 'storagePanel.forget.action' : 'storagePanel.delete.action')}
    actionFill={props.trackingOnly ? 'outline' : 'solid'}
    intent={props.trackingOnly ? 'neutral' : 'remove'}
    disabled={disabled()} pending={pending()} error={blocked()}
    onConfirm={() => void remove()} onCancel={props.onCancel}>
    <Show when={!page.value()}>
      <ProductPageLoad page={page} read={read} loadingLabel={message('storagePanel.delete.checking')}
        failure={previewFailure()}>{undefined}</ProductPageLoad>
    </Show>
    <Show when={failure()}>{(failure) => <ProductNotice tone="error" detail={failure().detail}>
      {message(failure().key, failure().params)}
    </ProductNotice>}</Show>
  </ProductConfirmationDialog>
}
