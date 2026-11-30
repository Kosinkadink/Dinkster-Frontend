import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack, type JSX } from 'solid-js'
import { RequestFailure, type DinksterConnection, type ModelLocationChildren, type ModelSettingsState, type MountDescriptor, type MountLocations, type MountSettings, type MountScanProgress } from '@dinkster/client'
import { canvasTypePaintForTheme, modelKindColorMap } from '@dinkster/canvas'
import { formatByteProgress, formatByteSize, semanticTokensForTheme } from '@dinkster/core'
import Ellipsis from 'lucide-solid/icons/ellipsis'
import ChevronLeft from 'lucide-solid/icons/chevron-left'
import Download from 'lucide-solid/icons/download'
import Star from 'lucide-solid/icons/star'
import Lock from 'lucide-solid/icons/lock'
import Plus from 'lucide-solid/icons/plus'
import CircleAlert from 'lucide-solid/icons/circle-alert'
import { ProductButton, ProductConfirmation, ProductCountStrip, ProductDisclosure, ProductField, ProductIcon, ProductList, ProductListRow, ProductLoading, ProductMenu, ProductNotice, ProductPanelMessage, ProductProgress, ProductSection, ProductSelect, ProductTextButton, ProductToast } from '@dinkster/ui'
import type { AppState, Backend } from './app-state.js'
import { useSignal } from './solid-adapter.js'
import { useAppMessage, useModelKindLabel } from './locale.js'
import { EngineRestartConfirmation, engineHasRunningOrQueuedWork } from './EngineRestartConfirmation.js'
import { ModelSettings } from './ModelSettings.js'
import { MountFolderForm } from './MountFolderForm.js'
import { failureMessage, folderFailureMessage, folderWriteFailureMessage } from './request-failure.js'
import { FolderPath } from './FolderPath.js'

type NativeBackend = Extract<Backend, { protocol: 'dinkster' }>

export function StoragePanel(props: {
  readonly app: AppState
  readonly focusBackend: { readonly id: string; readonly hiddenModels?: boolean; readonly modelLocationId?: string; readonly addModelFolder?: boolean } | undefined
  readonly activeBackend: () => Backend
  readonly onOpenAssets: (backend: Backend, mountId?: string) => void
  readonly onOpenModels?: (backend: Backend, modelLocationId: string) => void
}) {
  const message = useAppMessage()
  const backends = useSignal(props.app.backends)
  const settingsTick = useSignal(props.app.settings.changed)
  const theme = (): 'dark' | 'light' => (settingsTick(), props.app.settings.get('dinkster.theme'))
  const [selected, setSelected] = createSignal<string>()
  createEffect(() => setSelected(props.focusBackend?.id))
  const backend = createMemo(() => backends().find((row) => row.id === selected()) ?? props.activeBackend())
  return <section class="dinkster-panel dinkster-stack" data-testid="storage-panel">
    <Show when={backends().length > 1}>
      <ProductSelect aria-label={message('storagePanel.backend')} value={backend().id}
        options={backends().map((row) => ({ label: row.label, value: row.id }))}
        onChange={setSelected} />
    </Show>
    <Show when={backend().protocol === 'dinkster' ? backend() as NativeBackend : undefined} keyed
      fallback={<ProductPanelMessage message={message('storagePanel.noFolders')} />}>
      {(native) => {
        const status = useSignal(native.connection.status)
        const supervisor = useSignal(native.supervisor)
        const [restartActive, setRestartActive] = createSignal(false)
        return <Show when={status() === 'connected' || restartActive()} fallback={<ProductPanelMessage tone="warning" message={message('panel.engineNotConnected')}
          action={<ProductTextButton label={message('common.tryAgain')} onClick={() => void props.app.startBackend(native)} />} />}>
        <StorageFolders connection={native.connection} backendUrl={native.baseUrl} theme={theme()}
        onRestart={supervisor() && supervisor()?.state !== 'starting' ? () => props.app.restartEngine(native) : undefined}
        connected={status() === 'connected'} onRestartActivity={setRestartActive}
        restartFailed={supervisor()?.state === 'failed'}
        onFailure={(detail) => props.app.recordHostLog('error', 'Storage', detail)}
        focus={props.focusBackend?.id === native.id ? props.focusBackend : undefined} onOpenAssets={(id) => props.onOpenAssets(native, id)}
        onOpenModels={props.onOpenModels ? (id) => props.onOpenModels?.(native, id) : undefined} />
        </Show>
      }}
    </Show>
  </section>
}

