import { createEffect, createMemo, createSignal, For, Index, onCleanup, Show } from 'solid-js'
import { PERMISSION_CATEGORIES, PERSON_ONLY_ROUTES, type Delegation, type DinksterConnection, type PermissionCapability, type PermissionCategory, type PrincipalSummary } from '@dinkster/client'
import { ProductCheckbox } from './ProductControls.js'
import { copyText, createPageLoad, ProductButton, ProductCopyButton, ProductPageLoad, ProductPageRefreshProblem, ProductSelect, ProductTextInput } from '@dinkster/ui'
import { dataRead, dataChanged } from './data-invalidation.js'
import { ProductField, ProductNotice } from './ProductForm.js'
import { useAppMessage, type AppMessageKey } from './locale.js'
import { failureMessage, pageLoadFailure } from './request-failure.js'
import { useSignal } from './solid-adapter.js'

type PermissionsConnection = Pick<DinksterConnection, 'principalGeneration'> & { readonly api: { readonly identity: Pick<DinksterConnection['api']['identity'], 'principals' | 'permissions' | 'createDelegation' | 'delegations' | 'revokeDelegation'> } }

const KNOWN_CATEGORIES = Object.keys(PERMISSION_CATEGORIES) as PermissionCategory[]
const CATEGORY_LABELS = {
  edit: 'agentPermissions.category.edit',
  execute: 'agentPermissions.category.execute',
  read: 'agentPermissions.category.read',
  assets: 'agentPermissions.category.assets',
  assetDelete: 'agentPermissions.category.assetDelete',
  assetRestore: 'agentPermissions.category.assetRestore',
  assetPurge: 'agentPermissions.category.assetPurge',
  settings: 'agentPermissions.category.settings',
  queue: 'agentPermissions.category.queue',
  operate: 'agentPermissions.category.operate',
  share: 'agentPermissions.category.share',
} as const satisfies Readonly<Record<PermissionCategory, AppMessageKey>>

const CAPABILITY_DESCRIPTIONS = {
  'sessions:write': 'agentPermissions.capability.sessionsWrite',
  'sessions:share': 'agentPermissions.capability.sessionsShare',
  'jobs:submit': 'agentPermissions.capability.jobsSubmit',
  'jobs:cancel': 'agentPermissions.capability.jobsCancel',
  'secrets:use': 'agentPermissions.capability.secretsUse',
  'jobs:read': 'agentPermissions.capability.jobsRead',
  'history:read': 'agentPermissions.capability.historyRead',
  'sessions:read': 'agentPermissions.capability.sessionsRead',
  'settings:read': 'agentPermissions.capability.settingsRead',
  'assets:read': 'agentPermissions.capability.assetsRead',
  'memory:read': 'agentPermissions.capability.memoryRead',
  'cache:read': 'agentPermissions.capability.cacheRead',
  'training:read': 'agentPermissions.capability.trainingRead',
  'assets:write': 'agentPermissions.capability.assetsWrite',
  'assets:delete': 'agentPermissions.capability.assetsDelete',
  'assets:restore': 'agentPermissions.capability.assetsRestore',
  'assets:purge': 'agentPermissions.capability.assetsPurge',
  'settings:write': 'agentPermissions.capability.settingsWrite',
  'queue:control': 'agentPermissions.capability.queueControl',
} as const satisfies Readonly<Record<PermissionCapability, AppMessageKey>>

