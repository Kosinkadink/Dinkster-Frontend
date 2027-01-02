import { defaultTokens, presentedType, widgetValueText, type CompanionDisplay, type LayoutRow, type PinLayout } from '@dinkster/canvas'
import { widgetValueOf, type WidgetRegistry } from '@dinkster/core'
import { canonicalTypeIdOf, effectiveAbsentPolicy, effectiveWidgetDefault, elaborateInterface, formatReadOnlyWidgetValue, formatWidgetDisplayValue, isIntegerWidgetValue, isNumberWidget, recordTypeLabel, typeExprFromTypeId, typeIdOwner, typeListOwners, t as translate } from '@dinkster/core'
import { storedNumberNote } from './widget-commit.js'
import { wireDescription } from './wire-description.js'
import type { Diagnostic, InputSpec, Json, NodeData, NodeSchema, OutputSpec, RegionOutputMetadata, TypeExpr, TypeDisplayNames, WidgetSpec } from '@dinkster/core'
import type { TooltipContent, TooltipResolveOptions } from '@dinkster/ui'
export { attachDomTooltips, DOM_TOOLTIP_SESSION_GRACE_MS, TooltipController, type DomTooltipTarget, type TooltipContent, type TooltipResolveOptions, type TooltipProvider, type TooltipAnchor, type VisibleTooltip } from '@dinkster/ui'

export interface CanvasTooltipContext {
  readonly typeDisplayNames?: TypeDisplayNames | undefined
  readonly resolveSchema?: (type: string) => any
  readonly resolvePack?: (id: string) => any
  readonly widgets?: WidgetRegistry
  /** Text lines the tooltip holds while staying wholly on screen. */
  readonly tooltipLines?: number
  readonly measureLine?: (text: string) => number
}

/** Items a widget readout lists before it says how many more there are. */
export const WIDGET_READOUT_ITEMS = 20

type FieldRow = Extract<LayoutRow, { kind: 'widget' }>

export function storedFieldValue(row: FieldRow, values: NodeData['values']): Json | undefined {
  return row.derivedValue ?? (Object.hasOwn(values, row.valueKey) ? values[row.valueKey]
    : row.automatic?.value ?? (row.recordSelection?.depth ? undefined : effectiveWidgetDefault(row.spec)))
}

function fieldReadout(row: FieldRow, value: Json | undefined, widgets?: WidgetRegistry): readonly string[] {
  if (row.viewId === 'core.secret') return []
  if (isNumberWidget(row.spec)) return [formatWidgetDisplayValue(value, row.spec)]
  if (widgets && value !== undefined) {
    try {
      const view = widgets.viewsFor(row.spec.widgetType).find((view) => view.id === row.viewId)
      if (view?.readout) return view.readout(value, row.spec)
      // Compact text views draw only the first line, sometimes with a placeholder.
      if (widgetValueOf(row.spec) !== 'text') {
        const summary = widgetValueText(widgets, row.viewId, value, row.spec)
        if (summary !== undefined) return summary === null ? [] : [summary]
      }
    } catch { /* Fall back to the plain value if the view cannot read it. */ }
  }
  return [formatReadOnlyWidgetValue(value, row.spec)]
}

export function wiredField(row: FieldRow, value: Json | undefined, companion: CompanionDisplay | undefined, widgets?: WidgetRegistry) {
  const state = companion?.state ?? (companion?.stale ? 'stale' : companion ? 'expected' : 'unknown')
  return {
    kind: 'wire' as const, state,
    incoming: state === 'nothing' || state === 'unknown' ? [] : fieldReadout(row, companion?.value, widgets),
    stored: fieldReadout(row, value, widgets),
  }
}

