import { join } from 'node:path'
import { expect, mockProjectPacks, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

for (const survivors of ['some', 'none', 'list', 'unstable'] as const)
  test(`Replace rematches a remote choice or refuses atomically: ${survivors}`, async ({ page }) => {
    await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'isolated replacement test' }))
    await page.route('/api/nodes*', (route) => route.fulfill({ json: {
      schemaVersion: 1, epoch: 1, dinkster: { version: 'replacement-test', schemaWire: 2 }, nodes: {},
    } }))
    await mockProjectPacks(page)
    await page.goto('/')
    await waitForWorkspaceReady(page)
    await page.evaluate(async (survivors) => {
      const app = window.__dinksterTest!.app
      const input = (id: string, name: string) => ({ kind: 'input', id, type: { kind: 'concrete', name }, optional: false })
      const output = (id: string, name: string) => ({ kind: 'output', id, type: { kind: 'concrete', name } })
      app.registerSchemas([
        { type: 'Trigger', displayName: 'Choice trigger', body: [output('trigger', 'BOOLEAN')] },
        { type: 'Replacement', displayName: 'Disconnect trigger', body: [] },
        { type: 'Save', displayName: 'Save image', body: [
          { ...input('image', 'IMAGE'), acceptsList: survivors === 'list' },
          ...(survivors === 'unstable' ? [output('out', 'IMAGE')] : []),
        ] },
        { type: 'Remote', displayName: 'Choice images', body: [input('trigger', 'BOOLEAN'), {
          kind: 'choice', id: 'mode', required: true, shared: [], leader: survivors === 'unstable' ?
            '"on" if linked(trigger) or not linked(mode.main) else "off"' : '"on" if linked(trigger) else "off"', options: [
            { key: 'on', rows: survivors === 'unstable' ? [input('main', 'IMAGE')] : [output('main', 'IMAGE'), output('detail', 'IMAGE')] },
            { key: 'off', rows: survivors === 'unstable' ? [input('detail', 'IMAGE')] : survivors === 'some' ? [output('main', 'IMAGE')] :
              survivors === 'list' ? [{ ...output('main', 'IMAGE'), type: { kind: 'list', element: { kind: 'concrete', name: 'IMAGE' } } }] :
              [output('latent', 'LATENT')] },
          ],
        }] },
      ].map((schema) => ({ ...schema, category: 'Image', source: 'v3', isOutputNode: false })))
      const diagnostics = await app.openDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: 'remote-choice-replacement', root: 'g0',
        graphs: { g0: { id: 'g0', name: 'Remote choice replacement', nextOrdinal: 100, nets: {}, reroutes: {},
          nodes: Object.fromEntries([['old', 'Trigger'], ['remote', 'Remote'], ['main', 'Save'], ['detail', 'Save']]
            .map(([id, type]) => [id!, { id, type, values: {} }])),
          links: Object.fromEntries([
            { id: 'trigger', from: { node: 'old', port: 'trigger' }, to: { node: 'remote', port: 'trigger' } },
            ...(survivors === 'unstable' ? [
              { id: 'mainWire', from: { node: 'main', port: 'out' }, to: { node: 'remote', port: 'mode.main' } },
            ] : [
              { id: 'mainWire', from: { node: 'remote', port: 'mode.main' }, to: { node: 'main', port: 'image' } },
              { id: 'detailWire', from: { node: 'remote', port: 'mode.detail' }, to: { node: 'detail', port: 'image' } },
            ]),
          ].map((link) => [link.id, link])),
        } },
        view: { graphs: { g0: { nodes: {
          old: { position: { x: 60, y: 150 } }, remote: { position: { x: 380, y: 150 } },
          main: { position: { x: 760, y: 80 } }, detail: { position: { x: 760, y: 380 } },
        } } } },
      }, 'Remote choice replacement')
      if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
    }, survivors)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'old'))).toBe(true)
    const capture = async (state: string) => {
      const directory = process.env['DINKSTER_REPLACEMENT_PROOF_DIR']
      if (directory !== undefined) await page.screenshot({ path: join(directory, `remote-${survivors}-${state}-dark.png`), animations: 'disabled' })
    }
    const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
    const point = await page.evaluate(() => {
      const bridge = window.__dinksterTest!
      bridge.controller!.setSelection(['old'])
      const renderer = bridge.renderer!
      const node = renderer.getScene().nodes.find((node) => node.id === 'old')!
      const viewport = renderer.getViewport()
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: rect.left + (node.x + 80) * viewport.scale + viewport.x, y: rect.top + (node.y + 16) * viewport.scale + viewport.y }
    })
    await capture('before')
    await page.mouse.click(point.x, point.y, { button: 'right' })
    await page.getByRole('menuitem', { name: 'Replace...', exact: true }).click()
    await page.getByRole('button', { name: 'Remove Output: BOOLEAN' }).click()
    await page.getByTestId('palette-search').fill('Disconnect trigger')
    const row = page.locator('[data-key="entry:Replacement"]')
    const losses = survivors === 'none' ? 3 : 2
    if (survivors !== 'unstable') {
      await expect(row).toContainText(`loses ${losses} wires`)
      await expect(page.getByTestId('search-preview')).toContainText('Loses')
    }
    await capture('preview')
    await row.click()
    await expect(page.getByTestId('node-palette')).not.toBeVisible()
    if (survivors === 'unstable') {
      const refusal = page.getByTestId('gesture-refusal-toast')
      await expect(refusal).toContainText('their inputs and outputs would keep changing')
      const bounds = await refusal.boundingBox()
      expect(Math.abs(bounds!.x - point.x)).toBeLessThan(400)
      expect(Math.abs(bounds!.y - point.y)).toBeLessThan(150)
      expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)).toEqual(before)
      expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.canUndo)).toBe(false)
      await capture('refused')
      return
    }
    await expect(page.locator('.dinkster-toast-message:not([data-leaving]):not([aria-hidden="true"])').filter({ hasText: `${losses} wires removed` })).toBeVisible()
    const after = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!)
    expect(after.links.trigger).toBeUndefined()
    expect(after.links.detailWire).toBeUndefined()
    expect(after.links.mainWire !== undefined).toBe(survivors !== 'none')
    await capture('after')
    await page.keyboard.press('ControlOrMeta+z')
    const restored = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!)
    expect(restored.nodes).toEqual(before.graphs.g0!.nodes)
    expect(restored.links).toEqual(before.graphs.g0!.links)
    expect(restored.nets).toEqual(before.graphs.g0!.nets)
    expect(restored.reroutes).toEqual(before.graphs.g0!.reroutes)
  })

