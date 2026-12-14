import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

test('one wired side leaves the picture chain usable without changing the wired value', async ({ page }, testInfo) => {
  const schemas = Object.fromEntries(['known', 'unknown'].map(kind => [kind, {
    schemaVersion: 2, displayName: kind, category: 'test', body: [
      ...['wide', 'tall'].map(id => ({ kind: 'input', id, default: 512, required: true,
        type: { kind: 'concrete', types: ['INT'] }, widget: { type: 'NUMBER', min: 0, max: 65536,
          special: [[0, 'auto']], chain: { members: ['wide', 'tall'], behavior: 'follow_picture' },
          ...(kind === 'known' ? { autoValue: { formula: '384' } } : {}),
        } })),
      { kind: 'output', id: 'result', type: { kind: 'concrete', types: ['INT'] } },
    ],
  }]))
  await page.route('**/api/nodes*', route => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'wired-pair-test', schemaWire: 2 }, nodes: schemas,
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page, 2)
  for (const wired of ['wide', 'tall']) {
    const unwired = wired === 'wide' ? 'tall' : 'wide'
    await page.evaluate(async ({ wired, unwired }) => {
      const app = window.__dinksterTest!.app
      const diagnostics = await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: `wired-${wired}`, root: 'g0',
        graphs: { g0: { id: 'g0', name: 'Wired pairs', nextOrdinal: 3, nets: {}, reroutes: {},
          nodes: { source: { id: 'source', type: 'unknown', values: {} },
            known: { id: 'known', type: 'known', title: 'Known', values: { [wired]: 17, [unwired]: 0 } },
            unknown: { id: 'unknown', type: 'unknown', title: 'Unknown', values: { [wired]: 23, [unwired]: 0 } } },
          links: Object.fromEntries(['known', 'unknown'].map(id => [`wire-${id}`, { id: `wire-${id}`,
            from: { node: 'source', port: 'result' }, to: { node: id, port: wired } }])),
        } }, view: { graphs: { g0: { nodes: { source: { position: { x: -400, y: 20 } },
          known: { position: { x: 20, y: 20 } }, unknown: { position: { x: 340, y: 20 } } } } } },
      }, 'Wired pairs')
      if (diagnostics.length) throw new Error(JSON.stringify(diagnostics))
      await app.enableWorkspaceAuthority()
    }, { wired, unwired })
    await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 20, y: 20, scale: 1.5 }))
    const values = (id: string) => page.evaluate(id => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes[id]!.values, id)
    const known = page.getByRole('button', { name: 'Known: Keep picture shape', exact: true })
    const unknown = page.getByRole('button', { name: 'Unknown: Keep picture shape', exact: true })
    await expect(known).toHaveAttribute('aria-pressed', 'true')
    await expect(unknown).toHaveAttribute('aria-pressed', 'true')
    await page.screenshot({ path: testInfo.outputPath(`wired-${wired}-closed.png`) })
    for (const chain of [known, unknown]) { await chain.focus(); await chain.press('Space') }
    await expect.poll(() => values('known')).toEqual({ [wired]: 17, [unwired]: 384 })
    await expect.poll(() => values('unknown')).toEqual({ [wired]: 23, [unwired]: 512 })
    await expect(known).toHaveAttribute('aria-pressed', 'false')
    await page.screenshot({ path: testInfo.outputPath(`wired-${wired}-open.png`) })
    await page.evaluate(async inputId => {
      const app = window.__dinksterTest!.app
      await app.dispatchEditInBackground(app.activeTab()!, { command: 'node.setValue', params: {
        graphId: 'g0', nodeId: 'unknown', inputId, value: 737,
      } })
    }, unwired)
    await expect.poll(() => values('unknown')).toEqual({ [wired]: 23, [unwired]: 737 })
    await unknown.focus(); await unknown.press('Space')
    await expect.poll(() => values('unknown')).toEqual({ [wired]: 23, [unwired]: 0 })
    await expect(unknown).toHaveAttribute('aria-pressed', 'true')
    await unknown.press('Space')
    await expect.poll(() => values('unknown')).toEqual({ [wired]: 23, [unwired]: 737 })
    await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
    await expect.poll(() => values('unknown')).toEqual({ [wired]: 23, [unwired]: 0 })
  }
})

