/**
 * What a widget stores, for code that must treat the value without knowing
 * the widget: steps a number, offers the choices, finds the stored files.
 * Every such question asks `widgetValueOf`, never the widget type, so the
 * table below is the one place that says what each built-in widget stores.
 */

import type { WidgetSpec } from './model.js'

export type WidgetValue =
  /** A whole number. */
  | 'integer'
  /** A number with a fraction. */
  | 'decimal'
  /** One of the spec's `options.options`. */
  | 'choice'
  /** Several of the spec's `options.options`, in stored order. */
  | 'choices'
  /** A stored file reference, a list of them, or a file name the engine resolves. */
  | 'file'
  /** Text the user writes. */
  | 'text'
  /** On or off. */
  | 'toggle'
  /** A list of the spec's `element` values. */
  | 'list'
  /** A color code. */
  | 'color'
  /** Anything else: only the widget itself reads it. */
  | 'none'

/**
 * Keyed by the widget types the schema decoder mints. A built-in widget kind
 * registers only with an entry here. A pack's widget type has no entry: when
 * a pack needs a value fact, its engine descriptor declares it, the decoder
 * copies it onto the spec, and `widgetValueOf` reads that first.
 */
export const BUILT_IN_WIDGET_VALUES: ReadonlyMap<string, WidgetValue> = new Map<string, WidgetValue>([
  ['INT', 'integer'],
  ['FLOAT', 'decimal'],
  ['COMBO', 'choice'],
  ['MULTI_COMBO', 'choices'],
  ['ASSET', 'file'],
  ['AUDIO_RECORD', 'file'],
  ['WEBCAM', 'file'],
  ['PAINTER', 'file'],
  ['STRING', 'text'],
  ['MARKDOWN', 'text'],
  ['BOOLEAN', 'toggle'],
  ['LIST', 'list'],
  ['COLOR', 'color'],
  ['SECRET', 'none'],
  ['MOUNT', 'none'],
  ['SAVE_TARGET', 'none'],
  ['CURVE', 'none'],
  ['COMPOSITOR', 'none'],
  ['LOAD_3D', 'none'],
  ['CROP', 'none'],
  ['TRIM', 'none'],
  ['SHAPE', 'none'],
  ['REGIONS', 'none'],
  ['BUTTON', 'none'],
  ['BOUNDING_BOX', 'none'],
  ['IMAGECOMPARE', 'none'],
  ['VIDEO_FRAMES', 'none'],
  ['CAMERA_ANGLE_VIEW', 'none'],
])

export function widgetValueOf(widget: Pick<WidgetSpec, 'widgetType'> | undefined): WidgetValue {
  return widget === undefined ? 'none' : BUILT_IN_WIDGET_VALUES.get(widget.widgetType) ?? 'none'
}