for (const [lossCount, mode] of [
  [0, 'node'],
  [1, 'node'],
  [5, 'node'],
  [0, 'selection'],
  [0, 'unwired'],
] as const)
  test(`Replace ${mode} previews ${lossCount} losses, keeps compatible wires, cancels unchanged, and undoes once`, async ({ page }) => {
    await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'isolated replacement test' }))
    await page.route('/api/nodes*', (route) =>
      route.fulfill({ json: { schemaVersion: 1, epoch: 1, dinkster: { version: 'replacement-test', schemaWire: 2 }, nodes: {} } }),
    )
    await mockProjectPacks(page)
    await page.goto('/')
    await waitForWorkspaceReady(page)
    await page.evaluate(
      async ({ lossCount, mode }) => {
        const app = window.__dinksterTest!.app
        const input = (id: string) => ({ kind: 'input', id, type: { kind: 'concrete', name: 'IMAGE' }, optional: false })
        const output = { kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' } }
        const extraInputs = Array.from({ length: Math.max(0, lossCount - 1) }, (_, index) => input(`extra${index + 1}`))
        const constructs =
          lossCount === 0 && mode !== 'unwired'
            ? [
                {
                  kind: 'group',
                  id: 'images',
                  value: input('image'),
                  keys: { kind: 'numbered', prefix: 'image', start: 0, pad: 0 },
                  grows: 'button',
                  minMembers: 0,
                },
              ]
            : []
        app.registerSchemas(
          [
            { type: 'ReplaceSource', displayName: 'Load Detail', body: [output] },
            {
              type: 'ReplaceOld',
              displayName: 'Original image',
              body: [
                input('image'),
                input('detail'),
                ...extraInputs,
                output,
                ...(lossCount === 1 ? [{ ...output, id: 'detail' }] : []),
                ...constructs,
              ],
            },
            {
              type: 'ReplaceLossless',
              displayName: 'Keep every wire',
              body: [
                input('image'),
                ...(lossCount === 0 && mode === 'node'
                  ? [
                      {
                        kind: 'choice',
                        id: 'mode',
                        required: true,
                        shared: [],
                        leader: '"wired" if linked(image) else "plain"',
                        options: [
                          { key: 'plain', rows: [input('before')] },
                          { key: 'wired', rows: [input('after')] },
                        ],
                      },
                    ]
                  : [input('detail')]),
                ...extraInputs,
                output,
                ...constructs.map((row) => ({ ...row, id: 'pictures', displayName: 'Replacement pictures' })),
              ],
            },
            { type: 'ReplaceLossy', displayName: 'Image transform', body: [input('image'), output] },
            { type: 'ReplaceSink', displayName: 'Save image', body: [input('image'), ...(lossCount === 1 ? [input('detail')] : [])] },
            { type: 'ReplaceCopySink', displayName: 'Save copy', body: [input('image')] },
          ].map((schema) => ({
            ...schema,
            category: 'Image',
            description: 'Process an image in place.',
            source: 'v3',
            isOutputNode: false,
          })),
        )
        if (lossCount === 0 && mode === 'node') app.disableWorkspaceAuthority(true)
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
                    ...(mode === 'selection' ? [['second', 'ReplaceOld']] : []),
                    ['sink', 'ReplaceSink'],
                    ...(lossCount === 1 ? [['copy', 'ReplaceCopySink']] : []),
                  ].map(([id, type]) => [
                    id,
                    {
                      id,
                      type,
                      values: { saved: 'original value' },
                      ...(constructs.length > 0 && id === 'old' ? { dynamic: { images: { members: ['image7'], seq: 8 } } } : {}),
                    },
                  ]),
                ),
                links:
                  mode === 'unwired'
                    ? {}
                    : {
                        image: { id: 'image', from: { node: 'source', port: 'image' }, to: { node: 'old', port: 'image' } },
                        detail: {
                          id: 'detail',
                          from:
                            lossCount === 1
                              ? { node: 'old', port: 'detail' }
                              : lossCount === 5
                                ? { reroute: 'detail-tail' }
                                : { node: 'source', port: 'image' },
                          to:
                            lossCount === 1
                              ? { reroute: 'detail-head' }
                              : { node: mode === 'selection' ? 'second' : 'old', port: 'detail' },
                        },
                        ...(lossCount === 1
                          ? {
                              detailMiddle: { id: 'detailMiddle', from: { reroute: 'detail-head' }, to: { reroute: 'detail-tail' } },
                              detailSink: { id: 'detailSink', from: { reroute: 'detail-tail' }, to: { node: 'sink', port: 'detail' } },
                              detailCopy: { id: 'detailCopy', from: { reroute: 'detail-tail' }, to: { node: 'copy', port: 'image' } },
                            }
                          : {}),
                        ...(lossCount === 5
                          ? {
                              detailHead: { id: 'detailHead', from: { node: 'source', port: 'image' }, to: { reroute: 'detail-head' } },
                              detailMiddle: { id: 'detailMiddle', from: { reroute: 'detail-head' }, to: { reroute: 'detail-tail' } },
                            }
                          : {}),
                        ...(mode === 'selection'
                          ? { internal: { id: 'internal', from: { node: 'old', port: 'image' }, to: { node: 'second', port: 'image' } } }
                          : {}),
                        ...Object.fromEntries(
                          extraInputs.map((input) => [
                            input.id,
                            { id: input.id, from: { node: 'source', port: 'image' }, to: { node: 'old', port: input.id } },
                          ]),
                        ),
                        result: {
                          id: 'result',
                          from: { node: mode === 'selection' ? 'second' : 'old', port: 'image' },
                          to: { node: 'sink', port: 'image' },
                        },
                      },
                nets: {},
                reroutes: lossCount > 0 ? { 'detail-head': { id: 'detail-head' }, 'detail-tail': { id: 'detail-tail' } } : {},
                ...(constructs.length > 0
                  ? {
                      boundary: {
                        body: [{ kind: 'input', id: 'publicImages', binds: { kind: 'construct', node: 'old', port: 'images' } }],
                      },
                    }
                  : {}),
              },
            },
            view: {
              graphs: {
                g0: {
                  nodes: {
                    source: { position: { x: 40, y: 100 } },
                    old: { position: { x: 420, y: 180 } },
                    ...(mode === 'selection' ? { second: { position: { x: 600, y: 300 } } } : {}),
                    sink: { position: { x: 800, y: 100 } },
                    ...(lossCount === 1 ? { copy: { position: { x: 800, y: 420 } } } : {}),
                  },
                  ...(lossCount === 1
                    ? { reroutes: { 'detail-head': { position: { x: 700, y: 300 } }, 'detail-tail': { position: { x: 740, y: 350 } } } }
                    : {}),
                },
              },
            },
          },
          'Replace a node',
        )
        if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
      },
      { lossCount, mode },
    )
    const capture = async (name: string) => {
      const directory = process.env['DINKSTER_REPLACEMENT_PROOF_DIR']
      if (directory !== undefined)
        await page.screenshot({ path: join(directory, `${mode}-${lossCount}-${name}.png`), animations: 'disabled' })
    }
    const open = async () => {
      await expect
        .poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === 'old')))
        .toBe(true)
      const point = await page.evaluate((mode) => {
        const bridge = window.__dinksterTest!
        bridge.controller!.setSelection(mode === 'selection' ? ['old', 'second'] : ['old'])
        const renderer = bridge.renderer!
        const node = renderer.getScene().nodes.find((node) => node.id === 'old')!
        const viewport = renderer.getViewport()
        const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
        return { x: rect.left + (node.x + 80) * viewport.scale + viewport.x, y: rect.top + (node.y + 16) * viewport.scale + viewport.y }
      }, mode)
      await capture('replace-before-dark')
      await page.mouse.click(point.x, point.y, { button: 'right' })
      await expect(page.getByRole('menuitem', { name: 'Replace...', exact: true })).toBeVisible()
      await capture('replace-action-dark')
      await page.getByRole('menuitem', { name: 'Replace...', exact: true }).click()
      await expect(page.getByRole('dialog', { name: 'Replace', exact: true })).toBeVisible()
      await expect(page.getByTestId('palette-search')).toHaveAttribute(
        'placeholder',
        mode === 'selection' ? 'Replace 2 nodes with...' : 'Replace with...',
      )
    }
    await open()
    const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
    if (mode === 'unwired') {
      await expect(page.getByTestId('node-palette').getByRole('button', { name: /^Remove Input:/ })).toHaveCount(0)
      await expect(page.getByTestId('node-palette').getByRole('button', { name: /^Remove Output:/ })).toHaveCount(0)
    } else {
      await expect(page.getByTestId('node-palette').getByRole('button', { name: 'Remove Input: IMAGE' })).toBeVisible()
      await expect(page.getByTestId('node-palette').getByRole('button', { name: 'Remove Output: IMAGE' })).toBeVisible()
    }
    await capture('replace-presets-dark')
    await page.keyboard.press('Escape')
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)).toEqual(before)
    expect(await page.evaluate(() => [...window.__dinksterTest!.controller!.getSelection()])).toEqual(
      mode === 'selection' ? ['old', 'second'] : ['old'],
    )
    await open()
    if (lossCount === 0) {
      await page.mouse.click(5, 5)
      await expect(page.getByTestId('node-palette')).not.toBeVisible()
      expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)).toEqual(before)
      expect(await page.evaluate(() => [...window.__dinksterTest!.controller!.getSelection()])).toEqual(
        mode === 'selection' ? ['old', 'second'] : ['old'],
      )
      await open()
    }
    const targetType = lossCount === 0 ? 'ReplaceLossless' : 'ReplaceLossy'
    await page.getByTestId('palette-search').fill(lossCount === 0 ? 'Keep every wire' : 'Image transform')
    const row = page.locator(`[data-key="entry:${targetType}"]`)
    if (lossCount === 0 && mode === 'node') {
      await page.evaluate(async () => {
        await window.__dinksterTest!.app.enableWorkspaceAuthority()
      })
      await expect.poll(() => page.evaluate(() => 'status' in window.__dinksterTest!.app.activeTab()!.store)).toBe(true)
    }
    if (lossCount > 0) {
      await expect(row).toContainText(`loses ${lossCount} ${lossCount === 1 ? 'wire' : 'wires'}`)
      await expect(page.getByTestId('search-preview')).toContainText(
        lossCount === 1 ? 'detail to Save image, Save copy' : 'detail from Load Detail',
      )
      if (lossCount > 4) await expect(page.getByTestId('search-preview')).toContainText('and 2 more')
    } else await expect(row).not.toContainText('loses')
    await capture('replace-loss-preview-dark')
    if (lossCount === 0) await row.click()
    else await page.getByTestId('palette-search').press('Enter')
    await expect(page.getByTestId('node-palette')).not.toBeVisible()
    const toast = page
      .locator('.dinkster-toast-message:not([data-leaving]):not([aria-hidden="true"])')
      .filter({ hasText: `${lossCount} ${lossCount === 1 ? 'wire' : 'wires'} removed` })
    if (lossCount > 0) await expect(toast).toBeVisible()
    else await expect(page.locator('.dinkster-toast-message').filter({ hasText: /wires? removed/ })).toHaveCount(0)
    const after = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!)
    expect(after.nodes.old).toBeUndefined()
    expect(after.nodes.second).toBeUndefined()
    const inserted = Object.values(after.nodes).find((node) => node.type === targetType)!
    expect(inserted).toBeDefined()
    expect(Object.keys(after.nodes)).toHaveLength(lossCount === 1 ? 4 : 3)
    if (mode !== 'unwired') {
      expect(after.links.image!.to).toEqual({ node: inserted.id, port: 'image' })
      expect(after.links.result!.from).toEqual({ node: inserted.id, port: 'image' })
    }
    if (lossCount > 0) expect(after.links.detail).toBeUndefined()
    else if (mode !== 'unwired') {
      expect(after.links.detail!.to).toEqual({ node: inserted.id, port: mode === 'node' ? 'mode.after' : 'detail' })
      expect(after.boundary!.body).toEqual([
        { kind: 'input', id: 'publicImages', binds: { kind: 'construct', node: inserted.id, port: 'pictures' } },
      ])
      expect(inserted.dynamic!.pictures).toEqual({ members: ['image7'], seq: 8 })
      expect(inserted.values).not.toHaveProperty('saved')
    }
    expect(Object.keys(after.links)).toHaveLength(mode === 'unwired' ? 0 : lossCount === 0 ? 3 : lossCount === 5 ? 4 : 5)
    expect(await page.evaluate(() => [...window.__dinksterTest!.controller!.getSelection()])).toEqual([inserted.id])
    await capture('replace-toast-dark')
    if (lossCount > 0) await toast.getByRole('button', { name: 'Undo', exact: true }).click()
    else await page.keyboard.press('Control+z')
    const restored = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
    expect(restored.graphs.g0!.nodes).toEqual(before.graphs.g0!.nodes)
    expect(restored.graphs.g0!.links).toEqual(before.graphs.g0!.links)
    expect(restored.graphs.g0!.boundary).toEqual(before.graphs.g0!.boundary)
    if (mode === 'unwired') {
      await page.evaluate(() => window.__dinksterTest!.app.disableWorkspaceAuthority(true))
      await open()
      await page.getByTestId('palette-search').fill('Keep every wire')
      await page.evaluate(async () => {
        await window.__dinksterTest!.app.enableWorkspaceAuthority()
      })
      await expect.poll(() => page.evaluate(() => 'status' in window.__dinksterTest!.app.activeTab()!.store)).toBe(true)
      const changed = await page.evaluate(() => {
        const store = window.__dinksterTest!.app.activeTab()!.store
        const outcome = store.dispatch({
          command: 'node.setTitle',
          params: { graphId: 'g0', nodeId: 'old', title: 'Changed while searching' },
        })
        if (!outcome.ok) throw new Error(JSON.stringify(outcome.diagnostics))
        return store.doc
      })
      await page.getByTestId('palette-search').press('Enter')
      await expect(page.getByTestId('node-palette')).not.toBeVisible()
      expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)).toEqual(changed)
      expect(await page.evaluate(() => [...window.__dinksterTest!.controller!.getSelection()])).toEqual(['old'])
      await open()
      await page.getByTestId('palette-search').fill('Original image')
      await page.locator('[data-key="entry:ReplaceOld"]').click()
      const reset = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!)
      expect(reset.nodes.old).toBeUndefined()
      expect(Object.values(reset.nodes).find((node) => node.type === 'ReplaceOld')!.values).not.toHaveProperty('saved')
      await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
      for (const selection of [[], ['source']]) {
        await open()
        await page.getByTestId('palette-search').fill('Keep every wire')
        await page.evaluate(() => {
          const app = window.__dinksterTest!.app
          const dispatch = app.dispatchEditTo.bind(app)
          app.dispatchEditTo = (...args) => {
            app.dispatchEditTo = dispatch
            const completed = Promise.resolve(dispatch(...args)).then((outcome) => {
              let release!: () => void
              const held = new Promise<typeof outcome>((resolve) => {
                release = () => resolve(outcome)
              })
              Object.assign(window, {
                releaseReplacement: async () => {
                  release()
                  await completed
                },
              })
              return held
            })
            return completed
          }
        })
        await page.getByTestId('palette-search').press('Enter')
        await expect
          .poll(() => page.evaluate(() => typeof (window as Window & { releaseReplacement?: unknown }).releaseReplacement))
          .toBe('function')
        const selected = await page.evaluate(async (selection) => {
          window.__dinksterTest!.controller!.setSelection(selection)
          await (window as Window & { releaseReplacement?: () => Promise<void> }).releaseReplacement!()
          return [...window.__dinksterTest!.controller!.getSelection()]
        }, selection)
        expect(selected).toEqual(selection)
        await page.evaluate(() => {
          delete (window as Window & { releaseReplacement?: unknown }).releaseReplacement
          window.__dinksterTest!.app.activeTab()!.store.undo()
        })
      }
    }
    if (lossCount === 1) {
      await open()
      await page.getByTestId('palette-search').fill('Image transform')
      await page.getByTestId('palette-search').press('Enter')
      await expect(toast).toBeVisible()
      const later = await page.evaluate(() => {
        const store = window.__dinksterTest!.app.activeTab()!.store
        const outcome = store.dispatch({ command: 'node.setTitle', params: { graphId: 'g0', nodeId: 'source', title: 'A later edit' } })
        if (!outcome.ok) throw new Error(JSON.stringify(outcome.diagnostics))
        return store.doc
      })
      await toast.getByRole('button', { name: 'Undo', exact: true }).click()
      expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)).toEqual(later)
    }
  })
