/**
 * Dependency-free runtime shape validator for the CURRENT workflow document
 * format (FORMAT_VERSION). Older versions must be migrated first.
 *
 * Semantically equivalent to WORKFLOW_SCHEMA (schema.ts) but produces
 * unified Diagnostics with JSON-path messages instead of ajv error objects.
 * The equivalence is enforced by test/format.schema.test.ts, which runs both
 * over the golden fixtures and a set of corrupted variants.
 *
 * Shape validation only: referential integrity (dangling links, recursion,
 * ID-cursor rules) is the invariant checker's job (../invariants.ts).
 * Unknown properties are allowed everywhere (additive-first policy).
 */

import { diag, type Diagnostic } from '../diagnostics.js'
import { isValidActorId } from '../ids.js'
import {
  FORMAT_VERSION,
  isValidExecutionTarget,
  regionContractShapeProblems,
  suppressedDeliveryKey,
  type SuppressedDelivery,
} from './document.js'

const CONTROLLER_MODES = new Set(['fixed', 'increment', 'decrement', 'randomize'])
const NODE_MODES = new Set(['active', 'muted', 'bypassed'])
const PREVIEW_MODES = new Set(['off', 'cheap', 'quality', 'auto'])

class ShapeChecker {
  readonly diags: Diagnostic[] = []

  fail(path: string, msg: string): false {
    this.diags.push(diag('error', 'import', 'doc.shape.invalid', `${path}: ${msg}`))
    return false
  }

  /** Plain object (not null, not array). */
  obj(v: unknown, path: string): v is Record<string, unknown> {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      return this.fail(path, 'expected an object')
    }
    return true
  }

  str(v: unknown, path: string, opts?: { nonEmpty?: boolean }): v is string {
    if (typeof v !== 'string') return this.fail(path, 'expected a string')
    if (opts?.nonEmpty && v.length === 0) return this.fail(path, 'expected a non-empty string')
    return true
  }

  optStr(v: unknown, path: string): boolean {
    return v === undefined || this.str(v, path)
  }

  num(v: unknown, path: string): v is number {
    // Finite only (CO2): Infinity round-trips through neither JSON nor the
    // wire; admitting it here would let it reach geometry and hashing.
    if (typeof v !== 'number' || !Number.isFinite(v)) return this.fail(path, 'expected a finite number')
    return true
  }

  int(v: unknown, path: string, min: number): v is number {
    // Safe integers only (CO7): 1e300 passes Number.isInteger but breaks
    // every +1 allocation cursor that trusts it.
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) {
      return this.fail(path, `expected a safe integer >= ${min}`)
    }
    return true
  }

  bool(v: unknown, path: string): v is boolean {
    if (typeof v !== 'boolean') return this.fail(path, 'expected a boolean')
    return true
  }

  optBool(v: unknown, path: string): boolean {
    if (v !== undefined && typeof v !== 'boolean') return this.fail(path, 'expected a boolean')
    return true
  }

  arr(v: unknown, path: string): v is readonly unknown[] {
    if (!Array.isArray(v)) return this.fail(path, 'expected an array')
    return true
  }

  optExt(v: unknown, path: string): boolean {
    return v === undefined || this.obj(v, path) !== false
  }
}

function checkPortRef(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  c.str(v['node'], `${path}.node`, { nonEmpty: true })
  c.str(v['port'], `${path}.port`, { nonEmpty: true })
}

function checkTypeExpr(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  switch (v['kind']) {
    case 'wildcard': return
    case 'concrete': c.str(v['name'], `${path}.name`, { nonEmpty: true }); return
    case 'union':
      if (c.arr(v['names'], `${path}.names`)) {
        if (v['names'].length < 2) c.fail(`${path}.names`, 'requires at least two names')
        v['names'].forEach((name, i) => c.str(name, `${path}.names[${i}]`, { nonEmpty: true }))
      }
      return
    case 'variable':
      c.str(v['templateId'], `${path}.templateId`, { nonEmpty: true })
      if (v['allowedTypes'] !== undefined && c.arr(v['allowedTypes'], `${path}.allowedTypes`)) v['allowedTypes'].forEach((type, i) => checkTypeExpr(c, type, `${path}.allowedTypes[${i}]`))
      return
    case 'list': case 'asset': case 'stream': checkTypeExpr(c, v['element'], `${path}.element`); return
    case 'tuple':
      if (c.arr(v['elements'], `${path}.elements`)) v['elements'].forEach((type, i) => checkTypeExpr(c, type, `${path}.elements[${i}]`))
      return
    case 'record':
      c.str(v['name'], `${path}.name`, { nonEmpty: true })
      if (v['displayName'] !== undefined) c.str(v['displayName'], `${path}.displayName`)
      if (v['templateId'] !== undefined) c.str(v['templateId'], `${path}.templateId`, { nonEmpty: true })
      if (c.arr(v['fields'], `${path}.fields`)) v['fields'].forEach((field, i) => {
        const at = `${path}.fields[${i}]`
        if (!c.obj(field, at)) return
        c.str(field['id'], `${at}.id`, { nonEmpty: true })
        c.str(field['name'], `${at}.name`, { nonEmpty: true })
        if (field['displayName'] !== undefined) c.str(field['displayName'], `${at}.displayName`)
        c.bool(field['optional'], `${at}.optional`)
        checkTypeExpr(c, field['type'], `${at}.type`)
      })
      return
    case 'record_field':
      c.str(v['input'], `${path}.input`, { nonEmpty: true })
      c.str(v['index'], `${path}.index`, { nonEmpty: true })
      return
    case 'tuple_element':
      c.optStr(v['input'], `${path}.input`)
      if (v['element'] !== undefined) checkTypeExpr(c, v['element'], `${path}.element`)
      if (typeof v['index'] === 'number') c.num(v['index'], `${path}.index`)
      else c.str(v['index'], `${path}.index`)
      return
    default: c.fail(`${path}.kind`, 'unknown type expression kind')
  }
}

