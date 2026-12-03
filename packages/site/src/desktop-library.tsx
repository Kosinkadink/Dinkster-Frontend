import { For, Show, createSignal, onCleanup } from 'solid-js'
import { render } from 'solid-js/web'
import {
  ProductButton,
  ProductDialog,
  ProductField,
  ProductSelect,
  ProductDialogEmptyState,
  ProductErrorBanner,
  ProductToast,
  ProductList,
  ProductListRow,
  ProductNotice,
  ProductPanelMessage,
  ProductPage,
  ProductPageLoad,
  PageLoadError,
  createPageLoad,
  ProductSection,
  ProductShell,
} from '@dinkster/ui'
import '@dinkster/ui/styles.css'

interface LibraryEntry {
  readonly id: string
  readonly name: string
  readonly description?: string
}

interface LibraryPage {
  readonly items: readonly LibraryEntry[]
  readonly cursor: string | null
}

interface LibraryHistory {
  readonly installation: LibraryEntry
  readonly environment: { readonly id: string; readonly snapshot: string }
  readonly entries: readonly {
    readonly id: number
    readonly timestamp: string
    readonly reason: string
    readonly generation: number
    readonly exact: boolean
    readonly snapshot: {
      readonly engine: { readonly version: string; readonly release: string }
      readonly base: { readonly id: string; readonly variant: string }
    }
  }[]
  readonly notices: readonly string[]
}

type RestoreScope = 'every-project' | 'only-project'

interface RestoreReview {
  readonly token: string
  readonly scope: RestoreScope
  readonly installation: LibraryEntry
  readonly project: LibraryEntry
  readonly entry: number
  readonly projects: readonly LibraryEntry[]
  readonly alternatives: readonly {
    readonly snapshot: LibraryHistory['entries'][number]['snapshot']
    readonly changes: readonly {
      readonly field: string
      readonly before: readonly string[]
      readonly after: readonly string[]
    }[]
  }[]
  readonly notices: readonly string[]
  readonly expiresInSeconds: number
}

interface DesktopLibraryBridge {
  reviewRestore?(
    installation: string,
    project: string,
    entry: number,
    scope: RestoreScope,
  ): Promise<RestoreReview>
  applyRestore?(token: string, alternative: number): Promise<void>
  history?(installation: string, project: string): Promise<LibraryHistory>
  open?(installation: string, project: string): Promise<void>
  installations(): Promise<readonly LibraryEntry[]>
  projects(installation: string, cursor: string | null): Promise<LibraryPage>
  workflows(
    installation: string,
    project: string,
    cursor: string | null,
  ): Promise<LibraryPage>
  assets(
    installation: string,
    project: string,
    cursor: string | null,
  ): Promise<LibraryPage>
}

declare global {
  interface Window {
    readonly dinksterLibrary?: DesktopLibraryBridge
  }
}

