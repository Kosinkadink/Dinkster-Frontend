import { createEffect, createMemo, createSignal, type JSX, onCleanup, Show } from 'solid-js'
import ArrowLeft from 'lucide-solid/icons/arrow-left'
import Trash2 from 'lucide-solid/icons/trash-2'
import Undo2 from 'lucide-solid/icons/undo-2'
import Save from 'lucide-solid/icons/save'
import { RequestFailure, type DinksterConnection } from '@dinkster/client'
import { mediaKindForAccept } from './helpers.js'
import { createPageLoad, ProductButton, ProductConfirmationDialog, ProductErrorBanner, ProductField, ProductFullPath,
  ProductIconButton, ProductDisclosure, ProductLoading, ProductSelect, ProductToast, type ProductToastNotification } from '@dinkster/ui'
import type { AppState } from '../app-state.js'
import { dataRead, invalidateOnMountsChanged, watchData } from '../data-invalidation.js'
import { useAppMessage } from '../locale.js'
import { activeProjectId } from '../projects.js'
import { useSignal } from '../solid-adapter.js'
import type { AssetBrowserItem, AssetSourceAdapter } from './types.js'

type Actions = DinksterConnection['api']['trash']
type Listing = Awaited<ReturnType<Actions['trash']>>
type Inspection = Awaited<ReturnType<Actions['inspectOutput']>>
type Confirmation = { title: string; label: string; path?: string; notice: string; accept: () => void }

export function createAssetTrash(connection: DinksterConnection, project: string, app: AppState | undefined, enabled: () => boolean, refresh: () => void) {
  const message = useAppMessage()
  const api = connection.api.trash
  const generation = useSignal(connection.principalGeneration)
  const status = useSignal(connection.status)
  const [open, setOpen] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [failure, setFailure] = createSignal<string>()
  const [confirm, setConfirm] = createSignal<Confirmation>()
  const [toast, setToast] = createSignal<ProductToastNotification>()
  let lifetime = 0
  createEffect(() => {
    generation(); status(); enabled()
    setOpen(false); setBusy(false); setFailure(); setConfirm(); setToast()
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

  const Selection = (props: { item: AssetBrowserItem }) => {
    const inspection = createPageLoad<Inspection>()
    createEffect(() => {
      const { digest, virtualPath: location } = props.item
      if (!digest || !location) return
      const controller = new AbortController()
      const read = dataRead(connection, 'asset-selections', ['trash', generation(), project, location, digest],
        () => api.inspectOutput({ project, location, digest }, controller.signal), { live: false, retainOnFailure: false })
      const load = () => void inspection.load(read, { retainValue: false })
      load()
      onCleanup(watchData(read, load))
      onCleanup(() => controller.abort())
    })
    const choose = (permanent: boolean) => {
      const checked = inspection.value()
      const location = props.item.virtualPath
      const digest = props.item.digest
      if (!checked?.item || !location || location !== checked.item.location || !digest || busy()) return
      const id = checked.item.id
      const apply = (confirmed: boolean) => void mutate(async () => {
        const target = { project, location, digest, id, confirmed }
        if (permanent) {
          await api.deleteOutput(target)
          return { message: message('trash.deleted') }
        }
        const moved = await api.moveOutput(target)
        return { message: message('trash.moved'), ...(checked.restore ? { action: {
          icon: Undo2, label: message('trash.undo'), onSelect: () => restore(moved.item.id),
        } } : {}) }
      })
      if (!permanent && checked.retained) { apply(false); return }
      setConfirm({ title: message(permanent ? 'trash.deleteTitle' : 'trash.moveTitle'), path: location,
        label: message(permanent ? 'trash.delete' : 'trash.move'),
        notice: [!checked.retained && message('trash.last'), permanent && message('trash.permanent')].filter(Boolean).join(' '),
        accept: () => apply(true) })
    }
    let actions!: HTMLDivElement
    if (app) {
      const id = 'assets.deletePermanently'
      onCleanup(app.commands.register({ id, label: message('trash.delete'), repeat: false,
        enabled: () => !open() && !!inspection.value()?.purge && !!inspection.value()?.item && !busy() && !confirm() &&
          !!actions?.closest('.assets-panel')?.contains(document.activeElement), run: () => choose(true) }))
      onCleanup(app.keybindings.register({ command: id, combo: 'Shift+Delete' }))
    }
    const reason = () => inspection.value()?.item ? undefined : message('trash.unverified')
    return <div ref={actions} class="asset-control-row">
      <Show when={inspection.value()?.delete}><ProductButton intent="remove" fill="outline" icon={Trash2} density="panel"
        disabled={busy() || !inspection.value()?.item} data-tooltip-label={reason()} onClick={() => choose(false)}>{message('trash.move')}</ProductButton></Show>
      <Show when={inspection.value()?.purge}><ProductButton intent="remove" fill="outline" density="panel"
        disabled={busy() || !inspection.value()?.item} data-tooltip-label={reason()} onClick={() => choose(true)}>{message('trash.delete')}</ProductButton></Show>
    </div>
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

  const Feedback = () => <>
    <Show when={failure()}>{error => <ProductErrorBanner onDismiss={() => setFailure()}>{error()}</ProductErrorBanner>}</Show>
    <Show when={confirm()} keyed>{dialog => <ProductConfirmationDialog title={dialog.title} actionLabel={dialog.label} actionIcon={Trash2}
      consequence={<span class="dinkster-stack"><Show when={dialog.path}>{path => <ProductFullPath value={path()} />}</Show>{dialog.notice}</span>}
      onConfirm={dialog.accept} onCancel={() => setConfirm()} intent="remove" actionFill="solid" />}</Show>
    <ProductToast notification={toast()} onDismiss={() => setToast()} />
  </>
  const Open = () => <Show when={enabled()}><ProductIconButton icon={Trash2} label={message('trash.title')}
    data-tooltip-label={message('trash.title')} onClick={() => setOpen(true)} /></Show>
  return { open, enabled, Open, Selection, Feedback, ListingView }
}
