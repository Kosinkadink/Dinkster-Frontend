import { createSignal, For, Index, onMount, Show } from 'solid-js'
import type { Delegation, DinksterConnection, PrincipalSummary } from '@dinkster/client'
import { ProductCheckbox } from './ProductControls.js'
import { ProductSelect } from '@dinkster/ui'
import { ProductField, ProductNotice } from './ProductForm.js'
import { useAppMessage } from './locale.js'
import { failureMessage } from './request-failure.js'

type PermissionsConnection = Pick<DinksterConnection, 'fetchPrincipals' | 'updatePrincipalPermissions' | 'mintDelegation' | 'fetchDelegations' | 'revokeDelegation'>

const KNOWN_CATEGORIES = ['edit', 'execute', 'read', 'assets', 'settings', 'queue'] as const
const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  edit: 'agentPermissions.category.edit',
  execute: 'agentPermissions.category.execute',
  read: 'agentPermissions.category.read',
  assets: 'agentPermissions.category.assets',
  settings: 'agentPermissions.category.settings',
  queue: 'agentPermissions.category.queue',
}

const orderedCategories = (categories: Readonly<Record<string, boolean>>): readonly string[] => {
  const keys = Object.keys(categories)
  return [...KNOWN_CATEGORIES.filter((category) => keys.includes(category)), ...keys.filter((category) => !KNOWN_CATEGORIES.includes(category as typeof KNOWN_CATEGORIES[number]))]
}

