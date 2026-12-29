import { promptToDinksterGraph } from '@dinkster/client'
import type { NodeId, Prompt } from '@dinkster/core'
import { expect, mockProjectPacks, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

test('partner labels follow declared selectors and presence without running a job or reusing a stale price', async ({ page, baseURL }) => {
  const image = 'dinkster.remote.prism.image'
  const pack = 'dinkster-nodes-remote'
  const video = 'dinkster.remote.kling45.video'
  const pair = 'dinkster.remote.example.pair'
  const combo = { kind: 'concrete', types: ['COMBO'] }
  const integer = { kind: 'concrete', types: ['INT'] }
  const generation = (displayName: string, options: string[], output: string) => ({
    displayName, pack, version: 1, idempotent: false, ioBound: true,
    partner: { version: 1, generation: true, selectors: output === 'video' ? ['resolution', 'duration'] : ['quality'], presence: [], nativeAssetInputs: {}, unit: output },
    body: [
      { kind: 'input', id: 'prompt', type: { kind: 'concrete', types: ['STRING'] }, widget: { type: 'STRING', multiline: true } },
      { kind: 'input', id: output === 'video' ? 'resolution' : 'quality', type: combo, required: false, default: options[0], widget: { type: 'COMBO', options } },
      ...(output === 'video' ? [{ kind: 'input', id: 'duration', type: integer, required: false, default: 5, widget: { type: 'NUMBER', min: 3, max: 45, step: 1 } }] : []),
      { kind: 'output', id: output, preview: true, type: { kind: 'asset', element: { kind: 'concrete', types: [output.toUpperCase()] } } },
    ],
  })
  const unexpected: string[] = []
  const reads: string[] = []
  let rate: string | null = '4800000'
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route(url => /^https?:$/.test(url.protocol) && url.origin !== new URL(baseURL!).origin, route => {
    unexpected.push(route.request().url())
    return route.abort()
  })
  await page.route('https://registry.dinkster.org/static/replacements/index.json', route => route.fulfill({ status: 404 }))
  await page.route('/supervisor/**', route => route.fulfill({ status: 404 }))
  await page.route('/api/**', route => route.fulfill({ status: 503 }))
  await mockProjectPacks(page, [pack])
  const multiple = generation('Two outputs', ['1K'], 'image')
  multiple.body.push({ ...multiple.body[2]!, id: 'other' })
  const prism = generation('Prism', ['standard', 'draft', 'fine'], 'image')
  const nativeAssetInputs = { source_image: 'IMAGE', stencil: 'MASK' }
  const asset = (name: string) => ({ kind: 'asset', element: { kind: 'concrete', types: [name] } })
  const references = { kind: 'section', id: 'guides', label: 'Guides', collapsed: true, rows: [
    { kind: 'input', id: 'source_image', type: asset('IMAGE'), required: false, acceptsList: true },
    { kind: 'input', id: 'stencil', type: asset('MASK'), required: false },
  ] }
  await page.route('/api/nodes*', route => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'test', schemaWire: 2 }, packs: { [pack]: { displayName: 'Partner' } },
    nodes: {
      [image]: { ...prism, version: 3, body: [...prism.body, references], nativeAssetInputs, partner: {
        ...prism.partner, nativeAssetInputs, presence: ['stencil'], requiresSingle: { stencil: 'source_image' }, overrides: { stencil: { quality: 'standard' } },
      } },
      [video]: generation('Kling 4.5', ['480p', '1080p'], 'video'),
      [pair]: { ...multiple, partner: { ...multiple.partner, generation: false, unit: null } },
      Source: { displayName: 'Source', body: [
        { kind: 'output', id: 'value', type: combo }, { kind: 'output', id: 'seconds', type: integer },
        { kind: 'output', id: 'image', type: { kind: 'concrete', types: ['IMAGE'] } }, { kind: 'output', id: 'mask', type: { kind: 'concrete', types: ['MASK'] } },
        { kind: 'output', id: 'pair', type: { kind: 'list', element: asset('IMAGE') }, listCount: 2 },
      ] },
    },
  } }))
  await page.route('/api/nodes/estimate?*', async route => {
    const request = route.request()
    const query = new URL(request.url()).searchParams
    const nodeType = query.get('nodeType')
    const settings = JSON.parse(query.get('settings')!)
    const providedInputs = JSON.parse(query.get('providedInputs')!)
    expect(request.method()).toBe('GET')
    expect(request.postData()).toBeNull()
    const { resolution, duration, quality } = settings
    expect(Object.keys(settings).sort()).toEqual(nodeType === video ? ['duration', 'resolution'] : ['quality'])
    expect(providedInputs).toEqual(providedInputs.stencil ? { stencil: true } : {})
    expect([...query.keys()].sort()).toEqual(['nodeType', 'providedInputs', 'schemaVersion', 'settings'])
    const schemaVersion = nodeType === image ? 3 : 1
    expect(query.get('schemaVersion')).toBe(String(schemaVersion))
    reads.push(`${nodeType}:${quality ?? resolution}${duration === undefined ? '' : `:${duration}`}`)
    if (providedInputs.stencil) expect(settings).toEqual({ quality: 'fine' })
    const amountUc = nodeType === video ? (duration === 7 ? '217000000' : '155000000') : providedInputs.stencil ? '4800000' : rate
    if (quality === 'draft') await held
    if (duration === 8) settings.duration = '8'
    if (duration === 9) providedInputs.stencil = true
    await route.fulfill({ json: { nodeType, schemaVersion, settings, providedInputs, amountUc,
      unavailableReason: amountUc === null ? 'not_listed' : null } })
  })
  page.on('request', request => {
    if (/\/(jobs|project-runs|quotes|reservations|v1)\b/.test(request.url()) && request.method() !== 'GET') unexpected.push(request.url())
  })
  await page.setViewportSize({ width: 1600, height: 950 })
  await page.goto('/')
  await waitForWorkspaceReady(page, 4)
  await page.evaluate(async ({ image, video, pair }) => {
    const app = window.__dinksterTest!.app
    app.settings.set('execution.reviewUpgrades', true)
    await app.openDocument({ nodes: [
      { id: 1, type: image, pos: [100, 120], widgets_values: ['A sunset', 'standard'] },
      { id: 2, type: video, pos: [470, 200], widgets_values: ['Ocean waves', '1080p'] },
      { id: 3, type: image, pos: [100, 520], widgets_values: ['Trees', 'standard'] },
      { id: 4, type: 'Source', pos: [470, 520] },
      { id: 5, type: pair, pos: [820, 120], widgets_values: ['Trees', '1K'] },
    ], links: [] }, 'Estimates')
  }, { image, video, pair })
  const label = (id = 'n1') => page.evaluate(id => window.__dinksterTest!.renderer!.getBadges()[id]?.find(b => b.id === 'core.price')?.glyph, id)
  const select = (value: string | number) => page.evaluate(value => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const field = typeof value === 'number' ? { nodeId: 'n2', inputId: 'duration' } : { nodeId: 'n1', inputId: 'quality' }
    const result = tab.store.dispatch({ command: 'node.setValue', params: { graphId: tab.store.doc.root, ...field, value } })
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics))
  }, value)
  await expect.poll(label).toBe('$0.048/image')
  await expect.poll(() => label('n2')).toBe('$1.55/video')
  expect(await label('n3')).toBe('$0.048/image')
  expect(await label('n5')).toBeUndefined()
  expect(reads.sort()).toEqual([`${image}:standard`, `${video}:1080p:5`].sort())
  const canvas = page.getByTestId('graph-canvas')
  const details = page.getByRole('dialog', { name: 'Estimated price (USD)' })
  const openPrice = async (id: string, expected: string) => {
    const count = reads.length
    const position = await page.evaluate(id => {
      const renderer = window.__dinksterTest!.renderer!
      const vp = renderer.getViewport()
      const node = renderer.getScene().nodes.find(node => node.id === id)!
      const rect = renderer.getNodeBadgeLayout(node).find(entry => entry.badge.id === 'core.price')!
      return { x: (rect.x + rect.width / 2) * vp.scale + vp.x, y: (rect.y + rect.height / 2) * vp.scale + vp.y }
    }, id)
    await canvas.click({ position })
    await expect(details).toContainText(expected)
    expect(reads).toHaveLength(count)
    return position
  }
  const click = await openPrice('n2', 'Paid use: $1.55 per video')
  const box = (await details.boundingBox())!
  expect(box.y + box.height).toBeLessThan((await canvas.boundingBox())!.y + click.y)
  await page.keyboard.press('Escape')
  await expect(details).toHaveCount(0)
  await select(8)
  await expect.poll(() => label('n2')).toBe('Price unavailable')
  await select(9)
  await expect.poll(() => reads.includes(`${video}:1080p:9`)).toBe(true)
  await expect.poll(() => label('n2')).toBe('Price unavailable')
  await select(7)
  await expect.poll(() => label('n2')).toBe('$2.17/video')
  const graphEntry = async () => {
    const prompt = await page.evaluate(() => {
      const app = window.__dinksterTest!.app
      const tab = app.activeTab()!
      const node = 'n1' as NodeId
      const result = app.compileTab(tab, { kind: 'partial', targets: [{ instancePath: [], node }] })
      if (!result?.ok) throw Error(JSON.stringify(result?.diagnostics))
      return result.artifact.prompt as Prompt
    })
    const result = promptToDinksterGraph(prompt, () => undefined)
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics))
    return result.graph.nodes['n1']
  }
  const original = await graphEntry()
  expect(original).toEqual({ nodeType: image, inputs: { prompt: 'A sunset', quality: 'standard' } })
  const position = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const vp = renderer.getViewport()
    const node = renderer.getScene().nodes.find(node => node.id === 'n1')!
    const row = node.layout.rows.find(row => row.kind === 'widget' && row.label === 'generate')!
    return { x: (node.x + node.layout.width / 2) * vp.scale + vp.x, y: (node.y + row.y + row.height / 2) * vp.scale + vp.y }
  })
  const beforePolicy = reads.length
  await canvas.click({ position })
  await expect(page.getByText('When inputs change', { exact: true }).first()).toBeVisible()
  await page.getByText('Every run', { exact: true }).first().click()
  await expect.poll(graphEntry).toEqual({ ...original, generatePolicy: 'everyRun' })
  await page.keyboard.press('Control+z')
  await expect.poll(graphEntry).toEqual(original)
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(graphEntry).toEqual({ ...original, generatePolicy: 'everyRun' })
  expect(reads).toHaveLength(beforePolicy)
  await openPrice('n1', '$0.048 per image')
  await select('draft')
  await expect.poll(() => reads.includes(`${image}:draft`)).toBe(true)
  await expect.poll(label).toBe('Checking price...')
  await expect(details).toHaveCount(0)
  rate = '15000000'
  await select('fine')
  await expect.poll(label).toBe('$0.15/image')
  const old = page.waitForEvent('requestfinished', request => request.url().includes('draft'))
  release()
  await old
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  expect(await label()).toBe('$0.15/image')
  const connect = (port: string) => page.evaluate(port => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const result = tab.store.dispatch({ command: 'link.connect', params: {
      graphId: tab.store.doc.root, from: { node: 'n4', port }, to: { node: 'n1', port: port === 'mask' ? 'stencil' : 'source_image' },
    } })
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics))
  }, port)
  await connect('pair')
  await connect('mask')
  await expect.poll(label).toBe('Price unavailable')
  await openPrice('n1', 'stencil requires exactly one item on source image.')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+z')
  await expect.poll(label).toBe('$0.15/image')
  await page.keyboard.press('Control+z')
  await connect('mask')
  await expect.poll(label).toBe('Price unavailable')
  await connect('image')
  await expect.poll(label).toBe('$0.048/image')
  const quality = () => page.evaluate(() => {
    const node = window.__dinksterTest!.renderer!.getScene().nodes.find(node => node.id === 'n1')!
    const row = node.layout.rows.find(row => row.kind === 'widget' && row.inputId === 'quality')!
    return [row.kind === 'widget' && (row.derivedValue ?? node.node.values['quality']), node.node.values['quality']]
  })
  await expect.poll(quality).toEqual(['standard', 'fine'])
  expect(await graphEntry()).toMatchObject({ nodeType: image, generatePolicy: 'everyRun', inputs: {
    quality: 'fine', source_image: { $link: { output: 'image' } }, stencil: { $link: { output: 'mask' } },
  } })
  await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const graphId = tab.store.doc.root
    const linkId = Object.entries(tab.store.doc.graphs[graphId]!.links).find(([, link]) => 'port' in link.to && link.to.port === 'stencil')![0]
    const result = tab.store.dispatch({ command: 'link.disconnect', params: { graphId, linkId } })
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics))
  })
  await expect.poll(label).toBe('$0.15/image')
  await expect.poll(quality).toEqual(['fine', 'fine'])
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('focus')))
  rate = '333334'
  await refresh()
  await expect.poll(label).toBe('$0.003/image')
  const pane = (await canvas.boundingBox())!
  const left = await page.evaluate(width => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find(node => node.id === 'n1')!
    const x = width - node.layout.width - 35
    renderer.setViewport({ x: x - node.x, y: 105 - node.y, scale: 1 })
    return x
  }, pane.width)
  await openPrice('n1', '$0.00333334 per image')
  const fallback = (await details.boundingBox())!
  expect(fallback.x).toBeGreaterThanOrEqual(pane.x)
  expect(fallback.x + fallback.width).toBeLessThan(pane.x + left)
  await canvas.click({ position: { x: 40, y: 300 } })
  await expect(details).toHaveCount(0)
  const nav = page.getByTestId('canvas-semantic-navigator')
  await nav.focus()
  await expect(nav.getByRole('option', { name: /Node: Prism,.*\$0\.00333334 per image/ }).first()).toBeVisible()
  for (const [uc, price] of [
    ['99999', '<$0.001'],
    ['100000', '$0.001'],
    ['349999', '$0.003'],
    ['350000', '$0.004'],
    ['99950000', '$1.00'],
    ['99900000000', '$999.00'],
    ['99900000001', '>$999'],
  ] as const) {
    rate = uc
    await refresh()
    await expect.poll(label).toBe(`${price}/image`)
  }
  rate = null
  await refresh()
  await expect.poll(label).toBe('Price unavailable')
  await openPrice('n1', 'Paid use: Price unavailable')
  await page.keyboard.press('Escape')
  await nav.focus()
  await expect(nav.getByRole('option', { name: /Node: Prism,.*Paid use: Price unavailable/ }).first()).toBeVisible()
  const count = reads.length
  await page.evaluate(() => {
    const tab = window.__dinksterTest!.app.activeTab()!
    const result = tab.store.dispatch({ command: 'link.connect', params: {
      graphId: tab.store.doc.root, from: { node: 'n4', port: 'value' }, to: { node: 'n1', port: 'quality' },
    } })
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics))
    const linked = tab.store.dispatch({ command: 'link.connect', params: {
      graphId: tab.store.doc.root, from: { node: 'n4', port: 'seconds' }, to: { node: 'n2', port: 'duration' },
    } })
    if (!linked.ok) throw Error(JSON.stringify(linked.diagnostics))
  })
  await expect.poll(label).toBe('Price from input')
  await expect.poll(() => label('n2')).toBe('Price from input')
  expect(reads).toHaveLength(count)
  expect(unexpected).toEqual([])
})
