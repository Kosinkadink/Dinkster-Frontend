import { expect, nativeTest as test, unfoldNodeEditor, waitForWorkspaceReady, type Locator } from './fixtures.js'

test('shows numeric IMAGE literals from Primitive outputs and field taps before running', async ({ page }, testInfo) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  for (const tap of [false, true]) {
    await page.evaluate(async (tap) => {
      const image = { $typed: { type: 'IMAGE', value: [[[[1, 0, 0], [0, 1, 0]], [[0, 0, 1], [1, 1, 0]]]] } }
      const diagnostics = await window.__dinksterTest!.app.openDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: `numeric-image-${tap}`, root: 'g0',
        graphs: { g0: { id: 'g0', name: 'Literal image', nodes: {
          source: { id: 'source', type: tap ? 'dinkster.image.image_compare' : 'dinkster.utilities.primitive',
            values: tap ? { image_a: image } : { value: image } },
          target: { id: 'target', type: 'dinkster.image.image_compare', values: {} },
        }, links: { wire: { id: 'wire', from: tap ? { node: 'source', tap: 'image_a' } : { node: 'source', port: 'value' },
          to: { node: 'target', port: 'image_a' } } }, nets: {}, reroutes: {}, nextOrdinal: 3 } },
        view: { graphs: { g0: { nodes: { source: { position: { x: -1000, y: 100 } }, target: { position: { x: 100, y: 100 } } } } } },
      } as never, 'Literal image')
      if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    }, tap)
    const editor = page.locator('.node-editor-space-overlay[data-node-id="target"][data-value-key="comparison"]')
    await expect(editor).toBeVisible()
    expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'target')!.layout.preview)).toBeUndefined()
    const picture = editor.locator('canvas.node-image-compare')
    await expect(picture).toHaveAttribute('data-images', '1')
    await expect(editor.getByRole('button', { name: /^image a frame/ })).toHaveCount(0)
    await expect.poll(() => picture.evaluate((element) => {
      const canvas = element as HTMLCanvasElement
      const side = Math.min(canvas.width, canvas.height)
      const data = canvas.getContext('2d')!.getImageData(Math.floor(canvas.width / 2 - side / 3), Math.floor(canvas.height / 2 - side / 3), 1, 1).data
      return [...data]
    })).toEqual([255, 0, 0, 255])
    await editor.screenshot({ path: testInfo.outputPath(`numeric-image-${tap ? 'tap' : 'primitive'}.png`) })
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.target!.values)).toEqual({})
  }
})

