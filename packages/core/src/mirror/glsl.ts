/**
 * Display-only image estimates from glsl mirrors: pure binding derivation.
 *
 * A node schema may declare a frontend-renderable mirror (wire v29). For
 * `kind: 'glsl'` mirrors the schema carries one GLSL ES 3.00 fragment shader
 * whose uniforms bind to the node's inputs by id: each image input binds as
 * `sampler2D u_<id>`, and each float/int/boolean/combo input binds as a
 * scalar uniform named by the input id (a combo binds as the index of the
 * stored value in the schema's declared options). A required choice at the
 * node's top scope binds as `int <choice id>`, the index of its chosen option
 * among the options as declared, and the rows of the chosen option bind by
 * their declared ids. This module derives those
 * bindings for every mirrored node in one occurrence of a graph, tracing
 * each input through the occurrence walker: scalar values must be
 * CLIENT-RESIDENT (stored widget values, widget-tap defaults, and
 * value-source literals - the same discipline expression estimates apply),
 * while each image input must trace to a producer output, in whichever
 * occurrence it lies, returned as a reference for the host to pair with
 * locally available imagery. A mirror
 * scoped by `applies` additionally requires every named choice to have a
 * covered option key, or the node derives no binding.
 *
 * Bindings are presentation state only: they never feed compile, hashing,
 * or submission, and every failure yields "no binding" rather than an error.
 */
import type { Json } from '../format/document.js'
import type { OccurrencePlace, OccurrenceWalker } from '../companion.js'
import {
  buildGraphConnectivity,
  elabInputsOf,
  elaborateInterface,
  valueKeyOf,
  type ElaboratedInput,
} from '../schema/elaborate.js'
import { scopeRowsOf, type ChoiceSpec, type NodeSchema } from '../schema/model.js'
import { effectiveWidgetDefault } from '../schema/widget-defaults.js'
import { widgetValueOf } from '../schema/widget-value.js'

/** Whether this frontend can evaluate `schema`'s declared mirror on a GPU. */
export const supportsGlslMirror = (schema: NodeSchema): boolean =>
  schema.mirror?.kind === 'glsl' &&
  typeof schema.mirror.source === 'string' &&
  schema.mirror.source !== ''

/** One scalar uniform: `uniform <glslType> <name>` set to `value`. */
export interface GlslScalarUniform {
  readonly name: string
  readonly glslType: 'float' | 'int' | 'bool'
  readonly value: number | boolean
}

/** One image uniform: `uniform sampler2D <name>` fed by `driver`'s output in its own occurrence. */
export interface GlslImageUniform {
  readonly name: string
  readonly inputId: string
  readonly driver: OccurrencePlace & { readonly node: string; readonly output: string }
}

/** Everything a GPU runner needs to draw one node's estimate. */
export interface GlslMirrorBinding {
  readonly source: string
  readonly images: readonly GlslImageUniform[]
  readonly scalars: readonly GlslScalarUniform[]
}

/** Node id -> its derived glsl binding. Nodes without one are absent. */
export type GlslMirrorBindingMap = ReadonlyMap<string, GlslMirrorBinding>

/** The uniform kind an input's declared type binds as, per the contract. */
const uniformKindOf = (item: ElaboratedInput): 'image' | 'float' | 'int' | 'bool' | 'combo' | undefined => {
  const type = item.spec.type
  if (type.kind !== 'concrete') return undefined
  switch (type.name) {
    case 'IMAGE': return 'image'
    case 'FLOAT': return 'float'
    case 'INT': return 'int'
    case 'BOOLEAN': return 'bool'
    case 'COMBO': return widgetValueOf(item.spec.widget) === 'choice' ? 'combo' : undefined
    default: return undefined
  }
}

/**
 * The DECLARED leaf id the shader binds this input's uniform by. Elaborated
 * ids inside a DynamicCombo branch are construct-prefixed ('operation.radius')
 * while the backend shader declares the plain schema leaf ('radius'), so the
 * construct prefix is stripped. Undefined when the result is still dotted:
 * a nested path has no declared uniform, so the node estimates nothing.
 */
const uniformNameOf = (item: ElaboratedInput): string | undefined => {
  const id = item.spec.id
  const name = item.origin.kind === 'branch' && id.startsWith(`${item.origin.construct}.`)
    ? id.slice(item.origin.construct.length + 1)
    : id
  return name.includes('.') ? undefined : name
}

/** The stored combo string's index among the schema's declared options. */
const comboIndexOf = (item: ElaboratedInput, value: Json | undefined): number | undefined => {
  if (typeof value !== 'string') return undefined
  const options = item.spec.widget?.options['options']
  if (!Array.isArray(options)) return undefined
  const index = options.findIndex((option) =>
    typeof option === 'string'
      ? option === value
      : typeof option === 'object' && option !== null &&
        (option as { value?: unknown }).value === value)
  return index >= 0 ? index : undefined
}

