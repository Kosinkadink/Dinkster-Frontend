import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, waitForWorkspaceReady, subgraphMarkPoint, type Page } from './fixtures.js'

const proofDir = process.env['DINKSTER_SUBGRAPH_PROOF_DIR']
if (proofDir) mkdirSync(proofDir, { recursive: true })

async function openFixture(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'ClipboardText', displayName: 'Clipboard Text', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'text', type: { kind: 'concrete', name: 'STRING' }, optional: false,
        widget: { widgetType: 'STRING', options: {}, default: '' } }],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'clipboard-e2e', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        n0: { id: 'n0', type: 'dinkster.image.empty_image', values: { width: 64, height: 64, batch_size: 1, color: 0 } },
        n1: { id: 'n1', type: 'dinkster.utilities.preview', values: {} },
        text: { id: 'text', type: 'ClipboardText', values: { text: 'unchanged' } },
      }, links: {
        l0: { id: 'l0', from: { node: 'n0', port: 'IMAGE' }, to: { reroute: 'r0' } },
        l1: { id: 'l1', from: { reroute: 'r0' }, to: { node: 'n1', port: 'input' } },
      }, nets: {}, reroutes: { r0: { id: 'r0' } }, nextOrdinal: 10 } },
      view: { graphs: { g0: { nodes: {
        n0: { position: { x: 100, y: 100 } }, n1: { position: { x: 500, y: 100 } },
        text: { position: { x: 100, y: 500 } },
      }, reroutes: { r0: { position: { x: 400, y: 180 } } } } } },
    }, 'Clipboard E2E')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
}

async function selectTopology(page: Page): Promise<void> {
  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection(['n0', 'n1'], [], ['r0']))
}

async function waitForClipboardWorkspace(page: Page, lineage: string): Promise<void> {
  await page.waitForFunction((expected) => {
    const tab = window.__dinksterTest!.app.activeTab()
    return tab?.store.doc.lineage === expected && 'status' in tab.store
  }, lineage)
}

type SelectionController = {
  getSelection(): Set<string>
  getRerouteSelection(): Set<string>
}

const graphCounts = (page: Page) => page.evaluate(() => {
  const graph = window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!
  return { nodes: Object.keys(graph.nodes).length, links: Object.keys(graph.links).length, reroutes: Object.keys(graph.reroutes).length }
})

test.beforeEach(async ({ context, page }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.route('/system_stats', (route) =>
    route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }),
  )
  await page.route('/object_info', (route) => route.fulfill({ json: {} }))
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await openFixture(page)
  await waitForClipboardWorkspace(page, 'clipboard-e2e')
  await expect.poll(() => page.evaluate(() => {
    const nodes = window.__dinksterTest!.renderer!.getScene().nodes
    return ['n0', 'n1', 'text'].every((id) => nodes.some((node) => node.id === id))
  })).toBe(true)
})

test('keyboard copy/paste preserves topology and selection and undoes atomically', async ({ page }) => {
  await selectTopology(page)
  await page.keyboard.press('Control+c')
  await page.mouse.move(750, 400)
  await page.keyboard.press('Control+v')
  await expect.poll(() => graphCounts(page)).toEqual({ nodes: 5, links: 4, reroutes: 2 })

  const selection = await page.evaluate(() => ({
    nodes: [...(window.__dinksterTest!.controller! as unknown as SelectionController).getSelection()],
    reroutes: [...(window.__dinksterTest!.controller! as unknown as SelectionController).getRerouteSelection()],
  }))
  expect(selection.nodes).toHaveLength(2)
  expect(selection.nodes).not.toContain('n0')
  expect(selection.reroutes).toHaveLength(1)
  expect(selection.reroutes).not.toContain('r0')

  await page.keyboard.press('Control+z')
  await expect.poll(() => graphCounts(page)).toEqual({ nodes: 3, links: 2, reroutes: 1 })
})

test('paste restores the copied definition after undo frees its id for another placement', async ({ page }) => {
  const place = async (name: string) => {
    const id = await page.evaluate(async (name) => {
      const app = window.__dinksterTest!.app
      const tab = app.activeTab()!
      const inner = { id: 'text', type: 'ClipboardText', values: { text: name } }
      const definition = { id: 'g1', name: 'Same title', nodes: { text: inner }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 0, boundary: { body: [] } }
      const result = await app.dispatchTo(tab, { command: 'batch', params: { invocations: [
        { command: 'subgraph.import', params: { graphs: { g1: definition } } },
        { command: 'node.add', params: { graphId: 'g0', type: '#g1', position: { x: 850, y: 150 } } },
      ] } })
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics))
      return Object.values(tab.store.doc.graphs.g0!.nodes).find(node => node.type === '#g1')!.id
    }, name)
    await page.waitForFunction(id => window.__dinksterTest!.renderer!.getScene().nodes.some(node => node.id === id), id)
    return id
  }
  const first = await place('First')
  await page.evaluate(id => window.__dinksterTest!.controller!.setSelection([id]), first)
  await page.keyboard.press('Control+c')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('First')
  await page.keyboard.press('Control+z')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g1)).toBeUndefined()
  await place('Second')
  await page.mouse.move(850, 460)
  await page.keyboard.press('Control+v')
  await expect.poll(() => page.evaluate(() => {
    const { graphs } = window.__dinksterTest!.app.activeTab()!.store.doc
    return Object.values(graphs.g0!.nodes).filter(node => node.type.startsWith('#'))
      .map(node => graphs[node.type.slice(1)]!.nodes.text!.values.text).sort()
  })).toEqual(['First', 'Second'])
})

