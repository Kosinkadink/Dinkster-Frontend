import { expect, test, waitForWorkspaceReady, type Page } from './fixtures.js'

const activeDoc = (page: Page) => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)

async function pinPoint(page: Page, nodeId: string, portId: string, direction?: 'in' | 'out'): Promise<{ x: number; y: number }> {
  await expect.poll(() => page.evaluate(({ nodeId, portId, direction }) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === nodeId)
    const type = window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes[nodeId]!.type
    return node !== undefined && (node.node as { type: string }).type === type && node.layout.pins.some((pin) =>
      pin.portId === portId && !pin.widgetTap && (direction === undefined || pin.direction === direction))
  },
  { nodeId, portId, direction })).toBe(true)
  return page.evaluate(({ nodeId, portId, direction }) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === nodeId)!
    const pin = node.layout.pins.find((item) => item.portId === portId && !item.widgetTap &&
      (direction === undefined || item.direction === direction))!
    if (!pin) throw new Error(`no pin '${nodeId}/${portId}'`)
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = window.__dinksterTest!.renderer!.getViewport()
    return {
      x: rect.left + viewport.x + (node.x + (pin.direction === 'out' ? node.layout.width : 0)) * viewport.scale,
      y: rect.top + viewport.y + (node.y + pin.y) * viewport.scale,
    }
  }, { nodeId, portId, direction })
}

async function rowPoint(page: Page, inputId: string): Promise<{ x: number; y: number }> {
  return page.evaluate((inputId) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'slot')!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === inputId)!
    if (!row) throw new Error(`no widget row '${inputId}'`)
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const viewport = window.__dinksterTest!.renderer!.getViewport()
    return {
      x: rect.left + viewport.x + (node.x + node.layout.width / 2) * viewport.scale,
      y: rect.top + viewport.y + (node.y + row.y + row.height / 2) * viewport.scale,
    }
  }, inputId)
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 15 })
  await page.mouse.up()
}

async function connect(page: Page, producer = 'image'): Promise<void> {
  await drag(page, await pinPoint(page, producer, 'out', 'out'), await pinPoint(page, 'slot', 'slot', 'in'))
  await expect.poll(async () => Object.keys((await activeDoc(page)).graphs.g0!.links)).toHaveLength(1)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links.length)).toBe(1)
}

async function disconnect(page: Page): Promise<void> {
  const input = await pinPoint(page, 'slot', 'slot')
  await drag(page, input, { x: input.x + 120, y: input.y + 120 })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links.length)).toBe(0)
}

async function specialize(page: Page, key: 'image' | 'latent'): Promise<void> {
  const input = await pinPoint(page, 'slot', 'slot')
  await page.mouse.click(input.x, input.y, { button: 'right' })
  await page.locator(`[data-item-id="core.slot.specialize.${key}"]`).click()
  await expect.poll(async () => selectedVariant(await activeDoc(page))).toBe(key)
  await expect.poll(() => page.evaluate(() => (window.__dinksterTest!.renderer!.getScene().nodes
    .find((node) => node.id === 'slot')?.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === 'slot') as { dynamicSlot?: { selected?: string } } | undefined)?.dynamicSlot?.selected)).toBe(key)
}

async function visibleWidgetIds(page: Page): Promise<string[]> {
  return page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .find((item) => item.id === 'slot')!.layout.rows
    .filter((row) => row.kind === 'widget').map((row) => row.inputId!))
}

const selectedVariant = (doc: Awaited<ReturnType<typeof activeDoc>>) =>
  (doc.graphs.g0!.nodes.slot as {
    dynamic?: Record<string, { selected?: string }>
  }).dynamic?.slot?.selected

