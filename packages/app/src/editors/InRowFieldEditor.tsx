import { createEffect, createMemo, createSignal, createUniqueId, onCleanup, onMount, type Component, type JSX } from 'solid-js'
import { effectiveWidgetDefault, formatWidgetValue, jsonSameValue, numberWidgetUnit, numericStepConstraints, randomNumericValue, type IntegerWidgetValue, type Json } from '@dinkster/core'
import { canvasPaintTokens } from '@dinkster/canvas'
import { floatKind, intKind, numberFieldFacts } from '@dinkster/widgets'
import { CanvasRowField, CanvasSeedModeIcon, CanvasSideLink, CanvasSideModes, CanvasSidePart, ProductRetryButton, ProductSpinner, type CanvasSeedMode } from '@dinkster/ui'
import { placeRow, rowPlacement, visibleCanvas } from './row-placement.js'
import type { WidgetEditorImplementationProps } from '../WidgetEditorController.js'
import { resolveTextCommit, resolveTypedNumber, stepTypedNumber, storedNumberNote, widgetCommitError } from '../widget-commit.js'
import { createTextCompletions, type TextControl } from './text-completions.js'
import type { RowRepresentation } from './RowFocusOverlay.js'
import { useAppMessage } from '../locale.js'

/**
 * A number, single-line text or seed row edited in its own row on the
 * canvas. The field sits on the row's field box and follows the canvas as it
 * pans and zooms; its side part says what Enter will store. Values are
 * stored through the same controller paths as the card, so undo and the
 * commands sent are unchanged.
 */
