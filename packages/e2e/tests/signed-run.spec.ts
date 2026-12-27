import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

test('Run keeps the exact signed-in project, recovers a lost reply and never falls back after revocation', async ({ page }) => {
  const posts: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && /\/api\/(jobs|project-runs|assets)$/.test(request.url())) posts.push(request.url())
  })
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('**/supervisor/status', route => route.fulfill({ status: 404 }))
  await page.route('/api/diagnostics*', route => route.fulfill({ json: { diagnostics: [] } }))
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
          return { clientId: input.clientId, jobId: input.jobId, state: 'completed' }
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
  await page.evaluate(() => Reflect.get(window, 'revoke')())
  await expect(picker).toContainText('unavailable')
  await page.getByTestId('queue-button').click()
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.problems.get().map(p => p.code))).toContain('submit.destinationRequired')
  expect(await calls()).toHaveLength(2)
  expect(posts).toEqual([])
  await picker.click()
  await expect(menu).not.toContainText('Office')
  await menu.getByText('This computer', { exact: true }).click()
  await expect(picker).toBeHidden()
})
