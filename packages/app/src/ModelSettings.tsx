import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import Eye from 'lucide-solid/icons/eye'
import Copy from 'lucide-solid/icons/copy'
import Folder from 'lucide-solid/icons/folder'
import ExternalLink from 'lucide-solid/icons/external-link'
import Pencil from 'lucide-solid/icons/pencil'
import Trash2 from 'lucide-solid/icons/trash-2'
import X from 'lucide-solid/icons/x'
import Save from 'lucide-solid/icons/save'
import type { DinksterConnection, ModelLocation, ModelProviderStatus, ModelSettingsState } from '@dinkster/client'
import { ProductButton, ProductCheckbox, ProductTextInput } from './ProductControls.js'
import { ProductField, ProductNotice } from './ProductForm.js'
import { ProductSelect } from './ProductSelect.js'
import { useAppMessage } from './locale.js'
import { desktopFileBridge } from './desktop-bridge.js'
import { ModelProvider, type ModelProviderConnection } from './ModelProvider.js'
import { copyText, createPageLoad, retainedPageRead, invalidatePageReads, ProductPageLoad, ProductButton as SharedButton, ProductField as SharedField, ProductSelect as SharedSelect, ProductSwitch, ProductTextInput as SharedInput } from '@dinkster/ui'
import { failureMessage, folderFailureMessage, pageLoadFailure } from './request-failure.js'
import { useSignal } from './solid-adapter.js'