export const InRowFieldImplementation: Component<WidgetEditorImplementationProps> = (props) => {
  const host = props.editor
  const ed = host.ed
  const spec = ed.spec!
  const inRow = ed.inRow!
  const message = useAppMessage()
  const numeric = spec.widgetType === intKind.type || spec.widgetType === floatKind.type
  // An automatic field is empty while its value is automatic, with the value
  // in use as its hint; emptying a fixed one makes it automatic again. The
  // value in use follows lookup answers that arrive while the field is open.
  const automaticNow = inRow.automatic
  const [retryValue, setRetryValue] = createSignal<ReturnType<NonNullable<typeof automaticNow>>>()
  const automatic = automaticNow === undefined ? undefined : createMemo(() => {
    const current = automaticNow()
    const held = retryValue()
    return held && (current.state === 'loading' || current.state === 'worked-out') &&
      JSON.stringify(current.call) === JSON.stringify(held.call) ? held : current
  })
  const retryAutomatic = async () => {
    if (retryValue() || !automatic) return
    setRetryValue(automatic())
    try { await inRow.retryAutomatic?.() }
    finally { setRetryValue(undefined) }
  }
  const unfixed = automatic !== undefined && inRow.storedAtOpen === null
  const optionalNumber = numeric && inRow.optional === true && spec.default === undefined
  // Typing and stepping start from the stored value, or from the value in use
  // while the field is automatic.
  const base = (): IntegerWidgetValue => (unfixed ? automatic!().value : ed.initial ?? effectiveWidgetDefault(spec)) as IntegerWidgetValue
  // The field holds the full stored value, not the row's formatted text.
  const initialText = unfixed || ed.initial === undefined || ed.initial === null ? '' : String(ed.initial)
  const [draft, setDraft] = createSignal(initialText)
  // Emptied by the user: a fixed text field that stores '' is not emptied until it is edited.
  const emptied = (): boolean => (automatic !== undefined || optionalNumber) && draft().trim() === '' && (unfixed || draft() !== initialText)
  const [sideSize, setSideSize] = createSignal({ width: 0, height: 0 })
  const bounds = visibleCanvas(host.boundary)
  let live = true
  let input: TextControl | undefined
  onCleanup(() => { live = false })

  // Text keeps today's suggestion list. It is part of the open field: while
  // it is open, Tab and Enter pick and Escape closes only the list.
  const completions = numeric ? undefined : createTextCompletions(host, () => live, (control) => setDraft(control.value))
  const suggest = (trigger: string): void => {
    if (completions !== undefined && input !== undefined) completions.requestCompletions(input, trigger)
  }
  createEffect(() => {
    if (completions === undefined || input === undefined) return
    const open = completions.open()
    input.setAttribute('aria-autocomplete', 'list')
    input.setAttribute('aria-expanded', String(open))
    const active = completions.interaction.activeOptionId(completions.entries())
    if (open) input.setAttribute('aria-controls', completions.interaction.listboxId)
    else input.removeAttribute('aria-controls')
    if (active === undefined) input.removeAttribute('aria-activedescendant')
    else input.setAttribute('aria-activedescendant', active)
  })

  const typed = createMemo(() =>
    numeric && draft() !== initialText && !emptied() ? resolveTypedNumber(draft(), spec, base(), unfixed, message) : undefined)
  const note = (): string | undefined =>
    numeric && !unfixed && draft() === initialText ? storedNumberNote(spec, ed.initial as IntegerWidgetValue) : undefined
  const problemId = createUniqueId()
  // A kept stored number's note is not a problem, so it does not mark the field invalid.
  const problem = (): string | undefined => props.commitError() ?? invalid() ?? typed()?.problem

  // A slider keeps its fill while typing. The fill follows what Enter would
  // store while that lies inside the range, and stays where it was while the
  // text is not a number or is past a limit.
  const range = (() => {
    const min = spec.options['min']
    const max = spec.options['max']
    return ed.viewId === 'core.slider' && typeof min === 'number' && typeof max === 'number' && max > min ? { min, max } : undefined
  })()
  const fill = createMemo<number | undefined>((previous) => {
    if (range === undefined) return undefined
    const at = (value: number): number => (value - range.min) / (range.max - range.min)
    if (draft() === initialText) return at(Number(base()))
    const result = typed()
    if (result?.kind !== 'store') return previous
    const value = Number(result.value)
    if (result.problem !== undefined && (value === range.min || value === range.max)) return previous
    return at(value)
  })

  // A seed's side part sets what happens after each run; the choice is
  // stored at once, as its own undo step, and the field stays open. "new
  // seed" puts a random seed in the field, stored like a typed one.
  const [mode, setMode] = createSignal<CanvasSeedMode | undefined>(inRow.controllerMode)
  const chooseMode = (next: CanvasSeedMode): void => {
    const previous = mode()
    if (next === previous || ed.target.kind !== 'input') return
    setMode(next)
    void props.commitCommand({ command: 'node.setController', params: {
      graphId: ed.target.familyOwner?.graphId ?? ed.graphId,
      nodeId: ed.target.familyOwner?.nodeId ?? ed.target.nodeId,
      inputId: ed.target.familyOwner?.valueKey ?? ed.target.valueKey,
      mode: next,
    } }, false).then((stored) => { if (!stored && live) setMode(previous) })
  }
  const newSeed = (): void => {
    setDraft(String(randomNumericValue(numericStepConstraints(spec))))
    input?.focus()
    input?.select()
  }

  // Switching the look first settles the field by its own rules: a draft
  // that can be stored is stored as the value edit it is, and a draft that
  // cannot keeps the field open with its problem and nothing switches. The
  // switch itself writes view state only, never the value.
  const chooseRepresentation = (representation: RowRepresentation, id: string): void => {
    if (id === representation.selected) return
    void commit().then((closed) => {
      if (!closed) return
      void host.app.dispatchTo(ed.tab, { command: 'view.setWidgetRepresentation', params: {
        graphId: representation.graphId,
        nodeId: representation.nodeId,
        inputId: representation.inputId,
        representation: id,
      } })
    })
  }

  const commitText = (value: string): Promise<boolean> => {
    if (ed.target.kind !== 'input') return props.commitValue(value)
    const graphId = ed.target.familyOwner?.graphId ?? ed.graphId
    const nodeId = ed.target.familyOwner?.nodeId ?? ed.target.nodeId
    const inputId = ed.target.familyOwner?.valueKey ?? ed.target.valueKey
    const current = ed.tab.store.doc.graphs[graphId]?.nodes[nodeId]?.values[inputId]
    const resolution = resolveTextCommit(ed.initial, value, current)
    if (resolution.kind === 'none') { props.close(); return Promise.resolve(true) }
    if (resolution.kind === 'splice') {
      return props.commitCommand({ command: 'text.splice', params: { graphId, nodeId, inputId, ...resolution.splice } })
    }
    return props.commitValue(value)
  }
  // Removing a stored value restores its automatic value or optional absence.
  const clearValue = (): Promise<boolean> => {
    if (ed.target.kind !== 'input') return Promise.resolve(false)
    return props.commitCommand({ command: 'node.setValues', params: {
      graphId: ed.target.familyOwner?.graphId ?? ed.graphId,
      nodeId: ed.target.familyOwner?.nodeId ?? ed.target.nodeId,
      values: {},
      unset: [ed.target.familyOwner?.valueKey ?? ed.target.valueKey],
    } })
  }

  // What leaving the field would do now: close (nothing changed), store a
  // value, or stay open, while a store is in flight or the value fails the
  // check every value passes before it is written.
  const [invalid, setInvalid] = createSignal<string>()
  type Plan =
    | { readonly kind: 'close' }
    | { readonly kind: 'blocked' }
    | { readonly kind: 'clear' }
    | { readonly kind: 'store'; readonly value: Json }
  const plan = (): Plan => {
    if (!live || props.commitPending()) return { kind: 'blocked' }
    if (emptied()) return unfixed ? { kind: 'close' } : { kind: 'clear' }
    if (draft() === initialText) return { kind: 'close' }
    let value: Json
    if (numeric) {
      const result = typed()
      // Any typed number fixes an automatic field, even the value it has in use.
      if (result === undefined || result.kind === 'keep' || (!unfixed && jsonSameValue(result.value as Json, ed.initial ?? null))) return { kind: 'close' }
      value = result.value as Json
    } else value = draft()
    const problem = widgetCommitError(host.app.widgetRegistryForTab(ed.tab).kind(spec.widgetType), value, spec)
    if (problem !== undefined) { setInvalid(problem); return { kind: 'blocked' } }
    return { kind: 'store', value }
  }

  /**
   * Store what Enter would store, or close when that is the stored value.
   * Resolves true once the field is closed, false when it stays open. A
   * stored value rebuilds the scene, which can unmount the field before the
   * store reports back, so an unmounted field counts as closed.
   */
  const commit = (): Promise<boolean> => {
    const next = plan()
    if (next.kind === 'blocked') return Promise.resolve(false)
    if (next.kind === 'close') { props.close(); return Promise.resolve(true) }
    const store = next.kind === 'clear' ? clearValue()
      : numeric ? props.commitValue(next.value) : commitText(next.value as string)
    return store.then((closed) => closed || !live)
  }
  // A press elsewhere stores the field and goes on to what it pressed, unless
  // the field cannot be left yet; then the press does nothing.
  host.bindClickAway?.(() => {
    if (plan().kind === 'blocked') return false
    void commit()
    return true
  })
  onCleanup(() => host.bindClickAway?.(undefined))

  // Tab and Shift+Tab store the field and open the next or previous row of
  // the same node; Ctrl+Enter stores it and then runs the workflow. Both
  // wait for the store, so the next row opens on the updated document.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing) return
    if (completions?.open() === true && completions.completionKeyDown(event as KeyboardEvent & { currentTarget: TextControl })) return
    if (numeric && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Up and Down step what is typed, as the minus and plus do; Shift is ten steps.
      event.preventDefault()
      setDraft(stepTypedNumber(draft(), spec, base(), event.key === 'ArrowUp' ? 1 : -1, event.shiftKey))
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      const queue = host.app.commands.get('workflow.queue')
      void commit().then((closed) => { if (closed && queue?.enabled?.() !== false) queue?.run() })
    } else if (event.key === 'Enter') {
      event.preventDefault()
      // Stored with Enter, the keyboard stays on the row.
      const target = ed.target
      void commit().then((closed) => {
        if (closed && target.kind === 'input') host.focusRow?.({ nodeId: target.nodeId, valueKey: target.valueKey })
      })
    }
    else if (event.key === 'Escape') { event.preventDefault(); props.close() }
    else if (event.key === 'Tab') {
      event.preventDefault()
      const direction = event.shiftKey ? -1 : 1
      const target = ed.target
      void commit().then((closed) => {
        if (closed && target.kind === 'input') host.moveRow?.({ nodeId: target.nodeId, valueKey: target.valueKey }, direction)
      })
    }
  }

  // A number is selected. Text opened by a click has its cursor where it was
  // clicked; text opened by Tab is selected.
  const placeCursor = (element: TextControl): void => {
    element.focus()
    const at = inRow.caret === undefined ? null : document.caretPositionFromPoint?.(inRow.caret.x, inRow.caret.y)
    if (at !== null && at !== undefined && at.offsetNode === element) element.setSelectionRange(at.offset, at.offset)
    else if (inRow.caret !== undefined && !numeric) element.setSelectionRange(element.value.length, element.value.length)
    else element.select()
  }

  const bindControl = (element: TextControl): void => {
    input = element
    element.setAttribute('aria-description', spec.widgetType)
    if (completions !== undefined) {
      completions.anchor(element, () => element.closest<HTMLElement>('.dinkster-canvas-field-row'))
      element.addEventListener('click', () => suggest(''))
      element.addEventListener('keyup', (event) => {
        if (completions.entries().length === 0 && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes((event as KeyboardEvent).key)) suggest('')
      })
    }
    queueMicrotask(() => placeCursor(element))
  }

  const placement = createMemo(() => rowPlacement(
    { ...inRow, rect: ed.rect },
    host.viewport(),
    bounds(),
    sideSize(),
  ))

  // The side part's first line reads the value Enter would use. The default is a link that
  // stores the default, as "Reset to default" does. On an automatic field it
  // reads "automatic (24)", or "automatic (not known)" while the value cannot
  // be worked out, and its link empties the field, which makes the value
  // automatic.
  const defaultValue = effectiveWidgetDefault(spec)
  const storeDefault = (): void => {
    setDraft(automatic !== undefined || defaultValue === undefined || defaultValue === null ? '' : String(defaultValue))
    void commit()
  }
  const automaticText = (): string | undefined => {
    const value = automatic?.().value
    return automatic === undefined ? undefined : typeof value === 'string' ? value : JSON.stringify(value)
  }
  const defaultLink = (text: string): JSX.Element => automatic === undefined
    ? <CanvasSideLink onClick={storeDefault}>{text}</CanvasSideLink>
    : (
        <span class="dinkster-canvas-side-loading">
          {automatic().state === 'loading' ? <ProductSpinner /> : null}
          <CanvasSideLink onClick={storeDefault}>
            {automatic().state === 'worked-out'
              ? message('automaticField.defaultLine', { value: automaticText()! })
              : message('automaticField.notKnown')}
          </CanvasSideLink>
        </span>
      )
  // While the field is empty, explain a fallback or a lookup's retained answer.
  const automaticWarning = (): string | undefined => automatic?.().state === 'default' && emptied()
    ? message('automaticField.warning', { field: ed.label, value: automaticText()! })
    : undefined
  const lookupNote = (): string | undefined => {
    if (!emptied()) return undefined
    const now = automatic?.()
    if (now?.kept === 'stale') return message('automaticField.couldNotRefresh')
    if (now?.kept === 'paused' || now?.reason === 'paused') return message('automaticField.paused')
    if (now?.reason === 'file-unchecked') return message('canvas.lookup.fileUnchecked')
    if (now?.reason === 'argument-empty') {
      return now.waitingFor === undefined
        ? message('automaticField.waitingForValue')
        : message('canvas.lookup.waiting', { input: now.waitingFor })
    }
    return now?.reason === 'offline' ? message('automaticField.offline') : undefined
  }
  const side = createMemo(() => {
    // A limit from a lookup follows the answers as they come, for the row's current arguments.
    const lookups = inRow.lookups?.current()
    const facts = numeric
      ? numberFieldFacts(lookups?.spec ?? spec, lookups?.looked)
        .filter((fact) => fact.key !== 'default' || !optionalNumber || automatic !== undefined || lookups?.spec.default !== undefined)
        .map((fact) => ({
          key: message(fact.key === 'default' ? 'fieldSide.fieldDefault' : `fieldSide.${fact.key}`),
          transient: fact.key === 'range' ? lookups?.looked.min !== undefined || lookups?.looked.max !== undefined
            : fact.key === 'step' && lookups?.looked.step !== undefined,
          value: fact.key === 'default' && defaultValue !== undefined
            ? defaultLink(fact.text)
            : fact.busy === true || fact.note !== undefined
              ? <>
                  {fact.busy === true ? <span class="dinkster-spinner dinkster-canvas-side-spinner" aria-hidden="true" /> : null}
                  {fact.text}
                  {fact.note !== undefined ? <span class="dinkster-canvas-side-note">{fact.note}</span> : null}
                </>
              : fact.text,
        }))
      : []
    const resolved = typed()
    const blocked = props.commitError() ?? invalid()
    const line = problem() ?? automaticWarning()
    const keptNote = line === undefined ? note() : undefined
    const lines = numeric ? 1 : draft().split(/\r\n|[\r\n]/u).length
    const result = numeric
      ? blocked !== undefined
        ? message(unfixed ? 'fieldSide.keepAutomatic' : 'fieldSide.keepNumber', { value: formatWidgetValue(base(), spec) })
        : resolved?.kind === 'keep' ? resolved.result
        : resolved?.kind === 'store'
          ? resolved.result ?? `= ${formatWidgetValue(resolved.value, spec)}`
          : `= ${formatWidgetValue(base(), spec)}`
      : message('widgetSummary.lines', { count: lines })
    const representation = inRow.representation
    const noteLine = lookupNote()
    if (facts.length === 0 && line === undefined && keptNote === undefined && lines === 1 && inRow.help === undefined && inRow.controllerMode === undefined && representation === undefined && noteLine === undefined) return undefined
    return (
      <CanvasSidePart
        {...(representation === undefined ? {} : { representation: {
          choices: representation.choices,
          selected: representation.selected,
          ...(representation.note === undefined ? {} : { note: representation.note }),
          onChoose: (id: string) => chooseRepresentation(representation, id),
        } })}
        {...(inRow.controllerMode === undefined ? {} : {
          children: (
            <>
              {inRow.controllerMode === undefined ? null : (
                <CanvasSideModes
                  current={mode()!}
                  step={String(numericStepConstraints(spec).step)}
                  onMode={chooseMode}
                  onNewSeed={newSeed}
                />
              )}
            </>
          ),
        })}
        messages={noteLine === undefined ? undefined : automatic?.().kept === 'stale'
          ? <CanvasSidePart problem={noteLine} />
          : <p class="dinkster-canvas-side-note">{noteLine}</p>}
        facts={[
          ...facts,
          ...(inRow.retryAutomatic === undefined ? [] : [{
            key: '',
            hidden: !emptied() || automatic?.().kept !== 'stale' || automatic()?.call === undefined,
            value: <ProductRetryButton iconOnly pending={retryValue() !== undefined} onClick={retryAutomatic} />,
          }]),
        ]}
        {...(result === undefined ? {} : { result })}
        {...(line === undefined ? {} : { problem: line, problemId })}
        {...(keptNote === undefined ? {} : { note: keptNote })}
        {...(inRow.help === undefined ? {} : { help: inRow.help })}
      />
    )
  })

  // The field cannot be typed into while a store is in flight.
  createEffect(() => { if (input !== undefined) input.readOnly = props.commitPending() })
  // The problem line is the field's error message.
  createEffect(() => {
    if (input === undefined) return
    if (problem() === undefined) {
      input.removeAttribute('aria-invalid')
      input.removeAttribute('aria-errormessage')
    } else {
      input.setAttribute('aria-invalid', 'true')
      input.setAttribute('aria-errormessage', problemId)
    }
  })

  let frame!: HTMLDivElement
  // Match the painter in screen space, then translate in row units. Layout
  // offsets round before ancestor scaling and can move ink by a whole pixel.
  const alignText = (): void => {
    if (inRow.look !== 'flat-title' || input === undefined) return
    const label = frame.querySelector<HTMLElement>('.dinkster-canvas-field-label')!
    label.style.transform = input.style.transform = 'none'
    const marker = document.createElement('span')
    marker.className = 'dinkster-canvas-field-baseline'
    label.append(marker)
    const scale = placement().rowScale
    const row = label.parentElement!.getBoundingClientRect()
    const fontSize = Number.parseFloat(getComputedStyle(label).fontSize)
    const baseline = row.top + row.height / 2 + fontSize * canvasPaintTokens.type.capHeight * scale / 2
    const shift = (baseline - marker.getBoundingClientRect().top) / scale
    marker.remove()
    label.style.transform = input.style.transform = `translateY(${shift}px)`
  }
  createEffect(() => {
    placeRow(frame, placement())
    alignText()
  })
  onMount(() => {
    void document.fonts?.ready.then(() => { if (live) alignText() })
  })

  return (
    <div
      ref={frame}
      class="widget-in-row-field"
      data-testid="widget-editor"
      data-editor-target={ed.target.kind}
      data-editor-mode={spec.widgetType}
      data-editor-surface="in-row"
    >
      <CanvasRowField
        look={inRow.look}
        rowWidth={placement().rowWidth}
        rowScale={placement().rowScale}
        label={ed.label}
        subgraphMark={inRow.subgraphMark === true}
        value={draft()}
        initialValue={formatWidgetValue(unfixed ? automatic!().value : ed.initial, spec)}
        {...(numeric ? { unit: numberWidgetUnit(inRow.lookups?.current()?.spec ?? spec) } : {})}
        onInput={(value) => {
          setDraft(value)
          setInvalid(undefined)
          suggest(value.at((input?.selectionStart ?? 0) - 1) ?? '')
        }}
        onKeyDown={onKeyDown}
        {...(!numeric && /[\r\n]/u.test(initialText) ? { textareaRef: bindControl } : { inputRef: bindControl })}
        inputLabel={ed.label}
        {...(automatic !== undefined ? { placeholder: automaticText()! }
          : typeof spec.options['placeholder'] === 'string' ? { placeholder: spec.options['placeholder'] } : {})}
        {...(numeric ? {
          onStep: (direction: -1 | 1, fast: boolean) => {
            setDraft(stepTypedNumber(draft(), spec, base(), direction, fast))
            input?.focus()
          },
        } : {})}
        {...(fill() === undefined ? {} : { fill: fill()! })}
        {...(inRow.controllerMode !== undefined ? { mark: <CanvasSeedModeIcon mode={mode()!} /> }
          : automatic !== undefined && emptied() ? { mark: <span>{message('automaticField.auto')}</span> } : {})}
        zoomed={placement().rowScale > 1}
        place={placement().place}
        sideTop={placement().sideTop}
        {...(placement().sideLeft === undefined ? {} : { sideLeft: placement().sideLeft! })}
        {...(placement().sideMaxWidth === undefined ? {} : { sideMaxWidth: placement().sideMaxWidth! })}
        {...(placement().sideMaxHeight === undefined ? {} : { sideMaxHeight: placement().sideMaxHeight! })}
        onSideSize={setSideSize}
        {...(side() === undefined ? {} : { side: side()! })}
      />
      {completions === undefined ? null : <completions.Suggestions />}
    </div>
  )
}
