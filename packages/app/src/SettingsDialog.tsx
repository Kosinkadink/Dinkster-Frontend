/**
 * Ordinary settings use the registry's public type discriminator; automatic
 * fixes pair their policy with optional wire handling.
 *
 * The shell page host owns the tab and close action. The body swallows keys
 * while a keybinding capture is active or a nonempty search is cleared.
 * Controls that own Escape handle it before the body fallback.
 */
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack } from 'solid-js'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'
import FolderOpen from 'lucide-solid/icons/folder-open'
import { activeLocale, type MessageParams } from '@dinkster/core'
import type { DinksterConnection, PackSettings } from '@dinkster/client'
import type { AppCommand, CommandRegistry, KeybindingRegistry, SettingDefinition, SettingsRegistry } from './settings.js'
import { captureKeydown } from './settings.js'
import { automaticFixKinds, automaticFixLabel, automaticFixPreference, setAutomaticFixPreference, type AutomaticFixKind, type AutomaticFixPreference } from './automatic-fixes.js'
import { buildSettingsSearchIndex, querySettingsIndex, searchableSettingsDefinitions, settingsCategoryLabel, settingsCommandGroups, type SettingsSearchItem } from './settings-search.js'
import { useAppMessage } from './locale.js'
import { useSignal } from './solid-adapter.js'
import { productFieldIds } from './ProductForm.js'
import { ProductNumberInput } from './ProductNumberInput.js'
import { LibraryStorageSettings } from './LibraryStorageSettings.js'
import { MachineTrustSettings } from './MachineTrustSettings.js'
import { copyText, createPageLoad, retainedPageRead, invalidatePageReads, PageLoadError, ProductPageLoad, ProductButton, ProductShortcutBindings, ProductShortcutText, productShortcutKeys, ProductSwitch, ProductSelect, ProductTextInput, ProductSettingRow, ProductSettingsPage, ProductSettingsSection, ProductToast, ProductErrorBanner, ProductSearchText, productSearchMarks, type ProductSearchGroup } from '@dinkster/ui'
import { AgentPermissionsPanel, readAgentPermissions } from './AgentPermissionsPanel.js'
import { RuntimeSettingsPanel } from './RuntimeSettingsPanel.js'
import type { Backend } from './app-state.js'
import { failureMessage, pageLoadFailure } from './request-failure.js'
import { DinksterPackGroup, isDinksterPack, packDisplayName } from './pack-display.js'

export interface PackSettingsClient extends Pick<DinksterConnection, 'principalGeneration'> {
  fetchPackSettings(packId: string): Promise<PackSettings>
  updatePackSettings(
    packId: string,
    values: Readonly<Record<string, string | number | boolean>>,
  ): Promise<PackSettings>
}

interface PackSettingsLoad {
  readonly packId: string
  readonly client: PackSettingsClient
  readonly page: ReturnType<typeof createPageLoad<PackSettings>>
  readonly read: () => Promise<PackSettings>
}

function PackSettingsPage(props: {
  readonly client: PackSettingsClient
  readonly packs: () => readonly { readonly id: string; readonly displayName: string }[]
  readonly onCopyId: (id: string) => void
}) {
  const message = useAppMessage()
  const principal = createMemo(() => useSignal(props.client.principalGeneration))
  const load = createMemo(() => {
    const generation = principal()()
    const client = props.client
    const packs = props.packs()
    const read = retainedPageRead(client, JSON.stringify(['pack-settings', generation, packs]), async () => {
      const answers = await Promise.all(packs.map(async (pack) => {
        try { return { ...pack, settings: await client.fetchPackSettings(pack.id), error: undefined } }
        catch (cause) { return { ...pack, settings: undefined, error: pageLoadFailure(cause, message('settingsDialog.pack.loadFailed'), message('settingsDialog.pack.accessDenied')) } }
      }))
      if (answers.length > 0 && answers.every((pack) => pack.error && !pack.error.retryable))
        throw new PageLoadError(message('settingsDialog.pack.accessDenied'), false)
      return answers
    }, (answers) => answers.every((pack) => pack.settings !== undefined))
    return { page: createPageLoad<Awaited<ReturnType<typeof read>>>(), read, client }
  })
  createEffect(() => { const owner = load(); void owner.page.load(owner.read) })
  return <ProductPageLoad page={load().page} read={load().read} loadingLabel={message('settingsDialog.pack.loading')}>
    {() => {
      const packs = () => load().page.value() ?? []
      const firstParty = () => packs().filter((pack) => isDinksterPack(pack.id))
      const others = () => packs().filter((pack) => !isDinksterPack(pack.id))
      const section = (pack: ReturnType<typeof packs>[number]) => {
        const client = load().client
        const page = createPageLoad<PackSettings>(pack.settings)
        const read = async () => {
          try { return await client.fetchPackSettings(pack.id) }
          catch (cause) { throw pageLoadFailure(cause, message('settingsDialog.pack.loadFailed'), message('settingsDialog.pack.accessDenied')) }
        }
        if (pack.error) void page.load(async () => { throw pack.error })
        return <ProductSettingsSection title={packDisplayName(pack.id, pack.displayName)}>
          <PackSettingsPanel load={{ client, packId: pack.id, page, read }} onCopyId={props.onCopyId} />
        </ProductSettingsSection>
      }
      return <div class="dinkster-stack">
        <Show when={firstParty().length > 0}><DinksterPackGroup count={firstParty().length} open={others().length === 0}>
          <For each={firstParty()}>{section}</For>
        </DinksterPackGroup></Show>
        <For each={others()}>{section}</For>
      </div>
    }}
  </ProductPageLoad>
}

