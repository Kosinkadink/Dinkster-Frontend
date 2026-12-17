import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  FORMULA_LANGUAGE_VERSION,
  Formula,
  FormulaRefused,
  FormulaTable,
  UNKNOWN,
  type FormulaNameKind,
  type FormulaScalar,
  type FormulaScope,
  type FormulaTableValue,
  type FormulaValue,
  type FormulaValues,
  type Unknown,
} from '../src/mirror/formula.js'

// The engine checks the same file (Dinkster tests/fixtures/formula_v1.json),
// so a formula gives the same answer in the editor and when a run is submitted.
const VECTORS_SHA256 = 'daa41745f0880c7f57ff5709a3b7495376dac579b3e04c118c260ed1307b68a2'
const vectorBytes = readFileSync(new URL('./fixtures/formula_v1.json', import.meta.url))

type Encoded = Readonly<Record<string, unknown>>

interface VectorCase {
  readonly id: string
  readonly formula: string
  readonly outcome: 'value' | 'unknown' | 'failed' | 'refused'
  readonly value?: Encoded
  readonly scope?: {
    readonly names?: Readonly<Record<string, FormulaNameKind>>
    readonly inputs?: readonly string[]
    readonly assets?: readonly string[]
    readonly tables?: Readonly<Record<string, Encoded>>
    readonly derived?: Readonly<Record<string, string>>
    readonly in_member?: boolean
    readonly in_on_edit?: boolean
  }
  readonly values?: EncodedValues
}

interface EncodedValues {
  readonly values?: Readonly<Record<string, Encoded | 'unknown'>>
  readonly linked?: Readonly<Record<string, boolean>>
  readonly linked_types?: Readonly<Record<string, string | null>>
  readonly group_sizes?: Readonly<Record<string, number>>
  readonly member_index?: number | null
  readonly member_key?: string | null
  readonly facts?: readonly (readonly [string, string, Encoded])[]
  /** A host's place counts: input name, subfolders included, count. */
  readonly file_counts?: readonly (readonly [string, boolean, number])[]
  readonly previous?: EncodedValues
}

function decode(data: Encoded): FormulaTableValue {
  const [[tag, body]] = Object.entries(data) as [[string, unknown]]
  switch (tag) {
    case 'none':
      return null
    case 'bool':
      return body as boolean
    case 'int': {
      const hex = body as string
      return hex.startsWith('-') ? -BigInt(hex.slice(1)) : BigInt(hex)
    }
    case 'float': {
      const view = new DataView(new ArrayBuffer(8))
      view.setBigUint64(0, BigInt(`0x${body as string}`))
      return view.getFloat64(0)
    }
    case 'text':
      return body as string
    case 'list':
      return Object.freeze((body as Encoded[]).map((item) => decode(item) as FormulaScalar))
    case 'table':
      return new FormulaTable(
        (body as [Encoded, Encoded][]).map(([key, value]) => [decode(key) as string | bigint, decode(value)]),
      )
  }
  throw new Error(`bad encoding ${JSON.stringify(data)}`)
}

/** Equal in value and type, floats bit for bit. */
function same(actual: FormulaValue, expected: FormulaTableValue): boolean {
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      actual.every((item: FormulaScalar, index) => same(item, expected[index]!))
    )
  }
  if (typeof actual !== typeof expected || Array.isArray(actual)) return false
  return Object.is(actual, expected)
}

function show(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item))
}

