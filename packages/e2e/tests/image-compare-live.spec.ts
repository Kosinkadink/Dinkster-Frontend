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
      if (assets.length === 1) {
        context.fillStyle = '#00ff00'; context.fillRect(32, 0, 32, 36)
      }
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
        crop: { id: 'crop', type: 'dinkster.image.crop', values: {
          'set_by.unit': 'pixels', 'set_by.left': 0, 'set_by.top': 0, 'set_by.right': 32, 'set_by.bottom': 18, multiple_of: 1,
        }, dynamic: { input: { selected: 'image' }, set_by: { selected: 'edges' } } },
        preview: { id: 'preview', type: 'dinkster.utilities.preview', values: {} },
        compare: { id: 'compare', type: 'dinkster.image.image_compare', values: {} },
      }, links: {
        wire_a: { id: 'wire_a', from: { node: 'a', port: 'images' }, to: { node: 'compare', port: 'image_a' } },
        feed: { id: 'feed', from: { node: 'b', port: 'images' }, to: { node: 'crop', port: 'input' } },
        cropped: { id: 'cropped', from: { node: 'crop', port: 'result_kind.result' }, to: { node: 'preview', port: 'input' } },
        wire_b: { id: 'wire_b', from: { node: 'preview', port: 'output' }, to: { node: 'compare', port: 'image_b' } },
      }, nets: {}, reroutes: {}, nextOrdinal: 6 } },
      view: { graphs: { g0: { nodes: {
        a: { position: { x: -1000, y: 100 } }, b: { position: { x: -1000, y: 400 } },
        crop: { position: { x: -1500, y: 400 } },
        preview: { position: { x: -2000, y: 400 } },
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
  await page.evaluate(() => window.__dinksterTest!.app.connection.simulateConnectionLoss())
  const status = page.getByTestId('status-connection')
  await expect(status).toHaveAttribute('data-state', 'reconnecting')
  expect(await pixel(0.3)).toEqual([255, 0, 0, 128])
  expect(await pixel(0.7)).toEqual([0, 0, 255, 255])
  await expect(status).toHaveAttribute('data-state', 'connected')
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.dispatchTo(app.activeTab()!, { command: 'node.setValue', params: {
      graphId: 'g0', nodeId: 'crop', inputId: 'set_by.right', value: 0,
    } })
  })
  await expect.poll(() => pixel(0.7)).toEqual([0, 255, 0, 255])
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

for (const kind of ['images', 'masks', 'overlay', 'videos', 'reference', 'audio'])
  test(`adaptive ${kind}`, async ({ page }, info) => {
    if (kind === 'reference') {
      // Fast file seeks can identify the decoded picture by timestamp alone.
      await page.route(/\/api\/values\?.*rendition=frame/, async (route) => {
        const response = await route.fetch()
        const headers = { ...response.headers() }
        delete headers['x-dinkster-frame-index']
        await route.fulfill({ response, headers })
      })
    }
    await page.goto('/')
    await waitForWorkspaceReady(page)
    await page.evaluate(async (kind) => {
      const app = window.__dinksterTest!.app
      const nodes: Record<string, unknown> = { compare: { id: 'compare', type: 'dinkster.image.image_compare', values: {} } }
      const links: Record<string, unknown> = {}
      function link(from: string, port: string, node: string, input: string) {
        const id = `l${Object.keys(links).length}`
        links[id] = { id, from: { node: from, port }, to: { node, port: input } }
      }
      for (const id of ['a', 'b']) {
        const first = id === 'a'
        if (kind === 'videos' || kind === 'reference') {
          const size = { width: 1152, height: 768 }
          nodes[id] = {
            id,
            type: 'dinkster.image.empty_image',
            values: { ...size, color: first ? 0x277acf : 0xedaa42, batch_size: 1 },
          }
          if (!first && kind === 'reference') link(id, 'IMAGE', 'compare', 'image_b')
          else {
            nodes[id + 'end'] = {
              id: id + 'end',
              type: 'dinkster.image.empty_image',
              values: { ...size, color: first ? 0xff0000 : 0x00ff00, batch_size: 3 },
            }
            nodes[id + 'batch'] = {
              id: id + 'batch',
              type: 'dinkster.image.batch',
              values: {},
              dynamic: { items: { members: ['item0', 'item1'], seq: 2 } },
            }
            link(id, 'IMAGE', id + 'batch', 'items.item0')
            link(id + 'end', 'IMAGE', id + 'batch', 'items.item1')
            nodes[id + 'v'] = { id: id + 'v', type: 'dinkster.video.create_video', values: { fps: first ? 2 : 3 } }
            link(id + 'batch', 'batch', id + 'v', 'images')
            link(id + 'v', 'video', 'compare', 'image_' + id)
          }
          continue
        }
        const audio = kind === 'audio'
        let body: Blob
        if (audio) {
          const bytes = new ArrayBuffer(44 + 48000 * 6),
            view = new DataView(bytes)
          for (const [offset, text] of [
            [0, 'RIFF'],
            [8, 'WAVEfmt '],
            [36, 'data'],
          ] as const)
            new Uint8Array(bytes, offset, text.length).set(new TextEncoder().encode(text))
          for (const [offset, value] of [
            [4, bytes.byteLength - 8],
            [16, 16],
            [24, 48000],
            [28, 96000],
            [40, bytes.byteLength - 44],
          ] as const)
            view.setUint32(offset, value, true)
          for (const [offset, value] of [
            [20, 1],
            [22, 1],
            [32, 2],
            [34, 16],
          ] as const)
            view.setUint16(offset, value, true)
          for (let i = 0; i < 144000; i++)
            view.setInt16(44 + 2 * i, 22000 * Math.sin(i / 32) * Math.sin(i / (first ? 7000 : 6000)), true)
          body = new Blob([bytes], { type: 'audio/wav' })
        } else {
          const canvas = document.createElement('canvas')
          canvas.width = 320
          canvas.height = 220
          const ctx = canvas.getContext('2d')!
          ctx.fillStyle = first ? '#e9694e' : '#3078bc'
          ctx.beginPath()
          ctx.arc(first ? 120 : 200, 110, 98, 0, 2 * Math.PI)
          ctx.fill()
          if (kind === 'images') {
            ctx.fillStyle = '#000000'
            ctx.fillRect(first ? 136 : 176, 106, 8, 8)
          }
          body = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)))
        }
        const query = new URLSearchParams({
          scope: 'local',
          kind: audio ? 'media/audio' : 'media/image',
          name: id + (audio ? '.wav' : '.png'),
          project: 'default',
        })
        const res = await fetch(`/api/assets/media?${query}`, {
          method: 'POST',
          headers: { 'Content-Type': body.type },
          body,
        })
        if (!res.ok) throw Error(await res.text())
        const asset = (await res.json()).asset
        nodes[id] = {
          id,
          type: audio ? 'dinkster.audio.load_audio' : 'dinkster.image.load_image',
          values: audio ? { audio: asset } : { image: asset },
        }
        link(
          id,
          audio ? 'AUDIO' : kind === 'masks' || (kind === 'overlay' && first) ? 'mask' : 'images',
          'compare',
          'image_' + id,
        )
      }
      const diagnostics = await app.openDocument(
        {
          format: 'dinkster-workflow',
          formatVersion: 1,
          lineage: `compare-${kind}`,
          root: 'g0',
          graphs: { g0: { id: 'g0', name: 'Compare', nodes, links, nets: {}, reroutes: {}, nextOrdinal: 12 } },
          view: {
            graphs: {
              g0: {
                nodes: Object.fromEntries(
                  Object.keys(nodes).map((id, i) => [
                    id,
                    { position: { x: id === 'compare' ? 140 : -1000, y: id === 'compare' ? 80 : 300 * i } },
                  ]),
                ),
              },
            },
          },
        } as never,
        'Compare',
      )
      if (diagnostics.length) throw Error(JSON.stringify(diagnostics))
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
      await app.queueSelection(app.activeTab()!, ['compare'])
    }, kind)
    const editor = page.locator('.node-editor-space-overlay[data-node-id="compare"][data-value-key="comparison"]')
    await expect(page.getByTestId('execution-row').first().locator('.execution-status')).toHaveText('Completed', {
      timeout: 30000,
    })
    const capture = async (name: string) => {
      await editor.screenshot({ path: info.outputPath(`${kind}-${name}.png`) })
    }
    const choose = async (label: string, text: string) => {
      await editor.getByRole('button', { name: new RegExp('^' + label) }).click()
      await page.getByRole('option', { name: text, exact: true }).click()
      await expect(editor).toContainText(text)
      await capture(text)
    }
    if (kind === 'audio') {
      const play = editor.getByRole('button', { name: 'Play audio' })
      await expect(play).toBeEnabled()
      const start = editor.getByRole('button', { name: /^Start/ })
      const row = (await start.boundingBox())!
      await start.hover()
      await page.mouse.down()
      await page.mouse.move(row.x + row.width / 2 + 20, row.y + row.height / 2)
      await page.mouse.up()
      await expect(start).toContainText('0.05')
      await expect(play).toBeEnabled()
      // Reopening the original window must still be able to decode both cached sides.
      await start.click()
      await editor.locator('.dinkster-canvas-side-link').click()
      await expect(start).toContainText('0.00')
      await expect(play).toBeEnabled()
      await play.click()
      await capture('A')
      await choose('Listen', 'B')
      await choose('Listen', 'A minus B')
      await expect(editor.getByRole('button', { name: 'Pause audio' })).toBeVisible()
    } else {
      await expect(editor.locator('canvas.node-image-compare')).toHaveAttribute('data-images', '2')
      await capture('wipe')
      if (kind === 'masks') for (const label of ['Overlap', 'A only', 'B only']) await choose('View', label)
      if (kind === 'overlay') await choose('View', 'Mask over image')
      if (kind === 'images') {
        const canvas = editor.locator('canvas.node-image-compare')
        const zoom = editor.getByRole('button', { name: /^Zoom/ })
        const divider = editor.getByRole('button', { name: /^wipe divider/ })
        const drag = async (where: Locator, from: number, dx: number) => {
          const box = (await where.boundingBox())!
          const x = Math.round(box.x + box.width * from), y = Math.round(box.y + box.height / 2)
          await page.mouse.move(x, y)
          await page.mouse.down()
          await page.mouse.move(x + dx, y, { steps: 4 })
          await page.mouse.up()
        }
        await drag(zoom, 0.5, 16)
        await expect(zoom).toContainText('200%')
        await drag(canvas, 0.5, 25)
        await expect(divider).toContainText('60')
        await drag(canvas, 0.2, 500)
        await expect(divider).toContainText('60')
        // Even at the far edge the left circle is still in the pane.
        expect(await canvas.evaluate((element) => {
          const c = element as HTMLCanvasElement
          return c.getContext('2d')!.getImageData(c.width / 3, c.height / 2, 1, 1).data[3]
        })).toBe(255)
        await canvas.dblclick()
        await expect(zoom).toContainText('100%')
        await choose('View', 'Side by side')
        await zoom.click()
        await expect(page.getByRole('textbox', { name: 'Zoom', exact: true })).toHaveValue('100')
        await expect(page.locator('.dinkster-canvas-field-unit')).toHaveText('%')
        await page.keyboard.press('ControlOrMeta+A')
        await page.keyboard.type('200')
        await page.keyboard.press('Enter')
        const marks = () => canvas.evaluate((element) => {
          const c = element as HTMLCanvasElement
          const row = c.getContext('2d')!.getImageData(0, c.height / 2, c.width, 1).data
          return [0, c.width / 2].map((start) => {
            for (let x = start; x < start + c.width / 2; x++) {
              if (row[x * 4] === 0 && row[x * 4 + 3] === 255) return x * c.getBoundingClientRect().width / c.width
            }
            throw Error('Missing picture marker')
          })
        })
        const before = await marks()
        await drag(canvas, 0.25, 20)
        expect(await marks()).toEqual(before.map((x) => x + 20))
        await capture('pan')
        await zoom.click()
        await editor.locator('.dinkster-canvas-side-link').click()
        await expect(zoom).toContainText('100')
        await choose('View', 'Blink')
      }
      if (kind === 'videos' || kind === 'reference') {
        const detail: string[] = []
        page.on('response', (response) => {
          const query = new URL(response.url()).searchParams
          if (response.headers()['x-dinkster-rendition'] === 'source-frame' && response.ok())
            detail.push(`${query.get('nodeId')}:${response.headers()['x-dinkster-frame-index']}`)
        })
        if (kind === 'videos') {
          const slider = editor.getByRole('slider')
          const box = (await slider.boundingBox())!
          await page.mouse.move(box.x + box.width / 5, box.y + box.height / 2)
          await page.mouse.down()
          await slider.dispatchEvent('pointercancel', { pointerId: 1 })
          await slider.evaluate((el) => el.releasePointerCapture(1))
          await page.mouse.move(1, 1)
          await page.mouse.up()
          await expect(slider).not.toHaveAttribute('aria-valuenow', '0')
          await expect(editor.locator('canvas.node-image-compare')).toHaveAttribute('aria-busy', 'false')
          expect(detail).toEqual([])
          const zoom = async (value: string) => {
            await editor.getByRole('button', { name: /^Zoom/ }).click()
            await page.keyboard.press('ControlOrMeta+A')
            await page.keyboard.type(value)
            await page.keyboard.press('Enter')
          }
          await zoom('250')
          await expect.poll(() => detail.sort()).toEqual(['av:0', 'bv:0'])
          await zoom('100')
          detail.length = 0
        }
        await editor.getByRole('button', { name: /^Time/ }).click()
        await page.keyboard.press('ControlOrMeta+A')
        await page.keyboard.type('0.53')
        await page.keyboard.press('Enter')
        const colors = () =>
          editor.locator('canvas.node-image-compare').evaluate((el) => {
            const canvas = el as HTMLCanvasElement
            return [0.25, 0.75].map((x) =>
              [...canvas.getContext('2d')!.getImageData(canvas.width * x, canvas.height / 2, 1, 1).data].slice(0, 3),
            )
          })
        await expect.poll(colors).toEqual([[255, 0, 0], kind === 'videos' ? [0, 255, 0] : [237, 170, 66]])
        await capture('time')
        if (kind === 'reference') {
          await expect.poll(() => detail).toEqual(['av:1'])
          await expect.poll(colors).toEqual([[255, 0, 0], [237, 170, 66]])
        }
        if (kind === 'videos') {
          await expect.poll(() => detail.sort()).toEqual(['av:1', 'bv:1'])
          const divider = editor.getByRole('button', { name: /^wipe divider/ })
          await divider.click()
          await page.keyboard.press('ControlOrMeta+A')
          await page.keyboard.type('71')
          await page.keyboard.press('Enter')
          const viewport = await page.evaluate(() => {
            const renderer = window.__dinksterTest!.renderer!
            const viewport = { ...renderer.getViewport() }
            renderer.setViewport({ ...viewport, x: -4000 })
            return viewport
          })
          await expect(editor).toBeHidden()
          await page.evaluate(view => window.__dinksterTest!.renderer!.setViewport(view), viewport)
          await expect(editor).toBeVisible()
          expect(await colors()).toEqual([[255, 0, 0], [0, 255, 0]])
          await expect(divider).toContainText('71')
          await expect(editor.getByRole('button', { name: /^Time/ })).toContainText('0.53')
          // Reverse arrival order with real decoded PNGs, not transport state assertions.
          const decoded = await page.evaluateHandle(() => {
            const original = HTMLImageElement.prototype.decode
            const state = { count: 0, restore: () => { HTMLImageElement.prototype.decode = original } }
            HTMLImageElement.prototype.decode = async function () {
              await original.call(this)
              state.count++
            }
            return state
          })
          let release!: () => void
          const held = new Promise<void>((resolve) => { release = resolve })
          const hold = async (route: import('@playwright/test').Route) => {
            const response = await route.fetch()
            if (new URL(route.request().url()).searchParams.get('nodeId') === 'av') await held
            await route.fulfill({ response })
          }
          await page.route(/\/api\/values\?.*rendition=frame/, hold)
          try {
            await editor.getByRole('button', { name: /^Time/ }).click()
            await page.keyboard.press('ControlOrMeta+A')
            await page.keyboard.type('0.1')
            await page.keyboard.press('Enter')
            await expect.poll(() => decoded.evaluate((state) => state.count)).toBeGreaterThan(0)
            await expect.poll(colors).toEqual([[255, 0, 0], [0, 255, 0]])
            await expect(editor.locator('canvas.node-image-compare')).toHaveAttribute('aria-busy', 'true')
            await capture('pending-pair')
            release()
            await expect.poll(colors).toEqual([[39, 122, 207], [237, 170, 66]])
            await expect(editor.locator('canvas.node-image-compare')).toHaveAttribute('aria-busy', 'false')
            await editor.getByRole('slider').press('End')
            await expect.poll(colors).toEqual([[255, 0, 0], [0, 255, 0]])
          } finally {
            release()
            await page.unroute(/\/api\/values\?.*rendition=frame/, hold)
            await decoded.evaluate((state) => state.restore())
            await decoded.dispose()
          }
          await editor.getByRole('button', { name: /^Time/ }).click()
          await page.keyboard.press('ControlOrMeta+A')
          await page.keyboard.type('0.53')
          await page.keyboard.press('Enter')
          await expect.poll(colors).toEqual([[255, 0, 0], [0, 255, 0]])
          await choose('View', 'Side by side')
          const requests: string[] = []
          const requested = (request: import('@playwright/test').Request) => {
            if (/\/api\/(values|assets)\b/.test(request.url())) requests.push(request.url())
          }
          page.on('request', requested)
          for (const resize of ['node', 'picture']) {
            const observed = await page.evaluateHandle(() => {
              const frames: number[][][] = []
              let stopped = false
              const sample = () => {
                if (stopped) return
                const canvas = document.querySelector<HTMLCanvasElement>('canvas.node-image-compare')!
                frames.push([0.25, 0.75].map(x => [...canvas.getContext('2d')!
                  .getImageData(canvas.width * x, canvas.height / 2, 1, 1).data]))
                requestAnimationFrame(sample)
              }
              requestAnimationFrame(sample)
              return { frames, stop: () => { stopped = true } }
            })
            const start = resize === 'picture'
              ? await editor.getByRole('separator').boundingBox()
              : await page.evaluate(() => {
                const renderer = window.__dinksterTest!.renderer!
                const node = renderer.getScene().nodes.find(node => node.id === 'compare')!
                const viewport = renderer.getViewport()
                const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
                return { x: rect.left + (node.x + node.layout.width) * viewport.scale + viewport.x - 2,
                  y: rect.top + (node.y + node.layout.height) * viewport.scale + viewport.y - 2, width: 0, height: 0 }
              })
            await page.mouse.move(start!.x + start!.width / 2, start!.y + start!.height / 2)
            await page.mouse.down()
            await page.mouse.move(start!.x + start!.width / 2 + (resize === 'node' ? 80 : 0),
              start!.y + start!.height / 2 + 30, { steps: 4 })
            await page.mouse.up()
            await page.evaluate(async () => {
              await window.__dinksterTest!.app.settleWorkflow(window.__dinksterTest!.app.activeTab()!)
              for (let frame = 0; frame < 12; frame++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
            })
            const frames = await observed.evaluate(({ frames, stop }) => { stop(); return frames })
            await observed.dispose()
            expect(frames.length).toBeGreaterThan(0)
            expect(frames.every(frame => JSON.stringify(frame) === JSON.stringify([[255, 0, 0, 255], [0, 255, 0, 255]]))).toBe(true)
            await expect(editor.getByRole('button', { name: /^Time/ })).toContainText('0.53')
            await capture(`side-by-side-${resize}-resize`)
          }
          page.off('request', requested)
          expect(requests).toEqual([])
        }
        // Moving the node changes the document revision, not the incoming videos.
        await page.evaluate(async () => {
          const app = window.__dinksterTest!.app
          await app.dispatchTo(app.activeTab()!, { command: 'node.move', params: {
            graphId: 'g0', positions: { compare: { x: 160, y: 80 } },
          } })
        })
        await choose('Align by', 'Frame index')
        await expect.poll(colors).toEqual([
          [39, 122, 207],
          [237, 170, 66],
        ])
      }
    }
    expect(
      await page.evaluate(() => window.__dinksterTest!.app.executionsForTab(window.__dinksterTest!.app.activeTab()!).length),
    ).toBe(1)
  })
