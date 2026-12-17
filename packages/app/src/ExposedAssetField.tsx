import { isAssetRefValue, type Json } from '@dinkster/core'
import { ProductAssetField, ProductFieldError } from '@dinkster/ui'
import { emptyAssetText } from '@dinkster/widgets'
import { Show, createEffect, createSignal, onCleanup } from 'solid-js'
import { Portal } from 'solid-js/web'
import type { Backend } from './app-state.js'
import type { ParamRow } from './app-view-rows.js'
import { missingAssetText } from './asset-browser/helpers.js'
import { AssetPicker } from './editors/AssetWidgetEditor.js'
import { rowPlacement } from './editors/row-placement.js'
import type { VideoPlaybackMemory } from './video-preview.js'
import { failureMessage } from './request-failure.js'

/** Exposed controls use the canvas picker without acquiring a canvas tab. */
export function ExposedAssetField(props: {
  readonly row: Extract<ParamRow, { kind: 'live' }>
  readonly backend: Backend
  readonly videoPlayback?: VideoPlaybackMemory | undefined
  readonly labelId: string
  readonly disabled?: boolean
  readonly captureCurrent: () => () => boolean
  readonly onCommit: (value: Json, stillWanted: () => boolean) => Promise<boolean>
}) {
  let button!: HTMLButtonElement
  let layer!: HTMLDivElement
  let live = true
  const [opened, setOpened] = createSignal<{ row: typeof props.row; backend: Backend; current: () => boolean }>()
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [position, setPosition] = createSignal(0)
  const [missing, setMissing] = createSignal<string>()
  onCleanup(() => { live = false })
  createEffect(() => {
    const value = props.row.value
    const backend = props.backend
    setMissing(undefined)
    if (!isAssetRefValue(value)) return
    const request = new AbortController()
    const authority = backend.scopedClient.remoteChoiceAuthority()
    const invalidate = () => { request.abort(); setMissing(undefined) }
    const unsubscribe = backend.connection.status.subscribe(invalidate)
    const unprincipal = backend.connection.principalGeneration.subscribe(invalidate)
    onCleanup(() => { request.abort(); unsubscribe(); unprincipal() })
    void backend.connection.checkAssetAvailability([value.digest], { scope: 'local',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(5000)]) }).then((rows) => {
      if (!request.signal.aborted && backend.scopedClient.remoteChoiceAuthority() === authority &&
        rows.some((row) => row.digest === value.digest && row.status === 'missing'))
        setMissing(missingAssetText(value.name, backend.label))
    }).catch(() => undefined)
  })
  const close = () => {
    setOpened(undefined)
    queueMicrotask(() => { if (live && button.isConnected) button.focus() })
  }
  createEffect(() => {
    const owner = opened()
    if (!owner) return
    const update = () => setPosition((value) => value + 1)
    const outside = (event: PointerEvent) => {
      if (!pending() && !layer.contains(event.target as Node) && !button.contains(event.target as Node)) close()
    }
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    document.addEventListener('pointerdown', outside, true)
    onCleanup(() => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
      document.removeEventListener('pointerdown', outside, true)
    })
  })
  const kind = () => {
    const declared = props.row.spec?.kind
    const ref = props.row.value
    const media = isAssetRefValue(ref) ? ref.mediaType : undefined
    return declared === 'media/image' || declared === 'media/mask' || media?.startsWith('image/') ? 'image'
      : declared === 'media/video' || media?.startsWith('video/') ? 'video'
      : declared === 'media/audio' || media?.startsWith('audio/') ? 'audio' : 'file'
  }
  return <>
    <ProductAssetField ref={button} aria-labelledby={props.labelId || undefined} aria-label={props.labelId ? undefined : props.row.label}
      aria-invalid={missing() !== undefined} aria-haspopup="dialog" aria-expanded={opened() !== undefined}
      disabled={props.disabled} name={isAssetRefValue(props.row.value) ? props.row.value.name : undefined}
      placeholder={emptyAssetText(props.row.spec!)} kind={kind()}
      onClick={() => {
        if (opened()) { if (!pending()) close(); return }
        setError(undefined)
        setOpened({ row: props.row, backend: props.backend, current: props.captureCurrent() })
      }} />
    <Show when={missing()}>{(message) => <ProductFieldError>{message()}</ProductFieldError>}</Show>
    <Show when={opened()}>{(owner) => {
      const session = owner()
      const backend = session.backend
      const row = session.row
      const authority = backend.scopedClient.remoteChoiceAuthority()
      const current = () => live && opened() === session && session.current() && props.backend === backend && !props.disabled &&
        backend.scopedClient.remoteChoiceAuthority() === authority
      const unchanged = () => current() && props.row === row
      const bounds = () => {
        position()
        const viewport = window.visualViewport
        return { x: viewport?.offsetLeft ?? 0, y: viewport?.offsetTop ?? 0,
          width: viewport?.width ?? window.innerWidth, height: viewport?.height ?? window.innerHeight }
      }
      return <Portal><div ref={layer} class="dinkster-root palette-layer widget-popover-layer"
        onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
        <AssetPicker state={{ spec: row.spec!, declaredType: row.item.spec.type, initial: row.value ?? null, label: row.label,
          ...(backend.registry.get()?.mergeableTypes === undefined ? {} : { mergeableTypes: backend.registry.get()!.mergeableTypes! }) }}
          backend={() => backend} current={current} unchanged={unchanged} videoPlayback={props.videoPlayback}
          {...(backend.registry.get()?.uploadLimits === undefined ? {} : { uploadLimits: backend.registry.get()!.uploadLimits! })}
          sourceAuthority={() => backend.scopedClient.remoteChoiceAuthority()}
          close={close} commitPending={pending} commitError={error}
          commitValue={async (value) => {
            if (pending() || !unchanged()) return false
            setPending(true)
            try {
              const accepted = await props.onCommit(value, current)
              if (accepted && live) close()
              return accepted
            } catch (reason) {
              if (current()) setError(failureMessage(reason))
              return false
            } finally { if (live) setPending(false) }
          }}
          quickList={{ current: unchanged, bounds, look: 'original', labelAbove: true, focusRow: () => button.focus(),
            placement: () => {
              position()
              const box = button.getBoundingClientRect()
              return rowPlacement({ rect: { x: box.left, y: box.top, width: box.width, height: box.height },
                nodeTop: box.top, nodeBottom: box.bottom, look: 'original' },
              { x: 0, y: 0, scale: 1 }, bounds(), { width: 0, height: 0 })
            } }} />
      </div></Portal>
    }}</Show>
  </>
}
