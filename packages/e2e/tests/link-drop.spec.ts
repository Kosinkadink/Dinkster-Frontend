/**
 * Noodle-drop compatible-node search: releasing a FRESH link drag over
 * empty canvas opens the palette constrained to entries that can terminate
 * the dangling end; picking one holds the wired preview until a click
 * inserts the node AND connects it in one undo step. Rewires keep their
 * disconnect-on-empty behavior, and Escape cancels without an edit.
 */
import { expect, mockProjectPacks, nativeTest, skipWithoutNativeCatalog, test, waitForWorkspaceReady, type Page } from './fixtures.js'

/** Reset the viewport to identity so world coords == canvas CSS pixels. */
async function identityViewport(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
}

/** Page coordinates of a pin on a scene node (assumes identity viewport). */
async function pinPoint(
  page: Page,
  nodeId: string,
  direction: 'in' | 'out',
  portId: string,
): Promise<{ x: number; y: number }> {
  await page.waitForFunction(({ nodeId, direction, portId }) =>
    window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === nodeId)
      ?.layout.pins.some((pin) => pin.direction === direction && pin.portId === portId),
  { nodeId, direction, portId }, { timeout: 5000 })
  return page.evaluate(
    ({ nodeId, direction, portId }) => {
      const r = window.__dinksterTest!.renderer!
      const vp = r.getViewport()
      const node = r.getScene().nodes.find((n) => n.id === nodeId)
      if (!node) throw new Error(`no scene node '${nodeId}'`)
      const pin = node.layout.pins.find((p) => p.direction === direction && p.portId === portId)
      if (!pin) throw new Error(`no pin ${direction}:${portId} on '${nodeId}'`)
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return {
        x: rect.left + (node.x + (direction === 'in' ? 0 : node.layout.width)) * vp.scale + vp.x,
        y: rect.top + (node.y + pin.y) * vp.scale + vp.y,
      }
    },
    { nodeId, direction, portId },
  )
}

/** Page coordinates safely inside a node body, away from every pin. */
async function nodeBodyPoint(page: Page, nodeId: string): Promise<{ x: number; y: number }> {
  return page.evaluate((nodeId) => {
    const r = window.__dinksterTest!.renderer!
    const vp = r.getViewport()
    const node = r.getScene().nodes.find((n) => n.id === nodeId)
    if (!node) throw new Error(`no scene node '${nodeId}'`)
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return {
      x: rect.left + (node.x + node.layout.width / 2) * vp.scale + vp.x,
      y: rect.top + (node.y + node.layout.height / 2) * vp.scale + vp.y,
    }
  }, nodeId)
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  // Two intermediate moves: cross the drag threshold, then land exactly.
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2)
  await page.mouse.move(to.x, to.y)
  await page.mouse.up()
}

/** Well inside the canvas but empty world space (fixture nodes sit left). */
const EMPTY = { x: 900, y: 750 }

const activeDoc = (page: Page) => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)

async function singleAddedNode(page: Page, previousIds: readonly string[]): Promise<{ id: string; type: string }> {
  const added = await page.evaluate((before) => {
    const nodes = window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes
    return Object.entries(nodes)
      .filter(([id]) => !before.includes(id))
      .map(([id, node]) => ({ id, type: node.type }))
  }, previousIds)
  expect(added).toHaveLength(1)
  return added[0]!
}

async function prepareTest(page: Page): Promise<void> {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.waitForFunction(() => 'status' in window.__dinksterTest!.app.activeTab()!.store)
  await identityViewport(page)
}

async function placeHeldNode(page: Page): Promise<{ x: number; y: number }> {
  await page.mouse.move(EMPTY.x, EMPTY.y)
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-placement-ghost', 'visible')
  const ghost = await page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay().placementGhost!)
  await page.mouse.click(EMPTY.x, EMPTY.y)
  return { x: Math.round(ghost.x), y: Math.round(ghost.y) }
}

test.beforeEach(async ({ page }) => {
  await prepareTest(page)
})

nativeTest.beforeEach(async ({ page, request }, testInfo) => {
  await skipWithoutNativeCatalog(request, testInfo)
  await prepareTest(page)
})