test('copying inside an open frame preserves its local topology on the parent canvas', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(() => window.__dinksterTest!.app.registerSchemas([{
    type: 'FrameSource', displayName: 'Image', category: 'test', source: 'v3', isOutputNode: false,
    body: [{ kind: 'output', id: 'image', type: { kind: 'concrete', name: 'IMAGE' } }],
  }, {
    type: 'FrameSink', displayName: 'Preview', category: 'test', source: 'v3', isOutputNode: true,
    body: [{ kind: 'input', id: 'image', type: { kind: 'concrete', name: 'IMAGE' }, optional: false }],
  }]))
  expect(await page.evaluate(() => window.__dinksterTest!.app.openDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'frame-clipboard', root: 'g0',
    graphs: {
      g0: { id: 'g0', name: 'Root', nodes: {
        frame: { id: 'frame', type: '#body', values: {} },
        n0: { id: 'n0', type: 'ClipboardText', values: { text: 'outside' } },
      }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 10 },
      body: { id: 'body', name: 'Images', nodes: {
        n0: { id: 'n0', type: 'FrameSource', values: {} },
        n1: { id: 'n1', type: 'FrameSink', values: {} },
      }, links: {
        l0: { id: 'l0', from: { node: 'n0', port: 'image' }, to: { reroute: 'r0' } },
        l1: { id: 'l1', from: { reroute: 'r0' }, to: { node: 'n1', port: 'image' } },
      }, nets: {}, reroutes: { r0: { id: 'r0' } }, boundary: { body: [] }, nextOrdinal: 10 },
    },
    view: { graphs: {
      g0: { nodes: { frame: { position: { x: 60, y: 120 }, frame: { open: true } },
        n0: { position: { x: 850, y: 620 } } } },
      body: { nodes: { n0: { position: { x: 40, y: 100 } }, n1: { position: { x: 400, y: 100 } } },
        reroutes: { r0: { position: { x: 350, y: 480 } } } },
    } },
  }, 'Frame clipboard'))).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .filter((node) => node.source?.graphId === 'body').length)).toBe(2)
  const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs)
  const targets = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    renderer.setViewport({ x: 0, y: 0, scale: 0.85 })
    const scene = renderer.getScene()
    return scene.nodes.filter((node) => node.source?.graphId === 'body').map((node) => node.id)
  })
  expect(targets).toHaveLength(2)
  await page.evaluate(() => navigator.clipboard.writeText('not copied'))
  for (const [index, target] of targets.entries()) {
    const point = await page.evaluate((target) => {
      const renderer = window.__dinksterTest!.renderer!
      const scene = renderer.getScene()
      const viewport = renderer.getViewport()
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      const node = scene.nodes.find((node) => node.id === target)!
      const point = { x: node.x + node.layout.width / 2, y: node.y + node.layout.headerHeight / 2 }
      return { x: rect.left + point.x * viewport.scale + viewport.x, y: rect.top + point.y * viewport.scale + viewport.y }
    }, target)
    if (index > 0) await page.keyboard.down('Shift')
    await page.mouse.click(point.x, point.y)
    if (index > 0) await page.keyboard.up('Shift')
  }
  await page.screenshot({ path: testInfo.outputPath('frame-clipboard-selection.png') })
  expect(await page.evaluate(() => ({
    nodes: window.__dinksterTest!.controller!.getSelection().size,
    reroutes: (window.__dinksterTest!.controller! as unknown as SelectionController).getRerouteSelection().size,
  }))).toEqual({ nodes: 2, reroutes: 1 })
  await page.keyboard.press('Control+c')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('not copied')
  const copied = await page.evaluate(async () => JSON.parse(await navigator.clipboard.readText()))
  expect(copied.scope.graph).toBe('body')
  expect(copied.nodes.map((node: { data: { id: string } }) => node.data.id).sort()).toEqual(['n0', 'n1'])
  expect(copied.nodes.find((node: { data: { id: string } }) => node.data.id === 'n0').view.position).toEqual({ x: 40, y: 100 })
  expect(copied.links).toHaveLength(2)
  expect(copied.reroutes[0].data.id).toBe('r0')
  await page.mouse.move(1000, 400)
  await page.keyboard.press('Control+v')
  await expect.poll(() => graphCounts(page)).toEqual({ nodes: 4, links: 2, reroutes: 1 })
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.body)).toEqual(before.body)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n0)).toEqual(before.g0!.nodes.n0)
  const pasted = await page.evaluate(() => {
    const graph = window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!
    const nodes = [...window.__dinksterTest!.controller!.getSelection()]
    return { types: nodes.map((id) => graph.nodes[id]!.type).sort(),
      from: Object.values(graph.links).map((link) => link.from), to: Object.values(graph.links).map((link) => link.to) }
  })
  expect(pasted.types).toEqual(['FrameSink', 'FrameSource'])
  expect(pasted.from.filter((endpoint) => 'reroute' in endpoint)).toHaveLength(1)
  expect(pasted.to.filter((endpoint) => 'reroute' in endpoint)).toHaveLength(1)
  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.55 }))
  await page.screenshot({ path: testInfo.outputPath('frame-clipboard-paste.png') })
  await page.keyboard.press('Control+z')
  await expect.poll(() => graphCounts(page)).toEqual({ nodes: 2, links: 0, reroutes: 0 })
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes)).toEqual(before.g0!.nodes)
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.body)).toEqual(before.body)
})