export function AgentPermissionsPanel(props: { readonly connection: PermissionsConnection; readonly backendLabel: string }) {
  const message = useAppMessage()
  const [principals, setPrincipals] = createSignal<readonly PrincipalSummary[]>()
  const writes = new Map<string, { pending: Promise<void>; revision: number; stored: Readonly<Record<string, boolean>>; errors: Map<string, string> }>()
  const [errors, setErrors] = createSignal<Readonly<Record<string, string>>>({})
  const [delegations, setDelegations] = createSignal<readonly Delegation[]>([])
  const [name, setName] = createSignal(message('agentPermissions.defaultName'))
  const [scope, setScope] = createSignal('')
  const [sessionId, setSessionId] = createSignal('')
  const [token, setToken] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [notice, setNotice] = createSignal('')
  const self = () => principals()?.find((principal) => principal.self && !principal.local)
  const refreshDelegations = async (): Promise<void> => { setDelegations(await props.connection.fetchDelegations()) }
  const categoryLabel = (category: string): string => {
    const key = CATEGORY_LABELS[category]
    return key === undefined ? category : message(key)
  }

  onMount(() => {
    void props.connection.fetchPrincipals()
      .then(async (result) => {
        setPrincipals(result.filter((principal) => principal.kind !== 'human' || principal.self))
        if (self()) {
          setScope(self()?.scopes?.[0] ?? '')
          await refreshDelegations()
        }
      })
      .catch(() => setPrincipals(undefined))
  })

  const connectAgent = async (): Promise<void> => {
    setBusy(true)
    setNotice('')
    setToken('')
    try {
      const result = await props.connection.mintDelegation({
        scope: scope(), displayName: name(),
        ...(sessionId().trim() ? { sessionId: sessionId().trim() } : {}),
      })
      setToken(result.token)
      await refreshDelegations()
    } catch (error) { setNotice(failureMessage(error, message('request.agentConnectFailed'))) }
    finally { setBusy(false) }
  }

  const revoke = async (id: string): Promise<void> => {
    setBusy(true)
    setToken('')
    try { await props.connection.revokeDelegation(id); await refreshDelegations() }
    catch (error) { setNotice(failureMessage(error, message('request.revokeFailed'))) }
    finally { setBusy(false) }
  }

  const toggle = async (principal: PrincipalSummary, category: string, value: boolean): Promise<void> => {
    const id = principal.principalId
    const state = writes.get(id) ?? { pending: Promise.resolve(), revision: 0, stored: principal.categories, errors: new Map<string, string>() }
    writes.set(id, state)
    const submitted = ++state.revision
    setPrincipals((current) => current?.map((item) => item.principalId === id ? { ...item, categories: { ...item.categories, [category]: value } } : item))
    setErrors((current) => ({ ...current, [id]: '' }))
    state.pending = state.pending.then(async () => {
      try {
        state.stored = await props.connection.updatePrincipalPermissions(id, { [category]: value })
        state.errors.delete(category)
      } catch (cause) {
        state.errors.set(category, failureMessage(cause, message('request.permissionsSaveFailed')))
      } finally {
        if (submitted === state.revision) {
          setPrincipals((current) => current?.map((item) => item.principalId === id ? { ...item, categories: state.stored } : item))
          setErrors((current) => ({ ...current, [id]: [...state.errors.values()].join(' ') }))
        }
      }
    })
    await state.pending
  }

  return (
    <Show when={(principals()?.length ?? 0) > 0}>
      <section class="agent-permissions" data-testid="agent-permissions" aria-label={message('agentPermissions.aria.panel', { backend: props.backendLabel })}>
        <h3>{message('agentPermissions.title')}</h3>
        <p>{message('agentPermissions.description')}</p>
        <Show when={self()}>
          <div class="agent-permissions-row dinkster-list-row" data-testid="connect-agent">
            <h4>{message('agentPermissions.connect')}</h4>
            <ProductField controlId="delegate-name" label={message('agentPermissions.name')}>
              <input id="delegate-name" value={name()} maxLength={64} onInput={(event) => setName(event.currentTarget.value)} />
            </ProductField>
            <ProductField controlId="delegate-scope" label={message('agentPermissions.scope')}>
              <ProductSelect id="delegate-scope" value={scope()} onChange={setScope}
                options={(self()?.scopes ?? []).map((value) => ({ value, label: value }))} />
            </ProductField>
            <ProductField controlId="delegate-session" label={message('agentPermissions.session')}>
              <input id="delegate-session" value={sessionId()} onInput={(event) => setSessionId(event.currentTarget.value)} />
            </ProductField>
            <Show when={!busy() && scope() && name().trim()}><button type="button" onClick={() => void connectAgent()}>{message('agentPermissions.mint')}</button></Show>
            <p>{message('agentPermissions.lifetime')}</p>
            <Show when={token()}>
              <ProductNotice tone="status">{message('agentPermissions.created')}</ProductNotice>
              <button type="button" onClick={() => void navigator.clipboard.writeText(token()).then(() => setToken('')).catch(() => setNotice(message('agentPermissions.clipboardUnavailable')))}>{message('agentPermissions.copy')}</button>
            </Show>
            <For each={delegations()}>{(delegation) => (
              <div class="agent-permissions-identity" data-testid="delegation">
                <strong>{delegation.displayName}</strong>
                <span>{delegation.expiresAt === undefined
                  ? message('agentPermissions.active', { scope: delegation.scope })
                  : message('agentPermissions.expires', { scope: delegation.scope, time: new Date(delegation.expiresAt * 1000).toLocaleString() })}</span>
                <Show when={!busy()}><button type="button" onClick={() => void revoke(delegation.id)}>{message('agentPermissions.revoke')}</button></Show>
              </div>
            )}</For>
            <Show when={notice()}><ProductNotice tone="error">{notice()}</ProductNotice></Show>
          </div>
        </Show>
        <div class="agent-permissions-list dinkster-list-rows">
          <Index each={principals()}>{(principal) => (
            <div class="agent-permissions-row dinkster-list-row" data-testid="agent-permissions-row">
              <div class="agent-permissions-identity">
                <strong>{principal().principalId}</strong>
                <span class="backend-badge">{principal().kind}</span>
              </div>
              <div class="agent-permissions-controls">
                <For each={orderedCategories(principal().categories)}>{(category) => (
                  <label>
                    <ProductCheckbox
                      checked={principal().categories[category] === true}
                      testId="agent-permission-toggle"
                      dataAttributes={{ 'data-category': category }}
                      ariaLabel={message('agentPermissions.aria.category', { category: categoryLabel(category), principal: principal().principalId })}
                      onChange={(checked) => void toggle(principal(), category, checked)}
                    />
                    <span>{categoryLabel(category)}</span>
                  </label>
                )}</For>
              </div>
              <Show when={errors()[principal().principalId]}>{(message) => (
                <ProductNotice tone="error" testId="agent-permissions-error">{message()}</ProductNotice>
              )}</Show>
            </div>
          )}</Index>
        </div>
      </section>
    </Show>
  )
}
