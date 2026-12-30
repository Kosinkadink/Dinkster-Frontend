
import { materializeBlueprint, type WorkflowDocument } from '@dinkster/core'
import { expect, holdDisplayedScene, nativeTest, openRailPanel, settleWorkflow, test, waitForWorkspaceReady, subgraphMarkPoint, type Page } from './fixtures.js'

nativeTest('title controls open repeated and nested subgraphs in place without selecting or entering them', async ({ page }, testInfo) => {
  await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$))).*/, (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'title-control-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await ready(page)
  expect(await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{ type: 'Value', displayName: 'Value', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'value', type: { kind: 'concrete', name: 'INT' } }] }])
    return app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'title-controls', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 3, links: {}, nets: {}, reroutes: {}, nodes: {
          first: { id: 'first', type: '#body', values: {} },
          second: { id: 'second', type: '#body', values: {} },
        } },
        body: { id: 'body', name: 'A long shared subgraph title that must leave room for both controls', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, boundary: { body: [] }, nodes: {
          nested: { id: 'nested', type: '#leaf', values: {} },
        } },
        leaf: { id: 'leaf', name: 'Nested values', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, boundary: { body: [] }, nodes: {
          value: { id: 'value', type: 'Value', values: {} },
        } },
      }, view: { graphs: {
        root: { nodes: { first: { position: { x: 120, y: 140 }, size: { width: 320, height: 80 } }, second: { position: { x: 120, y: 500 }, size: { width: 320, height: 80 } } } },
        body: { nodes: { nested: { position: { x: 80, y: 100 } } } },
        leaf: { nodes: { value: { position: { x: 60, y: 80 } } } },
      } } }, 'Title controls')
  })).toEqual([])
  const sourceDocument = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    return app.exportDocument(app.activeTab()!.id)
  }) as WorkflowDocument
  const blueprint = materializeBlueprint(sourceDocument, { ...sourceDocument, root: sourceDocument.graphs.leaf!.id })
  expect(blueprint.ok).toBe(true)
  if (!blueprint.ok) throw new Error('Blueprint materialization failed')
  expect(await page.evaluate(async (blueprint) => {
    const app = window.__dinksterTest!.app, tab = app.activeTab()!
    return app.dispatchTo(tab, { command: 'batch', params: { invocations: [
      { command: 'subgraph.import', params: { graphs: blueprint.graphs, view: blueprint.view } },
      { command: 'node.add', params: { graphId: 'root', type: `#${blueprint.rootId}`, position: { x: 700, y: 500 }, values: {} } },
    ] } })
  }, JSON.parse(JSON.stringify(blueprint)))).toMatchObject({ ok: true })
  const blueprintNodeId = await page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.nodes)
    .find((id) => id !== 'first' && id !== 'second')!)
  await settleWorkflow(page)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 60, y: 70, scale: 1 }))
  await page.screenshot({ path: testInfo.outputPath('title-controls-closed.png') })
  const control = async (nodeId: string, badgeId: string, edge = false) => {
    await expect.poll(() => page.evaluate(({ nodeId, badgeId }) => {
      const r = window.__dinksterTest!.renderer!
      const node = r.getScene().nodes.find((node) => node.id === nodeId)
      return node && r.getNodeBadgeLayout(node).some((entry) => entry.badge.id === badgeId)
    }, { nodeId, badgeId })).toBe(true)
    return page.evaluate(({ nodeId, badgeId, edge }) => {
      const r = window.__dinksterTest!.renderer!, v = r.getViewport()
      const node = r.getScene().nodes.find((node) => node.id === nodeId)!
      const entry = r.getNodeBadgeLayout(node).find((entry) => entry.badge.id === badgeId)!
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      const point = { x: rect.left + v.x + (entry.x + (edge ? entry.width - 1 : entry.width / 2)) * v.scale,
        y: rect.top + v.y + (entry.y + entry.height / 2) * v.scale }
      if (document.elementFromPoint(point.x, point.y)?.getAttribute('data-testid') !== 'graph-canvas')
        throw new Error(`${nodeId} ${badgeId} is outside the canvas or covered`)
      return point
    }, { nodeId, badgeId, edge })
  }
  const clickControl = async (nodeId: string, open: boolean, edge = false) => {
    const point = await control(nodeId, open ? 'core.openSubgraphFrame' : 'core.closeSubgraphFrame', edge)
    await page.mouse.click(point.x, point.y)
    await settleWorkflow(page)
    await expect.poll(() => page.evaluate(({ nodeId, open }) => {
      const r = window.__dinksterTest!.renderer!
      return (r.getScene().nodes.find((node) => node.id === nodeId)?.frame !== undefined) === open
    }, { nodeId, open })).toBe(true)
    await expect.poll(() => page.evaluate(() => {
      const r = window.__dinksterTest!.renderer!
      return r.getScene().nodes.every((node) => {
        const paint = r.nodePresentationForPaint(node.id)
        return paint.opacity === 1 && paint.scale === 1
      })
    })).toBe(true)
  }
  expect(await page.evaluate(() => {
    const r = window.__dinksterTest!.renderer!
    const node = r.getScene().nodes.find((node) => node.id === 'first')!
    const entries = r.getNodeBadgeLayout(node)
    const open = entries.find((entry) => entry.badge.id === 'core.openSubgraphFrame')!
    const badge = entries.find((entry) => entry.badge.id === 'core.subgraph')!
    const title = r.getNodeTitleRect(node)
    return { count: badge.badge.count, separate: open.x + open.width < badge.x, spaced: title.x + title.width < open.x }
  })).toEqual({ count: 2, separate: true, spaced: true })
  for (const scale of [1, 0.35]) {
    await page.evaluate((scale) => window.__dinksterTest!.renderer!.setViewport({ x: 60, y: 70, scale }), scale)
    for (const id of ['first', 'second', blueprintNodeId]) {
      await clickControl(id, true, true)
      expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().graphId)).toBe('root')
      expect(await page.evaluate(() => [...window.__dinksterTest!.controller!.getSelection()])).toEqual([])
      if (id === 'first' && scale === 1) {
        await page.screenshot({ path: testInfo.outputPath('title-controls-open.png') })
        const nested = await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.source?.nodeId === 'nested')!.id)
        await clickControl(nested, true)
        await page.screenshot({ path: testInfo.outputPath('title-controls-nested.png') })
        await clickControl(nested, false)
      }
      await clickControl(id, false)
    }
    const badge = await control('first', 'core.subgraph')
    await page.mouse.click(badge.x, badge.y)
    await expect(page.getByTestId('badge-popover')).toBeVisible()
    expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'first')?.frame)).toBeUndefined()
    await page.getByTestId('graph-canvas').click({ position: { x: 20, y: 500 } })
    await expect(page.getByTestId('badge-popover')).toBeHidden()
    const corner = await page.evaluate(() => {
      const r = window.__dinksterTest!.renderer!, v = r.getViewport()
      const node = r.getScene().nodes.find((node) => node.id === 'first')!
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: rect.left + v.x + (node.x + node.layout.width - 16) * v.scale,
        y: rect.top + v.y + (node.y + node.layout.headerHeight + 12) * v.scale }
    })
    await page.mouse.click(corner.x, corner.y)
    expect(await page.evaluate(() => [...window.__dinksterTest!.controller!.getSelection()])).toEqual(['first'])
    expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'first')?.frame)).toBeUndefined()
    await page.evaluate(() => window.__dinksterTest!.controller!.setSelection([]))
  }
  await page.screenshot({ path: testInfo.outputPath('title-controls-low-zoom.png') })
  const badge = await control('first', 'core.subgraph')
  await page.mouse.dblclick(badge.x, badge.y)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().graphId)).toBe('body')
})

nativeTest('typed drop refusals leave real workflow Problems unchanged', async ({ page }) => {
  await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$))).*/, (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'refusal-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await waitForWorkspaceReady(page)
  for (const surface of ['bare', 'ordinary', 'repeat']) {
    expect(await page.evaluate((surface) => {
      const app = window.__dinksterTest!.app
      app.registerSchemas([
        ...['IMAGE', 'LATENT'].map((name) => ({ type: name, displayName: name, category: 'test', source: 'v3' as const,
          isOutputNode: false, body: [{ kind: 'output' as const, id: 'value', type: { kind: 'concrete' as const, name } }] })),
        { type: 'UseImage', displayName: 'Use image', category: 'test', source: 'v3', isOutputNode: false,
          body: [{ kind: 'input', id: 'value', type: { kind: 'concrete', name: 'IMAGE' }, optional: false }] },
      ])
      const receiver = { id: 'receiver', type: 'UseImage', values: {} }
      return app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: `refusal-${surface}`, root: 'root', graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 10, nets: {}, reroutes: {}, nodes: {
          good: { id: 'good', type: 'IMAGE', values: {} }, bad: { id: 'bad', type: 'LATENT', values: {} },
          unrelated: { id: 'unrelated', type: 'UseImage', values: {} },
          ...(surface === 'bare' ? { receiver } : { frame: { id: 'frame', type: '#body', values: {},
            ...(surface === 'repeat' ? { region: { kind: 'repeat' as const, countPort: '$times' } } : {}) } }),
        }, links: {
          existing: { id: 'existing', from: { node: 'good', port: 'value' }, to: { node: surface === 'bare' ? 'receiver' : 'frame', port: 'value' } },
          problem: { id: 'problem', from: { node: 'bad', port: 'value' }, to: { node: 'unrelated', port: 'value' } },
        } },
        ...(surface === 'bare' ? {} : { body: { id: 'body', name: 'Body', nextOrdinal: 1, nodes: { receiver }, links: {}, nets: {}, reroutes: {},
          boundary: { body: [{ kind: 'input' as const, id: 'value', binds: { kind: 'port' as const, node: 'receiver', port: 'value' } }] } } }),
      }, view: { graphs: {
        root: { nodes: {
          good: { position: { x: 50, y: 100 } }, bad: { position: { x: 50, y: 450 } }, unrelated: { position: { x: 400, y: 550 } },
          ...(surface === 'bare' ? { receiver: { position: { x: 450, y: 100 } } }
            : { frame: { position: { x: 400, y: 100 }, frame: { open: true } } }),
        } },
        ...(surface === 'bare' ? {} : { body: { nodes: { receiver: { position: { x: 60, y: 100 } } } } }),
      } } }, 'Refusal with a real problem')
    }, surface)).toEqual([])
    await openRailPanel(page, 'Problems')
    const panel = page.getByTestId('problems-panel')
    await expect.poll(() => panel.locator('.problem-box-line').count()).toBeGreaterThan(0)
    await expect(panel).toContainText('Use image')
    await page.getByTestId('canvas-fit-view').click()
    const problems = () => panel.innerText()
    const real = await problems()
    const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
    const points = await page.evaluate(() => {
      const r = window.__dinksterTest!.renderer!, scene = r.getScene(), v = r.getViewport()
      const source = scene.nodes.find((node) => node.id === 'bad')!
      const receiver = scene.nodes.find((node) => (node.source?.nodeId ?? node.id) === 'receiver')!
      const output = source.layout.pins.find((pin) => pin.direction === 'out')!
      const input = receiver.layout.pins.find((pin) => pin.direction === 'in')!
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { from: { x: rect.left + v.x + (source.x + source.layout.width) * v.scale, y: rect.top + v.y + (source.y + output.y) * v.scale },
        to: { x: rect.left + v.x + receiver.x * v.scale, y: rect.top + v.y + (receiver.y + input.y) * v.scale } }
    })
    const drop = async () => {
      await page.mouse.move(points.from.x, points.from.y)
      await page.mouse.down()
      await page.mouse.move(points.to.x, points.to.y, { steps: 8 })
      await page.mouse.up()
      await expect(page.getByTestId('gesture-refusal-toast')).toContainText('needs an image')
      expect(await problems()).toEqual(real)
    }
    await drop()
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)).toEqual(before)
    await page.getByRole('button', { name: 'Dismiss refusal message' }).click()
    await expect(page.getByTestId('gesture-refusal-toast')).toBeHidden()
    expect(await problems()).toEqual(real)
    await drop()
    await page.evaluate(async () => {
      const app = window.__dinksterTest!.app, tab = app.activeTab()!
      await app.dispatchTo(tab, { command: 'node.setTitle', params: { graphId: 'root', nodeId: 'good', title: 'Renamed good source' } })
    })
    await expect(page.getByTestId('gesture-refusal-toast')).toBeHidden()
    expect(await problems()).toEqual(real)
    await drop()
    await page.evaluate(() => {
      const app = window.__dinksterTest!.app, tab = app.activeTab()!
      const saved = JSON.parse(JSON.stringify(app.exportDocument(tab.id)))
      return app.openDocument(saved, 'Reopened refusal')
    })
    await expect(page.getByTestId('gesture-refusal-toast')).toBeHidden()
    await expect.poll(problems).toEqual(real)
  }
})

nativeTest('a converted Repeat keeps its times field and right-wall until socket usable', async ({ page }) => {
  await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$))).*/, (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'repeat-frame-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await waitForWorkspaceReady(page)
  expect(await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{ type: 'Condition', displayName: 'Condition', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'done', type: { kind: 'concrete', name: 'BOOLEAN' } }] }])
    return app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'converted-repeat', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
        loop: { id: 'loop', type: '#body', values: { $times: 2 }, region: { kind: 'repeat', countPort: '$times' } },
      } },
      body: { id: 'body', name: 'Converted frame', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, boundary: { body: [] }, nodes: {
        condition: { id: 'condition', type: 'Condition', values: {} },
      } },
    }, view: { graphs: {
      root: { nodes: { loop: { position: { x: 100, y: 100 }, frame: { open: true, width: 450, height: 300,
        origin: { x: 50, y: 80 }, header: { x: 0, width: 200, stripWidth: 0 } } } } },
      body: { nodes: { condition: { position: { x: 0, y: 40 } } } },
    } } }, 'Converted Repeat')
  })).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .some((node) => node.source?.nodeId === 'condition'))).toBe(true)
  await page.getByTestId('canvas-fit-view').click()
  const points = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!, scene = renderer.getScene(), viewport = renderer.getViewport()
    const frame = scene.nodes.find((node) => node.id === 'loop')!
    const condition = scene.nodes.find((node) => node.source?.nodeId === 'condition')!
    const output = condition.layout.pins.find((pin) => pin.direction === 'out')!
    const controlPins = frame.layout.pins as readonly { repeatControl?: string; x?: number; y: number }[]
    const until = controlPins.find((pin) => pin.repeatControl === 'until')!
    const counter = controlPins.find((pin) => pin.repeatControl === 'round')!
    const times = frame.layout.rows.find((row) => row.kind === 'widget' && row.inputId === '$times')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const screen = (x: number, y: number) => ({ x: canvas.left + viewport.x + x * viewport.scale,
      y: canvas.top + viewport.y + y * viewport.scale })
    return {
      output: screen(condition.x + condition.layout.width, condition.y + output.y),
      until: screen(frame.x + frame.layout.width - counter.x!, frame.y + until.y),
      times: screen(frame.x + (times.inset ?? 0) + (times.width ?? 0) - 8, frame.y + times.y + times.height / 2),
    }
  })
  await page.mouse.click(points.times.x, points.times.y)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.nodes.loop!.values.$times)).toBe(3)
  await page.mouse.move(points.output.x, points.output.y)
  await page.mouse.down()
  await page.mouse.move(points.until.x, points.until.y, { steps: 8 })
  await page.mouse.up()
  await expect.poll(() => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.values(doc.occurrenceTopologies ?? {}).flatMap((topology) => Object.values(topology.links))
      .map((link) => ({ from: link.from, to: link.to }))
  })).toEqual([{ from: { kind: 'body', endpoint: { node: 'condition', port: 'done' } },
    to: { kind: 'body', endpoint: { node: '$region', port: 'until' } } }])
})