test('copy and paste combine drawn surfaces without duplicate shared nodes or wall wires', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'CopyValue', displayName: 'Amount', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'value', type: { kind: 'concrete', name: 'FLOAT' } }],
    }, {
      type: 'CopyPreview', displayName: 'Preview', category: 'test', source: 'v3', isOutputNode: true,
      body: [{ kind: 'input', id: 'value', type: { kind: 'concrete', name: 'FLOAT' }, optional: false }],
    }])
    return app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'mixed-clipboard', root: 'g0',
      graphs: {
        g0: { id: 'g0', name: 'Root', nextOrdinal: 20, nodes: {
          frame: { id: 'frame', type: '#body', values: {} },
          nested: { id: 'nested', type: '#wrapper', values: {} },
          n0: { id: 'n0', type: 'CopyValue', values: { label: 'outside' } },
          n1: { id: 'n1', type: 'CopyPreview', values: { label: 'outside preview' } },
        }, links: {
          l0: { id: 'l0', from: { node: 'n0', port: 'value' }, to: { node: 'n1', port: 'value' } },
          wall: { id: 'wall', from: { node: 'n0', port: 'value' }, to: { node: 'frame', port: 'wall' } },
        }, nets: {}, reroutes: {} },
        body: { id: 'body', name: 'Body', nextOrdinal: 10, nodes: {
          n0: { id: 'n0', type: 'CopyValue', values: { label: 'inside' } },
          n1: { id: 'n1', type: 'CopyPreview', values: { label: 'inside preview' } },
          wall: { id: 'wall', type: 'CopyPreview', values: { label: 'wall' } },
        }, links: {
          l0: { id: 'l0', from: { node: 'n0', port: 'value' }, to: { reroute: 'r0' } },
          l1: { id: 'l1', from: { reroute: 'r0' }, to: { node: 'n1', port: 'value' } },
        }, nets: {}, reroutes: { r0: { id: 'r0' } }, boundary: { body: [
          { kind: 'input', id: 'wall', displayName: 'From outside', binds: { kind: 'port', node: 'wall', port: 'value' } },
        ] } },
        wrapper: { id: 'wrapper', name: 'Nested body', nextOrdinal: 1, nodes: {
          shared: { id: 'shared', type: '#body', values: {} },
        }, links: {}, nets: {}, reroutes: {}, boundary: { body: [] } },
      },
      view: { graphs: {
        g0: { nodes: {
          frame: { position: { x: 60, y: 100 }, frame: { open: true } },
          nested: { position: { x: 900, y: 100 }, frame: { open: true } },
          n0: { position: { x: 100, y: 650 } }, n1: { position: { x: 490, y: 690 } },
        } },
        body: { nodes: {
          n0: { position: { x: 40, y: 100 } }, n1: { position: { x: 410, y: 130 } },
          wall: { position: { x: 410, y: 330 } },
        }, reroutes: { r0: { position: { x: 350, y: 270 } } },
        groups: { group: { id: 'group', title: 'Inner group', bounds: { x: 20, y: 65, width: 700, height: 255 } } } },
        wrapper: { nodes: { shared: { position: { x: 30, y: 70 }, frame: { open: true } } } },
      } },
    }, 'Mixed selection Copy')
  })).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .filter((node) => node.source?.graphId === 'body').length)).toBe(6)
  const before = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
  const addresses = await page.evaluate(() => {
    const scene = window.__dinksterTest!.renderer!.getScene()
    return {
      first: scene.nodes.filter((node) => node.source?.instancePath[0] === 'frame').map((node) => node.id),
      shared: scene.nodes.filter((node) => node.source?.graphId === 'body' && node.source.instancePath[0] !== 'frame').map((node) => node.id),
      bends: scene.reroutes.map((point) => point.id), groups: scene.groups.map((group) => group.id),
    }
  })
  // Local IDs stay distinct across displayed occurrences; overlapping selection within one copies once.
  const cases = [
    { nodes: ['n0', 'n1', ...addresses.first], bends: [addresses.bends[0]!], groups: [addresses.groups[0]!], count: 5, links: 3, frames: 0 },
    { nodes: ['n0', 'frame', ...addresses.first], bends: [addresses.bends[0]!], groups: [addresses.groups[0]!], count: 2, links: 1, frames: 1 },
    { nodes: ['n0', ...addresses.first, ...addresses.shared], bends: addresses.bends, groups: addresses.groups, count: 7, links: 4, frames: 0 },
    { nodes: ['n0', addresses.first[0]!, addresses.shared[1]!], bends: [], groups: [], count: 3, links: 0, frames: 0 },
    { nodes: ['n0', 'frame', ...addresses.shared], bends: [addresses.bends[1]!], groups: [addresses.groups[1]!], count: 5, links: 3, frames: 1 },
  ]
  for (const [index, selected] of cases.entries()) {
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
      .filter((node) => node.source === undefined).length)).toBe(4)
    const positions = await page.evaluate(({ nodes, bends, groups }) => {
      const renderer = window.__dinksterTest!.renderer!
      renderer.setViewport({ x: 0, y: 0, scale: 0.6 })
      window.__dinksterTest!.controller!.setSelection(nodes, [], bends, groups)
      return renderer.getScene().nodes.filter((node) => nodes.includes(node.id)).map((node) => ({
        id: node.source?.nodeId ?? node.id, graph: node.source?.graphId ?? 'g0',
        frameId: node.source?.frameId, x: node.x, y: node.y,
      }))
    }, selected)
    const sourceGeometry = await page.evaluate(({ bends, groups }) => {
      const scene = window.__dinksterTest!.renderer!.getScene()
      return {
        bends: scene.reroutes.filter((point) => bends.includes(point.id)).map((point) => ({
          frameId: point.source?.frameId, x: point.x, y: point.y,
        })),
        groups: scene.groups.filter((group) => groups.includes(group.id)).map((group) => ({
          frameId: group.source?.frameId, x: group.x, y: group.y,
          width: group.width, height: group.height,
        })),
      }
    }, selected)
    await page.evaluate(() => navigator.clipboard.writeText('not copied'))
    if (index === 0) await page.screenshot({ path: testInfo.outputPath('mixed-copy-selection.png') })
    await page.keyboard.press('Control+c')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('not copied')
    await page.mouse.move(800, 700)
    await page.keyboard.press('Control+v')
    await expect.poll(() => page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes).length))
      .toBe(4 + selected.count)
    const pasted = await page.evaluate(() => {
      const doc = window.__dinksterTest!.app.activeTab()!.store.doc
      const ids = [...window.__dinksterTest!.controller!.getSelection()]
      return {
        nodes: ids.map((id) => ({ data: doc.graphs.g0!.nodes[id]!, view: doc.view.graphs.g0!.nodes[id]! })),
        frameBodies: ids.map(id => doc.graphs.g0!.nodes[id]!.type).filter(type => type.startsWith('#'))
          .map(type => doc.graphs[type.slice(1)]!.nodes),
        links: Object.entries(doc.graphs.g0!.links).filter(([id]) => id !== 'l0' && id !== 'wall').map(([, link]) => link),
        bends: Object.entries(doc.view.graphs.g0!.reroutes ?? {}).map(([id, view]) => ({ id, ...view })),
        groups: Object.values(doc.view.graphs.g0!.groups ?? {}),
        selectedGroups: [...window.__dinksterTest!.controller!.getGroupSelection()],
        selectedBends: [...window.__dinksterTest!.controller!.getRerouteSelection()],
      }
    })
    expect(pasted.nodes).toHaveLength(selected.count)
    expect(pasted.links).toHaveLength(selected.links)
    expect(pasted.nodes.filter((item) => item.data.type.startsWith('#'))).toHaveLength(selected.frames)
    expect(pasted.bends).toHaveLength(index === 2 ? 2 : index === 1 || index === 3 ? 0 : 1)
    expect(pasted.groups).toHaveLength(index === 2 ? 2 : index === 1 || index === 3 ? 0 : 1)
    expect(pasted.selectedGroups).toEqual(pasted.groups.map((group) => group.id))
    expect([...pasted.selectedBends].sort()).toEqual(pasted.bends.map((bend) => bend.id).sort())
    const nodeRef = (label: string) => ({ node: pasted.nodes.find((item) => item.data.values.label === label)!.data.id, port: 'value' })
    const expectedLinks = []
    if (index === 0) expectedLinks.push({ from: nodeRef('outside'), to: nodeRef('outside preview') })
    if (selected.frames > 0) {
      expect(pasted.frameBodies).toEqual([before.graphs.body!.nodes])
      expectedLinks.push({ from: nodeRef('outside'),
        to: { node: pasted.nodes.find((item) => item.data.type.startsWith('#'))!.data.id, port: 'wall' } })
    }
    if (index === 2) {
      const root = positions.find((item) => item.graph === 'g0' && item.id === 'n0')!
      const outside = pasted.nodes.find((item) => item.data.values.label === 'outside')!
      const dx = outside.view.position!.x - root.x
      const dy = outside.view.position!.y - root.y
      const matchedNodes = new Set<string>()
      for (const frameId of new Set(positions.filter((item) => item.graph === 'body').map((item) => item.frameId))) {
        const occurrence = positions.filter((item) => item.graph === 'body' && item.frameId === frameId)
        expect(occurrence).toHaveLength(3)
        const ids = new Map<string, string>()
        for (const source of occurrence) {
          const matches = pasted.nodes.filter((item) =>
            item.data.values.label === before.graphs.body!.nodes[source.id]!.values.label
            && Math.abs(item.view.position!.x - (source.x + dx)) < 0.005
            && Math.abs(item.view.position!.y - (source.y + dy)) < 0.005)
          expect(matches).toHaveLength(1)
          ids.set(source.id, matches[0]!.data.id)
          matchedNodes.add(matches[0]!.data.id)
        }
        const sourceBend = sourceGeometry.bends.find((point) => point.frameId === frameId)!
        const bends = pasted.bends.filter((point) =>
          Math.abs(point.position!.x - (sourceBend.x + dx)) < 0.005
          && Math.abs(point.position!.y - (sourceBend.y + dy)) < 0.005)
        expect(bends).toHaveLength(1)
        const sourceGroup = sourceGeometry.groups.find((group) => group.frameId === frameId)!
        const groups = pasted.groups.filter((group) =>
          Math.abs(group.bounds.x - (sourceGroup.x + dx)) < 0.005
          && Math.abs(group.bounds.y - (sourceGroup.y + dy)) < 0.005)
        expect(groups).toHaveLength(1)
        expect(groups[0]!.bounds.width).toBe(sourceGroup.width)
        expect(groups[0]!.bounds.height).toBe(sourceGroup.height)
        const bend = { reroute: bends[0]!.id }
        expectedLinks.push({ from: { node: ids.get('n0')!, port: 'value' }, to: bend },
          { from: bend, to: { node: ids.get('n1')!, port: 'value' } })
      }
      expect(matchedNodes.size).toBe(6)
      expect(expectedLinks).toHaveLength(4)
    } else if (pasted.bends.length > 0) {
      const bend = { reroute: pasted.selectedBends[0]! }
      expectedLinks.push({ from: nodeRef('inside'), to: bend }, { from: bend, to: nodeRef('inside preview') })
    }
    expect(pasted.links.map(({ from, to }) => JSON.stringify({ from, to })).sort()).toEqual(expectedLinks.map((link) => JSON.stringify(link)).sort())
    const outside = pasted.nodes.find((item) => item.data.values.label === 'outside')!
    expect(outside.view.position!.x).toBeGreaterThan(1000)
    const inside = pasted.nodes.find((item) => item.data.values.label === 'inside')
    if (inside !== undefined) {
      const source = positions.find((item) => item.graph === 'body' && item.id === 'n0')!
      const root = positions.find((item) => item.graph === 'g0' && item.id === 'n0')!
      expect(inside.view.position!.x - outside.view.position!.x).toBeCloseTo(source.x - root.x)
      expect(inside.view.position!.y - outside.view.position!.y).toBeCloseTo(source.y - root.y)
    }
    if (index === 0) {
      await page.evaluate(() => {
        const renderer = window.__dinksterTest!.renderer!
        const ids = window.__dinksterTest!.controller!.getSelection()
        const nodes = renderer.getScene().nodes.filter((node) => ids.has(node.id))
        renderer.setViewport({ x: 100 - Math.min(...nodes.map((node) => node.x)) * 0.85,
          y: 120 - Math.min(...nodes.map((node) => node.y)) * 0.85, scale: 0.85 })
      })
      await page.screenshot({ path: testInfo.outputPath('mixed-copy-paste.png') })
      const drag = await page.evaluate(() => {
        const renderer = window.__dinksterTest!.renderer!
        const controller = window.__dinksterTest!.controller!
        const group = renderer.getScene().groups.find((item) => controller.getGroupSelection().has(item.id))!
        const viewport = renderer.getViewport()
        const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
        return { x: rect.left + (group.x + group.width - 40) * viewport.scale + viewport.x,
          y: rect.top + (group.y + 10) * viewport.scale + viewport.y }
      })
      await page.mouse.move(drag.x, drag.y)
      await page.mouse.down()
      await page.mouse.move(drag.x + 34, drag.y + 51, { steps: 5 })
      await page.mouse.up()
      await expect.poll(() => page.evaluate(() => {
        const view = window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs.g0!
        return [...window.__dinksterTest!.controller!.getSelection()].map((id) => view.nodes[id]!.position!)
      })).toEqual(pasted.nodes.map((item) => ({
        x: expect.closeTo(item.view.position!.x + 40, 1),
        y: expect.closeTo(item.view.position!.y + 60, 1),
      })))
      const moved = await page.evaluate(() => {
        const view = window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs.g0!
        return {
          nodes: [...window.__dinksterTest!.controller!.getSelection()].map((id) => view.nodes[id]!.position!),
          bend: Object.values(view.reroutes ?? {})[0]!.position!,
          group: Object.values(view.groups ?? {})[0]!.bounds,
        }
      })
      for (const [index, position] of moved.nodes.entries()) {
        expect(position.x - pasted.nodes[index]!.view.position!.x).toBeCloseTo(40, 1)
        expect(position.y - pasted.nodes[index]!.view.position!.y).toBeCloseTo(60, 1)
      }
      expect(moved.bend.x - pasted.bends[0]!.position!.x).toBeCloseTo(40, 1)
      expect(moved.bend.y - pasted.bends[0]!.position!.y).toBeCloseTo(60, 1)
      expect(moved.group.x - pasted.groups[0]!.bounds.x).toBeCloseTo(40, 1)
      expect(moved.group.y - pasted.groups[0]!.bounds.y).toBeCloseTo(60, 1)
      await page.keyboard.press('Control+z')
    }
    await page.keyboard.press('Control+z')
    await expect.poll(() => page.evaluate(() => {
      const graph = window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!
      return { nodes: graph.nodes, links: graph.links, nets: graph.nets, reroutes: graph.reroutes }
    })).toEqual({ nodes: before.graphs.g0!.nodes, links: before.graphs.g0!.links,
      nets: before.graphs.g0!.nets, reroutes: before.graphs.g0!.reroutes })
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.body)).toEqual(before.graphs.body)
  }
  expect(await page.evaluate((before) => {
    const doc = structuredClone(before)
    doc.graphs.body!.links = {}
    doc.graphs.body!.nets = { named: { id: 'named', name: 'Value',
      source: { node: 'n0', port: 'value' }, sinks: [{ node: 'n1', port: 'value' }] } }
    return window.__dinksterTest!.app.openDocument(doc, 'Mixed named-wire Copy')
  }, before)).toEqual([])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .filter((node) => node.source?.graphId === 'body').length)).toBe(6)
  for (const sameSurface of [true, false]) {
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
      .filter((node) => node.source === undefined).length)).toBe(4)
    await page.evaluate((sameSurface) => {
      const scene = window.__dinksterTest!.renderer!.getScene()
      const source = scene.nodes.find((node) => node.source?.instancePath[0] === 'frame' && node.source.nodeId === 'n0')!
      const sink = scene.nodes.find((node) => node.source?.graphId === 'body' &&
        (node.source.instancePath[0] === 'frame') === sameSurface && node.source.nodeId === 'n1')!
      window.__dinksterTest!.controller!.setSelection(['n0', source.id, sink.id])
      window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.6 })
    }, sameSurface)
    await page.evaluate(() => navigator.clipboard.writeText('not copied'))
    await page.keyboard.press('Control+c')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('not copied')
    await page.mouse.move(800, 700)
    await page.keyboard.press('Control+v')
    await expect.poll(() => page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes).length)).toBe(7)
    const pasted = await page.evaluate(() => {
      const graph = window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!
      return { nets: Object.values(graph.nets), nodes: graph.nodes }
    })
    expect(pasted.nets).toHaveLength(1)
    const net = pasted.nets[0]!
    expect(pasted.nodes[net.source.node]!.values.label).toBe('inside')
    expect(net.sinks).toHaveLength(sameSurface ? 1 : 0)
    if (sameSurface) expect(pasted.nodes[net.sinks[0]!.node]!.values.label).toBe('inside preview')
    await page.evaluate(() => {
      const renderer = window.__dinksterTest!.renderer!
      const ids = window.__dinksterTest!.controller!.getSelection()
      const nodes = renderer.getScene().nodes.filter((node) => ids.has(node.id))
      renderer.setViewport({ x: 100 - Math.min(...nodes.map((node) => node.x)) * 0.6,
        y: 120 - Math.min(...nodes.map((node) => node.y)) * 0.6, scale: 0.6 })
    })
    await page.screenshot({ path: testInfo.outputPath(`named-copy-${sameSurface ? 'same' : 'separate'}.png`) })
    await page.keyboard.press('Control+z')
    await expect.poll(() => page.evaluate(() => Object.values(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nets))).toEqual([])
  }
})

