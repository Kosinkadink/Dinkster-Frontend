/**
 * WidgetKind / WidgetView / PreviewRenderer contracts v1.
 *
 * The split: WidgetKind owns SEMANTICS (value schema, validation, defaults);
 * WidgetView owns PRESENTATION (compact canvas drawing + declarative host UI).
 * One kind may have many views; views are user-switchable; the stored value
 * never changes shape when the view changes.
 *
 * Core widgets register through this exact public API - zero private hooks.
 */

import type { Diagnostic } from '../diagnostics.js'
import type { Json } from '../format/document.js'
import type { WidgetLooks, WidgetRepresentationsSpec, WidgetSpec } from '../schema/model.js'
import type { HostUiProviderV1 } from '../ui/contribution.js'

// ---------------------------------------------------------------------------
// Scoped services handed to widget/preview code (NO ambient fetch/DOM access)
// ---------------------------------------------------------------------------

/** The only network access widget/preview code gets. Same-origin, cached, deduped. */
export interface ScopedClient {
  query(route: string, params: Readonly<Record<string, Json>>): Promise<unknown>
  /** Resolve a media resource template to a streamable URL. */
  mediaUrl(route: string, params: Readonly<Record<string, string>>): string
}

export interface WidgetEnv {
  readonly client: ScopedClient
}

// ---------------------------------------------------------------------------
// WidgetKind (semantics)
// ---------------------------------------------------------------------------

export interface ValueSchema<V extends Json = Json> {
  /**
   * Version of the value shape, bumped when it changes. A stored value
   * records no version, so `migrate` is never told which shape it holds.
   */
  readonly version: number
  validate(value: unknown, spec?: WidgetSpec): value is V
  /**
   * A stored value `validate` refuses, in the shape the kind stores now, or
   * undefined to leave it as stored. The host offers every such value when a
   * document opens.
   */
  migrate?(value: Json): V | undefined
}

export interface WidgetKind<V extends Json = Json> {
  /** Matches widgetType from the node schema. Namespaced for packs ('vhs.timeline'). */
  readonly type: string
  readonly valueSchema: ValueSchema<V>
  defaultValue(spec: WidgetSpec): V
  validate(value: V, spec: WidgetSpec): readonly Diagnostic[]
  /** Default view chosen from schema hints (multiline, display: slider, ...). */
  defaultView(spec: WidgetSpec): string
  /**
   * An editor that writes its value as separate inputs (its `parts.writes`)
   * shows the value assembled from what each part holds, keyed by part name.
   * Undefined while the parts do not make a value.
   */
  fromParts?(parts: Readonly<Record<string, Json | undefined>>): Json | undefined
  /** Compatible looks offered when the schema has no explicit representation set. */
  representations?(spec: WidgetSpec): WidgetRepresentationsSpec | undefined
}

// ---------------------------------------------------------------------------
// WidgetView (presentation)
// ---------------------------------------------------------------------------

/** Renderer-neutral scene primitives; the real SceneBuilder lands with the renderer. */
export interface SceneBuilder {
  rect(x: number, y: number, w: number, h: number, style: Readonly<Record<string, unknown>>): void
  text(x: number, y: number, run: string, style: Readonly<Record<string, unknown>>): void
  hitRegion(x: number, y: number, w: number, h: number, action: string): void
}

export interface CompactState {
  readonly focused: boolean
  readonly connected: boolean
  readonly readonly: boolean
  readonly required?: boolean
  /** Content is truncated: view MUST render the truncation affordance. */
  readonly truncated?: boolean
  /**
   * What the host knows about this machine, keyed by widget kind, such as
   * the mounts a SAVE_TARGET row reads to name the mount a run would use.
   */
  readonly hostFacts?: Readonly<Record<string, Json>>
}

export interface EditorSizing {
  readonly preferred: { readonly width: number; readonly height: number }
  readonly min?: { readonly width: number; readonly height: number }
  readonly max?: { readonly width: number; readonly height: number }
  readonly resizable?: boolean
}

