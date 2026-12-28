/**
 * Expanded widget editors: anchored popovers and native product dialogs.
 *
 * The host owns what the editor cannot know: when to open/close (hit-testing,
 * scene changes,
 * hotkeys), the WidgetEditorState anchor it constructs from the hit, and
 * in-place BOOLEAN toggles (no overlay). Editor implementations own their
 * per-open state. The host mounts this under a KEYED Show, so a fresh
 * WidgetEditorState remounts the component - opening IS the reset.
 */

import { createMemo, createSignal, onCleanup, Show, type Component, type JSX } from 'solid-js'
import { ProductSearchTypeLabel, productGeometry } from '@dinkster/ui'
import type { LocalEditRequest } from './button-presses.js'
import {
  asNodeId,
  asPortId,
  buildRerouteIndex,
  canonicalTypeIdOf,
  portRefKey,
  semanticDesignTokens,
  type AutomaticState,
  type CommandInvocation,
  type CommandOutcome,
  type Diagnostic,
  type EditorSizing,
  type HostUiProviderV1,
  type Json,
  type LookedState,
  type LookedWidgetField,
  type MaterializeFrame,
  type OccurrencePlace,
  type SourceFilenameSpec,
  type TypeExpr,
  type WidgetParts,
  type WidgetSpec,
} from '@dinkster/core'
import { defaultTokens, typeColor, type DynamicEditOwner } from '@dinkster/canvas'
import { ProductResizeHandle, ProductScrollbar } from '@dinkster/ui'
import type { AppState, Tab } from './app-state.js'
import { isReadOnlyTab } from './editors.js'
import { RequestFailure } from '@dinkster/client'
import { failureMessage } from './request-failure.js'
import { ProductModalSurface as ModalSurface } from '@dinkster/ui'
import { ProductNotice } from './ProductForm.js'
import { placeFloatingSurface } from '@dinkster/core/floating-surface'
import { HostUiProviderHost } from './host-ui.js'
import type { RowRepresentation } from './editors/RowFocusOverlay.js'
import { useAppMessage } from './locale.js'
import { widgetInputValueCommand } from './widget-editor-command.js'
import { resolveTextCommit } from './widget-commit.js'
import {
  editorScreenAnchor,
} from './widget-editor-position.js'

export { parseNumericCommit, widgetCommitError, type NumericCommitResult } from './widget-commit.js'
export { withMaterializeFrames } from './widget-editor-command.js'

/** What a widget editor writes to: a node input, or a button press that asked for a value. */
export type EditorTarget =
  | {
      readonly kind: 'input'
      readonly nodeId: string
      /** node.values key (layout row's valueKey), NOT the elab view key. */
      readonly valueKey: string
      /** A Repeat frame pin's choice; `type` is one round's value type. */
      readonly repeatPin?: {
        readonly side: 'in' | 'out'
        readonly port: string
        readonly type?: TypeExpr
        readonly carryChoices?: readonly {
          readonly value: string
          readonly label: string
          readonly selected: boolean
          readonly invocation: CommandInvocation
        }[]
      }
      readonly repeatBinding?: true
      readonly generatePolicy?: true
      /** Ghost/min-fill widget: batch dynamic.materialize with the write. */
      readonly materialize?: readonly MaterializeFrame[]
      /** Derived occurrence values persist on this owner. */
      readonly familyOwner?: { readonly graphId: string; readonly nodeId: string; readonly valueKey?: string }
      /** Structural authored-menu state coordinate, separate from value ownership. */
      readonly optionsTarget?: {
        readonly construct: string
        readonly owner?: DynamicEditOwner
        readonly materialize?: readonly MaterializeFrame[]
      }
      /** DynamicCombo selector row: commit via dynamic.selectOption instead. */
      readonly selector?: {
        readonly construct: string
      }
      /**
       * The rows the widget's `writes` and `reads` name, as flattened value
       * keys of `nodeId`. A part missing here is absent; no editor reads a
       * row by a fixed name.
       */
      readonly parts?: WidgetParts
    }
  /**
   * A value a button press asks for (a Pick, an Ask row, a picker): the
   * editor hands it to the press instead of writing the document. Closing
   * without a value cancels it.
   */
  | {
      readonly kind: 'local'
      readonly commit: (value: Json) => void
      readonly cancel: () => void
      /** A Pick's lookup list that is not ready; Try again asks the lookup again. */
      readonly list?: LocalEditRequest['list']
    }

