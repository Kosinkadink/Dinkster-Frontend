/**
 * Legacy litegraph import through the real app: openDocument detects the
 * foreign format, translates it against the backend schema registry
 * (positional widgets -> ID-keyed values, Reroute nodes -> first-class
 * reroutes, Set/Get and Use Everywhere -> named nets) and the result renders
 * + surfaces translation notes in the problems panel. The store must only
 * ever contain the native format.
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, nativeTest as test, openRailPanel, waitForWorkspaceReady } from './fixtures.js'

const importEvidenceDir = fileURLToPath(new URL('../../../test-results/issue-381/', import.meta.url))
const comboEvidenceDir = fileURLToPath(new URL('../../../test-results/issue-118/', import.meta.url))
const sd15DefaultWorkflow = JSON.parse(readFileSync(
  fileURLToPath(new URL('../fixtures/comfyui-default-workflow.json', import.meta.url)),
  'utf8',
)) as Record<string, unknown>

// Simplified frontend contract schemas, not a native runtime catalog snapshot.
const input = (id: string, type: string, widget?: Record<string, unknown>, row?: Record<string, unknown>) => ({
  kind: 'input', id, type: { kind: 'concrete', types: [type] }, ...(widget ? { widget } : {}), ...row,
})
const output = (id: string) => ({ kind: 'output', id, type: { kind: 'concrete', types: [id] } })
const nativeSchemas = {
  CheckpointLoaderSimple: { body: [
    input('ckpt_name', 'COMBO', { type: 'COMBO', options: ['sd15.safetensors', 'v1-5-pruned-emaonly.safetensors', 'v1-5-pruned-emaonly-fp16.safetensors'] }),
    output('MODEL'), output('CLIP'), output('VAE'),
  ] },
  CLIPTextEncode: { outputNode: true, body: [
    input('text', 'STRING'), input('clip', 'CLIP'), output('CONDITIONING'),
  ] },
  EmptyLatentImage: { body: [
    input('width', 'INT'), input('height', 'INT'), input('batch_size', 'INT'), output('LATENT'),
  ] },
  KSampler: { body: [
    input('model', 'MODEL'), input('seed', 'INT', undefined, { afterRun: 'fixed' }),
    input('steps', 'INT'), input('cfg', 'FLOAT'),
    input('sampler_name', 'COMBO', { type: 'COMBO', options: ['euler', 'heun'] }),
    input('scheduler', 'COMBO', { type: 'COMBO', options: ['normal', 'karras'] }),
    input('positive', 'CONDITIONING'), input('negative', 'CONDITIONING'), input('latent_image', 'LATENT'),
    input('denoise', 'FLOAT'), output('LATENT'),
  ] },
  VAEDecode: { body: [input('samples', 'LATENT'), input('vae', 'VAE'), output('IMAGE')] },
  PreviewImage: { outputNode: true, body: [input('images', 'IMAGE')] },
  SaveImage: { outputNode: true, body: [input('images', 'IMAGE'), input('filename_prefix', 'STRING')] },
}

test.beforeAll(() => {
  if (process.env['DINKSTER_CAPTURE_ISSUE_381_IMPORT'] === '1') {
    mkdirSync(importEvidenceDir, { recursive: true })
  }
  if (process.env['DINKSTER_CAPTURE_ISSUE_118_IMPORT'] === '1') {
    mkdirSync(comboEvidenceDir, { recursive: true })
  }
})

test.beforeEach(async ({ page }) => {
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503, body: 'Frontend contract fixture' }))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 503 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'import-contract-fixture', schemaWire: 2 },
    nodes: nativeSchemas,
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
})

/** A representative legacy workflow: direct, KJNodes Set/Get, and Use
 * Everywhere CLIP paths, plus a KSampler with a controller extra, a group,
 * and a note. Node types resolve through the native schema wire. */