function checkBoundaryBinding(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  const binding = v as Record<string, unknown>
  const kind = binding['kind']
  if (kind === 'unbound') {
    checkTypeExpr(c, binding['type'], `${path}.type`)
    if (binding['fromInput'] !== undefined) c.str(binding['fromInput'], `${path}.fromInput`, { nonEmpty: true })
    if (binding['viaReroute'] !== undefined) c.str(binding['viaReroute'], `${path}.viaReroute`, { nonEmpty: true })
    if (binding['fromInput'] !== undefined && binding['viaReroute'] !== undefined) c.fail(path, 'cannot source both an input and a junction')
    for (const field of ['node', 'port', 'tap']) {
      if (binding[field] !== undefined) c.fail(`${path}.${field}`, `invalid on kind '${kind}'`)
    }
    return
  }
  if (binding['viaReroute'] !== undefined) {
    c.str(binding['viaReroute'], `${path}.viaReroute`, { nonEmpty: true })
    if (kind !== 'port' && kind !== 'widgetTap') c.fail(`${path}.viaReroute`, "requires kind 'port' or 'widgetTap'")
  }
  if (kind === 'widgetTap') {
    c.str(binding['node'], `${path}.node`, { nonEmpty: true })
    c.str(binding['tap'], `${path}.tap`, { nonEmpty: true })
    if (binding['port'] !== undefined) c.fail(`${path}.port`, "invalid on kind 'widgetTap'")
    return
  }
  checkPortRef(c, v, path)
  if (binding['tap'] !== undefined) c.fail(`${path}.tap`, `invalid on kind '${String(kind)}'`)
  if (kind !== 'port' && kind !== 'construct') {
    c.fail(`${path}.kind`, "must be 'port', 'construct', 'widgetTap', or 'unbound'")
  }
}

function checkBoundaryItem(c: ShapeChecker, v: unknown, path: string, side: 'inputs' | 'outputs'): void {
  if (!c.obj(v, path)) return
  c.str(v['id'], `${path}.id`, { nonEmpty: true })
  c.optStr(v['displayName'], `${path}.displayName`)
  checkBoundaryBinding(c, v['binds'], `${path}.binds`)
  const primaryBinding = typeof v['binds'] === 'object' && v['binds'] !== null
    ? v['binds'] as Record<string, unknown>
    : undefined
  if (primaryBinding?.['fromInput'] !== undefined && side !== 'outputs') c.fail(`${path}.binds.fromInput`, 'only boundary outputs can pass through an input')
  if (primaryBinding?.['kind'] === 'unbound') {
    if (v['alsoBinds'] !== undefined) c.fail(`${path}.alsoBinds`, 'an unattached boundary cannot fan out')
    if (v['promoted'] !== undefined) c.fail(`${path}.promoted`, 'an unattached boundary has no widget to promote')
  }
  if (primaryBinding?.['kind'] === 'widgetTap' && side === 'inputs') {
    c.fail(`${path}.binds.kind`, "kind 'widgetTap' is output-side only")
  }
  // Fan-out (alsoBinds): input-side only, entries match the primary binding
  // kind, are non-empty when present (canonical form omits an empty list),
  // and no target may repeat another (including the primary).
  const alsoBinds = v['alsoBinds']
  if (alsoBinds !== undefined) {
    if (side === 'outputs') {
      c.fail(`${path}.alsoBinds`, 'invalid on boundary outputs (an output has exactly one source)')
    }
    const primary = v['binds']
    const primaryKind = typeof primary === 'object' && primary !== null
      ? (primary as Record<string, unknown>)['kind']
      : undefined
    if (c.arr(alsoBinds, `${path}.alsoBinds`)) {
      if (alsoBinds.length === 0) c.fail(`${path}.alsoBinds`, 'must be non-empty when present (omit for a single binding)')
      const targetKey = (b: unknown): string | undefined => {
        if (typeof b !== 'object' || b === null) return undefined
        const o = b as Record<string, unknown>
        if (typeof o['node'] !== 'string' || typeof o['port'] !== 'string') return undefined
        return `${o['node']}\u0000${o['port']}`
      }
      const seen = new Set<string>()
      const primaryKey = targetKey(primary)
      if (primaryKey !== undefined) seen.add(primaryKey)
      alsoBinds.forEach((b, i) => {
        checkBoundaryBinding(c, b, `${path}.alsoBinds[${i}]`)
        if (typeof b === 'object' && b !== null && (b as Record<string, unknown>)['kind'] !== primaryKind) {
          c.fail(`${path}.alsoBinds[${i}]`, `must match primary binding kind '${String(primaryKind)}'`)
        }
        const key = targetKey(b)
        if (key === undefined) return
        if (seen.has(key)) c.fail(`${path}.alsoBinds[${i}]`, 'duplicate fan-out target (same node/port as the primary or a previous entry)')
        seen.add(key)
      })
    }
  }
  c.optBool(v['promoted'], `${path}.promoted`)
  if (v['wireHidden'] !== undefined && v['wireHidden'] !== true) c.fail(`${path}.wireHidden`, 'must be true when present')
  if (v['tooltip'] !== undefined) c.str(v['tooltip'], `${path}.tooltip`, { nonEmpty: true })
  const limits = v['limits']
  if (limits !== undefined && c.obj(limits, `${path}.limits`)) {
    const bounds = limits as Record<string, unknown>
    if (Object.keys(bounds).some((key) => key !== 'min' && key !== 'max')) c.fail(`${path}.limits`, 'only min and max are allowed')
    if (bounds['min'] === undefined && bounds['max'] === undefined) c.fail(`${path}.limits`, 'must set min, max or both (omit for no limits)')
    if (bounds['min'] !== undefined) c.num(bounds['min'], `${path}.limits.min`)
    if (bounds['max'] !== undefined) c.num(bounds['max'], `${path}.limits.max`)
    if (side === 'outputs') c.fail(`${path}.limits`, 'invalid on boundary outputs')
  }
  const visible = v['visible']
  if (visible !== undefined && c.obj(visible, `${path}.visible`)) {
    const formula = visible as Record<string, unknown>
    if (Object.keys(formula).some((key) => key !== 'formula')) c.fail(`${path}.visible`, 'only formula is allowed')
    c.str(formula['formula'], `${path}.visible.formula`, { nonEmpty: true })
    if (side === 'outputs') c.fail(`${path}.visible`, 'invalid on boundary outputs')
  }
  const binds = v['binds']
  if (
    v['promoted'] !== undefined &&
    typeof binds === 'object' &&
    binds !== null &&
    (binds as Record<string, unknown>)['kind'] !== 'port'
  ) {
    c.fail(`${path}.promoted`, 'invalid unless the boundary binds a concrete input port; a forwarded construct always carries its fields')
  }
  c.optExt(v['ext'], `${path}.ext`)
}