export interface WidgetView<V extends Json = Json> {
  readonly id: string
  /** Which WidgetKind this view presents. */
  readonly kind: string
  isCompatible(spec: WidgetSpec): boolean
  /** Height of the compact row(s), in row units. */
  measure(spec: WidgetSpec): { readonly rows: number }
  drawCompact(ctx: SceneBuilder, value: V, spec: WidgetSpec, state: CompactState): void
  /**
   * The whole value as plain text lines, for reading a row without opening
   * its editor: the summary first, then each item on its own line with its
   * position. An empty list means the row has no value of its own to read.
   * Without it the host writes the value as text.
   */
  readout?(value: V, spec: WidgetSpec): readonly string[]
  /** Declarative expanded editing rendered by the host. */
  readonly editorUi?: HostUiProviderV1
  editorSizing?(spec: WidgetSpec): EditorSizing
  /**
   * The row is edited through the host's file picker: a dialog over the
   * canvas that browses, uploads and imports stored files, and that a missing
   * file's fix opens. The picker reads from the spec `options.accept` (the
   * media types it takes), `kind` (the stored-file family, such as
   * `media/image` or `model/checkpoint`), `allowUpload` (whether a new file
   * may be uploaded), and `selection` and `place` when the value is a model
   * name or a folder.
   */
  readonly filePicker?: true
  /**
   * The host draws and edits the closed row as its number field: steppers,
   * dragging, and the value formatted from the spec's precision and unit.
   * The view stores a whole number or a decimal.
   */
  readonly numberField?: true
  /**
   * The closed row ends in the host's chevron, which the view draws with
   * the `comboChevron` role: the host keeps the end of the row clear for it
   * and keeps the name whole before cutting the value.
   */
  readonly chevron?: true
  /**
   * A click on the closed row stores the value this returns, in place,
   * instead of opening an editor: a switch flips.
   */
  clickValue?(value: V | undefined, spec: WidgetSpec): V
  /** A click on the closed row opens nothing: the widget is edited elsewhere. */
  readonly opensNoEditor?: true
}

// ---------------------------------------------------------------------------
// PreviewRenderer (execution preview channels)
// ---------------------------------------------------------------------------

export interface PreviewFrame {
  readonly channel: string
  readonly payload: Blob | ArrayBuffer | Readonly<Record<string, unknown>>
}

export interface PreviewRenderer {
  readonly id: string
  /** Optional host presentation for URL-backed previews. */
  readonly mediaKind?: 'image' | 'video' | 'audio' | 'model3d'
  /** Broad built-ins yield to matching non-fallback renderers. */
  readonly fallback?: boolean
  /** Channels this renderer accepts ('image/jpeg', 'vhs/video', ...). */
  canRender(channel: string): boolean
  /** Draw the compact in-node preview row. */
  drawCompact(ctx: SceneBuilder, frame: PreviewFrame, env: WidgetEnv): void
  /** Declarative expanded presentation rendered by the host. */
  readonly viewerUi?: HostUiProviderV1
}

// ---------------------------------------------------------------------------
// Registries (open to core and packs identically)
// ---------------------------------------------------------------------------

/** The looks a registry's widget kinds offer, for `widgetRepresentationsOf`. */
export function widgetLooksOf(registry: Pick<WidgetRegistry, 'kind'>): WidgetLooks {
  return (spec) => registry.kind(spec.widgetType)?.representations?.(spec)
}

export interface WidgetRegistry {
  /** Register; returns an unregister function (gating/multi-window need clean removal). */
  registerKind(kind: WidgetKind): () => void
  registerView(view: WidgetView): () => void
  registerEditor(widgetType: string, editor: unknown): () => void
  registerPreviewRenderer(r: PreviewRenderer): () => void
  kind(type: string): WidgetKind | undefined
  viewsFor(kindType: string): readonly WidgetView[]
  editorFor(widgetType: string): unknown
  previewRendererFor(channel: string): PreviewRenderer | undefined
}
