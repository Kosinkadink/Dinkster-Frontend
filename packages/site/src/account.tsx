import {
  For,
  Show,
  batch,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  untrack,
  type JSX,
} from 'solid-js'
import { render } from './render.js'
import { createStore, reconcile } from 'solid-js/store'
import { CreditCard, KeyRound, Package, Plus, Shield, User } from 'lucide-solid'
import {
  ProductAccountMenu,
  ProductAuthCard,
  ProductButton,
  ProductCodeBlock,
  ProductCopyButton,
  ProductDisclosure,
  ProductErrorBanner,
  ProductFacts,
  ProductField,
  ProductLink,
  ProductList,
  ProductListRow,
  ProductNotice,
  ProductPage,
  ProductPageLoad,
  ProductPanel,
  ProductProviderButton,
  ProductSection,
  ProductStatusPill,
  ProductQrCode,
  ProductRadio,
  ProductSelect,
  ProductShell,
  ProductTextInput,
  ProductToast,
  copyText,
  createPageLoad,
  PageLoadError,
  reportProductEvent,
  type ProductRole,
} from '@dinkster/ui'
import '@dinkster/ui/styles.css'

export interface AccountControl {
  text: string
  icon?: 'plus'
  role?: ProductRole
  press?: 'commits' | 'opens' | 'aside'
  go?: string
  href?: string
  external?: string
  disabled?: boolean | string
  changed_fields?: string[]
  provider?: string
  providerName?: string
  [key: string]: unknown
}
interface Conditional {
  when?: string
  unless?: string
}
interface AccountRow extends Conditional {
  label: string
  detail: string
  actions: AccountControl[]
  inactive?: boolean
}
interface Fact {
  label: string
  value: string
  chip?: string
  tone?: 'good' | 'warning' | 'problem' | 'neutral'
  link?: AccountControl
}
export interface AccountBlock extends Conditional, Partial<AccountControl> {
  t:
    | 'h1'
    | 'h2'
    | 'section'
    | 'panel'
    | 'steps'
    | 'or'
    | 'p'
    | 'link'
    | 'button'
    | 'buttons'
    | 'provider'
    | 'field'
    | 'select'
    | 'facts'
    | 'rows'
    | 'codes'
    | 'qr'
    | 'key'
  blocks?: AccountBlock[]
  text?: string
  id?: string
  label?: string
  kind?: string
  value?: string
  hint?: string
  error?: string
  muted?: boolean
  link?: AccountControl
  aside?: AccountControl
  items?: AccountControl[] | AccountRow[] | Fact[] | string[]
  options?: string[]
  values?: string[]
  history_label?: string
  src?: string
  alt?: string
  copy?: string
  inlineCopy?: boolean
  role?: ProductRole
  provider?: string
}
interface Message {
  tone: 'success' | 'error' | 'info'
  text: string
  link?: AccountControl
}
export interface AccountModel {
  titlePending?: boolean
  screen: {
    id: string
    state_of?: string
    layout: string
    nav?: string
    blocks: AccountBlock[]
    banner?: Message
    back?: AccountControl
    footer?: { text: string; action: AccountControl }
  }
  state: {
    flags: Record<string, boolean>
    flash: Message | null
    dismissedBanner?: string | null
  }
  navigation: { id: string; text: string; go: string; href: string }[]
  username: string
  email?: string
  pictureSrc?: string | null
  signOut: AccountControl
}
export interface AccountViewOptions {
  root: HTMLElement
  config: { providers: string[] }
  onAction: (control: AccountControl) => Promise<void>
  onNavigate: (id: string) => void
  onChange: (id: string, value: string) => void
}

const navigationIcons = {
  profile: User,
  security: Shield,
  'api-keys': KeyRound,
  billing: CreditCard,
  publishing: Package,
}
const sentenceLabel = (label: string) =>
  label === 'API Keys' ? 'API keys' : label

function flattenBlocks(
  blocks: AccountBlock[],
  include: (block: AccountBlock) => boolean = () => true,
): AccountBlock[] {
  return blocks
    .filter(include)
    .flatMap((block) => [block, ...flattenBlocks(block.blocks ?? [], include)])
}

/** The account service owns API calls and secret lifetime; this view owns DOM
 * and interaction behavior. Fields expose data-account-field to that controller. */
