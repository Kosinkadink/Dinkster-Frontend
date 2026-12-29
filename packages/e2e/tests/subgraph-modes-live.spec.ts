import { readFileSync } from 'node:fs'
import { expect, nativeTest as test, waitForWorkspaceReady, type Page } from './fixtures.js'

const clip = readFileSync(new URL('../fixtures/media-overlay/visible-2s.webm', import.meta.url))
type Mode = 'in place' | 'own tab' | 'collapsed'

// One Crop two subgraphs deep, in a subgraph used twice: a still reaches the
// first use and a video the second, and each use chooses its own kind.
async function openCrops(page: Page, mode: Mode, video: unknown): Promise<void> {
  await page.evaluate(async ({ mode, video }) => {
    const canvas = document.createElement('canvas')
    canvas.width = 800; canvas.height = 600
    const context = canvas.getContext('2d')!
    context.fillStyle = '#2a5d8f'; context.fillRect(0, 0, 800, 600)
    const bytes = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)))
    const response = await fetch('/api/assets?scope=local&mount=output&name=subgraph-modes.png', {
      method: 'POST', headers: { 'Content-Type': 'image/png' }, body: bytes,
    })
    if (!response.ok) throw new Error(await response.text())
    const { asset: image } = await response.json()
    const open = mode === 'in place' ? { frame: { open: true } } : {}
    const wall = (node: string) => ({ body: [
      { kind: 'input', id: 'picture', binds: { kind: 'construct', node, port: node === 'crop' ? 'input' : 'picture' } },
      { kind: 'output', id: 'result', binds: { kind: 'port', node, port: node === 'crop' ? 'result_kind.result' : 'result' } },
    ] })
    const app = window.__dinksterTest!.app
    const diagnostics = await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: `subgraph-modes-${mode}`, root: 'g0',
      graphs: {
        g0: { id: 'g0', name: 'Root', nextOrdinal: 9, nets: {}, reroutes: {}, nodes: {
          img: { id: 'img', type: 'dinkster.image.load_image', values: { image } },
          vid: { id: 'vid', type: 'dinkster.video.load_video', values: { file: video } },
          useA: { id: 'useA', type: '#outer', values: {}, dynamic: { picture: { selected: 'image' } } },
          useB: { id: 'useB', type: '#outer', values: {}, dynamic: { picture: { selected: 'video' } } },
          showA: { id: 'showA', type: 'dinkster.utilities.preview', values: {} },
          showB: { id: 'showB', type: 'dinkster.utilities.preview', values: {} },
        }, links: {
          a: { id: 'a', from: { node: 'img', port: 'images' }, to: { node: 'useA', port: 'picture' } },
          b: { id: 'b', from: { node: 'vid', port: 'video' }, to: { node: 'useB', port: 'picture' } },
          c: { id: 'c', from: { node: 'useA', port: 'result' }, to: { node: 'showA', port: 'input' } },
          d: { id: 'd', from: { node: 'useB', port: 'result' }, to: { node: 'showB', port: 'input' } },
        } },
        outer: { id: 'outer', name: 'Outer', nextOrdinal: 2, nets: {}, reroutes: {}, links: {},
          nodes: { inner: { id: 'inner', type: '#body', values: {} } }, boundary: wall('inner') },
        body: { id: 'body', name: 'Crop tools', nextOrdinal: 2, nets: {}, reroutes: {}, links: {}, nodes: {
          crop: { id: 'crop', type: 'dinkster.image.crop', values: {
            'set_by.unit': 'pixels', 'set_by.left': 200, 'set_by.top': 0, 'set_by.right': 0, 'set_by.bottom': 0, multiple_of: 2,
          }, dynamic: { set_by: { selected: 'edges' } } },
        }, boundary: wall('crop') },
      },
      view: { graphs: {
        g0: { nodes: {
          img: { position: { x: 0, y: 0 } }, vid: { position: { x: 0, y: 500 } },
          useA: { position: { x: 420, y: 0 }, ...open }, useB: { position: { x: 420, y: 900 }, ...open },
          showA: { position: { x: 1700, y: 0 }, size: { width: 400, height: 400 } },
          showB: { position: { x: 1700, y: 900 }, size: { width: 400, height: 400 } },
        } },
        outer: { nodes: { inner: { position: { x: 300, y: 0 }, ...open } } },
        body: { nodes: { crop: { position: { x: 300, y: 0 }, size: { width: 500, height: 760 }, previewFolded: false } } },
      } },
    } as never, `Subgraph ${mode}`)
    if (diagnostics.length) throw new Error(JSON.stringify(diagnostics))
    const tab = app.activeTab()!
    if (mode === 'own tab') {
      tab.graphStack.set(['g0', 'outer', 'body'])
      tab.instancePath.set(['useB', 'inner'])
    }
    await app.settleWorkflow(tab)
    window.__dinksterTest!.renderer!.fitToScene()
  }, { mode, video })
}

const previews = (page: Page) => page.evaluate(() => {
  const renderer = window.__dinksterTest!.renderer!
  const shown = renderer.getNodePreviews()
  return Object.fromEntries(renderer.getScene().nodes.flatMap((node) => {
    const preview = shown[node.id]
    // A Crop is named by the use it is drawn in; one drawn on its own is in its tab.
    const name = node.node.type === 'dinkster.image.crop' ? `crop in ${node.source?.instancePath.join('/') ?? 'tab'}` : node.id
    // A collapsed subgraph node shows the picture its body will make.
    const shows = ['dinkster.image.crop', 'dinkster.utilities.preview'].includes(node.node.type) ||
      node.node.type === '#outer' && node.frame === undefined
    return preview === undefined || !shows ? [] : [[name, `${preview.state} ${preview.width}x${preview.height}`]]
  }))
})

test('a Crop two subgraphs deep shows the same picture and editor open in place, in its own tab and collapsed', async ({ page }) => {
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page)
  const uploaded = await page.request.post('/api/assets/media?scope=local&kind=media%2Fvideo&mount=output&name=subgraph-modes.webm', {
    headers: { 'Content-Type': 'video/webm' }, data: clip,
  })
  expect(uploaded.ok(), await uploaded.text()).toBe(true)
  const { asset: video } = await uploaded.json()
  const still = 'estimate 600x600', moving = 'estimate 120x180'
  const editors = page.locator('.node-editor-space-overlay')

  await openCrops(page, 'in place', video)
  await expect.poll(() => previews(page)).toEqual({
    'crop in useA/inner': still, 'crop in useB/inner': moving, showA: still, showB: moving,
  })
  await expect(editors.filter({ hasText: 'keeps 600 x 600' })).toHaveCount(1)
  await expect(editors.filter({ hasText: 'keeps 120 x 180' })).toHaveCount(1)
  // Dragging the open Crop's left edge writes the Crop inside the subgraph.
  const edge = editors.filter({ hasText: 'keeps 600 x 600' }).locator('.dinkster-crop-handle[data-edge="w"]')
  const box = (await edge.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.body!.nodes.crop!.values['set_by.left'])).toBeGreaterThan(200)

  await openCrops(page, 'own tab', video)
  await expect.poll(() => previews(page)).toEqual({ 'crop in tab': moving })
  await expect(editors.filter({ hasText: 'keeps 120 x 180' })).toHaveCount(1)

  await openCrops(page, 'collapsed', video)
  await expect.poll(() => previews(page)).toEqual({ useA: still, useB: moving, showA: still, showB: moving })
})
