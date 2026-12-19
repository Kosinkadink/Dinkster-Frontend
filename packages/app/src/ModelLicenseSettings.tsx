import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js'
import Save from 'lucide-solid/icons/save'
import { ProductButton, ProductErrorBanner, ProductField, ProductSelect, ProductToast } from '@dinkster/ui'
import { dataChanged } from './data-invalidation.js'
import { createSerialMutation, type DinksterConnection, type ModelLicenseAction, type ModelLicenseCategory, type ModelLicenseSettings as Settings } from '@dinkster/client'
import { useAppMessage } from './locale.js'
import { engineRead } from './engine-reads.js'

export function ModelLicenseSettings(props: { readonly connection: (Pick<DinksterConnection, "principalGeneration"> & { readonly api: { readonly models: Pick<DinksterConnection["api"]["models"], "licenses" | "saveLicenses"> } }); readonly onPendingChange?: (pending: boolean) => void }) {
  const message = useAppMessage()
  const [saved, setSaved] = createSignal<Settings>()
  const [draft, setDraft] = createSignal<Settings['rules']>()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal(false)
  const [toast, setToast] = createSignal<{ message: string }>()
  let generation = 0
  const mutation = createSerialMutation()
  createEffect(() => {
    const connection = props.connection
    const load = () => {
      const owner = ++generation
      setSaved(undefined); setDraft(undefined); setBusy(false); setError(false); setToast(undefined)
      props.onPendingChange?.(true)
      void engineRead(connection.api.models, 'licenses', connection)().then((value) => {
        if (owner === generation) { setSaved(value); setDraft(value.rules) }
      }).catch(() => { if (owner === generation) setError(true) }).finally(() => {
        if (owner === generation) props.onPendingChange?.(false)
      })
    }
    load()
    const clear = connection.principalGeneration.subscribe(load)
    onCleanup(() => { generation++; clear() })
  })
  const dirty = () => JSON.stringify(draft()) !== JSON.stringify(saved()?.rules)
  const save = async () => {
    const current = saved()
    const rules = draft()
    if (!current || !rules || busy() || !dirty()) return
    const owner = generation
    const connection = props.connection
    setBusy(true); setError(false)
    dataChanged(connection, 'model-licenses')
    await mutation.run(async () => {
      try {
        const result = await connection.api.models.saveLicenses({ ...current, rules })
        dataChanged(connection, 'model-licenses')
        if (owner === generation) { setSaved(result); setDraft(result.rules); setToast({ message: message('modelLicenses.saved') }) }
      } catch { if (owner === generation) setError(true) }
      finally { if (owner === generation) setBusy(false) }
    })
  }
  const categories: readonly ModelLicenseCategory[] = ['commercial', 'non-commercial', 'unknown']
  const actions: readonly ModelLicenseAction[] = ['allow', 'refuse']
  return <Show when={saved()}>{(current) => <section>
    <h4>{message('modelLicenses.title')}</h4>
    <p>{message('modelLicenses.description')}</p>
    <Show when={error()}><ProductErrorBanner onDismiss={() => setError(false)}>{message('request.settingsSaveFailed')}</ProductErrorBanner></Show>
    <div class="dinkster-stack"><For each={categories}>{(category) => <ProductField label={message(`modelLicenses.category.${category}`)}>{(attributes) => <ProductSelect
      {...attributes} value={draft()?.[category] ?? current().rules[category]} disabled={busy()}
      options={actions.map((action) => ({ value: action, label: message(`modelLicenses.action.${action}`) }))}
      onChange={(value) => { if (actions.includes(value as ModelLicenseAction)) setDraft({ ...draft()!, [category]: value as ModelLicenseAction }) }} />}</ProductField>}</For></div>
    <p>{message('modelLicenses.sourceList', { version: current().sourceListVersion })}</p>
    <ProductButton icon={Save} intent="add" fill="solid" disabled={busy() || !dirty()} onClick={() => void save()}>{message('modelLicenses.save')}</ProductButton>
    <ProductToast notification={toast()} onDismiss={() => setToast(undefined)} />
  </section>}</Show>
}
