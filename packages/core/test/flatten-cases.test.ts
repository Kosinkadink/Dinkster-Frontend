/**
 * The flattening cases the engine checks too (Dinkster
 * `tests/fixtures/flatten_v2.json`, copied byte for byte),
 * so the engine and the editor give one node the same flattened ids.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseDinksterSchema } from '../src/schema/dinkster-wire.js'
import { elabInputsOf, elabOutputsOf, elaborateInterface, type Connectivity } from '../src/schema/elaborate.js'
import { canonicalTypeIdOf } from '../src/schema/model.js'
import { solveGraphTypes } from '../src/schema/solve.js'
import { asGraphDefId, asNodeId } from '../src/ids.js'
import type { DynamicPortState, GraphDef, Json } from '../src/format/document.js'

const FIXTURE = new URL('./fixtures/flatten_v2.json', import.meta.url)

interface FlattenCase {
  readonly id: string
  readonly body: readonly unknown[]
  readonly stored: readonly (readonly [string, Json])[]
  readonly members: Readonly<Record<string, readonly string[]>>
  readonly choices: Readonly<Record<string, string>>
  readonly outcome: 'flattened' | 'refused' | 'refused-at-load'
  readonly message?: string
  readonly inputs?: readonly (readonly [string, string, boolean, Json])[]
  readonly outputs?: readonly string[]
  readonly outputTypes?: readonly string[]
  readonly chose?: Readonly<Record<string, string>>
  /** Each automatic field with nothing stored and no wire: its value in use and where it came from. */
  readonly automatic?: Readonly<Record<string, readonly [Json, 'worked-out' | 'default']>>
  /** The automatic fields whose lookup is called. */
  readonly lookupCalls?: readonly string[]
}

const bytes = readFileSync(FIXTURE)
const cases = (JSON.parse(bytes.toString('ascii')) as { cases: FlattenCase[] }).cases

/**
 * The document state that gives the case's run: values and wires as stored,
 * a group's member keys in the order the run names them (its member list
 * first, then keys found only in stored ids, the engine's discovery rule), and each choice's key.
 */
function documentOf(testCase: FlattenCase): {
  values: Record<string, Json>
  dynamic: Record<string, DynamicPortState>
  connectivity: Connectivity
} {
  const values: Record<string, Json> = {}
  const wired = new Set<string>()
  for (const [id, value] of testCase.stored) {
    if (typeof value === 'object' && value !== null && !Array.isArray(value) && (value as { link?: unknown }).link === true) wired.add(id)
    else values[id] = value
  }
  const named = [...testCase.stored.map(([id]) => id), ...Object.keys(testCase.choices)]
  const dynamic: Record<string, { members?: string[]; selected?: string }> = {}
  const prefixes = new Set<string>()
  for (const id of [...named, ...Object.keys(testCase.members)]) {
    const parts = id.split('.')
    for (let end = 1; end <= parts.length; end++) prefixes.add(parts.slice(0, end).join('.'))
  }
  for (const path of prefixes) {
    const found = [...new Set(testCase.members[path] ?? [])]
    for (const id of named) {
      if (!id.startsWith(`${path}.`)) continue
      const key = id.slice(path.length + 1).split('.')[0]!
      if (key !== '' && !found.includes(key)) found.push(key)
    }
    if (found.length > 0) dynamic[path] = { members: found }
  }
  for (const [path, key] of Object.entries(testCase.choices)) dynamic[path] = { ...dynamic[path], selected: key }
  return {
    values,
    dynamic,
    connectivity: { isInputConnected: (port) => wired.has(port), isOutputConnected: () => false },
  }
}

