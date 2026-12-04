import { expect, test } from '../visual.js'
import { evidencePath } from './evidence-output.js'

test('library pause wait notices keep existing content in place, surface bounded and disconnected-write errors, and resume automatically', async ({ page }) => {
  const root = '/installs/Nightly'
  const projects = [
    {
      id: 'bookshop', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd71', name: 'Bookshop diorama',
      created: '2026-01-01T00:00:00Z', revision: 1, deleted: false,
      filesFolder: '/projects/Bookshop diorama', packs: { extra: [] }, environment: null, accountProject: null,
    },
    {
      id: 'lanterns', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Mountain lanterns',
      created: '2026-01-02T00:00:00Z', revision: 1, deleted: false,
      filesFolder: '/projects/Mountain lanterns', packs: { extra: [] }, environment: null, accountProject: null,
    },
  ]
  let status: Record<string, unknown> = { protocol: 1, role: 'home', state: 'stopped', installations: 1 }
  let delayProjectsRead: Promise<void> | undefined
  let libraryPostCalls = 0

  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.route('**/supervisor/**', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/supervisor/status') return route.fulfill({ json: status })
    if (url.pathname === '/supervisor/installations') {
      return route.fulfill({ json: { installations: [{ root, name: 'Nightly', frontend: { wire: 2, selected: null, available: true } }] } })
    }
    if (url.pathname === '/supervisor/engine') {
      const target = JSON.parse(route.request().postData() ?? '{}') as { root: string; engine: string }
      status = { ...status, open: target }
      return route.fulfill({ json: status })
    }
    if (/^\/supervisor\/projects\/[^/]+\/installation$/.test(url.pathname)) {
      return route.fulfill({ json: { root } })
    }
    if (url.pathname.endsWith('/usage')) return route.fulfill({ json: { projects: 2 } })
    if (url.pathname.endsWith('/space')) return route.fulfill({ json: { space: { allocatedBytes: 1024 * 1024 * 640 } } })
    return route.fulfill({ json: { activeJob: null } })
  })
  await page.route('**/api/**', async (route) => {
    const reqUrl = new URL(route.request().url())
    const path = reqUrl.pathname
    const method = route.request().method()
    if (path === '/api/projects') {
      if (delayProjectsRead) await delayProjectsRead
      return route.fulfill({ json: { items: projects, cursor: null } })
    }
    const matched = projects.find((entry) => path === `/api/projects/${entry.id}`)
    if (matched) return route.fulfill({ json: { project: matched } })
    if (/^\/api\/projects\/[^/]+\/needs$/.test(path)) return route.fulfill({ json: { packs: [], extra: [], unknown: [] } })
    if (/^\/api\/projects\/[^/]+\/outputs$/.test(path)) return route.fulfill({ json: { assets: [], cursor: null } })
    if (/^\/api\/projects\/[^/]+\/usage$/.test(path)) return route.fulfill({ json: { outputs: 4, bytes: 12_582_912 } })
    if (/^\/api\/projects\/[^/]+\/opened$/.test(path)) return route.fulfill({ json: {} })
    if (path === '/api/principals') return route.fulfill({ json: [{ principalId: 'local', kind: 'person', categories: {}, self: true }] })
    if (path === '/api/nodes') {
      return route.fulfill({
        json: {
          schemaVersion: 1,
          epoch: 1,
          dinkster: { version: '0.0.19', schemaWire: 2 },
          nodes: {
            CheckpointLoaderSimple: {
              name: 'CheckpointLoaderSimple', displayName: 'Load Checkpoint', category: 'loaders',
              inputs: { required: { ckpt_name: ['STRING', { default: 'sdxl_base_1.0.safetensors' }] } },
              outputs: [{ name: 'MODEL', type: 'MODEL' }, { name: 'CLIP', type: 'CLIP' }, { name: 'VAE', type: 'VAE' }],
            },
            CLIPTextEncode: {
              name: 'CLIPTextEncode', displayName: 'CLIP Text Encode', category: 'conditioning',
              inputs: { required: { text: ['STRING', { multiline: true, default: 'warm lantern light in a wooden bookshop' }], clip: ['CLIP'] } },
              outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING' }],
            },
          },
        },
      })
    }
    if (path === '/api/assets/availability') return route.fulfill({ json: { statuses: [] } })
    if (path === '/api/assets' && method === 'POST') {
      return route.fulfill({ json: { digest: 'blake3:' + 'a'.repeat(64), size: 256 } })
    }
    if (path === '/api/library' && method === 'POST') {
      libraryPostCalls += 1
      return route.fulfill({
        status: 503,
        json: {
          error: 'Lost the library connection. Your last change may have saved; check it before trying again.',
          code: 'disconnected',
          message: 'Lost the library connection. Your last change may have saved; check it before trying again.',
        },
      })
    }
    if (path === '/api/mounts') return route.fulfill({ json: { mounts: [], mountChangesAllowed: true } })
    if (path === '/api/library') return route.fulfill({ json: { records: [] } })
    return route.fulfill({ json: {} })
  })
  await page.route('**/memory/**', (route) => route.fulfill({ json: {} }))
  await page.routeWebSocket('**/api/events?*', () => {})

  // 1. Projects page: menu interaction check + opening during library upgrade wait (zero layout shift).
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.getByRole('heading', { name: 'Bookshop diorama', exact: true })).toBeVisible()
  const detailPanel = page.locator('.dinkster-projects-detail')
  const detailBefore = await detailPanel.boundingBox()

  const projectMenu = page.locator('.dinkster-project-header').getByRole('button', { name: 'Project actions' })
  await projectMenu.click()
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)

  status = {
    protocol: 1, role: 'home', state: 'starting', installations: 1,
    detail: 'Updating library...', libraryPause: 'updating', open: { root, engine: 'main' },
  }
  await page.getByTestId('projects-open').click()
  await expect(page.getByTestId('library-pause-status')).toHaveText('Updating library... Your project opens when it finishes.')
  await expect(page.locator('[role="option"][aria-selected="true"]')).toContainText('Updating library... Your project opens when it finishes.')
  expect(await detailPanel.boundingBox()).toEqual(detailBefore)
  await page.screenshot({ path: evidencePath('issue-2057', 'upgrade-wait-projects.png') })

  // 2. Upgrade finishes -> pending open continues once automatically into the editor; draw workflow + unsent edit.
  status = { protocol: 1, role: 'home', state: 'ready', installations: 1, open: { root, engine: 'main' } }
  await expect(page.getByTestId('app-shell')).toHaveAttribute('data-view', 'editor', { timeout: 7000 })
  const canvasStage = page.locator('.canvas-stage').first()
  await expect(canvasStage).toBeVisible()
  await expect(page.getByTestId('queue-button')).toBeVisible({ timeout: 7000 })
  const editedNodeId = await page.evaluate(async () => {
    const testBridge = window.__dinksterTest!
    const doc = testBridge.syntheticWorkflow({ chains: 1, chainLength: 3, reroutes: false })
    await (testBridge.app as unknown as { openDocument: (d: unknown, t: string) => Promise<void> }).openDocument(doc, 'Bookshop lighting draft')
    const active = testBridge.app.activeTab()!
    const rootGraphId = active.store.doc.root
    const firstId = Object.keys(active.store.doc.graphs[rootGraphId]!.nodes)[0]!
    active.store.dispatch({ command: 'node.setTitle', params: { graphId: rootGraphId, nodeId: firstId, title: 'Warm lantern key light (unsaved)' } })
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return firstId
  })
  await expect(page.locator('[role="tab"]', { hasText: 'Bookshop lighting draft' })).toBeVisible()
  await page.evaluate(() => (window.__dinksterTest!.app as unknown as { commands: { get: (id: string) => { run: () => void } | undefined } }).commands.get('view.fit')?.run())
  await page.waitForTimeout(150)
  const readyCanvasBounds = await canvasStage.boundingBox()
  await page.screenshot({ path: evidencePath('issue-2057', 'resumed-editor.png') })

  // 3. Library move wait on retained editor: graph, tab, and unsent edit stay put with zero layout shift.
  status = {
    protocol: 1, role: 'home', state: 'ready', installations: 1,
    libraryPause: 'moving', open: { root, engine: 'main' },
  }
  await expect(page.getByTestId('library-pause-status')).toHaveText('Moving library... Actions continue when it finishes.', { timeout: 5000 })
  await expect(page.getByTestId('engine-run-control')).toContainText('Moving library...')
  expect(await canvasStage.boundingBox()).toEqual(readyCanvasBounds)
  expect(await page.evaluate((nodeId) => {
    const active = window.__dinksterTest!.app.activeTab()!
    return active.store.doc.graphs[active.store.doc.root]!.nodes[nodeId]!.title
  }, editedNodeId)).toBe('Warm lantern key light (unsaved)')
  await page.screenshot({ path: evidencePath('issue-2057', 'move-wait-retained-editor.png') })

  // 4. Resume from move + mid-write connection loss banner on retained editor (no replay, dismissible with X).
  status = { protocol: 1, role: 'home', state: 'ready', installations: 1, open: { root, engine: 'main' } }
  await expect(page.getByTestId('library-pause-status')).toHaveCount(0, { timeout: 5000 })
  expect(await canvasStage.boundingBox()).toEqual(readyCanvasBounds)
  await page.evaluate(async () => {
    const app = window.__dinksterTest!.app as unknown as { activeTab: () => { id: string }; saveWorkflow: (id: string) => Promise<boolean> }
    await app.saveWorkflow(app.activeTab().id)
  })
  expect(libraryPostCalls).toBe(1)
  const writeBanner = page.getByTestId('library-error-banner')
  await expect(writeBanner).toContainText('Lost the library connection. Your last change may have saved; check it before trying again.')
  await page.screenshot({ path: evidencePath('issue-2057', 'write-lost-retained-editor.png') })
  await writeBanner.getByRole('button', { name: 'Dismiss error' }).click()
  await expect(writeBanner).toHaveCount(0)

  // 5. Refreshing Projects page during upgrade -> resumed refreshed page -> bounded admission error banner.
  let releaseProjects!: () => void
  delayProjectsRead = new Promise<void>((resolve) => { releaseProjects = resolve })
  status = { protocol: 1, role: 'home', state: 'starting', installations: 1, detail: 'Updating library...', libraryPause: 'updating' }
  await page.goto('/')
  await expect(page.getByTestId('projects-page')).toBeVisible()
  await expect(page.getByTestId('library-pause-status')).toHaveText('Updating library... Your project opens when it finishes.')
  await expect(page.getByTestId('setup-form')).toHaveCount(0)
  status = { protocol: 1, role: 'home', state: 'ready', installations: 1, open: { root, engine: 'main' } }
  delayProjectsRead = undefined
  releaseProjects()
  await expect(page.getByRole('heading', { name: 'Bookshop diorama', exact: true })).toBeVisible()
  await expect(page.getByTestId('library-pause-status')).toHaveCount(0, { timeout: 5000 })
  await expect(page.getByTestId('projects-engine-status')).toHaveText('Nightly is ready', { timeout: 5000 })
  await page.screenshot({ path: evidencePath('issue-2057', 'resumed-refreshed-projects.png') })

  // Bounded 30s admission exhaustion shows dismissible top-of-content error banner and retains selected project.
  await page.getByRole('option', { name: /Mountain lanterns/ }).click()
  status = { protocol: 1, role: 'home', state: 'starting', installations: 1, libraryPause: 'updating' }
  await page.getByTestId('projects-open').click()
  await expect(page.getByTestId('library-pause-status')).toHaveText('Updating library... Your project opens when it finishes.')
  status = {
    protocol: 1, role: 'home', state: 'failed', installations: 1,
    detail: 'Library update did not start: it is still in use. Nothing was changed.',
  }
  await expect(page.locator('.projects-page-body > .dinkster-message[role="alert"]')).toContainText(
    'Library update did not start: it is still in use. Nothing was changed.',
  )
  await expect(page.getByTestId('projects-open')).toHaveText('Try again')
  await page.screenshot({ path: evidencePath('issue-2057', 'bounded-error-projects.png') })
})
