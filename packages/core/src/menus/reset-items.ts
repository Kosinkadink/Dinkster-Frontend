/**
 * Reset-to-default menu contributions.
 *
 * Unlike core-items (deliberately schema-blind), reset needs to know each
 * widget's live schema default, so these contributions are a FACTORY over a
 * schema resolver getter and the app registers them alongside the core set -
 * through the same public registry extensions use. The context stays plain
 * data; schema access rides the closure, never MenuContext.
 *
 * Semantics (architecture section 12):
 * - Reset means "make this widget equal to a freshly added node TODAY": it
 *   writes the CURRENT schema default EXPLICITLY into node.values - never
 *   deletes the key, which would silently track future defaults and break
 *   exact reproduction.
 * - Subgraph uses and fields that declare `automatic` instead remove their
 *   stored value, so they follow the definition or worked-out value again.
 * - Multi-widget resets dispatch ONE node.setValues = one undo step.
 * - Only MODIFIED widgets are written (unmodified ones stay as they are -
 *   absent keys are not pinned by someone else's reset).
 * - Items hide when the target has no resettable widgets at all, and render
 *   disabled when none of them are modified.
 */

import { documentNodeResolver, documentPrimitiveResolver } from '../compile/compile.js'
import { primitiveOf } from '../primitive.js'
import { isProjectDefaultTarget, isSaveTarget } from '../schema/save-target.js'
import type { Json } from '../format/document.js'
import { buildGraphConnectivity, elaborateInterface } from '../schema/elaborate.js'
import type { SchemaResolver } from '../schema/derive-boundary.js'
import { resettableWidgetsOf, type ResettableWidget } from '../schema/modified.js'
import { effectiveWidgetDefault } from '../schema/widget-defaults.js'
import type { MenuActionItem, MenuContext, MenuContribution } from './contract.js'

const GROUP = '80-values'

/** Resolve the target node's resettable widgets, or undefined when N/A. */
function resettableOf(
  ctx: MenuContext,
  nodeId: string,
  getResolver: () => SchemaResolver | undefined,
): readonly ResettableWidget[] | undefined {
  const base = getResolver()
  if (!base) return undefined
  const node = ctx.doc.graphs[ctx.graphId]?.nodes[nodeId]
  if (!node) return undefined
  const schema = documentNodeResolver(ctx.doc, base, documentPrimitiveResolver(ctx.doc, base))(ctx.graphId, node)
  if (!schema) return undefined
  return resettableWidgetsOf(elaborateInterface(schema, node), node.values, undefined, schema.source === 'subgraph')
}

/** One node.setValues invocation writing the live default of each MODIFIED widget. */
function resetItem(
  ctx: MenuContext,
  id: string,
  label: string,
  nodeId: string,
  widgets: readonly ResettableWidget[],
): MenuActionItem {
  const modified = widgets.filter((w) => w.modified)
  const values: Record<string, Json> = {}
  const unset: string[] = []
  for (const w of modified) {
    if (w.defaultValue === undefined) unset.push(w.valueKey)
    else values[w.valueKey] = w.defaultValue
  }
  return {
    id,
    label,
    action: {
      kind: 'command',
      invocation: { command: 'node.setValues', params: { graphId: ctx.graphId, nodeId, values, ...(unset.length > 0 ? { unset } : {}) } },
    },
    ...(modified.length === 0 ? { disabled: true } : {}),
  }
}

