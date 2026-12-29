import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

test('Run pairs only the admitted job and the original approval window', async ({ page, context, baseURL }) => {
  const identityOrigin = new URL(baseURL!).origin
  const editor = identityOrigin.replace('127.0.0.1', 'localhost')
  const tab = 'a'.repeat(64)
  const ticket = 'b'.repeat(64)
  const challenge = 'c'.repeat(64)
  const requests: string[] = []
  const nodeType = 'dinkster.remote.sample'
  let amountUc = '42000000'
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('**/api/**', route => route.fulfill({ status: 404, json: {} }))
  await page.route('**/supervisor/status', route => route.fulfill({ status: 404 }))
  await page.route('**/api/nodes*', route => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'test', schemaWire: 2 },
    runConsent: { nodeTypes: [nodeType], identityOrigin },
    nodes: { [nodeType]: {
      schemaVersion: 2, nodeType, version: 1, displayName: 'Sample', category: 'test',
      pack: 'dinkster-nodes-remote',
      partner: { version: 1, generation: true, selectors: ['resolution'], presence: [], nativeAssetInputs: {}, unit: null },
      body: [{ kind: 'input', id: 'prompt', required: true, type: { kind: 'concrete', types: ['STRING'] },
        default: 'first', widget: { type: 'STRING', multiline: false } },
      { kind: 'input', id: 'resolution', type: { kind: 'concrete', types: ['COMBO'] }, required: false,
        default: '480p', widget: { type: 'COMBO', options: ['480p'] } }], outputNode: true, signature: 'sample',
    } },
  } }))
  await page.route('**/api/nodes/estimate?*', route => route.fulfill({ json: {
    nodeType, schemaVersion: 1, settings: { resolution: '480p' }, providedInputs: {}, amountUc, unavailableReason: null,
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
  await page.evaluate(async type => {
    await window.__dinksterTest!.app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'approval', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { output: { id: 'output', type, values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { output: { position: { x: 50, y: 100 } } } } } },
    } as never, 'Sample workflow')
  }, nodeType)
  const price = () => page.evaluate(() => window.__dinksterTest!.renderer!.getBadges().output?.find(b => b.id === 'core.price')?.glyph)
  await expect.poll(price).toBe('$0.42/generation')
  await page.evaluate(origin => {
    let previous: MessageEventSource | null = null
    window.addEventListener('message', function probe(event) {
      if (event.origin !== origin) return
      if (event.data?.type === 'dinkster-ready') previous ??= event.source
      if (event.data?.type !== 'probe' || !previous || previous === event.source) return
      window.removeEventListener('message', probe)
      const data = { type: 'dinkster-run-changed' }
      window.dispatchEvent(new MessageEvent('message', { origin, source: previous, data }))
      window.dispatchEvent(new MessageEvent('message', { origin: location.origin, source: event.source, data }))
      const popup = event.source as Window
      popup.postMessage({ type: 'probed' }, origin)
    })
  }, identityOrigin)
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

  const again = page.waitForEvent('popup')
  await run.click()
  const review = await again
  await review.waitForURL(`${identityOrigin}/account/run`)
  await review.evaluate(({ editor, challenge }) => {
    onmessage = ({ data }) => {
      if (data.type === 'dinkster-pair') opener.postMessage({ type: 'dinkster-challenge', challenge }, editor)
      if (data.type === 'dinkster-confirmed') opener.postMessage({ type: 'probe' }, editor)
      if (data.type === 'probed') document.body.textContent = 'Paired'
    }
    opener.postMessage({ type: 'dinkster-run-changed' }, editor)
    opener.postMessage({ type: 'dinkster-ready' }, editor)
  }, { editor, challenge })
  await expect(review.locator('body')).toHaveText('Paired')
  const position = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const vp = renderer.getViewport()
    const rect = renderer.getNodeBadgeLayout(renderer.getScene().nodes[0]!).find(entry => entry.badge.id === 'core.price')!
    return { x: (rect.x + rect.width / 2) * vp.scale + vp.x, y: (rect.y + rect.height / 2) * vp.scale + vp.y }
  })
  await page.getByTestId('graph-canvas').click({ position })
  const detail = page.getByRole('dialog', { name: 'Estimated price (USD)' })
  await expect(detail).toContainText('$0.42 per generation')
  amountUc = '63000000'
  await review.evaluate(editor => {
    opener.postMessage({ type: 'dinkster-run-changed' }, editor)
    opener.postMessage({ type: 'dinkster-run-changed' }, editor)
  }, editor)
  await expect.poll(() => review.isClosed()).toBe(true)
  await expect.poll(price).toBe('$0.63/generation')
  await expect(detail).toContainText('$0.63 per generation')
  await expect(page.getByText(/The run or its estimate changed/).first()).toBeVisible()
  await expect.poll(() => requests.slice(4)).toEqual(['browser', 'submit', 'confirm', 'conditional cancel'])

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
