import { createEffect, createSignal, createUniqueId, onCleanup, Show, untrack, type JSX } from 'solid-js'
import type { DinksterConnection, MountLocations, MountSettings } from '@dinkster/client'
import { PageLoadError, ProductCheckbox as SharedCheckbox, ProductField as SharedField, ProductPanel, ProductPanelMessage, ProductButton, ProductTextInput as SharedTextInput } from '@dinkster/ui'
import { ProductCheckbox, ProductTextInput } from './ProductControls.js'
import { ProductField, ProductNotice } from './ProductForm.js'
import { ProductSelect } from './ProductSelect.js'
import { useAppMessage } from './locale.js'
import type { UploadDestinationChoice } from './upload-destination.js'
import { pageLoadFailure } from './request-failure.js'
import Pencil from 'lucide-solid/icons/pencil'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'

export function UploadDestination(props: {
  readonly connection: Pick<DinksterConnection, 'fetchMountSettings' | 'fetchMountLocations' | 'onMountsChanged'>
  readonly machine: string
  readonly multipleMachines?: boolean
  readonly value: UploadDestinationChoice
  readonly disabled?: boolean
  readonly onChange: (value: UploadDestinationChoice) => void
  readonly picker?: {
    readonly expanded: boolean
    readonly onToggle: () => void
    readonly footer: (summary: () => JSX.Element, validFolder: () => boolean, available: () => boolean, canUpload: () => boolean) => JSX.Element
  }
}) {
  const message = useAppMessage()
  const id = createUniqueId()
  const [settings, setSettings] = createSignal<MountSettings>()
  const [locations, setLocations] = createSignal<MountLocations>()
  const [error, setError] = createSignal<PageLoadError>()
  let generation = 0
  const load = async (): Promise<void> => {
    const request = ++generation
    setError(undefined)
    setSettings(undefined)
    setLocations(undefined)
    try {
      const [next, paths] = await Promise.all([props.connection.fetchMountSettings(), props.connection.fetchMountLocations()])
      if (request !== generation) return
      setSettings(next)
      setLocations(paths)
    } catch (cause) {
      if (request === generation) setError(pageLoadFailure(cause, message('request.storageLoadFailed')))
    }
  }
  createEffect(() => {
    const connection = props.connection
    setSettings(undefined)
    setLocations(undefined)
    onCleanup(connection.onMountsChanged(() => { void load() }))
    onCleanup(() => { generation++ })
    untrack(() => { void load() })
  })
  const writable = () => locations()?.activeMounts?.filter((mount) => mount.mode === 'readwrite' && mount.state === 'ready' && !mount.saveError &&
    settings()?.mounts.some((configured) => configured.id === mount.id && configured.mode === 'readwrite' && !configured.saveError)) ?? []
  const selected = () => writable().find((mount) => mount.id === (props.value.mount || locations()?.importMount))
  const unavailable = () => settings() !== undefined && locations() !== undefined && Boolean(props.value.mount) && selected() === undefined
  const folderError = () => {
    const folder = props.value.folder ?? ''
    return folder !== '' && (folder.includes('\\') || folder.split('/').some((part) => part === '' || part === '.' || part === '..'))
      ? message('uploadDestination.folderError') : undefined
  }
  const available = () => !error() && settings() !== undefined && locations() !== undefined
  return <Show when={props.picker} keyed fallback={<section class="runtime-settings-body upload-destination" data-testid="upload-destination">
    <Show when={error()} keyed>{(failure) => <ProductPanelMessage tone="error" message={failure.message}
      action={failure.retryable ? <ProductButton density="panel" icon={RotateCcw} disabled={props.disabled} onClick={() => void load()}>{message('common.tryAgain')}</ProductButton> : undefined} />}</Show>
    <ProductField controlId={`${id}-mount`} label={message('uploadDestination.folder')} layout="stack"
      description={props.multipleMachines ? message('uploadDestination.machine', { machine: props.machine }) : undefined}>
      <ProductSelect id={`${id}-mount`} testId="upload-destination-mount" selectedId={props.value.mount ?? ''}
        ariaLabel={message('uploadDestination.folder')} disabled={props.disabled === true}
        options={[
          { id: '', value: '', label: message('uploadDestination.default') },
          ...writable().map((mount) => ({ id: mount.id, value: mount.id, label: `${mount.id} - ${mount.path}` })),
          ...(unavailable() ? [{ id: props.value.mount!, value: props.value.mount!, label: message('uploadDestination.missing', { mount: props.value.mount! }), disabled: true }] : []),
        ]}
        onSelect={(option) => props.onChange({ ...props.value, mount: option.value, folder: '' })} />
    </ProductField>
    <ProductField controlId={`${id}-folder`} label={message('uploadDestination.subfolder')} layout="stack">
      <ProductTextInput id={`${id}-folder`} data-testid="upload-destination-folder" value={props.value.folder ?? ''}
        disabled={props.disabled} onInput={(event) => props.onChange({ ...props.value, folder: event.currentTarget.value })} />
    </ProductField>
    <ProductField controlId={`${id}-remember`} label={message('uploadDestination.remember')} layout="row">
      <ProductCheckbox id={`${id}-remember`} testId="upload-destination-remember" checked={props.value.remember}
        disabled={props.disabled === true} ariaLabel={message('uploadDestination.remember')}
        onChange={(remember) => props.onChange({ ...props.value, remember })} />
    </ProductField>
    <Show when={locations() && !props.value.mount && !selected()}><ProductNotice tone="warning">{message('uploadDestination.defaultUnavailable')}</ProductNotice></Show>
    <Show when={settings()?.restartRequired}><ProductNotice tone="warning">{message('uploadDestination.restart')}</ProductNotice></Show>
    <Show when={unavailable()}><ProductNotice tone="error">{message('uploadDestination.missing', { mount: props.value.mount! })}</ProductNotice></Show>
  </section>}>{(picker) => <>
    <Show when={error()} keyed>{(failure) => <ProductPanelMessage tone="error" message={failure.message}
      action={failure.retryable ? <ProductButton density="panel" icon={RotateCcw} disabled={props.disabled} onClick={() => void load()}>{message('common.tryAgain')}</ProductButton> : undefined} />}</Show>
    <Show when={available() && picker.expanded}>
      <div class="asset-destination-settings" data-testid="upload-destination">
        <ProductPanel fill="quiet">
          <SharedField label={message('uploadDestination.mountLabel')} layout="inline">{(attributes) => <ProductSelect id={attributes.id}
            ariaDescribedBy={attributes['aria-describedby']} ariaLabel={message('uploadDestination.mountLabel')} testId="upload-destination-mount"
            selectedId={selected()?.id ?? ''} disabled={props.disabled === true}
            options={writable().map((mount) => ({ id: mount.id, value: mount.id, label: mount.id }))}
            onSelect={(option) => props.onChange({ ...props.value, mount: option.value, folder: '' })} />}</SharedField>
          <SharedField label={message('uploadDestination.folderLabel')} layout="inline" {...(folderError() ? { error: folderError()! } : {})}>
            {(attributes) => <SharedTextInput {...attributes} data-testid="upload-destination-folder" value={props.value.folder ?? ''}
              disabled={props.disabled === true} onInput={(event) => props.onChange({ ...props.value, folder: event.currentTarget.value })} />}
          </SharedField>
          <SharedField layout="self-labeled">{(attributes) => <SharedCheckbox {...attributes}
            data-testid="upload-destination-remember" label={message('uploadDestination.remember')} checked={props.value.remember}
            disabled={props.disabled === true} onChange={(event) => props.onChange({ ...props.value, remember: event.currentTarget.checked })} />}</SharedField>
        </ProductPanel>
      </div>
    </Show>
    {picker.footer(() => <span class="asset-destination-summary" data-testid="upload-destination-summary" data-unavailable={selected() === undefined}>
      <Show when={selected()} fallback={<span>{message(props.value.mount ? 'uploadDestination.missing' : 'uploadDestination.defaultUnavailable', { mount: props.value.mount ?? '' })}</span>}>{(mount) =>
        <span>{message('uploadDestination.copiedTo', { path: `${mount().id}/${props.value.folder ? `${props.value.folder}/` : ''}` })}</span>}
      </Show>{' '}
      <ProductButton density="panel" icon={Pencil} aria-expanded={picker.expanded} disabled={props.disabled === true} onClick={picker.onToggle}>{message('uploadDestination.change')}</ProductButton>
    </span>, () => folderError() === undefined, available, () => selected() !== undefined)}
  </>}</Show>
}
