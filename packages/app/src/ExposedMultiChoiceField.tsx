import { jsonSameValue, semanticDesignTokens, type Json } from '@dinkster/core'
import { placeFloatingSurface } from '@dinkster/core/floating-surface'
import { ProductFieldError, ProductSelect } from '@dinkster/ui'
import { Show, createEffect, createSignal, onCleanup } from 'solid-js'
import { Portal } from 'solid-js/web'
import type { AppState, Backend } from './app-state.js'
import { comboOptions, type ParamRow } from './app-view-rows.js'
import { ComboPicker, createComboChoices } from './editors/ComboEditorImplementation.js'
import { useAppMessage } from './locale.js'
import { ProductChoiceField } from './ProductControls.js'
import { ProductNotice } from './ProductForm.js'

interface ExposedMultiChoiceProps {
  readonly app: AppState
  readonly row: Extract<ParamRow, { kind: 'live' }>
  readonly backend: Backend
  readonly labelId: string
  readonly captureCurrent: () => () => boolean
  readonly onCommit: (value: Json, stillWanted: () => boolean) => Promise<boolean>
}

export function ExposedMultiChoiceField(props: ExposedMultiChoiceProps) {
  return <Show when={props.row.spec?.remote} fallback={<StaticMultiChoiceField {...props} />}>
    <RemoteMultiChoiceField {...props} />
  </Show>
}

function StaticMultiChoiceField(props: ExposedMultiChoiceProps) {
  const message = useAppMessage()
  const [error, setError] = createSignal<string>()
  const values = (): Json[] => Array.isArray(props.row.value) ? props.row.value : []
  const options = () => comboOptions(props.row.spec!)
  return <>
    <ProductSelect data-select-context="app-view-control" data-testid="exposed-multi-choice"
      aria-labelledby={props.labelId} placeholder={message('choiceList.noneSelected')}
      selectedValues={values().map((value) => JSON.stringify(value))}
      selectedLabel={values().map((value) => options().find((option) => jsonSameValue(option.value, value))?.label ?? String(value)).join(', ') || message('choiceList.noneSelected')}
      options={options().map((option) => ({ value: JSON.stringify(option.value), label: option.label }))}
      onSelectAsync={async (encoded, stillWanted) => {
        const row = props.row
        const backend = props.backend
        const authority = backend.scopedClient.remoteChoiceAuthority()
        const captured = props.captureCurrent()
        const current = () => stillWanted() && captured() && props.row === row && props.backend === backend &&
          backend.scopedClient.remoteChoiceAuthority() === authority
        if (!current()) return false
        const value = JSON.parse(encoded) as Json
        const selected = values()
        const next = selected.some((item) => jsonSameValue(item, value))
          ? selected.filter((item) => !jsonSameValue(item, value)) : [...selected, value]
        setError(undefined)
        try {
          return await props.onCommit(next, current)
        } catch (reason) {
          if (current()) setError(reason instanceof Error ? reason.message : String(reason))
          return false
        }
      }} />
    <Show when={error()}>{(text) => <ProductFieldError>{text()}</ProductFieldError>}</Show>
  </>
}

