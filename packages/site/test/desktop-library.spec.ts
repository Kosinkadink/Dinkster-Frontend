import { expect, test } from '../../e2e/visual.js'
import { chooseOption } from '../../e2e/choices.js'

test('browse projects and separately paged workflows and files without network access', async ({
  page,
  baseURL,
}) => {
  const now = new Date('2026-12-01T12:00:00Z')
  await page.clock.install({ time: now })
  await page.clock.pauseAt(now)
  await page.addInitScript(() => {
    let releaseProjects: () => void
    const projects = new Promise<void>((resolve) => {
      releaseProjects = resolve
    })
    let retryWorkflow = false
    let rejectWorkflow: () => void
    const workflowPage = new Promise<void>((_resolve, reject) => {
      rejectWorkflow = () => reject(new Error('Private workflow page details'))
    })
    Object.assign(window, {
      releaseProjects: () => releaseProjects(),
      rejectWorkflowPage: () => rejectWorkflow(),
      recoverWorkflowPage: () => {
        retryWorkflow = true
      },
      dinksterLibrary: {
        installations: async () => [{ id: 'studio', name: 'Local studio' }],
        projects: async (installation: string, cursor: string | null) => {
          if (installation !== 'studio') throw new Error('Wrong installation')
          if (cursor !== null && cursor !== 'next-project')
            throw new Error('Wrong project cursor')
          await projects
          return cursor === null
            ? {
                items: [{ id: 'grain', name: 'Film grain tests' }],
                cursor: 'next-project',
              }
            : { items: [{ id: 'empty', name: 'Empty project' }], cursor: null }
        },
        workflows: async (
          installation: string,
          project: string,
          cursor: string | null,
        ) => {
          if (installation !== 'studio') throw new Error('Wrong installation')
          if (project === 'empty') return { items: [], cursor: null }
          if (project !== 'grain') throw new Error('Wrong project')
          if (cursor !== null && cursor !== 'next-workflow')
            throw new Error('Wrong workflow cursor')
          if (cursor === 'next-workflow' && !retryWorkflow) await workflowPage
          return cursor === null
            ? {
                items: [
                  {
                    id: 'portrait',
                    name: 'Portrait workflow',
                    description: 'Saved workflow',
                  },
                ],
                cursor: 'next-workflow',
              }
            : {
                items: [{ id: 'landscape', name: 'Landscape workflow' }],
                cursor: null,
              }
        },
        assets: async (
          installation: string,
          project: string,
          cursor: string | null,
        ) => {
          if (installation !== 'studio') throw new Error('Wrong installation')
          if (project === 'empty') return { items: [], cursor: null }
          if (project !== 'grain') throw new Error('Wrong project')
          if (cursor !== null && cursor !== 'next-file')
            throw new Error('Wrong file cursor')
          return cursor === null
            ? {
                items: [
                  {
                    id: 'image',
                    name: 'Portrait.png',
                    description: 'image/png',
                  },
                ],
                cursor: 'next-file',
              }
            : {
                items: [
                  {
                    id: 'audio',
                    name: 'Soundscape.flac',
                    description: 'audio/flac',
                  },
                ],
                cursor: null,
              }
        },
      },
    })
  })
  const requests: string[] = []
  page.on('request', (request) => requests.push(request.url()))
  await page.goto('/desktop-library.html')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Installations',
  )
  await expect(
    page.getByRole('list', { name: 'Local installations' }),
  ).toContainText('Local studio')
  await page.screenshot({
    path: 'test-results/captures/desktop-library-installations.png',
    fullPage: true,
  })
  await page.getByRole('button', { name: 'View projects', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Local studio',
  )
  const projectList = page.getByRole('list', { name: 'Projects', exact: true })
  await expect(projectList).toHaveCount(0)
  await expect(page.getByText('No projects yet', { exact: true })).toHaveCount(
    0,
  )
  const projectLoading = page
    .getByRole('status')
    .filter({ hasText: 'Loading projects' })
  await expect(projectLoading).toHaveCount(0)
  await page.clock.runFor(200)
  await expect(projectLoading).toBeVisible()
  await page.evaluate(() => {
    const frames: string[] = []
    Object.assign(window, { projectFrames: frames })
    const record = () => {
      const list = document.querySelector('[aria-label="Projects"]')
      if (list) frames.push(list.textContent ?? '')
      requestAnimationFrame(record)
    }
    requestAnimationFrame(record)
    ;(window as unknown as { releaseProjects(): void }).releaseProjects()
  })
  await page.clock.runFor(332)
  await expect(projectList).toContainText('Film grain tests')
  const projectFrames = await page.evaluate(
    () => (window as unknown as { projectFrames: string[] }).projectFrames,
  )
  expect(projectFrames.length).toBeGreaterThan(0)
  expect([...new Set(projectFrames)]).toEqual([await projectList.textContent()])
  await page
    .getByRole('button', { name: 'Show more projects', exact: true })
    .click()
  await expect(
    page.getByRole('list', { name: 'Projects', exact: true }),
  ).toContainText('Empty project')
  await expect(
    page.getByRole('button', { name: 'Show more projects', exact: true }),
  ).toHaveCount(0)
  await page.screenshot({
    path: 'test-results/captures/desktop-library-projects.png',
    fullPage: true,
  })
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Film grain tests' })
    .getByRole('button')
    .click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Film grain tests',
  )
  await expect(
    page.getByRole('button', { name: 'Open project', exact: true }),
  ).toHaveCount(0)
  await expect(
    page.getByRole('list', { name: 'Saved workflows' }),
  ).toContainText('Portrait workflow')
  await expect(
    page.getByRole('list', { name: 'Files', exact: true }),
  ).toContainText('Portrait.png')
  await page
    .getByRole('list', { name: 'Saved workflows' })
    .getByRole('listitem')
    .evaluate((row) => Object.assign(window, { retainedWorkflowRow: row }))
  const firstWorkflow = page
    .getByRole('list', { name: 'Saved workflows' })
    .getByRole('listitem')
    .first()
  const firstWorkflowBounds = await firstWorkflow.boundingBox()
  await page.getByRole('button', { name: 'Show more saved workflows' }).click()
  await page.clock.runFor(1000)
  await expect(
    page.getByRole('list', { name: 'Saved workflows' }),
  ).toContainText('Portrait workflow')
  await expect(
    page.getByRole('status').filter({ hasText: 'Loading saved workflows' }),
  ).toHaveCount(0)
  await page.evaluate(() =>
    (window as unknown as { rejectWorkflowPage(): void }).rejectWorkflowPage(),
  )
  await expect(page.getByRole('alert')).toHaveText(
    'Could not load more workflows Try again',
  )
  expect(await firstWorkflow.boundingBox()).toEqual(firstWorkflowBounds)
  const workflowListBounds = await page
    .getByRole('list', { name: 'Saved workflows' })
    .boundingBox()
  expect(
    (await page.getByRole('alert').boundingBox())!.y,
  ).toBeGreaterThanOrEqual(workflowListBounds!.y + workflowListBounds!.height)
  await expect(
    page.getByRole('button', { name: 'Show more saved workflows' }),
  ).toHaveCount(0)
  await expect(page.getByText('Private workflow page details')).toHaveCount(0)
  await expect(
    page.getByRole('list', { name: 'Saved workflows' }),
  ).toContainText('Portrait workflow')
  await page.evaluate(() =>
    (
      window as unknown as { recoverWorkflowPage(): void }
    ).recoverWorkflowPage(),
  )
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(
    page.getByRole('list', { name: 'Saved workflows' }),
  ).toContainText('Landscape workflow')
  await expect(
    page.getByRole('list', { name: 'Saved workflows' }).getByRole('listitem'),
  ).toHaveCount(2)
  expect(await firstWorkflow.boundingBox()).toEqual(firstWorkflowBounds)
  expect(
    await page
      .getByRole('list', { name: 'Saved workflows' })
      .getByRole('listitem')
      .first()
      .evaluate(
        (row) =>
          row ===
          (window as unknown as { retainedWorkflowRow: Element })
            .retainedWorkflowRow,
      ),
  ).toBe(true)
  await expect(
    page.getByRole('list', { name: 'Files', exact: true }),
  ).not.toContainText('Soundscape.flac')
  await page.getByRole('button', { name: 'Show more files' }).click()
  await expect(
    page.getByRole('list', { name: 'Files', exact: true }),
  ).toContainText('Soundscape.flac')
  await page.screenshot({
    path: 'test-results/captures/desktop-library-assets.png',
    fullPage: true,
  })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await page.screenshot({
    path: 'test-results/captures/desktop-library-assets-narrow.png',
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  await page
    .getByRole('button', { name: 'Show more projects', exact: true })
    .click()
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Empty project' })
    .getByRole('button')
    .click()
  await expect(
    page.getByRole('status').filter({ hasText: /^No workflows yet$/ }),
  ).toBeVisible()
  await expect(
    page.getByRole('status').filter({ hasText: /^No files yet$/ }),
  ).toBeVisible()
  await expect(page.getByText('Portrait.png', { exact: true })).toHaveCount(0)
  await page.screenshot({
    path: 'test-results/captures/desktop-library-empty.png',
    fullPage: true,
  })
  expect(
    requests.every((url) => new URL(url).origin === new URL(baseURL!).origin),
  ).toBe(true)
})

test('software history keeps snapshot identity, compatibility notices and empty/error states separate', async ({
  page,
}) => {
  const now = new Date('2026-12-01T08:45:00Z')
  await page.clock.install({ time: now })
  await page.clock.pauseAt(now)
  await page.addInitScript(() => {
    let mode = 'ready'
    let release: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let releaseWorkflows: () => void
    const workflows = new Promise<void>((resolve) => {
      releaseWorkflows = resolve
    })
    Object.assign(window, {
      releaseHistory: () => release(),
      releaseWorkflows: () => releaseWorkflows(),
      setHistoryMode: (value: string) => {
        mode = value
      },
      dinksterLibrary: {
        installations: async () => [{ id: 'studio', name: 'Selected studio' }],
        projects: async () => ({
          items: [{ id: 'grain', name: 'Film grain tests' }],
          cursor: null,
        }),
        workflows: async () => {
          await workflows
          return { items: [], cursor: null }
        },
        assets: async () => ({ items: [], cursor: null }),
        history: async (installation: string, project: string) => {
          if (installation !== 'studio' || project !== 'grain')
            throw new Error('Wrong selection')
          await gate
          if (mode === 'error')
            throw new Error('private recovery path must not be displayed')
          return {
            installation: { id: 'resolved', name: 'Resolved studio' },
            environment: { id: 'b'.repeat(32), snapshot: '3' },
            entries:
              mode === 'empty'
                ? []
                : [
                    {
                      id: 7,
                      generation: 12,
                      timestamp: '2026-11-22T22:00:00Z',
                      reason: 'rollback',
                      exact: true,
                      snapshot: {
                        engine: { version: '0.2.3', release: 'a'.repeat(64) },
                        base: { id: 'cpu-base', variant: 'cpu' },
                      },
                    },
                    {
                      id: 13,
                      generation: 19,
                      timestamp: '2026-11-22T23:00:00Z',
                      reason: 'import',
                      exact: false,
                      snapshot: {
                        engine: { version: '0.2.1', release: 'older-release' },
                        base: { id: 'other-base', variant: 'cuda' },
                      },
                    },
                  ],
            notices: [
              'Snapshot 12 cannot open the migrated library without library-helper/1.',
            ],
          }
        },
      },
    })
  })
  await page.goto('/desktop-library.html')
  await page.getByRole('button', { name: 'View projects', exact: true }).click()
  await page.getByRole('button', { name: 'View assets', exact: true }).click()
  const history = page.getByRole('region', {
    name: 'Environment software history',
    exact: true,
  })
  const workflowsRegion = page.getByRole('region', {
    name: 'Saved workflows',
    exact: true,
  })
  const filesRegion = page.getByRole('region', {
    name: 'Files',
    exact: true,
  })
  await expect(history).toBeVisible()
  await expect(workflowsRegion).toBeVisible()
  await expect(filesRegion).toBeVisible()
  await expect(
    filesRegion.getByRole('status').filter({ hasText: /^No files yet$/ }),
  ).toBeVisible()
  await expect(
    history.getByRole('status').filter({ hasText: 'Loading software history' }),
  ).toHaveCount(0)
  await expect(
    workflowsRegion
      .getByRole('status')
      .filter({ hasText: 'Loading saved workflows' }),
  ).toHaveCount(0)
  await page.clock.runFor(200)
  await expect(
    history.getByRole('status').filter({ hasText: 'Loading software history' }),
  ).toBeVisible()
  await expect(
    workflowsRegion
      .getByRole('status')
      .filter({ hasText: 'Loading saved workflows' }),
  ).toBeVisible()
  await page.evaluate(() => {
    const frames: string[] = []
    Object.assign(window, { historyFrames: frames })
    const record = () => {
      const region = [...document.querySelectorAll('section')].find(
        (section) =>
          section.querySelector('h2')?.textContent ===
          'Environment software history',
      )
      const answer = region?.querySelector('.dinkster-page-load-answer')
      if (answer) frames.push(answer.textContent ?? '')
      requestAnimationFrame(record)
    }
    requestAnimationFrame(record)
    ;(window as unknown as { releaseHistory(): void }).releaseHistory()
  })
  await page.clock.runFor(300)
  await expect(history).toContainText('Resolved studio: active snapshot 3.')
  await expect(
    workflowsRegion
      .getByRole('status')
      .filter({ hasText: 'Loading saved workflows' }),
  ).toBeVisible()
  await page.evaluate(() =>
    (window as unknown as { releaseWorkflows(): void }).releaseWorkflows(),
  )
  await page.clock.runFor(32)
  await expect(
    workflowsRegion
      .getByRole('status')
      .filter({ hasText: /^No workflows yet$/ }),
  ).toBeVisible()
  await expect(history).toContainText(
    'Snapshot 12 cannot open the migrated library without library-helper/1.',
  )
  const entries = history.getByRole('listitem')
  await expect(entries).toHaveCount(2)
  await expect(entries.nth(0)).toContainText('Snapshot 12')
  await expect(entries.nth(0)).toContainText(
    'History entry 7 - Restore previous. Engine 0.2.3',
  )
  await expect(entries.nth(0)).toContainText(
    'Recorded without software substitutions.',
  )
  await expect(entries.nth(1)).toContainText('Snapshot 19')
  await expect(entries.nth(1)).toContainText(
    'History entry 13 - import. Engine 0.2.1',
  )
  await expect(entries.nth(1)).toContainText(
    'Recorded with software substitutions.',
  )
  const frames = await page.evaluate(
    () => (window as unknown as { historyFrames: string[] }).historyFrames,
  )
  expect(frames.length).toBeGreaterThan(0)
  expect([...new Set(frames)]).toEqual([
    await history.locator('.dinkster-page-load-answer').textContent(),
  ])
  await expect(history.getByRole('button')).toHaveCount(0)
  await page.screenshot({
    path: 'test-results/captures/software-history-wide.png',
    fullPage: true,
  })
  await page.setViewportSize({ width: 900, height: 700 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await page.screenshot({
    path: 'test-results/captures/software-history-narrow.png',
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  await page.evaluate(() =>
    (
      window as unknown as { setHistoryMode: (mode: string) => void }
    ).setHistoryMode('empty'),
  )
  await page.getByRole('button', { name: 'View assets', exact: true }).click()
  await expect(
    history.getByRole('status').filter({ hasText: /^No snapshots yet$/ }),
  ).toBeVisible()
  await expect(history.getByRole('listitem')).toHaveCount(0)
  await page.screenshot({
    path: 'test-results/captures/software-history-empty.png',
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  await page.evaluate(() =>
    (
      window as unknown as { setHistoryMode: (mode: string) => void }
    ).setHistoryMode('error'),
  )
  await page.getByRole('button', { name: 'View assets', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText(
    'Could not load software history',
  )
  await expect(page.getByText('No snapshots yet', { exact: true })).toHaveCount(
    0,
  )
  await expect(
    page.getByText('private recovery path must not be displayed', {
      exact: true,
    }),
  ).toHaveCount(0)
  await page.screenshot({
    path: 'test-results/captures/software-history-error.png',
    fullPage: true,
  })
  await page.evaluate(() =>
    (
      window as unknown as { setHistoryMode(mode: string): void }
    ).setHistoryMode('ready'),
  )
  await history.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(history.getByRole('listitem')).toHaveCount(2)
  await expect(history.getByRole('alert')).toHaveCount(0)
})

for (const scope of ['every-project', 'only-project']) {
  test(`restore review retains ${scope} consent and software alternative`, async ({
    page,
  }) => {
    await page.addInitScript(() => {
      let reviews = 0
      let reads = 0
      const calls: unknown[] = []
      Object.assign(window, {
        restoreCalls: calls,
        dinksterLibrary: {
          installations: async () => [{ id: 'saved-studio', name: 'Studio' }],
          projects: async () => ({
            items: [{ id: 'film', name: 'Film' }],
            cursor: null,
          }),
          workflows: async () => ({ items: [], cursor: null }),
          assets: async () => ({ items: [], cursor: null }),
          history: async () => ({
            installation: { id: 'resolved', name: 'Resolved studio' },
            environment: { id: 'environment', snapshot: String(++reads) },
            entries: [
              {
                id: 7,
                generation: 12,
                timestamp: '2026-11-22T22:00:00Z',
                reason: 'update',
                exact: true,
                snapshot: {
                  engine: { version: '0.2.1', release: 'recorded' },
                  base: { id: 'cpu', variant: 'cpu' },
                },
              },
            ],
            notices: [],
          }),
          reviewRestore: (
            installation: string,
            project: string,
            entry: number,
            scope: string,
          ) => {
            calls.push(['review', installation, project, entry, scope])
            return new Promise((resolve, reject) =>
              Object.assign(window, {
                finishReview: (mode: string) =>
                  mode === 'error'
                    ? reject(new Error('/private/recovery/secret'))
                    : resolve({
                        token: `approval-${++reviews}`,
                        scope,
                        installation: {
                          id: 'resolved',
                          name: 'Resolved studio',
                        },
                        project: { id: 'film', name: 'Film' },
                        entry,
                        projects:
                          scope === 'only-project'
                            ? [{ id: 'film', name: 'Film' }]
                            : [
                                { id: 'film', name: 'Film' },
                                { id: 'poster', name: 'Poster studies' },
                              ],
                        alternatives:
                          mode === 'empty'
                            ? []
                            : [
                                {
                                  snapshot: {
                                    engine: {
                                      version: '0.2.1',
                                      release: 'recorded',
                                    },
                                    base: { id: 'cpu', variant: 'cpu' },
                                  },
                                  changes: [],
                                },
                                {
                                  snapshot: {
                                    engine: {
                                      version: '0.2.2',
                                      release: 'c'.repeat(64),
                                    },
                                    base: {
                                      id: 'cpu-replacement',
                                      variant: 'cpu',
                                    },
                                  },
                                  changes: [
                                    {
                                      field: 'engine',
                                      before: [
                                        'Version 0.2.1',
                                        'Release recorded',
                                      ],
                                      after: [
                                        'Version 0.2.2',
                                        'Release replacement',
                                      ],
                                    },
                                  ],
                                },
                              ],
                        notices: [
                          'This library requires snapshots with library-helper/1.',
                        ],
                        expiresInSeconds: 900,
                      }),
              }),
            )
          },
          applyRestore: (token: string, alternative: number) => {
            calls.push(['apply', token, alternative])
            return new Promise<void>((resolve, reject) =>
              Object.assign(window, {
                finishRestore: (success: boolean) =>
                  success
                    ? resolve()
                    : reject(new Error('/private/recovery/expired-token')),
              }),
            )
          },
        },
      })
    })
    const finishReview = (mode: string) =>
      page.evaluate(
        (mode) =>
          (
            window as unknown as { finishReview: (mode: string) => void }
          ).finishReview(mode),
        mode,
      )
    const finishRestore = (success: boolean) =>
      page.evaluate(
        (success) =>
          (
            window as unknown as { finishRestore: (success: boolean) => void }
          ).finishRestore(success),
        success,
      )
    await page.goto('/desktop-library.html')
    await page
      .getByRole('button', { name: 'View projects', exact: true })
      .click()
    await page.getByRole('button', { name: 'View assets', exact: true }).click()
    await page
      .getByRole('button', { name: 'Review restore', exact: true })
      .click()
    const dialog = page.getByRole('dialog', { name: 'Restore snapshot 12' })
    const scopeChoice = dialog.getByLabel('Who should use this software?')
    const review = dialog.getByRole('button', {
      name: 'Review changes',
      exact: true,
    })
    const apply = dialog.getByRole('button', {
      name: 'Apply restore',
      exact: true,
    })
    await expect(review).toBeDisabled()
    await expect(apply).toHaveCount(0)
    await chooseOption(
      scopeChoice,
      scope === 'every-project' ? 'Every project on it' : 'Only this project',
    )
    await review.click()
    await expect(review).toHaveAttribute('aria-busy', 'true')
    await expect(scopeChoice).toBeDisabled()
    await finishReview('ready')
    await expect(
      dialog.getByRole('list', { name: 'Affected projects' }),
    ).toContainText('Film')
    await expect(
      dialog.getByText('Poster studies', { exact: true }),
    ).toHaveCount(scope === 'every-project' ? 1 : 0)
    await expect(dialog).toContainText(
      'This library requires snapshots with library-helper/1.',
    )
    await expect(dialog).toContainText('History entry 7.')
    await expect(
      dialog.getByRole('list', { name: 'Software substitutions' }),
    ).toHaveText('No software substitutions')
    await chooseOption(
      dialog.getByLabel('Software alternative'),
      'Alternative 2: engine 0.2.2',
    )
    await expect(
      dialog.getByRole('list', { name: 'Software substitutions' }),
    ).toContainText(
      'Recorded: Version 0.2.1; Release recorded. Restore with: Version 0.2.2; Release replacement.',
    )
    await page.setViewportSize({ width: 1280, height: 1200 })
    await page.screenshot({
      path: `test-results/captures/restore-${scope}-review.png`,
      fullPage: true,
    })
    await page.setViewportSize({ width: 390, height: 844 })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    expect(
      await dialog.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true)
    await page.screenshot({
      path: `test-results/captures/restore-${scope}-narrow.png`,
      fullPage: true,
    })
    await apply.scrollIntoViewIfNeeded()
    await expect(apply).toBeInViewport()
    await page.screenshot({
      path: `test-results/captures/restore-${scope}-narrow-apply.png`,
      fullPage: true,
    })
    await apply.click()
    await expect(apply).toHaveAttribute('aria-busy', 'true')
    await page.screenshot({
      path: `test-results/captures/restore-${scope}-applying.png`,
      fullPage: true,
    })
    await expect(
      dialog.getByRole('button', { name: 'Close', exact: true }),
    ).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    await finishRestore(false)
    await expect(dialog.getByRole('alert')).toContainText(
      'Software or the project selection may already have changed.',
    )
    await expect(dialog).not.toContainText('/private/')
    await expect(apply).toHaveCount(0)
    await expect(
      page.getByRole('region', {
        name: 'Environment software history',
        exact: true,
      }),
    ).toContainText('active snapshot 2.')
    await page.screenshot({
      path: `test-results/captures/restore-${scope}-error.png`,
      fullPage: true,
    })
    await review.click()
    await finishReview('empty')
    await expect(dialog).toContainText(
      'No compatible software alternatives are available.',
    )
    await expect(apply).toHaveCount(0)
    await page.screenshot({
      path: `test-results/captures/restore-${scope}-empty.png`,
      fullPage: true,
    })
    await review.click()
    await finishReview('error')
    await expect(dialog.getByRole('alert')).toContainText(
      'The restore could not be reviewed.',
    )
    await expect(dialog).not.toContainText('/private/')
    await review.click()
    await finishReview('ready')
    // Changing scope must invalidate the approval, not merely change the label.
    await chooseOption(
      scopeChoice,
      scope === 'every-project' ? 'Only this project' : 'Every project on it',
    )
    await expect(apply).toHaveCount(0)
    await chooseOption(
      scopeChoice,
      scope === 'every-project' ? 'Every project on it' : 'Only this project',
    )
    await page.clock.install()
    await review.click()
    await finishReview('ready')
    await expect(apply).toBeVisible()
    await page.clock.fastForward(900_001)
    await expect(apply).toHaveCount(0)
    await expect(dialog.getByRole('alert')).toContainText(
      'The restore review expired.',
    )
    await review.click()
    await finishReview('ready')
    await apply.click()
    await finishRestore(true)
    await expect(dialog).toHaveCount(0)
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: 'Software restored and project opened.' }),
    ).toContainText('Software restored and project opened.')
    await expect(
      page.getByRole('region', {
        name: 'Environment software history',
        exact: true,
      }),
    ).toContainText('active snapshot 3.')
    expect(
      await page.evaluate(
        () => (window as unknown as { restoreCalls: unknown[] }).restoreCalls,
      ),
    ).toEqual([
      ['review', 'saved-studio', 'film', 7, scope],
      ['apply', 'approval-1', 1],
      ['review', 'saved-studio', 'film', 7, scope],
      ['review', 'saved-studio', 'film', 7, scope],
      ['review', 'saved-studio', 'film', 7, scope],
      ['review', 'saved-studio', 'film', 7, scope],
      ['review', 'saved-studio', 'film', 7, scope],
      ['apply', 'approval-5', 0],
    ])
    await page
      .getByRole('button', { name: 'Review restore', exact: true })
      .click()
    await chooseOption(
      scopeChoice,
      scope === 'every-project' ? 'Every project on it' : 'Only this project',
    )
    await review.click()
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await page.getByRole('button', { name: 'Projects', exact: true }).click()
    await finishReview('ready')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(
      page.getByRole('list', { name: 'Projects', exact: true }),
    ).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
  })
}

test('leaving software history ignores its late rejection', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      dinksterLibrary: {
        installations: async () => [{ id: 'studio', name: 'Local studio' }],
        projects: async () => ({
          items: [{ id: 'grain', name: 'Film grain tests' }],
          cursor: null,
        }),
        workflows: async () => ({ items: [], cursor: null }),
        assets: async () => ({ items: [], cursor: null }),
        history: async () =>
          new Promise((_resolve, reject) => {
            Object.assign(window, {
              rejectHistory: () => reject(new Error('Late failure')),
            })
          }),
      },
    })
  })
  await page.goto('/desktop-library.html')
  await page.getByRole('button', { name: 'View projects', exact: true }).click()
  await page.getByRole('button', { name: 'View assets', exact: true }).click()
  await expect(
    page.getByRole('status').filter({ hasText: 'Loading software history' }),
  ).toBeVisible()
  await page.screenshot({
    path: 'test-results/captures/software-history-loading.png',
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  await page.evaluate(() =>
    (window as unknown as { rejectHistory: () => void }).rejectHistory(),
  )
  await expect(
    page.getByRole('list', { name: 'Projects', exact: true }),
  ).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(
    page.getByRole('heading', {
      name: 'Environment software history',
      exact: true,
    }),
  ).toHaveCount(0)
})

test('an unreadable library offers a plain load failure, not an empty library or a storage prompt', async ({
  page,
}) => {
  const now = new Date('2026-11-30T12:00:00Z')
  await page.clock.install({ time: now })
  await page.clock.pauseAt(now)
  await page.addInitScript(() => {
    let unreadable = true
    let release: () => void
    let failed = true
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    Object.assign(window, {
      releaseInstallations: () => release(),
      recoverInstallations: () => {
        failed = false
      },
      recoverLibrary: () => {
        unreadable = false
      },
      dinksterLibrary: {
        installations: async () => {
          await gate
          if (failed) throw new Error('private installation details')
          return [{ id: 'studio', name: 'Local studio' }]
        },
        projects: async () => {
          if (unreadable) throw new Error('records.sqlite format 9000')
          return { items: [], cursor: null }
        },
      },
    })
  })
  await page.goto('/desktop-library.html')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Installations',
  )
  await expect(
    page.getByRole('status').filter({ hasText: 'Loading installations' }),
  ).toHaveCount(0)
  await page.clock.runFor(200)
  await expect(
    page.getByRole('status').filter({ hasText: 'Loading installations' }),
  ).toBeVisible()
  await expect(
    page.getByText('No installations yet', { exact: true }),
  ).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'View projects', exact: true }),
  ).toHaveCount(0)
  await page.evaluate(() =>
    (
      window as unknown as { releaseInstallations(): void }
    ).releaseInstallations(),
  )
  await page.clock.runFor(300)
  await expect(page.getByRole('alert')).toHaveText(
    'Could not load installations Try again',
  )
  await expect(page.getByText(/private installation details/)).toHaveCount(0)
  await expect(
    page.getByText('No installations yet', { exact: true }),
  ).toHaveCount(0)
  await page.evaluate(() => {
    const frames: string[] = []
    Object.assign(window, { installationFrames: frames })
    const record = () => {
      const answer = document.querySelector(
        '[aria-label="Local installations"]',
      )
      if (answer) frames.push(answer.textContent ?? '')
      requestAnimationFrame(record)
    }
    requestAnimationFrame(record)
    ;(
      window as unknown as { recoverInstallations(): void }
    ).recoverInstallations()
  })
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await page.clock.runFor(32)
  await expect(
    page.getByRole('list', { name: 'Local installations' }),
  ).toBeVisible()
  const frames = await page.evaluate(
    () =>
      (window as unknown as { installationFrames: string[] })
        .installationFrames,
  )
  expect(frames.length).toBeGreaterThan(0)
  expect([...new Set(frames)]).toEqual(['Local studioView projects'])
  await page.getByRole('button', { name: 'View projects', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'Could not load projects Try again',
  )
  await expect(page.getByText('No projects yet', { exact: true })).toHaveCount(
    0,
  )
  await expect(page.getByText(/records.sqlite|format 9000/)).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.screenshot({
    path: 'test-results/captures/desktop-library-unreadable.png',
    fullPage: true,
  })
  await page.evaluate(() =>
    (window as unknown as { recoverLibrary(): void }).recoverLibrary(),
  )
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(
    page.getByRole('status').filter({ hasText: /^No projects yet$/ }),
  ).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('leaving a slow project list immediately ignores its late failure', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      dinksterLibrary: {
        installations: async () => [{ id: 'studio', name: 'Local studio' }],
        projects: async () =>
          new Promise((_resolve, reject) => {
            Object.assign(window, {
              rejectLibrary: () => reject(new Error('Late failure')),
            })
          }),
      },
    })
  })
  await page.goto('/desktop-library.html')
  await page.getByRole('button', { name: 'View projects', exact: true }).click()
  await expect(
    page.getByRole('status').filter({ hasText: 'Loading projects...' }),
  ).toHaveText('Loading projects...')
  await page.screenshot({
    path: 'test-results/captures/desktop-library-loading.png',
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Installations', exact: true }).click()
  await page.evaluate(() =>
    (window as unknown as { rejectLibrary: () => void }).rejectLibrary(),
  )
  await expect(
    page.getByRole('list', { name: 'Local installations' }),
  ).toBeVisible()
  await expect(page.getByRole('note')).toHaveCount(0)
})