function PackSettingsPanel(props: {
  readonly load: PackSettingsLoad
  readonly onCopyId: (id: string) => void
}) {
  const message = useAppMessage()
  const [settings, setSettings] = createSignal<PackSettings>()
  const [error, setError] = createSignal<string>()
  const [saving, setSaving] = createSignal(false)
  let writes = Promise.resolve()
  let revision = 0
  let generation = 0
  let stored: PackSettings | undefined
  const load = () => props.load
  createEffect(() => {
    load()
    generation++
    writes = Promise.resolve()
    stored = undefined
    setSettings(undefined)
    setSaving(false)
    setError(undefined)
    onCleanup(() => { generation++ })
  })
  createEffect(() => {
    const answer = load().page.value()
    if (answer) { stored = answer; setSettings(answer) }
  })
  const update = async (name: string, value: string | number | boolean): Promise<void> => {
    const current = settings()
    if (current === undefined) return
    const owner = load()
    const active = generation
    invalidatePageReads(owner.client)
    const next = { ...current.values, [name]: value }
    const submitted = ++revision
    setSettings({ ...current, values: next })
    setSaving(true)
    setError(undefined)
    writes = writes.then(async () => {
      if (active !== generation) return
      try {
        const saved = await owner.client.updatePackSettings(owner.packId, next)
        if (active !== generation) return
        stored = saved
        if (submitted === revision) setSettings(stored)
      } catch (cause) {
        if (active === generation && submitted === revision) {
          setSettings(stored)
          setError(failureMessage(cause))
        }
      } finally {
        if (active === generation && submitted === revision) setSaving(false)
      }
    })
    await writes
  }
  return <ProductPageLoad page={load().page} read={load().read} loadingLabel={message('settingsDialog.pack.loading')}>
    <Show when={settings()}>{(loaded) => <div class="pack-settings" data-pack-id={load().packId}>
    <Show when={loaded().schema.required.length === 0}><p class="pack-settings-status">{message('settingsDialog.pack.empty')}</p></Show>
    <p class="pack-settings-status" aria-live="polite">{saving() ? message('settingsDialog.pack.saving') : ''}</p>
    <Show when={error()}>{(text) => <p class="pack-settings-error" role="alert">{text()}</p>}</Show>
    <For each={loaded().schema.required}>{(name) => {
      const field = loaded().schema.properties[name]!
      const controlId = `pack-setting-${load().packId}-${name}`
      const ids = productFieldIds(controlId)
      const value = () => settings()?.values[name] ?? field.default
      const describedBy = field.description === undefined ? undefined : ids.description
      const commitNumber = (raw: string): void => {
        const value = Number(raw)
        if (!Number.isFinite(value) || (field.type === 'integer' && !Number.isSafeInteger(value))) return
        void update(name, value)
      }
      return <div data-pack-setting-id={name}><ProductSettingRow id={name} controlId={controlId}
        label={field.title} description={field.description} modified={!Object.is(value(), field.default)}
        fullWidth={field.type === 'string' && field.enum === undefined}
        resetLabel={message('settingsDialog.action.reset')} menuLabel={message('settingsPage.actions', { name: field.title })}
        copyIdLabel={message('settingsPage.copySettingId')}
        onReset={() => { void update(name, field.default) }} onCopyId={() => props.onCopyId(name)}>
        <Show when={field.type === 'boolean'}>
          <ProductSwitch id={controlId} label={field.title} aria-describedby={describedBy} checked={value() as boolean} onChange={(next) => { void update(name, next) }} />
        </Show>
        <Show when={field.type === 'number' || field.type === 'integer'}>
          <ProductNumberInput id={controlId} ariaLabelledBy={ids.label} ariaDescribedBy={describedBy} value={value() as number} min={field.minimum} max={field.maximum} step={field.multipleOf} integer={field.type === 'integer'} onCommit={commitNumber} />
        </Show>
        <Show when={field.type === 'string' && field.enum !== undefined}>
          <ProductSelect id={controlId} aria-labelledby={ids.label} aria-describedby={describedBy} options={(field.enum ?? []).map((value) => ({ value, label: value }))} value={String(value())} onChange={(next) => { void update(name, next) }} />
        </Show>
        <Show when={field.type === 'string' && field.enum === undefined}>
          <ProductTextInput id={controlId} aria-labelledby={ids.label} aria-describedby={describedBy} value={String(value())} onChange={(event) => { void update(name, event.currentTarget.value) }} />
        </Show>
      </ProductSettingRow></div>
    }}</For>
  </div>}</Show></ProductPageLoad>
}