async function setStrength(page: Page, value: string): Promise<void> {
  const point = await rowPoint(page, 'slot.strength')
  await page.mouse.click(point.x, point.y)
  const input = page.getByTestId('widget-editor').locator('input')
  await input.fill(value)
  await input.press('Enter')
  await expect(input).toBeHidden()
  await expect.poll(() => page.evaluate(() => (window.__dinksterTest!.renderer!.getScene().nodes
    .find((node) => node.id === 'slot')?.node as { values: Record<string, unknown> } | undefined)?.values['slot.strength'])).toBe(Number(value))
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.waitForFunction(() => {
    const backend = window.__dinksterTest!.app.backends.get()[0]
    return backend?.schemaState.get().status === 'ready' && backend.workerCatalog.get().status === 'ready'
  })
  await page.evaluate(async () => {
    const concrete = (name: string) => ({ kind: 'concrete', name })
    const wildcard = { kind: 'wildcard' }
    const widget = (id: string, widgetType: string, defaultValue: number) => ({
      kind: 'input', id, type: concrete(widgetType), optional: true,
      widget: { widgetType, options: {}, default: defaultValue },
    })
    window.__dinksterTest!.app.registerSchemas([
      {
        type: 'DynamicSlotE2E', displayName: 'Media setup', category: 'test', source: 'v3', isOutputNode: false,
        body: [{
          kind: 'typeChoice', id: 'slot', displayName: 'Source', rows: [], required: false,
          variants: [
            { key: 'image', type: concrete('IMAGE'), rows: [widget('strength', 'FLOAT', 1)] },
            { key: 'latent', type: concrete('LATENT'), rows: [widget('samples', 'INT', 20)] },
          ],
        }],
      },
      {
        type: 'ImageProducerE2E', displayName: 'Image Producer', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'output', id: 'out', type: concrete('IMAGE') }],
      },
      {
        type: 'GenericProducerE2E', displayName: 'Generic Producer', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'output', id: 'out', type: wildcard }],
      },
    ])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'dynamic-slot-e2e', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        image: { id: 'image', type: 'ImageProducerE2E', values: {} },
        generic: { id: 'generic', type: 'GenericProducerE2E', values: {} },
        slot: { id: 'slot', type: 'DynamicSlotE2E', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 10 } },
      view: { graphs: { g0: { nodes: {
        image: { position: { x: 80, y: 100 } }, generic: { position: { x: 80, y: 350 } },
        slot: { position: { x: 500, y: 180 } },
      } } } },
    }, 'Media setup')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
})

test('concrete fresh connect selects its kind atomically and one undo restores the starting form', async ({ page }) => {
  await connect(page)
  expect(await visibleWidgetIds(page)).toContain('slot.strength')
  let doc = await activeDoc(page)
  expect(selectedVariant(doc)).toBe('image')
  expect(Object.keys(doc.graphs.g0!.links)).toHaveLength(1)

  await page.keyboard.press('Control+z')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links.length)).toBe(0)
  doc = await activeDoc(page)
  expect(selectedVariant(doc)).toBe('image')
  expect(Object.keys(doc.graphs.g0!.links)).toHaveLength(0)
  expect(await visibleWidgetIds(page)).toEqual(['slot.strength'])
})

