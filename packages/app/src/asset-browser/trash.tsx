import { createEffect, createMemo, createSignal, type JSX, onCleanup, Show } from 'solid-js'
import ArrowLeft from 'lucide-solid/icons/arrow-left'
import Trash2 from 'lucide-solid/icons/trash-2'
import Undo2 from 'lucide-solid/icons/undo-2'
import Save from 'lucide-solid/icons/save'
import { RequestFailure, type DinksterConnection } from '@dinkster/client'
import { mediaKindForAccept } from './helpers.js'
import { createPageLoad, ProductButton, ProductConfirmationDialog, ProductDialog, ProductErrorBanner, ProductField, ProductFullPath,
  ProductIconButton, ProductDisclosure, ProductLoading, ProductSelect, ProductSwitch, ProductToast, type ProductMenuItem, type ProductToastNotification } from '@dinkster/ui'
import type { AppState } from '../app-state.js'
import { dataRead, invalidateOnMountsChanged, watchData } from '../data-invalidation.js'
import { useAppMessage } from '../locale.js'
import { activeProjectId } from '../projects.js'
import { comboFromEvent, shortcutSuppressed } from '../settings.js'
import { useSignal } from '../solid-adapter.js'
import type { AssetBrowserItem, AssetSourceAdapter } from './types.js'

type Actions = DinksterConnection['api']['trash']
type Listing = Awaited<ReturnType<Actions['trash']>>
type Inspection = Awaited<ReturnType<Actions['inspectOutput']>>
type Confirmation = { title: string; label: string; path?: string; notice: string; accept: () => void }

