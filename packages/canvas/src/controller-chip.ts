/** Geometry shared by widget painting and interaction for after-generate chips. */

import { formatWidgetValue, isNumberWidget, t as translate, type Json } from '@dinkster/core'
import type { LayoutRow } from './layout.js'
import { measureWidth } from './text-fit.js'
import { canvasPaintTokens, type DesignTokens, type RowGeometry } from './tokens.js'

/** Automatic numbers keep their readout before the name and edge controls. */
export function automaticNumberLayout(
  row: Extract<LayoutRow, { kind: 'widget' }>,
  value: Json | undefined,
  width: number,
  tokens: DesignTokens,
  ctx: CanvasRenderingContext2D,
): { readonly labelWidth: number; readonly stepperZone: number } | undefined {
  if (value !== undefined || row.automatic === undefined || row.kept !== undefined
    || !isNumberWidget(row.spec)
    || (row.viewId !== 'core.number' && row.viewId !== 'core.slider')) return undefined
  const paint = canvasPaintTokens.widget
  const marks = (row.readOnly ? paint.readOnlyMark.size + paint.readOnlyMark.gap : 0)
    + (row.subgraphMark === undefined ? 0 : paint.subgraphMark.size + paint.subgraphMark.gap)
  const label = marks + measureWidth(ctx, row.label) + paint.labelWidthPadding
  const dot = row.automatic.state === 'default' ? paint.automaticDot.radius * 2 + paint.automaticDot.gap : 0
  const mode = row.controllerMode !== undefined && tokens.widgetEditing === 'in-row'
    ? paint.modeIconLead + paint.modeIconSize + paint.modeIconGap : 0
  const readout = Math.ceil(measureWidth(ctx, formatWidgetValue(row.automatic.value, row.spec)))
    + measureWidth(ctx, translate('automaticField.auto')) + paint.valueWordGap + dot + mode + paint.textPadding * 2
  const labelFloor = Math.min(label, paint.minLabelWidth)
  const fieldRight = row.controllerMode !== undefined && tokens.widgetEditing !== 'in-row'
    ? controllerChipTextRight(width, tokens.rowHeight, tokens.rowGeometry) : undefined
  const stepperZone = labelFloor + readout <= (fieldRight ?? width - tokens.rowGeometry.stepperZone) - tokens.rowGeometry.stepperZone
    ? tokens.rowGeometry.stepperZone : 0
  const rightInset = stepperZone || tokens.rowGeometry.textEndInset
  return { labelWidth: Math.max(0, Math.min(label, (fieldRight ?? width - rightInset) - stepperZone - readout)), stepperZone }
}

/** Half-extent shared by the numeric and combo edge glyphs. */
export const EDGE_ACTION_GLYPH_HALF = canvasPaintTokens.controller.glyphHalf

/** Chip chrome is inset equally from the top and bottom of a widget row. */
export const CONTROLLER_CHIP_VERTICAL_INSET = canvasPaintTokens.controller.verticalInset

/** Gap between right-aligned widget value text and controller chip chrome. */
export const CONTROLLER_CHIP_TEXT_GAP = canvasPaintTokens.controller.textGap

/** Clearance between trailing controls; intentionally matches the text gap. */
export const TRAILING_ACTION_GAP = CONTROLLER_CHIP_TEXT_GAP

/** Row-local center for an action glyph in either edge zone. */
export function edgeActionCenterX(rowWidth: number, side: 'leading' | 'trailing', geometry: RowGeometry): number {
  return side === 'leading' ? geometry.stepperCenter : rowWidth - geometry.stepperCenter
}

/**
 * Controller rows keep a stable label/value split as the numeric value gains
 * digits. Wide rows reserve enough value space for a safe integer; narrow
 * rows preserve a readable label and clip the value at one deterministic
 * boundary instead of moving the controller on every write.
 */
export interface ControllerChipRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Normal right edge for numeric values, immediately left of their stepper. */
export function controllerChipTextRight(rowWidth: number, rowHeight: number, geometry: RowGeometry): number {
  return controllerChipRect(rowWidth, rowHeight, geometry).x - CONTROLLER_CHIP_TEXT_GAP
}

/** Stable text rails shared by ordinary and companion widget painters. */
export function widgetFieldBounds(
  rowWidth: number,
  rowHeight: number,
  numeric: boolean,
  controller: boolean,
  geometry: RowGeometry,
): { left: number; right: number } {
  return {
    left: numeric ? geometry.stepperZone : canvasPaintTokens.controller.fieldInset,
    right: controller
      ? controllerChipTextRight(rowWidth, rowHeight, geometry)
      : numeric ? rowWidth - geometry.stepperZone : rowWidth - canvasPaintTokens.controller.fieldInset,
  }
}

/** Row-local rectangle used for both painting and pointer hit testing. */
export function controllerChipRect(rowWidth: number, rowHeight: number, geometry: RowGeometry): ControllerChipRect {
  const size = Math.max(0, rowHeight - CONTROLLER_CHIP_VERTICAL_INSET * 2)
  return {
    x: Math.max(
      geometry.stepperZone,
      rowWidth - geometry.stepperZone - TRAILING_ACTION_GAP - size,
    ),
    y: CONTROLLER_CHIP_VERTICAL_INSET,
    width: size,
    height: size,
  }
}

/** Full rectangle containment after hitTest has selected the widget row. */
export function controllerChipContains(
  localX: number,
  localY: number,
  rowWidth: number,
  rowHeight: number,
  geometry: RowGeometry,
): boolean {
  const rect = controllerChipRect(rowWidth, rowHeight, geometry)
  return localX >= rect.x && localX <= rect.x + rect.width
    && localY >= rect.y && localY <= rect.y + rect.height
}
