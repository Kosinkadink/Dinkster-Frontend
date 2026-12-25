/**
 * Display-only scalar estimates from expression mirrors.
 *
 * A node schema may declare a frontend-renderable mirror (wire v29). For
 * `kind: 'expression'` mirrors this module evaluates the node's expression
 * locally over CLIENT-RESIDENT inputs - stored widget values, widget-tap
 * defaults, value-source literals, provenance-eligible producer values, and
 * upstream mirror estimates - and produces per-output scalar estimates for
 * canvas display. Estimates are presentation state only: they never feed
 * compile, hashing, submission, or any authoritative path, and every failure
 * degrades to "no estimate" rather than an error surface.
 */
import { deliveredProducerValue, occurrenceWalker, type CompanionSource, type OccurrencePlace } from '../companion.js'
import { solveOccurrenceTypes } from '../compile/occurrence-solve.js'
import type { Json, WorkflowDocument } from '../format/document.js'
import { asNodeId } from '../ids.js'
import {
  buildGraphConnectivity,
  elabInputsOf,
  elabOutputsOf,
  elaborateInterface,
  valueKeyOf,
  type ElaborateOptions,
  type ElaboratedInput,
  type ElaboratedInterface,
  type ElaboratedOutput,
  type PortAddress,
} from '../schema/elaborate.js'
import { allRowsOf, outputsOf, type NodeSchema, type TypeExpr } from '../schema/model.js'
import type { SolveResult } from '../schema/solve.js'
import { effectiveWidgetDefault } from '../schema/widget-defaults.js'
import { Formula, FormulaRefused, UNKNOWN, type FormulaScalar, type FormulaValue, type Unknown } from './formula.js'
import {
  EXPRESSION_GRAMMAR_VERSION,
  PORTABLE_MATH_EXPRESSION_GRAMMAR_VERSION,
  ExpressionInputUnknown,
  ExpressionMirrorError,
  evaluateExpression,
  expressionMirrorErrorMessage,
  isMathExpressionGrammar,
  validateExpressionText,
  type ExpressionScalar,
} from './expression.js'

/** Scalar estimates for one node, keyed by schema output id. */
export interface MirrorEstimate {
  readonly outputs: Readonly<Record<string, Json>>
  /** Canonical evaluator failure displayed by the node's preview surface. */
  readonly error?: string
}

/** Node id -> its mirror-computed estimate. Nodes without one are absent. */
export type MirrorEstimateMap = ReadonlyMap<string, MirrorEstimate>

export interface MirrorEstimateOptions {
  /**
   * Current producer values that may safely participate in a new estimate.
   * The caller owns provenance and must omit stale or otherwise unproven data.
   */
  readonly producerValue?: (nodeId: string, outputId: string, instancePath: readonly string[]) => Json | undefined
  /** Authorized metadata already held for chosen files; never starts requests. */
  readonly fileFacts?: ElaborateOptions['fileFacts']
  readonly inputFacts?: (place: OccurrencePlace, nodeId: string, inputId: string) => ReturnType<NonNullable<ElaborateOptions['inputFacts']>>
}

/** Whether this frontend can evaluate `schema`'s declared mirror. */
export const supportsExpressionMirror = (schema: NodeSchema): boolean =>
  schema.mirror?.kind === 'expression' &&
  (schema.mirror.grammarVersion === EXPRESSION_GRAMMAR_VERSION ||
    isMathExpressionGrammar(schema.mirror.grammarVersion))

/** Whether the declaration has any independently evaluated output formulas. */
export const supportsFormulaMirror = (schema: NodeSchema): boolean =>
  allRowsOf(schema.body).some((row) => row.kind === 'output' && row.mirror !== undefined)

function activeMirrorInput(item: ElaboratedInput, node: ElaboratedInterface): boolean {
  return item.apiName !== undefined && item.kept === undefined &&
    (item.ancestry ?? []).every((ancestor) => node.mirrorMembers?.[ancestor.construct]?.includes(ancestor.member))
}

function declaredPath(item: ElaboratedInput): string {
  let path = item.address.port
  for (const ancestor of [...(item.ancestry ?? [])].reverse()) {
    path = path.replace(`${ancestor.construct}.${ancestor.member}`, ancestor.construct)
  }
  return path
}

function localMirrorInput(matching: readonly ElaboratedInput[], output: ElaboratedOutput): ElaboratedInput | undefined {
  const local = matching.filter((input) => (input.ancestry ?? []).every((ancestor) =>
    output.ancestry?.some((own) => own.construct === ancestor.construct && own.member === ancestor.member)))
  return local.length === 1 ? local[0] : undefined
}