const legacyWorkflow = {
  last_node_id: 12,
  last_link_id: 15,
  nodes: [
    {
      id: 1,
      type: 'CheckpointLoaderSimple',
      pos: [80, 120],
      outputs: [
        { name: 'MODEL', type: 'MODEL', links: [] },
        { name: 'CLIP', type: 'CLIP', links: [10] },
        { name: 'VAE', type: 'VAE', links: [] },
      ],
      widgets_values: ['v1-5-pruned-emaonly.safetensors'],
    },
    {
      id: 12,
      type: 'CheckpointLoaderSimple',
      pos: [80, 680],
      outputs: [
        { name: 'MODEL', type: 'MODEL', links: [] },
        { name: 'CLIP', type: 'CLIP', links: [14, 15] },
        { name: 'VAE', type: 'VAE', links: [] },
      ],
      widgets_values: ['v1-5-pruned-emaonly.safetensors'],
    },
    {
      id: 11,
      type: 'CheckpointLoaderSimple',
      pos: [80, 400],
      outputs: [
        { name: 'MODEL', type: 'MODEL', links: [] },
        { name: 'CLIP', type: 'CLIP', links: [12] },
        { name: 'VAE', type: 'VAE', links: [] },
      ],
      widgets_values: ['v1-5-pruned-emaonly.safetensors'],
    },
    {
      id: 5,
      type: 'Reroute',
      pos: [300, 120],
      inputs: [{ name: '', type: '*', link: 10 }],
      outputs: [{ name: '', type: 'CLIP', links: [11] }],
    },
    {
      id: 2,
      type: 'CLIPTextEncode',
      pos: [500, 100],
      inputs: [{ name: 'clip', type: 'CLIP', link: 11 }],
      outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [] }],
      widgets_values: ['a photo of a cat'],
    },
    {
      id: 6,
      type: 'SetNode',
      pos: [350, 400],
      inputs: [{ name: '*', type: '*', link: 12 }],
      outputs: [{ name: '*', type: '*', links: [] }],
      widgets_values: ['clipline'],
    },
    {
      id: 7,
      type: 'GetNode',
      pos: [470, 400],
      outputs: [{ name: '*', type: '*', links: [13] }],
      widgets_values: ['clipline'],
    },
    {
      id: 3,
      type: 'CLIPTextEncode',
      pos: [500, 400],
      inputs: [{ name: 'clip', type: 'CLIP', link: 13 }],
      outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [] }],
      widgets_values: ['a watercolor of a dog'],
    },
    {
      id: 8,
      type: 'CLIPTextEncode',
      pos: [850, 680],
      inputs: [{ name: 'clip', type: 'CLIP', link: 14 }],
      outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [] }],
      widgets_values: ['a charcoal sketch of a fox'],
    },
    {
      id: 10,
      type: 'Anything Everywhere',
      pos: [300, 680],
      inputs: [{ name: 'anything', type: '*', link: 15 }],
    },
    {
      id: 4,
      type: 'KSampler',
      pos: [900, 100],
      mode: 2,
      inputs: [
        { name: 'model', type: 'MODEL', link: null },
        { name: 'positive', type: 'CONDITIONING', link: null },
        { name: 'negative', type: 'CONDITIONING', link: null },
        { name: 'latent_image', type: 'LATENT', link: null },
      ],
      outputs: [{ name: 'LATENT', type: 'LATENT', links: [] }],
      widgets_values: [42, 'randomize', 20, 8.0, 'euler', 'normal', 1.0],
    },
    { id: 9, type: 'Note', pos: [80, 400], widgets_values: ['legacy note text'] },
  ],
  links: [
    [10, 1, 1, 5, 0, '*'],
    [11, 5, 0, 2, 0, 'CLIP'],
    [12, 11, 1, 6, 0, '*'],
    [13, 7, 0, 3, 0, 'CLIP'],
    [14, 12, 1, 8, 0, 'CLIP'],
    [15, 12, 1, 10, 0, 'CLIP'],
  ],
  groups: [{ title: 'Encoding', bounding: [60, 70, 700, 230], color: '#3f789e' }],
  config: {},
  extra: {
    ue_links: [{
      downstream: 8,
      downstream_slot: 0,
      upstream: '12',
      upstream_slot: 1,
      controller: 10,
      type: 'CLIP',
    }],
    links_added_by_ue: ['14'],
  },
  version: 0.4,
}

