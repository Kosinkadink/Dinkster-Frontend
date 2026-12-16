import { createSignal, For, onCleanup, Show } from 'solid-js'
import { SPACED_DASH } from '@dinkster/core/display-tokens'
import { copyText, ProductCommandBlock, ProductNotice, ProductScrollbar } from '@dinkster/ui'
import Check from 'lucide-solid/icons/check'
import Eye from 'lucide-solid/icons/eye'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import X from 'lucide-solid/icons/x'
import { PackInstallError, PackPreparationError, type PackInstallPlan, type PackPreparationProgress } from '@dinkster/client'
import type { AppState } from './app-state.js'
import type { CatalogNode } from './node-catalog.js'
import { ProductModalSurface as ModalSurface } from '@dinkster/ui'
import { ProductButton } from './ProductControls.js'
import { ProductActionFooter } from './ProductForm.js'
import { PackPreparationStatus } from './PackPreparationStatus.js'
import { SchemaPreview } from './SchemaPreview.js'
import { useAppMessage } from './locale.js'
import { isNativeProjectBackend } from './desktop-bridge.js'
import { failureMessage, ProjectNeedsCheckError } from './request-failure.js'
import { activeProjectId } from './projects.js'

export function NodeInstallPrompt(props: { readonly app: AppState; readonly request: CatalogNode & { readonly backendId: string } }) {
  const message = useAppMessage()
  const [plan, setPlan] = createSignal<PackInstallPlan>()
  const [busy, setBusy] = createSignal(false)
  const [progress, setProgress] = createSignal<PackPreparationProgress>()
  const [preparing, setPreparing] = createSignal(false)
  const [checkFailed, setCheckFailed] = createSignal(false)
  const [status, setStatus] = createSignal(props.app.nodeInstallUncertain.has(props.request.backendId) ? message('search.installUnknown') : '')
  const [applied, setApplied] = createSignal(false)
  const [uncertain, updateUncertain] = createSignal(props.app.nodeInstallUncertain.has(props.request.backendId))
  const setUncertain = (value: boolean) => {
    if (value) props.app.nodeInstallUncertain.set(props.request.backendId, props.request.schema.type)
    else props.app.nodeInstallUncertain.delete(props.request.backendId)
    updateUncertain(value)
  }
  let controller: AbortController | undefined
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  let expiresAt = 0
  let disposed = false
  onCleanup(() => { disposed = true; controller?.abort(); clearTimeout(expiryTimer) })
  const close = () => { props.app.nodeInstallRequest.set(undefined) }
  const expire = () => {
    setPlan(undefined)
    setStatus(message('search.installExpired'))
  }
  const backend = () => {
    const tab = props.app.activeTab()
    const current = tab === undefined ? undefined : props.app.backendForTab(tab)
    if (current?.id !== props.request.backendId || props.app.nodeInstallRequest.get() !== props.request) {
      throw new Error(message('search.installBackendChanged'))
    }
    return current
  }
  const failure = (error: unknown) => {
    if (disposed) return
    if (error instanceof ProjectNeedsCheckError) { setCheckFailed(true); return }
    const explanation = error instanceof PackPreparationError || error instanceof Error &&
      [message('search.installBackendChanged'), message('projectNeeds.changed')].includes(error.message)
    setStatus(explanation ? error.message : error instanceof PackInstallError && error.status === 404
      ? message('search.installUnavailable') : failureMessage(error))
  }
  const review = async () => {
    if (busy() || applied() || uncertain()) return
    controller = new AbortController()
    clearTimeout(expiryTimer)
    setBusy(true); setPlan(undefined); setStatus(''); setCheckFailed(false); setProgress(undefined); setPreparing(true)
    try {
      const target = backend()
      if (isNativeProjectBackend(target.baseUrl, activeProjectId())) {
        await props.app.projectNeeds.checkProjectNeeds(target, [{ pack: props.request.pack.name, version: props.request.pack.version }],
          () => !disposed && props.app.nodeInstallRequest.get() === props.request)
        backend()
        const needs = props.app.projectNeeds.projectNeedsReview.get()
        if (needs?.backend !== target || !needs.current()) throw new Error(message('projectNeeds.changed'))
        if (!disposed) close()
        return
      }
      const result = await target.connection.planPackInstall([{ pack: props.request.pack.name, version: props.request.pack.version }], controller.signal,
        (value) => { backend(); if (!disposed) setProgress(value) })
      backend()
      if (!disposed) {
        expiresAt = Date.now() + result.expiresInSeconds * 1000
        if (Date.now() >= expiresAt) expire()
        else {
          setPlan(result)
          expiryTimer = setTimeout(expire, Math.min(expiresAt - Date.now(), 2_147_483_647))
        }
      }
    } catch (error) { failure(error) }
    finally { if (!disposed) { setBusy(false); setPreparing(false) } }
  }
  const install = async () => {
    const confirmed = plan()
    if (busy() || applied() || uncertain() || confirmed?.confirmation === undefined) return
    if (Date.now() >= expiresAt) { expire(); return }
    clearTimeout(expiryTimer)
    controller = new AbortController()
    setBusy(true); setPlan(undefined); setStatus('')
    try {
      const target = backend()
      setUncertain(true)
      await target.connection.applyPackInstall(confirmed.confirmation, controller.signal)
      if (disposed) return
      setUncertain(false)
      setApplied(true)
      await props.app.refreshBackendSchemas(target)
      backend()
      if (!disposed) setStatus(target.registry.get()?.resolve(props.request.schema.type) === undefined
        ? message('search.installRefreshPending') : message('search.installComplete'))
    } catch (error) {
      if (!disposed) {
        const rejected = error instanceof PackInstallError && (
          [400, 401, 403, 404].includes(error.status)
          || (error.status === 409 && ['invalid-confirmation', 'plan-stale', 'install-in-progress', 'composition-in-progress'].includes(String(error.body?.['error']))))
        if (rejected) setUncertain(false)
        if (uncertain()) setStatus(message('search.installUnknown'))
        else failure(error)
      }
    }
    finally { if (!disposed) setBusy(false) }
  }
  const copyCommand = async (reviewed: PackInstallPlan, command: string) => {
    if (plan() !== reviewed) throw new Error(message('search.installExpired'))
    if (Date.now() >= expiresAt) { expire(); throw new Error(message('search.installExpired')) }
    setStatus('')
    try {
      backend()
    } catch (error) {
      if (!disposed && plan() === reviewed) {
        setPlan(undefined); clearTimeout(expiryTimer)
        failure(error)
      }
      throw error
    }
    await copyText(command)
    try { backend() }
    catch (error) {
      if (!disposed && plan() === reviewed) {
        setPlan(undefined); clearTimeout(expiryTimer)
        failure(error)
      }
      throw error
    }
  }
  const refresh = async () => {
    if (busy()) return
    setBusy(true)
    try {
      const target = backend()
      await props.app.refreshBackendSchemas(target)
      backend()
      const pendingType = props.app.nodeInstallUncertain.get(props.request.backendId) ?? props.request.schema.type
      if (!disposed && target.schemaState.get().status === 'ready' && target.registry.get()?.resolve(pendingType) !== undefined) {
        setUncertain(false)
        const installed = target.registry.get()?.resolve(props.request.schema.type) !== undefined
        setApplied(installed); setStatus(installed ? message('search.installComplete') : '')
        if (installed) { setPlan(undefined); clearTimeout(expiryTimer) }
      }
    } catch (error) { failure(error) }
    finally { if (!disposed) setBusy(false) }
  }
  return <ModalSurface title={message('search.installTitle')} modalId="node-install" onRequestClose={close}>
    <div class="search-result-preview">
      <Show when={checkFailed()}><ProductNotice>{message('projectNeeds.checkFailed')}</ProductNotice></Show>
      <h2>{props.request.schema.displayName}</h2>
      <p>{props.request.pack.displayName}{SPACED_DASH}{props.request.pack.version}{SPACED_DASH}{message(uncertain() ? 'search.installUnknownTitle' : applied() ? 'search.installed' : 'search.notInstalled')}</p>
      <SchemaPreview schema={props.request.schema} widgets={props.app.widgetRegistryForTab(props.app.activeTab())} />
      <p>{props.request.schema.description}</p>
      <dl><div><dt>{message('search.platforms')}</dt><dd>{props.request.pack.platforms.join(', ')}</dd></div></dl>
      <Show when={!applied() && !uncertain()}><p>{message('search.installRequired')}</p></Show>
      <Show when={plan()} keyed>{(value) => <>
        <pre class="node-install-review">{value.review}</pre>
        <Show when={value.commands} fallback={
          <ProductButton icon={Check} variant="primary" disabled={busy()} onClick={() => { void install() }}>{message('search.installConfirm')}</ProductButton>
        }>{(commands) => <>
          <p>{message('search.installTerminalHint')}</p>
          <div class="dinkster-command-list" data-testid="node-install-commands"><For each={commands()}>{(command) =>
            <ProductCommandBlock value={command} disabled={busy()} copy={(text) => copyCommand(value, text)} />
          }</For></div>
        </>}</Show>
      </>}</Show>
      <p role="status">{preparing() ? <PackPreparationStatus progress={progress()} /> : busy() ? message('search.installWorking') : status()}</p>
      <Show when={busy() && uncertain()}><p>{message('search.installCancelWarning')}</p></Show>
      <ProductActionFooter>
        <Show when={!applied() && !uncertain() && !preparing()}><ProductButton icon={Eye} disabled={busy()} onClick={() => { void review() }}>{message('search.installReview')}</ProductButton></Show>
        <Show when={(uncertain() || plan()?.commands !== undefined) && !busy()}><ProductButton icon={RotateCw} onClick={() => { void refresh() }}>{message('search.installRefresh')}</ProductButton></Show>
        <ProductButton icon={X} labels={[message('search.installCancelWaiting'), message('search.close')]} onClick={close}>{message(busy() ? 'search.installCancelWaiting' : 'search.close')}</ProductButton>
      </ProductActionFooter>
    </div>
    <ProductScrollbar />
  </ModalSurface>
}