/**
 * The boundary body: inputs and outputs at their places among sections and
 * lines. A line holds two to four inputs; section ids are unique.
 */
function checkBoundaryEntries(c: ShapeChecker, entries: readonly unknown[], path: string, sectionIds: Set<string>): void {
  entries.forEach((entry, i) => {
    const p = `${path}[${i}]`
    if (!c.obj(entry, p)) return
    const kind = entry['kind']
    if (kind === 'input' || kind === 'output') {
      checkBoundaryItem(c, entry, p, kind === 'input' ? 'inputs' : 'outputs')
    } else if (kind === 'button') {
      c.str(entry['id'], `${p}.id`, { nonEmpty: true })
      c.str(entry['node'], `${p}.node`, { nonEmpty: true })
      c.str(entry['button'], `${p}.button`, { nonEmpty: true })
    } else if (kind === 'section') {
      if (c.str(entry['id'], `${p}.id`, { nonEmpty: true })) {
        if (sectionIds.has(entry['id'])) c.fail(`${p}.id`, `duplicate section id '${entry['id']}'`)
        sectionIds.add(entry['id'])
      }
      c.optStr(entry['displayName'], `${p}.displayName`)
      if (entry['collapsedByDefault'] !== undefined && entry['collapsedByDefault'] !== true)
        c.fail(`${p}.collapsedByDefault`, 'must be true when present')
      if (entry['openName'] !== undefined && entry['openName'] !== false) c.fail(`${p}.openName`, 'must be false when present')
      if (c.arr(entry['rows'], `${p}.rows`)) checkBoundaryEntries(c, entry['rows'], `${p}.rows`, sectionIds)
    } else if (kind === 'line') {
      if (c.arr(entry['rows'], `${p}.rows`)) {
        if (entry['rows'].length < 2 || entry['rows'].length > 4) c.fail(`${p}.rows`, 'a line holds two to four inputs')
        entry['rows'].forEach((row, j) => {
          const rp = `${p}.rows[${j}]`
          if (!c.obj(row, rp)) return
          if (row['kind'] !== 'input') c.fail(`${rp}.kind`, "a line holds only inputs ('input')")
          else checkBoundaryItem(c, row, rp, 'inputs')
          if ((row['binds'] as Record<string, unknown> | undefined)?.['kind'] === 'construct')
            c.fail(`${rp}.binds`, 'a whole group, choice, type choice or described row takes a line of its own')
        })
      }
    } else {
      c.fail(`${p}.kind`, "must be 'input', 'output', 'button', 'section' or 'line'")
    }
  })
}

function checkDynamicPortState(c: ShapeChecker, st: unknown, p: string): void {
  if (!c.obj(st, p)) return
  if (st['members'] !== undefined && c.arr(st['members'], `${p}.members`)) {
    st['members'].forEach((m, i) => c.str(m, `${p}.members[${i}]`, { nonEmpty: true }))
    // Duplicate member ids (CO7) would elaborate one member twice and make
    // per-member state ambiguous - reject the document.
    const seen = new Set<string>()
    for (const m of st['members']) {
      if (typeof m !== 'string') continue
      if (seen.has(m)) {
        c.fail(`${p}.members`, `duplicate member id '${m}'`)
        break
      }
      seen.add(m)
    }
  }
  if (st['selected'] !== undefined) c.str(st['selected'], `${p}.selected`)
  if (st['options'] !== undefined && c.arr(st['options'], `${p}.options`)) {
    st['options'].forEach((option, index) => {
      if (typeof option !== 'string' && typeof option !== 'boolean') c.num(option, `${p}.options[${index}]`)
    })
  }
  if (st['memberLabels'] !== undefined && c.obj(st['memberLabels'], `${p}.memberLabels`)) {
    for (const [member, label] of Object.entries(st['memberLabels'])) {
      if (member.length === 0) c.fail(`${p}.memberLabels`, 'member ids must be non-empty')
      c.str(label, `${p}.memberLabels.${member}`, { nonEmpty: true })
    }
  }
  if (st['seq'] !== undefined) c.int(st['seq'], `${p}.seq`, 0)
}

function checkRegion(c: ShapeChecker, v: unknown, path: string): void {
  for (const problem of regionContractShapeProblems(v)) c.fail(`${path}${problem.field}`, problem.message)
}

