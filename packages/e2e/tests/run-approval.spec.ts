import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

test('Run pairs only the admitted job and the original approval window', async ({ page, context, baseURL }) => {
  const identityOrigin = new URL(baseURL!).origin
  const editor = identityOrigin.replace('127.0.0.1', 'localhost')
  const tab = 'a'.repeat(64)
  const ticket = 'b'.repeat(64)
  const challenge = 'c'.repeat(64)
  const requests: string[] = []
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('**/api/**', route => route.fulfill({ status: 404, json: {} }))
  await page.route('**/supervisor/status', route => route.fulfill({ status: 404 }))
  await page.route('**/api/nodes*', route => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'test', schemaWire: 2 },
    runConsent: { nodeTypes: ['Sample'], identityOrigin },
    nodes: { Sample: {
      schemaVersion: 2, nodeType: 'Sample', displayName: 'Sample', category: 'test',
      body: [{ kind: 'input', id: 'prompt', required: true, type: { kind: 'concrete', types: ['STRING'] },
        default: 'first', widget: { type: 'STRING', multiline: false } }], outputNode: true, signature: 'sample',
    } },
  } }))
  await page.route('**/api/assets', route => route.fulfill({ json: { digest: `blake3:${'d'.repeat(64)}` } }))
  await page.route('**/api/run-consent/browser', route => {
    requests.push('browser')
    return route.fulfill({ json: { tab } })
  })
  let job = ''
  await page.route('**/api/jobs', route => {
    requests.push('submit')
    const { clientId, jobId, targets } = route.request().postDataJSON()
    expect(targets).toEqual(['output'])
    expect(route.request().headers()['x-dinkster-run-tab']).toBe(tab)
    job = `${encodeURIComponent(clientId)}/${jobId}`
    return route.fulfill({ status: 202, json: { clientId, jobId, state: 'queued', runConsent: { ticket, identityOrigin } } })
  })
  await page.route('**/api/run-consent/confirm', route => {
    requests.push('confirm')
    expect(route.request().headers()['x-dinkster-run-tab']).toBe(tab)
    expect(route.request().postDataJSON()).toEqual({ challenge })
    return route.fulfill({ json: {} })
  })
  await page.route('**/api/jobs/*/*', route => {
    expect(route.request().method()).toBe('DELETE')
    expect(route.request().url()).toBe(`${editor}/api/jobs/${job}`)
    expect(route.request().headers()['x-dinkster-run-tab']).toBe(tab)
    requests.push('conditional cancel')
    return route.fulfill({ status: 409, json: {} })
  })
  await context.route(`${identityOrigin}/account/run`, route => route.fulfill({ contentType: 'text/html', body: '<body>Review</body>' }))
  await page.goto(editor)
  await waitForWorkspaceReady(page, 1)
  await page.evaluate(async () => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'approval', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { output: { id: 'output', type: 'Sample', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { output: { position: { x: 50, y: 100 } } } } } },
    } as never, 'Sample workflow')
  })
  const run = page.getByTestId('queue-button')
  const opened = page.waitForEvent('popup')
  await run.click()
  const popup = await opened
  await popup.waitForURL(`${identityOrigin}/account/run`)
  expect(await page.evaluate(() => {
    const store = window.__dinksterTest!.app.activeTab()!.store
    store.dispatch({ command: 'view.initializePreviewSize', params: {
      graphId: 'g0', nodeId: 'output', size: { width: 320, height: 440 }, previewHeight: 234,
    } })
    return store.doc.view.graphs.g0!.nodes.output?.previewHeight
  })).toBe(234)
  await run.click()
  await popup.evaluate(({ editor, challenge }) => {
    onmessage = event => {
      document.body.textContent = JSON.stringify(event.data)
    }
    opener.postMessage({ type: 'dinkster-challenge', challenge }, editor)
    opener.postMessage({ type: 'dinkster-ready' }, editor)
  }, { editor, challenge })
  await expect(popup.locator('body')).toHaveText(JSON.stringify({ type: 'dinkster-pair', ticket }))
  await page.evaluate(({ origin, challenge }) => window.dispatchEvent(new MessageEvent('message', {
    origin, source: window, data: { type: 'dinkster-challenge', challenge },
  })), { origin: identityOrigin, challenge: 'f'.repeat(64) })
  await popup.evaluate(({ editor, challenge }) => {
    for (const value of [challenge, 'e'.repeat(64)]) opener.postMessage({ type: 'dinkster-challenge', challenge: value }, editor)
  }, { editor, challenge })
  await expect(popup.locator('body')).toHaveText(JSON.stringify({ type: 'dinkster-confirmed' }))
  await popup.close()
  await expect.poll(() => requests).toEqual(['browser', 'submit', 'confirm', 'conditional cancel'])

  const input = { graphId: 'g0', nodeId: 'output', inputId: 'prompt' }
  for (const edit of [
    { command: 'node.setValue', params: { ...input, value: 'second' } },
    { command: 'view.setWidgetRepresentation', params: { ...input, representation: 'multiline' } },
  ]) {
    const start = requests.length
    const next = page.waitForEvent('popup')
    await run.click()
    const pending = await next
    await pending.waitForURL(`${identityOrigin}/account/run`)
    expect(await page.evaluate(change => window.__dinksterTest!.app.activeTab()!.store.dispatch(change).ok, edit)).toBe(true)
    await expect.poll(() => pending.isClosed()).toBe(true)
    await expect.poll(() => requests.slice(start)).toEqual(['browser', 'submit', 'conditional cancel'])
  }
})