const sd15Workflow = {
  nodes: [
    { id: 1, type: 'CheckpointLoaderSimple', pos: [0, 0], outputs: [{ name: 'MODEL' }, { name: 'CLIP' }, { name: 'VAE' }], widgets_values: ['sd15.safetensors'] },
    { id: 2, type: 'CLIPTextEncode', pos: [300, 0], inputs: [{ name: 'clip' }], outputs: [{ name: 'CONDITIONING' }], widgets_values: ['positive'] },
    { id: 3, type: 'CLIPTextEncode', pos: [300, 240], inputs: [{ name: 'clip' }], outputs: [{ name: 'CONDITIONING' }], widgets_values: ['negative'] },
    { id: 4, type: 'EmptyLatentImage', pos: [300, 480], outputs: [{ name: 'LATENT' }], widgets_values: [512, 512, 1] },
    {
      id: 5,
      type: 'KSampler',
      pos: [640, 160],
      inputs: [{ name: 'model' }, { name: 'positive' }, { name: 'negative' }, { name: 'latent_image' }],
      outputs: [{ name: 'LATENT' }],
      widgets_values: [7, 'fixed', 20, 8, 'euler', 'normal', 1],
    },
    { id: 6, type: 'VAEDecode', pos: [940, 160], inputs: [{ name: 'samples' }, { name: 'vae' }], outputs: [{ name: 'IMAGE' }] },
    { id: 7, type: 'PreviewImage', pos: [1240, 160], inputs: [{ name: 'images' }] },
  ],
  links: [
    [1, 1, 0, 5, 0, 'MODEL'],
    [2, 1, 1, 2, 0, 'CLIP'],
    [3, 1, 1, 3, 0, 'CLIP'],
    [4, 2, 0, 5, 1, 'CONDITIONING'],
    [5, 3, 0, 5, 2, 'CONDITIONING'],
    [6, 4, 0, 5, 3, 'LATENT'],
    [7, 5, 0, 6, 0, 'LATENT'],
    [8, 1, 2, 6, 1, 'VAE'],
    [9, 6, 0, 7, 0, 'IMAGE'],
  ],
  groups: [],
  version: 0.4,
}

