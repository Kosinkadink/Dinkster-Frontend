import { createSignal, For, Match, onCleanup, onMount, Show, Switch } from 'solid-js'
import { asConnectionId } from '@dinkster/core'
import {
  createSerialMutation,
  DinksterConnection,
  RequestFailure,
  type HomeRunReview,
  type HomeSetupWrite,
} from '@dinkster/client'
import { Check, House, LogIn, RotateCw, Unlink, UserMinus } from 'lucide-solid'
import { ProductAccountMenu } from '@dinkster/ui'
import UserPlus from 'lucide-solid/icons/user-plus'
import {
  ProductButton,
  ProductConfirmationDialog,
  ProductErrorBanner,
  ProductFacts,
  ProductField,
  ProductList,
  ProductListRow,
  ProductLoading,
  ProductPage,
  ProductPanel,
  ProductProjectSection,
  ProductSelect,
  ProductShell,
  ProductTextInput,
  ProductToast,
} from '@dinkster/ui'
import { useAppMessage } from './locale.js'
import { dataChanged, dataRead } from './data-invalidation.js'

export function HomeSetup() {
  const message = useAppMessage()
  const bridge = window.dinksterDesktop
  const signIn = bridge && 'signInHomeSetup' in bridge && bridge.signInHomeSetup
  const connection = new DinksterConnection({ id: asConnectionId('home-setup'), baseUrl: '', clientId: 'home-setup' })
  const api = connection.api.identity
  const mutation = createSerialMutation()
  const [busy, setBusy] = createSignal(false)
  const [wrongOwner, setWrongOwner] = createSignal(false)
  const [problem, setProblem] = createSignal<string>()
  const [launchFailure, setLaunchFailure] = createSignal<'visible' | 'dismissed'>()
  const [toast, setToast] = createSignal<{ message: string }>()
  const [confirm, setConfirm] = createSignal<{ label: string; notice: string; body: HomeSetupWrite }>()
  const [name, setName] = createSignal('')
  const [uid, setUid] = createSignal('')
  const [record, setRecord] = createSignal('')
  const [targets, setTargets] = createSignal<string[]>([])
  const [review, setReview] = createSignal<HomeRunReview>()
  const controller = new AbortController()
  let timer: number | undefined
  let refreshPending = false
  const read = async (signal: AbortSignal) => {
    const status = await api.homeSetup({ operation: 'status' }, signal)
    if (status.dedicated !== true || typeof status.signedIn !== 'boolean') throw new Error('Not a dedicated Home')
    if (!status.signedIn || status.pending || !status.enrollment) return { status }
    // Status is local. Even listing projects needs a fresh identity check online.
    const unavailable = (error: unknown) => {
      if (error instanceof RequestFailure && (error.status === 401 || error.status === 403)) throw error
      return undefined
    }
    const projects = (await api.homeSetup({ operation: 'projects' }, signal).catch(unavailable))?.projects
    if (!projects) return { status }
    const allowed = projects.find((row) => row.uid === status.allowedUid)
    const workflows = allowed
      ? (
          await api
            .homeSetup({ operation: 'workflows', project: allowed.project, uid: allowed.uid }, signal)
            .catch(unavailable)
        )?.workflows
      : []
    if (!workflows) return { status }
    const grants = await api.homeSetup({ operation: 'shares' }, signal).catch(unavailable)
    return { status, projects, allowed, workflows, grants }
  }
  const [state, setState] = createSignal<Awaited<ReturnType<typeof read>>>()
  const status = () => state()?.status
  const project = () => state()?.projects?.find((row) => row.uid === uid())
  const workflow = () => state()?.workflows?.find((row) => row.record === record())
  const revision = (row: { record: string; revision: number; name?: string }) =>
    message('homeSetup.revision', {
      name: row.name ?? state()?.workflows?.find((item) => item.record === row.record)?.name ?? row.record,
      revision: row.revision,
    })
  const fail = (error: unknown) => {
    setState(undefined)
    setReview(undefined)
    const code = error instanceof RequestFailure ? error.code : undefined
    setWrongOwner(code === 'home-owner-required')
    setProblem(
      message(
        code === 'home-output-required'
          ? 'homeSetup.outputRequired'
          : code === 'home-owner-required'
            ? 'homeSetup.owner'
            : code === 'home-setup-unavailable'
              ? 'homeSetup.unavailable'
              : code === 'home-setup-changed'
                ? 'homeSetup.changed'
                : 'homeSetup.failed',
      ),
    )
  }
  const finish = () => {
    setBusy(false)
    if (refreshPending && !controller.signal.aborted) {
      refreshPending = false
      void refresh()
    }
  }
  const refresh = async (write?: HomeSetupWrite | 'sign-in') => {
    if (busy()) {
      if (!write) refreshPending = true
      return
    }
    clearTimeout(timer)
    setWrongOwner(false)
    setBusy(true)
    setConfirm(undefined)
    setProblem(undefined)
    setToast(undefined)
    if (!write || write === 'sign-in' || write.operation === 'sign-out') setState(undefined)
    setReview(undefined)
    setTargets([])
    setRecord('')
    setUid('')
    const signal = controller.signal
    try {
      if (write) {
        if (write === 'sign-in') {
          // Desktop can create the pending request before the browser refuses to open.
          try {
            if (signIn) await signIn()
            setLaunchFailure(undefined)
          } catch {
            setLaunchFailure('visible')
          }
        } else {
          const answer = await mutation.run(() => api.homeSetup(write, signal))
          if (answer.ok !== true) throw new Error('Home setup refused')
          dataChanged(connection, 'home-setup')
        }
      }
      const next = await dataRead(connection, 'home-setup', ['status'], () => read(signal), {
        cacheable: () => false,
      })()
      signal.throwIfAborted()
      if (!next.status.pending) {
        if (write === 'sign-in' && launchFailure() && !next.status.signedIn) setProblem(message('homeSetup.failed'))
        setLaunchFailure(undefined)
      }
      setState(next)
      setName('')
      setUid(next.allowed?.uid ?? '')
      if (next.status.pending) timer = window.setTimeout(() => void refresh(), 2000)
      if (write && write !== 'sign-in' && write.operation !== 'sign-out')
        setToast({ message: message('homeSetup.updated') })
    } catch (error) {
      if (!signal.aborted) fail(error)
    } finally {
      finish()
    }
  }
  const inspect = async (id: string) => {
    const selected = state()?.allowed
    if (busy() || !selected) return
    setRecord(id)
    setTargets([])
    setReview(undefined)
    setProblem(undefined)
    const saved = workflow()
    if (!saved) return
    setBusy(true)
    const signal = controller.signal
    try {
      const request = {
        operation: 'pending-run' as const,
        project: selected.project,
        uid: selected.uid,
        record: id,
        revision: saved.revision,
      }
      const result = await dataRead(connection, 'home-setup', [request], () => api.homeSetup(request, signal), {
        cacheable: () => false,
      })()
      if (!signal.aborted) setReview(result)
    } catch (error) {
      if (!signal.aborted) fail(error)
    } finally {
      finish()
    }
  }
  onMount(() => {
    const recheck = () => {
      void refresh()
    }
    const events = ['focus', 'offline', 'online'] as const
    for (const event of events) window.addEventListener(event, recheck)
    void refresh()
    onCleanup(() => {
      controller.abort()
      clearTimeout(timer)
      for (const event of events) window.removeEventListener(event, recheck)
    })
  })
  const revoke = () => (
    <ProductButton
      icon={Unlink}
      density="panel"
      intent="remove"
      disabled={busy()}
      onClick={() =>
        setConfirm({
          label: message('homeSetup.revoke'),
          notice: message('homeSetup.revokeNotice'),
          body: { operation: 'revoke' },
        })
      }
    >
      {message('homeSetup.revoke')}
    </ProductButton>
  )
  return (
    <ProductShell
      title={message('homeSetup.account')}
      navigation={[]}
      currentHref=""
      onNavigate={() => {}}
      account={
        <Show when={(wrongOwner() || status()?.signedIn) && !status()?.pending && !busy()}>
          <ProductAccountMenu onSignOut={() => void refresh({ operation: 'sign-out' })} />
        </Show>
      }
    >
      <ProductPage title={message('homeSetup.title')}>
        <Show when={problem()}>
          {(error) => <ProductErrorBanner onDismiss={() => setProblem(undefined)}>{error()}</ProductErrorBanner>}
        </Show>
        <Show when={wrongOwner() && signIn}>
          <div>
            <ProductButton icon={LogIn} intent="add" fill="solid" onClick={() => void refresh('sign-in')}>
              {message('shell.account.signIn')}
            </ProductButton>
          </div>
        </Show>
        <Show
          when={state()}
          keyed
          fallback={
            <Show when={busy()}>
              <ProductLoading label={message('collection.state.loading')} />
            </Show>
          }
        >
          {({ status, projects, allowed, workflows, grants }) => (
            <Switch>
              <Match when={status.pending}>
                <Show when={launchFailure() === 'visible'}>
                  <ProductErrorBanner onDismiss={() => setLaunchFailure('dismissed')}>
                    {message('homeSetup.launchFailed')}
                  </ProductErrorBanner>
                </Show>
                <Show when={!launchFailure()}>
                  <p class="dinkster-description">{message('shell.account.finishInBrowser')}</p>
                </Show>
                <div>
                  <ProductButton disabled={busy()} onClick={() => void refresh({ operation: 'sign-out' })}>
                    {message('shell.account.cancelSignIn')}
                  </ProductButton>
                </div>
              </Match>
              <Match when={!status.signedIn || (status.enrollment && !projects)}>
                <Show
                  when={!status.signedIn}
                  fallback={<p class="dinkster-description">{message('homeSetup.unavailable')}</p>}
                >
                  <p class="dinkster-description">{message(status.enabled ? 'homeSetup.owner' : 'homeSetup.intro')}</p>
                  <Show when={signIn} fallback={<p class="dinkster-description">{message('homeSetup.desktop')}</p>}>
                    <div>
                      <ProductButton
                        icon={LogIn}
                        disabled={busy()}
                        intent="add"
                        fill="solid"
                        onClick={() => void refresh('sign-in')}
                      >
                        {message('shell.account.signIn')}
                      </ProductButton>
                    </div>
                  </Show>
                </Show>
                <Show when={status.enabled}>
                  <ProductPanel fill="quiet">
                    <p class="dinkster-description">{message('homeSetup.stopNotice')}</p>
                    <div class="dinkster-actions">
                      <ProductButton
                        density="panel"
                        disabled={busy()}
                        intent="remove"
                        onClick={() =>
                          setConfirm({
                            label: message('homeSetup.stop'),
                            notice: message('homeSetup.stopNotice'),
                            body: { operation: 'withdraw-run' },
                          })
                        }
                      >
                        {message('homeSetup.stop')}
                      </ProductButton>
                      {revoke()}
                    </div>
                  </ProductPanel>
                </Show>
              </Match>
              <Match when={!status.enabled}>
                <p class="dinkster-description">{message('homeSetup.intro')}</p>
                <div>
                  <ProductButton
                    icon={House}
                    disabled={busy()}
                    intent="add"
                    fill="solid"
                    onClick={() => void refresh({ operation: 'enable' })}
                  >
                    {message('homeSetup.enable')}
                  </ProductButton>
                </div>
              </Match>
              <Match when={!status.enrollment}>
                <ProductField label={message('homeSetup.name')}>
                  {(attributes) => (
                    <ProductTextInput
                      {...attributes}
                      value={name()}
                      disabled={busy()}
                      onInput={(event) => setName(event.currentTarget.value)}
                    />
                  )}
                </ProductField>
                <div>
                  <ProductButton
                    icon={House}
                    intent="add"
                    fill="solid"
                    disabled={busy() || !name().trim()}
                    onClick={() => void refresh({ operation: 'enroll', name: name().trim() })}
                  >
                    {message('homeSetup.enroll')}
                  </ProductButton>
                </div>
              </Match>
              <Match when={status.enrollment}>
                <ProductPanel fill="quiet">
                  <ProductProjectSection title={message('homeSetup.enrolled')} aside={revoke()} />
                </ProductPanel>
                <Show
                  when={status.approved}
                  fallback={
                    <ProductPanel fill="quiet">
                      <Show when={projects?.length} fallback={<p>{message('homeSetup.noProjects')}</p>}>
                        <ProductField label={message('homeSetup.project')} layout="inline">
                          {(attributes) => (
                            <ProductSelect
                              {...attributes}
                              value={uid()}
                              disabled={busy()}
                              placeholder={message('homeSetup.project')}
                              options={projects!.map((row) => ({
                                value: row.uid,
                                label: `${row.name} (${row.project})`,
                              }))}
                              onChange={(value) => {
                                setUid(value)
                                setRecord('')
                                setReview(undefined)
                              }}
                            />
                          )}
                        </ProductField>
                        <Show
                          when={allowed && uid() === allowed.uid}
                          fallback={
                            <div>
                              <ProductButton
                                icon={Check}
                                intent="add"
                                fill="solid"
                                disabled={busy() || !project()}
                                onClick={() =>
                                  void refresh({ operation: 'allow-project', project: project()!.project, uid: uid() })
                                }
                              >
                                {message('homeSetup.allow')}
                              </ProductButton>
                            </div>
                          }
                        >
                          <Show when={workflows?.length} fallback={<p>{message('homeSetup.empty')}</p>}>
                            <ProductField label={message('homeSetup.workflow')} layout="inline">
                              {(attributes) => (
                                <ProductSelect
                                  {...attributes}
                                  value={record()}
                                  disabled={busy()}
                                  placeholder={message('homeSetup.workflow')}
                                  options={workflows!.map((row) => ({ value: row.record, label: revision(row) }))}
                                  onChange={(id) => void inspect(id)}
                                />
                              )}
                            </ProductField>
                            <Show
                              when={review()}
                              keyed
                              fallback={<p class="dinkster-description">{message('homeSetup.waiting')}</p>}
                            >
                              {(item) => (
                                <>
                                  <ProductFacts
                                    label={message('homeSetup.workflow')}
                                    items={[
                                      { label: message('homeSetup.output'), value: item.outputId },
                                      { label: message('homeSetup.nodes'), value: item.nodes.join(', ') },
                                    ]}
                                  />
                                  <ProductField
                                    label={message('homeSetup.target')}
                                    layout="inline"
                                    description={message('homeSetup.limit')}
                                  >
                                    {(attributes) => (
                                      <ProductSelect
                                        {...attributes}
                                        disabled={busy()}
                                        selectedValues={targets()}
                                        options={item.targetChoices.map((value) => ({ value, label: value }))}
                                        placeholder={message('homeSetup.target')}
                                        onSelect={(value) =>
                                          setTargets((rows) =>
                                            rows.includes(value) ? rows.filter((id) => id !== value) : [...rows, value],
                                          )
                                        }
                                      />
                                    )}
                                  </ProductField>
                                  <div>
                                    <ProductButton
                                      icon={Check}
                                      intent="add"
                                      fill="solid"
                                      disabled={
                                        busy() ||
                                        !item.challenge ||
                                        !item.outputId ||
                                        !targets().length ||
                                        targets().length > 16
                                      }
                                      onClick={() =>
                                        void refresh({
                                          operation: 'approve-run',
                                          project: allowed!.project,
                                          uid: allowed!.uid,
                                          record: record(),
                                          revision: workflow()!.revision,
                                          challenge: item.challenge,
                                          outputId: item.outputId,
                                          targets: targets(),
                                        })
                                      }
                                    >
                                      {message('homeSetup.approve')}
                                    </ProductButton>
                                  </div>
                                </>
                              )}
                            </Show>
                          </Show>
                        </Show>
                      </Show>
                    </ProductPanel>
                  }
                  keyed
                >
                  {(approved) => (
                    <>
                      <ProductPanel fill="quiet">
                        <ProductProjectSection
                          title={revision(approved)}
                          aside={
                            <ProductButton
                              intent="remove"
                              disabled={busy()}
                              density="panel"
                              onClick={() =>
                                setConfirm({
                                  label: message('homeSetup.withdraw'),
                                  notice: message('homeSetup.withdrawNotice', { workflow: revision(approved) }),
                                  body: { operation: 'withdraw-run' },
                                })
                              }
                            >
                              {message('homeSetup.withdraw')}
                            </ProductButton>
                          }
                        >
                          <ProductFacts
                            label={message('homeSetup.workflow')}
                            items={[
                              { label: message('homeSetup.project'), value: approved.project },
                              { label: message('homeSetup.output'), value: approved.outputId },
                            ]}
                          />
                        </ProductProjectSection>
                      </ProductPanel>
                      <Show
                        when={
                          grants &&
                          approved.uid === allowed?.uid &&
                          approved.project === allowed.project &&
                          workflows?.some((row) => row.record === approved.record && row.revision === approved.revision)
                        }
                      >
                        <RunGrant
                          teams={grants!.teams}
                          busy={busy()}
                          onGrant={(team, email) =>
                            void refresh({
                              operation: 'share',
                              uid: approved.uid,
                              record: approved.record,
                              revision: approved.revision,
                              team,
                              email,
                            })
                          }
                        />
                      </Show>
                    </>
                  )}
                </Show>
                <Show
                  when={grants}
                  fallback={<p class="dinkster-description">{message('homeSetup.unavailable')}</p>}
                  keyed
                >
                  {(access) => (
                    <Show when={access.shares.length}>
                      <ProductList label={message('homeSetup.grants')}>
                        <For each={access.shares}>
                          {(row) => {
                            const revokeLabel = () =>
                              'compute' in row ? message('homeSetup.unshareCompute') : message('homeSetup.unshare')
                            return (
                              <ProductListRow
                                title={row.label}
                                description={
                                  'compute' in row
                                    ? message('homeSetup.compute', { worker: row.computeLabel })
                                    : `${row.project} / ${revision(row)}`
                                }
                                action={
                                  <ProductButton
                                    icon={UserMinus}
                                    density="panel"
                                    intent="remove"
                                    disabled={busy()}
                                    onClick={() =>
                                      setConfirm({
                                        label: revokeLabel(),
                                        notice:
                                          'compute' in row
                                            ? message('homeSetup.unshareComputeNotice', {
                                                name: row.label,
                                                worker: row.computeLabel,
                                              })
                                            : message('homeSetup.unshareNotice', { name: row.label }),
                                        body: { operation: 'unshare', shareId: row.id },
                                      })
                                    }
                                  >
                                    {revokeLabel()}
                                  </ProductButton>
                                }
                              />
                            )
                          }}
                        </For>
                      </ProductList>
                    </Show>
                  )}
                </Show>
              </Match>
            </Switch>
          )}
        </Show>
        <div>
          <ProductButton icon={RotateCw} disabled={busy()} onClick={() => void refresh()}>
            {message('common.refresh')}
          </ProductButton>
        </div>
        <Show when={confirm()} keyed>
          {(action) => (
            <ProductConfirmationDialog
              title={action.label}
              actionLabel={action.label}
              consequence={action.notice}
              intent="remove"
              onCancel={() => setConfirm(undefined)}
              onConfirm={() => void refresh(action.body)}
            />
          )}
        </Show>
        <ProductToast notification={toast()} onDismiss={() => setToast(undefined)} />
      </ProductPage>
    </ProductShell>
  )
}

