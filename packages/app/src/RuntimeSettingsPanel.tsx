import { createEffect, createMemo, createSignal, createUniqueId, For, Index, onCleanup, onMount, Show } from 'solid-js'
import LockKeyhole from 'lucide-solid/icons/lock-keyhole'
import Trash2 from 'lucide-solid/icons/trash-2'
import Plus from 'lucide-solid/icons/plus'
import Check from 'lucide-solid/icons/check'
import { createPageLoad, retainedPageValue, ProductByteSizeInput, ProductConfirmationDialog, ProductPageLoad, ProductPageRefreshProblem, ProductIcon, ProductSelect as SharedProductSelect, ProductSettingsSection, ProductSettingRow, ProductSwitch, ProductButton as SharedButton } from '@dinkster/ui'
import { formatByteSize } from '@dinkster/core'
import { DOT, FP16, BF16, FP32 } from '@dinkster/core/display-tokens'
import HardDrive from 'lucide-solid/icons/hard-drive'
import { dataRead, dataChanged } from './data-invalidation.js'
import {
  createSerialMutation,
  type DinksterConnection,
  type RuntimeSettingSection,
  type RuntimeSettings,
} from '@dinkster/client'
import { ProductTextInput } from './ProductControls.js'
import { ProductNumberInput } from '@dinkster/ui'
import { useAppMessage } from './locale.js'
import { failureReason, pageLoadFailure } from './request-failure.js'
import { useSignal } from './solid-adapter.js'
import { runtimeSettingsRead } from './engine-reads.js'
import Pencil from 'lucide-solid/icons/pencil'
import X from 'lucide-solid/icons/x'

type SettingsConnection = { readonly api: { readonly runtimeSettings: Pick<DinksterConnection['api']['runtimeSettings'], 'settings' | 'update' | 'clear'> } } & Partial<Pick<DinksterConnection, 'principalGeneration'>>

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}

const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  'memory-budgets': 'runtimeSettings.category.memoryBudgets',
  'memory-headroom': 'runtimeSettings.category.memoryHeadroom',
  'aimdo-policy': 'runtimeSettings.category.aimdoPolicy',
  'dtype-policy': 'runtimeSettings.category.dtypePolicy',
  'fp8-matmul': 'runtimeSettings.category.fp8Matmul',
  'worker-comfy-args': 'runtimeSettings.category.workerComfyArgs',
  jobs: 'runtimeSettings.category.jobs',
  logging: 'runtimeSettings.category.logging',
}

const sameValue = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right)

interface LoggingRow { readonly id: number; readonly name: string; readonly level: string }
let loggingRowId = 0
interface ComfyArgRow { readonly id: number; readonly value: string }
let comfyArgRowId = 0

