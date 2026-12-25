import { expect, nativeTest as test, settleWorkflow, waitForWorkspaceReady } from './fixtures.js'

test('Repeat Carry preserves scalar and list socket shapes with unique and multiple destinations', async ({ page }) => {
  await page.route('**/api/**', (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'repeat-fixture', schemaWire: 2, graphFeatures: ['regions'] }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page)
  for (const list of [false, true]) for (const multiple of [false, true]) {
    expect(await page.evaluate(async ({ list, multiple }) => {
      const app = window.__dinksterTest!.app
      const scalar = { kind: 'concrete', name: 'LATENT' } as const
      const type = list ? { kind: 'list', element: scalar } as const : scalar
      app.registerSchemas([{ type: 'CarryBody', displayName: 'Carry body', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'start', type, optional: false },
          ...(multiple ? [{ kind: 'input' as const, id: 'backup', type, optional: false }] : []),
          { kind: 'output', id: 'result', type }] }])
      return app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: `carry-${list}-${multiple}`, root: 'root',
        graphs: {
          root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
            repeat: { id: 'repeat', type: '#body', values: { $times: 2 }, region: { kind: 'repeat', countPort: '$times' } },
          } },
          body: { id: 'body', name: 'Carry', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
            body: { id: 'body', type: 'CarryBody', values: {} },
          }, boundary: { body: [
            { kind: 'input', id: 'start', binds: { kind: 'port', node: 'body', port: 'start' } },
            ...(multiple ? [{ kind: 'input' as const, id: 'backup', binds: { kind: 'port' as const, node: 'body', port: 'backup' } }] : []),
            { kind: 'output', id: 'result', binds: { kind: 'port', node: 'body', port: 'result' } },
          ] } },
        }, view: { graphs: {
          root: { nodes: { repeat: { position: { x: 100, y: 100 }, frame: { open: true } } } },
          body: { nodes: { body: { position: { x: 100, y: 100 } } } },
        } } } as never, 'Repeat Carry')
    }, { list, multiple })).toEqual([])
    await settleWorkflow(page)
    await page.evaluate(() => window.__dinksterTest!.renderer!.fitToScene())
    const point = await page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!, viewport = renderer.getViewport()
      const node = renderer.getScene().nodes.find((node) => node.id === 'repeat')!
      const row = node.layout.rows.find((row) => row.kind === 'widget' && row.repeatPin?.side === 'out' && row.repeatPin.port === 'result')!
      if (row.kind !== 'widget') throw new Error('Repeat output has no choice row')
      if (row.width === undefined) throw new Error('Repeat output has no measured width')
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: rect.x + viewport.x + (node.x + (row.inset ?? 0) + row.width / 2) * viewport.scale,
        y: rect.y + viewport.y + (node.y + row.y + row.height / 2) * viewport.scale }
    })
    await page.mouse.click(point.x, point.y)
    if (multiple) await page.getByText('Carry to next round', { exact: true }).click()
    const choice = page.getByRole('option', { name: multiple ? 'start' : 'Carry to next round: start', exact: true })
    await expect(choice.locator('.dinkster-search-chip-dot')).toHaveAttribute('data-shape', list ? 'diamond' : 'circle')
    await choice.click()
    await settleWorkflow(page)
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.nodes.repeat!.region)).toEqual({
      kind: 'repeat', countPort: '$times', statePorts: ['start'], outputRoles: { result: { kind: 'state', statePort: 'start' } },
    })
    expect(await page.evaluate(() => {
      const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'repeat')!
      return node.layout.pins.find((pin) => pin.direction === 'out' && pin.portId === 'result')!.type?.kind
    })).toBe(list ? 'list' : 'concrete')
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.solveDiagnostics.get().some((diagnostic) =>
      diagnostic.code === 'compile.input.missing' && diagnostic.data?.['carriedStart'] === true))).toBe(true)
  }
})
