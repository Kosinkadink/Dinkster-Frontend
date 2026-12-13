import { createEffect, createMemo, createSignal, createUniqueId, For, Index, onCleanup, onMount, Show } from 'solid-js'
import LockKeyhole from 'lucide-solid/icons/lock-keyhole'
import Trash2 from 'lucide-solid/icons/trash-2'
import Plus from 'lucide-solid/icons/plus'
import { ProductRetryButton } from '@dinkster/ui'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import Check from 'lucide-solid/icons/check'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import ChevronDown from 'lucide-solid/icons/chevron-down'
import { createPageLoad, retainedPageRead, retainedPageValue, invalidatePageReads, PageLoadError, ProductPageLoad, ProductPageRefreshProblem, ProductIcon, ProductPanelMessage, ProductSelect as SharedProductSelect, ProductSettingsSection, ProductSettingRow, ProductSwitch, ProductButton as SharedButton, ProductScrollbar } from '@dinkster/ui'
import {
  RuntimeSettingsError,
  type DinksterConnection,
  type RuntimeSettingSection,
  type RuntimeSettings,
} from '@dinkster/client'
import { ProductButton, ProductCheckbox, ProductTextInput } from './ProductControls.js'
import { ProductActionFooter, ProductField, ProductNotice, productFieldIds } from './ProductForm.js'
import { ProductNumberInput } from './ProductNumberInput.js'
import { ProductSelect } from './ProductSelect.js'
import { useAppMessage } from './locale.js'
import { failureMessage, failureReason, pageLoadFailure } from './request-failure.js'
import { useSignal } from './solid-adapter.js'
import { engineRead } from './engine-reads.js'
import Pencil from 'lucide-solid/icons/pencil'
import X from 'lucide-solid/icons/x'

type SettingsConnection = Pick<DinksterConnection, 'fetchRuntimeSettings' | 'updateRuntimeSetting' | 'clearRuntimeSetting'> & Partial<Pick<DinksterConnection, 'principalGeneration'>>

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}