test('open the selected project once, retain failures and allow a successful retry', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const calls: [string, string][] = []
    Object.assign(window, {
      openingCalls: calls,
      dinksterLibrary: {
        installations: async () => [
          { id: 'saved-studio', name: 'Local studio' },
        ],
        projects: async () => ({
          items: [{ id: 'grain', name: 'Film grain tests' }],
          cursor: null,
        }),
        workflows: async () => ({ items: [], cursor: null }),
        assets: async () => ({ items: [], cursor: null }),
        open: (installation: string, project: string) => {
          calls.push([installation, project])
          return new Promise<void>((resolve, reject) =>
            Object.assign(window, {
              finishOpening: (success: boolean) =>
                success
                  ? resolve()
                  : reject(
                      new Error(
                        'The environment changed. Open the project again.',
                      ),
                    ),
            }),
          )
        },
      },
    })
  })
  await page.goto('/desktop-library.html')
  await page.getByRole('button', { name: 'View projects', exact: true }).click()
  await page.getByRole('button', { name: 'View assets', exact: true }).click()
  const open = page.getByRole('button', { name: 'Open project', exact: true })
  await expect(open).toHaveAttribute('data-role', 'neutral')
  await expect(open).toHaveAttribute('data-fill', 'solid')
  await page.screenshot({
    path: 'test-results/captures/desktop-library-open.png',
    fullPage: true,
  })
  await open.click()
  await expect(open).toHaveAttribute('aria-busy', 'true')
  await expect(
    page.getByRole('button', { name: 'Projects', exact: true }),
  ).toBeDisabled()
  await expect(
    page.getByRole('button', { name: 'Installations', exact: true }),
  ).toBeDisabled()
  await open.press('Enter')
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { openingCalls: string[][] }).openingCalls,
      ),
    )
    .toEqual([['saved-studio', 'grain']])
  await page.screenshot({
    path: 'test-results/captures/desktop-library-opening.png',
    fullPage: true,
  })
  const finish = (success: boolean) =>
    page.evaluate(
      (value) =>
        (
          window as unknown as { finishOpening: (value: boolean) => void }
        ).finishOpening(value),
      success,
    )
  await finish(false)
  await expect(page.getByRole('alert')).toHaveText(
    'The environment changed. Open the project again.',
  )
  await expect(open).toBeEnabled()
  await page.screenshot({
    path: 'test-results/captures/desktop-library-open-error.png',
    fullPage: true,
  })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await page.screenshot({
    path: 'test-results/captures/desktop-library-open-error-narrow.png',
    fullPage: true,
  })
  await expect(
    page.getByRole('button', { name: 'Dismiss error', exact: true }),
  ).toBeVisible()
  await open.click()
  await expect(page.getByRole('alert')).toHaveText(
    'The environment changed. Open the project again.',
  )
  await finish(true)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(
    page.getByRole('status').filter({ hasText: /^Project opened\.$/ }),
  ).toHaveText('Project opened.')
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { openingCalls: string[][] }).openingCalls,
      ),
    )
    .toEqual([
      ['saved-studio', 'grain'],
      ['saved-studio', 'grain'],
    ])
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Film grain tests',
  )
  await expect(
    page.getByRole('button', { name: 'Projects', exact: true }),
  ).toBeEnabled()
  await page.screenshot({
    path: 'test-results/captures/desktop-library-open-success-narrow.png',
    fullPage: true,
  })
})