test('copying expanded frames keeps their groups and converting groups preserves their contents', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(await page.evaluate(() => window.__dinksterTest!.app.openDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'frame-group-clipboard', root: 'g0',
    graphs: {
      g0: { id: 'g0', name: 'Root', nodes: { outer: { id: 'outer', type: '#body', values: {} } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 },
      body: { id: 'body', name: 'Body', nodes: { inner: { id: 'inner', type: '#atom', values: {} } },
        links: {}, nets: {}, reroutes: {}, boundary: { body: [] }, nextOrdinal: 1 },
      atom: { id: 'atom', name: 'Inner', nodes: { text: { id: 'text', type: 'ClipboardText', values: { text: 'inside' } } },
        links: {}, nets: {}, reroutes: {}, boundary: { body: [] }, nextOrdinal: 1 },
    },
    view: { graphs: {
      g0: { nodes: { outer: { position: { x: 80, y: 140 }, frame: { open: true } } },
        groups: { outerGroup: { id: 'outerGroup', title: 'Outer group', bounds: { x: 60, y: 100, width: 320, height: 180 } } } },
      body: { nodes: { inner: { position: { x: 40, y: 140 }, frame: { open: true, width: 600 } } },
        groups: { innerGroup: { id: 'innerGroup', title: 'Inner group', bounds: { x: 20, y: 100, width: 320, height: 180 } } } },
      atom: { nodes: { text: { position: { x: 600, y: 100 } } } },
    } },
  }, 'Frame group clipboard'))).toEqual([])
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.settleWorkflow(app.activeTab()!)
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().groups.length)).toBe(2)
  for (const [nodeId, title, graphId, groupId] of [
    ['outer', 'Outer group', 'g0', 'outerGroup'], ['inner', 'Inner group', 'body', 'innerGroup'],
  ]) {
    await expect.poll(() => page.evaluate(({ nodeId, title }) => {
      const scene = window.__dinksterTest!.renderer!.getScene()
      // The extracted frame also contains inner. Wait for undo to restore its original path.
      return scene.nodes.some((node) => node.id === nodeId ||
        (node.source?.instancePath[0] === 'outer' && node.source.nodeId === nodeId))
        && scene.groups.some((group) => group.title === title)
    }, { nodeId, title })).toBe(true)
    await page.evaluate(({ nodeId, title }) => {
      const bridge = window.__dinksterTest!
      const scene = bridge.renderer!.getScene()
      const node = scene.nodes.find((node) => node.id === nodeId || node.source?.nodeId === nodeId)!
      const group = scene.groups.find((group) => group.title === title)!
      if (node.x + node.layout.width <= group.x + group.width) throw new Error('The expanded frame must exceed its group')
      bridge.controller!.setSelection([node.id], [], [], [group.id])
      bridge.renderer!.setViewport({ x: 0, y: 0, scale: 0.5 })
    }, { nodeId, title })
    await page.evaluate(() => navigator.clipboard.writeText('not copied'))
    await page.keyboard.press('Control+c')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('not copied')
    const copied = await page.evaluate(async () => JSON.parse(await navigator.clipboard.readText()))
    expect(copied.scope.graph).toBe(graphId)
    expect(copied.groupMembership.nodes[nodeId!]).toBe(groupId)
    await page.mouse.move(850, 500)
    await page.keyboard.press('Control+v')
    await expect.poll(() => graphCounts(page)).toMatchObject({ nodes: 2 })
    await expect.poll(() => page.evaluate(() => {
      const bridge = window.__dinksterTest!
      const tab = bridge.app.activeTab()!
      const id = [...bridge.controller!.getSelection()][0]!
      const groupId = tab.store.doc.view.graphs.g0!.groupMembership!.nodes[id]!
      const scene = bridge.renderer!.getScene()
      return scene.nodes.some((node) => node.id === id)
        && scene.groups.some((group) => group.id === groupId)
    })).toBe(true)
    const pasted = await page.evaluate(() => {
      const bridge = window.__dinksterTest!
      const tab = bridge.app.activeTab()!
      const id = [...bridge.controller!.getSelection()][0]!
      const groupId = tab.store.doc.view.graphs.g0!.groupMembership!.nodes[id]!
      const group = bridge.renderer!.getScene().groups.find((group) => group.id === groupId)!
      const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
      return { id, position: tab.store.doc.view.graphs.g0!.nodes[id]!.position!,
        x: rect.left + (group.x + group.width / 2) * 0.5, y: rect.top + (group.y + 10) * 0.5 }
    })
    await page.mouse.move(pasted.x, pasted.y)
    await page.mouse.down()
    await page.mouse.move(pasted.x + 50, pasted.y + 30, { steps: 5 })
    await page.mouse.up()
    await expect.poll(() => page.evaluate((id) => window.__dinksterTest!.app.activeTab()!.store.doc.view.graphs.g0!.nodes[id]!.position, pasted.id))
      .toEqual({ x: pasted.position.x + 100, y: pasted.position.y + 60 })
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await expect.poll(() => graphCounts(page)).toMatchObject({ nodes: 1 })
    await expect.poll(() => page.evaluate(({ id, nodeId, title }) => {
      const scene = window.__dinksterTest!.renderer!.getScene()
      return !scene.nodes.some((node) => node.id === id)
        && scene.nodes.some((node) => node.id === nodeId || node.source?.nodeId === nodeId)
        && scene.groups.some((group) => group.title === title)
    }, { id: pasted.id, nodeId, title })).toBe(true)
    await page.evaluate((title) => {
      const bridge = window.__dinksterTest!
      const group = bridge.renderer!.getScene().groups.find((group) => group.title === title)!
      bridge.controller!.setSelection([], [], [], [group.id])
    }, title)
    await page.keyboard.press('Control+Shift+E')
    await expect.poll(() => page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs).length)).toBe(4)
    const extracted = await page.evaluate(({ graphId, nodeId }) => {
      const doc = window.__dinksterTest!.app.activeTab()!.store.doc as unknown as import('@dinkster/core').WorkflowDocument
      const parent = doc.graphs[graphId!]!
      const replacement = Object.values(parent.nodes)[0]!
      const bodyId = replacement.type.slice(1)
      const body = doc.graphs[bodyId]!
      const view = doc.view.graphs[bodyId]!
      const child = Object.values(body.nodes)[0]!
      return { originalRemains: nodeId! in parent.nodes, type: child.type,
        name: body.name, open: doc.view.graphs[graphId!]!.nodes[replacement.id]!.frame?.open,
        members: Object.values(view.groupMembership?.nodes ?? {}), groups: Object.keys(view.groups ?? {}) }
    }, { graphId, nodeId })
    expect(extracted).toEqual({ originalRemains: false, type: nodeId === 'outer' ? '#body' : '#atom',
      name: title, open: true, members: [], groups: [] })
    await page.keyboard.press('Control+z')
    await expect.poll(() => page.evaluate(() => Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs).length)).toBe(3)
  }
})