describe('flattening cases shared with the engine', () => {
  for (const testCase of cases) {
    it(testCase.id, () => {
      const parsed = parseDinksterSchema('cases.node', { schemaVersion: 2, nodeType: 'cases.node', body: testCase.body })
      if (testCase.outcome === 'refused-at-load') {
        expect(parsed.schema).toBeUndefined()
        expect(parsed.diagnostics.map((d) => d.message).join('\n')).toContain(testCase.message!)
        return
      }
      expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
      const { values, dynamic, connectivity } = documentOf(testCase)
      const retained = elaborateInterface(parsed.schema!, { values, dynamic }, connectivity, { promoteGhosts: false })
      // Engine fixtures submit closed choices even without a payload. Mark only
      // those non-defaulted pins supplied; never invent a wire or override an
      // unlinked default with the retained editor selection.
      for (const input of elabInputsOf(retained)) {
        if (input.origin.kind === 'slot' && input.origin.selected !== undefined && !input.origin.defaulted &&
            !Object.hasOwn(values, input.address.port) && !connectivity.isInputConnected(input.address.port)) values[input.address.port] = null
      }
      const elaborated = elaborateInterface(parsed.schema!, { values, dynamic }, connectivity, { promoteGhosts: false })
      const errors = elaborated.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)
      if (testCase.outcome === 'refused') {
        expect(errors.length).toBeGreaterThan(0)
        const removed = elaborated.diagnostics.filter((d) => d.code === 'elab.slot.removedVariant')
          .map((d) => `unknown variant '${String(d.data?.['removed'])}'`)
        expect([...errors, ...removed].join('\n')).toContain(testCase.message!)
        return
      }
      expect(errors).toEqual([])
      const retainedSlots = Object.fromEntries(elabInputsOf(retained).flatMap((input) =>
        input.origin.kind === 'slot' && input.origin.selected !== undefined ? [[input.address.port, input.origin.selected]] : []))
      // Facts and led choices must already agree before supplying a payload.
      expect({ ...retainedSlots, ...retained.choices }).toEqual(testCase.chose)
      const byId = <T extends readonly unknown[]>(a: T, b: T): number => String(a[0]).localeCompare(String(b[0]))
      const inputs = elabInputsOf(elaborated)
        .filter((input) => input.apiName !== undefined)
        .map((input) => {
          const origin = input.origin
          const type = origin.kind === 'slot' ? origin.variants?.find((variant) => variant.key === origin.selected)?.type ?? input.spec.type : input.spec.type
          return [input.apiName!, canonicalTypeIdOf(type) ?? null, !input.spec.optional,
            (input.spec.widget?.default ?? input.spec.ext?.['default'] ?? null) as Json] as const
        })
      expect([...inputs].sort(byId)).toEqual([...testCase.inputs!].sort(byId))
      const outputs = elabOutputsOf(elaborated).filter((output) => output.wireable !== false).map((output) => output.spec.id)
      expect([...outputs].sort()).toEqual([...testCase.outputs!].sort())
      const selected = Object.fromEntries(elabInputsOf(elaborated).flatMap((input) =>
        input.origin.kind === 'slot' && input.origin.selected !== undefined ? [[input.address.port, input.origin.selected]] : []))
      expect({ ...selected, ...elaborated.choices }).toEqual(testCase.chose)
      if (testCase.outputTypes !== undefined) {
        const id = asNodeId('case')
        const graph: GraphDef = { id: asGraphDefId('case'), name: 'case', nodes: { [id]: { id, type: parsed.schema!.type, values, dynamic } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 }
        const solved = solveGraphTypes(graph, () => parsed.schema!, { connectivityOf: () => connectivity, promoteGhosts: false })
        expect(elabOutputsOf(elaborated).filter((output) => output.wireable !== false)
          .map((output) => canonicalTypeIdOf(solved.portTypeOf(id, 'output', output.spec.id) ?? output.spec.type))).toEqual(testCase.outputTypes)
      }
      if (testCase.automatic !== undefined) {
        const automatic = Object.fromEntries(elabInputsOf(elaborated).flatMap((input) =>
          input.automatic === undefined ? [] : [[input.address.port, [input.automatic.value, input.automatic.state === 'worked-out' ? 'worked-out' : 'default']]]))
        expect(automatic).toEqual(testCase.automatic)
      }
      if (testCase.lookupCalls !== undefined) {
        expect(elabInputsOf(elaborated).filter((input) => input.automatic?.call !== undefined).map((input) => input.address.port))
          .toEqual(testCase.lookupCalls)
      }
    })
  }
})
