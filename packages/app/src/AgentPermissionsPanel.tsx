import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js'
import type { Delegation, DinksterConnection, PrincipalSummary } from '@dinkster/client'
import { ProductCheckbox } from './ProductControls.js'
import { createPageLoad, ProductPageLoad, ProductSelect } from '@dinkster/ui'
import { ProductField, ProductNotice } from './ProductForm.js'
import { useAppMessage } from './locale.js'
import { failureMessage } from './request-failure.js'
import { useSignal } from './solid-adapter.js'

type PermissionsConnection = Pick<DinksterConnection, 'principalGeneration' | 'fetchPrincipals' | 'updatePrincipalPermissions' | 'mintDelegation' | 'fetchDelegations' | 'revokeDelegation'>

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
  const [saving, setSaving] = createSignal<ReadonlySet<string>>(new Set())
  const [errors, setErrors] = createSignal<Readonly<Record<string, string>>>({})
  const [delegations, setDelegations] = createSignal<readonly Delegation[]>([])
  const [name, setName] = createSignal(message('agentPermissions.defaultName'))
  const [scope, setScope] = createSignal('')
  const [sessionId, setSessionId] = createSignal('')
  const [token, setToken] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [notice, setNotice] = createSignal('')
  let generation = 0
  let permissionRevision = 0
  const principal = createMemo(() => useSignal(props.connection.principalGeneration))
  const load = createMemo(() => {
    principal()()
    const connection = props.connection
    const page = createPageLoad<{ principals: readonly PrincipalSummary[]; delegations: readonly Delegation[]; permissionRevision: number }>()
    const read = async () => {
      const revision = permissionRevision
      try {
        const principals = (await connection.fetchPrincipals()).filter((principal) => principal.kind !== 'human' || principal.self)
        const delegations = principals.some((principal) => principal.self && !principal.local) ? await connection.fetchDelegations() : []
        return { principals, delegations, permissionRevision: revision }
      } catch (cause) {
        throw new Error(failureMessage(cause, message('agentPermissions.loadFailed')))
      }
    }
    return { connection, page, read }
  })
  createEffect(() => {
    const answer = load()
    generation++
    setPrincipals(undefined)
    setDelegations([])
    setScope('')
    setSessionId('')
    setToken('')
    setNotice('')
    setErrors({})
    setSaving(new Set<string>())
    setBusy(false)
    onCleanup(() => { generation++ })
    void answer.page.load(answer.read)
  })
  createEffect(() => {
    const answer = load().page.value()
    if (!answer) return
    if (answer.permissionRevision === permissionRevision) setPrincipals(answer.principals)
    setDelegations(answer.delegations)
    setScope((current) => answer.principals.some((principal) => principal.self && principal.scopes?.includes(current))
      ? current : answer.principals.find((principal) => principal.self && !principal.local)?.scopes?.[0] ?? '')
  })
  const self = () => principals()?.find((principal) => principal.self && !principal.local)
  const categoryLabel = (category: string): string => {
    const key = CATEGORY_LABELS[category]
    return key === undefined ? category : message(key)
  }

  const connectAgent = async (): Promise<void> => {
    const owner = load()
    const current = generation
    setBusy(true)
    setNotice('')
    setToken('')
    try {
      const result = await owner.connection.mintDelegation({
        scope: scope(), displayName: name(),
        ...(sessionId().trim() ? { sessionId: sessionId().trim() } : {}),
      })
      if (current !== generation) return
      setToken(result.token)
      await owner.page.load(owner.read)
    } catch (error) { if (current === generation) setNotice(failureMessage(error, message('request.agentConnectFailed'))) }
    finally { if (current === generation) setBusy(false) }
  }

  const revoke = async (id: string): Promise<void> => {
    const owner = load()
    const current = generation
    setBusy(true)
    setToken('')
    try {
      await owner.connection.revokeDelegation(id)
      if (current === generation) await owner.page.load(owner.read)
    }
    catch (error) { if (current === generation) setNotice(failureMessage(error, message('request.revokeFailed'))) }
    finally { if (current === generation) setBusy(false) }
  }

  const toggle = async (principal: PrincipalSummary, category: string, value: boolean): Promise<void> => {
    if (saving().has(principal.principalId)) return
    const current = generation
    const connection = props.connection
    permissionRevision++
    setSaving((current) => new Set([...current, principal.principalId]))
    setErrors((current) => ({ ...current, [principal.principalId]: '' }))
    try {
      const categories = await connection.updatePrincipalPermissions(principal.principalId, { [category]: value })
      if (current !== generation) return
      setPrincipals((current) => current?.map((item) => item.principalId === principal.principalId ? { ...item, categories } : item))
    } catch (cause) {
      if (current !== generation) return
      setErrors((current) => ({ ...current, [principal.principalId]: failureMessage(cause, message('request.permissionsSaveFailed')) }))
    } finally {
      if (current === generation) {
        permissionRevision++
        setSaving((current) => new Set([...current].filter((id) => id !== principal.principalId)))
      }
    }
  }

  return (
    <ProductPageLoad page={load().page} read={load().read} loadingLabel={message('agentPermissions.loading')}>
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
            <button type="button" disabled={busy() || !scope() || !name().trim()} onClick={() => void connectAgent()}>{message('agentPermissions.mint')}</button>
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
                <button type="button" disabled={busy()} onClick={() => void revoke(delegation.id)}>{message('agentPermissions.revoke')}</button>
              </div>
            )}</For>
            <Show when={notice()}><ProductNotice tone="error">{notice()}</ProductNotice></Show>
          </div>
        </Show>
        <div class="agent-permissions-list dinkster-list-rows">
          <For each={principals()}>{(principal) => (
            <div class="agent-permissions-row dinkster-list-row" data-testid="agent-permissions-row">
              <div class="agent-permissions-identity">
                <strong>{principal.principalId}</strong>
                <span class="backend-badge">{principal.kind}</span>
              </div>
              <div class="agent-permissions-controls">
                <For each={orderedCategories(principal.categories)}>{(category) => (
                  <label>
                    <ProductCheckbox
                      checked={principal.categories[category] === true}
                      disabled={saving().has(principal.principalId)}
                      testId="agent-permission-toggle"
                      dataAttributes={{ 'data-category': category }}
                      ariaLabel={message('agentPermissions.aria.category', { category: categoryLabel(category), principal: principal.principalId })}
                      onChange={(checked) => void toggle(principal, category, checked)}
                    />
                    <span>{categoryLabel(category)}</span>
                  </label>
                )}</For>
              </div>
              <Show when={errors()[principal.principalId]}>{(message) => (
                <ProductNotice tone="error" testId="agent-permissions-error">{message()}</ProductNotice>
              )}</Show>
            </div>
          )}</For>
        </div>
      </section>
    </Show>
    </ProductPageLoad>
  )
}