function checkNode(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  c.str(v['id'], `${path}.id`, { nonEmpty: true })
  c.str(v['type'], `${path}.type`, { nonEmpty: true })
  if (v['virtual'] !== undefined && v['virtual'] !== true) c.fail(`${path}.virtual`, 'expected true')
  c.obj(v['values'], `${path}.values`)
  if (v['additionalInputs'] !== undefined && c.arr(v['additionalInputs'], `${path}.additionalInputs`)) {
    const names = v['additionalInputs']
    names.forEach((name, index) => {
      if (c.str(name, `${path}.additionalInputs[${index}]`, { nonEmpty: true }) && name.includes('\0')) {
        c.fail(`${path}.additionalInputs[${index}]`, 'input names cannot contain NUL')
      }
    })
    if (new Set(names).size !== names.length) c.fail(`${path}.additionalInputs`, 'input names must be unique')
  }
  if (v['controllers'] !== undefined && c.obj(v['controllers'], `${path}.controllers`)) {
    for (const [k, mode] of Object.entries(v['controllers'])) {
      if (typeof mode !== 'string' || !CONTROLLER_MODES.has(mode)) {
        c.fail(`${path}.controllers.${k}`, `expected one of ${[...CONTROLLER_MODES].join('|')}`)
      }
    }
  }
  if (v['numberChains'] !== undefined && c.obj(v['numberChains'], `${path}.numberChains`)) {
    for (const [key, state] of Object.entries(v['numberChains'])) {
      const at = `${path}.numberChains.${key}`
      if (!c.obj(state, at) || state['ratio'] === undefined) continue
      const ratio = state['ratio']
      if (!Array.isArray(ratio) || ratio.length !== 2 ||
        !ratio.every(value => typeof value === 'number' && Number.isFinite(value) && value > 0)) {
        c.fail(`${at}.ratio`, 'expected two finite positive numbers')
      }
    }
  }
  if (v['mode'] !== undefined && (typeof v['mode'] !== 'string' || !NODE_MODES.has(v['mode']))) {
    c.fail(`${path}.mode`, `expected one of ${[...NODE_MODES].join('|')}`)
  }
  if (v['dynamic'] !== undefined && c.obj(v['dynamic'], `${path}.dynamic`)) {
    for (const [k, st] of Object.entries(v['dynamic'])) {
      checkDynamicPortState(c, st, `${path}.dynamic.${k}`)
    }
  }
  if (v['region'] !== undefined) checkRegion(c, v['region'], `${path}.region`)
  if (v['executionTarget'] !== undefined && !isValidExecutionTarget(v['executionTarget'])) {
    c.fail(`${path}.executionTarget`, 'expected a non-empty execution target without whitespace')
  }
  c.optStr(v['title'], `${path}.title`)
  if (v['previews'] !== undefined && (typeof v['previews'] !== 'string' || !PREVIEW_MODES.has(v['previews']))) {
    c.fail(`${path}.previews`, `expected one of ${[...PREVIEW_MODES].join('|')}`)
  }
  c.optExt(v['ext'], `${path}.ext`)
}

/** A link endpoint: a PortRef, a `{reroute}`, or a `{node, tap}` widget tap. */
function checkLinkEndpoint(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  if ('reroute' in v) {
    c.str(v['reroute'], `${path}.reroute`, { nonEmpty: true })
    return
  }
  if ('tap' in v) {
    c.str(v['node'], `${path}.node`, { nonEmpty: true })
    c.str(v['tap'], `${path}.tap`, { nonEmpty: true })
    return
  }
  checkPortRef(c, v, path)
}

function checkLink(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  c.str(v['id'], `${path}.id`, { nonEmpty: true })
  checkLinkEndpoint(c, v['from'], `${path}.from`)
  checkLinkEndpoint(c, v['to'], `${path}.to`)
  if (c.obj(v['to'], `${path}.to`) && 'tap' in v['to']) c.fail(`${path}.to`, 'widget taps cannot be link targets')
  c.optExt(v['ext'], `${path}.ext`)
}

function checkOccurrenceRef(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  if (c.arr(v['instancePath'], `${path}.instancePath`)) {
    v['instancePath'].forEach((node, index) =>
      c.str(node, `${path}.instancePath[${index}]`, { nonEmpty: true }))
  }
  c.str(v['node'], `${path}.node`, { nonEmpty: true })
}

function checkBoundaryRoute(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.arr(v, path)) return
  if (v.length === 0) c.fail(path, 'must contain at least one authored boundary hop')
  v.forEach((leg, index) => {
    const p = `${path}[${index}]`
    if (!c.obj(leg, p)) return
    c.str(leg['graph'], `${p}.graph`, { nonEmpty: true })
    c.str(leg['boundaryId'], `${p}.boundaryId`, { nonEmpty: true })
    checkBoundaryBinding(c, leg['binding'], `${p}.binding`)
  })
}

function checkOccurrenceEndpoint(
  c: ShapeChecker,
  v: unknown,
  path: string,
  side: 'from' | 'to',
): void {
  if (!c.obj(v, path)) return
  if (v['kind'] === 'body') {
    checkLinkEndpoint(c, v['endpoint'], `${path}.endpoint`)
    if (side === 'to' && c.obj(v['endpoint'], `${path}.endpoint`) && 'tap' in v['endpoint'])
      c.fail(`${path}.endpoint`, 'widget taps cannot be link targets')
    return
  }
  if (v['kind'] !== 'boundary') {
    c.fail(`${path}.kind`, "must be 'body' or 'boundary'")
    return
  }
  checkOccurrenceRef(c, v['occurrence'], `${path}.occurrence`)
  if (c.obj(v['address'], `${path}.address`)) {
    c.str(v['address']['port'], `${path}.address.port`, { nonEmpty: true })
  }
  checkBoundaryRoute(c, v['route'], `${path}.route`)
}

function checkParentDelivery(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  c.str(v['graph'], `${path}.graph`, { nonEmpty: true })
  if (v['kind'] === 'link') {
    c.str(v['linkId'], `${path}.linkId`, { nonEmpty: true })
  } else if (v['kind'] === 'netSink') {
    c.str(v['netId'], `${path}.netId`, { nonEmpty: true })
    checkPortRef(c, v['to'], `${path}.to`)
  } else {
    c.fail(`${path}.kind`, "must be 'link' or 'netSink'")
  }
}

function checkSuppressedDelivery(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  if (v['kind'] === 'link') {
    c.str(v['linkId'], `${path}.linkId`, { nonEmpty: true })
  } else if (v['kind'] === 'netSink') {
    c.str(v['netId'], `${path}.netId`, { nonEmpty: true })
    checkPortRef(c, v['to'], `${path}.to`)
  } else if (v['kind'] === 'projectedLeg') {
    checkParentDelivery(c, v['delivery'], `${path}.delivery`)
    checkBoundaryRoute(c, v['route'], `${path}.route`)
  } else {
    c.fail(`${path}.kind`, "must be 'link', 'netSink', or 'projectedLeg'")
  }
}