nativeTest('record type refusals use display words and preserve the existing wire in both drag directions', async ({ page }) => {
  await mockProjectPacks(page)
  await page.reload()
  await waitForWorkspaceReady(page)
  for (const displayName of [undefined, 'Generation settings']) {
    await page.evaluate(async (displayName) => {
      const app = window.__dinksterTest!.app
      app.registerSchemas([
        { type: 'RecordSource', displayName: 'Settings', category: 'test', source: 'v3', isOutputNode: false,
          body: [{ kind: 'output', id: 'out', type: { kind: 'record', name: 'pack.bundle', fields: [],
            ...(displayName === undefined ? {} : { displayName }) } }] },
        { type: 'NumberSink', displayName: 'Use seed', category: 'test', source: 'v3', isOutputNode: false,
          body: [{ kind: 'input', id: 'seed', type: { kind: 'concrete', name: 'INT' }, optional: false }] },
      ])
      await app.openDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: crypto.randomUUID(), root: 'g0',
        graphs: { g0: { id: 'g0', name: 'Record refusal', nextOrdinal: 3, nodes: {
          source: { id: 'source', type: 'RecordSource', values: {} },
          sink: { id: 'sink', type: 'NumberSink', values: {} },
        }, links: { saved: { id: 'saved', from: { node: 'source', port: 'out' }, to: { node: 'sink', port: 'seed' } } },
        nets: {}, reroutes: {} } },
        view: { graphs: { g0: { nodes: {
          source: { position: { x: 60, y: 170 } }, sink: { position: { x: 390, y: 170 } },
        } } } },
      }, 'Record refusal')
    }, displayName)
    await waitForWorkspaceReady(page)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.map((node) => node.id))).toEqual(['source', 'sink'])
    await identityViewport(page)
    const source = await pinPoint(page, 'source', 'out', 'out')
    const sink = await pinPoint(page, 'sink', 'in', 'seed')
    const before = await activeDoc(page)
    for (const reverse of [false, true]) {
      if (reverse) await page.keyboard.down('Shift')
      await drag(page, reverse ? sink : source, reverse ? source : sink)
      if (reverse) await page.keyboard.up('Shift')
      const refusal = page.locator('.dinkster-refusal').filter({
        hasText: `Use seed seed needs a whole number, but Settings sends a ${displayName === undefined ? '' : `${displayName} `}record.`,
      })
      await expect(refusal).toBeVisible()
      await expect(refusal).not.toContainText('pack.bundle')
      await expect(page.locator('.dinkster-toast-message')).toHaveCount(0)
      await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.problems.get()
        .filter((problem) => problem.code === 'wire.typeRefused'))).toEqual([])
      expect(await activeDoc(page)).toEqual(before)
      await refusal.getByRole('button').click()
      await expect(refusal).toBeHidden()
      await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.problems.get()
        .filter((problem) => problem.code === 'wire.typeRefused'))).toEqual([])
    }
  }
})

test('node-body hover snaps the noodle and release connects the ranked input', async ({ page }) => {
  // First free the fixture input, then make a fresh output drag to its body.
  await drag(page, await pinPoint(page, 'n1', 'in', 'input'), EMPTY)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links.length))
    .toBe(0)
  const from = await pinPoint(page, 'n0', 'out', 'IMAGE')
  const body = await nodeBodyPoint(page, 'n1')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(body.x, body.y)
  const overlay = await page.evaluate(() => {
    const value = window.__dinksterTest!.renderer!.getOverlay() as unknown as {
      bodyDropNode?: string
      dropTargets?: Set<string>
      ghostLink?: { x2: number; y2: number }
    }
    return {
      bodyDropNode: value.bodyDropNode,
      dropTargets: [...(value.dropTargets ?? [])],
      ghostLink: value.ghostLink,
    }
  })
  expect(overlay.bodyDropNode).toBe('n1')
  expect(overlay.dropTargets).toEqual(['n1:input:in'])
  const input = await pinPoint(page, 'n1', 'in', 'input')
  const rect = await page.getByTestId('graph-canvas').evaluate((el) => el.getBoundingClientRect())
  expect(overlay.ghostLink!.x2).toBeCloseTo(input.x - rect.x, 0)
  expect(overlay.ghostLink!.y2).toBeCloseTo(input.y - rect.y, 0)
  await page.mouse.up()
  await expect.poll(async () => Object.values((await activeDoc(page)).graphs['g0']!.links)
    .some((l) => 'node' in l.to && l.to.node === 'n1' && l.to.port === 'input')).toBe(true)
})

