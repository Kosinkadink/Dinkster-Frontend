import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from 'solid-js'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import Users from 'lucide-solid/icons/users'
import type { CollabSessionDescriptor, SharedSessionStatus } from '@dinkster/core'
import type { AppState, CollabTabState, Tab } from './app-state.js'
import type { BoardEntry } from './board-workspace.js'
import { actorColor, actorLabel } from './collab-presence.js'
import { ProductNotice } from './ProductForm.js'
import { createPageLoad, retainedPageRead, invalidatePageReads, PageLoadError, ProductInlineProblem, ProductButton as SharedButton, ProductConfirmation, ProductScrollbar } from '@dinkster/ui'
import { ProductButton } from './ProductControls.js'
import { ProductEmptyState, ProductListRow, ProductPanelHeader } from './ProductSurfaces.js'
import { useSignal } from './solid-adapter.js'
import { useAppMessage } from './locale.js'
import { failureMessage, pageLoadFailure } from './request-failure.js'
import { activeProjectId } from './projects.js'

type CollabActionKey = 'refresh' | 'leave' | 'end' | `join:${string}`
type SessionListState = 'loading' | 'ready' | 'unavailable' | 'error'
type SessionSource = 'workflow' | 'board'
type ActiveMembership = CollabTabState | (NonNullable<BoardEntry['shared']> & { readonly baseUrl: string })

const sessionListHeights = new WeakMap<AppState, Map<string, number>>()

const statusLabel = (status: SharedSessionStatus): string => {
  switch (status) {
    case 'live': return 'Live'
    case 'catching-up': return 'Catching up'
    case 'closed': return 'Closed'
    case 'error': return 'Error'
    default: return status
  }
}

const statusDetail = (status: SharedSessionStatus): string => {
  switch (status) {
    case 'live': return 'Edits are synchronized with everyone in this session.'
    case 'catching-up': return 'Receiving changes before live editing resumes.'
    case 'closed': return 'This session has ended. Keep the current document by leaving the session.'
    case 'error': return 'Synchronization stopped. Leave to keep the current document locally.'
    default: return 'Session status reported by the collaboration service.'
  }
}

const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
const settingValueLabel = (value: unknown): string => JSON.stringify(value) ?? 'undefined'