function EngineSettingRows(props: {
  readonly category: string
  readonly section: RuntimeSettingSection
  readonly editable: boolean
  readonly connection: SettingsConnection
  readonly onSaveStart: () => () => void
  readonly onSaved: (section: RuntimeSettingSection) => void
  readonly onCopyId: (id: string) => void
}) {
  const message = useAppMessage()
  const [value, setValue] = createSignal<unknown>(props.section.value)
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal<{ id: string; text: string }>()
  const [editing, setEditing] = createSignal(false)
  const [argumentsDraft, setArgumentsDraft] = createSignal<readonly ComfyArgRow[]>([])
  const [loggersDraft, setLoggersDraft] = createSignal<readonly LoggingRow[]>([])
  let live = true
  const mutation = createSerialMutation()
  let revision = 0
  let stored = props.section
  onCleanup(() => { live = false })
  createEffect(() => {
    const section = props.section
    if (!saving()) { stored = section; setValue(() => section.value) }
  })
  const save = async (id: string, next: unknown, clear = false, field?: string): Promise<boolean> => {
    if (!props.editable) return false
    setError(undefined)
    if (!clear && !saving() && sameValue(next, value())) return true
    const submitted = ++revision
    const finishSave = props.onSaveStart()
    setSaving(true)
    setValue(() => next)
    let saved = false
    await mutation.run(async () => {
      if (!live) return
      try {
        stored = clear
          ? await props.connection.api.runtimeSettings.clear(props.category, field)
          : await props.connection.api.runtimeSettings.update(props.category, next)
        if (live && submitted === revision) {
          props.onSaved(stored)
          saved = true
        }
      } catch (cause) {
        if (live && submitted === revision) {
          props.onSaved(stored)
          setError({ id, text: failureReason(cause) ?? message('request.settingsSaveFailed') })
        }
      } finally {
        if (live && submitted === revision) setSaving(false)
      }
    })
    finishSave()
    return saved
  }
  const beginList = (): void => {
    setArgumentsDraft((Array.isArray(value()) ? value() as unknown[] : []).filter((item): item is string => typeof item === 'string').map((item) => ({ id: ++comfyArgRowId, value: item })))
    setLoggersDraft(Object.entries(asRecord(asRecord(value())['overrides'])).map(([name, level]) => ({ id: ++loggingRowId, name, level: String(level) })))
    setEditing(true)
  }
  const definitions: readonly { readonly part: string; readonly label: string; readonly kind: string; readonly empty?: string }[] = props.category === 'dtype-policy'
    ? [
        { part: 'diffusion', label: 'runtimeSettings.page.diffusion', kind: 'precision' },
        { part: 'textEncoder', label: 'runtimeSettings.page.textEncoder', kind: 'precision' },
        { part: 'vae', label: 'runtimeSettings.page.vae', kind: 'precision' },
      ]
    : props.category === 'execution-cache-ram'
      ? [
          { part: 'activeHeadroomBytes', label: 'resources.dropRunningBelow', kind: 'size', empty: 'runtimeSettings.page.auto' },
          { part: 'inactiveHeadroomBytes', label: 'resources.dropIdleBelow', kind: 'size', empty: 'runtimeSettings.page.auto' },
          { part: 'capBytes', label: 'resources.cacheLimit', kind: 'size', empty: 'resources.noLimit' },
        ]
    : props.category === 'execution-cache-disk'
      ? [{ part: 'enabled', label: 'resources.diskCache', kind: 'switch' }, { part: 'budgetBytes', label: 'runtimeSettings.cache.diskLimit', kind: 'size' }]
    : props.category === 'logging'
      ? [{ part: 'level', label: 'runtimeSettings.logging.defaultLogLevel', kind: 'level' }, { part: 'overrides', label: 'runtimeSettings.page.loggerOverrides', kind: 'list' }]
      : [{ part: '', label: props.category === 'fp8-matmul' ? 'runtimeSettings.fp8.native' : props.category === 'jobs' ? 'runtimeSettings.jobs.maximumRunning' : props.category === 'worker-comfy-args' ? 'runtimeSettings.category.workerComfyArgs' : CATEGORY_LABELS[props.category] ?? props.category,
          kind: props.category === 'fp8-matmul' ? 'switch' : props.category === 'jobs' ? 'number' : props.category === 'worker-comfy-args' ? 'list' : 'locked' }]
  const prefix = createUniqueId()
  return <For each={definitions}>{(definition) => {
    const id = [props.category, ...(definition.part ? [definition.part] : [])].join(DOT)
    const controlId = `${prefix}-${id}`
    const current = (): unknown => props.category === 'jobs' ? asRecord(value())['maxRunningJobs'] : definition.part ? asRecord(value())[definition.part] : value()
    const defaultValue = (): unknown => props.category === 'jobs' ? asRecord(props.section.default)['maxRunningJobs'] : definition.part ? asRecord(props.section.default)[definition.part] : props.section.default
    const modified = (): boolean => defaultValue() !== undefined && !sameValue(current(), defaultValue())
    const next = (item: unknown): unknown => props.category === 'jobs' ? { ...asRecord(value()), maxRunningJobs: item } : definition.part ? { ...asRecord(value()), [definition.part]: item } : item
    const count = (): number => Array.isArray(current()) ? (current() as unknown[]).length : Object.keys(asRecord(current())).length
    const optionLabel = (item: string): string => definition.kind === 'precision'
      ? ({ auto: message('runtimeSettings.dtype.auto'), float16: FP16, bfloat16: BF16, float32: FP32 }[item] ?? item)
      : ['debug', 'info', 'warning', 'error', 'critical'].includes(item) ? message(`runtimeSettings.logging.${item}`) : item
    const shown = (): string => definition.kind === 'size' ? typeof current() === 'number' ? formatByteSize(current() as number) : message(definition.empty ?? 'runtimeSettings.page.unavailable')
      : definition.kind === 'list' ? count() === 0 ? message('settingsPage.noneShortcut') : message(count() === 1 ? 'runtimeSettings.page.oneItem' : 'runtimeSettings.page.itemCount', { count: count() })
      : definition.kind === 'precision' || definition.kind === 'level' ? optionLabel(String(current()))
      : typeof current() === 'boolean' ? message(current() ? 'runtimeSettings.page.on' : 'runtimeSettings.page.off') : typeof current() === 'string' || typeof current() === 'number' ? String(current()) : JSON.stringify(current()) ?? message('runtimeSettings.page.unavailable')
    const description = (): string => props.section.source === 'runtime' && (!props.section.persistence.available || !props.section.persistence.persisted) ? message('runtimeSettings.page.memoryOnly') : ''
    // Turning the disk cache off deletes what it wrote, so it asks first.
    const [confirmOff, setConfirmOff] = createSignal<() => void>()
    const confirmed = (item: unknown, apply: () => void): void => {
      if (props.category === 'execution-cache-disk' && definition.part === 'enabled' && current() === true && item !== true) setConfirmOff(() => apply)
      else apply()
    }
    const finishList = async (): Promise<void> => {
      const argumentsAtSubmit = argumentsDraft()
      const loggersAtSubmit = loggersDraft()
      const submitted = props.category === 'worker-comfy-args'
        ? argumentsAtSubmit.map((row) => row.value).filter((item) => item.trim() !== '')
        : { ...asRecord(value()), overrides: Object.fromEntries(loggersAtSubmit.map((row) => [row.name, row.level])) }
      if (await save(id, submitted) && argumentsDraft() === argumentsAtSubmit && loggersDraft() === loggersAtSubmit) setEditing(false)
    }
    return <ProductSettingRow id={id} controlId={controlId} label={message(definition.label)} description={description() || undefined}
      error={error()?.id === id ? error()?.text : undefined} fullWidth={definition.kind === 'list' && editing()}
      modified={props.editable && modified()} resetLabel={defaultValue() === undefined ? '' : message('runtimeSettings.action.reset')} menuLabel={message('settingsPage.actions', { name: message(definition.label) })} copyIdLabel={message('runtimeSettings.page.copyId')}
      onReset={() => confirmed(defaultValue(), () => { void save(id, next(defaultValue()), true, definition.part || undefined).then((saved) => { if (saved) setEditing(false) }) })} onCopyId={() => props.onCopyId(id)} menuItems={[{ label: message('runtimeSettings.page.copyId'), description: id, copy: true, onSelect: () => props.onCopyId(id) }]}>
      <Show when={props.editable && definition.kind !== 'locked'} fallback={<output id={controlId} class="dinkster-setting-locked">{shown()}</output>}>
        <Show when={definition.kind === 'precision' || definition.kind === 'level'}><SharedProductSelect id={controlId} aria-label={message(definition.label)} aria-describedby={error()?.id === id ? `${controlId}-error` : undefined} value={String(current())}
          options={(definition.kind === 'precision' ? ['auto', 'float16', 'bfloat16', 'float32'] : ['debug', 'info', 'warning', 'error', 'critical']).map((item) => ({ value: item, label: optionLabel(item) }))}
          onChange={(value) => { void save(id, next(value)) }} /></Show>
        <Show when={definition.kind === 'switch'}><ProductSwitch id={controlId} label={message(definition.label)} checked={current() === true} onChange={(item) => confirmed(item, () => { void save(id, next(item)) })} /></Show>
        <Show when={definition.kind === 'size'}><Show when={definition.empty} fallback={<ProductByteSizeInput id={controlId} aria-label={message(definition.label)} value={Number(current())} minimum={1} onCommit={(bytes) => { void save(id, next(bytes)) }} />}>
          <ProductByteSizeInput id={controlId} aria-label={message(definition.label)} placeholder={message(definition.empty!)} allowExpressions value={typeof current() === 'number' ? current() as number : undefined} onCommit={(item) => { void save(id, next(item ?? null)) }} />
        </Show></Show>
        <Show when={definition.kind === 'number'}><ProductNumberInput id={controlId} ariaLabel={message(definition.label)} ariaDescribedBy={error()?.id === id ? `${controlId}-error` : undefined} value={Number(current())} min={1} integer onCommit={(raw) => { void save(id, next(Number(raw))) }} /></Show>
        <Show when={definition.kind === 'list'}><Show when={editing()} fallback={<><span class="dinkster-setting-none">{shown()}</span><SharedButton density="panel" icon={Pencil} id={controlId} aria-label={message('runtimeSettings.page.editList', { name: message(definition.label) })} onClick={beginList}>{message('runtimeSettings.page.edit')}</SharedButton></>}>
          <div class="dinkster-stack">
          <Show when={props.category === 'worker-comfy-args'} fallback={<>
            <Index each={loggersDraft()}>{(row) => <div class="dinkster-actions">
              <ProductTextInput aria-label={message('runtimeSettings.logging.loggerName')} value={row().name} onInput={(event) => setLoggersDraft((rows) => rows.map((item) => item.id === row().id ? { ...item, name: event.currentTarget.value } : item))} />
              <ProductTextInput aria-label={message('runtimeSettings.logging.logLevel', { logger: row().name || message('runtimeSettings.logging.newLogger') })} value={row().level} onInput={(event) => setLoggersDraft((rows) => rows.map((item) => item.id === row().id ? { ...item, level: event.currentTarget.value } : item))} />
              <SharedButton density="panel" icon={Trash2} onClick={() => setLoggersDraft((rows) => rows.filter((item) => item.id !== row().id))}>{message('runtimeSettings.action.remove')}</SharedButton>
            </div>}</Index>
            <SharedButton density="panel" icon={Plus} onClick={() => setLoggersDraft((rows) => [...rows, { id: ++loggingRowId, name: '', level: 'info' }])}>{message('runtimeSettings.logging.addOverride')}</SharedButton>
          </>}>
            <Index each={argumentsDraft()}>{(row, index) => <div class="dinkster-actions"><ProductTextInput aria-label={message('runtimeSettings.worker.input', { number: index + 1 })} value={row().value} onInput={(event) => setArgumentsDraft((rows) => rows.map((item) => item.id === row().id ? { ...item, value: event.currentTarget.value } : item))} /><SharedButton density="panel" icon={Trash2} onClick={() => setArgumentsDraft((rows) => rows.filter((item) => item.id !== row().id))}>{message('runtimeSettings.action.remove')}</SharedButton></div>}</Index>
            <SharedButton density="panel" icon={Plus} onClick={() => setArgumentsDraft((rows) => [...rows, { id: ++comfyArgRowId, value: '' }])}>{message('runtimeSettings.worker.addArgument')}</SharedButton>
          </Show>
          <div class="dinkster-actions"><SharedButton density="panel" icon={Check} onClick={() => { void finishList() }}>{message('runtimeSettings.page.done')}</SharedButton>
          <SharedButton density="panel" icon={X} onClick={() => { setEditing(false); setError(undefined) }}>{message('runtimeSettings.page.cancel')}</SharedButton>
          </div></div>
        </Show></Show>
      </Show>
      <Show when={confirmOff()}>{(confirm) => <ProductConfirmationDialog title={message('runtimeSettings.cache.diskOffTitle')} consequence={message('runtimeSettings.cache.diskOffConsequence')}
        actionIcon={HardDrive} actionLabel={message('runtimeSettings.cache.diskOffAction')} intent="remove" onCancel={() => setConfirmOff(undefined)} onConfirm={() => { const apply = confirm(); setConfirmOff(undefined); apply() }} />}</Show>
    </ProductSettingRow>
  }}</For>
}