test('compares selected files without a run and clears only the side whose input becomes unknown', async ({ page }, testInfo) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const assets: unknown[] = []
    for (const color of ['#ff000080', '#0000ff']) {
      const canvas = document.createElement('canvas')
      canvas.width = 64; canvas.height = 36
      const context = canvas.getContext('2d')!
      context.fillStyle = color; context.fillRect(0, 0, 64, 36)
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), 'image/png'))
      const query = new URLSearchParams({ scope: 'local', kind: 'media/image', name: `${assets.length}.png`, project: 'default' })
      const response = await fetch(`/api/assets/media?${query}`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: blob })
      if (!response.ok) throw new Error(`Image upload failed: ${response.status}`)
      assets.push((await response.json()).asset)
    }
    const diagnostics = await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'compare-selected-files', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Compare selected files', nodes: {
        a: { id: 'a', type: 'dinkster.image.load_image', values: { image: assets[0] } },
        b: { id: 'b', type: 'dinkster.image.load_image', values: { image: assets[1] } },
        compare: { id: 'compare', type: 'dinkster.image.image_compare', values: {} },
      }, links: {
        wire_a: { id: 'wire_a', from: { node: 'a', port: 'images' }, to: { node: 'compare', port: 'image_a' } },
        wire_b: { id: 'wire_b', from: { node: 'b', port: 'images' }, to: { node: 'compare', port: 'image_b' } },
      }, nets: {}, reroutes: {}, nextOrdinal: 4 } },
      view: { graphs: { g0: { nodes: {
        a: { position: { x: -1000, y: 100 } }, b: { position: { x: -1000, y: 400 } },
        compare: { position: { x: 100, y: 100 } },
      } } } },
    } as never, 'Compare selected files')
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  const editor = page.locator('.node-editor-space-overlay[data-node-id="compare"][data-value-key="comparison"]')
  const picture = editor.locator('canvas.node-image-compare')
  await expect(editor).toBeVisible()
  await expect(picture).toHaveAttribute('data-images', '2')
  await expect(editor.getByRole('button', { name: /^wipe divider/ })).toBeVisible()
  await expect(editor.getByRole('button', { name: /^image [ab] frame/ })).toHaveCount(0)
  const nodeHeight = () => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'compare')!.layout.height)
  await expect.poll(() => editor.locator('.dinkster-canvas-editor-controls').evaluate((element) => (element as HTMLElement).offsetHeight)).toBeGreaterThan(0)
  // The canvas allocates the controls' measured height in a later scene.
  await expect.poll(() => editor.locator('.dinkster-canvas-editor-controls').evaluate((element) =>
    element.getBoundingClientRect().bottom <= element.parentElement!.getBoundingClientRect().bottom)).toBe(true)
  const twoSideHeight = await nodeHeight()
  const pixel = (at: number) => picture.evaluate((element, at) => {
    const canvas = element as HTMLCanvasElement
    return [...canvas.getContext('2d')!.getImageData(Math.round(canvas.width * at), Math.round(canvas.height / 2), 1, 1).data]
  }, at)
  await expect.poll(() => pixel(0.3)).toEqual([255, 0, 0, 128])
  await expect.poll(() => pixel(0.7)).toEqual([0, 0, 255, 255])
  await page.screenshot({ path: testInfo.outputPath('compare-files-without-run.png') })
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'compare')!.layout.pins
    .filter((pin) => pin.portId === 'image_a' || pin.portId === 'image_b').map((pin) => pin.label).sort())).toEqual(['image a', 'image a', 'image b', 'image b'])
  const header = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((entry) => entry.id === 'compare')!
    const row = node.layout.rows.find((entry) => entry.kind === 'widget' && entry.inputId === 'comparison')!
    const viewport = renderer.getViewport()
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: rect.top + (node.y + row.y + row.height / 2) * viewport.scale + viewport.y }
  })
  await page.mouse.click(header.x, header.y)
  await expect(editor).not.toBeVisible()
  await unfoldNodeEditor(page, 'compare', 'comparison')
  await expect(picture).toHaveAttribute('data-images', '2')
  const originals: string[] = []
  page.on('request', request => {
    const path = decodeURIComponent(new URL(request.url()).pathname)
    if (/^\/api\/assets\/blake3:[0-9a-f]+$/.test(path)) originals.push(path)
  })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    await app.dispatchTo(tab, { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'b', inputId: 'image', value: null } })
  })
  await expect(picture).toHaveAttribute('data-images', '1')
  await expect.poll(() => pixel(0.7)).toEqual([255, 0, 0, 128])
  expect(originals).toEqual([])
  await expect(editor.locator('.dinkster-canvas-editor-line')).toHaveCount(0)
  await expect.poll(nodeHeight).toBeLessThan(twoSideHeight)
  const oneSideHeight = await nodeHeight()
  await page.screenshot({ path: testInfo.outputPath('compare-one-known-input.png') })
  const channels = (value: string) => page.evaluate(async value => {
    const app = window.__dinksterTest!.app
    await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'a', inputId: 'channels', value } })
  }, value)
  await channels('RGB only')
  await expect.poll(() => pixel(0.7)).toEqual([255, 0, 0, 255])
  await channels('Keep source alpha')
  await expect.poll(() => pixel(0.7)).toEqual([255, 0, 0, 128])
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: { graphId: 'g0', nodeId: 'a', inputId: 'image', value: null } })
  })
  await expect(picture).toHaveAttribute('data-images', '0')
  await expect.poll(() => pixel(0.3)).toEqual([0, 0, 0, 0])
  await expect(editor.locator('.dinkster-canvas-editor-line')).toHaveCount(0)
  await expect.poll(nodeHeight).toBe(oneSideHeight)
  await page.screenshot({ path: testInfo.outputPath('compare-no-known-inputs.png') })
  expect(await page.evaluate(() => window.__dinksterTest!.app.executionsForTab(window.__dinksterTest!.app.activeTab()!))).toEqual([])
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'compare')!.layout.preview)).toBeUndefined()
})