export function CollabPanel(props: { app: AppState; requestClose: () => void }) {
  const message = useAppMessage()
  const tabs = useSignal(props.app.tabs)
  const activeTabId = useSignal(props.app.activeTabId)
  const collabTabs = useSignal(props.app.collabTabs)
  const boards = useSignal(props.app.boards.entries)
  const backends = useSignal(props.app.backends)
  const backendsTick = useSignal(props.app.backendsTick)
  const settingsChanged = useSignal(props.app.settings.changed)
  const activeBoard = () => boards().find((entry) => `page:board:${entry.id}` === activeTabId())
  const activeTab = (): Tab | undefined => tabs().find((tab) => tab.id === activeTabId())
  const activeCollab = createMemo<ActiveMembership | undefined>(() => {
    const board = activeBoard()
    if (board) return board.shared ? { ...board.shared, baseUrl: board.baseUrl } : undefined
    const tab = activeTab()
    return tab === undefined ? undefined : collabTabs().get(tab.id)
  })
  const backend = createMemo(() => {
    activeTabId()
    boards()
    backends()
    backendsTick()
    return props.app.collabBackend()
  })
  const principal = createMemo(() => {
    const owner = backend()
    return owner === undefined ? () => undefined : useSignal(owner.connection.principalGeneration)
  })
  const boardsEnabled = createMemo(() => {
    settingsChanged()
    return props.app.settings.get<boolean>('features.board.enabled')
  })
  const closedSessions = new Set<string>()
  const pages = { workflow: createPageLoad<readonly CollabSessionDescriptor[]>(), board: createPageLoad<readonly CollabSessionDescriptor[]>() }
  const sources = createMemo<readonly SessionSource[]>(() => boardsEnabled() ? ['workflow', 'board'] : ['workflow'])
  const displayScope = createMemo(() => JSON.stringify([activeProjectId(), backend()?.baseUrl, principal()(), boardsEnabled()]))
  const heights = sessionListHeights.get(props.app) ?? new Map<string, number>()
  sessionListHeights.set(props.app, heights)
  const [listWidth, setListWidth] = createSignal(0)
  const heightKey = () => `${displayScope()}:${listWidth()}`
  const read = createMemo(() => {
    const owner = backend()
    const key = JSON.stringify(['collab-sessions', activeProjectId(), owner?.baseUrl, principal()(), boardsEnabled()])
    const sourceRead = (source: SessionSource) => retainedPageRead(owner?.connection ?? props.app, `${key}:${source}`, async () => {
      if (owner === undefined) return []
      try { return (await props.app.listCollabSessions(source)).filter((session) => !closedSessions.has(session.sessionId)) }
      catch (error) { throw pageLoadFailure(error, 'Shared sessions could not be loaded.') }
    })
    return { workflow: sourceRead('workflow'), board: sourceRead('board') }
  })

  const [pending, setPending] = createSignal<ReadonlySet<CollabActionKey>>(new Set())
  const [failures, setFailures] = createSignal<ReadonlyMap<CollabActionKey, string>>(new Map())
  const [announcement, setAnnouncement] = createSignal('')
  const [sessions, setSessions] = createSignal<readonly CollabSessionDescriptor[]>([])
  const [listStates, setListStates] = createSignal<Readonly<Record<SessionSource, SessionListState>>>({ workflow: 'loading', board: 'loading' })
  const reserveWorkflow = () => boardsEnabled() && listStates().workflow === 'loading' && sessions().some((session) => session.documentKind === 'board')
  const setListState = (state: SessionListState, source?: SessionSource): void => {
    setListStates((current) => source ? { ...current, [source]: state } : { workflow: state, board: state })
  }
  const [refreshing, setRefreshing] = createSignal(false)
  const [confirmingEnd, setConfirmingEnd] = createSignal<string>()
  let unsharedState: HTMLElement | undefined
  let currentSessionCard: HTMLElement | undefined
  let endButton: HTMLButtonElement | undefined
  let panel: HTMLDivElement | undefined
  let workflowSource: HTMLDivElement | undefined
  let refreshRevision = 0
  let refreshQueued = false
  let live = true

  const isPending = (key: CollabActionKey): boolean => pending().has(key)
  const setActionPending = (key: CollabActionKey, value: boolean): void => {
    setPending((current) => {
      const next = new Set(current)
      if (value) next.add(key)
      else next.delete(key)
      return next
    })
  }
  const setFailure = (key: CollabActionKey, message: string | undefined): void => {
    setFailures((current) => {
      const next = new Map(current)
      if (message === undefined) next.delete(key)
      else next.set(key, message)
      return next
    })
  }
  const failureFor = (key: CollabActionKey): string | undefined => failures().get(key)
  const focusSoon = (target: () => HTMLElement | undefined): void => {
    queueMicrotask(() => target()?.focus())
  }

  const refresh = async (
    initial = false,
    preserveAnnouncement = false,
    supersedePending = false,
  ): Promise<void> => {
    if (!live) return
    if (isPending('refresh')) {
      if (supersedePending) {
        refreshRevision += 1
        refreshQueued = true
      }
      return
    }
    if (backend() === undefined) {
      setSessions([])
      setListState('unavailable')
      setFailure('refresh', undefined)
      return
    }
    const revision = ++refreshRevision
    const request = read()
    setActionPending('refresh', true)
    setRefreshing(!initial && !preserveAnnouncement)
    setFailure('refresh', undefined)
    if (!initial && !preserveAnnouncement) setAnnouncement('Refreshing shared sessions.')
    const refreshAnnouncement = announcement()
    try {
      const publish = (source: SessionSource): void => {
        if (!live || revision !== refreshRevision || request !== read()) return
        const page = pages[source]
        setSessions((current) => [
          ...current.filter((session) => (session.documentKind ?? 'workflow') !== source),
          ...(page.value() ?? []).filter((session) => !closedSessions.has(session.sessionId)),
        ])
        setListState(page.error() ? 'error' : page.value() === undefined ? 'loading' : 'ready', source)
      }
      await Promise.all(sources().map(async (source) => {
        const loading = pages[source].load(request[source])
        publish(source)
        await loading
        publish(source)
      }))
      if (!live || revision !== refreshRevision) return
      const failure = sources().map((source) => pages[source].error()).find(Boolean)
      if (failure) throw failure
      const next = sessions()
      if (!preserveAnnouncement && announcement() === refreshAnnouncement) {
        setAnnouncement(next.length === 1 ? '1 shared session available.' : `${next.length} shared sessions available.`)
      }
    } catch (error) {
      if (!live || revision !== refreshRevision) return
      setFailure('refresh', failureMessage(error, 'Shared sessions could not be loaded.'))
      if (!preserveAnnouncement && announcement() === refreshAnnouncement) setAnnouncement('Shared sessions could not be loaded.')
    } finally {
      if (!live || request !== read() || revision !== refreshRevision && !refreshQueued) return
      setActionPending('refresh', false)
      if (refreshQueued) {
        refreshQueued = false
        void refresh(false, true)
      }
    }
  }

  createEffect(on(read, () => {
    refreshRevision++
    refreshQueued = false
    closedSessions.clear()
    setPending(new Set<CollabActionKey>())
    setFailures(new Map<CollabActionKey, string>())
    setConfirmingEnd(undefined)
    setSessions([])
    setListState('loading')
    untrack(() => { void refresh(true) })
  }))

  createEffect<ActiveMembership | undefined>((previous) => {
    const current = activeCollab()
    if (previous === undefined && current !== undefined) {
      setFailure('leave', undefined)
      setFailure('end', undefined)
    }
    if (
      previous !== undefined && current === undefined &&
      (activeTab()?.id === previous.session.doc.lineage || activeBoard()?.id === previous.session.doc.lineage)
    ) {
      const leaving = isPending('leave')
      setConfirmingEnd(undefined)
      if (!leaving) {
        setAnnouncement(`The collaboration session closed. The ${activeBoard() ? 'Board' : 'workflow'} is available locally.`)
        invalidatePageReads(backend()?.connection ?? props.app)
        closedSessions.add(previous.descriptor.sessionId)
        setSessions((sessions) => sessions.filter((session) => session.sessionId !== previous.descriptor.sessionId))
      }
      void refresh(false, true, true)
      focusSoon(() => unsharedState)
    }
    return current
  }, activeCollab())

  const runAction = async (
    key: CollabActionKey,
    progress: string,
    success: string,
    operation: () => Promise<string | undefined>,
    onSuccess?: () => void,
    failureAnnouncement?: () => string | undefined,
  ): Promise<void> => {
    if (isPending(key)) return
    const request = read()
    const current = () => live && request === read()
    setActionPending(key, true)
    setFailure(key, undefined)
    setAnnouncement(progress)
    const announceFailure = (): void => {
      setAnnouncement(
        failureAnnouncement?.() ?? `${progress.replace(/\.$/, '')} failed.`,
      )
    }
    try {
      const error = await operation()
      if (!current()) return
      if (error !== undefined) {
        setFailure(key, error)
        announceFailure()
        return
      }
      setAnnouncement(success)
      onSuccess?.()
    } catch (error) {
      if (!current()) return
      setFailure(key, failureMessage(error))
      announceFailure()
    } finally {
      if (current()) setActionPending(key, false)
    }
  }

  const leave = (tabId: string, board: boolean): void => {
    void runAction(
      'leave',
      'Leaving this session.',
      `You left the collaboration session. The ${board ? 'Board' : 'workflow'} is available locally.`,
      async () => {
        await nextTask()
        if (board) props.app.boards.leave(tabId)
        else props.app.leaveCollabSession(tabId)
        return undefined
      },
      () => {
        setConfirmingEnd(undefined)
        void refresh(false, true, true)
        focusSoon(() => unsharedState)
      },
    )
  }

  const end = (tabId: string, sessionId: string, board: boolean): void => {
    void runAction(
      'end',
      'Ending this session for everyone.',
      `The collaboration session ended for everyone. The ${board ? 'Board' : 'workflow'} is available locally.`,
      () => board ? props.app.boards.end(tabId).then(() => undefined) : props.app.endCollabSession(tabId),
      () => {
        setConfirmingEnd(undefined)
        closedSessions.add(sessionId)
        setSessions((current) => current.filter((session) => session.sessionId !== sessionId))
        void refresh(false, true, true)
        focusSoon(() => unsharedState)
      },
      () => closedSessions.has(sessionId)
        ? `The end request failed after the collaboration session closed. The ${board ? 'Board' : 'workflow'} is available locally.`
        : undefined,
    )
  }

  const join = (sessionId: string, board: boolean): void => {
    const key = `join:${sessionId}` as const
    void runAction(
      key,
      `Joining session ${sessionId}.`,
      `Joined session ${sessionId}.`,
      () => board ? props.app.joinCollabSession(sessionId, 'board') : props.app.joinCollabSession(sessionId),
      props.requestClose,
    )
  }

  const askToEnd = (sessionId: string): void => {
    setConfirmingEnd(sessionId)
    setFailure('end', undefined)
    setAnnouncement('Confirm ending this session for everyone.')
  }

  const cancelEnd = (): void => {
    setConfirmingEnd(undefined)
    setFailure('end', undefined)
    setAnnouncement('Ending the session was canceled.')
    focusSoon(() => endButton)
  }

  onMount(() => {
    const rememberHeight = (): void => {
      if (!live || !workflowSource?.isConnected) return
      setListWidth(workflowSource.clientWidth)
      if (listStates().workflow !== 'loading') heights.set(heightKey(), workflowSource.offsetHeight)
    }
    const listObserver = new ResizeObserver(rememberHeight)
    rememberHeight()
    if (workflowSource) listObserver.observe(workflowSource)
    createEffect(() => {
      const height = reserveWorkflow() ? heights.get(heightKey()) : undefined
      if (workflowSource) workflowSource.style.minHeight = height === undefined ? '' : `${height}px`
    })
    createEffect(() => {
      displayScope()
      listStates().workflow
      queueMicrotask(() => {
        if (workflowSource?.isConnected) listObserver.observe(workflowSource)
        rememberHeight()
      })
    })
    let openingTop: number | undefined
    const fitPanelToViewport = (): void => {
      if (panel === undefined) return
      const zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1
      const dialog = panel.closest<HTMLDialogElement>('dialog[data-modal="collab"]')
      const header = dialog?.querySelector<HTMLElement>('.dock-header')
      const headerHeight = (header?.getBoundingClientRect().height ?? 40) / zoom
      let top = 0
      if (dialog?.open) {
        const maximumHeight = Number.parseFloat(getComputedStyle(dialog).maxHeight)
        openingTop ??= Math.max(8, (window.innerHeight / zoom - maximumHeight) / 2)
        top = Math.min(openingTop, Math.max(8, window.innerHeight / zoom - headerHeight - 192))
        dialog.style.marginTop = `${top}px`
        dialog.style.marginBottom = 'auto'
      }
      panel.style.maxHeight = `${Math.max(160, window.innerHeight / zoom - top - headerHeight - 32)}px`
    }
    const rootStyleObserver = new MutationObserver(fitPanelToViewport)
    rootStyleObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    window.addEventListener('resize', fitPanelToViewport)
    fitPanelToViewport()
    queueMicrotask(fitPanelToViewport)
    onCleanup(() => {
      live = false
      refreshRevision += 1
      listObserver.disconnect()
      rootStyleObserver.disconnect()
      window.removeEventListener('resize', fitPanelToViewport)
    })
  })

  return (
    <><div ref={panel} class="collab-panel" data-testid="collab-panel">
      <p class="collab-announcer" role="status" aria-live="polite" aria-atomic="true">{announcement()}</p>

      <section class="collab-current" aria-labelledby="collab-current-heading">
        <span class="collab-eyebrow">{activeBoard() ? 'Active Board' : 'Active workflow'}</span>
        <ProductPanelHeader headingId="collab-current-heading" title={activeBoard() ? 'This Board' : 'This workflow'} />
        <Show
          when={activeCollab()}
          keyed
          fallback={
            <article ref={unsharedState} data-testid="collab-unshared" tabindex="-1">
              <ProductEmptyState title="Not shared" hint={
                activeBoard() ? 'This Board is local. Open its tab menu to start sharing.'
                : activeTab() === undefined ? 'Open a document to share it from its tab menu.'
                : activeTab()!.execution !== undefined ? 'Execution snapshots cannot be shared.'
                : 'This workflow is local. Open its tab menu to start sharing.'
              } />
              <Show when={backend() === undefined}>
                <ProductNotice tone="info" testId="collab-backend-unavailable">
                  Connect a Dinkster backend to host collaboration sessions.
                </ProductNotice>
              </Show>
            </article>
          }
        >
          {(entry) => {
            const status = useSignal(entry.session.status)
            const remotes = 'presence' in entry ? useSignal(entry.presence.remotes) : () => undefined
            const selfIdentity = 'presence' in entry ? useSignal(entry.presence.selfIdentity) : () => undefined
            const settingsRevision = useSignal(props.app.settings.changed)
            const [appliedProposals, setAppliedProposals] = createSignal<ReadonlySet<string>>(new Set())
            const [dismissedProposals, setDismissedProposals] = createSignal<ReadonlySet<string>>(new Set())
            const proposals = () => [...(remotes()?.values() ?? [])].flatMap((remote) =>
              remote.identity?.kind === 'agent'
                ? (remote.proposals ?? []).map((proposal) => ({ remote, proposal, key: JSON.stringify([remote.actorId, proposal.id]) }))
                : [],
            ).filter(({ key }) => !dismissedProposals().has(key))
            const updateProposalState = (
              setter: (value: (current: ReadonlySet<string>) => ReadonlySet<string>) => void,
              key: string,
            ): void => setter((current) => new Set(current).add(key))
            const tabId = entry.session.doc.lineage
            const ending = () => confirmingEnd() === entry.descriptor.sessionId
            return (
              <article
                ref={currentSessionCard}
                class="collab-session-card collab-current-card"
                data-testid="collab-current-session"
                data-status={status()}
                tabindex="-1"
              >
                <header class="collab-session-card-heading">
                  <div class="collab-session-identity">
                    <h3>{activeBoard()?.title ?? activeTab()?.title ?? entry.descriptor.documentId}</h3>
                    <code>{entry.descriptor.documentId}</code>
                  </div>
                  <span
                    class="collab-status"
                    data-testid="collab-status"
                    data-status={status()}
                    role="status"
                    aria-live="polite"
                    aria-label={`Collaboration status: ${statusLabel(status())}`}
                  >
                    <span aria-hidden="true" />{statusLabel(status())}
                  </span>
                </header>
                <p class="collab-status-detail">{statusDetail(status())}</p>
                <dl class="collab-facts">
                  <div><dt>Session</dt><dd><code>{entry.descriptor.sessionId}</code></dd></div>
                  <div><dt>Backend</dt><dd><code>{entry.baseUrl || 'This server'}</code></dd></div>
                </dl>

                <Show when={'presence' in entry}>
                <section class="collab-participant-section" aria-labelledby="collab-participants-heading">
                  <header>
                    <h4 id="collab-participants-heading">Participants</h4>
                    <span>{(remotes()?.size ?? 0) + 1} here now</span>
                  </header>
                  <ul
                    class="collab-participants"
                    data-testid="collab-participants"
                    tabindex="0"
                    aria-label="Participants in this collaboration session"
                  >
                    <li>
                      <span class="collab-swatch" style={{ background: actorColor(props.app.collabActorId) }} />
                      <code>{actorLabel(props.app.collabActorId, selfIdentity(), message)}</code>
                      <span class="collab-you">You</span>
                    </li>
                    <For each={[...(remotes()?.values() ?? [])]}>
                      {(remote) => (
                        <li data-testid="collab-participant" data-actor-id={remote.actorId}>
                          <span class="collab-swatch" style={{ background: actorColor(remote.actorId) }} />
                          <span class="collab-participant-identity">
                            <code>{actorLabel(remote.actorId, remote.identity, message)}</code>
                            <Show when={remote.activity}>{(activity) => (
                              <span class="collab-participant-identity" data-testid="agent-activity" aria-live="polite">
                                <small>{message('collab.agentActivity.status', { tool: activity().tool, status: activity().status })}</small>
                                <For each={activity().pendingAsks}>{(ask) => <small>{message('collab.agentActivity.ask', { prompt: ask.prompt })}</small>}</For>
                              </span>
                            )}</Show>
                            <Show when={remote.identity?.kind === 'agent' && (remote.identity.owner !== undefined || remote.identity.harness !== undefined)}>
                              <small>
                                {remote.identity?.owner !== undefined ? `run by ${remote.identity.owner}` : ''}
                                {remote.identity?.harness !== undefined ? `${remote.identity.owner !== undefined ? ' ' : ''}(${remote.identity.harness})` : ''}
                              </small>
                            </Show>
                          </span>
                          <Show when={remote.identity?.kind === 'agent'}>
                            <span class="collab-agent">agent</span>
                          </Show>
                        </li>
                      )}
                    </For>
                  </ul>
                  <ProductScrollbar />
                </section>
                </Show>

                <Show when={proposals().length > 0}>
                  <section class="collab-proposal-section" aria-labelledby="collab-proposals-heading" data-testid="collab-proposals">
                    <header><h4 id="collab-proposals-heading">Proposals</h4></header>
                    <ul class="collab-proposals dinkster-list-rows">
                      <For each={proposals()}>
                        {({ remote, proposal, key }) => {
                          const definition = () => {
                            settingsRevision()
                            return props.app.settings.list().find((item) => item.id === proposal.settingId)
                          }
                          const valid = () => props.app.settings.isUsableValue(proposal.settingId, proposal.value)
                          const applied = () => appliedProposals().has(key)
                          return (
                            <li class="collab-proposal-card dinkster-list-row" data-testid="collab-proposal" data-proposal-id={proposal.id}>
                              <header>
                                <span class="collab-proposal-agent">
                                  <strong>{actorLabel(remote.actorId, remote.identity, message)}</strong>
                                  <span class="collab-agent">agent</span>
                                </span>
                                <code>{proposal.settingId}</code>
                              </header>
                              <strong class="collab-proposal-setting">{definition()?.name ?? proposal.settingId}</strong>
                              <Show when={definition() === undefined}>
                                <p class="collab-proposal-error">Not available in this client</p>
                              </Show>
                              <Show when={definition() !== undefined && !valid()}>
                                <p class="collab-proposal-error">Invalid value</p>
                              </Show>
                              <dl class="collab-proposal-values">
                                <div><dt>Current value</dt><dd><code>{definition() === undefined ? 'Unavailable' : settingValueLabel(props.app.settings.get(proposal.settingId))}</code></dd></div>
                                <div><dt>Proposed value</dt><dd><code>{settingValueLabel(proposal.value)}</code></dd></div>
                              </dl>
                              <Show when={proposal.note !== undefined}><p class="collab-proposal-note">{proposal.note}</p></Show>
                              <div class="collab-proposal-actions">
                                <ProductButton
                                  type="button"
                                  variant="accent"
                                  data-testid="collab-proposal-apply"
                                  disabled={definition() === undefined || !valid() || applied()}
                                  onClick={() => {
                                    props.app.settings.set(proposal.settingId, proposal.value)
                                    updateProposalState(setAppliedProposals, key)
                                  }}
                                >{applied() ? 'Applied' : 'Apply'}</ProductButton>
                                <ProductButton
                                  type="button"
                                  data-testid="collab-proposal-dismiss"
                                  onClick={() => updateProposalState(setDismissedProposals, key)}
                                >Dismiss</ProductButton>
                              </div>
                            </li>
                          )
                        }}
                      </For>
                    </ul>
                  </section>
                </Show>

                <Show when={ending()} fallback={
                  <div class="collab-current-actions">
                    <ProductButton
                      type="button"
                      data-testid="collab-leave"
                      data-action-state={isPending('leave') ? 'pending' : 'idle'}
                      aria-busy={isPending('leave')}
                      aria-disabled={isPending('leave')}
                      onClick={() => leave(tabId, entry.descriptor.documentKind === 'board')}
                    >
                      <Show when={isPending('leave')}><span class="collab-spinner" aria-hidden="true" /></Show>
                      {isPending('leave') ? 'Leaving...' : 'Leave session'}
                    </ProductButton>
                    <ProductButton
                      ref={endButton}
                      type="button"
                      variant="danger"
                      data-testid="collab-end"
                      onClick={() => askToEnd(entry.descriptor.sessionId)}
                    >
                      End for everyone
                    </ProductButton>
                  </div>
                }>
                  <div class="collab-end-confirm" data-testid="collab-end-confirm" role="group" aria-label="Confirm ending session">
                    <ProductConfirmation title={message('collab.end.title', { name: activeBoard()?.title ?? activeTab()?.title ?? entry.descriptor.sessionId })}
                      consequence={message(activeBoard() ? 'collab.end.keepDocument' : 'collab.end.consequence')} actionLabel={message('collab.end.action')} intent="remove"
                      pending={isPending('end')} error={failureFor('end') ? message('collab.end.failed', { reason: failureFor('end')! }) : undefined} onCancel={cancelEnd}
                      onConfirm={() => end(tabId, entry.descriptor.sessionId, entry.descriptor.documentKind === 'board')} />
                  </div>
                </Show>
              </article>
            )
          }}
        </Show>
        <Show when={failureFor('leave')}>{(message) => (
          <ProductNotice tone="error" testId="collab-leave-error">Leave failed: {message()}</ProductNotice>
        )}</Show>
        <Show when={!confirmingEnd() && failureFor('end')}>{(message) => (
          <ProductNotice tone="error" testId="collab-end-error">End failed: {message()}</ProductNotice>
        )}</Show>
      </section>

      <section class="collab-join" aria-labelledby="collab-join-heading" aria-busy={isPending('refresh')}>
        <span class="collab-eyebrow">Available now</span>
        <ProductPanelHeader headingId="collab-join-heading" title="Shared sessions" actions={
          <ProductButton
            icon={RotateCw}
            labels={['Refreshing...', 'Refresh']}
            type="button"
            data-testid="collab-refresh"
            data-action-state={isPending('refresh') ? 'pending' : 'idle'}
            aria-busy={isPending('refresh')}
            aria-disabled={isPending('refresh') || backend() === undefined}
            disabled={backend() === undefined}
            onClick={() => void refresh()}
          >
            {refreshing() && isPending('refresh') ? 'Refreshing...' : 'Refresh'}
          </ProductButton>
        } />

        <Show when={backend() === undefined}>
          <ProductEmptyState testId="collab-no-backend" title="No collaboration backend" hint="Connect a Dinkster backend to discover and host shared sessions." />
        </Show>
        <Show when={backend() !== undefined}><div class="collab-sources">
        <For each={backend() === undefined ? [] : sources()}>{(source) => (
        <div ref={(element) => { if (source === 'workflow') workflowSource = element }} class="collab-source" data-source={source}
          data-reserved={source === 'workflow' && reserveWorkflow() || undefined}>
        <div class="collab-source-status">
        <Show when={listStates()[source] === 'loading' && pages[source].loading()}>
          <div class="collab-source-feedback" data-testid="collab-loading" aria-live="polite"><span class="dinkster-description" role="status">{message(source === 'board' ? 'collab.loadingBoards' : 'collab.loading')}</span></div>
        </Show>
        <Show when={listStates()[source] === 'error' && pages[source].error()} keyed>{(error) => (
          <div class="collab-source-feedback" data-testid="collab-list-error"><ProductInlineProblem
            message={message(source === 'board' ? 'collab.loadBoardsFailed' : 'collab.loadWorkflowsFailed')}
          /><Show when={!(error instanceof PageLoadError) || error.retryable}>
            <SharedButton density="panel" disabled={isPending('refresh') || backend() === undefined} onClick={() => void refresh()}>{message('common.tryAgain')}</SharedButton>
          </Show></div>
        )}</Show>
        <Show when={source === 'workflow' && sources().every((source) => listStates()[source] === 'ready') && sessions().length === 0}>
          <ProductEmptyState testId="collab-empty" title="No shared sessions" hint="Refresh when someone else starts a session." />
        </Show>
        </div>
        <Show when={sessions().some((session) => (session.documentKind ?? 'workflow') === source)}>
          <ul class="collab-session-list" data-testid="collab-session-list">
            <For each={sessions().filter((session) => (session.documentKind ?? 'workflow') === source)}>
              {(session) => {
                const key = `join:${session.sessionId}` as const
                return (
                  <li data-testid="collab-session" data-session-id={session.sessionId}>
                    <ProductListRow
                      primary={session.documentKind === 'board'
                        ? boards().find((entry) => entry.shared?.descriptor.sessionId === session.sessionId && entry.baseUrl === backend()?.baseUrl)?.title
                          ?? session.title ?? props.app.boards.displayTitle(session.documentId, backend()?.baseUrl ?? '')
                        : session.documentId}
                      secondary={<>{session.documentKind === 'board' ? 'Board - ' : ''}<code>{session.sessionId}</code> - Revision {session.revision}</>}
                      actions={<ProductButton
                        icon={Users}
                        labels={['Joining...', 'Join session']}
                        type="button"
                        variant="primary"
                        data-testid="collab-join"
                        data-action-state={isPending(key) ? 'pending' : 'idle'}
                        aria-busy={isPending(key)}
                        aria-disabled={isPending(key)}
                        onClick={() => join(session.sessionId, session.documentKind === 'board')}
                      >
                        {isPending(key) ? 'Joining...' : 'Join session'}
                      </ProductButton>}
                    />
                    <Show when={failureFor(key)}>{(message) => (
                      <ProductNotice tone="error" testId="collab-join-error">Join failed: {message()}</ProductNotice>
                    )}</Show>
                  </li>
                )
              }}
            </For>
          </ul>
        </Show>
        </div>
        )}</For>
        </div></Show>
      </section>
    </div><ProductScrollbar /></>
  )
}