nativeTest('entered Repeat input choices edit only the enclosing use and undo in one step', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$))).*/, (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'entering-choice-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await waitForWorkspaceReady(page)
  expect(await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const type = { kind: 'concrete', name: 'INT' } as const
    app.registerSchemas([
      { type: 'Sources', displayName: 'Sources', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'output', id: 'items', type: { kind: 'list', element: type } }, { kind: 'output', id: 'single', type }] },
      { type: 'GroupReceiver', displayName: 'Group receiver', category: 'test', source: 'v3', isOutputNode: true,
        body: [{ kind: 'group', id: 'mode', grows: 'button', minMembers: 0, maxMembers: 4, reorderable: true,
          keys: { kind: 'numbered', prefix: 'item', start: 0, pad: 0 }, member: [
            { kind: 'input', id: 'value', type: { kind: 'wildcard' }, optional: true },
          ] }] },
      { type: 'Receiver', displayName: 'Receiver', category: 'test', source: 'v3', isOutputNode: true,
        body: [{ kind: 'input', id: 'value', type: { kind: 'wildcard' }, optional: true }] },
    ])
    const diagnostics = await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'entering-choices', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
        shell: { id: 'shell', type: '#shellBody', values: {} },
      } },
      shellBody: { id: 'shellBody', name: 'Outer', boundary: { body: [] }, nextOrdinal: 4, nets: {}, reroutes: {}, nodes: {
        sources: { id: 'sources', type: 'Sources', values: {} },
        loop: { id: 'loop', type: '#body', values: { $times: 2 }, dynamic: { grouped: { members: ['item0'] } },
          region: { kind: 'repeat', elementPorts: ['items', 'grouped.item0.value'] } },
        other: { id: 'other', type: '#body', values: {}, dynamic: { grouped: { members: ['item0'] } },
          region: { kind: 'repeat', elementPorts: ['items', 'grouped.item0.value'] } },
      }, links: {
        items: { id: 'items', from: { node: 'sources', port: 'items' }, to: { node: 'loop', port: 'items' } },
        grouped: { id: 'grouped', from: { node: 'sources', port: 'items' }, to: { node: 'loop', port: 'grouped.item0.value' } },
        peerGroup: { id: 'peerGroup', from: { node: 'sources', port: 'items' }, to: { node: 'other', port: 'grouped.item0.value' } },
        whole: { id: 'whole', from: { node: 'sources', port: 'items' }, to: { node: 'loop', port: 'whole' } },
        single: { id: 'single', from: { node: 'sources', port: 'single' }, to: { node: 'loop', port: 'single' } },
        peer: { id: 'peer', from: { node: 'sources', port: 'items' }, to: { node: 'other', port: 'items' } },
      } },
      body: { id: 'body', name: 'Repeated inputs', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, nodes: {
        list: { id: 'list', type: 'Receiver', values: {} }, whole: { id: 'whole', type: 'Receiver', values: {} },
        group: { id: 'group', type: 'GroupReceiver', values: {}, dynamic: { mode: { members: [] } } },
        single: { id: 'single', type: 'Receiver', values: {} },
      }, boundary: { body: [
        { kind: 'input', id: 'items', displayName: 'Values', binds: { kind: 'port', node: 'list', port: 'value' } },
        { kind: 'input', id: 'grouped', displayName: 'Grouped values', binds: { kind: 'construct', node: 'group', port: 'mode' } },
        { kind: 'input', id: 'whole', displayName: 'Whole list', binds: { kind: 'port', node: 'whole', port: 'value' } },
        { kind: 'input', id: 'single', displayName: 'Constant', binds: { kind: 'port', node: 'single', port: 'value' } },
      ] } },
    }, view: { graphs: { shellBody: { nodes: {
      sources: { position: { x: 50, y: 80 } }, loop: { position: { x: 400, y: 80 } },
      other: { position: { x: 50, y: 350 } },
    } }, body: { nodes: {
      list: { position: { x: 280, y: 80 } }, whole: { position: { x: 280, y: 220 } },
      single: { position: { x: 280, y: 360 } }, group: { position: { x: 580, y: 80 } },
    } } } } }, 'Entering choices')
    const tab = app.activeTab()!
    tab.instancePath.set(['shell', 'loop'])
    tab.graphStack.set(['root', 'shellBody', 'body'])
    return diagnostics
  })).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().graphId)).toBe('body')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().boundaryNodes
    .find((node) => node.side === 'inputs')?.layout.pins.some((pin) => pin.portId === 'items'))).toBe(true)
  await page.getByTestId('canvas-fit-view').click()
  await page.screenshot({ path: testInfo.outputPath('entered-inputs.png') })
  const mark = async (port = 'items', value = 'element') => {
    const point = await page.waitForFunction(({ port, value }) => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().boundaryNodes.find((node) => node.side === 'inputs')
      const row = node?.layout.rows.find((row) => row.kind === 'widget' && row.repeatPin?.port === port)
      if (node === undefined || row?.kind !== 'widget' || row.derivedValue !== value) return undefined
      const viewport = renderer.getViewport()
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: Math.ceil(rect.left + viewport.x + (node.x + row.inset! + (port.startsWith('grouped.') ? 1 : row.width! / 2)) * viewport.scale),
        y: Math.ceil(rect.top + viewport.y + (node.y + row.y + row.height / 2) * viewport.scale) }
    }, { port, value })
    return (await point.jsonValue())!
  }
  const elements = () => page.evaluate(() => {
    const graph = window.__dinksterTest!.app.activeTab()!.store.doc.graphs.shellBody!
    return [graph.nodes.loop!.region!.elementPorts ?? [], graph.nodes.other!.region!.elementPorts ?? []]
  })
  const grouped = await mark('grouped.item0.value')
  await page.mouse.click(grouped.x, grouped.y)
  const picker = page.getByRole('menu')
  await expect(picker).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('entered-group-picker.png') })
  await picker.getByText('same every time', { exact: true }).click()
  const groupedModes = () => page.evaluate(() => {
    const graph = window.__dinksterTest!.app.activeTab()!.store.doc.graphs.shellBody!
    return [graph.nodes.loop!.region!.elementPorts, graph.nodes.other!.region!.elementPorts]
  })
  await expect.poll(groupedModes).toEqual([['items'], ['items', 'grouped.item0.value']])
  await page.keyboard.press('Control+z')
  await expect.poll(groupedModes).toEqual([['items', 'grouped.item0.value'], ['items', 'grouped.item0.value']])
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(groupedModes).toEqual([['items'], ['items', 'grouped.item0.value']])
  const groupedAgain = await mark('grouped.item0.value', 'broadcast')
  await page.mouse.click(groupedAgain.x, groupedAgain.y, { button: 'right' })
  await page.locator('[data-item-id="core.repeat.element"]').click()
  await expect.poll(groupedModes).toEqual([['items', 'grouped.item0.value'], ['items', 'grouped.item0.value']])
  const groupedRestored = await mark('grouped.item0.value')
  await page.mouse.click(groupedRestored.x, groupedRestored.y)
  await picker.getByText('same every time', { exact: true }).click()
  await expect.poll(groupedModes).toEqual([['items'], ['items', 'grouped.item0.value']])
  await page.screenshot({ path: testInfo.outputPath('entered-group-same-every-time.png') })
  const point = await mark()
  await page.mouse.click(point.x, point.y)
  await expect(picker).toBeVisible()
  await expect(picker.getByText('each item', { exact: true })).toBeVisible()
  await expect(picker.getByText('same every time', { exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('entered-input-picker.png') })
  await picker.getByText('same every time', { exact: true }).click()
  await expect.poll(elements).toEqual([[], ['items', 'grouped.item0.value']])
  await page.keyboard.press('Control+z')
  await expect.poll(elements).toEqual([['items'], ['items', 'grouped.item0.value']])
  const held = await holdDisplayedScene(page)
  const beforeRedo = await mark()
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(elements).toEqual([[], ['items', 'grouped.item0.value']])
  await page.mouse.click(beforeRedo.x, beforeRedo.y)
  await expect(picker.locator('[data-item-id="core.repeat.broadcast"]')).toHaveAttribute('data-checked', '')
  await expect(picker.locator('[data-item-id="core.repeat.element"]')).not.toHaveAttribute('data-checked')
  await held.evaluate(release => release())
  await page.screenshot({ path: testInfo.outputPath('entered-input-redo.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  const updated = await mark('items', 'broadcast')
  await page.screenshot({ path: testInfo.outputPath('entered-input-same-every-time.png') })
  await page.mouse.click(updated.x, updated.y, { button: 'right' })
  await page.locator('[data-item-id="core.repeat.element"]').click()
  await expect.poll(elements).toEqual([['items'], ['items', 'grouped.item0.value']])
  expect(await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().boundaryNodes
    .find((node) => node.side === 'inputs')!.layout.rows.some((row) => row.kind === 'widget' && row.repeatPin?.port === 'single'))).toBe(false)
  const restored = await mark()
  await page.mouse.click(restored.x, restored.y)
  await picker.getByText('same every time', { exact: true }).click()
  await expect.poll(elements).toEqual([[], ['items', 'grouped.item0.value']])
  await page.getByTestId('graph-breadcrumb').getByRole('button', { name: 'Outer', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .find((node) => node.id === 'loop')?.layout.pins.find((pin) => pin.portId === 'items' && pin.direction === 'in')?.repeatChoice?.value)).toBe('broadcast')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .find((node) => node.id === 'loop')?.layout.pins.find((pin) => pin.address.port === 'grouped.item0.value' && pin.direction === 'in')?.repeatChoice?.value)).toBe('broadcast')
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    return app.dispatchEditTo(app.activeTab()!, { command: 'view.setSubgraphFrame', params: { graphId: 'shellBody', nodeId: 'loop', open: true } })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .find((node) => node.id === 'loop')?.layout.rows.find((row) => row.kind === 'widget' && row.repeatPin?.port === 'items')?.derivedValue)).toBe('broadcast')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .find((node) => node.id === 'loop')?.layout.rows.find((row) => row.kind === 'widget' && row.repeatPin?.port === 'grouped.item0.value')?.derivedValue)).toBe('broadcast')
  await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((node) => node.id === 'loop')!
    renderer.setViewport({ x: 60 - node.x, y: 100 - node.y, scale: 1 })
  })
  await page.screenshot({ path: testInfo.outputPath('frame-input-after-entered-choice.png') })
})

nativeTest('entered panel wire drops search, bind and undo the inserted node together', async ({ page }, testInfo) => {
  await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$))).*/, (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'panel-search', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await ready(page)
  expect(await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([
      { type: 'Consumer', displayName: 'Consumer', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'amount', type: { kind: 'concrete', name: 'INT' }, optional: false }] },
      { type: 'Producer', displayName: 'Producer', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'output', id: 'result', type: { kind: 'concrete', name: 'INT' } }] },
    ])
    const diagnostics = await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'panel-search', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: {
          box: { id: 'box', type: '#sub', values: {} }, receiver: { id: 'receiver', type: 'Consumer', values: {} },
          emptyReceiver: { id: 'emptyReceiver', type: 'Consumer', values: {} },
        }, links: {
          outside: { id: 'outside', from: { node: 'box', port: 'result' }, to: { node: 'receiver', port: 'amount' } },
          emptyOutside: { id: 'emptyOutside', from: { node: 'box', port: 'empty' }, to: { node: 'emptyReceiver', port: 'amount' } },
        }, nets: {}, reroutes: {} },
        sub: { id: 'sub', name: 'Amounts', keepUnusedPins: false, nextOrdinal: 1, nodes: {
          consumer: { id: 'consumer', type: 'Consumer', values: {} }, producer: { id: 'producer', type: 'Producer', values: {} },
        }, links: {}, nets: {}, reroutes: {}, boundary: { body: [
          { kind: 'input', id: 'bound', binds: { kind: 'port', node: 'consumer', port: 'amount' } },
          { kind: 'input', id: 'unbound', binds: { kind: 'unbound', type: { kind: 'concrete', name: 'INT' } } },
          { kind: 'output', id: 'result', binds: { kind: 'port', node: 'producer', port: 'result' } },
          { kind: 'output', id: 'empty', binds: { kind: 'unbound', type: { kind: 'concrete', name: 'INT' } } },
        ] } },
      }, view: { graphs: { sub: { nodes: { consumer: { position: { x: 260, y: 60 } }, producer: { position: { x: 500, y: 60 } } } } } } }, 'Panel search')
    const tab = app.activeTab()!
    tab.instancePath.set(['box'])
    tab.graphStack.set(['root', 'sub'])
    return diagnostics
  })).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().graphId)).toBe('sub')
  await page.getByTestId('canvas-fit-view').click()
  const graphs = () => page.evaluate(() => Object.fromEntries(Object.entries(window.__dinksterTest!.app.activeTab()!.store.doc.graphs)
    .map(([id, { actorCursors: _cursors, ...graph }]) => [id, graph])))
  for (const [side, item] of [['inputs', 'bound'], ['inputs', 'unbound'], ['outputs', 'result'], ['outputs', 'empty']] as const) {
    const before = await graphs()
    await expect.poll(() => page.evaluate(({ side, item }) =>
      window.__dinksterTest!.renderer!.getScene().boundaryNodes
        .find((node) => node.side === side)?.layout.pins.some((pin) => pin.portId === item) ?? false,
    { side, item })).toBe(true)
    const point = await page.evaluate(({ side, item }) => {
      const renderer = window.__dinksterTest!.renderer!
      const node = renderer.getScene().boundaryNodes.find((node) => node.side === side)!
      const pin = node.layout.pins.find((pin) => pin.portId === item)!
      const vp = renderer.getViewport()
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: rect.left + vp.x + (node.x + (side === 'outputs' ? 0 : node.layout.width)) * vp.scale,
        y: rect.top + vp.y + (node.y + pin.y) * vp.scale,
        dropX: rect.left + rect.width * 0.6, dropY: rect.top + rect.height * 0.75 }
    }, { side, item })
    await page.mouse.move(point.x, point.y)
    await page.mouse.down()
    await page.mouse.move(point.dropX, point.dropY, { steps: 5 })
    await page.screenshot({ path: testInfo.outputPath(`${side}-${item}-held.png`) })
    await page.mouse.up()
    await page.screenshot({ path: testInfo.outputPath(`${side}-${item}-drop.png`) })
    const palette = page.getByTestId('node-palette')
    if (side === 'outputs' && item === 'result') {
      await expect(palette).not.toBeVisible()
      await expect.poll(async () => (await graphs()).sub!.boundary!.body.find((row) => 'id' in row && row.id === item))
        .toBeUndefined()
      const detached = await graphs()
      expect(detached.root).toEqual({ ...before.root, links: { emptyOutside: before.root!.links.emptyOutside } })
      expect(detached.sub!.nodes).toEqual(before.sub!.nodes)
      await page.screenshot({ path: testInfo.outputPath('outputs-bound-detached.png') })
      await page.keyboard.press('Control+z')
      await expect.poll(graphs).toEqual(before)
      await page.screenshot({ path: testInfo.outputPath('outputs-bound-restored.png') })
      await page.keyboard.press('Control+Shift+z')
      await expect.poll(graphs).toEqual(detached)
      await page.keyboard.press('Control+z')
      await expect.poll(graphs).toEqual(before)
      continue
    }
    await expect(palette).toBeVisible()
    await expect(palette).toHaveAttribute('data-link-drop', side === 'inputs' ? 'in' : 'out')
    const picked = side === 'inputs' ? 'Consumer' : 'Producer'
    const excluded = side === 'inputs' ? 'Producer' : 'Consumer'
    await page.getByTestId('palette-search').fill(excluded)
    await expect(page.locator(`[data-key="entry:${excluded}"]`)).not.toBeVisible()
    await page.getByTestId('palette-search').fill(picked)
    await expect(page.locator(`[data-key="entry:${picked}"]`)).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`${side}-${item}-search.png`) })
    await page.locator(`[data-key="entry:${picked}"]`).click()
    await page.mouse.click(point.dropX, point.dropY)
    await expect.poll(() => page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.sub!.nodes).length)).toBe(3)
    const after = await graphs()
    expect(after.root).toEqual(before.root)
    const added = Object.keys(after.sub!.nodes).find((id) => before.sub!.nodes[id] === undefined)!
    expect(after.sub!.nodes[added]!.type).toBe(picked)
    const boundary = after.sub!.boundary!.body.find((entry) => 'id' in entry && entry.id === item)!
    const binding = { kind: 'port', node: added, port: side === 'inputs' ? 'amount' : 'result' }
    if (side === 'inputs' && item === 'bound') expect(boundary).toMatchObject({ binds: { kind: 'port', node: 'consumer', port: 'amount' }, alsoBinds: [binding] })
    else expect(boundary).toMatchObject({ binds: binding })
    await expect.poll(() => page.evaluate((id) => window.__dinksterTest!.renderer!.nodePresentationForPaint(id).opacity, added)).toBe(1)
    await page.screenshot({ path: testInfo.outputPath(`${side}-${item}-placed.png`) })
    await page.keyboard.press('Control+z')
    await expect.poll(graphs).toEqual(before)
    await page.keyboard.press('Control+Shift+z')
    await expect.poll(graphs).toEqual(after)
    await page.keyboard.press('Control+z')
    await expect.poll(graphs).toEqual(before)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(2)
  }
})