/** An identity mirror can carry a picture without evaluating it as a scalar. */
export function mirroredInput(schema: NodeSchema, node: ElaboratedInterface, output: ElaboratedOutput): string | undefined {
  const context = output.mirrorContext
  const bindings = schema.mirrorBindings
  if (!bindings || !context || context.ghost || !output.spec.mirror) return undefined
  const mirrorNames = new Map(Object.entries(bindings).map(([alias, binding]) => [alias, binding.shape]))
  const input = (node: Formula['node']) => {
    const binding = node.type === 'name' ? bindings[node.name] : undefined
    return binding?.members ? undefined : binding?.input
  }
  try {
    const tree = Formula.parse(output.spec.mirror.formula, { ...context.scope, mirrorNames }).node
    // A scalar/list fallback is still an identity only if both aliases read the same input.
    const path = input(tree.type === 'if' ? tree.body : tree)
    if (path === undefined || tree.type === 'if' && input(tree.orelse) !== path) return undefined
    const matching = elabInputsOf(node).filter(item => activeMirrorInput(item, node) && declaredPath(item) === path)
    return localMirrorInput(matching, output)?.address.port
  } catch (error) {
    if (!(error instanceof FormulaRefused)) throw error
    return undefined
  }
}

/** The widget port an expression mirror reads its expression text from. */
const EXPRESSION_MIRROR_INPUT_ID = 'expression'

/** Whether an elaborated input address carries a schema's expression text. */
export const isExpressionMirrorInput = (schema: NodeSchema, address: PortAddress): boolean =>
  supportsExpressionMirror(schema) &&
  address.port === EXPRESSION_MIRROR_INPUT_ID

/** Largest bigint magnitude representable exactly as a JSON number. */
const MAX_SAFE_JSON_INT = 9007199254740991n

/**
 * Classify one client-resident JSON value the way the backend receives it:
 * prompt JSON gives integer-valued numbers to Python as int and fractional
 * ones as float, regardless of the widget kind that produced them. Returns
 * undefined for values the expression grammar has no scalar for.
 */
const scalarOfJson = (value: Json | undefined): ExpressionScalar | undefined => {
  if (typeof value === 'boolean') return value
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) return undefined
  return Number.isInteger(value) ? BigInt(value) : value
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

/** Preserve numeric kinds rather than applying an ordinary row scope's coercions. */
const formulaValueOfJson = (value: Json | undefined, type: TypeExpr): FormulaValue | Unknown => {
  const scalar = (item: Json | undefined, kind: TypeExpr): FormulaScalar | Unknown => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item
    if (typeof item !== 'number' || !Number.isFinite(item)) return UNKNOWN
    if (!Number.isInteger(item)) return item
    if (!Number.isSafeInteger(item)) return UNKNOWN
    return kind.kind === 'concrete' && kind.name === 'FLOAT' ? item : BigInt(item)
  }
  if (!Array.isArray(value)) return scalar(value, type)
  const element = type.kind === 'list' ? type.element : { kind: 'wildcard' } as const
  const items = value.map((item) => scalar(item, element))
  return items.includes(UNKNOWN) ? UNKNOWN : items as readonly FormulaScalar[]
}

const jsonOfFormulaValue = (value: FormulaValue): Json | undefined => {
  const scalar = (item: FormulaScalar): Json | undefined => {
    if (typeof item === 'bigint') return item >= -MAX_SAFE_JSON_INT && item <= MAX_SAFE_JSON_INT ? Number(item) : undefined
    return typeof item === 'number' && !Number.isFinite(item) ? undefined : item
  }
  if (!Array.isArray(value)) return scalar(value as FormulaScalar)
  const items = value.map(scalar)
  return items.includes(undefined) ? undefined : items as Json[]
}

/**
 * Derive expression-mirror estimates for every node in `def` whose declared
 * mirror this frontend supports and whose variable inputs all resolve to
 * eligible scalars. Producer-driven inputs use a provenance-approved current
 * value first, then an upstream mirror estimate. Recursive evaluation makes
 * the result independent of document order and makes edits invalidate only
 * the downstream dependency cone represented in the new derivation. Cycles
 * and every other unresolved path fail closed. Pure derivation over the
 * definition; build per overlay pass, never store.
 */