// The engine's route catalog decides which routes refuse every agent; this
// only words them, and a new person-only route fails to typecheck until it
// is worded here.
const PERSON_ONLY_ACTIONS: Readonly<Record<typeof PERSON_ONLY_ROUTES[number], string>> = {
  'identity.accountSignInCode': 'agentPermissions.personOnly.account',
  'identity.cancelAccountSignIn': 'agentPermissions.personOnly.account',
  'identity.deleteSecret': 'agentPermissions.personOnly.secrets',
  'identity.homeSetup': 'agentPermissions.personOnly.home',
  'identity.remoteProjects': 'agentPermissions.personOnly.home',
  'identity.signOutAccount': 'agentPermissions.personOnly.account',
  'identity.startAccountSignIn': 'agentPermissions.personOnly.account',
  'identity.stopMachineTrust': 'agentPermissions.personOnly.machines',
  'identity.trustMachine': 'agentPermissions.personOnly.machines',
  'identity.writeSecret': 'agentPermissions.personOnly.secrets',
  'models.cancelProviderSignIn': 'agentPermissions.personOnly.huggingFace',
  'models.clearProviderCredentials': 'agentPermissions.personOnly.huggingFace',
  'models.pollProviderSignIn': 'agentPermissions.personOnly.huggingFace',
  'models.saveProviderCredentials': 'agentPermissions.personOnly.huggingFace',
  'models.startProviderSignIn': 'agentPermissions.personOnly.huggingFace',
  'packExtensions.callFunction': 'agentPermissions.personOnly.packFunctions',
  'packs.apply': 'agentPermissions.personOnly.packs',
  'packs.preparationCancel': 'agentPermissions.personOnly.packs',
  'packs.preparationStatus': 'agentPermissions.personOnly.packs',
  'packs.prepare': 'agentPermissions.personOnly.packs',
  'packs.providers': 'agentPermissions.personOnly.packs',
  'packs.reconnect': 'agentPermissions.personOnly.packs',
  'runtimeSettings.answerSecurity': 'agentPermissions.personOnly.security',
}
const personOnlyActions = [...new Set(PERSON_ONLY_ROUTES.map((route) => PERSON_ONLY_ACTIONS[route]))]

const orderedCategories = (categories: Readonly<Record<string, boolean>>): readonly string[] => {
  const keys = Object.keys(categories)
  return [...KNOWN_CATEGORIES.filter((category) => keys.includes(category)), ...keys.filter((category) => !KNOWN_CATEGORIES.includes(category as typeof KNOWN_CATEGORIES[number]))]
}

