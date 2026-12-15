import { createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, onMount, untrack, type Component } from 'solid-js'
import { matchesCommandKey } from '../settings.js'
import { documentResolver, effectiveWidgetDefault, jsonSameValue, scopeRowsOf, type Json } from '@dinkster/core'
import {
  colorCode,
  colorFieldDraft,
  colorKind,
  colorFieldHasOpacity,
  hsvToHex,
  integerColorHex,
  intKind,
  parseColorText,
  pickedColor,
  pickedRgba,
  resolveColorText,
  workflowSwatches,
} from '@dinkster/widgets'
import {
  CanvasColorKeys,
  CanvasColorPicker,
  CanvasColorSide,
  CanvasColorSquare,
  CanvasRowField,
  canvasColorLayout,
  type CanvasColorControl,
  type CanvasColorPoint,
} from '@dinkster/ui'
import { placeRow, rowPlacement, visibleCanvas } from './row-placement.js'
import type { WidgetEditorImplementationProps } from '../WidgetEditorController.js'
import { widgetCommitError } from '../widget-commit.js'
import { useAppMessage } from '../locale.js'

/** Where Alt+Down and Alt+Up move the keyboard, in order. */
type Stop = CanvasColorControl | 'saved' | 'default' | 'text'

/**
 * A color row edited in its own row on the canvas, as a draft: the code is
 * the text field with a live square before it, the picker hangs under the
 * field and the side part says what leaving the field stores. The picker,
 * swatches and default link change the draft only; Enter, Tab, Ctrl+Enter
 * or a press elsewhere store it, through the same controller paths as
 * every other field, and Escape leaves the stored color as it was.
 */
