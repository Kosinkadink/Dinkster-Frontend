import type { SchemaRegistry } from '@dinkster/client'
import {
  expect,
  mockProjectPacks,
  nativeTest as test,
  waitForWorkspaceReady,
  type Page,
} from './fixtures.js'

async function openMembers(
  page: Page,
  kept: boolean,
  named = false,
): Promise<void> {
  await mockProjectPacks(page)
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(
    async ({ kept, named }) => {
      const app = window.__dinksterTest!.app
      const type = { kind: 'concrete' as const, name: 'INT' }
      const construct = named ? 'values' : 'branch'
      const members = named
        ? ['a', 'b', 'c']
        : ['branch1', 'branch2', 'branch3']
      app.registerSchemas([
        {
          type: 'MemberSwitch',
          displayName: named ? 'Math Expression' : 'Switch',
          category: 'test',
          source: 'v3',
          isOutputNode: false,
          body: [
            {
              kind: 'group',
              id: construct,
              value: {
                kind: 'input',
                id: named ? 'value' : 'branch',
                type,
                optional: true,
              },
              keys: named
                ? {
                    kind: 'named',
                    names: 'abcdefghijklmnopqrstuvwxyz'.split(''),
                  }
                : { kind: 'numbered', prefix: 'branch', start: 1, pad: 0 },
              grows: named ? 'link' : 'button',
              addLabel: 'Add branch',
              minMembers: 1,
              reorderable: !named,
            },
            { kind: 'output', id: 'value', type },
          ],
        },
        {
          type: 'MemberSource',
          displayName: 'Number',
          category: 'test',
          source: 'v3',
          isOutputNode: false,
          body: [{ kind: 'output', id: 'value', type }],
        },
      ])
      if (kept) {
        const backend = app.backendForTab(app.activeTab()!)
        backend.keptRegistry.set(
          backend.registry.get() as unknown as SchemaRegistry,
        )
        backend.registry.set(undefined)
      }
      await app.openDocument(
        {
          format: 'dinkster-workflow',
          formatVersion: 1,
          lineage: 'member-editing',
          root: 'g0',
          graphs: {
            g0: {
              id: 'g0',
              name: 'root',
              nextOrdinal: 100,
              nets: {},
              reroutes: {},
              nodes: {
                sw: {
                  id: 'sw',
                  type: 'MemberSwitch',
                  values: named ? { 'values.b': 7 } : {},
                  dynamic: { [construct]: { members, seq: 4 } },
                },
                a: { id: 'a', type: 'MemberSource', values: {} },
                b: { id: 'b', type: 'MemberSource', values: {} },
                c: { id: 'c', type: 'MemberSource', values: {} },
              },
              links: {
                l1: {
                  id: 'l1',
                  from: { node: 'a', port: 'value' },
                  to: { node: 'sw', port: `${construct}.${members[0]}` },
                },
                l2: {
                  id: 'l2',
                  from: { node: 'b', port: 'value' },
                  to: { node: 'sw', port: `${construct}.${members[1]}` },
                },
                l3: {
                  id: 'l3',
                  from: { node: 'c', port: 'value' },
                  to: { node: 'sw', port: `${construct}.${members[2]}` },
                },
              },
            },
          },
          view: {
            graphs: {
              g0: {
                nodes: {
                  sw: { position: { x: 500, y: 150 } },
                  a: { position: { x: 100, y: 80 } },
                  b: { position: { x: 100, y: 230 } },
                  c: { position: { x: 100, y: 380 } },
                },
              },
            },
          },
        },
        'Switch branches',
      )
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    },
    { kept, named },
  )
  await expect
    .poll(() =>
      page.evaluate(
        () => 'status' in window.__dinksterTest!.app.activeTab()!.store,
      ),
    )
    .toBe(true)
  await expect
    .poll(() =>
      page.evaluate(() =>
        window
          .__dinksterTest!.renderer!.getScene()
          .nodes.some((node) => node.id === 'sw'),
      ),
    )
    .toBe(true)
}

const graph = (page: Page) =>
  page.evaluate(() => {
    const { nodes, links } =
      window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!
    return { nodes, links }
  })

async function memberPoint(
  page: Page,
  member: string,
  control: 'remove' | 'grip',
) {
  await page.waitForFunction(
    ({ member, control }) => {
      const row = window
        .__dinksterTest!.renderer!.getScene()
        .nodes.find((node) => node.id === 'sw')
        ?.layout.rows.find((entry) => entry.remove?.member === member)
      return (
        row !== undefined && (control === 'remove' || row.reorder !== undefined)
      )
    },
    { member, control },
  )
  return page.evaluate(
    ({ member, control }) => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().nodes.find((entry) => entry.id === 'sw')!
      const row = node.layout.rows.find(
        (entry) => entry.remove?.member === member,
      )!
      const viewport = renderer.getViewport()
      const rect = document
        .querySelector('[data-testid=graph-canvas]')!
        .getBoundingClientRect()
      const x =
        control === 'remove'
          ? node.layout.width - row.crossInset! - 4
          : row.reorder!.gripX
      return {
        x: rect.left + (node.x + x) * viewport.scale + viewport.x,
        y:
          rect.top +
          (node.y + row.y + row.height / 2) * viewport.scale +
          viewport.y,
      }
    },
    { member, control },
  )
}

