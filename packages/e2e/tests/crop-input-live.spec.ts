import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

test('Crop shows the incoming run picture and region size without reviving a changed source', async ({ page }) => {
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
    await expect(editor).toContainText('Not known before a run')
    const before = (await editor.boundingBox())!
    await page.evaluate(async () => {
      const app = window.__dinksterTest!.app
      await app.queueSelection(app.activeTab()!, ['crop'])
    })
    await expect(page.getByTestId('execution-row').first().locator('.execution-status')).toHaveText('Completed', { timeout: 30_000 })
    await expect(editor).toContainText('320 x 192 in')
    await expect(editor).toContainText('Last run: keeps 280 x 156')
    await expect.poll(async () => {
      const after = (await editor.boundingBox())!
      return Math.abs(after.y + after.height - before.y - before.height)
    }).toBeLessThan(0.1)
    await expect.poll(() => editor.locator('.dinkster-media-picture canvas').evaluate((element) => {
      const canvas = element as HTMLCanvasElement
      const context = canvas.getContext('2d')!
      return { width: canvas.width, height: canvas.height,
        light: context.getImageData(8, 8, 1, 1).data[0]! > 200,
        dark: context.getImageData(310, 182, 1, 1).data[0]! < 40 }
    })).toEqual({ width: 320, height: 192, light: true, dark: true })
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
