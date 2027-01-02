import { expect, test, waitForProductFonts } from '../visual.js'

test('a refused update selection stays editable and only a fresh matching review can install', async ({ page }, testInfo) => {
  const root = '/installs/Nightly'
  const selections: string[][] = []
  const applied: string[] = []
  let mode: 'dependency' | 'unknown' | 'offline' | 'mismatch' | 'valid' = 'dependency'
  let releaseReview: (() => void) | undefined
  const gate = new Promise<void>(resolve => { releaseReview = resolve })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.route('**/supervisor/**', async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path === '/supervisor/status') return route.fulfill({ json: { protocol: 1, role: 'home', state: 'stopped', installations: 1 } })
    if (path === '/supervisor/installations') return route.fulfill({ json: { installations: [{ root, name: 'Nightly', installationId: 'nightly' }] } })
    if (path.endsWith('/facts')) return route.fulfill({ json: { root, host: { kind: 'local' }, current: 1,
      build: { version: '0.0.28.dev2024', source: 'published', channel: 'nightly', variant: 'linux-cpu', label: 'CPU only' }, engines: [] } })
    if (path.endsWith('/update')) {
      if (route.request().method() === 'POST') {
        applied.push(route.request().postDataJSON().planId)
        return route.fulfill({ json: { id: 'updating', root, operation: 'update', state: 'running' } })
      }
      const selected = url.searchParams.getAll('selected')
      selections.push(selected)
      if (selected.length && mode === 'offline') return route.abort('connectionfailed')
      if (selected.length && (mode === 'unknown' || mode === 'dependency' && !selected.includes('pack:dinkster-sampling'))) {
        return route.fulfill({ status: 409, json: { error: 'update-failed', message: mode === 'unknown' ? 'private diagnostic /home/user/secret'
          : 'Engine 0.0.28.dev2028 requires dinkster-sampling >= 0.0.36 (selected: 0.0.33). Check the registry and retry with the required pack update.' } })
      }
      if (selected.length && mode === 'valid') await gate
      return route.fulfill({ json: { activeJob: null, plan: {
        id: selected.length ? 'fresh-corrected-review' : 'initial-review', root, version: '0.0.28.dev2028', sourceChannel: 'nightly', channel: 'nightly',
        stale: false, refusal: null, downgrade: true, impact: { projects: [{ name: 'Orbit study', fallback: false }] }, downloadBytes: 12000000,
        choices: ['runtime', 'pack:dinkster-sampling'].map(id => ({ id, kind: id === 'runtime' ? 'runtime' : 'pack', name: 'dinkster-sampling',
          selected: mode === 'mismatch' ? id === 'runtime' : !selected.length || selected.includes(id) })),
        components: [
          { kind: 'engine', choiceId: 'runtime', name: 'Engine', current: { version: '0.0.28.dev2024' }, target: { version: '0.0.28.dev2028' }, changed: true },
          { kind: 'editor', choiceId: 'runtime', name: 'Editor', current: { version: '0.1.5.dev3103' }, target: { version: '0.1.5.dev3102' }, changed: true },
          { kind: 'pack', choiceId: 'pack:dinkster-sampling', name: 'dinkster-sampling', current: { version: '0.0.33' }, target: { version: '0.0.36' }, changed: true },
        ],
      } } })
    }
    if (path.endsWith('/history')) return route.fulfill({ json: { current: 1, history: [] } })
    return route.fulfill({ json: { activeJob: null, space: { allocatedBytes: 0 }, projects: 1 } })
  })
  await page.route('**/api/**', route => route.fulfill({ json: { items: [], records: [], cursor: null } }))
  await page.goto('/?updates')
  await page.getByRole('button', { name: '2 updates available', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const pack = dialog.getByRole('checkbox', { name: 'dinkster-sampling pack', exact: true })
  const togglePack = () => dialog.getByLabel('Choose updates', { exact: true }).getByText('dinkster-sampling pack', { exact: true }).click()
  const runtime = dialog.getByRole('checkbox', { name: 'Installation software and required packs', exact: true })
  const apply = dialog.getByRole('button', { name: 'Download and install', exact: true })
  const downgrade = 'This update installs older software. Review the versions before continuing.'
  await expect(pack).toBeChecked()
  await expect(dialog).toContainText(downgrade)
  await togglePack()
  await expect(dialog).toContainText('Engine 0.0.28.dev2028 requires dinkster-sampling 0.0.36 or later; 0.0.33 is selected.')
  await expect(pack).toBeEnabled()
  await expect(pack).not.toBeChecked()
  await expect(runtime).toBeChecked()
  await expect(apply).toBeDisabled()
  await expect(dialog.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('table')).toHaveCount(0)
  await expect(dialog).not.toContainText(downgrade)
  await page.screenshot({ path: testInfo.outputPath('selection-refused.png') })
  expect(applied).toEqual([])

  mode = 'unknown'
  await togglePack()
  await expect(dialog).toContainText('This update selection could not be reviewed.')
  await expect(dialog).not.toContainText('private diagnostic')
  await expect(pack).toBeEnabled()
  await expect(apply).toBeDisabled()
  mode = 'offline'
  await togglePack()
  await expect(dialog).toContainText('The engine did not answer.')
  await expect(dialog).not.toContainText(downgrade)
  await expect(pack).toBeEnabled()
  await expect(apply).toBeDisabled()
  await page.screenshot({ path: testInfo.outputPath('selection-network-failure.png') })
  mode = 'dependency'
  await dialog.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(dialog).toContainText('requires dinkster-sampling 0.0.36 or later')
  expect(selections.at(-1)).toEqual(['runtime'])
  mode = 'mismatch'
  await togglePack()
  await expect(dialog).toContainText('Could not check for updates.')
  await expect(apply).toBeDisabled()
  mode = 'valid'
  await dialog.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(dialog).toContainText('Checking...')
  await expect(dialog).not.toContainText(downgrade)
  await expect(apply).toBeDisabled()
  expect(applied).toEqual([])
  releaseReview!()
  await expect(apply).toBeEnabled()
  await expect(pack).toBeChecked()
  await expect(runtime).toBeChecked()
  await expect(dialog.getByRole('table')).toContainText('0.0.36')
  await expect(dialog.getByRole('table')).toContainText('0.1.5.dev3102')
  await expect(dialog).toContainText(downgrade)
  await expect(dialog).not.toContainText('Could not check for updates.')
  await page.screenshot({ path: testInfo.outputPath('selection-corrected.png') })
  expect(applied).toEqual([])
  await apply.click()
  await expect.poll(() => applied).toEqual(['fresh-corrected-review'])
})

