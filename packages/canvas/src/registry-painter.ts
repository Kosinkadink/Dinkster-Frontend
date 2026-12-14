/**
 * Registry-backed WidgetPainter: routes widget rows through WidgetView
 * drawCompact via a SceneBuilder -> Canvas2D adapter, falling back to the
 * default painter for unknown kinds/views.
 *
 * SceneBuilder coordinate convention: x/w are fractions of the row
 * content width (0..1); y/h are row units. Views stay resolution- and
 * layout-independent; the adapter owns pixels.
 */

import { formatReadOnlyWidgetValue, formatWidgetDisplayValue, formatWidgetValue, isNumberWidget, t as translate, type Json, type WidgetRegistry, type WidgetSpec, type WidgetView } from '@dinkster/core'
import { automaticNumberLayout, controllerChipRect, controllerChipTextRight, EDGE_ACTION_GLYPH_HALF, edgeActionCenterX, widgetFieldBounds } from './controller-chip.js'
import { widgetChromeRect } from './layout.js'
import { companionWords, defaultWidgetPainter, drawsPassedValueAsEditor, fitWidgetLabel, fitSummary, fitSummaryParts, rowSummary, summaryPartsWidth, paintSummaryParts, paintCompanionValue, INACTIVE_ROW_LABEL, PARKED_EDITOR_VIEWS, paintStaleValueStrikethrough, paintValueSwatch, type CompanionSummary, type SummaryFit, type WidgetPaintArgs, type WidgetPainter } from './renderer.js'
import type { DesignTokens } from './tokens.js'
import { fitText, measureWidth, paintCenteredText, rowLabelFloor, rowValueWidth, wrapText } from './text-fit.js'
import { canvasPaintTokens } from './tokens.js'
import { paintSeedModeIcon, paintToolboxIcon } from './icons.js'
import type { ToolboxButton } from './toolbox.js'
import { paintContainedImage, type PreviewRect } from './previews.js'

const paint = canvasPaintTokens.widget
const TEXT_PAD = paint.textPadding

function paintThumbnail(args: WidgetPaintArgs, image: CanvasImageSource, rect: PreviewRect, radius: number): void {
  if (args.paintThumbnail !== undefined) {
    args.paintThumbnail(image, rect, radius)
    return
  }
  const { ctx } = args
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(rect.x, rect.y, rect.width, rect.height, radius)
  ctx.clip()
  paintContainedImage(ctx, image, rect)
  ctx.restore()
}

const stringList = (value: unknown): readonly string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : undefined

/** A view's value text with what its style lets the painter do when it does not fit. */
function summaryFitOf(run: string, style: Readonly<Record<string, unknown>>): SummaryFit {
  const items = stringList(style['items'])
  const shorter = stringList(style['shorter'])
  return {
    text: run.split('\n')[0] ?? '',
    ...(items !== undefined ? { items } : {}),
    ...(typeof style['suffix'] === 'string' ? { suffix: style['suffix'] } : {}),
    ...(typeof style['count'] === 'string' ? { count: style['count'] } : {}),
    ...(shorter !== undefined ? { shorter } : {}),
  }
}

/** A row's value text, whether it is the row's empty-state message, and any color square before it. */
interface RowSummary extends CompanionSummary {
  readonly placeholder: boolean
  readonly labelFirst: boolean
  /** The value matters more than the row's name: the name gives way when both do not fit. */
  readonly valueFirst: boolean
}

/**
 * The value text a view draws for `value` on its own row, so a value passed
 * down a wire reads the same as a stored one. Undefined when the view draws
 * no value text or cannot draw this value.
 */
function compactSummary(view: WidgetView, value: Json, spec: WidgetSpec): RowSummary | undefined {
  let summary: RowSummary | undefined
  try {
    view.drawCompact({
      rect: () => {},
      text: (_x, _y, run, style) => {
        if (summary !== undefined || style['role'] !== 'widgetValue') return
        summary = {
          ...summaryFitOf(run, style),
          ...(view.id === 'core.asset' && style['placeholder'] !== true ? { fileNames: true } : {}),
          placeholder: style['placeholder'] === true,
          labelFirst: style['labelFirst'] === true || style['placeholder'] === true,
          valueFirst: style['valueFirst'] === true,
          ...(typeof style['swatch'] === 'string' ? { swatch: style['swatch'] } : {}),
        }
      },
      hitRegion: () => {},
    }, value, spec, { focused: false, connected: false, readonly: true })
  } catch {
    return undefined
  }
  return summary
}

/**
 * The whole text a closed row reads for `value`, unfitted, for a place with
 * room such as the side part's value lines. Null when the view names the
 * editor it opens rather than a value; undefined when it draws no value text
 * or cannot draw this value.
 */
export function widgetValueText(registry: WidgetRegistry, viewId: string, value: Json, spec: WidgetSpec): string | null | undefined {
  const view = registry.viewsFor(spec.widgetType).find((candidate) => candidate.id === viewId)
  if (view === undefined) return undefined
  if (isNumberWidget(spec) && viewId !== 'core.integerColor') {
    return formatReadOnlyWidgetValue(value, spec)
  }
  try {
    if (view.readout?.(value, spec).length === 0) return null
  } catch {
    return undefined
  }
  const summary = compactSummary(view, value, spec)
  return summary?.items?.join(', ') || summary?.text || undefined
}

/** Kind icon of each row that opens an editor, raised in the `raised-editors` look. */
const RAISED_ROW_ICONS: Readonly<Record<string, NonNullable<ToolboxButton['icon']>>> = {
  'core.audioRecord': 'mic',
  'core.webcam': 'camera',
  'core.load3d': 'box',
  'core.boundingBox': 'crop',
  'core.painter': 'palette',
  'core.imageCompare': 'columns-2',
  'core.videoFrames': 'film',
  'core.saveTarget': 'folder-output',
  'core.mount': 'folder-output',
  'core.crop': 'crop',
  'core.trim': 'film',
  'core.shape': 'shapes',
  'core.regions': 'crop',
  'core.list': 'list',
  'core.curve': 'spline',
  'core.secret': 'key-round',
  'core.cameraAngle': 'rotate-3d',
  'core.compositor': 'layers',
}

type WidgetRow = WidgetPaintArgs['row']

/** The icon a raised opener row shows before its name, if any. */
function openerIconOf(row: WidgetRow, tokens: DesignTokens): NonNullable<ToolboxButton['icon']> | undefined {
  if (row.viewId === 'core.asset') {
    if (row.spec.place === true) return 'folder-open'
    const accept = Array.isArray(row.spec.options['accept']) ? row.spec.options['accept'].filter((item): item is string => typeof item === 'string') : []
    const family = row.spec.kind?.startsWith('model/') === true ? 'model'
      : row.spec.kind?.startsWith('media/') === true ? row.spec.kind.slice('media/'.length)
      : accept.length > 0 && accept.every((item) => item.startsWith(`${accept[0]!.split('/', 1)[0]}/`)) ? accept[0]!.split('/', 1)[0]
      : undefined
    return family === 'image' || family === 'mask' ? 'image' : family === 'video' ? 'film'
      : family === 'audio' ? 'audio-lines' : family === 'model' || family === 'model3d' ? 'box' : 'file'
  }
  return tokens.widgetRowLook === 'raised-editors'
    ? PARKED_EDITOR_VIEWS.has(row.viewId) ? undefined : RAISED_ROW_ICONS[row.viewId]
    : row.viewId === 'core.color' || row.viewId === 'core.integerColor' ? 'palette'
      : undefined
}