/**
 * The node row a widget part names: the row the widget writes or reads under
 * that part name. Undefined when the widget's mapping lacks the part, which
 * the editor treats as absent.
 */
/** The node an input editor writes, in the occurrence it was opened from. */
export function editorPlace(
  ed: WidgetEditorState,
  target: Extract<EditorTarget, { kind: 'input' }>,
): OccurrencePlace & { readonly nodeId: string } {
  return {
    graphId: target.familyOwner?.graphId ?? ed.graphId,
    instancePath: ed.instancePath ?? [],
    nodeId: target.familyOwner?.nodeId ?? target.nodeId,
  }
}

export function partRow(target: EditorTarget, part: string): string | undefined {
  const parts = target.kind === 'input' ? target.parts : undefined
  if (parts === undefined) return undefined
  return Object.hasOwn(parts.writes, part) ? parts.writes[part] : Object.hasOwn(parts.reads, part) ? parts.reads[part] : undefined
}

/**
 * A row's fields declared as a lookup, as they stand now: the widget with the
 * answers in use, and what the editor holds for each field. Reactive.
 */
export interface RowLookups {
  readonly current: () => {
    readonly spec: WidgetSpec
    readonly looked: Readonly<Partial<Record<LookedWidgetField, LookedState>>>
  } | undefined
  /** Refresh or Try again for one field: asks its call again. Nothing is stored. */
  readonly refresh: (field: LookedWidgetField) => void | Promise<void>
}

