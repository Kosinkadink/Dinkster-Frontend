import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, nativeTest as test, mockProjectPacks, openRailPanel, waitForWorkspaceReady } from './fixtures.js'

test('reviews the same import note for installed and registry replacements without hiding Problems', async ({ page }, info) => {
  let installed = true
  const target = 'dinkster.text.reviewed'
  const note = 'The legacy text setting was adjusted.'
  const body = [{ kind: 'input', id: 'text', required: true,
    type: { kind: 'concrete', types: ['STRING'] }, widget: { type: 'STRING', multiline: false } }]
  const rule = { from: 'LegacyReviewedText', sourceBody: body, cases: [
    { when: { kind: 'valueEquals', input: 'text', value: 'adjusted' }, warning: note,
      to: target, inputs: { text: { kind: 'copy', input: 'text' } }, outputs: {} },
    { to: target, inputs: { text: { kind: 'copy', input: 'text' } }, outputs: {} },
  ] }
  const schema = { schemaVersion: 2, displayName: 'Reviewed Text', body, replacements: [rule] }
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503 }))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await mockProjectPacks(page)
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    dinkster: { version: 'test', schemaWire: 2 }, nodes: installed ? { [target]: schema } : {},
  } }))
  await page.route('https://registry.dinkster.org/static/replacements/index.json', (route) => route.fulfill({ json: {
    schemaVersion: 1, items: [{ from: rule.from, candidates: [{ pack: 'dinkster-review-example', version: '0.0.1', target, rule }] }],
  } }))
  await page.route('https://registry.dinkster.org/static/packs/*/*/schemas.json', (route) => route.fulfill({ json: {
    packName: 'dinkster-review-example', version: '0.0.1', schemas: [{ nodeType: target, schemaWireVersion: 2, schema }],
  } }))
  await page.addInitScript(() => localStorage.clear())
  for (const route of ['installed', 'registry'] as const) {
    installed = route === 'installed'
    await page.goto('/')
    await waitForWorkspaceReady(page, installed ? 1 : 0)
    await page.waitForFunction(() => window.__dinksterTest?.app.backends.get()[0]?.comfyTranslations.get().length === 1)
    await page.evaluate(async () => {
      await window.__dinksterTest!.app.openDocument({ nodes: [
        { id: 1, type: 'LegacyReviewedText', pos: [40, 100], widgets_values: ['adjusted'] },
        { id: 2, type: 'LegacyReviewedText', pos: [400, 100], widgets_values: ['unchanged'] },
        { id: 3, type: 'UnknownImportExample', pos: [40, 350] },
      ], links: [] }, 'Import note delivery')
    })
    if (!installed) await page.getByRole('button', { name: 'Close Project needs', exact: true }).click()
    await openRailPanel(page, 'Problems')
    const problems = page.getByTestId('problems-panel')
    await expect(problems).not.toContainText('Loading problems...')
    await page.screenshot({ path: info.outputPath(`${route}-problems.png`) })
    expect(await page.evaluate(() => window.__dinksterTest!.app.problems.get().map((entry) => entry.message)))
      .toEqual(expect.arrayContaining([expect.stringContaining('UnknownImportExample')]))
    await expect(problems).toContainText('UnknownImportExample')
    await expect(problems).toContainText('Not converted: Dinkster has no node for this.')
    await expect(problems).not.toContainText(note)
    if (!installed) await expect(problems.locator('[data-key="pack:dinkster-review-example"]')).toContainText('2 nodes')
    expect(await page.evaluate(() => window.__dinksterTest!.app.problems.get().filter((entry) => entry.code === 'replace.case.warning'))).toEqual([])
    const notice = page.getByTestId('fixes-notice')
    await notice.getByRole('button', { name: 'Review', exact: true }).click()
    await expect(notice).toContainText(note)
    expect((await notice.innerText()).split(note)).toHaveLength(2)
    await page.screenshot({ path: info.outputPath(`${route}-review.png`) })
    const converted = await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)
    expect(converted.graphs.g0!.nodes.n1).toMatchObject({ type: target, values: { text: 'adjusted' } })
    expect(converted.graphs.g0!.nodes.n2).toMatchObject({ type: target, values: { text: 'unchanged' } })
    await notice.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.n1!.type)).toBe(rule.from)
    await notice.getByRole('button', { name: 'Redo adjustments', exact: true }).click()
    expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc)).toEqual(converted)
    await notice.getByRole('button', { name: 'Dismiss', exact: true }).click()
    await page.getByTestId('status-adjusted').getByRole('button').click()
    await expect(notice).toContainText(note)
  }
})

