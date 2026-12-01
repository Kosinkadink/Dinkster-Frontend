import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import Ellipsis from 'lucide-solid/icons/ellipsis'
import { Database, FolderOpen, Plug, Server, SlidersHorizontal, Trash2, X } from 'lucide-solid'
import type { Diagnostic } from '@dinkster/core'
import { ProductButton, ProductConfirmation, ProductErrorBanner, ProductFacts, ProductFieldError, ProductList, ProductListRow, ProductMenu, ProductPanelMessage, ProductTextButton } from '@dinkster/ui'
import type { AppState, Backend } from './app-state.js'
import { backendConnectionStatus, canonicalBackendUrl } from './app-state.js'
import { ConnectionCredentialControls, createConnectionProfiles } from './ConnectionProfiles.js'
import { validProfileUrl } from './connection-profiles.js'
import { useAppMessage } from './locale.js'
import { ProductField } from './ProductForm.js'
import { ProductTextInput } from './ProductControls.js'
import { useSignal } from './solid-adapter.js'
import { failureMessage } from './request-failure.js'
import { EngineRestartConfirmation, engineHasRunningOrQueuedWork } from './EngineRestartConfirmation.js'

function ConnectionFailureMessage(props: { readonly app: AppState; readonly diagnostic?: Diagnostic | undefined; readonly name?: string | undefined; readonly duplicateName?: string | undefined }) {
  const message = useAppMessage()
  const problems = useSignal(props.app.problems)
  const kind = () => {
    if (props.diagnostic?.code === 'backend.unreachable') return 'unanswered'
    if (props.diagnostic?.code === 'backend.duplicate') return 'duplicate'
    if (props.diagnostic?.code !== 'backend.unrecognized') return 'addFailed'
    const status = props.diagnostic.data?.['status']
    if (status === 401 || status === 403) return 'access'
    if (status === 429 || (typeof status === 'number' && status >= 500)) return 'server'
    return 'unrecognized'
  }
  const showDetails = () => ['unrecognized', 'server', 'addFailed'].includes(kind()) && props.diagnostic !== undefined &&
    problems().some((problem) => problem.code === props.diagnostic!.code && problem.message === props.diagnostic!.message)
  // Saved profiles and live backends share a URL row, so a racing add is not another visible row.
  const duplicateName = () => props.duplicateName ?? (props.name === undefined && typeof props.diagnostic?.data?.['name'] === 'string' ? props.diagnostic.data['name'] : undefined)
  return <span>{kind() === 'duplicate' || props.duplicateName !== undefined
    ? message(duplicateName() ? 'backendsPanel.error.duplicateNamed' : 'backendsPanel.error.duplicate', { name: duplicateName() ?? '' })
    : message(props.name === undefined ? `backendsPanel.error.${kind()}`
    : `connectionProfiles.error.${kind() === 'addFailed' ? 'connect' : kind()}`, { name: props.name ?? '' })}
    <Show when={showDetails()}>{' '}<ProductTextButton label={message('backendsPanel.action.showProblem')} onClick={() => props.app.showProblem(props.diagnostic!)} /></Show>
  </span>
}

function BackendAddress(props: { readonly value: string }) {
  const address = createMemo(() => props.value.match(/^(https?:\/\/)(\[[^\]]+\]|[^/:]+)(:\d+)?(.*)$/i))
  const path = () => (address()?.[4] ?? props.value).split(/(?=\/)/).filter(Boolean)
  return <code class="backend-address">
    <Show when={address()}>{(parts) => <>
      <span class="backend-address-host"><For each={`${parts()[1]}${parts()[2]}`.split(/(?<=\.)/)}>{(part) => <span>{part}</span>}</For></span>
      <Show when={parts()[3]}>{(port) => <span>{port()}</span>}</Show>
    </>}</Show>
    <For each={path()}>{(part) => <span>{part}</span>}</For>
  </code>
}