test('fresh wall bindings select the image variant like ordinary wires and undo as one shared edit', async ({ page }) => {
  for (const view of ['ordinary', 'entered', 'open'] as const) {
    await page.evaluate(async (view) => {
      const app = window.__dinksterTest!.app
      app.registerSchemas([{
        type: 'ImageOrVideoWallE2E', displayName: 'Save media', category: 'test', source: 'v3', isOutputNode: true,
        body: [{ kind: 'typeChoice', id: 'slot', rows: [], required: true, typeVariable: 'T', default: 'video',
          variants: [
            { key: 'video', type: { kind: 'concrete', name: 'VIDEO' }, rows: [] },
            { key: 'image', type: { kind: 'concrete', name: 'IMAGE' }, rows: [] },
          ],
        }, { kind: 'output', id: 'result', type: { kind: 'variable', templateId: 'T' } }],
      }, {
        type: 'ImageInfoWallE2E', displayName: 'Image info', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'image', type: { kind: 'union', names: ['IMAGE', 'MASK'] }, optional: false }],
      }])
      const source = { id: 'image', type: 'ImageProducerE2E', values: {} }
      const info = { id: 'info', type: 'ImageInfoWallE2E', values: {} }
      const slot = { id: 'slot', type: 'ImageOrVideoWallE2E', values: {} }
      const root = { id: 'g0', name: 'Root', nextOrdinal: 10, nets: {}, reroutes: {}, nodes: view === 'ordinary'
        ? { image: source, info, slot }
        : { image: source, box: { id: 'box', type: '#body', values: {} }, other: { id: 'other', type: '#body', values: {} } },
        links: { original: { id: 'original', from: { node: 'image', port: 'out' },
          to: view === 'ordinary' ? { node: 'info', port: 'image' } : { node: 'box', port: 'image' } } } }
      await app.openDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: `wall-slot-${view}`, root: 'g0',
        graphs: { g0: root, ...(view === 'ordinary' ? {} : { body: {
          id: 'body', name: 'Shared image tools', nextOrdinal: 10, nodes: { info, slot }, links: {}, nets: {}, reroutes: {},
          boundary: { body: [{ kind: 'input', id: 'image', binds: { kind: 'port', node: 'info', port: 'image' } }] },
        } }) },
        view: { graphs: { g0: { nodes: {
          image: { position: { x: 20, y: 80 } }, ...(view === 'ordinary'
            ? { info: { position: { x: 300, y: 80 } }, slot: { position: { x: 600, y: 80 } } }
            : { box: { position: { x: 260, y: 80 }, frame: { open: true } }, other: { position: { x: 20, y: 450 } } }),
        } }, ...(view === 'ordinary' ? {} : { body: { nodes: {
          info: { position: { x: 100, y: 60 } }, slot: { position: { x: 370, y: 60 } },
        } } }) } },
      }, `Wall slot ${view}`)
      if (view === 'entered') {
        app.activeTab()!.graphStack.set(['g0', 'body'])
        app.activeTab()!.instancePath.set(['box'])
      }
    }, view)
    await expect.poll(() => page.evaluate((view) => {
      const scene = window.__dinksterTest!.renderer!.getScene()
      return scene.graphId === (view === 'entered' ? 'body' : 'g0') &&
        scene.nodes.some((node) => (node.source?.nodeId ?? node.id) === 'slot' && (node.source !== undefined) === (view === 'open'))
    }, view)).toBe(true)
    await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 100, y: 50, scale: 0.8 }))
    await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished)))
    const before = (await activeDoc(page)).graphs
    const points = await page.evaluate((view) => {
      const renderer = window.__dinksterTest!.renderer!, scene = renderer.getScene(), vp = renderer.getViewport()
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      const point = (x: number, y: number) => ({ x: rect.left + vp.x + x * vp.scale, y: rect.top + vp.y + y * vp.scale })
      const slot = scene.nodes.find((node) => (node.source?.nodeId ?? node.id) === 'slot')!
      const pin = slot.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === 'slot')!
      const original = scene.links.find((link) => view === 'ordinary' ? link.id === 'original' : link.boundary === true)!
      return { from: point(original.x1, original.y1), to: point(slot.x, slot.y + pin.y) }
    }, view)
    await drag(page, points.from, points.to)
    const graphId = view === 'ordinary' ? 'g0' : 'body'
    await expect.poll(async () => (await activeDoc(page)).graphs[graphId]!.nodes.slot!.dynamic?.slot?.selected, { message: view }).toBe('image')
    const graph = (await activeDoc(page)).graphs[graphId]!
    if (view === 'ordinary') expect(Object.values(graph.links).map((link) => link.to)).toContainEqual({ node: 'slot', port: 'slot' })
    else expect(graph.boundary!.body).toEqual([{ kind: 'input', id: 'image', binds: { kind: 'port', node: 'info', port: 'image' },
      alsoBinds: [{ kind: 'port', node: 'slot', port: 'slot' }] }])
    expect((await activeDoc(page)).graphs.g0!.links.original).toEqual(before.g0!.links.original)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().diagnostics.filter((d) => d.severity === 'error'))).toEqual([])
    await page.keyboard.press('Control+z')
    await expect.poll(async () => {
      const graph = (await activeDoc(page)).graphs[graphId]!
      return { nodes: graph.nodes, links: graph.links, boundary: graph.boundary }
    }).toEqual({ nodes: before[graphId]!.nodes, links: before[graphId]!.links, boundary: before[graphId]!.boundary })
    await page.keyboard.press('Control+Shift+z')
    await expect.poll(async () => (await activeDoc(page)).graphs[graphId]!.nodes.slot!.dynamic?.slot?.selected).toBe('image')
    const input = await page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!, vp = renderer.getViewport()
      const node = renderer.getScene().nodes.find((node) => (node.source?.nodeId ?? node.id) === 'slot')!
      const pin = node.layout.pins.find((pin) => pin.direction === 'in' && pin.portId === 'slot')!
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: rect.left + vp.x + node.x * vp.scale, y: rect.top + vp.y + (node.y + pin.y) * vp.scale }
    })
    await page.mouse.click(input.x, input.y, { button: 'right' })
    await page.locator('[data-item-id="core.slot.specialize.video"]').click()
    await expect.poll(async () => (await activeDoc(page)).graphs[graphId]!.nodes.slot!.dynamic?.slot?.selected, { message: view }).toBe('video')
    await expect(page.locator('[data-item-id="core.slot.specialize.video"]')).toBeHidden()
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
      .find((node) => (node.source?.nodeId ?? node.id) === 'slot')?.layout.pins
      .find((pin) => pin.direction === 'in' && pin.portId === 'slot') as { dynamicSlot?: { selected?: string } } | undefined)
      .then((pin) => pin?.dynamicSlot?.selected)).toBe('video')
    await page.keyboard.press('Control+z')
    await expect.poll(async () => (await activeDoc(page)).graphs[graphId]!.nodes.slot!.dynamic?.slot?.selected).toBe('image')
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
      .find((node) => (node.source?.nodeId ?? node.id) === 'slot')?.layout.pins
      .find((pin) => pin.direction === 'in' && pin.portId === 'slot') as { dynamicSlot?: { selected?: string } } | undefined)
      .then((pin) => pin?.dynamicSlot?.selected)).toBe('image')
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().diagnostics)).toEqual([])
  }
})

