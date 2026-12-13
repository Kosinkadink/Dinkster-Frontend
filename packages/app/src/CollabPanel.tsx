import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from 'solid-js'
import { ProductRetryButton, ProductPanel, ProductDisclosure } from '@dinkster/ui'
import type { CollabSessionDescriptor } from '@dinkster/core'
import type { AppState, CollabTabState, Tab } from './app-state.js'
import type { BoardEntry } from './board-workspace.js'
import { actorColor, actorLabel } from './collab-presence.js'
import { ProductNotice } from './ProductForm.js'
import {
  createActionFailure,
  createPageLoad,
  retainedPageRead,
  invalidatePageReads,
  PageLoadError,
  ProductInlineProblem,
  ProductPanelMessage,
  ProductButton as SharedButton,
  ProductConfirmation,
  ProductScrollbar,
} from '@dinkster/ui'
import { ProductButton } from './ProductControls.js'
import { ProductEmptyState, ProductListRow } from './ProductSurfaces.js'
import { useSignal } from './solid-adapter.js'
import { useAppMessage } from './locale.js'
import { failureMessage, pageLoadFailure } from './request-failure.js'
import { activeProjectId } from './projects.js'

type CollabActionKey = 'refresh' | 'share' | 'leave' | 'end' | `join:${string}`
type SessionListState = 'loading' | 'ready' | 'unavailable' | 'error'
type SessionSource = 'workflow' | 'board'
type ActiveMembership = CollabTabState | (NonNullable<BoardEntry['shared']> & { readonly baseUrl: string })

const sessionListHeights = new WeakMap<AppState, Map<string, number>>()

const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
const settingValueLabel = (value: unknown): string => (typeof value === 'boolean' ? (value ? 'on' : 'off') : String(value ?? ''))

