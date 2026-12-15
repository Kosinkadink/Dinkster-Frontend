import { createEffect, createMemo, createSignal, on, onCleanup, Show } from 'solid-js'
import Folder from 'lucide-solid/icons/folder'
import X from 'lucide-solid/icons/x'
import { createSerialMutation, type MountDescriptor, type MountGrantOptions } from '@dinkster/client'
import { ProductButton as SharedButton, ProductSwitch, ProductField as SharedField, ProductFullPath, ProductPathInput, ProductTextInput as SharedInput } from '@dinkster/ui'
import { useAppMessage } from './locale.js'
import { createFolderChooser } from './ChooseFolder.js'
import { ProductButton, ProductCheckbox, ProductTextInput } from './ProductControls.js'
import { ProductSelect } from './ProductSelect.js'
import { ProductField } from './ProductForm.js'
import { activeProjectId } from './projects.js'
import { failureMessage, folderFailureMessage } from './request-failure.js'

export interface MountFolderConnection {
  addMount(id: string, path: string, mode: 'read' | 'readwrite', options?: MountGrantOptions): Promise<MountDescriptor>
}

type StatusMessage = { readonly key: string } | { readonly raw: string }

/**
 * Folder grant form shared by the desktop management dialog and the
 * browser template gallery. The shared chooser uses the shell's native picker
 * or the backend's available folders; typed backend paths remain editable.
 */
