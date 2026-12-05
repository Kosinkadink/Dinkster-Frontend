import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

test('wall labels preserve their background when wires cross their text boxes', async ({ page }) => {
  await page.route('**/api/nodes*', route => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'wall-label-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await waitForWorkspaceReady(page, 0)
  expect(await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{ type: 'WallValue', displayName: 'Value', category: 'test', source: 'v3',
      body: [{ kind: 'output', id: 'value', type: { kind: 'concrete', name: 'INT' } }],
    }])
    return app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'wall-label-clearance', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nodes: {
        first: { id: 'first', type: '#body', values: {} }, second: { id: 'second', type: '#body', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 3 },
      body: { id: 'body', name: 'Shared values', nodes: { value: { id: 'value', type: 'WallValue', values: {} } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 2, boundary: { body: [
          { kind: 'output', id: 'one', displayName: 'value', binds: { kind: 'port', node: 'value', port: 'value' } },
          { kind: 'output', id: 'two', displayName: 'a much longer wall label', binds: { kind: 'port', node: 'value', port: 'value' } },
        ] } },
    }, view: { graphs: {
      root: { nodes: {
        first: { position: { x: 20, y: 30 }, frame: { open: true, width: 700, height: 280 } },
        second: { position: { x: 20, y: 350 }, frame: { open: true, width: 700, height: 280 } },
      } }, body: { nodes: { value: { position: { x: 200, y: 70 } } } },
    } } }, 'Wall labels')
  })).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.filter(n => n.frame).length)).toBe(2)
  for (const scale of [1, 0.5]) {
    const result = await page.evaluate(scale => {
      const renderer = window.__dinksterTest!.renderer!
      const r = renderer as typeof renderer & {
        renderNow(): void
        setScene(scene: ReturnType<typeof renderer.getScene>): void
      }
      const scene = r.getScene()
      const canvas = document.querySelector<HTMLCanvasElement>('[data-testid=graph-canvas]')!
      const ctx = canvas.getContext('2d')!
      r.setViewport({ x: 10, y: 10, scale })
      const read = () => {
        r.renderNow()
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data.slice()
      }
      const wired = read()
      r.setScene({ ...scene, links: [] })
      const background = read()
      r.setScene(scene)
      const dpr = canvas.width / canvas.clientWidth
      // Sample the text box interior, not padding or endpoint pins.
      const boxes = scene.nodes.filter(n => n.frame).map(n => {
        const pin = n.layout.pins.find(p => p.portId === 'two')!
        return { x: n.x + n.layout.width - 140, y: n.y + pin.y - 17, width: 125, height: 10 }
      })
      const differences = boxes.map(box => {
        let count = 0
        for (let y = Math.ceil((10 + box.y * scale) * dpr); y < (10 + (box.y + box.height) * scale) * dpr; y++) {
          for (let x = Math.ceil((10 + box.x * scale) * dpr); x < (10 + (box.x + box.width) * scale) * dpr; x++) {
            const at = (y * canvas.width + x) * 4
            if (wired[at] !== background[at] || wired[at + 1] !== background[at + 1] || wired[at + 2] !== background[at + 2]) count++
          }
        }
        return count
      })
      const wirePixels = wired.reduce((count, value, at) => count + Number(value !== background[at]), 0)
      return { differences, wirePixels }
    }, scale)
    expect(result.differences).toEqual([0, 0])
    expect(result.wirePixels).toBeGreaterThan(0)
  }
})
