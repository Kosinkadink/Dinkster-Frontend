import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from 'solid-js'
import X from 'lucide-solid/icons/x'
import LogIn from 'lucide-solid/icons/log-in'
import LogOut from 'lucide-solid/icons/log-out'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import KeyRound from 'lucide-solid/icons/key-round'
import Save from 'lucide-solid/icons/save'
import { createSerialMutation, type DinksterConnection, type ModelProviderSignIn, type ModelProviderStatus } from '@dinkster/client'
import { createPageLoad, PageLoadError, ProductInlineProblem, ProductPageAnswer, ProductReservedControl, ProductButton, ProductConfirmation, ProductField, ProductLink, ProductNotice, ProductTextInput, useProductStrings } from '@dinkster/ui'
import { dataChanged } from './data-invalidation.js'
import { useAppMessage } from './locale.js'
import { pageLoadFailure } from './request-failure.js'
import { engineRead } from './engine-reads.js'
import { useSignal } from './solid-adapter.js'

export type ModelProviderConnection = ({ readonly api: { readonly models: Pick<DinksterConnection["api"]["models"], "providerCredentials" | "saveProviderCredentials" | "clearProviderCredentials" | "startProviderSignIn" | "pollProviderSignIn" | "cancelProviderSignIn"> } }) & Partial<Pick<DinksterConnection, 'principalGeneration'>>

