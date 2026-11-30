import { join } from 'node:path'
import { expect, mockProjectPacks, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

for (const lossCount of [1, 5])
  test(`Replace previews ${lossCount} losses, keeps compatible wires, cancels unchanged, and undoes once`, async ({ page }) => {
    await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'isolated replacement test' }))
    await page.route('/api/nodes*', (route) =>
      route.fulfill({
        json: {
          schemaVersion: 1,
          epoch: 1,
          dinkster: { version: 'replacement-test', schemaWire: 2 },
          nodes: {},
        },
      }),
    )
    await mockProjectPacks(page)
    await page.goto('/')
    await waitForWorkspaceReady(page)
    await page.evaluate(async (lossCount) => {
      const app = window.__dinksterTest!.app
      const input = (id: string) => ({ kind: 'input', id, type: { kind: 'concrete', name: 'IMAGE' }, optional: false })
      const output = { kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' } }
      const extraInputs = Array.from({ length: lossCount - 1 }, (_, index) => input(`extra${index + 1}`))
      app.registerSchemas(
        [
          { type: 'ReplaceSource', displayName: 'Load Detail', body: [output] },
          { type: 'ReplaceOld', displayName: 'Original image', body: [input('image'), input('detail'), ...extraInputs, output] },
          { type: 'ReplaceLossless', displayName: 'Keep every wire', body: [input('image'), input('detail'), ...extraInputs, output] },
          { type: 'ReplaceLossy', displayName: 'Image transform', body: [input('image'), output] },
          { type: 'ReplaceSink', displayName: 'Save image', body: [input('image')] },
        ].map((schema) => ({ ...schema, category: 'Image', description: 'Process an image in place.', source: 'v3', isOutputNode: false })),
      )
      const diagnostics = await app.openDocument(
        {
          format: 'dinkster-workflow',
          formatVersion: 1,
          lineage: 'replace-selection-browser',
          root: 'g0',
          graphs: {
            g0: {
              id: 'g0',
              name: 'Replace',
              nextOrdinal: 100,
              nodes: Object.fromEntries(
                [
                  ['source', 'ReplaceSource'],
                  ['old', 'ReplaceOld'],
                  ['sink', 'ReplaceSink'],
                ].map(([id, type]) => [id, { id, type, values: { saved: 'original value' } }]),
              ),
              links: {
                image: { id: 'image', from: { node: 'source', port: 'image' }, to: { node: 'old', port: 'image' } },
                detail: { id: 'detail', from: { node: 'source', port: 'image' }, to: { node: 'old', port: 'detail' } },
                ...Object.fromEntries(
                  extraInputs.map((input) => [
                    input.id,
                    {
                      id: input.id,
                      from: { node: 'source', port: 'image' },
                      to: { node: 'old', port: input.id },
                    },
                  ]),
                ),
                result: { id: 'result', from: { node: 'old', port: 'image' }, to: { node: 'sink', port: 'image' } },
              },
              nets: {},
              reroutes: {},
            },
          },
          view: {
            graphs: {
              g0: {
                nodes: {
                  source: { position: { x: 40, y: 100 } },
                  old: { position: { x: 420, y: 180 } },
                  sink: { position: { x: 800, y: 100 } },
                },
              },
            },
          },
        },
        'Replace a node',
      )
      if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
    }, lossCount)
    const capture = async (name: string) => {
      const directory = process.env['DINKSTER_REPLACEMENT_PROOF_DIR']
      if (directory !== undefined) await page.screenshot({ path: join(directory, `${lossCount}-${name}.png`), animations: 'disabled' })
    }
    const open = async () => {
      await expect
        .poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'old')))
        .toBe(true)
      const point = await page.evaluate(() => {
        const bridge = window.__dinksterTest!
        bridge.controller!.setSelection(['old'])
        const renderer = bridge.renderer!
        const node = renderer.getScene().nodes.find((node) => node.id === 'old')!
        const viewport = renderer.getViewport()
        const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
        return { x: rect.left + (node.x + 80) * viewport.scale + viewport.x, y: rect.top + (node.y + 16) * viewport.scale + viewport.y }
      })
      await page.mouse.click(point.x, point.y, { button: 'right' })
      await expect(page.getByRole('menuitem', { name: 'Replace', exact: true })).toBeVisible()
      await capture('replace-action-dark')
      await page.getByRole('menuitem', { name: 'Replace', exact: true }).click()
      await expect(page.getByRole('dialog', { name: 'Replace', exact: true })).toBeVisible()
    }
    await open()
    const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
    await expect(page.getByTestId('node-palette').getByRole('button', { name: 'Remove Takes IMAGE' })).toBeVisible()
    await expect(page.getByTestId('node-palette').getByRole('button', { name: 'Remove Gives IMAGE' })).toBeVisible()
    await capture('replace-presets-dark')
    await page.keyboard.press('Escape')
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)).toEqual(before)
    expect(await page.evaluate(() => [...window.__dinksterTest!.controller!.getSelection()])).toEqual(['old'])
    await open()
    await page.getByTestId('palette-search').fill('Image transform')
    const row = page.locator('[data-key="entry:ReplaceLossy"]')
    await expect(row).toContainText(`loses ${lossCount} ${lossCount === 1 ? 'wire' : 'wires'}`)
    await expect(page.getByTestId('search-preview')).toContainText('detail from Load Detail')
    if (lossCount > 4) await expect(page.getByTestId('search-preview')).toContainText('and 2 more')
    await capture('replace-loss-preview-dark')
    await page.getByTestId('palette-search').press('Enter')
    await expect(page.getByTestId('node-palette')).not.toBeVisible()
    const toast = page.locator('.dinkster-toast-message').filter({ hasText: `${lossCount} ${lossCount === 1 ? 'wire' : 'wires'} removed` })
    await expect(toast).toBeVisible()
    const after = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!)
    expect(after.nodes.old).toBeUndefined()
    const inserted = Object.values(after.nodes).find((node) => node.type === 'ReplaceLossy')!
    expect(inserted).toBeDefined()
    expect(Object.keys(after.nodes)).toHaveLength(3)
    expect(after.links.image!.to).toEqual({ node: inserted.id, port: 'image' })
    expect(after.links.result!.from).toEqual({ node: inserted.id, port: 'image' })
    expect(after.links.detail).toBeUndefined()
    expect(Object.keys(after.links)).toHaveLength(2)
    expect(await page.evaluate(() => [...window.__dinksterTest!.controller!.getSelection()])).toEqual([inserted.id])
    await capture('replace-toast-dark')
    await toast.getByRole('button', { name: 'Undo', exact: true }).click()
    const restored = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
    expect(restored.graphs.g0!.nodes).toEqual(before.graphs.g0!.nodes)
    expect(restored.graphs.g0!.links).toEqual(before.graphs.g0!.links)
  })