export function RuntimeSettingsPanel(props: { readonly connection: SettingsConnection; readonly backendLabel?: string; readonly categories?: readonly string[] | ((category: string) => boolean); readonly onCopyId?: (id: string) => void }) {
  const principal = createMemo(() => {
    const signal = props.connection.principalGeneration
    return signal ? useSignal(signal) : () => 0
  })
  const owner = createMemo(() => ({ connection: props.connection, generation: principal()() }))
  return <Show when={owner()} keyed>{(current) => <RuntimeSettingsOwner {...props} connection={current.connection} />}</Show>
}

function RuntimeSettingsOwner(props: Parameters<typeof RuntimeSettingsPanel>[0]) {
  const message = useAppMessage()
  const page = createPageLoad<RuntimeSettings>()
  const [data, setData] = createSignal<RuntimeSettings>()
  let requestSequence = 0
  let answerSequence = 0
  let activeSaves = 0
  onCleanup(() => { requestSequence++ })
  const invalidateLoad = (): (() => void) => {
    const connection = props.connection
    dataChanged(connection, 'runtime-settings')
    requestSequence += 1
    activeSaves++
    return () => { activeSaves--; requestSequence++; dataChanged(connection, 'runtime-settings') }
  }
  const fetchSettings = async () => {
    const request = ++requestSequence
    try {
      const settings = await entity()
      answerSequence = request
      return settings
    } catch (cause) {
      const current = data()
      if ((request !== requestSequence || activeSaves > 0) && current) return current
      throw pageLoadFailure(cause, message('runtimeSettings.engine.loadFailed'), message('runtimeSettings.engine.accessDenied'))
    }
  }
  const entity = runtimeSettingsRead(props.connection)
  const read = dataRead(props.connection, 'runtime-settings', [props.connection.principalGeneration?.get() ?? 0], fetchSettings,
    { live: false, cacheable: () => answerSequence === requestSequence && activeSaves === 0 })
  const known = retainedPageValue(read)
  if (known) setData(known)
  createEffect(() => {
    const answer = page.value()
    if (answerSequence === requestSequence && activeSaves === 0 && answer) setData(answer)
  })
  onMount(() => { void page.load(read) })
  const categories = (): readonly string[] => {
    const current = data()
    if (!current) return []
    const all = [...current.categories.available, ...Object.keys(current.settings).filter((category) => !current.categories.available.includes(category))]
    return all.filter((category) => knownEditor(category) && current.settings[category] !== undefined
      && (props.categories === undefined || (typeof props.categories === 'function' ? props.categories(category) : props.categories.includes(category))))
  }
  const editable = (category: string, section: RuntimeSettingSection): boolean =>
    (data()?.categories.granted.length ?? 0) > 0 && data()!.categories.granted.includes(category) && section.writable
  const knownEditor = (category: string): boolean => ['memory-budgets', 'memory-headroom', 'aimdo-policy', 'dtype-policy', 'fp8-matmul', 'worker-comfy-args', 'jobs', 'logging', 'execution-cache-ram', 'execution-cache-disk'].includes(category)
  const replace = (category: string, section: RuntimeSettingSection): void => {
    const current = data()
    if (current) setData({ ...current, settings: { ...current.settings, [category]: section } })
  }
  const changeable = (): readonly string[] => categories().filter((category) => {
    const section = data()?.settings[category]
    return section !== undefined && editable(category, section) && knownEditor(category)
  })
  const pageCategories = (workers: boolean | null): readonly string[] => categories().filter((category) => workers === null
    ? !changeable().includes(category)
    : changeable().includes(category) && (data()?.settings[category]?.mutability === 'on-worker-restart') === workers)

  return (
      <section class="dinkster-stack dinkster-engine-settings" data-testid="runtime-settings" data-empty={page.value() && categories().length === 0 && !page.error() ? '' : undefined} aria-label={message('runtimeSettings.panel.ariaLabel', { backend: props.backendLabel ?? message('runtimeSettings.backend') })}>
        <ProductPageLoad page={page} read={read} reserve="list" presentation="inline" feedback={data() === undefined || categories().length === 0} arrival="none" loadingLabel={message('runtimeSettings.engine.loading')}
          initialReservation={<ProductSettingsSection title={message('runtimeSettings.page.immediateTitle', { backend: props.backendLabel ?? message('runtimeSettings.backend') })}>
            <For each={Array.from({ length: 5 }, () => ({}))}>{() => <ProductSettingRow id={createUniqueId()} label={message('runtimeSettings.engine.loading')} modified={false} resetLabel="" menuLabel="" copyIdLabel="" onReset={() => {}} onCopyId={() => {}}>
              <ProductNumberInput value={undefined} disabled />
            </ProductSettingRow>}</For>
          </ProductSettingsSection>}>
        <Show when={data()}>
          <For each={[true, false, null]}>{(workers) => <Show when={pageCategories(workers).length > 0}>
            <ProductSettingsSection title={<><Show when={workers === null}><ProductIcon icon={LockKeyhole} /></Show>{workers === null ? props.backendLabel ?? message('runtimeSettings.backend') : message(workers ? 'runtimeSettings.page.workerTitle' : 'runtimeSettings.page.immediateTitle', { backend: props.backendLabel ?? message('runtimeSettings.backend') })}
              <Show when={workers === ([true, false, null] as const).find((group) => pageCategories(group).length > 0)}>
                <ProductPageRefreshProblem page={page} read={read} message={message('request.refreshFailed')} />
              </Show>
            </>}>
          <Show when={workers === null}><p class="dinkster-settings-note">{message('runtimeSettings.page.locked')}</p></Show>
          <For each={pageCategories(workers)}>{(category) => <Show when={data()?.settings[category]}>{(section) => <EngineSettingRows category={category} section={section()}
            editable={editable(category, section()) && knownEditor(category)}
            connection={props.connection} onSaveStart={invalidateLoad} onSaved={(updated) => replace(category, updated)} onCopyId={(id) => props.onCopyId?.(id)} />}</Show>}</For>
            </ProductSettingsSection>
          </Show>}</For>
        </Show>
        </ProductPageLoad>
      </section>
  )
}
