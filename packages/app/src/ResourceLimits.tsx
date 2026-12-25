import { For, Show, createMemo, createSignal } from 'solid-js'
import { RuntimeSettingsError, type DinksterConnection, type RuntimeSettings } from '@dinkster/client'
import { formatByteSize, parseByteSize } from '@dinkster/core'
import { CanvasEditorChoice, CanvasEditorNumber, createPageLoad, ProductButton, ProductErrorBanner, ProductFacts, ProductFieldError, ProductPageLoad } from '@dinkster/ui'
import { useAppMessage } from './locale.js'
import { failureMessage } from './request-failure.js'

export function ResourceLimits(props: {
  connection: DinksterConnection
  settings: RuntimeSettings
  devices: readonly { id: string; label: string }[]
  devicesPage: ReturnType<typeof createPageLoad<true>>
  readDevices: () => Promise<true>
  stale: boolean
  onSaved: (settings: RuntimeSettings) => void
}) {
  const message = useAppMessage()
  const [draft, setDraft] = createSignal<Record<string, unknown>>({})
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal('')
  const [fieldError, setFieldError] = createSignal<{ category: string; text: string }>()
  const [restart, setRestart] = createSignal(false)
  const [revision, setRevision] = createSignal(1)
  let rows!: HTMLDivElement
  const editable = (category: string) => props.settings.categories.granted.includes(category) && props.settings.settings[category]?.writable === true
  const value = (category: string) => Object.hasOwn(draft(), category) ? draft()[category] : props.settings.settings[category]?.value
  const changed = () => Object.keys(draft()).filter((category) => JSON.stringify(draft()[category]) !== JSON.stringify(props.settings.settings[category]?.value))
  const change = (category: string, value: unknown) => { setDraft((current) => ({ ...current, [category]: value })); setError(''); setFieldError(undefined) }
  const budgets = () => (value('memory-budgets') ?? {}) as Record<string, unknown>
  const hostBudgetRows = createMemo(() => ['ram', 'disk'].filter((id) => Object.hasOwn(budgets(), id)))
  const bytes = (value: unknown) => typeof value === 'number' ? value : typeof value === 'string' ? /^\d+$/u.test(value.trim()) ? Number(value) : parseByteSize(value) : undefined
  const budget = (id: string, value: unknown) => {
    const next = { ...budgets() }
    const stored = (props.settings.settings['memory-budgets']?.value as Record<string, unknown>)[id]
    if (value === undefined) delete next[id]
    else next[id] = bytes(stored) === value ? stored : value
    change('memory-budgets', next)
  }
  const apply = async () => {
    if (pending() || props.stale) return
    const invalid = rows.querySelector<HTMLInputElement>('[aria-invalid="true"]')
    if (invalid) { invalid.focus(); return }
    const categories = changed()
    const submitted = { ...draft() }
    setPending(true)
    setError('')
    setFieldError(undefined)
    let settings = props.settings
    let category = ''
    try {
      for (category of categories) {
        const section = await props.connection.api.runtimeSettings.update(category, submitted[category])
        settings = { ...settings, settings: { ...settings.settings, [category]: section } }
        props.onSaved(settings)
        setDraft((current) => { const next = { ...current }; delete next[category]; return next })
        if (section.mutability === 'on-worker-restart') setRestart(true)
      }
    } catch (cause) {
      const text = failureMessage(cause, message('request.resourcesSaveFailed'))
      if (cause instanceof RuntimeSettingsError && cause.body?.error === 'invalid-settings') setFieldError({ category, text })
      else setError(text)
    } finally { setPending(false) }
  }
  const number = (label: () => string, current: () => number | undefined, onChange: (value: number) => void) =>
    <CanvasEditorNumber label={label()} value={current()} min={0} step={64 * 1024 ** 2} draggable
      format={(value, editing) => value === undefined ? message('resources.auto') : formatByteSize(value, editing ? 'B' : undefined)} parse={parseByteSize} invalidMessage={message('resources.invalidBudget')} onChange={(value) => { if (value !== current()) onChange(value) }} />
  const budgetControl = (id: string, sizing = false) => {
    const label = () => sizing ? message('resources.memoryLimit').toLowerCase() : id === 'ram' ? message('resources.systemMemory').toLowerCase() : id === 'disk' ? message('resources.disk').toLowerCase() : props.devices.length > 1 ? props.devices.find((device) => device.id === id)!.label : message('resources.memoryLimit').toLowerCase()
    const current = () => bytes(budgets()[id])
    return <Show when={editable('memory-budgets')} fallback={<ProductFacts label={label()} items={[{ label: label(), value: current() === undefined ? message('resources.auto') : formatByteSize(current()!) }]} />}>
      {number(label, current, (value) => budget(id, value))}
    </Show>
  }
  return <div class="dinkster-resource-limits" aria-busy={pending()} inert={pending() || (props.stale && props.devicesPage.value() !== undefined)}>
    <Show when={error()}><ProductErrorBanner onDismiss={() => setError('')}>{error()}</ProductErrorBanner></Show>
    <Show when={revision()} keyed><div ref={rows}>
    <Show when={props.settings.settings['aimdo-policy']}>
      <Show when={editable('aimdo-policy')} fallback={<ProductFacts label={message('resources.memoryPolicy')} items={[{ label: message('resources.memoryPolicy'), value: String(value('aimdo-policy')) }]} />}>
        <CanvasEditorChoice label={message('resources.memoryPolicy')} value={String(value('aimdo-policy'))} options={['auto', 'on', 'off']} onChange={(value) => change('aimdo-policy', value)} />
      </Show>
      <Show when={fieldError()?.category === 'aimdo-policy'}><ProductFieldError>{fieldError()!.text}</ProductFieldError></Show>
    </Show>
    <Show when={props.settings.settings['memory-budgets']}>
      <ProductPageLoad page={props.devicesPage} read={props.readDevices} reserve="list" reserveKey={{ owner: props.connection, key: JSON.stringify(['resource-limit-devices', props.connection.principalGeneration.get()]) }} feedback={false} arrival="none" loadingLabel={message('resources.loading')}
        initialReservation={<For each={Array.from({ length: 5 }, () => ({}))}>{() => budgetControl('', true)}</For>}>
        <For each={props.devices.map((device) => device.id)}>{(id) => budgetControl(id)}</For>
      </ProductPageLoad>
      <For each={hostBudgetRows()}>{(id) => budgetControl(id)}</For>
      <Show when={fieldError()?.category === 'memory-budgets'}><ProductFieldError>{fieldError()!.text}</ProductFieldError></Show>
    </Show>
    <Show when={props.settings.settings['memory-headroom']}>
      <Show when={editable('memory-headroom')} fallback={<ProductFacts label={message('resources.keepFree')} items={[{ label: message('resources.keepFree').toLowerCase(), value: typeof value('memory-headroom') === 'number' ? formatByteSize(value('memory-headroom') as number) : String(value('memory-headroom')) }]} />}>
        {number(() => message('resources.keepFree').toLowerCase(), () => bytes(value('memory-headroom')), (value) => change('memory-headroom', value))}
      </Show>
      <Show when={fieldError()?.category === 'memory-headroom'}><ProductFieldError>{fieldError()!.text}</ProductFieldError></Show>
    </Show>
    </div></Show>
    <Show when={changed().length > 0}><div class="dinkster-actions">
      <ProductButton fill="solid" pending={pending()} disabled={props.stale} onClick={() => void apply()}>{message('runtimeSettings.action.apply')}</ProductButton>
      <ProductButton onClick={() => { setDraft({}); setError(''); setFieldError(undefined); setRevision((value) => value + 1) }}>{message('runtimeSettings.action.reset')}</ProductButton>
    </div></Show>
    <Show when={restart()}><p class="dinkster-metadata">{message('resources.nextStart')}</p></Show>
  </div>
}