for (const terminalEvent of ['pointercancel', 'lostpointercapture'] as const) {
  test(`${terminalEvent} over a valid input commits once and ignores the late pointerup`, async ({ page }) => {
    // Written as a browser regression for macOS/Safari release traces. The
    // synthetic terminal event exercises controller policy; physical Mac
    // validation must still prove the browser emits the expected sequence.
    await drag(page, await pinPoint(page, 'n1', 'in', 'input'), EMPTY)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links.length))
      .toBe(0)
    const from = await pinPoint(page, 'n0', 'out', 'IMAGE')
    const to = await pinPoint(page, 'n1', 'in', 'input')
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2)
    await page.mouse.move(to.x, to.y)
    await page.getByTestId('graph-canvas').evaluate((canvas, detail) => {
      canvas.dispatchEvent(new PointerEvent(detail.terminalEvent, {
        bubbles: true,
        pointerId: 1,
        clientX: detail.x,
        clientY: detail.y,
      }))
    }, { terminalEvent, x: to.x, y: to.y })
    await page.mouse.up()

    await expect.poll(async () => Object.values((await activeDoc(page)).graphs['g0']!.links)).toHaveLength(1)
    const links = Object.values((await activeDoc(page)).graphs['g0']!.links)
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({
      from: { node: 'n0', port: 'IMAGE' },
      to: { node: 'n1', port: 'input' },
    })
  })
}

test('pointermove with buttons zero over a valid input commits once and ignores the late pointerup', async ({ page }) => {
  await drag(page, await pinPoint(page, 'n1', 'in', 'input'), EMPTY)
  const from = await pinPoint(page, 'n0', 'out', 'IMAGE')
  const to = await pinPoint(page, 'n1', 'in', 'input')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.getByTestId('graph-canvas').evaluate((canvas, point) => {
    canvas.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true,
      pointerId: 1,
      pointerType: 'mouse',
      buttons: 0,
      clientX: point.x,
      clientY: point.y,
    }))
  }, to)
  await page.mouse.up()
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })

  const links = Object.values((await activeDoc(page)).graphs['g0']!.links)
  expect(links).toHaveLength(1)
  expect(links[0]).toMatchObject({
    from: { node: 'n0', port: 'IMAGE' },
    to: { node: 'n1', port: 'input' },
  })
})

test('mouse pointercancel over empty after a rewire drag disconnects', async ({ page }) => {
  const from = await pinPoint(page, 'n1', 'in', 'input')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(EMPTY.x, EMPTY.y)
  await page.getByTestId('graph-canvas').evaluate((canvas) => {
    canvas.dispatchEvent(new PointerEvent('pointercancel', {
      bubbles: true,
      pointerId: 1,
      pointerType: 'mouse',
    }))
  })
  await page.mouse.up()
  await expect.poll(async () => Object.values((await activeDoc(page)).graphs['g0']!.links)).toHaveLength(0)
})

test('node-body drop replaces an occupied compatible input', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  // The fixture's n1.input is occupied. Dropping the same producer on the
  // body exercises the occupied fallback and link.connect replacement path.
  await drag(page, await pinPoint(page, 'n0', 'out', 'IMAGE'), await nodeBodyPoint(page, 'n1'))
  const links = Object.values((await activeDoc(page)).graphs['g0']!.links)
  expect(links).toHaveLength(1)
  expect(links[0]).toMatchObject({
    from: { node: 'n0', port: 'IMAGE' },
    to: { node: 'n1', port: 'input' },
  })
})

test('incompatible node-body drop cancels without opening the palette', async ({ page }) => {
  await drag(page, await pinPoint(page, 'n0', 'out', 'IMAGE'), await nodeBodyPoint(page, 'n0'))
  await expect(page.getByTestId('node-palette')).not.toBeVisible()
  expect(Object.keys((await activeDoc(page)).graphs['g0']!.links)).toHaveLength(1)
})

test('output noodle dropped on empty opens input-compatible search; Escape cancels clean', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  // EmptyImage's IMAGE output must seek IMAGE inputs.
  await drag(page, await pinPoint(page, 'n0', 'out', 'IMAGE'), EMPTY)
  const palette = page.getByTestId('node-palette')
  await expect(palette).toBeVisible()
  await expect(palette).toHaveAttribute('data-link-drop', 'in')

  const search = page.getByTestId('palette-search')
  await search.fill('reroute')
  await expect(page.locator('[data-key="entry:__dinkster.reroute"]')).toBeVisible()
  // Preview accepts IMAGE - present.
  await search.fill('preview image')
  await expect(page.locator('[data-key="entry:dinkster.utilities.preview"]')).toBeVisible()
  // VAEDecode consumes LATENT+VAE, never IMAGE - excluded even when the
  // text would rank it.
  await search.fill('vae decode')
  await expect(page.locator('[data-key="entry:dinkster.latent.vae_decode"]')).not.toBeVisible()

  // Escape: no node, no link, nothing.
  await search.press('Escape')
  await expect(palette).not.toBeVisible()
  const doc = await activeDoc(page)
  expect(Object.keys(doc.graphs['g0']!.nodes)).toHaveLength(2)
  expect(Object.keys(doc.graphs['g0']!.links)).toHaveLength(1)
})