export function wiredFieldLines(field: ReturnType<typeof wiredField>, message: typeof translate, context: CanvasTooltipContext = {}, room = Infinity) {
  const measure = context.measureLine ?? (() => 1)
  const label = (lines: readonly string[], key: string) => lines.map((value, i) => {
    if (i !== 0) return value
    if (!value.includes('\n')) return message(key, { value })
    // Start both blocks at the same edge. A constrained hover still needs both labels.
    const full = message(key, { value: `\n${value}` })
    if (measure(full) <= room / 2) return full
    return message(key, { value: `${value.slice(0, value.indexOf('\n')).trimEnd()}...` })
  })
  const incoming = field.state === 'nothing' || field.state === 'unknown'
    ? [message(`canvas.hover.widget.${field.state}`)]
    : label(field.incoming, `canvas.hover.widget.${field.state === 'expected' ? 'arriving' : field.state}`)
  const stored = label(field.stored, 'canvas.hover.widget.stored')
  // Reserve the stored summary and remainder before spending room on incoming items.
  const storedMinimum = stored.length === 0 ? 0 : measure(stored[0]!) +
    (stored.length > 1 ? measure(message('widgetSummary.more', { count: stored.length - 1 })) : 0)
  const incomingMinimum = incoming.length === 0 ? 0 : measure(incoming[0]!)
  const storedRoom = Math.min(storedMinimum, Math.max(0, room - incomingMinimum))
  const shown = widgetValueLines(incoming, context, room - storedRoom)
  return [...shown, ...widgetValueLines(stored, context, room - shown.reduce((sum, line) => sum + measure(line), 0))]
}

/**
 * A row value's readout: its summary line, then up to WIDGET_READOUT_ITEMS
 * more lines and a count of the rest, using at most `room` lines in all so
 * a long list never runs off screen. Empty when the row has no value of its
 * own to read.
 */
function widgetValueLines(readout: readonly string[], context: CanvasTooltipContext, room: number, messageKey?: string): readonly string[] {
  const measure = context.measureLine ?? (() => 1)
  const [head, ...items] = readout
  if (head === undefined) return []
  const heading = messageKey === undefined ? head : translate(messageKey, { value: head })
  let used = measure(heading)
  if (used > room) return []
  let shown = 0
  while (shown < Math.min(items.length, WIDGET_READOUT_ITEMS)) {
    const next = measure(items[shown]!)
    const remainder = shown + 1 < items.length ? measure(translate('widgetSummary.more', { count: items.length - shown - 1 })) : 0
    if (used + next + remainder > room) break
    used += next
    shown++
  }
  const more = translate('widgetSummary.more', { count: items.length - shown })
  return [heading, ...items.slice(0, shown), ...(shown < items.length && used + measure(more) <= room ? [more] : [])]
}


function repeatMarkTooltip(pin: PinLayout): TooltipContent | undefined {
  const choice = pin.repeatChoice
  if (choice === undefined) return undefined
  return {
    title: translate('canvas.repeat.markTitle', { pin: pin.label ?? pin.portId, choice: choice.choices.find((item) => item.value === choice.value)?.label ?? choice.value }),
    lines: [
      translate(`canvas.repeat.markHelp.${choice.value}`),
      ...(pin.direction === 'out' && (choice.value === 'gather' || choice.value === 'compact' || choice.value === 'flatten') &&
        canonicalTypeIdOf(pin.wallType ?? pin.type) === undefined
        ? [translate('canvas.repeat.markHelp.typeUnknown')] : []),
    ],
  }
}

/** The row a flattened port id names on this node, as its elaborated interface shows it. */
const portSpecOf = (schema: NodeSchema | undefined, node: NodeData, side: 'input' | 'output', port: string): InputSpec | OutputSpec | undefined => {
  if (schema === undefined) return undefined
  const item = elaborateInterface(schema, node).items.find((candidate) =>
    candidate.kind === side && candidate.address.port === port)
  return item?.kind === 'input' || item?.kind === 'output' ? item.spec : undefined
}

const absentPolicyLine = (input: InputSpec): readonly string[] => {
  const policy = effectiveAbsentPolicy(input)
  if (input.onAbsent === undefined || policy === (input.optional ? 'omit' : 'skip')) return []
  return [policy === 'skip'
    ? translate('canvas.absence.behavior.skip')
    : policy === 'omit'
      ? translate('canvas.absence.behavior.omit')
      : policy === 'accept'
        ? translate('canvas.absence.behavior.accept')
        : translate('canvas.absence.behavior.fail')]
}

