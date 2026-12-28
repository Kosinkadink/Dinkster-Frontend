import { expect, nativeTest as test, settleWorkflow, waitForWorkspaceReady } from './fixtures.js'

test('Loop connector clicks share roles and carry partners before and after pairing', async ({ page }) => {
  await page.route('**/api/**', (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'repeat-fixture', schemaWire: 2, graphFeatures: ['regions'] }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page)
  for (const list of [false, true]) for (const partners of [0, 1, 2]) {
    const multiple = partners === 2
    expect(await page.evaluate(async ({ list, multiple, partners }) => {
      const app = window.__dinksterTest!.app
      const scalar = { kind: 'concrete', name: 'LATENT' } as const
      const type = list ? { kind: 'list', element: scalar } as const : scalar
      app.registerSchemas([{ type: 'CarryBody', displayName: 'Carry body', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'start', type, optional: false },
          ...(multiple ? [{ kind: 'input' as const, id: 'backup', type, optional: false }] : []),
          { kind: 'output', id: 'result', type: partners === 0 ? { kind: 'concrete', name: 'BOOLEAN' } : type },
          ...(multiple ? [{ kind: 'output' as const, id: 'alternate', type }] : [])] }])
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
            ...(multiple ? [{ kind: 'output' as const, id: 'alternate', binds: { kind: 'port' as const, node: 'body', port: 'alternate' } }] : []),
          ] } },
        }, view: { graphs: {
          root: { nodes: { repeat: { position: { x: 100, y: 100 }, frame: { open: true } } } },
          body: { nodes: { body: { position: { x: 100, y: 100 } } } },
        } } } as never, 'Repeat Carry')
    }, { list, multiple, partners })).toEqual([])
    await settleWorkflow(page)
    await page.evaluate(() => window.__dinksterTest!.renderer!.fitToScene())
    const point = async (side: 'in' | 'out', socket = false) => page.evaluate(({ side, socket }) => {
      const renderer = window.__dinksterTest!.renderer!, viewport = renderer.getViewport()
      const node = renderer.getScene().nodes.find((node) => node.id === 'repeat')!
      const pin = node.layout.pins.find(pin => pin.direction === side && pin.portId === (side === 'in' ? 'start' : 'result'))!
      const x = pin.x ?? (side === 'in' ? 0 : node.layout.width)
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: rect.x + viewport.x + (node.x + (socket ? x : (x + pin.innerX!) / 2)) * viewport.scale,
        y: rect.y + viewport.y + (node.y + pin.y) * viewport.scale,
        marked: node.layout.rows.some(row => row.kind === 'widget' && row.repeatPin?.side === side && row.repeatPin.port === pin.portId) }
    }, { side, socket })
    const open = async (side: 'in' | 'out', button: 'left' | 'right', socket = false) => {
      const at = await point(side, socket)
      await page.mouse.click(at.x, at.y, { button })
      await expect(page.getByTestId('context-menu')).toBeVisible()
    }
    const carry = () => page.locator('[data-item-id="core.repeat.carry"]')
    const choose = async (side: 'in' | 'out', partner: string) => {
      await open(side, 'left')
      if (multiple) {
        await carry().click()
        const option = page.locator(`[data-item-id="core.repeat.carry.${partner}"]`)
        await expect(option.locator('.dinkster-search-chip-dot')).toHaveAttribute('data-shape', list ? 'diamond' : 'circle')
        await option.click()
      } else await carry().click()
      await settleWorkflow(page)
    }
    if (partners === 0) {
      expect((await point('in')).marked).toBe(list)
      for (const side of ['in', 'out'] as const) {
        await open(side, 'right', true)
        await expect(carry()).toHaveCount(0)
        await page.keyboard.press('Escape')
      }
      continue
    }
    for (const paired of [false, true]) {
      if (paired) await choose('in', 'result')
      for (const side of ['in', 'out'] as const) {
        expect((await point(side)).marked).toBe(true)
        let left: unknown
        for (const button of ['left', 'right'] as const) {
          await open(side, button)
          const root = page.getByTestId('context-menu')
          if (paired) await expect(carry()).toHaveAttribute('data-checked', '')
          else await expect(carry()).not.toHaveAttribute('data-checked')
          const items = await root.getByTestId('context-menu-item').evaluateAll(items => items.map(item => ({
            id: item.getAttribute('data-item-id'), label: item.textContent, checked: item.hasAttribute('data-checked'),
            glyphs: item.querySelectorAll('.dinkster-repeat-choice-mark').length,
          })))
          expect(items.filter(item => item.id!.startsWith('core.repeat.')).every(item => item.glyphs === 1)).toBe(true)
          const carryIndex = items.findIndex(item => item.id === 'core.repeat.carry')
          expect(items.slice(0, carryIndex).every(item => item.id!.startsWith('core.repeat.'))).toBe(true)
          if (button === 'left') left = items
          else expect(items).toEqual(left)
          if (multiple) {
            await carry().click()
            const options = page.getByTestId('context-submenu').getByTestId('context-menu-item')
            expect(await options.evaluateAll(items => items.map(item => [item.textContent, item.hasAttribute('data-checked')]))).toEqual(
              side === 'in' ? [['result', paired], ['alternate', false]] : [['start', paired], ['backup', false]])
          }
          await page.keyboard.press('Escape')
          await page.mouse.click(1100, 650)
          await expect(page.getByTestId('context-menu')).toHaveCount(0)
        }
      }
    }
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
    if (multiple) {
      await choose('out', 'backup')
      expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.nodes.repeat!.region?.statePorts)).toEqual(['backup'])
      await choose('out', 'backup')
    } else await choose('in', 'result')
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.nodes.repeat!.region?.statePorts)).toBeUndefined()
  }
})