const readOnlyReserve = (row: WidgetRow): number =>
  row.readOnly ? paint.readOnlyMark.size + paint.readOnlyMark.gap : 0

/** Space before the name for the lock and current boundary mark. */
const labelMarkReserve = (row: WidgetRow): number =>
  readOnlyReserve(row) + (row.subgraphMark === undefined ? 0 : paint.subgraphMark.size + paint.subgraphMark.gap)

/**
 * Row-local square of the cyan subgraph icon before the name of a field
 * shown on the subgraph node without a wire. Shared by painting and pointer
 * hit testing; `companion` is whether the row shows a value arriving by wire,
 * `numeric` whether it is a number row with steppers.
 */
export function subgraphMarkRect(
  row: WidgetRow,
  width: number,
  rowHeight: number,
  tokens: DesignTokens,
  companion: boolean,
  numeric: boolean,
  stepperZone = tokens.rowGeometry.stepperZone,
): { readonly x: number; readonly y: number; readonly size: number } {
  const geometry = tokens.rowGeometry
  const size = paint.subgraphMark.size
  const stepped = numeric && !row.readOnly
  // A wired text box keeps its name where it sits when typed into.
  if (companion && row.viewId !== 'core.text') {
    const field = widgetFieldBounds(width, rowHeight, numeric, row.controllerMode !== undefined, geometry)
    const left = row.readOnly && numeric ? 0 : row.viewId === 'core.asset' && openerIconOf(row, tokens) !== undefined ? paint.opener.iconReserve : field.left
    return { x: readOnlyReserve(row) + left + (stepped ? geometry.stepperLabelInset : paint.labelInset), y: (rowHeight - size) / 2, size }
  }
  const opener = openerIconOf(row, tokens)
  const multiline = row.viewId === 'core.text'
  const leftControl = multiline ? 0 : opener !== undefined ? paint.opener.iconReserve : stepped ? stepperZone : 0
  return {
    x: readOnlyReserve(row) + leftControl + (stepped && opener === undefined && stepperZone > 0 ? geometry.stepperLabelInset : paint.labelInset),
    y: multiline ? geometry.fieldInsetY + (tokens.multilineText.labelHeight - size) / 2 : (rowHeight - size) / 2,
    size,
  }
}

function paintLabelMarks(args: WidgetPaintArgs, companion: boolean, numeric: boolean, stepperZone = args.tokens.rowGeometry.stepperZone): void {
  const { ctx, row, x, y, width, rowHeight, tokens } = args
  const rect = subgraphMarkRect(row, width, rowHeight, tokens, companion, numeric, stepperZone)
  if (row.readOnly) {
    paintToolboxIcon(ctx, 'lock', x + rect.x - readOnlyReserve(row), y + rect.y, paint.readOnlyMark.size, tokens.colors.label)
  }
  if (row.subgraphMark === undefined) return
  const alpha = ctx.globalAlpha
  // The mark keeps its full color on a dimmed (driven) row.
  if (args.markAlpha !== undefined) ctx.globalAlpha = args.markAlpha
  paintToolboxIcon(ctx, 'subgraph', x + rect.x, y + rect.y, rect.size, tokens.colors.subgraphMark)
  ctx.globalAlpha = alpha
}

/** Measured ASCII ellipsis shared by every registry-backed compact view.
 * Cached: see text-fit.ts (memoized measure + binary-search truncation). */
export const ellipsize = fitText

function paintWidgetProblem(args: WidgetPaintArgs, severity: 'error' | 'warning'): void {
  const { ctx, row, x, y, width, rowHeight, tokens } = args
  if (row.unfolded) return
  const chrome = widgetChromeRect(x, y, width, row.height, tokens.rowGeometry.fieldInsetY)
  const color = severity === 'error' ? tokens.colors.error : tokens.colors.warningMark
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = paint.diagnosticStroke
  ctx.beginPath()
  ctx.roundRect(chrome.x, chrome.y, chrome.width, chrome.height, chrome.radius)
  ctx.stroke()
  if (row.viewId === 'core.secret') {
    ctx.restore()
    return
  }
  const size = paint.opener.iconSize
  const left = x + paint.opener.iconInset
  const top = y + rowHeight / 2 - size / 2
  ctx.fillStyle = tokens.colors.widgetRaised
  ctx.fillRect(left, top, size, size)
  paintToolboxIcon(ctx, 'triangle-alert', left, top, size, color)
  ctx.restore()
}