function Library() {
  const bridge = window.dinksterLibrary
  const [installation, setInstallation] = createSignal<LibraryEntry>()
  const [project, setProject] = createSignal<LibraryEntry>()
  const [opening, setOpening] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [notification, setNotification] = createSignal<{ message: string }>()
  let active = true
  onCleanup(() => {
    active = false
  })
  const openProject = async (): Promise<void> => {
    const selectedInstallation = installation()
    const selectedProject = project()
    if (opening() || !selectedInstallation || !selectedProject || !bridge?.open)
      return
    setOpening(true)
    setNotification(undefined)
    try {
      await bridge.open(selectedInstallation.id, selectedProject.id)
      if (active) {
        setError(undefined)
        setNotification({ message: 'Project opened.' })
      }
    } catch (cause) {
      if (active)
        setError(
          cause instanceof Error
            ? cause.message
            : 'The project could not be opened. Try again.',
        )
    } finally {
      if (active) setOpening(false)
    }
  }
  const installations = createPageLoad<readonly LibraryEntry[]>()
  const readInstallations = async () => {
    try {
      if (!bridge) throw new Error('Desktop library bridge is unavailable')
      return await bridge.installations()
    } catch {
      throw new PageLoadError('Could not load installations')
    }
  }
  void installations.load(readInstallations)

  return (
    <ProductShell
      title="Dinkster Desktop"
      navigation={[]}
      currentHref=""
      onNavigate={() => {}}
    >
      <ProductPage
        title={project()?.name ?? installation()?.name ?? 'Installations'}
      >
        <Show when={error()}>
          {(detail) => (
            <ProductErrorBanner onDismiss={() => setError(undefined)}>
              {detail()}
            </ProductErrorBanner>
          )}
        </Show>
        <ProductToast
          notification={notification()}
          onDismiss={() => setNotification(undefined)}
        />
        <Show
          when={installation()}
          fallback={
            <ProductPageLoad
              page={installations}
              read={readInstallations}
              loadingLabel="Loading installations"
              arrival="fade"
            >
              <Show
                when={installations.value()?.length}
                fallback={
                  <ProductPanelMessage message="No installations yet" />
                }
              >
                <ProductList label="Local installations">
                  <For each={installations.value()}>
                    {(entry) => (
                      <ProductListRow
                        title={entry.name}
                        action={
                          <ProductButton
                            onClick={() => {
                              setInstallation(entry)
                            }}
                          >
                            View projects
                          </ProductButton>
                        }
                      />
                    )}
                  </For>
                </ProductList>
              </Show>
            </ProductPageLoad>
          }
          keyed
        >
          {(selectedInstallation) => (
            <>
              <div class="dinkster-actions">
                <ProductButton
                  disabled={opening()}
                  onClick={() => {
                    setProject(undefined)
                    setInstallation(undefined)
                    setError(undefined)
                  }}
                >
                  Installations
                </ProductButton>
                <Show when={project()}>
                  <ProductButton
                    disabled={opening()}
                    onClick={() => {
                      setProject(undefined)
                      setError(undefined)
                    }}
                  >
                    Projects
                  </ProductButton>
                  <Show when={typeof bridge?.open === 'function'}>
                    <ProductButton
                      intent="neutral"
                      fill="solid"
                      pending={opening()}
                      onClick={() => {
                        void openProject()
                      }}
                    >
                      Open project
                    </ProductButton>
                  </Show>
                </Show>
              </div>
              <Show
                when={project()}
                fallback={
                  <Entries
                    title="Projects"
                    noun="projects"
                    empty="No projects yet"
                    load={(cursor) =>
                      bridge!.projects(selectedInstallation.id, cursor)
                    }
                    onSelect={(entry) => {
                      setProject(entry)
                    }}
                  />
                }
                keyed
              >
                {(selectedProject) => {
                  const history = bridge?.history?.(
                    selectedInstallation.id,
                    selectedProject.id,
                  )
                  const workflows = bridge!.workflows(
                    selectedInstallation.id,
                    selectedProject.id,
                    null,
                  )
                  const assets = bridge!.assets(
                    selectedInstallation.id,
                    selectedProject.id,
                    null,
                  )
                  const first =
                    createPageLoad<PromiseSettledResult<unknown>[]>()
                  const read = () =>
                    Promise.allSettled([history, workflows, assets])
                  void first.load(read)
                  return (
                    <div class="dinkster-stack">
                      <ProductPageLoad
                        page={first}
                        read={read}
                        loadingLabel="Loading project"
                        arrival="fade"
                      >
                        {(_answers) => (
                          <div class="dinkster-stack">
                            <Show when={typeof bridge?.history === 'function'}>
                              <SoftwareHistory
                                initial={history}
                                load={() =>
                                  bridge!.history!(
                                    selectedInstallation.id,
                                    selectedProject.id,
                                  )
                                }
                                review={
                                  typeof bridge?.reviewRestore === 'function' &&
                                  typeof bridge?.applyRestore === 'function'
                                    ? (entry, scope) =>
                                        bridge.reviewRestore!(
                                          selectedInstallation.id,
                                          selectedProject.id,
                                          entry,
                                          scope,
                                        )
                                    : undefined
                                }
                                apply={(token, alternative) =>
                                  bridge!.applyRestore!(token, alternative)
                                }
                                onSuccess={() =>
                                  setNotification({
                                    message:
                                      'Software restored and project opened.',
                                  })
                                }
                              />
                            </Show>
                            <Entries
                              title="Saved workflows"
                              noun="workflows"
                              empty="No workflows yet"
                              initial={workflows}
                              load={(cursor) =>
                                bridge!.workflows(
                                  selectedInstallation.id,
                                  selectedProject.id,
                                  cursor,
                                )
                              }
                            />
                            <Entries
                              title="Files"
                              noun="files"
                              empty="No files yet"
                              initial={assets}
                              load={(cursor) =>
                                bridge!.assets(
                                  selectedInstallation.id,
                                  selectedProject.id,
                                  cursor,
                                )
                              }
                            />
                          </div>
                        )}
                      </ProductPageLoad>
                    </div>
                  )
                }}
              </Show>
            </>
          )}
        </Show>
      </ProductPage>
    </ProductShell>
  )
}

