import { expect, it } from 'vitest'
import type { Scene } from '@dinkster/canvas'
import type { WorkflowDocument } from '@dinkster/core'
import { arrangement } from '../src/arrange.js'

const node = (id: string, x: number, y: number, width = 100) => ({
  id, x, y, layout: { width, height: 60 }, node: { id, virtual: id === 'note' },
})
const port = (id: string) => ({ kind: 'port', node: id, port: 'value' })
const bend = (id: string) => ({ kind: 'reroute', reroute: id })

function fixture(folded = false) {
  const nodes = [node('a', 200, 200), node('b', 500, 400, 150), node('c', 1000, 50), node('pin', 1400, 300), node('note', 1600, 600)]
  const links = [
    { from: port('a'), to: bend('inner'), x1: 300, y1: 220, x2: 400, y2: 320 },
    { from: bend('inner'), to: port('b'), x1: 400, y1: 320, x2: 500, y2: 420 },
    { from: port('b'), to: bend('cross'), x1: 650, y1: 420, x2: 850, y2: 250 },
    { from: bend('cross'), to: port('c'), x1: 850, y1: 250, x2: 1000, y2: 70 },
  ].map((link, i) => ({ ...link, id: String(i) }))
  const reroutes = [{ id: 'inner', x: 400, y: 320 }, { id: 'cross', x: 850, y: 250 }]
  const scene = {
    graphId: 'g', nodes, links, reroutes, boundaryNodes: [],
    groups: [
      { id: 'outer', x: 100, y: 80, width: 700, height: 550, folded },
      { id: 'child', x: 150, y: 140, width: 550, height: 400 },
    ],
    groupMembership: { nodes: { a: 'child', b: 'child' }, groups: { child: 'outer' }, reroutes: { inner: 'child', cross: 'outer' }, boundary: {} },
  } as unknown as Scene
  const graph = {
    nodes: Object.fromEntries(nodes.map((n) => [n.id, n.node])), nets: {},
    links: Object.fromEntries(links.map((l) => [l.id, l])), reroutes: Object.fromEntries(reroutes.map((r) => [r.id, r])),
  }
  const doc = { graphs: { g: graph }, view: { graphs: { g: { nodes: { pin: { pinned: true } } } } } } as unknown as WorkflowDocument
  return { doc, scene }
}

it('projects only internal bends, refits nested open bounds and excludes pins from eligibility', () => {
  const { doc, scene } = fixture()
  const layout = arrangement(doc, scene, new Set(['a', 'b', 'pin']), new Set())
  expect(layout.count).toBe(2)
  expect(layout.plan('horizontal').nodes.size).toBe(0)
  const plan = layout.plan('top')
  expect(plan.nodes).toEqual(new Map([['b', { x: 500, y: 200 }]]))
  expect(plan.reroutes).toEqual(new Map([['inner', { x: 400, y: 220 }]]))
  const child = plan.groups.get('child')!, outer = plan.groups.get('outer')!
  expect(child.y + child.height).toBeLessThan(400)
  expect(outer.y).toBeLessThan(child.y)
  expect(outer.x + outer.width).toBeGreaterThan(850)
})

it('moves nested selected frames once, preserving member offsets and leaving crossing bends behind', () => {
  const { doc, scene } = fixture()
  const layout = arrangement(doc, scene, new Set(['a', 'note']), new Set(['outer', 'child']))
  expect(layout.count).toBe(2)
  const plan = layout.plan('bottom')
  expect(plan.groups.get('child')).toEqual({ x: 150, y: 170, width: 550, height: 400 })
  expect(plan.nodes.get('b')).toEqual({ x: 500, y: 430 })
  expect(plan.reroutes).toEqual(new Map([['inner', { x: 400, y: 350 }]]))
})