test('installation history expands independently of review and restore', async ({ page }, testInfo) => {
  const root = '/installs/Main'
  const history = ['0.0.24', '0.0.25', '0.0.25'].map((version, index) => ({
    id: index + 1, generation: index + 1, reason: index ? 'update' : 'setup',
    timestamp: `2026-12-${20 + index}T12:34:00Z`,
    snapshot: { engine: { version }, metadata: {
      'installed-wheels.json': JSON.stringify({ wheels: [{ filename: 'dinkster_frontend-0.1.2-py3-none-any.whl' }] }),
      'dinkster.lock': JSON.stringify({ packs: [{ pack: 'dinkster-video', version: `1.0.${index}` }] }),
    } },
  }))
  const writes: string[] = []
  let unavailable = false
  let offers = ['runtime']
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.route('**/supervisor/**', route => {
    const path = new URL(route.request().url()).pathname
    if (route.request().method() !== 'GET') writes.push(path)
    if (path === '/supervisor/status') return route.fulfill({ json: { protocol: 1, role: 'home', state: 'stopped', installations: 1 } })
    if (path === '/supervisor/installations') return route.fulfill({ json: { installations: [{ root, name: 'Main', installationId: 'main' },
      { root: '/installs/retained', name: 'Retained release', installationId: 'main' }] } })
    if (path.endsWith('/facts')) return route.fulfill({ json: { root, environmentId: root, host: { kind: 'local' }, current: 3,
      build: { version: '0.0.25', source: 'published', channel: 'stable', variant: 'linux-cpu', label: 'CPU only' }, engines: [] } })
    if (path.endsWith('/history')) return route.fulfill({ json: { current: 3, history } })
    if (path.endsWith('/restore')) {
      const id = Number(new URL(route.request().url()).searchParams.get('entry'))
      if (unavailable) return route.fulfill({ json: { plan: { exact: false, alternatives: [],
        availability: { availableLocally: false, downloadRequired: [], unavailableExact: [
          { kind: 'pack-source', pack: 'Video pack', artifact: 'video.zip', error: 'private diagnostic' },
        ] } } } })
      const availability = { availableLocally: id === 2, unavailableExact: [],
        downloadRequired: id === 2 ? [] : [{ artifact: 'video-1.0.0.zip', size: 12000000 }] }
      return route.fulfill({ json: { plan: { exact: true, restartRequired: true, availability,
        ...(id === 2 ? { affectedProjects: null, affectedProjectsError: 'library is missing' }
          : { affectedProjects: [{ name: 'Portraits' }, { name: 'Test clips' }] }),
        alternatives: [{ planId: `restore-${id}`, approval: 'snapshot', snapshot: history[id - 1]!.snapshot, availability }],
      } } })
    }
    if (path.endsWith('/space')) return route.fulfill({ json: { space: { allocatedBytes: 42424242 } } })
    if (path.endsWith('/usage')) return route.fulfill({ json: { projects: 2 } })
    if (path.endsWith('/sandbox/readiness')) return route.fulfill({ json: { sandboxPacks: false, available: true } })
    if (path.endsWith('/packs')) return route.fulfill({ json: { available: true, packs: [] } })
    if (path.endsWith('/update')) {
      if (route.request().method() === 'POST') {
        writes.push(route.request().postDataJSON().planId)
        return route.fulfill({ json: { id: 'change', root, operation: 'update', state: 'running' } })
      }
      const selected = new URL(route.request().url()).searchParams.getAll('selected')
      const choices = offers.map(id => ({ id, kind: id === 'runtime' ? 'runtime' : 'pack',
        name: id.split(':').pop(), selected: !selected.length || selected.includes(id) }))
      return route.fulfill({ json: { activeJob: null, plan: {
        id: selected.join(',') || 'all', root, version: '0.0.26', sourceChannel: 'stable', channel: 'stable', stale: false, refusal: null,
        choices, restartRequired: true, impact: selected.length ? null : { projects: [{ name: 'Portraits' }, { name: 'Test clips' }] },
        downloadEstimate: { kind: 'unknown', bytes: null }, downloadBytes: 12000000,
        components: [
          { kind: 'engine', choiceId: 'runtime', current: { version: '0.0.25' }, target: { version: '0.0.26' }, changed: true },
          { kind: 'editor', choiceId: 'runtime', current: { version: '0.1.2' }, target: { version: '0.1.3' }, changed: true },
          { kind: 'tools', application: 'launcher', target: { version: '0.0.99' }, changed: true },
          { kind: 'pack', name: 'Video', choiceId: 'pack:Video', current: { version: '1.0.2' }, target: { version: '1.0.3' }, changed: true },
          { kind: 'pack', name: 'Image', choiceId: 'pack:Image', current: { version: '1.0.2' }, target: { version: '1.0.2' }, changed: true, dependenciesChanged: true },
        ],
      } } })
    }
    return route.fulfill({ json: { activeJob: null } })
  })
  await page.route('**/api/**', route => route.fulfill({ json: new URL(route.request().url()).pathname === '/api/principals'
    ? [{ principalId: 'local', kind: 'person', categories: {}, self: true }] : { items: [], records: [], cursor: null } }))
  await page.goto('/')
  await page.getByTestId('projects-page').getByTestId('updates-navigation').click()
  const review = page.getByRole('button', { name: '3 updates available' })
  await expect(page.getByRole('button', { name: '1 update available' })).toBeVisible()
  await expect(page.getByText('Retained release', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'History', exact: true }).click()
  await expect(page.getByRole('list', { name: 'History' })).toBeVisible()
  await expect(page.getByRole('list', { name: 'History' }).locator('[aria-current="step"]')).toContainText('Current')
  offers = ['runtime', 'pack:Video', 'pack:Image']
  await page.getByRole('button', { name: 'Check for updates', exact: true }).click()
  await expect(review).toBeVisible()
  await expect(page.getByRole('list', { name: 'History' })).toBeVisible()
  await waitForProductFonts(page)
  await page.screenshot({ path: testInfo.outputPath('overview-history.png') })
  await page.setViewportSize({ width: 390, height: 900 })
  await expect(review).toBeInViewport({ ratio: 1 })
  const name = await page.getByText('Main', { exact: true }).boundingBox()
  expect((await review.boundingBox())!.y).toBeGreaterThanOrEqual(name!.y + name!.height)
  await page.screenshot({ path: testInfo.outputPath('overview-narrow.png') })
  await page.setViewportSize({ width: 1440, height: 900 })
  await review.click()
  await expect(page.getByRole('dialog')).toContainText('0.0.26')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  expect(writes).toEqual([])
  await page.getByTestId('projects-place-installations').click()
  const list = page.getByRole('list', { name: 'History' })
  const event = list.getByRole('button', { name: /Updated software/ })
  await expect(event).toContainText('1.0.1 \u2192 1.0.2')
  const localTime = await page.evaluate(() => new Date('2026-12-22T12:34:00Z').toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' }))
  await expect(event.locator('time')).toHaveText(localTime)
  await event.click()
  await expect(list.getByRole('table')).toContainText('0.1.2')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  for (const width of [1440, 900, 390]) {
    await page.setViewportSize({ width, height: 900 })
    if (!await event.isVisible()) await page.locator('[data-project-selection]').first().click()
    await list.scrollIntoViewIfNeeded()
    await expect(review).toBeInViewport({ ratio: 1 })
    await waitForProductFonts(page)
    await page.screenshot({ path: testInfo.outputPath(`history-${width}.png`) })
  }
  const dialog = page.getByRole('dialog')
  const restores = list.getByRole('button', { name: 'Restore', exact: true })
  await restores.first().click()
  await expect(dialog).toContainText('available locally')
  await expect(dialog).toContainText('Could not check which projects use this installation')
  await expect(dialog).not.toContainText('used by')
  await expect(dialog.getByRole('button', { name: 'Restore', exact: true })).toBeEnabled()
  await expect(dialog.getByRole('table')).toContainText('1.0.2')
  await expect(dialog.getByRole('table')).toContainText('1.0.1')
  await page.screenshot({ path: testInfo.outputPath('restore-local.png') })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await restores.last().click()
  await expect(dialog.getByRole('button', { name: 'Download and restore' })).toBeEnabled()
  await expect(dialog).toContainText('video-1.0.0.zip')
  await expect(dialog).toContainText('used by 2 projects')
  await expect(dialog).toContainText('Portraits')
  await page.screenshot({ path: testInfo.outputPath('restore-download.png') })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  unavailable = true
  await restores.last().click()
  await expect(dialog).toContainText('The archive for Video pack was not kept')
  await expect(dialog).not.toContainText('private diagnostic')
  await expect(dialog.getByRole('button', { name: /restore/i })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('restore-unavailable.png') })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await review.click()
  await expect(dialog).toContainText('0.0.26')
  await expect(dialog).not.toContainText('0.0.99')
  await dialog.getByRole('button', { name: 'Download and install' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('review-390.png') })
  await page.setViewportSize({ width: 1440, height: 900 })
  await dialog.getByText('Installation software and required packs', { exact: true }).click()
  await expect(dialog.getByRole('table')).toContainText('Video pack')
  await expect(dialog.getByRole('table')).toContainText('1.0.2 with updated dependencies')
  await expect(dialog.getByRole('table')).not.toContainText('0.0.26')
  await expect(dialog.getByRole('table')).not.toContainText('0.1.3')
  await expect(dialog).toContainText('Could not check which projects use this installation')
  await expect(dialog).toContainText('Download size unknown')
  await page.screenshot({ path: testInfo.outputPath('review-packs.png') })
  expect(writes).toEqual([])
  await dialog.getByRole('button', { name: 'Download and install' }).click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toEqual(['/supervisor/installations/update', 'pack:Video,pack:Image'])
})