nativeTest('the Open in place toolbox makes room with spacing enabled without consuming Undo', async ({ page }) => {
  await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$))).*/, (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'opening-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await ready(page)
  expect(await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.settings.set('canvas.moveNodesAsideForSubgraphs', true)
    app.registerSchemas([{ type: 'Value', displayName: 'Value', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'int', type: { kind: 'concrete', name: 'INT' } }] }])
    return app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'toolbox-opening-room', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 3, nodes: {
          first: { id: 'first', type: '#sub', values: {} }, second: { id: 'second', type: '#sub', values: {} },
        }, links: {}, nets: {}, reroutes: {} },
        sub: { id: 'sub', name: 'Shared values', nextOrdinal: 3, nodes: {
          a: { id: 'a', type: 'Value', values: {} }, b: { id: 'b', type: 'Value', values: {} },
        }, links: {}, nets: {}, reroutes: {}, boundary: { body: [
          { kind: 'output', id: 'int', binds: { kind: 'port', node: 'b', port: 'int' } },
        ] } },
      }, view: { graphs: {
        root: { nodes: { first: { position: { x: 200, y: 100 } }, second: { position: { x: 380, y: 100 } } } },
        sub: { nodes: { a: { position: { x: 0, y: 0 } }, b: { position: { x: 200, y: 90 } } } },
      } } }, 'Toolbox opening')
  })).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(2)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
  await selectNode(page, 0)
  const button = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const entry = renderer.getToolboxLayout()!.buttons.find((entry) => entry.button.id === 'core.toggleSubgraphFrame')!
    const viewport = renderer.getViewport()
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + viewport.x + (entry.x + entry.size / 2) * viewport.scale,
      y: rect.top + viewport.y + (entry.y + entry.size / 2) * viewport.scale }
  })
  await page.mouse.click(button.x, button.y)
  await expect.poll(() => page.evaluate(() => {
    const nodes = window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs.root!.nodes!
    return { first: nodes.first!.position, second: nodes.second!.position, open: nodes.first!.frame?.open }
  })).toEqual({ first: { x: 200, y: 100 }, second: { x: 380, y: 25 }, open: true })
  expect(await page.evaluate(async () => window.__dinksterTest!.app.activeTab()!.store.undo())).toBe(false)
  await expect.poll(() => page.evaluate(() => {
    const nodes = window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs.root!.nodes!
    return { second: nodes.second!.position, open: nodes.first!.frame?.open ?? false }
  })).toEqual({ second: { x: 380, y: 25 }, open: true })
})

nativeTest('frame corners resize around stationary children, titles carry them, and breadcrumbs follow rename Undo', async ({ page }, testInfo) => {
  const scale = 0.15
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$))).*/, (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'editor-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await ready(page)
  expect(await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{ type: 'FrameChild', displayName: 'Child', category: 'test', source: 'v3', isOutputNode: false, body: [] }])
    return app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'frame-corner-history', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 1, nodes: { box: { id: 'box', type: '#sub', values: {} } }, links: {}, nets: {}, reroutes: {} },
        sub: { id: 'sub', name: 'Original name', nextOrdinal: 1,
          nodes: { inner: { id: 'inner', type: 'FrameChild', values: {} } },
          links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
      },
      view: { graphs: { root: { nodes: { box: { position: { x: 350, y: 180 }, frame: { open: true } } } },
        sub: { nodes: { inner: { position: { x: 100, y: 100 } } } } } },
    }, 'Frame history')
  })).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.frame !== undefined))).toBe(true)
  await page.evaluate((scale) => {
    window.__dinksterTest!.app.settings.set('canvas.detailMode', 'fixed')
    window.__dinksterTest!.app.settings.set('canvas.detailMinPercent', 15)
    window.__dinksterTest!.renderer!.setViewport({ x: 120, y: 100, scale })
  }, scale)
  const geometry = () => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'box')!
    return { x: node.x, y: node.y, width: node.layout.width, height: node.layout.height }
  })
  const child = () => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.source?.nodeId === 'inner')!
    return { x: node.x, y: node.y }
  })
  const before = await geometry()
  const childBefore = await child()
  const canvas = (await page.getByTestId('graph-canvas').boundingBox())!
  const drag = async (x: number, y: number, dx: number, dy: number) => {
    const sx = Math.round(canvas.x + 120 + x * scale), sy = Math.round(canvas.y + 100 + y * scale)
    await page.mouse.move(sx, sy)
    await page.mouse.down()
    await page.mouse.move(sx + dx * scale, sy + dy * scale, { steps: 5 })
    await page.mouse.up()
    await settleWorkflow(page)
  }
  for (const handle of ['nw', 'ne', 'se', 'sw']) {
    await page.evaluate(() => window.__dinksterTest!.controller!.setSelection([]))
    const west = handle.includes('w'), north = handle.includes('n')
    const x = west ? before.x - 1 / scale : before.x + before.width + 1 / scale
    const y = north ? before.y - 1 / scale : before.y + before.height + 1 / scale
    const dx = west ? -80 : 80, dy = north ? -40 : 40
    await drag(x, y, dx, dy)
    await expect.poll(geometry).toEqual({
      x: before.x + (west ? dx : 0), y: before.y + (north ? dy : 0),
      width: before.width + 80, height: before.height + 40,
    })
    expect(await child()).toEqual(childBefore)
    if (handle === 'nw') await page.screenshot({ path: testInfo.outputPath('frame-nw-expanded.png') })
    await drag(x + dx, y + dy, -dx, -dy)
    await expect.poll(geometry).toEqual(before)
    expect(await child()).toEqual(childBefore)
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await settleWorkflow(page)
    await expect.poll(geometry).toEqual(before)
  }
  await drag(before.x + before.width / 2, before.y + 12, 80, 40)
  await expect.poll(geometry).toEqual({ ...before, x: before.x + 80, y: before.y + 40 })
  expect(await child()).toEqual({ x: childBefore.x + 80, y: childBefore.y + 40 })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    await tab.store.undo()
    await app.dispatchTo(tab, { command: 'node.setTitle', params: { graphId: 'root', nodeId: 'box', title: 'Renamed filter' } })
    tab.instancePath.set([...tab.instancePath.get(), 'box'])
    tab.graphStack.set([...tab.graphStack.get(), 'sub'])
  })
  const breadcrumb = page.getByTestId('graph-breadcrumb')
  await expect(breadcrumb).toContainText('Renamed filter')
  await page.evaluate(async () => window.__dinksterTest!.app.activeTab()!.store.undo())
  await expect(breadcrumb).toContainText('Original name')
  await expect(breadcrumb).not.toContainText('Renamed filter')
  await expect(page.getByTestId('graph-canvas')).toBeVisible()
})

nativeTest('frame Repeat ignores leaving lists and entered choices edit only that occurrence', async ({ page }) => {
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'leaving-choice-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  expect(await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const type = { kind: 'concrete', name: 'INT' } as const
    app.registerSchemas([{ type: 'Values', displayName: 'Values', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'scalar', type }, { kind: 'output', id: 'list', type: { kind: 'list', element: type } }],
    }])
    return app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'leaving-choices', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 2, links: {}, nets: {}, reroutes: {}, nodes: {
        loop: { id: 'loop', type: '#body', values: { $times: 2 } },
        other: { id: 'other', type: '#body', values: { $times: 2 }, region: { kind: 'repeat', countPort: '$times' } },
      } },
      body: { id: 'body', name: 'Repeated values', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
        values: { id: 'values', type: 'Values', values: {} },
      }, boundary: { body: [
        { kind: 'output', id: 'scalar', binds: { kind: 'port', node: 'values', port: 'scalar' } },
        { kind: 'output', id: 'list', binds: { kind: 'port', node: 'values', port: 'list' } },
      ] } },
    }, view: { graphs: { root: { nodes: {
      loop: { position: { x: 100, y: 100 }, frame: { open: true } }, other: { position: { x: 1100, y: 100 } },
    } }, body: { nodes: { values: { position: { x: 300, y: 100 } } } } } } }, 'Leaving choices')
  })).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'loop')?.frame !== undefined)).toBe(true)
  await page.getByTestId('canvas-fit-view').click()
  const header = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((node) => node.id === 'loop')!
    const viewport = renderer.getViewport()
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + viewport.x + (node.x + 50) * viewport.scale,
      y: rect.top + viewport.y + (node.y + 15) * viewport.scale }
  })
  await page.mouse.click(header.x, header.y, { button: 'right' })
  await page.locator('[data-item-id="core.repeat"]').click()
  const repeat = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs['root']!.nodes['loop']!.region)
  await expect.poll(repeat).toEqual({ kind: 'repeat', countPort: '$times' })
  await page.keyboard.press('Control+z')
  await expect.poll(repeat).toBeUndefined()
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(repeat).toEqual({ kind: 'repeat', countPort: '$times' })
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    return app.dispatchTo(app.activeTab()!, { command: 'view.setSubgraphFrame', params: { graphId: 'root', nodeId: 'loop', open: false } })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === 'loop')?.frame)).toBeUndefined()
  const badge = await subgraphMarkPoint(page, 'loop')
  await page.mouse.dblclick(badge.x, badge.y)
  await expect(page.getByTestId('graph-breadcrumb')).toBeVisible()
  await page.getByTestId('canvas-fit-view').click()
  const point = async (port: string) => page.evaluate((port) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().boundaryNodes.find((node) => node.side === 'outputs')!
    const row = node.layout.rows.find((row) => row.kind === 'widget' && row.repeatPin?.port === port)
    if (row?.kind !== 'widget') throw new Error('Missing leaving mark')
    const viewport = renderer.getViewport()
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + viewport.x + (node.x + row.inset! + row.width! / 2) * viewport.scale,
      y: rect.top + viewport.y + (node.y + row.y + row.height / 2) * viewport.scale }
  }, port)
  const scalar = await point('scalar')
  await page.mouse.click(scalar.x, scalar.y)
  const picker = page.getByRole('menu')
  await expect(picker).toBeVisible()
  await expect(picker).not.toContainText("join the rounds' lists")
  await picker.getByText('last value', { exact: true }).click()
  const role = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.nodes.loop!.region!.outputRoles?.scalar?.kind ?? 'gather')
  await expect.poll(role).toBe('last')
  await page.keyboard.press('Control+z')
  await expect.poll(role).toBe('gather')
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(role).toBe('last')
  const list = await point('list')
  await page.mouse.click(list.x, list.y, { button: 'right' })
  await page.getByText("join the rounds' lists", { exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.nodes.loop!.region!.outputRoles?.list?.kind)).toBe('flatten')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.nodes.other!.region!.outputRoles)).toBeUndefined()
})