test('compares real completed image batches in the node with independent keyboard frame selection and local wipe state', async ({ page }, testInfo) => {
  await page.goto('/')
  await expect(page.getByTestId('status-connection')).toHaveAttribute('data-state', 'connected', { timeout: 20_000 })
  await waitForWorkspaceReady(page)
  const openDocument = async (single = false): Promise<void> => {
    await page.evaluate(async (single) => {
      const nodes: Record<string, unknown> = {
        compare: { id: 'compare', type: 'dinkster.image.image_compare', values: {} },
      }
      const links: Record<string, unknown> = {}
      for (const [id, color] of [['red', 0xff0000], ['green', 0x00ff00], ['blue', 0x0000ff], ['yellow', 0xffff00], ['cyan', 0x00ffff]] as const) {
        nodes[id] = { id, type: 'dinkster.image.empty_image', values: { width: 64, height: 36, batch_size: 1, color } }
      }
      const link = (id: string, from: string, to: string, port: string): void => {
        links[id] = { id, from: { node: from, port: ['a', 'b1', 'b'].includes(from) ? 'batch' : 'IMAGE' }, to: { node: to, port } }
      }
      for (const [id, first, second] of [['a', 'red', 'green'], ['b1', 'blue', 'yellow'], ['b', 'b1', 'cyan']] as const) {
        nodes[id] = { id, type: 'dinkster.image.batch', values: {}, dynamic: { items: { members: ['item0', 'item1'], seq: 2 } } }
        link(`link-${id}-first`, first, id, 'items.item0'); link(`link-${id}-second`, second, id, 'items.item1')
      }
      link('a-compare', 'a', 'compare', 'image_a')
      if (!single) link('b-compare', 'b', 'compare', 'image_b')
      const diagnostics = await window.__dinksterTest!.app.openDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: single ? 'compare-single' : 'compare-paired', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'Compare', nodes, links, nets: {}, reroutes: {}, nextOrdinal: 20 } },
        view: { graphs: { g0: { nodes: Object.fromEntries(Object.keys(nodes).map((id, index) => [id,
          { position: id === 'compare' ? { x: 100, y: 100 } : { x: -1000, y: index * 300 } }])) } } },
      } as never, 'Compare')
      if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    }, single)
  }
  const run = async (): Promise<void> => {
    await page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      await app.queueSelection(app.activeTab()!, ['compare'])
    })
    await expect(page.getByTestId('execution-row').first().locator('.execution-status')).toHaveText('Completed', { timeout: 30_000 })
  }
  let editor!: Locator
  const picture = () => editor.getByRole('img', { name: 'Image A on the left and image B on the right of the wipe divider' })
  // The color at a fraction of the picture's width, halfway down.
  const pixel = async (at: number): Promise<number[]> => picture().evaluate((element, at) => {
    const canvas = element as HTMLCanvasElement
    return [...canvas.getContext('2d')!.getImageData(Math.round(canvas.width * at), Math.round(canvas.height / 2), 1, 1).data]
  }, at)
  const capture = async (name: string): Promise<void> => {
    const path = testInfo.outputPath(`${name}.png`)
    await editor.screenshot({ path })
    await testInfo.attach(name, { path, contentType: 'image/png' })
  }
  await openDocument()
  editor = page.locator('.node-editor-space-overlay[data-node-id="compare"][data-value-key="comparison"]')
  await expect(editor).toBeVisible()
  await expect(picture()).toHaveAttribute('data-images', '0')
  await expect(editor).toContainText('Not known yet')
  await expect(editor.locator('.dinkster-canvas-editor-line')).toHaveCount(0)
  await capture('compare-empty')
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.queueSelection(app.activeTab()!, ['a', 'b'])
  })
  await expect(page.getByTestId('execution-row').first().locator('.execution-status')).toHaveText('Completed', { timeout: 30_000 })
  await expect(picture()).toHaveAttribute('data-images', '2')
  await expect.poll(() => pixel(0.3)).toEqual([255, 0, 0, 255])
  await expect.poll(() => pixel(0.7)).toEqual([0, 0, 255, 255])
  await capture('compare-current-inputs-without-comparison-run')
  await run()
  await expect(picture()).toHaveAttribute('data-images', '2')
  await expect.poll(() => pixel(0.3)).toEqual([255, 0, 0, 255])
  await expect.poll(() => pixel(0.7)).toEqual([0, 0, 255, 255])
  // Opening a side's frame choice and stepping up from the first entry picks its last frame.
  const chooseLastFrame = async (side: string): Promise<void> => {
    await editor.getByRole('button', { name: new RegExp(`^image ${side} frame`) }).click()
    await expect(page.getByRole('listbox', { name: `image ${side} frame options` })).toBeVisible()
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('Enter')
  }
  await chooseLastFrame('a')
  await expect.poll(() => pixel(0.3)).toEqual([0, 255, 0, 255])
  await expect.poll(() => pixel(0.7)).toEqual([0, 0, 255, 255])
  await chooseLastFrame('b')
  await expect.poll(() => pixel(0.7)).toEqual([0, 255, 255, 255])
  await expect(editor.getByRole('button', { name: /^image a frame/ })).toContainText('2 of 2')
  await expect(editor.getByRole('button', { name: /^image b frame/ })).toContainText('3 of 3')
  await capture('compare-paired')
  const setDivider = async (value: number): Promise<void> => {
    await editor.getByRole('button', { name: /^wipe divider \(%\):/ }).click()
    await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.type(String(value)); await page.keyboard.press('Enter')
  }
  await setDivider(0)
  await expect.poll(() => pixel(0.3)).toEqual([0, 255, 255, 255])
  await setDivider(100)
  await expect.poll(() => pixel(0.7)).toEqual([0, 255, 0, 255])
  // The divider and the frames are not stored.
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.compare!.values)).toEqual({})
  expect(await page.evaluate(() => window.__dinksterTest!.app.problems.get().filter((problem) => problem.message.includes('IMAGECOMPARE')))).toEqual([])
  await openDocument(true)
  await run()
  await expect(editor).toBeVisible()
  await expect(picture()).toHaveAttribute('data-images', '1')
  await expect.poll(() => pixel(0.7)).toEqual([255, 0, 0, 255])
  await expect(editor.getByRole('button', { name: /^image b frame/ })).toHaveCount(0)
  await expect(editor.getByRole('button', { name: /^wipe divider/ })).toHaveCount(0)
  await expect(editor.getByRole('button', { name: /^image a frame/ })).toBeVisible()
  await capture('compare-single')
})
