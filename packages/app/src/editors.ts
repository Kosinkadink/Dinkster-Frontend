/**
 * The editor registry makes the center region a set of projections over
 * shared document state. Editors mutate only by dispatching maintained
 * commands. A tab is conceptually
 * (document, editorKind); graph, app view, and image editors use the same
 * descriptor registry rather than shell JSX branches.
 *
 * Editors are NOT panels: panels (panels.ts) are shell chrome AROUND the
 * center region (docks/rails/bottom); editors own the center. The two
 * vocabularies stay separate on purpose.
 *
 * Extension packs register through the same public API as core, clearly
 * delineated by their descriptor - same discipline as PanelRegistry,
 * CommandRegistry, and the widget registry.
 */

import type { JSX } from 'solid-js'
import { createSignal, type EditorBinding, type Signal } from '@dinkster/core'
import type { Tab } from './app-state.js'

/**
 * A snapshot tab: a frozen copy of a run or a read-only Blueprint. It is not
 * the live tab of its lineage, keeps the backend and schemas it was opened
 * with, and is left out of persistence, workspace sync and name checks.
 */
export function isFrozenTab(tab: Tab | undefined): boolean {
  return tab !== undefined && (tab.execution !== undefined || tab.readOnlyDocument !== undefined)
}

/**
 * A tab whose document cannot change here: a snapshot, a shared tab whose
 * participant may only view it, or a shared tab waiting to rejoin its
 * session. Every edit is refused.
 */
export function isReadOnlyTab(tab: Tab | undefined): boolean {
  return isFrozenTab(tab) || sharedReadOnlyReason(tab) !== undefined
}

/** The message key saying why a shared tab refuses edits, or undefined when it does not. */
export function sharedReadOnlyReason(tab: Tab | undefined): 'collab.rejoinWaiting' | 'session.viewOnly' | undefined {
  if (tab?.awaitingRejoin === true) return 'collab.rejoinWaiting'
  if (tab?.viewOnly === true) return 'session.viewOnly'
  return undefined
}

/** The built-in node-graph editor kind. */
export const GRAPH_EDITOR_KIND = 'graph'

/**
 * The built-in form-style app view renders the
 * document's exposed parameters as public controls over the same substrate
 * as the graph editor.
 */
export const APP_EDITOR_KIND = 'app'

/** Built-in editor for one first-party GLSL Shader source input. */
export const GLSL_EDITOR_KIND = 'glsl'

/**
 * Binding an editor instance receives from its hosting split group. Without
 * one (pop-out windows, tests) an editor binds to the app's global active
 * tab and considers itself focused.
 */
export interface EditorHostContext {
  readonly minimapVisible?: () => boolean | undefined
  readonly setMinimapVisible?: (visible: boolean) => void
  /** The tab this instance renders: its group's active tab. Reactive. */
  readonly tabId: () => string
  /**
   * True while this instance's group is the focused group. Window-level
   * keyboard shortcuts and singleton publications (canvasBridge) must gate
   * on this so simultaneously visible editors never double-handle.
   */
  readonly focused: () => boolean
}

export interface EditorKindDescriptor {
  /** Stable kind id, e.g. 'graph'. Tabs reference editors by this id. */
  readonly id: string
  readonly title: string
  /** Backend schema roles that open this editor kind. */
  readonly roles?: readonly string[]
  /**
   * Renders the editor for one center-region group. Mounted once per kind
   * per group and kept alive across same-kind tab switches (the component
   * binds to the group's active tab through `host`, like CanvasHost), so
   * per-tab view state such as the canvas viewport survives switching.
   */
  readonly component: (host?: EditorHostContext) => JSX.Element
}

export interface EditorBindingContext {
  readonly editorRole?: string
  readonly nodeId?: string
  readonly widgetType?: string
  readonly valueType?: string
}

export class EditorBindingRegistry {
  private readonly bindings = new Map<string, EditorBinding>()
  readonly changed: Signal<number> = createSignal(0)

  register(binding: EditorBinding): () => void {
    if (this.bindings.has(binding.id)) throw new Error(`editor binding already registered: ${binding.id}`)
    this.bindings.set(binding.id, Object.freeze({ ...binding, match: Object.freeze({ ...binding.match }) }))
    this.changed.update((value) => value + 1)
    return () => {
      this.bindings.delete(binding.id)
      this.changed.update((value) => value + 1)
    }
  }

  resolve(
    context: EditorBindingContext,
    accepts: (binding: EditorBinding) => boolean = () => true,
  ): EditorBinding | undefined {
    return [...this.bindings.values()]
      .filter((binding) => accepts(binding) && Object.entries(binding.match).every(([key, value]) =>
        value === undefined || context[key as keyof EditorBindingContext] === value))
      .sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0) || left.id.localeCompare(right.id))[0]
  }

  all(): readonly EditorBinding[] {
    return [...this.bindings.values()]
      .sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0) || left.id.localeCompare(right.id))
  }
}

export class EditorRegistry {
  private readonly editors = new Map<string, EditorKindDescriptor>()
  private readonly editorKindsByRole = new Map<string, string>()
  /** Bumped on every register/unregister. */
  readonly changed: Signal<number> = createSignal(0)

  /** Register an editor kind; returns the unregister function. Duplicate ids refuse loudly. */
  register(desc: EditorKindDescriptor): () => void {
    if (this.editors.has(desc.id)) throw new Error(`editor kind already registered: ${desc.id}`)
    for (const role of desc.roles ?? []) {
      if (this.editorKindsByRole.has(role)) throw new Error(`editor role already registered: ${role}`)
    }
    this.editors.set(desc.id, desc)
    for (const role of desc.roles ?? []) this.editorKindsByRole.set(role, desc.id)
    this.changed.update((v) => v + 1)
    return () => {
      this.editors.delete(desc.id)
      for (const role of desc.roles ?? []) {
        if (this.editorKindsByRole.get(role) === desc.id) this.editorKindsByRole.delete(role)
      }
      this.changed.update((v) => v + 1)
    }
  }

  get(id: string): EditorKindDescriptor | undefined {
    return this.editors.get(id)
  }

  forRole(role: string): EditorKindDescriptor | undefined {
    const id = this.editorKindsByRole.get(role)
    return id === undefined ? undefined : this.editors.get(id)
  }

  kinds(): readonly EditorKindDescriptor[] {
    return [...this.editors.values()]
  }
}
