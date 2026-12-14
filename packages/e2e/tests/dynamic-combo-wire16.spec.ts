/**
 * Raw-wire choice coverage for comfy.ResizeImageMaskNode.
 *
 * This intercepts the catalog entry in its schema wire 2 body form under the
 * current wire number and never calls registerSchemas.
 */
import { readFileSync } from 'node:fs'
import { expect, nativeTest as test, waitForWorkspaceReady, type Page } from './fixtures.js'

const resizeWireFixture = JSON.parse(readFileSync(
  new URL('../../core/fixtures/dinkster-resize-image-mask-wire16.json', import.meta.url),
  'utf8',
)) as Record<string, unknown>
const resizeWire = { ...resizeWireFixture, schemaVersion: 2 }

for (const hidden of [false, true]) {
  test(`dynamic choice hidden=${hidden} preserves submission while controlling its subtree`, async ({ page }, testInfo) => {
    const nodeType = 'test.HiddenChoice'
    const choice = {
      schemaVersion: 2, nodeType, displayName: 'Dynamic choice', category: 'test', outputNode: true,
      body: [
        { kind: 'input', id: 'filename_prefix', type: { kind: 'concrete', types: ['STRING'] }, default: 'output' },
        { kind: 'choice', id: 'codec', hidden, required: false, options: [{ key: 'h264', rows: [
          { kind: 'input', id: 'crf', type: { kind: 'concrete', types: ['INT'] }, default: 18 },
        ] }] },
      ], signature: `hidden-${hidden}`,
    }
    let submitted: Record<string, unknown> | undefined
    await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'no supervisor' }))
    await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
    await page.route('/api/nodes*', (route) => route.fulfill({ json: {
      schemaVersion: 1, epoch: 1, dinkster: { version: 'hidden-choice', schemaWire: 2 }, packs: {}, nodes: { [nodeType]: choice },
    } }))
    await page.route('/api/assets', (route) => route.fulfill({ status: 404, json: { error: 'no library' } }))
    await page.route('/api/jobs', async (route) => {
      submitted = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
      await route.fulfill({ status: 202, json: { clientId: submitted['clientId'], jobId: submitted['jobId'], state: 'queued' } })
    })
    await page.goto('/')
    await expect.poll(() => page.evaluate((type) => window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.has(type) ?? false, nodeType)).toBe(true)
    await page.evaluate(async (type) => {
      const app = window.__dinksterTest!.app
      await app.openDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'hidden-choice', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'root', nodes: {
          n0: { id: 'n0', type, values: { filename_prefix: 'clip', 'codec.crf': 23 }, dynamic: { codec: { selected: 'h264' } } },
        }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
        view: { graphs: { g0: { nodes: { n0: { position: { x: 320, y: 180 } } } } } },
      }, 'Hidden choice')
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    }, nodeType)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
      .find((node) => node.id === 'n0')?.layout.rows.flatMap((row) => row.kind === 'widget' ? [row.inputId] : []))).toEqual(
      hidden ? ['filename_prefix'] : ['filename_prefix', 'codec', 'codec.crf'],
    )
    await page.screenshot({ path: testInfo.outputPath(`dynamic-choice-${hidden ? 'hidden' : 'visible'}.png`) })
    await page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      await app.queueSelection(app.activeTab()!, ['n0'])
    })
    expect((submitted?.['graph'] as { nodes?: Record<string, unknown> })?.nodes?.['n0']).toMatchObject({
      nodeType, inputs: { filename_prefix: 'clip', 'codec.crf': 23 }, slotVariants: { codec: 'h264' },
    })
  })
}

const nativeTable = {
  schemaVersion: 1,
  epoch: 1,
  dinkster: { version: 'resize-dynamiccombo-e2e', schemaWire: 2 },
  packs: { comfy: { displayName: 'ComfyUI' } },
  nodes: {
    'comfy.ResizeImageMaskNode': resizeWire,
    'test.ImageSource': {
      schemaVersion: 2,
      nodeType: 'test.ImageSource',
      displayName: 'Image Source',
      category: 'test',
      body: [{ kind: 'output', id: 'image', type: { kind: 'concrete', types: ['comfy.IMAGE'] } }],
      signature: 'image-source-e2e',
    },
  },
}

async function clickRow(page: Page, inputId: string): Promise<void> {
  const point = await page.evaluate((id) => {
    const renderer = window.__dinksterTest!.renderer!
    const nodeId = Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes)
      .find((candidate) => candidate.type === 'comfy.ResizeImageMaskNode')!.id
    const node = renderer.getScene().nodes.find((candidate) => candidate.id === nodeId)!
    const row = node.layout.rows.find((candidate) => candidate.kind === 'widget' && candidate.inputId === id)
    if (!row) throw new Error(`no widget row '${id}'`)
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return {
      x: canvas.left + node.x + node.layout.width / 2,
      y: canvas.top + node.y + row.y + row.height / 2,
    }
  }, inputId)
  await page.mouse.click(point.x, point.y)
}

