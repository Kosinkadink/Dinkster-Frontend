import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  asConnectionId,
  asPromptId,
  boundaryItems,
  boundaryOf,
  buildGraphConnectivity,
  compile,
  coreCommandRegistry,
  documentResolver,
  DocumentStore,
  elabInputsOf,
  elaborateInterface,
  inputsOf,
  loadDocument,
  outputsOf,
  type CommandInvocation,
  type CompileArtifact,
  type ExecutionRef,
  type NodeSchema,
} from '@dinkster/core'
import { controllerAdvancement, type AppState, type Tab } from '../src/app-state.js'
import { createWorkflowApp } from './fixtures/workflow-app.js'

;(globalThis as { location?: unknown }).location = { protocol: 'http:', host: 'test' }
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

const schema: NodeSchema = {
  type: 'SeedTest', displayName: 'Seed Test', category: 'test', source: 'v3', isOutputNode: true,
  body: [
    { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } },
    { kind: 'input', id: 'up', type: { kind: 'concrete', name: 'INT' }, optional: false,
      widget: { widgetType: 'INT', options: { min: 10, max: 20, step: 3 }, default: 10, controller: 'after_generate' } },
    { kind: 'input', id: 'down', type: { kind: 'concrete', name: 'INT' }, optional: false,
      widget: { widgetType: 'INT', options: { step: 2 }, default: 10, controller: 'after_generate' } },
    { kind: 'input', id: 'random', type: { kind: 'concrete', name: 'INT' }, optional: false,
      widget: { widgetType: 'INT', options: { min: 10, max: 20 }, default: 10, controller: 'after_generate' } },
    { kind: 'input', id: 'fixed', type: { kind: 'concrete', name: 'INT' }, optional: false,
      widget: { widgetType: 'INT', options: {}, default: 10, controller: 'after_generate' } },
    { kind: 'input', id: 'plain', type: { kind: 'concrete', name: 'INT' }, optional: false,
      widget: { widgetType: 'INT', options: {}, default: 10 } },
  ],
}
const resolve = (type: string) => type === schema.type ? schema : undefined

function fixture(linked = false) {
  return {
    format: 'dinkster-workflow' as const, formatVersion: 1 as const, lineage: 'controller-test', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'root', nodes: {
      seed: { id: 'seed', type: 'SeedTest', values: { up: 11, down: 11, random: 11, fixed: 11, plain: 11 },
        controllers: { up: 'increment', down: 'decrement', random: 'randomize', fixed: 'fixed' } },
      ...(linked ? { source: { id: 'source', type: 'SeedTest', values: {} } } : {}),
    }, links: linked ? { l1: { id: 'l1', from: { node: 'source', port: 'out' }, to: { node: 'seed', port: 'up' } } } : {},
    nets: {}, reroutes: {}, nextOrdinal: 3 } },
    view: { graphs: { g0: { nodes: {} } } },
  }
}

function compileDoc(document: any): CompileArtifact {
  const result = compile({ document, revision: 0, resolve, scope: { kind: 'full' }, connection: asConnectionId('local'), schemaHash: 'test' })
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
  return result.artifact
}

describe('controllerAdvancement', () => {
  it.each(['readOnly', 'disabled'] as const)('advances an unwired %s field after a run and undoes it normally', async (access) => {
    const blocked: NodeSchema = {
      ...schema,
      body: schema.body.map((row) => row.kind === 'input' ? { ...row, [access]: true } : row),
    }
    const app = createWorkflowApp([blocked])
    // Preserve the off-step starting values to test advancement rather than open-time fixes.
    app.settings.set('automaticFixes.numberOutsideLimits', 'ask')
    expect(await app.openDocument(fixture(true), 'Blocked controllers')).toEqual([])
    const tab = app.activeTab()!
    const result = compile({ document: tab.store.doc, revision: 0,
      resolve: (type) => type === blocked.type ? blocked : undefined,
      scope: { kind: 'full' }, connection: asConnectionId('local'), schemaHash: 'blocked' })
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
    const ref = { connection: asConnectionId('local'), prompt: asPromptId(`blocked-${access}`) }
    app.registerRun(tab, ref, result.artifact, 1)
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
    await expect.poll(() => tab.store.doc.graphs.g0!.nodes.seed!.values.down).toBe(10)
    expect(tab.store.doc.graphs.g0!.nodes.seed!.values.up).toBe(11)
    expect(tab.store.doc.graphs.g0!.links.l1).toMatchObject({ to: { node: 'seed', port: 'up' } })
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.seed!.values).toEqual({ up: 11, down: 11, random: 11, fixed: 11, plain: 11 })
    expect(tab.store.canUndo).toBe(false)
  })

  it('advances increment/decrement/randomize, leaving fixed and controller-less values untouched', () => {
    const document = fixture() as any
    const invocation = controllerAdvancement(document, compileDoc(document), () => 0.5)
    expect(invocation).toEqual({ command: 'batch', params: { invocations: [
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'seed', inputId: 'up', value: 13 } },
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'seed', inputId: 'down', value: 10 } },
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'seed', inputId: 'random', value: 15 } },
    ] } })
  })

  it('advances unsafe integer controller values without precision loss', () => {
    const exactSchema: NodeSchema = {
      type: 'ExactSeed', displayName: 'Exact Seed', category: 'test', source: 'v3', isOutputNode: true,
      body: [
        { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } },
        { kind: 'input', id: 'seed', type: { kind: 'concrete', name: 'INT' }, optional: false,
          widget: { widgetType: 'INT', options: { min: 0, max: '18446744073709551615', step: 1 }, default: 0, controller: 'after_generate' } },
      ],
    }
    const document = {
      ...fixture(),
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        seed: { id: 'seed', type: 'ExactSeed', values: { seed: '18446744073709551614' }, controllers: { seed: 'increment' } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
    } as any
    const result = compile({
      document,
      revision: 0,
      resolve: (type) => type === exactSchema.type ? exactSchema : undefined,
      scope: { kind: 'full' },
      connection: asConnectionId('local'),
      schemaHash: 'test',
      graphFeatures: ['decimalInt'],
    })
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))

    expect(controllerAdvancement(document, result.artifact, () => 0.5)).toEqual({
      command: 'batch', params: { invocations: [
        { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'seed', inputId: 'seed', value: '18446744073709551615' } },
      ] },
    })
  })

  it('advances an unstored input with no explicit default from its intrinsic default', () => {
    // Compile executes such an input as effectiveWidgetDefault (min, else 0),
    // so advancement must step from that same value, not silently skip.
    const noDefault: NodeSchema = {
      ...schema,
      body: [
        { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } },
        { kind: 'input', id: 'seed', type: { kind: 'concrete', name: 'INT' }, optional: false,
          widget: { widgetType: 'INT', options: { min: 10, max: 20, step: 3 }, controller: 'after_generate' } },
      ],
    }
    const resolveNoDefault = (type: string) => type === noDefault.type ? noDefault : undefined
    const document = {
      ...fixture(),
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        seed: { id: 'seed', type: 'SeedTest', values: {}, controllers: { seed: 'increment' } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
    } as any
    const result = compile({ document, revision: 0, resolve: resolveNoDefault, scope: { kind: 'full' }, connection: asConnectionId('local'), schemaHash: 'test' })
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
    const invocation = controllerAdvancement(document, result.artifact, () => 0.5)
    expect(invocation).toEqual({ command: 'batch', params: { invocations: [
      // intrinsic default 10 (min) + step 3; expected stays undefined (unstored).
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'seed', inputId: 'seed', value: 13 } },
    ] } })
  })

  it('falls back to the schema controllerInitial when no mode is stored (wire v11); stored state wins', () => {
    // 'fixed' initial mode from the schema keeps an unstored input parked;
    // a stored document mode still overrides the schema seed.
    const initialFixed: NodeSchema = {
      ...schema,
      body: schema.body.map((item) =>
        item.kind === 'input' && (item.id === 'up' || item.id === 'down')
          ? { ...item, widget: { ...item.widget!, controllerInitial: 'fixed' as const } }
          : item),
    }
    const resolveInitial = (type: string) => type === schema.type ? initialFixed : undefined
    const document = fixture() as any
    delete document.graphs.g0.nodes.seed.controllers.up // unstored -> schema 'fixed'
    // 'down' keeps its stored 'decrement', overriding the schema 'fixed'.
    const artifact = (() => {
      const result = compile({ document, revision: 0, resolve: resolveInitial, scope: { kind: 'full' }, connection: asConnectionId('local'), schemaHash: 'test' })
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
      return result.artifact
    })()
    const invocation = controllerAdvancement(document, artifact, () => 0.5)
    expect(invocation).toEqual({ command: 'batch', params: { invocations: [
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'seed', inputId: 'down', value: 10 } },
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'seed', inputId: 'random', value: 15 } },
    ] } })
  })

  it('does NOT advance an OPTIONAL unstored input with no explicit default', () => {
    // Compile omits such an input from the prompt entirely (the backend's
    // own default applies), so advancement stepping it from an intrinsic
    // value would submit state the run never executed with.
    const optionalNoDefault: NodeSchema = {
      ...schema,
      body: [
        { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'INT' } },
        { kind: 'input', id: 'seed', type: { kind: 'concrete', name: 'INT' }, optional: true,
          widget: { widgetType: 'INT', options: { min: 10, max: 20, step: 3 }, controller: 'after_generate' } },
      ],
    }
    const resolveOptional = (type: string) => type === optionalNoDefault.type ? optionalNoDefault : undefined
    const document = {
      ...fixture(),
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        seed: { id: 'seed', type: 'SeedTest', values: {}, controllers: { seed: 'increment' } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
    } as any
    const result = compile({ document, revision: 0, resolve: resolveOptional, scope: { kind: 'full' }, connection: asConnectionId('local'), schemaHash: 'test' })
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
    expect(controllerAdvancement(document, result.artifact, () => 0.5)).toBeUndefined()
    // ...but a STORED value on the same optional input still advances.
    const stored = {
      ...document,
      graphs: { g0: { ...document.graphs.g0, nodes: {
        seed: { ...document.graphs.g0.nodes.seed, values: { seed: 11 } },
      } } },
    }
    const storedResult = compile({ document: stored, revision: 0, resolve: resolveOptional, scope: { kind: 'full' }, connection: asConnectionId('local'), schemaHash: 'test' })
    if (!storedResult.ok) throw new Error(JSON.stringify(storedResult.diagnostics))
    expect(controllerAdvancement(stored, storedResult.artifact, () => 0.5)).toEqual({
      command: 'batch', params: { invocations: [
        { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'seed', inputId: 'seed', value: 13 } },
      ] },
    })
  })

  it('skips a link-driven input even when it has a controller mode', () => {
    const document = fixture(true) as any
    const invocation = controllerAdvancement(document, compileDoc(document), () => 0)
    expect((invocation?.params as any).invocations).not.toContainEqual(expect.objectContaining({ params: expect.objectContaining({ nodeId: 'seed', inputId: 'up' }) }))
  })
})