test('keeps installed conversions and editable missing-pack placeholders during a registry outage', async ({ page }) => {
  let reachable = false
  const stringPort = { kind: 'input', id: 'text', required: true,
    type: { kind: 'concrete', types: ['STRING'] }, widget: { type: 'STRING', multiline: false } }
  const installed = { schemaVersion: 2, displayName: 'Installed Text', body: [stringPort],
    replacements: [{ from: 'InstalledLegacy', cases: [{ to: 'dinkster.text.installed', inputs: { text: { kind: 'copy', input: 'text' } }, outputs: {} }] }] }
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503 }))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 404 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    dinkster: { version: 'test', schemaWire: 2 }, nodes: { 'dinkster.text.installed': installed },
  } }))
  await page.route('https://registry.dinkster.org/static/replacements/index.json', (route) => reachable
    ? route.fulfill({ json: { schemaVersion: 1, items: [{ from: 'MissingLegacy', candidates: [{ pack: 'dinkster-missing', version: '0.0.1', target: 'dinkster.missing.text',
      rule: { from: 'MissingLegacy', cases: [{ to: 'dinkster.missing.text', inputs: { text: { kind: 'copy', input: 'text' } }, outputs: {} }] },
    }] }] } }) : route.fulfill({ status: 503 }))
  await page.route('https://registry.dinkster.org/static/packs/*/*/schemas.json', (route) => route.fulfill({ json: {
    packName: 'dinkster-missing', version: '0.0.1', schemas: [{ nodeType: 'dinkster.missing.text', schemaWireVersion: 2,
      schema: { schemaVersion: 2, displayName: 'Missing Pack Text', body: [stringPort] } }],
  } }))
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await waitForWorkspaceReady(page, 1)
  const open = () => page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const diagnostics = await app.openDocument({ nodes: [
      { id: 1, type: 'InstalledLegacy', pos: [30, 60], widgets_values: ['Installed value retained'] },
      { id: 2, type: 'MissingLegacy', pos: [360, 60], widgets_values: ['Missing value retained'] },
      { id: 3, type: 'MissingLegacy', pos: [690, 60], widgets_values: ['Second missing value retained'] },
    ], links: [] }, 'Registry availability')
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
    const tab = await app.settleWorkflow(app.activeTab()!)
    if (tab === undefined) throw new Error('Imported workflow closed before settling')
    const document = tab.store.doc as unknown as import('@dinkster/core').WorkflowDocument
    return Object.values(document.graphs.g0!.nodes).map((node) => ({ type: node.type, values: node.values, ext: node.ext }))
  })
  const offline = await open()
  expect(offline[0]).toMatchObject({ type: 'dinkster.text.installed', values: { text: 'Installed value retained' } })
  expect(offline[1]).toMatchObject({ type: 'MissingLegacy', ext: { 'importer.rawWidgetValues': ['Missing value retained'] } })
  expect(offline[2]).toMatchObject({ type: 'MissingLegacy', ext: { 'importer.rawWidgetValues': ['Second missing value retained'] } })
  await openRailPanel(page, 'Problems')
  await expect(page.getByTestId('problems-panel').getByTestId('problem-box-line')).toHaveCount(1)
  await expect(page.getByTestId('problems-panel')).toContainText('Not converted: conversion rules could not be loaded.')
  await expect(page.getByTestId('problems-panel')).toContainText('2 nodes')
  const evidence = process.env['DINKSTER_IMPORT_PACK_EVIDENCE']
  if (evidence) {
    mkdirSync(evidence, { recursive: true })
    await page.screenshot({ path: resolve(evidence, 'registry-unreachable.png') })
  }
  reachable = true
  await page.getByTestId('problems-panel').getByRole('button', { name: 'Retry', exact: true }).click()
  await page.waitForFunction(() => {
    const backend = window.__dinksterTest?.app.backends.get()[0]
    return backend?.comfyTranslations.get().length === 1 && !backend.comfyTranslationsLoading.get()
  })
  const online = await open()
  expect(online[0]).toMatchObject({ type: 'dinkster.text.installed', values: { text: 'Installed value retained' } })
  expect(online[1]).toMatchObject({ type: 'dinkster.missing.text', values: { text: 'Missing value retained' } })
  expect(online[2]).toMatchObject({ type: 'dinkster.missing.text', values: { text: 'Second missing value retained' } })
  await expect(page.getByTestId('problems-panel').locator('[data-group="packs"]')).toContainText('missing')
  if (evidence) await page.screenshot({ path: resolve(evidence, 'registry-reachable.png') })
})