test('generic producer connects without changing the starting kind', async ({ page }) => {
  await connect(page, 'generic')
  const doc = await activeDoc(page)
  expect(Object.keys(doc.graphs.g0!.links)).toHaveLength(1)
  expect(selectedVariant(doc)).toBe('image')
  expect(await visibleWidgetIds(page)).toEqual(['slot.strength'])
})

test('fresh pointer wiring uses the image-list output rather than its same-named asset widget tap', async ({ page }) => {
  await page.evaluate(async () => {
    const image = { kind: 'concrete', name: 'IMAGE' }
    const images = { kind: 'list', element: image }
    window.__dinksterTest!.app.registerSchemas([
      {
        type: 'ImageListWithTapE2E', displayName: 'Image List With Tap', category: 'test', source: 'v3', isOutputNode: false,
        body: [
          { kind: 'input', id: 'out', type: { kind: 'list', element: { kind: 'concrete', name: 'ASSET' } }, optional: true,
            widget: { widgetType: 'ASSET', options: {}, default: [], kind: 'media/image' } },
          { kind: 'output', id: 'out', type: images },
        ],
      },
      {
        type: 'ImageOrListE2E', displayName: 'Image Or List', category: 'test', source: 'v3', isOutputNode: true,
        body: [
          { kind: 'typeChoice', id: 'slot', rows: [], required: true, typeVariable: 'T', default: 'one',
            variants: [{ key: 'one', type: image, rows: [] }, { key: 'many', type: images, rows: [] }] },
          { kind: 'output', id: 'out', type: { kind: 'variable', templateId: 'T' } },
        ],
      },
    ])
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'image-list-tap-e2e', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        image: { id: 'image', type: 'ImageListWithTapE2E', values: {} },
        slot: { id: 'slot', type: 'ImageOrListE2E', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 10 } },
      view: { graphs: { g0: { nodes: {
        image: { position: { x: 80, y: 100 } }, slot: { position: { x: 500, y: 180 } },
      } } } },
    }, 'Image List With Tap')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })

  await connect(page)
  const compiled = await page.evaluate(() => window.__dinksterTest!.app.compileTab(window.__dinksterTest!.app.activeTab()!))
  expect(compiled, JSON.stringify(compiled)).toMatchObject({ ok: true })
  expect(selectedVariant(await activeDoc(page))).toBe('many')
})

