import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  onMount,
  splitProps,
  type JSX,
} from 'solid-js'
import { Portal } from 'solid-js/web'
import AudioLines from 'lucide-solid/icons/audio-lines'
import Check from 'lucide-solid/icons/check'
import ChevronDown from 'lucide-solid/icons/chevron-down'
import File from 'lucide-solid/icons/file'
import Film from 'lucide-solid/icons/film'
import Image from 'lucide-solid/icons/image'
import RotateCw from 'lucide-solid/icons/rotate-cw'
import { placeFloatingSurface } from '@dinkster/core/floating-surface'
import { semanticDesignTokens } from '@dinkster/core'
import { useFieldFocus } from './field-focus.js'
import {
  ProductButton,
  ProductIcon,
  ProductRetryButton,
  ProductTextInput,
} from './controls.js'
import { createListPointer } from './list-pointer.js'
import { ProductMiddleText } from './log.js'
import { createProductMenuPresence } from './motion.js'
import { ProductScrollbar } from './scroll.js'
import { ProductImage } from './image.js'

export interface ProductSelectOption {
  readonly value: string
  readonly label: string
  readonly labelContent?: JSX.Element
  readonly detail?: string
  readonly path?: string
  readonly disabled?: boolean
}

/** A file choice shares the choice field's frame; the host owns its picker. */
export function ProductAssetField(
  props: Omit<
    JSX.ButtonHTMLAttributes<HTMLButtonElement>,
    'class' | 'style' | 'children' | 'value'
  > & {
    readonly name?: string | undefined
    readonly placeholder: string
    readonly kind: 'image' | 'video' | 'audio' | 'file'
    readonly thumbnail?: string | undefined
  },
) {
  useFieldFocus()
  const [local, button] = splitProps(props, [
    'name',
    'placeholder',
    'kind',
    'thumbnail',
  ])
  const icon = () =>
    local.kind === 'image'
      ? Image
      : local.kind === 'video'
        ? Film
        : local.kind === 'audio'
          ? AudioLines
          : File
  return (
    <button
      {...button}
      type="button"
      class="dinkster-input dinkster-select-trigger dinkster-asset-field"
      data-empty={local.name === undefined ? '' : undefined}
    >
      <span class="dinkster-asset-field-picture" aria-hidden="true">
        <ProductImage
          src={local.kind !== 'audio' ? local.thumbnail : undefined}
          alt=""
          loading="eager"
          fallback={<ProductIcon icon={icon()} />}
        />
      </span>
      <ProductMiddleText text={local.name ?? local.placeholder} />
      <ProductIcon icon={ChevronDown} />
    </button>
  )
}