test('refuses an unscoped import review and preserves edits as the active registry gains its nodes', async ({ page }) => {
  let installed = false
  let installationRequests = 0
  await page.route(/\/api\//, (route) => route.fulfill({ status: 503 }))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 404 }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: {
    dinkster: { version: 'test', schemaWire: 2 }, epoch: installed ? 2 : 1, nodes: installed ? {
      'dinkster.image.save_image': { schemaVersion: 2, displayName: 'SaveImage', body: [] },
    } : {},
  } }))
  await page.route('https://registry.dinkster.org/static/replacements/index.json', (route) => route.fulfill({ json: {
    schemaVersion: 1, items: [
      ['SaveImage', 'dinkster-image', 'dinkster.image.save_image'],
      ['KSampler', 'dinkster-sampling', 'dinkster.sampling.k_sampler'],
    ].map(([from, pack, type]) => ({ from, candidates: [{ pack, version: '0.0.1', target: type,
      rule: { from, cases: [{ to: type, inputs: {}, outputs: {} }] },
    }] })),
  } }))
  await page.route('https://registry.dinkster.org/static/packs/*/*/schemas.json', (route) => {
    const pack = new URL(route.request().url()).pathname.split('/')[3]!
    const type = pack === 'dinkster-image' ? 'dinkster.image.save_image' : 'dinkster.sampling.k_sampler'
    return route.fulfill({ json: { packName: pack, version: '0.0.1', schemas: [{ nodeType: type, schemaWireVersion: 2,
      schema: { schemaVersion: 2, displayName: type, body: [] } }] } })
  })
  await page.route('/api/packs/install/**', (route) => {
    installationRequests++
    return route.fulfill({ status: 503 })
  })
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.goto('/')
  await page.waitForFunction(() => window.__dinksterTest?.app.backends.get()[0]?.registry.get() !== undefined)
  await page.waitForFunction(() => window.__dinksterTest?.app.backends.get()[0]?.comfyTranslations.get().length === 2)
  const opened = await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    const backend = app.backends.get()[0]!
    await app.openDocument({ nodes: [
      { id: 1, type: 'SaveImage', pos: [20, 40] },
      { id: 2, type: 'SaveImage', pos: [20, 240] },
      { id: 3, type: 'KSampler', pos: [340, 40] },
      { id: 4, type: 'UnknownExample', pos: [340, 240], widgets_values: [81, 'keep me'] },
    ], links: [] }, 'Imported workflow', backend)
    const tab = app.activeTab()!
    app.setTabTarget(tab.id, backend.id)
    return Object.values(tab.store.doc.graphs.g0!.nodes).map((node) => node.type)
  })
  expect(opened).toEqual(['dinkster.image.save_image', 'dinkster.image.save_image', 'dinkster.sampling.k_sampler', 'UnknownExample'])
  await openRailPanel(page, 'Problems')
  const packs = page.getByTestId('problems-panel').locator('[data-group="packs"]')
  const report = page.getByTestId('imported-packs-report')
  await expect(packs.getByTestId('problem-box-line')).toHaveCount(2)
  await expect(packs.locator('[data-key="pack:dinkster-image"]')).toContainText('2 nodes')
  await expect(page.getByTestId('problems-panel')).not.toContainText('g0/n2')
  await expect(page.getByTestId('problems-panel')).toContainText('UnknownExample')
  await expect(page.getByTestId('problems-panel')).toContainText('Not converted: Dinkster has no node for this.')
  const evidence = process.env['DINKSTER_IMPORT_PACK_EVIDENCE']
  if (evidence) mkdirSync(evidence, { recursive: true })
  const capture = async (name: string) => {
    if (evidence) await page.getByTestId('problems-panel').screenshot({ path: resolve(evidence, `${name}.png`) })
  }
  await capture('missing-packs')
  await page.setViewportSize({ width: 780, height: 900 })
  await expect(packs.locator('[data-key="pack:dinkster-image"]')).toBeVisible()
  await capture('missing-packs-narrow')
  await page.setViewportSize({ width: 1440, height: 900 })
  const reviewImage = packs.locator('[data-key="pack:dinkster-image"]').getByRole('button', { name: 'Review this pack' })
  const edited = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const tab = app.activeTab()!
    const result = tab.store.dispatch({ command: 'node.setTitle', params: { graphId: 'g0', nodeId: 'n4', title: 'Keep this edit' } })
    return { ok: result.ok, document: JSON.stringify(tab.store.doc) }
  })
  expect(edited.ok).toBe(true)
  await reviewImage.click()
  await expect(report).toContainText('Could not check which node packs this project needs. Nothing was changed.')
  await expect(report.getByRole('button', { name: 'Confirm installation' })).toHaveCount(0)
  expect(installationRequests).toBe(0)
  await capture('unscoped-review-refused')
  installed = true
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.refreshBackendSchemas(app.backends.get()[0]!)
  })
  await expect(packs.getByTestId('problem-box-line')).toHaveCount(1)
  expect(installationRequests).toBe(0)
  expect(await page.evaluate(() => JSON.stringify(window.__dinksterTest!.app.activeTab()!.store.doc))).toBe(edited.document)
  await expect(packs.locator('[data-key="pack:dinkster-sampling"]')).toBeVisible()
  await capture('one-pack-resolved')
  const after = await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    const backend = app.backends.get()[0]!
    const registry = backend.registry.get()!
    const schemas = new Map(backend.comfyTranslations.get().map((record) => [record.schema.type, record.schema]))
    backend.registry.set({ ...registry, connection: backend.id as import('@dinkster/core').ConnectionId,
      hash: 'all-installed', schemas, diagnostics: [], resolve: (type) => schemas.get(type) })
    return { document: JSON.stringify(app.activeTab()!.store.doc), canUndo: app.activeTab()!.store.canUndo }
  })
  expect(after.document).toBe(edited.document)
  expect(after.canUndo).toBe(true)
  await expect(report).toHaveCount(0)
  await expect(packs).toHaveCount(0)
  await expect(page.getByTestId('problems-panel')).not.toContainText('UnknownExample')
  await expect(page.getByTestId('problems-panel')).not.toContainText('dinkster.image.save_image')
  await expect(page.getByTestId('problems-panel')).not.toContainText('dinkster.sampling.k_sampler')
  await capture('all-packs-resolved')
})