test('pasting a dynamic node removes unused members without recycling identity', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const scalar = { kind: 'concrete', name: 'FLOAT' }
    app.registerSchemas([{
      type: 'ClipboardAutogrow', displayName: 'Clipboard Autogrow', category: 'test',
      source: 'v3', isOutputNode: false,
      body: [{
        kind: 'group', id: 'values',
        value: { kind: 'input', id: 'value', type: scalar, optional: false },
        keys: { kind: 'numbered', prefix: 'value', start: 1, pad: 0 },
        grows: 'link', minMembers: 0, maxMembers: 10,
      }],
    }] as never)
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'clipboard-autogrow', root: 'g0',
      graphs: { g0: {
        id: 'g0', name: 'root',
        nodes: {
          dynamic: {
            id: 'dynamic', type: 'ClipboardAutogrow', values: {},
            dynamic: { values: { members: ['value4'], seq: 4 } },
          },
        },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 10,
      } },
      view: { graphs: { g0: { nodes: { dynamic: { position: { x: 200, y: 160 } } } } } },
    } as never, 'Clipboard Autogrow')
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .some((node) => node.id === 'dynamic'))).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection(['dynamic']))

  await page.keyboard.press('Control+c')
  await page.keyboard.press('Control+v')
  await expect.poll(() => page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const pasted = [...window.__dinksterTest!.controller!.getSelection()][0]!
    const sceneNode = window.__dinksterTest!.renderer!.getScene().nodes.find((node) => node.id === pasted)
    return {
      original: tab.store.doc.graphs.g0!.nodes.dynamic!.dynamic,
      pastedIsNew: pasted !== 'dynamic',
      dynamic: tab.store.doc.graphs.g0!.nodes[pasted]!.dynamic,
      members: sceneNode?.layout.pins
        .filter((pin) => pin.direction === 'in' && pin.address.port.startsWith('values.'))
        .map((pin) => ({
          id: pin.address.port,
          ghost: pin.ghost === true,
          familyMember: pin.familyMember === true,
          optional: pin.optional === true,
        })),
    }
  })).toEqual({
    original: { values: { members: ['value4'], seq: 4 } },
    pastedIsNew: true,
    dynamic: { values: { seq: 4 } },
    // The spare member is offered past the counter, never value4 again.
    members: [
      { id: 'values.value5', ghost: true, familyMember: true, optional: true },
    ],
  })
  const pastedId = await page.evaluate(() => [...window.__dinksterTest!.controller!.getSelection()][0]!)

  await page.keyboard.press('Control+z')
  await expect.poll(() => page.evaluate((id) =>
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes[id],
  pastedId)).toBeUndefined()
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.redo())).toBe(true)
  await expect.poll(() => page.evaluate((id) =>
    window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes[id]!.dynamic,
  pastedId)).toEqual({ values: { seq: 4 } })
})