export function createAssetTrash(connection: DinksterConnection, project: string, app: AppState | undefined, enabled: () => boolean,
  refresh: () => void, removed: (digest: string, location: string) => void) {
  const message = useAppMessage()
  const api = connection.api.trash
  const generation = useSignal(connection.principalGeneration)
  const status = useSignal(connection.status)
  const [open, setOpen] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [failure, setFailure] = createSignal<string>()
  const [confirm, setConfirm] = createSignal<Confirmation>()
  const [copies, setCopies] = createSignal<AssetBrowserItem>()
  const [toast, setToast] = createSignal<ProductToastNotification>()
  let lifetime = 0
  createEffect(() => {
    generation(); status(); enabled()
    setOpen(false); setBusy(false); setFailure(); setConfirm(); setToast(); setCopies()
    onCleanup(() => { lifetime++ })
  })

  const mutate = async (write: () => Promise<ProductToastNotification>) => {
    if (busy() || !enabled() || project !== activeProjectId()) return
    const current = lifetime
    setBusy(true); setFailure(); setToast(); setConfirm()
    try {
      const success = await write()
      if (current === lifetime) setToast({ ...success, tone: 'success' })
    } catch (error) {
      if (current === lifetime) setFailure(message(error instanceof RequestFailure && error.code === 'location-occupied' ? 'trash.conflict' : 'trash.failure'))
    } finally {
      if (current === lifetime) {
        setBusy(false)
        connection.assetAuthority.refresh()
        invalidateOnMountsChanged(connection)
        refresh()
      }
    }
  }
  const restore = (id: string) => void mutate(async () => {
    await api.restoreOutput(project, id)
    return { message: message('trash.restored') }
  })

  const copyLocations = ({ digest, virtualPath }: AssetBrowserItem) => {
    const locations = createPageLoad<string[]>()
    createEffect(() => {
      if (!enabled() || !digest || !virtualPath) return
      const controller = new AbortController()
      const read = dataRead(connection, 'asset-locations', ['trash', generation(), project, digest], async () =>
        (await connection.fetchAssetLocationDetails(digest, controller.signal)).flatMap(copy => copy.storage === 'mount' ? [copy.virtualPath] : []),
        { live: false, retainOnFailure: false })
      const update = () => void locations.load(read, { retainValue: false })
      update()
      onCleanup(watchData(read, update))
      onCleanup(() => controller.abort())
    })
    const paths = createMemo(() => [...new Set([...(virtualPath ? [virtualPath] : []), ...locations.value() ?? []])])
    return { paths, pending: locations.pending, error: locations.error }
  }

  const management = (item: AssetBrowserItem, specific = false) => {
    const inspection = createPageLoad<Inspection>()
    const locations = specific || item.allMounts ? undefined : copyLocations(item)
    const needsPicker = item.allMounts || item.id.startsWith('all-assets:')
    const { digest, virtualPath: location } = item
    createEffect(() => {
      if (!enabled() || !digest || !location) return
      const controller = new AbortController()
      const read = dataRead(connection, 'asset-selections', ['trash', generation(), project, location, digest],
        () => api.inspectOutput({ project, location, digest }, controller.signal), { live: false, retainOnFailure: false })
      const load = () => void inspection.load(read, { retainValue: false })
      load()
      onCleanup(watchData(read, load))
      onCleanup(() => controller.abort())
    })
    const pick = () => setCopies(item)
    const choose = (permanent: boolean) => {
      const checked = inspection.value()
      if (!checked?.item || !location || location !== checked.item.location || !digest || busy()) return
      if (permanent ? !checked.purge || checked.removeOnly : !checked.delete) return
      if (!specific && (needsPicker || checked.removeOnly)) { pick(); return }
      setCopies()
      const id = checked.item.id
      const apply = (confirmed: boolean) => void mutate(async () => {
        const target = { project, location, digest, id, confirmed }
        const current = lifetime
        if (permanent) {
          await api.deleteOutput(target)
          if (current === lifetime) removed(digest, location)
          return { message: message('trash.deleted') }
        }
        const moved = await api.moveOutput(target)
        if (current === lifetime) removed(digest, location)
        return { message: message(checked.removeOnly ? 'trash.removed' : 'trash.moved'), ...(checked.restore ? { action: {
          icon: Undo2, label: message('trash.undo'), onSelect: () => restore(moved.item.id),
        } } : {}) }
      })
      if (!permanent) { apply(false); return }
      setConfirm({ title: message('trash.deleteTitle'), path: location,
        label: message('trash.delete'),
        notice: [!checked.retained && message('trash.last'), message('trash.permanent')].filter(Boolean).join(' '),
        accept: () => apply(true) })
    }
    const entry = (permanent: boolean): ProductMenuItem => ({
      label: message(permanent ? 'trash.delete' : inspection.value()?.removeOnly ? 'trash.remove' : 'trash.move'), intent: 'remove',
      disabled: busy() || !inspection.value()?.item, showWhenDisabled: true,
      ...(!inspection.value()?.item && { disabledReason: message('trash.unverified') }),
      onSelect: () => choose(permanent),
    })
    const rows = createMemo((): ProductMenuItem[] => {
      const checked = inspection.value()
      if (!checked || !enabled() || !digest || !location) return []
      const result: ProductMenuItem[] = []
      if (checked.delete) result.push(entry(false))
      if (checked.purge && !checked.removeOnly) result.push(entry(true))
      if (!specific && result.length) {
        if (needsPicker || checked.removeOnly) return [{ label: message('trash.options'), onSelect: pick }]
        if ((locations?.paths().length ?? 0) > 1 || (checked.item && checked.configureFolder)) result.push({ label: message('trash.options'), onSelect: pick })
      }
      return result
    })
    return { rows, choose, inspection }
  }

  const Selection = (props: { item: AssetBrowserItem; children: (items: () => readonly ProductMenuItem[]) => JSX.Element }) => {
    const { rows, choose, inspection } = management(props.item)
    let actions!: HTMLSpanElement
    if (app) for (const permanent of [false, true]) {
      const id = permanent ? 'assets.deletePermanently' : 'assets.moveToTrash'
      onCleanup(app.commands.register({ id, label: message(permanent ? 'trash.delete' : 'trash.move'), repeat: false,
        enabled: () => {
          const checked = inspection.value()
          const focus = document.activeElement
          return !!checked?.item && (permanent ? checked.purge && !checked.removeOnly : checked.delete) &&
            !open() && !busy() && !confirm() && !copies() && !!focus && !focus.closest('input, textarea, [contenteditable=true], [role=menu]') &&
            !!actions?.closest('.assets-panel')?.contains(focus)
        }, run: () => choose(permanent) }))
      onCleanup(app.keybindings.register({ command: id, combo: permanent ? 'Shift+Delete' : 'Delete' }))
    }
    return <span ref={actions}>{props.children(rows)}</span>
  }

  const ListingView = (props: { browse: (source: AssetSourceAdapter, revision: () => number) => JSX.Element }) => {
    const listing = createPageLoad<Listing>()
    const controller = new AbortController()
    const read = dataRead(connection, 'mount-entries', ['trash', project, generation()], () => api.trash(project, controller.signal),
      { live: false, retainOnFailure: false })
    const load = () => void listing.load(read)
    load()
    onCleanup(watchData(read, load))
    onCleanup(() => controller.abort())
    const [draft, setDraft] = createSignal<number | null>()
    const purge = (items: Listing['items'], empty: boolean) => {
      const ids = items.map(item => item.id)
      const count = ids.length
      setConfirm({ title: message(empty ? 'trash.emptyTitle' : 'trash.deleteTitle', { count }),
        label: message(empty ? 'trash.empty' : 'trash.delete'), ...(!empty ? { path: items[0]!.location } : {}),
        notice: message(empty ? 'trash.emptyNotice' : 'trash.permanent', { count }),
        accept: () => void mutate(async () => {
          await api.purgeTrash(project, ids)
          return { message: message('trash.deleted') }
        }) })
    }
    const rows = createMemo(() => {
      const data = listing.value()
      return data?.items.map(item => ({
        id: item.id, name: item.location.split('/').at(-1)!, size: item.size,
        digest: `trash:${project}:${item.id}`, virtualPath: item.location, mediaType: item.mediaType,
        source: { id: 'trash', label: message('trash.title') },
        removed: item.removed ?? 0,
        kind: mediaKindForAccept([item.mediaType]) ?? (item.mediaType.startsWith('text/') ? 'document/text' : 'other'),
        trash: {
          expiry: item.expires === null ? message('trash.noExpiry') : message('trash.expiry', { date: new Date(item.expires * 1000).toLocaleString() }),
          ...(data.restore ? { restore: () => restore(item.id) } : {}),
          ...(data.purge ? { purge: () => purge([item], false) } : {}),
        },
      })) ?? []
    })
    const revision = createMemo<number>(previous => { rows(); return previous + 1 }, 0)
    const source: AssetSourceAdapter = {
      id: 'trash', label: message('trash.title'), sourceLabel: message('trash.title'),
      capabilities: { folders: false, query: true, kindFilter: false, thumbnails: true, actions: true },
      loadMetadata: async item => item.digest ? connection.fetchAssetMetadata(item.digest, { scope: 'local' }) : undefined,
      page: async ({ query, kind, cursor, limit, sort }) => {
        const needle = query.toLocaleLowerCase()
        const matches = rows().filter(row => (!kind || row.kind === kind) && row.virtualPath.toLocaleLowerCase().includes(needle))
        if (sort === 'path') matches.sort((a, b) => a.virtualPath.localeCompare(b.virtualPath))
        if (sort === 'name') matches.sort((a, b) => a.name.localeCompare(b.name))
        if (sort === 'newest') matches.sort((a, b) => b.removed - a.removed)
        const start = Number(cursor ?? 0)
        const end = start + limit
        return { items: matches.slice(start, end), total: matches.length,
          ...(end < matches.length ? { cursor: String(end) } : {}) }
      },
    }
    return <section class="asset-trash">
      <div class="asset-control-row"><ProductIconButton label={message('trash.back')} icon={ArrowLeft} onClick={() => setOpen(false)} />
        <h3>{message('trash.title')}</h3>
        <Show when={listing.value()?.purge}><ProductButton intent="remove" fill="outline" density="panel" icon={Trash2}
          disabled={busy() || !listing.value()?.items.length} onClick={() => purge(listing.value()!.items, true)}>{message('trash.empty')}</ProductButton></Show>
      </div>
      <Show when={listing.pending() && !listing.value()}><ProductLoading label={message('trash.title')} /></Show>
      <Show when={listing.error()}><ProductErrorBanner onDismiss={load}>{message('trash.failure')}</ProductErrorBanner></Show>
      <Show when={listing.value() && !listing.error()}>
        <Show when={rows().length} fallback={<p>{message('trash.none')}</p>}>
          {props.browse(source, revision)}
        </Show>
      </Show>
      <Show when={listing.value()} keyed>{data => <>
        <Show when={data.configure}>
          <ProductDisclosure title={message('trash.retention', { duration: data.seconds === null ? message('trash.never') : data.seconds === 86400 ? message('trash.day') : message('trash.days', { days: data.seconds / 86400 }) })}>
          <ProductField label={message('trash.kept')}>{attributes => <ProductSelect {...attributes}
            value={String(draft() === undefined ? data.seconds : draft())} disabled={busy()}
            options={[1, 7, 30].map(days => ({ value: String(days * 86400), label: message(days === 1 ? 'trash.day' : 'trash.days', { days }) }))
              .concat({ value: 'null', label: message('trash.never') })}
            onChange={value => setDraft(value === 'null' ? null : Number(value))} />}</ProductField>
          <ProductButton icon={Save} density="panel" intent="add" fill="solid" disabled={busy() || draft() === undefined || draft() === data.seconds}
            onClick={() => void mutate(async () => {
              await api.trashRetention(project, draft()!)
              setDraft(undefined)
              return { message: message('trash.saved') }
            })}>{message('trash.save')}</ProductButton>
          </ProductDisclosure>
        </Show>
      </>}</Show>
    </section>
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (!app || event.defaultPrevented || event.isComposing || shortcutSuppressed(event)) return
    // The canvas also binds Delete. Consume it inside Assets even while a
    // location is being checked, so it never falls through to graph editing.
    const combo = comboFromEvent(event)
    for (const id of ['assets.moveToTrash', 'assets.deletePermanently']) {
      if (!app.keybindings.combos(id).includes(combo)) continue
      event.preventDefault()
      const command = app.commands.get(id)
      if (!event.repeat && command?.enabled?.()) command.run()
      return
    }
    if (app.keybindings.combos('edit.delete').includes(combo)) event.preventDefault()
  }

  const Feedback = () => <>
    <Show when={copies()} keyed>{item => {
      const locations = copyLocations(item)
      const [path, setPath] = createSignal(item.virtualPath!)
      const selected = createMemo(() => management({ ...item, virtualPath: path() }, true))
      const inspection = () => selected().inspection
      const pending = () => locations.pending() || inspection().pending()
      const failed = () => locations.error() || inspection().error()
      const checked = () => pending() || failed() ? undefined : inspection().value()
      const actions = () => checked() ? selected().rows() : []
      const folder = () => path().split('/').slice(0, 2).join('/')
      const configure = () => {
        const current = checked()
        const digest = item.digest
        const location = path()
        if (!current?.configureFolder || !current.item || !digest || current.item.location !== location) return
        const id = current.item.id
        const physical = current.removeOnly
        const label = message(physical ? 'trash.enable' : 'trash.disable')
        setConfirm({ title: label, path: folder(), label,
          notice: message(physical ? 'trash.enableNotice' : 'trash.disableNotice'), accept: () => {
            setCopies()
            void mutate(async () => {
              await api.trashFolder({ project, location, digest, id, physical })
              return { message: message('trash.folderSaved') }
            })
          } })
      }
      return <ProductDialog title={message('trash.choose')} onDismiss={() => setCopies()}
        action={<Show when={actions()[0]} keyed>{row => <ProductButton intent="remove" fill="solid" disabled={row.disabled === true} onClick={row.onSelect}>{row.label}</ProductButton>}</Show>}
        secondaryAction={<Show when={actions()[1]} keyed>{row => <ProductButton intent="remove" fill="outline" disabled={row.disabled === true} onClick={row.onSelect}>{row.label}</ProductButton>}</Show>}>
        <Show when={!locations.pending() && !locations.error() && locations.paths().length > 1}>
          <ProductField label={message('assets.fact.location')}>{attributes => <ProductSelect {...attributes}
            value={path()} selectedLabel={path().split('/').at(-1)}
            options={locations.paths().map(value => ({ value, label: value }))} onChange={setPath} />}</ProductField>
        </Show>
        <ProductFullPath value={path()} />
        <Show when={pending()}><ProductLoading label={message('trash.checking')} /></Show>
        <Show when={failed()}><ProductErrorBanner onDismiss={() => setCopies()}>{message('trash.failure')}</ProductErrorBanner></Show>
        <Show when={checked()} keyed>{current => <>
          <p>{message(!current.item || !selected().rows().length ? 'trash.unverified' : current.removeOnly ? 'trash.hideNotice' : current.delete ? 'trash.moveNotice' : 'trash.permanent')}</p>
          <Show when={current.configureFolder && current.item}>
            <ProductDisclosure title={message('trash.folderSettings', { folder: folder() })}>
              <div class="asset-control-row">
                <span>{message('trash.enable')}</span>
                <ProductSwitch label={message('trash.enable')} checked={!current.removeOnly} onChange={configure} />
              </div>
            </ProductDisclosure>
          </Show>
        </>}</Show>
      </ProductDialog>
    }}</Show>
    <Show when={failure()}>{error => <ProductErrorBanner onDismiss={() => setFailure()}>{error()}</ProductErrorBanner>}</Show>
    <Show when={confirm()} keyed>{dialog => <ProductConfirmationDialog title={dialog.title} actionLabel={dialog.label} actionIcon={Trash2}
      consequence={<span class="dinkster-stack"><Show when={dialog.path}>{path => <ProductFullPath value={path()} />}</Show>{dialog.notice}</span>}
      onConfirm={dialog.accept} onCancel={() => setConfirm()} intent="remove" actionFill="solid" />}</Show>
    <ProductToast notification={toast()} onDismiss={() => setToast()} />
  </>
  const Open = () => <Show when={enabled()}><ProductIconButton icon={Trash2} label={message('trash.title')}
    data-tooltip-label={message('trash.title')} onClick={() => setOpen(true)} /></Show>
  return { open, enabled, Open, Selection, Feedback, ListingView, menuRows: (item: AssetBrowserItem) => management(item).rows, onKeyDown }
}
