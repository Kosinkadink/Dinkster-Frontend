import { createSignal, For, Show } from 'solid-js'
import { formatByteSize } from '@dinkster/core'
import { requestFailure, requestFetch } from '@dinkster/client'
import {
  createPageLoad, ProductButton, ProductDialog, ProductErrorBanner, ProductNotice,
  ProductPageLoad, ProductPanel, ProductPath, ProductProjectSection,
} from '@dinkster/ui'
import { useAppMessage } from '../locale.js'
import type { createInstallationJobs, InstallationRefusal } from './InstallationRestore.js'

const fetchRequest = requestFetch((url, init) => fetch(url, init))

interface RemovalPlan {
  readonly id: string
  readonly sizeBytes: number | null
  readonly deletedManagedSoftware: readonly { readonly path: string; readonly sizeBytes: number | null }[]
  readonly retainedUserFiles: readonly { readonly path: string; readonly reason: string }[]
  readonly retainedSharedSoftware: readonly {
    readonly path: string
    readonly reason: string
    readonly installations: readonly { readonly root: string; readonly name: string }[]
  }[]
  readonly folder: { readonly path: string; readonly removeIfEmpty: true }
  readonly refusal: InstallationRefusal | null
}

export function InstallationRemove(props: {
  readonly root: string
  readonly name: string
  readonly running: boolean
  readonly jobs: ReturnType<typeof createInstallationJobs>
  readonly onDismiss: () => void
}) {
  const message = useAppMessage()
  const page = createPageLoad<RemovalPlan>()
  const [invalid, setInvalid] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const read = async () => {
    setInvalid(true)
    setError(undefined)
    try {
      const response = await fetchRequest('/supervisor/installations/remove/plan', {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ root: props.root }),
      })
      if (!response.ok) throw await requestFailure(response, true, { logDetail: true })
      const result = await response.json() as { plan: RemovalPlan }
      await props.jobs.refresh()
      setInvalid(false)
      return result.plan
    } catch {
      throw new Error(message('installations.remove.readFailed'))
    }
  }
  const apply = async () => {
    const plan = page.value()
    if (!plan || plan.refusal || invalid() || page.pending() || page.error() || props.jobs.blocked()) return
    if (await props.jobs.start({ operation: 'remove', planId: plan.id })) props.onDismiss()
    else {
      setInvalid(true)
      setError(message(props.jobs.refusal()?.code === 'plan-changed'
        ? 'installations.remove.changed' : 'installations.remove.failed'))
    }
  }
  const size = (bytes: number | null) => bytes === null ? message('installations.sizeUnknown') : formatByteSize(bytes)
  void page.load(read)
  return <ProductDialog title={message('installations.remove.title', { name: props.name })}
    pending={props.jobs.changing()} onDismiss={props.onDismiss}
    action={<ProductButton intent="remove" fill="solid"
      disabled={!page.value() || Boolean(page.value()?.refusal) || invalid() || page.pending() || Boolean(page.error()) || props.jobs.blocked()}
      onClick={() => { void apply() }}>{message(props.running ? 'installations.remove.stopAndRemove' : 'installations.remove.apply')}</ProductButton>}>
    <Show when={error()}>{(problem) => <ProductErrorBanner onDismiss={() => setError(undefined)}>{problem()}</ProductErrorBanner>}</Show>
    <Show when={props.jobs.page.error()}><ProductNotice>{message('installations.jobs.unresolved')}</ProductNotice>
      <ProductButton disabled={props.jobs.page.pending()} onClick={() => { void props.jobs.refresh() }}>{message('setup.retry')}</ProductButton>
    </Show>
    <Show when={(invalid() || page.value()?.refusal) && !page.pending() && !page.error()}>
      <ProductButton disabled={props.jobs.changing()} onClick={() => { void page.load(read) }}>{message('installations.remove.review')}</ProductButton>
    </Show>
    <ProductPageLoad page={page} read={read} loadingLabel={message('installations.remove.loading')}>
      {(plan) => <>
        <Show when={plan.refusal}><ProductNotice>{message('installations.remove.unsafe')}</ProductNotice></Show>
        <ProductPanel fill="quiet"><ProductProjectSection title={message('installations.remove.deleted')} aside={size(plan.sizeBytes)}>
          <ProductNotice>{message('installations.remove.software')}</ProductNotice>
          <For each={plan.deletedManagedSoftware}>{(item) => <ProductProjectSection title={size(item.sizeBytes)}>
            <ProductPath value={item.path} />
          </ProductProjectSection>}</For>
          <ProductPath value={plan.folder.path} />
          <ProductNotice>{message('installations.remove.emptyFolder')}</ProductNotice>
        </ProductProjectSection></ProductPanel>
        <ProductPanel fill="quiet"><ProductProjectSection title={message('installations.remove.kept')}>
          <ProductNotice>{message('installations.remove.userFiles')}</ProductNotice>
          <For each={plan.retainedUserFiles}>{(item) => <ProductPath value={item.path} />}</For>
          <For each={plan.retainedSharedSoftware}>{(item) => <ProductProjectSection
            title={message('installations.remove.shared', { names: item.installations.map((installation) => installation.name).join(', ') })}>
            <ProductPath value={item.path} />
          </ProductProjectSection>}</For>
        </ProductProjectSection></ProductPanel>
      </>}
    </ProductPageLoad>
  </ProductDialog>
}