const sizeValue = (value: string): number | string => /^\d+$/.test(value.trim()) ? Number(value) : value.trim()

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
  let writes = Promise.resolve()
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
    writes = writes.then(async () => {
      if (!live) return
      try {
        stored = clear
          ? await props.connection.clearRuntimeSetting(props.category, field)
          : await props.connection.updateRuntimeSetting(props.category, next)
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
    await writes
    finishSave()
    return saved
  }
  const beginList = (): void => {
    setArgumentsDraft((Array.isArray(value()) ? value() as unknown[] : []).filter((item): item is string => typeof item === 'string').map((item) => ({ id: ++comfyArgRowId, value: item })))
    setLoggersDraft(Object.entries(asRecord(asRecord(value())['overrides'])).map(([name, level]) => ({ id: ++loggingRowId, name, level: String(level) })))
    setEditing(true)
  }
  const definitions = props.category === 'dtype-policy'
    ? [
        { part: 'diffusion', label: 'runtimeSettings.page.diffusion', kind: 'precision' },
        { part: 'textEncoder', label: 'runtimeSettings.page.textEncoder', kind: 'precision' },
        { part: 'vae', label: 'runtimeSettings.page.vae', kind: 'precision' },
      ]
    : props.category === 'logging'
      ? [{ part: 'level', label: 'runtimeSettings.logging.defaultLogLevel', kind: 'level' }, { part: 'overrides', label: 'runtimeSettings.page.loggerOverrides', kind: 'list' }]
      : [{ part: '', label: props.category === 'fp8-matmul' ? 'runtimeSettings.fp8.native' : props.category === 'jobs' ? 'runtimeSettings.jobs.maximumRunning' : props.category === 'worker-comfy-args' ? 'runtimeSettings.category.workerComfyArgs' : CATEGORY_LABELS[props.category] ?? props.category,
          kind: props.category === 'fp8-matmul' ? 'switch' : props.category === 'jobs' ? 'number' : props.category === 'worker-comfy-args' ? 'list' : 'locked' }]
  const prefix = createUniqueId()
  return <For each={definitions}>{(definition) => {
    const id = `${props.category}${definition.part ? `.${definition.part}` : ''}`
    const controlId = `${prefix}-${id}`
    const current = (): unknown => props.category === 'jobs' ? asRecord(value())['maxRunningJobs'] : definition.part ? asRecord(value())[definition.part] : value()
    const defaultValue = (): unknown => props.category === 'jobs' ? asRecord(props.section.default)['maxRunningJobs'] : definition.part ? asRecord(props.section.default)[definition.part] : props.section.default
    const modified = (): boolean => defaultValue() !== undefined && !sameValue(current(), defaultValue())
    const next = (item: unknown): unknown => props.category === 'jobs' ? { ...asRecord(value()), maxRunningJobs: item } : definition.part ? { ...asRecord(value()), [definition.part]: item } : item
    const count = (): number => Array.isArray(current()) ? (current() as unknown[]).length : Object.keys(asRecord(current())).length
    const optionLabel = (item: string): string => definition.kind === 'precision'
      ? ({ auto: message('runtimeSettings.dtype.auto'), float16: 'FP16', bfloat16: 'BF16', float32: 'FP32' }[item] ?? item)
      : ['debug', 'info', 'warning', 'error', 'critical'].includes(item) ? message(`runtimeSettings.logging.${item}`) : item
    const shown = (): string => definition.kind === 'list' ? count() === 0 ? message('settingsPage.noneShortcut') : message(count() === 1 ? 'runtimeSettings.page.oneItem' : 'runtimeSettings.page.itemCount', { count: count() })
      : definition.kind === 'precision' || definition.kind === 'level' ? optionLabel(String(current()))
      : typeof current() === 'boolean' ? message(current() ? 'runtimeSettings.page.on' : 'runtimeSettings.page.off') : typeof current() === 'string' || typeof current() === 'number' ? String(current()) : JSON.stringify(current()) ?? message('runtimeSettings.page.unavailable')
    const description = (): string => props.section.source === 'runtime' && (!props.section.persistence.available || !props.section.persistence.persisted) ? message('runtimeSettings.page.memoryOnly') : ''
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
      onReset={() => { void save(id, next(defaultValue()), true, definition.part || undefined).then((saved) => { if (saved) setEditing(false) }) }} onCopyId={() => props.onCopyId(id)} menuItems={[{ label: message('runtimeSettings.page.copyId'), description: id, copy: true, onSelect: () => props.onCopyId(id) }]}>
      <Show when={props.editable && definition.kind !== 'locked'} fallback={<output id={controlId} class="dinkster-setting-locked">{shown()}</output>}>
        <Show when={definition.kind === 'precision' || definition.kind === 'level'}><SharedProductSelect id={controlId} aria-label={message(definition.label)} aria-describedby={error()?.id === id ? `${controlId}-error` : undefined} value={String(current())}
          options={(definition.kind === 'precision' ? ['auto', 'float16', 'bfloat16', 'float32'] : ['debug', 'info', 'warning', 'error', 'critical']).map((item) => ({ value: item, label: optionLabel(item) }))}
          onChange={(value) => { void save(id, next(value)) }} /></Show>
        <Show when={definition.kind === 'switch'}><ProductSwitch id={controlId} label={message(definition.label)} checked={current() === true} onChange={(item) => { void save(id, next(item)) }} /></Show>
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
    </ProductSettingRow>
  }}</For>
}

function CategoryEditor(props: {
  readonly category: string
  readonly section: RuntimeSettingSection
  readonly connection: SettingsConnection
  readonly onSaveStart: () => () => void
  readonly onSaved: (section: RuntimeSettingSection) => void
}) {
  const message = useAppMessage()
  const categoryLabel = (): string => {
    const key = CATEGORY_LABELS[props.category]
    return key === undefined ? props.category : message(key)
  }
  const [draft, setDraft] = createSignal<unknown>(props.section.value)
  const [loggingRows, setLoggingRows] = createSignal<readonly LoggingRow[]>([])
  const [comfyArgRows, setComfyArgRows] = createSignal<readonly ComfyArgRow[]>([])
  const [error, setError] = createSignal('')
  const [rejected, setRejected] = createSignal<{ readonly offendingFlag: string; readonly owner: string }>()
  const [saving, setSaving] = createSignal(false)
  let live = true
  onCleanup(() => { live = false })
  const reset = (): void => {
    setDraft(props.section.value)
    setLoggingRows(Object.entries(asRecord(asRecord(props.section.value)['overrides'])).map(([name, level]) => ({ id: ++loggingRowId, name, level: String(level) })))
    setComfyArgRows((Array.isArray(props.section.value) ? props.section.value : []).filter((value): value is string => typeof value === 'string').map((value) => ({ id: ++comfyArgRowId, value })))
    setError('')
    setRejected(undefined)
  }
  createEffect(reset)
  const change = (value: unknown): void => { setDraft(value); setError(''); setRejected(undefined) }
  const submittedValue = (): unknown => props.category === 'worker-comfy-args'
    ? comfyArgRows().map((row) => row.value).filter((arg) => arg.trim() !== '')
    : draft()
  const dirty = (): boolean => !sameValue(submittedValue(), props.section.value)
  const save = async (event: SubmitEvent): Promise<void> => {
    event.preventDefault()
    if (!dirty() || saving()) return
    const finishSave = props.onSaveStart()
    setSaving(true)
    try {
      const saved = await props.connection.updateRuntimeSetting(props.category, submittedValue())
      if (!live) return
      props.onSaved(saved)
      setError('')
      setRejected(undefined)
    } catch (cause) {
      if (!live) return
      setError(failureMessage(cause, message('request.settingsSaveFailed')))
      setRejected(cause instanceof RuntimeSettingsError && cause.offendingFlag !== undefined && cause.owner !== undefined
        ? { offendingFlag: cause.offendingFlag, owner: cause.owner }
        : undefined)
    } finally {
      finishSave()
      if (live) setSaving(false)
    }
  }
  const logging = () => asRecord(draft())
  const syncLogging = (level: unknown, rows: readonly LoggingRow[]): void => {
    setLoggingRows(rows)
    change({ level, overrides: Object.fromEntries(rows.map((row) => [row.name, row.level])) })
  }
  const syncComfyArgs = (rows: readonly ComfyArgRow[]): void => {
    setComfyArgRows(rows)
    change(rows.map((row) => row.value))
  }
  const editorId = createUniqueId()
  const fieldId = (name: string): string => `${editorId}-runtime-${props.category}-${encodeURIComponent(name)}`

  return (
    <form class="runtime-settings-editor" data-category={props.category} onSubmit={(event) => void save(event)}>
      <fieldset disabled={saving()} aria-labelledby={editorId}>
        <h3 id={editorId} class="dinkster-heading">{message('runtimeSettings.editor.legend', { category: categoryLabel() })}</h3>
        <Show when={props.category === 'memory-budgets'}>
          <For each={Object.keys(asRecord(props.section.value))}>{(device) => {
            const controlId = fieldId(`memory-${device}`)
            const ids = productFieldIds(controlId)
            return <ProductField controlId={controlId} label={device} layout="stack">
              <ProductTextInput id={controlId} aria-label={message('runtimeSettings.memory.budget', { device })} aria-labelledby={ids.label} value={String(asRecord(draft())[device])} onInput={(event) => change({ ...asRecord(draft()), [device]: sizeValue(event.currentTarget.value) })} />
            </ProductField>
          }}</For>
        </Show>
        <Show when={props.category === 'memory-headroom'}>
          {(() => {
            const controlId = fieldId('headroom')
            const ids = productFieldIds(controlId)
            return <ProductField controlId={controlId} label={message('runtimeSettings.memory.headroomBytes')} layout="stack">
              <ProductTextInput id={controlId} aria-label={message('runtimeSettings.memory.headroom')} aria-labelledby={ids.label} value={String(draft())} onInput={(event) => change(sizeValue(event.currentTarget.value))} />
            </ProductField>
          })()}
        </Show>
        <Show when={props.category === 'aimdo-policy'}>
          <ProductField controlId={fieldId('policy')} label={message('runtimeSettings.aimdo.policy')} layout="stack">
            <ProductSelect id={fieldId('policy')} ariaLabel={message('runtimeSettings.category.aimdoPolicy')} selectedId={String(draft())} options={['auto', 'on', 'off'].map((value) => ({ id: value, label: value, value }))} onSelect={(option) => change(option.value)} />
          </ProductField>
        </Show>
        <Show when={props.category === 'dtype-policy'}>
          <For each={[
            ['diffusion', 'runtimeSettings.dtype.diffusion'],
            ['textEncoder', 'runtimeSettings.dtype.textEncoders'],
            ['vae', 'runtimeSettings.dtype.vae'],
          ] as const}>{([component, labelKey]) => (
            <ProductField controlId={fieldId(component)} label={message(labelKey)} layout="stack"><ProductSelect
              id={fieldId(component)}
              ariaLabel={message('runtimeSettings.dtype.ariaLabel', { component: message(labelKey) })}
              selectedId={String(asRecord(draft())[component] ?? 'auto')}
              options={[
                { id: 'auto', label: message('runtimeSettings.dtype.auto'), value: 'auto' },
                { id: 'float16', label: 'FP16', value: 'float16' },
                { id: 'bfloat16', label: 'BF16', value: 'bfloat16' },
                { id: 'float32', label: 'FP32', value: 'float32' },
              ]}
              onSelect={(option) => change({ ...asRecord(draft()), [component]: option.value })}
            /></ProductField>
          )}</For>
          <ProductNotice tone="info">{message('runtimeSettings.dtype.notice')}</ProductNotice>
        </Show>
        <Show when={props.category === 'fp8-matmul'}>
          <ProductField controlId={fieldId('enabled')} label={message('runtimeSettings.fp8.native')} layout="stack">
            <ProductCheckbox id={fieldId('enabled')} ariaLabel={message('runtimeSettings.fp8.native')} checked={draft() === true} onChange={change} />
          </ProductField>
        </Show>
        <Show when={props.category === 'worker-comfy-args'}>
          <Index each={comfyArgRows()}>{(row, index) => (
            <ProductField
              controlId={fieldId(`argument-${row().id}`)}
              label={message('runtimeSettings.worker.argument', { number: index + 1 })}
              layout="compact"
              actions={<ProductButton icon={Trash2} size="compact" type="button" aria-label={message('runtimeSettings.worker.removeArgument', { number: index + 1 })} onClick={() => syncComfyArgs(comfyArgRows().filter((item) => item.id !== row().id))}>{message('runtimeSettings.action.remove')}</ProductButton>}
            >
              <ProductTextInput id={fieldId(`argument-${row().id}`)} aria-label={message('runtimeSettings.worker.input', { number: index + 1 })} value={row().value} onInput={(event) => syncComfyArgs(comfyArgRows().map((item) => item.id === row().id ? { ...item, value: event.currentTarget.value } : item))} />
            </ProductField>
          )}</Index>
          <ProductButton icon={Plus} size="compact" type="button" class="product-form-add" onClick={() => syncComfyArgs([...comfyArgRows(), { id: ++comfyArgRowId, value: '' }])}>{message('runtimeSettings.worker.addArgument')}</ProductButton>
        </Show>
        <Show when={props.category === 'jobs'}>
          <ProductField controlId={fieldId('maximum-running')} label={message('runtimeSettings.jobs.maximumRunning')} layout="stack">
            <ProductNumberInput id={fieldId('maximum-running')} ariaLabel={message('runtimeSettings.jobs.maximumRunning')} inputMode="numeric" min={1} step={1} value={String(asRecord(draft())['maxRunningJobs'] ?? '')} onInput={(value) => change({ maxRunningJobs: Number(value) })} />
          </ProductField>
        </Show>
        <Show when={props.category === 'logging'}>
          <ProductField controlId={fieldId('default-level')} label={message('runtimeSettings.logging.defaultLevel')} layout="stack"><ProductSelect
            id={fieldId('default-level')}
            ariaLabel={message('runtimeSettings.logging.defaultLogLevel')}
            selectedId={String(logging()['level'] ?? '')}
            options={(() => {
              const current = String(logging()['level'] ?? '')
              const known = ['debug', 'info', 'warning', 'error', 'critical']
              return [...(!known.includes(current) ? [current] : []), ...known].map((value) => ({ id: value, label: value, value }))
            })()}
            onSelect={(option) => syncLogging(option.value, loggingRows())}
          /></ProductField>
          <Index each={loggingRows()}>{(row) => (
            <div class="runtime-override-group">
              <ProductField controlId={fieldId(`logger-${row().id}`)} label={message('runtimeSettings.logging.logger')} layout="compact">
                <ProductTextInput id={fieldId(`logger-${row().id}`)} aria-label={message('runtimeSettings.logging.loggerName')} value={row().name} onInput={(event) => syncLogging(logging()['level'], loggingRows().map((item) => item.id === row().id ? { ...item, name: event.currentTarget.value } : item))} />
              </ProductField>
              <ProductField
                controlId={fieldId(`level-${row().id}`)}
                label={message('runtimeSettings.logging.level')}
                layout="compact"
                actions={<ProductButton icon={Trash2} size="compact" type="button" aria-label={message('runtimeSettings.logging.removeOverride', { logger: row().name || message('runtimeSettings.logging.newLogger') })} onClick={() => syncLogging(logging()['level'], loggingRows().filter((item) => item.id !== row().id))}>{message('runtimeSettings.action.remove')}</ProductButton>}
              >
                <ProductTextInput id={fieldId(`level-${row().id}`)} aria-label={message('runtimeSettings.logging.logLevel', { logger: row().name || message('runtimeSettings.logging.newLogger') })} value={row().level} onInput={(event) => syncLogging(logging()['level'], loggingRows().map((item) => item.id === row().id ? { ...item, level: event.currentTarget.value } : item))} />
              </ProductField>
            </div>
          )}</Index>
          <ProductButton icon={Plus} size="compact" type="button" class="product-form-add" onClick={() => syncLogging(logging()['level'], [...loggingRows(), { id: ++loggingRowId, name: '', level: 'info' }])}>{message('runtimeSettings.logging.addOverride')}</ProductButton>
        </Show>
        <ProductActionFooter status={message(saving() ? 'runtimeSettings.status.savingChanges' : dirty() ? 'runtimeSettings.status.unsavedChanges' : 'runtimeSettings.status.clean')}>
          <ProductButton icon={RotateCcw} size="compact" type="button" disabled={!dirty() || saving()} onClick={reset}>{message('runtimeSettings.action.reset')}</ProductButton>
          <ProductButton icon={Check} labels={[message('runtimeSettings.status.saving'), message('runtimeSettings.action.apply')]} size="compact" type="submit" variant="primary" disabled={!dirty() || saving()}>{message(saving() ? 'runtimeSettings.status.saving' : 'runtimeSettings.action.apply')}</ProductButton>
        </ProductActionFooter>
      </fieldset>
      <Show when={error()}><ProductNotice tone="error" detail={<Show when={rejected()}>{(detail) => message('runtimeSettings.error.rejectedFlag', { flag: detail().offendingFlag, owner: detail().owner })}</Show>}>{error()}</ProductNotice></Show>
    </form>
  )
}

export function RuntimeSettingsPanel(props: { readonly connection: SettingsConnection; readonly backendLabel?: string; readonly categories?: readonly string[] | ((category: string) => boolean); readonly alwaysOpen?: boolean; readonly settingsPage?: boolean; readonly onCopyId?: (id: string) => void }) {
  const principal = createMemo(() => {
    const signal = props.connection.principalGeneration
    return signal ? useSignal(signal) : () => 0
  })
  const owner = createMemo(() => ({ connection: props.connection, generation: principal()() }))
  return <Show when={owner()} keyed>{(current) => <RuntimeSettingsOwner {...props} connection={current.connection} />}</Show>
}

function RuntimeSettingsOwner(props: Parameters<typeof RuntimeSettingsPanel>[0]) {
  const message = useAppMessage()
  const [open, setOpen] = createSignal(props.alwaysOpen === true)
  const page = createPageLoad<RuntimeSettings>()
  const loading = page.pending
  const [data, setData] = createSignal<RuntimeSettings>()
  const [diagnosticFailure, setDiagnosticFailure] = createSignal<PageLoadError>()
  let requestSequence = 0
  let answerSequence = 0
  let activeSaves = 0
  onCleanup(() => { requestSequence++ })
  const invalidateLoad = (): (() => void) => {
    const connection = props.connection
    invalidatePageReads(connection)
    requestSequence += 1
    activeSaves++
    return () => { activeSaves--; requestSequence++; invalidatePageReads(connection) }
  }
  const fetchSettings = async () => {
    const request = ++requestSequence
    try {
      const settings = await entity()
      answerSequence = request
      if (request === requestSequence && activeSaves === 0) setDiagnosticFailure(undefined)
      return settings
    } catch (cause) {
      const current = data()
      if ((request !== requestSequence || activeSaves > 0) && current) return current
      const failure = props.settingsPage
        ? pageLoadFailure(cause, message('runtimeSettings.engine.loadFailed'), message('runtimeSettings.engine.accessDenied'))
        : pageLoadFailure(cause, message('request.settingsLoadFailed'))
      if (!props.settingsPage) setDiagnosticFailure(failure)
      throw failure
    }
  }
  const entity = engineRead(props.connection, 'fetchRuntimeSettings')
  const read = retainedPageRead(entity.retained.owner, entity.retained.key, fetchSettings,
    () => answerSequence === requestSequence && activeSaves === 0)
  const known = retainedPageValue(read)
  if (known) setData(known)
  const load = () => page.load(read, { loading: diagnosticFailure() === undefined })
  createEffect(() => {
    const answer = page.value()
    if (answerSequence === requestSequence && activeSaves === 0 && answer) setData(answer)
  })
  const toggle = (): void => {
    const next = !open()
    setOpen(next)
    if (next && data() === undefined && !loading()) void load()
  }
  onMount(() => { if (props.alwaysOpen === true) void load() })
  const categories = (): readonly string[] => {
    const current = data()
    if (!current) return []
    const all = [...current.categories.available, ...Object.keys(current.settings).filter((category) => !current.categories.available.includes(category))]
    return all.filter((category) => (!props.settingsPage || (knownEditor(category) && current.settings[category] !== undefined))
      && (props.categories === undefined || (typeof props.categories === 'function' ? props.categories(category) : props.categories.includes(category))))
  }
  const editable = (category: string, section: RuntimeSettingSection): boolean =>
    (data()?.categories.granted.length ?? 0) > 0 && data()!.categories.granted.includes(category) && section.writable
  const knownEditor = (category: string): boolean => ['memory-budgets', 'memory-headroom', 'aimdo-policy', 'dtype-policy', 'fp8-matmul', 'worker-comfy-args', 'jobs', 'logging'].includes(category)
  const accessLabel = (category: string, section: RuntimeSettingSection): string => {
    if (!data()?.categories.granted.includes(category)) return message('runtimeSettings.access.grantRequired')
    if (!section.writable) return message('runtimeSettings.access.readOnly')
    if (!knownEditor(category)) return message('runtimeSettings.access.readOnlyBuild')
    return message('runtimeSettings.access.editable')
  }
  const categoryLabel = (category: string): string => {
    const key = CATEGORY_LABELS[category]
    return key === undefined ? category : message(key)
  }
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
    <Show when={props.settingsPage} fallback={<section class="runtime-settings" data-testid="runtime-settings" aria-label={message('runtimeSettings.panel.ariaLabel', { backend: props.backendLabel ?? message('runtimeSettings.backend') })}>
      <Show when={props.alwaysOpen !== true}><ProductButton icon={open() ? ChevronDown : ChevronRight} size="compact" class="runtime-settings-toggle" aria-expanded={open()} onClick={toggle}><span>{message('runtimeSettings.panel.title')}</span>{' '}<span>{message(open() ? 'runtimeSettings.action.hide' : 'runtimeSettings.action.show')}</span></ProductButton></Show>
      <Show when={open()}>
        <Show when={diagnosticFailure()} keyed>{(failure) => <ProductPanelMessage tone="error" message={failure.message}
          action={failure.retryable ? <ProductRetryButton pending={loading()} onClick={load} /> : undefined} />}</Show>
        <ProductPageLoad page={page} read={read} feedback={!diagnosticFailure()} loadingLabel={message('runtimeSettings.status.loading')}>
        <div class="runtime-settings-body">
          <Show when={data()}><div class="runtime-settings-toolbar">
            <div><Show when={props.alwaysOpen === true}><h3>{message('runtimeSettings.panel.title')}</h3></Show><p>{message('runtimeSettings.panel.description')}</p></div>
            <ProductButton icon={RotateCw} labels={[message('runtimeSettings.status.refreshing'), message('runtimeSettings.action.refresh')]} size="compact" type="button" disabled={loading()} aria-label={message('runtimeSettings.action.refreshAriaLabel', { backend: props.backendLabel ?? message('runtimeSettings.backendLower') })} onClick={() => void load()}>{message(loading() ? 'runtimeSettings.status.refreshing' : 'runtimeSettings.action.refresh')}</ProductButton>
          </div></Show>
          <Show when={data()}>{(settings) => (
            <>
            <For each={categories()}>{(category) => {
              const section = () => settings().settings[category]
              return <Show when={section()}>{(item) => (
                <details class="runtime-setting-category" data-category={category} open>
                  <summary>
                    <span><strong>{categoryLabel(category)}</strong><small>{category}</small></span>
                    <span class="runtime-setting-access" data-access={accessLabel(category, item())}>{accessLabel(category, item())}</span>
                  </summary>
                  <div class="runtime-setting-content">
                    <dl class="runtime-setting-metadata">
                      <div><dt>{message('runtimeSettings.metadata.effectiveValue')}</dt><dd><code><For each={JSON.stringify(item().value)?.split(/(?<=,)/u)}>{(part) => <><span>{part}</span><wbr /></>}</For></code><ProductScrollbar /></dd></div>
                      <div><dt>{message('runtimeSettings.metadata.source')}</dt><dd>{item().source}</dd></div>
                      <div><dt>{message('runtimeSettings.metadata.mutability')}</dt><dd>{item().mutability}</dd></div>
                      <div><dt>{message('runtimeSettings.metadata.persistence')}</dt><dd>{message(item().persistence.available ? item().persistence.persisted ? 'runtimeSettings.persistence.persisted' : 'runtimeSettings.persistence.notPersisted' : 'runtimeSettings.persistence.unavailable')}</dd></div>
                    </dl>
                    <Show when={item().mutability === 'on-worker-restart'}><ProductNotice tone="info">{message('runtimeSettings.notice.workerRestart')}</ProductNotice></Show>
                    <Show when={!settings().categories.granted.includes(category)}><ProductNotice tone="warning">{message('runtimeSettings.warning.categoryNotGranted', { category: categoryLabel(category) })}</ProductNotice></Show>
                    <Show when={settings().categories.granted.includes(category) && !item().writable}><ProductNotice tone="info">{message('runtimeSettings.notice.readOnly')}</ProductNotice></Show>
                    <Show when={editable(category, item()) && knownEditor(category)}><CategoryEditor category={category} section={item()} connection={props.connection} onSaveStart={invalidateLoad} onSaved={(updated) => replace(category, updated)} /></Show>
                    <Show when={item().source === 'runtime' && (!item().persistence.available || !item().persistence.persisted)}><ProductNotice tone="status">{message('runtimeSettings.notice.memoryOnly')}</ProductNotice></Show>
                  </div>
                </details>
              )}</Show>
            }}</For></>
          )}</Show>
        </div>
        </ProductPageLoad>
      </Show>
    </section>}>
      <section class="dinkster-stack dinkster-engine-settings" data-testid="runtime-settings" data-empty={page.value() && categories().length === 0 && !page.error() ? '' : undefined} aria-label={message('runtimeSettings.panel.ariaLabel', { backend: props.backendLabel ?? message('runtimeSettings.backend') })}>
        <ProductPageLoad page={page} read={read} reserve="list" presentation="inline" feedback={data() === undefined || categories().length === 0} arrival="none" loadingLabel={message('runtimeSettings.engine.loading')}
          initialReservation={<ProductSettingsSection title={`${props.backendLabel ?? message('runtimeSettings.backend')} - ${message('runtimeSettings.page.immediate')}`}>
            <For each={Array.from({ length: 5 }, () => ({}))}>{() => <ProductSettingRow id={createUniqueId()} label={message('runtimeSettings.engine.loading')} modified={false} resetLabel="" menuLabel="" copyIdLabel="" onReset={() => {}} onCopyId={() => {}}>
              <ProductNumberInput value={undefined} disabled />
            </ProductSettingRow>}</For>
          </ProductSettingsSection>}>
        <Show when={data()}>
          <For each={[true, false, null]}>{(workers) => <Show when={pageCategories(workers).length > 0}>
            <ProductSettingsSection title={<><Show when={workers === null}><ProductIcon icon={LockKeyhole} /></Show>{props.backendLabel ?? message('runtimeSettings.backend')}<Show when={workers !== null}>{` - ${message(workers ? 'runtimeSettings.page.workerNotice' : 'runtimeSettings.page.immediate')}`}</Show>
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
    </Show>
  )
}