function checkOccurrenceTopology(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  checkOccurrenceRef(c, v['owner'], `${path}.owner`)
  c.str(v['bodyGraph'], `${path}.bodyGraph`, { nonEmpty: true })
  if (v['reroutes'] !== undefined && c.obj(v['reroutes'], `${path}.reroutes`)) {
    for (const [key, reroute] of Object.entries(v['reroutes'])) checkReroute(c, reroute, `${path}.reroutes.${key}`)
  }
  if (c.obj(v['links'], `${path}.links`)) {
    for (const [key, link] of Object.entries(v['links'])) {
      const p = `${path}.links.${key}`
      if (!c.obj(link, p)) continue
      c.str(link['id'], `${p}.id`, { nonEmpty: true })
      checkOccurrenceEndpoint(c, link['from'], `${p}.from`, 'from')
      checkOccurrenceEndpoint(c, link['to'], `${p}.to`, 'to')
      c.optExt(link['ext'], `${p}.ext`)
    }
  }
  if (v['suppressedDeliveries'] !== undefined &&
      c.arr(v['suppressedDeliveries'], `${path}.suppressedDeliveries`)) {
    const suppressions = v['suppressedDeliveries']
    if (suppressions.length === 0)
      c.fail(`${path}.suppressedDeliveries`, 'must be omitted when empty')
    suppressions.forEach((delivery, index) =>
      checkSuppressedDelivery(c, delivery, `${path}.suppressedDeliveries[${index}]`))
    try {
      const keys = suppressions.map((delivery) =>
        suppressedDeliveryKey(delivery as SuppressedDelivery))
      for (let index = 1; index < keys.length; index++) {
        if (keys[index - 1]! >= keys[index]!) {
          c.fail(`${path}.suppressedDeliveries`, 'must be sorted and duplicate-free in canonical order')
          break
        }
      }
    } catch {
      // Shape diagnostics above own malformed entries.
    }
  }
  c.int(v['nextOrdinal'], `${path}.nextOrdinal`, 0)
  if (v['actorCursors'] !== undefined && c.obj(v['actorCursors'], `${path}.actorCursors`)) {
    for (const [actor, cursor] of Object.entries(v['actorCursors'])) {
      if (!isValidActorId(actor))
        c.fail(`${path}.actorCursors`, `actor key ${JSON.stringify(actor)} is not a valid actor id (safe set: [A-Za-z0-9_-]+, '__proto__' reserved)`)
      c.int(cursor, `${path}.actorCursors.${actor}`, 0)
    }
  }
  c.optExt(v['ext'], `${path}.ext`)
}

export function validateBoundaryBindingShape(json: unknown): readonly Diagnostic[] {
  const c = new ShapeChecker()
  checkBoundaryBinding(c, json, '$.boundaryBinding')
  return c.diags
}

export function validateOccurrenceTopologyShape(json: unknown): readonly Diagnostic[] {
  const c = new ShapeChecker()
  checkOccurrenceTopology(c, json, '$.occurrenceTopology')
  return c.diags
}

function checkOccurrenceListCounts(c: ShapeChecker, state: unknown, path: string): void {
  if (!c.obj(state, path)) return
  checkOccurrenceRef(c, state['owner'], `${path}.owner`)
  c.str(state['graphId'], `${path}.graphId`, { nonEmpty: true })
  if (c.obj(state['counts'], `${path}.counts`)) {
    for (const [field, count] of Object.entries(state['counts'])) c.int(count, `${path}.counts.${field}`, 0)
  }
}

export function validateOccurrenceListCountsShape(json: unknown): readonly Diagnostic[] {
  const c = new ShapeChecker()
  checkOccurrenceListCounts(c, json, '$.occurrenceListCounts')
  return c.diags
}

function checkReroute(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  c.str(v['id'], `${path}.id`, { nonEmpty: true })
  c.optExt(v['ext'], `${path}.ext`)
}

function checkNet(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  c.str(v['id'], `${path}.id`, { nonEmpty: true })
  c.str(v['name'], `${path}.name`, { nonEmpty: true })
  checkPortRef(c, v['source'], `${path}.source`)
  if (c.arr(v['sinks'], `${path}.sinks`)) {
    v['sinks'].forEach((s, i) => checkPortRef(c, s, `${path}.sinks[${i}]`))
  }
  c.optExt(v['ext'], `${path}.ext`)
}

function checkGraphDef(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  c.str(v['id'], `${path}.id`, { nonEmpty: true })
  c.str(v['name'], `${path}.name`)
  if (c.obj(v['nodes'], `${path}.nodes`)) {
    for (const [k, n] of Object.entries(v['nodes'])) checkNode(c, n, `${path}.nodes.${k}`)
  }
  if (c.obj(v['links'], `${path}.links`)) {
    for (const [k, l] of Object.entries(v['links'])) checkLink(c, l, `${path}.links.${k}`)
  }
  if (c.obj(v['nets'], `${path}.nets`)) {
    for (const [k, n] of Object.entries(v['nets'])) checkNet(c, n, `${path}.nets.${k}`)
  }
  if (c.obj(v['reroutes'], `${path}.reroutes`)) {
    for (const [k, r] of Object.entries(v['reroutes'])) checkReroute(c, r, `${path}.reroutes.${k}`)
  }
  if (v['valueSources'] !== undefined) c.fail(`${path}.valueSources`, 'value sources are no longer supported; use primitive nodes')
  if (v['selectors'] !== undefined) c.fail(`${path}.selectors`, 'selectors are no longer supported; use a Switch node')
  c.optBool(v['keepUnusedPins'], `${path}.keepUnusedPins`)
  if (v['executionTarget'] !== undefined && !isValidExecutionTarget(v['executionTarget'])) {
    c.fail(`${path}.executionTarget`, 'expected a non-empty execution target without whitespace')
  }
  if (v['boundary'] !== undefined && c.obj(v['boundary'], `${path}.boundary`)) {
    const boundary = v['boundary']
    if (boundary['body'] === undefined && (boundary['inputs'] !== undefined || boundary['outputs'] !== undefined)) {
      c.fail(`${path}.boundary`, `subgraph '${String(v['name'] ?? v['id'])}' stores its inputs and outputs as two separate lists, which this version does not read; its boundary must be one ordered body`)
    } else if (c.arr(boundary['body'], `${path}.boundary.body`)) {
      checkBoundaryEntries(c, boundary['body'], `${path}.boundary.body`, new Set())
    }
  }
  c.int(v['nextOrdinal'], `${path}.nextOrdinal`, 0)
  if (v['actorCursors'] !== undefined && c.obj(v['actorCursors'], `${path}.actorCursors`)) {
    for (const [actor, cursor] of Object.entries(v['actorCursors'])) {
      // Keys are actor ids embedded verbatim in allocated ids, so only the
      // safe id alphabet is loadable (dispatch enforces the same set).
      if (!isValidActorId(actor)) c.fail(`${path}.actorCursors`, `actor key ${JSON.stringify(actor)} is not a valid actor id (safe set: [A-Za-z0-9_-]+, '__proto__' reserved)`)
      c.int(cursor, `${path}.actorCursors.${actor}`, 0)
    }
  }
  c.optExt(v['ext'], `${path}.ext`)
}

