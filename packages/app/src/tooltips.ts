import { defaultTokens, presentedType } from '@dinkster/canvas'
import { canonicalTypeIdOf, effectiveAbsentPolicy, effectiveWidgetDefault, elaborateInterface, formatReadOnlyWidgetValue, isIntegerWidgetValue, isNumberWidget, recordTypeLabel, typeExprFromTypeId, typeIdOwner, typeListOwners, t as translate } from '@dinkster/core'
import { storedNumberNote } from './widget-commit.js'
import type { Diagnostic, InputSpec, Json, NodeData, NodeSchema, OutputSpec, RegionContract, TypeExpr, TypeDisplayNames, WidgetSpec } from '@dinkster/core'
import type { TooltipContent, TooltipResolveOptions } from '@dinkster/ui'
export { attachDomTooltips, DOM_TOOLTIP_SESSION_GRACE_MS, TooltipController, type DomTooltipTarget, type TooltipContent, type TooltipResolveOptions, type TooltipProvider, type TooltipAnchor, type VisibleTooltip } from '@dinkster/ui'

export interface CanvasTooltipContext {
  readonly typeDisplayNames?: TypeDisplayNames | undefined
  readonly resolveSchema?: (type: string) => any
  readonly resolvePack?: (id: string) => any
  /** The row view's whole-value readout lines, when the view writes one. */
  readonly widgetReadout?: (row: { readonly viewId: string; readonly spec: WidgetSpec }, value: Json) => readonly string[] | undefined
  /** Text lines the tooltip holds while staying wholly on screen. */
  readonly tooltipLines?: number
  readonly measureLine?: (text: string) => number
}

/** Items a widget readout lists before it says how many more there are. */
export const WIDGET_READOUT_ITEMS = 20

/**
 * A row value's readout: its summary line, then up to WIDGET_READOUT_ITEMS
 * more lines and a count of the rest, using at most `room` lines in all so
 * a long list never runs off screen. Empty when the row has no value of its
 * own to read.
 */
