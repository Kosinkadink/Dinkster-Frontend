import { expect, mockProjectPacks, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

test('automatic numbers keep their value and default dot at minimum width', async ({ page }, info) => {
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'isolated test' }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'test', schemaWire: 2 }, nodes: {},
  } }))
  await mockProjectPacks(page)
  await page.route('/api/workflows/plan', (route) => route.fulfill({ json: { packs: [], assets: [], errors: [] } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'AutomaticNumber', displayName: 'Source', category: 'test', source: 'v3', body: [
        { kind: 'input', id: 'rate', type: { kind: 'concrete', name: 'FLOAT' }, default: 48,
          widget: { widgetType: 'FLOAT', options: {}, default: 48 } },
        { kind: 'input', id: 'fps', type: { kind: 'concrete', name: 'FLOAT' }, default: 24,
          automatic: { formula: 'rate / 4' }, widget: { widgetType: 'FLOAT', options: {}, default: 24 } },
      ],
    }] as never)
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'automatic-number', root: 'root',
      graphs: { root: { id: 'root', name: 'Root', nodes: {
        source: { id: 'source', type: 'AutomaticNumber', values: {} },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
      view: { graphs: { root: { nodes: { source: { position: { x: 100, y: 100 } } } } } },
    } as never, 'Automatic number')
    const compiled = app.compileTab(app.activeTab()!)
    if (!compiled?.ok) throw new Error(JSON.stringify(compiled?.diagnostics))
    app.store.register({ connection: compiled.artifact.connection, prompt: 'automatic-number' }, compiled.artifact, Date.now())
  })

  for (const [state, value] of [['default', 24], ['worked-out', 99], ['default', 1234567]] as const) {
    await page.evaluate(async ({ state, value }) => {
      const app = window.__dinksterTest!.app
      const ref = [...app.store.executions.get().values()].find((run) => run.ref.prompt === 'automatic-number')!.ref
      const store = app.store as unknown as { hydrateAutomaticValues(ref: unknown, values: unknown): void }
      store.hydrateAutomaticValues(ref, [{ runtimeNodeId: 'source', inputId: 'fps', value, workedOut: state === 'worked-out' }])
      if (!await app.openExecutionView(ref)) throw new Error('Could not open frozen run')
    }, { state, value })
    for (const width of [140, 240]) {
      await page.evaluate((width) => {
        const tab = window.__dinksterTest!.app.activeTab()!
        tab.store.dispatch({ command: 'view.setNodeSize', params: { graphId: 'root', nodeId: 'source', size: { width, height: 100 } } })
      }, width)
      await expect.poll(() => page.evaluate(() => {
        const renderer = window.__dinksterTest!.renderer!
        const node = renderer.getScene().nodes.find((node) => node.id === 'source')!
        const row = node.layout.rows.find((row) => row.kind === 'widget' && row.inputId === 'fps')!
        return { width: node.layout.width, automatic: (row as typeof row & { automatic?: unknown }).automatic }
      })).toEqual({ width, automatic: expect.objectContaining({ value, state }) })
      const painted = await page.evaluate(() => {
        const bridge = window.__dinksterTest!
        const renderer = bridge.renderer! as NonNullable<typeof bridge.renderer> & { invalidate(): void; renderNow(): void }
        const node = renderer.getScene().nodes.find((node) => node.id === 'source')!
        const row = node.layout.rows.find((row) => row.kind === 'widget' && row.inputId === 'fps')!
        if (row.kind !== 'widget' || row.inset === undefined) throw new Error('Missing fps field')
        const texts: Array<{ text: string; left: number; right: number; clipLeft: number; clipRight: number }> = []
        const dots: number[] = []
        const restores = [CanvasRenderingContext2D.prototype, OffscreenCanvasRenderingContext2D.prototype].map((prototype) => {
          const original = { rect: prototype.rect, fillText: prototype.fillText, arc: prototype.arc }
          let clipLeft = 0, clipRight = 0
          prototype.rect = function (x, y, width, height) {
            clipLeft = x
            clipRight = x + width
            original.rect.call(this, x, y, width, height)
          }
          prototype.fillText = function (text, x, y, maxWidth) {
            if (y > node.y + row.y && y < node.y + row.y + row.height) {
              const size = this.measureText(text).width
              texts.push({ text, left: this.textAlign === 'right' ? x - size : x, right: this.textAlign === 'right' ? x : x + size, clipLeft, clipRight })
            }
            if (maxWidth === undefined) original.fillText.call(this, text, x, y)
            else original.fillText.call(this, text, x, y, maxWidth)
          }
          prototype.arc = function (x, y, radius, start, end, counterclockwise) {
            if (y === node.y + row.y + row.height / 2) dots.push(x)
            original.arc.call(this, x, y, radius, start, end, counterclockwise)
          }
          return () => Object.assign(prototype, original)
        })
        try { renderer.invalidate(); renderer.renderNow() } finally { restores.forEach((restore) => restore()) }
        return { texts, dots, fieldLeft: node.x + row.inset, fieldRight: node.x + row.inset + (row.width ?? node.layout.width - row.inset * 2) }
      })
      const number = painted.texts.find((call) => call.text === `${value}.0`)
      expect(number).toBeDefined()
      const auto = painted.texts.find((call) => call.text === 'auto')!
      expect(auto).toBeDefined()
      if (width === 140) {
        const label = painted.texts.find((call) => call.text === 'fps')
        if (value === 1234567) expect(label).toBeUndefined()
        else {
          expect(label).toBeDefined()
          expect(label!.left - painted.fieldLeft).toBeCloseTo(6)
        }
        expect(painted.fieldRight - number!.right).toBeCloseTo(6)
      }
      for (const text of [number!, auto]) {
        expect(text.left).toBeGreaterThanOrEqual(text.clipLeft)
        expect(text.right).toBeLessThanOrEqual(text.clipRight)
      }
      expect(painted.dots.length > 0).toBe(state === 'default')
      if (state === 'default') expect(painted.dots.every((x) => x < auto.left)).toBe(true)
      await page.screenshot({ path: info.outputPath(`automatic-${state}-${value}-${width}.png`) })
    }
  }
})