function checkSurface(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  c.str(v['id'], `${path}.id`, { nonEmpty: true })
  c.str(v['type'], `${path}.type`, { nonEmpty: true })
  c.obj(v['config'], `${path}.config`)
  c.optExt(v['ext'], `${path}.ext`)
}

function checkVec2(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  c.num(v['x'], `${path}.x`)
  c.num(v['y'], `${path}.y`)
}

/** A node's or the Inputs panel's per-editor folds and dragged picture heights. */
function checkEditorViews(c: ShapeChecker, v: Record<string, unknown>, path: string): void {
  if (v['editors'] !== undefined && c.obj(v['editors'], `${path}.editors`)) {
    for (const [k, e] of Object.entries(v['editors'])) {
      if (c.obj(e, `${path}.editors.${k}`)) c.bool(e['unfolded'], `${path}.editors.${k}.unfolded`)
    }
  }
  if (v['pictureHeights'] !== undefined && c.obj(v['pictureHeights'], `${path}.pictureHeights`)) {
    for (const [k, height] of Object.entries(v['pictureHeights'])) c.num(height, `${path}.pictureHeights.${k}`)
  }
}

function checkNodeView(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  if (v['position'] !== undefined) checkVec2(c, v['position'], `${path}.position`)
  if (v['size'] !== undefined && c.obj(v['size'], `${path}.size`)) {
    c.num(v['size']['width'], `${path}.size.width`)
    c.num(v['size']['height'], `${path}.size.height`)
  }
  if (v['frame'] !== undefined && c.obj(v['frame'], `${path}.frame`)) {
    c.bool(v['frame']['open'], `${path}.frame.open`)
    if (v['frame']['width'] !== undefined) c.num(v['frame']['width'], `${path}.frame.width`)
    if (v['frame']['height'] !== undefined) c.num(v['frame']['height'], `${path}.frame.height`)
    if (v['frame']['origin'] !== undefined) checkVec2(c, v['frame']['origin'], `${path}.frame.origin`)
    if (v['frame']['header'] !== undefined && c.obj(v['frame']['header'], `${path}.frame.header`)) {
      c.num(v['frame']['header']['x'], `${path}.frame.header.x`)
      c.num(v['frame']['header']['width'], `${path}.frame.header.width`)
      c.num(v['frame']['header']['stripWidth'], `${path}.frame.header.stripWidth`)
    }
    for (const key of ['neighbours', 'boundaryNeighbours']) {
      if (v['frame'][key] === undefined || !c.obj(v['frame'][key], `${path}.frame.${key}`)) continue
      for (const [id, entry] of Object.entries(v['frame'][key])) {
        const entryPath = `${path}.frame.${key}.${id}`
        if (key === 'boundaryNeighbours' && id !== 'inputs' && id !== 'outputs') c.fail(entryPath, 'expected inputs or outputs')
        if (!c.obj(entry, entryPath)) continue
        if (entry['before'] !== undefined) checkVec2(c, entry['before'], `${entryPath}.before`)
        checkVec2(c, entry['after'], `${entryPath}.after`)
      }
    }
  }
  c.optBool(v['collapsed'], `${path}.collapsed`)
  if (v['views'] !== undefined && c.obj(v['views'], `${path}.views`)) {
    for (const [k, view] of Object.entries(v['views'])) c.str(view, `${path}.views.${k}`)
  }
  if (v['textLines'] !== undefined && c.obj(v['textLines'], `${path}.textLines`)) {
    for (const [k, lines] of Object.entries(v['textLines'])) c.num(lines, `${path}.textLines.${k}`)
  }
  if (v['listCountAnswers'] !== undefined && c.obj(v['listCountAnswers'], `${path}.listCountAnswers`)) {
    for (const [k, count] of Object.entries(v['listCountAnswers'])) c.int(count, `${path}.listCountAnswers.${k}`, 0)
  }
  c.optBool(v['previewFolded'], `${path}.previewFolded`)
  if (v['previewHeight'] !== undefined) c.num(v['previewHeight'], `${path}.previewHeight`)
  c.optBool(v['minimizedPreviewOpen'], `${path}.minimizedPreviewOpen`)
  if (v['histogramVisibility'] !== undefined && c.obj(v['histogramVisibility'], `${path}.histogramVisibility`)) {
    for (const [k, visible] of Object.entries(v['histogramVisibility'])) c.bool(visible, `${path}.histogramVisibility.${k}`)
  }
  if (v['sections'] !== undefined && c.obj(v['sections'], `${path}.sections`)) {
    for (const [k, s] of Object.entries(v['sections'])) {
      if (c.obj(s, `${path}.sections.${k}`)) c.bool(s['collapsed'], `${path}.sections.${k}.collapsed`)
    }
  }
  if (v['lines'] !== undefined && c.obj(v['lines'], `${path}.lines`)) {
    for (const [k, line] of Object.entries(v['lines'])) {
      if (c.obj(line, `${path}.lines.${k}`)) c.bool(line['folded'], `${path}.lines.${k}.folded`)
    }
  }
  checkEditorViews(c, v, path)
  c.optStr(v['color'], `${path}.color`)
  c.optExt(v['ext'], `${path}.ext`)
}

function checkGroupView(c: ShapeChecker, key: string, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  c.str(v['id'], `${path}.id`, { nonEmpty: true })
  if (typeof v['id'] === 'string' && v['id'] !== key) {
    c.fail(`${path}.id`, `group key '${key}' != id '${v['id']}'`)
  }
  c.str(v['title'], `${path}.title`)
  if (c.obj(v['bounds'], `${path}.bounds`)) {
    for (const f of ['x', 'y', 'width', 'height'] as const) {
      c.num(v['bounds'][f], `${path}.bounds.${f}`)
    }
  }
  c.optStr(v['color'], `${path}.color`)
  c.optExt(v['ext'], `${path}.ext`)
}

