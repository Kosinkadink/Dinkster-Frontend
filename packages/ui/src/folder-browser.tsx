import { ProductScrollbar } from './scroll.js'
import { For, Show, createSignal, onCleanup, onMount } from 'solid-js'
import ArrowUp from 'lucide-solid/icons/arrow-up'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import Pencil from 'lucide-solid/icons/pencil'
import Check from 'lucide-solid/icons/check'
import RotateCcw from 'lucide-solid/icons/rotate-ccw'
import X from 'lucide-solid/icons/x'
import Folder from 'lucide-solid/icons/folder'
import { formatByteSize } from '@dinkster/core'
import {
  ProductButton,
  ProductFieldError,
  ProductIcon,
  ProductIconButton,
  ProductTextInput,
} from './controls.js'
import { ProductDialog, ProductPanelMessage } from './messages.js'
import { ProductLoading } from './layout.js'
import {
  createPageLoad,
  invalidatePageReads,
  type PageReadKey,
} from './page-load.js'
import { ProductPath, ProductPathInput } from './projects.js'
import { ProductSelect } from './select.js'
import { useProductStrings } from './strings.js'
import FolderPlus from 'lucide-solid/icons/folder-plus'

export interface ProductFolderPlace {
  readonly path: string
  readonly label: string
  readonly freeBytes?: number
}

export interface ProductFolderListing {
  readonly path: string
  readonly parent: string | null
  readonly folders: readonly { readonly name: string; readonly path: string }[]
}

export interface ProductFolderSource {
  readonly readIdentity?: () => PageReadKey
  /** Initial opening resolves to the nearest existing, accessible folder. */
  open(
    path: string,
    nearest: boolean,
    signal?: AbortSignal,
  ): Promise<ProductFolderListing>
  create(parent: string, name: string): Promise<ProductFolderListing>
}

export class ProductFolderError extends Error {
  constructor(readonly reason: 'not-found' | 'cannot-open') {
    super(reason)
  }
}

export function ProductFolderPath(props: {
  readonly value: string
  readonly id?: string
  readonly 'aria-describedby'?: string | undefined
  readonly 'aria-invalid'?: 'true' | undefined
}) {
  const strings = useProductStrings()
  return (
    <div
      id={props.id}
      class="dinkster-folder-value"
      tabIndex={-1}
      aria-describedby={props['aria-describedby']}
      aria-invalid={props['aria-invalid']}
    >
      <Show
        when={props.value}
        fallback={
          <span class="dinkster-description">{strings.noFolderChosen}</span>
        }
      >
        <ProductIcon icon={Folder} />
        <ProductPath value={props.value} />
      </Show>
    </div>
  )
}

