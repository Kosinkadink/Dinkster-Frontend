/** Import-only graph rewrites. Saved native documents never execute these rules. */
import type { Json } from '../format/document.js'
import { ownJson } from '../format/json.js'
import type { MappingSource, ValueTransform } from './model.js'

export interface ReplacementJoin {
  readonly input: string
  readonly output: string
}

export interface JoinReplacementRule {
  readonly kind: 'join'
  readonly from: string
  readonly apply: 'automatic' | 'fix'
  readonly joins: readonly ReplacementJoin[]
  readonly sourceBody: readonly Json[]
  readonly fromVersion?: string
  readonly fromSignature?: string
}

export type LoopPredicate =
  | { readonly kind: 'always' }
  | { readonly kind: 'inputConnected' | 'valuePresent'; readonly node: 'open' | 'close'; readonly input: string }
  | { readonly kind: 'valueEquals'; readonly node: 'open' | 'close'; readonly input: string; readonly value: Json }
  | { readonly kind: 'inputTypeIs'; readonly node: 'open' | 'close'; readonly input: string; readonly type: string }
  | { readonly kind: 'not'; readonly of: LoopPredicate }
  | { readonly kind: 'all' | 'any'; readonly of: readonly LoopPredicate[] }

export type LoopMapping =
  | Extract<MappingSource, { kind: 'constant' }>
  | (Exclude<MappingSource, { kind: 'constant' }> & { readonly node: 'open' | 'close' })
  | { readonly kind: 'output'; readonly node: string; readonly output: string }

export interface LoopOutput { readonly node: string; readonly output: string }
export interface LoopInput { readonly node: string; readonly input: string }

export interface RepeatRecipe {
  readonly count?: LoopMapping
  readonly elements?: readonly { readonly id: string; readonly source: LoopMapping; readonly current: LoopOutput }[]
  readonly state?: readonly { readonly id: string; readonly initial: LoopMapping; readonly current: LoopOutput; readonly next: LoopInput | LoopOutput }[]
  readonly index?: readonly LoopOutput[]
  readonly openOutputs?: readonly { readonly target: LoopOutput; readonly source: LoopOutput }[]
  readonly closeOutputs?: readonly { readonly target: LoopOutput; readonly source: LoopOutput }[]
  readonly until?: string
  readonly outputs: readonly {
    readonly id: string
    readonly source: LoopInput | LoopOutput
    readonly mode: 'gather' | 'compact' | 'flatten' | 'last' | 'state'
    readonly statePort?: string
    readonly target?: LoopOutput
  }[]
}

export type RepeatReplacementCase =
  | { readonly when?: LoopPredicate; readonly unsupported: string }
  | {
      readonly when?: LoopPredicate
      readonly warning?: string
      readonly repeat: RepeatRecipe
      readonly nodes?: Readonly<Record<string, {
        readonly type: string
        readonly scope: 'body' | 'outside'
        readonly values?: Readonly<Record<string, Json>>
        readonly inputs?: Readonly<Record<string, LoopMapping>>
      }>>
      readonly links?: readonly { readonly from: LoopOutput; readonly to: LoopInput }[]
    }

export interface RepeatReplacementRule {
  readonly kind: 'repeat'
  readonly from: string
  readonly open: string
  readonly pairing: { readonly kind: 'dataflow' } | { readonly kind: 'link'; readonly input: string; readonly output: string }
  readonly sourceBody: readonly Json[]
  readonly openBody: readonly Json[]
  readonly cases: readonly RepeatReplacementCase[]
  readonly note?: string
  readonly fromVersion?: string
  readonly fromSignature?: string
}

export type ImportRule = RepeatReplacementRule | JoinReplacementRule

