/**
 * What a widget stores, for code that must treat the value without knowing
 * the widget: steps a number, offers the choices, finds the stored files.
 * Every such question asks `widgetValueOf`, never the widget type, so the
 * table below is the one place that says what each built-in widget stores
 * and which looks it offers.
 */

import type { WidgetDescriptorSpec, WidgetRepresentationsSpec, WidgetSpec } from './model.js'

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

/** One built-in widget type: what it stores and the looks a user can switch between. */
export interface BuiltInWidget {
  readonly stores: WidgetValue
  /**
   * The looks the user can switch between, worked out from the spec each time
   * it is asked, so a look that depends on worked-out limits follows them.
   */
  readonly representations?: (spec: WidgetSpec) => WidgetRepresentationsSpec | undefined
}

const stores = (value: WidgetValue): BuiltInWidget => ({ stores: value })

/** A whole number declared with `display: color` offers Color, its default, and Number. */
function integerLooks(spec: WidgetSpec): WidgetRepresentationsSpec | undefined {
  if (spec.options['display'] !== 'color') return undefined
  return {
    default: 'color',
    userSwitchable: true,
    representations: [
      { id: 'color', displayName: 'Color', widget: { ...spec } },
      { id: 'number', displayName: 'Number', widget: { ...spec, options: { ...spec.options, display: 'number' } } },
    ],
  }
}

/** A decimal with finite limits, declared or worked out, offers Number and Slider. */
function decimalLooks(spec: WidgetSpec): WidgetRepresentationsSpec | undefined {
  const { min, max } = spec.options
  const finiteMin = typeof min === 'number' && Number.isFinite(min)
  const finiteMax = typeof max === 'number' && Number.isFinite(max)
  // Worked-out limits can disappear without removing the declared choice.
  const workedRange = (spec.looked?.min !== undefined || spec.looked?.max !== undefined) &&
    (finiteMin || spec.looked?.min !== undefined) && (finiteMax || spec.looked?.max !== undefined)
  if (!workedRange && (!finiteMin || !finiteMax || max <= min || !Number.isFinite(max - min))) return undefined
  return {
    default: spec.options['display'] === 'slider' ? 'slider' : 'number',
    userSwitchable: true,
    representations: [
      { id: 'number', displayName: 'Number', widget: { ...spec, options: { ...spec.options, display: 'number' } } },
      { id: 'slider', displayName: 'Slider', widget: { ...spec, options: { ...spec.options, display: 'slider' } } },
    ],
  }
}

/** Text offers Single line and Multiline; `multiline` only picks the default. */
function textLooks(spec: WidgetSpec): WidgetRepresentationsSpec {
  const descriptor = (multiline: boolean): WidgetDescriptorSpec => ({
    ...spec,
    options: { ...spec.options, multiline },
  })
  return {
    default: spec.options['multiline'] === true ? 'multiline' : 'single-line',
    userSwitchable: true,
    representations: [
      { id: 'single-line', displayName: 'Single line', widget: descriptor(false) },
      { id: 'multiline', displayName: 'Multiline', widget: descriptor(true) },
    ],
  }
}

/**
 * Keyed by the widget types the schema decoder mints, so a new built-in type
 * is one row. A built-in widget kind registers only with an entry here. A
 * widget type with no entry, such as a pack's, stores 'none': only the widget
 * itself reads its value. Its own kind says which looks it offers.
 */
export const BUILT_IN_WIDGETS: ReadonlyMap<string, BuiltInWidget> = new Map<string, BuiltInWidget>([
  ['INT', { stores: 'integer', representations: integerLooks }],
  ['FLOAT', { stores: 'decimal', representations: decimalLooks }],
  ['COMBO', stores('choice')],
  ['MULTI_COMBO', stores('choices')],
  ['ASSET', stores('file')],
  ['AUDIO_RECORD', stores('file')],
  ['WEBCAM', stores('file')],
  ['PAINTER', stores('file')],
  ['STRING', { stores: 'text', representations: textLooks }],
  ['MARKDOWN', stores('text')],
  ['BOOLEAN', stores('toggle')],
  ['LIST', stores('list')],
  ['COLOR', stores('color')],
  ['SECRET', stores('none')],
  ['MOUNT', stores('none')],
  ['SAVE_TARGET', stores('none')],
  ['CURVE', stores('none')],
  ['COMPOSITOR', stores('none')],
  ['LOAD_3D', stores('none')],
  ['CROP', stores('none')],
  ['TRIM', stores('none')],
  ['SHAPE', stores('none')],
  ['REGIONS', stores('none')],
  ['BUTTON', stores('none')],
  ['BOUNDING_BOX', stores('none')],
  ['IMAGECOMPARE', stores('none')],
  ['VIDEO_FRAMES', stores('none')],
  ['CAMERA_ANGLE_VIEW', stores('none')],
])

export function widgetValueOf(widget: Pick<WidgetSpec, 'widgetType'> | undefined): WidgetValue {
  return widget === undefined ? 'none' : BUILT_IN_WIDGETS.get(widget.widgetType)?.stores ?? 'none'
}