function SoftwareHistory(props: {
  initial?: Promise<LibraryHistory> | undefined
  load: () => Promise<LibraryHistory>
  review:
    | ((entry: number, scope: RestoreScope) => Promise<RestoreReview>)
    | undefined
  apply: (token: string, alternative: number) => Promise<void>
  onSuccess: () => void
}) {
  const [restoring, setRestoring] =
    createSignal<LibraryHistory['entries'][number]>()
  let initial = props.initial
  const history = createPageLoad<LibraryHistory>()
  const readHistory = async () => {
    const first = initial
    initial = undefined
    try {
      return await (first ?? props.load())
    } catch {
      throw new PageLoadError('Could not load software history')
    }
  }
  const refetch = () => history.load(readHistory)
  void refetch()
  return (
    <ProductSection
      title="Environment software history"
      description="Recorded software snapshots, not finished workflow runs. Reading history does not start an engine or restore software."
    >
      <ProductPageLoad
        page={history}
        read={readHistory}
        loadingLabel="Loading software history"
        arrival="fade"
      >
        <Show when={history.value()}>
          {(value) => (
            <div class="dinkster-stack">
              <ProductNotice>
                {value().installation.name}: active snapshot{' '}
                {value().environment.snapshot}. A recorded snapshot is not a
                promise that it can open the current library.
              </ProductNotice>
              <For each={value().notices}>
                {(notice) => <ProductNotice>{notice}</ProductNotice>}
              </For>
              <Show
                when={value().entries.length}
                fallback={<ProductPanelMessage message="No snapshots yet" />}
              >
                <ProductList label="Environment software history">
                  <For each={value().entries}>
                    {(entry) => (
                      <ProductListRow
                        title={`Snapshot ${entry.generation} - ${new Date(entry.timestamp).toLocaleString()}`}
                        description={`History entry ${entry.id} - ${entry.reason === 'rollback' ? 'Restore previous' : entry.reason}. Engine ${entry.snapshot.engine.version} (${entry.snapshot.engine.release}). Base ${entry.snapshot.base.id}, variant ${entry.snapshot.base.variant}. ${entry.exact ? 'Recorded without software substitutions.' : 'Recorded with software substitutions.'}`}
                        action={
                          <Show when={props.review}>
                            <ProductButton onClick={() => setRestoring(entry)}>
                              Review restore
                            </ProductButton>
                          </Show>
                        }
                      />
                    )}
                  </For>
                </ProductList>
              </Show>
            </div>
          )}
        </Show>
      </ProductPageLoad>
      <Show when={restoring()} keyed>
        {(entry) => (
          <RestoreSoftware
            entry={entry}
            review={(scope) => props.review!(entry.id, scope)}
            apply={props.apply}
            refresh={() => void refetch()}
            onDismiss={() => setRestoring(undefined)}
            onSuccess={() => {
              setRestoring(undefined)
              props.onSuccess()
            }}
          />
        )}
      </Show>
    </ProductSection>
  )
}