/** Stored value, selector-derived value, or intrinsic widget default. */
const residentValueOf = (
  values: Readonly<Record<string, Json>>,
  item: ElaboratedInput,
): Json | undefined => {
  const stored = values[valueKeyOf(item)]
  if (stored !== undefined) return stored
  if (item.derivedValue !== undefined) return item.derivedValue
  return item.spec.widget === undefined ? undefined : effectiveWidgetDefault(item.spec.widget)
}

/**
 * Derive glsl-mirror bindings for every node of one occurrence of a graph
 * whose declared mirror this frontend supports, whose image inputs all trace
 * to producer outputs, and whose scalar inputs all resolve to client-resident
 * values. Values are traced by the walker, so an input fed across a subgraph
 * wall binds the same as one fed inside the graph, and an image driver names
 * the occurrence its producer is in. Pure derivation; build per overlay pass,
 * never store.
 */
export function deriveGlslMirrorBindings(walker: OccurrenceWalker, place: OccurrencePlace): GlslMirrorBindingMap {
  const bindings = new Map<string, GlslMirrorBinding>()
  const def = walker.graphOf(place)
  if (def === undefined) return bindings
  const connectivity = buildGraphConnectivity(def)

  for (const nodeId of Object.keys(def.nodes)) {
    const held = walker.nodeOf({ ...place, nodeId })
    if (held === undefined || !supportsGlslMirror(held.schema)) continue
    const { node, schema } = held
    const elaborated = elaborateInterface(schema, node, connectivity(node.id), { promoteGhosts: false })
    const inputs = elabInputsOf(elaborated)

    const images: GlslImageUniform[] = []
    const scalars: GlslScalarUniform[] = []
    // The mirror's applies scope (choice id -> covered option keys) is a
    // soundness boundary, not a hint: outside it the shader computes a
    // DIFFERENT operation than the backend would, so gating fails closed.
    // Each scoped choice must have the key the run takes among its keys.
    const applies = schema.mirror?.applies
    const chosen = elaborated.choices ?? {}
    if (applies !== undefined && Object.entries(applies).some(([id, keys]) => {
      const key = chosen[id]
      return key === undefined || !keys.includes(key)
    })) continue
    const usedNames = new Set<string>()
    let resolvable = true
    // A missing uniform reads 0, the first option, so a choice on "none"
    // has no sound binding.
    const topChoices = scopeRowsOf(schema.body).filter((row): row is ChoiceSpec => row.kind === 'choice')
    for (const choice of topChoices) {
      const key = chosen[choice.id]
      const selected = choice.options.findIndex((option) => option.key === key)
      if (selected < 0) {
        resolvable = false
        break
      }
      usedNames.add(choice.id)
      scalars.push({ name: choice.id, glslType: 'int', value: selected })
    }
    if (!resolvable) continue
    for (const item of inputs) {
      // A dropdown of a choice below the top scope has no declared uniform.
      const origin = item.origin
      if (origin.kind === 'selector' && !topChoices.some((choice) => choice.id === origin.construct)) {
        resolvable = false
        break
      }
      // Items without an apiName (ghost members, a choice's dropdown) never
      // reach the prompt's inputs, so the backend never binds them as uniforms.
      if (item.apiName === undefined) continue
      const kind = uniformKindOf(item)
      const name = uniformNameOf(item)
      // The uniform naming contract is by declared leaf id; an unmapped type,
      // a nested id, or two inputs claiming the same uniform have no sound
      // binding, so the node estimates nothing rather than guessing.
      if (kind === undefined || name === undefined || usedNames.has(name)) {
        resolvable = false
        break
      }
      usedNames.add(name)

      const arriving = walker.arrivingAt({ ...place, nodeId: node.id, inputId: item.address.port })
      if (kind === 'image') {
        // Mirrors model only the success path; an image the node would not
        // receive from a producer leaves nothing sound to estimate.
        const from = arriving?.trace?.origin
        if (from === undefined || !('output' in from)) {
          resolvable = false
          break
        }
        images.push({
          name: `u_${name}`,
          inputId: item.spec.id,
          driver: { graphId: from.graphId, instancePath: from.instancePath, node: from.node, output: from.output },
        })
        continue
      }

      // A wire brings a literal or nothing client-resident (a producer output,
      // a cycle, an undriven chain); an unwired input is usable only when it
      // is widget-backed.
      const value = arriving === undefined ? residentValueOf(node.values, item)
        : arriving.trace?.source.kind === 'literal' ? arriving.trace.source.value : undefined

      let uniform: GlslScalarUniform | undefined
      if (kind === 'combo') {
        const selected = comboIndexOf(item, value)
        if (selected !== undefined) uniform = { name, glslType: 'int', value: selected }
      } else if (kind === 'bool') {
        if (typeof value === 'boolean') uniform = { name, glslType: 'bool', value }
      } else if (typeof value === 'number' && Number.isFinite(value)) {
        if (kind === 'float') uniform = { name, glslType: 'float', value }
        else if (Number.isInteger(value)) uniform = { name, glslType: 'int', value }
      }
      if (uniform === undefined) {
        resolvable = false
        break
      }
      scalars.push(uniform)
    }

    if (!resolvable || images.length === 0) continue
    bindings.set(nodeId, { source: schema.mirror!.source!, images, scalars })
  }
  return bindings
}