function valuesOf(data: EncodedValues): FormulaValues {
  return {
    values: new Map<string, FormulaValue | Unknown>(
      Object.entries(data.values ?? {}).map(([name, value]) => [
        name,
        value === 'unknown' ? UNKNOWN : (decode(value) as FormulaValue),
      ]),
    ),
    linked: new Map(Object.entries(data.linked ?? {})),
    linkedTypes: new Map(Object.entries(data.linked_types ?? {})),
    groupSizes: new Map(Object.entries(data.group_sizes ?? {})),
    memberIndex: data.member_index ?? null,
    memberKey: data.member_key ?? null,
    facts: new Map((data.facts ?? []).map(([fact, name, value]) => [`${fact}(${name})`, decode(value) as FormulaValue])),
    ...(data.previous !== undefined ? { previous: valuesOf(data.previous) } : {}),
    ...(data.file_counts === undefined || data.file_counts.length === 0 ? {} : {
      fileCount: (name: string, recursive: boolean) => {
        const row = data.file_counts!.find(([input, subfolders]) => input === name && subfolders === recursive)
        return row === undefined ? undefined : BigInt(row[2])
      },
    }),
  }
}

function run(testCase: VectorCase): string | undefined {
  const scopeData = testCase.scope ?? {}
  const scope = {
    names: new Map(Object.entries(scopeData.names ?? {})),
    inputs: new Set(scopeData.inputs ?? []),
    assets: new Set(scopeData.assets ?? []),
    tables: new Map(Object.entries(scopeData.tables ?? {}).map(([name, table]) => [name, decode(table)])),
    derived: new Map(Object.entries(scopeData.derived ?? {})),
    inMember: scopeData.in_member ?? false,
    inOnEdit: scopeData.in_on_edit ?? false,
  }
  const values = valuesOf(testCase.values ?? {})
  const expected = testCase.outcome
  let formula: Formula
  try {
    formula = Formula.parse(testCase.formula, scope)
  } catch (error) {
    if (!(error instanceof FormulaRefused)) return `threw ${String(error)}`
    return expected === 'refused' ? undefined : `refused (${error.message}), expected ${expected}`
  }
  if (expected === 'refused') return 'accepted, expected refused'
  const result = formula.evaluate(values)
  if (result.kind === 'unknown') return expected === 'unknown' ? undefined : `unknown, expected ${expected}`
  if (result.kind === 'failed') {
    return expected === 'failed' ? undefined : `failed (${result.reason}), expected ${expected}`
  }
  if (expected !== 'value') return `value ${show(result.value)}, expected ${expected}`
  const wanted = decode(testCase.value!)
  return same(result.value, wanted) ? undefined : `value ${show(result.value)}, expected ${show(wanted)}`
}