function RunGrant(props: {
  readonly teams: readonly { id: string; name: string }[]
  readonly busy: boolean
  readonly onGrant: (team: string, email: string) => void
}) {
  const message = useAppMessage()
  const [team, setTeam] = createSignal(props.teams.length === 1 ? props.teams[0]!.id : '')
  const [email, setEmail] = createSignal('')
  const [invalid, setInvalid] = createSignal(false)
  return (
    <ProductPanel fill="quiet">
      <p class="dinkster-description">{message('homeSetup.scope')}</p>
      <Show when={props.teams.length} fallback={<p class="dinkster-description">{message('homeSetup.noTeam')}</p>}>
        <ProductField label={message('homeSetup.team')} layout="inline">
          {(attributes) => (
            <ProductSelect
              {...attributes}
              disabled={props.busy}
              value={team()}
              onChange={setTeam}
              placeholder={message('homeSetup.team')}
              options={props.teams.map(({ id, name }) => ({ value: id, label: name }))}
            />
          )}
        </ProductField>
        <ProductField
          label={message('homeSetup.email')}
          layout="inline"
          error={invalid() ? message('homeSetup.invalidEmail') : ''}
        >
          {(attributes) => (
            <ProductTextInput
              {...attributes}
              type="email"
              disabled={props.busy}
              value={email()}
              autocomplete="off"
              onInput={(event) => {
                setEmail(event.currentTarget.value)
                setInvalid(event.currentTarget.validity.typeMismatch)
              }}
            />
          )}
        </ProductField>
        <div class="dinkster-actions">
          <ProductButton
            icon={UserPlus}
            intent="add"
            fill="solid"
            disabled={props.busy || !email().trim() || invalid() || !props.teams.some((row) => row.id === team())}
            onClick={() => props.onGrant(team(), email().trim())}
          >
            {message('homeSetup.grant')}
          </ProductButton>
        </div>
      </Show>
    </ProductPanel>
  )
}
