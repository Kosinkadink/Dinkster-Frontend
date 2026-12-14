import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

test('entered Crop replacement changes the inner kind and its exported result in one undoable edit', async ({ page }) => {
  for (const keepUnusedPins of [false, true]) {
    await page.goto('/?dinksterTheme=dark')
    await waitForWorkspaceReady(page)
    await page.waitForFunction(() => {
      const backend = window.__dinksterTest!.app.backends.get()[0]
      return backend?.schemaState.get().status === 'ready' && backend.workerCatalog.get().status === 'ready'
    })
    await page.evaluate(async (keepUnusedPins) => {
      const t = window.__dinksterTest!
      const diagnostics = await t.app.openDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: `crop-entered-replace-${keepUnusedPins}`, root: 'root',
        graphs: {
          root: { id: 'root', name: 'Root', nextOrdinal: 5, nets: {}, reroutes: {}, nodes: {
            mask: { id: 'mask', type: 'dinkster.image.create_mask', values: {} },
            use: { id: 'use', type: '#body', values: {} },
            sink: { id: 'sink', type: 'dinkster.utilities.only_if', values: {} },
          }, links: {
            feed: { id: 'feed', from: { node: 'mask', port: 'mask' }, to: { node: 'use', port: 'original' } },
            result: { id: 'result', from: { node: 'use', port: 'result' }, to: { node: 'sink', port: 'value' } },
          } },
          body: { id: 'body', name: 'Crop tools', nextOrdinal: 5, nets: {}, reroutes: {}, keepUnusedPins, nodes: {
            video: { id: 'video', type: 'dinkster.video.create_video', values: {} },
            crop: { id: 'crop', type: 'dinkster.image.crop', values: {}, dynamic: {
              input: { selected: 'mask' }, set_by: { selected: 'edges' },
            } },
          }, links: {}, boundary: { body: [
            { kind: 'input', id: 'original', binds: { kind: 'port', node: 'crop', port: 'input' } },
            { kind: 'output', id: 'result', binds: { kind: 'port', node: 'crop', port: 'result_kind.result' } },
          ] } },
        }, view: { graphs: { body: { nodes: {
          video: { position: { x: 0, y: 400 } }, crop: { position: { x: 450, y: 100 } },
        } } } },
      } as never, 'Entered Crop replacement')
      if (diagnostics.length) throw new Error(JSON.stringify(diagnostics))
      t.app.activeTab()!.graphStack.set(['root', 'body'])
      t.app.activeTab()!.instancePath.set(['use'])
      t.renderer!.setViewport({ x: 350, y: 60, scale: 0.65 })
    }, keepUnusedPins)
    const activeDocument = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
    const graphState = (doc: Awaited<ReturnType<typeof activeDocument>>) => Object.fromEntries(
      Object.entries(doc.graphs).map(([id, { actorCursors: _, ...graph }]) => [id, graph]),
    )
    const before = await activeDocument()
    const point = (id: string, direction: 'in' | 'out', port: string) => page.evaluate(({ id, direction, port }) => {
      const t = window.__dinksterTest!, renderer = t.renderer!
      const node = renderer.getScene().nodes.find((node) => node.id === id)!
      const pin = node.layout.pins.find((pin) => pin.direction === direction && pin.portId === port)!
      const viewport = renderer.getViewport(), rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: rect.left + viewport.x + (node.x + (direction === 'in' ? 0 : node.layout.width)) * viewport.scale,
        y: rect.top + viewport.y + (node.y + pin.y) * viewport.scale }
    }, { id, direction, port })
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
      .find((node) => node.id === 'crop')?.layout.pins.find((pin) => pin.portId === 'input')?.type)).toEqual({ kind: 'concrete', name: 'MASK' })
    await page.waitForFunction(() => {
      const editor = document.querySelector('[data-node-id="crop"] .dinkster-canvas-editor-controls')
      const space = editor?.parentElement
      if (!editor || !space) return false
      const scale = window.__dinksterTest!.renderer!.getViewport().scale
      return Math.abs(space.getBoundingClientRect().bottom - editor.getBoundingClientRect().bottom -
        parseFloat(getComputedStyle(space).paddingBottom) * scale) < 1
    })
    await page.evaluate(async () => {
      window.__dinksterTest!.renderer!.setViewport({ x: 350, y: 60, scale: 0.65 })
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    })
    const from = await point('video', 'out', 'video'), to = await point('crop', 'in', 'input')
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 16 })
    await page.mouse.up()
    await expect.poll(async () => (await activeDocument()).graphs.body!.nodes.crop!.dynamic?.input?.selected).toBe('video')
    const after = await activeDocument()
    expect(after.graphs.body!.boundary!.body.some((row) => 'id' in row && row.id === 'original')).toBe(keepUnusedPins)
    expect(after.graphs.root!.links.feed !== undefined).toBe(keepUnusedPins)
    await expect.poll(() => page.evaluate(() => {
      const scene = window.__dinksterTest!.renderer!.getScene()
      return scene.nodes.find((node) => node.id === 'crop')!.layout.pins
        .filter((pin) => pin.portId === 'input' || pin.portId === 'result_kind.result').map((pin) => pin.type)
    })).toEqual([{ kind: 'concrete', name: 'VIDEO' }, { kind: 'concrete', name: 'VIDEO' }])
    await page.getByTestId('graph-canvas').focus()
    await page.keyboard.press('Control+z')
    await expect.poll(async () => graphState(await activeDocument())).toEqual(graphState(before))
    await page.keyboard.press('Control+Shift+z')
    await expect.poll(async () => graphState(await activeDocument())).toEqual(graphState(after))
  }
})