test('connected paste restores incoming node links only and undoes in one step', async ({ page }) => {
  await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    tab.store.dispatch({ command: 'link.disconnect', params: { graphId: 'g0', linkId: 'l1' } })
    tab.store.dispatch({ command: 'link.connect', params: {
      graphId: 'g0', from: { node: 'n0', port: 'IMAGE' }, to: { node: 'n1', port: 'input' },
    } })
    window.__dinksterTest!.controller!.setSelection(['n1'])
  })
  await page.keyboard.press('Control+c')
  await page.keyboard.press('Control+Shift+v')
  await expect.poll(() => graphCounts(page)).toEqual({ nodes: 4, links: 3, reroutes: 1 })
  const restored = await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const pasted = [...window.__dinksterTest!.controller!.getSelection()][0]!
    const links = Object.values(tab.store.doc.graphs.g0!.links)
    return {
      pasted,
      incoming: links.some((link) => 'node' in link.from && link.from.node === 'n0' && 'node' in link.to && link.to.node === pasted),
      outgoing: links.some((link) => 'node' in link.from && link.from.node === pasted),
    }
  })
  expect(restored.incoming).toBe(true)
  expect(restored.outgoing).toBe(false)
  await page.keyboard.press('Control+z')
  await expect.poll(() => graphCounts(page)).toEqual({ nodes: 3, links: 2, reroutes: 1 })
})