export function CollabPanel(props: { app: AppState; requestClose: () => void }) {
  const message = useAppMessage()
  const actionFailure = createActionFailure()
  const [closedEndError, setClosedEndError] = createSignal<string>()
  let endConfirmation!: HTMLDivElement
  const tabs = useSignal(props.app.tabs)
  const activeTabId = useSignal(props.app.activeTabId)
  const collabTabs = useSignal(props.app.collabTabs)
  const boards = useSignal(props.app.boards.entries)
  const backends = useSignal(props.app.backends)
  const backendsTick = useSignal(props.app.backendsTick)
  const settingsChanged = useSignal(props.app.settings.changed)
  const activeBoard = () => boards().find((entry) => `page:board:${entry.id}` === activeTabId())
  const activeTab = (): Tab | undefined => tabs().find((tab) => tab.id === activeTabId())
  const documentName = () => activeBoard()?.title ?? activeTab()?.title ?? 'Workflow'
  const sessionName = (session: CollabSessionDescriptor) =>
    session.title ??
    (session.documentKind === 'board'
      ? props.app.boards.displayTitle(session.documentId, backend()?.baseUrl ?? '')
      : (tabs().find((tab) => tab.id === session.documentId)?.title ?? 'Workflow'))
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
  const pages = {
    workflow: createPageLoad<readonly CollabSessionDescriptor[]>(),
    board: createPageLoad<readonly CollabSessionDescriptor[]>(),
  }
  const sources = createMemo<readonly SessionSource[]>(() => (boardsEnabled() ? ['workflow', 'board'] : ['workflow']))
  const displayScope = createMemo(() => JSON.stringify([activeProjectId(), backend()?.baseUrl, principal()(), boardsEnabled()]))
  const heights = sessionListHeights.get(props.app) ?? new Map<string, number>()
  sessionListHeights.set(props.app, heights)
  const [listWidth, setListWidth] = createSignal(0)
  const heightKey = () => `${displayScope()}:${listWidth()}`
  const read = createMemo(() => {
    const owner = backend()
    const key = JSON.stringify(['collab-sessions', activeProjectId(), owner?.baseUrl, principal()(), boardsEnabled()])
    const sourceRead = (source: SessionSource) =>
      retainedPageRead(owner?.connection ?? props.app, `${key}:${source}`, async () => {
        if (owner === undefined) return []
        try {
          return (await props.app.listCollabSessions(source)).filter((session) => !closedSessions.has(session.sessionId))
        } catch (error) {
          throw pageLoadFailure(error, 'Shared sessions could not be loaded.')
        }
      })
    return { workflow: sourceRead('workflow'), board: sourceRead('board') }
  })

  const [pending, setPending] = createSignal<ReadonlySet<CollabActionKey>>(new Set())
  const [announcement, setAnnouncement] = createSignal('')
  const [sessions, setSessions] = createSignal<readonly CollabSessionDescriptor[]>([])
  const [listStates, setListStates] = createSignal<Readonly<Record<SessionSource, SessionListState>>>({ workflow: 'loading', board: 'loading' })
  const reserveWorkflow = () => boardsEnabled() && listStates().workflow === 'loading' && sessions().some((session) => session.documentKind === 'board')
  const setListState = (state: SessionListState, source?: SessionSource): void => {
    setListStates((current) => (source ? { ...current, [source]: state } : { workflow: state, board: state }))
  }
  const [confirmingEnd, setConfirmingEnd] = createSignal<string>()
  let unsharedState: HTMLElement | undefined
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
  const focusSoon = (target: () => HTMLElement | undefined): void => {
    queueMicrotask(() => target()?.focus())
  }

  const refresh = async (initial = false, preserveAnnouncement = false, supersedePending = false): Promise<void> => {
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
      return
    }
    const revision = ++refreshRevision
    const request = read()
    setActionPending('refresh', true)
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
      await Promise.all(
        sources().map(async (source) => {
          const loading = pages[source].load(request[source])
          publish(source)
          await loading
          publish(source)
        }),
      )
      if (!live || revision !== refreshRevision) return
      const failure = sources()
        .map((source) => pages[source].error())
        .find(Boolean)
      if (failure) throw failure
      const next = sessions()
      if (!preserveAnnouncement && announcement() === refreshAnnouncement) {
        setAnnouncement(next.length === 1 ? '1 shared session available.' : `${next.length} shared sessions available.`)
      }
    } catch {
      if (!live || revision !== refreshRevision) return
      if (!preserveAnnouncement && announcement() === refreshAnnouncement) setAnnouncement('Shared sessions could not be loaded.')
    } finally {
      if (!live || request !== read() || (revision !== refreshRevision && !refreshQueued)) return
      setActionPending('refresh', false)
      if (refreshQueued) {
        refreshQueued = false
        void refresh(false, true)
      }
    }
  }

  createEffect(
    on(read, () => {
      refreshRevision++
      refreshQueued = false
      closedSessions.clear()
      setPending(new Set<CollabActionKey>())
      actionFailure.clear()
      setClosedEndError(undefined)
      setConfirmingEnd(undefined)
      setSessions([])
      setListState('loading')
      untrack(() => {
        void refresh(true)
      })
    }),
  )

  createEffect<ActiveMembership | undefined>((previous) => {
    const current = activeCollab()
    if (previous === undefined && current !== undefined) {
      actionFailure.clear()
    }
    if (
      previous !== undefined &&
      current === undefined &&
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
    anchor: HTMLButtonElement,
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
    actionFailure.clear()
    setClosedEndError(undefined)
    const showFailure = (reason: string) => {
      if (key === 'end' && !anchor.isConnected) setClosedEndError(reason)
      else actionFailure.show(anchor, reason)
    }
    setAnnouncement(progress)
    const announceFailure = (): void => {
      setAnnouncement(failureAnnouncement?.() ?? `${progress.replace(/\.$/, '')} failed.`)
    }
    try {
      const error = await operation()
      if (!current()) return
      if (error !== undefined) {
        showFailure(error)
        announceFailure()
        return
      }
      setAnnouncement(success)
      onSuccess?.()
    } catch (error) {
      if (!current()) return
      showFailure(failureMessage(error))
      announceFailure()
    } finally {
      if (current()) setActionPending(key, false)
    }
  }

  const leave = (tabId: string, board: boolean, anchor: HTMLButtonElement): void => {
    void runAction(
      'leave',
      anchor,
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
      endConfirmation.querySelector<HTMLButtonElement>('button[data-role="remove"]')!,
      'Ending this session for everyone.',
      `The collaboration session ended for everyone. The ${board ? 'Board' : 'workflow'} is available locally.`,
      () => (board ? props.app.boards.end(tabId).then(() => undefined) : props.app.endCollabSession(tabId)),
      () => {
        setConfirmingEnd(undefined)
        closedSessions.add(sessionId)
        setSessions((current) => current.filter((session) => session.sessionId !== sessionId))
        void refresh(false, true, true)
        focusSoon(() => unsharedState)
      },
      () =>
        closedSessions.has(sessionId)
          ? `The end request failed after the collaboration session closed. The ${board ? 'Board' : 'workflow'} is available locally.`
          : undefined,
    )
  }

  const join = (sessionId: string, board: boolean, anchor: HTMLButtonElement): void => {
    const key = `join:${sessionId}` as const
    void runAction(
      key,
      anchor,
      'Joining shared document.',
      'Joined shared document.',
      () => (board ? props.app.joinCollabSession(sessionId, 'board') : props.app.joinCollabSession(sessionId)),
      props.requestClose,
    )
  }

  const askToEnd = (sessionId: string): void => {
    setConfirmingEnd(sessionId)
    actionFailure.clear()
    setAnnouncement('Confirm ending this session for everyone.')
  }

  const cancelEnd = (): void => {
    setConfirmingEnd(undefined)
    actionFailure.clear()
    setAnnouncement('Ending the session was canceled.')
    focusSoon(() => endButton)
  }

  const share = (anchor: HTMLButtonElement): void => {
    const board = activeBoard()
    void runAction(
      'share',
      anchor,
      'Sharing this document.',
      'This document is shared.',
      () => (board ? props.app.boards.share(board.id).then(() => undefined) : props.app.shareActiveTab()),
      () => {
        void refresh(false, true, true)
      },
    )
  }

  createEffect(() => {
    if (confirmingEnd() === undefined) return
    const dismiss = (event: PointerEvent): void => {
      if (!isPending('end') && !endConfirmation?.contains(event.target as Node) && !endButton?.contains(event.target as Node)) cancelEnd()
    }
    document.addEventListener('pointerdown', dismiss)
    onCleanup(() => document.removeEventListener('pointerdown', dismiss))
  })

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
    rootStyleObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style'],
    })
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
    <>
      <div ref={panel} class="collab-panel" data-testid="collab-panel">
        <p class="collab-announcer" role="status" aria-live="polite" aria-atomic="true">
          {announcement()}
        </p>

        <section class="collab-current" aria-label={documentName()}>
          <Show
            when={activeCollab()}
            keyed
            fallback={
              <ProductPanel fill="quiet">
                <article ref={unsharedState} data-testid="collab-unshared" tabindex="-1">
                  <ProductListRow
                    primary={documentName()}
                    secondary="Not shared"
                    actions={
                      <Show when={backend() !== undefined}>
                        <SharedButton
                          intent="add"
                          fill="solid"
                          data-testid="collab-share"
                          pending={isPending('share')}
                          disabled={
                            backend() === undefined || (activeBoard() === undefined && (activeTab() === undefined || activeTab()!.execution !== undefined))
                          }
                          onClick={(event) => share(event.currentTarget)}
                        >
                          {message('shell.workflowTabs.share')}
                        </SharedButton>
                      </Show>
                    }
                  />
                  <Show when={backend() === undefined}>
                    <ProductNotice tone="info" testId="collab-backend-unavailable">
                      Connect a Dinkster backend to host collaboration sessions.
                    </ProductNotice>
                  </Show>
                </article>
              </ProductPanel>
            }
          >
            {(entry) => {
              const status = useSignal(entry.session.status)
              const remotes = 'presence' in entry ? useSignal(entry.presence.remotes) : () => undefined
              const selfIdentity = 'presence' in entry ? useSignal(entry.presence.selfIdentity) : () => undefined
              const settingsRevision = useSignal(props.app.settings.changed)
              const [appliedProposals, setAppliedProposals] = createSignal<ReadonlySet<string>>(new Set())
              const [dismissedProposals, setDismissedProposals] = createSignal<ReadonlySet<string>>(new Set())
              const proposals = () =>
                [...(remotes()?.values() ?? [])]
                  .flatMap((remote) =>
                    remote.identity?.kind === 'agent'
                      ? (remote.proposals ?? []).map((proposal) => ({
                          remote,
                          proposal,
                          key: JSON.stringify([remote.actorId, proposal.id]),
                        }))
                      : [],
                  )
                  .filter(({ key }) => !dismissedProposals().has(key))
              const updateProposalState = (setter: (value: (current: ReadonlySet<string>) => ReadonlySet<string>) => void, key: string): void =>
                setter((current) => new Set(current).add(key))
              const tabId = entry.session.doc.lineage
              const ending = () => confirmingEnd() === entry.descriptor.sessionId
              return (
                <>
                  <ProductPanel fill="quiet">
                    <article class="collab-current-card dinkster-stack" data-testid="collab-current-session" data-status={status()} tabindex="-1">
                      <header class="collab-session-card-heading">
                        <div class="collab-session-identity">
                          <h3>{documentName()}</h3>
                        </div>
                        <Show when={status() !== 'closed' && status() !== 'error'}>
                          <span class="collab-status" data-testid="collab-status" data-status={status()} role="status" aria-live="polite">
                            <span aria-hidden="true" />
                            {status() === 'catching-up' ? 'Receiving changes' : 'Shared'},{' '}
                            {message(remotes()?.size ? 'sharing.peopleHere' : 'sharing.personHere', { count: (remotes()?.size ?? 0) + 1 })}
                          </span>
                        </Show>
                      </header>

                      <Show when={status() === 'closed'}>
                        <ProductListRow primary="Sharing has ended. Your copy is kept here." actions={
                          <SharedButton data-testid="collab-leave" pending={isPending('leave')}
                            onClick={(event) => leave(tabId, entry.descriptor.documentKind === 'board', event.currentTarget)}>
                            {message('common.close')}
                          </SharedButton>
                        } />
                      </Show>
                      <Show when={status() === 'error'}>
                        <ProductPanelMessage
                          tone="warning"
                          message="Sharing stopped working. Your copy is kept here."
                          action={
                            <SharedButton
                              data-testid="collab-leave"
                              pending={isPending('leave')}
                              onClick={(event) => leave(tabId, entry.descriptor.documentKind === 'board', event.currentTarget)}
                            >
                              {message('sharing.leave')}
                            </SharedButton>
                          }
                        />
                      </Show>
                      <Show when={'presence' in entry && status() !== 'closed' && status() !== 'error'}>
                        <section class="collab-participant-section" aria-label={message('sharing.people')}>
                          <ul
                            class="collab-participants"
                            data-testid="collab-participants"
                            tabindex="0"
                            aria-label="Participants in this collaboration session"
                          >
                            <li>
                              <span
                                class="collab-swatch"
                                style={{
                                  background: actorColor(props.app.collabActorId),
                                }}
                              />
                              <span>{actorLabel(props.app.collabActorId, selfIdentity(), message)}</span>
                              <span class="dinkster-metadata">{message('sharing.you')}</span>
                            </li>
                            <For each={[...(remotes()?.values() ?? [])]}>
                              {(remote) => (
                                <li data-testid="collab-participant" data-actor-id={remote.actorId}>
                                  <span
                                    class="collab-swatch"
                                    style={{
                                      background: actorColor(remote.actorId),
                                    }}
                                  />
                                  <span class="collab-participant-identity">
                                    <span>{actorLabel(remote.actorId, remote.identity, message)}</span>
                                    <Show when={remote.activity}>
                                      {(activity) => (
                                        <span class="collab-participant-identity" data-testid="agent-activity" aria-live="polite">
                                          <small>
                                            {message('collab.agentActivity.status', {
                                              tool: activity().tool,
                                              status: activity().status,
                                            })}
                                          </small>
                                          <For each={activity().pendingAsks}>
                                            {(ask) => <small>{message('collab.agentActivity.ask', { prompt: ask.prompt })}</small>}
                                          </For>
                                        </span>
                                      )}
                                    </Show>
                                    <Show
                                      when={remote.identity?.kind === 'agent' && (remote.identity.owner !== undefined || remote.identity.harness !== undefined)}
                                    >
                                      <small>
                                        {remote.identity?.owner !== undefined ? `run by ${remote.identity.owner}` : ''}
                                        {remote.identity?.harness !== undefined
                                          ? `${remote.identity.owner !== undefined ? ' ' : ''}(${remote.identity.harness})`
                                          : ''}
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

                      <Show when={status() !== 'closed' && status() !== 'error'}>
                        <div class="collab-current-actions">
                          <SharedButton
                            data-testid="collab-leave"
                            pending={isPending('leave')}
                            onClick={(event) => leave(tabId, entry.descriptor.documentKind === 'board', event.currentTarget)}
                          >
                            {message('sharing.leave')}
                          </SharedButton>
                          <SharedButton
                            ref={endButton}
                            intent="remove"
                            data-testid="collab-end"
                            onClick={() => (ending() ? cancelEnd() : askToEnd(entry.descriptor.sessionId))}
                          >
                            {message('sharing.stopForEveryone')}
                          </SharedButton>
                          <Show when={ending()}>
                            <div
                              ref={endConfirmation}
                              class="collab-end-confirm"
                              data-testid="collab-end-confirm"
                              role="group"
                              aria-label={message('sharing.confirmStop')}
                            >
                              <ProductConfirmation
                                surface="popup"
                                consequence="Everyone keeps their own copy."
                                actionLabel="Stop"
                                intent="remove"
                                pending={isPending('end')}
                                onCancel={cancelEnd}
                                onConfirm={() => end(tabId, entry.descriptor.sessionId, entry.descriptor.documentKind === 'board')}
                              />
                            </div>
                          </Show>
                        </div>
                      </Show>
                    </article>
                  </ProductPanel>
                  <Show when={proposals().length > 0 && status() !== 'closed' && status() !== 'error'}>
                    <ProductPanel fill="quiet">
                      <ProductDisclosure
                        title={
                          <>
                            <strong>{message('sharing.suggestions')}</strong> <span class="dinkster-metadata">{proposals().length}</span>
                          </>
                        }
                        open
                      >
                        <section class="collab-proposal-section" aria-label={message('sharing.suggestions')} data-testid="collab-proposals">
                          <ul class="dinkster-list-rows">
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
                                        <span class="dinkster-metadata">{message('sharing.suggests')}</span>
                                      </span>
                                    </header>
                                    <span class="collab-proposal-setting">
                                      {definition()?.name ?? 'Unavailable setting'}: {settingValueLabel(proposal.value)}
                                      <Show when={definition() !== undefined}>
                                        {' '}
                                        <span class="dinkster-metadata">
                                          {message('sharing.currentValue', { value: settingValueLabel(props.app.settings.get(proposal.settingId)) })}
                                        </span>
                                      </Show>
                                    </span>
                                    <Show when={definition() === undefined}>
                                      <p class="collab-proposal-error">Not available in this client</p>
                                    </Show>
                                    <Show when={definition() !== undefined && !valid()}>
                                      <p class="collab-proposal-error">Invalid value</p>
                                    </Show>
                                    <Show when={proposal.note !== undefined}>
                                      <p class="collab-proposal-note">{proposal.note}</p>
                                    </Show>
                                    <div class="collab-proposal-actions">
                                      <SharedButton data-testid="collab-proposal-dismiss" onClick={() => updateProposalState(setDismissedProposals, key)}>
                                        Dismiss
                                      </SharedButton>
                                      <SharedButton
                                        intent="add"
                                        data-testid="collab-proposal-apply"
                                        disabled={definition() === undefined || !valid() || applied()}
                                        onClick={() => {
                                          props.app.settings.set(proposal.settingId, proposal.value)
                                          updateProposalState(setAppliedProposals, key)
                                        }}
                                      >
                                        {applied() ? 'Applied' : 'Apply'}
                                      </SharedButton>
                                    </div>
                                  </li>
                                )
                              }}
                            </For>
                          </ul>
                        </section>
                      </ProductDisclosure>
                    </ProductPanel>
                  </Show>
                </>
              )
            }}
          </Show>
          <actionFailure.Notice />
          <Show when={closedEndError()}>
            {(reason) => (
              <ProductNotice tone="error" testId="collab-end-error">
                End failed: {reason()}
              </ProductNotice>
            )}
          </Show>
        </section>

        <ProductPanel fill="quiet">
          <ProductDisclosure
            title={
              <>
                <strong>{message('sharing.others')}</strong> <span class="dinkster-metadata">{sessions().length}</span>
                <span class="collab-discovery-actions">
                  <SharedButton
                    data-testid="collab-refresh"
                    pending={isPending('refresh')}
                    disabled={backend() === undefined}
                    onClick={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      void refresh()
                    }}
                  >
                    {message('choiceList.refresh')}
                  </SharedButton>
                </span>
              </>
            }
            open
          >
            <section class="collab-join" aria-label={message('sharing.others')} aria-busy={isPending('refresh')}>
              <Show when={backend() === undefined}>
                <ProductEmptyState
                  testId="collab-no-backend"
                  title="No collaboration backend"
                  hint="Connect a Dinkster backend to discover and host shared sessions."
                />
              </Show>
              <Show when={backend() !== undefined}>
                <div class="collab-sources">
                  <For each={backend() === undefined ? [] : sources()}>
                    {(source) => (
                      <div
                        ref={(element) => {
                          if (source === 'workflow') workflowSource = element
                        }}
                        class="collab-source"
                        data-source={source}
                        data-reserved={(source === 'workflow' && reserveWorkflow()) || undefined}
                      >
                        <div class="collab-source-status">
                          <Show when={listStates()[source] === 'loading' && pages[source].loading()}>
                            <div class="collab-source-feedback" data-testid="collab-loading" aria-live="polite">
                              <span class="dinkster-description" role="status">
                                {message(source === 'board' ? 'collab.loadingBoards' : 'collab.loading')}
                              </span>
                            </div>
                          </Show>
                          <Show when={listStates()[source] === 'error' && pages[source].error()}>
                            {(error) => (
                              <div class="collab-source-feedback" data-testid="collab-list-error">
                                <ProductInlineProblem message={message(source === 'board' ? 'collab.loadBoardsFailed' : 'collab.loadWorkflowsFailed')} />
                                <Show when={!(error() instanceof PageLoadError) || (error() as PageLoadError).retryable}>
                                  <ProductRetryButton pending={isPending('refresh')} disabled={backend() === undefined} onClick={() => refresh()} />
                                </Show>
                              </div>
                            )}
                          </Show>
                          <Show when={source === 'workflow' && sources().every((source) => listStates()[source] === 'ready') && sessions().length === 0}>
                            <p class="dinkster-description" data-testid="collab-empty">{message('sharing.nobodySharing')}</p>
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
                                      primary={sessionName(session)}
                                      actions={
                                        <ProductButton
                                          labels={['Joining...', 'Join']}
                                          type="button"
                                          data-testid="collab-join"
                                          data-action-state={isPending(key) ? 'pending' : 'idle'}
                                          aria-busy={isPending(key)}
                                          aria-disabled={isPending(key)}
                                          onClick={(event) => join(session.sessionId, session.documentKind === 'board', event.currentTarget)}
                                        >
                                          {isPending(key) ? 'Joining...' : 'Join'}
                                        </ProductButton>
                                      }
                                    />
                                  </li>
                                )
                              }}
                            </For>
                          </ul>
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </section>
          </ProductDisclosure>
        </ProductPanel>
      </div>
      <ProductScrollbar />
    </>
  )
}
