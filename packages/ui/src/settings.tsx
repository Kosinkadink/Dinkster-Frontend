import { For, Index, Show, children, createEffect, createSignal, createUniqueId, onCleanup, onMount, splitProps, type ComponentProps, type JSX } from 'solid-js'
import { Plus, X } from 'lucide-solid'
import { ProductButton, ProductFieldError, ProductIcon, ProductIconButton } from './controls.js'
import { ProductContextMenu, type ProductMenu } from './menu.js'
import { ProductSearch, ProductSearchText } from './search.js'
import { ProductShortcut } from './shortcut.js'
import { ProductScrollbar } from './scroll.js'
import Undo2 from 'lucide-solid/icons/undo-2'

/** The caller owns recording, cancellation and stored bindings. */
export function ProductShortcutCapture(props: Omit<ComponentProps<typeof ProductButton>, 'children' | 'intent' | 'fill' | 'pending' | 'density'> & {
  keys?: string | readonly string[] | undefined
  recording?: boolean | undefined
  pendingKeys?: string | readonly string[] | undefined
  noneLabel: string
  recordingLabel: string
  cancelLabel: string
}) {
  const [local, button] = splitProps(props, ['keys', 'recording', 'pendingKeys', 'noneLabel', 'recordingLabel', 'cancelLabel'])
  return <ProductButton {...button} data-shortcut-capture data-recording={local.recording}>
    <Show when={local.recording} fallback={<Show when={local.keys && local.keys.length > 0} fallback={<span class="dinkster-setting-none">{local.noneLabel}</span>}><ProductShortcut keys={local.keys!} size="settings" /></Show>}>
      <Show when={local.pendingKeys && local.pendingKeys.length > 0} fallback={<span>{local.recordingLabel}</span>}><ProductShortcut keys={local.pendingKeys!} size="settings" /></Show>
      <span class="dinkster-setting-cancel"><ProductIcon icon={X} />{local.cancelLabel}</span>
    </Show>
  </ProductButton>
}

/** Each box owns its context menu; recording and persistence remain with the caller. */
export function ProductShortcutBindings(props: {
  id: string
  commandId: string
  combos: readonly string[]
  recordingIndex: number | undefined
  pendingKeys: string | undefined
  shortcutLabel: (keys: string) => string
  describedBy?: string | undefined
  noneLabel: string
  recordingLabel: string
  cancelLabel: string
  addLabel: string
  removeLabel: string
  copyIdLabel: string
  onCopyId: () => void
  onRecord: (index: number) => void
  onRemove: (index: number) => void
}) {
  let root!: HTMLDivElement
  createEffect<number | undefined>((previous) => {
    const index = props.recordingIndex
    if (index === undefined && previous === undefined) return
    queueMicrotask(() => {
      if (!root.isConnected || props.recordingIndex !== index) return
      if (index === undefined && document.activeElement !== document.body && !root.contains(document.activeElement)) return
      const target = root.querySelector<HTMLButtonElement>(`[data-shortcut-index="${index ?? previous}"]`)
        ?? root.querySelector<HTMLButtonElement>('[data-add-shortcut]')
      target?.focus()
    })
    return index
  })
  const capture = (index: number, keys: () => string | undefined = () => undefined) => <ProductShortcutCapture
    id={index === 0 ? props.id : `${props.id}-${index}`}
    data-shortcut-index={index}
    aria-label={props.shortcutLabel(props.recordingIndex === index ? props.pendingKeys || props.recordingLabel : keys() ?? props.noneLabel)} aria-describedby={props.describedBy}
    keys={keys()} recording={props.recordingIndex === index} pendingKeys={props.pendingKeys}
    noneLabel={props.noneLabel} recordingLabel={props.recordingLabel} cancelLabel={props.cancelLabel}
    onClick={() => props.onRecord(index)} />
  return <div ref={root} class="dinkster-shortcut-bindings">
    <Index each={props.combos}>{(keys, index) => <ProductContextMenu label={props.shortcutLabel(keys())}
      items={[
        { label: props.removeLabel, intent: 'remove', onSelect: () => props.onRemove(index) },
        { label: props.addLabel, onSelect: () => props.onRecord(props.combos.length) },
        { label: props.copyIdLabel, description: props.commandId, copy: true, onSelect: props.onCopyId },
      ]}>
      {capture(index, keys)}
    </ProductContextMenu>}</Index>
    <Show when={props.recordingIndex === props.combos.length} fallback={<Show when={props.combos.length === 0}>{capture(0)}</Show>}>
      {capture(props.combos.length)}
    </Show>
    <ProductIconButton data-add-shortcut label={props.addLabel} icon={Plus}
      disabled={props.recordingIndex === props.combos.length} onClick={() => props.onRecord(props.combos.length)} />
  </div>
}

