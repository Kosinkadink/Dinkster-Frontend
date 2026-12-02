import { expect, test, waitForWorkspaceReady, type Page } from './fixtures.js'

const activeDoc = (page: Page) => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)

async function pinPoint(page: Page, nodeId: string, portId: string, direction?: 'in' | 'out'): Promise<{ x: number; y: number }> {
  return page.evaluate(({ nodeId, portId, direction }) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === nodeId)!
    const pin = node.layout.pins.find((item) => item.portId === portId && !item.widgetTap &&
      (direction === undefined || item.direction === direction))!
    if (!pin) throw new Error(`no pin '${nodeId}/${portId}'`)
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return {
      x: rect.left + node.x + (pin.direction === 'out' ? node.layout.width : 0),
      y: rect.top + node.y + pin.y,
    }
  }, { nodeId, portId, direction })
}

async function rowPoint(page: Page, inputId: string): Promise<{ x: number; y: number }> {
  return page.evaluate((inputId) => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((item) => item.id === 'slot')!
    const row = node.layout.rows.find((item) => item.kind === 'widget' && item.inputId === inputId)!
    if (!row) throw new Error(`no widget row '${inputId}'`)
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + node.x + node.layout.width / 2, y: rect.top + node.y + row.y + row.height / 2 }
  }, inputId)
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2)
  await page.mouse.move(to.x, to.y)
  await page.mouse.up()
}

async function connect(page: Page, producer = 'image'): Promise<void> {
  await drag(page, await pinPoint(page, producer, 'out', 'out'), await pinPoint(page, 'slot', 'slot', 'in'))
}

async function disconnect(page: Page): Promise<void> {
  const input = await pinPoint(page, 'slot', 'slot')
  await drag(page, input, { x: input.x + 120, y: input.y + 120 })
}

async function specialize(page: Page, key: 'image' | 'latent'): Promise<void> {
  const input = await pinPoint(page, 'slot', 'slot')
  await page.mouse.click(input.x, input.y, { button: 'right' })
  await page.locator(`[data-item-id="core.slot.specialize.${key}"]`).click()
}

async function clearSpecialization(page: Page): Promise<void> {
  const input = await pinPoint(page, 'slot', 'slot')
  await page.mouse.click(input.x, input.y, { button: 'right' })
  await page.locator('[data-item-id="core.slot.specialize.clear"]').click()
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
        type: 'DynamicSlotE2E', displayName: 'Dynamic Slot', category: 'test', source: 'v3', isOutputNode: false,
        body: [{
          kind: 'typeChoice', id: 'slot', rows: [], required: false,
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
    }, 'Dynamic Slot E2E')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
})

test('concrete fresh connect auto-specializes atomically and one undo restores the base form', async ({ page }) => {
  await connect(page)
  expect(await visibleWidgetIds(page)).toContain('slot.strength')
  let doc = await activeDoc(page)
  expect(selectedVariant(doc)).toBe('image')
  expect(Object.keys(doc.graphs.g0!.links)).toHaveLength(1)

  await page.keyboard.press('Control+z')
  doc = await activeDoc(page)
  expect(selectedVariant(doc)).toBeUndefined()
  expect(Object.keys(doc.graphs.g0!.links)).toHaveLength(0)
  expect(await visibleWidgetIds(page)).toEqual([])
})

test('generic producer connects without selecting a variant', async ({ page }) => {
  await connect(page, 'generic')
  const doc = await activeDoc(page)
  expect(Object.keys(doc.graphs.g0!.links)).toHaveLength(1)
  expect(selectedVariant(doc)).toBeUndefined()
  expect(await visibleWidgetIds(page)).toEqual([])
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

test('disconnect hides dependents and reconnect restores selection and value', async ({ page }) => {
  await connect(page, 'generic')
  await specialize(page, 'image')
  await setStrength(page, '3.5')
  await disconnect(page)
  expect(await visibleWidgetIds(page)).toEqual([])
  let doc = await activeDoc(page)
  expect(selectedVariant(doc)).toBe('image')
  expect(doc.graphs.g0!.nodes.slot!.values['slot.strength']).toBe(3.5)

  await connect(page, 'generic')
  expect(await visibleWidgetIds(page)).toContain('slot.strength')
  doc = await activeDoc(page)
  expect(doc.graphs.g0!.nodes.slot!.values['slot.strength']).toBe(3.5)
})

test('clear specialization returns a connected slot to its base form', async ({ page }) => {
  await connect(page, 'generic')
  await specialize(page, 'image')
  await clearSpecialization(page)
  const doc = await activeDoc(page)
  expect(Object.keys(doc.graphs.g0!.links)).toHaveLength(1)
  expect(selectedVariant(doc)).toBeUndefined()
  expect(await visibleWidgetIds(page)).toEqual([])
})

test('a stale specialization is marked in the Problems panel and clears when resolved', async ({ page }) => {
  const problems = page.getByTestId('problems-panel')
  // IMAGE producer + persisted 'latent' choice: the solver advisory must be
  // user-visible, not just a core diagnostic.
  await connect(page, 'image')
  await specialize(page, 'latent')
  await page.getByRole('tab', { name: /^Problems/ }).click()
  await expect(problems).toContainText('Slot is set to latent data, but Image Producer sends an image.')
  const slotRowMark = () => page.evaluate(() => window.__dinksterTest!.renderer!.getRowMarks()['slot']?.['slot'])
  await expect.poll(slotRowMark).toBe('warning')
  // Derived, not logged: fixing the choice removes the entry on the next build.
  await specialize(page, 'image')
  await expect(problems).not.toContainText('Slot is set to latent data, but Image Producer sends an image.')
  await expect.poll(slotRowMark).toBeUndefined()
})
