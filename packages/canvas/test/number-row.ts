import { isNumberWidget, type WidgetSpec, builtInWidgetLooks } from '@dinkster/core'
import { viewMeasure, type ViewMeasure, type WidgetMeasure } from '../src/layout.js'
import { floatNumberView, numberView } from '../../widgets/src/kinds.js'

/**
 * The view and rows the app gives a number spec: the real number view's own
 * measure, with the host presentation that view registers.
 */
export const numberMeasure = (spec: WidgetSpec): ViewMeasure =>
  viewMeasure(spec.widgetType === 'FLOAT' ? floatNumberView : numberView, spec)

/** The measured part of a widget row for a number spec, with the spec. */
export const numberRow = (spec: WidgetSpec): ViewMeasure & { readonly spec: WidgetSpec } => ({ ...numberMeasure(spec), spec })

/**
 * A widget measure that measures number specs as the app does and gives every
 * other spec `other`, a plain stub the host draws by its view id.
 */
export function measureNumbers(other: ViewMeasure = { viewId: 'core.number', rows: 1 }): WidgetMeasure {
  return Object.assign((spec: WidgetSpec) => isNumberWidget(spec) ? numberMeasure(spec) : other, { representations: builtInWidgetLooks })
}