function widgetValueLines(readout: readonly string[], context: CanvasTooltipContext, room: number, prefix: string): readonly string[] {
  const measure = context.measureLine ?? (() => 1)
  const [head, ...items] = readout
  if (head === undefined) return []
  const heading = `${prefix}${head}`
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

const joinedPorts = (ports: readonly string[] | undefined): string => ports?.join(', ') || translate('canvas.hover.region.inputs')
const iterationLimit = (region: RegionContract): string =>
  region.maxIterations === undefined ? '' : translate('canvas.hover.region.limit', { count: String(region.maxIterations) })

const outputSummary = (region: RegionContract): string => {
  const roles = Object.entries(region.outputRoles ?? {})
  if (roles.length === 0) return ''
  return translate('canvas.hover.region.outputs', { outputs: roles.map(([id, role]) => role.kind === 'flatten'
    ? translate('canvas.hover.region.flatten', { id })
    : role.kind === 'compact'
      ? translate('canvas.hover.region.compact', { id })
    : role.kind === 'state'
      ? translate('canvas.hover.region.state', { id, port: role.statePort })
      : translate('canvas.hover.region.gather', { id })).join('; ') })
}

/** The row a flattened port id names on this node, as its elaborated interface shows it. */
const portSpecOf = (schema: NodeSchema | undefined, node: NodeData, side: 'input' | 'output', port: string): InputSpec | OutputSpec | undefined => {
  if (schema === undefined) return undefined
  const item = elaborateInterface(schema, node).items.find((candidate) =>
    candidate.kind === side && candidate.address.port === port)
  return item?.kind === 'input' || item?.kind === 'output' ? item.spec : undefined
}

const absentPolicyLine = (input: InputSpec): string => {
  const policy = effectiveAbsentPolicy(input)
  const source = input.onAbsent === undefined
    ? translate(input.optional ? 'canvas.absence.source.optionalDefault' : 'canvas.absence.source.requiredDefault')
    : translate('canvas.absence.source.declared')
  const behavior = policy === 'skip'
    ? translate('canvas.absence.behavior.skip')
    : policy === 'omit'
      ? translate('canvas.absence.behavior.omit')
      : policy === 'accept'
        ? translate('canvas.absence.behavior.accept')
        : translate('canvas.absence.behavior.fail')
  const policyName = policy === 'skip'
    ? translate('canvas.absence.policy.skip')
    : policy === 'omit'
      ? translate('canvas.absence.policy.omit')
      : policy === 'accept'
        ? translate('canvas.absence.policy.accept')
        : translate('canvas.absence.policy.fail')
  return translate('canvas.absence.summary', { policy: policyName, source, behavior })
}

export function regionContractTooltip(region: RegionContract): TooltipContent {
  if (region.kind === 'map') {
    return {
      title: translate('canvas.hover.region.mapTitle'),
      lines: [translate('canvas.hover.region.map', { ports: joinedPorts(region.elementPorts), binding: region.binding ?? 'zip', limit: iterationLimit(region), outputs: outputSummary(region) })],
    }
  }
  if (region.kind === 'fold') {
    return {
      title: translate('canvas.hover.region.foldTitle'),
      lines: [translate('canvas.hover.region.fold', { ports: joinedPorts(region.elementPorts), state: joinedPorts(region.statePorts), binding: region.binding === undefined ? '' : translate('canvas.hover.region.binding', { binding: region.binding }), limit: iterationLimit(region) })],
    }
  }
  return {
    title: translate('canvas.hover.region.whileTitle'),
    lines: [translate('canvas.hover.region.while', { state: joinedPorts(region.statePorts), output: region.continueOutput ?? translate('canvas.hover.region.continuation'), end: region.maxIterations === undefined ? '.' : translate('canvas.hover.region.whileLimit', { count: String(region.maxIterations) }) })],
  }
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

/** Resolve painted-canvas targets. Kept pure so provider content is unit-testable. */
export function resolveCanvasTooltip(target: unknown, opts: TooltipResolveOptions, context: CanvasTooltipContext = {}): TooltipContent | undefined {
  const t = target as any
  if (t.kind === 'badge' && t.tooltip) return { lines: [t.tooltip.summary], ...(opts.detailed && t.tooltip.detail?.length ? { detail: t.tooltip.detail } : {}) }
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
      ...(opts.detailed ? { detail: [afterRefresh
        ? translate('canvas.hover.controller.refresh.detail', { action: translate(t.connected ? 'canvas.hover.controller.connected' : 'canvas.hover.controller.choose') })
        : translate('canvas.hover.controller.run.detail', { action: translate(t.connected ? 'canvas.hover.controller.connected' : 'canvas.hover.controller.choose') })] } : {}),
    }
  }
  if (t.kind === 'button') return { lines: [t.hit.row.label, ...(t.hit.row.tooltip ? [t.hit.row.tooltip] : [])] }
  if (t.kind === 'note') return t.row.text === '' ? undefined : { lines: [t.row.text] }
  if (t.kind === 'memberRemove') return { lines: [t.hit.remove.disabledReason ?? translate('canvas.hover.removeMember')] }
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
      lines: diagnostics.map((diagnostic) => diagnostic.message),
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
      lines: record.fields.map((field, index) => `${field.name}: ${fields[index]!.label}`),
      ...(Object.keys(lineEnds).length === 0 ? {} : { lineEnds }),
    }
  }
  if (t.kind === 'pin') {
    const schema = context.resolveSchema?.(t.hit.node.node.type)
    const port = portSpecOf(schema, t.hit.node.node, t.hit.direction === 'in' ? 'input' : 'output', t.hit.portId)
    const type = presentedType({ ...defaultTokens, typeDisplayNames: context.typeDisplayNames }, t.hit.type)
    const matchVariable: string | undefined = t.hit.pin.matchVariable
    const matchConstraint = t.hit.pin.matchConstraint as TypeExpr | undefined
    const acceptedTypes = matchConstraint === undefined
      ? undefined
      : presentedType({ ...defaultTokens, typeDisplayNames: context.typeDisplayNames }, matchConstraint)
    let ownerType = t.hit.type as TypeExpr
    while (ownerType.kind === 'list' || ownerType.kind === 'asset' || ownerType.kind === 'stream') ownerType = ownerType.element
    if (ownerType.kind === 'variable' && ownerType.allowedTypes?.length === 1) ownerType = ownerType.allowedTypes[0]!
    const owner = typeIdOwner(canonicalTypeIdOf(ownerType) ?? '', context.typeDisplayNames)
    const matchDescription = matchVariable === undefined ? [] : [
      translate('canvas.hover.pin.match', { variable: matchVariable }),
    ]
    const lines = [
      ...(t.hit.pin.inferred === true
        ? [acceptedTypes === undefined ? translate('canvas.hover.pin.resolved', { type: type.tooltip }) : translate('canvas.hover.pin.constrained', { type: type.tooltip, constraint: acceptedTypes.tooltip })]
        : matchVariable === undefined
          ? [type.tooltip]
          : acceptedTypes === undefined
            ? []
            : [translate('canvas.hover.pin.accepts', { type: acceptedTypes.tooltip })]),
      ...matchDescription,
      ...(t.hit.direction === 'in' && port?.kind === 'input' ? [absentPolicyLine(port)] : []),
      ...(t.hit.direction === 'out' && t.hit.pin.maybeAbsent === true ? [translate('canvas.hover.pin.maybeAbsent')] : []),
    ]
    const diagnostics = (t.diagnostics ?? []) as readonly Diagnostic[]
    return {
      title: translate(t.hit.direction === 'in' ? 'canvas.hover.pin.input' : 'canvas.hover.pin.output', { name: t.hit.pin.label ?? t.hit.portId }),
      lines: [...lines, ...diagnostics.map((diagnostic) => diagnostic.message)],
      ...(owner === undefined ? {} : { lineDetails: { 0: translate('canvas.hover.from', { owner }) } }),
      ...(opts.detailed && port?.tooltip ? { detail: [port.tooltip] } : {}),
    }
  }
  if (t.kind === 'widgetTap') {
    const type = presentedType({ ...defaultTokens, typeDisplayNames: context.typeDisplayNames }, t.hit.type)
    const row = t.hit.node.layout.rows.find((candidate: any) =>
      candidate.kind === 'widget' && candidate.inputId === t.hit.input)
    return {
      title: translate('canvas.hover.pin.output', { name: row?.name ?? row?.label ?? t.hit.pin.label ?? t.hit.input }),
      lines: [type.tooltip],
      ...(type.canonicalName === undefined || typeIdOwner(type.canonicalName, context.typeDisplayNames) === undefined
        ? {} : { lineDetails: { 0: translate('canvas.hover.from', { owner: typeIdOwner(type.canonicalName, context.typeDisplayNames)! }) } }),
    }
  }
  if (t.kind === 'widget' && t.hit.row.inert) return undefined
  if (t.kind === 'widget' && t.hit.row.kept !== undefined) return { title: t.hit.row.name ?? t.hit.row.label, lines: [t.hit.row.kept] }
  if (t.kind === 'widget') {
    const row = t.hit.row
    const options = row.spec.options ?? {}
    const values = t.hit.node.node.values ?? {}
    const value = Object.prototype.hasOwnProperty.call(values, row.valueKey)
      ? values[row.valueKey]
      : effectiveWidgetDefault(row.spec)
    const schema = context.resolveSchema?.(t.hit.node.node.type)
    const input = portSpecOf(schema, t.hit.node.node, 'input', row.inputId)
    const saveTarget = row.viewId === 'core.saveTarget'
    const detail = [
      ...['min', 'max', 'step'].filter((key) => options[key] !== undefined).map((key) => translate(`canvas.hover.widget.${key}`, { value: String(options[key]) })),
      ...(!saveTarget && input?.tooltip ? [input.tooltip] : []),
    ]
    const note = t.keptNumberNote === undefined ? undefined
      : isIntegerWidgetValue(value) ? storedNumberNote(row.spec, value) ?? t.keptNumberNote : t.keptNumberNote
    const measure = context.measureLine ?? (() => 1)
    const room = (context.tooltipLines ?? Infinity) - measure(row.name ?? row.label) -
      (note === undefined ? 0 : measure(note)) -
      (opts.detailed ? detail.reduce((sum, line) => sum + measure(line), 0) : 0)
    const state = t.companion?.state ?? (t.companion?.stale ? 'stale' : t.companion ? 'expected' : undefined)
    const absence = state === 'nothing' ? translate('canvas.hover.widget.nothing')
      : state === 'unknown' ? translate('canvas.hover.widget.unknown') : undefined
    const prefix = absence !== undefined || saveTarget && !t.connected ? '' : state === 'expected'
      ? translate('canvas.hover.widget.arriving')
      : state === 'cached'
        ? translate('canvas.hover.widget.cached')
        : state === 'stale'
          ? translate('canvas.hover.widget.stale')
          : state === 'estimate'
            ? translate('canvas.hover.widget.estimate')
            : t.connected
              ? translate('canvas.hover.widget.stored')
              : translate('canvas.hover.widget.value')
    const storedPrefix = translate('canvas.hover.widget.stored')
    const incomingValue = t.companion?.value ?? value
    const readout = (value: Json): readonly string[] =>
      isNumberWidget(row.spec)
        ? [formatReadOnlyWidgetValue(value, row.spec)]
        : context.widgetReadout?.(row, value) ?? [formatReadOnlyWidgetValue(value, row.spec)]
    const incomingReadout = absence === undefined
      ? saveTarget && !t.connected && t.destination !== undefined ? [t.destination] : readout(incomingValue) : [absence]
    const storedReadout = t.companion && t.connected
      ? readout(value)
        .map((text, index) => index === 0 ? translate('canvas.hover.widget.reused', { value: text }) : text) : []
    const storedMinimum = storedReadout.length === 0 ? 0 : measure(`${storedPrefix}${storedReadout[0]}`) +
      (storedReadout.length > 1 ? measure(translate('widgetSummary.more', { count: storedReadout.length - 1 })) : 0)
    const incomingMinimum = incomingReadout.length === 0 ? 0 : measure(`${prefix}${incomingReadout[0]}`)
    // Reserve the stored summary and remainder before spending room on incoming items.
    const storedRoom = Math.min(storedMinimum, Math.max(0, room - incomingMinimum))
    const incoming = widgetValueLines(incomingReadout, context, room - storedRoom, prefix)
    const stored = t.companion && t.connected
      ? widgetValueLines(storedReadout, context, room - incoming.reduce((sum, line) => sum + measure(line), 0), storedPrefix) : []
    return {
      title: row.name ?? row.label,
      ...(note === undefined ? {} : { note }),
      lines: [...incoming, ...stored, ...(!t.connected && saveTarget ? [
        ...(input?.tooltip ? [input.tooltip] : []),
        typeof options['suffix'] === 'string' && options['suffix'].trim() !== ''
          ? translate('saveTargetWidget.namingWithSuffix', { suffix: options['suffix'].trim() })
          : translate('saveTargetWidget.naming'),
      ] : [])],
      ...(opts.detailed && detail.length ? { detail } : {}),
      ...(context.measureLine === undefined && (incomingReadout.length > 1 || storedReadout.length > 1) ? { fit: (lines: number, measureLine: (text: string) => number) =>
        resolveCanvasTooltip(target, opts, { ...context, tooltipLines: lines, measureLine })! } : {}),
    }
  }
  if (t.kind === 'header') {
    if (t.hit.node.node.region !== undefined) return regionContractTooltip(t.hit.node.node.region)
    const unrecognized = t.hit.node.unrecognized === true || t.hit.node.missingSchema === true
    const schema = context.resolveSchema?.(t.hit.node.node.type)
    const pack = schema?.pack ? context.resolvePack?.(schema.pack) : undefined
    const originalTitle = schema?.displayName ?? t.hit.node.node.type
    const renamed = renamedNodeHeaderOriginalTitle(target, context) !== undefined
    const detail = [
      ...(schema?.description ? [schema.description] : []),
      ...(schema?.pack ? [translate('canvas.hover.node.pack', { name: pack?.displayName ?? schema.pack })] : []),
    ]
    if (unrecognized) detail.push(translate('canvas.hover.node.unavailable'))
    return {
      title: t.hit.node.layout.title,
      lines: unrecognized
        ? [translate('canvas.hover.node.unknown', { type: t.hit.node.node.type })]
        : [...(renamed ? [translate('canvas.hover.node.original', { title: originalTitle })] : [t.hit.node.node.type]), ...(schema?.hasDocs === true ? [translate('nodeHelp.tooltip.full')] : [])],
      ...(opts.detailed && detail.length ? { detail } : {}),
    }
  }
  return undefined
}