test('declared number pairs share chain controls and preserve known numbers when opened', async ({ page }, testInfo) => {
  const schemas = Object.fromEntries(['known', 'unknown'].map(kind => [kind, {
    schemaVersion: 2, displayName: kind === 'known' ? 'Known size' : 'Unknown size', category: 'test',
    body: [
      ...['wide', 'tall'].map((id, index) => ({ kind: 'input', id, default: 512, required: true,
        type: { kind: 'concrete', types: ['INT'] }, widget: { type: 'NUMBER', min: 0, max: 65536,
          special: [[0, 'auto']], chain: { members: ['wide', 'tall'], behavior: 'follow_picture' },
          ...(kind === 'known' ? { autoValue: { formula: index === 0
            ? '1920 if tall == 0 else round(tall * 16 / 9)' : '1080 if wide == 0 else round(wide * 9 / 16)' } } : {}),
        } })),
      { kind: 'choice', id: 'fit', default: 'stretch', disabled: { formula: '(wide == 0) != (tall == 0)' },
        options: [{ key: 'stretch', rows: [] }, { key: 'crop', rows: [] }] },
    ],
  }]))
  await page.route('**/api/nodes*', route => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'shape-pair-test', schemaWire: 2 }, nodes: schemas,
  } }))
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get()?.schemas.size)).toBe(2)
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'shape-pairs', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Shape pairs', nextOrdinal: 3, links: {}, nets: {}, reroutes: {}, nodes: {
        open: { id: 'open', type: 'known', title: 'Open', values: { wide: 512, tall: 512 }, variants: { fit: 'stretch' } },
        known: { id: 'known', type: 'known', title: 'Closed, known size', values: { wide: 512, tall: 0 }, variants: { fit: 'stretch' } },
        unknown: { id: 'unknown', type: 'unknown', title: 'Closed, unknown size', values: { wide: 512, tall: 0 }, variants: { fit: 'stretch' } },
      } } }, view: { graphs: { g0: { nodes: Object.fromEntries(['open', 'known', 'unknown'].map((id, i) => [id,
        { position: { x: 40 + i * 320, y: 80 }, size: { width: 280, height: 180 } }])) } } },
    }, 'Shape pairs')
    await app.enableWorkspaceAuthority()
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest?.renderer?.getScene().nodes.length)).toBe(3)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 20, y: 20, scale: 1 }))
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .map(node => node.layout.rows.filter(row => row.kind === 'widget' && row.shapeChain !== undefined).length))).toEqual([1, 1, 1])
  await page.screenshot({ path: testInfo.outputPath('three-states.png') })
  const socket = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find(node => node.id === 'known')!
    const row = node.layout.rows.find(row => row.kind === 'widget' && row.inputId === 'wide')!
    const view = renderer.getViewport()
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: canvas.left + view.x + (node.x + node.layout.width - 2) * view.scale,
      y: canvas.top + view.y + (node.y + row.y + row.height / 2) * view.scale }
  })
  await page.mouse.move(socket.x, socket.y)
  await page.screenshot({ path: testInfo.outputPath('socket-hover.png') })
  const chainPoint = async (id: string) => page.evaluate(id => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find(node => node.id === id)!
    const row = node.layout.rows.find(row => row.kind === 'widget' && row.shapeChain !== undefined)!
    if (row.kind !== 'widget') throw new Error('Missing number pair')
    const peer = node.layout.rows.find(other => other.kind === 'widget' && other.inputId === row.shapeChain!.peer)!
    const viewport = renderer.getViewport()
    const box = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: box.left + viewport.x + (node.x + row.inset! + row.width! + 12) * viewport.scale,
      y: box.top + viewport.y + (node.y + (row.y + row.height / 2 + peer.y + peer.height / 2) / 2) * viewport.scale }
  }, id)
  const values = () => page.evaluate(() => Object.fromEntries(Object.entries(window.__dinksterTest!.app.activeTab()!
    .store.doc.graphs.g0!.nodes).map(([id, node]) => [id, node.values])))
  const knownPoint = await chainPoint('known')
  await page.mouse.click(knownPoint.x, knownPoint.y)
  await expect.poll(async () => (await values()).known).toEqual({ wide: 512, tall: 288 })
  const unknownPoint = await chainPoint('unknown')
  await page.mouse.click(unknownPoint.x, unknownPoint.y)
  await expect.poll(async () => (await values()).unknown).toEqual({ wide: 512, tall: 512 })
  const openPoint = await chainPoint('open')
  await page.mouse.click(openPoint.x, openPoint.y)
  await expect.poll(async () => (await values()).open).toEqual({ wide: 512, tall: 0 })
  const edit = async (inputId: string, value: number, direct = false) => {
    expect(await page.evaluate(async ({ inputId, value, direct }) => {
      const app = window.__dinksterTest!.app
      return (await app[direct ? 'dispatchEditTo' : 'dispatchEditInBackground'](app.activeTab()!, { command: 'node.setValue',
        params: { graphId: 'g0', nodeId: 'known', inputId, value } })).ok
    }, { inputId, value, direct })).toBe(true)
  }
  await edit('tall', 333)
  await page.mouse.click(knownPoint.x, knownPoint.y)
  await expect.poll(async () => (await values()).known).toEqual({ wide: 0, tall: 333 })
  await edit('wide', 257, true)
  await expect.poll(async () => (await values()).known).toEqual({ wide: 257, tall: 0 })
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())
  await expect.poll(async () => (await values()).known).toEqual({ wide: 0, tall: 333 })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.dispatchEditInBackground(app.activeTab()!, { command: 'node.setValues',
      params: { graphId: 'g0', nodeId: 'known', values: { wide: 0, tall: 0 } } })
  })
  await expect.poll(() => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find(node => node.id === 'known')!
    return node.node.values.wide === 0 && node.node.values.tall === 0
      && node.layout.rows.some(row => row.kind === 'widget' && row.shapeChain?.closed === false)
  })).toBe(true)
  await page.mouse.click(knownPoint.x, knownPoint.y)
  await expect.poll(async () => (await values()).known).toEqual({ wide: 1920, tall: 0 })
  const keyboardChain = page.getByRole('button', { name: 'Closed, known size: Keep picture shape', exact: true })
  await expect(keyboardChain).toHaveAttribute('aria-pressed', 'true')
  await keyboardChain.focus()
  await keyboardChain.press('Space')
  await expect.poll(async () => (await values()).known).toEqual({ wide: 1920, tall: 1080 })
  await edit('tall', 700)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const saved = JSON.parse(JSON.stringify(app.activeTab()!.store.doc))
    const diagnostics = await app.openDocument({ ...saved, lineage: 'reopened-shape-pairs' }, 'Reopened shape pairs')
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
    window.__dinksterTest!.renderer!.setViewport({ x: 20, y: 20, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.lineage)).toBe('reopened-shape-pairs')
  await expect(keyboardChain).toHaveAttribute('aria-pressed', 'false')
  await keyboardChain.focus()
  await keyboardChain.press('Space')
  await expect.poll(async () => (await values()).known).toEqual({ wide: 1920, tall: 0 })
})