test('Crop shows the incoming run picture and region size without reviving a changed source', async ({ page }, info) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  for (const variant of ['mask', 'image', 'video']) {
    await page.evaluate(async (variant) => {
      const app = window.__dinksterTest!.app
      const diagnostics = await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1,
        lineage: `crop-run-picture-${variant}`, root: 'g0', graphs: { g0: {
          id: 'g0', name: 'Crop incoming picture', nextOrdinal: 6, nets: {}, reroutes: {}, nodes: {
            source: { id: 'source', type: 'dinkster.image.create_mask', values: {
              'size.width': 320, 'size.height': 192, 'shape.start_x': 0, 'shape.start_y': 0,
              'shape.end_x': 320, 'shape.end_y': 192,
            }, dynamic: { size: { selected: 'typed' }, shape: { selected: 'gradient' } } },
            ...(variant !== 'mask' ? { image: { id: 'image', type: 'dinkster.image.mask_to_image', values: {} } } : {}),
            ...(variant === 'video' ? { video: { id: 'video', type: 'dinkster.video.create_video', values: { fps: 24 } } } : {}),
            boxes: { id: 'boxes', type: 'dinkster.image.create_bounding_boxes', values: {
              width: 320, height: 192, editor_state: [{ x: 8, y: 12, width: 280, height: 156 }],
            } },
            crop: { id: 'crop', type: 'dinkster.image.crop', values: {}, dynamic: {
              input: { selected: variant }, set_by: { selected: 'region' },
              'set_by.areas': { selected: 'around_all' }, 'set_by.box': { selected: 'steady' },
              'set_by.areas.size': { selected: 'as_cropped' },
            } },
          }, links: {
            ...(variant !== 'mask' ? { to_image: { id: 'to_image', from: { node: 'source', port: 'mask' }, to: { node: 'image', port: 'mask' } } } : {}),
            ...(variant === 'video' ? { to_video: { id: 'to_video', from: { node: 'image', port: 'IMAGE' }, to: { node: 'video', port: 'images' } } } : {}),
            to_crop: { id: 'to_crop', from: { node: variant === 'mask' ? 'source' : variant,
              port: variant === 'image' ? 'IMAGE' : variant }, to: { node: 'crop', port: 'input' } },
            regions: { id: 'regions', from: { node: 'boxes', port: 'regions' }, to: { node: 'crop', port: 'set_by.regions' } },
          },
        } }, view: { graphs: { g0: { nodes: {
          source: { position: { x: 900, y: 40 } },
          ...(variant !== 'mask' ? { image: { position: { x: 900, y: 600 } } } : {}),
          ...(variant === 'video' ? { video: { position: { x: 1250, y: 40 } } } : {}),
          boxes: { position: { x: 900, y: 850 } },
          crop: { position: { x: 80, y: 60 }, size: { width: 420, height: 780 } },
        } } } },
      } as never, 'Crop incoming picture')
      if (diagnostics.length) throw new Error(JSON.stringify(diagnostics))
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
    }, variant)
    const editor = page.locator('.node-editor-space-overlay[data-node-id="crop"]')
    await expect(editor).toContainText('No picture chosen yet')
    await expect(editor.locator('.dinkster-canvas-editor-controls')).toHaveText('')
    await expect.poll(async () => (await editor.locator('.dinkster-canvas-editor-controls').boundingBox())!.height).toBeLessThan(0.1)
    const controlsGap = () => editor.evaluate((element) => {
      const controls = element.querySelector('.dinkster-canvas-editor-controls')!
      const space = element.querySelector('.dinkster-canvas-editor')!
      return Math.abs(element.getBoundingClientRect().bottom - controls.getBoundingClientRect().bottom - Number.parseFloat(getComputedStyle(space).paddingBottom))
    })
    await expect.poll(controlsGap).toBeLessThan(0.1)
    const picture = editor.locator('.dinkster-canvas-editor-picture')
    const before = (await picture.boundingBox())!
    const editorBefore = (await editor.boundingBox())!
    await editor.screenshot({ path: info.outputPath(`crop-${variant}-empty.png`) })
    await page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      await app.queueSelection(app.activeTab()!, ['crop'])
    })
    await expect(page.getByTestId('execution-row').first().locator('.execution-status')).toHaveText('Completed', { timeout: 30_000 })
    await expect(editor).toContainText('320 x 192 in')
    await expect(editor).toContainText('Last run: keeps 280 x 156')
    await expect.poll(controlsGap).toBeLessThan(0.1)
    expect((await editor.boundingBox())!.height).toBeGreaterThan(editorBefore.height)
    await expect.poll(async () => {
      const after = (await picture.boundingBox())!
      return Math.max(...(['x', 'y', 'width', 'height'] as const).map((key) => Math.abs(after[key] - before[key])))
    }).toBeLessThan(0.1)
    await expect.poll(() => editor.locator('.dinkster-media-picture canvas').evaluate((element) => {
      const canvas = element as HTMLCanvasElement
      const context = canvas.getContext('2d')!
      return { width: canvas.width, height: canvas.height,
        light: context.getImageData(8, 8, 1, 1).data[0]! > 200,
        dark: context.getImageData(310, 182, 1, 1).data[0]! < 40 }
    })).toEqual({ width: 320, height: 192, light: true, dark: true })
    await editor.screenshot({ path: info.outputPath(`crop-${variant}-completed.png`) })
    await page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: {
        graphId: 'g0', nodeId: 'source', inputId: 'size.width', value: 384,
      } })
    })
    await expect(editor).toContainText('No picture chosen yet')
    await expect(editor).not.toContainText('Last run: keeps')
  }
})