nativeTest('untyped wire drops search by pin side and connect the chosen node without an incidental edit', {
  tag: '@native-catalog',
}, async ({ page }, testInfo) => {
  for (const [type, direction, port, picked, pickedPort] of [
    ['dinkster.utilities.create_list', 'in', 'inputs.input0', 'dinkster.utilities.primitive_int', 'INT'],
    ['dinkster.utilities.create_list', 'out', 'list', 'dinkster.utilities.preview', 'input'],
    ['dinkster.utilities.preview', 'in', 'input', 'dinkster.utilities.primitive_string', 'STRING'],
  ] as const) {
    expect(await page.evaluate(async (type) => window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: `drop-${type}`, root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { n0: { id: 'n0', type, values: {} } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: { n0: { position: { x: 150, y: 180 } } } } } },
    }, 'Untyped wire drop'), type)).toEqual([])
    await identityViewport(page)
    const from = await pinPoint(page, 'n0', direction, port)
    await drag(page, from, EMPTY)
    const palette = page.getByTestId('node-palette')
    await expect(palette).toHaveAttribute('data-link-drop', direction === 'in' ? 'out' : 'in')
    expect(Object.keys((await activeDoc(page)).graphs.g0!.nodes)).toEqual(['n0'])
    await expect(palette.getByRole('button', { name: 'Remove connection constraint', exact: true }).locator('..'))
      .toHaveText(direction === 'out' ? 'list of any type, count unknown' : 'any type')
    if (direction === 'out') {
      await page.getByTestId('palette-search').fill('Int')
      await expect(page.locator('[data-key="entry:dinkster.utilities.primitive_int"]')).not.toBeVisible()
      await page.getByTestId('palette-search').fill('List Element')
      await expect(page.locator('[data-key="entry:dinkster.utilities.list_element"]')).toBeVisible()
      await page.getByTestId('palette-search').fill('Int')
      await page.getByRole('button', { name: 'Remove connection constraint', exact: true }).click()
      await expect(page.locator('[data-key="entry:dinkster.utilities.primitive_int"]')).toBeVisible()
      await page.getByTestId('palette-search').press('Escape')
      await drag(page, from, EMPTY)
    }
    await page.screenshot({ path: testInfo.outputPath(`untyped-${direction}-${type.split('.').at(-1)}.png`) })
    await page.getByTestId('palette-search').press('Escape')
    await expect(palette).not.toBeVisible()
    expect(Object.values((await activeDoc(page)).graphs.g0!.links)).toEqual([])
    expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay().ghostLink)).toBeUndefined()
    await drag(page, from, EMPTY)
    await page.getByTestId('palette-search').fill(picked === 'dinkster.utilities.preview' ? 'Preview' : picked.endsWith('_int') ? 'Int' : 'Text')
    await page.locator(`[data-key="entry:${picked}"]`).click()
    const position = await placeHeldNode(page)
    const doc = await activeDoc(page)
    const node = await singleAddedNode(page, ['n0'])
    expect(node.type).toBe(picked)
    const newEnd = { node: node.id, port: pickedPort }
    const fixedEnd = { node: 'n0', port }
    expect(Object.values(doc.graphs.g0!.links)).toEqual([expect.objectContaining({
      from: direction === 'in' ? newEnd : fixedEnd,
      to: direction === 'in' ? fixedEnd : newEnd,
    })])
    expect(doc.view!.graphs.g0!.nodes[node.id]!.position).toEqual(position)
    await page.screenshot({ path: testInfo.outputPath(`wired-${direction}-${type.split('.').at(-1)}.png`) })
  }
  for (const [type, port, value, suggested] of [
    ['dinkster.sampling.k_sampler', 'seed', 123, 'dinkster.utilities.primitive_int'],
    ['dinkster.sampling.k_sampler', 'cfg', 3.75, 'dinkster.utilities.primitive_float'],
    ['dinkster.utilities.primitive_string', 'value', 'wire search text', 'dinkster.utilities.primitive_string'],
    ['dinkster.sampling.k_sampler', 'sampler_name', 'heun', 'dinkster.utilities.primitive_choice'],
    ['dinkster.utilities.primitive_boolean', 'value', true, 'dinkster.utilities.primitive_boolean'],
  ] as const) {
    expect(await page.evaluate(async ({ type, port, value }) => window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: `field-${type}-${port}`, root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { n0: { id: 'n0', type, values: { [port]: value } } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: { n0: { position: { x: 150, y: 180 } } } } } },
    }, 'Field wire search'), { type, port, value })).toEqual([])
    await identityViewport(page)
    const from = await pinPoint(page, 'n0', 'in', port)
    await drag(page, from, EMPTY)
    const palette = page.getByTestId('node-palette')
    await expect(palette).toBeVisible()
    const first = palette.getByRole('option').first()
    await expect(first).toHaveAttribute('data-key', `entry:${suggested}`)
    await expect(first).toHaveAttribute('aria-selected', 'true')
    expect(Object.keys((await activeDoc(page)).graphs.g0!.nodes)).toEqual(['n0'])
    await page.screenshot({ path: testInfo.outputPath(`field-${port}.png`) })
    await page.getByTestId('palette-search').press('Escape')
    expect(Object.values((await activeDoc(page)).graphs.g0!.links)).toEqual([])
    await drag(page, from, EMPTY)
    await page.getByTestId('palette-search').press('Enter')
    await placeHeldNode(page)
    const doc = await activeDoc(page)
    const added = await singleAddedNode(page, ['n0'])
    expect(added.type).toBe(suggested)
    expect(doc.graphs.g0!.nodes[added.id]!.values.value).toBe(value)
    expect(Object.values(doc.graphs.g0!.links)).toEqual([expect.objectContaining({
      from: expect.objectContaining({ node: added.id }), to: { node: 'n0', port },
    })])
    await page.keyboard.press('Control+z')
    expect(Object.keys((await activeDoc(page)).graphs.g0!.nodes)).toEqual(['n0'])
    expect(Object.values((await activeDoc(page)).graphs.g0!.links)).toEqual([])
  }
})