function RestoreSoftware(props: {
  entry: LibraryHistory['entries'][number]
  review: (scope: RestoreScope) => Promise<RestoreReview>
  apply: (token: string, alternative: number) => Promise<void>
  refresh: () => void
  onDismiss: () => void
  onSuccess: () => void
}) {
  const [scope, setScope] = createSignal<RestoreScope | ''>('')
  const [scopeMissing, setScopeMissing] = createSignal(false)
  const [review, setReview] = createSignal<RestoreReview>()
  const [alternative, setAlternative] = createSignal(0)
  const [reviewing, setReviewing] = createSignal(false)
  const [applying, setApplying] = createSignal(false)
  const [error, setError] = createSignal<string>()
  let expires: number | undefined
  let active = true
  onCleanup(() => {
    active = false
    window.clearTimeout(expires)
  })
  const requestReview = async () => {
    const selectedScope = scope()
    if (reviewing() || applying()) return
    if (!selectedScope) {
      setScopeMissing(true)
      return
    }
    window.clearTimeout(expires)
    setReview(undefined)
    setError(undefined)
    setReviewing(true)
    try {
      const result = await props.review(selectedScope)
      if (active) {
        setAlternative(0)
        setReview(result)
        expires = window.setTimeout(() => {
          setReview(undefined)
          setError(
            'The restore review expired. Request a new review before applying.',
          )
        }, result.expiresInSeconds * 1000)
      }
    } catch {
      if (active)
        setError(
          'The restore could not be reviewed. Request a new review to try again.',
        )
    } finally {
      if (active) setReviewing(false)
    }
  }
  const apply = async () => {
    const approved = review()
    const selected = alternative()
    if (applying() || !approved?.alternatives[selected]) return
    window.clearTimeout(expires)
    setApplying(true)
    setError(undefined)
    try {
      await props.apply(approved.token, selected)
      if (active) {
        props.refresh()
        props.onSuccess()
      }
    } catch {
      if (active) {
        setReview(undefined)
        setError(
          'Restore could not be completed. Software or the project selection may already have changed. Request a new review before trying again.',
        )
      }
    } finally {
      if (active) {
        setApplying(false)
        props.refresh()
      }
    }
  }
  return (
    <ProductDialog
      title={`Restore snapshot ${props.entry.generation}`}
      pending={applying()}
      onDismiss={props.onDismiss}
      action={
        review()?.alternatives[alternative()] ? (
          <ProductButton
            intent="neutral"
            fill="solid"
            pending={applying()}
            onClick={() => void apply()}
          >
            Apply restore
          </ProductButton>
        ) : undefined
      }
    >
      <ProductNotice>
        Restoring changes environment software, not saved workflow runs. Review
        the affected projects and software before applying. Only this project
        creates a separate environment; other projects keep their software.
      </ProductNotice>
      <ProductField
        label="Who should use this software?"
        {...(scopeMissing() ? { error: 'Choose who should use this software.' } : {})}
      >
        {(attributes) => (
          <ProductSelect
            {...attributes}
            value={scope()}
            disabled={reviewing() || applying()}
            onChange={(value) => {
              setScope(value as RestoreScope | '')
              setScopeMissing(false)
              window.clearTimeout(expires)
              setReview(undefined)
              setError(undefined)
            }}
            options={[{ value: '', label: 'Choose a scope' }, { value: 'every-project', label: 'Every project on it' }, { value: 'only-project', label: 'Only this project' }]}
          />
        )}
      </ProductField>
      <ProductButton
        disabled={applying()}
        pending={reviewing()}
        onClick={() => void requestReview()}
      >
        Review changes
      </ProductButton>
      <Show when={error()}>
        {(message) => (
          <ProductErrorBanner onDismiss={() => setError(undefined)}>
            {message()}
          </ProductErrorBanner>
        )}
      </Show>
      <Show when={review()}>
        {(value) => (
          <>
            <ProductNotice>
              {value().installation.name}: {value().project.name}. History entry{' '}
              {value().entry}. A review is valid for up to{' '}
              {value().expiresInSeconds} seconds. Changed software or projects
              require a new review.
            </ProductNotice>
            <For each={value().notices}>
              {(notice) => <ProductNotice>{notice}</ProductNotice>}
            </For>
            <ProductSection title="Affected projects">
              <ProductList label="Affected projects">
                <For each={value().projects}>
                  {(project) => <ProductListRow title={project.name} />}
                </For>
              </ProductList>
            </ProductSection>
            <Show
              when={value().alternatives.length}
              fallback={
                <ProductDialogEmptyState message="No compatible software alternatives are available. Nothing can be applied." />
              }
            >
              <ProductField label="Software alternative">
                {(attributes) => (
                  <ProductSelect
                    {...attributes}
                    value={String(alternative())}
                    disabled={applying()}
                    onChange={(value) =>
                      setAlternative(Number(value))
                    }
                    options={value().alternatives.map((choice, index) => ({ value: String(index), label: `Alternative ${index + 1}: engine ${choice.snapshot.engine.version}` }))}
                  />
                )}
              </ProductField>
              <Show when={value().alternatives[alternative()]}>
                {(choice) => (
                  <ProductSection title="Selected software">
                    <ProductList label="Selected software">
                      <ProductListRow
                        title={`Engine ${choice().snapshot.engine.version}`}
                        description={`Release ${choice().snapshot.engine.release}. Base ${choice().snapshot.base.id}, variant ${choice().snapshot.base.variant}.`}
                      />
                    </ProductList>
                    <ProductList label="Software substitutions">
                      <For each={choice().changes}>
                        {(change) => (
                          <ProductListRow
                            title={change.field}
                            description={`Recorded: ${change.before.join('; ') || 'None'}. Restore with: ${change.after.join('; ') || 'None'}.`}
                          />
                        )}
                      </For>
                      <Show when={!choice().changes.length}>
                        <ProductListRow title="No software substitutions" />
                      </Show>
                    </ProductList>
                  </ProductSection>
                )}
              </Show>
            </Show>
          </>
        )}
      </Show>
    </ProductDialog>
  )
}