test('growing members preserve wires and undo, and refusals use one readable toast', async ({
  page,
}) => {
  for (const kept of [false, true]) {
    await test.step(`remove wired branch 2 and undo with ${kept ? 'kept' : 'live'} schemas`, async () => {
      await openMembers(page, kept)
      const before = await graph(page)
      const point = await memberPoint(page, 'branch2', 'remove')
      await page.mouse.click(point.x, point.y)
      await expect
        .poll(
          async () => (await graph(page)).nodes.sw!.dynamic!.branch!.members,
        )
        .toEqual(['branch1', 'branch3'])
      expect((await graph(page)).links).toEqual({
        l1: before.links.l1,
        l3: before.links.l3,
      })
      await page.getByTestId('graph-canvas').focus()
      await page.keyboard.press('Control+z')
      await expect.poll(() => graph(page)).toEqual(before)
    })

    await test.step(`move wired branch 3 above branch 1 and undo with ${kept ? 'kept' : 'live'} schemas`, async () => {
      await openMembers(page, kept)
      const before = await graph(page)
      const start = await memberPoint(page, 'branch3', 'grip')
      const end = await memberPoint(page, 'branch1', 'grip')
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(end.x, end.y - 12, { steps: 10 })
      await page.mouse.up()
      await expect
        .poll(
          async () => (await graph(page)).nodes.sw!.dynamic!.branch!.members,
        )
        .toEqual(['branch3', 'branch1', 'branch2'])
      expect((await graph(page)).links).toEqual(before.links)
      await expect
        .poll(() =>
          page.evaluate(() =>
            window
              .__dinksterTest!.renderer!.getScene()
              .nodes.find((node) => node.id === 'sw')!
              .layout.pins.filter((pin) => pin.direction === 'in')
              .map((pin) => pin.portId),
          ),
        )
        .toEqual(['branch.branch3', 'branch.branch1', 'branch.branch2'])
      await page.getByTestId('graph-canvas').focus()
      await page.keyboard.press('Control+z')
      await expect.poll(() => graph(page)).toEqual(before)
    })
  }

  await test.step('remove a wired named value with kept schemas, without offering reorder handles', async () => {
    await openMembers(page, true, true)
    const before = await graph(page)
    expect(
      await page.evaluate(() =>
        window
          .__dinksterTest!.renderer!.getScene()
          .nodes.find((node) => node.id === 'sw')!
          .layout.rows.some((row) => row.reorder !== undefined),
      ),
    ).toBe(false)
    const point = await memberPoint(page, 'b', 'remove')
    await page.mouse.click(point.x, point.y)
    await expect
      .poll(async () => (await graph(page)).nodes.sw!.dynamic!.values!.members)
      .toEqual(['a', 'c'])
    expect((await graph(page)).links).toEqual({
      l1: before.links.l1,
      l3: before.links.l3,
    })
    await expect
      .poll(() =>
        page.evaluate(() =>
          window
            .__dinksterTest!.renderer!.getScene()
            .nodes.find((node) => node.id === 'sw')!
            .layout.pins.filter((pin) => pin.direction === 'in')
            .map((pin) => ({ port: pin.portId, ghost: pin.ghost === true })),
        ),
      )
      .toEqual([
        { port: 'values.a', ghost: false },
        { port: 'values.b', ghost: true },
        { port: 'values.c', ghost: false },
      ])
    const removed = await graph(page)
    const [from, to] = await page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!
      const nodes = renderer.getScene().nodes
      const viewport = renderer.getViewport()
      const rect = document
        .querySelector('[data-testid=graph-canvas]')!
        .getBoundingClientRect()
      return [
        { node: 'b', direction: 'out', port: 'value' },
        { node: 'sw', direction: 'in', port: 'values.b' },
      ].map((endpoint) => {
        const node = nodes.find((node) => node.id === endpoint.node)!
        const pin = node.layout.pins.find(
          (pin) =>
            pin.direction === endpoint.direction &&
            pin.portId === endpoint.port,
        )!
        return {
          x:
            rect.left +
            viewport.x +
            (node.x + (endpoint.direction === 'out' ? node.layout.width : 0)) *
              viewport.scale,
          y: rect.top + viewport.y + (node.y + pin.y) * viewport.scale,
        }
      })
    })
    await page.mouse.move(from!.x, from!.y)
    await page.mouse.down()
    await page.mouse.move(to!.x, to!.y, { steps: 10 })
    await page.mouse.up()
    await expect
      .poll(() =>
        page.evaluate(() =>
          window
            .__dinksterTest!.renderer!.getScene()
            .nodes.find((node) => node.id === 'sw')!
            .layout.pins.filter((pin) => pin.direction === 'in')
            .map((pin) => ({ port: pin.portId, ghost: pin.ghost === true })),
        ),
      )
      .toEqual([
        { port: 'values.a', ghost: false },
        { port: 'values.b', ghost: false },
        { port: 'values.c', ghost: false },
        { port: 'values.d', ghost: true },
      ])
    const rewired = await graph(page)
    expect(rewired.links.l1).toEqual(before.links.l1)
    expect(rewired.links.l3).toEqual(before.links.l3)
    expect(Object.values(rewired.links)).toContainEqual(
      expect.objectContaining({
        from: { node: 'b', port: 'value' },
        to: { node: 'sw', port: 'values.b' },
      }),
    )
    await page.getByTestId('graph-canvas').focus()
    await page.keyboard.press('Control+z')
    await expect.poll(() => graph(page)).toEqual(removed)
    await page.keyboard.press('Control+z')
    await expect.poll(() => graph(page)).toEqual(before)
  })

  await test.step('a stale reorder handle refuses through the shared toast', async () => {
    await openMembers(page, true)
    const before = await graph(page)
    const problemsBefore = await page.evaluate(() =>
      window.__dinksterTest!.app.problems.get(),
    )
    const start = await memberPoint(page, 'branch3', 'grip')
    const end = await memberPoint(page, 'branch1', 'grip')
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y - 12, { steps: 10 })
    await page.evaluate(() => {
      const app = window.__dinksterTest!.app
      const registry = app.backendForTab(app.activeTab()!).keptRegistry.get()!
      const schema = registry.resolve('MemberSwitch')!
      const updated = structuredClone(schema)
      Reflect.deleteProperty(
        updated.body.find((item) => item.kind === 'group')!,
        'reorderable',
      )
      const resolve = registry.resolve
      // Replace immutable schemas without redrawing the stale handles under test.
      Object.assign(registry, {
        schemas: new Map([...registry.schemas, [updated.type, updated]]),
        resolve: Object.assign(
          (type: string) => (type === updated.type ? updated : resolve(type)),
          resolve,
        ),
      })
    })
    await page.mouse.up()
    const toast = page
      .locator('.dinkster-toast-message:not([data-message-measuring])')
      .filter({ hasText: 'Cannot reorder: this list has a fixed order.' })
    await expect(toast).toBeVisible()
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y - 12, { steps: 10 })
    await page.mouse.up()
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window
              .__dinksterTest!.app.logs.get()
              .filter(
                (entry) =>
                  entry.source === 'canvas' &&
                  entry.message.includes('dynamic.notReorderable'),
              ).length,
        ),
      )
      .toBe(2)
    await expect(toast).toHaveCount(1)
    expect(
      await page.evaluate(() => window.__dinksterTest!.app.problems.get()),
    ).toEqual(problemsBefore)
    await expect(page.getByTestId('gesture-refusal-toast')).toBeHidden()
    expect(await graph(page)).toEqual(before)
  })
})

