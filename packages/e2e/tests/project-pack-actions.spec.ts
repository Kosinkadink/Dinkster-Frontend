import { createHash } from 'node:crypto'
import catalog from '../../core/fixtures/dinkster-nodes-comfy.json' with { type: 'json' }
import { expect, nativeTest as test, openRailPanel, waitForWorkspaceReady } from './fixtures.js'

type PackBadgeApp = NonNullable<Window['__dinksterTest']>['app'] & {
  projectNeeds: {
    checkProjectNeeds(backend: unknown): Promise<void>
    projectNeedsReview: { get(): { changes: { pack: string }[] } | undefined, set(value: undefined): void }
  }
}

for (const entry of ['search', 'import', 'import-all', 'import-unknown', 'import-all-unknown', 'browser-import'] as const) {
  for (const scope of entry.endsWith('unknown') ? ['every-project'] as const
    : entry === 'browser-import' ? ['every-project', 'only-project', 'closed-workflow', 'closed-after-apply'] as const
    : entry === 'import' ? ['every-project', 'only-project', 'closed-workflow'] as const : ['every-project', 'only-project'] as const) {
    test(scope === 'closed-workflow' ? `${entry}: closing the last workflow discards its pending pack installation`
      : `${entry} pack action retains ${scope} consent and enables only the current project`, async ({ page }, info) => {
      let activated = false
      let extras: string[] = []
      let revision = 1
      let preparations = 0
      let applications = 0
      let targetSignedIn = entry !== 'browser-import' || scope !== 'only-project'
      let targetAccountReads = 0
      let targetRefusals = 0
      let badgePacks: { pack: string, version: string | null }[] = []
      const all = entry.includes('all')
      const unknown = entry.endsWith('unknown')
      const requested = [{ pack: 'image-tools', version: '1.2.0' }, ...(all ? [{ pack: 'video-tools', version: '2.4.0' }] : [])]
      const enabled = requested.map(({ pack }) => pack)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      let releasePreparation!: () => void
      const preparationHeld = new Promise<void>((resolve) => { releasePreparation = resolve })
      let preparationReturned!: () => void
      const preparationDone = new Promise<void>((resolve) => { preparationReturned = resolve })
      let releaseApplication!: () => void
      const applicationHeld = new Promise<void>((resolve) => { releaseApplication = resolve })
      let applicationReturned!: () => void
      const applicationDone = new Promise<void>((resolve) => { applicationReturned = resolve })
      const source = 'a'.repeat(32)
      const environment = () => activated && scope === 'only-project' ? 'b'.repeat(32) : source
      const project = () => ({ id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Film',
        created: '2026-01-01T00:00:00Z', revision, deleted: false, packs: { extra: extras }, accountProject: null,
        environment: { id: source, lastSnapshot: null, lastRunAt: null } })
      const sibling = { ...project(), id: 'sibling', uid: '7b42c8d9-2f8b-4ce9-9d87-82fc78a31457', name: 'Sibling', packs: { extra: ['image-tools'] },
        environment: { id: source, lastSnapshot: '1', lastRunAt: '2026-01-01T00:00:00Z' } }
      const siblings = scope === 'only-project' ? [sibling, { ...sibling, id: 'other',
        uid: 'e62972ec-9e19-4f76-a945-7397aec66b5e', name: 'Other project' }] : [sibling]
      const wire = { ...catalog.nodes['comfy.EmptyImage'], displayName: 'Catalog Image', pack: 'image-tools', signature: 'image-v1' }
      const body = JSON.stringify({ packName: 'image-tools', version: '1.2.0', schemas: [{ nodeType: 'image.catalog', schemaVersion: 1,
        schemaWireVersion: 2, schemaSignature: 'image-v1', schema: wire }] })
      const videoBody = JSON.stringify({ packName: 'video-tools', version: '2.4.0', schemas: [{ nodeType: 'video.catalog', schemaVersion: 1,
        schemaWireVersion: 2, schemaSignature: 'video-v1', schema: { ...wire, pack: 'video-tools', signature: 'video-v1' } }] })
      if (entry !== 'browser-import') await page.addInitScript(() => {
        Object.assign(window, { dinksterDesktop: { fileCapabilities: async () => ({ nativeFolderChoice: true, reveal: true }) } })
      })
      await page.route('**/supervisor/**', (route) => route.fulfill({ status: 404 }))
      await page.route(/\/api\/(?!library\/retention(?:s\/|-clients(?:\?|$)))/, (route) => route.fulfill({ status: 404 }))
      await page.route('**/api/principals', (route) => route.fulfill({ json: [
        { principalId: 'alice', kind: 'person', categories: {}, self: true },
      ] }))
      await page.route('**/api/library?*', (route) => route.fulfill({ json: { records: [], cursor: null } }))
      await page.routeWebSocket('**/api/events?*', () => {})
      await page.route('**/api/nodes*', (route) => !targetSignedIn && route.request().url().includes('/targets/')
        ? route.fulfill({ status: 401, json: { error: 'target-sign-in-required' } }) : route.fulfill({ json: { ...catalog, epoch: activated ? 2 : 1,
        packs: extras.length > 0 ? { 'image-tools': { displayName: 'Image Tools', version: '1.2.0' } } : {},
        nodes: extras.length > 0 ? { 'image.catalog': wire, ...(all ? { 'video.catalog': { ...wire, pack: 'video-tools' } } : {}) } : {},
      } }))
      await page.route('**/api/environment', (route) => {
        if (!targetSignedIn && route.request().url().includes('/targets/')) {
          targetRefusals++
          return route.fulfill({ status: 401, json: { error: 'target-sign-in-required' } })
        }
        return route.fulfill({ json: { environment: { id: environment(), snapshot: activated ? '2' : '1' },
        ...(route.request().url().includes('/targets/') ? { runDestination: { homeId: 'retained-target', selection: '3', principalId: 'alice', ownerId: 'alice',
          environmentId: 'b'.repeat(32), snapshot: '2' } } : {}),
        } })
      })
      await page.route('**/targets/retained/supervisor/status', (route) => route.fulfill({ json: { protocol: 1, role: 'home', state: 'ready',
        instance: 'candidate-engine', homeId: 'retained-target', selectionEpoch: 3,
        open: { root: '/host/retained-sibling', engine: 'main', installationId: 'b'.repeat(32) } } }))
      await page.route('**/api/projects?*', (route) => route.fulfill({ json: { items: [project(), ...siblings], cursor: null } }))
      await page.route('**/api/projects/default', (route) => {
        if (route.request().method() === 'PATCH') {
          expect(activated).toBe(true)
          expect(targetSignedIn).toBe(true)
          if (scope === 'only-project') expect(new URL(route.request().url()).pathname).toBe('/api/packs/install/targets/retained/api/projects/default')
          expect(route.request().postDataJSON()).toEqual({ revision: 2, patch: { packs: { extra: enabled } } })
          extras = enabled
          revision++
        } else expect(route.request().method()).toBe('GET')
        return route.fulfill({ json: { project: project() } })
      })
      await page.route('**/api/projects/default/needs', (route) => route.fulfill({ json: {
        packs: badgePacks, extra: extras, unknown: [], installed: activated ? requested : [],
      } }))
      await page.route(/\/api\/projects\/(sibling|other)\/needs$/, (route) => route.fulfill({ json: {
        packs: [], extra: ['image-tools'], unknown: unknown ? [{ scope: 'workflow', id: 'unavailable' }] : [], installed: [],
      } }))
      await page.route('/api/packs/install/prepare', async (route) => {
        preparations++
        const reviewedScope = preparations <= (entry === 'search' ? 1 : 2) ? 'every-project' : scope
        expect(route.request().postDataJSON()).toEqual({ packs: entry === 'search' ? requested : requested.map(({ pack }) => ({ pack, version: null })),
          project: 'default', revision: 1, scope: reviewedScope })
        if (scope === 'closed-workflow') await preparationHeld
        return route.fulfill({ json: { preparation: 'retained', state: 'ready',
          progress: { stage: 'retaining-review', completed: 1, total: 1 }, result: {
            scope: reviewedScope,
            confirmation: 'retained-token', plan: { format: 'dinkster.project-pack-plan/1',
              sources: { packs: requested },
              packChanges: requested.map(({ pack }) => ({ pack, kind: 'added', sourceChanged: true, dependenciesChanged: false })) },
            review: 'Install Image Tools 1.2.0', expiresInSeconds: 900,
          } } }).finally(preparationReturned)
      })
      await page.route('/api/packs/install/apply', async (route) => {
        expect(route.request().postDataJSON()).toEqual({ preparation: 'retained', confirmation: 'retained-token',
          scope: scope === 'only-project' ? 'only-project' : 'every-project' })
        applications++
        if (scope === 'closed-after-apply') await applicationHeld
        activated = true
        revision = 2
        return route.fulfill({ json: { preparation: 'retained', state: 'applied', progress: null, result: {
          current: 2, status: 'applied', plan: [], engines: [],
          ...(scope === 'only-project' ? { destination: '/host/retained-sibling', preferredEnvironmentId: environment(),
            environment: { id: environment(), snapshot: '2' }, project: project() } : {}),
        } } }).finally(applicationReturned)
      })
      await page.route('/api/packs/install/preparation/cancel', (route) => route.fulfill({ json: {
        preparation: 'retained', state: 'cancelled', progress: null,
      } }))
      await page.route('/api/packs/install/preparation/reconnect', (route) => {
        expect(activated).toBe(true)
        expect(route.request().postDataJSON()).toEqual({ preparation: 'retained' })
        return route.fulfill({ json: { preparation: 'retained', state: 'applied', reconnect: { state: 'available',
          basePath: '/api/packs/install/targets/retained', project: 'default', installationId: 'b'.repeat(32), engine: 'main', instance: 'candidate-engine', authentication: 'target-required' } } })
      })
      if (entry === 'browser-import' && scope === 'only-project') {
        const targetAccount = () => ({ available: true, canStartSignIn: true, signInUnavailableReason: null, signedIn: targetSignedIn,
          profile: targetSignedIn ? { displayName: 'Film editor', email: null } : null, signIn: { state: 'idle' } })
        await page.route('/api/account', (route) => route.fulfill({ json: { ...targetAccount(), signedIn: true,
          profile: { displayName: 'Source editor', email: null } } }))
        await page.route('/api/packs/install/targets/retained/api/account', (route) => {
          targetAccountReads++
          return route.fulfill({ json: targetAccount() })
        })
        await page.route('/api/packs/install/targets/retained/api/account/sign-in', (route) => {
          expect(route.request().method()).toBe('POST')
          targetSignedIn = true
          return route.fulfill({ json: { ...targetAccount(), authorizationUrl: 'http://account.test/sign-in' } })
        })
      }
      await page.route('https://registry.dinkster.org/static/**', (route) => route.fulfill({
        contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' },
        body: route.request().url().endsWith('index.json') ? JSON.stringify({ schemaVersion: 1, items: [{
          name: 'image-tools', publisher: 'dinkster', version: '1.2.0', displayName: 'Image Tools', platforms: ['linux'],
          url: 'packs/image-tools/1.2.0/schemas.json', digest: `sha256:${createHash('sha256').update(body).digest('hex')}`,
        }, ...(all ? [{ name: 'video-tools', publisher: 'dinkster', version: '2.4.0', displayName: 'Video Tools', platforms: ['linux'],
          url: 'packs/video-tools/2.4.0/schemas.json', digest: `sha256:${createHash('sha256').update(videoBody).digest('hex')}` }] : [])] })
          : route.request().url().includes('/video-tools/') ? videoBody : body,
      }))
      await page.goto('/?dinksterProject=default')
      await waitForWorkspaceReady(page)
      await expect.poll(() => page.evaluate(() => window.__dinksterTest?.app.backends.get()[0]?.connection.status.get())).toBe('connected')
      await expect(page.locator('.shell')).toHaveAttribute('aria-busy', 'false')
      if (entry === 'search') {
        await page.getByTestId('topbar-search').click()
        await page.getByTestId('universal-search-input').fill('@ Catalog Image')
        await page.locator('[data-group="core.nodes"] [role="option"]').first().click()
        const preview = page.locator('[data-modal="node-install"]')
        await expect(preview).toBeVisible()
        await page.screenshot({ path: info.outputPath('before-project-review.png') })
        await preview.getByRole('button', { name: 'Review installation', exact: true }).click()
        await expect(preview).toHaveCount(0)
      } else {
        await page.evaluate(async ({ all }) => {
          const app = window.__dinksterTest!.app
          await app.openDocument({ format: 'dinkster-workflow', formatVersion: 1, lineage: 'saved-import', root: 'g0',
            ext: { 'importer.comfyWorkflow': { nodes: [{ id: 1, type: 'LegacyImage', pos: [0, 0] }], links: [] } },
            graphs: { g0: { id: 'g0', name: 'Root', nodes: { n0: { id: 'n0', type: 'image.catalog', values: {},
              ext: { 'importer.comfyTranslation': { pack: 'image-tools', version: '1.2.0', sourceClass: 'LegacyImage' } } },
              ...(all ? { n1: { id: 'n1', type: 'video.catalog', values: {},
                ext: { 'importer.comfyTranslation': { pack: 'video-tools', version: '2.4.0', sourceClass: 'LegacyVideo' } } },
                n2: { id: 'n2', type: 'image.catalog', values: {},
                  ext: { 'importer.comfyTranslation': { pack: 'image-tools', version: '99.0-unavailable', sourceClass: 'LegacyImage' } } },
              } : {}),
            },
            links: {}, nets: {}, reroutes: {}, nextOrdinal: all ? 3 : 1 } }, view: { graphs: {} },
          }, 'Saved import')
        }, { all })
        await openRailPanel(page, 'Problems')
        const report = page.getByTestId('problems-panel').locator('[data-group="packs"]')
        await expect(report).toContainText('image-tools')
        await expect(report).not.toContainText('g0/n0')
        if (entry === 'browser-import' && scope === 'every-project') {
          await page.evaluate(async () => {
            const app = window.__dinksterTest!.app as PackBadgeApp
            await app.projectNeeds.checkProjectNeeds(app.backendForTab(app.activeTab()!))
            app.problems.report(app.activeTab()!.id, [
              { severity: 'warning', origin: 'validation', code: 'project.needs', message: 'The source backend still needs image-tools.', data: { backendId: 'source-backend' } },
              { severity: 'warning', origin: 'runtime', code: 'badge.unrelated', message: 'An unrelated warning still needs attention.' },
            ])
          })
          await expect.poll(() => page.evaluate(() => (window.__dinksterTest!.app as PackBadgeApp).projectNeeds.projectNeedsReview.get()?.changes.map(({ pack }) => pack))).toEqual(['image-tools'])
          await page.getByTestId('problems-panel').locator('[data-group="run"] summary').click()
          await expect(page.getByTestId('problems-panel').getByText('An unrelated warning still needs attention.')).toBeVisible()
          await page.screenshot({ path: info.outputPath('overlapping-pack-badge.png') })
          await expect.soft(page.getByTestId('status-problems')).toHaveText('3 problems')
          badgePacks = [{ pack: 'video-tools', version: '2.4.0' }]
          await page.evaluate(async () => {
            const app = window.__dinksterTest!.app as PackBadgeApp
            await app.projectNeeds.checkProjectNeeds(app.backendForTab(app.activeTab()!))
          })
          await expect(report.locator('[data-key="pack:video-tools"]')).toBeVisible()
          await expect(page.getByTestId('status-problems')).toHaveText('4 problems')
          await expect(page.getByTestId('problems-panel')).toContainText('An unrelated warning still needs attention.')
          await page.screenshot({ path: info.outputPath('distinct-pack-badge.png') })
          await page.evaluate(() => {
            const app = window.__dinksterTest!.app as PackBadgeApp
            app.projectNeeds.projectNeedsReview.set(undefined)
          })
          await expect(page.getByTestId('status-problems')).toHaveText('4 problems')
          badgePacks = []
          await page.evaluate(async () => {
            const app = window.__dinksterTest!.app as PackBadgeApp
            app.problems.clear(app.activeTab()!.id)
            await app.projectNeeds.checkProjectNeeds(app.backendForTab(app.activeTab()!))
          })
        }
        if (entry !== 'browser-import') {
          await expect(report.getByRole('button', { name: 'Install all', exact: true })).toHaveCount(all ? 1 : 0)
          await report.locator('summary').click()
          await expect(report.locator('details')).not.toHaveAttribute('open')
          await expect(report.getByRole('button', { name: 'Install all', exact: true })).toHaveCount(0)
          for (const width of [400, 300]) {
            await page.evaluate((width) => window.__dinksterTest!.app.shell.rightWidth.set(width), width)
            await expect(page.locator('aside.rail')).toHaveCSS('width', `${width}px`)
            await page.getByTestId('problems-panel').screenshot({ path: info.outputPath(`folded-panel-${width}.png`) })
          }
          await report.locator('summary').click()
          await expect(report.locator('details')).toHaveAttribute('open')
        }
        await page.screenshot({ path: info.outputPath('before-project-review.png') })
        await report.getByRole('button', { name: all ? 'Install all' : 'Install', exact: true }).click()
      }
      const needs = page.getByTestId('problems-panel').locator('[data-group="packs"]')
      await expect(needs).toBeVisible()
      if (scope === 'closed-workflow') {
        await expect.poll(() => preparations).toBe(1)
        await page.evaluate(() => {
          const app = window.__dinksterTest!.app
          for (const tab of [...app.tabs.get()]) app.closeTab(tab.id)
        })
        releasePreparation()
        await preparationDone
        await expect(needs).toHaveCount(0)
        await expect(page.getByTestId('problems-panel')).not.toContainText('Preparing installation review')
        expect(errors).toEqual([])
        expect(applications).toBe(0)
        expect(extras).toEqual([])
        return
      }
      await expect(page.getByTestId('problems-panel')).not.toContainText('The action could not be completed.')
      expect(applications).toBe(0)
      if (entry === 'search') await needs.getByRole('button', { name: 'Install', exact: true }).click()
      await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.backends.get()[0]!.registry.get()?.schemas.has('image.catalog') === false)).toBe(true)
      await expect(needs.getByRole('combobox')).toHaveCount(0)
      await expect(page.getByTestId('project-needs')).toHaveCount(0)
      const subject = all ? 'both packs' : 'image-tools'
      await expect(needs).toContainText(unknown
        ? `Installing ${subject} changes this project's environment. Other projects may use the same environment.`
        : scope === 'only-project' ? `Installing ${subject} changes the environment that Other project, Sibling also use.`
        : `Installing ${subject} changes the environment that Sibling also uses.`)
      await page.screenshot({ path: info.outputPath('retained-project-review.png') })
      if (entry !== 'search') {
        if (all) {
          await expect(needs.locator('[data-key="pack:image-tools"]')).toContainText('2 nodes need it')
          await expect(needs.locator('[data-key="pack:video-tools"]')).toContainText('1 node needs it')
        }
        await page.evaluate(() => window.__dinksterTest!.app.shell.rightWidth.set(400))
        await expect(page.locator('aside.rail')).toHaveCSS('width', '400px')
        await page.getByTestId('problems-panel').screenshot({ path: info.outputPath('pressed-panel.png') })
        await page.evaluate(() => window.__dinksterTest!.app.shell.rightWidth.set(300))
        await expect(page.locator('aside.rail')).toHaveCSS('width', '300px')
        await page.getByTestId('problems-panel').screenshot({ path: info.outputPath('pressed-panel-300.png') })
        const pressed = needs.getByRole('button', { name: all ? 'Install all' : 'Install', exact: true })
        const sourceButton = needs.locator('button[aria-pressed="true"]')
        await expect(sourceButton).toHaveCount(1)
        await sourceButton.hover()
        await expect(sourceButton).not.toHaveCSS('color', await sourceButton.evaluate((button) => getComputedStyle(button).backgroundColor))
        await sourceButton.click()
        await expect(needs.locator('.dinkster-problem-choice')).toHaveCount(0)
        expect(applications).toBe(0)
        await pressed.click()
        await expect(needs.locator('.dinkster-problem-choice')).toBeVisible()
        await expect(needs.locator('.dinkster-problem-choice')).toContainText('Install separately gives this project its own engine and leaves other projects unchanged.')
        await page.screenshot({ path: info.outputPath('pressed-explanation-300.png') })
      }
      const choice = needs.locator('.dinkster-problem-choice')
      await expect(choice.getByRole('button', { name: 'Install', exact: true })).toBeEnabled()
      await expect(choice.getByRole('button', { name: 'Install separately', exact: true })).toBeEnabled()
      const sourceTabs = await page.evaluate(() => {
        const app = window.__dinksterTest!.app
        return app.tabs.get().filter((tab) => tab !== app.activeTab()).map((tab) => ({
          id: tab.id, backend: app.backendForTab(tab).id, document: JSON.stringify(tab.store.doc),
        }))
      })
      await choice.getByRole('button', { name: scope === 'only-project' ? 'Install separately' : 'Install', exact: true }).click()
      if (entry === 'browser-import' && scope === 'only-project') {
        const panel = page.getByTestId('problems-panel')
        await expect(panel).toContainText('Software is installed, but reconnect did not finish.')
        await expect(panel.getByRole('button', { name: 'Retry reconnect', exact: true })).toBeEnabled()
        await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
        await expect.poll(() => targetAccountReads).toBeGreaterThan(0)
        expect(targetRefusals).toBeGreaterThan(0)
        expect(targetSignedIn).toBe(false)
        expect(extras).toEqual([])
        await page.screenshot({ path: info.outputPath('installed-target-sign-in.png') })
        await page.getByRole('button', { name: 'Sign in', exact: true }).click()
        await expect.poll(() => targetSignedIn).toBe(true)
        await panel.getByRole('button', { name: 'Retry reconnect', exact: true }).click()
        expect(await page.evaluate(() => {
          const app = window.__dinksterTest!.app
          return app.tabs.get().filter((tab) => tab !== app.activeTab()).map((tab) => ({
            id: tab.id, backend: app.backendForTab(tab).id, document: JSON.stringify(tab.store.doc),
          }))
        })).toEqual(sourceTabs)
      }
      if (scope === 'closed-after-apply') {
        await expect.poll(() => applications).toBe(1)
        await page.evaluate(() => {
          const app = window.__dinksterTest!.app
          for (const tab of [...app.tabs.get()]) app.closeTab(tab.id)
        })
        releaseApplication()
        await applicationDone
        await expect.poll(() => page.evaluate(() => {
          const app = window.__dinksterTest!.app as unknown as {
            projectNeeds: { projectPackInstallations: ReadonlyMap<unknown, unknown> }
          }
          return app.projectNeeds.projectPackInstallations.size
        })).toBe(0)
        expect(activated).toBe(true)
        expect(applications).toBe(1)
        expect(extras).toEqual([])
        expect(errors).toEqual([])
        return
      }
      await expect.poll(() => extras).toEqual(enabled)
      await expect(needs).toHaveCount(0)
      expect(preparations).toBe((scope === 'only-project' ? 2 : 1) + (entry === 'search' ? 0 : 1))
      expect(applications).toBe(1)
      expect(extras).toEqual(enabled)
      expect(sibling.packs.extra).toEqual(['image-tools'])
      expect(sibling.revision).toBe(1)
      await expect.poll(() => page.evaluate(() => {
        const app = window.__dinksterTest!.app
        return app.backendForTab(app.activeTab()!).registry.get()?.schemas.has('image.catalog')
      })).toBe(true)
      const facts = await page.evaluate(() => {
        const app = window.__dinksterTest!.app
        return { nodes: Object.values(app.activeTab()!.store.doc.graphs).flatMap((graph) => Object.values(graph.nodes)).map((node) => node.type),
          executions: app.store.executions.get().size }
      })
      expect(facts.nodes).toEqual(entry === 'search' ? [] : all ? ['image.catalog', 'video.catalog', 'image.catalog'] : ['image.catalog'])
      expect(facts.executions).toBe(0)
      expect(errors).toEqual([])
      await page.screenshot({ path: info.outputPath('project-only-enabled.png') })
    })
  }
}