export function resetMenuContributions(
  getResolver: () => SchemaResolver | undefined,
): readonly MenuContribution[] {
  const editorReset: MenuContribution = {
    id: 'core.editor.reset',
    targets: ['saveTarget'],
    group: GROUP,
    resolve(ctx) {
      if (ctx.target.kind !== 'saveTarget') return []
      const target = ctx.target
      const base = getResolver()
      const graph = ctx.doc.graphs[ctx.graphId]
      const node = graph?.nodes[target.nodeId]
      if (!base || !graph || !node) return []
      const schema = documentNodeResolver(ctx.doc, base, documentPrimitiveResolver(ctx.doc, base))(ctx.graphId, node)
      if (!schema) return []
      const connectivity = buildGraphConnectivity(graph)(node.id)
      const elaborated = elaborateInterface(schema, node, connectivity)
      const editor = elaborated.items.find((item) => item.kind === 'editor' && item.id === target.inputId)
      if (editor?.kind === 'editor') {
        const ids = target.part === undefined ? Object.values(editor.parts.writes)
          : [editor.parts.writes[target.part]]
        const widgets = resettableWidgetsOf(elaborated, node.values, effectiveWidgetDefault, schema.source === 'subgraph').filter((widget) =>
          ids.includes(widget.item.spec.id) && !connectivity.isInputConnected(widget.item.spec.id) &&
          !widget.item.readOnly && !widget.item.disabled)
        return widgets.some((widget) => widget.modified)
          ? [resetItem(ctx, 'core.editor.reset', 'Reset to default', node.id, widgets)] : []
      }
      // Older schemas store both parts in one SAVE_TARGET input.
      const widget = resettableWidgetsOf(elaborated, node.values, undefined, schema.source === 'subgraph').find((widget) =>
        widget.item.spec.id === target.inputId)
      if (!widget) return []
      if (connectivity.isInputConnected(target.inputId) || widget.item.readOnly || widget.item.disabled)
        return []
      if (target.part === undefined) return widget.modified
        ? [resetItem(ctx, 'core.editor.reset', 'Reset to default', node.id, [widget])] : []
      const stored = node.values[widget.valueKey] ?? widget.defaultValue
      const declared = widget.defaultValue
      if ((!isSaveTarget(stored) && !isProjectDefaultTarget(stored)) ||
          (!isSaveTarget(declared) && !isProjectDefaultTarget(declared))) return []
      const key = target.part === 'name' ? 'prefix' : 'mount'
      const value: Record<string, Json> = { ...stored }
      const partDefault = key === 'prefix' ? declared.prefix : isSaveTarget(declared) ? declared.mount : undefined
      if (partDefault === undefined) delete value[key]
      else value[key] = partDefault
      if (key === 'prefix' ? stored.prefix === partDefault : (isSaveTarget(stored) ? stored.mount : undefined) === partDefault) return []
      return [{ id: 'core.editor.reset', label: 'Reset to default', action: {
        kind: 'command', invocation: { command: 'node.setValues', params: {
          graphId: ctx.graphId, nodeId: node.id, values: { [widget.valueKey]: value },
        } },
      } }]
    },
  }
  const widgetReset: MenuContribution = {
    id: 'core.widget.reset',
    targets: ['widget'],
    group: GROUP,
    resolve(ctx) {
      if (ctx.target.kind !== 'widget') return []
      const t = ctx.target
      const widgets = resettableOf(ctx, t.nodeId, getResolver)
      // Widget rows carry the flattened id (spec.id) as inputId.
      const w = widgets?.find((r) => r.item.spec.id === t.inputId)
      if (!w) return []
      return [resetItem(ctx, 'core.widget.reset', 'Reset to default', t.nodeId, [w])]
    },
  }

  const sectionReset: MenuContribution = {
    id: 'core.section.reset',
    targets: ['section'],
    group: GROUP,
    resolve(ctx) {
      if (ctx.target.kind !== 'section') return []
      const t = ctx.target
      const widgets = resettableOf(ctx, t.nodeId, getResolver)?.filter(
        (r) => r.item.spec.section === t.sectionId,
      )
      if (widgets === undefined || widgets.length === 0) return []
      return [
        resetItem(ctx, 'core.section.reset', 'Reset section to defaults', t.nodeId, widgets),
      ]
    },
  }

  const nodeReset: MenuContribution = {
    id: 'core.node.reset',
    targets: ['node'],
    group: GROUP,
    resolve(ctx) {
      if (ctx.target.kind !== 'node') return []
      const t = ctx.target
      const widgets = resettableOf(ctx, t.nodeId, getResolver)
      if (widgets === undefined || widgets.length === 0) return []
      return [
        resetItem(ctx, 'core.node.reset', 'Reset all widgets to defaults', t.nodeId, widgets),
      ]
    },
  }

  // A primitive's own limit fields: Pin the range writes the worked-out
  // minimum, maximum and step into them; Use connected fields empties them,
  // so the range follows the fields the primitive feeds again.
  const primitiveRange: MenuContribution = {
    id: 'core.primitive.range',
    targets: ['node', 'widget'],
    group: GROUP,
    resolve(ctx) {
      const t = ctx.target
      if (t.kind !== 'node' && t.kind !== 'widget') return []
      const base = getResolver()
      const node = ctx.doc.graphs[ctx.graphId]?.nodes[t.nodeId]
      const schema = base && node ? base(node.type) : undefined
      const shape = schema && primitiveOf(schema)
      if (!base || !node || !shape || (t.kind === 'widget' && t.inputId !== shape.value.id)) return []
      const numeric = (['min', 'max', 'step'] as const).flatMap((limit) => {
        const inputId = shape.limits[limit]
        return inputId === undefined ? [] : [[limit, inputId] as const]
      })
      if (numeric.length === 0) return []
      const effective = documentPrimitiveResolver(ctx.doc, base)(ctx.graphId, node)
      const pinned: Record<string, Json> = {}
      for (const [limit, inputId] of numeric) {
        const value = effective?.spec?.options[limit]
        if (effective?.derived.has(limit) && typeof value === 'number') pinned[inputId] = value
      }
      const explicit = numeric.filter(([, inputId]) => node.values[inputId] !== undefined).map(([, inputId]) => inputId)
      const setValues = (values: Record<string, Json>, unset: readonly string[]) => ({
        kind: 'command' as const,
        invocation: { command: 'node.setValues', params: { graphId: ctx.graphId, nodeId: t.nodeId, values, unset: [...unset] } },
      })
      return [
        { id: 'core.primitive.pinRange', label: 'Pin the range', action: setValues(pinned, []),
          ...(Object.keys(pinned).length === 0 ? { disabled: true } : {}) },
        { id: 'core.primitive.useConnected', label: 'Use connected fields', action: setValues({}, explicit),
          ...(explicit.length === 0 ? { disabled: true } : {}) },
      ]
    },
  }

  return [widgetReset, sectionReset, nodeReset, primitiveRange, editorReset]
}