export function StorageFolders(props: {
  readonly connection: DinksterConnection
  readonly backendUrl: string
  readonly theme?: 'dark' | 'light'
  readonly onOpenAssets: (mountId?: string) => void
  readonly onRestart?: (() => Promise<boolean>) | undefined
  readonly restartFailed?: boolean | undefined
  readonly connected?: boolean | undefined
  readonly onRestartActivity?: ((active: boolean) => void) | undefined
  readonly onFailure?: ((detail: string) => void) | undefined
  readonly focus?: { readonly hiddenModels?: boolean; readonly modelLocationId?: string; readonly addModelFolder?: boolean } | undefined
  readonly onOpenModels?: ((modelLocationId: string) => void) | undefined
}) {
  const message = useAppMessage()
  const [settings, setSettings] = createSignal<MountSettings>()
  const kindLabel = useModelKindLabel()
  const [locations, setLocations] = createSignal<MountLocations>()
  const [models, setModels] = createSignal<ModelSettingsState>()
  const [error, setError] = createSignal('')
  const [loadError, setLoadError] = createSignal('')
  const [operatorNotice, setOperatorNotice] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [restartPending, setRestartPending] = createSignal(false)
  const [restartError, setRestartError] = createSignal(false)
  const [confirmRestart, setConfirmRestart] = createSignal(false)
  const [editing, setEditing] = createSignal<'model' | 'models' | 'add-model' | 'folders'>()
  const [editModel, setEditModel] = createSignal<string>()
  const [leaving, setLeaving] = createSignal<{ readonly id: string; readonly model: boolean; readonly saving?: boolean }>()
  const [replacement, setReplacement] = createSignal('')
  const [notification, setNotification] = createSignal<{ readonly message: string }>()
  const [openedModels, setOpenedModels] = createSignal<readonly string[]>([])
  const [openedOtherChildren, setOpenedOtherChildren] = createSignal<readonly string[]>([])
  const childObservations = new Map<string, ModelLocationChildren>()
  let generation = 0
  let read = 0
  const load = async () => {
    const request = ++read
    const owner = generation
    const current = () => owner === generation && request === read
    try {
      const next = await props.connection.fetchMountSettings()
      if (!current()) return
      setSettings(next)
      for (const mount of next.mounts) {
        if (mount.state === 'failed' && mount.error) props.onFailure?.(mount.error)
        if (mount.saveError) props.onFailure?.(mount.saveError)
      }
      const [paths, modelState] = await Promise.allSettled([
        props.connection.fetchMountLocations(), props.connection.fetchModelSettings(),
      ])
      if (!current()) return
      setLocations(paths.status === 'fulfilled' ? paths.value : undefined)
      setModels(modelState.status === 'fulfilled' ? modelState.value : undefined)
      setOperatorNotice(paths.status === 'rejected' || modelState.status === 'rejected')
      setLoadError('')
    } catch (cause) {
      if (current() && !restartPending()) setLoadError(failureMessage(cause, message('request.storageLoadFailed')))
    }
  }
  createEffect(() => {
    props.onRestartActivity?.(restartPending() || restartError())
  })
  createEffect(() => {
    if (props.connected && untrack(restartPending)) void load()
  })
  createEffect(() => {
    const connection = props.connection
    useSignal(connection.principalGeneration)()
    generation++
    setSettings(undefined)
    setLocations(undefined)
    setModels(undefined)
    setError('')
    setLoadError('')
    setOperatorNotice(false)
    setNotification(undefined)
    setOpenedModels([])
    setOpenedOtherChildren([])
    childObservations.clear()
    setBusy(false)
    setRestartPending(false)
    setRestartError(false)
    setConfirmRestart(false)
    setEditing(undefined)
    setLeaving(undefined)
    onCleanup(connection.onMountsChanged(() => { void load() }))
    onCleanup(() => { generation++; read++ })
    untrack(() => { void load() })
  })
  createEffect(() => {
    const request = props.focus
    if (request !== undefined) setEditing(request.hiddenModels ? 'models' : request.addModelFolder ? 'add-model' : undefined)
  })
  const perform = async (action: () => Promise<unknown>, notify = true) => {
    if (busy()) return
    const owner = generation
    read++
    setBusy(true)
    setError('')
    setNotification(undefined)
    try {
      await action()
      if (owner !== generation) return
      setLeaving(undefined)
      await load()
      if (owner === generation && notify) setNotification({ message: message('storagePanel.saved') })
    } catch (cause) {
      if (owner === generation) {
        if (cause instanceof RequestFailure && cause.status === 409) {
          setError(message('storagePanel.settingsChanged'))
          await load()
        } else if (leaving()) {
          props.onFailure?.(cause instanceof RequestFailure ? cause.serverMessage ?? cause.message : String(cause))
          const reason = cause instanceof RequestFailure && !leaving()?.saving ? new RequestFailure(cause.method, cause.path, cause.status) : cause
          setError(failureMessage(reason, '').trim() || message('request.reason.server'))
        } else setError(failureMessage(cause, message('request.storageSaveFailed')))
      }
    } finally { if (owner === generation) setBusy(false) }
  }
  createEffect(() => {
    if (props.restartFailed && untrack(restartPending)) {
      setRestartPending(false)
      setRestartError(true)
    }
  })
  createEffect(() => {
    if (models() && !settings()?.restartRequired && !models()?.restartRequired) {
      setRestartPending(false)
      setRestartError(false)
    }
  })
  const restart = async (confirmed = false) => {
    if (busy() || restartPending() || !models() || !props.onRestart) return
    const owner = generation
    setRestartPending(true)
    setRestartError(false)
    try {
      if (!confirmed && !props.restartFailed) {
        const hasWork = await engineHasRunningOrQueuedWork(props.connection)
        if (owner !== generation) return
        if (hasWork) {
          setConfirmRestart(true)
          setRestartPending(false)
          return
        }
      }
      setConfirmRestart(false)
      if (!await props.onRestart()) throw new Error('Engine restart failed')
      if (owner === generation) await load()
    } catch (cause) {
      if (owner === generation) {
        props.onFailure?.(String(cause))
        setRestartError(true)
        setRestartPending(false)
      }
    }
  }
  const selected = () => settings()?.mounts ?? []
  const all = () => (locations()?.mounts.map((row) => ({ ...selected().find((mount) => mount.id === row.id), ...row })) ?? selected())
    .filter((row): row is MountDescriptor & { path?: string } => row.mode !== undefined && row.state !== undefined)
  const modelIds = createMemo(() => new Set(models()?.locations.flatMap((row) => row.mounts) ?? []))
  const normalizedPath = (value: string) => value.replaceAll('\\', '/').replace(/\/+$/, '')
  const parentOf = (location: ModelSettingsState['locations'][number]) => location.kind ? models()?.locations
    .find((row) => !row.kind && normalizedPath(location.path).startsWith(`${normalizedPath(row.path)}/`) &&
      !normalizedPath(location.path).slice(normalizedPath(row.path).length + 1).includes('/')) : undefined
  const usedModels = () => models()?.locations.filter((row) => row.enabled && !parentOf(row)) ?? []
  const unusedModels = () => models()?.locations.filter((row) => !row.enabled && !parentOf(row)) ?? []
  const folders = () => selected().filter((row) => !modelIds().has(row.id) && row.source !== 'shared-models')
  const replacements = (id: string) => folders().filter((row) => row.mode === 'readwrite' && !row.saveError && row.id !== id && row.state !== 'failed')
  const unusedFolders = () => all().filter((row) => !modelIds().has(row.id) && row.source !== 'shared-models' && !selected().some((chosen) => chosen.id === row.id))
  const unusedCount = () => unusedModels().length + unusedFolders().length
  const path = (mount: MountDescriptor) => all().find((row) => row.id === mount.id)?.path ?? mount.path
  const disabled = () => busy() || settings()?.mountChangesAllowed !== true
  const counts = (ids: readonly string[]) => ids.map((id) => all().find((row) => row.id === id)).filter((row): row is MountDescriptor => row !== undefined)
  const reading = (mounts: readonly MountDescriptor[]) => {
    const progress = mounts.filter((mount) => mount.state === 'scanning').flatMap((mount) => mount.scanProgress ? [mount.scanProgress] : [])
    return progress.length === 0 ? undefined : progress.reduce((sum, row) => ({
      filesDone: sum.filesDone + row.filesDone, filesTotal: sum.filesTotal + row.filesTotal,
      bytesDone: sum.bytesDone + row.bytesDone, bytesTotal: sum.bytesTotal + row.bytesTotal,
      elapsedSeconds: Math.max(sum.elapsedSeconds, row.elapsedSeconds),
      waitingForRun: sum.waitingForRun === true && row.waitingForRun === true,
    }), { filesDone: 0, filesTotal: 0, bytesDone: 0, bytesTotal: 0, elapsedSeconds: 0, waitingForRun: true })
  }
  const readingLabel = (progress: MountScanProgress) => progress.waitingForRun
    ? message('storagePanel.waitingForRun')
    : message('storagePanel.reading', { done: progress.filesDone, total: progress.filesTotal })
  const scan = (progress: MountScanProgress) => {
    const bytes = formatByteProgress(progress.bytesDone, progress.bytesTotal)
    return <Show when={!progress.waitingForRun || progress.bytesTotal > 0}><div class="dinkster-stack">
      <ProductProgress label={readingLabel(progress)}
        value={progress.bytesTotal > 0 ? progress.bytesDone / progress.bytesTotal : undefined} />
      <span class="dinkster-metadata">{message('storagePanel.bytesRead', { done: bytes.received, total: bytes.total })}</span>
    </div></Show>
  }
  const folderBytes = (mounts: readonly MountDescriptor[]) => {
    const folders = new Set<string>()
    const files = new Set<string>()
    let total = 0
    for (const mount of mounts) {
      const size = mount.folderSize
      if (mount.state !== 'ready' || size?.status !== 'available') return undefined
      if (folders.has(size.folder)) continue
      folders.add(size.folder)
      total += size.bytes
      for (const [file, bytes] of Object.entries(size.hardlinks ?? {})) {
        if (files.has(file)) total -= bytes
        else files.add(file)
      }
    }
    return total
  }
  const kinds = (ids: readonly string[]) => {
    const result = new Map<string, { count: number | undefined; mounts: MountDescriptor[]; folders: Set<string> }>()
    for (const row of counts(ids)) {
      const size = row.state === 'ready' && row.folderSize?.status === 'available' ? row.folderSize : undefined
      if (row.entryCount === 0 && !size?.bytes) continue
      const kind = row.kind === 'model/upscale' ? 'model/upscaler'
        : row.kind && Object.hasOwn(modelKindColorMap, row.kind) ? row.kind : 'other'
      const value = result.get(kind) ?? { count: 0, mounts: [], folders: new Set<string>() }
      result.set(kind, value)
      if (size && value.folders.has(size.folder)) continue
      if (size) value.folders.add(size.folder)
      value.count = row.entryCount === undefined || value.count === undefined ? undefined : value.count + row.entryCount
      value.mounts.push(row)
    }
    const groups = [...result].map(([kind, value]) => ({ kind, count: value.count, bytes: folderBytes(value.mounts) }))
    const sized = groups.some((value) => value.bytes !== undefined)
    const theme = props.theme ?? 'dark'
    const colors = canvasTypePaintForTheme(theme).typeColors
    return groups.flatMap(({ kind, count, bytes }) => count === undefined && bytes === undefined ? [] : [{
      kind, label: message(`storagePanel.kind.${kind.split('/').at(-1)}`), count: count ?? 0,
      ...(sized ? { weight: bytes ?? 0, value: bytes === undefined
        ? message('storagePanel.modelCount', { count: count! }) : formatByteSize(bytes) } : {}),
      color: kind === 'other' ? semanticTokensForTheme(theme).text.muted : colors[modelKindColorMap[kind]!]!,
    }]).sort((left, right) => left.kind === 'other' ? 1 : right.kind === 'other' ? -1
      : (right.weight ?? right.count) - (left.weight ?? left.count) || left.label.localeCompare(right.label))
  }
  const setOutput = (mount: MountDescriptor) => void perform(() => props.connection.selectOutputMount(mount.id))
  const changeAccess = (id: string, mode: 'read' | 'readwrite') => void perform(async () => {
    const connection = props.connection
    const owner = generation
    let current = settings()!
    if (mode === 'read' && id === current.outputMount) {
      if (!replacement()) return
      await connection.selectOutputMount(replacement())
      if (owner !== generation) return
      current = await connection.fetchMountSettings()
      if (owner !== generation) return
      setSettings(current)
    }
    if (current.revision === undefined) throw new Error(message('request.storageLoadFailed'))
    await connection.updateMountAccess(id, mode, current.revision)
  })
  const useFolder = (id: string) => void perform(() => props.connection.updateProjectFolders([...selected().map((row) => row.id), id], settings()?.outputMount ?? null))
  const move = (id: string, direction: number) => {
    const order = selected().map((row) => row.id)
    const visible = folders().map((row) => row.id)
    const index = visible.indexOf(id)
    const target = index + direction
    if (index < 0 || target < 0 || target >= visible.length) return
    const from = order.indexOf(id)
    const to = order.indexOf(visible[target]!)
    ;[order[from], order[to]] = [order[to]!, order[from]!]
    void perform(() => props.connection.updateProjectFolders(order, settings()?.outputMount ?? null))
  }
  const leave = () => {
    const target = leaving()
    if (!target) return
    if (target.saving) { changeAccess(target.id, 'read'); return }
    if (target.model) void perform(() => props.connection.setModelLocationEnabled(target.id, false))
    else {
      const output = target.id === settings()?.outputMount ? replacement() : settings()?.outputMount ?? null
      if (output === '') return
      void perform(() => props.connection.updateProjectFolders(selected().filter((row) => row.id !== target.id).map((row) => row.id), output))
    }
  }
  const readFailure = (folders: readonly string[], reason: string, ids: readonly string[]) => <ProductPanelMessage tone="warning"
    message={<>{reason}<Show when={folders.length}><br /><code class="dinkster-mono" dir="ltr">{folders.join(', ')}</code></Show></>}
    action={<ProductTextButton label={message('common.tryAgain')} disabled={disabled()}
      onClick={() => { void perform(() => Promise.all(ids.map((id) => props.connection.retryMount(id))), false) }} />} />
  const mountFailure = (mount: MountDescriptor) => <Show when={mount.state === 'failed'}>
    {readFailure([], folderFailureMessage(mount.error), [mount.id])}
  </Show>
  const modelCount = (ids: readonly string[]) => {
    const mounts = counts(ids)
    return mounts.length !== ids.length || mounts.some((mount) => mount.entryCount === undefined)
      ? undefined : mounts.reduce((sum, mount) => sum + mount.entryCount!, 0)
  }
  const modelTotal = (ids: readonly string[]) => {
    const mounts = counts(ids)
    if (!mounts.some((mount) => mount.state === 'ready' && mount.folderSize?.status === 'available')) {
      const count = modelCount(ids)
      return count === undefined ? undefined : message('storagePanel.modelCount', { count })
    }
    if (mounts.length !== ids.length || mounts.some((mount) => mount.state !== 'ready' || mount.folderSize?.status !== 'available')) return undefined
    return formatByteSize(folderBytes(mounts)!)
  }
  const removalQuestion = (id: string, model: boolean) => <ProductConfirmation
    title={message(leaving()?.saving ? 'storagePanel.stopSavingTitle' : 'projectFolders.removeTitle', { folder: id })}
    consequence={!model && id === settings()?.outputMount && replacements(id).length === 0 ? '' : message(leaving()?.saving ? 'storagePanel.stopSavingNotice' : 'projectFolders.removeNotice')}
    actionLabel={message(leaving()?.saving ? 'storagePanel.stopSavingAction' : 'projectFolders.remove')} intent={leaving()?.saving ? 'remove' : 'neutral'} surface="inherit" pending={busy()}
    disabled={!model && id === settings()?.outputMount && !replacements(id).some((row) => row.id === replacement())}
    onCancel={() => { setError(''); setLeaving(undefined) }} onConfirm={leave}>
    <Show when={!model && id === settings()?.outputMount} fallback={<Show when={error()}><p class="dinkster-field-error" role="alert"><ProductIcon icon={CircleAlert} />{message(leaving()?.saving ? 'storagePanel.accessFailed' : 'storagePanel.stopFailed', { folder: id, reason: error() })}</p></Show>}>
      <Show when={replacements(id).length > 0} fallback={<p class="dinkster-description">{message('storagePanel.noReplacement')}</p>}>
        <ProductField label={message('storagePanel.replacement')} error={error() ? message(leaving()?.saving ? 'storagePanel.accessFailed' : 'storagePanel.stopFailed', { folder: id, reason: error() }) : ''}>
          {(attributes) => <ProductSelect {...attributes} value={replacement()} disabled={busy()}
            options={[
              { label: message('storagePanel.chooseMount'), value: '', disabled: true },
              ...replacements(id).map((row) => ({ label: row.id, value: row.id })),
            ]}
            onChange={setReplacement} />}
        </ProductField>
      </Show>
    </Show>
  </ProductConfirmation>
  const modelRow = (location: ModelSettingsState['locations'][number]): JSX.Element => {
    const opened = () => openedModels().includes(location.id)
    const setOpened = (value: boolean) => setOpenedModels((ids) => value ? [...new Set([...ids, location.id])] : ids.filter((id) => id !== location.id))
    const observationKey = JSON.stringify([location.id, location.path])
    const [children, setChildren] = createSignal<ModelLocationChildren | undefined>(childObservations.get(observationKey))
    const [childrenError, setChildrenError] = createSignal('')
    const [discoveryRead, setDiscoveryRead] = createSignal(0)
    const nested = () => models()?.locations.filter((row) => parentOf(row)?.id === location.id) ?? []
    const modelMounts = () => {
      const children = nested()
      return [...location.mounts.filter((id) => !children.some((child) => {
        const folder = all().find((row) => row.id === id)?.path
        return folder !== undefined && normalizedPath(folder) === normalizedPath(child.path)
      })), ...children.flatMap((child) => child.mounts)]
    }
    createEffect(() => {
      const state = models()
      const connection = props.connection
      discoveryRead()
      setChildrenError('')
      if (!opened() || !state || location.kind) return
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      void connection.fetchModelLocationChildren(location.id, state.revision, controller.signal).then((result) => {
        if (!controller.signal.aborted) {
          childObservations.set(observationKey, result)
          setChildren(result)
        }
      }, (cause: unknown) => {
        if (!controller.signal.aborted) setChildrenError(failureMessage(cause, message('storagePanel.childrenUnavailable')))
      })
    })
    const otherChildren = () => {
      const observed = children()?.children
      return observed && observed.status !== 'unavailable' ? observed.entries.filter((entry) =>
        entry.state !== 'symlink' && (entry.kinds.length === 0 || entry.state === 'unavailable')) : []
    }
    const assigned = (name: string) => nested().find((row) => normalizedPath(row.path) === `${normalizedPath(location.path)}/${name}`)
    const assign = (name: string, kind: string) => {
      const state = models()
      if (busy() || !state?.changesAllowed || children()?.revision !== state.revision || name === '.' || name === '..' || /[/\\]/.test(name)) return
      let id = `${location.id}-${name.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`
      const base = id
      for (let suffix = 2; state.settings.locations.some((row) => row.id === id); suffix++) id = `${base}-${suffix}`
      void perform(() => props.connection.updateModelSettings({ ...state.settings, locations: [...state.settings.locations,
        { id, path: `${normalizedPath(location.path)}/${name}`, kind, mode: location.mode, visibility: location.visibility }],
      }, state.revision), false)
    }
    const unassign = (name: string) => {
      const state = models()
      const child = assigned(name)
      if (busy() || !state?.changesAllowed || !child) return
      void perform(() => props.connection.updateModelSettings({ ...state.settings,
        locations: state.settings.locations.filter((row) => row.id !== child.id),
        downloadLocation: state.settings.downloadLocation === child.id ? null : state.settings.downloadLocation,
      }, state.revision), false)
    }
    createEffect(() => { if (props.focus?.modelLocationId === location.id) setOpened(true) })
    const failures = createMemo(() => {
      const groups = new Map<string, { folders: string[]; ids: string[]; error: MountDescriptor['error'] }>()
      const base = location.path.replaceAll('\\', '/').replace(/\/+$/, '')
      for (const mount of counts(modelMounts()).filter((row) => row.state === 'failed')) {
        const reason = folderFailureMessage(mount.error)
        const group = groups.get(reason) ?? { folders: [], ids: [], error: mount.error }
        const folder = path(mount)?.replaceAll('\\', '/')
        const relative = folder === base ? undefined : folder?.startsWith(`${base}/`) ? folder.slice(base.length + 1) : path(mount) ?? mount.id
        if (relative !== undefined && !group.folders.includes(relative)) group.folders.push(relative)
        group.ids.push(mount.id)
        groups.set(reason, group)
      }
      return [...groups.values()].map((group) => ({ ...group, reason: folderFailureMessage(group.error, undefined, group.folders.length || 1) }))
    })
    const disclosure = createMemo(() => modelCount(modelMounts()) !== 0 || (!location.kind &&
      (!children() || childrenError() || children()?.children.status === 'unavailable' || otherChildren().length > 0))
      ? { get expanded() { return opened() }, onToggle: setOpened } : {})
    const showModels = () => <Show when={props.onOpenModels && modelCount(modelMounts()) !== 0}><ProductTextButton label={message('storagePanel.showModels')} onClick={() => props.onOpenModels?.(location.id)} /></Show>
    return <Show when={leaving()?.model === true && leaving()?.id === location.id} fallback={<ProductListRow dataAttributes={{ 'data-model-location': location.id }}
      title={<strong>{location.id}</strong>}
      description={<span class="storage-folder-description"><FolderPath value={location.path} />
        <Show when={location.mode === 'read'}><span class="storage-folder-role"><ProductIcon icon={Lock} />{message('storagePanel.readOnly')}</span></Show>
        <Show when={models()?.settings.downloadLocation === location.id}><span class="storage-folder-role storage-folder-mark"><ProductIcon icon={Download} />{message('storagePanel.downloads')}<Show when={location.space?.status === 'available' ? location.space : undefined}>{(space) => <> - {message('modelDownloads.free', { size: formatByteSize(space().freeBytes) })}</>}</Show></span></Show>
      </span>}
      trailing={<Show when={reading(counts(modelMounts()))} fallback={modelTotal(modelMounts())}>
        {(progress) => readingLabel(progress())}
      </Show>}
      {...disclosure()}
      status={location.readError !== undefined || reading(counts(modelMounts())) || counts(modelMounts()).some((mount) => mount.state === 'failed')
        ? <><Show when={reading(counts(modelMounts()))}>{(progress) => scan(progress())}</Show>
          <Show when={location.readError !== undefined} fallback={<For each={failures()}>{(group) => readFailure(group.folders, group.reason, group.ids)}</For>}>
            {readFailure([], folderFailureMessage(location.readError), location.mounts)}
          </Show></> : undefined}
      action={<ProductMenu icon={Ellipsis} iconOnly fill="quiet" label={message('storagePanel.actions', { folder: location.id })} items={[
        { label: message('modelSettings.edit'), disabled: busy() || models()?.changesAllowed !== true, onSelect: () => { setEditModel(location.id); setEditing('model') } },
        ...(location.enabled && location.visibility !== 'always-on'
          ? [{ label: message('projectFolders.remove'), disabled: disabled(), onSelect: () => setLeaving({ id: location.id, model: true }) }]
          : !location.enabled ? [{ label: message('storagePanel.use'), intent: 'add' as const, disabled: disabled(), onSelect: () => { void perform(() => props.connection.setModelLocationEnabled(location.id, true)) } }] : []),
        ...(location.mode === 'readwrite' && models()?.settings.downloadLocation !== location.id
          ? [{ label: message('storagePanel.downloadHere'), disabled: disabled(), onSelect: () => { const state = models()!; void perform(() => props.connection.updateModelSettings({ ...state.settings, downloadLocation: location.id }, state.revision)) } }] : []),
      ]} />}>
        <Show when={location.kind}><span class="dinkster-metadata">{kindLabel(location.kind!)}</span></Show>
        <ProductCountStrip label={message('storagePanel.kinds')} segments={kinds(modelMounts())} />
        <Show when={!location.kind}>
          <Show when={location.readError === undefined && failures().length === 0 && (childrenError() || children()?.children.status === 'unavailable')}>
            <section class="storage-other-children" aria-label={message('storagePanel.otherChildren')}>
              <ProductPanelMessage tone="warning" message={message('storagePanel.childrenUnavailable')}
                action={<ProductTextButton label={message('common.tryAgain')} onClick={() => { void load(); setDiscoveryRead((value) => value + 1) }} />} />
            </section>
          </Show>
          <Show when={otherChildren().length > 0 && !childrenError() && location.readError === undefined}>
            <section class="storage-other-children" aria-label={message('storagePanel.otherChildren')}>
              <ProductList label={message('storagePanel.otherChildren')} variant="plain">
                <ProductListRow title={message('storagePanel.otherChildren')} trailing={otherChildren().length}
                  expanded={openedOtherChildren().includes(observationKey)}
                  onToggle={(expanded) => setOpenedOtherChildren((keys) => expanded ? [...keys, observationKey] : keys.filter((key) => key !== observationKey))}>
                  <For each={otherChildren().map((entry) => entry.name)}>{(name) => {
                    const entry = () => otherChildren().find((row) => row.name === name)!
                    return <div class="storage-child-row" data-model-child={name}>
                      <span class="dinkster-mono">{name}</span>
                      <Show when={entry().state === 'available'} fallback={<span class="dinkster-metadata">{message('storagePanel.childUnavailable')}</span>}>
                        <Show when={assigned(name)} fallback={<ProductMenu label={message('storagePanel.setKind')}
                          items={(children()?.knownKinds ?? []).filter((kind) => kind !== 'model/upscale').map((kind) => ({ label: kindLabel(kind), disabled: busy() || models()?.changesAllowed !== true || children()?.revision !== models()?.revision, onSelect: () => assign(name, kind) }))} />}>
                          {(child) => <span class="storage-child-kind"><span>{kindLabel(child().kind!)}</span><ProductTextButton label={message('storagePanel.notThisKind')}
                            disabled={busy() || models()?.changesAllowed !== true} onClick={() => unassign(name)} /></span>}
                        </Show>
                      </Show>
                    </div>
                  }}</For>
                  {showModels()}
                </ProductListRow>
              </ProductList>
            </section>
          </Show>
        </Show>
        <Show when={otherChildren().length === 0 || childrenError() || location.readError !== undefined}>{showModels()}</Show>
    </ProductListRow>}>
      <li class="dinkster-row" data-model-location={location.id}>{removalQuestion(location.id, true)}</li>
    </Show>
  }
  const folderRow = (mount: MountDescriptor, used: boolean) => <Show when={leaving()?.model === false && leaving()?.id === mount.id} fallback={<ProductListRow dataAttributes={{ 'data-mount-id': mount.id }}
    title={<strong>{mount.id}</strong>} {...(used ? { onActivate: () => props.onOpenAssets(mount.id) } : {})}
    description={<span class="storage-folder-description">
      <Show when={path(mount)}>{(value) => <FolderPath value={value()} />}</Show>
      <Show when={mount.mode === 'read'}><span class="storage-folder-role"><ProductIcon icon={Lock} />{message('storagePanel.readOnly')}</span></Show>
      <Show when={!mount.saveError && mount.id === settings()?.outputMount}><span class="storage-folder-role storage-folder-mark"><ProductIcon icon={Star} />{message('storagePanel.saves')}</span></Show>
      <Show when={mount.id === locations()?.importMount}><span class="storage-folder-role storage-folder-mark"><ProductIcon icon={Download} />{message('storagePanel.imports')}</span></Show>
      <Show when={!['ready', 'failed', 'scanning'].includes(mount.state)}><span>{mount.state}</span></Show>
    </span>}
    trailing={<Show when={reading([mount])} fallback={<Show when={mount.entryCount !== undefined}>{message('storagePanel.files', { count: mount.entryCount! })}</Show>}>
      {(progress) => readingLabel(progress())}
    </Show>}
    status={mount.state === 'failed' || mount.saveError || reading([mount]) ? <>{mountFailure(mount)}<Show when={mount.saveError}>{(reason) => <ProductNotice tone="warning"><span class="storage-save-warning">
      <span>{folderWriteFailureMessage(reason())}</span><ProductTextButton label={message('common.tryAgain')} disabled={disabled() || mount.state === 'scanning'}
        onClick={() => { void perform(() => props.connection.retryMount(mount.id)) }} />
    </span></ProductNotice>}</Show><Show when={reading([mount])}>{(progress) => scan(progress())}</Show></> : undefined}
    action={<ProductMenu icon={Ellipsis} iconOnly fill="quiet" label={message('storagePanel.actions', { folder: mount.id })} items={used ? [
        { label: message('storagePanel.openAssets'), onSelect: () => props.onOpenAssets(mount.id) },
        ...(mount.mode === 'readwrite' && !mount.saveError && mount.state !== 'failed' && mount.id !== settings()?.outputMount ? [{ label: message('storagePanel.saveHere'), disabled: disabled(), onSelect: () => setOutput(mount) }] : []),
        { label: message('storagePanel.readOnly'), checked: mount.mode === 'read', disabled: disabled() || settings()?.revision === undefined, onSelect: () => {
          if (mount.mode === 'read') changeAccess(mount.id, 'readwrite')
          else if (mount.id === settings()?.outputMount) { setReplacement(''); setLeaving({ id: mount.id, model: false, saving: true }) }
          else changeAccess(mount.id, 'read')
        } },
        { label: message('projectFolders.up'), disabled: disabled() || folders()[0]?.id === mount.id, onSelect: () => move(mount.id, -1) },
        { label: message('projectFolders.down'), disabled: disabled() || folders().at(-1)?.id === mount.id, onSelect: () => move(mount.id, 1) },
        { label: message('storagePanel.readAgain'), disabled: disabled() || mount.state === 'restart-required', onSelect: () => { void perform(() => props.connection.retryMount(mount.id)) } },
        'separator',
        { label: message('projectFolders.remove'), intent: 'remove', disabled: disabled(), onSelect: () => { setReplacement(''); setLeaving({ id: mount.id, model: false }) } },
      ] : [{ label: message('storagePanel.use'), intent: 'add', disabled: disabled(), onSelect: () => useFolder(mount.id) }]} />} />}>
      <li class="dinkster-row" data-mount-id={mount.id}>{removalQuestion(mount.id, false)}</li>
    </Show>

  return <div class="storage-folders" data-testid="storage-folders">
    <Show when={error() && !leaving()}><ProductPanelMessage tone="error" message={error()} /></Show>
    <Show when={loadError()}><ProductPanelMessage tone="error" message={message('panel.storageLoadFailed')}
      action={<ProductTextButton disabled={busy()} label={message('common.tryAgain')} onClick={() => { void load() }} />} /></Show>
    <Show when={settings()} fallback={<Show when={!loadError()}><ProductLoading label={message('projectFolders.loading')} /></Show>}>
      <Show when={operatorNotice()}><ProductNotice>{message('storagePanel.operatorOnly')}</ProductNotice></Show>
      <Show when={!settings()?.mountChangesAllowed}><ProductNotice>{message('projectFolders.disabled')}</ProductNotice></Show>
      <Show when={editing()} fallback={<>
        <Show when={models() && (settings()?.restartRequired || models()?.restartRequired)}><ProductPanelMessage tone={restartError() ? 'error' : 'info'} testId="storage-restart-required"
          message={message(restartError() ? 'storagePanel.restartFailed' : 'storagePanel.restart')}
          action={<Show when={props.onRestart && !restartPending()}><ProductTextButton label={message(restartError() ? 'common.tryAgain' : 'shell.engine.restart')} disabled={busy()} onClick={() => { void restart() }} /></Show>} /></Show>
        <Show when={confirmRestart()}><EngineRestartConfirmation
          onCancel={() => setConfirmRestart(false)} onConfirm={() => { void restart(true) }} /></Show>
        <div class="storage-group-heading"><h3>{message('storagePanel.models')}</h3><Show when={models()?.changesAllowed}><ProductTextButton icon={Plus} disabled={busy()} onClick={() => setEditing('add-model')} label={message('storagePanel.add')} /></Show></div>
        <Show when={usedModels().length > 0}><ProductList label={message('storagePanel.models')} variant="grouped"><For each={usedModels()}>{modelRow}</For></ProductList></Show>
        <Show when={usedModels().length === 0}><ProductPanelMessage message={message('storagePanel.noModels')} /></Show>
        <div class="storage-group-heading"><h3>{message('storagePanel.folders')}</h3><Show when={settings()?.mountChangesAllowed}><ProductTextButton icon={Plus} disabled={busy()} onClick={() => setEditing('folders')} label={message('storagePanel.add')} /></Show></div>
        <Show when={folders().length > 0}><ProductList label={message('storagePanel.folders')} variant="grouped"><For each={folders()}>{(mount) => folderRow(mount, true)}</For></ProductList></Show>
        <Show when={folders().length === 0}><ProductPanelMessage message={message('storagePanel.noProjectFolders')} /></Show>
        <Show when={unusedCount() > 0}><ProductDisclosure title={message('storagePanel.unused', { count: unusedCount() })}>
          <ProductList label={message('storagePanel.unused', { count: unusedCount() })} variant="grouped"><For each={unusedModels()}>{modelRow}</For><For each={unusedFolders()}>{(mount) => folderRow(mount, false)}</For></ProductList>
        </ProductDisclosure></Show>
      </>}>
        {(editor) => <>
          <ProductTextButton icon={ChevronLeft} label={message('storagePanel.title')} onClick={() => { setEditing(undefined); void load() }} />
          <Show when={editor() === 'model'}><ModelSettings connection={props.connection} backendLabel="" backendUrl={props.backendUrl} editLocation={editModel()} onChanged={() => { setEditing(undefined); void load() }} /></Show>
          <Show when={editor() === 'add-model'}><ProductSection title={message('storagePanel.addModelFolder')}><ModelSettings variant="storage-add" connection={props.connection} backendLabel="" backendUrl={props.backendUrl} onFailure={props.onFailure} onCancel={() => setEditing(undefined)} onChanged={() => { setEditing(undefined); void load() }} /></ProductSection></Show>
          <Show when={editor() === 'models'}><ModelSettings connection={props.connection} providerConnection={props.connection} visibilityConnection={props.connection} backendLabel="" backendUrl={props.backendUrl} focusHiddenModels={props.focus?.hiddenModels === true} onChanged={() => { void load() }} /></Show>
          <Show when={editor() === 'folders'}><ProductSection title={message('storagePanel.addMount')}><MountFolderForm variant="storage" connection={props.connection} backendUrl={props.backendUrl} onFailure={props.onFailure} onCancel={() => setEditing(undefined)} onGranted={() => { setEditing(undefined); void load() }} /></ProductSection></Show>
        </>}
      </Show>
    </Show>
    <ProductToast notification={notification()} onDismiss={() => setNotification(undefined)} />
  </div>
}
