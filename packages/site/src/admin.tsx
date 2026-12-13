import {
  For,
  Show,
  createEffect,
  createRoot,
  createSignal,
  untrack,
} from 'solid-js'
import { render } from 'solid-js/web'
import { History, Mail, Plus, Search, Settings, Users } from 'lucide-solid'
import {
  ProductButton,
  ProductCheckbox,
  ProductConfirmation,
  ProductErrorBanner,
  ProductFacts,
  ProductField,
  ProductForm,
  ProductIcon,
  ProductLink,
  ProductList,
  ProductListRow,
  ProductPageLoad,
  ProductNotice,
  ProductPage,
  ProductPanel,
  ProductPanelMessage,
  ProductSection,
  ProductSelect,
  ProductShell,
  ProductSearchInput,
  ProductTextInput,
  ProductToast,
  PageLoadError,
  createPageLoad,
} from '@dinkster/ui'
import '@dinkster/ui/styles.css'

type Section = 'accounts' | 'invitations' | 'settings' | 'history'
interface Account {
  id: string
  kind: 'user' | 'org'
  name: string
  email: string | null
  admin: boolean | null
  real_partner_access: boolean
  daily_limit_mode: 'default' | 'limited' | 'unlimited'
  daily_limit_usd: string | null
}
interface Invitation {
  email: string
  real_partner_access: boolean
}
interface Limits {
  default_daily_limit_usd: string
  daily_total_limit_usd: string | null
  monthly_total_limit_usd: string | null
}
interface Change {
  id: string
  at: string
  who: string
  what: string
  target: string
  old: unknown
  new: unknown
}
interface AdminOptions {
  root: HTMLElement
  request: (path: string, method?: string, body?: unknown) => Promise<unknown>
}
const sections = [
  { label: 'Accounts', href: '/admin?view=accounts', icon: Users },
  { label: 'Invitations', href: '/admin?view=invitations', icon: Mail },
  { label: 'Settings', href: '/admin?view=settings', icon: Settings },
  { label: 'History', href: '/admin?view=history', icon: History },
] as const
const fieldNames: Record<string, string> = {
  name: 'Name',
  email: 'Email',
  kind: 'Account kind',
  admin: 'Admin',
  real_partner_access: 'Real partner access',
  daily_limit_mode: 'Daily limit',
  daily_limit_usd: 'Own daily limit (USD)',
  default_daily_limit_usd: 'Default daily limit (USD)',
  daily_total_limit_usd: 'QA-wide daily total (USD)',
  monthly_total_limit_usd: 'Monthly total (USD)',
}
function describe(value: unknown): string {
  if (value === null || value === undefined) return 'None'
  if (typeof value === 'boolean') return value ? 'On' : 'Off'
  if (typeof value !== 'object') return String(value)
  return Object.entries(value)
    .filter(([key]) => key !== 'id')
    .map(([key, item]) => `${fieldNames[key] ?? key}: ${describe(item)}`)
    .join('; ')
}
const actions: Record<string, string> = {
  'qa.admin_bootstrapped': 'First admin enabled',
  'qa.account_updated': 'Account changed',
  'qa.invitation_saved': 'Invitation saved',
  'qa.invitation_removed': 'Invitation removed',
  'qa.settings_updated': 'Limits changed',
}