const rowIds = (page: Page): Promise<string[]> => page.evaluate(() => {
  const nodeId = Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes)
    .find((candidate) => candidate.type === 'comfy.ResizeImageMaskNode')!.id
  const node = window.__dinksterTest!.renderer!.getScene().nodes.find((candidate) => candidate.id === nodeId)!
  return node.layout.rows
    .flatMap((row) => row.kind === 'widget' ? [row.inputId] : [])
    .filter((id): id is string => typeof id === 'string')
})

const selected = (page: Page): Promise<string | undefined> => page.evaluate(() => {
  const node = Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes)
    .find((candidate) => candidate.type === 'comfy.ResizeImageMaskNode')!
  return node.dynamic?.resize_type?.selected
})

test('fresh ResizeImageMaskNode selects, round-trips, and submits effective wire values', async ({ page }) => {
  let submitted: Record<string, unknown> | undefined
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'no supervisor' }))
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: nativeTable }))
  await page.route('/api/assets', (route) => route.fulfill({ status: 404, json: { error: 'no library' } }))
  await page.route('/api/jobs', async (route) => {
    submitted = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
    await route.fulfill({
      status: 202,
      json: { clientId: submitted['clientId'], jobId: submitted['jobId'], state: 'queued' },
    })
  })

  await page.goto('/')
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.has('comfy.ResizeImageMaskNode') ?? false,
  )).toBe(true)
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow',
      formatVersion: 1,
      lineage: 'resize-dynamiccombo-e2e',
      root: 'g0',
      graphs: {
        g0: {
          id: 'g0',
          name: 'root',
          nodes: {
            source: {
              id: 'source',
              type: 'test.ImageSource',
              values: {},
            },
          },
          links: {},
          nets: {},
          reroutes: {},
          nextOrdinal: 2,
        },
      },
      view: { graphs: { g0: { nodes: {
        source: { position: { x: 40, y: 120 } },
      } } } },
    }, 'Resize DynamicCombo')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })

  await page.mouse.dblclick(700, 500)
  await page.getByTestId('palette-search').fill('Resize Image/Mask')
  await page.locator('[data-key="entry:comfy.ResizeImageMaskNode"]').click()
  await page.mouse.click(700, 500)
  await expect.poll(() => page.evaluate(() => Object.values(
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes,
  ).some((candidate) => candidate.type === 'comfy.ResizeImageMaskNode'))).toBe(true)
  const resizeId = await page.evaluate(() => Object.values(
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes,
  ).find((candidate) => candidate.type === 'comfy.ResizeImageMaskNode')!.id)
  expect(await selected(page)).toBe('scale dimensions')

  await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const resizeId = Object.values(tab.store.doc.graphs.g0!.nodes)
      .find((candidate) => candidate.type === 'comfy.ResizeImageMaskNode')!.id
    const outcome = tab.store.dispatch({
      command: 'batch',
      params: { invocations: [
        { command: 'link.connect', params: {
          graphId: 'g0',
          from: { node: 'source', port: 'image' },
          to: { node: resizeId, port: 'input' },
        } },
        ...Object.entries({
          'resize_type.width': 640,
          'resize_type.height': 480,
          'resize_type.crop': 'disabled',
        }).map(([inputId, value]) => ({
          command: 'node.setValue',
          params: { graphId: 'g0', nodeId: resizeId, inputId, value },
        })),
      ] },
    })
    if (!outcome.ok) throw new Error(`setup batch failed: ${JSON.stringify(outcome.diagnostics)}`)
  })
  await expect.poll(() => page.evaluate((id) =>
    window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === id), resizeId)).toBe(true)
  await expect.poll(() => rowIds(page)).toEqual(expect.arrayContaining([
    'resize_type',
    'resize_type.width',
    'resize_type.height',
    'resize_type.crop',
    'scale_method',
  ]))

  // Pointer selection changes the explicit state seeded at node creation.
  await clickRow(page, 'resize_type')
  await page.locator('[data-editor-surface="in-row-list"]').getByRole('option', { name: 'scale by multiplier', exact: true }).click()
  await expect.poll(() => selected(page)).toBe('scale by multiplier')
  await expect.poll(() => rowIds(page)).toContain('resize_type.multiplier')
  expect(await rowIds(page)).toContain('resize_type.multiplier')

  // One undo restores the explicit first option seeded at creation.
  await page.keyboard.press('Control+z')
  expect(await selected(page)).toBe('scale dimensions')
  await expect.poll(() => rowIds(page)).toContain('resize_type.width')
  expect(await rowIds(page)).toContain('resize_type.width')

  // Keyboard selection follows the same command path.
  await clickRow(page, 'resize_type')
  let search = page.locator('[data-editor-surface="in-row-list"] input')
  await search.fill('scale by multiplier')
  await search.press('ArrowDown')
  await search.press('Enter')
  await expect.poll(() => selected(page)).toBe('scale by multiplier')

  // Return to dimensions by pointer, then edit the ordinary static combo by keyboard.
  await clickRow(page, 'resize_type')
  await page.locator('[data-editor-surface="in-row-list"]').getByRole('option', { name: 'scale dimensions', exact: true }).click()
  await clickRow(page, 'scale_method')
  search = page.locator('[data-editor-surface="in-row-list"] input')
  await search.fill('bicubic')
  await search.press('ArrowDown')
  await search.press('Enter')
  await expect.poll(() => page.evaluate((id) =>
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes[id]!.values['scale_method'], resizeId)).toBe('bicubic')

  // Export and reopen through the public app paths without synthesizing state.
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const exported = app.exportDocument(app.activeTab()!.id)!
    await app.openDocument(JSON.parse(JSON.stringify(exported)), 'Resize Reopened')
  })
  await page.waitForFunction(() => {
    const tab = window.__dinksterTest!.app.activeTab()
    return tab !== undefined && 'status' in tab.store
  })
  await expect.poll(() => page.evaluate((id) =>
    window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === id), resizeId)).toBe(true)
  expect(await selected(page)).toBe('scale dimensions')
  expect(await rowIds(page)).toContain('resize_type.width')

  await page.evaluate(async (nodeId) => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    await app.queueSelection(tab, [nodeId])
  }, resizeId)
  expect(submitted).toBeDefined()
  expect(submitted?.['targets']).toEqual([resizeId])
  const graph = submitted?.['graph'] as { nodes?: Record<string, unknown> } | undefined
  expect(graph?.nodes?.[resizeId]).toMatchObject({
    nodeType: 'comfy.ResizeImageMaskNode',
    inputs: {
      input: { $link: { node: 'source', output: 'image' } },
      scale_method: 'bicubic',
      'resize_type.width': 640,
      'resize_type.height': 480,
      'resize_type.crop': 'disabled',
    },
    slotVariants: { resize_type: 'scale dimensions' },
  })
})