function checkRerouteView(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  checkVec2(c, v['position'], `${path}.position`)
  c.optExt(v['ext'], `${path}.ext`)
}

function checkGraphView(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  if (c.obj(v['nodes'], `${path}.nodes`)) {
    for (const [k, n] of Object.entries(v['nodes'])) checkNodeView(c, n, `${path}.nodes.${k}`)
  }
  if (v['reroutes'] !== undefined && c.obj(v['reroutes'], `${path}.reroutes`)) {
    for (const [k, r] of Object.entries(v['reroutes'])) checkRerouteView(c, r, `${path}.reroutes.${k}`)
  }
  if (v['groups'] !== undefined && c.obj(v['groups'], `${path}.groups`)) {
    for (const [k, g] of Object.entries(v['groups'])) checkGroupView(c, k, g, `${path}.groups.${k}`)
  }
  if (v['groupMembership'] !== undefined && c.obj(v['groupMembership'], `${path}.groupMembership`)) {
    for (const kind of ['nodes', 'reroutes', 'groups', 'boundary']) {
      const members = v['groupMembership'][kind]
      if (c.obj(members, `${path}.groupMembership.${kind}`))
        for (const [id, parent] of Object.entries(members)) c.str(parent, `${path}.groupMembership.${kind}.${id}`, { nonEmpty: true })
    }
  }
  if (v['groupSeq'] !== undefined) c.int(v['groupSeq'], `${path}.groupSeq`, 0)
  if (v['collapsedNets'] !== undefined && c.arr(v['collapsedNets'], `${path}.collapsedNets`)) {
    v['collapsedNets'].forEach((n, i) => c.str(n, `${path}.collapsedNets[${i}]`))
  }
  if (v['guideNets'] !== undefined && c.arr(v['guideNets'], `${path}.guideNets`)) {
    v['guideNets'].forEach((n, i) => c.str(n, `${path}.guideNets[${i}]`))
  }
  if (v['boundary'] !== undefined && c.obj(v['boundary'], `${path}.boundary`)) {
    for (const [k, b] of Object.entries(v['boundary'])) {
      const p = `${path}.boundary.${k}`
      if (k !== 'inputs' && k !== 'outputs') {
        c.fail(p, `boundary side must be 'inputs' or 'outputs', got '${k}'`)
        continue
      }
      if (!c.obj(b, p)) continue
      checkVec2(c, b['position'], `${p}.position`)
      if (b['width'] !== undefined && c.num(b['width'], `${p}.width`) && b['width'] <= 0)
        c.fail(`${p}.width`, 'expected width > 0')
      c.optExt(b['ext'], `${p}.ext`)
    }
  }
  if (v['boundaryPinHeights'] !== undefined && c.obj(v['boundaryPinHeights'], `${path}.boundaryPinHeights`)) {
    for (const [side, heights] of Object.entries(v['boundaryPinHeights'])) {
      const p = `${path}.boundaryPinHeights.${side}`
      if (side !== 'inputs' && side !== 'outputs') c.fail(p, 'boundary side must be inputs or outputs')
      else if (c.obj(heights, p)) for (const [id, height] of Object.entries(heights)) c.num(height, `${p}.${id}`)
    }
  }
  if (v['inputsPanel'] !== undefined && c.obj(v['inputsPanel'], `${path}.inputsPanel`)) {
    const panel = v['inputsPanel']
    checkEditorViews(c, panel, `${path}.inputsPanel`)
    if (panel['sections'] !== undefined && c.obj(panel['sections'], `${path}.inputsPanel.sections`)) {
      for (const [key, section] of Object.entries(panel['sections'])) {
        const p = `${path}.inputsPanel.sections.${key}`
        if (c.obj(section, p)) c.bool(section['collapsed'], `${p}.collapsed`)
      }
    }
  }
  c.optExt(v['ext'], `${path}.ext`)
}

function checkView(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  if (c.obj(v['graphs'], `${path}.graphs`)) {
    for (const [k, g] of Object.entries(v['graphs'])) checkGraphView(c, g, `${path}.graphs.${k}`)
  }
  if (v['occurrenceReroutes'] !== undefined && c.obj(v['occurrenceReroutes'], `${path}.occurrenceReroutes`)) {
    for (const [owner, reroutes] of Object.entries(v['occurrenceReroutes'])) {
      const p = `${path}.occurrenceReroutes.${owner}`
      if (c.obj(reroutes, p)) for (const [id, view] of Object.entries(reroutes)) checkRerouteView(c, view, `${p}.${id}`)
    }
  }
  if (v['surfaces'] !== undefined && c.obj(v['surfaces'], `${path}.surfaces`)) {
    for (const [k, s] of Object.entries(v['surfaces'])) c.obj(s, `${path}.surfaces.${k}`)
  }
  if (v['bookmarks'] !== undefined && c.obj(v['bookmarks'], `${path}.bookmarks`)) {
    for (const [k, b] of Object.entries(v['bookmarks'])) checkBookmark(c, b, `${path}.bookmarks.${k}`)
  }
  c.optExt(v['ext'], `${path}.ext`)
}

function checkBookmark(c: ShapeChecker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return
  if (c.arr(v['graphStack'], `${path}.graphStack`)) {
    if (v['graphStack'].length < 1) c.fail(`${path}.graphStack`, 'graphStack must have at least 1 entry')
    v['graphStack'].forEach((g, i) => c.str(g, `${path}.graphStack[${i}]`))
  }
  if (c.arr(v['instancePath'], `${path}.instancePath`)) {
    v['instancePath'].forEach((n, i) => c.str(n, `${path}.instancePath[${i}]`))
  }
  const hasViewport = v['viewport'] !== undefined
  const hasView = v['view'] !== undefined
  if (hasViewport === hasView) c.fail(path, "bookmark must contain exactly one of 'view' or legacy 'viewport'")
  if (hasViewport && c.obj(v['viewport'], `${path}.viewport`)) {
    c.num(v['viewport']['x'], `${path}.viewport.x`)
    c.num(v['viewport']['y'], `${path}.viewport.y`)
    if (c.num(v['viewport']['scale'], `${path}.viewport.scale`) && v['viewport']['scale'] <= 0)
      c.fail(`${path}.viewport.scale`, 'scale must be > 0')
  }
  if (hasView && c.obj(v['view'], `${path}.view`)) {
    c.num(v['view']['x'], `${path}.view.x`)
    c.num(v['view']['y'], `${path}.view.y`)
    for (const field of ['width', 'height'] as const) {
      if (c.num(v['view'][field], `${path}.view.${field}`) && v['view'][field] <= 0)
        c.fail(`${path}.view.${field}`, `${field} must be > 0`)
    }
  }
  c.optExt(v['ext'], `${path}.ext`)
}

