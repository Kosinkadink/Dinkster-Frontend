import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, waitForWorkspaceReady, type Page } from './fixtures.js'

const proofDir = process.env['DINKSTER_OUTPUT_REFUSAL_PROOF_DIR']
if (proofDir) mkdirSync(proofDir, { recursive: true })

async function registerSchemas(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__dinksterTest!.app.registerSchemas([
      {
        type: 'RefusalFloatSource',
        displayName: 'Float Source',
        category: 'test',
        source: 'v3',
        isOutputNode: true,
        body: [{ kind: 'output', id: 'value', type: { kind: 'concrete', name: 'FLOAT' } }],
      },
    ])
  })
}

async function openStructuralWorkflow(page: Page, fed = true, chained = false): Promise<void> {
  await page.evaluate(async ({ fed, chained }) => {
    const diagnostics = (await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'structural-output-refusal', root: 'root',
      graphs: {
        root: {
          id: 'root', name: 'Structural output refusal',
          nodes: { instance: { id: 'instance', type: '#producers', values: {} } },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 10,
        },
        producers: {
          id: 'producers', name: 'Structural producers',
          nodes: {
            first: { id: 'first', type: 'RefusalFloatSource', values: {} },
          },
          links: {
            ...(fed ? { rerouteDriver: { id: 'rerouteDriver', from: { node: 'first', port: 'value' }, to: { reroute: chained ? 'upstream' : 'junction' } } } : {}),
            ...(chained ? { chain: { id: 'chain', from: { reroute: 'upstream' }, to: { reroute: 'junction' } } } : {}),
          },
          nets: {},
          reroutes: { junction: { id: 'junction' }, ...(chained ? { upstream: { id: 'upstream' } } : {}) },
          boundary: { body: [] },
          nextOrdinal: 20,
        },
      },
      view: { graphs: {
        root: { nodes: { instance: { position: { x: 180, y: 120 } } } },
        producers: {
          nodes: {
            first: { position: { x: 80, y: 180 } },
          },
          reroutes: { junction: { position: { x: 400, y: 200 } }, ...(chained ? { upstream: { position: { x: 280, y: 200 } } } : {}) },
        },
      } },
    }, 'Structural output refusal'))
    if (diagnostics.length > 0) throw new Error(`open failed: ${JSON.stringify(diagnostics)}`)
    const tab = window.__dinksterTest!.app.activeTab()!
    tab.graphStack.set(['root', 'producers'])
    tab.instancePath.set(['instance'])
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  }, { fed, chained })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().graphId)).toBe('producers')
}

async function rerouteCenter(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const reroute = window.__dinksterTest!.renderer!.getScene().reroutes.find((item) => item.id === 'junction')!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + reroute.x, y: rect.top + reroute.y }
  })
}

async function outputBoundaryPoint(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const boundary = window.__dinksterTest!.renderer!.getScene().boundaryNodes.find((item) => item.side === 'outputs')!
    const add = boundary.layout.pins.find((pin) => pin.portId === '__add__')!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + boundary.x, y: rect.top + boundary.y + add.y }
  })
}

async function dragReroute(page: Page): Promise<void> {
  // Hovering the junction reveals its output handle to the right.
  const center = await rerouteCenter(page)
  await page.mouse.move(center.x, center.y)
  const from = { x: center.x + 21, y: center.y }
  const to = await outputBoundaryPoint(page)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2)
  await page.mouse.move(to.x, to.y)
  await page.mouse.up()
}

test.beforeEach(async ({ page }) => {
  await page.route('/api/*', (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'boundary-refusal-test', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await page.waitForFunction(() => window.__dinksterTest !== undefined)
  await waitForWorkspaceReady(page)
  await registerSchemas(page)
})

test('a reroute refuses a direct boundary output at the pin without changing the boundary', async ({ page }) => {
  await openStructuralWorkflow(page)
  const before = await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const outputs = window.__dinksterTest!.renderer!.getScene().boundaryNodes
      .find((item) => item.side === 'outputs')!.layout.pins.map((pin) => pin.portId)
    return { revision: tab.store.revision, outputs }
  })
  await dragReroute(page)
  await expect(page.getByTestId('gesture-refusal-toast')).toHaveText('Drag from the output that feeds this point.')
  await expect(page.locator('.dinkster-toast-message')).toHaveCount(0)
  const after = await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const outputs = window.__dinksterTest!.renderer!.getScene().boundaryNodes
      .find((item) => item.side === 'outputs')!.layout.pins.map((pin) => pin.portId)
    return { revision: tab.store.revision, outputs }
  })
  expect(after).toEqual(before)

  await page.mouse.move(20, 20)
  if (proofDir) {
    await page.screenshot({
      path: join(proofDir, 'structural-output-refusal.png'),
      animations: 'disabled',
      fullPage: true,
    })
  }
  for (const [fed, chained] of [[false, false], [true, true], [false, true]] as const) {
    await openStructuralWorkflow(page, fed, chained)
    const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
    await dragReroute(page)
    await expect(page.getByTestId('gesture-refusal-toast')).toHaveText(fed
      ? 'Drag from the output that feeds this point.' : 'Nothing feeds this point yet.')
    await expect(page.locator('.dinkster-toast-message')).toHaveCount(0)
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)).toEqual(before)
    if (proofDir && !fed && !chained) {
      await page.mouse.move(20, 20)
      await page.screenshot({ path: join(proofDir, 'unfed-output-refusal.png'), animations: 'disabled', fullPage: true })
    }
  }
})