export function ProductSelect(
  props: Omit<
    JSX.ButtonHTMLAttributes<HTMLButtonElement>,
    | 'class'
    | 'style'
    | 'children'
    | 'value'
    | 'onChange'
    | 'onSelect'
    | 'onClick'
    | 'onKeyDown'
    | 'type'
    | 'name'
    | 'ref'
  > & {
    readonly options: readonly ProductSelectOption[]
    readonly value?: string | undefined
    readonly onChange?: (value: string) => void
    readonly onSelect?: (value: string) => void
    readonly onSelectAsync?:
      | ((value: string, stillWanted: () => boolean) => Promise<boolean>)
      | undefined
    readonly selectedLabel?: JSX.Element
    readonly 'data-testid'?: string | undefined
    readonly name?: string
    readonly placeholder?: string
    readonly onOpen?: ((stillWanted: () => boolean) => void) | undefined
    readonly refresh?:
      | {
          readonly label: string
          readonly pendingLabel: string
          readonly errorLabel: string
          readonly pending: boolean
          readonly error: boolean
          readonly onRefresh: () => unknown
        }
      | undefined
  } & (
      | {
          readonly editable: true
          readonly selectedValues?: never
          readonly ref?: JSX.InputHTMLAttributes<HTMLInputElement>['ref']
        }
      | {
          readonly editable?: false
          /** Controlled multiple choices; onSelect or onSelectAsync toggles the picked value. */
          readonly selectedValues?: readonly string[]
          readonly ref?: JSX.ButtonHTMLAttributes<HTMLButtonElement>['ref']
        }
    ),
) {
  useFieldFocus()
  const [local, button] = splitProps(props, [
    'options',
    'value',
    'selectedValues',
    'onChange',
    'onSelect',
    'onSelectAsync',
    'selectedLabel',
    'name',
    'editable',
    'placeholder',
    'onOpen',
    'refresh',
    'id',
    'disabled',
    'ref',
  ])
  const id = createUniqueId()
  const triggerId = () => local.id ?? `select-${id}`
  const listId = `select-list-${id}`
  const optionId = (index: number) => `${listId}-${index}`
  const [chosen, setChosen] = createSignal<string>()
  const value = () =>
    local.value ??
    chosen() ??
    (local.editable
      ? ''
      : (local.options.find((option) => !option.disabled)?.value ?? ''))
  const [open, setOpen] = createSignal(false)
  const presence = createProductMenuPresence(() => (open() ? true : undefined))
  const [active, setActive] = createSignal(-1)
  const [pending, setPending] = createSignal(false)
  const choicesPending = () => pending() || local.refresh?.pending === true
  const pointer = createListPointer((index) => {
    if (!choicesPending() && !local.disabled) setActive(index)
  })
  const optionsByValue = createMemo(
    () => new Map(local.options.map((option) => [option.value, option])),
  )
  const isSelected = (candidate: string) =>
    local.selectedValues === undefined
      ? candidate === value()
      : local.selectedValues.includes(candidate)
  const selectionLabel = () =>
    local.selectedValues === undefined
      ? (local.options.find((option) => option.value === value())?.label ??
        (value() || local.placeholder))
      : local.selectedValues
          .map((item) => optionsByValue().get(item)?.label ?? item)
          .join(', ') || local.placeholder
  let generation = 0
  let live = true
  onCleanup(() => {
    live = false
    generation++
  })
  let trigger!: HTMLButtonElement | HTMLInputElement
  let surface!: HTMLDivElement
  let list!: HTMLDivElement
  let refreshButton: HTMLButtonElement | undefined
  const [retrying, setRetrying] = createSignal(false)
  const retryRefresh = async () => {
    if (retrying()) return
    setRetrying(true)
    try {
      await local.refresh?.onRefresh()
    } finally {
      setRetrying(false)
    }
  }
  let typed = ''
  let typedAt = 0
  const enabled = (index: number) =>
    local.options[index] !== undefined && !local.options[index]!.disabled
  const initial = () => {
    const selected = local.options.findIndex((option) =>
      isSelected(option.value),
    )
    return enabled(selected)
      ? selected
      : local.options.findIndex((option) => !option.disabled)
  }
  const place = () => {
    if (!trigger || !surface || !list) return
    const rect = trigger.getBoundingClientRect()
    const detailed =
      local.options.some((option) => option.detail !== undefined) &&
      !local.options.some((option) => option.path !== undefined)
    if (detailed) surface.style.width = 'max-content'
    const width = detailed
      ? Math.max(rect.width, surface.offsetWidth)
      : rect.width
    const placed = placeFloatingSurface({
      anchor: rect,
      surface: {
        width,
        height:
          surface.scrollHeight + list.scrollHeight - list.clientHeight + 2,
      },
      bounds: {
        left: 0,
        top: 0,
        right: window.innerWidth,
        bottom: window.innerHeight,
      },
      direction: 'block',
      margin: semanticDesignTokens.space[8],
      gap: semanticDesignTokens.space[4],
      maxHeight: 280,
      preferredHeight: 160,
    })
    Object.assign(surface.style, {
      left: `${placed.left}px`,
      top: `${placed.top}px`,
      width: `${placed.width}px`,
      maxHeight: `${placed.maxHeight}px`,
    })
  }
  const close = () => {
    generation++
    setPending(false)
    setOpen(false)
    typed = ''
  }
  const focusTrigger = () => {
    if (trigger.isConnected) {
      trigger.focus()
      return
    }
    queueMicrotask(() => {
      const attributes = [
        ['id', local.id],
        ['data-testid', props['data-testid']],
        ['aria-label', button['aria-label']],
      ] as const
      const candidates = Array.from(
        document.querySelectorAll<HTMLElement>('[role="combobox"]'),
      )
      for (const [name, value] of attributes) {
        if (value === undefined) continue
        const matches = candidates.filter(
          (candidate) => candidate.getAttribute(name) === value,
        )
        if (matches.length === 1) {
          matches[0]!.focus()
          return
        }
      }
    })
  }
  const show = (index = initial()) => {
    if (
      local.disabled ||
      (!local.options.length && !local.refresh && !local.onOpen)
    )
      return
    const opening = !open()
    pointer.keyboard()
    setActive(index)
    setOpen(true)
    const owner = generation
    if (opening) local.onOpen?.(() => live && open() && generation === owner)
    queueMicrotask(place)
  }
  const accept = (next: string, notify = true) => {
    const previous = value()
    if (local.selectedValues === undefined) {
      setChosen(next)
      close()
    }
    if (notify) {
      if (next !== previous) local.onChange?.(next)
      local.onSelect?.(next)
    }
    focusTrigger()
  }
  const pick = async (index: number) => {
    if (choicesPending() || local.disabled || !enabled(index)) return
    const next = local.options[index]!.value
    if (
      (local.selectedValues === undefined && next === value()) ||
      local.onSelectAsync === undefined
    ) {
      accept(next)
      return
    }
    const owner = generation
    const stillWanted = () => live && generation === owner
    setPending(true)
    try {
      if ((await local.onSelectAsync(next, stillWanted)) && stillWanted())
        accept(next, false)
    } catch {
      // The caller presents refusal while the existing choice remains selected.
    } finally {
      if (stillWanted()) {
        setPending(false)
        queueMicrotask(place)
      }
    }
  }
  const move = (delta: -1 | 1) => {
    const count = local.options.length
    const selected = local.options.findIndex((option) =>
      isSelected(option.value),
    )
    const start = open()
      ? active()
      : !local.editable && enabled(selected)
        ? selected
        : -1
    for (let offset = 1; offset <= count; offset++) {
      const next =
        ((start < 0 && delta === -1 ? 0 : start) + delta * offset + count) %
        count
      if (enabled(next)) {
        if (!open()) show(next)
        else setActive(next)
        return
      }
    }
  }
  const keydown = (event: KeyboardEvent) => {
    pointer.keyboard()
    if (event.key === 'Tab') {
      if (
        open() &&
        local.refresh &&
        !event.shiftKey &&
        refreshButton &&
        !refreshButton.disabled
      ) {
        event.preventDefault()
        refreshButton.focus()
        return
      }
      close()
      return
    }
    if (event.key === 'Escape' && open()) {
      event.preventDefault()
      event.stopPropagation()
      close()
      focusTrigger()
      return
    }
    if (choicesPending() || local.disabled) {
      event.preventDefault()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      move(event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      if (local.editable && (!open() || active() < 0)) return
      event.preventDefault()
      const last = [...local.options]
        .reverse()
        .findIndex((option) => !option.disabled)
      const next =
        event.key === 'Home'
          ? local.options.findIndex((option) => !option.disabled)
          : last < 0
            ? -1
            : local.options.length - 1 - last
      if (!open()) show(next)
      else setActive(next)
      return
    }
    if (local.editable) {
      if (event.key === 'Enter' && open() && enabled(active())) {
        event.preventDefault()
        pick(active())
      }
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (open()) pick(active())
      else show()
      return
    }
    if (
      event.key.length !== 1 ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey
    )
      return
    event.preventDefault()
    const now = performance.now()
    typed = (now - typedAt > 500 ? '' : typed) + event.key.toLocaleLowerCase()
    typedAt = now
    const start = open() ? active() : initial()
    for (let offset = 1; offset <= local.options.length; offset++) {
      const index = (start + offset) % local.options.length
      if (
        enabled(index) &&
        local.options[index]!.label.toLocaleLowerCase().startsWith(typed)
      ) {
        if (!open()) show(index)
        else setActive(index)
        break
      }
    }
  }
  createEffect(() => {
    const options = local.options
    const selected = local.selectedValues ?? value()
    void [local.refresh?.pending, local.refresh?.error]
    if (local.disabled) close()
    if (!open()) return
    if (!enabled(active()) && !(local.editable && active() === -1))
      setActive(initial())
    void [options, selected]
    pointer.shouldReveal()
    queueMicrotask(() => {
      place()
      if (!pointer.shouldReveal()) return
      const row = list?.querySelector<HTMLElement>(
        `#${CSS.escape(optionId(active()))}`,
      )
      if (!row) return
      if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop
      else if (
        row.offsetTop + row.offsetHeight >
        list.scrollTop + list.clientHeight
      )
        list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight
    })
  })
  onMount(() => {
    const outside = (event: Event) => {
      if (
        open() &&
        event.target instanceof Node &&
        !trigger.contains(event.target) &&
        !surface.contains(event.target)
      )
        close()
    }
    const follow = () => {
      if (open()) place()
    }
    const observer = new ResizeObserver(follow)
    observer.observe(trigger)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    window.addEventListener('resize', follow)
    window.addEventListener('scroll', follow, true)
    onCleanup(() => {
      observer.disconnect()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      window.removeEventListener('resize', follow)
      window.removeEventListener('scroll', follow, true)
    })
  })
  return (
    <>
      <Show when={local.name}>
        <For each={local.selectedValues ?? [value()]}>
          {(selected) => (
            <input
              type="hidden"
              name={local.name}
              value={selected}
              disabled={local.disabled}
            />
          )}
        </For>
      </Show>
      <Show
        when={local.editable}
        fallback={
          <button
            {...button}
            ref={(element) => {
              trigger = element
              if (!props.editable && typeof props.ref === 'function')
                props.ref(element)
            }}
            id={triggerId()}
            class="dinkster-input dinkster-select-trigger"
            type="button"
            disabled={local.disabled}
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded={open()}
            aria-busy={pending()}
            aria-disabled={local.disabled === true || pending()}
            aria-controls={open() ? listId : undefined}
            aria-activedescendant={
              open() && pointer.visible() && active() >= 0
                ? optionId(active())
                : undefined
            }
            onClick={() => {
              if (!pending()) open() ? close() : show()
            }}
            onKeyDown={keydown}
          >
            <span
              class="dinkster-canvas-list-label"
              data-placeholder={
                (local.selectedValues === undefined
                  ? value() === ''
                  : local.selectedValues.length === 0) && local.placeholder
                  ? ''
                  : undefined
              }
            >
              {local.selectedLabel ?? selectionLabel()}
            </span>
            <ChevronDown class="dinkster-icon" aria-hidden="true" />
          </button>
        }
      >
        <div class="dinkster-editable-select">
          <ProductTextInput
            ref={(element) => {
              trigger = element
              if (props.editable && typeof props.ref === 'function')
                props.ref(element)
            }}
            id={triggerId()}
            disabled={local.disabled}
            value={value()}
            placeholder={local.placeholder}
            autofocus={button.autofocus}
            autocomplete="off"
            spellcheck={false}
            role="combobox"
            aria-autocomplete="list"
            aria-label={button['aria-label']}
            aria-labelledby={button['aria-labelledby']}
            aria-describedby={button['aria-describedby']}
            aria-invalid={button['aria-invalid']}
            aria-expanded={open()}
            aria-controls={open() ? listId : undefined}
            aria-activedescendant={
              open() && pointer.visible() && active() >= 0
                ? optionId(active())
                : undefined
            }
            onClick={() => (open() ? close() : show())}
            onKeyDown={keydown}
            onInput={(event) => {
              const next = event.currentTarget.value
              setChosen(next)
              local.onChange?.(next)
              show(-1)
            }}
          />
          <ChevronDown class="dinkster-icon" aria-hidden="true" />
        </div>
      </Show>
      <Show when={presence.value()}>
        <Portal mount={trigger.closest('dialog') ?? document.body}>
          <div
            ref={surface}
            class="floating-surface dinkster-select-list"
            data-closing={presence.closing() ? '' : undefined}
            inert={presence.closing()}
            aria-hidden={presence.closing() || undefined}
            on:wheel={{ handleEvent: pointer.wheel, capture: true }}
            onPointerLeave={pointer.leave}
            onPointerDown={(event) => {
              pointer.wheel(event)
              event.preventDefault()
              event.stopPropagation()
            }}
            data-density={
              trigger.closest('[data-density]')?.getAttribute('data-density') ??
              undefined
            }
          >
            <div
              ref={list}
              id={listId}
              role="listbox"
              onScroll={() => pointer.scroll(list)}
              aria-busy={choicesPending()}
              aria-multiselectable={
                local.selectedValues === undefined ? undefined : true
              }
              data-refreshing={local.refresh?.pending ? '' : undefined}
              aria-label={button['aria-label']}
              aria-labelledby={
                button['aria-labelledby'] ??
                (button['aria-label'] ? undefined : triggerId())
              }
            >
              <For each={[...optionsByValue().keys()]}>
                {(optionValue, index) => {
                  const option = () => optionsByValue().get(optionValue)!
                  return (
                    <div
                      id={optionId(index())}
                      data-option-id={optionValue}
                      role="option"
                      class="dinkster-canvas-list-option"
                      data-path={option().path ? '' : undefined}
                      aria-selected={isSelected(optionValue)}
                      aria-disabled={
                        option().disabled === true || choicesPending()
                      }
                      data-active={pointer.visible() && index() === active()}
                      onPointerDown={(event) => event.preventDefault()}
                      onPointerMove={(event) => {
                        if (enabled(index())) pointer.move(event, index())
                      }}
                      onClick={() => pick(index())}
                    >
                      <span class="dinkster-canvas-list-copy">
                        <span class="dinkster-canvas-list-label">
                          {option().labelContent ?? option().label}
                        </span>
                        <Show when={option().path}>
                          {(path) => (
                            <code
                              class="dinkster-select-path dinkster-path-full"
                              dir="ltr"
                            >
                              <For
                                each={path().match(/[^/\\]*[/\\]|[^/\\]+$/g)}
                              >
                                {(part) => (
                                  <>
                                    <span class="dinkster-path-component">
                                      {part}
                                    </span>
                                    <wbr />
                                  </>
                                )}
                              </For>
                            </code>
                          )}
                        </Show>
                      </span>
                      <Show when={option().detail}>
                        {(detail) => (
                          <span class="dinkster-metadata dinkster-select-detail">
                            {detail()}
                          </span>
                        )}
                      </Show>
                      <Show when={isSelected(optionValue)}>
                        <Check
                          class="dinkster-canvas-list-check"
                          aria-hidden="true"
                        />
                      </Show>
                    </div>
                  )
                }}
              </For>
            </div>
            <Show when={local.refresh}>
              {(refresh) => (
                <div class="dinkster-select-refresh">
                  <span
                    role="status"
                    class="dinkster-select-refresh-status"
                    data-error={refresh().error || retrying() ? '' : undefined}
                  >
                    {refresh().error || retrying()
                      ? refresh().errorLabel
                      : refresh().pending
                        ? refresh().pendingLabel
                        : ''}
                  </span>
                  <Show
                    when={refresh().error || retrying()}
                    fallback={
                      <ProductButton
                        ref={(element) => {
                          refreshButton = element
                        }}
                        disabled={
                          refresh().pending || pending() || local.disabled
                        }
                        onClick={() => {
                          focusTrigger()
                          refresh().onRefresh()
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') {
                            event.preventDefault()
                            event.stopPropagation()
                            close()
                            focusTrigger()
                          } else if (event.key === 'Tab') {
                            if (event.shiftKey) event.preventDefault()
                            else close()
                            focusTrigger()
                          }
                        }}
                      >
                        <ProductIcon icon={RotateCw} />
                        {refresh().label}
                      </ProductButton>
                    }
                  >
                    <ProductRetryButton
                      ref={(element) => {
                        refreshButton = element
                      }}
                      pending={refresh().pending || retrying()}
                      disabled={pending() || local.disabled}
                      onClick={retryRefresh}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape' || event.key === 'Tab') {
                          if (event.key === 'Escape' || event.shiftKey)
                            event.preventDefault()
                          event.stopPropagation()
                          if (event.key === 'Escape' || !event.shiftKey) close()
                          focusTrigger()
                        }
                      }}
                    />
                  </Show>
                </div>
              )}
            </Show>
            <ProductScrollbar target={() => list} />
          </div>
        </Portal>
      </Show>
    </>
  )
}