/**
 * Validate that `json` has the shape of ONE graph definition. Used by
 * subgraph.import to reject malformed defs before they enter a document
 * (the invariant checker assumes shaped input and must never see garbage).
 */
export function validateGraphDefShape(json: unknown, path = '$'): readonly Diagnostic[] {
  const c = new ShapeChecker()
  checkGraphDef(c, json, path)
  return c.diags
}

/** Validate that `json` has the shape of one graph's view state. */
export function validateGraphViewShape(json: unknown, path = '$'): readonly Diagnostic[] {
  const c = new ShapeChecker()
  checkGraphView(c, json, path)
  return c.diags
}

/**
 * Validate that clipboard records carry the SAME per-entity shapes the
 * document loader enforces (node data incl. mode/controllers/dynamic,
 * link endpoints, views, groups), so a paste can never commit a document
 * that loadDocument would then reject. Ids are validated as nonempty
 * strings only - materialization replaces them with fresh mints.
 */
export function validateClipboardRecords(records: {
  readonly nodes: readonly { readonly data: unknown; readonly view: unknown }[]
  readonly links: readonly unknown[]
  readonly reroutes: readonly { readonly data: unknown; readonly view: unknown }[]
  readonly groups: readonly unknown[]
}): readonly Diagnostic[] {
  const c = new ShapeChecker()
  records.nodes.forEach((n, i) => {
    checkNode(c, n.data, `$.nodes[${i}].data`)
    checkNodeView(c, n.view, `$.nodes[${i}].view`)
  })
  records.links.forEach((l, i) => checkLink(c, l, `$.links[${i}]`))
  records.reroutes.forEach((r, i) => {
    checkReroute(c, r.data, `$.reroutes[${i}].data`)
    checkRerouteView(c, r.view, `$.reroutes[${i}].view`)
  })
  records.groups.forEach((g, i) => {
    // The group's source key is its own id (fresh id minted at paste), so
    // the key==id consistency check is vacuous here by construction.
    const id = (g as Record<string, unknown> | null)?.['id']
    checkGroupView(c, typeof id === 'string' ? id : '', g, `$.groups[${i}]`)
  })
  return c.diags
}

/**
 * Validate that `json` has the shape of a current-version WorkflowDocument.
 * Returns error-level diagnostics for every violation (does not stop at the
 * first). `expectedVersion` exists so pipeline tests can validate synthetic
 * migration targets; production callers use the default.
 */
export function validateDocumentShape(
  json: unknown,
  expectedVersion: number = FORMAT_VERSION,
): readonly Diagnostic[] {
  const c = new ShapeChecker()
  if (!c.obj(json, '$')) return c.diags
  if (json['format'] !== 'dinkster-workflow') {
    c.fail('$.format', "expected 'dinkster-workflow'")
  }
  // Shape validation runs AFTER migration, so only the target version is valid.
  if (c.int(json['formatVersion'], '$.formatVersion', 1) && json['formatVersion'] !== expectedVersion) {
    c.fail('$.formatVersion', `expected version ${expectedVersion}, got ${json['formatVersion']} (older documents must pass through migrateJson/loadDocument first)`)
  }
  c.str(json['lineage'], '$.lineage', { nonEmpty: true })
  c.str(json['root'], '$.root', { nonEmpty: true })
  if (c.obj(json['graphs'], '$.graphs')) {
    for (const [k, g] of Object.entries(json['graphs'])) checkGraphDef(c, g, `$.graphs.${k}`)
  }
  if (json['occurrenceTopologies'] !== undefined &&
      c.obj(json['occurrenceTopologies'], '$.occurrenceTopologies')) {
    for (const [key, topology] of Object.entries(json['occurrenceTopologies']))
      checkOccurrenceTopology(c, topology, `$.occurrenceTopologies.${key}`)
  }
  if (json['occurrenceListCounts'] !== undefined && c.obj(json['occurrenceListCounts'], '$.occurrenceListCounts')) {
    for (const [key, state] of Object.entries(json['occurrenceListCounts'])) {
      checkOccurrenceListCounts(c, state, `$.occurrenceListCounts.${key}`)
    }
  }
  if (json['surfaces'] !== undefined && c.obj(json['surfaces'], '$.surfaces')) {
    for (const [k, s] of Object.entries(json['surfaces'])) checkSurface(c, s, `$.surfaces.${k}`)
  }
  if (json['surfaceSeq'] !== undefined) c.int(json['surfaceSeq'], '$.surfaceSeq', 0)
  if (json['previews'] !== undefined && (typeof json['previews'] !== 'string' || !PREVIEW_MODES.has(json['previews']))) {
    c.fail('$.previews', `expected one of ${[...PREVIEW_MODES].join('|')}`)
  }
  if (json['imageStorageFloat16'] !== undefined && typeof json['imageStorageFloat16'] !== 'boolean') {
    c.fail('$.imageStorageFloat16', 'expected boolean')
  }
  checkView(c, json['view'], '$.view')
  if (json['meta'] !== undefined && c.obj(json['meta'], '$.meta')) {
    for (const f of ['title', 'description', 'created', 'modified'] as const) {
      c.optStr(json['meta'][f], `$.meta.${f}`)
    }
    c.optExt(json['meta']['ext'], '$.meta.ext')
  }
  c.optExt(json['ext'], '$.ext')
  return c.diags
}