export function AgentPermissionsPanel(props: { readonly connection: PermissionsConnection; readonly backendLabel: string; readonly reserve?: boolean }) {
  const message = useAppMessage()
  const [principals, setPrincipals] = createSignal<readonly PrincipalSummary[]>()
  const writes = new Map<string, { pending: Promise<void>; revision: number; stored: Readonly<Record<string, boolean>>; errors: Map<string, string> }>()
  const [errors, setErrors] = createSignal<Readonly<Record<string, string>>>({})
  const [delegations, setDelegations] = createSignal<readonly Delegation[]>()
  const [name, setName] = createSignal(message('agentPermissions.defaultName'))
  const [scope, setScope] = createSignal('')
  const [sessionId, setSessionId] = createSignal('')
  const [token, setToken] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [notice, setNotice] = createSignal('')
  let generation = 0
  let permissionRevision = 0
  let activeWrites = 0
  const principal = createMemo(() => useSignal(props.connection.principalGeneration))
  const load = createMemo(() => {
    principal()()
    const connection = props.connection
    const page = createPageLoad<readonly PrincipalSummary[]>()
    let answerRevision = permissionRevision
    const read = dataRead(connection, 'principals', [principal()()], async () => {
      const revision = permissionRevision
      try {
        const principals = await connection.api.identity.principals()
        answerRevision = revision
        return principals
      } catch (cause) {
        throw pageLoadFailure(cause, message('agentPermissions.loadFailed'), message('agentPermissions.accessDenied'))
      }
    }, { live: false, cacheable: () => answerRevision === permissionRevision && activeWrites === 0 })
    const delegationsPage = createPageLoad<readonly Delegation[]>()
    const readDelegations = dataRead(connection, 'delegations', [principal()()], async () => {
      try { return await connection.api.identity.delegations() }
      catch (cause) { throw pageLoadFailure(cause, message('agentPermissions.loadFailed'), message('agentPermissions.accessDenied')) }
    }, { live: false })
    return { connection, page, read, delegationsPage, readDelegations, answerRevision: () => answerRevision }
  })
  createEffect(() => {
    const answer = load()
    generation++
    setPrincipals(undefined)
    setDelegations(undefined)
    setScope('')
    setSessionId('')
    setToken('')
    setNotice('')
    setErrors({})
    writes.clear()
    activeWrites = 0
    setBusy(false)
    onCleanup(() => { generation++ })
    void answer.page.load(answer.read)
  })
  createEffect(() => {
    const current = load()
    const answer = current.page.value()?.filter((principal) => principal.kind !== 'human' || principal.self)
    if (!answer) return
    if (current.answerRevision() === permissionRevision && activeWrites === 0) {
      setPrincipals(answer)
      for (const principal of answer) {
        const state = writes.get(principal.principalId)
        if (state) state.stored = principal.categories
      }
    }
    setScope((current) => answer.some((principal) => principal.self && principal.scopes?.includes(current))
      ? current : answer.find((principal) => principal.self && !principal.local)?.scopes?.[0] ?? '')
  })
  const delegationOwner = createMemo(() => {
    const current = load()
    return current.page.value()?.some((principal) => principal.self && !principal.local) ? current : undefined
  })
  createEffect(() => { const current = delegationOwner(); if (current) void current.delegationsPage.load(current.readDelegations) })
  createEffect(() => { const answer = load().delegationsPage.value(); if (answer !== undefined) setDelegations(answer) })
  const authorityPending = () => load().page.pending() || !!load().page.error()
  const self = () => principals()?.find((principal) => principal.self && !principal.local)
  const categoryLabel = (category: string): string => {
    const key = CATEGORY_LABELS[category as PermissionCategory]
    return key === undefined ? category : message(key)
  }

  const connectAgent = async (): Promise<void> => {
    if (authorityPending()) return
    const owner = load()
    const current = generation
    dataChanged(owner.connection, 'principals', 'delegations')
    setBusy(true)
    setNotice('')
    setToken('')
    try {
      const result = await owner.connection.api.identity.createDelegation({
        scope: scope(), displayName: name(),
        ...(sessionId().trim() ? { sessionId: sessionId().trim() } : {}),
      })
      if (current !== generation) return
      setToken(result.token)
      await owner.page.load(owner.read)
      if (current === generation) await owner.delegationsPage.load(owner.readDelegations)
    } catch (error) { if (current === generation) setNotice(failureMessage(error, message('request.agentConnectFailed'))) }
    finally { dataChanged(owner.connection, 'principals', 'delegations'); if (current === generation) setBusy(false) }
  }

  const revoke = async (id: string): Promise<void> => {
    const owner = load()
    if (authorityPending() || owner.delegationsPage.pending() || owner.delegationsPage.error()) return
    const current = generation
    dataChanged(owner.connection, 'delegations')
    setBusy(true)
    setToken('')
    try {
      await owner.connection.api.identity.revokeDelegation(id)
      if (current === generation) await owner.delegationsPage.load(owner.readDelegations)
    }
    catch (error) { if (current === generation) setNotice(failureMessage(error, message('request.revokeFailed'))) }
    finally { dataChanged(owner.connection, 'delegations'); if (current === generation) setBusy(false) }
  }

  const toggle = async (principal: PrincipalSummary, category: string, value: boolean): Promise<void> => {
    if (authorityPending()) return
    const current = generation
    const connection = props.connection
    dataChanged(connection, 'principals')
    permissionRevision++
    activeWrites++
    const id = principal.principalId
    const state = writes.get(id) ?? { pending: Promise.resolve(), revision: 0, stored: principal.categories, errors: new Map<string, string>() }
    writes.set(id, state)
    const submitted = ++state.revision
    setPrincipals((current) => current?.map((item) => item.principalId === id ? { ...item, categories: { ...item.categories, [category]: value } } : item))
    setErrors((current) => ({ ...current, [id]: '' }))
    state.pending = state.pending.then(async () => {
      if (current !== generation) return
      try {
        const stored = await connection.api.identity.permissions(id, { [category]: value })
        if (current !== generation) return
        state.stored = stored
        state.errors.delete(category)
      } catch (cause) {
        if (current !== generation) return
        state.errors.set(category, failureMessage(cause, message('request.permissionsSaveFailed')))
      } finally {
        dataChanged(connection, 'principals')
        if (current === generation) {
          permissionRevision++
          activeWrites--
          if (submitted === state.revision) {
            setPrincipals((current) => current?.map((item) => item.principalId === id ? { ...item, categories: state.stored } : item))
            setErrors((current) => ({ ...current, [id]: [...state.errors.values()].join(' ') }))
          }
        }
      }
    })
    await state.pending
  }

  const DelegationRow = (row: { delegation: Delegation; sizing?: boolean }) => <div class="agent-permissions-identity" data-testid={row.sizing ? undefined : 'delegation'}>
    <strong>{row.delegation.displayName}</strong>
    <span>{row.delegation.expiresAt === undefined
      ? message('agentPermissions.active', { scope: row.delegation.scope })
      : message('agentPermissions.expires', { scope: row.delegation.scope, time: new Date(row.delegation.expiresAt * 1000).toLocaleString() })}</span>
    <Show when={row.sizing || !busy()}><ProductButton intent="remove" disabled={row.sizing || authorityPending() || load().delegationsPage.pending() || !!load().delegationsPage.error()} onClick={() => void revoke(row.delegation.id)}>{message('agentPermissions.revoke')}</ProductButton></Show>
  </div>

  const PrincipalRow = (row: { principal: PrincipalSummary; sizing?: boolean }) => {
    const person = () => row.principal.kind === 'human'
    const label = () => person() ? message('agentPermissions.allAgents')
      : row.principal.displayName ?? (row.principal.local ? message('agentPermissions.builtInAgent') : row.principal.principalId)
    return <div class="agent-permissions-row dinkster-list-row" data-testid={row.sizing ? undefined : 'agent-permissions-row'}>
      <div class="agent-permissions-identity">
        <strong>{label()}</strong>
        <Show when={!person()}><span class="backend-badge">{row.principal.kind}</span></Show>
      </div>
      <div class="agent-permissions-controls">
        <For each={orderedCategories(row.principal.categories)}>{(category) => <label>
          <ProductCheckbox checked={row.principal.categories[category] === true}
            disabled={row.sizing || authorityPending()}
            {...(row.sizing ? {} : { testId: 'agent-permission-toggle' })}
            dataAttributes={{ 'data-category': category }}
            ariaLabel={message('agentPermissions.aria.category', { category: categoryLabel(category), principal: label() })}
            onChange={(checked) => void toggle(row.principal, category, checked)} />
          <span>{categoryLabel(category)}</span>
        </label>}</For>
      </div>
      <Show when={!row.sizing && errors()[row.principal.principalId]}>{(message) => <ProductNotice tone="error" testId="agent-permissions-error">{message()}</ProductNotice>}</Show>
    </div>
  }

  return (
    <ProductPageLoad page={load().page} read={load().read} reserve={props.reserve ? 'list' : undefined} presentation="inline" feedback={(principals()?.length ?? 0) === 0} arrival="none" loadingLabel={message('agentPermissions.loading')}
      initialReservation={<Show when={props.reserve}><section class="agent-permissions">
        <div class="dinkster-read-heading"><h3>{message('agentPermissions.title')}</h3></div>
        <p>{message('agentPermissions.description')}</p>
        <div class="agent-permissions-list dinkster-list-rows">
          <For each={Array.from({ length: 5 }, () => ({}))}>{() => <PrincipalRow sizing principal={{ principalId: '', kind: 'human', self: true, local: true, categories: { edit: false, execute: false } }} />}</For>
        </div>
      </section></Show>}>
    <Show when={(principals()?.length ?? 0) > 0}>
      <section class="agent-permissions" data-testid="agent-permissions" aria-label={message('agentPermissions.aria.panel', { backend: props.backendLabel })}>
        <div class="dinkster-read-heading"><h3>{message('agentPermissions.title')}</h3>
          <ProductPageRefreshProblem page={load().page} read={load().read} message={message('request.refreshFailed')} />
          <ProductPageRefreshProblem page={load().delegationsPage} read={load().readDelegations} message={message('request.refreshFailed')} />
        </div>
        <p>{message('agentPermissions.description')}</p>
        <div class="agent-permissions-person-only" data-testid="agent-permissions-capabilities">
          <p>{message('agentPermissions.capabilities.title')}</p>
          <ul><For each={KNOWN_CATEGORIES}>{(category) => <li>
            <strong>{categoryLabel(category)}</strong>: {' '}
            <For each={PERMISSION_CATEGORIES[category]}>{(capability) => <>{message(CAPABILITY_DESCRIPTIONS[capability])}{' '}</>}</For>
            <Show when={category === 'operate'}>{message('agentPermissions.capabilities.operate')}</Show>
          </li>}</For></ul>
        </div>
        <div class="agent-permissions-person-only" data-testid="agent-permissions-person-only">
          <p>{message('agentPermissions.personOnly.title')}</p>
          <ul><For each={personOnlyActions}>{(action) => <li>{message(action)}</li>}</For></ul>
        </div>
        <Show when={self()}>
          <div class="agent-permissions-row dinkster-list-row" data-testid="connect-agent">
            <h4>{message('agentPermissions.connect')}</h4>
            <ProductField controlId="delegate-name" label={message('agentPermissions.name')}>
              <ProductTextInput id="delegate-name" value={name()} maxLength={64} disabled={authorityPending()} onInput={(event) => setName(event.currentTarget.value)} />
            </ProductField>
            <ProductField controlId="delegate-scope" label={message('agentPermissions.scope')}>
              <ProductSelect id="delegate-scope" value={scope()} onChange={setScope} disabled={authorityPending()}
                options={(self()?.scopes ?? []).map((value) => ({ value, label: value }))} />
            </ProductField>
            <ProductField controlId="delegate-session" label={message('agentPermissions.session')}>
              <ProductTextInput id="delegate-session" value={sessionId()} disabled={authorityPending()} onInput={(event) => setSessionId(event.currentTarget.value)} />
            </ProductField>
            <Show when={!busy() && scope() && name().trim()}><ProductButton intent="add" disabled={authorityPending()} onClick={() => void connectAgent()}>{message('agentPermissions.mint')}</ProductButton></Show>
            <p>{message('agentPermissions.lifetime')}</p>
            <Show when={token()} keyed>{(shownToken) => <>
              <ProductNotice tone="status">{message('agentPermissions.created')}</ProductNotice>
              <ProductCopyButton fill="outline" label={message('agentPermissions.copy')} copy={async () => {
                const current = generation
                await copyText(shownToken)
                if (current === generation && shownToken === token()) setToken('')
              }} />
            </>}</Show>
            <ProductPageLoad page={load().delegationsPage} read={load().readDelegations} reserve="list" presentation="inline" feedback={load().delegationsPage.value() === undefined} arrival="none" loadingLabel={message('agentPermissions.loading')}
              initialReservation={<For each={Array.from({ length: 5 }, () => ({}))}>{() => <DelegationRow sizing delegation={{ id: '', displayName: message('agentPermissions.defaultName'), scope: scope(), sessionId: null, kind: 'agent' }} />}</For>}>
            <For each={delegations()}>{(delegation) => <DelegationRow delegation={delegation} />}</For>
            </ProductPageLoad>
            <Show when={notice()}><ProductNotice tone="error">{notice()}</ProductNotice></Show>
          </div>
        </Show>
        <div class="agent-permissions-list dinkster-list-rows">
          <Index each={principals()}>{(principal) => <PrincipalRow principal={principal()} />}</Index>
        </div>
      </section>
    </Show>
    </ProductPageLoad>
  )
}
