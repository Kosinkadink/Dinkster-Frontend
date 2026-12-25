import { Show, createEffect, createMemo, createSignal, createUniqueId, mapArray, onCleanup } from 'solid-js'
import Save from 'lucide-solid/icons/save'
import Trash2 from 'lucide-solid/icons/trash-2'
import { ProductButton, ProductField, ProductRetryButton, ProductTextInput } from './controls.js'
import { ProductSelect } from './select.js'
import { ProductConfirmation, ProductDialog, ProductErrorBanner } from './messages.js'
import { formatProductString, useProductStrings } from './strings.js'
import { createPageLoad, PageLoadError, type PageRead } from './page-load.js'
import { ProductPageLoad } from './page-load-content.js'

/** Mount only while open. contextKey identifies both account and machine. */
export function ProductSecretDialog(props: {
  name: string
  readNames: PageRead<{ names: readonly string[]; canManageDeployment: boolean }>
  contextKey: string
  onRead: (name: string) => Promise<{ set: boolean; source: 'account' | 'deployment' | null; fallback: boolean }>
  /** Return a safe engine refusal reason; thrown exceptions are never displayed. */
  onSave: (value: string, scope: 'account' | 'deployment', name: string) => Promise<void | string>
  onUse: (name: string) => Promise<void>
  onRemove: (name: string) => Promise<void>
  onSaved: () => void
  onCancel: () => void
}) {
  const strings = useProductStrings()
  const available = createPageLoad<{ names: readonly string[]; canManageDeployment: boolean }>()
  const readNames = createMemo(() => {
    const read = props.readNames
    return Object.assign(async () => {
      try { return await read() } catch { throw new PageLoadError(strings.secretAccessFailed) }
    }, read.retained === undefined ? {} : { retained: read.retained })
  })
  createMemo(() => { void available.load(readNames()) })
  const nameOptions = mapArray(() => available.value()?.names ?? [], (name) => ({ value: name, label: name }))
  const formId = createUniqueId()
  const [name, setName] = createSignal(props.name)
  const [nameEdited, setNameEdited] = createSignal(false)
  const [value, setValue] = createSignal('')
  const [scope, setScope] = createSignal<'account' | 'deployment'>('account')
  const [pending, setPending] = createSignal(false)
  const [removing, setRemoving] = createSignal(false)
  const [failure, setFailure] = createSignal<string>()
  const [presence, setPresence] = createSignal<{ set: boolean; source: 'account' | 'deployment' | null; fallback: boolean }>()
  let generation = 0
  let input: HTMLInputElement | undefined
  const validName = () => name().length <= 128 && /^[A-Za-z_]/.test(name()) && !/[^A-Za-z0-9_.-]/.test(name())
  const nameError = () => !validName() && (nameEdited() || name() !== '') ? strings.secretNameInvalid : undefined
  const useSaved = () => value().length === 0 && presence()?.set === true && name() !== props.name
  const canSave = () => !available.pending() && available.error() === undefined && validName() && (value().length > 0 || useSaved())
  const clear = () => {
    setValue('')
    if (input) input.value = ''
  }
  const context = createMemo(() => [props.contextKey, props.name, available.value()?.canManageDeployment] as const,
    undefined, { equals: (before, after) => before.every((value, index) => value === after[index]) })
  createEffect(() => {
    context()
    generation++
    clear()
    setName(props.name)
    setNameEdited(false)
    setScope('account')
    setPending(false)
    setRemoving(false)
    setFailure(undefined)
  })
  createEffect(() => {
    context()
    const chosen = name()
    setPresence(undefined)
    if (!validName()) return
    let live = true
    onCleanup(() => { live = false })
    void props.onRead(chosen).then((answer) => {
      if (live) setPresence(answer)
    }).catch(() => {
      if (live) setFailure(strings.secretAccessFailed)
    })
  })
  onCleanup(() => { generation++; clear() })
  const cancel = () => {
    if (pending()) return
    clear()
    props.onCancel()
  }
  const save = async (event?: SubmitEvent) => {
    event?.preventDefault()
    if (!canSave() || pending()) return
    const attempt = generation
    setPending(true)
    try {
      const reason = useSaved() ? await props.onUse(name()) : await props.onSave(value(), scope(), name())
      if (attempt !== generation) return
      if (typeof reason === 'string') {
        setFailure(reason ? `${strings.secretSaveFailed} ${reason}` : strings.secretSaveFailed)
        return
      }
      clear()
      props.onSaved()
    } catch {
      if (attempt === generation) setFailure(strings.secretSaveFailed)
    } finally {
      if (attempt === generation) setPending(false)
    }
  }
  const remove = async () => {
    if (pending() || available.pending() || available.error() !== undefined || presence()?.source !== 'account') return
    const attempt = generation
    setPending(true)
    setFailure(undefined)
    try {
      await props.onRemove(name())
      if (attempt === generation) props.onSaved()
    } catch {
      if (attempt === generation) setFailure(strings.secretRemoveFailed)
    } finally {
      if (attempt === generation) setPending(false)
    }
  }
  return (
    <ProductDialog title={removing() ? formatProductString(strings.removeSecretTitle, { name: name() }) : strings.setSecretTitle} onDismiss={cancel} pending={pending()} size="confirmation" modalId="secret"
      secondaryAction={available.value() === undefined || removing() || presence()?.source !== 'account' || scope() !== 'account' ? undefined :
        <ProductButton icon={Trash2} data-remove-on-hover disabled={pending() || available.pending() || available.error() !== undefined} onClick={() => {
          clear()
          setFailure(undefined)
          setRemoving(true)
        }}>{strings.secretRemove}</ProductButton>}
      action={available.value() === undefined || removing() ? undefined : <Show when={failure() !== undefined} fallback={
        <ProductButton icon={Save} labels={[strings.secretSaving, strings.secretUse, strings.secretSave]} type="submit" form={formId} fill="solid" disabled={!canSave()} pending={pending()}>
          {pending() ? strings.secretSaving : useSaved() ? strings.secretUse : strings.secretSave}
        </ProductButton>
      }><ProductRetryButton disabled={!canSave()} pending={pending()} onClick={() => save()} /></Show>}>
      <ProductPageLoad page={available} read={readNames()} loadingLabel={strings.loading}>
      <Show when={removing()} fallback={<form id={formId} class="dinkster-stack" autocomplete="off" noValidate onSubmit={save} aria-busy={pending()}>
        <Show when={failure()}>
          <ProductErrorBanner onDismiss={() => setFailure(undefined)}>{failure()}</ProductErrorBanner>
        </Show>
        <ProductField label={strings.secretName} {...(nameError() === undefined ? {} : { error: nameError()! })}>
          {(attributes) => <ProductSelect {...attributes} editable autofocus={props.name === ''}
            value={name()} disabled={pending()} placeholder={strings.secretNamePlaceholder}
            options={nameOptions()}
            onChange={(value) => { setNameEdited(true); setName(value); setFailure(undefined) }} />}
        </ProductField>
        <Show when={available.value()?.canManageDeployment}>
          <ProductField label={strings.secretScope}>
            {(attributes) => <ProductSelect {...attributes} value={scope()} disabled={pending()}
              options={[
                { value: 'account', label: strings.secretAccountScope },
                { value: 'deployment', label: strings.secretDeploymentScope },
              ]}
              onChange={(value) => setScope(value === 'deployment' ? 'deployment' : 'account')} />}
          </ProductField>
        </Show>
        <ProductField label={strings.secretValue}>
          {(attributes) => <ProductTextInput {...attributes} ref={input} type="password" autofocus={props.name !== ''} autocomplete="off" spellcheck={false}
            placeholder={presence()?.set ? strings.secretKeepValue : undefined}
            value={value()} disabled={pending()} onInput={(event) => setValue(event.currentTarget.value)} />}
        </ProductField>
      </form>}>
        <ProductConfirmation surface="inherit" consequence={presence()?.fallback ? strings.secretRemoveFallback : strings.secretRemoveMissing}
          actionLabel={strings.secretRemoveConfirm} actionIcon={Trash2} intent="remove" pending={pending()} error={failure()}
          onCancel={() => { if (!pending()) { setFailure(undefined); setRemoving(false) } }}
          onConfirm={() => { void remove() }} />
      </Show>
      </ProductPageLoad>
    </ProductDialog>
  )
}