export interface WidgetEditorState {
  /**
   * Mutable on purpose: a workspace promotion replaces the Tab wrapper
   * (same id, new store) while an editor may be open, and the host rebinds
   * this field in place so its draft commits to the live store.
   * Replacing the whole state object instead would remount the keyed
   * editor and discard the draft.
   */
  tab: Tab
  readonly graphId: string
  readonly target: EditorTarget
  /** The same display label painted on the widget row. */
  readonly label: string
  /** Effective widget spec. Undefined = the raw JSON fallback editor. */
  readonly spec: WidgetSpec | undefined
  /** The row's declared lookups as the scene updates, in either editor presentation. */
  readonly lookups?: RowLookups
  /** Resolved row view, including a user-selected presentation override. */
  readonly viewId?: string
  /** The row's view is edited through the host's file picker (`WidgetView.filePicker`). */
  readonly filePicker?: true
  /** Row contract for raw fallback, or the anticipated contract of an options edit. */
  anchorSpec?: WidgetSpec
  /** A source-backed draft checks its own inputs rather than unrelated document revisions. */
  contentCurrent?: () => boolean
  /**
   * The input's declared schema TypeExpr (widget rows carry it; value
   * sources declare none). ASSET editors gate multi-select on it per the
   * typed-assets pin (5): list-outer declarations pick N descriptors.
   */
  readonly declaredType?: TypeExpr
  /** Execution binding for wire-22 source media inputs. */
  readonly sourceFilename?: SourceFilenameSpec
  /**
   * Atom type ids with a registered batch-merge provider, captured from
   * the owner backend's registry at open time (dinkster.mergeableTypes).
   * Gates the ASSET multi-select SCALAR MERGE arm (typed-assets pin (5)):
   * a scalar concrete T declaration picks N descriptors only when T is a
   * member. Absent = older backend, merge arm off.
   */
  readonly mergeableTypes?: readonly string[]
  readonly multiline: boolean
  /**
   * Set when the row is edited in its own row on the canvas instead of in a
   * card: the node look, the node's bottom edge in world coordinates (the
   * side part goes under the node when neither side has room), and the
   * input's tooltip for the side part.
   */
  readonly inRow?: {
    readonly look: 'original' | 'flat-title'
    readonly nodeTop: number
    readonly nodeBottom: number
    readonly nodeLeft?: number
    readonly nodeRight?: number
    readonly sideEdges?: { readonly left: boolean; readonly right: boolean }
    readonly help?: string
    /** Deeper record choices edit the root selection and have no default of their own. */
    readonly recordSelectionDepth?: number
    /** The mark shown before a promoted field's name on its node row. */
    readonly subgraphMark?: boolean
    /** The raw stored value when the field opened (null when none was stored). */
    readonly storedAtOpen: Json
    readonly optional?: true
    /** A seed's after-run mode. */
    readonly controllerMode?: 'fixed' | 'increment' | 'decrement' | 'randomize'
    /** The field's switchable looks and where its choice is kept, when it has two or more. */
    readonly representation?: RowRepresentation
    /**
     * A field that declares `automatic`: the value it has in use, or for a
     * fixed value, what it would work out to if emptied, read from the scene
     * as it is rebuilt. An empty field stores nothing, which makes the value
     * automatic.
     */
    readonly automatic?: () => AutomaticState
    /** Ask the current automatic lookup again without storing a value. */
    readonly retryAutomatic?: () => void | Promise<void>
    /** Where a click opened a text row, in client coordinates. */
    readonly caret?: { readonly x: number; readonly y: number }
    /** Draw the row while its editor shows a popover; false restores the in-row editor. */
    readonly handOff?: (popover?: boolean) => void
  }
  /** Where a click opened a text box, in client coordinates. */
  readonly caret?: { readonly x: number; readonly y: number }
  /** How far a text box's row extends above and below `rect`, in world units; its bar sits near the row's bottom. */
  readonly rowInsetY?: number
  readonly textScroll?: { readonly top: number; set(top: number): void } | undefined
  /** Editor anchor rect in canvas world coordinates. */
  readonly rect: { x: number; y: number; width: number; height: number }
  readonly initial: Json | undefined
  /** A clipboard image the asset picker starts uploading when it opens. */
  readonly stagedFile?: File
  /** A known-missing stored ref must not issue an initial preview byte read. */
  readonly missingAssetDigest?: string
  /** The occurrence that holds the edited value; the root graph's when absent. */
  readonly instancePath?: readonly string[]
  /** Host-decoded declarative editor supplied by the resolved WidgetView. */
  readonly hostUi?: {
    readonly provider: HostUiProviderV1
    readonly data: Json
    readonly sizing?: EditorSizing
  }
}

export interface WidgetEditorProps {
  app: AppState
  /** An exposed host may store an editor's writes as private card overrides. */
  dispatchEdit?: (invocation: CommandInvocation, reportFailure?: (diagnostics: readonly Diagnostic[]) => void) => CommandOutcome | Promise<CommandOutcome>
  /** Visible host region that floating child surfaces must not leave. */
  boundary?: HTMLElement
  /** Plain value: the host's keyed Show remounts this component per open. */
  ed: WidgetEditorState
  /** Main canvas viewport, sampled once to place a newly opened popover. */
  viewport: () => { x: number; y: number; scale: number }
  /** Display-only draft; undefined retracts it without changing the document. */
  previewValue?: (value: Json | undefined) => void
  /** Puts the keyboard on a row of the node with nothing open, as after Enter. */
  focusRow?: (from: { readonly nodeId: string; readonly valueKey: string }) => void
  /** Opens the next (1) or previous (-1) row of the same node that Tab stops on. */
  moveRow?: (from: { readonly nodeId: string; readonly valueKey: string }, direction: 1 | -1) => void
  /**
   * Registers the synchronous commit-or-close path for an outside press. A
   * handler that returns false keeps the editor open and stops the press.
   */
  bindClickAway?: (handler: (() => unknown) | undefined) => void
  /** Lets the canvas activate an exposed ASSET row after this modal closes. */
  onAssetBackdropPointerDown?: (event: PointerEvent) => void
  /** Transfers a chosen file to work owned by the host, independent of this chooser. */
  onAssetFileImport?: (file: File) => void
  onClose: () => void
}