test('translates a legacy litegraph workflow into the native format', async ({ page }) => {
  await page.goto('/')
  await waitForWorkspaceReady(page, 7)

  const result = await page.evaluate(async (json) => {
    const app = window.__dinksterTest!.app
    const failures = (await app.openDocument(json, 'Legacy'))
    const tab = app.activeTab()!
    const doc = tab.store.doc
    return { failures, doc }
  }, legacyWorkflow) as unknown as {
    failures: readonly unknown[]
    doc: {
      format: string
      lineage: string
      graphs: Record<
        string,
        {
          nodes: Record<
            string,
            { type: string; values: Record<string, unknown>; controllers?: Record<string, string>; mode?: string }
          >
          links: Record<string, { from: Record<string, string>; to: Record<string, string> }>
          nets: Record<string, { name: string; source: { node: string; port: string }; sinks: readonly { node: string; port: string }[] }>
          reroutes: Record<string, { id: string }>
        }
      >
    }
  }

  expect(result.failures).toEqual([])
  expect(result.doc.format).toBe('dinkster-workflow')
  expect(result.doc.lineage).toMatch(/^lg-/)

  const g = result.doc.graphs['g0']!
  // Positional -> ID-keyed widget values via the live schemas.
  expect(g.nodes['n1']!.values).toEqual({ ckpt_name: 'v1-5-pruned-emaonly.safetensors' })
  expect(g.nodes['n2']!.values).toEqual({ text: 'a photo of a cat' })
  expect(g.nodes['n4']!.values).toMatchObject({ seed: 42, steps: 20, sampler_name: 'euler' })
  expect(g.nodes['n4']!.controllers).toEqual({ seed: 'randomize' })
  expect(g.nodes['n4']!.mode).toBe('muted')
  // Sugar nodes never reach the native document.
  expect(g.nodes['n5']).toBeUndefined()
  expect(g.nodes['n6']).toBeUndefined()
  expect(g.nodes['n7']).toBeUndefined()
  expect(g.nodes['n9']).toEqual({
    id: 'n9', type: 'dinkster.note', virtual: true,
    values: { text: 'legacy note text' },
  })
  expect(g.nodes['n10']).toBeUndefined()
  expect(g.nodes['n11']!.values).toEqual({ ckpt_name: 'v1-5-pruned-emaonly.safetensors' })
  expect(g.nodes['n12']!.values).toEqual({ ckpt_name: 'v1-5-pruned-emaonly.safetensors' })
  // The Reroute node became a first-class reroute (r5) with segmented links
  // through it: n1.out1 -> r5 -> n2.clip.
  expect(Object.keys(g.reroutes)).toEqual(['r5'])
  const links = Object.values(g.links)
  expect(links).toHaveLength(2)
  expect(links).toContainEqual(
    expect.objectContaining({ from: { node: 'n1', port: 'CLIP' }, to: { reroute: 'r5' } }),
  )
  expect(links).toContainEqual(
    expect.objectContaining({ from: { reroute: 'r5' }, to: { node: 'n2', port: 'clip' } }),
  )
  // Set/Get became a named net.
  const nets = new Map(Object.values(g.nets).map((net) => [net.name, net]))
  expect(nets.size).toBe(2)
  expect(nets.get('clipline')!.source).toEqual({ node: 'n11', port: 'CLIP' })
  expect(nets.get('clipline')!.sinks).toEqual([{ node: 'n3', port: 'clip' }])
  expect(nets.get('use_everywhere_0')!.source).toEqual({ node: 'n12', port: 'CLIP' })
  expect(nets.get('use_everywhere_0')!.sinks).toEqual([{ node: 'n8', port: 'clip' }])

  // The net renders as a labeled noodle in the scene.
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.renderer!.getScene().links.map((link) => link.netName).filter(Boolean),
  )).toEqual(expect.arrayContaining(['clipline', 'use_everywhere_0']))

  // Translation notes surface for review.
  await openRailPanel(page, 'Problems')
  await expect(page.getByTestId('problems-panel')).toContainText('1 Reroute node(s) imported as first-class reroutes')
  await expect(page.getByTestId('problems-panel')).toContainText('1 Set/Get pair(s) converted to named nets')
  await expect(page.getByTestId('problems-panel')).toContainText('1 Use Everywhere connection(s) converted to 1 named net(s)')

  if (process.env['DINKSTER_CAPTURE_ISSUE_381_IMPORT'] === '1') {
    await page.setViewportSize({ width: 1600, height: 900 })
    await openRailPanel(page, 'Problems')
    await page.evaluate(() => {
      window.__dinksterTest!.renderer!.setViewport({ x: 40, y: 20, scale: 0.8 })
    })
    await page.mouse.move(0, 0)
    await page.waitForTimeout(350)
    await page.screenshot({
      path: `${importEvidenceDir}/import-named-nets.png`,
      fullPage: true,
      animations: 'disabled',
    })
  }

  const stability = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const doc = tab.store.doc
    const exported = (app as unknown as { exportDocument(id: string): unknown }).exportDocument(tab.id)!
    const reopenFailures = (await app.openDocument(JSON.parse(JSON.stringify(exported)), 'Legacy reopened'))
    return { reopenFailures, doc, reopened: app.activeTab()!.store.doc }
  })
  expect(stability.reopenFailures).toEqual([])
  expect(stability.reopened).toEqual(stability.doc)

  let submitted: Record<string, unknown> | undefined
  await page.route('**/api/jobs', async (route) => {
    submitted = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({ jobRef: 'import-equivalence' }),
    })
  })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.queue(app.activeTab()!)
  })
  expect(submitted).toBeDefined()
  const prompt = (submitted!['graph'] as { nodes: Record<string, { nodeType: string; inputs: Record<string, unknown> }> }).nodes
  expect(prompt['n2']!.inputs['clip']).toEqual({ $link: { node: 'n1', output: 'CLIP' } })
  expect(prompt['n3']!.inputs['clip']).toEqual({ $link: { node: 'n11', output: 'CLIP' } })
  expect(prompt['n8']!.inputs['clip']).toEqual({ $link: { node: 'n12', output: 'CLIP' } })
  expect(prompt['n2']!.inputs['text']).toBe('a photo of a cat')
  expect(prompt['n3']!.inputs['text']).toBe('a watercolor of a dog')
  expect(prompt['n8']!.inputs['text']).toBe('a charcoal sketch of a fox')
  expect(prompt['n6']).toBeUndefined()
  expect(prompt['n7']).toBeUndefined()
  expect(prompt['n10']).toBeUndefined()
})