function BackendRow(props: {
  readonly app: AppState
  readonly url: string
  readonly name: string
  readonly backend: Backend | undefined
  readonly defaultBackend: Backend
  readonly connections: ReturnType<typeof createConnectionProfiles>
  readonly activeBackendId?: string | undefined
  readonly tick: () => number
  readonly onOpenStorage?: ((backend: Backend) => void) | undefined
  readonly onOpenResources?: ((backend: Backend) => void) | undefined
  readonly onOpenSettings?: ((backend: Backend) => void) | undefined
  readonly removing: boolean
  readonly onRemove: () => void
  readonly onCancelRemove: () => void
}) {
  const message = useAppMessage()
  const problems = useSignal(props.app.problems)
  const [busy, setBusy] = createSignal(false)
  const [editingToken, setEditingToken] = createSignal(false)
  const [error, setError] = createSignal('')
  const [connectFailed, setConnectFailed] = createSignal(false)
  const [connectionFailure, setConnectionFailure] = createSignal<Diagnostic>()
  const [opened, setOpened] = createSignal(props.backend?.id === (props.activeBackendId ?? props.defaultBackend.id))
  const [confirmRestart, setConfirmRestart] = createSignal(false)
  let retired = false
  onCleanup(() => { retired = true })
  const status = () => { props.tick(); return props.backend ? backendConnectionStatus(props.backend) : 'disconnected' }
  const connectionStatus = () => { props.tick(); return props.backend?.connection.status.get() ?? 'disconnected' }
  createEffect(() => {
    if (connectionStatus() !== 'connected') return
    setConnectFailed(false)
    setConnectionFailure(undefined)
  })
  const registry = () => { props.tick(); return props.backend?.registry.get() }
  const schemaState = () => { props.tick(); return props.backend?.schemaState.get() }
  const supervisor = () => { props.tick(); return props.backend?.supervisor.get() }
  const engineDetail = () => {
    const engine = supervisor()
    if (engine?.state === 'failed') {
      switch (engine.reason?.code) {
        case 'engine-exited-during-startup': return message('backendsPanel.engine.failure.startupExit')
        case 'engine-exited': return message('backendsPanel.engine.failure.exit')
        case 'startup-timeout': return message('backendsPanel.engine.failure.timeout')
        case 'engine-unresponsive': return message('backendsPanel.engine.failure.unresponsive')
        default: return message('backendsPanel.engine.failure.start')
      }
    }
    const detail = engine?.detail?.trim()
    if (!detail || detail.toLowerCase() === engine?.state || (engine?.state === 'ready' && detail.toLowerCase() === 'engine healthy')) return undefined
    return detail
  }
  const perform = async (action: () => Promise<unknown>) => {
    if (busy() || props.connections.busy()) return
    setBusy(true)
    setError('')
    setConnectFailed(false)
    setConnectionFailure(undefined)
    try { await action() }
    catch (cause) { setError(failureMessage(cause)) }
    finally { setBusy(false) }
  }
  const connect = async () => {
    if (props.backend) await props.app.startBackend(props.backend)
    else if (!await props.app.addBackendByUrl(props.url, { label: props.name, reuseExisting: true, onFailure: setConnectionFailure })) setConnectFailed(true)
  }
  const tokenSaved = () => {
    if (retired || registry()) return
    void perform(() => connectionStatus() === 'connected'
      ? props.app.refreshBackendSchemas(props.backend!)
      : connect())
  }
  const remove = async () => {
    const backend = props.backend
    if (!await props.connections.remove(props.url)) return
    props.app.clearBackendConnectionProblems(props.url)
    if (backend && props.app.backends.get().includes(backend)) props.app.removeBackend(backend.id)
    props.onCancelRemove()
  }
  const restart = async (confirmed = false) => {
    const backend = props.backend
    if (!backend || backend.protocol !== 'dinkster') return
    const principal = backend.connection.principalGeneration.get()
    await perform(async () => {
      if (!confirmed && backend.supervisor.get()?.state === 'ready') {
        const hasWork = await engineHasRunningOrQueuedWork(backend.connection)
        if (retired || !props.app.backends.get().includes(backend) || principal !== backend.connection.principalGeneration.get()) return
        if (hasWork) { setConfirmRestart(true); return }
      }
      setConfirmRestart(false)
      await props.app.restartEngine(backend)
    })
  }
  const summary = () => {
    if (status() === 'connecting' || status() === 'reconnecting') return message(`backendsPanel.connection.${status()}`)
    if (schemaState()?.status === 'error') return message('backendsPanel.schema.failed')
    if (status() === 'disconnected') return message('backendsPanel.connection.disconnected')
    const kind = message('backendsPanel.protocol.dinkster')
    return registry() ? `${kind}, ${message('backendsPanel.schema.available', { count: registry()!.schemas.size })}` : kind
  }
  const problem = () => status() === 'reconnecting' || schemaState()?.status === 'error'
  const schemaFailure = () => {
    const state = schemaState()
    return state?.status === 'error' ? state : undefined
  }
  const detailedProblem = () => {
    const failure = schemaFailure()
    const diagnostic = failure?.diagnostic
    return diagnostic && ['server', 'unreadable', 'packs'].includes(failure.reason ?? 'unreadable') &&
      problems().some((entry) => entry.origin === diagnostic.origin && entry.code === diagnostic.code && entry.message === diagnostic.message)
      ? diagnostic : undefined
  }
  return <ProductListRow testId="backend-row" dataAttributes={{ 'data-connection': props.backend?.id ?? props.url, 'data-status': status() }}
    title={<span class="backend-row-identity"><strong>{props.name}</strong><span class="backend-row-summary" data-problem={problem() || undefined}>{summary()}</span></span>}
    leading={<span class="backend-state-dot" role="img" aria-label={message(`backendsPanel.connection.${status()}`)} data-status={status()} data-problem={problem() || undefined} />}
    expanded={opened()} onToggle={(value) => { if (!props.removing || !(busy() || props.connections.busy())) setOpened(value) }}
    action={<Show when={!props.removing && (props.backend !== props.defaultBackend || (validProfileUrl(props.url) && props.connections.custody()))}><ProductMenu icon={Ellipsis} iconOnly fill="quiet" label={message('backendsPanel.aria.actions', { backend: props.name })}
      items={[
        ...(validProfileUrl(props.url) && props.connections.custody() ? [{ label: message('backendsPanel.action.changeToken'), disabled: props.connections.busy(), onSelect: () => { setOpened(true); setEditingToken(true) } }] : []),
        ...(props.backend && props.backend !== props.defaultBackend && connectionStatus() !== 'disconnected' ? [{ label: message('backendsPanel.action.disconnect'), disabled: busy() || props.connections.busy(), onSelect: () => props.app.disconnectBackend(props.backend!) }] : []),
        ...(props.backend !== props.defaultBackend && ((validProfileUrl(props.url) && props.connections.custody()) || (props.backend && connectionStatus() !== 'disconnected')) ? ['separator' as const] : []),
        ...(props.backend !== props.defaultBackend ? [{ label: message('backendsPanel.action.remove'), intent: 'remove' as const, disabled: props.connections.busy(), onSelect: () => { setOpened(true); props.onRemove() } }] : []),
      ]} /></Show>}
  >
    <Show when={!props.removing && error()}><ProductErrorBanner onDismiss={() => setError('')}>{error()}</ProductErrorBanner></Show>
    <Show when={props.removing} fallback={<>
          <Show when={connectionStatus() === 'connected' && schemaFailure()}><ProductPanelMessage tone="error" message={message(`backendsPanel.failure.${schemaFailure()?.reason ?? 'unreadable'}`, { name: props.name })} action={
            <><Show when={schemaFailure()?.reason === 'access' && validProfileUrl(props.url) && props.connections.custody()}><ProductTextButton disabled={props.connections.busy()} onClick={() => setEditingToken(true)} label={message('backendsPanel.action.changeToken')} /><span class="dinkster-panel-message-gap">{' '}</span></Show>
              <ProductTextButton disabled={busy()} onClick={() => { void perform(() => props.app.refreshBackendSchemas(props.backend!)) }} data-testid="backend-schema-retry" label={message('common.tryAgain')} />
              <Show when={detailedProblem()}>{(diagnostic) => <><span class="dinkster-panel-message-gap">{' '}</span><ProductTextButton onClick={() => props.app.showProblem(diagnostic())} label={message('backendsPanel.action.showProblem')} /></>}</Show></>
          } /></Show>
          <ProductFacts label={props.name} items={[
            { label: message('backendsPanel.fact.address'), value: props.url ? <BackendAddress value={props.url} /> : message('backendsPanel.sameOrigin') },
            ...(supervisor() ? [{ label: message('backendsPanel.engine.label'), value: <span class="backend-engine-status"><span>{message(`backendsPanel.engine.${supervisor()!.state}`)}</span><Show when={engineDetail()}>{(detail) => <span class="dinkster-metadata">{detail()}</span>}</Show></span> }] : []),
          ]} />
          <div class="backend-row-actions">
            <Show when={connectionStatus() !== 'connected'}>
              <ProductPanelMessage tone={connectFailed() ? 'error' : 'warning'} message={connectFailed()
                ? <ConnectionFailureMessage app={props.app} diagnostic={connectionFailure()} name={props.name} />
                : message('panel.engineNotConnected')} action={
                <ProductTextButton data-testid="profile-connect" disabled={busy() || props.connections.busy()} onClick={() => { void perform(connect) }} label={message('common.tryAgain')} />
              } />
            </Show>
            <Show when={props.backend} keyed>{(backend) => <>
              <Show when={supervisor() !== undefined}><ProductTextButton disabled={busy()} onClick={() => { void restart() }} data-testid="backend-engine-restart" label={message(busy() ? 'backendsPanel.action.restarting' : 'backendsPanel.action.restart')} /></Show>
              <div class="backend-row-destinations">
                <Show when={props.onOpenStorage}><ProductTextButton icon={FolderOpen} onClick={() => props.onOpenStorage?.(backend)} label={message('storagePanel.title')} /></Show>
                <Show when={props.onOpenResources}><ProductTextButton icon={Database} onClick={() => props.onOpenResources?.(backend)} label={message('backendsPanel.resources')} /></Show>
                <Show when={props.onOpenSettings}><ProductTextButton icon={SlidersHorizontal} onClick={() => props.onOpenSettings?.(backend)} label={message('shell.panel.settings.title')} /></Show>
              </div>
            </>}</Show>
          </div>
          <Show when={confirmRestart()}><EngineRestartConfirmation pending={busy()} onCancel={() => setConfirmRestart(false)} onConfirm={() => { void restart(true) }} /></Show>
          <Show when={editingToken()}><ConnectionCredentialControls connections={props.connections} url={props.url} name={props.name} onClose={() => setEditingToken(false)} onSaved={tokenSaved} /></Show>
    </>}>
      <ProductConfirmation title={message('backendsPanel.removeTitle', { backend: props.name })} consequence={message('backendsPanel.removeNotice', { backend: props.name })}
        error={error() || props.connections.error() ? message('backendsPanel.removeFailed', { backend: props.name, reason: error() || props.connections.error() }) : undefined}
        actionLabel={message('backendsPanel.action.remove')} actionIcon={Trash2} intent="remove" pending={busy() || props.connections.busy()} onCancel={props.onCancelRemove} onConfirm={() => { void perform(remove) }} />
    </Show>
  </ProductListRow>
}