export function ModelSettings(props: {
  readonly connection: Pick<DinksterConnection, 'fetchModelSettings' | 'updateModelSettings' | 'setModelLocationEnabled' | 'onMountsChanged' | 'principalGeneration'>
  readonly providerConnection?: ModelProviderConnection
  readonly visibilityConnection?: Pick<DinksterConnection, 'unhideModel'>
  readonly backendLabel: string
  readonly backendUrl?: string
  readonly onChanged?: () => void
  readonly editLocation?: string | undefined
  readonly focusHiddenModels?: boolean
  readonly variant?: 'storage'
  readonly onCancel?: () => void
  readonly onFailure?: ((detail: string) => void) | undefined
}) {
  const message = useAppMessage()
  const page = createPageLoad<{ state: ModelSettingsState; nativeChoice: boolean; provider: ModelProviderStatus | undefined; complete: boolean } | undefined>()
  const [providerStatus, setProviderStatus] = createSignal<Promise<ModelProviderStatus>>()
  const state = () => page.value()?.state
  const nativeChoice = () => page.value()?.nativeChoice ?? false
  const providerAnswer = createMemo(() => {
    const known = page.value()?.provider
    return known === undefined ? providerStatus() : Promise.resolve(known)
  })
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  const [id, setId] = createSignal('')
  const [path, setPath] = createSignal('')
  const [kind, setKind] = createSignal('')
  const [writable, setWritable] = createSignal(false)
  const [visibility, setVisibility] = createSignal<ModelLocation['visibility']>('always-on')
  const [removing, setRemoving] = createSignal<string>()
  const [editing, setEditing] = createSignal<string>()
  let editRevision = ''
  const resetForm = () => { setEditing(undefined); setId(''); setPath(''); setKind(''); setWritable(false); setVisibility('always-on') }
  const startEdit = (location: ModelLocation, revision: string) => {
    setEditing(location.id)
    editRevision = revision
    setId(location.id)
    setPath(location.path)
    setKind(location.kind ?? '')
    setWritable(location.mode === 'readwrite')
    setVisibility(location.visibility)
    setRemoving(undefined)
  }
  let generation = 0
  let read = 0
  const readSettings = async () => {
    const request = ++read
    const owner = generation
    const current = () => owner === generation && request === read
    const backendUrl = props.backendUrl
    const bridge = desktopFileBridge()
    try {
      const [next, capabilities, provider] = await Promise.all([
        props.connection.fetchModelSettings(),
        backendUrl !== undefined && bridge?.chooseDirectory
          ? bridge.fileCapabilities(new URL(backendUrl || '/', window.location.href).href).catch(() => undefined)
          : undefined,
        providerStatus()?.catch(() => undefined),
      ])
      if (!current()) return page.value()
      if (state() === undefined && typeof props.editLocation === 'string') {
        const location = next.settings.locations.find((row) => row.id === props.editLocation)
        if (location) startEdit(location, next.revision)
      }
      setError('')
      return { state: next, nativeChoice: capabilities?.nativeFolderChoice ?? false, provider,
        complete: (backendUrl === undefined || !bridge?.chooseDirectory || capabilities !== undefined)
          && (providerStatus() === undefined || provider !== undefined) }
    } catch (cause) {
      if (!current()) return page.value()
      throw pageLoadFailure(cause, message('request.settingsLoadFailed'))
    }
  }
  const principal = createMemo(() => useSignal(props.connection.principalGeneration))
  const settingsRead = createMemo(() => retainedPageRead(props.connection,
    JSON.stringify(['model-settings', principal()(), props.backendUrl, props.variant, Boolean(props.providerConnection)]), () => readSettings(),
    (answer) => answer?.complete === true))
  const load = () => page.load(settingsRead())
  createEffect(() => {
    const connection = props.connection
    principal()()
    const backendUrl = props.backendUrl
    const provider = props.variant === 'storage' ? undefined : props.providerConnection
    generation++
    read++
    setBusy(false)
    setError('')
    setRemoving(undefined)
    resetForm()
    void backendUrl
    onCleanup(connection.onMountsChanged(() => { invalidatePageReads(connection); if (!busy()) void load() }))
    onCleanup(() => { generation++; read++ })
    untrack(() => {
      setProviderStatus(provider?.fetchModelProvider())
      void load()
      const known = state()
      if (known && typeof props.editLocation === 'string') {
        const location = known.settings.locations.find((row) => row.id === props.editLocation)
        if (location) startEdit(location, known.revision)
      }
    })
  })
  const perform = async (action: () => Promise<ModelSettingsState>): Promise<boolean> => {
    if (busy()) return false
    const owner = generation
    read++
    setBusy(true)
    setError('')
    invalidatePageReads(props.connection)
    try {
      const next = await action()
      if (owner !== generation) return false
      const identity = settingsRead().retained
      await page.load(retainedPageRead<ReturnType<typeof page.value>>(identity.owner, identity.key,
        async () => ({ state: next, nativeChoice: nativeChoice(), provider: page.value()?.provider, complete: page.value()?.complete === true }),
        (answer: ReturnType<typeof page.value>) => answer?.complete === true))
      if (owner !== generation) return false
      setRemoving(undefined)
      props.onChanged?.()
      return true
    } catch (cause) {
      if (owner === generation) setError(props.variant === 'storage' ? folderFailureMessage(cause, props.onFailure) : failureMessage(cause))
      return false
    } finally { if (owner === generation) setBusy(false) }
  }
  const save = (locations: readonly ModelLocation[], downloadLocation = state()?.settings.downloadLocation ?? null) => {
    const current = state()
    if (!current) return Promise.resolve(false)
    return perform(() => props.connection.updateModelSettings({ ...current.settings, locations, downloadLocation }, current.revision))
  }
  const update = (location: ModelLocation) => {
    const current = state()
    if (current) void save(current.settings.locations.map((row) => row.id === location.id ? location : row))
  }
  const remove = () => {
    const current = state()
    const target = removing()
    if (!current || !target) return
    const locations = current.settings.locations.filter((row) => row.id !== target)
    void save(locations, current.settings.downloadLocation === target ? locations.find((row) => row.mode === 'readwrite')?.id ?? null : current.settings.downloadLocation)
  }
  const add = async () => {
    const current = state()
    if (!current) return
    if (!current.changesAllowed) { setError(message('projectFolders.disabled')); return }
    if (!path().trim()) { setError(message('storagePanel.folderRequired')); return }
    if (!id().trim()) return
    if (editing() && !changed()) { props.onCancel?.(); return }
    if (editing() && current.revision !== editRevision) { setError(message('modelSettings.staleEdit')); return }
    const previous = current.settings.locations.find((row) => row.id === editing())
    // The Storage form does not show the stored name or kind; an edit keeps them as stored.
    const location: ModelLocation = { id: id().trim(), path: path().trim(), mode: writable() ? 'readwrite' : 'read',
      visibility: props.variant === 'storage' ? visibility() : previous?.visibility ?? 'default-on',
      ...(kind().trim() ? { kind: kind().trim() } : {}) }
    const locations = editing() ? current.settings.locations.map((row) => row.id === editing() ? location : row) : [...current.settings.locations, location]
    // In Storage, turning on "Download models into this folder" also makes it the download folder.
    const download = current.settings.downloadLocation === location.id && !writable()
      ? locations.find((row) => row.mode === 'readwrite')?.id ?? null
      : props.variant === 'storage' && writable() && previous?.mode !== 'readwrite' ? location.id : current.settings.downloadLocation ?? (writable() ? location.id : null)
    if (await save(locations, download)) {
      const current = state()!
      const location = current.settings.locations.find((row) => row.id === props.editLocation)
      if (location) startEdit(location, current.revision)
      else resetForm()
    }
  }
  const choose = async () => {
    if (busy() || !nativeChoice() || props.backendUrl === undefined) return
    const owner = generation
    setBusy(true)
    setError('')
    try {
      const selected = await desktopFileBridge()!.chooseDirectory(new URL(props.backendUrl || '/', window.location.href).href)
      if (owner === generation && selected) enterPath(selected)
    } catch (cause) {
      if (owner === generation) setError(failureMessage(cause))
    } finally { if (owner === generation) setBusy(false) }
  }
  const reveal = async (location: string) => {
    const bridge = desktopFileBridge()
    if (busy() || !nativeChoice() || props.backendUrl === undefined || !bridge?.revealModelLocation) return
    const owner = generation
    setBusy(true)
    setError('')
    try { await bridge.revealModelLocation(new URL(props.backendUrl || '/', window.location.href).href, location) }
    catch (cause) { if (owner === generation) setError(failureMessage(cause)) }
    finally { if (owner === generation) setBusy(false) }
  }
  const copy = async (value: string) => {
    const owner = generation
    try { await copyText(value) }
    catch (cause) { if (owner === generation) setError(failureMessage(cause)) }
  }
  const disabled = () => busy() || state()?.changesAllowed !== true
  const changed = () => {
    const previous = state()?.settings.locations.find((row) => row.id === editing())
    return previous === undefined || previous.path !== path().trim() || (previous.kind ?? '') !== kind().trim() || (previous.mode === 'readwrite') !== writable() || previous.visibility !== visibility()
  }
  const visibilityOptions = () => (['always-on', 'default-on', 'opt-in'] as const).map((value) => ({ id: value, value, label: message(`modelSettings.${value}`) }))
  const enterPath = (value: string) => {
    setPath(value)
    setError('')
    if (props.variant !== 'storage' || editing()) return
    const stem = (value.split(/[\\/]/).filter(Boolean).at(-1) ?? 'models').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'models'
    const ids = new Set(state()?.settings.locations.map((row) => row.id))
    let next = stem
    for (let suffix = 2; ids.has(next); suffix++) next = `${stem}-${suffix}`
    setId(next)
  }

  return <Show when={props.variant === 'storage'} fallback={<section class="runtime-settings project-folder-settings" data-testid="model-settings">
    <div class="runtime-settings-body">
      <div class="runtime-settings-toolbar">
        <div><h3>{message('modelSettings.title')}</h3><p>{message('modelSettings.description', { machine: props.backendLabel })}</p></div>
        <ProductButton icon={RotateCw} disabled={busy()} onClick={() => { resetForm(); void load() }}>{message('projectFolders.refresh')}</ProductButton>
      </div>
      <Show when={error()}><ProductNotice tone="error">{error()}</ProductNotice></Show>
      <ProductPageLoad page={page} read={settingsRead()} loadingLabel={message('projectFolders.loading')}>
      <Show when={state()}>{(current) => <>
        <Show when={props.providerConnection}>{(connection) => <ModelProvider connection={connection()} {...(providerAnswer() === undefined ? {} : { initialStatus: providerAnswer()! })} {...(props.backendUrl === undefined ? {} : { backendUrl: props.backendUrl })} onChanged={() => {
          invalidatePageReads(props.connection)
          setProviderStatus(connection().fetchModelProvider())
          void load()
          props.onChanged?.()
        }} />}</Show>
        <p>{message('modelSettings.project', { project: current().project })}</p>
        <Show when={props.visibilityConnection}>
          <section data-testid="hidden-models" ref={(element) => {
            if (props.focusHiddenModels) queueMicrotask(() => { if (element.isConnected) element.scrollIntoView({ block: 'start' }) })
          }}>
            <h4>{message('modelVisibility.title')}</h4>
            <p>{message('modelVisibility.description')}</p>
            <Show when={current().hiddenModels?.length} fallback={<p>{message('modelVisibility.empty')}</p>}>
              <ol class="project-folder-list"><For each={current().hiddenModels}>{(model) => <li>
                <div class="project-folder-facts"><strong>{model.name}</strong><span>{model.kind}</span></div>
                <ProductButton icon={Eye} disabled={disabled()} onClick={() => void perform(() => props.visibilityConnection!.unhideModel(model.identities[0]!))}>{message('modelVisibility.show')}</ProductButton>
              </li>}</For></ol>
            </Show>
          </section>
        </Show>
        <Show when={!current().changesAllowed}><ProductNotice tone="warning">{message('projectFolders.disabled')}</ProductNotice></Show>
        <Show when={current().restartRequired}><ProductNotice tone="warning">{message('modelSettings.restart')}</ProductNotice></Show>
        <ProductField controlId="model-download-location" label={message('modelSettings.download')} layout="stack">
          <ProductSelect id="model-download-location" selectedId={current().settings.downloadLocation ?? ''} disabled={disabled() || !current().settings.locations.some((row) => row.mode === 'readwrite')} options={current().settings.locations.filter((row) => row.mode === 'readwrite').map((row) => ({ id: row.id, value: row.id, label: `${row.id} - ${row.path}` }))} onSelect={(option) => void save(current().settings.locations, option.value)} />
        </ProductField>
        <Show when={current().settings.downloadLocation === null}><ProductNotice tone="info">{message('modelSettings.noDownload')}</ProductNotice></Show>
        <ol class="project-folder-list">
          <For each={current().locations.map((row) => row.id)}>{(locationId) => {
            const location = () => current().locations.find((row) => row.id === locationId)!
            return <li data-model-location={locationId}>
              <div class="project-folder-facts">
                <strong>{locationId}</strong><code>{location().path}</code>
                <span>{location().kind || message('modelSettings.layout')} - {message(location().mode === 'read' ? 'projectFolders.read' : 'projectFolders.readwrite')}</span>
                <Show when={!location().active}><span>{message('modelSettings.inactive')}</span></Show>
                <ProductField controlId={`model-visibility-${locationId}`} label={message('modelSettings.visibility')} layout="stack">
                  <ProductSelect id={`model-visibility-${locationId}`} selectedId={location().visibility} disabled={disabled()} options={visibilityOptions()} onSelect={(option) => update({ id: locationId, path: location().path, mode: location().mode, visibility: option.value, ...(location().kind === undefined ? {} : { kind: location().kind! }) })} />
                </ProductField>
                <label class="project-folder-shared"><ProductCheckbox checked={location().enabled} disabled={disabled() || location().visibility === 'always-on'} ariaLabel={message('modelSettings.enabled', { folder: locationId })} onChange={(enabled) => void perform(() => props.connection.setModelLocationEnabled(locationId, enabled))} />{message('modelSettings.enabled', { folder: locationId })}</label>
              </div>
              <div class="project-folder-actions">
                <ProductButton icon={Copy} disabled={busy()} onClick={() => void copy(location().path)}>{message('assetLocation.copy')}</ProductButton>
                <Show when={nativeChoice() && desktopFileBridge()?.revealModelLocation}><ProductButton icon={ExternalLink} disabled={busy()} onClick={() => void reveal(locationId)}>{message('modelSettings.reveal')}</ProductButton></Show>
                <ProductButton icon={Pencil} disabled={disabled()} onClick={() => startEdit(location(), current().revision)}>{message('modelSettings.edit')}</ProductButton>
                <ProductButton icon={Trash2} disabled={disabled()} onClick={() => setRemoving(locationId)}>{message('modelSettings.remove')}</ProductButton>
              </div>
            </li>
          }}</For>
        </ol>
        <Show when={removing()}><div class="project-folder-removal">
          <ProductNotice tone="warning">{message('modelSettings.removeNotice', { folder: removing()! })}</ProductNotice>
          <div class="project-folder-actions">
            <ProductButton icon={X} disabled={busy()} onClick={() => setRemoving(undefined)}>{message('projectFolders.cancel')}</ProductButton>
            <ProductButton icon={Trash2} variant="danger" disabled={disabled()} onClick={remove}>{message('modelSettings.remove')}</ProductButton>
          </div>
        </div></Show>
        <Show when={current().changesAllowed}><form class="model-location-form" onSubmit={(event) => { event.preventDefault(); void add() }}>
          <h4>{message(editing() ? 'modelSettings.edit' : 'modelSettings.add')}</h4>
          <Show when={editing()}><ProductNotice tone="warning">{message('modelSettings.editNotice')}</ProductNotice></Show>
          <Show when={nativeChoice()}><ProductButton icon={Folder} type="button" disabled={disabled()} onClick={() => void choose()}>{message('desktopManagement.folders.choose')}</ProductButton></Show>
          <ProductField controlId="model-location-id" label={message('desktopManagement.folders.mountName')} layout="stack"><ProductTextInput id="model-location-id" value={id()} readOnly={editing() !== undefined} disabled={disabled()} required onInput={(event) => setId(event.currentTarget.value)} /></ProductField>
          <ProductField controlId="model-location-path" label={message('modelSettings.path')} layout="stack"><ProductTextInput id="model-location-path" value={path()} disabled={disabled()} required onInput={(event) => setPath(event.currentTarget.value)} /></ProductField>
          <ProductField controlId="model-location-kind" label={message('projectFolders.purpose')} description={message('modelSettings.kindHint')} layout="stack"><ProductTextInput id="model-location-kind" aria-describedby="model-location-kind-description" value={kind()} disabled={disabled()} onInput={(event) => setKind(event.currentTarget.value)} /></ProductField>
          <label class="project-folder-shared"><ProductCheckbox checked={writable()} disabled={disabled()} ariaLabel={message('modelSettings.writable')} onChange={setWritable} />{message('modelSettings.writable')}</label>
          <ProductButton icon={editing() ? Save : Folder} type="submit" variant="primary" disabled={disabled() || !id().trim() || !path().trim() || !changed()}>{message(editing() ? 'modelSettings.save' : 'modelSettings.add')}</ProductButton>
          <Show when={editing()}><ProductButton icon={X} type="button" disabled={busy()} onClick={resetForm}>{message('projectFolders.cancel')}</ProductButton></Show>
        </form></Show>
      </>}</Show>
      </ProductPageLoad>
    </div>
  </section>}>
    <ProductPageLoad page={page} read={settingsRead()} loadingLabel={message('projectFolders.loading')}>
    <Show when={state()}>{(current) => <form class="dinkster-stack" onSubmit={(event) => { event.preventDefault(); void add() }}>
      <SharedField label={message('storagePanel.mountFolder')} description={message('storagePanel.modelFolderHint')} error={error()}>
        {(attributes) => <div class="dinkster-actions" data-layout="input">
          <SharedInput {...attributes} value={path()} disabled={disabled()} onInput={(event) => enterPath(event.currentTarget.value)} />
          <Show when={nativeChoice()}><SharedButton icon={Folder} disabled={disabled()} onClick={() => void choose()}>{message('storagePanel.choose')}</SharedButton></Show>
        </div>}
      </SharedField>
      <SharedField label={message('storagePanel.usedBy')}>
        {(attributes) => <SharedSelect {...attributes} value={visibility()} disabled={disabled()}
          options={[
            { value: 'always-on', label: message('storagePanel.everyProject') },
            { value: 'default-on', label: message('modelSettings.default-on') },
            { value: 'opt-in', label: message('modelSettings.opt-in') },
          ]} onChange={(value) => setVisibility(value as ModelLocation['visibility'])} />}
      </SharedField>
      <div class="dinkster-actions"><ProductSwitch checked={writable()} label={message('storagePanel.downloadInto')} disabled={disabled()} onChange={setWritable} /><span>{message('storagePanel.downloadInto')}</span></div>
      <Show when={!current().changesAllowed}><ProductNotice tone="info">{message('projectFolders.disabled')}</ProductNotice></Show>
      <div class="dinkster-dialog-actions">
        <SharedButton icon={X} disabled={busy()} onClick={() => props.onCancel?.()}>{message('projectFolders.cancel')}</SharedButton>
        <SharedButton icon={editing() ? Save : Folder} type="submit" intent="add" fill="solid" pending={busy()}>{message(editing() ? 'modelSettings.save' : 'storagePanel.addFolder')}</SharedButton>
      </div>
      <p class="dinkster-description">{message('storagePanel.restartHint')}</p>
    </form>}</Show>
    </ProductPageLoad>
  </Show>
}