describe('compiled occurrence controller ownership', () => {
  const INT = { kind: 'concrete', name: 'INT' } as const
  const controlled = (id: string, value: number) => ({
    kind: 'input' as const,
    id,
    displayName: 'Run seed', tooltip: 'Seed used by this run', visible: true,
    readOnly: false, disabled: false, disabledReason: 'The run owns this seed',
    type: INT,
    optional: false,
    widget: { widgetType: 'INT' as const, options: { min: 0, max: 100, step: 1 }, default: value, controller: 'after_generate' as const },
  })
  const sourceSchema: NodeSchema = {
    type: 'ControllerSource', displayName: 'Source', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'out', type: INT }],
  }
  const promotedSchema: NodeSchema = {
    type: 'PromotedController', displayName: 'Promoted', category: 'test', source: 'v3', isOutputNode: true,
    body: [controlled('seed', 1), { kind: 'output', id: 'out', type: INT }],
  }
  const secondarySchema: NodeSchema = {
    ...promotedSchema,
    type: 'SecondaryController',
    displayName: 'Secondary',
  }
  const branchSchema: NodeSchema = {
    ...promotedSchema,
    type: 'BranchController',
    displayName: 'Branch',
    isOutputNode: false,
  }
  const sinkSchema: NodeSchema = {
    type: 'ControllerSink', displayName: 'Sink', category: 'test', source: 'v3', isOutputNode: true,
    body: [{ kind: 'input', id: 'in', type: INT, optional: false }],
  }
  const dynamicSchema: NodeSchema = {
    type: 'DynamicControllers', displayName: 'Dynamic', category: 'test', source: 'v3', isOutputNode: true,
    body: [
      { kind: 'choice', id: 'mode', options: [{ key: 'a', rows: [controlled('seed', 1)] }], shared: [], required: false },
      { kind: 'typeChoice', id: 'slot', displayName: 'Typed source', tooltip: 'Choose a typed source', type: INT, rows: [controlled('seed', 1)], required: false },
      {
        kind: 'group', id: 'items', value: controlled('seed', 1),
        keys: { kind: 'numbered', prefix: 'item', start: 1, pad: 0 }, grows: 'link', minMembers: 0, maxMembers: 4,
      },
      { kind: 'output', id: 'out', type: INT },
    ],
  }
  const dynamicResolve = (type: string): NodeSchema | undefined =>
    type === sourceSchema.type ? sourceSchema
      : type === promotedSchema.type ? promotedSchema
        : type === secondarySchema.type ? secondarySchema
          : type === branchSchema.type ? branchSchema
            : type === sinkSchema.type ? sinkSchema
              : type === dynamicSchema.type ? dynamicSchema
                : undefined
  const compileControllers = (document: any): CompileArtifact => {
    const result = compile({ document, revision: 0, resolve: dynamicResolve, scope: { kind: 'full' }, connection: asConnectionId('local'), schemaHash: 'test' })
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
    return result.artifact
  }
  const graph = (id: string, nodes: Record<string, any>, links: Record<string, any> = {}, boundary?: any) => ({
    id, name: id, nodes, links, nets: {}, reroutes: {}, nextOrdinal: 20, ...(boundary ? { boundary } : {}),
  })
  const document = (graphs: Record<string, any>) => ({
    format: 'dinkster-workflow' as const,
    formatVersion: 1 as const,
    lineage: 'controller-occurrences',
    root: 'g0',
    graphs,
    view: { graphs: {} },
  })
  const promotedBoundary = (node: string) => ({
    body: [
      { kind: 'input', id: 'seed', binds: { kind: 'port', node, port: 'seed' }, promoted: true },
      { kind: 'output', id: 'out', binds: { kind: 'port', node, port: 'out' } },
    ],
  })

  it.each([0, 1, 2].flatMap((depth) => ['active', 'muted', 'bypassed', 'driven'].map((state) => ({ depth, state }))))(
    'advances occurrence-owned dynamic controllers through $depth boundaries when $state', async ({ depth, state }) => {
    const [choice, slot, groupId] = depth === 0 ? ['mode', 'slot', 'items']
      : depth === 1 ? ['pick', 'typed', 'members'] : ['option', 'variant', 'list']
    const keys = [`${choice}.seed`, `${slot}.seed`, `${groupId}.item1`]
    const type = depth === 0 ? dynamicSchema.type : depth === 1 ? '#sub' : '#wrapper'
    const whole = (id: string, node: string, port: string) => ({
      kind: 'input', id, binds: { kind: 'construct', node, port },
    })
    const occurrence = (id: string, values: number[], mode: string) => ({
      id, type, values: Object.fromEntries(keys.map((key, index) => [key, values[index]])),
      dynamic: { [choice]: { selected: 'a' }, [groupId]: { members: ['item1'] } },
      controllers: Object.fromEntries(keys.map((key) => [key, mode])),
    })
    const doc = document({
      g0: graph('g0', {
        src: { id: 'src', type: sourceSchema.type, values: {} },
        dynamic: { ...occurrence('dynamic', [3, 4, 5], 'increment'), mode: state === 'driven' ? 'active' : state },
        sibling: occurrence('sibling', [30, 40, 50], 'decrement'),
      }, {
        slot: { id: 'slot', from: { node: 'src', port: 'out' }, to: { node: 'dynamic', port: slot } },
        siblingSlot: { id: 'siblingSlot', from: { node: 'src', port: 'out' }, to: { node: 'sibling', port: slot } },
        ...(state === 'driven' ? Object.fromEntries(keys.map((key, index) => [`driven${index}`, {
          id: `driven${index}`, from: { node: 'src', port: 'out' }, to: { node: 'dynamic', port: key },
        }])) : {}),
      }),
      ...(depth > 0 ? { sub: graph('sub', {
        leaf: { id: 'leaf', type: dynamicSchema.type, values: {}, dynamic: {} },
      }, {}, { body: [whole('pick', 'leaf', 'mode'), whole('typed', 'leaf', 'slot'), whole('members', 'leaf', 'items')] }) } : {}),
      ...(depth === 2 ? { wrapper: graph('wrapper', {
        inner: { id: 'inner', type: '#sub', values: {}, dynamic: {} },
      }, {}, { body: [whole('option', 'inner', 'pick'), whole('variant', 'inner', 'typed'), whole('list', 'inner', 'members')] }) } : {}),
    }) as any
    const app = createWorkflowApp([sourceSchema, dynamicSchema])
    expect(await app.openDocument(doc, 'Dynamic controller ownership')).toEqual([])
    const tab = app.activeTab()!
    const resolved = documentResolver(tab.store.doc, dynamicResolve)(type)!
    for (const [id, values] of [['dynamic', [3, 4, 5]], ['sibling', [30, 40, 50]]] as const) {
      const node = tab.store.doc.graphs.g0!.nodes[id]!
      const connectivity = buildGraphConnectivity(tab.store.doc.graphs.g0!)(node.id)
      const rows = elabInputsOf(elaborateInterface(resolved, node, connectivity)).filter((row) => row.apiName !== undefined)
      const reference = elabInputsOf(elaborateInterface(dynamicSchema, {
        values: { 'mode.seed': values[0], 'slot.seed': values[1], 'items.item1': values[2] },
        dynamic: { mode: { selected: 'a' }, items: { members: ['item1'] } },
      }, {
        ...connectivity,
        isInputConnected: (key) => key === 'slot' || (state === 'driven' && id === 'dynamic'
          && ['mode.seed', 'slot.seed', 'items.item1'].includes(key)),
      })).filter((row) => row.apiName !== undefined)
      expect(rows.map((row) => row.spec.id)).toEqual([keys[0], slot, keys[1], keys[2]])
      expect(reference.map((row) => row.spec.id)).toEqual(['mode.seed', 'slot', 'slot.seed', 'items.item1'])
      rows.forEach((row, index) => {
        const { outer: _scope, ...spec } = row.spec
        expect(spec).toEqual({ ...reference[index]!.spec, id: row.spec.id })
        expect([row.readOnly, row.disabled, row.disabledReason]).toEqual([
          reference[index]!.readOnly, reference[index]!.disabled, reference[index]!.disabledReason,
        ])
      })
    }
    const artifact = compileControllers(tab.store.doc)
    const suffix = depth === 0 ? '' : depth === 1 ? '.leaf' : '.inner.leaf'
    const prompt = (first: number[], second: number[]) => ({
      src: { class_type: sourceSchema.type, inputs: {}, outputIds: ['out'] },
      ...Object.fromEntries(([['dynamic', first], ['sibling', second]] as const)
        .filter(([id]) => id === 'sibling' || state === 'active' || state === 'driven').map(([id, values]) => [
        `${id}${suffix}`, { class_type: dynamicSchema.type, inputs: {
          'mode.seed': id === 'dynamic' && state === 'driven' ? ['src', 0] : values[0],
          slot: ['src', 0], 'slot.seed': id === 'dynamic' && state === 'driven' ? ['src', 0] : values[1],
          'items.item1': id === 'dynamic' && state === 'driven' ? ['src', 0] : values[2],
        }, outputIds: ['out'], outputMembers: { items: ['item1'] }, slotVariants: { mode: 'a' } },
      ])),
    })
    expect(artifact.prompt).toEqual(prompt([3, 4, 5], [30, 40, 50]))
    const ref = { connection: asConnectionId('local'), prompt: asPromptId(`dynamic-controllers-${depth}`) }
    app.registerRun(tab, ref, artifact, 1)
    expect(await app.openExecutionView(ref)).toBe(true)
    const frozen = app.tabs.get().find((item) => item.execution)!
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
    await expect.poll(() => tab.store.doc.graphs.g0!.nodes.sibling!.values[keys[0]!]).toBe(29)
    const firstNext = state === 'active' ? [4, 5, 6] : [3, 4, 5]
    expect(tab.store.doc.graphs.g0!.nodes.dynamic!.values).toEqual(Object.fromEntries(keys.map((key, index) => [key, firstNext[index]])))
    expect(tab.store.doc.graphs.g0!.nodes.sibling!.values).toEqual(Object.fromEntries(keys.map((key, index) => [key, [29, 39, 49][index]])))
    expect(compileControllers(tab.store.doc).prompt).toEqual(prompt(firstNext, [29, 39, 49]))
    expect(frozen.store.doc).toEqual(doc)
    expect(artifact.prompt).toEqual(prompt([3, 4, 5], [30, 40, 50]))
    expect(tab.store.doc.graphs.sub).toEqual(doc.graphs.sub)
    expect(tab.store.doc.graphs.wrapper).toEqual(doc.graphs.wrapper)
    const advanced = tab.store.doc
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 3 })
    expect(tab.store.doc).toBe(advanced)
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc).toEqual(doc)
    expect(tab.store.redo()).toBe(true)
    expect(tab.store.doc).toEqual(advanced)
    const reopened = loadDocument(JSON.parse(JSON.stringify(advanced))).document!
    expect(reopened).toEqual(advanced)
    expect(compileControllers(reopened).prompt).toEqual(prompt(firstNext, [29, 39, 49]))
  })

  it.each([1, 2].flatMap((depth) => [
    { depth, storedMember: true, childDriven: false, primaryMode: 'active', secondaryMode: 'active' },
    { depth, storedMember: false, childDriven: false, primaryMode: 'active', secondaryMode: 'active' },
    { depth, storedMember: true, childDriven: true, primaryMode: 'active', secondaryMode: 'active' },
    { depth, storedMember: true, childDriven: false, primaryMode: 'muted', secondaryMode: 'active' },
    { depth, storedMember: true, childDriven: false, primaryMode: 'bypassed', secondaryMode: 'active' },
    { depth, storedMember: true, childDriven: false, primaryMode: 'active', secondaryMode: 'muted' },
    { depth, storedMember: true, childDriven: false, primaryMode: 'active', secondaryMode: 'bypassed' },
  ]))(
    'advances shifted fan-out through $depth boundaries with stored member $storedMember, child wire $childDriven and modes $primaryMode/$secondaryMode', async ({ depth, storedMember, childDriven, primaryMode, secondaryMode }) => {
    const [choice, slot, groupId] = depth === 1 ? ['pick', 'typed', 'members'] : ['option', 'variant', 'list']
    const keys = [`${choice}.seed`, `${slot}.seed`, `${groupId}.item1`]
    const whole = (id: string, port: string) => ({
      kind: 'input', id, binds: { kind: 'construct', node: 'primary', port },
      alsoBinds: [{ kind: 'construct', node: 'secondary', port }],
    })
    const instance = (id: string, values: number[], mode: string) => ({
      id, type: depth === 1 ? '#sub' : '#wrapper',
      values: Object.fromEntries(keys.filter((_, index) => id !== 'first' || storedMember || index !== 2)
        .map((key, index) => [key, values[index]])),
      dynamic: { [choice]: { selected: 'a' }, [groupId]: { members: ['item1'] } },
      controllers: Object.fromEntries(keys.map((key) => [key, mode])),
    })
    const doc = document({
      g0: graph('g0', {
        src: { id: 'src', type: sourceSchema.type, values: {} },
        first: instance('first', [3, 4, 5], 'increment'),
        second: instance('second', [30, 40, 50], 'decrement'),
      }, Object.fromEntries(['first', 'second'].map((node) => [`${node}Wire`, {
        id: `${node}Wire`, from: { node: 'src', port: 'out' }, to: { node, port: slot },
      }]))),
      sub: graph('sub', { ...Object.fromEntries([['secondary', 20], ['primary', 10]].map(([id, value]) => [id, {
        id, type: dynamicSchema.type, values: { 'items.item1': value },
        mode: id === 'primary' ? primaryMode : secondaryMode,
        dynamic: { items: { members: ['item1'] } }, controllers: { 'items.item1': 'fixed' },
      }])), ...(childDriven ? { internal: { id: 'internal', type: sourceSchema.type, values: {} } } : {}) },
      childDriven ? Object.fromEntries(['mode.seed', 'slot.seed'].map((port, index) => [`childWire${index}`, {
        id: `childWire${index}`, from: { node: 'internal', port: 'out' }, to: { node: 'primary', port },
      }])) : {}, { body: [whole('pick', 'mode'), whole('typed', 'slot'), whole('members', 'items')] }),
      ...(depth === 2 ? { wrapper: graph('wrapper', {
        inner: { id: 'inner', type: '#sub', values: { 'members.item1': 15 },
          dynamic: { members: { members: ['item1'] } }, controllers: { 'members.item1': 'fixed' } },
      }, {}, { body: [['option', 'pick'], ['variant', 'typed'], ['list', 'members']].map(([id, port]) => ({
        kind: 'input', id, binds: { kind: 'construct', node: 'inner', port },
      })) }) } : {}),
    }) as any
    const app = createWorkflowApp([sourceSchema, dynamicSchema])
    expect(await app.openDocument(doc, 'Dynamic fan-out controllers')).toEqual([])
    const tab = app.activeTab()!
    const prompt = (first: number[], second: number[]) => ({
      src: { class_type: sourceSchema.type, inputs: {}, outputIds: ['out'] },
      ...Object.fromEntries(([['first', first], ['second', second]] as const).flatMap(([id, values]) =>
        ([['primary', 10], ['secondary', 20]] as const)
          .filter(([leaf]) => (leaf === 'primary' ? primaryMode : secondaryMode) === 'active').map(([leaf, prefix]) => [
          `${id}.${depth === 1 ? '' : 'inner.'}${leaf}`, {
            class_type: dynamicSchema.type,
            inputs: { 'mode.seed': childDriven && leaf === 'primary' ? [`${id}.${depth === 1 ? '' : 'inner.'}internal`, 0] : values[0],
              slot: ['src', 0], 'slot.seed': childDriven && leaf === 'primary' ? [`${id}.${depth === 1 ? '' : 'inner.'}internal`, 0] : values[1],
              'items.item1': prefix, ...(depth === 2 ? { 'items.item2': 15 } : {}),
              [depth === 1 ? 'items.item2' : 'items.item3']: values[2] },
            outputIds: ['out'], outputMembers: { items: depth === 1 ? ['item1', 'item2'] : ['item1', 'item2', 'item3'] },
            slotVariants: { mode: 'a' },
          },
        ]))),
      ...(childDriven ? Object.fromEntries(['first', 'second'].map((id) => [
        `${id}.${depth === 1 ? '' : 'inner.'}internal`, { class_type: sourceSchema.type, inputs: {}, outputIds: ['out'] },
      ])) : {}),
    })
    const artifact = compileControllers(tab.store.doc)
    const firstUsed = [3, 4, storedMember ? 5 : 1]
    const firstNext = [4, 5, storedMember ? 6 : 2]
    expect(artifact.prompt).toEqual(prompt(firstUsed, [30, 40, 50]))
    const ref = { connection: asConnectionId('local'), prompt: asPromptId(`dynamic-fanout-${depth}`) }
    app.registerRun(tab, ref, artifact, 1)
    expect(await app.openExecutionView(ref)).toBe(true)
    const frozen = app.tabs.get().find((item) => item.execution)!
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
    await expect.poll(() => tab.store.doc.graphs.g0!.nodes.first!.values[keys[0]!]).toBe(4)
    expect(tab.store.doc.graphs.g0!.nodes.first!.values).toEqual(Object.fromEntries(keys.map((key, index) => [key, firstNext[index]])))
    expect(tab.store.doc.graphs.g0!.nodes.second!.values).toEqual(Object.fromEntries(keys.map((key, index) => [key, [29, 39, 49][index]])))
    expect(compileControllers(tab.store.doc).prompt).toEqual(prompt(firstNext, [29, 39, 49]))
    expect(tab.store.doc.graphs.sub).toEqual(doc.graphs.sub)
    expect(tab.store.doc.graphs.wrapper).toEqual(doc.graphs.wrapper)
    expect(frozen.store.doc).toEqual(doc)
    expect(artifact.prompt).toEqual(prompt(firstUsed, [30, 40, 50]))
    const advanced = tab.store.doc
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 3 })
    expect(tab.store.doc).toBe(advanced)
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc).toEqual(doc)
    expect(tab.store.redo()).toBe(true)
    expect(tab.store.doc).toEqual(advanced)
    const reopened = loadDocument(JSON.parse(JSON.stringify(advanced))).document!
    expect(reopened).toEqual(advanced)
    expect(compileControllers(reopened).prompt).toEqual(prompt(firstNext, [29, 39, 49]))
  })

  it.each([1, 2])('inherits whole-construct fan-out values and modes independently through %s boundaries', async (depth) => {
    const choice = depth === 1 ? 'pick' : 'option'
    const slot = depth === 1 ? 'typed' : 'variant'
    const keys = [`${choice}.seed`, `${slot}.seed`]
    for (const scenario of [
      { outer: [23, 24], outerMode: 'decrement', middle: [11, 12], middleMode: 'increment', leaf: [7, 8], used: [23, 24], next: [22, 23] },
      { outer: [23, 24], outerMode: undefined, middle: [11, 12], middleMode: 'decrement', leaf: [7, 8], used: [23, 24], next: depth === 2 ? [22, 23] : [24, 25] },
      { outer: undefined, outerMode: 'decrement', middle: [11, 12], middleMode: 'increment', leaf: [7, 8], used: depth === 2 ? [11, 12] : [7, 8], next: depth === 2 ? [10, 11] : [6, 7] },
      { outer: undefined, outerMode: undefined, middle: [11, 12], middleMode: 'decrement', leaf: [7, 8], used: depth === 2 ? [11, 12] : [7, 8], next: depth === 2 ? [10, 11] : [8, 9] },
      { outer: undefined, outerMode: undefined, middle: undefined, middleMode: 'decrement', leaf: [7, 8], used: [7, 8], next: depth === 2 ? [6, 7] : [8, 9] },
      { outer: undefined, outerMode: undefined, middle: undefined, middleMode: undefined, leaf: [7, 8], used: [7, 8], next: [8, 9] },
      { outer: undefined, outerMode: undefined, middle: undefined, middleMode: undefined, leaf: undefined, used: [1, 1], next: [2, 2] },
    ]) {
      const values = (names: string[], numbers: number[] | undefined) => Object.fromEntries(
        numbers === undefined ? [] : names.map((name, index) => [name, numbers[index]]))
      const modes = (names: string[], mode: string | undefined) => Object.fromEntries(
        mode === undefined ? [] : names.map((name) => [name, mode]))
      const whole = (id: string, node: string, port: string, fanout = false) => ({
        kind: 'input', id, binds: { kind: 'construct', node, port },
        ...(fanout ? { alsoBinds: [{ kind: 'construct', node: 'secondary', port }] } : {}),
      })
      const doc = document({
        g0: graph('g0', {
          src: { id: 'src', type: sourceSchema.type, values: {} },
          first: { id: 'first', type: depth === 1 ? '#sub' : '#wrapper', values: values(keys, scenario.outer),
            controllers: modes(keys, scenario.outerMode), dynamic: { [choice]: { selected: 'a' } } },
          second: { id: 'second', type: depth === 1 ? '#sub' : '#wrapper', values: values(keys, [80, 81]),
            controllers: modes(keys, 'fixed'), dynamic: { [choice]: { selected: 'a' } } },
        }, Object.fromEntries(['first', 'second'].map((node) => [`${node}Wire`, {
          id: `${node}Wire`, from: { node: 'src', port: 'out' }, to: { node, port: slot },
        }]))),
        sub: graph('sub', Object.fromEntries(['secondary', 'primary'].map((id) => [id, {
          id, type: dynamicSchema.type,
          values: values(['mode.seed', 'slot.seed'], id === 'primary' ? scenario.leaf : [17, 18]),
          controllers: modes(['mode.seed', 'slot.seed'], id === 'primary' ? 'increment' : 'decrement'),
        }])), {}, { body: [whole('pick', 'primary', 'mode', true), whole('typed', 'primary', 'slot', true)] }),
        ...(depth === 2 ? { wrapper: graph('wrapper', {
          inner: { id: 'inner', type: '#sub', values: values(['pick.seed', 'typed.seed'], scenario.middle),
            controllers: modes(['pick.seed', 'typed.seed'], scenario.middleMode) },
        }, {}, { body: [whole('option', 'inner', 'pick'), whole('variant', 'inner', 'typed')] }) } : {}),
      }) as any
      const app = createWorkflowApp([sourceSchema, dynamicSchema])
      expect(await app.openDocument(doc, 'Dynamic controller fallbacks')).toEqual([])
      const tab = app.activeTab()!
      const artifact = compileControllers(tab.store.doc)
      const suffix = depth === 1 ? '' : 'inner.'
      const inputs = (numbers: number[]) => ({ 'mode.seed': numbers[0], slot: ['src', 0], 'slot.seed': numbers[1] })
      expect(artifact.prompt[`first.${suffix}primary`]!.inputs).toEqual(inputs(scenario.used))
      const secondary = scenario.outer ?? (depth === 2 ? scenario.middle : undefined) ?? [17, 18]
      expect(artifact.prompt[`first.${suffix}secondary`]!.inputs).toEqual(inputs(secondary))
      const ref = { connection: asConnectionId('local'), prompt: asPromptId('dynamic-fallback') }
      app.registerRun(tab, ref, artifact, 1)
      expect(await app.openExecutionView(ref)).toBe(true)
      const frozen = app.tabs.get().find((item) => item.execution)!
      app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
      await expect.poll(() => tab.store.doc.graphs.g0!.nodes.first!.values).toEqual(values(keys, scenario.next))
      const compiled = compileControllers(tab.store.doc)
      for (const leaf of ['primary', 'secondary']) {
        expect(compiled.prompt[`first.${suffix}${leaf}`]!.inputs).toEqual(inputs(scenario.next))
        expect(compiled.prompt[`second.${suffix}${leaf}`]!.inputs).toEqual(inputs([80, 81]))
      }
      expect(tab.store.doc.graphs.sub).toEqual(doc.graphs.sub)
      expect(tab.store.doc.graphs.wrapper).toEqual(doc.graphs.wrapper)
      expect(frozen.store.doc).toEqual(doc)
      expect(artifact.prompt[`first.${suffix}primary`]!.inputs).toEqual(inputs(scenario.used))
      const advanced = tab.store.doc
      app.store.apply({ kind: 'completed', execution: ref, timestamp: 3 })
      expect(tab.store.doc).toBe(advanced)
      expect(tab.store.undo()).toBe(true)
      expect(tab.store.doc).toEqual(doc)
      expect(tab.store.redo()).toBe(true)
      expect(tab.store.doc).toEqual(advanced)
      const reopened = loadDocument(JSON.parse(JSON.stringify(advanced))).document!
      expect(reopened).toEqual(advanced)
      expect(compileControllers(reopened).prompt).toEqual(compiled.prompt)
    }
  })

  it('stores modes for active dynamic controller value keys', async () => {
    const doc = document({
      g0: graph('g0', {
        src: { id: 'src', type: sourceSchema.type, values: {} },
        dynamic: {
          id: 'dynamic', type: dynamicSchema.type,
          values: { 'mode.seed': 3, 'slot.seed': 4, 'items.item1': 5 },
          dynamic: { mode: { selected: 'a' }, items: { members: ['item1'] } },
        },
      }, {
        slot: { id: 'slot', from: { node: 'src', port: 'out' }, to: { node: 'dynamic', port: 'slot' } },
      }),
    }) as any
    const app = createWorkflowApp()
    ;(app.registry as any).set({ schemas: new Map(), resolve: () => undefined, hash: 'test' })
    app.registerSchemas([sourceSchema, dynamicSchema])
    expect((await app.openDocument(doc, 'Dynamic Controllers'))).toEqual([])
    const tab = app.activeTab()!
    for (const inputId of ['mode.seed', 'slot.seed', 'items.item1']) {
      expect((await app.dispatchTo(tab, {
        command: 'node.setController',
        params: { graphId: 'g0', nodeId: 'dynamic', inputId, mode: 'increment' },
      })).ok).toBe(true)
    }
    expect(tab.store.doc.graphs.g0!.nodes.dynamic!.controllers).toEqual({
      'mode.seed': 'increment',
      'slot.seed': 'increment',
      'items.item1': 'increment',
    })
  })

  it('keeps promoted sibling controllers occurrence-local and inherits definition fallbacks', async () => {
    const controllerSchema: NodeSchema = {
      ...promotedSchema,
      body: [
        { ...controlled('seed', 1), displayName: 'Run seed', tooltip: 'Seed used by this run' },
        { kind: 'output', id: 'out', displayName: 'Result', type: INT },
      ],
    }
    const resolveController = (type: string) => type === controllerSchema.type ? controllerSchema : dynamicResolve(type)
    const binding = (id: string, node: string, port: string) => ({
      kind: 'input', id, binds: { kind: 'port', node, port }, promoted: true,
    })
    for (const depth of [1, 2]) {
      const fallback = depth === 1 ? 5 : 10
      const siblingNext = depth === 1 ? 6 : 9
      const inheritedMode = depth === 1 ? 'increment' : 'decrement'
      for (const wrapped of [false, true]) {
        const field = !wrapped ? 'seed' : depth === 1 ? 'amount' : 'gain'
        const output = wrapped ? 'result' : 'out'
        const suffix = !wrapped ? '' : depth === 1 ? '.leaf' : '.inner.leaf'
        const type = !wrapped ? controllerSchema.type : depth === 1 ? '#sub' : '#wrapper'
        const doc = document({
          g0: graph('g0', {
            left: { id: 'left', type, values: { [field]: 20 }, controllers: { [field]: 'decrement' } },
            right: { id: 'right', type, values: wrapped ? {} : { seed: fallback },
              ...(wrapped ? {} : { controllers: { seed: inheritedMode } }) },
            leftSink: { id: 'leftSink', type: sinkSchema.type, values: {} },
            rightSink: { id: 'rightSink', type: sinkSchema.type, values: {} },
          }, {
            leftWire: { id: 'leftWire', from: { node: 'left', port: output }, to: { node: 'leftSink', port: 'in' } },
            rightWire: { id: 'rightWire', from: { node: 'right', port: output }, to: { node: 'rightSink', port: 'in' } },
          }),
          ...(wrapped ? { sub: graph('sub', {
            leaf: { id: 'leaf', type: controllerSchema.type, values: { seed: 5 }, controllers: { seed: 'increment' } },
          }, {}, { body: [binding('amount', 'leaf', 'seed'),
            { kind: 'output', id: 'result', binds: { kind: 'port', node: 'leaf', port: 'out' } }] }) } : {}),
          ...(wrapped && depth === 2 ? { wrapper: graph('wrapper', {
            inner: { id: 'inner', type: '#sub', values: { amount: 10 }, controllers: { amount: 'decrement' } },
          }, {}, { body: [binding('gain', 'inner', 'amount'),
            { kind: 'output', id: 'result', binds: { kind: 'port', node: 'inner', port: 'result' } }] }) } : {}),
        }) as any
        const app = createWorkflowApp([controllerSchema, sinkSchema])
        expect(await app.openDocument(doc, 'Controller equivalence')).toEqual([])
        const tab = app.activeTab()!
        const resolved = documentResolver(tab.store.doc, resolveController)(type)!
        const { outer: _inputScope, ...input } = inputsOf(resolved)[0]!
        expect(input).toEqual({
          ...inputsOf(controllerSchema)[0]!, id: field,
          optional: wrapped,
          widget: { ...inputsOf(controllerSchema)[0]!.widget!, ...(wrapped ? {
            default: fallback, controllerInitial: inheritedMode,
          } : {}) },
        })
        const { outer: _outputScope, ...resultRow } = outputsOf(resolved)[0]!
        expect(resultRow).toEqual({ ...outputsOf(controllerSchema)[0]!, id: output })
        const compileCurrent = () => {
          const result = compile({ document: tab.store.doc, revision: tab.store.revision, resolve: resolveController,
            scope: { kind: 'full' }, connection: asConnectionId('local'), schemaHash: 'controller-equivalence' })
          if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
          return result.artifact
        }
        const artifact = compileCurrent()
        const prompt = (left: number, right: number) => ({
          [`left${suffix}`]: { class_type: controllerSchema.type, inputs: { seed: left }, outputIds: ['out'] },
          [`right${suffix}`]: { class_type: controllerSchema.type, inputs: { seed: right }, outputIds: ['out'] },
          leftSink: { class_type: sinkSchema.type, inputs: { in: [`left${suffix}`, 0] }, outputIds: [] },
          rightSink: { class_type: sinkSchema.type, inputs: { in: [`right${suffix}`, 0] }, outputIds: [] },
        })
        expect(artifact.prompt).toEqual(prompt(20, fallback))
        const ref = { connection: asConnectionId('local'), prompt: asPromptId(`controller-${depth}-${wrapped}`) }
        app.registerRun(tab, ref, artifact, 1)
        expect(await app.openExecutionView(ref)).toBe(true)
        const frozen = app.tabs.get().find((item) => item.execution)!
        app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
        await expect.poll(() => tab.store.doc.graphs.g0!.nodes.left!.values[field]).toBe(19)
        expect(tab.store.doc.graphs.g0!.nodes.right!.values[field]).toBe(siblingNext)
        expect(compileCurrent().prompt).toEqual(prompt(19, siblingNext))
        expect(frozen.store.doc).toEqual(doc)
        expect(artifact.prompt).toEqual(prompt(20, fallback))
        expect(tab.store.doc.graphs.sub).toEqual(doc.graphs.sub)
        expect(tab.store.doc.graphs.wrapper).toEqual(doc.graphs.wrapper)
        const advanced = tab.store.doc
        app.store.apply({ kind: 'completed', execution: ref, timestamp: 3 })
        expect(tab.store.doc).toBe(advanced)
        expect(tab.store.undo()).toBe(true)
        expect(tab.store.doc).toEqual(doc)
        expect(tab.store.redo()).toBe(true)
        expect(tab.store.doc).toEqual(advanced)
        const reopened = loadDocument(JSON.parse(JSON.stringify(tab.store.doc))).document!
        expect(reopened).toEqual(advanced)
        const recompiled = compile({ document: reopened, revision: 1, resolve: resolveController,
          scope: { kind: 'full' }, connection: asConnectionId('local'), schemaHash: 'controller-equivalence' })
        expect(recompiled.ok).toBe(true)
        if (recompiled.ok) expect(recompiled.artifact.prompt).toEqual(prompt(19, siblingNext))
      }
    }
  })

  it.each([
    ['primary', 'secondary'],
    ['secondary', 'primary'],
  ] as const)('uses the primary fan-out target fallback with node order %s,%s', (...order) => {
    const innerNodes = {
      primary: { id: 'primary', type: promotedSchema.type, values: { seed: 10 }, controllers: { seed: 'increment' } },
      secondary: { id: 'secondary', type: secondarySchema.type, values: { seed: 20 }, controllers: { seed: 'decrement' } },
    }
    const doc = document({
      g0: graph('g0', {
        instance: { id: 'instance', type: '#sub', values: {} },
      }),
      sub: graph('sub', Object.fromEntries(order.map((node) => [node, innerNodes[node]])), {}, {
        body: [
          {
            kind: 'input',
            id: 'seed',
            binds: { kind: 'port', node: 'primary', port: 'seed' },
            alsoBinds: [{ kind: 'port', node: 'secondary', port: 'seed' }],
            promoted: true,
          },
          { kind: 'output', id: 'out', binds: { kind: 'port', node: 'primary', port: 'out' } },
        ],
      }),
    }) as any

    expect(controllerAdvancement(doc, compileControllers(doc), () => 0)).toEqual({
      command: 'batch', params: { invocations: [
        { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'instance', inputId: 'seed', value: 11 } },
      ] },
    })
  })

  it('uses terminal delivery to suppress a linked promoted controller', () => {
    const doc = document({
      g0: graph('g0', {
        src: { id: 'src', type: sourceSchema.type, values: {} },
        left: { id: 'left', type: '#sub', values: { seed: 10 }, controllers: { seed: 'increment' } },
        right: { id: 'right', type: '#sub', values: { seed: 20 }, controllers: { seed: 'increment' } },
      }, {
        linked: { id: 'linked', from: { node: 'src', port: 'out' }, to: { node: 'left', port: 'seed' } },
      }),
      sub: graph('sub', {
        leaf: { id: 'leaf', type: promotedSchema.type, values: { seed: 5 }, controllers: { seed: 'increment' } },
      }, {}, promotedBoundary('leaf')),
    }) as any
    expect(controllerAdvancement(doc, compileControllers(doc), () => 0)).toEqual({
      command: 'batch', params: { invocations: [
        { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'right', inputId: 'seed', value: 21 } },
      ] },
    })
  })

  it('advances the outer owner through a nested promoted chain', () => {
    for (const [outer, middle, leaf, middleMode, used, next] of [
      [20, 10, 5, 'decrement', 20, 19],
      [undefined, 10, 5, 'decrement', 10, 9],
      [undefined, undefined, 5, 'decrement', 5, 4],
      [undefined, undefined, 5, undefined, 5, 6],
      [undefined, undefined, undefined, undefined, 1, 2],
    ] as const) {
      const doc = document({
        g0: graph('g0', {
          outer: { id: 'outer', type: '#wrapper', values: outer === undefined ? {} : { seed: outer } },
          sibling: { id: 'sibling', type: '#wrapper', values: { seed: 80 }, controllers: { seed: 'increment' } },
        }),
        wrapper: graph('wrapper', {
          inner: { id: 'inner', type: '#sub', values: middle === undefined ? {} : { seed: middle },
            ...(middleMode === undefined ? {} : { controllers: { seed: middleMode } }) },
        }, {}, promotedBoundary('inner')),
        sub: graph('sub', {
          leaf: { id: 'leaf', type: promotedSchema.type, values: leaf === undefined ? {} : { seed: leaf }, controllers: { seed: 'increment' } },
        }, {}, promotedBoundary('leaf')),
      }) as any
      const store = new DocumentStore(doc, coreCommandRegistry(), 200, undefined,
        () => ({ kind: 'initial', schemaResolverFor: (current) => documentResolver(current, dynamicResolve) }))
      const artifact = compileControllers(store.doc)
      expect(artifact.prompt['outer.inner.leaf']!.inputs.seed).toBe(used)
      expect(artifact.prompt['sibling.inner.leaf']!.inputs.seed).toBe(80)
      expect(store.dispatch(controllerAdvancement(store.doc, artifact, () => 0)!).ok).toBe(true)
      expect(store.doc.graphs.g0!.nodes.outer!.values.seed).toBe(next)
      expect(store.doc.graphs.g0!.nodes.sibling!.values.seed).toBe(81)
      expect(store.doc.graphs.wrapper).toEqual(doc.graphs.wrapper)
      expect(store.doc.graphs.sub).toEqual(doc.graphs.sub)
      expect(artifact.prompt['outer.inner.leaf']!.inputs.seed).toBe(used)
      expect(artifact.prompt['sibling.inner.leaf']!.inputs.seed).toBe(80)
      expect(store.undo()).toBe(true)
      expect(store.doc).toEqual(doc)
      expect(store.redo()).toBe(true)
      const reopened = loadDocument(JSON.parse(JSON.stringify(store.doc))).document!
      expect(compileControllers(reopened).prompt['outer.inner.leaf']!.inputs.seed).toBe(next)
      expect(compileControllers(reopened).prompt['sibling.inner.leaf']!.inputs.seed).toBe(81)
      expect(reopened.graphs.wrapper).toEqual(doc.graphs.wrapper)
      expect(reopened.graphs.sub).toEqual(doc.graphs.sub)
    }
  })

  it('advances one shared definition owner once across unpromoted instances', () => {
    const doc = document({
      g0: graph('g0', {
        left: { id: 'left', type: '#sub', values: {} },
        right: { id: 'right', type: '#sub', values: {} },
      }),
      sub: graph('sub', {
        leaf: { id: 'leaf', type: promotedSchema.type, values: { seed: 5 }, controllers: { seed: 'increment' } },
      }, {}, {
        body: [
          { kind: 'input', id: 'seed', binds: { kind: 'port', node: 'leaf', port: 'seed' } },
          { kind: 'output', id: 'out', binds: { kind: 'port', node: 'leaf', port: 'out' } },
        ],
      }),
    }) as any
    expect(controllerAdvancement(doc, compileControllers(doc), () => 0)).toEqual({
      command: 'batch', params: { invocations: [
        { command: 'node.setValue', params: { graphId: 'sub', nodeId: 'leaf', inputId: 'seed', value: 6 } },
      ] },
    })
  })

  const promotedSiblings = () => document({
    g0: graph('g0', {
      left: { id: 'left', type: '#sub', values: { seed: 10 }, controllers: { seed: 'decrement' } },
      right: { id: 'right', type: '#sub', values: {} },
    }),
    sub: graph('sub', {
      leaf: { id: 'leaf', type: promotedSchema.type, values: { seed: 5 }, controllers: { seed: 'increment' } },
    }, {}, promotedBoundary('leaf')),
  }) as any

  const occurrenceCompletionHarness = async () => {
    const app = createWorkflowApp()
    ;(app.registry as any).set({ schemas: new Map(), resolve: () => undefined, hash: 'test' })
    app.registerSchemas([sourceSchema, promotedSchema, dynamicSchema])
    expect((await app.openDocument(promotedSiblings(), 'Promoted Controllers'))).toEqual([])
    const tab = app.activeTab()!
    const ref = { connection: asConnectionId('local'), prompt: asPromptId('promoted-controller-run') }
    app.registerRun(tab, ref, compileControllers(tab.store.doc), 1)
    return { app, tab, ref }
  }

  it('applies promoted occurrence owners on completion without mutating the definition', async () => {
    const { app, tab, ref } = (await occurrenceCompletionHarness())
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
    await expect.poll(() => tab.store.doc.graphs.g0!.nodes.left!.values.seed).toBe(9)
    expect(tab.store.doc.graphs.g0!.nodes.right!.values.seed).toBe(6)
    expect(tab.store.doc.graphs.sub!.nodes.leaf!.values.seed).toBe(5)
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.left!.values.seed).toBe(10)
    expect(tab.store.doc.graphs.g0!.nodes.right!.values.seed).toBeUndefined()
  })

  it('invalidates only occurrences whose effective fallback value changed after queueing', async () => {
    const { app, tab, ref } = (await occurrenceCompletionHarness())
    tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'sub', nodeId: 'leaf', inputId: 'seed', value: 7 } })
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
    await expect.poll(() => tab.store.doc.graphs.g0!.nodes.left!.values.seed).toBe(9)
    expect(tab.store.doc.graphs.g0!.nodes.right!.values.seed).toBeUndefined()
    expect(tab.store.doc.graphs.sub!.nodes.leaf!.values.seed).toBe(7)
  })
})