nativeTest('native typed Autogrow families filter in both directions and generic targets remain available', {
  tag: '@native-catalog',
}, async ({ page }) => {
  const openSingleNode = async (type: string, title: string): Promise<void> => {
    const failures = await page.evaluate(async ({ type, title }) => (await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: title, root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        n0: { id: 'n0', type, values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { g0: { nodes: { n0: { position: { x: 100, y: 150 } } } } } },
    }, title)), { type, title })
    expect(failures).toEqual([])
    await identityViewport(page)
  }

  await openSingleNode('dinkster.image.empty_image', 'Native typed output drop')
  await drag(page, await pinPoint(page, 'n0', 'out', 'IMAGE'), EMPTY)
  const search = page.getByTestId('palette-search')
  await search.fill('Batch Images')
  await expect(page.locator('[data-key="entry:dinkster.image.batch"]')).toBeVisible()
  await search.fill('Batch Masks')
  await expect(page.locator('[data-key="entry:dinkster.image.batch"]')).toBeVisible()
  await search.fill('Adjust Mask')
  await expect(page.locator('[data-key="entry:dinkster.image.adjust_mask"]')).not.toBeVisible()
  await search.fill('Batch Latents')
  await expect(page.locator('[data-key="entry:dinkster.latent.batch_latents"]')).not.toBeVisible()
  await search.fill('Preview')
  await expect(page.locator('[data-key="entry:dinkster.utilities.preview"]')).toBeVisible()
  await expect(page.getByTestId('search-node-preview')).toHaveAttribute('data-preview-ready', 'dinkster.utilities.preview')

  await search.fill('Batch Images')
  await page.locator('[data-key="entry:dinkster.image.batch"]').click()
  await placeHeldNode(page)
  const inserted = await activeDoc(page)
  const batch = Object.values(inserted.graphs['g0']!.nodes).find((node) => node.type === 'dinkster.image.batch')
  expect(batch?.dynamic?.['items']).toMatchObject({ members: ['item0'] })
  expect(Object.values(inserted.graphs['g0']!.links)).toEqual([
    expect.objectContaining({
      from: { node: 'n0', port: 'IMAGE' },
      to: { node: batch!.id, port: 'items.item0' },
    }),
  ])

  await openSingleNode('dinkster.image.image_invert', 'Native typed input drop')
  await drag(page, await pinPoint(page, 'n0', 'in', 'image'), EMPTY)
  await expect(page.getByTestId('node-palette')).toHaveAttribute('data-link-drop', 'out')
  await page.getByTestId('palette-search').fill('Batch Images')
  await expect(page.locator('[data-key="entry:dinkster.image.batch"]')).toBeVisible()
  await page.getByTestId('palette-search').fill('Batch Masks')
  await expect(page.locator('[data-key="entry:dinkster.image.batch"]')).toBeVisible()
  await page.getByTestId('palette-search').fill('Adjust Mask')
  await expect(page.locator('[data-key="entry:dinkster.image.adjust_mask"]')).not.toBeVisible()
  await page.getByRole('button', { name: 'Remove connection constraint', exact: true }).click()
  await expect(page.locator('[data-key="entry:dinkster.image.adjust_mask"]')).toBeVisible()
})