const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const hasKind = (v: Record<string, unknown>, kind: string): boolean => {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(v, 'kind')
    return descriptor !== undefined && 'value' in descriptor && descriptor.value === kind
  } catch {
    return false
  }
}
const fields = (v: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean =>
  required.every((key) => key in v) && Object.keys(v).every((key) => required.includes(key) || optional.includes(key))

export const isReplacementJoins = (v: unknown): v is readonly ReplacementJoin[] =>
  Array.isArray(v) && v.every((join) => object(join) && fields(join, ['input', 'output']) && text(join.input) && text(join.output)) &&
  new Set(v.map((join: ReplacementJoin) => join.output)).size === v.length

const port = (v: unknown, direction: 'input' | 'output', nodes: ReadonlySet<string>): boolean =>
  object(v) && fields(v, ['node', direction]) && text(v.node) && nodes.has(v.node) && text(v[direction])

const transform = (v: unknown): v is ValueTransform => {
  if (!object(v)) return false
  if (v.kind === 'enumRename') return fields(v, ['kind', 'map']) && object(v.map) && Object.values(v.map).every((item) => typeof item === 'string')
  if (v.kind === 'scale') return fields(v, ['kind', 'factor'], ['offset']) && typeof v.factor === 'number' && Number.isFinite(v.factor) &&
    (!('offset' in v) || (typeof v.offset === 'number' && Number.isFinite(v.offset)))
  return v.kind === 'field' && fields(v, ['kind', 'path']) && Array.isArray(v.path) && v.path.length > 0 && v.path.every(text)
}

const mapping = (v: unknown, helpers: ReadonlySet<string>): boolean => {
  if (!object(v)) return false
  if (v.kind === 'output') return fields(v, ['kind', 'node', 'output']) && text(v.node) && helpers.has(v.node) && text(v.output)
  if (v.kind === 'constant') return fields(v, ['kind', 'value'])
  return ['copy', 'link', 'value'].includes(String(v.kind)) && fields(v, ['kind', 'node', 'input'], v.kind === 'value' ? ['transform'] : []) &&
    (v.node === 'open' || v.node === 'close') && text(v.input) && (!('transform' in v) || transform(v.transform))
}

const historicalInput = (rows: readonly unknown[], path: readonly string[]): boolean => rows.some((row) => {
  if (!object(row)) return false
  if (row.kind === 'section' || row.kind === 'row') return Array.isArray(row.rows) && historicalInput(row.rows, path)
  if (row.id !== path[0]) return false
  if (path.length === 1) return row.kind === 'input' || row.kind === 'state' || row.kind === 'typeChoice'
  const nested = row.kind === 'choice' ? [row.shared, ...(Array.isArray(row.options) ? row.options.map((option) => object(option) ? option.rows : []) : [])]
    : row.kind === 'typeChoice' ? [row.rows, ...(Array.isArray(row.variants) ? row.variants.map((variant) => object(variant) ? variant.rows : []) : [])] : []
  return nested.some((children) => Array.isArray(children) && historicalInput(children, path.slice(1)))
})

const predicate = (v: unknown, bodies: { open: readonly unknown[]; close: readonly unknown[] }): boolean => {
  if (!object(v)) return false
  if (v.kind === 'always') return fields(v, ['kind'])
  if (v.kind === 'not') return fields(v, ['kind', 'of']) && predicate(v.of, bodies)
  if (v.kind === 'all' || v.kind === 'any') return fields(v, ['kind', 'of']) && Array.isArray(v.of) && v.of.every((child) => predicate(child, bodies))
  if (v.kind === 'inputTypeIs') return fields(v, ['kind', 'node', 'input', 'type']) &&
    (v.node === 'open' || v.node === 'close') && text(v.input) && text(v.type) && !/[*,\s]/.test(v.type) &&
    historicalInput(bodies[v.node], v.input.split('.'))
  return ['inputConnected', 'valuePresent', 'valueEquals'].includes(String(v.kind)) &&
    fields(v, v.kind === 'valueEquals' ? ['kind', 'node', 'input', 'value'] : ['kind', 'node', 'input']) &&
    (v.node === 'open' || v.node === 'close') && text(v.input)
}

const uniqueIds = (v: readonly unknown[]): boolean =>
  v.every((row) => object(row) && text(row.id)) && new Set(v.map((row) => (row as { id: string }).id)).size === v.length

const repeatCase = (v: unknown, bodies: { open: readonly unknown[]; close: readonly unknown[] }): boolean => {
  if (!object(v) || !fields(v, [], ['when', 'warning', 'unsupported', 'repeat', 'nodes', 'links'])) return false
  if ('when' in v && !predicate(v.when, bodies)) return false
  if ('warning' in v && !text(v.warning)) return false
  if ('unsupported' in v) return fields(v, ['unsupported'], ['when']) && text(v.unsupported)
  if (!object(v.repeat)) return false
  const nodes = 'nodes' in v ? v.nodes : {}
  if (!object(nodes) || Object.keys(nodes).some((key) => !text(key) || ['open', 'close', '$repeat', '$index'].includes(key))) return false
  const helpers = new Set([...Object.keys(nodes), '$index'])
  for (const node of Object.values(nodes)) {
    if (!object(node) || !fields(node, ['type', 'scope'], ['values', 'inputs']) || !text(node.type) ||
      (node.scope !== 'body' && node.scope !== 'outside') || ('values' in node && !object(node.values)) || ('inputs' in node && !object(node.inputs))) return false
    if (!Object.values(node.inputs ?? {}).every((source) => mapping(source, helpers))) return false
  }
  const r = v.repeat
  if (!fields(r, ['outputs'], ['count', 'elements', 'state', 'index', 'openOutputs', 'closeOutputs', 'until'])) return false
  if ('count' in r && !mapping(r.count, helpers)) return false
  const elements = 'elements' in r ? r.elements : [], states = 'state' in r ? r.state : [], index = 'index' in r ? r.index : []
  if (!Array.isArray(elements) || !Array.isArray(states) || !Array.isArray(index) || !uniqueIds([...elements, ...states])) return false
  const open = new Set(['open']), close = new Set(['close'])
  for (const e of elements) if (!object(e) || !fields(e, ['id', 'source', 'current']) || !mapping(e.source, helpers) || !port(e.current, 'output', open)) return false
  const bodyHelpers = new Set(Object.entries(nodes).filter(([, node]) => object(node) && node.scope === 'body').map(([name]) => name))
  for (const s of states) if (!object(s) || !fields(s, ['id', 'initial', 'current', 'next']) || !mapping(s.initial, helpers) ||
    !port(s.current, 'output', open) || !(port(s.next, 'input', close) || port(s.next, 'output', bodyHelpers))) return false
  if ('openOutputs' in r && (!Array.isArray(r.openOutputs) || !r.openOutputs.every((row) => object(row) &&
    fields(row, ['target', 'source']) && port(row.target, 'output', open) && port(row.source, 'output', bodyHelpers)))) return false
  const outsideHelpers = new Set(Object.entries(nodes).filter(([, node]) => object(node) && node.scope === 'outside').map(([name]) => name))
  if ('closeOutputs' in r && (!Array.isArray(r.closeOutputs) || !r.closeOutputs.every((row) => object(row) &&
    fields(row, ['target', 'source']) && port(row.target, 'output', close) && port(row.source, 'output', outsideHelpers)))) return false
  if (!index.every((source) => port(source, 'output', open)) || !Array.isArray(r.outputs) || !uniqueIds(r.outputs)) return false
  const stateIds = new Set(states.map((s: { id: string }) => s.id))
  for (const output of r.outputs) {
    if (!object(output) || !fields(output, ['id', 'source', 'mode'], ['target', 'statePort']) || !object(output.source)) return false
    if ('input' in output.source ? !port(output.source, 'input', close) : !port(output.source, 'output', helpers)) return false
    if (!['gather', 'compact', 'flatten', 'last', 'state'].includes(String(output.mode))) return false
    if (output.mode === 'state' ? !text(output.statePort) || !stateIds.has(output.statePort) : 'statePort' in output) return false
    if ('target' in output && !port(output.target, 'output', close)) return false
  }
  if ('until' in r && (!text(r.until) || !r.outputs.some((output: { id: string }) => output.id === r.until))) return false
  if (!('count' in r) && elements.length === 0 && !('until' in r)) return false
  const links = 'links' in v ? v.links : []
  return Array.isArray(links) && links.every((link) => object(link) && fields(link, ['from', 'to']) &&
    port(link.from, 'output', new Set([...helpers, 'open', 'close', '$repeat'])) && port(link.to, 'input', new Set([...Object.keys(nodes), '$repeat'])))
}

export const isRepeatReplacementRule = (v: unknown): v is RepeatReplacementRule => {
  if (!object(v) || !hasKind(v, 'repeat') || !ownJson(v, { undefinedProps: 'reject' }).ok || !fields(v, ['kind', 'from', 'open', 'pairing', 'sourceBody', 'openBody', 'cases'], ['note', 'fromVersion', 'fromSignature'])) return false
  for (const key of ['from', 'open', 'note', 'fromVersion', 'fromSignature']) if (key in v && !text(v[key])) return false
  if (v.from === v.open || !object(v.pairing)) return false
  if (v.pairing.kind === 'dataflow') { if (!fields(v.pairing, ['kind'])) return false }
  else if (v.pairing.kind !== 'link' || !fields(v.pairing, ['kind', 'input', 'output']) || !text(v.pairing.input) || !text(v.pairing.output)) return false
  for (const key of ['sourceBody', 'openBody']) if (!Array.isArray(v[key]) || !v[key].every((row: unknown) => object(row) && text(row.kind))) return false
  if (!Array.isArray(v.cases) || v.cases.length === 0 || !v.cases.every((branch) =>
    repeatCase(branch, { open: v.openBody as unknown[], close: v.sourceBody as unknown[] }))) return false
  const last = v.cases.at(-1) as { when?: { kind: string } }
  return last.when === undefined || last.when.kind === 'always'
}

export const isJoinReplacementRule = (v: unknown): v is JoinReplacementRule => {
  if (!object(v) || !hasKind(v, 'join') || !ownJson(v, { undefinedProps: 'reject' }).ok || !fields(v, ['kind', 'from', 'apply', 'joins', 'sourceBody'], ['fromVersion', 'fromSignature']) ||
    !text(v.from) || (v.apply !== 'automatic' && v.apply !== 'fix') || !isReplacementJoins(v.joins) || !Array.isArray(v.sourceBody)) return false
  return ['fromVersion', 'fromSignature'].every((key) => !(key in v) || text(v[key])) &&
    v.sourceBody.every((row: unknown) => object(row) && text(row.kind))
}

export const isImportRule = (v: unknown): v is ImportRule => isRepeatReplacementRule(v) || isJoinReplacementRule(v)