export function ModelProvider(props: { readonly connection: ModelProviderConnection; readonly backendUrl?: string; readonly onChanged?: () => void; readonly onPendingChange?: (pending: boolean) => void }) {
  const message = useAppMessage()
  const strings = useProductStrings()
  const page = createPageLoad<ModelProviderStatus | undefined>()
  const status = page.value
  const [flow, setFlow] = createSignal<ModelProviderSignIn>()
  const [working, setBusy] = createSignal(false)
  const busy = () => working() || page.pending()
  const [fallback, setFallback] = createSignal(false)
  const [token, setToken] = createSignal('')
  const [forgetting, setForgetting] = createSignal(false)
  const [error, setError] = createSignal(false)
  let generation = 0
  const mutation = createSerialMutation()
  let timer: ReturnType<typeof setTimeout> | undefined
  let active: ModelProviderSignIn | undefined
  let connection: ModelProviderConnection
  const principal = createMemo(() => props.connection.principalGeneration ? useSignal(props.connection.principalGeneration) : () => 0)
  const readStatus = async (initial = false) => {
    if (!initial && (working() || active)) return page.value()
    const owner = generation
    const target = connection
    setError(false)
    try {
      const value = await engineRead(target.api.models, 'providerCredentials', target)()
      if (owner !== generation) return page.value()
      if (!initial) { setForgetting(false); setFallback(false); props.onChanged?.() }
      return value
    } catch (cause) {
      if (owner !== generation) return page.value()
      throw pageLoadFailure(cause, message('modelProvider.checkFailed'))
    }
  }
  const stop = () => {
    clearTimeout(timer)
    const previous = active
    active = undefined
    setFlow(undefined)
    if (previous) void connection.api.models.cancelProviderSignIn(previous.flowId).catch(() => undefined)
  }
  const poll = (current: ModelProviderSignIn, owner: number, interval: number) => {
    timer = setTimeout(async () => {
      if (owner !== generation || active !== current) return
      try {
        const result = await connection.api.models.pollProviderSignIn(current.flowId)
        if (owner !== generation || active !== current) return
        if (result.status === 'pending') { poll(current, owner, result.interval ?? interval); return }
        dataChanged(connection, 'model-provider')
        const next = await engineRead(connection.api.models, 'providerCredentials', connection)()
        if (owner !== generation || active !== current) return
        await page.load(async () => next, { cache: engineRead(connection.api.models, 'providerCredentials', connection).retained })
        if (owner !== generation || active !== current) return
        active = undefined
        setFlow(undefined)
        props.onChanged?.()
      } catch {
        if (owner === generation && active === current) { stop(); setError(true) }
      }
    }, interval * 1000)
  }
  createEffect(() => {
    const next = props.connection
    principal()()
    const backend = props.backendUrl
    void backend
    generation++
    const owner = generation
    connection = next
    setToken(''); setFlow(undefined); setBusy(false); setError(false); setFallback(false); setForgetting(false)
    untrack(() => { props.onPendingChange?.(true); void page.load(() => readStatus(true), { retainValue: false, cache: engineRead(next.api.models, 'providerCredentials', next).retained }).then(() => {
      if (owner === generation) props.onPendingChange?.(false)
    }) })
    onCleanup(() => { generation++; stop(); setToken('') })
  })
  const perform = async (action: () => Promise<ModelProviderStatus>) => {
    if (busy() || active) return
    const owner = generation
    const target = connection
    dataChanged(target, 'model-provider')
    setBusy(true); setError(false)
    await mutation.run(async () => {
      try {
        const value = await action()
        if (owner !== generation) return
        await page.load(async () => value, { cache: engineRead(target.api.models, 'providerCredentials', target).retained })
        if (owner !== generation) return
        setForgetting(false); setFallback(false); props.onChanged?.()
      } catch {
        if (owner === generation) setError(true)
      }
      finally { if (owner === generation) setBusy(false) }
    })
  }
  const refresh = () => { if (!busy() && !active) void page.load(() => readStatus(), { cache: engineRead(connection.api.models, 'providerCredentials', connection).retained }) }
  const signIn = async () => {
    if (busy() || active) return
    const owner = generation
    const target = connection
    setBusy(true); setError(false); setToken('')
    const url = new URL(props.backendUrl || '/', window.location.href)
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
    try {
      const next = await target.api.models.startProviderSignIn(local ? 'pkce' : 'device')
      if (owner !== generation) { void target.api.models.cancelProviderSignIn(next.flowId).catch(() => undefined); return }
      active = next; setFlow(next)
      poll(next, owner, next.method === 'device' ? next.interval : 2)
    } catch { if (owner === generation) setError(true) }
    finally { if (owner === generation) setBusy(false) }
  }
  const cancel = async () => {
    const current = active
    if (!current || busy()) return
    const owner = generation
    setBusy(true)
    try {
      await connection.api.models.cancelProviderSignIn(current.flowId)
      if (owner !== generation || active !== current) return
      clearTimeout(timer); active = undefined; setFlow(undefined)
    } catch { if (owner === generation) setError(true) }
    finally { if (owner === generation) setBusy(false) }
  }
  const save = () => {
    const value = token()
    setToken('')
    void perform(() => connection.api.models.saveProviderCredentials(value))
  }
  const Actions = (props: { reserve?: boolean }) => <div class="dinkster-actions">
    <ProductButton icon={LogIn} disabled={busy()} onClick={() => void signIn()}>{message('modelProvider.signIn')}</ProductButton>
    <ProductButton icon={RotateCw} disabled={busy()} onClick={refresh}>{message('modelProvider.refresh')}</ProductButton>
    <ProductButton icon={KeyRound} disabled={busy()} onClick={() => { setFallback(!fallback()); setToken(''); setForgetting(false) }}>{message('modelProvider.fallback')}</ProductButton>
    <Show when={props.reserve || status()?.configured || status()?.expired}><ProductButton icon={LogOut} disabled={busy()} onClick={() => { setForgetting(true); setFallback(false); setToken('') }}>{message('modelProvider.forget')}</ProductButton></Show>
  </div>
  const StatusProblem = () => <Show when={page.error()}>{(cause) => <ProductInlineProblem message={cause().message} retryPresentation="text"
    onRetry={status() === undefined && (!(cause() instanceof PageLoadError) || (cause() as PageLoadError).retryable) ? refresh : undefined} retryPending={busy()} />}</Show>
  return <section class="dinkster-stack dinkster-model-provider" data-testid="model-provider">
    <h4 class="dinkster-heading">{message('modelProvider.title')}</h4>
    <Show when={error()}><ProductNotice tone="error" dismissLabel={message('modelProvider.dismiss')} onDismiss={() => setError(false)}>{message('modelProvider.error')}</ProductNotice></Show>
    <div class="dinkster-stack">
    <ProductReservedControl layout="block" visible={false} fallback={<ProductPageAnswer page={page} arrival="none" fallback={
      <p class="dinkster-description"><Show when={page.error()} fallback={<Show when={page.loading()}><span class="dinkster-metadata" role="status">{strings.loading}</span></Show>}><span><StatusProblem /></span></Show></p>
    }>
    <div class="dinkster-stack"><p class="dinkster-description" role="status">{message(status()?.expired ? 'modelProvider.expired' : status()?.configured ? 'modelProvider.connected' : 'modelProvider.disconnected')}</p><StatusProblem /></div>
    </ProductPageAnswer>}>
      <div class="dinkster-stack"><p class="dinkster-description">{message('modelProvider.expired')}</p><ProductInlineProblem message={message('modelProvider.checkFailed')} /></div>
    </ProductReservedControl>
    <ProductReservedControl layout="block" visible={false} fallback={<Show when={page.value() !== undefined && !flow()}><Actions /></Show>}><Actions reserve /></ProductReservedControl>
    </div>
    <Show when={flow()}>{(current) => <>
      <ProductNotice tone="info">{message('modelProvider.pending')}</ProductNotice>
      <Show when={current().method === 'device'}><div class="dinkster-stack"><span class="dinkster-description">{message('modelProvider.code')}</span><code class="dinkster-mono">{current().method === 'device' ? (current() as Extract<ModelProviderSignIn, { method: 'device' }>).userCode : ''}</code></div></Show>
      <ProductLink href={current().method === 'pkce' ? (current() as Extract<ModelProviderSignIn, { method: 'pkce' }>).authorizationUrl : (current() as Extract<ModelProviderSignIn, { method: 'device' }>).verificationUri} target="_blank" rel="noopener noreferrer">{message('modelProvider.open')}</ProductLink>
      <ProductButton icon={X} disabled={busy()} onClick={() => void cancel()}>{message('modelProvider.cancel')}</ProductButton>
    </>}</Show>
    <Show when={fallback() && !flow()}><div class="dinkster-stack">
      <ProductField label={message('modelProvider.token')}>{(attributes) => <ProductTextInput id={attributes.id} type="password" autocomplete="off" value={token()} disabled={busy()} onInput={(event) => setToken(event.currentTarget.value)} />}</ProductField>
      <ProductButton icon={Save} fill="solid" disabled={busy() || !token().trim()} onClick={save}>{message('modelProvider.save')}</ProductButton>
    </div></Show>
    <Show when={forgetting()}><ProductConfirmation surface="inherit" consequence={message('modelProvider.forgetNotice')}
      actionIcon={LogOut} actionLabel={message('modelProvider.forget')} intent="remove" pending={busy()}
      onCancel={() => setForgetting(false)} onConfirm={() => void perform(() => connection.api.models.clearProviderCredentials())} /></Show>
  </section>
}