/** Page chrome shared by the gallery and the persisted settings editor. */
export function ProductSettingsPage(props: {
  title: string
  groupsLabel: string
  groups: readonly { id: string; label: string }[]
  group: string
  onGroup: (id: string) => void
  search: ComponentProps<typeof ProductSearch>
  children: JSX.Element
}) {
  const heading = createUniqueId()
  let navigation!: HTMLElement
  let sidebar!: HTMLElement
  let main!: HTMLDivElement
  let content!: HTMLDivElement
  const [cutStart, setCutStart] = createSignal(false)
  const [cutEnd, setCutEnd] = createSignal(false)
  const measure = () => {
    setCutStart(navigation.scrollLeft > 1)
    setCutEnd(navigation.scrollLeft + navigation.clientWidth < navigation.scrollWidth - 1)
  }
  onMount(() => {
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(navigation)
    onCleanup(() => observer.disconnect())
  })
  return <div class="dinkster-settings" role="region" aria-labelledby={heading} data-searching={props.search.query.trim() !== ''}>
    <aside ref={sidebar} class="dinkster-settings-sidebar">
      <h1 id={heading} class="dinkster-title">{props.title}</h1>
      <nav ref={navigation} aria-label={props.groupsLabel} onScroll={measure} data-cut-start={cutStart()} data-cut-end={cutEnd()}>
        <For each={props.groups}>{(group) => <a
          class="dinkster-list-row dinkster-settings-group"
          href={`#${encodeURIComponent(group.id)}`}
          aria-current={props.search.query.trim() === '' && group.id === props.group ? 'page' : undefined}
          onClick={(event) => { event.preventDefault(); props.onGroup(group.id) }}
        >{group.label}</a>}</For>
      </nav>
      <ProductScrollbar target={() => navigation} />
    </aside>
    <ProductScrollbar target={() => sidebar} />
    <div ref={main} class="dinkster-settings-main">
      <ProductSearch {...props.search} resultsVisible={props.search.query.trim() !== ''} />
      <Show when={props.search.query.trim() === ''}>
        <div ref={content} class="dinkster-settings-content">{props.children}</div>
        <ProductScrollbar target={() => content} />
      </Show>
    </div>
    <ProductScrollbar target={() => main} />
  </div>
}

/** Related settings share one quiet box without individual row borders. */
export function ProductSettingsSection(props: { title: JSX.Element; children: JSX.Element }) {
  const heading = createUniqueId()
  return <section class="dinkster-settings-section" aria-labelledby={heading}>
    <h2 id={heading}>{props.title}</h2>
    {props.children}
  </section>
}

/** The host owns the control, validation and persistence; this row owns their presentation. */
export function ProductSettingRow(props: {
  id: string
  controlId?: string
  label: string
  markQuery?: string | undefined
  description?: JSX.Element
  error?: string | undefined
  warning?: string | undefined
  fullWidth?: boolean
  controlKind?: 'switch' | undefined
  disabled?: boolean
  modified: boolean
  resetLabel: string
  menuLabel: string
  copyIdLabel: string
  menuItems?: ComponentProps<typeof ProductMenu>['items'] | undefined
  onReset: () => void
  onCopyId: () => void
  children: JSX.Element
}) {
  const controlId = () => props.controlId ?? props.id
  const content = children(() => props.children)
  return <ProductContextMenu label={props.menuLabel} items={props.menuItems ?? [
    { label: props.copyIdLabel, description: props.id, copy: true, onSelect: props.onCopyId },
  ]}><div class="dinkster-setting-row" data-setting-id={props.id} data-modified={props.modified} data-full-width={props.fullWidth} data-control-kind={props.controlKind} aria-disabled={props.disabled || undefined}>
    <div class="dinkster-setting-copy">
      <label for={controlId()} id={`${controlId()}-label`}><span><ProductSearchText text={props.label} query={props.markQuery ?? ''} /></span></label>
      <Show when={props.description}><p id={`${controlId()}-description`}>{props.description}</p></Show>
      <Show when={props.warning}><p id={`${controlId()}-warning`} class="dinkster-setting-warning" role="status">{props.warning}</p></Show>
    </div>
    <div class="dinkster-setting-control">
      <Show when={props.resetLabel}>
      <span data-setting-reset data-label={props.resetLabel}>
        <Show when={props.modified}><ProductButton density="panel" icon={Undo2} disabled={props.disabled} onClick={props.onReset}>{props.resetLabel}</ProductButton></Show>
      </span>
      </Show>
      <Show when={props.controlKind === 'switch'} fallback={content()}>
        <span class="dinkster-setting-switch-value">{content()}</span>
      </Show>
    </div>
    <Show when={props.error}><ProductFieldError id={`${controlId()}-error`}>{props.error}</ProductFieldError></Show>
  </div></ProductContextMenu>
}
