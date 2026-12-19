import {
  createEffect,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
  type Component,
} from 'solid-js'
import {
  isCanonicalUnsafeInteger,
  jsonSameValue,
  numericStepConstraints,
  type Json,
  widgetValueOf,
} from '@dinkster/core'
import { placeFloatingSurface } from '@dinkster/core/floating-surface'
import { JSON_WIDGET_TYPE } from '@dinkster/core/display-tokens'
import { canvasPaintTokens, defaultTokens } from '@dinkster/canvas'
import { matchesCommandKey } from '../settings.js'
import Check from 'lucide-solid/icons/check'
import X from 'lucide-solid/icons/x'
import { ProductFieldError, ProductShortcutText, useProductSpellcheck, ProductScrollbar } from '@dinkster/ui'
import { floatKind, floatSliderView, intKind, stringKind } from '@dinkster/widgets'
import { ProductSlider } from '@dinkster/ui'
import { ProductButton, ProductTextInput, ProductTextArea } from '../ProductControls.js'
import { productGeometry } from '@dinkster/ui'
import { ColorWidgetEditor } from './ColorWidgetEditor.js'
import { InRowFieldImplementation } from './InRowFieldEditor.js'
import { rowPlacement, visibleCanvas } from './row-placement.js'
import { createTextCompletions, type TextControl } from './text-completions.js'
import {
  WidgetEditorController,
  commitEditorText,
  type WidgetEditorImplementationProps,
  type WidgetEditorProps,
  type WidgetEditorState,
} from '../WidgetEditorController.js'
import { ProductActionFooter, ProductField, productFieldIds } from '../ProductForm.js'
import { Icon } from '../Icon.js'
import { canvasBaselineRow, devicePixelSnap, domFirstBaseline } from '../widget-editor-position.js'
import { parseNumericCommit, parsePrimitiveListCommit, widgetCommitError } from '../widget-commit.js'
import { useAppMessage } from '../locale.js'
import { failureMessage } from '../request-failure.js'

export function isInNodeTextEditor(ed: WidgetEditorState): boolean {
  return widgetValueOf(ed.spec) === 'text' && ed.multiline
}