export const automaticFixGroups = [
  { id: 'lists', kinds: ['listGrows', 'listShrinks', 'listShrinksWithWires', 'itemOutsideList'] },
  { id: 'values', kinds: ['unresolvedAutomatic', 'numberOutsideLimits'] },
  { id: 'nodes', kinds: ['nodeReplacement', 'switchBranchRemoved', 'subgraphRowRemoved', 'boundaryFieldRemoved'] },
] as const

export function AutomaticFixField(props: {
  readonly kind: AutomaticFixKind
  readonly settings: SettingsRegistry
  readonly changed: () => void
  readonly markQuery?: string | undefined
  readonly onCopyId: (id: string) => void
}) {
  const message = useAppMessage()
  const id = `setting-${props.kind.setting}`
  const label = () => message(`automaticFixes.kind.${props.kind.id}`)
  const preference = () => { props.changed(); return automaticFixPreference(props.settings, props.kind) }
  const asks = () => preference().startsWith('ask')
  const removesWire = () => preference().endsWith('remove-wire')
  const modified = () => preference() !== 'apply'
  const reset = () => props.settings.reset(props.kind.setting)
  const commit = (ask: boolean, remove: boolean) => setAutomaticFixPreference(props.settings, props.kind,
    `${ask ? 'ask' : 'apply'}${remove ? '-remove-wire' : ''}` as AutomaticFixPreference)
  const policy = () => <ProductSelect id={id} aria-label={label()}
    value={asks() ? 'ask' : 'apply'} options={[
      { value: 'apply', label: message('automaticFixes.apply') },
      { value: 'ask', label: message('automaticFixes.ask') },
    ]} onChange={(value) => commit(value === 'ask', removesWire())} />
  const wire = () => <ProductSelect id={`${id}-wire`} aria-label={message(`automaticFixes.wire.${props.kind.id}`)}
    value={removesWire() ? 'remove' : 'keep'} options={[
      { value: 'keep', label: message('automaticFixes.keepWire') },
      { value: 'remove', label: message('automaticFixes.removeWire') },
    ]} onChange={(value) => commit(asks(), value === 'remove')} />
  return <>
    <ProductSettingRow id={props.kind.setting} controlId={id} label={label()} markQuery={props.markQuery}
      description={automaticFixLabel(props.kind.id, removesWire(), message)} modified={modified()}
      resetLabel={message('settingsDialog.action.reset')} menuLabel={message('settingsPage.actions', { name: label() })}
      copyIdLabel={message('settingsPage.copySettingId')} onReset={reset} onCopyId={() => props.onCopyId(props.kind.setting)}>
      {policy()}
    </ProductSettingRow>
    <Show when={props.kind.wire}><ProductSettingRow id={`${props.kind.setting}-wire`} controlId={`${id}-wire`}
      label={message(`automaticFixes.wire.${props.kind.id}`)} modified={false}
      resetLabel={message('settingsDialog.action.reset')} menuLabel={message('settingsPage.actions', { name: label() })}
      copyIdLabel={message('settingsPage.copySettingId')} onReset={reset} onCopyId={() => props.onCopyId(props.kind.setting)}>
      {wire()}
    </ProductSettingRow></Show>
  </>
}