test('Crop previews its image result rather than its cropped selection mask', async ({ page }) => {
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const diagnostics = await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'crop-result-preview', root: 'g0',
      graphs: { g0: {
        id: 'g0', name: 'Crop result preview', nextOrdinal: 6, nets: {}, reroutes: {},
        nodes: {
          source: { id: 'source', type: 'dinkster.image.create_mask', values: {
            'size.width': 10, 'size.height': 8, 'shape.start_x': 0, 'shape.start_y': 0,
            'shape.end_x': 9, 'shape.end_y': 0,
          }, dynamic: { size: { selected: 'typed' }, shape: { selected: 'gradient' }, level: { selected: 'curve' } } },
          image: { id: 'image', type: 'dinkster.image.mask_to_image', values: {} },
          mask: { id: 'mask', type: 'dinkster.image.create_mask', values: {
            'size.width': 10, 'size.height': 8, 'shape.x': 6, 'shape.y': 4,
            'shape.shape_width': 3, 'shape.shape_height': 2, 'shape.origin': 'top left',
          }, dynamic: { size: { selected: 'typed' }, shape: { selected: 'rectangle' }, level: { selected: 'curve' } } },
          crop: { id: 'crop', type: 'dinkster.image.crop', values: { 'set_by.box.smoothing': 0 },
            dynamic: { input: { selected: 'image' }, set_by: { selected: 'mask' },
              'set_by.box': { selected: 'follow' } } },
          info: { id: 'info', type: 'dinkster.image.info', values: {} },
        },
        links: {
          to_image: { id: 'to_image', from: { node: 'source', port: 'mask' }, to: { node: 'image', port: 'mask' } },
          to_crop: { id: 'to_crop', from: { node: 'image', port: 'IMAGE' }, to: { node: 'crop', port: 'input' } },
          to_mask: { id: 'to_mask', from: { node: 'mask', port: 'mask' }, to: { node: 'crop', port: 'set_by.mask' } },
          result: { id: 'result', from: { node: 'crop', port: 'result_kind.result' }, to: { node: 'info', port: 'image' } },
        },
      } },
      view: { graphs: {} },
    } as never, 'Crop result preview')
    if (diagnostics.length) throw new Error(JSON.stringify(diagnostics))
    await app.queue(app.activeTab()!, { kind: 'partial',
      targets: ['source', 'image', 'mask', 'crop', 'info'].map((node) => ({ instancePath: [], node: node as never })) })
  })
  await expect(page.getByTestId('execution-row').first().locator('.execution-status'))
    .toHaveText('Completed', { timeout: 30_000 })
  const expected = [85, 85, 85, 255, 57, 57, 57, 255, 28, 28, 28, 255,
    85, 85, 85, 255, 57, 57, 57, 255, 28, 28, 28, 255]
  await expect.poll(() => page.evaluate(() => {
    const previews = window.__dinksterTest!.renderer!.getNodePreviews()
    return ['crop', 'info'].map((id) => {
      const preview = previews[id]
      if (preview?.image === undefined) return null
      const canvas = document.createElement('canvas')
      canvas.width = preview.width!
      canvas.height = preview.height!
      const context = canvas.getContext('2d')!
      context.drawImage(preview.image, 0, 0)
      return { width: canvas.width, height: canvas.height,
        rgba: [...context.getImageData(0, 0, canvas.width, canvas.height).data] }
    })
  })).toEqual([{ width: 3, height: 2, rgba: expected }, { width: 3, height: 2, rgba: expected }])
})