describe('COMBO control-after-generate', () => {
  it('cycles with wraparound and chooses random options uniformly', () => {
    const comboSchema: NodeSchema = {
      type: 'ComboController', displayName: 'Combo Controller', category: 'test', source: 'v3', isOutputNode: true,
      body: [
        { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'STRING' } },
        ...(['up', 'down', 'random'] as const).map((id) => ({
          kind: 'input' as const, id, type: { kind: 'concrete' as const, name: 'COMBO' }, optional: false,
          widget: { widgetType: 'COMBO', options: { options: ['alpha', 'beta', 'gamma'] }, controller: 'after_generate' as const },
        })),
      ],
    }
    const resolveCombo = (type: string) => type === comboSchema.type ? comboSchema : undefined
    const document = {
      format: 'dinkster-workflow' as const, formatVersion: 1 as const, lineage: 'combo-controller', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        combo: { id: 'combo', type: comboSchema.type, values: { up: 'gamma', down: 'alpha', random: 'beta' },
          controllers: { up: 'increment', down: 'decrement', random: 'randomize' } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: {} } } },
    } as any
    const result = compile({ document, revision: 0, resolve: resolveCombo, scope: { kind: 'full' }, connection: asConnectionId('local'), schemaHash: 'test' })
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
    expect(controllerAdvancement(document, result.artifact, () => 0.99)).toEqual({
      command: 'batch', params: { invocations: [
        { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'combo', inputId: 'up', value: 'alpha' } },
        { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'combo', inputId: 'down', value: 'gamma' } },
        { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'combo', inputId: 'random', value: 'gamma' } },
      ] },
    })
  })
})

