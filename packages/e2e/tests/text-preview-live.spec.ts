import { writeFile } from 'node:fs/promises'
import type { ExecutionState } from '@dinkster/client'
import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'
import { requireBackendNodes } from './required-nodes.js'

const backend = process.env['DINKSTER_NATIVE_BACKEND'] ?? 'http://127.0.0.1:8765'

test('completed text previews preserve exact strings after running and reloading', async ({ page, request }, testInfo) => {
  const responses: unknown[] = []
  page.on('response', async (response) => {
    const url = new URL(response.url())
    if (!/^\/api\/(history\/|jobs(?:\/|$)|values$)/.test(url.pathname)) return
    try {
      responses.push({ path: url.pathname + url.search, status: response.status(), body: await response.text() })
    } catch {
      responses.push({ path: url.pathname + url.search, status: response.status(), unreadable: true })
    }
  })
  await page.addInitScript(() => {
    Object.defineProperty(window, '__textPreviewReloadStorage', {
      value: Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.includes('executionResults'))),
    })
  })
  const catalog = await request.get(`${backend}/api/nodes`)
  expect(catalog.ok()).toBe(true)
  requireBackendNodes((await catalog.json()).nodes, [
    'dinkster.utilities.primitive_float', 'dinkster.utilities.primitive_string', 'dinkster.utilities.preview',
  ], testInfo)
  const expected = {
    decimal: '0.5019607843137255',
    numeric: '000.5019607843137255',
    json: '{ "value": [0.5019607843137255, true] }',
  }
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await expect.poll(() => page.evaluate(() =>
    window.__dinksterTest!.app.backends.get()[0]?.registry.get()?.schemas.has('dinkster.utilities.preview'),
  )).toBe(true)
  await page.evaluate(async (expected) => {
    const app = window.__dinksterTest!.app
    const ids = Object.keys(expected)
    const diagnostics = await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'text-preview-live', root: 'g0',
      graphs: { g0: {
        id: 'g0', name: 'Text previews',
        nodes: Object.fromEntries(ids.flatMap((id) => [
          [`${id}Input`, {
            id: `${id}Input`, type: `dinkster.utilities.primitive_${id === 'decimal' ? 'float' : 'string'}`,
            values: { value: id === 'decimal' ? 0.5019607843137255 : expected[id as keyof typeof expected] },
          }],
          [id, { id, type: 'dinkster.utilities.preview', values: {} }],
        ])),
        links: Object.fromEntries(ids.map((id) => [`${id}Link`, {
          id: `${id}Link`, from: { node: `${id}Input`, port: id === 'decimal' ? 'FLOAT' : 'STRING' }, to: { node: id, port: 'input' },
        }])),
        nets: {}, reroutes: {}, nextOrdinal: 7,
      } },
      view: { graphs: { g0: { nodes: Object.fromEntries(ids.flatMap((id, index) => [
        [`${id}Input`, { position: { x: 40 + index * 360, y: 60 }, size: { width: 320, height: 140 } }],
        [id, { position: { x: 40 + index * 360, y: 280 }, size: { width: 320, height: 250 } }],
      ])) } } },
    }, 'Text previews')
    if (diagnostics.length > 0) throw new Error(JSON.stringify(diagnostics))
    await app.enableWorkspaceAuthority()
    app.settings.set('execution.mirrorPreviews', true)
    window.__dinksterTest!.renderer!.setViewport({ x: 0, y: 0, scale: 0.9 })
  }, expected)
  await expect(page.getByTestId('queue-button')).toBeEnabled()
  const drawn = () => page.evaluate(() => {
    const previews = window.__dinksterTest!.renderer!.getNodePreviews()
    return Object.fromEntries(['decimal', 'numeric', 'json'].map((id) => {
      const preview = previews[id] as { value?: { kind: string; text?: string; lines?: string[] }; state?: string } | undefined
      const value = preview?.value
      const text = value?.kind === 'text' ? value.text : value?.kind === 'lines' ? value.lines?.join('\n') : null
      return [id, { text, state: preview?.state ?? null }]
    }))
  })
  await expect.poll(drawn).toEqual(Object.fromEntries(Object.entries(expected).map(([id, text]) => [id, { text, state: 'estimate' }])))
  await page.screenshot({ path: testInfo.outputPath('before-run-text-previews.png') })
  let releaseJobReads!: () => void
  const jobReads = new Promise<void>((resolve) => { releaseJobReads = resolve })
  // A completed stream must survive reload before its later job-detail read.
  await page.route(/\/api\/jobs\/[^/]+\/[^/?]+(?:\?.*)?$/, async (route) => {
    await jobReads
    await route.continue()
  })
  page.once('framenavigated', releaseJobReads)
  page.once('close', releaseJobReads)
  await page.getByTestId('queue-button').click()
  await expect.poll(() => page.evaluate(() =>
    [...window.__dinksterTest!.app.store.executions.get().values()].map((run) => run.status),
  ), { timeout: 30_000 }).toContain('completed')
  const recorded = await page.evaluate(() => {
    const run = [...window.__dinksterTest!.app.store.executions.get().values()]
      .find((run) => run.status === 'completed') as unknown as ExecutionState
    return Object.fromEntries(['decimal', 'numeric', 'json'].map((id) => [id, run.nodes[id]?.outputs?.output?.value]))
  })
  expect(recorded).toEqual({ ...expected, decimal: 0.5019607843137255 })
  const rendered = drawn
  const expectedRendered = Object.fromEntries(Object.entries(expected).map(([id, text]) => [id, { text, state: null }]))
  await expect.poll(rendered).toEqual(expectedRendered)
  await page.screenshot({ path: testInfo.outputPath('completed-text-previews.png') })
  await page.reload()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await waitForWorkspaceReady(page)
  try {
    await expect.poll(rendered).toEqual(expectedRendered)
  } catch (error) {
    try {
      const state = await page.evaluate(() => {
        const app = window.__dinksterTest!.app
        return {
          initialStorage: Reflect.get(window, '__textPreviewReloadStorage'),
          storage: Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.includes('executionResults'))),
          runs: [...app.store.executions.get().values()],
          tabs: app.tabs.get().map((tab) => ({ id: tab.id, lineage: tab.store.doc.lineage })),
          backends: app.backends.get().map((backend) => ({ id: backend.id, status: backend.schemaState.get(), hash: Reflect.get(backend.registry.get() ?? {}, 'hash') })),
        }
      })
      const path = testInfo.outputPath('reload-restoration.json')
      await writeFile(path, JSON.stringify({ state, responses }, null, 2))
      await testInfo.attach('reload-restoration', {
        path, contentType: 'application/json',
      })
    } catch (diagnosticError) {
      console.warn('Could not capture reload restoration evidence', diagnosticError)
    }
    throw error
  }
  await page.screenshot({ path: testInfo.outputPath('reloaded-text-previews.png') })
  await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.dispatch({
    command: 'node.setValue', params: { graphId: 'g0', nodeId: 'decimalInput', inputId: 'value', value: 29 },
  }))
  await expect.poll(rendered).toEqual({ ...expectedRendered, decimal: { text: '29', state: 'estimate' } })
})