export function MountFolderForm(props: {
  readonly connection: MountFolderConnection
  readonly backendUrl?: string
  readonly onGranted?: () => void
  readonly variant?: 'storage'
  readonly onCancel?: () => void
  readonly onFailure?: ((detail: string) => void) | undefined
}) {
  const message = useAppMessage()
  const connection = createMemo(() => props.connection)
  const backendUrl = createMemo(() => props.backendUrl)
  const [mountPath, setMountPath] = createSignal('')
  const [mountId, setMountId] = createSignal('')
  const [mode, setMode] = createSignal<'read' | 'readwrite'>('read')
  const [kind, setKind] = createSignal('')
  const [shared, setShared] = createSignal(false)
  const [submitting, setSubmitting] = createSignal(false)
  const [choosing, setChoosing] = createSignal(false)
  const busy = (): boolean => submitting() || choosing()
  const [status, setStatus] = createSignal<StatusMessage>()
  const folderChooser = createFolderChooser(() => backendUrl() ?? '')
  const mutation = createSerialMutation()
  let generation = 0
  createEffect(on(() => [backendUrl(), connection()] as const, () => {
    setMountPath('')
    setMountId('')
    setMode(props.variant === 'storage' ? 'readwrite' : 'read')
    setKind('')
    setShared(false)
    setStatus(undefined)
    setSubmitting(false)
    setChoosing(false)
    generation++
    onCleanup(() => { generation++ })
  }))

  const enterPath = (next: string): void => {
    setMountPath(next)
    const folder = next.split(/[\\/]/).filter(Boolean).at(-1) ?? 'models'
    setMountId(folder.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'models')
  }

  const choose = async (): Promise<void> => {
    if (busy() || !folderChooser.available()) return
    const request = generation
    setChoosing(true)
    setStatus(undefined)
    try {
      const path = await folderChooser.choose(mountPath())
      if (request === generation && path) enterPath(path)
    } catch (error) {
      if (request === generation) setStatus({ raw: failureMessage(error, message('request.folderSelectFailed')) })
    } finally {
      if (request === generation) setChoosing(false)
    }
  }

  const addMount = async (): Promise<void> => {
    const path = mountPath().trim()
    if (busy() || !mountId().trim() || !path) return
    const request = generation
    setSubmitting(true)
    setStatus(undefined)
    await mutation.run(async () => {
      try {
        await props.connection.addMount(mountId().trim(), path, mode(), { project: activeProjectId(), shared: shared(), kind: kind().trim() })
        if (request !== generation) return
        setMountPath('')
        setMountId('')
        setStatus({ key: 'desktopManagement.folders.granted' })
        props.onGranted?.()
      } catch (error) {
        if (request === generation) setStatus({ raw: props.variant === 'storage'
          ? folderFailureMessage(error, props.onFailure) : failureMessage(error, message('request.folderGrantFailed')) })
      } finally {
        if (request === generation) setSubmitting(false)
      }
    })
  }

  const statusText = (): string => {
    const current = status()
    return current === undefined ? '' : 'raw' in current ? current.raw : message(current.key)
  }

  return (
    <>
    <folderChooser.Content>
    <Show when={props.variant === 'storage'} fallback={<>
      <div class="project-folder-grant-options">
        <ProductField controlId="folder-purpose" label={message('projectFolders.purpose')} layout="stack">
          <ProductTextInput id="folder-purpose" value={kind()} placeholder={message('projectFolders.purposeHint')} disabled={busy()} onInput={(event) => setKind(event.currentTarget.value)} />
        </ProductField>
        <ProductField controlId="folder-access" label={message('projectFolders.access')} layout="stack">
          <ProductSelect id="folder-access" selectedId={mode()} disabled={busy()} options={[
            { id: 'read', label: message('projectFolders.read'), value: 'read' as const },
            { id: 'readwrite', label: message('projectFolders.readwrite'), value: 'readwrite' as const },
          ]} onSelect={(option) => setMode(option.value)} />
        </ProductField>
        <label class="project-folder-shared"><ProductCheckbox checked={shared()} disabled={busy()} ariaLabel={message('projectFolders.shared')} onChange={setShared} />{message('projectFolders.shared')}</label>
        <p>{message('projectFolders.projectOnly')}</p>
      </div>
      <Show when={folderChooser.ready()} fallback={
        <div class="desktop-management-actions">
          <folderChooser.Action label={message('desktopManagement.folders.choose')} disabled={busy()} onClick={() => void choose()} />
        </div>
      }>
      <Show when={folderChooser.available()} fallback={
        <form class="desktop-mount-form desktop-mount-form-typed" onSubmit={(event) => { event.preventDefault(); void addMount() }}>
          <label for="desktop-mount-path">{message('desktopManagement.folders.path')}</label>
          <ProductTextInput id="desktop-mount-path" value={mountPath()} onInput={(event) => enterPath(event.currentTarget.value)} required />
          <label for="desktop-mount-id">{message('desktopManagement.folders.mountName')}</label>
          <ProductTextInput id="desktop-mount-id" value={mountId()} onInput={(event) => setMountId(event.currentTarget.value)} required />
          <ProductButton icon={Folder} type="submit" variant="primary" disabled={busy() || !mountId().trim() || !mountPath().trim()}>{message('desktopManagement.folders.grant')}</ProductButton>
        </form>
      }>
        <div class="desktop-management-actions">
          <ProductButton icon={Folder} type="button" disabled={busy()} onClick={() => void choose()}>{message('desktopManagement.folders.choose')}</ProductButton>
        </div>
        <Show when={mountPath()}>
          <form class="desktop-mount-form" onSubmit={(event) => { event.preventDefault(); void addMount() }}>
            <label for="desktop-mount-id">{message('desktopManagement.folders.mountName')}</label>
            <ProductTextInput id="desktop-mount-id" value={mountId()} onInput={(event) => setMountId(event.currentTarget.value)} required />
            <ProductFullPath value={mountPath()} />
            <ProductButton icon={Folder} type="submit" variant="primary" disabled={busy() || !mountId().trim()}>{message('desktopManagement.folders.grant')}</ProductButton>
          </form>
        </Show>
      </Show>
      </Show>
      <Show when={status()}>
        <p class="desktop-management-message" role="status">{statusText()}</p>
      </Show>
    </>}>
      <form class="dinkster-stack" onSubmit={(event) => { event.preventDefault(); void addMount() }}>
        <SharedField label={message('storagePanel.mountFolder')} error={status() && 'raw' in status()! ? statusText() : ''}>
          {(attributes) => <div class="dinkster-actions" data-layout="input">
            <ProductPathInput {...attributes} value={mountPath()} disabled={busy()} required onInput={(event) => enterPath(event.currentTarget.value)} />
            <folderChooser.Action label={message('desktopManagement.folders.choose')} disabled={busy()} onClick={() => void choose()} />
          </div>}
        </SharedField>
        <SharedField label={message('storagePanel.mountName')}>
          {(attributes) => <SharedInput {...attributes} value={mountId()} disabled={busy()} required onInput={(event) => setMountId(event.currentTarget.value)} />}
        </SharedField>
        <div class="dinkster-actions"><ProductSwitch label={message('storagePanel.allowSaving')} checked={mode() === 'readwrite'} disabled={busy()}
          onChange={(checked) => setMode(checked ? 'readwrite' : 'read')} /><span>{message('storagePanel.allowSaving')}</span></div>
        <div class="dinkster-dialog-actions">
          <Show when={props.onCancel}><SharedButton icon={X} disabled={busy()} onClick={() => props.onCancel?.()}>{message('projectFolders.cancel')}</SharedButton></Show>
          <SharedButton icon={Folder} type="submit" intent="add" fill="solid" pending={submitting()} disabled={busy() || !mountId().trim() || !mountPath().trim()}>{message('storagePanel.addMountAction')}</SharedButton>
        </div>
      </form>
    </Show>
    </folderChooser.Content>
    <folderChooser.Dialog />
    </>
  )
}