for (const keep of [false, true]) nativeTest(`Shift-disconnecting subgraph fan-out with Keep unused pins ${keep ? 'on' : 'off'} restores every wire with one Undo`, async ({ page }, testInfo) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  expect(await page.evaluate(async (keep) => {
    const app = window.__dinksterTest!.app
    const type = { kind: 'concrete', name: 'IMAGE' } as const
    app.registerSchemas([{
      type: 'Pass', displayName: 'Pass image', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'image', type, optional: false }, { kind: 'output', id: 'image', type }],
    }])
    return app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: crypto.randomUUID(), root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 10, nets: {}, reroutes: {}, nodes: {
          source: { id: 'source', type: 'Pass', values: {} }, box: { id: 'box', type: '#sub', values: {} },
          other: { id: 'other', type: '#sub', values: {} }, receiver2: { id: 'receiver2', type: 'Pass', values: {} },
          sink: { id: 'sink', type: 'Pass', values: {} }, receiver: { id: 'receiver', type: 'Pass', values: {} },
        }, links: {
          wall: { id: 'wall', from: { node: 'source', port: 'image' }, to: { node: 'box', port: 'input' } },
          ordinary: { id: 'ordinary', from: { node: 'source', port: 'image' }, to: { node: 'sink', port: 'image' } },
          outgoing: { id: 'outgoing', from: { node: 'box', port: 'output' }, to: { node: 'receiver', port: 'image' } },
          otherInput: { id: 'otherInput', from: { node: 'source', port: 'image' }, to: { node: 'other', port: 'input' } },
          otherOutput: { id: 'otherOutput', from: { node: 'other', port: 'output' }, to: { node: 'receiver2', port: 'image' } },
        } },
        sub: { id: 'sub', name: 'Image filter', keepUnusedPins: keep, nextOrdinal: 10, nets: {}, reroutes: {}, nodes: {
          inner: { id: 'inner', type: 'Pass', values: {} }, target: { id: 'target', type: 'Pass', values: {} },
          branch: { id: 'branch', type: 'Pass', values: {} },
        }, links: { ordinary: { id: 'ordinary', from: { node: 'inner', port: 'image' }, to: { node: 'target', port: 'image' } } },
        boundary: { body: [
          { kind: 'input', id: 'input', binds: { kind: 'port', node: 'branch', port: 'image' }, alsoBinds: [{ kind: 'port', node: 'inner', port: 'image' }] },
          { kind: 'output', id: 'output', binds: { kind: 'port', node: 'inner', port: 'image' } },
        ] } },
      },
      view: { graphs: {
        root: { nodes: { source: { position: { x: 60, y: 100 } }, box: { position: { x: 400, y: 100 }, frame: { open: true } }, sink: { position: { x: 60, y: 420 } }, receiver: { position: { x: 1150, y: 100 } },
          other: { position: { x: 400, y: 620 } }, receiver2: { position: { x: 840, y: 620 } } } },
        sub: { nodes: { inner: { position: { x: 40, y: 80 } }, target: { position: { x: 330, y: 400 } }, branch: { position: { x: 330, y: 240 } } } },
      } },
    }, 'Subgraph wire removal')
  }, keep)).toEqual([])
  await expect.poll(() => page.evaluate(() => 'settle' in window.__dinksterTest!.app.activeTab()!.store)).toBe(true)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(9)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.8 }))
  let before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs)
  await openRailPanel(page, 'Problems')
  await page.screenshot({ path: testInfo.outputPath('wall-wires-before.png') })
  const other = await nodePoint(page, await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.findIndex((node) => node.id === 'other')))
  await page.mouse.click(other.x, other.y, { button: 'right' })
  const switchItem = page.locator('[data-item-id="core.boundary.keepUnusedPins"]')
  await expect(switchItem).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('wall-pin-menu.png') })
  await page.keyboard.press('Escape')
  await page.getByTestId('graph-canvas').click({ position: { x: 800, y: 650 } })
  if (!keep) {
    const point = (where: 'source' | 'bare' | 'pending' | 'inside') => page.evaluate((where) => {
      const renderer = window.__dinksterTest!.renderer!
      const scene = renderer.getScene()
      const frame = scene.nodes.find((node) => node.id === 'box')!
      const target = where === 'source' ? scene.nodes.find((node) => node.id === 'sink')!
        : where === 'inside' ? scene.nodes.find((node) => node.source?.nodeId === 'target')! : frame
      const pin = target.layout.pins.find((pin) => where === 'source' ? pin.direction === 'out'
        : pin.portId === 'image' && pin.direction === 'in')
      const x = target.x + (where === 'source' ? target.layout.width : 0)
      const y = target.y + (where === 'bare' ? target.layout.height * 0.75 : pin!.y)
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      const viewport = renderer.getViewport()
      return { x: rect.left + viewport.x + x * viewport.scale, y: rect.top + viewport.y + y * viewport.scale }
    }, where)
    const drag = async (from: Awaited<ReturnType<typeof point>>, to: Awaited<ReturnType<typeof point>>) => {
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 12 })
      await page.mouse.up()
    }
    const binding = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.sub!.boundary!.body
      .find((row) => row.kind === 'input' && row.id === 'image'))
    await drag(await point('source'), await point('bare'))
    await expect.poll(binding).toMatchObject({ binds: { kind: 'unbound' } })
    await page.screenshot({ path: testInfo.outputPath('bare-wall-pending.png') })
    await drag(await point('pending'), await point('inside'))
    await expect.poll(binding).toMatchObject({ binds: { node: 'target', port: 'image' } })
    await page.screenshot({ path: testInfo.outputPath('bare-wall-bound.png') })
    const wall = await point('pending')
    await page.keyboard.down('Shift')
    await page.mouse.move(wall.x, wall.y)
    await page.mouse.down()
    await page.mouse.move(wall.x + 20, wall.y, { steps: 3 })
    const interior = await page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!
      const frame = renderer.getScene().nodes.find((node) => node.id === 'box')!
      const viewport = renderer.getViewport()
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { x: rect.left + viewport.x + (frame.x + frame.layout.width - 40) * viewport.scale,
        y: rect.top + viewport.y + (frame.y + frame.layout.height - 40) * viewport.scale }
    })
    await page.mouse.move(interior.x, interior.y, { steps: 8 })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await expect.poll(binding).toBeUndefined()
    await page.screenshot({ path: testInfo.outputPath('bare-wall-gone.png') })
    for (let undo = 0; undo < 3; undo++) await page.keyboard.press('Control+z')
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.sub!.boundary)).toEqual(before.sub!.boundary)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.links)).toEqual(before.root!.links)
    before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs)
  }
  for (const source of ['source', 'inner', 'input-open', 'output-open', 'entered', 'input-entered', 'output-entered']) {
    if (source === 'entered') {
      const mark = await subgraphMarkPoint(page, 'box')
      await page.mouse.dblclick(mark.x, mark.y)
      await expect(page.getByTestId('graph-breadcrumb')).toBeVisible()
      await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 300, y: 0, scale: 0.8 }))
    }
    const entered = source === 'entered' || source.endsWith('entered')
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().graphId)).toBe(entered ? 'sub' : 'root')
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links.length)).toBe(entered ? 4 : 9)
    const linkCount = await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links.length)
    if (source === 'entered') await page.screenshot({ path: testInfo.outputPath('wall-entered-before.png') })
    if (source === 'inner' || source === 'entered') {
      const point = await page.evaluate(() => {
        const renderer = window.__dinksterTest!.renderer!
        const link = renderer.getScene().links.find((link) => link.boundary && (link.to.kind === 'boundary' ? link.to.side === 'outputs' : link.to.kind === 'port' && link.to.port === 'output'))!
        const viewport = renderer.getViewport()
        const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
        return { x: rect.left + viewport.x + (link.x1 + link.x2) / 2 * viewport.scale,
          y: rect.top + viewport.y + (link.y1 + link.y2) / 2 * viewport.scale }
      })
      await page.mouse.click(point.x, point.y, { button: 'right' })
      await page.locator('[data-item-id="core.link.delete"]').click()
      await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links.length)).toBeLessThan(linkCount)
      expect(await page.evaluate(() => !!window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.links.otherOutput)).toBe(keep)
      expect(await page.evaluate(() => !!window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.links.outgoing)).toBe(keep)
      await page.screenshot({ path: testInfo.outputPath(`wall-delete-${source}-after.png`) })
      await page.getByTestId('graph-canvas').focus()
      await page.keyboard.press('Control+z')
      await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links.length)).toBe(linkCount)
      expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs)).toEqual(before)
      await expect(page.getByText(/was disconnected in 1 other place/)).toHaveCount(0)
    }
    const point = await page.evaluate((source) => {
      const renderer = window.__dinksterTest!.renderer!
      const scene = renderer.getScene()
      const viewport = renderer.getViewport()
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      const wall = source.startsWith('input-') || source.startsWith('output-')
      const input = source.startsWith('input-')
      const side = input ? 'inputs' : 'outputs'
      const item = input ? 'input' : 'output'
      const node = wall && source.endsWith('entered') ? scene.boundaryNodes.find((node) => node.side === side)!
        : scene.nodes.find((node) => wall ? node.id === 'box' : node.id === (source === 'entered' ? 'inner' : source) || node.source?.nodeId === source)!
      const pin = node.layout.pins.find((pin) => wall ? pin.portId === item : pin.direction === 'out')!
      const x = node.x + (pin.direction === 'in' ? 0 : node.layout.width)
      return { x: rect.left + viewport.x + x * viewport.scale,
        y: rect.top + viewport.y + (node.y + pin.y) * viewport.scale,
        inward: wall && source.endsWith('open') ? (input ? 20 : -20) : 0,
        emptyX: wall && source.endsWith('open') ? rect.left + viewport.x + (node.x + node.layout.width - 40) * viewport.scale : rect.left + 950,
        emptyY: wall && source.endsWith('open') ? rect.top + viewport.y + (node.y + node.layout.height - 40) * viewport.scale : rect.top + 650 }
    }, source)
    await page.keyboard.down('Shift')
    await page.mouse.move(point.x, point.y)
    await page.mouse.down()
    if (point.inward !== 0) await page.mouse.move(point.x + point.inward, point.y, { steps: 3 })
    await page.mouse.move(point.emptyX, point.emptyY, { steps: 8 })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    const graph = source === 'source' ? 'root' : 'sub'
    const inputWall = source.startsWith('input-')
    const outputWall = source.startsWith('output-')
    await expect.poll(() => page.evaluate((graph) => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs[graph]!.links), graph)).toEqual(graph === 'root' ? ['outgoing', 'otherOutput'] : inputWall || outputWall ? ['ordinary'] : [])
    if (graph === 'sub' && !keep) {
      const text = `A wire ${inputWall ? 'into' : 'out of'} Image filter was disconnected in 1 other place.`
      await expect(page.getByText(text, { exact: true }).last()).toBeVisible()
      await expect.poll(() => page.evaluate((lost) => Object.hasOwn(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.links, lost), inputWall ? 'otherInput' : 'otherOutput')).toBe(false)
    }
    if (graph === 'sub') await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.sub!.boundary!.body
      .filter((entry) => entry.kind === 'output'))).toEqual(inputWall ? before.sub!.boundary!.body.filter((entry) => entry.kind === 'output') : !keep ? [] : [
        { kind: 'output', id: 'output', displayName: 'image', binds: { kind: 'unbound', type: { kind: 'concrete', name: 'IMAGE' } } },
      ])
    if (inputWall) await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.sub!.boundary!.body
      .filter((entry) => entry.kind === 'input'))).toEqual(!keep ? [] : [
        { kind: 'input', id: 'input', displayName: 'image', binds: { kind: 'unbound', type: { kind: 'concrete', name: 'IMAGE' } } },
      ])
    if (keep && source.endsWith('open')) await expect.poll(() => page.evaluate((input) => {
      const renderer = window.__dinksterTest!.renderer!
      const frame = renderer.getScene().nodes.find((node) => node.id === 'box')!
      const pin = frame.layout.pins.find((pin) => pin.portId === (input ? 'input' : 'output'))!
      const viewport = renderer.getViewport()
      return document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect().top + viewport.y + (frame.y + pin.y) * viewport.scale
    }, inputWall)).toBe(point.y)
    await page.screenshot({ path: testInfo.outputPath(`wall-${source}-after.png`) })
    if (graph === 'sub' && !keep) {
      await page.getByTestId('graph-canvas').focus()
    }
    await page.keyboard.press('Control+z')
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs)).toEqual(before)
    await expect(page.getByText(/was disconnected in 1 other place/)).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().links.length)).toBe(linkCount)
    if (source === 'inner') await page.screenshot({ path: testInfo.outputPath('wall-open-one-undo.png') })
  }
  await page.screenshot({ path: testInfo.outputPath('wall-wires-one-undo.png') })
})