test('backdrop pointerdown cancels a link-drop ghost without creating a link or panning', async ({ page }) => {
  await drag(page, await pinPoint(page, 'n0', 'out', 'IMAGE'), EMPTY)
  await expect(page.getByTestId('node-palette')).toBeVisible()
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay().ghostLink)).toBeDefined()
  const viewportBefore = await page.evaluate(() => window.__dinksterTest!.renderer!.getViewport())

  const box = (await page.getByTestId('palette-backdrop').boundingBox())!
  await page.mouse.move(box.x + 8, box.y + box.height / 2)
  await page.mouse.down()
  await expect(page.getByTestId('node-palette')).not.toBeVisible()
  await page.mouse.move(box.x + 80, box.y + box.height / 2)
  await page.mouse.up()

  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay().ghostLink)).toBeUndefined()
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getViewport())).toEqual(viewportBefore)
  const doc = await activeDoc(page)
  expect(Object.keys(doc.graphs['g0']!.nodes)).toHaveLength(2)
  expect(Object.keys(doc.graphs['g0']!.links)).toHaveLength(1)
})

test('canvas drags never open search but two stationary clicks do', async ({ page }) => {
  for (const dragFirst of [false, true]) {
    await page.mouse.move(EMPTY.x, EMPTY.y)
    await page.mouse.down()
    if (dragFirst) {
      await page.mouse.move(EMPTY.x - 40, EMPTY.y - 30)
      await page.mouse.move(EMPTY.x, EMPTY.y)
    }
    await page.mouse.up()
    await page.mouse.down({ clickCount: 2 })
    if (!dragFirst) {
      await page.mouse.move(EMPTY.x - 40, EMPTY.y - 30)
      await page.mouse.move(EMPTY.x, EMPTY.y)
    }
    await page.mouse.up({ clickCount: 2 })
    await expect(page.getByTestId('node-palette')).not.toBeVisible()
  }
  await page.mouse.dblclick(EMPTY.x, EMPTY.y)
  await expect(page.getByTestId('node-palette')).toBeVisible()
  await page.keyboard.press('Escape')
})

test('wire-drop picks stay held until placed or cancelled', async ({ page }, testInfo) => {
  const canvas = page.getByTestId('graph-canvas')
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  await identityViewport(page)
  const before = await activeDoc(page)
  for (const cancel of [true, false]) {
    await drag(page, await pinPoint(page, 'n0', 'out', 'IMAGE'), EMPTY)
    await page.getByTestId('palette-search').fill('preview image')
    await page.locator('[data-key="entry:dinkster.utilities.preview"]').click()
    await expect(page.getByTestId('node-palette')).not.toBeVisible()
    expect(await activeDoc(page)).toEqual(before)
    await page.mouse.move(700, 500)
    await expect(canvas).toHaveAttribute('data-placement-ghost', 'visible')
    const first = await page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay())
    await page.mouse.move(760, 540)
    const second = await page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay())
    expect(second.placementGhost!.x - first.placementGhost!.x).toBeCloseTo(60)
    expect(second.placementGhost!.y - first.placementGhost!.y).toBeCloseTo(40)
    expect(second.ghostLink!.x2 - first.ghostLink!.x2).toBeCloseTo(60)
    await page.screenshot({ path: testInfo.outputPath('held-wired-node.png') })
    if (cancel) {
      await page.keyboard.press('Escape')
      expect(await activeDoc(page)).toEqual(before)
      expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay().ghostLink)).toBeUndefined()
      await expect(canvas).not.toHaveAttribute('data-placement-ghost', 'visible')
    } else {
      await page.mouse.click(760, 540)
      const added = await singleAddedNode(page, Object.keys(before.graphs.g0!.nodes))
      expect(Object.values((await activeDoc(page)).graphs.g0!.links)).toContainEqual(expect.objectContaining({
        from: { node: 'n0', port: 'IMAGE' }, to: { node: added.id, port: 'input' },
      }))
      await page.screenshot({ path: testInfo.outputPath('placed-wired-node.png') })
      await page.keyboard.press('Control+z')
      const undone = await activeDoc(page)
      expect(undone.graphs.g0!.nodes).toEqual(before.graphs.g0!.nodes)
      expect(undone.graphs.g0!.links).toEqual(before.graphs.g0!.links)
      expect(undone.view).toEqual(before.view)
    }
  }
})