function RemoteMultiChoiceField(props: ExposedMultiChoiceProps) {
  const message = useAppMessage()
  let button!: HTMLButtonElement
  let layer!: HTMLDivElement
  let popover: HTMLDivElement | undefined
  let clickAway: (() => unknown) | undefined
  let live = true
  const [opened, setOpened] = createSignal<{ row: typeof props.row; backend: Backend; current: () => boolean }>()
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal<string>()
  onCleanup(() => { live = false })
  const close = () => {
    setOpened(undefined)
    queueMicrotask(() => { if (live && button.isConnected) button.focus() })
  }
  const place = () => {
    if (!popover) return
    const box = placeFloatingSurface({ surface: { width: popover.offsetWidth, height: popover.scrollHeight },
      anchor: button.getBoundingClientRect(), bounds: { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight },
      direction: 'block', margin: semanticDesignTokens.space[8], gap: semanticDesignTokens.space[4] })
    Object.assign(popover.style, { position: 'fixed', left: `${box.left}px`, top: `${box.top}px`,
      maxWidth: `${box.maxWidth}px`, maxHeight: `${box.maxHeight}px` })
  }
  createEffect(() => {
    if (!opened()) return
    const outside = (event: PointerEvent) => {
      if (!pending() && !layer.contains(event.target as Node) && !button.contains(event.target as Node)) clickAway?.()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !pending()) { event.preventDefault(); event.stopPropagation(); close() }
    }
    const observer = new ResizeObserver(place)
    queueMicrotask(() => { if (popover) { observer.observe(popover); place() } })
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', key, true)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    onCleanup(() => {
      observer.disconnect()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', key, true)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      popover = undefined
    })
  })
  const labels = () => {
    const options = comboOptions(props.row.spec!)
    return Array.isArray(props.row.value) ? props.row.value.map((value) => options.find((option) => jsonSameValue(option.value, value))?.label ?? String(value)).join(', ') : ''
  }
  return <>
    <ProductChoiceField ref={button} class="app-view-control" aria-labelledby={props.labelId}
      aria-haspopup="dialog" aria-expanded={opened() !== undefined} data-testid="exposed-multi-choice"
      onClick={() => {
        if (opened()) { if (!pending()) clickAway?.(); return }
        setError(undefined)
        setOpened({ row: props.row, backend: props.backend, current: props.captureCurrent() })
      }}>{labels() || message('choiceList.noneSelected')}</ProductChoiceField>
    <Show when={opened()}>{(owner) => {
      const session = owner()
      const row = session.row
      const backend = session.backend
      const authority = backend.scopedClient.remoteChoiceAuthority()
      const current = () => live && opened() === session && session.current() &&
        props.backend === backend && backend.scopedClient.remoteChoiceAuthority() === authority
      createEffect(() => { if (!pending() && (!current() || props.row !== row)) close() })
      const commit = async (value: Json) => {
        if (pending() || !current() || props.row !== row) return false
        setPending(true)
        try {
          const accepted = await props.onCommit(value, current)
          if (accepted && live) close()
          return accepted
        } catch (reason) {
          if (current()) setError(reason instanceof Error ? reason.message : String(reason))
          return false
        } finally { if (live) setPending(false) }
      }
      return <Portal><div ref={layer} class="dinkster-root palette-layer widget-popover-layer"
        onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
        <ComboPicker multi state={{ graphId: row.entry.graphId, label: row.label, spec: row.spec!, initial: row.value,
          target: { kind: 'local', commit: (value) => { void commit(value) }, cancel: close } }}
          bindPopover={(element) => { popover = element; queueMicrotask(place) }} popoverStyle={{}}
          close={close} commitValue={commit} commitCommand={async () => false} commitPending={pending} commitError={error}
          header={() => <Show when={error()}>{(text) => <ProductNotice tone="error">{text()}</ProductNotice>}</Show>}
          bindClickAway={(handler) => { clickAway = handler }} engineOffReason={() => undefined}
          createRemote={(draftGeneration) => createComboChoices({ spec: row.spec!, initial: row.value,
            tick: props.app.backendsTick, client: () => backend.scopedClient, commitPending: pending,
            prepareLoad: (refresh) => {
              const draft = draftGeneration()
              return { client: backend.scopedClient, complete: (result) => {
                const control = refresh ? row.spec?.remote?.controlAfterRefresh : undefined
                if (control !== undefined && result.length > 0 && current() && props.row === row && draftGeneration() === draft)
                  return commit([control === 'first' ? result[0]! : result[result.length - 1]!])
              } }
            },
          })} />
      </div></Portal>
    }}</Show>
  </>
}