export function deriveMirrorEstimates(
  document: WorkflowDocument,
  resolveSchema: (type: string) => NodeSchema | undefined,
  place: OccurrencePlace,
  options: MirrorEstimateOptions = {},
): MirrorEstimateMap {
  return deriveGraphMirrorEstimates(document, resolveSchema, place, options, new Map())
}

function deriveGraphMirrorEstimates(
  document: WorkflowDocument,
  resolveSchema: (type: string) => NodeSchema | undefined,
  place: OccurrencePlace,
  options: MirrorEstimateOptions,
  scopes: Map<string, MirrorEstimateMap>,
): MirrorEstimateMap {
  const scope = JSON.stringify([place.graphId, place.instancePath])
  const previous = scopes.get(scope)
  if (previous !== undefined) return previous
  const estimates = new Map<string, MirrorEstimate>()
  scopes.set(scope, estimates)
  const walker = occurrenceWalker(document, resolveSchema)
  // The graph's nodes with the values and choices they have in this occurrence.
  const def = walker.graphOf(place)
  if (def === undefined) return estimates
  const samePlace = (other: OccurrencePlace): boolean => other.graphId === place.graphId
    && JSON.stringify(other.instancePath) === JSON.stringify(place.instancePath)
  const resolved = new Set<string>()
  const evaluating = new Set<string>()
  let connectivity: ReturnType<typeof buildGraphConnectivity> | undefined
  let solved: SolveResult | undefined
  const typeOf = (nodeId: string, side: 'input' | 'output', port: string, declared: TypeExpr): TypeExpr => {
    solved ??= solveOccurrenceTypes(document, resolveSchema, place.graphId, place.instancePath.map(asNodeId))
    return solved?.portTypeOf(asNodeId(nodeId), side, port) ?? declared
  }
  const interfaceOfNode = (nodeId: string): ElaboratedInterface | undefined => {
    const node = def.nodes[nodeId]
    const schema = node ? resolveSchema(node.type) : undefined
    if (!node || !schema) return undefined
    connectivity ??= buildGraphConnectivity(def)
    return elaborateInterface(schema, node, connectivity(node.id), { promoteGhosts: false, nodeId: node.id,
      ...(options.fileFacts === undefined ? {} : { fileFacts: options.fileFacts }),
      ...(options.inputFacts === undefined ? {} : { inputFacts: (path) => options.inputFacts!(place, node.id, path) }) })
  }
  const inputsOfNode = (nodeId: string): readonly ElaboratedInput[] | undefined => {
    const result = interfaceOfNode(nodeId)
    return result === undefined ? undefined : elabInputsOf(result)
  }
  const tapValueOf = (at: OccurrencePlace, nodeId: string, inputId: string): Json | undefined => {
    if (!samePlace(at)) return undefined
    const input = inputsOfNode(nodeId)?.find((item) => item.address.port === inputId)
    const node = def.nodes[nodeId]
    return input === undefined || node === undefined ? undefined : residentValueOf(node.values, input)
  }
  // What reaches one input: undefined when no wire feeds it here.
  const arriving = (nodeId: string, input: string) => walker.arrivingAt({ ...place, nodeId, inputId: input }, tapValueOf)

  // A producer's current value, or the estimate of its own occurrence.
  const produced = (source: Extract<CompanionSource, { kind: 'producer' }>): Json | undefined => {
    const at = { graphId: source.graphId!, instancePath: source.instancePath! }
    const proven = options.producerValue?.(source.node, source.output, at.instancePath)
    const value = proven !== undefined ? proven : (samePlace(at) ? estimateNode(source.node)
      : deriveGraphMirrorEstimates(document, resolveSchema, at, options, scopes).get(source.node))?.outputs[source.output]
    return deliveredProducerValue(source, value)
  }

  const estimateNode = (nodeId: string): MirrorEstimate | undefined => {
    if (resolved.has(nodeId)) return estimates.get(nodeId)
    if (evaluating.has(nodeId)) return undefined
    evaluating.add(nodeId)
    const finish = (estimate?: MirrorEstimate): MirrorEstimate | undefined => {
      evaluating.delete(nodeId)
      resolved.add(nodeId)
      if (estimate !== undefined) estimates.set(nodeId, estimate)
      return estimate
    }

    const node = def.nodes[nodeId]
    if (!node) return finish()
    const schema = resolveSchema(node.type)
    if (!schema || (!supportsExpressionMirror(schema) && !supportsFormulaMirror(schema))) return finish()
    const inputs = inputsOfNode(nodeId)
    if (!inputs) return finish()

    if (supportsFormulaMirror(schema)) {
      const elaboratedNode = interfaceOfNode(nodeId)!
      const active = inputs.filter((item) => activeMirrorInput(item, elaboratedNode))
      const readInput = (item: ElaboratedInput): FormulaValue | Unknown => {
        const wire = arriving(node.id, item.address.port)
        let value: Json | undefined
        let type = item.spec.type
        if (wire !== undefined) {
          const traced = wire.trace
          // A value from another occurrence has no type worked out here.
          if (traced !== undefined && !samePlace(traced.origin)) return UNKNOWN
          const source = traced?.source
          if (source?.kind === 'literal') {
            value = source.value
            const originId = traced!.origin.node
            const originInterface = interfaceOfNode(originId)
            let origin: ElaboratedInput | ElaboratedOutput | undefined
            if (originInterface !== undefined) {
              const field = traced!.origin
              if ('input' in field) origin = elabInputsOf(originInterface).find((input) => input.address.port === field.input)
              else origin = elabOutputsOf(originInterface).find((output) => output.address.port === field.output)
            }
            if (origin === undefined || origin.kept !== undefined || ('wireable' in origin && origin.wireable === false) || !(origin.ancestry ?? []).every((ancestor) =>
              originInterface?.mirrorMembers?.[ancestor.construct]?.includes(ancestor.member))) return UNKNOWN
            type = typeOf(originId, 'input' in traced!.origin ? 'input' : 'output', origin.address.port, origin.spec.type)
          } else if (source?.kind === 'producer') {
            value = produced(source)
            const producerInterface = interfaceOfNode(source.node)
            const producerOutput = producerInterface && elabOutputsOf(producerInterface)
              .find((output) => output.address.port === source.output && output.kept === undefined && output.wireable !== false)
            if (producerOutput === undefined) return UNKNOWN
            if (!(producerOutput.ancestry ?? []).every((ancestor) =>
              producerInterface?.mirrorMembers?.[ancestor.construct]?.includes(ancestor.member))) return UNKNOWN
            type = typeOf(source.node, 'output', source.output, producerOutput.spec.type)
          }
          if (traced?.numericType) type = { kind: 'concrete', name: traced.numericType }
          const element = type.kind === 'list' ? type.element : type
          const hasIntegralNumber = Array.isArray(value)
            ? value.some((item) => typeof item === 'number' && Number.isInteger(item))
            : typeof value === 'number' && Number.isInteger(value)
          if (hasIntegralNumber && (element.kind !== 'concrete' || !['INT', 'FLOAT'].includes(element.name))) return UNKNOWN
        } else {
          value = item.automatic === undefined ? residentValueOf(node.values, item)
            : item.automatic.state === 'worked-out' ? item.automatic.value : undefined
        }
        return formulaValueOfJson(value, type)
      }
      const bindings = Object.entries(schema.mirrorBindings ?? {})
      const mirrorNames = new Map(bindings.map(([alias, binding]) => [alias, binding.shape]))
      const outputs: Record<string, Json> = {}
      for (const output of elabOutputsOf(elaboratedNode)) {
        const context = output.mirrorContext
        if (output.spec.mirror === undefined || context === undefined || context.ghost || output.wireable === false || output.kept !== undefined) continue
        const read = (name: string, availability: boolean): FormulaValue | Unknown | undefined => {
          const binding = schema.mirrorBindings?.[name]
          if (binding === undefined) {
            const path = context.paths.get(name)
            const input = path === undefined ? undefined : inputs.find((item) => item.address.port === path)
            if (input !== undefined && context.scope.names.get(name) !== 'choice') return active.includes(input) ? readInput(input) : UNKNOWN
            return context.values.read === undefined
              ? context.values.values?.get(name) : context.values.read(name, availability)
          }
          const matching = active.filter((input) => declaredPath(input) === binding.input)
          if (binding.members) {
            const groups = elaboratedNode.groups.filter((group) => binding.input === group || binding.input.startsWith(`${group}.`))
            if (groups.length !== 1) return UNKNOWN
            const group = groups[0]!
            const keys = elaboratedNode.mirrorMembers?.[group]
            if (keys === undefined) return UNKNOWN
            if (matching.length !== keys.length) return UNKNOWN
            const values: FormulaScalar[] = []
            for (const key of keys) {
              const input = matching.find((item) => item.ancestry?.some((ancestor) => ancestor.construct === groups[0] && ancestor.member === key))
              if (input === undefined) return UNKNOWN
              const value = readInput(input)
              if (value === UNKNOWN || Array.isArray(value)) return UNKNOWN
              values.push(value as FormulaScalar)
            }
            return values
          }
          const local = localMirrorInput(matching, output)
          return local === undefined ? UNKNOWN : readInput(local)
        }
        try {
          const result = Formula.parse(output.spec.mirror.formula, { ...context.scope, mirrorNames }).evaluate({ ...context.values, read })
          if (result.kind !== 'value') continue
          const value = jsonOfFormulaValue(result.value)
          if (value !== undefined) outputs[output.address.port] = value
        } catch (error) {
          if (!(error instanceof FormulaRefused)) throw error
        }
      }
      return finish(Object.keys(outputs).length > 0 ? { outputs } : undefined)
    }

    let expression: string | undefined
    const variables = new Map<string, ExpressionScalar | undefined>()
    const inputNames: string[] = []
    let supportedInputShape = true
    let resolvable = true
    for (const item of inputs) {
      if (isExpressionMirrorInput(schema, item.address)) {
        const text = residentValueOf(node.values, item)
        if (typeof text !== 'string') resolvable = false
        else expression = text
        continue
      }
      // Items without an apiName (ghost members, beyond-cap members) never
      // reach the prompt, so the backend never binds them as variables.
      if (item.apiName === undefined) continue
      // Variable name: the wire name's last dotted segment ('values.a' -> 'a').
      const segments = item.apiName.split('.')
      const name = segments[segments.length - 1] ?? ''
      if (!/^[a-z]$/.test(name)) {
        supportedInputShape = false
        continue
      }
      inputNames.push(name)
      const wire = arriving(node.id, item.address.port)
      let value: Json | undefined
      let preserveFloat = false
      const source = wire?.trace?.source
      if (wire === undefined) {
        // Unconnected: usable only if the input itself is widget-backed.
        value = residentValueOf(node.values, item)
      } else if (source?.kind === 'literal') {
        value = source.value
      } else if (source?.kind === 'producer') {
        value = produced(source)
        if (schema.mirror?.grammarVersion === PORTABLE_MATH_EXPRESSION_GRAMMAR_VERSION &&
          typeof value === 'number' && Number.isInteger(value)) {
          const producerSchema = walker.nodeOf({ graphId: source.graphId!, instancePath: source.instancePath!, nodeId: source.node })?.schema
          const output = producerSchema && outputsOf(producerSchema).find((output) => output.id === source.output)
          // Integral FLOAT results are still floats. An unresolved output type
          // cannot promise either numeric kind on an unknown runtime.
          const type = wire?.trace?.numericType ?? (output?.type.kind === 'concrete' ? output.type.name : undefined)
          preserveFloat = type === 'FLOAT'
          if (type !== 'FLOAT' && type !== 'INT') value = undefined
        }
      }
      // Selectors, cycles, and undriven chains fall through with no value.
      const scalar = scalarOfJson(value)
      if (scalar === undefined) {
        resolvable = false
      }
      variables.set(name, preserveFloat && typeof scalar === 'bigint' ? Number(scalar) : scalar)
    }
    if (!supportedInputShape || expression === undefined) return finish()
    if (!resolvable) {
      const validation = validateExpressionText(expression, inputNames, schema.mirror?.grammarVersion)
      if (validation.kind !== 'valid') return finish({ outputs: {}, error: validation.message })
    }

    try {
      const result = evaluateExpression(expression, variables, schema.mirror?.grammarVersion)
      if (result.kind !== 'scalar') return finish()
      const outputs: Record<string, Json> = {}
      for (const output of outputsOf(schema)) {
        if (output.type.kind !== 'concrete') continue
        if (output.type.name === 'BOOLEAN') outputs[output.id] = result.boolean
        if (output.type.name === 'FLOAT' && Number.isFinite(result.float)) outputs[output.id] = result.float
        if (
          output.type.name === 'INT' &&
          result.int >= -MAX_SAFE_JSON_INT &&
          result.int <= MAX_SAFE_JSON_INT
        ) {
          outputs[output.id] = Number(result.int)
        }
      }
      return finish(Object.keys(outputs).length > 0 ? { outputs } : undefined)
    } catch (error) {
      if (error instanceof ExpressionInputUnknown) return finish()
      if (!(error instanceof ExpressionMirrorError)) throw error
      return finish({ outputs: {}, error: expressionMirrorErrorMessage(error, schema.mirror?.grammarVersion) })
    }
  }

  for (const nodeId of Object.keys(def.nodes)) {
    estimateNode(nodeId)
  }
  return estimates
}