nativeTest('keyboard and menu mode changes across frames edit selected definitions atomically', async ({ page }, testInfo) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  expect(await page.evaluate(() => window.__dinksterTest!.app.openDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'frame-keyboard-mode', root: 'root',
    graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
        first: { id: 'first', type: '#body', values: {} },
        second: { id: 'second', type: '#holder', values: {} },
        a: { id: 'a', type: '#atom', values: {} },
      } },
      body: { id: 'body', name: 'Body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, boundary: { body: [] }, nodes: {
        a: { id: 'a', type: '#atom', values: {}, mode: 'bypassed' },
        b: { id: 'b', type: '#atom', values: {} },
      } },
      holder: { id: 'holder', name: 'Nested body', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, boundary: { body: [] }, nodes: {
        nested: { id: 'nested', type: '#body', values: {} },
      } },
      atom: { id: 'atom', name: 'Amount', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {}, boundary: { body: [] } },
    },
    view: { graphs: {
      root: { nodes: { first: { position: { x: 60, y: 100 }, frame: { open: true } },
        second: { position: { x: 800, y: 100 }, frame: { open: true } }, a: { position: { x: 480, y: 700 } } } },
      body: { nodes: { a: { position: { x: 30, y: 180 } }, b: { position: { x: 280, y: 240 } } } },
      holder: { nodes: { nested: { position: { x: 30, y: 40 }, frame: { open: true } } } },
    } },
  }, 'Frame keyboard modes'))).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .filter((node) => node.source?.nodeId === 'a').length)).toBe(2)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.65 }))
  const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
  const points = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const viewport = renderer.getViewport()
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return renderer.getScene().nodes.filter((node) => node.source?.instancePath[0] === 'first').map((node) => ({
      x: rect.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
      y: rect.top + (node.y + node.layout.headerHeight / 2) * viewport.scale + viewport.y,
    }))
  })
  expect(points).toHaveLength(2)
  await page.mouse.click(points[0]!.x, points[0]!.y)
  await page.keyboard.down('Shift')
  await page.mouse.click(points[1]!.x, points[1]!.y)
  await page.keyboard.up('Shift')
  for (const [shortcut, mode] of [['Control+b', 'bypassed'], ['Control+m', 'muted']] as const) {
    await page.keyboard.press(shortcut)
    await expect.poll(() => page.evaluate(() => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.body!.nodes)
      .map((node) => node.mode))).toEqual([mode, mode])
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root)).toEqual(before.graphs.root)
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
      .filter((node) => node.source?.graphId === 'body').map((node) => node.node.mode))).toEqual([mode, mode, mode, mode])
    await page.screenshot({ path: testInfo.outputPath(`frame-keyboard-${mode}.png`) })
    await page.keyboard.press(shortcut)
    await expect.poll(() => page.evaluate(() => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.body!.nodes)
      .map((node) => node.mode))).toEqual(['active', 'active'])
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs)).toEqual(before.graphs)
  }
  const ids = await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .filter((node) => node.source?.nodeId === 'a').map((node) => node.id))
  const select = async (nodeIds: string[]) => {
    await page.getByTestId('graph-canvas').click({ position: { x: 20, y: 400 } })
    for (const [index, id] of nodeIds.entries()) {
      const point = await page.evaluate((id) => {
        const renderer = window.__dinksterTest!.renderer!
        const node = renderer.getScene().nodes.find((node) => node.id === id)!
        const viewport = renderer.getViewport()
        const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
        return { x: rect.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x,
          y: rect.top + (node.y + node.layout.headerHeight / 2) * viewport.scale + viewport.y }
      }, id)
      if (index > 0) await page.keyboard.down('Shift')
      await page.mouse.click(point.x, point.y)
      if (index > 0) await page.keyboard.up('Shift')
    }
    await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', String(nodeIds.length))
  }
  const modes = () => page.evaluate(() => {
    const graphs = window.__dinksterTest!.app.activeTab()!.store.doc.graphs
    return [graphs.root!.nodes.a!.mode ?? 'active', graphs.body!.nodes.a!.mode ?? 'active',
      graphs.body!.nodes.b!.mode ?? 'active', graphs.root!.nodes.first!.mode ?? 'active']
  })
  await select(['a', ...ids])
  for (const [shortcut, mode] of [['Control+b', 'bypassed'], ['Control+m', 'muted']] as const) {
    await page.keyboard.press(shortcut)
    await expect.poll(modes).toEqual([mode, mode, 'active', 'active'])
    await page.keyboard.press(shortcut)
    await expect.poll(modes).toEqual(['active', 'active', 'active', 'active'])
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs)).toEqual(before.graphs)
  }
  await select(['first'])
  await page.keyboard.press('Control+m')
  await expect.poll(modes).toEqual(['active', 'bypassed', 'active', 'muted'])
  await page.keyboard.press('Control+z')
  await select(['first', ids[0]!])
  await page.keyboard.press('Control+m')
  await expect.poll(modes).toEqual(['active', 'muted', 'active', 'muted'])
  await page.keyboard.press('Control+z')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs)).toEqual(before.graphs)
  await select(['a', ids[0]!])
  await page.keyboard.press('Control+b')
  await expect.poll(modes).toEqual(['bypassed', 'bypassed', 'active', 'active'])
  await page.screenshot({ path: testInfo.outputPath('mixed-frame-keyboard-bypassed.png') })
  await page.keyboard.press('Control+z')
  const outside = await nodePoint(page, await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.findIndex((node) => node.id === 'a')))
  await page.mouse.click(outside.x, outside.y, { button: 'right' })
  await page.locator('[data-item-id="core.node.mode"]').hover()
  await expect(page.locator('[data-item-id="core.node.mode.active"]')).not.toHaveAttribute('data-checked')
  await expect(page.locator('[data-item-id="core.node.mode.bypassed"]')).not.toHaveAttribute('data-checked')
  await page.locator('[data-item-id="core.node.mode.muted"]').click()
  await expect.poll(modes).toEqual(['muted', 'muted', 'active', 'active'])
  const modeButton = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const button = renderer.getToolboxLayout()!.buttons.find((entry) => entry.button.id === 'core.mode')!
    const viewport = renderer.getViewport()
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + (button.x + button.size / 2) * viewport.scale + viewport.x,
      y: rect.top + (button.y + button.size / 2) * viewport.scale + viewport.y }
  })
  await page.mouse.click(modeButton.x, modeButton.y)
  await expect(page.locator('[data-item-id="core.node.mode.muted"]')).toHaveAttribute('data-checked', '')
  await page.locator('[data-item-id="core.node.mode.active"]').click()
  await expect.poll(modes).toEqual(['active', 'active', 'active', 'active'])
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs)).toEqual(before.graphs)
  await page.screenshot({ path: testInfo.outputPath('frame-keyboard-mode-restored.png') })
})

nativeTest('Repeat bypass shortcut shows its refusal without adding a workflow Problem', async ({ page }, testInfo) => {
  await page.route('**/api/**', (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'repeat-mode', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    window.__dinksterTest!.app.registerSchemas([{
      type: 'Int', displayName: 'Int', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'value', type: { kind: 'concrete', name: 'INT' } }],
    }])
    const diagnostics = await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'repeat-mode', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
          repeat: { id: 'repeat', type: '#body', values: { $times: 3 }, region: { kind: 'repeat', countPort: '$times' } },
        } },
        body: { id: 'body', name: 'Repeat values', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
          nodes: { inner: { id: 'inner', type: 'Int', values: {} } }, boundary: { body: [
            { kind: 'output', id: 'result', binds: { kind: 'port', node: 'inner', port: 'value' } },
          ] } },
      },
      view: { graphs: { root: { nodes: { repeat: { position: { x: 100, y: 150 } } } } } },
    }, 'Repeat mode')
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(1)
  await selectNode(page)
  const before = await page.evaluate(() => ({ document: window.__dinksterTest!.app.activeTab()!.store.doc,
    problems: window.__dinksterTest!.app.problems.get() }))
  await page.keyboard.press('Control+b')
  const refusal = page.getByTestId('gesture-refusal-toast')
  await expect(refusal).toHaveText('A repeating frame cannot be bypassed. Mute it instead.')
  const nodeBottom = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes[0]!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return canvas.top + viewport.y + (node.y + node.layout.height) * viewport.scale
  })
  await expect.poll(async () => (await refusal.boundingBox())!.y).toBeGreaterThan(nodeBottom)
  await page.screenshot({ path: testInfo.outputPath('repeat-bypass-refusal-below.png') })
  expect(await page.evaluate(() => ({ document: window.__dinksterTest!.app.activeTab()!.store.doc,
    problems: window.__dinksterTest!.app.problems.get() }))).toEqual(before)
  await refusal.getByRole('button', { name: 'Dismiss refusal message' }).click()
  await expect(refusal).toBeHidden()
  await page.keyboard.press('Control+m')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.nodes.repeat!.mode)).toBe('muted')
})

nativeTest('an unresolved Repeat output can change collection mode and clears its error when typed', async ({ page }, testInfo) => {
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const diagnostics = await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'unknown-collect', root: 'root',
      graphs: {
        root: { id: 'root', name: 'Root', nextOrdinal: 1, links: {}, nets: {}, reroutes: {}, nodes: {
          repeat: { id: 'repeat', type: '#body', values: { $times: 2 }, region: { kind: 'repeat', countPort: '$times' } },
          typed: { id: 'typed', type: 'dinkster.utilities.primitive_int', values: { value: 0 } },
        } },
        body: { id: 'body', name: 'Only if rounds', nextOrdinal: 1, links: {}, nets: {}, reroutes: {},
          nodes: { gate: { id: 'gate', type: 'dinkster.utilities.only_if', values: { condition: true } } },
          boundary: { body: [{ kind: 'output', id: 'value', binds: { kind: 'port', node: 'gate', port: 'value' } }] } },
      },
      view: { graphs: { root: { nodes: { repeat: { position: { x: 180, y: 180 } } } } } },
    }, 'Unknown collect')
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(2)
  const output = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((node) => node.id === 'repeat')!
    const pin = node.layout.pins.find((pin) => pin.direction === 'out' && !pin.widgetTap)!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: canvas.left + viewport.x + (node.x + node.layout.width) * viewport.scale,
      y: canvas.top + viewport.y + (node.y + pin.y) * viewport.scale }
  })
  await page.mouse.click(output.x, output.y, { button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'collect into a list', exact: true })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: "join the rounds' lists", exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('unknown-collect-menu.png') })
  await page.getByRole('menuitem', { name: 'last value', exact: true }).click()
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.nodes.repeat!.region?.outputRoles?.value?.kind)).toBe('last')
  await expect(page.getByRole('menuitem', { name: 'last value', exact: true })).toBeHidden()
  await page.keyboard.press('Control+z')
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.nodes.repeat!.region?.outputRoles?.value)).toBeUndefined()
  const collectionProblems = () => page.evaluate(() => {
    const app = window.__dinksterTest!.app
    return [...app.problems.get(), ...app.solveDiagnostics.get()].filter((problem) => problem.code === 'dinksterGraph.gatherNonConcrete').length
  })
  await expect.poll(collectionProblems).toBe(1)
  await page.getByRole('button', { name: /^Run/ }).first().click()
  await expect.poll(collectionProblems).toBe(1)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const boundary = await app.dispatchTo(tab, { command: 'boundary.addItem', params: {
      graphId: 'body', side: 'inputs', node: 'gate', port: 'value', itemId: 'source',
    } })
    if (!boundary.ok) throw new Error(JSON.stringify(boundary.diagnostics))
    const wire = await app.dispatchTo(tab, { command: 'link.connect', params: {
      graphId: 'root', from: { node: 'typed', port: 'INT' }, to: { node: 'repeat', port: 'source' },
    } })
    if (!wire.ok) throw new Error(JSON.stringify(wire.diagnostics))
  })
  await expect.poll(collectionProblems).toBe(0)
  await page.keyboard.press('Control+z')
  await expect.poll(collectionProblems).toBe(1)
})

async function ready(page: Page, mockLegacyDiscovery = false): Promise<void> {
  if (mockLegacyDiscovery) {
    await page.route('/system_stats', (route) =>
      route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }),
    )
    await page.route('/object_info', (route) => route.fulfill({ json: {} }))
  }
  await page.goto('/')
  await waitForWorkspaceReady(page)
}

async function nodePoint(page: Page, index = 0): Promise<{ id: string; x: number; y: number }> {
  await expect.poll(() => page.evaluate((index) =>
    window.__dinksterTest!.renderer!.getScene().nodes[index] !== undefined, index)).toBe(true)
  const point = await page.evaluate((index) => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes[index]!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const x = canvas.left + (node.x + node.layout.width / 2) * viewport.scale + viewport.x
    const y = canvas.top + (node.y + node.layout.headerHeight / 2) * viewport.scale + viewport.y
    // Fail loudly when an overlay (minimap, dock, toolbox) covers the click
    // point: a swallowed click silently leaves the selection empty and every
    // downstream assertion times out with no explanation.
    const covering = document.elementFromPoint(x, y)
    if (covering?.getAttribute('data-testid') !== 'graph-canvas') {
      throw new Error(`node ${node.id} header center (${x}, ${y}) is covered by ${covering?.tagName}[data-testid=${covering?.getAttribute('data-testid')}] instead of the graph canvas`)
    }
    return { id: node.id, x, y }
  }, index)
  return point
}

async function selectNode(page: Page, index = 0, modifiers: readonly ('Control' | 'Shift')[] = []): Promise<string> {
  const point = await nodePoint(page, index)
  for (const modifier of modifiers) await page.keyboard.down(modifier)
  await page.mouse.click(point.x, point.y)
  for (const modifier of [...modifiers].reverse()) await page.keyboard.up(modifier)
  return point.id
}

async function extractSelected(page: Page): Promise<void> {
  const before = await page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs).length)
  await page.keyboard.press('Control+Shift+E')
  await expect(page.getByTestId('subgraph-extract-prompt')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs).length)).toBe(before + 1)
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined

function stripDynamicStateCursors(value: unknown): void {
  const state = record(value)
  if (!state) return
  delete state['seq']
  const memberState = record(state['memberState'])
  for (const scopeValue of Object.values(memberState ?? {})) {
    const scope = record(scopeValue)
    for (const nestedState of Object.values(scope ?? {})) stripDynamicStateCursors(nestedState)
  }
}

/** Remove only declared allocator cursor positions; all semantic and view data stays exact. */
function withoutAllocatorCursors(document: unknown): unknown {
  const normalized = structuredClone(document)
  const normalizedRecord = record(normalized)!
  const graphs = record(normalizedRecord['graphs'])!
  for (const graphValue of Object.values(graphs)) {
    const graph = record(graphValue)!
    delete graph['nextOrdinal']
    delete graph['actorCursors']
    const nodes = record(graph['nodes'])
    for (const nodeValue of Object.values(nodes ?? {})) {
      const dynamic = record(record(nodeValue)?.['dynamic'])
      for (const state of Object.values(dynamic ?? {})) stripDynamicStateCursors(state)
    }
  }
  delete normalizedRecord['surfaceSeq']
  const viewGraphs = record(record(normalizedRecord['view'])?.['graphs'])
  for (const graphView of Object.values(viewGraphs ?? {})) delete record(graphView)?.['groupSeq']
  return normalized
}

function expectRetainedGraphOrdinals(undone: unknown, highWater: unknown): void {
  const undoneGraphs = record(record(undone)?.['graphs'])!
  const highWaterGraphs = record(record(highWater)?.['graphs'])!
  for (const [graphId, graphValue] of Object.entries(undoneGraphs)) {
    const ordinal = record(graphValue)?.['nextOrdinal']
    const retained = record(highWaterGraphs[graphId])?.['nextOrdinal']
    expect(ordinal, `${graphId} nextOrdinal must retain its post-command high-water mark`)
      .toBe(retained)
  }
}

nativeTest('places empty subgraphs from the command and menu without leaving the parent viewport', async ({ page }, testInfo) => {
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'empty-subgraph-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await ready(page, true)
  for (const depth of ['root', 'nested']) {
    let lastNodeId = ''
    for (const path of ['command', 'menu']) {
      await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 47, y: -31, scale: 0.8 }))
      const before = await page.evaluate(() => {
        const tab = window.__dinksterTest!.app.activeTab()!
        const stack = tab.graphStack.get()
        const graphId = stack.at(-1)!
        const canvas = document.querySelector('[data-testid=graph-canvas]')!
        return { stack, path: tab.instancePath.get(), graphId,
          nodes: Object.keys(tab.store.doc.graphs[graphId]!.nodes),
          viewport: window.__dinksterTest!.renderer!.getViewport(),
          width: canvas.clientWidth, height: canvas.clientHeight }
      })
      const point = { x: 170, y: 210 }
      if (path === 'command') {
        await page.getByTestId('topbar-search').click()
        await page.getByTestId('universal-search-input').fill('> Create empty subgraph')
        await page.locator('[data-group="core.commands"] [role="option"]', { hasText: 'Create empty subgraph' }).click()
      } else {
        const box = await page.getByTestId('graph-canvas').boundingBox()
        if (!box) throw new Error('graph canvas has no bounds')
        await page.mouse.click(box.x + point.x, box.y + point.y, { button: 'right' })
        await page.locator('[data-item-id="core.canvas.createSubgraph"]').click()
        await expect(page.getByTestId('context-menu')).toBeHidden()
      }
      await expect.poll(() => page.evaluate((graphId) =>
        Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs[graphId]!.nodes).length,
      before.graphId)).toBe(before.nodes.length + 1)
      await settleWorkflow(page)
      const after = await page.evaluate((before) => {
        const tab = window.__dinksterTest!.app.activeTab()!
        const graph = tab.store.doc.graphs[before.graphId]!
        const nodeId = Object.keys(graph.nodes).find((id) => !before.nodes.includes(id))!
        return { stack: tab.graphStack.get(), path: tab.instancePath.get(), nodeId,
          position: tab.store.doc.view.graphs[before.graphId]!.nodes[nodeId]!.position,
          viewport: window.__dinksterTest!.renderer!.getViewport() }
      }, before)
      expect(after.stack).toEqual(before.stack)
      expect(after.path).toEqual(before.path)
      expect(after.viewport).toEqual(before.viewport)
      const screenPoint = path === 'command' ? { x: before.width / 2, y: before.height / 2 } : point
      const expected = {
        x: (screenPoint.x - before.viewport.x) / before.viewport.scale,
        y: (screenPoint.y - before.viewport.y) / before.viewport.scale,
      }
      expect(after.position).toEqual(path === 'menu' ? { x: Math.round(expected.x), y: Math.round(expected.y) } : expected)
      await expect.poll(() => page.evaluate((id) =>
        window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === id), after.nodeId)).toBe(true)
      await page.screenshot({ path: testInfo.outputPath(`${depth}-${path}.png`) })
      lastNodeId = after.nodeId
    }
    const mark = await subgraphMarkPoint(page, lastNodeId)
    await page.mouse.dblclick(mark.x, mark.y)
    await expect.poll(() => page.evaluate(() =>
      window.__dinksterTest!.app.activeTab()!.graphStack.get().length)).toBe(depth === 'root' ? 2 : 3)
    await expect(page.getByTestId('graph-breadcrumb')).toBeVisible()
  }
})