export function adminView(options: AdminOptions) {
  const [section, setSection] = createSignal<Section>('accounts')
  const [error, setError] = createSignal('')
  const [fieldErrors, setFieldErrors] = createSignal<Record<string, string>>({})
  const [toast, setToast] = createSignal<{ message: string }>()
  const [accounts, setAccounts] = createSignal<Account[]>([])
  const [invitations, setInvitations] = createSignal<Invitation[]>([])
  const [limits, setLimits] = createSignal<Limits>()
  const [changes, setChanges] = createSignal<Change[]>([])
  const [search, setSearch] = createSignal('')
  const [answeredSearch, setAnsweredSearch] = createSignal('')
  const [offset, setOffset] = createSignal(0)
  const [answeredOffset, setAnsweredOffset] = createSignal(0)
  const [hasNext, setHasNext] = createSignal(false)
  const [editing, setEditing] = createSignal<Account>()
  const [adding, setAdding] = createSignal(false)
  const [removing, setRemoving] = createSignal<Invitation>()
  const [pending, setPending] = createSignal(false)
  const [page, setPage] = createSignal<
    ReturnType<
      typeof createPageLoad<{
        data: unknown
        current: Section
        search: string
        offset: number
      }>
    >
  >()
  let disposePage = () => {}

  async function read() {
    const current = section()
    const submittedSearch = search()
    const submittedOffset = offset()
    try {
      const query =
        current === 'accounts'
          ? `?search=${encodeURIComponent(submittedSearch)}&offset=${submittedOffset}&limit=51`
          : current === 'history'
            ? `?offset=${submittedOffset}&limit=51`
            : ''
      const data = await options.request(`/admin/api/${current}${query}`)
      return { data, current, search: submittedSearch, offset: submittedOffset }
    } catch (cause) {
      const accessDenied =
        cause instanceof Error &&
        'status' in cause &&
        (cause.status === 401 || cause.status === 403)
      throw new PageLoadError(
        accessDenied
          ? 'You do not have access to administration'
          : `Could not load ${current}`,
        !accessDenied,
      )
    }
  }
  function load() {
    return page()!.load(read)
  }
  function startPage() {
    disposePage()
    const current = createRoot((dispose) => {
      disposePage = dispose
      const current = createPageLoad<{
        data: unknown
        current: Section
        search: string
        offset: number
      }>()
      createEffect(() => {
        const answer = current.value()
        if (!answer) return
        untrack(() => {
          setAnsweredOffset(answer.offset)
          if (answer.current === 'accounts') {
            const rows = answer.data as Account[]
            setAnsweredSearch(answer.search)
            setHasNext(rows.length > 50)
            setAccounts(rows.slice(0, 50))
          }
          if (answer.current === 'invitations')
            setInvitations(answer.data as Invitation[])
          if (answer.current === 'settings') setLimits(answer.data as Limits)
          if (answer.current === 'history') {
            const rows = answer.data as Change[]
            setHasNext(rows.length > 50)
            setChanges(rows.slice(0, 50))
          }
          setError('')
          setFieldErrors({})
          setEditing(undefined)
          setAdding(false)
          setRemoving(undefined)
        })
      })
      return current
    })
    setPage(current)
    void load()
  }
  async function save(path: string, body?: unknown, method = 'PUT') {
    setFieldErrors({})
    try {
      await options.request(path, method, body)
      setError('')
      setToast({ message: 'Changes saved' })
      return true
    } catch (reason) {
      const fields = (reason as { fields?: Record<string, string> } | null)
        ?.fields
      if (fields) {
        setFieldErrors(fields)
        setError('')
      } else {
        setError(
          reason instanceof Error ? reason.message : 'Could not save changes.',
        )
      }
      return false
    }
  }
  function navigate(href: string) {
    const next = new URL(href, location.href).searchParams.get(
      'view',
    ) as Section
    const changed = next !== section()
    setSection(next)
    setOffset(0)
    history.replaceState(null, '', href)
    if (changed) startPage()
    else void load()
  }
  const initial = new URLSearchParams(location.search).get('view')
  if (sections.some((item) => item.href === `/admin?view=${initial}`))
    setSection(initial as Section)
  startPage()

  function amount(
    label: string,
    value: string,
    onInput: (value: string) => void,
    optional = false,
    field = 'daily_limit_usd',
  ) {
    return (
      <ProductField
        label={label}
        error={fieldErrors()[field] ?? ''}
        description={optional ? 'Leave empty for no limit.' : ''}
      >
        {(attributes) => (
          <ProductTextInput
            {...attributes}
            inputmode="decimal"
            value={value}
            onInput={(event) => onInput(event.currentTarget.value)}
          />
        )}
      </ProductField>
    )
  }
  function back() {
    setEditing(undefined)
    setAdding(false)
    setRemoving(undefined)
    setError('')
    void load()
  }
  function accountForm(account: Account) {
    return (
      <>
        <ProductButton onClick={back}>Back to accounts</ProductButton>
        <ProductSection
          title={account.name}
          description={account.email ?? 'Organization account'}
        >
          <ProductForm
            initialValues={{
              access: account.real_partner_access,
              admin: account.admin ?? false,
              mode: account.daily_limit_mode,
              amount: account.daily_limit_usd ?? '',
            }}
            onSave={async (values) => {
              if (
                !(await save(`/admin/api/accounts/${account.id}`, {
                  real_partner_access: values.access,
                  admin: account.kind === 'user' ? values.admin : null,
                  daily_limit_mode: values.mode,
                  daily_limit_usd:
                    values.mode === 'limited' ? values.amount : null,
                }))
              )
                return false
            }}
          >
            {(form) => (
              <ProductPanel>
                <div class="dinkster-stack">
                  <ProductCheckbox
                    label="Real partner access"
                    checked={form.values().access}
                    disabled={form.pending()}
                    onChange={(event) =>
                      form.setValue('access', event.currentTarget.checked)
                    }
                  />
                  <Show when={account.kind === 'user'}>
                    <ProductCheckbox
                      label="Admin"
                      checked={form.values().admin}
                      disabled={form.pending()}
                      onChange={(event) =>
                        form.setValue('admin', event.currentTarget.checked)
                      }
                    />
                  </Show>
                  <ProductField label="Daily limit">
                    {(attributes) => (
                      <ProductSelect
                        {...attributes}
                        value={form.values().mode}
                        disabled={form.pending()}
                        onChange={(value) => form.setValue('mode', value)}
                        options={[
                          { value: 'default', label: 'Use the default' },
                          { value: 'limited', label: 'Own amount' },
                          { value: 'unlimited', label: 'No limit' },
                        ]}
                      />
                    )}
                  </ProductField>
                  <Show when={form.values().mode === 'limited'}>
                    {amount(
                      'Own daily limit (USD)',
                      form.values().amount,
                      (value) => form.setValue('amount', value),
                    )}
                  </Show>
                </div>
              </ProductPanel>
            )}
          </ProductForm>
        </ProductSection>
      </>
    )
  }
  function invitationForm() {
    return (
      <>
        <ProductButton onClick={back}>Back to invitations</ProductButton>
        <ProductSection title="New invitation">
          <ProductForm
            initialValues={{ email: '', access: false }}
            onSave={async (values) => {
              if (
                !(await save('/admin/api/invitations', {
                  email: values.email,
                  real_partner_access: values.access,
                }))
              )
                return false
              await load()
            }}
          >
            {(form) => (
              <ProductPanel>
                <div class="dinkster-stack">
                  <ProductField label="Email" error={fieldErrors().email ?? ''}>
                    {(attributes) => (
                      <ProductTextInput
                        {...attributes}
                        type="email"
                        value={form.values().email}
                        disabled={form.pending()}
                        onInput={(event) =>
                          form.setValue('email', event.currentTarget.value)
                        }
                      />
                    )}
                  </ProductField>
                  <ProductCheckbox
                    label="Real partner access"
                    checked={form.values().access}
                    disabled={form.pending()}
                    onChange={(event) =>
                      form.setValue('access', event.currentTarget.checked)
                    }
                  />
                </div>
              </ProductPanel>
            )}
          </ProductForm>
        </ProductSection>
      </>
    )
  }
  function paging(count: number) {
    return (
      <Show when={count > 0 && (answeredOffset() > 0 || hasNext())}>
        <div class="dinkster-actions">
          <Show when={answeredOffset() > 0}>
            <ProductButton
              onClick={() => {
                setOffset(answeredOffset() - 50)
                void load()
              }}
            >
              Previous
            </ProductButton>
          </Show>
          <Show when={hasNext()}>
            <ProductButton
              onClick={() => {
                setOffset(answeredOffset() + 50)
                void load()
              }}
            >
              Next
            </ProductButton>
          </Show>
        </div>
      </Show>
    )
  }
  const dispose = render(
    () => (
      <>
        <ProductShell
          title="QA administration"
          navigation={sections}
          currentHref={`/admin?view=${section()}`}
          onNavigate={navigate}
        >
          <ProductPage
            title={
              sections.find((item) => item.href === `/admin?view=${section()}`)!
                .label
            }
          >
            <Show when={page()} keyed>
              {(current) => (
                <ProductPageLoad
                  page={current}
                  read={read}
                  loadingLabel={`Loading ${section()}...`}
                  loadingPlacement="start"
                  presentation="inline"
                  arrival="fade"
                  inert={current.pending() && current.value() !== undefined}
                  known={
                    <div class="dinkster-stack">
                      <ProductNotice>
                        QA environment - test accounts and data. Not production.
                      </ProductNotice>
                      <ProductNotice>
                        Changes require two-step sign-in and a recent second
                        step.{' '}
                        <ProductLink href="/account/security">
                          Manage two-step sign-in
                        </ProductLink>
                        {' or '}
                        <ProductLink href="/sign-in?return_to=/admin">
                          sign in again
                        </ProductLink>
                        .
                      </ProductNotice>
                      <Show when={section() === 'accounts' && !editing()}>
                        <form
                          class="dinkster-actions"
                          onSubmit={(event) => {
                            event.preventDefault()
                            if (current.value() === undefined) return
                            setOffset(0)
                            void load()
                          }}
                        >
                          <span class="dinkster-templates-search">
                            <ProductIcon icon={Search} />
                            <ProductSearchInput
                              clearLabel="Clear account search"
                              aria-label="Search accounts"
                              placeholder="Search accounts"
                              disabled={current.value() === undefined}
                              value={search()}
                              onInput={(event) =>
                                setSearch(event.currentTarget.value)
                              }
                            />
                          </span>
                          <ProductButton
                            type="submit"
                            disabled={current.value() === undefined}
                          >
                            Search
                          </ProductButton>
                        </form>
                      </Show>
                      <Show
                        when={
                          section() === 'invitations' &&
                          !adding() &&
                          !removing()
                        }
                      >
                        <ProductButton
                          intent="add"
                          icon={Plus}
                          disabled={current.value() === undefined}
                          onClick={() => {
                            if (current.value() === undefined) return
                            setAdding(true)
                          }}
                        >
                          New invitation
                        </ProductButton>
                      </Show>
                    </div>
                  }
                >
                  {() => (
                    <div class="dinkster-stack">
                      <Show when={error()}>
                        <ProductErrorBanner onDismiss={() => setError('')}>
                          {error()}
                        </ProductErrorBanner>
                      </Show>
                      <Show when={section() === 'accounts'}>
                        <Show
                          when={editing()}
                          keyed
                          fallback={
                            <>
                              <Show
                                when={accounts().length}
                                fallback={
                                  <ProductPanelMessage
                                    tone="empty"
                                    message={
                                      answeredSearch()
                                        ? 'No matching accounts'
                                        : 'No accounts yet'
                                    }
                                  />
                                }
                              >
                                <ProductList label="Accounts" variant="grouped">
                                  <For each={accounts()}>
                                    {(account) => (
                                      <ProductListRow
                                        title={account.name}
                                        description={
                                          account.email ??
                                          'Organization account'
                                        }
                                        action={
                                          <ProductButton
                                            onClick={() => setEditing(account)}
                                          >
                                            Edit
                                          </ProductButton>
                                        }
                                      />
                                    )}
                                  </For>
                                </ProductList>
                              </Show>
                              {paging(accounts().length)}
                            </>
                          }
                        >
                          {accountForm}
                        </Show>
                      </Show>
                      <Show when={section() === 'invitations'}>
                        <Show
                          when={removing()}
                          keyed
                          fallback={
                            <Show
                              when={adding()}
                              fallback={
                                <Show
                                  when={invitations().length}
                                  fallback={
                                    <ProductPanelMessage tone="empty" message="No invitations yet" />
                                  }
                                >
                                  <ProductList
                                    label="Invitations"
                                    variant="grouped"
                                  >
                                    <For each={invitations()}>
                                      {(invitation) => (
                                        <ProductListRow
                                          title={invitation.email}
                                          description={
                                            invitation.real_partner_access
                                              ? 'Real partner access on'
                                              : 'Real partner access off'
                                          }
                                          action={
                                            <ProductButton
                                              intent="remove"
                                              onClick={() =>
                                                setRemoving(invitation)
                                              }
                                            >
                                              Remove
                                            </ProductButton>
                                          }
                                        />
                                      )}
                                    </For>
                                  </ProductList>
                                </Show>
                              }
                            >
                              {invitationForm()}
                            </Show>
                          }
                        >
                          {(invitation) => (
                            <ProductConfirmation
                              title="Remove this invitation?"
                              consequence={`${invitation.email} will not be able to sign in or request new tokens.`}
                              actionLabel="Remove invitation"
                              intent="remove"
                              pending={pending()}
                              onCancel={back}
                              onConfirm={async () => {
                                setPending(true)
                                try {
                                  if (
                                    !(await save(
                                      `/admin/api/invitations/${encodeURIComponent(invitation.email)}`,
                                      undefined,
                                      'DELETE',
                                    ))
                                  )
                                    return
                                  await load()
                                } finally {
                                  setPending(false)
                                }
                              }}
                            />
                          )}
                        </Show>
                      </Show>
                      <Show when={section() === 'settings' && limits()} keyed>
                        {(settings) => (
                          <ProductForm
                            actions="when-dirty"
                            initialValues={{
                              default: settings.default_daily_limit_usd,
                              daily: settings.daily_total_limit_usd ?? '',
                              monthly: settings.monthly_total_limit_usd ?? '',
                            }}
                            onSave={async (values) => {
                              if (
                                !(await save('/admin/api/settings', {
                                  default_daily_limit_usd: values.default,
                                  daily_total_limit_usd: values.daily || null,
                                  monthly_total_limit_usd:
                                    values.monthly || null,
                                }))
                              )
                                return false
                            }}
                          >
                            {(form) => (
                              <ProductPanel fill="quiet">
                                <div class="dinkster-stack">
                                  {amount(
                                    'Default daily limit per account (USD)',
                                    form.values().default,
                                    (value) => form.setValue('default', value),
                                    false,
                                    'default_daily_limit_usd',
                                  )}
                                  {amount(
                                    'QA-wide daily total (USD)',
                                    form.values().daily,
                                    (value) => form.setValue('daily', value),
                                    true,
                                    'daily_total_limit_usd',
                                  )}
                                  {amount(
                                    'Monthly total (USD)',
                                    form.values().monthly,
                                    (value) => form.setValue('monthly', value),
                                    true,
                                    'monthly_total_limit_usd',
                                  )}
                                </div>
                              </ProductPanel>
                            )}
                          </ProductForm>
                        )}
                      </Show>
                      <Show when={section() === 'history'}>
                        <For each={changes()}>
                          {(change) => (
                            <ProductSection
                              title={actions[change.what] ?? change.what}
                            >
                              <ProductPanel fill="quiet">
                                <ProductFacts
                                  label="Change details"
                                  items={[
                                    { label: 'Who', value: change.who },
                                    {
                                      label: 'When',
                                      value: new Date(
                                        change.at,
                                      ).toLocaleString(),
                                    },
                                    {
                                      label: 'Old value',
                                      value: describe(change.old),
                                    },
                                    {
                                      label: 'New value',
                                      value: describe(change.new),
                                    },
                                  ]}
                                />
                              </ProductPanel>
                            </ProductSection>
                          )}
                        </For>
                        <Show when={!changes().length}>
                          <p>No changes yet</p>
                        </Show>
                        {paging(changes().length)}
                      </Show>
                      <Show when={error()}>
                        <ProductButton onClick={() => void load()}>
                          Retry
                        </ProductButton>
                      </Show>
                    </div>
                  )}
                </ProductPageLoad>
              )}
            </Show>
          </ProductPage>
        </ProductShell>
        <ProductToast
          notification={toast()}
          onDismiss={() => setToast(undefined)}
        />
      </>
    ),
    options.root,
  )
  return () => {
    disposePage()
    dispose()
  }
}