function Entries(props: {
  title: string
  noun: string
  empty: string
  initial?: Promise<LibraryPage>
  load: (cursor: string | null) => Promise<LibraryPage>
  onSelect?: (entry: LibraryEntry) => void
}) {
  const page = createPageLoad<LibraryPage>()
  let initial = props.initial
  const read = async () => {
    const first = initial
    initial = undefined
    const previous = page.value()
    try {
      const result = await (first ?? props.load(previous?.cursor ?? null))
      return {
        items: [...(previous?.items ?? []), ...result.items],
        cursor: result.cursor,
      }
    } catch {
      throw new PageLoadError(previous?.cursor
        ? `Could not load more ${props.noun}`
        : `Could not load ${props.title.toLowerCase()}`)
    }
  }
  void page.load(read)
  return (
    <ProductSection title={props.title}>
      <ProductPageLoad
        page={page}
        read={read}
        loadingLabel={`Loading ${props.title.toLowerCase()}`}
        arrival="fade"
        more={
          <Show when={page.value()?.cursor}>
            <div class="dinkster-actions">
              <ProductButton
                pending={page.pending()}
                onClick={() => void page.load(read)}
              >
                Show more {props.title.toLowerCase()}
              </ProductButton>
            </div>
          </Show>
        }
      >
        <div class="dinkster-stack">
          <Show
            when={page.value()?.items.length}
            fallback={<ProductPanelMessage message={props.empty} />}
          >
            <ProductList label={props.title}>
              <For each={page.value()?.items}>
                {(entry) => (
                  <ProductListRow
                    title={entry.name}
                    description={entry.description ?? ''}
                    action={
                      props.onSelect ? (
                        <ProductButton onClick={() => props.onSelect?.(entry)}>
                          View assets
                        </ProductButton>
                      ) : undefined
                    }
                  />
                )}
              </For>
            </ProductList>
          </Show>
        </div>
      </ProductPageLoad>
    </ProductSection>
  )
}

render(() => <Library />, document.getElementById('desktop-library-root')!)