function SettingField(props: {
  readonly definition: SettingDefinition
  readonly settings: SettingsRegistry
  readonly changed: () => void
  readonly locale: () => void
  readonly markQuery?: string | undefined
  readonly onCopyId: (id: string) => void
}) {
  const messageText = useAppMessage()
  const definition = props.definition
  const controlId = `setting-${definition.id}`
  const ids = productFieldIds(controlId)
  const [validation, setValidation] = createSignal<{ readonly key: string; readonly params?: MessageParams }>()
  const validationMessage = () => {
    const current = validation()
    return current === undefined ? undefined : messageText(current.key, current.params)
  }
  const [stringDraft, setStringDraft] = createSignal<string>()
  const name = () => { props.locale(); return definition.name }
  const description = () => {
    props.locale(); props.changed()
    return definition.id === 'canvas.detailMode' && props.settings.get(definition.id) !== 'automatic' ? undefined : definition.description
  }
  const options = () => { props.locale(); return definition.options ?? [] }
  const describedBy = () => [description() === undefined ? undefined : ids.description, validation() === undefined ? undefined : `${controlId}-error`].filter(Boolean).join(' ') || undefined
  const value = () => { props.changed(); return props.settings.get(definition.id) }
  const modified = () => !Object.is(value(), definition.defaultValue)
  const visible = () => { props.changed(); return definition.id !== 'canvas.detailMinPercent' || props.settings.get('canvas.detailMode') !== 'automatic' }
  const setValue = (next: unknown): void => {
    setValidation(undefined)
    props.settings.set(definition.id, next)
  }
  const commitNumber = (raw: string): void => {
    const number = Number(raw)
    if (raw.trim() === '' || !Number.isFinite(number)) {
      setValidation({ key: 'settingsDialog.validation.finiteNumber' })
      return
    }
    if (definition.min !== undefined && number < definition.min) {
      setValidation({ key: 'settingsDialog.validation.minimum', params: { minimum: definition.min } })
      return
    }
    if (definition.max !== undefined && number > definition.max) {
      setValidation({ key: 'settingsDialog.validation.maximum', params: { maximum: definition.max } })
      return
    }
    setValue(number)
  }
  const resetValue = (): void => {
    setValidation(undefined)
    setStringDraft(undefined)
    props.settings.reset(definition.id)
  }
  const control = () => <>
      <Show when={definition.type === 'boolean'}><ProductSwitch id={controlId} label={name()} aria-describedby={describedBy()} checked={value() as boolean} onChange={setValue} /></Show>
      <Show when={definition.type === 'number'}><ProductNumberInput id={controlId} ariaLabel={name()} ariaLabelledBy={ids.label} ariaDescribedBy={describedBy()} ariaInvalid={validation() !== undefined} value={String(value())} min={definition.min} max={definition.max} step={definition.step} unit={definition.id === 'tooltips.delayMs' ? 'ms' : ['shell.layout.left.width', 'shell.layout.right.width', 'shell.layout.bottom.height'].includes(definition.id) ? 'px' : undefined} onCommit={commitNumber} onRevert={() => setValidation(undefined)} /></Show>
      <Show when={definition.type === 'string'}><ProductTextInput
        id={controlId}
        aria-labelledby={ids.label}
        aria-describedby={describedBy()}
        aria-invalid={validation() !== undefined ? 'true' : undefined}
        value={stringDraft() ?? String(value())}
        onInput={(event) => setStringDraft(event.currentTarget.value)}
        onChange={(event) => { setValue(event.currentTarget.value); setStringDraft(undefined) }}
        onBlur={() => setStringDraft(undefined)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || stringDraft() === undefined) return
          event.preventDefault()
          event.stopPropagation()
          setValidation(undefined)
          setStringDraft(undefined)
        }}
      /></Show>
      <Show when={definition.type === 'combo'}><ProductSelect id={controlId} aria-labelledby={ids.label} aria-describedby={describedBy()} options={options()} value={String(value())} onChange={setValue} /></Show>
    </>
  return <Show when={visible()}><ProductSettingRow id={definition.id} controlId={controlId} label={name()} markQuery={props.markQuery}
      description={description() === undefined ? undefined : <For each={description()!.split(/(`[^`]+`)/gu)}>{(part) => part.startsWith('`') ? <ProductShortcutText text={part} /> : <ProductSearchText text={part} query={props.markQuery ?? ''} />}</For>}
      error={validationMessage()} fullWidth={definition.type === 'string'} modified={modified()}
      resetLabel={messageText('settingsDialog.action.reset')} menuLabel={messageText('settingsPage.actions', { name: name() })}
      copyIdLabel={messageText('settingsPage.copySettingId')}
      onReset={resetValue} onCopyId={() => props.onCopyId(definition.id)}>{control()}</ProductSettingRow></Show>
}

export interface SettingsViewState {
  readonly group: string
  readonly query: string
}

function EngineSettingsPage(props: {
  readonly backends: readonly Pick<Backend, 'label' | 'connection'>[]
  readonly onCopyId: (id: string) => void
}) {
  const message = useAppMessage()
  const principals = createMemo(() => props.backends.map((backend) => useSignal(backend.connection.principalGeneration)))
  const load = createMemo(() => {
    const backends = props.backends
    const readers = backends.map((backend, index) => {
      const read = retainedPageRead(backend.connection, JSON.stringify(['engine-settings', principals()[index]!()]), async () => {
        const [runtime, permissions] = await Promise.allSettled([
          backend.connection.fetchRuntimeSettings(), readAgentPermissions(backend.connection),
        ])
        return { runtime, permissions }
      }, (answer) => answer.runtime.status === 'fulfilled' && answer.permissions.status === 'fulfilled')
      return { page: createPageLoad<Awaited<ReturnType<typeof read>>>(), read }
    })
    const fresh = Promise.all(readers.map(async ({ page, read }) => { await page.load(read); return page.value()! }))
    const known = untrack(() => readers.every(({ page }) => page.value() !== undefined) ? readers.map(({ page }) => page.value()!) : undefined)
    const read = () => fresh
    return { backends, page: createPageLoad<Awaited<typeof fresh>>(known), read }
  })
  createEffect(() => { const current = load(); void current.page.load(current.read) })
  return <Show when={load()} keyed>{(current) => <Show when={current.page.value()} fallback={<ProductPageLoad page={current.page} read={current.read} loadingLabel={message('runtimeSettings.engine.loading')}>{null}</ProductPageLoad>}>
    <For each={current.backends}>{(backend, index) => {
      const { runtime, permissions } = current.page.value()![index()]!
      return <>
      <RuntimeSettingsPanel connection={backend.connection} backendLabel={backend.label}
        categories={(category) => !['memory-budgets', 'memory-headroom', 'aimdo-policy'].includes(category)} alwaysOpen settingsPage onCopyId={props.onCopyId}
        initialValue={runtime.status === 'fulfilled' ? runtime.value : undefined}
        initialRead={async () => { const answer = (await current.read())[index()]!.runtime; if (answer.status === 'rejected') throw answer.reason; return answer.value }} />
      <AgentPermissionsPanel connection={backend.connection} backendLabel={backend.label}
        initialValue={permissions.status === 'fulfilled' ? permissions.value : undefined}
        initialRead={async () => { const answer = (await current.read())[index()]!.permissions; if (answer.status === 'rejected') throw answer.reason; return answer.value }} />
    </>}}</For>
  </Show>}</Show>
}

export function SettingsDialog(props: {
  readonly autofocusSearch?: boolean | undefined
  readonly onClose?: () => void
  readonly initialView?: SettingsViewState | undefined
  readonly onViewChange?: (view: SettingsViewState) => void
  readonly settings: SettingsRegistry
  readonly commands: CommandRegistry
  readonly keybindings: KeybindingRegistry
  readonly request?: { readonly category: string; readonly id: string } | undefined
  readonly onRequestConsumed?: () => void
  readonly backends?: readonly Pick<Backend, 'protocol' | 'label' | 'connection'>[]
  readonly onOpenStorage?: () => void
  readonly accountMachinesUrl?: string | undefined
  readonly storageConnection?: Pick<DinksterConnection, 'fetchLibraryStorage' | 'updateLibraryStorageLimit' | 'clearLibraryStorage' | 'fetchModelSettings' | 'updateModelSettings' | 'principalGeneration'> | undefined
  readonly packSettings?: {
    readonly client: PackSettingsClient
    readonly packs: () => readonly { readonly id: string; readonly displayName: string }[]
  } | undefined
  readonly machines?: {
    readonly connection: Pick<DinksterConnection, 'fetchMachines' | 'setMachineTrust' | 'stopMachineTrust' | 'principalGeneration'>
    readonly onTrusted: (machine: string) => void
  } | undefined
}) {
  const message = useAppMessage()
  let root!: HTMLDivElement
  let searchInput!: HTMLInputElement
  const changed = useSignal(props.settings.changed)
  const locale = useSignal(activeLocale)
  const [query, setQuery] = createSignal(props.initialView?.query ?? '')
  const definitions = () => { changed(); return searchableSettingsDefinitions(props.settings.list()) }
  const shortcutCommands = createMemo(() => (changed(), props.commands.list()), undefined, {
    equals: (previous, next) => previous.length === next.length && previous.every((command, index) => command === next[index]),
  })
  const shortcutGroups = createMemo(() => settingsCommandGroups(shortcutCommands()))
  const layoutIds = new Set(['shell.layout.left.width', 'shell.layout.right.width', 'shell.layout.bottom.height', 'shell.dock.layout', 'editor.splitLayout'])
  const groupLabel = (id: string) => id === 'automaticFixes' ? message('settingsDialog.category.automaticFixes') : message(`settingsPage.group.${id}`)
  const groups = () => ['general', 'canvas', 'automaticFixes', 'runs', 'shortcuts', 'storage', 'packs', 'engine', 'machines', 'experimental', 'advanced']
    .filter((id) => {
      if (id === 'general') return true
      if (id === 'engine') return (props.backends?.length ?? 0) > 0
      if (id === 'storage') return props.storageConnection !== undefined
      if (id === 'machines') return props.machines !== undefined
      if (id === 'shortcuts') return shortcutCommands().length > 0
      if (id === 'packs' && props.packSettings !== undefined) return true
      return definitions().some((definition) => location(definition).group === id)
    }).map((id) => ({ id, label: groupLabel(id) }))
  const location = (definition: SettingDefinition): { group: string; section: string } => {
    const id = definition.id
    const kind = automaticFixKinds.find((kind) => kind.setting === id)
    if (kind) return { group: 'automaticFixes', section: automaticFixGroups.find((group) => (group.kinds as readonly string[]).includes(kind.id))!.id }
    if (id.startsWith('canvas.')) return { group: 'canvas', section: id.startsWith('canvas.minimap.') ? 'minimap' : 'view' }
    if (id.startsWith('execution.')) return { group: 'runs', section: 'previews' }
    if (id.startsWith('features.')) return { group: 'experimental', section: 'features' }
    if (id === 'dinkster.locale') return { group: 'general', section: 'appearance' }
    if (id.startsWith('shell.') || id === 'tooltips.delayMs') return { group: 'general', section: 'workspace' }
    if (id === 'diagnostics.frameRate') return { group: 'advanced', section: 'diagnostics' }
    if (id === 'search.registryUrl' || id === 'templates.registryUrl') return { group: 'advanced', section: 'registries' }
    return { group: 'packs', section: props.settings.categoryOf(definition) }
  }
  const sectionLabel = (group: string, section: string) => {
    if (group === 'automaticFixes') return message(`automaticFixes.group.${section}`)
    if (group === 'packs') return settingsCategoryLabel(section, message)
    if (group === 'shortcuts') {
      const key = `settingsPage.commands.${section}`
      const label = message(key)
      return label === key ? settingsCategoryLabel(section, message) : label
    }
    return message(`settingsPage.section.${section}`)
  }
  const [group, setGroup] = createSignal(props.initialView?.group ?? 'general')
  createEffect(() => {
    if (!groups().some((entry) => entry.id === group())) setGroup(groups()[0]?.id ?? 'general')
  })
  createEffect(() => props.onViewChange?.({ group: group(), query: query() }))
  const [current, setCurrent] = createSignal('')
  const [focusMachine, setFocusMachine] = createSignal<string>()
  const [capture, setCapture] = createSignal<{ readonly command: string; readonly index: number; readonly pending: string }>()
  const [toast, setToast] = createSignal<{ message: string }>()
  const [copyError, setCopyError] = createSignal('')
  const copyId = async (id: string) => {
    try {
      await copyText(id)
      setCopyError('')
      setToast({ message: message('settingsPage.copiedId', { id }) })
    } catch { setCopyError(message('settingsPage.copyFailed')) }
  }
  const focus = (id: string) => queueMicrotask(() => {
    const control = root.querySelector<HTMLElement>([id === 'shell.dock.layout' || id === 'editor.splitLayout' ? 'settings-reset-layout' : `setting-${id}`, `keybinding-${id}`, id].map((candidate) => `#${CSS.escape(candidate)}`).join(', '))
    control?.focus()
    control?.scrollIntoView?.({ block: 'nearest' })
  })
  createEffect(() => {
    const request = props.request
    if (!request) return
    setQuery('')
    setCapture(undefined)
    const definition = request.category === 'machines' ? undefined : definitions().find((entry) => entry.id === request.id)
    setGroup(definition ? location(definition).group : request.category === 'keybindings' ? 'shortcuts' : request.category.startsWith('backend:') ? 'engine' : request.category.startsWith('pack:') ? 'packs' : request.category)
    if (request.category === 'machines') setFocusMachine(request.id)
    else focus(request.id)
    queueMicrotask(() => {
      if (props.request !== request) return
      props.onRequestConsumed?.()
    })
  })
  const searching = () => query().trim() !== ''
  const sameIndex = (previous: readonly SettingsSearchItem[], next: readonly SettingsSearchItem[]): boolean =>
    previous.length === next.length && previous.every((item, at) => {
      const candidate = next[at]
      return candidate !== undefined && item.source === candidate.source
        && item.name === candidate.name
        && item.keywords.length === candidate.keywords.length
        && item.keywords.every((keyword, index) => keyword === candidate.keywords[index])
        && (item.source === 'setting' ? item.definition === candidate.definition : item.command === candidate.command)
    })
  const index = createMemo(
    () => {
      locale()
      return buildSettingsSearchIndex(definitions(), (d) => props.settings.categoryOf(d), props.commands.list()).map((item) => {
        const place = item.source === 'setting' ? location(item.definition) : { group: 'shortcuts', section: item.id.split('.')[0]! }
        return { ...item, keywords: [...item.keywords, groupLabel(place.group), sectionLabel(place.group, place.section)] }
      })
    },
    undefined,
    { equals: sameIndex },
  )
  const automaticDetails = createMemo(() => { changed(); return definitions().some((definition) => definition.id === 'canvas.detailMode') && props.settings.get('canvas.detailMode') === 'automatic' })
  const matches = createMemo(() => querySettingsIndex(index(), query()).flatMap((entry) => entry.matches).filter((match) => {
    if (match.id === 'canvas.detailMinPercent' && automaticDetails()) return false
    const place = match.source === 'setting' ? location(match.definition) : { group: 'shortcuts', section: match.id.split('.')[0]! }
    const section = `${groupLabel(place.group)} - ${sectionLabel(place.group, place.section)}`
    const description = match.source === 'setting' ? match.definition.description ?? '' : ''
    return [match.name, description, section, match.id].some((text) => productSearchMarks(text, query()).length > 0)
  }))
  const visible = () => group() === 'automaticFixes'
    ? automaticFixGroups.flatMap((group) => group.kinds.flatMap((id) => definitions().filter((d) => automaticFixKinds.find((kind) => kind.id === id)?.setting === d.id)))
    : definitions().filter((d) => location(d).group === group() && d.id !== 'editor.splitLayout')
  const sections = () => [...new Set(visible().map((d) => location(d).section))]
  const conflicts = () => { changed(); return props.keybindings.conflicts() }
  const selectGroup = (next: string): void => {
    setQuery('')
    setCapture(undefined)
    setGroup(next)
  }
  const clearSearch = (): void => {
    setQuery('')
    searchInput.focus()
  }
  const closeSearch = (): void => {
    if (searching()) clearSearch()
    else props.onClose?.()
  }
  const settingRow = (d: SettingDefinition, markQuery?: string) => {
    const kind = automaticFixKinds.find((kind) => kind.setting === d.id)
    return kind ? <AutomaticFixField kind={kind} settings={props.settings} changed={changed} markQuery={markQuery} onCopyId={(id) => { void copyId(id) }} />
      : <SettingField definition={d} settings={props.settings} changed={changed} locale={locale} markQuery={markQuery} onCopyId={(id) => { void copyId(id) }} />
  }
  const keybindingRow = (command: AppCommand, markQuery?: string) => {
    const controlId = `keybinding-${command.id}`
    const commandLabel = () => { locale(); return command.label }
    const combos = () => { changed(); return props.keybindings.combos(command.id) }
    const conflictMessage = () => {
      const warnings = combos().flatMap((combo) => {
        const ids = (conflicts().get(combo) ?? []).filter((id) => id !== command.id)
        return ids.length === 0 ? [] : [message(combos().length === 1 ? 'settingsDialog.keybinding.conflict' : 'settingsDialog.keybinding.comboConflict', {
          shortcut: productShortcutKeys(combo).join('+'), commands: ids.map((id) => props.commands.get(id)?.label ?? id).join(', '),
        })]
      })
      return warnings.length ? warnings.join(' ') : undefined
    }
    const modified = () => JSON.stringify(combos()) !== JSON.stringify(props.keybindings.defaultCombos(command.id))
    const control = () => <ProductShortcutBindings
        id={controlId}
        commandId={command.id}
        shortcutLabel={(shortcut) => message('settingsDialog.keybinding.shortcutAria', { name: commandLabel(), shortcut })}
        describedBy={conflictMessage() ? `${controlId}-warning` : undefined}
        combos={combos()} recordingIndex={capture()?.command === command.id ? capture()?.index : undefined} pendingKeys={capture()?.pending}
        noneLabel={message('settingsPage.noneShortcut')} recordingLabel={message('settingsPage.pressKeys')} cancelLabel={message('settingsPage.escapeCancels')}
        addLabel={message('settingsPage.addShortcut')} removeLabel={message('settingsPage.removeShortcut')}
        copyIdLabel={message('settingsPage.copyCommandId')} onCopyId={() => { void copyId(command.id) }}
        onRecord={(index) => setCapture({ command: command.id, index, pending: '' })}
        onRemove={(index) => { setCapture(undefined); props.keybindings.set(command.id, combos().filter((_, at) => at !== index)) }}
      />
    const menuItems = () => [
      { label: message('settingsPage.addShortcut'), onSelect: () => setCapture({ command: command.id, index: combos().length, pending: '' }) },
      ...combos().map((combo, index) => ({ label: combos().length === 1 ? message('settingsPage.removeShortcut') : message('settingsPage.removeKeys', { shortcut: productShortcutKeys(combo).join('+') }), intent: 'remove' as const,
        onSelect: () => { setCapture(undefined); props.keybindings.set(command.id, combos().filter((_, at) => at !== index)) } })),
      { label: message('settingsPage.copyCommandId'), description: command.id, onSelect: () => { void copyId(command.id) } },
    ]
    return <div data-command-id={command.id}>
      <ProductSettingRow id={command.id} controlId={controlId} label={commandLabel()} markQuery={markQuery} modified={modified()} warning={conflictMessage()}
        resetLabel={message('settingsDialog.action.reset')} menuLabel={message('settingsPage.actions', { name: commandLabel() })} copyIdLabel={message('settingsPage.copyCommandId')}
        menuItems={menuItems()}
        onReset={() => { setCapture(undefined); props.keybindings.reset(command.id) }} onCopyId={() => { void copyId(command.id) }}>{control()}</ProductSettingRow>
    </div>
  }
  const searchGroups = createMemo<readonly ProductSearchGroup[]>(() => {
    if (!searching()) return []
    const groups = new Map<string, { key: string; label: string; rows: ProductSearchGroup['rows'][number][] }>()
    for (const match of matches()) {
      const place = match.source === 'setting' ? location(match.definition) : { group: 'shortcuts', section: match.id.split('.')[0]! }
      const key = `${place.group}:${place.section}`
      let section = groups.get(key)
      if (!section) {
        section = { key, label: `${groupLabel(place.group)} - ${sectionLabel(place.group, place.section)}`, rows: [] }
        groups.set(key, section)
      }
      section.rows.push({ key: `${match.source}:${match.id}`, title: match.name,
        control: match.source === 'setting' ? settingRow(match.definition, query()) : keybindingRow(match.command, query()),
      })
    }
    return [...groups.values()]
  })
  const activate = (key: string) => {
    const match = matches().find((entry) => `${entry.source}:${entry.id}` === key)
    if (!match) return
    if (match.source === 'setting' && match.definition.type === 'boolean' && !automaticFixKinds.some((kind) => kind.setting === match.id)) props.settings.set(match.id, !props.settings.get<boolean>(match.id))
    else {
      selectGroup(match.source === 'setting' ? location(match.definition).group : 'shortcuts')
      focus(match.id)
    }
  }

  onMount(() => {
    const record = (e: KeyboardEvent) => {
      const activeCapture = capture()
      if (activeCapture) {
        e.preventDefault(); e.stopPropagation()
        const result = captureKeydown(e)
        if (result.kind === 'pending') setCapture({ ...activeCapture, pending: result.combo })
        else if (result.kind === 'cancel') setCapture(undefined)
        else {
          const next = [...props.keybindings.combos(activeCapture.command)]
          setCapture(undefined)
          if (!next.some((combo, index) => combo === result.combo && index !== activeCapture.index)) {
            next[activeCapture.index] = result.combo
            props.keybindings.set(activeCapture.command, next)
          }
        }
        return
      }
    }
    root.addEventListener('keydown', record, true)
    onCleanup(() => root.removeEventListener('keydown', record, true))
  })
  return (
    <div class="dinkster-settings-host" ref={root} onKeyDown={(e) => {
      if (e.key === 'Escape' && !e.defaultPrevented && searching()) { e.preventDefault(); e.stopPropagation(); clearSearch() }
    }}>
      <Show when={copyError()}><ProductErrorBanner onDismiss={() => setCopyError('')}>{copyError()}</ProductErrorBanner></Show>
      <ProductSettingsPage title={message('settingsDialog.search.regionAria')} groupsLabel={message('settingsDialog.category.regionAria')} groups={groups()} group={group()} onGroup={selectGroup}
        search={{ autofocus: props.autofocusSearch === true, label: message('settingsDialog.search.label'), placeholder: message('settingsDialog.search.placeholder'), get query() { return query() }, onQuery: (next) => { setQuery(next); setCurrent(''); setCapture(undefined) }, get groups() { return searchGroups() }, get current() { return current() }, onCurrent: setCurrent, onActivate: activate, onClose: closeSearch, inputRef: (input) => { searchInput = input }, empty: { title: message('settingsDialog.search.emptyTitle'), detail: message('settingsDialog.search.emptyBody') } }}>
        <For each={sections()}>{(section) => <ProductSettingsSection title={sectionLabel(group(), section)}>
          <For each={visible().filter((d) => location(d).section === section)}>{(d) => settingRow(d)}</For>
          <Show when={group() === 'general' && section === 'workspace' && props.settings.list().some((d) => layoutIds.has(d.id))}><div class="dinkster-setting-row"><div class="dinkster-setting-copy"><label for="settings-reset-layout">{message('settingsPage.panelLayout')}</label></div><div class="dinkster-setting-control"><ProductButton icon={RotateCcw} id="settings-reset-layout" onClick={() => { for (const d of props.settings.list()) if (layoutIds.has(d.id)) props.settings.reset(d.id) }}>{message('settingsPage.resetLayout')}</ProductButton></div></div></Show>
        </ProductSettingsSection>}</For>
        <Show when={group() === 'shortcuts'}><For each={shortcutGroups()}>{(area) => <ProductSettingsSection title={sectionLabel('shortcuts', area.id)}><For each={area.commands}>{(command) => keybindingRow(command)}</For></ProductSettingsSection>}</For></Show>
        <Show when={group() === 'storage'}>
          <Show when={props.onOpenStorage}><p class="dinkster-settings-note">{message('storageSettings.mounts')} <ProductButton density="panel" icon={FolderOpen} onClick={() => props.onOpenStorage?.()}>{message('storageSettings.openStorage')}</ProductButton></p></Show>
          <Show when={props.storageConnection} keyed>{(connection) => <LibraryStorageSettings connection={connection} onCopyId={(id) => { void copyId(id) }} />}</Show>
        </Show>
        <Show when={group() === 'packs' && props.packSettings}>{(packSettings) => <PackSettingsPage client={packSettings().client} packs={packSettings().packs} onCopyId={(id) => { void copyId(id) }} />}</Show>
        <Show when={group() === 'engine'}><EngineSettingsPage backends={props.backends ?? []} onCopyId={(id) => { void copyId(id) }} /></Show>
        <Show when={group() === 'machines' ? props.machines?.connection : undefined} keyed>{(connection) => <MachineTrustSettings connection={connection}
          accountMachinesUrl={props.accountMachinesUrl}
          focusMachine={focusMachine()} onFocused={() => setFocusMachine(undefined)} onTrusted={(machine) => props.machines?.onTrusted(machine)}
          onCopyId={(id) => { void copyId(id) }} />}</Show>
      </ProductSettingsPage>
      <ProductToast notification={toast()} onDismiss={() => setToast(undefined)} />
    </div>
  )
}
