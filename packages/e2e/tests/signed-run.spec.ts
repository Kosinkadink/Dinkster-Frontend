import { expect, mockProjectPacks, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

test('a removed worker blocks Run and its shortcut until an explicit choice', async ({ page }, info) => {
  const worker = 'Shared: owner / Studio / Remote QA (9aef1118c74ec70a)'
  let workers = ['local', worker]
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('**/supervisor/status', route => route.fulfill({ status: 404 }))
  await mockProjectPacks(page, ['test'])
  await page.route('/api/nodes*', route => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'test', schemaWire: 2, graphFeatures: ['placement'] },
    packs: { test: { displayName: 'Test' } }, nodes: { Render: {
      schemaVersion: 2, nodeType: 'Render', version: 1, displayName: 'Render',
      category: 'test', description: '', idempotent: false, outputNode: true, pack: 'test', body: [],
    } },
  } }))
  await page.route('/api/workers*', route => route.fulfill({ json: { workers: workers.map(name => ({
    name, status: 'connected', routedNodeTypes: ['Render'], deviceQualifiers: [],
  })) } }))
  const jobs: string[] = []
  await page.route('/api/jobs', route => {
    jobs.push(route.request().postData()!)
    return route.fulfill({ status: 400, json: { error: 'invalid-request', message: 'Worker unavailable' } })
  })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(() => window.__dinksterTest!.app.openDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'worker', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'root', nodes: { n0: { id: 'n0', type: 'Render', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
    view: { graphs: { g0: { nodes: { n0: { position: { x: 100, y: 100 } } } } } },
  }, 'Borrower'))
  const picker = page.getByTestId('run-machine')
  const menu = page.getByTestId('run-machines')
  const run = page.getByTestId('queue-button')
  await picker.click()
  await menu.getByText(worker, { exact: true }).click()
  await expect(menu).toBeHidden()
  await expect(run).toBeEnabled()
  await page.screenshot({ path: info.outputPath('selected.png') })
  workers = ['local']
  await run.click()
  await expect.poll(() => jobs.length).toBe(1)
  expect(jobs[0]).toContain(worker)
  await expect(page.getByText('Run refused', { exact: true }).first()).toBeVisible()
  await picker.click()
  await expect(picker).toContainText(/unavailable/i)
  await expect(menu.getByText(`Run unavailable: ${worker}`, { exact: true })).toBeVisible()
  await expect(run).toBeDisabled()
  await menu.getByText('This computer', { exact: true }).hover()
  await page.screenshot({ path: info.outputPath('unavailable.png') })
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+Enter')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.problems.get().map(p => p.code))).toContain('submit.destinationRequired')
  await picker.click()
  await menu.getByText('This computer', { exact: true }).click()
  await expect(menu).toBeHidden()
  await expect(run).toBeEnabled()
  await page.screenshot({ path: info.outputPath('reselected.png') })
  await page.keyboard.press('Control+Enter')
  await expect.poll(() => jobs.length).toBe(2)
  expect(jobs[1]).not.toContain(worker)
})