test('a still crop keeps odd pixels in its editor, pre-run preview and executed picture', async ({ page }) => {
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 800; canvas.height = 600
    const context = canvas.getContext('2d')!
    context.fillStyle = '#537c40'; context.fillRect(0, 0, 800, 600)
    const bytes = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)))
    const response = await fetch('/api/assets?scope=local&mount=output&name=still-crop.png', {
      method: 'POST', headers: { 'Content-Type': 'image/png' }, body: bytes,
    })
    if (!response.ok) throw new Error(await response.text())
    const { asset } = await response.json()
    const app = window.__dinksterTest!.app
    const diagnostics = await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'still-crop-size', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Still crop', nextOrdinal: 3, nets: {}, reroutes: {}, nodes: {
        source: { id: 'source', type: 'dinkster.image.load_image', values: { image: asset } },
        crop: { id: 'crop', type: 'dinkster.image.crop', values: {
          'set_by.unit': 'pixels', 'set_by.left': 159, 'set_by.top': 0,
          'set_by.right': 0, 'set_by.bottom': 0, multiple_of: 1,
        }, dynamic: { input: { selected: 'image' }, set_by: { selected: 'edges' } } },
      }, links: { feed: { id: 'feed', from: { node: 'source', port: 'images' }, to: { node: 'crop', port: 'input' } } } } },
      view: { graphs: { g0: { nodes: {
        source: { position: { x: 1100, y: 40 } },
        crop: { position: { x: 40, y: 40 }, size: { width: 600, height: 850 } },
      } } } },
    } as never, 'Still crop')
    if (diagnostics.length) throw new Error(JSON.stringify(diagnostics))
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.8 })
  })
  const editor = page.locator('.node-editor-space-overlay[data-node-id="crop"]')
  for (const [left, width] of [[159, 641], [160, 640], [161, 639]] as const) {
    await page.evaluate(async (left) => {
      const app = window.__dinksterTest!.app
      await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: {
        graphId: 'g0', nodeId: 'crop', inputId: 'set_by.left', value: left,
      } })
    }, left)
    await expect(editor).toContainText(`keeps ${width} x 600`)
    await expect.poll(() => page.evaluate(() => {
      const preview = window.__dinksterTest!.renderer!.getNodePreviews().crop
      return { width: preview?.width, height: preview?.height, state: preview?.state }
    })).toEqual({ width, height: 600, state: 'estimate' })
    await page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      await app.queueSelection(app.activeTab()!, ['crop'])
    })
    await expect.poll(() => page.evaluate(() => {
      const app = window.__dinksterTest!.app
      return app.executionForTab(app.activeTab()!)?.status
    })).toBe('completed')
    await expect.poll(() => page.evaluate(() => {
      const preview = window.__dinksterTest!.renderer!.getNodePreviews().crop
      return { width: preview?.width, height: preview?.height, state: preview?.state,
        decoded: preview?.image !== undefined }
    })).toEqual({ width, height: 600, state: undefined, decoded: true })
  }
})