export function BackendsPanel(props: {
  readonly app: AppState
  readonly activeBackendId?: string | undefined
  readonly onOpenStorage?: (backend: Backend) => void
  readonly onOpenResources?: (backend: Backend) => void
  readonly onOpenSettings?: (backend: Backend) => void
}) {
  const message = useAppMessage()
  const backends = useSignal(props.app.backends)
  const tick = useSignal(props.app.backendsTick)
  const connections = createConnectionProfiles()
  const [removingUrl, setRemovingUrl] = createSignal<string>()
  const addresses = createMemo(() => [...new Set([...backends().map((backend) => canonicalBackendUrl(backend.baseUrl)), ...connections.profiles().map((profile) => canonicalBackendUrl(profile.url))])])
  const [adding, setAdding] = createSignal(false)
  const [url, setUrl] = createSignal('')
  const [name, setName] = createSignal('')
  const [token, setToken] = createSignal('')
  const [discovering, setDiscovering] = createSignal(false)
  const [addError, setAddError] = createSignal('')
  const [addFailure, setAddFailure] = createSignal<Diagnostic>()
  const [duplicateName, setDuplicateName] = createSignal<string>()
  const addProblemsOwner = Symbol('backend-add-form')
  const cancelAdd = () => {
    props.app.clearProblems(addProblemsOwner)
    setAdding(false); setUrl(''); setName(''); setToken(''); setAddError(''); setAddFailure(undefined); setDuplicateName(undefined)
  }
  onCleanup(() => props.app.clearProblems(addProblemsOwner))
  let panel!: HTMLElement
  onMount(() => {
    const fit = () => {
      if (!panel.isConnected) return
      delete panel.dataset['stackedRows']
      if ([...panel.querySelectorAll<HTMLElement>('.backend-row-identity')].some((identity) => identity.scrollWidth > identity.clientWidth)) {
        panel.dataset['stackedRows'] = ''
      }
    }
    const resize = new ResizeObserver(fit)
    const mutation = new MutationObserver(fit)
    resize.observe(panel)
    mutation.observe(panel.querySelector('.dinkster-list')!, { subtree: true, childList: true, characterData: true })
    document.fonts?.addEventListener('loadingdone', fit)
    fit()
    onCleanup(() => {
      resize.disconnect()
      mutation.disconnect()
      document.fonts?.removeEventListener('loadingdone', fit)
    })
  })
  const nameHint = () => validProfileUrl(url().trim()) ? new URL(url().trim()).host : ''
  const add = async () => {
    if (discovering() || connections.busy()) return
    setAddError('')
    setAddFailure(undefined)
    setDuplicateName(undefined)
    if (!url().trim()) { setAddError('backendsPanel.error.addressRequired'); return }
    const candidate = canonicalBackendUrl(url())
    if (addresses().includes(candidate)) {
      setDuplicateName(backends().find((backend) => canonicalBackendUrl(backend.baseUrl) === candidate)?.label ?? connections.matching(candidate)[0]?.name)
      setAddError('backendsPanel.error.duplicate'); return
    }
    if (!candidate) return
    if ((!candidate.startsWith('/') || token().trim()) && !validProfileUrl(candidate)) { setAddError('connectionProfiles.error.address'); return }
    setDiscovering(true)
    try {
      // Credential custody must succeed before discovery sends authenticated requests.
      // A failed probe keeps the new profile reachable for retry or token removal.
      if (token().trim() && !await connections.saveToken(candidate, name() || candidate, token().trim())) return
      const label = name().trim() || (validProfileUrl(candidate) ? new URL(candidate).host : candidate)
      const added = await props.app.addBackendByUrl(candidate, { label, problemOwner: addProblemsOwner, onFailure: setAddFailure })
      if (added) cancelAdd()
      else setAddError('backendsPanel.error.addFailed')
    } catch { setAddError('backendsPanel.error.addFailed') }
    finally {
      setDiscovering(false)
      if (!panel.isConnected) props.app.clearProblems(addProblemsOwner)
    }
  }
  return <section ref={panel} class="backends-panel" data-testid="backends-panel" aria-label={message('backendsPanel.title')}>
    <div class="backend-toolbar">
      <span class="dinkster-metadata">{message('backendsPanel.count', { count: addresses().length })}</span>
      <ProductButton icon={Server} intent="add" aria-expanded={adding()} disabled={discovering()} onClick={() => { if (adding()) cancelAdd(); else setAdding(true) }}>{message('backendsPanel.addBackend')}</ProductButton>
    </div>
    <Show when={!removingUrl() && connections.error()}><ProductErrorBanner onDismiss={connections.dismissError}>{connections.error()}</ProductErrorBanner></Show>
    <Show when={adding()}><form class="backend-add-form" onSubmit={(event) => { event.preventDefault(); void add() }}>
      <ProductField controlId="backend-address" label={message('backendsPanel.label.address')} layout="stack" invalid={addError() !== ''}>
        <ProductTextInput id="backend-address" data-testid="backend-url-input" inputmode="url" autocomplete="url"
          placeholder={message('backendsPanel.placeholder.address')} value={url()} invalid={addError() !== ''} disabled={discovering()}
          aria-describedby={addError() ? 'backend-add-error' : undefined}
          onInput={(event) => { setUrl(event.currentTarget.value); setAddError('') }} />
      </ProductField>
      <Show when={addError()}><ProductFieldError id="backend-add-error">{addError() === 'backendsPanel.error.duplicate' && !duplicateName()
        ? message('backendsPanel.error.duplicate') : addError() === 'backendsPanel.error.addFailed' || addError() === 'backendsPanel.error.duplicate'
        ? <ConnectionFailureMessage app={props.app} diagnostic={addFailure()} duplicateName={duplicateName()} /> : message(addError())}</ProductFieldError></Show>
      <ProductField controlId="backend-name" label={message('connectionProfiles.label.name')} metadata={message('backendsPanel.optional')} layout="stack">
        <ProductTextInput id="backend-name" data-testid="profile-name-input" placeholder={nameHint()} value={name()} disabled={discovering()} onInput={(event) => setName(event.currentTarget.value)} />
      </ProductField>
      <Show when={connections.custody()}><ProductField controlId="backend-token" label={message('connectionProfiles.label.accessToken')} metadata={message('backendsPanel.optional')} layout="stack">
        <ProductTextInput id="backend-token" data-testid="profile-token-input" type="password" autocomplete="off" value={token()} disabled={discovering()} onInput={(event) => setToken(event.currentTarget.value)} />
      </ProductField></Show>
      <div class="dinkster-actions">
        <ProductButton icon={X} disabled={discovering()} onClick={cancelAdd}>{message('common.cancel')}</ProductButton>
        <ProductButton icon={Plug} labels={[message('connectionProfiles.action.connecting'), message('connectionProfiles.action.connect')]} data-testid="backend-add" type="submit" intent="add" fill="solid" pending={discovering()} disabled={connections.busy()}>{message(discovering() ? 'connectionProfiles.action.connecting' : 'connectionProfiles.action.connect')}</ProductButton>
      </div>
    </form></Show>
    <ProductList label={message('backendsPanel.title')} variant="grouped">
      <For each={addresses()}>{(address) => {
        const backend = () => backends().find((backend) => canonicalBackendUrl(backend.baseUrl) === address)
        const label = () => backend()?.label ?? connections.matching(address)[0]?.name ?? address
        return <BackendRow app={props.app} url={address} name={label()} backend={backend()} defaultBackend={backends()[0]!} connections={connections} activeBackendId={props.activeBackendId} tick={tick}
          removing={removingUrl() === address} onRemove={() => { connections.dismissError(); setRemovingUrl(address) }} onCancelRemove={() => { connections.dismissError(); setRemovingUrl(undefined) }}
          onOpenStorage={props.onOpenStorage} onOpenResources={props.onOpenResources} onOpenSettings={props.onOpenSettings} />
      }}</For>
    </ProductList>
  </section>
}