export function createRegistryPainter(registry: WidgetRegistry): WidgetPainter {
  const painter: WidgetPainter = (args) => {
    const { ctx, row, x, y, width, rowHeight, tokens } = args
    // A wired text box shows what arrives inside the box, where typed text
    // sits, in the wired-value style; other fields show it beside the name.
    const arriving = row.viewId === 'core.text' ? args.companion : undefined
    const arrivingWords = arriving === undefined ? undefined : companionWords(arriving)
    const value = arriving === undefined ? args.value : arrivingWords ?? arriving.value
    const view = registry.viewsFor(row.spec.widgetType).find((v) => v.id === row.viewId)
    const kind = registry.kind(row.spec.widgetType)
    if (!view || !kind) {
      defaultWidgetPainter(args)
      return
    }
    if (args.companion !== undefined && drawsPassedValueAsEditor(row, args.companion, tokens)) {
      // An editor shown in the node draws a value its wire brings before a run
      // as it draws what a run brought: its own view of that value, muted.
      const { companion, companionAlpha: _alpha, ...wired } = args
      painter({ ...wired, value: companion.value, editorSummary: args.editorSummary ?? { value: companion.value } })
      return
    }
    if (args.companion !== undefined && arriving === undefined) {
      // Companion (propagated) display bypasses the kind view entirely: one
      // shared read-only style for every widget kind, drawn over the shared
      // row chrome - never the view's interactive presentation.
      const chrome = widgetChromeRect(x, y, width, row.height, tokens.rowGeometry.fieldInsetY)
      const assetIcon = row.viewId === 'core.asset' ? openerIconOf(row, tokens) : undefined
      if (row.viewId !== 'core.compositor') {
        ctx.fillStyle = assetIcon === undefined ? tokens.colors.widgetBackground : tokens.colors.widgetRaised
        ctx.beginPath()
        ctx.roundRect(chrome.x, chrome.y, chrome.width, chrome.height, chrome.radius)
        ctx.fill()
        if (assetIcon !== undefined) {
          ctx.strokeStyle = tokens.colors.nodeIdleOutline
          ctx.lineWidth = paint.opener.stroke
          ctx.stroke()
          paintToolboxIcon(ctx, assetIcon, x + paint.opener.iconInset, y + rowHeight / 2 - paint.opener.iconSize / 2, paint.opener.iconSize, tokens.colors.value)
          paintToolboxIcon(ctx, 'chevron-right', x + width - paint.opener.trailingInset - paint.opener.iconSize,
            y + rowHeight / 2 - paint.opener.iconSize / 2, paint.opener.iconSize, tokens.colors.label)
        }
      }
      ctx.fillStyle = tokens.colors.label
      ctx.textAlign = 'left'
      const words = companionWords(args.companion)
      const numeric = isNumberWidget(row.spec) && row.viewId !== 'core.integerColor'
      const compact = words === undefined && tokens.widgetRowLook === 'raised-editors'
        ? compactSummary(view, args.companion.value, row.spec)
        : undefined
      const summary = compact === undefined ? undefined : {
        ...compact,
        ...(args.editorSummary?.text === undefined ? {} : { text: args.editorSummary.text }),
        ...(numeric ? { text: formatWidgetDisplayValue(args.companion.value, row.spec) } : {}),
        ...(!row.unfolded && args.editorSummary?.thumbnails !== undefined ? { thumbnails: args.editorSummary.thumbnails } : {}),
      }
      const field = assetIcon === undefined ? widgetFieldBounds(width, rowHeight, numeric, words === undefined && row.controllerMode !== undefined, tokens.rowGeometry)
        : { left: paint.opener.iconReserve, right: width - paint.opener.trailingReserve }
      const lead = labelMarkReserve(row)
      const valueLeft = paintCompanionValue(args, summary, field) ?? x + field.right
      const labelLeft = x + (row.readOnly && numeric ? 0 : field.left) + lead + (numeric && !row.readOnly ? tokens.rowGeometry.stepperLabelInset : paint.labelInset)
      ctx.fillStyle = tokens.colors.label
      ctx.textAlign = 'left'
      paintCenteredText(ctx, fitWidgetLabel(args, valueLeft - paint.labelValueGap - labelLeft), labelLeft, y + rowHeight / 2, tokens.fontSize)
      paintLabelMarks(args, true, numeric)
      if (args.editorSummary?.problem !== undefined) paintWidgetProblem(args, args.editorSummary.problem)
      return
    }
    // A field with nothing stored that declares automatic shows the value it
    // has in use, after the word "auto". A kept row shows its own word before
    // its value instead, and then no "auto".
    const automatic = value === undefined ? row.automatic : undefined
    const numeric = (row.spec.widgetType === 'INT' || row.spec.widgetType === 'FLOAT') && row.viewId !== 'core.integerColor'
    const unsetNumber = numeric && row.optional === true && row.spec.default === undefined
    const pairedAuto = numeric && row.spec.chain?.behavior === 'follow_picture' && (value ?? row.spec.default) === 0
    const knownAuto = pairedAuto && typeof row.spec.options['autoValue'] === 'number' ? row.spec.options['autoValue'] : undefined
    const resolved: Json = knownAuto !== undefined ? knownAuto : value !== undefined ? value : automatic !== undefined ? automatic.value
      : unsetNumber ? null : (kind.defaultValue(row.spec) as Json)
    if (!args.labelHidden && openerIconOf(row, tokens) !== undefined) {
      const summary = compactSummary(view, resolved, row.spec)
      const fieldWidth = width - paint.opener.iconReserve - paint.opener.trailingReserve
      if (summary?.valueFirst === true && paint.labelInset + measureWidth(ctx, row.label) + paint.labelValueGap
        + measureWidth(ctx, summary.text) + TEXT_PAD * 2 > fieldWidth) {
        painter({ ...args, labelHidden: true })
        return
      }
    }
    const rowAlpha = ctx.globalAlpha
    // An unset limit stays quiet even when there is no derived number to show.
    // A setting looked for upstream and not found is an ordinary empty field.
    if (unsetNumber && value === undefined && automatic === undefined && row.upstreamSetting !== true) ctx.globalAlpha *= paint.connectedOpacity
    // The same word as the open field's mark, in the current language.
    const valueWord = row.kept !== undefined ? INACTIVE_ROW_LABEL : knownAuto !== undefined ? formatWidgetValue(0, row.spec)
      : automatic !== undefined ? translate('automaticField.auto') : undefined
    const automaticDot = row.kept === undefined && automatic?.state === 'default' ? paint.automaticDot.radius * 2 + paint.automaticDot.gap : 0
    const wordReserve = valueWord === undefined ? 0 : measureWidth(ctx, valueWord) + paint.valueWordGap + automaticDot
    // Draw the shared row chrome (label) then let the view draw its content.
    const chrome = widgetChromeRect(x, y, width, row.height, tokens.rowGeometry.fieldInsetY)
    if (row.viewId !== 'core.compositor') {
      ctx.fillStyle = tokens.colors.widgetBackground
      ctx.beginPath()
      ctx.roundRect(chrome.x, chrome.y, chrome.width, chrome.height, chrome.radius)
      ctx.fill()
    }
    ctx.fillStyle = tokens.colors.label
    ctx.textAlign = 'left'
    const inRow = tokens.widgetEditing === 'in-row'
    // In-row editing draws a number's after-run mode as an icon before its value instead of the chip.
    const modeIcon = inRow && numeric && row.controllerMode !== undefined ? row.controllerMode : undefined
    const rowsRaisedForEditors = tokens.widgetRowLook === 'raised-editors'
    const openerIcon = openerIconOf(row, tokens)
    // Folded editors keep their header in place; pictures precede the value at the right.
    const sketchSize = Math.max(0, chrome.height - paint.curve.inset * 2)
    const sketch = rowsRaisedForEditors && row.viewId === 'core.curve' && !row.unfolded
      ? { y: chrome.y + paint.curve.inset, size: sketchSize }
      : undefined
    const nameY = y + rowHeight / 2
    // One chosen file shows its picture in place of the type icon and none
    // beside its name, so an empty field, or one whose picture is loading or
    // missing, keeps the icon. Several files keep a picture per name.
    const filePictures = row.viewId === 'core.asset' && !row.unfolded ? args.editorSummary?.thumbnails : undefined
    const oneFile = filePictures?.length === 1
    const ownPicture = oneFile ? filePictures[0] ?? undefined : undefined
    if (openerIcon !== undefined) {
      ctx.fillStyle = tokens.colors.widgetRaised
      ctx.strokeStyle = tokens.colors.nodeIdleOutline
      ctx.lineWidth = paint.opener.stroke
      ctx.beginPath()
      // Unfolded, the row is the header of one box with the editor's space:
      // the space draws the outline around both, so the row has none.
      ctx.roundRect(chrome.x + paint.opener.strokeInset, chrome.y + paint.opener.strokeInset,
        chrome.width - paint.opener.stroke, chrome.height - paint.opener.stroke,
        row.unfolded ? [chrome.radius, chrome.radius, 0, 0] : chrome.radius)
      ctx.fill()
      if (!row.unfolded) ctx.stroke()
      if (ownPicture !== undefined) {
        const { iconInset, iconSize } = paint.opener
        const top = Math.round(nameY - iconSize / 2)
        paintThumbnail(args, ownPicture, { x: x + iconInset, y: top, width: iconSize, height: iconSize }, paint.valueThumbnail.radius)
      } else {
        paintToolboxIcon(ctx, openerIcon, x + paint.opener.iconInset,
          nameY - paint.opener.iconSize / 2, paint.opener.iconSize, tokens.colors.value)
      }
      // Mount opens a list; other editors point down only while unfolded.
      if (!row.readOnly && !row.disabled) {
        paintToolboxIcon(ctx, row.unfolded || row.viewId === 'core.mount' ? 'chevron-down' : 'chevron-right', x + width - paint.opener.trailingInset - paint.opener.iconSize,
          (sketch === undefined ? y + rowHeight / 2 : chrome.y + chrome.height / 2) - paint.opener.iconSize / 2, paint.opener.iconSize, tokens.colors.label)
      }
    }
    const geometry = tokens.rowGeometry
    const automaticLayout = automaticNumberLayout(row, value, width, tokens, ctx)
    const stepperZone = automaticLayout?.stepperZone ?? geometry.stepperZone
    // The name sits as far from the opener icon as a row's mode icon from its label.
    const leftControl = openerIcon === undefined ? (numeric && !row.readOnly ? stepperZone : 0) : paint.opener.iconReserve
    const combo = (row.viewId === 'core.select' && row.spec.widgetType === 'COMBO')
      || (rowsRaisedForEditors && row.viewId === 'core.mount')
    const rightControl = openerIcon !== undefined ? paint.opener.trailingReserve : numeric && stepperZone > 0 ? stepperZone : combo ? geometry.stepperZone : geometry.textEndInset
    const lead = labelMarkReserve(row)
    const naturalLabelWidth = args.labelHidden ? 0 : lead + (row.recordSelection !== undefined && row.recordSelection.depth > 0
      ? paint.opener.iconSize : measureWidth(ctx, row.label)) + paint.labelWidthPadding
    const controller = row.controllerMode !== undefined && modeIcon === undefined
      ? controllerChipRect(width, rowHeight, geometry)
      : undefined
    const valueRight = controller === undefined ? width - rightControl : controllerChipTextRight(width, rowHeight, geometry)
    const fieldWidth = Math.max(0, valueRight - leftControl)
    const multiline = row.viewId === 'core.text'
    const multilineWordReserve = multiline && automatic !== undefined && row.kept === undefined ? wordReserve + paint.labelValueGap : 0
    const multilineLabelHeight = tokens.multilineText.labelHeight
    const multilineGutter = tokens.multilineText.scrollbarWidth + tokens.multilineText.scrollbarInset
    // The mode icon always shows; the label and value share the rest of the row.
    const modeIconSize = paint.modeIconSize
    const modeIconReserve = modeIcon === undefined ? 0 : paint.modeIconLead + modeIconSize + paint.modeIconGap
    // Numbers, file rows, empty editors and valueless openers keep their label whole
    // while it fits; the value takes what is left and is cut first.
    const labelFirst = numeric || combo || row.viewId === 'core.asset' || (args.editorSummary?.placeholder ?? (RAISED_ROW_ICONS[row.viewId] === undefined
      ? undefined
      : compactSummary(view, resolved, row.spec)?.labelFirst)) === true
    const nameInset = numeric && !row.readOnly && openerIcon === undefined && stepperZone > 0 ? geometry.stepperLabelInset : paint.labelInset
    const labelLeft = x + lead + leftControl + nameInset
    const nameWidth = args.labelHidden ? 0 : Math.ceil(measureWidth(ctx, row.label))
    const nameFloor = args.labelHidden ? 0 : rowLabelFloor(ctx, row.label)
    // Values use the row up to a three-letter name. The name then takes
    // the space left by the value as actually drawn, not its padded zone.
    const labelFloor = args.labelHidden ? 0 : lead + nameInset
      + nameFloor + paint.labelValueGap
    const labelWidth = multiline
      ? 0
      : labelFirst
        ? Math.min(naturalLabelWidth, Math.max(0, fieldWidth - modeIconReserve))
        : Math.min(naturalLabelWidth, labelFloor)
    let labelRight = x + valueRight - paint.labelValueGap
    const paintLabel = () => {
      if (args.labelHidden) return
      ctx.fillStyle = tokens.colors.label
      ctx.textAlign = 'left'
      if (row.recordSelection !== undefined && row.recordSelection.depth > 0) {
        paintToolboxIcon(ctx, 'arrow-right', x + paint.labelInset,
          nameY - paint.opener.iconSize / 2, paint.opener.iconSize, tokens.colors.label)
      }
      paintCenteredText(ctx,
        fitWidgetLabel(args, multiline ? width - lead - paint.labelClipPadding - multilineWordReserve : labelRight - labelLeft),
        x + lead + (multiline ? 0 : leftControl) + nameInset,
        multiline ? chrome.y + multilineLabelHeight / 2 : nameY,
        tokens.fontSize,
      )
      paintLabelMarks({ ...args, value: resolved }, false, numeric, stepperZone)
      if (multilineWordReserve > 0) {
        // A text box has no value beside its name, so its "auto" ends the name's line.
        const wordRight = x + width - paint.labelInset
        const wordY = chrome.y + multilineLabelHeight / 2
        ctx.textAlign = 'right'
        ctx.fillStyle = tokens.colors.label
        paintCenteredText(ctx, valueWord!, wordRight, wordY, tokens.fontSize)
        if (automaticDot > 0) {
          const radius = paint.automaticDot.radius
          ctx.fillStyle = tokens.colors.warningMark
          ctx.beginPath()
          ctx.arc(wordRight - measureWidth(ctx, valueWord!) - paint.automaticDot.gap - radius, wordY, radius, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.textAlign = 'left'
      }
    }
    const sliderMin = row.spec.options['min']
    const sliderMax = row.spec.options['max']
    const declaredSlider = numeric && row.spec.options['display'] === 'slider' &&
      typeof sliderMin === 'number' && Number.isFinite(sliderMin) &&
      typeof sliderMax === 'number' && Number.isFinite(sliderMax) && sliderMax > sliderMin
    if (multiline) paintLabel()
    const contentOffset = multiline ? 0 : labelWidth + leftControl
    const contentStart = x + contentOffset
    const contentWidth = multiline ? Math.max(0, width - multilineGutter) : Math.max(0, valueRight - contentOffset)
    const multilineHeight = tokens.multilineText.lineHeight
    const multilineTop = chrome.y + multilineLabelHeight
    const multilineBottom = chrome.y + chrome.height
    const multilinePadding = tokens.multilineText.padding
    const multilineTextInset = tokens.multilineText.textInset

    let sketchStyle: Readonly<Record<string, unknown>> | undefined
    let sketchLeft = x + valueRight
    let multilineExtraRows = 0
    let multilineVisualRows = 0
    const valueSquares: (() => void)[] = []
    view.drawCompact(
      {
        rect: (rx, ry, rw, rh, style) => {
          if (style['role'] === 'widgetBackground') return // chrome already drawn
          if (style['role'] === 'widgetProblem') {
            paintWidgetProblem(args, style['severity'] === 'error' ? 'error' : 'warning')
            return
          }
          if (style['role'] === 'numericRangeFill') {
            if (!declaredSlider || row.disabled) return
            const rawFraction = Number(style['fraction'])
            if (!Number.isFinite(rawFraction)) return
            const fraction = Math.max(0, Math.min(1, rawFraction))
            ctx.save()
            ctx.beginPath()
            ctx.roundRect(chrome.x, chrome.y, chrome.width, chrome.height, chrome.radius)
            ctx.clip()
            ctx.fillStyle = inRow ? tokens.colors.widgetRangeFillAccent : tokens.colors.widgetRangeFill
            ctx.fillRect(chrome.x, chrome.y, chrome.width * fraction, chrome.height)
            if (inRow && args.dragging === true) {
              // A bright edge marks the fill while the pointer holds it.
              ctx.fillStyle = tokens.colors.widgetAffordanceActive
              ctx.fillRect(chrome.x + chrome.width * fraction - paint.dragLineStroke, chrome.y, paint.dragLineStroke, chrome.height)
            }
            ctx.restore()
            return
          }
          if (style['role'] === 'toggleAffordance') {
            const checked = style['checked'] === true
            const trackX = contentStart + contentWidth - paint.toggle.trailingInset
            const trackY = y + rowHeight / 2 - paint.toggle.halfHeight
            ctx.fillStyle = checked && !row.disabled
              ? tokens.colors.widgetAffordanceActive
              : tokens.colors.widgetAffordance
            ctx.beginPath()
            ctx.roundRect(trackX, trackY, paint.toggle.width, paint.toggle.height, paint.toggle.radius)
            ctx.fill()
            ctx.fillStyle = tokens.colors.value
            ctx.beginPath()
            ctx.roundRect(
              trackX + (checked ? paint.toggle.checkedOffset : paint.toggle.thumbInset),
              trackY + paint.toggle.thumbInset,
              paint.toggle.thumbSize,
              paint.toggle.thumbSize,
              paint.toggle.thumbRadius,
            )
            ctx.fill()
            return
          }
          if (style['role'] === 'comboChevron') {
            if (row.readOnly || row.disabled || openerIcon !== undefined) return
            const center = x + edgeActionCenterX(width, 'trailing', geometry)
            const middle = y + rowHeight / 2
            ctx.save()
            ctx.strokeStyle = tokens.colors.widgetAffordance
            ctx.lineWidth = paint.chevron.stroke
            ctx.beginPath()
            ctx.moveTo(center - EDGE_ACTION_GLYPH_HALF, middle + paint.chevron.topOffset)
            ctx.lineTo(center, middle + paint.chevron.bottomOffset)
            ctx.lineTo(center + EDGE_ACTION_GLYPH_HALF, middle + paint.chevron.topOffset)
            ctx.stroke()
            ctx.restore()
            return
          }
          if (style['role'] === 'curveSketch') {
            sketchStyle = style
            return
          }
          if (style['role'] === 'curveSample') {
            // The unfolded curve is drawn large under its row, and the raised look folds it into its square.
            if (row.unfolded || rowsRaisedForEditors) return
            ctx.fillStyle = tokens.colors.widgetAffordanceActive
          }
          const unitHeight = multiline ? multilineHeight : rowHeight
          const rectTop = multiline
            ? multilineTop + multilinePadding + ry * unitHeight
            : y + ry * unitHeight + geometry.fieldInsetY
          const rectBottom = rectTop + rh * unitHeight - (multiline ? 0 : geometry.fieldInsetY * 2)
          const clipTop = Math.max(multiline ? multilineTop : y, rectTop)
          const clipBottom = Math.min(multiline ? multilineBottom - multilinePadding : y + row.height, rectBottom)
          if (clipBottom <= clipTop) return
          if (style['role'] !== 'curveSample') {
            // An empty or invalid color keeps a visible neutral square.
            ctx.fillStyle = tokens.colors.label
            ctx.fillStyle = String(style['fill'] ?? tokens.colors.widgetBackground)
          }
          const rectHeight = rh * unitHeight - (multiline ? 0 : geometry.fieldInsetY * 2)
          const rectWidth = style['fixedAspect'] === 'square' ? rectHeight : rw * contentWidth
          if (!multiline && style['fixedAspect'] === 'square') {
            const fill = ctx.fillStyle
            // Place a value's square beside its text, after the text is fitted.
            valueSquares.push(() => {
              const left = Math.max(contentStart + rx * contentWidth, labelRight - rectWidth)
              labelRight = Math.min(labelRight, left - paint.labelValueGap)
              ctx.fillStyle = fill
              ctx.fillRect(left, clipTop, rectWidth, clipBottom - clipTop)
            })
            return
          }
          const rectLeft = contentStart + rx * contentWidth
          if (!multiline && style['role'] !== 'curveSample' && rectTop < nameY + tokens.fontSize / 2
            && rectBottom > nameY - tokens.fontSize / 2) {
            labelRight = Math.min(labelRight, rectLeft - paint.labelValueGap)
          }
          ctx.save()
          ctx.beginPath()
          ctx.rect(rectLeft, clipTop, rectWidth, clipBottom - clipTop)
          ctx.clip()
          ctx.fillRect(rectLeft, rectTop, rectWidth, rectHeight)
          ctx.restore()
        },
        text: (tx, ty, viewRun, viewStyle) => {
          if (viewStyle['role'] === 'curveJoin') {
            // The interpolation sits under the name and stops before the picture.
            if (sketch === undefined) return
            const joinLeft = x + lead + leftControl + paint.labelInset
            ctx.fillStyle = tokens.colors.valueMark
            ctx.textAlign = 'left'
            paintCenteredText(ctx, ellipsize(ctx, viewRun, Math.max(0, sketchLeft - joinLeft - paint.labelValueGap)),
              joinLeft, nameY + (args.labelHidden ? 0 : paint.curve.lineStep), tokens.fontSize)
            return
          }
          const summary = viewStyle['role'] === 'widgetValue' ? args.editorSummary : undefined
          const run = summary?.text ?? viewRun
          const style = summary === undefined ? viewStyle : { ...viewStyle,
            ...(summary.text === undefined ? {} : { parts: undefined, shorter: undefined, items: undefined }),
            placeholder: summary.placeholder ?? (summary.text === undefined && viewStyle['placeholder'] === true),
          }
          ctx.fillStyle = tokens.colors.value
          const alignRight = style['align'] === 'right'
          ctx.textAlign = alignRight ? 'right' : 'left'
          const px = contentStart + tx * contentWidth
          const reserveLeft = Number(style['reserveLeft'] ?? 0)
          const reserveRight = Number(style['reserveRight'] ?? 0)
          const defaultWidth = alignRight ? (tx > 0 ? tx : 1) : 1 - tx
          const zoneWidth = Math.max(0, Number(style['width'] ?? defaultWidth) * contentWidth - reserveLeft - reserveRight)
          const zoneRight = alignRight ? px - reserveRight : px + reserveLeft + zoneWidth
          const availableWidth = Math.max(0, zoneWidth - TEXT_PAD * 2)
          if (!multiline) {
            const role = style['role']
            const valueFont = ctx.font
            const colorCode = row.viewId === 'core.color' || typeof style['swatch'] === 'string'
            if (colorCode && (role === undefined || role === 'widgetValue') && style['placeholder'] !== true) ctx.font = `${tokens.fontSize}px ${tokens.fontMono}`
            const marked = valueWord !== undefined && (role === undefined || role === 'widgetValue')
            const swatch = typeof style['swatch'] === 'string' && alignRight ? style['swatch'] : undefined
            const items = stringList(style['items'])
            // Unfolded, the editor shows the picture itself, so the row drops its small copy.
            const thumbnail = alignRight && !row.unfolded ? summary?.thumbnail : undefined
            const warning = summary === undefined && style['warning'] === true && role === 'widgetValue' && alignRight
            const markReserve = (modeIcon !== undefined && role === 'widgetValue' && alignRight ? modeIconReserve : 0)
              + (warning ? paint.opener.iconSize + paint.modeIconGap : 0)
              + (sketch !== undefined && role === 'widgetValue' ? sketch.size + paint.curve.gap : 0)
              + (swatch !== undefined ? paint.valueSwatch.size + paint.valueSwatch.gap : 0)
              + (thumbnail !== undefined ? paint.valueThumbnail.size + paint.valueThumbnail.gap : 0)
            const iconReserve = markReserve + (marked ? wordReserve : 0)
            const maxFitWidth = Math.max(0, availableWidth - iconReserve)
            const rowAvailable = maxFitWidth + (args.labelHidden ? 0 : Math.min(naturalLabelWidth, labelFloor) - lead - nameInset - paint.labelValueGap)
            const besideName = Math.max(0, rowAvailable - nameWidth)
            const line = run.split('\n')[0] ?? ''
            const fit = rowSummary(ctx, { ...summaryFitOf(run, style),
              ...(row.viewId === 'core.asset' && style['placeholder'] !== true ? { fileNames: true } : {}),
              ...(!row.unfolded && !oneFile && summary?.thumbnails !== undefined ? { thumbnails: summary.thumbnails } : {}),
            }, besideName)
            const fitWidth = labelFirst ? maxFitWidth
              : Math.min(maxFitWidth, rowValueWidth(ctx, row.label, fit.text, rowAvailable, nameWidth, nameFloor))
            const fitted = fitSummary(ctx, fit, fitWidth)
            const parts = alignRight && fit.thumbnails !== undefined
              ? fitSummaryParts(ctx, fit, fitWidth)
              : undefined
            // An empty text or opener cut to fewer than three letters
            // before its ellipsis is not drawn at all.
            const text = automaticLayout !== undefined && marked && fitted !== line ? ''
              : items === undefined && (style['placeholder'] === true || (labelFirst && row.viewId !== 'core.asset')) && fitted !== line
              && fitted.slice(0, -'...'.length).replace(/\s/g, '').length < 3 ? '' : fitted
            // A folded curve's count sits beside its square, in the middle of the row.
            const centered = sketch !== undefined && style['role'] === 'widgetValue'
            const sketchGap = centered && text.length === 0 ? 0 : paint.curve.gap
            const drawnReserve = iconReserve - (centered ? paint.curve.gap - sketchGap : 0)
            const lineTop = centered ? chrome.y : y + ty * rowHeight + geometry.fieldInsetY
            const lineBottom = centered ? chrome.y + chrome.height : y + (ty + 1) * rowHeight - geometry.fieldInsetY
            const clipTop = Math.max(y, lineTop)
            const clipBottom = Math.min(y + row.height, lineBottom)
            if (clipBottom > clipTop) {
              ctx.save()
              const placeholder = style['placeholder'] === true
              // A dragged plain number shows its moving value in the accent; a slider shows its fill instead.
              const draggedValue = inRow && args.dragging === true && !declaredSlider && role === 'widgetValue'
              // A shape pair keeps its known number bright; its "auto" label stays dim.
              const wholeRecord = row.recordSelection !== undefined && row.recordSelection.depth > 0 &&
                run === translate('canvas.record.wholeRecord')
              ctx.fillStyle = placeholder || wholeRecord ? tokens.colors.label : draggedValue ? tokens.colors.widgetAffordanceActive
                : warning ? tokens.colors.warningMark : (marked || pairedAuto) && knownAuto === undefined
                  ? tokens.colors.label : tokens.colors.value
              if (placeholder) ctx.font = `italic ${ctx.font}`
              ctx.beginPath()
              ctx.rect(alignRight ? zoneRight - zoneWidth : px + reserveLeft, clipTop, zoneWidth, clipBottom - clipTop)
              ctx.clip()
              const before = marked ? wordReserve : 0
              const drawnWidth = parts === undefined ? measureWidth(ctx, text) : summaryPartsWidth(ctx, parts)
              const textX = args.labelHidden && alignRight && sketch === undefined
                ? contentStart + TEXT_PAD + measureWidth(ctx, text)
                : alignRight ? zoneRight - TEXT_PAD
                  : Math.max(px + reserveLeft + TEXT_PAD + before,
                    Math.min(x + leftControl + naturalLabelWidth + TEXT_PAD + before, zoneRight - TEXT_PAD - drawnWidth))
              const textY = centered ? chrome.y + chrome.height / 2 : y + (ty + 0.5) * rowHeight
              const partsLeft = parts === undefined && alignRight
                ? paintValueParts(ctx, style['parts'], textX, textY, fitWidth, tokens,
                  args.labelHidden && sketch === undefined ? contentStart + TEXT_PAD : undefined) : undefined
              if ((centered || Math.abs(textY - nameY) < tokens.fontSize) && (text.length > 0 || iconReserve > 0 || drawnWidth > 0)) {
                labelRight = Math.min(labelRight, (alignRight ? (partsLeft ?? textX - drawnWidth) - drawnReserve : textX - before) - paint.labelValueGap)
              }
              if (parts !== undefined) paintSummaryParts(ctx, parts, textX, textY, tokens, args.paintThumbnail)
              else if (partsLeft === undefined) paintCenteredText(ctx, text, textX, textY, tokens.fontSize)
              if (centered && sketchStyle !== undefined) {
                sketchLeft = textX - measureWidth(ctx, text) - sketchGap - sketch.size
                paintCurveSketch(ctx, { ...sketch, x: sketchLeft }, sketchStyle, tokens)
              }
              if (modeIcon !== undefined && role === 'widgetValue' && alignRight) {
                // Marks about a value come before it, so values line up at the right.
                paintSeedModeIcon(ctx, modeIcon, textX - measureWidth(ctx, text) - paint.modeIconGap - modeIconSize,
                  textY - modeIconSize / 2, modeIconSize, tokens.colors.valueMark)
              }
              if (warning) {
                const size = paint.opener.iconSize
                paintToolboxIcon(ctx, 'triangle-alert', textX - drawnWidth - paint.modeIconGap - size,
                  textY - size / 2, size, tokens.colors.warningMark)
              }
              if (thumbnail !== undefined) {
                const { size, radius, gap } = paint.valueThumbnail
                const left = Math.round(textX - measureWidth(ctx, text) - gap - size)
                const top = Math.round(textY - size / 2)
                paintThumbnail(args, thumbnail, { x: left, y: top, width: size, height: size }, radius)
              }
              if (swatch !== undefined) {
                paintValueSwatch(ctx, swatch, textX - measureWidth(ctx, text) - paint.valueSwatch.gap - paint.valueSwatch.size,
                  textY - paint.valueSwatch.size / 2, tokens)
              }
              if (marked) {
                // Marks about a value come before it, so values line up at the right.
                const wordRight = alignRight ? textX - (parts === undefined ? measureWidth(ctx, text) : summaryPartsWidth(ctx, parts)) - markReserve - paint.valueWordGap : textX - paint.valueWordGap
                ctx.textAlign = 'right'
                ctx.fillStyle = tokens.colors.label
                const codeFont = ctx.font
                ctx.font = valueFont
                paintCenteredText(ctx, valueWord!, wordRight, textY, tokens.fontSize)
                if (automaticDot > 0) {
                  const radius = paint.automaticDot.radius
                  ctx.fillStyle = tokens.colors.warningMark
                  ctx.beginPath()
                  ctx.arc(wordRight - measureWidth(ctx, valueWord!) - paint.automaticDot.gap - radius, textY, radius, 0, Math.PI * 2)
                  ctx.fill()
                }
                ctx.font = codeFont
              }
              // A host's editor summary is what the editor shows, an arriving value included, so it is never struck.
              if (args.connected && summary === undefined && (role === undefined || role === 'widgetValue')) {
                paintStaleValueStrikethrough(ctx, text, textX, textY, alignRight ? 'right' : 'left', tokens.colors.value)
              }
              ctx.restore()
            }
            ctx.font = valueFont
            ctx.textAlign = 'left'
            return
          }
          const previousFont = ctx.font
          const previousAlpha = ctx.globalAlpha
          ctx.font = `${tokens.multilineText.fontSize}px ${tokens.fontFamily}`
          const placeholder = style['placeholder'] === true
          // The same colors as a wired value beside a field's name; words
          // saying no value arrives stay upright, as there.
          const unproven = arriving !== undefined &&
            (arriving.state === 'stale' || (arriving.state === undefined && arriving.stale === true))
          if (placeholder || arrivingWords !== undefined) {
            ctx.fillStyle = tokens.colors.label
            if (placeholder) ctx.font = `italic ${ctx.font}`
          } else if (arriving !== undefined) {
            ctx.fillStyle = unproven ? tokens.colors.companionUnproven : tokens.colors.companionValue
            ctx.font = `italic ${ctx.font}`
            ctx.globalAlpha = args.companionAlpha ?? previousAlpha
          }
          const multilineAvailableWidth = Math.max(0, zoneWidth - multilineTextInset - multilinePadding)
          const texts = wrapText(ctx, run, multilineAvailableWidth)
          const firstVisualRow = ty + multilineExtraRows
          multilineExtraRows += texts.length - 1
          multilineVisualRows = Math.max(multilineVisualRows, firstVisualRow + texts.length)
          for (const [index, text] of texts.entries()) {
            const visualRow = firstVisualRow + index
            const lineTop = multilineTop + multilinePadding + visualRow * multilineHeight
            const lineBottom = lineTop + multilineHeight
            const clipTop = Math.max(multilineTop + multilinePadding, lineTop)
            const clipBottom = Math.min(multilineBottom - multilinePadding, lineBottom)
            if (clipBottom <= clipTop) continue
            ctx.save()
            ctx.beginPath()
            ctx.rect(alignRight ? zoneRight - zoneWidth : px + reserveLeft, clipTop, zoneWidth, clipBottom - clipTop)
            ctx.clip()
            const textX = alignRight ? zoneRight - multilinePadding : px + reserveLeft + multilineTextInset
            const textY = lineTop + multilineHeight / 2
            ctx.fillText(text, textX, textY)
            const role = style['role']
            if (unproven && text.length > 0) {
              ctx.strokeStyle = ctx.fillStyle
              ctx.lineWidth = paint.companion.stroke
              ctx.setLineDash([...canvasPaintTokens.dash.companionUnderline])
              ctx.beginPath()
              ctx.moveTo(textX, textY + paint.companion.underlineOffset)
              ctx.lineTo(textX + measureWidth(ctx, text), textY + paint.companion.underlineOffset)
              ctx.stroke()
            } else if (args.connected && arriving === undefined && (role === undefined || role === 'widgetValue')) {
              paintStaleValueStrikethrough(ctx, text, textX, textY, alignRight ? 'right' : 'left', tokens.colors.value)
            }
            ctx.restore()
          }
          ctx.font = previousFont
          ctx.globalAlpha = previousAlpha
          ctx.textAlign = 'left'
        },
        hitRegion: () => {
        },
      },
      resolved,
      row.spec,
      { focused: false, connected: args.connected, readonly: true, required: row.optional !== true,
        ...(args.facts === undefined ? {} : { hostFacts: args.facts }) },
    )
    for (const square of valueSquares) square()
    if (args.editorSummary?.problem !== undefined) paintWidgetProblem(args, args.editorSummary.problem)
    if (!multiline) paintLabel()
    const visibleHeight = Math.max(0, multilineBottom - multilineTop - multilinePadding * 2)
    const contentHeight = multilineVisualRows * multilineHeight
    // Text that does not fit shows Dinkster's scrollbar at rest, as the open box
    // draws it: no track, a thumb 1 unit clear of each side of the gutter, at
    // least as long as the shared bar's; the box never grows to fit.
    if (multiline && contentHeight > visibleHeight) {
      const gutter = tokens.multilineText.scrollbarWidth + tokens.multilineText.scrollbarInset
      const trackHeight = Math.max(0, multilineBottom - multilineTop)
      const thumbHeight = Math.min(
        trackHeight,
        Math.max(paint.scrollbarMinThumb, trackHeight * trackHeight / (contentHeight + multilinePadding * 2)),
      )
      const thumbWidth = gutter - 2
      ctx.fillStyle = tokens.colors.scrollbarThumb
      ctx.beginPath()
      ctx.roundRect(x + width - gutter + 1, multilineTop + 1, thumbWidth, thumbHeight - 2, thumbWidth / 2)
      ctx.fill()
    }
    ctx.globalAlpha = rowAlpha
  }
  return painter
}

/**
 * A folded curve's square: the unfolded plot in small, with its frame, the
 * "no change" diagonal, the curve (held ends muted) and its points.
 */
function paintCurveSketch(
  ctx: CanvasRenderingContext2D,
  square: { readonly x: number; readonly y: number; readonly size: number },
  style: Readonly<Record<string, unknown>>,
  tokens: DesignTokens,
): void {
  const paint = canvasPaintTokens.widget.curve
  const numbers = (value: unknown): number[] => Array.isArray(value) ? value.filter((item): item is number => typeof item === 'number') : []
  const samples = numbers(style['samples'])
  const held = numbers(style['held'])
  const points = Array.isArray(style['points']) ? style['points'].map(numbers).filter((point) => point.length === 2) : []
  const left = square.x + paint.plotInset
  const top = square.y + paint.plotInset
  const span = Math.max(0, square.size - paint.plotInset * 2)
  const at = (position: number, value: number) => ({ x: left + position * span, y: top + (1 - value) * span })
  ctx.save()
  ctx.fillStyle = tokens.colors.widgetBackground
  ctx.fillRect(square.x, square.y, square.size, square.size)
  ctx.strokeStyle = tokens.colors.nodeIdleOutline
  ctx.lineWidth = paint.edge
  ctx.strokeRect(square.x + paint.edge / 2, square.y + paint.edge / 2, square.size - paint.edge, square.size - paint.edge)
  ctx.strokeStyle = tokens.colors.valueMark
  ctx.setLineDash([...paint.dash])
  // The identity line, from the plot's lower left to its upper right.
  ctx.beginPath()
  ctx.moveTo(left, top + span)
  ctx.lineTo(left + span, top)
  ctx.stroke()
  ctx.setLineDash([])
  if (samples.length > 1) {
    const line = new Path2D()
    if (style['interpolation'] === 'step' && points.length > 0) {
      let previous = samples[0]!
      const firstPoint = at(0, previous)
      line.moveTo(firstPoint.x, firstPoint.y)
      for (const [position, value] of points) {
        if (position! <= 0 || position! > 1) continue
        const next = Math.max(0, Math.min(1, value!))
        const before = at(position!, previous)
        const after = at(position!, next)
        line.lineTo(before.x, before.y)
        line.lineTo(after.x, after.y)
        previous = next
      }
      line.lineTo(left + span, at(0, previous).y)
    } else {
      samples.forEach((sample, index) => {
        const point = at(index / (samples.length - 1), sample)
        if (index === 0) line.moveTo(point.x, point.y)
        else line.lineTo(point.x, point.y)
      })
    }
    ctx.lineWidth = paint.lineWidth
    ctx.lineJoin = 'round'
    // Before the first point and after the last the curve holds that point's value, drawn muted.
    const first = held.length === 2 ? at(Math.max(0, Math.min(1, held[0]!)), 0).x : left
    const last = held.length === 2 ? at(Math.max(0, Math.min(1, held[1]!)), 0).x : left + span
    for (const [from, to, color] of [
      [square.x, first, tokens.colors.valueMark],
      [first, last, tokens.colors.widgetAffordanceActive],
      [last, square.x + square.size, tokens.colors.valueMark],
    ] as const) {
      if (to <= from) continue
      ctx.save()
      ctx.beginPath()
      ctx.rect(from, square.y, to - from, square.size)
      ctx.clip()
      ctx.strokeStyle = color
      ctx.stroke(line)
      ctx.restore()
    }
  }
  // Small solid dots on the line, so close points still read apart and hide little of it.
  ctx.fillStyle = tokens.colors.widgetAffordanceActive
  for (const [position, value] of points) {
    if (position! < 0 || position! > 1 || value! < 0 || value! > 1) continue
    const point = at(position!, value!)
    ctx.beginPath()
    ctx.arc(point.x, point.y, paint.pointRadius, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

/**
 * One piece of a value drawn in its own look, such as a save target's
 * mounts: 'resolved' is a value the host worked out, drawn in italics;
 * 'gone' is a stored value this machine lacks, struck through.
 */
interface ValuePart {
  readonly text: string
  readonly look?: 'resolved' | 'gone' | 'muted' | 'error' | 'warning'
}

const valueParts = (value: unknown): readonly ValuePart[] | undefined =>
  Array.isArray(value) && value.length > 0 && value.every((part) =>
    typeof part === 'object' && part !== null && typeof (part as ValuePart).text === 'string'
    && ((part as ValuePart).look === undefined || ['resolved', 'gone', 'muted', 'error', 'warning'].includes((part as ValuePart).look!)))
    ? value as readonly ValuePart[]
    : undefined

/**
 * Draws a value style's `parts` right-aligned at `right`, each in its look,
 * within `fitWidth`, cutting a plain last part with an ellipsis when needed.
 * A hidden label anchors the actual fitted parts at `left`, not at the
 * independently fitted plain-text width, which can differ from their width.
 * Returns false, drawing nothing, when there are no parts or they do not
 * fit that way, so the caller draws the plain text.
 */
function paintValueParts(
  ctx: CanvasRenderingContext2D,
  style: unknown,
  right: number,
  y: number,
  fitWidth: number,
  tokens: DesignTokens,
  left?: number,
): number | undefined {
  const parts = valueParts(style)
  if (parts === undefined) return undefined
  const baseFont = ctx.font
  const valueColor = ctx.fillStyle
  const fontOf = (part: ValuePart): string => (part.look === 'resolved' ? `italic ${baseFont}` : baseFont)
  const gap = measureWidth(ctx, ' ')
  const widths = parts.map((part) => {
    ctx.font = fontOf(part)
    return measureWidth(ctx, part.text)
  })
  ctx.font = baseFont
  const total = widths.reduce((sum, width) => sum + width, 0) + parts.filter((part) => part.look === 'gone').length * gap
  const last = parts.length - 1
  const text = parts.map((part) => part.text)
  if (total > fitWidth) {
    // Keep marked facts intact; shorten the last plain or warning value instead.
    const looks = parts.map((part) => part.look)
    const cut = Math.max(looks.lastIndexOf(undefined), looks.lastIndexOf('warning'))
    if (cut < 0) return undefined
    const remaining = fitWidth - (total - widths[cut]!)
    if (remaining < 0) return undefined
    text[cut] = remaining === 0 ? '' : fitText(ctx, text[cut]!, remaining)
    widths[cut] = measureWidth(ctx, text[cut]!)
  }
  let x = left === undefined ? right : left + widths.reduce((sum, width) => sum + width, 0)
    + parts.filter((part) => part.look === 'gone').length * gap
  for (let index = last; index >= 0; index--) {
    const part = parts[index]!
    if (part.look === 'gone') x -= gap
    ctx.font = fontOf(part)
    ctx.fillStyle = part.look === 'gone' || part.look === 'muted' ? tokens.colors.label
      : part.look === 'error' ? tokens.colors.error : part.look === 'warning' ? tokens.colors.warningMark : valueColor
    paintCenteredText(ctx, text[index]!, x, y, tokens.fontSize)
    if (part.look === 'gone') paintStaleValueStrikethrough(ctx, part.text, x, y, 'right', tokens.colors.label)
    x -= widths[index]!
  }
  ctx.font = baseFont
  ctx.fillStyle = valueColor
  return x
}