test('keyboard group actions preserve member wires and survive reopening', async ({
  page,
}) => {
  await openMembers(page, false)
  const before = await graph(page)
  const nav = page.getByTestId('canvas-semantic-navigator')
  const activate = async (label: string) => {
    await nav.focus()
    await page.keyboard.press('Home')
    for (let index = 0; index < 80; index++) {
      const active = await nav.getAttribute('aria-activedescendant')
      if (
        (await page.locator(`[id="${active}"]`).getAttribute('aria-label')) ===
        label
      ) {
        await page.keyboard.press('Enter')
        return
      }
      await page.keyboard.press('ArrowDown')
    }
    throw new Error(`Missing group action: ${label}`)
  }
  await activate('Move up, Switch, branch, branch3')
  await expect
    .poll(async () => (await graph(page)).nodes.sw!.dynamic!.branch!.members)
    .toEqual(['branch1', 'branch3', 'branch2'])
  expect((await graph(page)).links).toEqual(before.links)
  await activate('Remove, Switch, branch, branch1')
  await expect
    .poll(async () => Object.keys((await graph(page)).links))
    .toEqual(['l2', 'l3'])
  await activate('Add branch, Switch, branch')
  await expect
    .poll(
      async () =>
        (await graph(page)).nodes.sw!.dynamic!.branch!.members!.length,
    )
    .toBe(3)
  const edited = await graph(page)
  const saved = await page.evaluate(() =>
    JSON.parse(
      JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc),
    ),
  )
  await page.evaluate(async (document) => {
    const app = window.__dinksterTest!.app
    await app.openDocument(
      { ...document, lineage: 'reopened-members' },
      'Reopened members',
    )
    await app.settleWorkflow(app.activeTab()!)
  }, saved)
  expect(await graph(page)).toEqual(edited)
})