describe('FLOAT controller advancement (shared canvas stepper semantics)', () => {
  // FLOAT advancement mirrors the canvas edge-zone stepper (core
  // numeric-step): default step 0.1, decimal quantization, min/max
  // clamping, and grid-quantized randomization - never integer seed math.
  const floatSchema: NodeSchema = {
    type: 'FloatSeed', displayName: 'Float Seed', category: 'test', source: 'v3', isOutputNode: true,
    body: [
      { kind: 'output', id: 'out', type: { kind: 'concrete', name: 'FLOAT' } },
      { kind: 'input', id: 'up', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
        widget: { widgetType: 'FLOAT', options: {}, default: 0.2, controller: 'after_generate' } },
      { kind: 'input', id: 'frac', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
        widget: { widgetType: 'FLOAT', options: { min: 0, max: 1, step: 0.25 }, default: 0.5, controller: 'after_generate' } },
      { kind: 'input', id: 'clampUp', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
        widget: { widgetType: 'FLOAT', options: { min: 0.1, max: 0.9, step: 0.1 }, default: 0.5, controller: 'after_generate' } },
      { kind: 'input', id: 'clampDown', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
        widget: { widgetType: 'FLOAT', options: { min: 0.1, max: 0.9, step: 0.1 }, default: 0.5, controller: 'after_generate' } },
      { kind: 'input', id: 'random', type: { kind: 'concrete', name: 'FLOAT' }, optional: false,
        widget: { widgetType: 'FLOAT', options: { min: 0.1, max: 0.9, step: 0.1 }, default: 0.5, controller: 'after_generate' } },
    ],
  }
  const resolveFloat = (type: string) => type === floatSchema.type ? floatSchema : undefined
  const floatFixture = () => ({
    format: 'dinkster-workflow' as const, formatVersion: 1 as const, lineage: 'float-controller-test', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'root', nodes: {
      seed: { id: 'seed', type: 'FloatSeed', values: { up: 0.2, frac: 0.5, clampUp: 0.9, clampDown: 0.1, random: 0.5 },
        controllers: { up: 'increment', frac: 'increment', clampUp: 'increment', clampDown: 'decrement', random: 'randomize' } },
    }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
    view: { graphs: { g0: { nodes: {} } } },
  })
  const compileFloat = (document: any): CompileArtifact => {
    const result = compile({ document, revision: 0, resolve: resolveFloat, scope: { kind: 'full' }, connection: asConnectionId('local'), schemaHash: 'test' })
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
    return result.artifact
  }

  it('steps by the FLOAT default 0.1 / an explicit fractional step, quantized and clamped', () => {
    const document = floatFixture() as any
    const invocation = controllerAdvancement(document, compileFloat(document), () => 0.5)
    expect(invocation).toEqual({ command: 'batch', params: { invocations: [
      // default step 0.1: 0.2 -> 0.3 exactly, never 0.30000000000000004
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'seed', inputId: 'up', value: 0.3 } },
      // explicit fractional step
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'seed', inputId: 'frac', value: 0.75 } },
      // clamped at max / min instead of escaping the bounds
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'seed', inputId: 'clampUp', value: 0.9 } },
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'seed', inputId: 'clampDown', value: 0.1 } },
      // randomize on the 0.1 grid inside [0.1, 0.9]: midpoint draw -> 0.5
      { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'seed', inputId: 'random', value: 0.5 } },
    ] } })
  })

  it('randomizes within fractional bounds to finite grid values at the extremes', () => {
    const document = floatFixture() as any
    const artifact = compileFloat(document)
    for (const draw of [0, 0.25, 0.75, 0.999999]) {
      const invocation = controllerAdvancement(document, artifact, () => draw)
      const random = (invocation?.params as any).invocations
        .find((entry: any) => entry.params.inputId === 'random').params.value as number
      expect(Number.isFinite(random)).toBe(true)
      expect(random).toBeGreaterThanOrEqual(0.1)
      expect(random).toBeLessThanOrEqual(0.9)
      expect(random).toBe(Math.round(random * 10) / 10) // on the 0.1 grid
    }
  })
})