test('native import retains authored classes and links through badges, save/reopen, and submission', async ({ page }, testInfo) => {
  const legacyRequests: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (['/object_info', '/system_stats', '/prompt', '/ws'].includes(path)) legacyRequests.push(path)
  })
  await page.goto('/')
  await page.waitForFunction(() => {
    const backend = window.__dinksterTest?.app.backends.get().find((candidate) => candidate.protocol === 'dinkster')
    const tab = window.__dinksterTest?.app.activeTab()
    return backend?.registry.get() !== undefined && tab !== undefined && 'status' in tab.store
  })

  const imported = await page.evaluate(async ({ workflow }) => {
    const app = window.__dinksterTest!.app
    const backend = app.backends.get().find((candidate) => candidate.protocol === 'dinkster')!
    const booleanControllers = []
    for (const control of [false, true]) {
      const failures = (await app.openDocument({ ...workflow, nodes: workflow.nodes.map((node) => node.id === 5
        ? { ...node, widgets_values: [13, control, 29, 6.5, 'heun', 'karras', 0.45] }
        : node) }, 'Legacy boolean controller'))
      const node = app.activeTab()!.store.doc.graphs.g0!.nodes.n5!
      booleanControllers.push({ failures, values: node.values, controllers: node.controllers })
    }
    const failures = await app.openDocument(
      workflow,
      'SD1.5 native contract',
      backend,
    )
    const tab = app.activeTab()!
    app.setTabTarget(tab.id, backend.id)
    const first = tab.store.doc
    const exported = (app as unknown as { exportDocument(id: string): unknown }).exportDocument(tab.id)!
    const reopenFailures = (await app.openDocument(JSON.parse(JSON.stringify(exported)), 'SD1.5 reopened'))
    const reopened = app.activeTab()!
    app.setTabTarget(reopened.id, backend.id)
    const reopenedDocument = reopened.store.doc
    const badges = window.__dinksterTest!.renderer!.getBadges()
    return {
      failures,
      booleanControllers,
      reopenFailures,
      first,
      reopened: reopenedDocument,
      badgeIds: Object.values(badges).flatMap((rows) => rows.map((badge) => badge.id)),
      problemCodes: app.problems.get().map((problem) => problem.code),
    }
  }, { workflow: sd15Workflow })

  expect(imported.failures).toEqual([])
  expect(imported.reopenFailures).toEqual([])
  expect(imported.booleanControllers).toEqual(['fixed', 'randomize'].map((seed) => ({
    failures: [], controllers: { seed },
    values: { seed: 13, steps: 29, cfg: 6.5, sampler_name: 'heun', scheduler: 'karras', denoise: 0.45 },
  })))
  const graph = imported.first.graphs['g0']!
  expect(Object.keys(graph.nodes)).toEqual(['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7'])
  expect(Object.values(graph.nodes).map((node) => node.type)).toEqual([
    'CheckpointLoaderSimple', 'CLIPTextEncode', 'CLIPTextEncode',
    'EmptyLatentImage', 'KSampler', 'VAEDecode', 'PreviewImage',
  ])
  expect(graph.nodes.n1!.values).toEqual({ ckpt_name: 'sd15.safetensors' })
  expect(graph.links).toMatchObject({
    l1: { from: { node: 'n1', port: 'MODEL' }, to: { node: 'n5', port: 'model' } },
    l2: { from: { node: 'n1', port: 'CLIP' }, to: { node: 'n2', port: 'clip' } },
    l3: { from: { node: 'n1', port: 'CLIP' }, to: { node: 'n3', port: 'clip' } },
    l4: { from: { node: 'n2', port: 'CONDITIONING' }, to: { node: 'n5', port: 'positive' } },
    l5: { from: { node: 'n3', port: 'CONDITIONING' }, to: { node: 'n5', port: 'negative' } },
    l6: { from: { node: 'n4', port: 'LATENT' }, to: { node: 'n5', port: 'latent_image' } },
    l7: { from: { node: 'n5', port: 'LATENT' }, to: { node: 'n6', port: 'samples' } },
    l8: { from: { node: 'n1', port: 'VAE' }, to: { node: 'n6', port: 'vae' } },
    l9: { from: { node: 'n6', port: 'IMAGE' }, to: { node: 'n7', port: 'images' } },
  })
  expect(Object.keys(graph.links)).toHaveLength(9)
  expect(imported.reopened.graphs['g0']!.nodes).toEqual(graph.nodes)
  expect(imported.reopened.graphs['g0']!.links).toEqual(graph.links)
  expect(imported.badgeIds).not.toContain('core.deprecated')
  expect(imported.problemCodes).not.toContain('replace.applied')
  expect(imported.problemCodes).not.toContain('replace.review')
  expect(imported.problemCodes).not.toContain('replace.outputDropped')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.renderer!.getScene().nodes
    .map((node) => node.id).sort())).toEqual(['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7'])
  await page.evaluate(() => window.__dinksterTest!.renderer!.fitToScene(80))
  await page.screenshot({ path: testInfo.outputPath('native-import-roundtrip.png'), animations: 'disabled' })

  let submitted: Record<string, unknown> | undefined
  await page.route('**/api/assets', (route) => route.fulfill({ status: 503, body: '{}' }))
  await page.route('**/api/jobs', async (route) => {
    submitted = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ jobRef: 'native-import-proof' }) })
  })
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.queue(app.activeTab()!)
  })
  expect(submitted).toBeDefined()
  const submittedGraph = submitted!['graph'] as { nodes: Record<string, { nodeType: string; inputs: Record<string, unknown> }> }
  expect(Object.keys(submittedGraph.nodes)).toEqual(['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7'])
  expect(submittedGraph.nodes['n1']!.inputs['ckpt_name']).toBe('sd15.safetensors')
  expect(submittedGraph.nodes['n2']!.nodeType).toBe('CLIPTextEncode')
  expect(submittedGraph.nodes['n5']!.inputs['positive']).toEqual({ $link: { node: 'n2', output: 'CONDITIONING' } })
  expect(submittedGraph.nodes['n5']!.inputs['negative']).toEqual({ $link: { node: 'n3', output: 'CONDITIONING' } })
  expect(legacyRequests).toEqual([])
})