export function ProductFolderDialog(props: {
  readonly places: readonly ProductFolderPlace[]
  readonly source: ProductFolderSource
  readonly initialPath?: string
  readonly onChoose: (path: string) => void
  readonly onDismiss: () => void
}) {
  const strings = useProductStrings()
  const opening = createPageLoad<ProductFolderListing>()
  const [listing, setListing] = createSignal<ProductFolderListing>()
  const [draft, setDraft] = createSignal('')
  const [editingPath, setEditingPath] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [creating, setCreating] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [newName, setNewName] = createSignal<string>()
  const [skipOpeningFade, setSkipOpeningFade] = createSignal(false)
  let list!: HTMLDivElement
  let nameField: HTMLInputElement | undefined
  let editButton: HTMLButtonElement | undefined
  let generation = 0
  let read: AbortController | undefined
  let lastOpen = { path: '', nearest: true }
  onCleanup(() => {
    generation++
    read?.abort()
  })
  const dismiss = () => {
    generation++
    read?.abort()
    props.onDismiss()
  }

  const show = async (path: string, nearest = false) => {
    lastOpen = { path, nearest }
    const request = ++generation
    read?.abort()
    const controller = new AbortController()
    read = controller
    const focusList = editingPath() || list?.contains(document.activeElement)
    setBusy(true)
    setError(undefined)
    setNewName(undefined)
    try {
      const identity = props.source.readIdentity?.() ?? {
        owner: props.source,
        key: '',
      }
      const pending = opening.load(
        () => props.source.open(path, nearest, controller.signal),
        {
          loading: listing() === undefined,
          cache: {
            owner: identity.owner,
            key: JSON.stringify([
              'folder-listing',
              identity.key,
              path,
              nearest,
            ]),
          },
        },
      )
      if (nearest) setSkipOpeningFade(opening.kept())
      const cached = opening.value()
      if (cached) {
        setListing(cached)
        setDraft(cached.path)
        setBusy(false)
      }
      await pending
      if (request !== generation) return
      if (opening.error()) throw opening.error()
      const next = opening.value()!
      if (listing()?.path !== next.path) setDraft(next.path)
      setListing(next)
      setEditingPath(false)
      if (
        focusList &&
        (list.contains(document.activeElement) ||
          document.activeElement === document.body)
      )
        queueMicrotask(() =>
          (list.querySelector<HTMLButtonElement>('button') ?? list).focus(),
        )
    } catch (failure) {
      if (request !== generation) return
      if (!opening.kept()) setDraft(path)
      setError(
        failure instanceof ProductFolderError && failure.reason === 'not-found'
          ? strings.folderMissing
          : strings.folderCannotOpen,
      )
    } finally {
      if (read === controller) read = undefined
      if (request === generation) setBusy(false)
    }
  }
  onMount(() => {
    void show(props.initialPath || props.places[0]?.path || '', true)
  })

  const make = async () => {
    const current = listing()
    const name = newName()?.trim()
    if (busy() || !current || !name) return
    const request = ++generation
    read?.abort()
    setBusy(true)
    setCreating(true)
    setError(undefined)
    try {
      invalidatePageReads(props.source.readIdentity?.().owner ?? props.source)
      const next = await props.source.create(current.path, name)
      if (request !== generation) return
      setListing(next)
      setDraft(next.path)
      setEditingPath(false)
      setNewName(undefined)
      queueMicrotask(() => list.focus())
    } catch {
      if (request === generation) {
        setError(strings.folderCreateFailed)
        queueMicrotask(() => nameField?.focus())
      }
    } finally {
      if (request === generation) {
        setBusy(false)
        setCreating(false)
      }
    }
  }
  const up = () => {
    const parent = listing()?.parent
    if (!busy() && parent) void show(parent)
  }
  const keyboard = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.target instanceof HTMLInputElement)
      return
    if (event.key === 'Backspace') {
      event.preventDefault()
      up()
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    if (!list.contains(event.target as Node)) return
    event.preventDefault()
    const rows = [
      ...list.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
    ]
    const current = rows.indexOf(document.activeElement as HTMLButtonElement)
    const next =
      current < 0
        ? event.key === 'ArrowDown'
          ? 0
          : rows.length - 1
        : Math.max(
            0,
            Math.min(
              rows.length - 1,
              current + (event.key === 'ArrowDown' ? 1 : -1),
            ),
          )
    rows[next]?.focus()
  }
  const place = () =>
    [...props.places]
      .sort((a, b) => b.path.length - a.path.length)
      .find((item) => {
        const path = listing()?.path ?? ''
        return (
          path === item.path ||
          path.startsWith(item.path.replace(/[\\/]?$/, '/')) ||
          path.startsWith(item.path.replace(/[\\/]?$/, '\\'))
        )
      })?.path ?? props.places[0]?.path
  const breadcrumbs = () => {
    const path = listing()?.path ?? ''
    const selected = props.places.find((item) => item.path === place())
    const base =
      selected &&
      (path === selected.path ||
        path.startsWith(selected.path.replace(/[\\/]+$/, '') + '/') ||
        path.startsWith(selected.path.replace(/[\\/]+$/, '') + '\\'))
        ? selected
        : undefined
    const root =
      base?.path ??
      path.match(/^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+[\\/]*|\/)/i)?.[0] ??
      ''
    return [
      ...(root ? [{ path: root, name: base?.label ?? root }] : []),
      ...Array.from(path.slice(root.length).matchAll(/[^\\/]+/g), (match) => ({
        name: match[0],
        path: path.slice(0, root.length + match.index + match[0].length),
      })),
    ]
  }
  const chooseLabel = () =>
    strings.folderChoose.replace(
      '{name}',
      listing()?.path.split(/[\\/]/).filter(Boolean).at(-1) ??
        listing()?.path ??
        '',
    )

  return (
    <ProductDialog
      title={strings.chooseFolder}
      onDismiss={dismiss}
      pending={creating()}
    >
      <div class="dinkster-folder-browser" onKeyDown={keyboard}>
        <div class="dinkster-folder-layout">
          <div
            class="dinkster-folder-places"
            role="group"
            aria-label={strings.folderPlaces}
          >
            <p class="dinkster-description">{strings.folderPlaces}</p>
            <For each={props.places}>
              {(item) => (
                <ProductButton
                  disabled={busy()}
                  aria-current={place() === item.path ? 'location' : undefined}
                  onClick={() => {
                    void show(item.path)
                  }}
                >
                  <span>
                    {item.label}
                    <Show when={item.freeBytes !== undefined}>
                      <small>
                        {strings.folderFree.replace(
                          '{size}',
                          formatByteSize(item.freeBytes!),
                        )}
                      </small>
                    </Show>
                  </span>
                </ProductButton>
              )}
            </For>
          </div>
          <div class="dinkster-folder-surface" aria-busy={busy()}>
            <div class="dinkster-folder-bar">
              <div class="dinkster-folder-places-compact">
                <ProductSelect
                  aria-label={strings.folderPlaces}
                  value={place()}
                  disabled={busy()}
                  options={props.places.map((item) => ({
                    value: item.path,
                    label: item.label,
                    ...(item.freeBytes === undefined
                      ? {}
                      : {
                          detail: strings.folderFree.replace(
                            '{size}',
                            formatByteSize(item.freeBytes),
                          ),
                        }),
                  }))}
                  onSelect={(path) => {
                    void show(path)
                  }}
                />
              </div>
              <ProductIconButton
                icon={ArrowUp}
                label={strings.folderUp}
                disabled={busy() || !listing()?.parent}
                onClick={up}
              />
              <div class="dinkster-folder-path">
                <Show
                  when={editingPath()}
                  fallback={
                    <div
                      class="dinkster-folder-breadcrumbs"
                      role="group"
                      aria-label={strings.folderPath}
                    >
                      <For each={breadcrumbs()}>
                        {(crumb, index) => (
                          <>
                            <Show when={index() > 0}>
                              <ProductIcon icon={ChevronRight} />
                            </Show>
                            <ProductButton
                              disabled={busy()}
                              aria-current={
                                crumb.path === listing()?.path
                                  ? 'location'
                                  : undefined
                              }
                              onClick={() => {
                                void show(crumb.path)
                              }}
                            >
                              {crumb.name}
                            </ProductButton>
                          </>
                        )}
                      </For>
                    </div>
                  }
                >
                  <ProductPathInput
                    ref={(element) =>
                      queueMicrotask(() => {
                        element.focus()
                        element.select()
                      })
                    }
                    aria-label={strings.folderPath}
                    value={draft()}
                    disabled={busy()}
                    spellcheck={false}
                    onInput={(event) => {
                      setDraft(event.currentTarget.value)
                      setError(undefined)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.preventDefault()
                        event.stopPropagation()
                        setDraft(listing()?.path ?? '')
                        setEditingPath(false)
                        setError(undefined)
                        queueMicrotask(() => editButton?.focus())
                        return
                      }
                      if (event.key !== 'Enter') return
                      event.preventDefault()
                      event.stopPropagation()
                      if (!busy()) void show(draft())
                    }}
                  />
                </Show>
              </div>
              <Show when={!editingPath()}>
                <ProductIconButton
                  ref={(element) => {
                    editButton = element
                  }}
                  icon={Pencil}
                  label={strings.folderEditPath}
                  disabled={busy()}
                  onClick={() => setEditingPath(true)}
                />
              </Show>
            </div>
            <Show when={listing() ? error() : undefined}>
              {(detail) => <ProductFieldError>{detail()}</ProductFieldError>}
            </Show>
            <div
              ref={list}
              class="dinkster-folder-list dinkster-page-load-answer"
              data-arrival={
                !skipOpeningFade() && (listing() || opening.error())
                  ? 'fade'
                  : 'none'
              }
              role="group"
              aria-label={strings.folderContents}
              tabIndex={0}
              onFocus={(event) => {
                if (event.target === list)
                  list
                    .querySelector<HTMLButtonElement>('button:not(:disabled)')
                    ?.focus()
              }}
            >
              <Show when={opening.loading() && !listing()}>
                <div class="dinkster-page-load-loading">
                  <ProductLoading label={strings.loading} />
                </div>
              </Show>
              <Show when={!busy() && !listing() && error()}>
                {(detail) => (
                  <div class="dinkster-page-load-loading">
                    <ProductPanelMessage
                      tone="error"
                      message={detail()}
                      action={
                        <ProductButton
                          density="panel"
                          icon={RotateCcw}
                          disabled={busy()}
                          onClick={() => {
                            void show(lastOpen.path, lastOpen.nearest)
                          }}
                        >
                          {strings.tryAgain}
                        </ProductButton>
                      }
                    />
                  </div>
                )}
              </Show>
              <Show when={newName() !== undefined}>
                <div class="dinkster-folder-new">
                  <ProductIcon icon={Folder} />
                  <ProductTextInput
                    ref={(element) => {
                      nameField = element
                      queueMicrotask(() => element.focus())
                    }}
                    aria-label={strings.folderName}
                    value={newName()}
                    disabled={busy()}
                    onInput={(event) => {
                      setNewName(event.currentTarget.value)
                      if (error() === strings.folderCreateFailed)
                        setError(undefined)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        event.stopPropagation()
                        void make()
                      }
                      if (event.key === 'Escape') {
                        event.preventDefault()
                        event.stopPropagation()
                        if (!busy()) {
                          setNewName(undefined)
                          list.focus()
                        }
                      }
                    }}
                  />
                </div>
              </Show>
              <For each={listing()?.folders}>
                {(folder) => (
                  <ProductButton
                    disabled={busy()}
                    onClick={() => {
                      void show(folder.path)
                    }}
                  >
                    <ProductIcon icon={Folder} />
                    <span>{folder.name}</span>
                  </ProductButton>
                )}
              </For>
              <Show
                when={
                  listing() &&
                  !listing()!.folders.length &&
                  newName() === undefined
                }
              >
                <p class="dinkster-description">{strings.folderEmpty}</p>
              </Show>
            </div>
            <ProductScrollbar />
          </div>
        </div>
        <footer class="dinkster-folder-footer">
          <ProductButton
            density="panel"
            icon={FolderPlus}
            disabled={busy() || !listing()}
            onClick={() => {
              setNewName('')
              queueMicrotask(() => nameField?.focus())
            }}
          >
            {strings.folderNew}
          </ProductButton>
          <div class="dinkster-dialog-actions">
            <ProductButton icon={X} disabled={creating()} onClick={dismiss}>
              {strings.cancel}
            </ProductButton>
            <ProductButton
              icon={Check}
              intent="add"
              fill="solid"
              disabled={busy() || !listing()}
              onClick={() => {
                if (!error()) props.onChoose(listing()!.path)
              }}
            >
              {chooseLabel()}
            </ProductButton>
          </div>
        </footer>
      </div>
    </ProductDialog>
  )
}