describe('completion integration', () => {
  let app: AppState
  let tab: Tab
  let artifact: CompileArtifact
  let ref: ExecutionRef

  beforeEach(async () => {
    app = createWorkflowApp()
    // Preserve the off-step starting values to test advancement rather than open-time fixes.
    app.settings.set('automaticFixes.numberOutsideLimits', 'ask')
    expect(app.settings.get('features.seedController.enabled')).toBe(true)
    ;(app.registry as any).set({ schemas: new Map(), resolve: () => undefined, hash: 'test' })
    app.registerSchemas([schema])
    expect((await app.openDocument(fixture(), 'Controller Test'))).toEqual([])
    tab = app.activeTab()!
    artifact = compileDoc(tab.store.doc)
    ref = { connection: asConnectionId('local'), prompt: asPromptId('controller-run') }
    app.registerRun(tab, ref, artifact, 1)
  })

  const baseline = { up: 11, down: 11, random: 11, fixed: 11, plain: 11 }

  it('applies all completion changes in one undo step and never advances one run twice', async () => {
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
    await expect.poll(() => tab.store.doc.graphs.g0!.nodes.seed!.values).toMatchObject({ up: 13, down: 10 })
    const once = { ...tab.store.doc.graphs.g0!.nodes.seed!.values }
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 3 })
    expect(tab.store.doc.graphs.g0!.nodes.seed!.values).toEqual(once)
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.seed!.values).toEqual(baseline)
  })

  it.each(['error', 'interrupted'] as const)('does not advance an %s run, and consumes its plan', (kind) => {
    app.store.apply({ kind, execution: ref, timestamp: 2, ...(kind === 'error' ? { detail: { exceptionType: 'Error', exceptionMessage: 'failed', traceback: [] } } : {}) } as any)
    expect(tab.store.doc.graphs.g0!.nodes.seed!.values).toEqual(baseline)
    // A spurious later completion of the same key must find no plan.
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 3 })
    expect(tab.store.doc.graphs.g0!.nodes.seed!.values).toEqual(baseline)
  })

  it('does not capture a plan when the feature is disabled at queue time', () => {
    app.settings.set('features.seedController.enabled', false)
    const other = { connection: asConnectionId('local'), prompt: asPromptId('disabled-run') }
    app.registerRun(tab, other, artifact, 2)
    app.store.apply({ kind: 'completed', execution: other, timestamp: 3 })
    expect(tab.store.doc.graphs.g0!.nodes.seed!.values).toEqual(baseline)
  })

  it('preserves an input edited after queueing while untouched controls advance', async () => {
    tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'seed', inputId: 'up', value: 100 } })
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
    // 'up' fails the compare-and-set (queue-time value was 11); 'down' advances.
    await expect.poll(() => tab.store.doc.graphs.g0!.nodes.seed!.values).toMatchObject({ up: 100, down: 10 })
  })

  it('does not advance an input that becomes driven after queueing', async () => {
    expect(tab.store.dispatch({
      command: 'node.add',
      params: { graphId: 'g0', type: schema.type, position: { x: 0, y: 0 } },
    }).ok).toBe(true)
    expect(tab.store.dispatch({
      command: 'link.connect',
      params: { graphId: 'g0', from: { node: 'n3', port: 'out' }, to: { node: 'seed', port: 'up' } },
    }).ok).toBe(true)
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
    await expect.poll(() => tab.store.doc.graphs.g0!.nodes.seed!.values).toMatchObject({ up: 11, down: 10 })
  })

  it('preserves rapid manual ABA stepping that returns to the queued value', async () => {
    expect(tab.store.dispatch({
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'seed', inputId: 'up', value: 13 },
    }).ok).toBe(true)
    expect(tab.store.dispatch({
      command: 'node.setValue',
      params: { graphId: 'g0', nodeId: 'seed', inputId: 'up', value: 11 },
    }).ok).toBe(true)
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
    // Value equality alone would advance up to 13 and lose the manual +/-.
    await expect.poll(() => tab.store.doc.graphs.g0!.nodes.seed!.values).toMatchObject({ up: 11, down: 10 })
  })

  it('does not advance an input parked to fixed after queueing (mode compare-and-set)', async () => {
    tab.store.dispatch({ command: 'node.setController', params: { graphId: 'g0', nodeId: 'seed', inputId: 'up', mode: 'fixed' } })
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
    // 'up' was queued under 'increment' but is now parked; 'down' advances.
    await expect.poll(() => tab.store.doc.graphs.g0!.nodes.seed!.values).toMatchObject({ up: 11, down: 10 })
  })

  it('skips a step whose mode changed between two non-fixed modes after queueing', async () => {
    // The queued plan is 'decrement' math; applying it under the new
    // 'increment' intent would move the value the wrong way.
    tab.store.dispatch({ command: 'node.setController', params: { graphId: 'g0', nodeId: 'seed', inputId: 'down', mode: 'increment' } })
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
    await expect.poll(() => tab.store.doc.graphs.g0!.nodes.seed!.values).toMatchObject({ up: 13, down: 11 })
  })

  it('does not advance when the live schema no longer marks the widget as a controller', () => {
    // A schema epoch change that removes controlAfterGenerate retires the
    // control: a plan queued under the old schema cannot prove the intent
    // still stands, even though the stored mode string is unchanged.
    const stripped: NodeSchema = {
      ...schema,
      body: schema.body.map((item) => {
        if (item.kind !== 'input' || item.widget?.controller === undefined) return item
        const { controller: _controller, ...widget } = item.widget
        return { ...item, widget }
      }),
    }
    app.registerSchemas([stripped]) // layers over the live registry by type
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
    expect(tab.store.doc.graphs.g0!.nodes.seed!.values).toEqual(baseline)
  })

  it('never advances a replacement session that shares the lineage', async () => {
    expect((await app.openDocument(fixture(), 'Controller Test (reopened)'))).toEqual([])
    const replacement = app.activeTab()!
    expect(replacement.store).not.toBe(tab.store)
    expect(replacement.store.doc.lineage).toBe(tab.store.doc.lineage)
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 2 })
    expect(replacement.store.doc.graphs.g0!.nodes.seed!.values).toEqual(baseline)
    expect(tab.store.doc.graphs.g0!.nodes.seed!.values).toEqual(baseline)
  })

  it('advances exactly once when the completion event beat registration', async () => {
    const fast = { connection: asConnectionId('local'), prompt: asPromptId('fast-run') }
    app.store.apply({ kind: 'completed', execution: fast, timestamp: 2 })
    expect(tab.store.doc.graphs.g0!.nodes.seed!.values).toEqual(baseline) // no plan yet
    app.registerRun(tab, fast, artifact, 3) // plan installed before register republishes
    await expect.poll(() => tab.store.doc.graphs.g0!.nodes.seed!.values).toMatchObject({ up: 13, down: 10 })
    const once = { ...tab.store.doc.graphs.g0!.nodes.seed!.values }
    app.store.apply({ kind: 'completed', execution: fast, timestamp: 4 })
    expect(tab.store.doc.graphs.g0!.nodes.seed!.values).toEqual(once)
  })

  it('survives provisional loss: a revived run still advances exactly once on completion', async () => {
    app.store.markLost(ref, 2) // reconcile verdict: interrupted, but provisional
    expect(tab.store.doc.graphs.g0!.nodes.seed!.values).toEqual(baseline)
    app.store.apply({ kind: 'started', execution: ref, timestamp: 3 }) // live event revives it
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 4 })
    await expect.poll(() => tab.store.doc.graphs.g0!.nodes.seed!.values).toMatchObject({ up: 13, down: 10 })
    const once = { ...tab.store.doc.graphs.g0!.nodes.seed!.values }
    app.store.apply({ kind: 'completed', execution: ref, timestamp: 5 })
    expect(tab.store.doc.graphs.g0!.nodes.seed!.values).toEqual(once)
  })

})