/** Original title only when the target is a genuinely renamed node header. */
export function renamedNodeHeaderOriginalTitle(
  target: unknown,
  context: CanvasTooltipContext = {},
): string | undefined {
  const t = target as any
  if (t.kind !== 'header') return undefined
  const node = t.hit.node.node
  const originalTitle = context.resolveSchema?.(node.type)?.displayName ?? node.type
  return node.title !== undefined && node.title !== originalTitle ? originalTitle : undefined
}

/** Unknown and renamed headers bypass the normal hover delay. */
export function nodeHeaderTooltipImmediate(
  target: unknown,
  context: CanvasTooltipContext = {},
): boolean {
  const t = target as any
  return t.kind === 'header' && (
    t.hit.node.unrecognized === true ||
    t.hit.node.missingSchema === true ||
    renamedNodeHeaderOriginalTitle(target, context) !== undefined
  )
}

function widgetRow(rows: readonly LayoutRow[], id: string) {
  return rows.find((row): row is Extract<LayoutRow, { kind: 'widget' }> => row.kind === 'widget' && row.inputId === id)
}

function widgetPinTitle(name: string, input: boolean, widget: WidgetSpec | undefined, type: TypeExpr): string {
  if (widget?.selection && type.kind === 'union') {
    return translate(input ? 'canvas.hover.pin.selectionInput' : 'canvas.hover.pin.selectionOutput', { name })
  }
  return translate(input ? 'canvas.hover.pin.input' : 'canvas.hover.pin.output', { name })
}