test('connected paste restores an incoming link into a widget-backed input (audit)', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'FloatOut', displayName: 'Float Out', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'output', id: 'out', type: { kind: 'concrete', name: 'FLOAT' } }],
    }, {
      type: 'FloatWidget', displayName: 'Float Widget', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'value', type: { kind: 'concrete', name: 'FLOAT' }, optional: true,
        widget: { widgetType: 'FLOAT', options: {}, default: 0 } }],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'clipboard-widget-target', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: {
        fsrc: { id: 'fsrc', type: 'FloatOut', values: {} },
        fwid: { id: 'fwid', type: 'FloatWidget', values: { value: 2.5 } },
      }, links: {
        l0: { id: 'l0', from: { node: 'fsrc', port: 'out' }, to: { node: 'fwid', port: 'value' } },
      }, nets: {}, reroutes: {}, nextOrdinal: 10 } },
      view: { graphs: { g0: { nodes: {
        fsrc: { position: { x: 100, y: 100 } }, fwid: { position: { x: 500, y: 100 } },
      } } } },
    }, 'Clipboard Widget Target')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .some((node) => node.id === 'fwid'))).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection(['fwid']))
  await page.keyboard.press('Control+c')
  await page.keyboard.press('Control+Shift+v')
  await expect.poll(() => graphCounts(page)).toEqual({ nodes: 3, links: 2, reroutes: 0 })
  const restored = await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const pasted = [...window.__dinksterTest!.controller!.getSelection()][0]!
    const links = Object.values(tab.store.doc.graphs.g0!.links)
    return {
      incoming: links.some((link) => 'node' in link.from && link.from.node === 'fsrc' && 'node' in link.to && link.to.node === pasted && link.to.port === 'value'),
      outgoing: links.some((link) => 'node' in link.from && link.from.node === pasted),
    }
  })
  expect(restored.incoming).toBe(true)
  expect(restored.outgoing).toBe(false)
  await page.keyboard.press('Control+z')
  await expect.poll(() => graphCounts(page)).toEqual({ nodes: 2, links: 1, reroutes: 0 })
})

test('system clipboard pastes into a second document and foreign text is ignored', async ({ page }) => {
  await page.evaluate(() => navigator.clipboard.writeText('not copied'))
  await selectTopology(page)
  await page.keyboard.press('Control+c')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('dinkster.image.empty_image')
  await page.evaluate(async () => (await window.__dinksterTest!.app.openDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'clipboard-target', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'root', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 0 } },
    view: { graphs: { g0: { nodes: {} } } },
  }, 'Clipboard Target')))
  await waitForClipboardWorkspace(page, 'clipboard-target')
  await page.keyboard.press('Control+v')
  await expect.poll(() => graphCounts(page)).toEqual({ nodes: 2, links: 2, reroutes: 1 })

  await page.evaluate(() => navigator.clipboard.writeText('unrelated text'))
  await page.keyboard.press('Control+v')
  await page.waitForTimeout(100)
  expect(await graphCounts(page)).toEqual({ nodes: 2, links: 2, reroutes: 1 })
})