test('picking a node inserts it and connects the dangling end - ONE undo step', async ({ page }) => {
  const previousIds = Object.keys((await activeDoc(page)).graphs.g0!.nodes)
  await drag(page, await pinPoint(page, 'n0', 'out', 'IMAGE'), EMPTY)
  await page.getByTestId('palette-search').fill('preview image')
  await page.locator('[data-key="entry:dinkster.utilities.preview"]').click()
  await expect(page.getByTestId('node-palette')).not.toBeVisible()

  await placeHeldNode(page)
  const doc = await activeDoc(page)
  const added = await singleAddedNode(page, previousIds)
  expect(added.type).toBe('dinkster.utilities.preview')
  const links = Object.values(doc.graphs['g0']!.links)
  expect(links).toHaveLength(2) // l2 untouched + the new connection
  expect(
    links.some(
      (l) =>
        'node' in l.from && l.from.node === 'n0' && l.from.port === 'IMAGE' &&
        'node' in l.to && l.to.node === added.id && l.to.port === 'input',
    ),
  ).toBe(true)
  // The new node is selected.
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '1')

  // ONE undo removes insert + connect together.
  await page.keyboard.press('Control+z')
  const undone = await activeDoc(page)
  expect(undone.graphs['g0']!.nodes[added.id]).toBeUndefined()
  expect(Object.keys(undone.graphs['g0']!.links)).toHaveLength(1)
})

test('rewire dropped on empty still disconnects (no palette); a free input then seeks outputs', async ({ page }) => {
  const failures = await page.evaluate(async () => window.__dinksterTest!.app.openDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'typed-rewire-input', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'root', nodes: {
      n0: { id: 'n0', type: 'dinkster.image.empty_image', values: {} },
      n1: { id: 'n1', type: 'dinkster.image.image_invert', values: {} },
    }, links: { l2: { id: 'l2', from: { node: 'n0', port: 'IMAGE' }, to: { node: 'n1', port: 'image' } } },
    nets: {}, reroutes: {}, nextOrdinal: 3 } },
    view: { graphs: { g0: { nodes: {
      n0: { position: { x: 80, y: 120 } }, n1: { position: { x: 420, y: 120 } },
    } } } },
  }, 'Typed rewire input'))
  expect(failures).toEqual([])
  await identityViewport(page)
  const previousIds = Object.keys((await activeDoc(page)).graphs.g0!.nodes)
  // n1.image is CONNECTED: grabbing it is a rewire; empty drop = disconnect.
  await drag(page, await pinPoint(page, 'n1', 'in', 'image'), EMPTY)
  await expect(page.getByTestId('node-palette')).not.toBeVisible()
  await expect.poll(async () => Object.keys((await activeDoc(page)).graphs.g0!.links)).toHaveLength(0)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links.length)).toBe(0)

  // Now the input is free: a fresh drag from it seeks IMAGE producers.
  await drag(page, await pinPoint(page, 'n1', 'in', 'image'), EMPTY)
  const palette = page.getByTestId('node-palette')
  await expect(palette).toBeVisible()
  await expect(palette).toHaveAttribute('data-link-drop', 'out')

  const search = page.getByTestId('palette-search')
  // CLIPTextEncode outputs CONDITIONING, never IMAGE - excluded.
  await search.fill('CLIPTextEncode')
  await expect(page.locator('[data-key="entry:dinkster.conditioning.clip_text_encode"]')).not.toBeVisible()

  await search.fill('empty image')
  await page.locator('[data-key="entry:dinkster.image.empty_image"]').click()

  await placeHeldNode(page)
  const doc = await activeDoc(page)
  const added = await singleAddedNode(page, previousIds)
  expect(added.type).toBe('dinkster.image.empty_image')
  const links = Object.values(doc.graphs['g0']!.links)
  expect(links).toHaveLength(1)
  expect(
    links.some(
      (l) =>
        'node' in l.from && l.from.node === added.id && l.from.port === 'IMAGE' &&
        'node' in l.to && l.to.node === 'n1' && l.to.port === 'image',
    ),
  ).toBe(true)
})