export function accountView(options: AccountViewOptions) {
  const [model, setModel] = createSignal<AccountModel>()
  const [blocks, setBlocks] = createStore<AccountBlock[]>([])
  const controls = createMemo(() => flattenBlocks(blocks))
  const [pending, setPending] = createSignal<AccountControl>()
  const [edits, setEdits] = createSignal<Record<string, string>>({})
  const baselines: Record<string, string> = {}
  let sourceState: AccountModel['state'] | undefined
  const [page, setPage] =
    createSignal<ReturnType<typeof createPageLoad<AccountModel | undefined>>>()
  let pageId: string | undefined
  let readPage: () => Promise<AccountModel | undefined>
  let disposePage = () => {}
  const disabled = (control: AccountControl) =>
    control.changed_fields?.every((id) => id in baselines)
      ? !control.changed_fields.some(
          (id) =>
            (edits()[id] ??
              controls().find((block) => block.id === id)?.value ??
              '') !== baselines[id],
        )
      : !!control.disabled
  const change = (id: string, value: string) => {
    setEdits((current) => ({ ...current, [id]: value }))
    options.onChange(id, value)
  }
  const [dismissed, setDismissed] = createSignal<Message>()
  const [notification, setNotification] = createSignal<{ message: string }>()
  let lastFlash: Message | null = null
  const visible = (item: Conditional) =>
    (!item.when || !!model()?.state.flags[item.when]) &&
    (!item.unless || !model()?.state.flags[item.unless])
  const route = () =>
    model()?.screen.id.startsWith('account.publishing')
      ? ('registry' as const)
      : ('account' as const)
  const activate = async (control: AccountControl) => {
    if (pending() || page()?.pending() || disabled(control)) return
    setPending(control)
    const start = performance.now()
    try {
      await options.onAction(control)
    } finally {
      reportProductEvent({
        type: 'interaction-timing',
        route: route(),
        durationMs: performance.now() - start,
      })
      setPending(undefined)
    }
  }
  const action = (control: AccountControl, link = false): JSX.Element =>
    link ? (
      <ProductLink
        href={control.href || '#'}
        onClick={(event) => {
          event.preventDefault()
          void activate(control)
        }}
      >
        {sentenceLabel(control.text)}
      </ProductLink>
    ) : (
      <ProductButton
        intent={control.role ?? 'neutral'}
        fill={control.press === 'commits' ? 'solid' : 'outline'}
        icon={control.icon === 'plus' ? Plus : undefined}
        type={control.press === 'commits' ? 'submit' : 'button'}
        disabled={disabled(control) || (!!pending() && pending() !== control)}
        pending={pending() === control}
        data-changed-fields={
          control.changed_fields
            ? JSON.stringify(control.changed_fields)
            : undefined
        }
        data-go={control.go || control.external}
        onClick={(event) => {
          event.preventDefault()
          void activate(control)
        }}
      >
        {sentenceLabel(control.text)}
      </ProductButton>
    )
  const message = (item: Message): JSX.Element => (
    <Show when={dismissed() !== item}>
      <Show
        when={item.tone === 'error'}
        fallback={
          <ProductNotice>
            {item.text} {item.link && action(item.link, true)}
          </ProductNotice>
        }
      >
        <ProductErrorBanner
          onDismiss={() => {
            if (sourceState?.flash === item) sourceState.flash = null
            else if (sourceState)
              sourceState.dismissedBanner = model()?.screen.id ?? null
            setDismissed(item)
          }}
        >
          {item.text} {item.link && action(item.link, true)}
        </ProductErrorBanner>
      </Show>
    </Show>
  )
  const actionNote = (control: AccountControl) =>
    !control.providerName && typeof control.disabled === 'string'
  const rows = (
    items: () => AccountRow[],
    label: () => string,
    plain = false,
  ) => (
    <ProductList label={label()} variant={plain ? 'plain' : 'grouped'}>
      <For each={items()}>
        {(row) => (
          <ProductListRow
            dataAttributes={{ 'data-account-row': '' }}
            title={
              <>
                {row.label}
                <Show
                  when={row.actions.some(
                    (control) =>
                      control.providerName &&
                      typeof control.disabled === 'string',
                  )}
                >
                  <ProductStatusPill tone="neutral">
                    Only method
                  </ProductStatusPill>
                </Show>
              </>
            }
            description={row.detail}
            status={
              row.actions.some(actionNote) ? (
                <For each={row.actions}>
                  {(control) => (
                    <Show when={actionNote(control)}>
                      <span class="dinkster-description">
                        {control.disabled}
                      </span>
                    </Show>
                  )}
                </For>
              ) : undefined
            }
            action={
              <div class="dinkster-actions">
                <For each={row.actions}>
                  {(control) => (
                    <div class="dinkster-stack">
                      {action(control)}
                      <Show when={actionNote(control)}>
                        <span class="dinkster-description">
                          {control.disabled}
                        </span>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            }
          />
        )}
      </For>
    </ProductList>
  )
  const block = (
    item: AccountBlock,
    inPanel = false,
    cancel?: AccountBlock,
  ): JSX.Element => {
    const label = () => item.label ?? ''
    switch (item.t) {
      case 'h1':
        return null
      case 'h2':
        return <h2 class="dinkster-heading">{item.text}</h2>
      case 'section':
        return (
          <ProductSection
            {...(item.id ? { id: item.id } : {})}
            title={item.text ?? ''}
          >
            {renderBlocks(() => item.blocks ?? [])}
          </ProductSection>
        )
      case 'panel':
        return (
          <ProductPanel fill="quiet">
            {renderBlocks(() => item.blocks ?? [], true)}
          </ProductPanel>
        )
      case 'steps':
      case 'p':
        return (
          <p
            class={
              item.muted || item.t === 'steps'
                ? 'dinkster-description'
                : 'dinkster-paragraph'
            }
          >
            {item.text} {item.link && action(item.link, true)}
          </p>
        )
      case 'or':
        return options.config.providers.length ? (
          <p class="dinkster-auth-separator">{item.text}</p>
        ) : null
      case 'link':
        return item.text === 'Cancel' ? (
          <div class="dinkster-actions">{action(item as AccountControl)}</div>
        ) : (
          action(item as AccountControl, true)
        )
      case 'button':
        return (
          <div
            class="dinkster-actions"
            data-layout={cancel ? 'paired' : undefined}
          >
            {cancel && action(cancel as AccountControl)}
            {action(item as AccountControl)}
          </div>
        )
      case 'provider': {
        const provider =
          options.config.providers.includes(item.provider ?? '') &&
          (item.provider === 'github' || item.provider === 'google') ? (
            <ProductProviderButton
              provider={item.provider}
              type="button"
              disabled={
                disabled(item as AccountControl) ||
                (!!pending() && pending() !== item)
              }
              pending={pending() === item}
              onClick={() => {
                void activate(item as AccountControl)
              }}
            >
              {item.text}
            </ProductProviderButton>
          ) : null
        return cancel ? (
          <div class="dinkster-actions" data-layout="paired">
            {action(cancel as AccountControl)}
            {provider}
          </div>
        ) : (
          provider
        )
      }
      case 'buttons':
        return (
          <div class="dinkster-actions">
            <For each={item.items as AccountControl[]}>
              {(control) => action(control)}
            </For>
          </div>
        )
      case 'field':
        return (
          <ProductField
            label={label()}
            description={item.hint ?? ''}
            error={item.error ?? ''}
            controls={item.aside && action(item.aside, true)}
          >
            {(attributes) => (
              <ProductTextInput
                {...attributes}
                data-account-field={item.id}
                type={item.kind === 'password' ? 'password' : 'text'}
                value={item.value ?? ''}
                disabled={!!pending()}
                autocomplete="off"
                inputmode={item.kind === 'code' ? 'numeric' : undefined}
                maxlength={item.kind === 'code' ? 6 : undefined}
                onInput={(event) => change(item.id!, event.currentTarget.value)}
              />
            )}
          </ProductField>
        )
      case 'select':
        if (item.kind === 'radio') {
          return (
            <div
              class="dinkster-account-choices"
              role="radiogroup"
              aria-label={label()}
            >
              <For each={item.values}>
                {(value, index) => (
                  <ProductRadio
                    name={item.id}
                    label={item.options?.[index()] ?? value}
                    value={value}
                    checked={item.value === value}
                    disabled={!!pending()}
                    onChange={() => change(item.id!, value)}
                  />
                )}
              </For>
            </div>
          )
        }
        return (
          <ProductField label={label()}>
            {(attributes) => (
              <ProductSelect
                {...attributes}
                data-account-field={item.id}
                disabled={!!pending()}
                value={
                  item.value ?? item.values?.[0] ?? item.options?.[0] ?? ''
                }
                onChange={(value) => change(item.id!, value)}
                options={(item.options ?? []).map((label, index) => ({
                  value: item.values?.[index] ?? label,
                  label,
                }))}
              />
            )}
          </ProductField>
        )
      case 'facts':
        return (
          <ProductFacts
            label="Account details"
            items={(item.items as Fact[]).map((fact) => ({
              label: fact.label,
              value: (
                <>
                  {fact.value}{' '}
                  <Show when={fact.chip}>
                    <ProductStatusPill tone={fact.tone ?? 'neutral'}>
                      {fact.chip}
                    </ProductStatusPill>
                  </Show>{' '}
                  {fact.link && action(fact.link, true)}
                </>
              ),
            }))}
          />
        )
      case 'rows': {
        const items = () => (item.items as AccountRow[]).filter(visible)
        if (!item.history_label)
          return rows(items, () => 'Account items', inPanel)
        const active = () => items().filter((row) => !row.inactive)
        const inactive = () => items().filter((row) => row.inactive)
        return (
          <div class="dinkster-stack">
            <Show
              when={active().length}
              fallback={<p class="dinkster-description">No active tokens.</p>}
            >
              {rows(active, () => 'Active tokens')}
            </Show>
            <Show when={inactive().length}>
              <ProductPanel fill="quiet">
                <ProductDisclosure
                  title={`${item.history_label} (${inactive().length})`}
                >
                  {rows(
                    inactive,
                    () => item.history_label ?? 'Inactive tokens',
                    true,
                  )}
                </ProductDisclosure>
              </ProductPanel>
            </Show>
          </div>
        )
      }
      case 'codes':
        return (
          <ProductCodeBlock
            label="Recovery codes"
            value={(item.items as string[]).join('\n')}
          />
        )
      case 'qr':
        return (
          <ProductQrCode
            src={item.src ?? ''}
            alt={item.alt ?? 'QR code for the authenticator app'}
          />
        )
      case 'key':
        if (item.inlineCopy) {
          return (
            <section class="dinkster-stack" aria-label={label()}>
              <span class="dinkster-description">{label()}</span>
              <div class="dinkster-command">
                <pre><code>{item.value}</code></pre>
                <ProductCopyButton iconOnly copy={() => copyText(item.value ?? '')} />
              </div>
            </section>
          )
        }
        return (
          <ProductCodeBlock
            label={label() || 'Secret value'}
            value={item.value ?? ''}
            action={action({
              text: item.copy ?? 'Copy',
              role: item.role ?? 'neutral',
              press: item.press ?? 'aside',
            })}
          />
        )
    }
  }
  const renderBlocks = (
    items: () => AccountBlock[],
    inPanel = false,
  ): JSX.Element => {
    const shown = createMemo(() =>
      items().filter(
        (item) =>
          visible(item) &&
          (item.t !== 'provider' ||
            options.config.providers.includes(item.provider ?? '')),
      ),
    )
    return (
      <For each={shown()}>
        {(item, index) => (
          <Show
            when={
              !(
                item.t === 'link' &&
                item.text === 'Cancel' &&
                (shown()[index() - 1]?.t === 'button' ||
                  shown()[index() - 1]?.t === 'provider')
              )
            }
          >
            <Show when={item.t} keyed>
              {(_type) =>
                block(
                  item,
                  inPanel,
                  shown()[index() + 1]?.t === 'link' &&
                    shown()[index() + 1]?.text === 'Cancel'
                    ? shown()[index() + 1]
                    : undefined,
                )
              }
            </Show>
          </Show>
        )}
      </For>
    )
  }
  const dispose = render(() => {
    const title = createMemo(
      () => controls().find((item) => item.t === 'h1')?.text ?? 'Account',
    )
    const navigation = createMemo(() =>
      model()?.screen.layout === 'account'
        ? model()!.navigation.map((item) => ({
            label: sentenceLabel(item.text),
            href: item.href,
            icon:
              navigationIcons[item.id as keyof typeof navigationIcons] ?? User,
          }))
        : [],
    )
    const content = () => (
      <div class="dinkster-page-body dinkster-stack">
        <Show when={model()!.screen.back}>
          {(back) => action(back(), true)}
        </Show>
        <Show
          when={
            model()!.state.flash?.tone !== 'success' && model()!.state.flash
          }
        >
          {(flash) => message(flash() as Message)}
        </Show>
        <Show
          when={
            model()!.state.dismissedBanner !== model()!.screen.id &&
            model()!.screen.banner
          }
        >
          {(banner) => message(banner() as Message)}
        </Show>
        {renderBlocks(() => model()!.screen.blocks)}
      </div>
    )
    const pageContent = () => (
      <Show when={page()} fallback={content()}>
        {(current) => (
          <ProductPageLoad
            page={current()}
            read={() => readPage()}
            loadingLabel="Loading account..."
          >
            {() => content()}
          </ProductPageLoad>
        )}
      </Show>
    )
    return (
      <div class="dinkster-root" data-density="site" data-theme="dark">
        <Show when={model()}>
          <form
            data-screen={model()!.screen.id}
            aria-busy={page()?.pending() ?? false}
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              if (page()?.pending()) return
              const control = flattenBlocks(blocks, visible).find(
                (item) => item.t === 'button' && item.press === 'commits',
              )
              if (control) void activate(control as AccountControl)
            }}
          >
            <Show
              when={model()!.screen.layout === 'card'}
              fallback={
                <ProductShell
                  title="Account"
                  navigation={navigation()}
                  currentHref={
                    model()!.navigation.find(
                      (item) => item.id === model()!.screen.nav,
                    )?.href ?? ''
                  }
                  onNavigate={(href) => {
                    const item = model()!.navigation.find(
                      (entry) => entry.href === href,
                    )
                    if (item) options.onNavigate(item.go)
                  }}
                  account={
                    <ProductAccountMenu
                      name={model()!.username}
                      email={model()!.email ?? ''}
                      pictureSrc={model()!.pictureSrc ?? null}
                      onSignOut={() => {
                        void activate(model()!.signOut)
                      }}
                    />
                  }
                >
                  <ProductPage title={title()}>{pageContent()}</ProductPage>
                </ProductShell>
              }
            >
              <ProductAuthCard
                title={model()!.titlePending ? undefined : title()}
                signIn={
                  (model()!.screen.state_of ?? model()!.screen.id) === 'sign-in'
                }
                footer={
                  <Show when={model()!.screen.footer}>
                    {(footer) => (
                      <div class="dinkster-auth-footer">
                        <p class="dinkster-description">{footer().text}</p>
                        {action(footer().action)}
                      </div>
                    )}
                  </Show>
                }
              >
                {pageContent()}
              </ProductAuthCard>
            </Show>
          </form>
          <ProductToast
            notification={notification()}
            onDismiss={() => {
              if (sourceState) sourceState.flash = null
              setNotification(undefined)
            }}
          />
        </Show>
      </div>
    )
  }, options.root)
  function draw(next: AccountModel) {
    const previous = model()?.screen.id
    sourceState = next.state
    const nextControls = flattenBlocks(next.screen.blocks)
    for (const control of nextControls) {
      if (control.changed_fields && control.disabled === true) {
        for (const id of control.changed_fields) {
          baselines[id] =
            nextControls.find((field) => field.id === id)?.value ?? ''
        }
      }
    }
    batch(() => {
      setEdits({})
      const nextBlocks = structuredClone(next.screen.blocks)
      if (previous !== next.screen.id) setBlocks(nextBlocks)
      else setBlocks(reconcile(nextBlocks, { key: null, merge: true }))
      setModel({
        ...next,
        screen: { ...next.screen, blocks },
        state: { ...next.state, flags: { ...next.state.flags } },
      })
    })
    document.title = `${next.titlePending ? 'Account' : (nextControls.find((item) => item.t === 'h1')?.text ?? 'Account')} | Dinkster`
    if (next.state.flash !== lastFlash) {
      lastFlash = next.state.flash
      setNotification(
        next.state.flash?.tone === 'success'
          ? { message: next.state.flash.text }
          : undefined,
      )
    }
    if (previous !== next.screen.id)
      reportProductEvent({ type: 'page-viewed', route: route() })
  }
  return {
    render: draw,
    load(next: AccountModel, read: () => Promise<AccountModel | undefined>) {
      if (pageId !== next.screen.id) {
        disposePage()
        pageId = next.screen.id
        const current = createRoot((dispose) => {
          disposePage = dispose
          const current = createPageLoad<AccountModel | undefined>()
          createEffect(() => {
            const answer = current.value()
            if (answer) untrack(() => draw(answer))
          })
          return current
        })
        batch(() => {
          setPage(current)
          draw(next)
        })
      }
      readPage = async () => {
        try {
          return await read()
        } catch (cause) {
          const accessDenied =
            cause instanceof Error &&
            'status' in cause &&
            (cause.status === 401 || cause.status === 403)
          throw new PageLoadError(
            accessDenied
              ? 'Could not load account. You do not have access.'
              : 'Could not load account',
            !accessDenied,
          )
        }
      }
      return page()!.load(readPage)
    },
    clear() {
      disposePage()
      pageId = undefined
      setPage(undefined)
      sourceState = undefined
      lastFlash = null
      for (const id of Object.keys(baselines)) delete baselines[id]
      batch(() => {
        setModel(undefined)
        setBlocks([])
        setNotification(undefined)
        setDismissed(undefined)
        setEdits({})
      })
    },
    dispose() {
      disposePage()
      dispose()
    },
  }
}