/** Resolve painted-canvas targets. Kept pure so provider content is unit-testable. */
export function resolveCanvasTooltip(target: unknown, opts: TooltipResolveOptions, context: CanvasTooltipContext = {}): TooltipContent | undefined {
  const t = target as any
  if (t.kind === 'preview-caption' && t.message !== undefined) return { lines: [t.message] }
  if (t.kind === 'badge' && t.tooltip) return {
    ...(t.tooltip.title === undefined ? {} : { title: t.tooltip.title }),
    lines: [t.tooltip.summary],
    ...(opts.detailed && t.tooltip.detail?.length ? { detail: t.tooltip.detail } : {}),
  }
  if (t.kind === 'toolbox') {
    const button = t.button.button
    return { lines: [button.label, ...(button.reason ? [button.reason] : [])] }
  }
  if (t.kind === 'subgraphMark') return { lines: [translate('canvas.hover.subgraphMark', { label: t.mark.label })] }
  if (t.kind === 'controller') {
    const mode = t.hit.row.controllerMode as 'fixed' | 'increment' | 'decrement' | 'randomize'
    const afterRefresh = t.hit.row.spec.controller === 'after_refresh'
    const descriptions = afterRefresh ? {
      fixed: translate('canvas.hover.controller.refresh.fixed'),
      increment: translate('canvas.hover.controller.refresh.increment'),
      decrement: translate('canvas.hover.controller.refresh.decrement'),
      randomize: translate('canvas.hover.controller.refresh.randomize'),
    } : {
      fixed: translate('canvas.hover.controller.run.fixed'),
      increment: translate('canvas.hover.controller.run.increment'),
      decrement: translate('canvas.hover.controller.run.decrement'),
      randomize: translate('canvas.hover.controller.run.randomize'),
    }
    const titles = { fixed: translate('canvas.hover.controller.fixed'), increment: translate('canvas.hover.controller.increment'), decrement: translate('canvas.hover.controller.decrement'), randomize: translate('canvas.hover.controller.randomize') }
    return {
      title: titles[mode],
      lines: [descriptions[mode]],
    }
  }
  if (t.kind === 'button') return { lines: [t.hit.row.label, ...(t.hit.row.tooltip ? [t.hit.row.tooltip] : [])] }
  if (t.kind === 'lookupRetry') return { lines: [translate('canvas.lookup.tryAgain')] }
  if (t.kind === 'note') {
    const text = t.row.unknown && t.row.lookup?.tone === 'warning' ? t.row.lookup.text : t.row.text
    return text === '' ? undefined : { lines: [text] }
  }
  if (t.kind === 'memberRemove') return { lines: [translate('canvas.hover.removeMember')] }
  if (t.kind === 'reroute') {
    const rerouteTypeName: string | undefined = t.hit.reroute.typeName
    const type = rerouteTypeName === undefined ? undefined
      : presentedType({ ...defaultTokens, typeDisplayNames: context.typeDisplayNames }, typeExprFromTypeId(rerouteTypeName))
    return { title: translate('canvas.hover.reroute'), lines: [type?.tooltip ?? translate('canvas.hover.any')] }
  }
  if (t.kind === 'link' && t.hit.link.mismatch === true && t.hit.link.diagnostics?.length > 0) {
    const diagnostics = t.hit.link.diagnostics as readonly Diagnostic[]
    return {
      title: translate('canvas.hover.typeMismatch'),
      lines: [...diagnostics.map((diagnostic) => diagnostic.message), wireDescription(t.hit.link, context.typeDisplayNames)],
    }
  }
  if (t.kind === 'link' && t.regionMetadata !== undefined) {
    const meta = t.regionMetadata as RegionOutputMetadata
    return {
      title: translate('canvas.hover.regions.title'),
      lines: [
        translate(meta.region_frames === 1 ? 'canvas.hover.regions.singleFrameCount' : 'canvas.hover.regions.count', { count: meta.region_count, frames: meta.region_frames }),
        ...(meta.region_count > 0 && meta.region_fields.length > 0
          ? [translate('canvas.hover.regions.fields', { fields: meta.region_fields.join(', ') })]
          : []),
      ],
    }
  }
  if (t.kind === 'link' && t.hit.link.fromType?.kind === 'record') {
    const record = t.hit.link.fromType as Extract<TypeExpr, { kind: 'record' }>
    const fields = record.fields.map((field) => presentedType({ ...defaultTokens, typeDisplayNames: context.typeDisplayNames }, field.type))
    const owners = typeListOwners(fields.flatMap((field) => field.canonicalName === undefined ? [] : [field.canonicalName]), context.typeDisplayNames)
    const lineEnds = Object.fromEntries(fields.flatMap((field, index) => {
      const owner = field.canonicalName === undefined ? undefined : owners.get(field.canonicalName)
      return owner === undefined ? [] : [[index, owner]]
    }))
    return {
      title: recordTypeLabel(record),
      lines: record.fields.map((field, index) => translate('canvas.hover.recordField', { name: field.name, type: fields[index]!.tooltip })),
      ...(Object.keys(lineEnds).length === 0 ? {} : { lineEnds }),
    }
  }
  if (t.kind === 'link') return { lines: [wireDescription(t.hit.link, context.typeDisplayNames)] }
  if (t.kind === 'pin' || t.kind === 'boundary-pin') {
    const boundary = t.kind === 'boundary-pin'
    const input = boundary ? t.hit.bnode.side === 'inputs' : t.hit.direction === 'in'
    const schema = boundary ? undefined : context.resolveSchema?.(t.hit.node.node.type)
    const port = boundary ? undefined : portSpecOf(schema, t.hit.node.node, input ? 'input' : 'output', t.hit.portId)
    const row = boundary ? t.hit.bnode.layout.rows.find((row: any) =>
      row.kind === 'ports' && (row.input ?? row.output)?.portId === t.hit.item) : undefined
    const boundaryPin = boundary ? t.hit.bnode.layout.pins?.find((pin: any) => pin.portId === t.hit.item) : undefined
    const pin = boundary ? { ...boundaryPin, label: boundaryPin?.label ?? (row?.input ?? row?.output)?.label ?? t.hit.item } : t.hit.pin
    if (pin.repeatChoice !== undefined) return repeatMarkTooltip(pin)
    const type = presentedType({ ...defaultTokens, typeDisplayNames: context.typeDisplayNames }, t.hit.type)
    const matchVariable: string | undefined = pin.matchVariable
    const matchConstraint = pin.matchConstraint as TypeExpr | undefined
    const acceptedTypes = matchConstraint === undefined
      ? undefined
      : presentedType({ ...defaultTokens, typeDisplayNames: context.typeDisplayNames }, matchConstraint)
    let ownerType = t.hit.type as TypeExpr
    while (ownerType.kind === 'list' || ownerType.kind === 'asset' || ownerType.kind === 'stream') ownerType = ownerType.element
    if (ownerType.kind === 'variable' && ownerType.allowedTypes?.length === 1) ownerType = ownerType.allowedTypes[0]!
    const owner = typeIdOwner(canonicalTypeIdOf(ownerType) ?? '', context.typeDisplayNames)
    const matchDescription = matchVariable === undefined ? [] : [
      translate('canvas.hover.pin.match'),
    ]
    const lines = [
      ...(pin.inferred === true
        ? [acceptedTypes === undefined ? translate('canvas.hover.pin.resolved', { type: type.tooltip }) : translate('canvas.hover.pin.constrained', { type: type.tooltip, constraint: acceptedTypes.tooltip })]
        : matchVariable === undefined
          ? type.tooltip.split('\n')
          : acceptedTypes === undefined
            ? [translate('canvas.hover.type.any')]
            : [translate('canvas.hover.pin.accepts', { type: acceptedTypes.tooltip })]),
      ...matchDescription,
      ...(input && port?.kind === 'input' ? absentPolicyLine(port) : []),
      ...(!input && pin.maybeAbsent === true ? [translate('canvas.hover.pin.maybeAbsent')] : []),
    ]
    const diagnostics = (t.diagnostics ?? []) as readonly Diagnostic[]
    const widget = port?.kind === 'input' ? port.widget
      : input && !boundary && pin.widgetBacked ? widgetRow(t.hit.node.layout.rows, t.hit.portId)?.spec : undefined
    return {
      title: widgetPinTitle(pin.label ?? t.hit.portId, input, widget, t.hit.type),
      lines: [...lines, ...diagnostics.map((diagnostic) => diagnostic.message)],
      ...(owner === undefined ? {} : { lineDetails: { 0: translate('canvas.hover.from', { owner }) } }),
      ...(opts.detailed && port?.tooltip ? { detail: [port.tooltip] } : {}),
    }
  }
  if (t.kind === 'widgetTap') {
    const type = presentedType({ ...defaultTokens, typeDisplayNames: context.typeDisplayNames }, t.hit.type)
    const row = widgetRow(t.hit.node.layout.rows, t.hit.input)
    return {
      title: widgetPinTitle(row?.name ?? row?.label ?? t.hit.pin.label ?? t.hit.input, false, row?.spec, t.hit.type),
      lines: type.tooltip.split('\n'),
      ...(type.canonicalName === undefined || typeIdOwner(type.canonicalName, context.typeDisplayNames) === undefined
        ? {} : { lineDetails: { 0: translate('canvas.hover.from', { owner: typeIdOwner(type.canonicalName, context.typeDisplayNames)! }) } }),
    }
  }
  if (t.kind === 'widget' && t.hit.row.inert) return undefined
  if (t.kind === 'widget' && t.hit.row.kept !== undefined) return { title: t.hit.row.name ?? t.hit.row.label, lines: [t.hit.row.kept] }
  if (t.kind === 'widget') {
    const row = t.hit.row
    if (row.repeatPin !== undefined) {
      const pin = (t.hit.node.layout.pins as readonly PinLayout[]).find((pin) => pin.portId === row.repeatPin!.port && pin.direction === row.repeatPin!.side)
      return pin === undefined ? undefined : repeatMarkTooltip(pin)
    }
    const options = row.spec.options ?? {}
    const value = storedFieldValue(row, t.hit.node.node.values ?? {})
    if (!t.connected && row.viewId === 'core.asset' && row.spec.selection !== true && row.spec.place !== true &&
      row.spec.kind?.split('/', 1)[0] !== 'model' && typeof value === 'string') {
      return { lines: [translate('canvas.hover.widget.missingFile', { name: value.split(/[\\/]/).filter(Boolean).at(-1) ?? value })] }
    }
    const schema = context.resolveSchema?.(t.hit.node.node.type)
    const input = portSpecOf(schema, t.hit.node.node, 'input', row.inputId)
    const saveTarget = row.viewId === 'core.saveTarget'
    // Keep examples and exceptions in the opening paragraph with the value.
    const [help, ...extended] = saveTarget && t.connected ? [] : input?.tooltip?.trim().split(/\r?\n\s*\r?\n/) ?? []
    const detail = [
      ...['min', 'max', 'step'].filter((key) => options[key] !== undefined).map((key) => translate(`canvas.hover.widget.${key}`, { value: String(options[key]) })),
      ...extended,
    ]
    const note = t.keptNumberNote === undefined ? undefined
      : isIntegerWidgetValue(value) ? storedNumberNote(row.spec, value) ?? t.keptNumberNote : t.keptNumberNote
    const measure = context.measureLine ?? (() => 1)
    const room = (context.tooltipLines ?? Infinity) - measure(row.name ?? row.label) -
      (note === undefined ? 0 : measure(note)) -
      (help ? measure(help) : 0) -
      (opts.detailed ? detail.reduce((sum, line) => sum + measure(line), 0) : 0)
    const wire = t.connected ? wiredField(row, value, t.companion, context.widgets) : undefined
    const readout = wire ? wire.incoming : saveTarget && t.destination !== undefined ? [t.destination] : fieldReadout(row, value, context.widgets)
    const lines = wire ? wiredFieldLines(wire, translate, context, room)
      : widgetValueLines(readout, context, room, saveTarget ? undefined : 'canvas.hover.widget.value')
    return {
      title: row.name ?? row.label,
      ...(note === undefined ? {} : { note }),
      lines: [...lines, ...(help ? [help] : []), ...(!t.connected && saveTarget ? [
        typeof options['suffix'] === 'string' && options['suffix'].trim() !== ''
          ? translate('saveTargetWidget.namingWithSuffix', { suffix: options['suffix'].trim() })
          : translate('saveTargetWidget.naming'),
      ] : [])],
      ...(opts.detailed && detail.length ? { detail } : {}),
      ...(context.measureLine === undefined && (readout.length > 1 || (wire?.stored.length ?? 0) > 1 || wire && lines.some((line) => line.includes('\n'))) ? { fit: (lines: number, measureLine: (text: string) => number) =>
        resolveCanvasTooltip(target, opts, { ...context, tooltipLines: lines, measureLine })! } : {}),
    }
  }
  if (t.kind === 'header') {
    if (t.hit.node.node.region !== undefined) return { title: translate('canvas.hover.region.repeatTitle'), lines: [] }
    const unrecognized = t.hit.node.unrecognized === true || t.hit.node.missingSchema === true
    const schema = context.resolveSchema?.(t.hit.node.node.type)
    const pack = schema?.pack ? context.resolvePack?.(schema.pack) : undefined
    const originalTitle = schema?.displayName ?? t.hit.node.node.type
    const renamed = renamedNodeHeaderOriginalTitle(target, context) !== undefined
    const detail = [
      ...(schema?.description ? [schema.description] : []),
      ...(schema?.pack ? [translate('canvas.hover.node.pack', { name: pack?.displayName ?? schema.pack })] : []),
    ]
    // The title is already on the node, so it repeats here only when painted cut.
    const lines = unrecognized ? [translate('canvas.hover.node.unknown')]
      : renamed ? [translate('canvas.hover.node.original', { title: originalTitle })] : []
    const shown = opts.detailed && detail.length > 0
    if (t.titleCut !== true && lines.length === 0 && !shown) return undefined
    return {
      ...(t.titleCut === true ? { title: t.hit.node.layout.title } : {}),
      lines,
      ...(shown ? { detail } : {}),
    }
  }
  return undefined
}