describe('formula vector file', () => {
  it('evaluates list bounds and pairing from held counts without reading opaque values', () => {
    const scope: FormulaScope = {
      names: new Map([['left', 'opaque'], ['right', 'opaque'], ['index', 'int']]),
      inputs: new Set(['left', 'right', 'index']),
    }
    const bounds = Formula.parse('-list_count(left) <= index < list_count(left)', scope)
    const paired = Formula.parse('list_count(left) == list_count(right)', scope)
    const available = Formula.parse('known(list_count(left))', scope)
    for (const [index, expected] of [[-5n, false], [-4n, true], [3n, true], [4n, false]] as const) {
      const values: FormulaValues = {
        values: new Map([['index', index]]),
        facts: new Map([['list_count(left)', 4n], ['list_count(right)', 3n]]),
      }
      expect(bounds.evaluate(values)).toEqual({ kind: 'value', value: expected })
      expect(paired.evaluate(values)).toEqual({ kind: 'value', value: false })
      expect(available.evaluate(values)).toEqual({ kind: 'value', value: true })
    }
    const empty: FormulaValues = { values: new Map([['index', 0n]]), facts: new Map([['list_count(left)', 0n]]) }
    expect(bounds.evaluate(empty)).toEqual({ kind: 'value', value: false })
    expect(available.evaluate(empty)).toEqual({ kind: 'value', value: true })
    expect(paired.evaluate(empty)).toEqual({ kind: 'unknown' })
    expect(bounds.evaluate({ values: new Map([['index', 0n]]) })).toEqual({ kind: 'unknown' })
    expect(available.evaluate({})).toEqual({ kind: 'value', value: false })
    expect(paired.evaluate({ facts: new Map([['list_count(left)', 4n], ['list_count(right)', 4n]]) }))
      .toEqual({ kind: 'value', value: true })
    for (const text of ['list_count(missing)', 'list_count("left")', 'len(left)']) {
      expect(() => Formula.parse(text, scope)).toThrow(FormulaRefused)
    }
  })

  it('enumerates ordered group keys without treating an inactive group as empty', () => {
    const scope = { names: new Map<string, FormulaNameKind>([['layers', 'group'], ['mode.layers', 'group'], ['count', 'int']]) }
    const formula = Formula.parse('join(",", keys(layers))', scope)
    expect(formula.evaluate({ groupKeys: new Map([['layers', ['layer9', 'layer2']]]) }))
      .toEqual({ kind: 'value', value: 'layer9,layer2' })
    expect(formula.evaluate({ groupKeys: new Map([['layers', []]]) }))
      .toEqual({ kind: 'value', value: '' })
    expect(formula.evaluate({ })).toEqual({ kind: 'unknown' })
    expect(Formula.parse('keys(mode.layers)', scope).evaluate({ groupKeys: new Map([['mode.layers', ['blue', 'red']]]) }))
      .toEqual({ kind: 'value', value: ['blue', 'red'] })
    for (const text of ['keys(count)', 'keys(missing)', 'keys("layers")', 'keys([])']) {
      expect(() => Formula.parse(text, scope)).toThrow('keys() takes the name of a group')
    }
    expect([...formula.uses().names]).toEqual(['layers'])
  })
  it('preserves primitive kinds and lazy unknowns in mirror-only aliases', () => {
    const scope: FormulaScope = { names: new Map(), mirrorNames: new Map([['value', 'scalar'], ['items', 'list']]) }
    const scalar = Formula.parse('value', scope)
    const mixed = [2n ** 80n + 1n, 2, true, 'text', null] as const
    for (const value of mixed) {
      expect(scalar.evaluate({ values: new Map([['value', value]]) })).toEqual({ kind: 'value', value })
    }
    expect(Formula.parse('items', scope).evaluate({ values: new Map([['items', mixed]]) }))
      .toEqual({ kind: 'value', value: mixed })
    for (const value of [UNKNOWN, [], [1n]] as const) {
      expect(scalar.evaluate({ values: new Map([['value', value]]) })).toEqual({ kind: 'unknown' })
    }
    for (const value of [null, [[1n]], [UNKNOWN]] as const) {
      expect(Formula.parse('items', scope).evaluate({ values: new Map([['items', value as FormulaValue]]) }))
        .toEqual({ kind: 'unknown' })
    }
    expect(Formula.parse('42 if True else value', scope).evaluate({})).toEqual({ kind: 'value', value: 42n })
    expect(scalar.evaluate({})).toEqual({ kind: 'unknown' })
    expect(() => Formula.parse('value', { names: new Map() })).toThrow('unknown name "value"')
  })

  it('memoizes shared derived availability without reusing it for demanded reads', () => {
    const derived = new Map([['d0', 'value']])
    for (let index = 1; index <= 12; index++) derived.set(`d${index}`, `d${index - 1} + d${index - 1}`)
    const scope = { names: new Map<string, FormulaNameKind>([['value', 'int']]), derived }
    let reads = 0
    expect(Formula.parse('known(d12)', scope).evaluate({ read: () => { reads++; return 1n } }))
      .toEqual({ kind: 'value', value: true })
    expect(reads).toBe(1)
    expect(Formula.parse('int(known(d12)) + d12', scope).evaluate({
      read: (_name, availability) => availability ? UNKNOWN : 1n,
    })).toEqual({ kind: 'value', value: 4096n })
  })

  it('is the file the engine checks, for this language version', () => {
    expect(createHash('sha256').update(vectorBytes).digest('hex')).toBe(VECTORS_SHA256)
    expect((JSON.parse(vectorBytes.toString('ascii')) as { language: number }).language).toBe(
      FORMULA_LANGUAGE_VERSION,
    )
  })

  it('names a refused character by code point and character position', () => {
    const scope = { names: new Map() }
    // A no-break space looks like a space to the author.
    expect(() => Formula.parse('1 +\u00a02', scope)).toThrow(/U\+00A0 at position 4/)
    // Positions count characters, so a character outside the Basic Multilingual Plane is one.
    expect(() => Formula.parse("'\u{1f600}' +\r1", scope)).toThrow(/U\+000D at position 6/)
    expect(() => Formula.parse("'\u{1f600}' +\u00e91", scope)).toThrow(/U\+00E9 at position 6/)
  })

  it('uses whole clip counts without accepting invalid or missing counts', () => {
    const scope: FormulaScope = { names: new Map([['latent', 'opaque']]), inputs: new Set(['latent']) }
    const second = Formula.parse('max(0, clip_count(latent) - 2)', scope)
    const known = Formula.parse('known(clip_count(latent))', scope)
    for (const [count, remaining] of [[0n, 0n], [1n, 0n], [5n, 3n]] as const) {
      const facts = new Map<string, FormulaValue>([['clip_count(latent)', count]])
      expect(second.evaluate({ facts })).toEqual({ kind: 'value', value: remaining })
      expect(known.evaluate({ facts })).toEqual({ kind: 'value', value: true })
    }
    for (const count of [null, true, -1n, 2.5, '5', [5n]] as const) {
      const facts = new Map<string, FormulaValue>([['clip_count(latent)', count]])
      expect(second.evaluate({ facts })).toEqual({ kind: 'unknown' })
      expect(known.evaluate({ facts })).toEqual({ kind: 'value', value: false })
    }
    expect(second.evaluate({})).toEqual({ kind: 'unknown' })
  })

  it('keeps zero-frame guide cells out of frame range sums', () => {
    const scope: FormulaScope = { names: new Map([['latent', 'opaque']]), inputs: new Set(['latent']) }
    const count = Formula.parse('sum(frame_sizes(latent))', scope)
    const cut = Formula.parse('sum([frame_sizes(latent)[i] for i in range(2)])', scope)
    const known = Formula.parse('known(frame_sizes(latent))', scope)
    const facts = new Map<string, FormulaValue>([['frame_sizes(latent)', [1n, 4n, 0n, 3n, 0n]]])
    expect(count.evaluate({ facts })).toEqual({ kind: 'value', value: 8n })
    expect(cut.evaluate({ facts })).toEqual({ kind: 'value', value: 5n })
    expect(known.evaluate({ facts })).toEqual({ kind: 'value', value: true })
    expect(count.evaluate({ facts: new Map([['frame_sizes(latent)', []]]) })).toEqual({ kind: 'value', value: 0n })
    for (const fact of [null, '1,4', [true], [1.5], [-1n], ['4']] as const) {
      const facts = new Map<string, FormulaValue>([['frame_sizes(latent)', fact]])
      expect(count.evaluate({ facts })).toEqual({ kind: 'unknown' })
      expect(known.evaluate({ facts })).toEqual({ kind: 'value', value: false })
    }
    expect(count.evaluate({})).toEqual({ kind: 'unknown' })
  })

  it('gives every answer the engine gives', () => {
    const cases = (JSON.parse(vectorBytes.toString('ascii')) as { cases: VectorCase[] }).cases
    expect(cases.length).toBeGreaterThan(5000)
    const mismatches = cases.flatMap((testCase) => {
      const problem = run(testCase)
      return problem === undefined ? [] : [`${testCase.id} ${JSON.stringify(testCase.formula)}: ${problem}`]
    })
    expect(mismatches.slice(0, 50).join('\n')).toBe('')
    expect(mismatches).toHaveLength(0)
  })
})