describe('control_after_refresh advancement', () => {
  const route = '/remote/options'
  const combo = (id: string) => ({
    kind: 'input' as const,
    id,
    type: { kind: 'concrete' as const, name: 'COMBO' },
    optional: false,
    widget: {
      widgetType: 'COMBO', options: {}, default: 'a', controller: 'after_refresh' as const,
      remote: { route, refreshButton: true, controlAfterRefresh: 'first' as const },
    },
  })
  const comboSchema: NodeSchema = {
    type: 'RefreshCombo', displayName: 'Refresh Combo', category: 'test', source: 'v3', isOutputNode: false,
    body: [combo('up'), combo('down'), combo('random'), combo('fixed'), combo('shrunk')],
  }
  const sourceSchema: NodeSchema = {
    type: 'ComboSource', displayName: 'Combo Source', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'COMBO' } }],
  }
  const comboFixture = () => ({
    format: 'dinkster-workflow' as const, formatVersion: 1 as const, lineage: 'combo-refresh-test', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'root', nodes: {
      source: { id: 'source', type: 'ComboSource', values: {} },
      combo: {
        id: 'combo', type: 'RefreshCombo',
        values: { up: 'c', down: 'a', random: 'b', fixed: 'b', shrunk: 'removed' },
        controllers: { up: 'increment', down: 'decrement', random: 'randomize', fixed: 'fixed', shrunk: 'increment' },
      },
    }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
    view: { graphs: { g0: { nodes: {} } } },
  })

  async function comboHarness() {
    const app = createWorkflowApp()
    ;(app.registry as unknown as { set(value: unknown): void }).set({ schemas: new Map(), resolve: () => undefined, hash: 'combo-test' })
    app.registerSchemas([comboSchema, sourceSchema])
    expect((await app.openDocument(comboFixture(), 'Combo Refresh'))).toEqual([])
    return { app, tab: app.activeTab()! }
  }

  it('advances increment/decrement with wrap, randomize uniformly, and leaves fixed untouched', async () => {
    const { app, tab } = (await comboHarness())
    const plan = app.prepareComboRefresh(tab, route)
    await app.completeComboRefresh(plan, ['a', 'b', 'c'], () => 0.5)
    expect(tab.store.doc.graphs.g0!.nodes.combo!.values).toEqual({
      up: 'a', down: 'c', random: 'b', fixed: 'b', shrunk: 'a',
    })
  })

  it.each([true, false])('forwards delayed refresh acceptance %s without publishing early or applying twice', async (accepted) => {
    const { app, tab } = (await comboHarness())
    const baseline = structuredClone(tab.store.doc)
    const dispatch = app.dispatchTo.bind(app)
    let release!: () => void
    const admission = new Promise<void>((resolve) => { release = resolve })
    app.dispatchTo = async (destination, invocation) => {
      await admission
      return accepted ? dispatch(destination, invocation) : { ok: false, diagnostics: [] }
    }
    const plan = app.prepareComboRefresh(tab, route)
    const completion = app.completeComboRefresh(plan, ['a', 'b', 'c'], () => 0.5)
    expect(tab.store.doc).toEqual(baseline)
    app.completeComboRefresh(plan, ['x', 'y'], () => 0)
    release()
    expect(await completion).toMatchObject({ ok: accepted })
    if (accepted) {
      expect(tab.store.doc.graphs.g0!.nodes.combo!.values).toEqual({
        up: 'a', down: 'c', random: 'b', fixed: 'b', shrunk: 'a',
      })
      expect(tab.store.undo()).toBe(true)
    }
    expect(tab.store.doc).toEqual(baseline)
    expect(tab.store.undo()).toBe(false)
  })

  it('uses first/last wrap anchors when refreshed options no longer contain the stored value', async () => {
    const { app, tab } = (await comboHarness())
    tab.store.dispatch({ command: 'node.setController', params: { graphId: 'g0', nodeId: 'combo', inputId: 'shrunk', mode: 'decrement' } })
    const plan = app.prepareComboRefresh(tab, route)
    await app.completeComboRefresh(plan, ['new-a', 'new-b'], () => 0)
    expect(tab.store.doc.graphs.g0!.nodes.combo!.values.shrunk).toBe('new-b')
  })

  it('compare-and-set preserves a user edit made while the source is stale', async () => {
    const { app, tab } = (await comboHarness())
    const plan = app.prepareComboRefresh(tab, route)
    tab.store.dispatch({ command: 'node.setValue', params: { graphId: 'g0', nodeId: 'combo', inputId: 'up', value: 'user-edit' } })
    await app.completeComboRefresh(plan, ['a', 'b', 'c'], () => 0)
    expect(tab.store.doc.graphs.g0!.nodes.combo!.values).toMatchObject({ up: 'user-edit', down: 'c' })
  })

  it('suppresses plans while disabled and consumes an in-flight plan when disabled', async () => {
    const { app, tab } = (await comboHarness())
    app.settings.set('features.seedController.enabled', false)
    expect(app.prepareComboRefresh(tab, route)).toBeUndefined()
    app.settings.set('features.seedController.enabled', true)
    const plan = app.prepareComboRefresh(tab, route)
    app.settings.set('features.seedController.enabled', false)
    const baseline = { ...tab.store.doc.graphs.g0!.nodes.combo!.values }
    await app.completeComboRefresh(plan, ['a', 'b', 'c'], () => 0)
    expect(tab.store.doc.graphs.g0!.nodes.combo!.values).toEqual(baseline)
  })

  it('applies one fresh completion at most once and batches all values into one undo step', async () => {
    const { app, tab } = (await comboHarness())
    const baseline = { ...tab.store.doc.graphs.g0!.nodes.combo!.values }
    const plan = app.prepareComboRefresh(tab, route)
    await app.completeComboRefresh(plan, ['a', 'b', 'c'], () => 0)
    const once = { ...tab.store.doc.graphs.g0!.nodes.combo!.values }
    await app.completeComboRefresh(plan, ['x', 'y'], () => 0)
    expect(tab.store.doc.graphs.g0!.nodes.combo!.values).toEqual(once)
    expect(tab.store.undo()).toBe(true)
    expect(tab.store.doc.graphs.g0!.nodes.combo!.values).toEqual(baseline)
  })

})