test('manual specialization switches variants and preserves branch-local values', async ({ page }) => {
  await connect(page, 'generic')
  await specialize(page, 'image')
  expect(await visibleWidgetIds(page)).toContain('slot.strength')
  await setStrength(page, '2.75')

  await specialize(page, 'latent')
  expect(await visibleWidgetIds(page)).toContain('slot.samples')
  expect(await visibleWidgetIds(page)).not.toContain('slot.strength')
  await specialize(page, 'image')
  expect(await visibleWidgetIds(page)).toContain('slot.strength')
  expect((await activeDoc(page)).graphs.g0!.nodes.slot!.values['slot.strength']).toBe(2.75)
})

test('disconnect keeps rows and reconnect preserves the current kind and value', async ({ page }) => {
  await connect(page, 'generic')
  await specialize(page, 'image')
  await setStrength(page, '3.5')
  await disconnect(page)
  expect(await visibleWidgetIds(page)).toEqual(['slot.strength'])
  let doc = await activeDoc(page)
  expect(selectedVariant(doc)).toBe('image')
  expect(doc.graphs.g0!.nodes.slot!.values['slot.strength']).toBe(3.5)

  await connect(page, 'generic')
  expect(await visibleWidgetIds(page)).toContain('slot.strength')
  doc = await activeDoc(page)
  expect(doc.graphs.g0!.nodes.slot!.values['slot.strength']).toBe(3.5)
})

test('a manual kind makes an existing wire inactive and the next matching wire flips it back', async ({ page }) => {
  await connect(page, 'image')
  await specialize(page, 'latent')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links[0]?.drivesValue)).toBe(false)
  expect(Object.keys((await activeDoc(page)).graphs.g0!.links)).toHaveLength(1)
  await connect(page, 'image')
  await expect.poll(async () => selectedVariant(await activeDoc(page))).toBe('image')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links[0]?.drivesValue)).not.toBe(false)
  const input = await pinPoint(page, 'slot', 'slot')
  await page.mouse.click(input.x, input.y, { button: 'right' })
  const choices = page.locator('[data-item-id^="core.slot.specialize."]')
  await expect(choices).toHaveText(['Set up for image', 'Set up for latent'])
  await page.keyboard.press('Escape')
  await expect(choices).toHaveCount(0)
})

test('a shared kind menu warns about another use and Undo clears the notice', async ({ page }) => {
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'shared-kind-notice', root: 'g0',
      graphs: {
        g0: { id: 'g0', name: 'Root', nextOrdinal: 10, nets: {}, reroutes: {},
          nodes: { a: { id: 'a', type: '#body', values: {} }, b: { id: 'b', type: '#body', values: {} } }, links: {} },
        body: { id: 'body', name: 'Shared media', nextOrdinal: 10, nets: {}, reroutes: {},
          nodes: { image: { id: 'image', type: 'ImageProducerE2E', values: {} },
            slot: { id: 'slot', type: 'DynamicSlotE2E', values: {}, dynamic: { slot: { selected: 'image' } } } },
          links: { source: { id: 'source', from: { node: 'image', port: 'out' }, to: { node: 'slot', port: 'slot' } } },
          boundary: { body: [] } },
      },
      view: { graphs: {
        g0: { nodes: { a: { position: { x: 20, y: 400 } }, b: { position: { x: 300, y: 40 }, frame: { open: true } } } },
        body: { nodes: { image: { position: { x: 20, y: 40 } }, slot: { position: { x: 350, y: 40 } } } },
      } },
    }, 'Shared kind notice')
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) =>
    node.source?.nodeId === 'slot'))).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.renderer!.fitToScene())
  const point = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((item) => item.source?.nodeId === 'slot')!
    const pin = node.layout.pins.find((item) => item.portId === 'slot' && item.direction === 'in')!
    const viewport = renderer.getViewport()
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + viewport.x + node.x * viewport.scale, y: rect.top + viewport.y + (node.y + pin.y) * viewport.scale }
  })
  await page.mouse.click(point.x, point.y, { button: 'right' })
  await page.getByText('Set up for latent', { exact: true }).click()
  const notice = page.getByText('A wire into Shared media went inactive in 1 other place.', { exact: true })
  await expect(notice).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links.map((link) =>
    link.drivesValue !== false))).toEqual([false])
  await page.keyboard.press('Control+z')
  await expect(notice).not.toBeVisible()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links.map((link) =>
    link.drivesValue !== false))).toEqual([true])
})