test('Run keeps the exact signed-in project, recovers a lost reply and never falls back after revocation', async ({ page }) => {
  const posts: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && /\/api\/(jobs|project-runs|assets)$/.test(request.url())) posts.push(request.url())
  })
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('**/supervisor/status', route => route.fulfill({ status: 404 }))
  await page.route('/api/diagnostics*', route => route.fulfill({ json: { diagnostics: [] } }))
  await mockProjectPacks(page, ['test'])
  await page.route('/api/nodes*', route => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'test', schemaWire: 2 },
    packs: { test: { displayName: 'Test' } }, nodes: { OfflineModel: {
      schemaVersion: 2, nodeType: 'OfflineModel', version: 1, displayName: 'Offline model',
      category: 'test', description: '', idempotent: false, outputNode: true, pack: 'test', body: [],
    } },
  } }))
  await page.addInitScript(() => {
    const calls: unknown[] = []
    let revoked = false
    Object.assign(window, { calls, dinksterDesktop: {
      remoteProjects: { listHomes: () => { throw Error('Inspection is not execution') } },
      remoteRuns: {
        listDestinations: async () => ({ items: revoked ? [] : ['Studio', 'Office'].map(homeLabel => ({
          handle: homeLabel + '-installation', homeLabel, installationLabel: 'CPU',
          id: 'film', uid: homeLabel + '-uid', name: 'Sunset',
        })) }),
        onChanged(listener: () => void) {
          Object.assign(window, { revoke() { revoked = true; listener() } })
          return () => {}
        },
        async submit(input: unknown) { calls.push(input); throw Error('Lost acknowledgement') },
        async lookup(input: { clientId: string; jobId: string }) {
          calls.push(input)
          return { clientId: input.clientId, jobId: input.jobId, state: 'completed',
            outputs: { model: { file: 'mounts/renders/sunset_00001.png' } } }
        },
      },
    } })
  })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app
    await app.openDocument({
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'remote-run', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'root', nodes: { model: { id: 'model', type: 'OfflineModel', values: {} } }, links: {}, nets: {}, reroutes: {}, nextOrdinal: 2 } },
      view: { graphs: { g0: { nodes: { model: { position: { x: 100, y: 100 } } } } } },
    }, 'Sunset')
  })
  const picker = page.getByTestId('run-machine')
  const menu = page.getByTestId('run-machines')
  await expect(picker).toHaveText('This computer')
  await picker.click()
  await expect(menu).toContainText('Office / CPU')
  await menu.getByText('Sunset (film)', { exact: true }).last().click()
  await expect(menu).toBeHidden()
  await expect(picker).toContainText('Office / CPU / Sunset')
  await page.getByTestId('queue-button').click()
  const calls = () => page.evaluate(() => Reflect.get(window, 'calls'))
  await expect(page.getByText('Remote run: Completed').filter({ visible: true })).toBeVisible()
  const [submit, lookup] = await calls()
  const uuid = expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  expect(submit).toMatchObject({ handle: 'Office-installation', uid: 'Office-uid', id: 'film',
    clientId: uuid, jobId: uuid, targets: ['model'],
    graph: { nodes: { model: { nodeType: 'OfflineModel', inputs: {} } } } })
  expect(lookup).toEqual({ handle: submit.handle, id: submit.id, uid: submit.uid, clientId: submit.clientId, jobId: submit.jobId })
  expect(await calls()).toHaveLength(2)
  await picker.click()
  await expect(menu).toContainText('model.file: mounts/renders/sunset_00001.png')
  expect(await calls()).toEqual([submit, lookup, lookup])
  await page.evaluate(() => Reflect.get(window, 'revoke')())
  await expect(menu).not.toContainText('sunset_00001.png')
  await expect(picker).toContainText('unavailable')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('queue-button')).toBeDisabled()
  await page.keyboard.press('Control+Enter')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.problems.get().map(p => p.code))).toContain('submit.destinationRequired')
  expect(await calls()).toHaveLength(3)
  expect(posts).toEqual([])
  await picker.click()
  await expect(menu).not.toContainText('Office')
  await menu.getByText('This computer', { exact: true }).click()
  await expect(picker).toBeHidden()
})

