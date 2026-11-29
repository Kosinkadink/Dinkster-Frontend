import { createEffect, createSignal, createUniqueId, onCleanup, onMount, Show } from 'solid-js'
import { formatByteSize } from '@dinkster/core'
import { requestFailure, requestFetch } from '@dinkster/client'
import {
  ProductButton, ProductDialog, ProductErrorBanner, ProductField, ProductPanel,
  ProductPath, ProductProjectSection, ProductTextButton, ProductTextInput,
} from '@dinkster/ui'
import { desktopFileBridge } from '../desktop-bridge.js'
import { useAppMessage } from '../locale.js'
import type { createInstallationJobs } from './InstallationRestore.js'

const fetchRequest = requestFetch((url, init) => fetch(url, init))

export function InstallationMove(props: {
  readonly root: string
  readonly name: string
  readonly jobs: ReturnType<typeof createInstallationJobs>
  readonly onDismiss: () => void
}) {
  const message = useAppMessage()
  const form = createUniqueId()
  const [destination, setDestination] = createSignal('')
  const [invalid, setInvalid] = createSignal<string>()
  const [error, setError] = createSignal<string>()
  const [size, setSize] = createSignal<number | null>(null)
  const [free, setFree] = createSignal<number | null>(null)
  const [choosing, setChoosing] = createSignal(false)
  const [canChoose, setCanChoose] = createSignal(false)
  const bridge = desktopFileBridge()
  const folderUrl = new URL('/', location.href).href
  let input!: HTMLInputElement
  let disposed = false
  onCleanup(() => { disposed = true })
  onMount(async () => {
    try {
      const capabilities = await bridge?.fileCapabilities(folderUrl)
      if (!disposed) setCanChoose(capabilities?.nativeFolderChoice === true)
    } catch { /* A missing native picker leaves the path field available. */ }
  })
  const busy = () => props.jobs.changing() || choosing()
  const edit = (value: string) => { setDestination(value); setInvalid(undefined) }
  const readSize = async () => {
    try {
      const response = await fetchRequest(`/supervisor/installations/space?${new URLSearchParams({ root: props.root })}`, { cache: 'no-store' })
      if (!response.ok) throw await requestFailure(response)
      const result = await response.json()
      if (!disposed) setSize(result.space.allocatedBytes)
    } catch { /* Unknown size is omitted. */ }
  }
  void readSize()
  createEffect(() => {
    const value = destination().trim()
    setFree(null)
    if (!value) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const response = await fetchRequest(`/supervisor/installations/space?${new URLSearchParams({ destination: value })}`, {
          cache: 'no-store', signal: controller.signal,
        })
        if (!response.ok) throw await requestFailure(response)
        const result = await response.json()
        if (!controller.signal.aborted) setFree(result.freeBytes)
      } catch { /* Unknown free room is omitted. */ }
    }, 250)
    onCleanup(() => { clearTimeout(timer); controller.abort() })
  })
  const picked = (parent: string) => {
    const separator = parent.includes('\\') ? '\\' : '/'
    edit(`${parent.replace(/[\\/]+$/u, '')}${separator}${props.name}`)
  }
  const choose = async () => {
    if (busy() || !canChoose() || !bridge) return
    setChoosing(true)
    setError(undefined)
    try {
      const parent = await bridge.chooseDirectory(folderUrl)
      if (!disposed && parent) picked(parent)
    } catch { if (!disposed) setError(message('projects.new.folderFailed')) }
    finally { if (!disposed) setChoosing(false) }
  }
  const apply = async () => {
    if (busy()) return
    if (props.jobs.blocked()) { setError(message('installations.jobs.failed')); return }
    setInvalid(undefined)
    setError(undefined)
    if (!destination().trim()) { setInvalid(message('installations.move.empty-destination')); input.focus(); return }
    const started = await props.jobs.start({ operation: 'move', root: props.root, destination: destination().trim() })
    if (disposed) return
    if (started) {
      props.onDismiss()
      return
    }
    const refusal = props.jobs.refusal()
    if (!refusal) return
    const known = ['empty-destination', 'destination-exists', 'parent-missing', 'insufficient-space', 'inside-installation']
    if (known.includes(refusal.code) && (refusal.code !== 'insufficient-space' || typeof refusal.neededBytes === 'number')) {
      setInvalid(message(`installations.move.${refusal.code}`, { size: formatByteSize(refusal.neededBytes ?? 0) }))
      input.focus()
    } else setError(message('installations.move.failed'))
  }
  return <ProductDialog title={message('installations.move.title', { name: props.name })} pending={busy()} onDismiss={props.onDismiss}
      action={<ProductButton type="submit" form={form} fill="solid">{message('installations.move.apply')}</ProductButton>}>
      <Show when={error() ?? props.jobs.error()}>{(problem) => <ProductErrorBanner onDismiss={() => { setError(undefined); props.jobs.dismissError() }}>{problem()}</ProductErrorBanner>}</Show>
      <form id={form} class="dinkster-stack" noValidate onSubmit={(event) => { event.preventDefault(); void apply() }}>
        <ProductPanel fill="quiet"><ProductProjectSection title={message('installations.move.from')}
          aside={size() === null ? undefined : formatByteSize(size()!)}><ProductPath value={props.root} /></ProductProjectSection></ProductPanel>
        <ProductPanel fill="quiet"><ProductProjectSection title={message('installations.move.to')}
          aside={free() === null ? undefined : message('installations.move.free', { size: formatByteSize(free()!) })}>
          <ProductField label={message('installations.folder')} error={invalid() ?? ''}>{(attributes) => <ProductTextInput {...attributes}
            ref={input} value={destination()} autofocus required readOnly={busy()} onInput={(event) => edit(event.currentTarget.value)} />}</ProductField>
          <Show when={canChoose()}><ProductTextButton label={message('installations.move.chooseFolder')} disabled={busy()} onClick={() => { void choose() }} /></Show>
        </ProductProjectSection></ProductPanel>
      </form>
    </ProductDialog>
}