test('audit SD1.5 workflow import preserves canonical combos without false errors', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => {
    const backend = window.__dinksterTest?.app.backends.get().find((candidate) => candidate.protocol === 'dinkster')
    const tab = window.__dinksterTest?.app.activeTab()
    return backend?.registry.get() !== undefined && tab !== undefined && 'status' in tab.store
  })

  const nativeCombo = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const backend = app.backends.get().find((candidate) => candidate.protocol === 'dinkster')!
    const failures = await app.openDocument(
      {
        version: 0.4,
        nodes: [{
          id: 1,
          type: 'KSampler',
          widgets_values: {
            seed: 91,
            steps: 20,
            cfg: 8,
            sampler_name: 'euler',
            scheduler: 'normal',
            denoise: 1,
          },
        }],
        links: [],
      },
      'Native combo import guard',
      backend,
    )
    const tab = app.activeTab()!
    const graph = tab.store.doc.graphs[tab.store.doc.root]!
    return { failures, values: graph.nodes['n1']?.values }
  })

  expect(nativeCombo.failures).toEqual([])
  expect(nativeCombo.values).toMatchObject({
    sampler_name: 'euler',
    scheduler: 'normal',
  })

  const imported = await page.evaluate(async (workflow) => {
    const app = window.__dinksterTest!.app
    const backend = app.backends.get().find((candidate) => candidate.protocol === 'dinkster')!
    const failures = await app.openDocument(
      workflow,
      'Default SD1.5 workflow',
      backend,
    )
    const tab = app.activeTab()!
    app.setTabTarget(tab.id, backend.id)
    const graph = tab.store.doc.graphs[tab.store.doc.root]!
    return {
      failures,
      nodeTypes: Object.values(graph.nodes).map((node) => node.type),
      samplerValues: graph.nodes['n5']?.values,
      errors: app.problems.get().filter((problem) => problem.severity === 'error'),
    }
  }, sd15DefaultWorkflow)

  expect(imported.failures).toEqual([])
  expect(imported.nodeTypes).toEqual([
    'CheckpointLoaderSimple', 'CLIPTextEncode', 'CLIPTextEncode',
    'EmptyLatentImage', 'KSampler', 'VAEDecode', 'SaveImage',
  ])
  expect(imported.samplerValues).toMatchObject({
    sampler_name: 'euler',
    scheduler: 'normal',
  })
  expect(imported.errors).toEqual([])

  await openRailPanel(page, 'Problems')
  await expect(page.getByTestId('problems-panel')).not.toContainText('sampler_name')
  await expect(page.getByTestId('problems-panel')).not.toContainText('scheduler')
  if (process.env['DINKSTER_CAPTURE_ISSUE_118_IMPORT'] === '1') {
    await page.mouse.move(0, 0)
    await page.waitForTimeout(350)
    await page.screenshot({
      path: `${comboEvidenceDir}/default-workflow-problems.png`,
      fullPage: true,
      animations: 'disabled',
    })
  }
})
