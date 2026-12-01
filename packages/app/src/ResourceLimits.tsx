import { For, Show, createMemo, createSignal } from 'solid-js'
import type { DinksterConnection, RuntimeSettings } from '@dinkster/client'
import { formatByteSize, parseByteSize } from '@dinkster/core'
import { CanvasEditorChoice, CanvasEditorNumber, ProductButton, ProductByteSizeInput, ProductErrorBanner, ProductFacts, ProductField } from '@dinkster/ui'
import { useAppMessage } from './locale.js'
import { failureMessage } from './request-failure.js'

export function ResourceLimits(props: {
  connection: DinksterConnection
  settings: RuntimeSettings
  devices: readonly { id: string; label: string; value: number; total: number }[]
  stale: boolean
  onSaved: (settings: RuntimeSettings) => void
}) {
  const message = useAppMessage()
  const [draft, setDraft] = createSignal<Record<string, unknown>>({})
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal('')
  const [restart, setRestart] = createSignal(false)
  const editable = (category: string) => props.settings.categories.granted.includes(category) && props.settings.settings[category]?.writable === true
  const value = (category: string) => Object.hasOwn(draft(), category) ? draft()[category] : props.settings.settings[category]?.value
  const changed = () => Object.keys(draft()).filter((category) => JSON.stringify(draft()[category]) !== JSON.stringify(props.settings.settings[category]?.value))
  const change = (category: string, value: unknown) => { setDraft((current) => ({ ...current, [category]: value })); setError('') }
  const budgets = () => (value('memory-budgets') ?? {}) as Record<string, unknown>
  const otherDevices = createMemo<string[]>((previous) => [...new Set([...previous, ...Object.keys(budgets())])].filter((id) => !props.devices.some((device) => device.id === id)), [])
  const budget = (id: string, value: unknown) => {
    const next = { ...budgets() }
    if (value === undefined) delete next[id]
    else next[id] = value
    change('memory-budgets', next)
  }
  const apply = async () => {
    if (pending() || props.stale) return
    const categories = changed()
    const submitted = { ...draft() }
    setPending(true)
    setError('')
    let settings = props.settings
    try {
      for (const category of categories) {
        const section = await props.connection.updateRuntimeSetting(category, submitted[category])
        settings = { ...settings, settings: { ...settings.settings, [category]: section } }
        props.onSaved(settings)
        setDraft((current) => { const next = { ...current }; delete next[category]; return next })
        if (section.mutability === 'on-worker-restart') setRestart(true)
      }
    } catch (cause) {
      setError(failureMessage(cause, message('request.resourcesSaveFailed')))
    } finally { setPending(false) }
  }
  const number = (label: () => string, current: () => number, onChange: (value: number) => void) =>
    <CanvasEditorNumber label={label()} value={current()} min={0} step={64 * 1024 ** 2} draggable
      format={(value, editing) => value === undefined ? '' : editing ? `${value} B` : formatByteSize(value)} parse={parseByteSize} onChange={onChange} />
  return <div class="dinkster-resource-limits" aria-busy={pending()} inert={pending() || props.stale}>
    <Show when={error()}><ProductErrorBanner onDismiss={() => setError('')}>{error()}</ProductErrorBanner></Show>
    <Show when={props.settings.settings['aimdo-policy']}>
      <Show when={editable('aimdo-policy')} fallback={<ProductFacts label={message('resources.memoryPolicy')} items={[{ label: message('resources.memoryPolicy'), value: String(value('aimdo-policy')) }]} />}>
        <CanvasEditorChoice label={message('resources.memoryPolicy')} value={String(value('aimdo-policy'))} options={['auto', 'on', 'off']} onChange={(value) => change('aimdo-policy', value)} />
      </Show>
    </Show>
    <Show when={props.settings.settings['memory-budgets']}>
      <For each={props.devices.map((device) => device.id)}>{(id) => {
        const device = () => props.devices.find((device) => device.id === id)!
        const label = () => props.devices.length > 1 ? message('resources.cardLimit', { name: device().label }).toLowerCase() : message('resources.memoryLimit').toLowerCase()
        const current = () => typeof budgets()[id] === 'number' ? budgets()[id] as number : device().value
        return <Show when={editable('memory-budgets')} fallback={<ProductFacts label={label()} items={[{ label: label(), value: formatByteSize(current()) }]} />}>
          {number(label, current, (value) => budget(id, value))}
        </Show>
      }}</For>
      <For each={otherDevices()}>{(id) => <ProductField label={id === 'ram' ? message('resources.systemMemory').toLowerCase() : id === 'disk' ? message('resources.disk').toLowerCase() : id}>{(attributes) =>
        <Show when={editable('memory-budgets')} fallback={<span>{String(budgets()[id])}</span>}>
          <ProductByteSizeInput {...attributes} allowExpressions value={budgets()[id] as number | string | undefined} placeholder={message('resources.automatic')} onCommit={(value) => budget(id, value)} />
        </Show>
      }</ProductField>}</For>
    </Show>
    <Show when={props.settings.settings['memory-headroom']}>
      <Show when={editable('memory-headroom')} fallback={<ProductFacts label={message('resources.keepFree')} items={[{ label: message('resources.keepFree').toLowerCase(), value: typeof value('memory-headroom') === 'number' ? formatByteSize(value('memory-headroom') as number) : String(value('memory-headroom')) }]} />}>
        {number(() => message('resources.keepFree').toLowerCase(), () => Number(value('memory-headroom')), (value) => change('memory-headroom', value))}
      </Show>
    </Show>
    <Show when={changed().length > 0}><div class="dinkster-actions">
      <ProductButton fill="solid" pending={pending()} onClick={() => void apply()}>{message('runtimeSettings.action.apply')}</ProductButton>
      <ProductButton onClick={() => { setDraft({}); setError('') }}>{message('runtimeSettings.action.reset')}</ProductButton>
    </div></Show>
    <Show when={restart()}><p class="dinkster-metadata">{message('resources.nextStart')}</p></Show>
  </div>
}