test('previews and removes root-unreachable subgraph definitions', async ({ page }, testInfo) => {
  await ready(page, true)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'subgraph-cleanup-e2e', root: 'root',
      graphs: {
        root: {
          id: 'root', name: 'Root',
          nodes: {
            used: { id: 'used', type: '#used', values: {} },
            usedSecond: { id: 'usedSecond', type: '#usedSecond', values: {} },
            usedThird: { id: 'usedThird', type: '#usedThird', values: {} },
          },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 4,
        },
        used: { id: 'used', name: 'Shared controls', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 },
        usedSecond: { id: 'usedSecond', name: 'Shared detail', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 },
        usedThird: { id: 'usedThird', name: 'Shared finish', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 },
        orphanParent: {
          id: 'orphanParent', name: 'Old experiment',
          nodes: { nested: { id: 'nested', type: '#orphanChild', values: {} } },
          links: {}, nets: {}, reroutes: {}, nextOrdinal: 2,
        },
        orphanChild: {
          id: 'orphanChild', name: 'Old detail',
          nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
        },
        orphanWithAnIntentionallyLongDefinitionIdentifierThatMustWrapWithoutClipping: {
          id: 'orphanWithAnIntentionallyLongDefinitionIdentifierThatMustWrapWithoutClipping',
          name: 'Archived experiment with an intentionally long name that must remain readable',
          nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1,
        },
      },
      view: { graphs: {
        root: { nodes: {
          used: { position: { x: 120, y: 120 } },
          usedSecond: { position: { x: 360, y: 120 } },
          usedThird: { position: { x: 600, y: 120 } },
        } },
        used: { nodes: {} },
        usedSecond: { nodes: {} },
        usedThird: { nodes: {} },
        orphanParent: { nodes: { nested: { position: { x: 100, y: 100 } } } },
        orphanChild: { nodes: {} },
        orphanWithAnIntentionallyLongDefinitionIdentifierThatMustWrapWithoutClipping: { nodes: {} },
      } },
    }, 'Subgraph cleanup')
    const app = window.__dinksterTest!.app as any
    app.dock.setOpen('right', false)
    app.shell.statusBarVisible.set(false)
  })
  await page.waitForFunction(() => 'status' in window.__dinksterTest!.app.activeTab()!.store)

  await page.getByTestId('topbar-search').click()
  await page.getByTestId('universal-search-input').fill('> Manage subgraph definitions')
  await page.locator('[data-group="core.commands"] [role="option"]', { hasText: 'Manage subgraph definitions' }).click()
  const dialog = page.locator('[data-modal="subgraph-definitions"]')
  await expect(dialog).toBeVisible()
  const unused = page.getByTestId('unused-subgraph-list')
  await expect(unused.locator('.subgraph-definition-row')).toHaveCount(3)
  await expect(unused).toHaveAttribute('aria-label', '3 unreachable subgraph definitions')
  await expect(unused).toHaveAttribute('aria-describedby', 'subgraph-unused-scroll-hint')
  await expect(dialog.locator('#subgraph-unused-scroll-hint')).toHaveText('3 definitions are in this cleanup set. Scroll to review every row.')
  await expect(unused).toHaveAttribute('tabindex', '0')
  expect(await unused.ariaSnapshot()).not.toContain('banner')
  await expect(dialog).toContainText('Old experiment')
  await expect(dialog).toContainText('Old detail')
  await expect(dialog).toContainText('orphanWithAnIntentionallyLongDefinitionIdentifierThatMustWrapWithoutClipping')
  await expect(dialog).toContainText('Retained definitions (3)')
  const orphan = dialog.locator('[data-definition-id="orphanParent"]')
  await expect(orphan.locator('[data-state="unreachable"]')).toHaveText('Unreachable')
  await expect(orphan.locator('.subgraph-definition-facts')).toContainText('Body nodes1')
  await expect(orphan.locator('[aria-label="Nested definitions used by Old experiment"]')).toContainText('Old detailorphanChild')
  const retainedSummary = dialog.locator('[data-surface="retained-definitions"] summary')
  await retainedSummary.focus()
  await page.keyboard.press('Enter')
  const retainedList = dialog.locator('[aria-label="3 retained subgraph definitions"]')
  const retainedRow = dialog.locator('[data-definition-id="usedThird"]')
  await expect(retainedList).toBeVisible()
  await expect(retainedList).toHaveAttribute('aria-describedby', 'subgraph-retained-scroll-hint')
  await expect(dialog.locator('#subgraph-retained-scroll-hint')).toHaveText('3 definitions are retained. Scroll to review every row.')
  await expect(dialog.locator('[data-definition-id="used"] [data-state="reachable"]')).toHaveText('Reachable')
  await page.setViewportSize({ width: 1600, height: 950 })
  expect(await retainedList.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
  await retainedRow.scrollIntoViewIfNeeded()
  const [dialogBounds, retainedBounds] = await Promise.all([dialog.boundingBox(), retainedRow.boundingBox()])
  expect(dialogBounds).not.toBeNull()
  expect(retainedBounds).not.toBeNull()
  expect(retainedBounds!.y).toBeGreaterThanOrEqual(dialogBounds!.y)
  expect(retainedBounds!.y + retainedBounds!.height).toBeLessThanOrEqual(dialogBounds!.y + dialogBounds!.height)
  await page.screenshot({ path: testInfo.outputPath('subgraph-cleanup-retained-expanded-1600x950.png') })
  await retainedSummary.click()
  await expect(retainedList).toBeHidden()
  await dialog.locator('.subgraph-definitions').evaluate((element) => { element.scrollTop = 0 })

  const viewports = [
    { name: 'wide', width: 1600, height: 950 },
    { name: 'standard', width: 1366, height: 768 },
    { name: 'narrow', width: 360, height: 640 },
    { name: 'zoom-200-reduced-motion', width: 800, height: 475 },
  ] as const
  for (const viewport of viewports) {
    await page.setViewportSize(viewport)
    await page.emulateMedia({ reducedMotion: viewport.name === 'zoom-200-reduced-motion' ? 'reduce' : 'no-preference' })
    const bounds = await dialog.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.y).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width)
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height)
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`subgraph-cleanup-${viewport.name}.png`) })
  }
  await page.setViewportSize({ width: 1366, height: 768 })
  await unused.focus()
  await expect(unused).toBeFocused()
  expect(await unused.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
  expect(await unused.evaluate((element) => getComputedStyle(element).touchAction)).toBe('pan-y')
  const selectedId = await page.evaluate(() => {
    const code = document.querySelector('[data-definition-id="orphanParent"] code')!
    const range = document.createRange()
    range.selectNodeContents(code)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    return selection.toString()
  })
  expect(selectedId).toBe('orphanParent')
  await page.screenshot({ path: testInfo.outputPath('subgraph-cleanup-selection-focus-1366x768.png') })

  const longDefinition = unused.locator('[data-definition-id="orphanWithAnIntentionallyLongDefinitionIdentifierThatMustWrapWithoutClipping"]')
  for (const viewport of [{ width: 1366, height: 768 }, { width: 360, height: 640 }]) {
    await page.setViewportSize(viewport)
    await unused.evaluate((element) => { element.scrollTop = element.scrollHeight })
    const [listBounds, rowBounds] = await Promise.all([unused.boundingBox(), longDefinition.boundingBox()])
    expect(listBounds).not.toBeNull()
    expect(rowBounds).not.toBeNull()
    expect(rowBounds!.y + rowBounds!.height).toBeGreaterThan(listBounds!.y)
    expect(rowBounds!.y + rowBounds!.height).toBeLessThanOrEqual(listBounds!.y + listBounds!.height)
    await page.screenshot({ path: testInfo.outputPath(`subgraph-cleanup-overflow-tail-${viewport.width}x${viewport.height}.png`) })
  }

  await page.getByTestId('confirm-subgraph-cleanup').click()
  await expect(dialog).toHaveCount(0)
  expect(await page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs).sort()))
    .toEqual(['root', 'used', 'usedSecond', 'usedThird'])
  await page.keyboard.press('Control+Z')
  expect(await page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs).sort()))
    .toEqual([
      'orphanChild',
      'orphanParent',
      'orphanWithAnIntentionallyLongDefinitionIdentifierThatMustWrapWithoutClipping',
      'root',
      'used',
      'usedSecond',
      'usedThird',
    ])
  await page.keyboard.press('Control+Shift+Z')

  await page.getByTestId('topbar-search').click()
  await page.getByTestId('universal-search-input').fill('> Manage subgraph definitions')
  await page.locator('[data-group="core.commands"] [role="option"]', { hasText: 'Manage subgraph definitions' }).click()
  const emptyDialog = page.locator('[data-modal="subgraph-definitions"]')
  await expect(emptyDialog.locator('[data-state="empty"]').getByRole('status')).toHaveText('No unused definitions. Every subgraph definition is reachable from the workflow root.')
  await expect(emptyDialog).toContainText('Every subgraph definition is reachable')
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as any
    app.toastNotifications.set([])
    app.shell.statusBarVisible.set(false)
  })
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.screenshot({ path: testInfo.outputPath('subgraph-cleanup-empty-1366x768.png') })
  await page.setViewportSize({ width: 360, height: 640 })
  await page.screenshot({ path: testInfo.outputPath('subgraph-cleanup-empty-360x640.png') })
})

test('extract commits immediately with deterministic collision-safe names and undoable selection', async ({ page }) => {
  await ready(page, true)
  await page.evaluate(async () => {
    const test = window.__dinksterTest!
    test.app.registerSchemas([{
      type: 'SubgraphLifecycleE2E', displayName: 'Subgraph Lifecycle', category: 'test', source: 'v3', isOutputNode: false,
      body: [],
    }])
    await test.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'subgraph-lifecycle-e2e', root: 'root',
      graphs: { root: {
        id: 'root', name: 'Root',
        nodes: {
          first: { id: 'first', type: 'SubgraphLifecycleE2E', values: {} },
          second: { id: 'second', type: 'SubgraphLifecycleE2E', values: {} },
        },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 10,
      } },
      view: { graphs: { root: { nodes: {
        first: { position: { x: 100, y: 100 } },
        second: { position: { x: 420, y: 100 } },
      } } } },
    }, 'Subgraph Lifecycle')
    test.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(2)

  await selectNode(page, 0)
  await extractSelected(page)
  await expect(page.getByTestId('graph-canvas')).toBeFocused()
  expect(await page.evaluate(() => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs)
    .map((graph) => (graph as unknown as { name: string }).name).sort())).toEqual(['New Subgraph', 'Root'])
  const firstSelection = await page.evaluate(() => (window.__dinksterTest!.app as any).canvasBridge.get().selectedNodes())
  expect(firstSelection).toHaveLength(1)

  const remainingIndex = await page.evaluate(() => {
    const test = window.__dinksterTest!
    const tab = test.app.activeTab()!
    const root = tab.store.doc.graphs[tab.store.doc.root]!
    return test.renderer!.getScene().nodes.findIndex((node) => root.nodes[node.id]!.type === 'SubgraphLifecycleE2E')
  })
  await selectNode(page, remainingIndex)
  await extractSelected(page)
  expect(await page.evaluate(() => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs)
    .map((graph) => (graph as unknown as { name: string }).name).sort())).toEqual(['New Subgraph', 'New Subgraph 2', 'Root'])
  await expect(page.getByTestId('subgraph-extract-prompt')).toHaveCount(0)

  await page.keyboard.press('Control+Z')
  expect(await page.evaluate(() => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs)
    .map((graph) => (graph as unknown as { name: string }).name).sort())).toEqual(['New Subgraph', 'Root'])
  await page.keyboard.press('Control+Shift+Z')
  expect(await page.evaluate(() => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs)
    .map((graph) => (graph as unknown as { name: string }).name).sort())).toEqual(['New Subgraph', 'New Subgraph 2', 'Root'])
})