test('subgraph copy across tabs carries nested definitions and undoes atomically', async ({ page }) => {
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    app.registerSchemas([{
      type: 'NestedPass', displayName: 'Nested Pass', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'image', displayName: 'Source Image', type: { kind: 'concrete', name: 'IMAGE' }, optional: false },
        { kind: 'output', id: 'result', displayName: 'Result Image', type: { kind: 'concrete', name: 'IMAGE' } },
      ],
    }])
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'clipboard-subgraph-source', root: 'g0',
      graphs: {
        g0: { id: 'g0', name: 'Source', nodes: { instance: { id: 'instance', type: '#outer', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 },
        outer: {
          id: 'outer', name: 'Outer', nodes: { nested: { id: 'nested', type: '#inner', values: {} } }, links: {}, nets: {}, reroutes: {},
          boundary: {
            body: [
              { kind: 'input', id: 'source', binds: { kind: 'port', node: 'nested', port: 'source' } },
              { kind: 'output', id: 'result', binds: { kind: 'port', node: 'nested', port: 'result' } },
            ],
          }, nextOrdinal: 1,
        },
        inner: {
          id: 'inner', name: 'Inner', nodes: { pass: { id: 'pass', type: 'NestedPass', values: {} } }, links: {}, nets: {}, reroutes: {},
          boundary: {
            body: [
              { kind: 'input', id: 'source', binds: { kind: 'port', node: 'pass', port: 'image' } },
              { kind: 'output', id: 'result', binds: { kind: 'port', node: 'pass', port: 'result' } },
            ],
          }, nextOrdinal: 1,
        },
      },
      view: { graphs: {
        g0: { nodes: { instance: { position: { x: 260, y: 220 } } } },
        outer: { nodes: { nested: { position: { x: 300, y: 220 } } } },
        inner: { nodes: { pass: { position: { x: 300, y: 220 } } } },
      } },
    }, 'Subgraph Source')
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 })
  })
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .some((node) => node.id === 'instance'))).toBe(true)
  await page.evaluate(() => window.__dinksterTest!.controller!.setSelection(['instance']))
  await page.keyboard.press('Control+c')
  await page.evaluate(async () => (await window.__dinksterTest!.app.openDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'clipboard-subgraph-target', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Target', nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 0 } },
    view: { graphs: { g0: { nodes: {} } } },
  }, 'Subgraph Target')))
  await waitForClipboardWorkspace(page, 'clipboard-subgraph-target')
  await page.mouse.move(620, 360)
  await page.keyboard.press('Control+v')

  const pastedState = () => page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const node = Object.values(tab.store.doc.graphs.g0!.nodes)[0]
    if (node === undefined) return undefined
    const outerId = node.type.startsWith('#') ? node.type.slice(1) : ''
    const outer = tab.store.doc.graphs[outerId]
    const nested = outer === undefined ? undefined : Object.values(outer.nodes)[0]
    const innerId = nested?.type.startsWith('#') ? nested.type.slice(1) : ''
    const scene = (window.__dinksterTest!.renderer!.getScene().nodes as unknown as readonly {
      id: string
      missingSchema?: boolean
    }[]).find((candidate) => candidate.id === node.id)
    return {
      nodeId: node.id,
      outerId,
      innerId,
      graphCount: Object.keys(tab.store.doc.graphs).length,
      resolved: scene !== undefined && scene.missingSchema !== true,
    }
  })
  await expect.poll(pastedState).toMatchObject({ graphCount: 3, resolved: true })
  const pasted = await pastedState()
  if (pasted === undefined) throw new Error('pasted subgraph did not materialize')
  expect(pasted.outerId).not.toBe('')
  expect(pasted.innerId).not.toBe('')
  if (proofDir) await page.screenshot({ path: join(proofDir, 'cross-tab-subgraph-paste.png'), animations: 'disabled', fullPage: true })

  const point = await subgraphMarkPoint(page, pasted.nodeId)
  await page.mouse.dblclick(point.x, point.y)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.graphStack.get().at(-1))).toBe(pasted.outerId)

  await page.evaluate(() => window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 1 }))
  const nestedPoint = await subgraphMarkPoint(page, 'nested')
  await page.mouse.dblclick(nestedPoint.x, nestedPoint.y)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.graphStack.get().at(-1))).toBe(pasted.innerId)
  if (proofDir) await page.screenshot({ path: join(proofDir, 'cross-tab-nested-definition.png'), animations: 'disabled', fullPage: true })
  await page.getByTestId('graph-breadcrumb').locator('.crumb').first().click()

  await page.keyboard.press('Control+z')
  await expect.poll(() => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return { nodes: Object.keys(doc.graphs.g0!.nodes).length, graphs: Object.keys(doc.graphs).length }
  })).toEqual({ nodes: 0, graphs: 1 })
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(() => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return { nodes: Object.keys(doc.graphs.g0!.nodes).length, graphs: Object.keys(doc.graphs).length }
  })).toEqual({ nodes: 1, graphs: 3 })

  await expect.poll(() => page.evaluate((id) => window.__dinksterTest!.renderer!.getScene().nodes
    .some((node) => node.id === id), pasted.nodeId)).toBe(true)
  await page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    window.__dinksterTest!.controller!.setSelection([Object.keys(doc.graphs.g0!.nodes)[0]!])
  })
  await page.keyboard.press('Control+c')
  await page.keyboard.press('Control+v')
  await expect.poll(() => page.evaluate(() => {
    const doc = window.__dinksterTest!.app.activeTab()!.store.doc
    return { nodes: Object.keys(doc.graphs.g0!.nodes).length, graphs: Object.keys(doc.graphs).length }
  })).toEqual({ nodes: 2, graphs: 3 })
})

test('clipboard shortcuts in a text widget remain native', async ({ page }) => {
  const point = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((n) => n.id === 'text')!
    const row = node.layout.rows.find((r) => r.kind === 'widget' && r.inputId === 'text')
    if (row === undefined) throw new Error(`text widget row missing: ${JSON.stringify(node.layout.rows)}`)
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + node.x + node.layout.width / 2, y: rect.top + node.y + row.y + row.height / 2 }
  })
  await page.mouse.click(point.x, point.y)
  const input = page.getByTestId('widget-editor').locator('input')
  await input.fill('native')
  await input.press('Control+a')
  await input.press('Control+c')
  await input.press('End')
  await input.press('Control+v')
  await expect(input).toHaveValue('nativenative')
  await input.press('Control+a')
  await input.press('Control+x')
  await expect(input).toHaveValue('')
  await input.press('Control+v')
  await expect(input).toHaveValue('nativenative')
  expect(await graphCounts(page)).toEqual({ nodes: 3, links: 2, reroutes: 1 })
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.text!.values.text)).toBe('unchanged')
})

test('node Copy and canvas Paste context menu round-trip at the invocation point', async ({ page }) => {
  await selectTopology(page)
  const previousIds = await page.evaluate(() =>
    Object.keys(window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes),
  )
  const nodePoint = await page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find((n) => n.id === 'n0')!
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: rect.left + node.x + node.layout.width / 2, y: rect.top + node.y + node.layout.headerHeight / 2 }
  })
  await page.mouse.click(nodePoint.x, nodePoint.y, { button: 'right' })
  await page.locator('[data-item-id="core.node.copy"]').click()
  await page.mouse.click(750, 650, { button: 'right' })
  await page.locator('[data-item-id="core.canvas.paste"]').click()
  await expect.poll(() => graphCounts(page)).toEqual({ nodes: 5, links: 4, reroutes: 2 })
  await expect.poll(() => page.evaluate(
    (ids) => window.__dinksterTest!.renderer!.getScene().nodes.filter((node) => !ids.includes(node.id)).length,
    previousIds,
  )).toBe(2)
  const anchored = await page.evaluate((before) => {
    const renderer = window.__dinksterTest!.renderer!
    const nodes = renderer.getScene().nodes.filter((node) => !before.includes(node.id))
    const rect = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { minX: Math.min(...nodes.map((node) => node.x)), canvasLeft: rect.left }
  }, previousIds)
  expect(anchored.minX).toBeCloseTo(750 - anchored.canvasLeft, 0)
})