export interface WidgetEditorImplementationProps {
  bindPopover: (el: HTMLDivElement) => void
  close: () => void
  commitValue: (value: Json, closeOnAccept?: boolean) => Promise<boolean>
  commitCommand: (invocation: CommandInvocation, closeOnAccept?: boolean) => Promise<boolean>
  commitPending: () => boolean
  commitError: () => string | undefined
  editor: WidgetEditorProps
  header: Component<{ type?: string; label?: string }>
  popoverStyle: JSX.CSSProperties
}

export interface WidgetEditorModalConfiguration {
  title?: string
  displayType?: string
  help: JSX.Element
  dismissBlocked?: () => boolean
  onRequestClose?: (close: () => void) => void
  type: string
}

/** Settle the draft before changing only the row's representation. */
export function chooseRowRepresentation(host: WidgetEditorProps, representation: RowRepresentation, id: string, commit: () => Promise<boolean>): void {
  if (id === representation.selected) return
  void commit().then((closed) => {
    if (!closed) return
    void host.app.dispatchTo(host.ed.tab, { command: 'view.setWidgetRepresentation', params: {
      graphId: representation.graphId,
      nodeId: representation.nodeId,
      inputId: representation.inputId,
      representation: id,
    } })
  })
}

/** Rebase a text edit onto the current stored value before sending its splice. */
export function commitEditorText(props: WidgetEditorImplementationProps, value: string): Promise<boolean> {
  const ed = props.editor.ed
  if (ed.target.kind === 'input') {
    const graphId = ed.target.familyOwner?.graphId ?? ed.graphId
    const nodeId = ed.target.familyOwner?.nodeId ?? ed.target.nodeId
    const inputId = ed.target.familyOwner?.valueKey ?? ed.target.valueKey
    const current = ed.tab.store.doc.graphs[graphId]?.nodes[nodeId]?.values[inputId]
    const resolution = resolveTextCommit(ed.initial, value, current)
    if (resolution.kind === 'none') { props.close(); return Promise.resolve(true) }
    if (resolution.kind === 'splice') {
      return props.commitCommand({ command: 'text.splice', params: { graphId, nodeId, inputId, ...resolution.splice } })
    }
  }
  return props.commitValue(value)
}

export interface WidgetEditorControllerProps extends WidgetEditorProps {
  implementation?: Component<WidgetEditorImplementationProps>
  modal?: WidgetEditorModalConfiguration
}