test('extracts an Int widget-output fan-out and flattens it back to exact taps', async ({ page }, testInfo) => {
  await ready(page, true)
  await page.evaluate(async () => {
    const test = window.__dinksterTest!
    test.app.registerSchemas([{
      type: 'LifecycleInt', displayName: 'Int', category: 'test', source: 'v3', isOutputNode: false,
      body: [{
        kind: 'input', id: 'value', displayName: 'Value',
        type: { kind: 'concrete', name: 'INT' }, optional: false,
        widget: { widgetType: 'INT', options: {}, default: 0 },
      }],
    }, {
      type: 'LifecycleMathExpression', displayName: 'Math Expression', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'a', displayName: 'A', type: { kind: 'concrete', name: 'INT' }, optional: false },
        { kind: 'input', id: 'b', displayName: 'B', type: { kind: 'concrete', name: 'INT' }, optional: false },
      ],
    }])
    await test.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'widget-output-extract-e2e', root: 'root',
      graphs: { root: {
        id: 'root', name: 'Root',
        nodes: {
          integer: { id: 'integer', type: 'LifecycleInt', values: { value: 7 } },
          first: { id: 'first', type: 'LifecycleMathExpression', values: {} },
          second: { id: 'second', type: 'LifecycleMathExpression', values: {} },
        },
        links: {
          firstTap: { id: 'firstTap', from: { node: 'integer', tap: 'value' }, to: { node: 'first', port: 'a' } },
          secondTap: { id: 'secondTap', from: { node: 'integer', tap: 'value' }, to: { node: 'second', port: 'b' } },
        },
        nets: {}, reroutes: {}, nextOrdinal: 20,
      } },
      view: { graphs: { root: { nodes: {
        integer: { position: { x: 120, y: 180 } },
        first: { position: { x: 460, y: 100 } },
        second: { position: { x: 460, y: 320 } },
      } } } },
    }, 'Widget output extraction')
    test.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(3)

  const integerIndex = await page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.findIndex((node) => node.id === 'integer'),
  )
  await selectNode(page, integerIndex)
  await page.getByTestId('graph-canvas').screenshot({ path: testInfo.outputPath('widget-output-before-extraction.png') })
  await extractSelected(page)

  const extracted = await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const root = tab.store.doc.graphs.root!
    const occurrence = Object.values(root.nodes).find((node) => node.type.startsWith('#'))!
    const body = tab.store.doc.graphs[occurrence.type.slice(1)]! as unknown as {
      nodes: Record<string, unknown>
      boundary?: { body: readonly { kind: string }[] }
    }
    return {
      occurrence: occurrence.id,
      bodyNodes: Object.keys(body.nodes),
      outputs: body.boundary?.body.filter((entry) => entry.kind === 'output'),
      links: root.links,
    }
  })
  expect(extracted.bodyNodes).toHaveLength(1)
  expect(extracted.outputs).toEqual([{
    kind: 'output', id: 'value', displayName: 'Value', binds: { kind: 'widgetTap', node: extracted.bodyNodes[0], tap: 'value' },
  }])
  expect(extracted.links).toEqual({
    firstTap: { id: 'firstTap', from: { node: extracted.occurrence, port: 'value' }, to: { node: 'first', port: 'a' } },
    secondTap: { id: 'secondTap', from: { node: extracted.occurrence, port: 'value' }, to: { node: 'second', port: 'b' } },
  })
  await expect(page.getByTestId('problems-panel')).not.toContainText('subgraph.extract.structuralOutputUnsupported')
  await page.getByTestId('graph-canvas').screenshot({ path: testInfo.outputPath('widget-output-after-extraction.png') })

  await page.keyboard.press('Control+Z')
  await expect.poll(() => page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.nodes).includes('integer'))).toBe(true)
  await page.keyboard.press('Control+Shift+Z')
  await expect.poll(() => page.evaluate((id) => Object.hasOwn(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.nodes, id), extracted.occurrence)).toBe(true)
  await expect.poll(() => page.evaluate((id) =>
    window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === id), extracted.occurrence)).toBe(true)
  const occurrenceIndex = await page.evaluate(
    (id) => window.__dinksterTest!.renderer!.getScene().nodes.findIndex((node) => node.id === id),
    extracted.occurrence,
  )
  await selectNode(page, occurrenceIndex)
  await page.keyboard.press('Control+Shift+F')
  await expect.poll(() => page.evaluate((id) => Object.hasOwn(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!.nodes, id), extracted.occurrence)).toBe(false)
  const flattened = await page.evaluate(() => {
    const root = window.__dinksterTest!.app.activeTab()!.store.doc.graphs.root!
    return {
      intNodes: Object.values(root.nodes).filter((node) => node.type === 'LifecycleInt').map((node) => node.id),
      sources: Object.values(root.links).map((link) => link.from),
    }
  })
  expect(flattened.intNodes).toHaveLength(1)
  expect(flattened.sources).toEqual([
    { node: flattened.intNodes[0], tap: 'value' },
    { node: flattened.intNodes[0], tap: 'value' },
  ])
})

test('extracts a mixed node and selected group snapshot, then supports undo and redo', async ({ page }) => {
  await ready(page)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.map((node) => node.id)))
    .toEqual(['n0', 'n1'])
  const first = await selectNode(page)
  await page.evaluate((nodeId) => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const view = tab.store.doc.view.graphs[tab.store.doc.root]!.nodes[nodeId]!
    const position = view.position ?? { x: 0, y: 0 }
    tab.store.dispatch({ command: 'view.createGroup', params: { graphId: tab.store.doc.root, title: 'Current contents', bounds: { x: position.x - 30, y: position.y - 30, width: 260, height: 180 } } })
  }, first)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().groups.map((group) => group.title)))
    .toEqual(['Current contents'])
  // Clear the node toolbox before clicking the group header beneath it.
  await page.getByTestId('graph-canvas').click({ position: { x: 850, y: 650 } })
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '0')
  const groupHeader = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const group = renderer.getScene().groups[0]!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: canvas.left + (group.x + group.width / 2) * viewport.scale + viewport.x, y: canvas.top + (group.y + 13) * viewport.scale + viewport.y }
  })
  await page.mouse.click(groupHeader.x, groupHeader.y)
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-group-selection', '1')
  await selectNode(page, 1, ['Control'])
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-selection', '2')
  const before = await page.evaluate(() => structuredClone(window.__dinksterTest!.app.activeTab()!.store.doc))
  await extractSelected(page)
  const after = await page.evaluate(() => structuredClone(window.__dinksterTest!.app.activeTab()!.store.doc))
  await page.keyboard.press('Control+Z')
  await expect.poll(async () => withoutAllocatorCursors(await page.evaluate(() => structuredClone(window.__dinksterTest!.app.activeTab()!.store.doc))))
    .toEqual(withoutAllocatorCursors(before))
  const undone = await page.evaluate(() => structuredClone(window.__dinksterTest!.app.activeTab()!.store.doc))
  expectRetainedGraphOrdinals(undone, after)
  await page.keyboard.press('Control+Shift+Z')
  await expect.poll(async () => withoutAllocatorCursors(await page.evaluate(() => structuredClone(window.__dinksterTest!.app.activeTab()!.store.doc))))
    .toEqual(withoutAllocatorCursors(after))
})

test('extract selects its occurrence and flatten shortcut selects the spliced body nodes', async ({ page }) => {
  await ready(page)
  await selectNode(page)
  const beforeExtractIds = await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    return Object.keys(tab.store.doc.graphs[tab.store.doc.root]!.nodes)
  })
  await extractSelected(page)
  const createdOccurrence = await page.evaluate((before) => {
    const app = window.__dinksterTest!.app as any
    const tab = app.activeTab()
    const created = Object.keys(tab.store.doc.graphs[tab.store.doc.root].nodes).filter((id) => !before.includes(id))
    return { created, selected: app.canvasBridge.get().selectedNodes().sort() }
  }, beforeExtractIds)
  expect(createdOccurrence.created).toHaveLength(1)
  expect(createdOccurrence.selected).toEqual(createdOccurrence.created)
  const occurrence = await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const graph = tab.store.doc.graphs[tab.store.doc.root]!
    return window.__dinksterTest!.renderer!.getScene().nodes.find((node) => graph.nodes[node.id]!.type.startsWith('#'))!.id
  })
  const beforeFlattenIds = await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    return Object.keys(tab.store.doc.graphs[tab.store.doc.root]!.nodes)
  })
  await page.keyboard.press('Control+Shift+F')
  await expect.poll(() => page.evaluate((id) => window.__dinksterTest!.app.activeTab()!.store.doc.graphs[window.__dinksterTest!.app.activeTab()!.store.doc.root]!.nodes[id], occurrence)).toBeUndefined()
  const selected = await page.evaluate(() => (window.__dinksterTest!.app as any).canvasBridge.get().selectedNodes().sort())
  const spliced = await page.evaluate((before) => {
    const tab = window.__dinksterTest!.app.activeTab()!
    return Object.keys(tab.store.doc.graphs[tab.store.doc.root]!.nodes).filter((id) => !before.includes(id)).sort()
  }, beforeFlattenIds)
  expect(selected).toEqual(spliced)
})

test('supports nested drill-in after extraction', async ({ page }) => {
  await ready(page)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.map((node) => node.id))).toContain('n0')
  await selectNode(page)
  await extractSelected(page)
  const outer = await nodePoint(page, await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.findIndex((node) => {
    const tab = window.__dinksterTest!.app.activeTab()!
    return tab.store.doc.graphs[tab.store.doc.root]!.nodes[node.id]!.type.startsWith('#')
  })))
  const outerMark = await subgraphMarkPoint(page, outer.id)
  await page.mouse.dblclick(outerMark.x, outerMark.y)
  await selectNode(page)
  await extractSelected(page)
  const nested = await nodePoint(page, await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const graphId = tab.graphStack.get().at(-1)!
    return window.__dinksterTest!.renderer!.getScene().nodes.findIndex((node) => tab.store.doc.graphs[graphId]!.nodes[node.id]!.type.startsWith('#'))
  }))
  const nestedMark = await subgraphMarkPoint(page, nested.id)
  await page.mouse.dblclick(nestedMark.x, nestedMark.y)
  const breadcrumb = page.getByTestId('graph-breadcrumb')
  await expect(breadcrumb.getByRole('button')).toHaveText(['Basic', 'New Subgraph'])
  await expect(breadcrumb.locator('[aria-current="location"]')).toHaveText('New Subgraph 2')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.graphStack.get().length)).toBe(3)
})

test('opens a subgraph from the selection toolbar and from the node menu', async ({ page }) => {
  await ready(page)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.map((node) => node.id))).toContain('n0')
  await selectNode(page)
  await extractSelected(page)
  const subgraphIndex = await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.findIndex((node) => {
    const tab = window.__dinksterTest!.app.activeTab()!
    return tab.store.doc.graphs[tab.store.doc.root]!.nodes[node.id]!.type.startsWith('#')
  }))
  const breadcrumb = page.getByTestId('graph-breadcrumb')
  const breadcrumbButtons = breadcrumb.getByRole('button')

  const subgraph = await nodePoint(page, subgraphIndex)
  await page.mouse.click(subgraph.x, subgraph.y)
  const openButton = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const button = renderer.getToolboxLayout()!.buttons.find((candidate) => candidate.button.id === 'core.openSubgraph')!
    const viewport = renderer.getViewport()
    const canvas = document.querySelector('[data-testid="graph-canvas"]')!.getBoundingClientRect()
    return {
      x: canvas.left + (button.x + button.size / 2) * viewport.scale + viewport.x,
      y: canvas.top + (button.y + button.size / 2) * viewport.scale + viewport.y,
    }
  })
  await page.mouse.click(openButton.x, openButton.y)
  await expect(breadcrumbButtons).toHaveText(['Basic'])
  await expect(breadcrumb.locator('[aria-current="location"]')).toHaveText('New Subgraph')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.graphStack.get().length)).toBe(2)

  await breadcrumbButtons.first().click()
  await expect(page.getByTestId('graph-breadcrumb')).toHaveCount(0)
  await expect.poll(() => page.evaluate((id) => window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.id === id), subgraph.id)).toBe(true)
  const returned = await nodePoint(page, subgraphIndex)
  await page.mouse.click(returned.x, returned.y, { button: 'right' })
  await page.locator('[data-item-id="core.node.openSubgraph"]').click()
  await expect(breadcrumbButtons).toHaveText(['Basic'])
  await expect(breadcrumb.locator('[aria-current="location"]')).toHaveText('New Subgraph')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.graphStack.get().length)).toBe(2)
})

const subgraphToolboxButtons = (page: Page) => page.evaluate(() => window.__dinksterTest!.renderer!.getToolboxLayout()!.buttons
  .filter((entry) => ['core.openSubgraph', 'core.extractSubgraph', 'core.flatten'].includes(entry.button.id))
  .map((entry) => ({ id: entry.button.id, icon: entry.button.icon, label: entry.button.label, disabled: entry.button.disabled === true })))

const graphCount = (page: Page) => page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs).length)

async function clickToolboxButton(page: Page, id: string) {
  const point = await page.evaluate((buttonId) => {
    const renderer = window.__dinksterTest!.renderer!
    const button = renderer.getToolboxLayout()!.buttons.find((entry) => entry.button.id === buttonId)!
    const viewport = renderer.getViewport()
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + (button.x + button.size / 2) * viewport.scale + viewport.x,
      y: rect.top + (button.y + button.size / 2) * viewport.scale + viewport.y }
  }, id)
  await page.mouse.click(point.x, point.y)
}

test('the toolbox creates a wired-only shorthand from one ordinary node, hides create for one subgraph and keeps create for several nodes', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await ready(page)
  await page.evaluate(async () => {
    const test = window.__dinksterTest!
    test.app.registerSchemas([{
      type: 'LifecycleLargeNode', displayName: 'Image settings', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'wiredInput', type: { kind: 'concrete', name: 'INT' }, optional: false },
        { kind: 'input', id: 'unusedInput', type: { kind: 'concrete', name: 'INT' }, optional: false },
        { kind: 'input', id: 'amount', type: { kind: 'concrete', name: 'INT' }, optional: false,
          widget: { widgetType: 'INT', options: {}, default: 0 } },
        { kind: 'input', id: 'label', type: { kind: 'concrete', name: 'STRING' }, optional: false,
          widget: { widgetType: 'STRING', options: {}, default: '' } },
        { kind: 'output', id: 'wiredOutput', type: { kind: 'concrete', name: 'INT' } },
        { kind: 'output', id: 'unusedOutput', type: { kind: 'concrete', name: 'INT' } },
      ],
    }])
    await test.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'single-node-minimization', root: 'root',
      graphs: { root: { id: 'root', name: 'Root', nextOrdinal: 10, nets: {}, reroutes: {},
        nodes: {
          target: { id: 'target', type: 'LifecycleLargeNode', values: { amount: 37, label: 'Keep this value' } },
          source: { id: 'source', type: 'LifecycleLargeNode', values: { amount: 11, label: 'Source' } },
          sink: { id: 'sink', type: 'LifecycleLargeNode', values: { amount: 82, label: 'Sink' } },
        },
        links: {
          incoming: { id: 'incoming', from: { node: 'source', port: 'wiredOutput' }, to: { node: 'target', port: 'wiredInput' } },
          outgoing: { id: 'outgoing', from: { node: 'target', port: 'wiredOutput' }, to: { node: 'sink', port: 'wiredInput' } },
        },
      } },
      view: { graphs: { root: { nodes: {
        target: { position: { x: 390, y: 220 } }, source: { position: { x: 50, y: 220 } }, sink: { position: { x: 730, y: 220 } },
      } } } },
    }, 'One-node shorthand')
    test.renderer!.setViewport({ x: 0, y: 0, scale: 0.9 })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(3)
  const original = await page.evaluate(() => structuredClone(window.__dinksterTest!.app.activeTab()!.store.doc))
  const before = await graphCount(page)
  await selectNode(page, 0)
  await expect.poll(() => subgraphToolboxButtons(page)).toEqual([
    { id: 'core.extractSubgraph', icon: 'subgraph', label: 'Create subgraph', disabled: false },
  ])
  await page.screenshot({ path: testInfo.outputPath('one-ordinary-node.png') })

  const point = await nodePoint(page, 0)
  await page.mouse.click(point.x, point.y, { button: 'right' })
  const create = page.locator('[data-item-id="core.subgraph.extract"]')
  await expect(create).toContainText('Create subgraph')
  await expect(create.locator('[data-testid="menu-icon"] svg')).toBeVisible()
  await expect(page.locator('[data-item-id="core.subgraph.flatten"]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await clickToolboxButton(page, 'core.extractSubgraph')
  await expect.poll(() => graphCount(page)).toBe(before + 1)
  await expect.poll(() => subgraphToolboxButtons(page)).toEqual([
    { id: 'core.openSubgraph', icon: 'group', label: 'Open subgraph', disabled: false },
    { id: 'core.flatten', icon: 'ungroup', label: 'Flatten', disabled: false },
  ])
  const minimized = await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const occurrence = Object.values(tab.store.doc.graphs.root!.nodes).find((node) => node.type.startsWith('#'))!
    const body = tab.store.doc.graphs[occurrence.type.slice(1)]!
    const sceneNode = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === occurrence.id)!
    return { boundary: body.boundary, inner: Object.values(body.nodes)[0], occurrenceValues: occurrence.values,
      rows: sceneNode.layout.rows.map((row) => row.kind) }
  })
  expect(minimized.boundary?.body).toEqual([
    expect.objectContaining({ kind: 'input', id: 'wiredInput', binds: { kind: 'port', node: minimized.inner!.id, port: 'wiredInput' } }),
    expect.objectContaining({ kind: 'output', id: 'wiredOutput', binds: { kind: 'port', node: minimized.inner!.id, port: 'wiredOutput' } }),
  ])
  expect(minimized.inner).toEqual({ ...original.graphs.root!.nodes.target, id: minimized.inner!.id })
  expect(minimized.occurrenceValues).toEqual({})
  expect(minimized.rows).not.toContain('widget')
  await page.screenshot({ path: testInfo.outputPath('one-subgraph-node.png') })
  const occurrence = await page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.findIndex((node) => {
    const tab = window.__dinksterTest!.app.activeTab()!
    return tab.store.doc.graphs[tab.store.doc.root]!.nodes[node.id]!.type.startsWith('#')
  }))
  const occurrencePoint = await nodePoint(page, occurrence)
  await page.mouse.click(occurrencePoint.x, occurrencePoint.y, { button: 'right' })
  await expect(create).toHaveAttribute('aria-disabled', 'false')
  await expect(page.locator('[data-item-id="core.subgraph.flatten"]')).toHaveAttribute('aria-disabled', 'false')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+Z')
  await expect.poll(() => graphCount(page)).toBe(before)
  expect(withoutAllocatorCursors(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)))
    .toEqual(withoutAllocatorCursors(original))

  await selectNode(page, 0)
  await extractSelected(page)
  await page.keyboard.press('Control+Z')
  await expect.poll(() => graphCount(page)).toBe(before)

  await selectNode(page, 0)
  await selectNode(page, 1, ['Control'])
  await expect.poll(() => subgraphToolboxButtons(page)).toEqual([
    { id: 'core.extractSubgraph', icon: 'subgraph', label: 'Create subgraph', disabled: false },
  ])
  await page.screenshot({ path: testInfo.outputPath('several-nodes.png') })
})