test('shared Run follows the saved job while open and discards stale results', async ({ page }) => {
  const local: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && /\/api\/(jobs|project-runs|assets)$/.test(request.url())) local.push(request.url())
  })
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('**/supervisor/status', route => route.fulfill({ status: 404 }))
  await page.route('/api/nodes*', route => route.fulfill({ json: {
    schemaVersion: 1, epoch: 1, dinkster: { version: 'test', schemaWire: 2 }, packs: {}, nodes: {},
  } }))
  await page.addInitScript(() => {
    const calls: unknown[] = []
    let revoked = false
    let lookups = 0
    Object.assign(window, { calls, dinksterDesktop: { remoteRuns: {
      listDestinations: async () => ({ items: revoked ? [] : [{
        handle: 'guest', id: 'film', uid: 'chosen', name: 'Film project', homeLabel: 'Studio', installationLabel: 'CPU',
        saved: { name: 'Guest render', owner: '@alice', record: 'a'.repeat(32), revision: 3 },
      }] }),
      onChanged(listener: () => void) {
        Object.assign(window, { revoke() { revoked = true; listener() } })
        return () => {}
      },
      async submit(key: object) {
        calls.push({ submit: key })
        await new Promise<void>(resolve => Object.assign(window, { admit: resolve }))
        return { ...key, state: 'queued' }
      },
      async lookup(key: object) {
        calls.push(key)
        lookups++
        if (lookups === 1) return { ...key, state: 'queued' }
        if (lookups === 2 || lookups === 6) return { ...key, state: 'running' }
        if (lookups === 4) {
          await new Promise<void>(resolve => Object.assign(window, { finishOld: resolve }))
          return { ...key, state: 'completed', outputs: { a: { out: 'Stale result' } } }
        }
        return { ...key, state: 'completed', outputs: { a: { out: '<b>Guest result 417</b>', count: 0, ok: false } } }
      },
    } } })
  })
  await page.goto('/')
  await waitForWorkspaceReady(page)
  const picker = page.getByTestId('run-machine')
  const menu = page.getByTestId('run-machines')
  const run = page.getByTestId('queue-button')
  const calls = () => page.evaluate(() => Reflect.get(window, 'calls'))
  await picker.click()
  await expect(menu).toContainText('Shared workflows')
  await expect(menu).toContainText('@alice')
  await expect(menu).not.toContainText('Film project')
  await menu.getByText('Guest render', { exact: true }).click()
  await expect(picker).toHaveText('Shared: Guest render')
  await expect(run).toHaveAccessibleName('Run Guest render')
  await run.click()
  await expect.poll(calls).toHaveLength(1)
  const [{ submit: key }] = await calls()
  expect(key).toEqual({ handle: 'guest', id: 'film', uid: 'chosen', clientId: expect.any(String), jobId: expect.any(String) })
  await page.clock.install()
  await page.clock.pauseAt(new Date(Date.now() + 500))
  await picker.click()
  await expect(menu).toBeVisible()
  expect(await calls()).toHaveLength(1)
  await page.evaluate(() => Reflect.get(window, 'admit')())
  await expect(menu).toContainText('Remote run: Queued')
  await page.clock.fastForward(2000)
  await expect(menu).toContainText('Remote run: Running')
  await page.clock.fastForward(2000)
  await expect(menu).toContainText('a.out: <b>Guest result 417</b>')
  await expect(menu).toContainText('a.count: 0')
  await expect(menu).toContainText('a.ok: false')
  await page.clock.fastForward(5000)
  await page.keyboard.press('Escape')
  await picker.click()
  await expect(menu).toContainText('Checking the latest run')
  await expect(menu).not.toContainText('Guest result')
  await page.keyboard.press('Escape')
  await picker.click()
  await expect(menu).toContainText('Guest result 417')
  await page.evaluate(() => Reflect.get(window, 'finishOld')())
  await expect(menu).toContainText('Guest result 417')
  await expect(menu).not.toContainText('Stale result')
  await page.keyboard.press('Escape')
  await picker.click()
  await expect(menu).toContainText('Remote run: Running')
  await page.keyboard.press('Escape')
  await page.clock.fastForward(5000)
  expect(await calls()).toHaveLength(7)
  await picker.click()
  await expect(menu).toContainText('Guest result 417')
  await page.evaluate(() => Reflect.get(window, 'revoke')())
  await expect(menu).not.toContainText('Guest result')
  await expect(picker).toContainText('unavailable')
  await page.keyboard.press('Escape')
  await expect(run).toBeDisabled()
  await page.keyboard.press('Control+Enter')
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.problems.get().map(p => p.code))).toContain('submit.destinationRequired')
  expect(await calls()).toEqual([{ submit: key }, key, key, key, key, key, key, key])
  expect(local).toEqual([])
})