export function WidgetEditorController(props: WidgetEditorControllerProps) {
  const ed = props.ed
  const message = useAppMessage()
  const popoverAnchor = editorScreenAnchor(ed.rect, props.viewport())
  /** This editor was closed/superseded; late async results must not act. */
  let live = true
  onCleanup(() => { live = false })

  // Expanded controls are optional, anchored popovers. Keep them close to the
  // compact row without bringing back draggable/resizable card machinery.
  let popoverEl: HTMLDivElement | undefined
  let popoverResize: ResizeObserver | undefined
  const clampPopover = (): void => {
    const el = popoverEl
    const layer = el?.closest('.widget-popover-layer')
    if (!el || !layer) return
    const margin = semanticDesignTokens.space[4]
    const layerRect = layer.getBoundingClientRect()
    // A narrow shell can legitimately collapse the canvas stage to zero
    // while an editor is open. In that case, keep the editor discoverable in
    // the browser viewport instead of leaving it clipped by the empty stage.
    const useViewport = layer.clientWidth <= margin * 2 || layer.clientHeight <= margin * 2
    const bounds = {
      left: 0,
      top: 0,
      right: useViewport ? window.innerWidth : layer.clientWidth,
      bottom: useViewport ? window.innerHeight : layer.clientHeight,
    }
    const anchorLeft = popoverAnchor.x + (useViewport ? layerRect.left : 0)
    const anchorTop = popoverAnchor.y + (useViewport ? layerRect.top : 0)
    const placement = placeFloatingSurface({
      surface: { width: el.offsetWidth, height: el.offsetHeight },
      anchor: {
        left: anchorLeft,
        top: anchorTop,
        right: anchorLeft + popoverAnchor.width,
        bottom: anchorTop + popoverAnchor.height,
      },
      bounds,
      direction: 'block',
      margin,
      gap: 0,
    })
    el.style.position = useViewport ? 'fixed' : ''
    el.style.maxWidth = `${Math.min(placement.maxWidth, ed.hostUi?.sizing?.max?.width ?? Infinity)}px`
    el.style.maxHeight = `${Math.min(placement.maxHeight, ed.hostUi?.sizing?.max?.height ?? Infinity)}px`
    el.style.left = `${placement.left}px`
    el.style.top = `${placement.top}px`
  }
  const bindPopover = (el: HTMLDivElement): void => {
    popoverResize?.disconnect()
    popoverEl = el
    window.addEventListener('resize', clampPopover)
    if (typeof ResizeObserver !== 'undefined') {
      popoverResize = new ResizeObserver(clampPopover)
      popoverResize.observe(el)
    }
    queueMicrotask(() => {
      clampPopover()
      const layer = el.closest('.widget-popover-layer')
      if (layer) popoverResize?.observe(layer)
    })
  }
  onCleanup(() => {
    popoverResize?.disconnect()
    window.removeEventListener('resize', clampPopover)
  })

  // An editor that writes another row of its node never writes through that row's wire.
  const wiredWrite = ((): string | undefined => {
    const target = ed.target
    if (target.kind !== 'input' || target.familyOwner !== undefined || target.parts === undefined) return undefined
    if (!Object.values(target.parts.writes).includes(target.valueKey)) return undefined
    const graph = ed.tab.store.doc.graphs[ed.graphId]
    if (graph === undefined) return undefined
    const index = buildRerouteIndex(graph)
    const key = portRefKey({ node: asNodeId(target.nodeId), port: asPortId(target.valueKey) })
    return index.inputDriverOf.has(key) || index.netSourceOf.has(key) ? target.valueKey : undefined
  })()
  const close = (): void => { live = false; props.onClose() }
  const [commitPending, setCommitPending] = createSignal(false)
  const [commitError, setCommitError] = createSignal<string>()
  const commitCommand = async (invocation: CommandInvocation, closeOnAccept = true): Promise<boolean> => {
    if (!live || commitPending() || isReadOnlyTab(ed.tab)) return false
    const store = ed.tab.store
    const params = invocation.params
    const value = params !== null && typeof params === 'object' && !Array.isArray(params)
      ? invocation.command === 'dynamic.selectOption' && 'option' in params ? params.option
        : invocation.command === 'node.setValue' && 'value' in params ? params.value : undefined
      : undefined
    const refused = () => ['string', 'number', 'boolean'].includes(typeof value)
      ? message('widgetEditor.changeRefused', { field: ed.label, value: String(value) }) : message('workflow.editRefused')
    const focused = document.activeElement instanceof HTMLElement && document.activeElement.closest('.widget-commit-content')
      ? document.activeElement : undefined
    setCommitPending(true)
    setCommitError(undefined)
    try {
      const outcome = await (props.dispatchEdit?.(invocation, () => undefined) ?? props.app.dispatchEditTo(ed.tab, invocation))
      if (props.dispatchEdit === undefined && (!live || ed.tab.store !== store)) return false
      if (!outcome.ok) {
        if (outcome.diagnostics.length === 0) return false
        const failure = outcome.diagnostics[0]!
        const refusal = failure.code === 'command.edit.refused' ? refused() : failure.message
        if (live && ed.tab.store === store) setCommitError(refusal)
        else props.app.editFailure.set({ tabId: ed.tab.id, message: refusal })
        return false
      }
      if (!live || ed.tab.store !== store) return false
      if (closeOnAccept) close()
      return true
    } catch (reason) {
      const refusal = reason instanceof RequestFailure ? failureMessage(reason) : refused()
      if (live && ed.tab.store === store) setCommitError(refusal)
      else if (props.dispatchEdit !== undefined) props.app.editFailure.set({ tabId: ed.tab.id, message: refusal })
      return false
    } finally {
      if (live) {
        setCommitPending(false)
        // Inert clears focus while saving; restore it only if no other control took it.
        if (focused?.isConnected && document.activeElement === document.body) focused.focus()
        if (commitError() && popoverEl) popoverEl.scrollTop = 0
      }
    }
  }

  /** All expanded editors converge on the same undoable document command. */
  const commitEditorValue = (value: Json, closeOnAccept = true): Promise<boolean> => {
    // Chrome fires blur when a focused field is detached, so an Escape-close
    // (or any unmount) would otherwise re-enter here and commit the discarded
    // text. Closed editors never commit.
    if (!live) return Promise.resolve(false)
    if (ed.target.kind === 'local') {
      ed.target.commit(value)
      if (closeOnAccept) close()
      return Promise.resolve(true)
    }
    if (wiredWrite !== undefined) {
      setCommitError(message('widgetEditor.writeWired', { row: wiredWrite }))
      return Promise.resolve(false)
    }
    return commitCommand(widgetInputValueCommand(ed.graphId, ed.target, value), closeOnAccept)
  }

  const clickAway = (): void => {
    if (!live) return
    if (ed.hostUi !== undefined) {
      close()
      return
    }
    close()
  }

  if (props.implementation === undefined) props.bindClickAway?.(clickAway)
  onCleanup(() => {
    if (props.implementation === undefined) props.bindClickAway?.(undefined)
  })

  const pillBackground = typeColor(defaultTokens, ed.declaredType === undefined
    ? ed.spec?.widgetType ?? 'JSON'
    : canonicalTypeIdOf(ed.declaredType) ?? ed.spec?.widgetType ?? 'JSON')
  const EditorHeader = (headerProps: { type?: string; label?: string }) => {
    return (
      <>
      <header class="widget-editor-header" data-testid="widget-editor-header">
        <span data-testid="widget-editor-label">{headerProps.label ?? ed.label}</span>
        <Show when={headerProps.type}>
          <span class="widget-editor-header-actions">
            <span class="widget-editor-type" data-testid="widget-editor-type"><ProductSearchTypeLabel label={headerProps.type} direction="takes" color={pillBackground} /></span>
          </span>
        </Show>
      </header>
      <Show when={wiredWrite}>{(row) => <ProductNotice tone="info" testId="widget-write-wired">{message('widgetEditor.writeWired', { row: row() })}</ProductNotice>}</Show>
      <Show when={props.modal === undefined && commitError()}>{(error) => <ProductNotice tone="error" testId="widget-commit-error">{error()}</ProductNotice>}</Show>
      </>
    )
  }
  const modalType = props.modal?.type ?? ed.spec?.widgetType ?? 'JSON'
  const modalDisplayType = createMemo(() => props.modal?.displayType ?? modalType)
  const modalId = `widget-${modalType.toLowerCase().replaceAll('_', '-')}`
  const popoverStyle = {
    left: `${popoverAnchor.x}px`,
    top: `${popoverAnchor.y + popoverAnchor.height}px`,
  }
  const hostUiProblemsOwner = Symbol('widget-editor-host-ui')
  const hostUiPopoverStyle = () => {
    const sizing = ed.hostUi?.sizing
    if (sizing === undefined) return popoverStyle
    const width = Math.min(sizing.max?.width ?? Infinity, Math.max(sizing.min?.width ?? 0, sizing.preferred.width))
    const height = Math.min(sizing.max?.height ?? Infinity, Math.max(sizing.min?.height ?? 0, sizing.preferred.height))
    return {
      ...popoverStyle,
      width: `${width}px`,
      height: `${height}px`,
      'min-width': `${sizing.min?.width ?? 0}px`,
      'min-height': `${sizing.min?.height ?? 0}px`,
    }
  }
  const bindHostUiPopover = (el: HTMLDivElement): void => {
    bindPopover(el)
    queueMicrotask(() => {
      const target = el.querySelector<HTMLElement>('button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')
      ;(target ?? el).focus()
    })
  }
  const HostUiEditor = () => (
    <div
      ref={bindHostUiPopover}
      class="widget-editor floating-surface widget-editor-popover"
      data-testid="widget-editor"
      data-editor-target={ed.target.kind}
      data-editor-mode={ed.spec?.widgetType ?? 'raw'}
      data-editor-surface="popover"
      role="dialog"
      aria-label={message('widgetEditor.editTyped', { label: ed.label, type: modalDisplayType() })}
      tabIndex={-1}
      use:productGeometry={hostUiPopoverStyle()}
    >
      <EditorHeader type={ed.spec?.widgetType ?? 'JSON'} />
      <div class="widget-editor-host-ui-content" data-testid="widget-editor-host-ui">
        <HostUiProviderHost
          owner={hostUiProblemsOwner}
          provider={ed.hostUi!.provider}
          data={ed.hostUi!.data}
          surface="widget-editor"
          commands={props.app.commands}
          replaceProblems={(owner, diagnostics) => props.app.replaceProblems(owner, diagnostics)}
          errorText={message('widgetEditor.extensionUnavailable')}
        />
      </div>
      <ProductScrollbar />
      <Show when={ed.hostUi?.sizing?.resizable === true}>
        <ProductResizeHandle target={() => popoverEl!} label={message('common.resize', { label: ed.label })} />
      </Show>
      <ProductScrollbar inside />
    </div>
  )
  const EditorContent = () => props.implementation !== undefined ? (
    <props.implementation
      bindPopover={bindPopover}
      close={close}
      commitValue={commitEditorValue}
      commitCommand={commitCommand}
      commitPending={commitPending}
      commitError={commitError}
      editor={props}
      header={EditorHeader}
      popoverStyle={popoverStyle}
    />
  ) : null

  return (
    <Show
      when={ed.hostUi !== undefined}
      fallback={
        <Show
          when={props.modal !== undefined}
          fallback={
            <div
              class="palette-layer widget-popover-layer"
              data-testid="widget-popover-layer"
            >
              <div class="widget-commit-content" inert={commitPending()} aria-busy={commitPending()}><EditorContent /></div>
            </div>
          }
        >
          <ModalSurface
                title={props.modal?.title ?? message('widgetEditor.typedTitle', { label: ed.label, type: modalDisplayType() })}
                ariaLabel={props.modal?.title ?? message('widgetEditor.editTyped', { label: ed.label, type: modalDisplayType() })}
                {...(props.modal?.help ? { describedBy: 'widget-editor-description' } : {})}
                modalId={modalId}
                testId="widget-modal-surface"
                closeLabel={props.modal?.title === undefined
                  ? message('widgetEditor.closeTyped', { label: ed.label, type: modalDisplayType() })
                  : message('widgetEditor.closeNamed', { title: props.modal.title })}
                dismissBlocked={props.modal?.dismissBlocked?.() === true}
                onRequestClose={() => {
                  if (props.modal?.onRequestClose !== undefined) {
                    props.modal.onRequestClose(close)
                    return
                  }
                  close()
                }}
                {...(props.onAssetBackdropPointerDown !== undefined
                  ? { onBackdropPointerDown: props.onAssetBackdropPointerDown }
                  : {})}
              >
                <Show when={props.modal?.help}>
                  <p id="widget-editor-description" class="widget-modal-help">{props.modal?.help}</p>
                </Show>
                <Show when={commitError()}>{(error) => <ProductNotice tone="error" testId="widget-commit-error">{error()}</ProductNotice>}</Show>
                <div class="widget-commit-content" inert={commitPending()} aria-busy={commitPending()}><EditorContent /></div>
          </ModalSurface>
        </Show>
      }
    >
      <div class="palette-layer widget-popover-layer" data-testid="widget-popover-layer">
        <HostUiEditor />
      </div>
    </Show>
  )
}