const ScalarImplementation: Component<WidgetEditorImplementationProps> = (props) => {
  const message = useAppMessage()
  const host = props.editor
  const ed = host.ed
  const stored = widgetValueOf(ed.spec)
  const list = stored === 'list'
  const text = stored === 'text'
  const numeric = stored === 'integer' || stored === 'decimal'
  const spellingEnabled = useProductSpellcheck()
  const spellcheck = (): boolean => {
    if (!text || !spellingEnabled()) return false
    if (ed.target.kind !== 'input') return true
    const node = ed.tab.store.doc.graphs[ed.graphId]?.nodes[ed.target.nodeId]
    const schema = node === undefined ? undefined : host.app.registryForTab?.(ed.tab)?.resolve(node.type)
    // An expression mirror's source is its declared expression input.
    return schema?.mirror?.kind !== 'expression' || ed.target.valueKey !== 'expression'
  }
  const initialText = list ? JSON.stringify(ed.initial ?? [])
    : String(ed.initial ?? '')
  const [draft, setDraft] = createSignal(initialText)
  const slider = ed.spec !== undefined && ed.spec.widgetType === floatKind.type && floatSliderView.isCompatible(ed.spec)
    && (ed.viewId ?? floatKind.defaultView(ed.spec)) === 'core.slider'
  const fieldIds = productFieldIds('widget-editor-value')
  const [error, setError] = createSignal<string>()
  let live = true
  let popover: HTMLDivElement | undefined
  onCleanup(() => { live = false })

  /** Resolves true once the editor is closed, false while it stays open. */
  const commitTarget = (value: Json): Promise<boolean> => {
    if (!live || props.commitPending()) return Promise.resolve(false)
    if (text && typeof value === 'string') return commitEditorText(props, value)
    return props.commitValue(value)
  }

  const parse = (raw: string): Json | undefined => {
    let value: Json
    if (ed.spec === undefined) {
      try { value = JSON.parse(raw) as Json } catch (reason) {
        setError(failureMessage(reason, message('widgetEditor.invalidJson')))
        return undefined
      }
    } else if (list) {
      const parsed = parsePrimitiveListCommit(raw, ed.spec)
      if (!parsed.ok) { setError(parsed.error); return undefined }
      value = parsed.value
    } else if (stored === 'integer') {
      const parsed = parseNumericCommit(raw, 'integer')
      if (!parsed.ok) { setError(parsed.error); return undefined }
      value = parsed.value
    } else if (stored === 'decimal') {
      const parsed = parseNumericCommit(raw, 'decimal', ed.spec.options['precision'], ed.spec.options['multiple'])
      if (!parsed.ok) { setError(parsed.error); return undefined }
      const min = ed.spec.options['min']
      const max = ed.spec.options['max']
      value = Math.min(typeof max === 'number' && Number.isFinite(max) ? max : Infinity,
        Math.max(typeof min === 'number' && Number.isFinite(min) ? min : -Infinity, parsed.value))
    } else {
      value = raw
    }
    if (ed.spec !== undefined) {
      const validation = widgetCommitError(host.app.widgetRegistryForTab(ed.tab).kind(ed.spec.widgetType), value, ed.spec)
      if (validation !== undefined) { setError(validation); return undefined }
    }
    return value
  }

  // A field cannot always show a text as it is stored: a one-line field drops
  // line breaks, and a text box gives "\r\n" back as "\n". Whether the person
  // changed a text is judged against what its field showed when it opened, so
  // a text left unchanged stores nothing, however the field is left.
  let shown: string | undefined
  const commit = (field: TextControl, closeOnInvalid = false, skipUnchanged = false): Promise<boolean> => {
    if (!live) return Promise.resolve(false)
    if (text && field.value === shown) { props.close(); return Promise.resolve(true) }
    if (numeric && field.value === initialText) { props.close(); return Promise.resolve(true) }
    if (props.commitPending()) return Promise.resolve(false)
    setError(undefined)
    const value = parse(field.value)
    if (value === undefined) {
      if (closeOnInvalid) props.close()
      return Promise.resolve(closeOnInvalid)
    }
    if (skipUnchanged) {
      let initial = ed.initial
      if (ed.spec === undefined) {
        try { initial = JSON.parse(String(initial)) as Json } catch { initial = undefined }
      }
      if (jsonSameValue(value, initial)) { props.close(); return Promise.resolve(true) }
    }
    return commitTarget(value)
  }

  const completions = createTextCompletions(host, () => live)
  const { open, entries, interaction, requestCompletions, completionHandlers, completionKeyDown, Suggestions } = completions

  // In the multiline box Queue stores the text and then runs the
  // workflow, as it does everywhere. Where rows are edited in place, Tab
  // stores it and opens the next or previous row of the node; a tab
  // character cannot be typed. The suggestion list keeps the first Tab.
  const multilineKeyDown = (event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }): void => {
    if (matchesCommandKey(host.app, event, 'workflow.queue', true)) {
      event.preventDefault()
      const queue = host.app.commands.get('workflow.queue')
      void commit(event.currentTarget).then((closed) => { if ((closed || !live) && queue?.enabled?.() !== false) queue?.run() })
      return
    }
    if (completionKeyDown(event)) return
    const moveRow = host.moveRow
    if (event.isComposing || event.key !== 'Tab' || moveRow === undefined || ed.target.kind !== 'input') return
    event.preventDefault()
    const from = { nodeId: ed.target.nodeId, valueKey: ed.target.valueKey }
    const direction = event.shiftKey ? -1 : 1
    void commit(event.currentTarget).then((closed) => { if (closed || !live) moveRow(from, direction) })
  }

  const clickAway = (): void => {
    if (ed.spec !== undefined && ed.multiline && !list) {
      props.close()
      return
    }
    const field = popover?.querySelector<TextControl>('input, textarea')
    if (field == null || field.value === initialText) props.close()
    else commit(field, true, true)
  }
  host.bindClickAway?.(clickAway)
  onCleanup(() => host.bindClickAway?.(undefined))

  if (isInNodeTextEditor(ed)) {
    const bounds = visibleCanvas(host.boundary)
    const anchor = () => {
      const viewport = host.viewport()
      const ratio = window.devicePixelRatio || 1
      return rowPlacement({ rect: ed.rect, look: 'original', nodeTop: ed.rect.y, nodeBottom: ed.rect.y + ed.rect.height },
        { ...viewport, x: Math.round(viewport.x * ratio) / ratio, y: Math.round(viewport.y * ratio) / ratio },
        bounds(), { width: 0, height: 0 }).screen
    }
    const scale = () => Math.max(1, host.viewport().scale)
    const [snap, setSnap] = createSignal({ x: 0, y: 0 })
    const [lift, setLift] = createSignal({ label: 0, text: 0 })
    const box = defaultTokens.multilineText
    const edge = canvasPaintTokens.widget.textBoxEdge
    let root: HTMLDivElement | undefined
    let label!: HTMLSpanElement
    let field!: HTMLTextAreaElement
    // Match the canvas baseline while keeping zoomed-out text readable.
    const align = () => {
      if (root === undefined) return
      setSnap(devicePixelSnap(root))
      const origin = root.getBoundingClientRect().top - anchor().y
      const row = (px: number, center: number) => origin + canvasBaselineRow(px, defaultTokens.fontFamily, scale(), anchor().y + center * scale())
      const labelBaseline = root.getBoundingClientRect().top + (box.labelHeight + defaultTokens.fontSize * canvasPaintTokens.type.capHeight) * scale() / 2
      const current = lift()
      setLift({
        label: current.label + domFirstBaseline(label) - labelBaseline,
        text: current.text + domFirstBaseline(field) - row(box.fontSize, box.labelHeight + box.padding + box.lineHeight / 2),
      })
    }
    createEffect(on(() => host.viewport(), align, { defer: true }))
    // Hit-test the caret against the same lines that were visible on canvas.
    const placeCaret = (element: HTMLTextAreaElement): void => {
      const top = (ed.textScroll?.top ?? 0) * scale()
      element.scrollTop = top
      if (ed.caret !== undefined) {
        const at = document.caretPositionFromPoint?.(ed.caret.x, ed.caret.y)
        const offset = at?.offsetNode === element ? at.offset : 0
        element.setSelectionRange(offset, offset)
      }
      element.focus({ preventScroll: true })
      element.scrollTop = top
    }
    onCleanup(() => ed.textScroll?.set(field.scrollTop / scale()))
    const CommitError = (message: { text: string }) => {
      let surface!: HTMLElement
      const place = (): void => {
        if (root === undefined || !surface.isConnected) return
        const rect = root.getBoundingClientRect()
        const bounds = host.boundary?.getBoundingClientRect() ?? new DOMRect(0, 0, window.innerWidth, window.innerHeight)
        surface.style.maxWidth = `${Math.max(0, Math.min(rect.width, bounds.width - 16))}px`
        surface.style.maxHeight = ''
        const placed = placeFloatingSurface({
          anchor: rect,
          surface: surface.getBoundingClientRect(),
          bounds,
          direction: 'block',
          margin: 8,
          gap: 8,
        })
        surface.style.left = `${placed.left}px`
        surface.style.top = `${placed.top}px`
        surface.style.maxHeight = `${placed.maxHeight}px`
      }
      createEffect(on(() => host.viewport(), () => queueMicrotask(place)))
      onMount(() => {
        surface.showPopover()
        const observer = new ResizeObserver(place)
        observer.observe(surface)
        observer.observe(root!)
        if (host.boundary !== undefined) observer.observe(host.boundary)
        window.addEventListener('resize', place)
        window.addEventListener('scroll', place, true)
        place()
        onCleanup(() => {
          observer.disconnect()
          window.removeEventListener('resize', place)
          window.removeEventListener('scroll', place, true)
        })
      })
      return <aside ref={surface} popover="manual" class="app-tooltip">
        <ProductFieldError testId="widget-commit-error">{message.text}</ProductFieldError>
      </aside>
    }
    return <div ref={(el) => { root = el; queueMicrotask(align) }} class="widget-editor widget-editor-in-node" data-testid="widget-editor" data-editor-target="input" data-editor-mode="STRING" data-editor-surface="in-node" role="dialog" aria-label={message('widgetEditor.editTyped', { label: ed.label, type: stringKind.type })} use:productGeometry={{ left: `${anchor().x + snap().x}px`, top: `${anchor().y + snap().y}px`, width: `${anchor().width}px`, height: `${anchor().height}px`, '--canvas-radius': `${4 * scale()}px`, '--box-label': `${box.labelHeight * scale()}px`, '--box-padding': `${box.padding * scale()}px`, '--box-scrollbar-width': `${box.scrollbarWidth * scale()}px`, '--box-scrollbar-inset': `${box.scrollbarInset * scale()}px`, '--box-edge-left': `${(anchor().width - edge.width * scale()) / 2}px`, '--box-edge-top': `${anchor().height + ((ed.rowInsetY ?? 0) - edge.bottomOffset) * scale()}px`, '--box-edge-width': `${edge.width * scale()}px`, '--box-edge-height': `${edge.height * scale()}px`, '--box-edge-radius': `${edge.radius * scale()}px` }}>
      <div class="widget-editor-in-node-surface"><span ref={label} class="widget-editor-in-node-label" use:productGeometry={{ height: `${box.labelHeight * scale()}px`, '--dinkster-canvas-text-size': `${defaultTokens.fontSize * scale()}px`, 'padding-left': `${6 * scale()}px`, top: `${-lift().label}px` }}>{ed.label}</span>
        <ProductTextArea withoutResizeWrapper spellcheck={spellcheck()} aria-label={message('widgetEditor.edit', { label: ed.label })} aria-autocomplete="list" aria-controls={open() ? interaction.listboxId : undefined} aria-describedby={open() ? interaction.statusId : undefined} aria-expanded={open()} aria-activedescendant={interaction.activeOptionId(entries())} ref={(el) => { productGeometry(el, () => ({ '--dinkster-canvas-text-size': `${box.fontSize * scale()}px`, '--canvas-line-height': `${box.lineHeight * scale()}px`, '--canvas-text-padding': `${box.padding * scale() - lift().text}px ${(box.padding + box.scrollbarWidth + box.scrollbarInset) * scale()}px ${box.padding * scale() + lift().text}px ${box.textInset * scale()}px` })); field = el; completions.anchor(el); queueMicrotask(() => { shown = el.value; placeCaret(el) }) }} value={String(ed.initial ?? '')} onInput={(event) => completionHandlers.input(event as InputEvent & { currentTarget: TextControl })} onClick={(event) => requestCompletions(event.currentTarget, '')} onKeyUp={(event) => { if (entries().length === 0 && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) requestCompletions(event.currentTarget, '') }} onBlur={(event) => commit(event.currentTarget)} onKeyDown={multilineKeyDown} />
        {/* Text scrolled into the padding is hidden, as the canvas clips it. */}
        <span class="widget-editor-in-node-mask widget-editor-in-node-mask-top" />
        <span class="widget-editor-in-node-mask widget-editor-in-node-mask-bottom" />
        <ProductScrollbar target={() => field} />
        {/* The bar the canvas paints near the box's bottom edge, kept while editing. */}
        <Show when={ed.rowInsetY !== undefined}><span class="widget-editor-in-node-edge" /></Show>
        <Suggestions />
      </div>
      <Show when={props.commitError()}>{(error) => <CommitError text={error()} />}</Show>
    </div>
  }

  return <div ref={(el) => { popover = el; props.bindPopover(el) }} class="widget-editor floating-surface widget-editor-popover" data-testid="widget-editor" data-editor-target={ed.target.kind} data-editor-mode={ed.spec?.widgetType ?? 'raw'} data-editor-surface="popover" role="dialog" aria-label={message('widgetEditor.editTyped', { label: ed.label, type: ed.spec?.widgetType ?? JSON_WIDGET_TYPE })} use:productGeometry={props.popoverStyle}>
    <props.header type={ed.spec?.widgetType ?? JSON_WIDGET_TYPE} />
    <Show when={slider}>
      <ProductSlider ariaLabel={message('widgetEditor.slider', { label: ed.label })} value={Number.isFinite(Number(draft())) ? Number(draft()) : Number(ed.initial ?? 0)} min={Number(ed.spec!.options['min'])} max={Number(ed.spec!.options['max'])} step={Number(numericStepConstraints(ed.spec!).step)} onInput={(value) => { setError(undefined); const parsed = parse(String(value)); if (typeof parsed === 'number') setDraft(String(parsed)) }} />
    </Show>
    <ProductField controlId="widget-editor-value" label={message('widgetEditor.value')} layout="compact" message={error()} messageTestId="widget-editor-error" invalid={error() !== undefined}>
      <Show when={ed.multiline || list} fallback={<ProductTextInput id="widget-editor-value" spellcheck={false} aria-labelledby={fieldIds.label} aria-autocomplete={text ? 'list' : undefined} aria-controls={open() ? interaction.listboxId : undefined} aria-describedby={error() !== undefined ? fieldIds.message : open() ? interaction.statusId : undefined} aria-invalid={error() === undefined ? undefined : 'true'} aria-expanded={text ? open() : undefined} aria-activedescendant={text ? interaction.activeOptionId(entries()) : undefined} ref={(el) => { if (text) completions.anchor(el); queueMicrotask(() => { shown = el.value; el.focus(); if (numeric) el.select() }) }} value={draft()} placeholder={typeof ed.spec?.options['placeholder'] === 'string' ? ed.spec.options['placeholder'] : undefined} onInput={(event) => { setDraft(event.currentTarget.value); setError(undefined); if (text) completionHandlers.input(event as InputEvent & { currentTarget: TextControl }) }} onClick={(event) => { if (text) requestCompletions(event.currentTarget, '') }} onKeyUp={(event) => { if (text && entries().length === 0 && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) requestCompletions(event.currentTarget, '') }} onKeyDown={(event) => { if (text && completionKeyDown(event)) return; if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); commit(event.currentTarget) } }} />}>
        <ProductTextArea id="widget-editor-value" spellcheck={spellcheck()} aria-labelledby={fieldIds.label} aria-describedby={error() === undefined ? undefined : fieldIds.message} aria-invalid={error() === undefined ? undefined : 'true'} ref={(el) => queueMicrotask(() => { shown = el.value; el.focus() })} value={initialText} placeholder={typeof ed.spec?.options['placeholder'] === 'string' ? ed.spec.options['placeholder'] : undefined} onInput={() => setError(undefined)} onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) { event.preventDefault(); commit(event.currentTarget) } }} />
      </Show>
    </ProductField>
    <Suggestions />
    <div class="widget-editor-meta" data-testid="widget-editor-meta"><Show when={numeric}><dl class="widget-numeric-constraints" data-testid="widget-numeric-constraints" aria-label={message('widgetEditor.constraints')}><dt>{message('widgetEditor.minimum')}</dt><dd>{Number.isFinite(ed.spec!.options['min']) || isCanonicalUnsafeInteger(ed.spec!.options['min']) ? String(ed.spec!.options['min']) : message('widgetEditor.unbounded')}</dd><dt>{message('widgetEditor.maximum')}</dt><dd>{Number.isFinite(ed.spec!.options['max']) || isCanonicalUnsafeInteger(ed.spec!.options['max']) ? String(ed.spec!.options['max']) : message('widgetEditor.unbounded')}</dd><dt>{message('widgetEditor.step')}</dt><dd>{(Number.isFinite(ed.spec!.options['step']) && Number(ed.spec!.options['step']) > 0) || isCanonicalUnsafeInteger(ed.spec!.options['step']) ? String(ed.spec!.options['step']) : message('widgetEditor.defaultStep', { step: String(numericStepConstraints(ed.spec!).step) })}</dd></dl></Show><Show when={ed.multiline}><ProductShortcutText text={ed.spec ? message('widgetEditor.commitShortcut') : JSON_WIDGET_TYPE} /></Show></div>
    <ProductActionFooter><ProductButton size="compact" data-testid="widget-editor-cancel" onPointerDown={(event) => event.preventDefault()} onClick={props.close}><Icon icon={X} /> {message('common.cancel')}</ProductButton><ProductButton size="compact" variant="accent" data-testid="widget-editor-commit" onPointerDown={(event) => event.preventDefault()} onClick={(event) => { const field = event.currentTarget.closest('.widget-editor')?.querySelector<TextControl>('input, textarea'); if (field) commit(field) }}><Icon icon={Check} /> {message('widgetEditor.commit')}</ProductButton></ProductActionFooter>
    <ProductScrollbar inside />
  </div>
}

export const ScalarWidgetEditor: Component<WidgetEditorProps> = (props) => {
  if (props.ed.spec?.widgetType === intKind.type && props.ed.viewId === 'core.integerColor') {
    return <ColorWidgetEditor {...props} />
  }
  return <WidgetEditorController {...props} implementation={props.ed.inRow === undefined ? ScalarImplementation : InRowFieldImplementation} />
}
