import { createSignal, createUniqueId } from 'solid-js'
import Save from 'lucide-solid/icons/save'
import { ProductButton, ProductDialog, ProductField, ProductTextInput } from '@dinkster/ui'
import { useAppMessage } from '../locale.js'
import { failureMessage } from '../request-failure.js'

export function RenameDialog(props: {
  readonly title: string
  readonly name: string
  readonly onSave: (name: string) => Promise<void>
  readonly onDismiss: () => void
}) {
  const message = useAppMessage()
  const form = createUniqueId()
  const [name, setName] = createSignal(props.name)
  const [error, setError] = createSignal<string>()
  const [pending, setPending] = createSignal(false)
  const save = async () => {
    if (pending()) return
    if (!name().trim()) {
      setError(message('projects.rename.empty'))
      return
    }
    if (name().trim() === props.name.trim()) {
      props.onDismiss()
      return
    }
    setError(undefined)
    setPending(true)
    try {
      await props.onSave(name().trim())
      props.onDismiss()
    } catch (failure) {
      setError(failureMessage(failure))
    } finally {
      setPending(false)
    }
  }
  return <ProductDialog title={props.title} onDismiss={props.onDismiss} pending={pending()}
    action={<ProductButton icon={Save} type="submit" form={form} fill="solid" disabled={pending()}>{message('projects.rename.save')}</ProductButton>}>
    <form id={form} class="dinkster-stack" onSubmit={(event) => { event.preventDefault(); void save() }}>
      <ProductField label={message('projects.new.name')} {...(error() === undefined ? {} : { error: error()! })}>
        {(attributes) => <ProductTextInput {...attributes} value={name()} autofocus
          onFocus={(event) => event.currentTarget.select()} onInput={(event) => setName(event.currentTarget.value)} />}
      </ProductField>
    </form>
  </ProductDialog>
}