export const InRowColorImplementation: Component<WidgetEditorImplementationProps> = (props) => {
  const host = props.editor
  const ed = host.ed
  const spec = ed.spec!
  const inRow = ed.inRow!
  // An integer color stores its color as a whole number and has no opacity.
  const integer = spec.widgetType === intKind.type
  const withOpacity = !integer && colorFieldHasOpacity(spec.options)
  const codeOf = (text: string | undefined): string | undefined => {
    if (text === undefined) return undefined
    const result = resolveColorText(text, withOpacity)
    return result.kind === 'color' ? result.code : undefined
  }
  const textOf = (value: Json | undefined): string | undefined =>
    integer ? integerColorHex(value) : typeof value === 'string' ? value : undefined
  const storedText = textOf(ed.initial) ?? ''
  const storedCode = codeOf(storedText)
  const declared = effectiveWidgetDefault(spec)
  const defaultCode = codeOf(textOf(declared as Json | undefined))
  const black = colorCode({ r: 0, g: 0, b: 0, a: 255 })

  const [text, setText] = createSignal(storedText)
  const [lastValid, setLastValid] = createSignal(storedCode ?? defaultCode ?? black)
  // The hue the edit is at, kept while the color is a grey, white or black.
  const [hue, setHue] = createSignal(pickedColor(parseColorText(lastValid())!, 0).h)
  createEffect(() => {
    const result = resolveColorText(text(), withOpacity)
    if (result.kind !== 'color') return
    setLastValid(result.code)
    setHue(pickedColor(result.color, untrack(hue)).h)
  })
  const draft = createMemo(() => colorFieldDraft(text(), lastValid(), withOpacity))
  const point = createMemo((): CanvasColorPoint => pickedColor(parseColorText(draft().live)!, hue()))

  // The default first, then the colors stored in this workflow by use. They
  // are read once, so the draft never reorders them.
  const swatches = (() => {
    const doc = ed.tab.store.doc
    const registry = host.app.registryForTab(ed.tab)
    const used: string[] = []
    if (registry !== undefined) {
      const resolve = documentResolver(doc, registry.resolve)
      for (const graph of Object.values(doc.graphs)) {
        for (const node of Object.values(graph.nodes)) {
          for (const item of scopeRowsOf(resolve(node.type)?.body ?? [])) {
            if (item.kind !== 'input' || item.widget === undefined) continue
            const value = node.values[item.id]
            const color = item.widget.widgetType === colorKind.type ? (typeof value === 'string' ? value : undefined)
              : item.widget.widgetType === intKind.type && item.widget.options['display'] === 'color' ? integerColorHex(value)
                : undefined
            if (color !== undefined) used.push(color)
          }
        }
      }
    }
    return workflowSwatches(defaultCode, used, withOpacity)
  })()
  const [candidate, setCandidate] = createSignal<number>()

  const bounds = visibleCanvas(host.boundary)
  let live = true
  let input: HTMLInputElement | undefined
  let frame!: HTMLDivElement
  let controls: Partial<Record<CanvasColorControl, HTMLElement>> = {}
  onCleanup(() => { live = false })

  const pick = (next: CanvasColorPoint): void => {
    setHue(next.h)
    setText(colorCode(pickedRgba({ ...next, a: withOpacity ? next.a : 255 })))
    setInvalid(undefined)
  }
  const choose = (code: string): void => {
    setText(code)
    setInvalid(undefined)
  }

  // Leaving stores the picker's color, including while text is incomplete.
  // A pending or refused store keeps the editor open.
  const [invalid, setInvalid] = createSignal<string>()
  type Plan = { readonly kind: 'close' } | { readonly kind: 'blocked' } | { readonly kind: 'store'; readonly value: Json }
  const plan = (): Plan => {
    if (!live || props.commitPending()) return { kind: 'blocked' }
    const code = draft().enter
    if (code === storedCode) return { kind: 'close' }
    const value: Json = integer ? Number.parseInt(code.slice(1, 7), 16) : code
    if (jsonSameValue(value, ed.initial ?? null)) return { kind: 'close' }
    const problem = widgetCommitError(host.app.widgetRegistryForTab(ed.tab).kind(spec.widgetType), value, spec)
    if (problem !== undefined) { setInvalid(problem); return { kind: 'blocked' } }
    return { kind: 'store', value }
  }
  /** Resolves true once the field is closed, false while it stays open. */
  const commit = (): Promise<boolean> => {
    const next = plan()
    if (next.kind === 'blocked') return Promise.resolve(false)
    if (next.kind === 'close') { props.close(); return Promise.resolve(true) }
    return props.commitValue(next.value).then((closed) => closed || !live)
  }
  host.bindClickAway?.(() => {
    if (plan().kind === 'blocked') return false
    void commit()
    return true
  })
  onCleanup(() => host.bindClickAway?.(undefined))

  // Alt+Down and Alt+Up take the keyboard through the picker, the swatches,
  // the saved and default links and back to the text; Tab always moves
  // between the node's rows.
  const link = (name: 'saved' | 'default'): HTMLElement | null =>
    frame.querySelector<HTMLElement>(`[data-color-link="${name}"] .dinkster-canvas-side-link`)
  const showsSaved = (): boolean => storedCode !== undefined && draft().live !== storedCode
  const stops = (): Stop[] => [
    'square', 'hue',
    ...(withOpacity ? ['opacity' as const] : []),
    ...(swatches.length > 0 ? ['swatches' as const] : []),
    ...(showsSaved() && !placement().sideHidden ? ['saved' as const] : []),
    ...(defaultCode === undefined || placement().sideHidden ? [] : ['default' as const]),
    'text',
  ]
  const [focused, setFocused] = createSignal<Stop>('text')
  const stopOf = (element: EventTarget | null): Stop | undefined => {
    if (element === input) return 'text'
    if (element !== null && element === link('saved')) return 'saved'
    if (element !== null && element === link('default')) return 'default'
    return (Object.keys(controls) as CanvasColorControl[]).find((name) => controls[name] === element)
  }
  const focusStop = (stop: Stop): void => {
    if (stop === 'swatches' && candidate() === undefined) setCandidate(Math.max(0, swatches.indexOf(draft().live)))
    const element = stop === 'text' ? input : stop === 'saved' || stop === 'default' ? link(stop) : controls[stop]
    element?.focus()
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing) return
    if (matchesCommandKey(host.app, event, 'workflow.queue', true)) {
      event.preventDefault()
      const queue = host.app.commands.get('workflow.queue')
      void commit().then((closed) => { if (closed && queue?.enabled?.() !== false) queue?.run() })
      return
    }
    if (event.key === 'Enter' && event.target instanceof Element && event.target.closest('.dinkster-canvas-side-representation') !== null) return
    const at = stopOf(event.target) ?? 'text'
    if (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      const order = stops()
      const index = order.indexOf(at)
      focusStop(order[(index + (event.key === 'ArrowDown' ? 1 : -1) + order.length) % order.length]!)
    } else if (event.key === 'Enter' && at !== 'text') {
      // Enter on the picker puts the keyboard back in the text; on a swatch,
      // the saved color or the default it first makes that color the draft.
      event.preventDefault()
      if (props.commitPending()) return
      if (at === 'swatches' && candidate() !== undefined) choose(swatches[candidate()!]!)
      if (at === 'saved' && storedCode !== undefined) choose(storedCode)
      if (at === 'default' && defaultCode !== undefined) choose(defaultCode)
      input?.focus()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      void commit()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      props.close()
    } else if (event.key === 'Tab') {
      event.preventDefault()
      const direction = event.shiftKey ? -1 : 1
      const target = ed.target
      if (target.kind !== 'input') return
      void commit().then((closed) => { if (closed) host.moveRow?.({ nodeId: target.nodeId, valueKey: target.valueKey }, direction) })
    }
  }

  const [sideSize, setSideSize] = createSignal({ width: 0, height: 0 })
  const [helpSize, setHelpSize] = createSignal({ height: 0, maximum: 0 }, {
    equals: (a, b) => a.height === b.height && a.maximum === b.maximum,
  })
  const [panelHeight, setPanelHeight] = createSignal(0)
  const [opening, setOpening] = createSignal<ReturnType<typeof canvasColorLayout>>()
  const placement = createMemo(() => {
    const row = rowPlacement(
      { ...inRow, rect: ed.rect },
      host.viewport(),
      bounds(),
      sideSize(),
    )
    // Possible help chooses the opening position, without drawing empty space.
    const side = { ...sideSize(), height: sideSize().height + Math.max(0, helpSize().maximum - helpSize().height) }
    const layout = canvasColorLayout(row.screen, bounds(), panelHeight(), side, row.scale, row.node, opening())
    return { ...row, ...layout, screen: { ...row.screen, y: layout.rowTop }, layout }
  })
  createEffect(on(() => [ed.rect, host.viewport(), bounds()], () => {
    setOpening(undefined)
  }))
  createEffect(() => {
    if (opening() === undefined && panelHeight() > 0 && sideSize().width > 0 && helpSize().maximum > 0)
      setOpening(untrack(placement).layout)
  })
  createEffect(() => placeRow(frame, placement()))

  const problemId = createUniqueId()
  const message = useAppMessage()
  const problem = (): string | undefined => props.commitError() ?? invalid() ?? (draft().invalid ? message('fieldSide.notColor') : undefined)
  const side = createMemo(() => {
    const result = draft()
    const shown = problem()
    const representation = inRow.representation
    return (
      <CanvasColorSide
        {...(representation === undefined ? {} : { representation: {
          choices: representation.choices,
          selected: representation.selected,
          ...(representation.note === undefined ? {} : { note: representation.note }),
          onChoose: (id: string) => {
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
          },
        } })}
        {...(shown === undefined ? {} : { problem: shown, problemId })}
        pending={props.commitPending()}
        droppedOpacity={result.droppedOpacity}
        picked={result.live}
        {...(storedCode === undefined ? {} : { saved: storedCode, onSaved: () => { choose(storedCode); input?.focus() } })}
        savedHidden={!showsSaved()}
        {...(defaultCode === undefined ? {} : { defaultColor: defaultCode, onDefault: () => { choose(defaultCode); input?.focus() } })}
        {...(inRow.help === undefined ? {} : { help: inRow.help })}
      >
        <CanvasColorKeys
          {...(focused() === 'text' || focused() === 'saved' || focused() === 'default' ? {} : { control: focused() as CanvasColorControl })}
          point={point()}
          onSize={setHelpSize}
        />
      </CanvasColorSide>
    )
  })

  const picker = (
    <div ref={(element) => {
      const observer = new ResizeObserver(() => setPanelHeight(element.offsetHeight))
      observer.observe(element)
      onMount(() => setPanelHeight(element.offsetHeight))
      onCleanup(() => observer.disconnect())
    }}>
      <CanvasColorPicker
        point={point()}
        opacity={withOpacity}
        hex={hsvToHex}
        swatches={swatches}
        noDefault={defaultCode === undefined}
        {...(swatches.includes(draft().live) ? { chosen: draft().live } : {})}
        {...(candidate() === undefined ? {} : { candidate: candidate()! })}
        {...(focused() === 'text' || focused() === 'saved' || focused() === 'default' ? {} : { focused: focused() as CanvasColorControl })}
        onPick={pick}
        onSwatch={choose}
        onCandidate={setCandidate}
        controls={(found) => { controls = found }}
        disabled={props.commitPending()}
      />
    </div>
  )

  // The field cannot be typed into while a store is in flight.
  createEffect(() => { if (input !== undefined) input.readOnly = props.commitPending() })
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

  return (
    <div
      ref={frame}
      class="widget-in-row-field"
      data-testid="widget-editor"
      data-editor-target={ed.target.kind}
      data-editor-mode={spec.widgetType}
      data-editor-surface="in-row"
      onKeyDown={onKeyDown}
      onFocusIn={(event) => setFocused(stopOf(event.target) ?? 'text')}
    >
      <CanvasRowField
        look={inRow.look}
        rowWidth={placement().rowWidth}
        rowScale={placement().rowScale}
        panelWidth={placement().panelWidth}
        label={ed.label}
        subgraphMark={inRow.subgraphMark === true}
        mark={<CanvasColorSquare color={draft().live} />}
        value={text()}
        onInput={(value) => {
          setText(value)
          setInvalid(undefined)
        }}
        inputRef={(element) => {
          input = element
          element.setAttribute('aria-description', integer ? 'COLOR (whole number)' : 'COLOR')
          queueMicrotask(() => { element.focus(); element.select() })
        }}
        inputLabel={ed.label}
        zoomed={placement().rowScale > 1}
        place={placement().place}
        sideTop={placement().sideTop}
        sideHidden={placement().sideHidden === true}
        {...(placement().sideLeft === undefined ? {} : { sideLeft: placement().sideLeft! })}
        {...(placement().sideMaxHeight === undefined ? {} : { sideMaxHeight: placement().sideMaxHeight! })}
        onSideSize={setSideSize}
        side={side()}
        panel={picker}
        panelPlace={placement().panelPlace}
        {...(placement().panelMaxHeight === undefined ? {} : { panelMaxHeight: placement().panelMaxHeight! })}
      />
    </div>
  )
}