test('a hidden choice hides its option controls and retains serialized state', async ({ page }, testInfo) => {
  const nodes = Object.fromEntries([false, true].map((hidden) => [hidden ? 'HiddenSelector' : 'VisibleSelector', {
    displayName: hidden ? 'Hidden codec selector' : 'Visible codec selector',
    category: 'test',
    body: [{ kind: 'choice', id: 'codec', hidden, options: [
      { key: 'auto', rows: [] },
      { key: 'custom', rows: [{ kind: 'input', id: 'quality', type: { kind: 'concrete', types: ['INT'] }, default: 7 }] },
    ] }],
  }]))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'no supervisor' }))
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: { ...nativeTable, nodes } }))
  await page.goto('/')
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.has('HiddenSelector') ?? false,
  )).toBe(true)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'hidden-selector', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        visible: { id: 'visible', type: 'VisibleSelector', values: { 'codec.quality': 19 }, dynamic: { codec: { selected: 'custom' } } },
        hidden: { id: 'hidden', type: 'HiddenSelector', values: { 'codec.quality': 29 }, dynamic: { codec: { selected: 'custom' } } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: {
        visible: { position: { x: 80, y: 100 } }, hidden: { position: { x: 440, y: 100 } },
      } } } },
    }, 'Selector presentation')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  const before = await page.evaluate(() => window.__dinksterTest!.app.exportDocument(window.__dinksterTest!.app.activeTab()!.id))
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(2)
  await page.screenshot({ path: testInfo.outputPath('hidden-combo.png') })
  const presentation = await page.evaluate(() => Object.fromEntries(window.__dinksterTest!.renderer!.getScene().nodes.map((node) => [node.id, {
    widgets: node.layout.rows.flatMap((row) => row.kind === 'widget' ? [row.inputId] : []),
    pins: node.layout.pins.filter((pin) => pin.direction === 'in').map((pin) => pin.address.port),
  }])))
  expect(presentation['visible']?.widgets).toEqual(['codec', 'codec.quality'])
  // A choice's dropdown is a field with no pin; the option's input keeps its pin.
  expect(presentation['visible']?.pins).toEqual(['codec.quality'])
  expect(presentation['hidden']?.widgets).toEqual([])
  expect(presentation['hidden']?.pins).toEqual([])
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.openDocument(JSON.parse(JSON.stringify(app.exportDocument(app.activeTab()!.id))), 'Selector reopened')
  })
  const after = await page.evaluate(() => window.__dinksterTest!.app.exportDocument(window.__dinksterTest!.app.activeTab()!.id))
  expect(after).toEqual(before)
})