test('flatten is one undoable and redoable operation', async ({ page }) => {
  await ready(page)
  await selectNode(page)
  await extractSelected(page)
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().nodes.some((node) => node.node.type.startsWith('#')))).toBe(true)
  const extracted = await page.evaluate(() => structuredClone(window.__dinksterTest!.app.activeTab()!.store.doc))
  await page.keyboard.press('Control+Shift+F')
  const flattened = await page.evaluate(() => structuredClone(window.__dinksterTest!.app.activeTab()!.store.doc))
  expect(Object.keys(flattened.graphs)).toEqual([extracted.root])
  await page.keyboard.press('Control+Z')
  await expect.poll(async () => withoutAllocatorCursors(await page.evaluate(() => structuredClone(window.__dinksterTest!.app.activeTab()!.store.doc))))
    .toEqual(withoutAllocatorCursors(extracted))
  const undone = await page.evaluate(() => structuredClone(window.__dinksterTest!.app.activeTab()!.store.doc))
  // Collected definitions recover their original cursor; the parent keeps its new one.
  expectRetainedGraphOrdinals(undone, { graphs: { ...extracted.graphs, ...flattened.graphs } })
  await page.keyboard.press('Control+Shift+Z')
  await expect.poll(async () => withoutAllocatorCursors(await page.evaluate(() => structuredClone(window.__dinksterTest!.app.activeTab()!.store.doc))))
    .toEqual(withoutAllocatorCursors(flattened))
})

nativeTest('keyboard flatten explains bypass and repeat without exposing other refusal details', async ({ page }, testInfo) => {
  await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$))).*/, (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'flatten-refusal-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await waitForWorkspaceReady(page)
  for (const mode of ['repeat', 'bypassed'] as const) {
    expect(await page.evaluate((mode) => {
      const app = window.__dinksterTest!.app
      app.registerSchemas([{
        type: 'FlattenImage', displayName: 'Image', category: 'test', source: 'v3', isOutputNode: false,
        body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: true },
          { kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' } }],
      }])
      return app.openDocument({
        format: 'dinkster-workflow', formatVersion: 1, lineage: `flatten-${mode}`, root: 'root',
        graphs: {
          root: { id: 'root', name: 'Root', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
            box: { id: 'box', type: '#sub', values: { image: [], $times: 2 }, ...(mode === 'bypassed' ? { mode }
              : { region: { kind: 'repeat', countPort: '$times' } }) },
          } },
          sub: { id: 'sub', name: 'Image tools', nextOrdinal: 1, nets: {}, reroutes: {}, links: {}, nodes: {
            inner: { id: 'inner', type: 'FlattenImage', values: {} },
          }, boundary: { body: [
            { kind: 'input', id: 'image', binds: { kind: 'port', node: 'inner', port: 'image' } },
            { kind: 'output', id: 'result', binds: { kind: 'port', node: 'inner', port: 'image' } },
          ] } },
        },
        view: { graphs: { root: { nodes: { box: { position: { x: 300, y: 250 } } } } } },
      }, 'Flatten refusal')
    }, mode)).toEqual([])
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes.length)).toBe(1)
    await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
    await selectNode(page)
    const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
    await page.keyboard.press('Control+Shift+F')
    const refusal = page.locator('.dinkster-toast-message:not([data-message-measuring])')
    await expect(refusal).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`flatten-${mode}.png`), animations: 'disabled' })
    await expect(refusal).toContainText(mode === 'bypassed'
      ? 'A bypassed subgraph cannot be flattened.' : 'A repeating subgraph cannot be flattened.')
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)).toEqual(before)
    await refusal.getByRole('button').click()
    await expect(refusal).toBeHidden()
  }
})

test('toolbox flatten explains why Repeat must stay intact', async ({ page }) => {
  await ready(page, true)
  await page.evaluate(async () => {
    const test = window.__dinksterTest!
    test.app.registerSchemas([{
      type: 'RegionLifecycleE2E', displayName: 'Region lifecycle', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'item', type: { kind: 'concrete', name: 'FLOAT' }, optional: true },
        { kind: 'output', id: 'result', type: { kind: 'concrete', name: 'FLOAT' }, list: false },
      ],
    }])
    await test.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'region-flatten-refusal', root: 'root',
      graphs: { root: {
        id: 'root', name: 'Root',
        nodes: { template: { id: 'template', type: 'RegionLifecycleE2E', values: {} } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 2,
      } },
      view: { graphs: { root: { nodes: { template: { position: { x: 600, y: 100 } } } } } },
    }, 'Region flatten refusal')
    const tab = test.app.activeTab()!
    const root = tab.store.doc.root
    const template = Object.values(tab.store.doc.graphs[root]!.nodes)[0]!
    const imported = tab.store.dispatch({
      command: 'subgraph.import',
      params: {
        graphs: {
          regionBody: {
            id: 'regionBody',
            name: 'Region Body',
            nodes: { n0: { id: 'n0', type: template.type, values: {} } },
            links: {}, nets: {}, reroutes: {},
            boundary: {
              body: [
                { kind: 'input', id: 'item', binds: { kind: 'port', node: 'n0', port: 'item' } },
                { kind: 'output', id: 'result', binds: { kind: 'port', node: 'n0', port: 'result' } },
              ],
            },
            nextOrdinal: 1,
          },
        },
        view: { regionBody: { nodes: { n0: { position: { x: 100, y: 100 } } } } },
      },
    })
    if (!imported.ok) throw new Error(`subgraph.import refused: ${JSON.stringify(imported.diagnostics)}`)
    // Place the occurrence so its header center projects into the lower-left
    // quadrant of the visible canvas: a fixed world position can land under
    // the bottom-right minimap overlay (which swallows the selection click
    // and pans the viewport instead) or on the fitted template node at the
    // canvas center. 70/14 are half the minimum node width/header height.
    const viewport = window.__dinksterTest!.renderer!.getViewport()
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    const position = {
      x: (canvas.width * 0.25 - viewport.x) / viewport.scale - 70,
      y: (canvas.height * 0.75 - viewport.y) / viewport.scale - 14,
    }
    const added = tab.store.dispatch({
      command: 'node.add',
      params: {
        graphId: root,
        type: '#regionBody',
        values: { item: [] },
        position,
        region: { kind: 'repeat', elementPorts: ['item'] },
      },
    })
    if (!added.ok) throw new Error(`node.add refused: ${JSON.stringify(added.diagnostics)}`)
  })
  await expect.poll(() => page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const scene = window.__dinksterTest!.renderer!.getScene()
    return scene.graphId === tab.store.doc.root && scene.nodes.some((node) =>
      tab.store.doc.graphs[tab.store.doc.root]!.nodes[node.id]?.region !== undefined)
  })).toBe(true)
  const target = await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const graph = tab.store.doc.graphs[tab.store.doc.root]!
    const index = window.__dinksterTest!.renderer!.getScene().nodes.findIndex((node) => (graph.nodes[node.id] as any).region !== undefined)
    return { index }
  })
  await selectNode(page, target.index)
  const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
  await clickToolboxButton(page, 'core.flatten')
  await page.getByRole('menuitem', { name: /^Into nodes/ }).click()
  const refusal = page.locator('.dinkster-toast-message:not([data-message-measuring])')
  await expect(refusal).toBeVisible()
  await expect(refusal).toContainText('A repeating subgraph cannot be flattened.')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)).toEqual(before)
})

nativeTest('selection toolbar offers only eligible arrangement and one undoable Flatten menu', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$))).*/, (route) => route.fulfill({ status: 503, json: {} }))
  await page.route('**/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'toolbar-fixture', schemaWire: 2 }, nodes: {},
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await ready(page)
  expect(await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{ type: 'ToolbarValue', displayName: 'Value', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'value', type: { kind: 'concrete', name: 'INT' } }] }])
    const value = (id: string) => ({ id, type: 'ToolbarValue', values: {} })
    return app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'selection-toolbar', root: 'root', graphs: {
      root: { id: 'root', name: 'Root', nextOrdinal: 10, links: {}, nets: {}, reroutes: {}, nodes: {
        a: value('a'), b: value('b'), c: value('c'), shell: { id: 'shell', type: '#outer', values: {} },
      } },
      outer: { id: 'outer', name: 'Outer', nextOrdinal: 10, links: {}, nets: {}, reroutes: {}, boundary: { body: [] }, nodes: {
        child: { id: 'child', type: '#inner', values: {} }, other: value('other'),
      } },
      inner: { id: 'inner', name: 'Inner', nextOrdinal: 10, links: {}, nets: {}, reroutes: {}, boundary: { body: [] }, nodes: {
        leaf: value('leaf'),
      } },
    }, view: { graphs: {
      root: { nodes: { a: { position: { x: 140, y: 240 } }, b: { position: { x: 370, y: 340 } },
        c: { position: { x: 700, y: 280 } }, shell: { position: { x: 700, y: 510 } } },
        groups: { frame: { id: 'frame', title: 'Values', bounds: { x: 100, y: 180, width: 500, height: 280 } } },
        groupMembership: { nodes: { a: 'frame', b: 'frame' }, groups: {}, reroutes: {}, boundary: {} } },
      outer: { nodes: { child: { position: { x: 220, y: 240 } }, other: { position: { x: 500, y: 320 } } } },
      inner: { nodes: { leaf: { position: { x: 220, y: 240 } } } },
    } } }, 'Selection toolbar')
  })).toEqual([])
  await settleWorkflow(page)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
  const buttons = () => page.evaluate(() => window.__dinksterTest!.renderer!.getToolboxLayout()?.buttons.map(({ button }) => button.id) ?? [])
  const select = async (nodes: string[], groups: string[] = []) => {
    await page.evaluate(({ nodes, groups }) => window.__dinksterTest!.controller!.setSelection(nodes, [], [], groups), { nodes, groups })
    await expect.poll(buttons).toContain('core.color')
  }
  for (const [name, nodes, groups, eligible] of [
    ['single', ['a'], [], false], ['two', ['a', 'b'], [], true], ['three', ['a', 'b', 'c'], [], true],
    ['group', [], ['frame'], false], ['mixed', ['c'], ['frame'], true],
  ] as const) {
    await select([...nodes], [...groups])
    await expect.poll(async () => (await buttons()).includes('core.arrange')).toBe(eligible)
    await page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: 'disabled' })
  }
  await select(['shell'])
  await page.screenshot({ path: testInfo.outputPath('subgraph.png'), animations: 'disabled' })
  await clickToolboxButton(page, 'core.openSubgraph')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.graphStack.get().length)).toBe(2)
  await select(['child'])
  await page.screenshot({ path: testInfo.outputPath('nested-subgraph.png'), animations: 'disabled' })
  await expect.poll(buttons).toContain('core.toggleSubgraphFrame')
  const doc = () => page.evaluate(() => structuredClone(window.__dinksterTest!.app.activeTab()!.store.doc))
  const before = await doc()
  await clickToolboxButton(page, 'core.flatten')
  const intoNodes = page.getByRole('menuitem', { name: /^Into nodes/ })
  const intoGroup = page.getByRole('menuitem', { name: 'Into group', exact: true })
  await expect(intoNodes).toBeVisible()
  await expect(intoGroup).toBeVisible()
  expect(await doc()).toEqual(before)
  await page.screenshot({ path: testInfo.outputPath('flatten-menu.png'), animations: 'disabled' })
  await clickToolboxButton(page, 'core.flatten')
  await expect(intoNodes).toHaveCount(0)
  expect(await doc()).toEqual(before)
  await clickToolboxButton(page, 'core.flatten')
  await expect(intoNodes).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(intoNodes).toBeHidden()
  await clickToolboxButton(page, 'core.flatten')
  await page.getByTestId('graph-canvas').click({ position: { x: 30, y: 600 } })
  await expect(intoNodes).toBeHidden()
  expect(await doc()).toEqual(before)
  for (const group of [false, true]) {
    await select(['child'])
    await clickToolboxButton(page, 'core.flatten')
    await (group ? intoGroup : intoNodes).click()
    await expect(intoNodes).toHaveCount(0)
    await expect.poll(async () => Object.values((await doc()).graphs.outer!.nodes).map((node) => node.type).sort()).toEqual(['ToolbarValue', 'ToolbarValue'])
    expect(Object.keys((await doc()).view.graphs.outer!.groups ?? {}).length).toBe(group ? 1 : 0)
    await page.screenshot({ path: testInfo.outputPath(group ? 'into-group.png' : 'into-nodes.png'), animations: 'disabled' })
    await page.keyboard.press('Control+z')
    await expect.poll(async () => withoutAllocatorCursors(await doc())).toEqual(withoutAllocatorCursors(before))
  }
})