it.each(['clear', 'compact'] as const)('reserves boundary space and carries folded contents through %s', (mode) => {
  const { doc, scene } = fixture(true)
  const plan = arrangement(doc, { ...scene, boundaryNodes: [
    { side: 'inputs', x: 0, y: 0, layout: scene.nodes[0]!.layout },
    { side: 'outputs', x: 200, y: 0, layout: scene.nodes[0]!.layout },
  ] }, new Set(), new Set()).plan(mode)
  const frame = plan.groups.get('outer')!
  expect(plan.nodes.get('a')).toEqual({ x: frame.x + 100, y: frame.y + 120 })
  expect(plan.groups.get('child')!.x).toBe(frame.x + 50)
  expect(plan.nodes.get('c')!.x).toBeGreaterThan(frame.x + frame.width)
  expect(plan.nodes.has('pin')).toBe(false)
  expect(plan.nodes.has('note')).toBe(false)
  expect(plan.boundary.get('inputs')!.x + 100).toBeLessThan(frame.x)
  expect(plan.boundary.get('outputs')!.x).toBeGreaterThan(plan.nodes.get('c')!.x + 100)
})

it.each(['clear', 'compact'] as const)('keeps unwired member dots inside the refitted frame without stretching it in %s', (mode) => {
  const { doc, scene } = fixture()
  const baseline = arrangement(doc, scene, new Set(), new Set()).plan(mode)
  const withDots = {
    ...scene,
    reroutes: [...scene.reroutes, { id: 'member', x: 690, y: 530 }, { id: 'outside', x: 2000, y: 500 }],
    groupMembership: { ...scene.groupMembership!, reroutes: { ...scene.groupMembership!.reroutes, member: 'child' } },
  } as Scene
  const layout = arrangement(doc, withDots, new Set(['a', 'b']), new Set())
  const plan = layout.plan(mode)
  expect(plan.groups).toEqual(baseline.groups)
  const frame = plan.groups.get('child')!, dot = plan.reroutes.get('member')!
  expect(dot.x).toBeGreaterThan(frame.x)
  expect(dot.x).toBeLessThan(Math.min(plan.nodes.get('a')!.x, plan.nodes.get('b')!.x))
  expect(dot.y).toBeGreaterThan(frame.y)
  expect(dot.y).toBeLessThan(frame.y + frame.height)
  expect(plan.reroutes.has('outside')).toBe(false)
  expect(layout.plan('tidy').reroutes.has('member')).toBe(false)
})

it.each(['clear', 'compact'] as const)('keeps an intervening nonmember clear of nested frames and titles in %s', (mode) => {
  const { doc, scene } = fixture()
  const groupMembership = { ...scene.groupMembership!, nodes: { a: 'child', c: 'child' } }
  const plan = arrangement(doc, { ...scene, groupMembership }, new Set(), new Set()).plan(mode)
  const child = plan.groups.get('child')!, outer = plan.groups.get('outer')!
  for (const id of ['a', 'c']) {
    const p = plan.nodes.get(id)!
    expect(p.x).toBeGreaterThan(child.x)
    expect(p.y).toBeGreaterThan(child.y + 30)
    expect(p.x + 100).toBeLessThan(child.x + child.width)
    expect(p.y + 60).toBeLessThan(child.y + child.height)
  }
  const b = plan.nodes.get('b')!
  expect(b.x + 150 <= outer.x || b.x >= outer.x + outer.width ||
    b.y + 60 <= outer.y || b.y >= outer.y + outer.height).toBe(true)
})

it('uses measured widths for distribution and recomputes spacing from the original selection', () => {
  const { doc, scene } = fixture()
  const layout = arrangement(doc, scene, new Set(['a', 'b', 'note']), new Set())
  expect(layout.plan('horizontal').nodes.get('b')!.x).toBe(875)
  const loose = layout.plan('tidy', 48), tight = layout.plan('tidy', 0)
  expect(loose.nodes.get('note')!.x - tight.nodes.get('note')!.x).toBe(96)
  expect(layout.plan('tidy', 48)).toEqual(loose)
})

it('clears a pin even when avoiding it on one row pushes another row into the pin', () => {
  const { doc, scene } = fixture()
  const nodes = [node('a', 0, 0), node('b', 200, 80), node('pin', 0, 80)] as unknown as Scene['nodes']
  const plan = arrangement(doc, { ...scene, nodes }, new Set(['a', 'b']), new Set()).plan('left')
  expect(plan.nodes.get('a')!.y).toBeGreaterThanOrEqual(140)
  expect(plan.nodes.get('b')!.y).toBe(plan.nodes.get('a')!.y + 80)
  expect(plan.nodes.has('pin')).toBe(false)
})