test('dropped noodle stays visible while the palette is browsed; clears on Escape and commit', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'n0')?.node.type))
    .toBe((await activeDoc(page)).graphs.g0!.nodes.n0!.type)
  const from = await pinPoint(page, 'n0', 'out', 'IMAGE')
  await drag(page, from, EMPTY)
  await expect(page.getByTestId('node-palette')).toBeVisible()

  // The ghost noodle persists after the gesture ended: anchored at the
  // source pin, ending at the drop point (identity viewport: world ==
  // canvas CSS px), carrying the anchor's type for coloring.
  const ghost = () =>
    page.evaluate(() => window.__dinksterTest!.renderer!.getOverlay().ghostLink)
  const rect = await page.getByTestId('graph-canvas').evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { left: r.left, top: r.top }
  })
  const g1 = await ghost()
  expect(g1).toBeDefined()
  expect(g1!.typeName).toBe('IMAGE')
  expect(g1!.x1).toBeCloseTo(from.x - rect.left, 0)
  expect(g1!.y1).toBeCloseTo(from.y - rect.top, 0)
  expect(g1!.x2).toBeCloseTo(EMPTY.x - rect.left, 0)
  expect(g1!.y2).toBeCloseTo(EMPTY.y - rect.top, 0)

  // Browsing (typing, filtering) never drops the noodle.
  await page.getByTestId('palette-search').fill('preview image')
  expect(await ghost()).toBeDefined()

  // Escape closes the palette AND the pending noodle.
  await page.getByTestId('palette-search').press('Escape')
  await expect(page.getByTestId('node-palette')).not.toBeVisible()
  expect(await ghost()).toBeUndefined()

  // Committing a pick clears it too (the real link replaces the ghost).
  await drag(page, from, EMPTY)
  await page.getByTestId('palette-search').fill('preview image')
  await page.locator('[data-key="entry:dinkster.utilities.preview"]').click()
  await expect(page.getByTestId('node-palette')).not.toBeVisible()
  expect(await ghost()).toBeDefined()
  await placeHeldNode(page)
  expect(await ghost()).toBeUndefined()
})

test('subgraphs participate through their boundary-derived schema', async ({ page }) => {
  await page.getByTestId('tab-bar').locator('.tab', { hasText: 'Subgraph' }).click()
  await identityViewport(page)
  const previousIds = Object.keys((await activeDoc(page)).graphs.g0!.nodes)

  // Free n1.input first (it is driven by the #g1 instance).
  await drag(page, await pinPoint(page, 'n1', 'in', 'input'), EMPTY)
  await expect(page.getByTestId('node-palette')).not.toBeVisible()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links.length))
    .toBe(0)

  // Fresh drag from the free IMAGE input: #g1 ("Image source") produces
  // an IMAGE through its boundary, so it must appear and auto-connect.
  await drag(page, await pinPoint(page, 'n1', 'in', 'input'), EMPTY)
  await expect(page.getByTestId('node-palette')).toHaveAttribute('data-link-drop', 'out')
  await page.getByTestId('palette-search').fill('Image source')
  await page.locator('[data-key="entry:#g1"]').click()

  await placeHeldNode(page)
  const doc = await activeDoc(page)
  const added = await singleAddedNode(page, previousIds)
  expect(added.type).not.toBe('#g1')
  expect(doc.graphs[added.type.slice(1)]?.boundary).toEqual(doc.graphs.g1!.boundary)
  const links = Object.values(doc.graphs['g0']!.links)
  expect(links).toHaveLength(1)
  expect(
    links.some(
      (l) =>
        'node' in l.from && l.from.node === added.id && l.from.port === 'image' &&
        'node' in l.to && l.to.node === 'n1' && l.to.port === 'input',
    ),
  ).toBe(true)
})
