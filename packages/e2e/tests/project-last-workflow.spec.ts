import { expect, test, type Page } from '../visual.js'
import type { WorkflowDocument } from '@dinkster/core'

const projects = ['bookshop', 'mountains'].map((id, index) => ({
  id, name: index === 0 ? 'Bookshop diorama' : 'Mountain lanterns',
  created: '2026-01-01T00:00:00Z', revision: 1, deleted: false,
}))

function document(lineage: string, name: string) {
  return {
    format: 'dinkster-workflow', formatVersion: 1, lineage, root: 'g0',
    meta: { description: name },
    graphs: { g0: { id: 'g0', name, nodes: {}, links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } },
    view: { graphs: { g0: { nodes: {} } } },
  }
}

async function openProject(page: Page, name: string) {
  await page.getByRole('option').filter({ hasText: name }).click()
  await page.getByTestId('projects-open').click()
  await expect(page.getByTestId('app-shell')).toHaveAttribute('data-view', 'editor')
  await expect(page.locator('.dinkster-project-name')).toHaveText(name)
  await expect(page.getByTestId('graph-canvas')).toBeVisible()
  await expect(page.getByTestId('app-shell-page')).toHaveCount(0)
}

async function home(page: Page) {
  await page.locator('.dinkster-project-name').click()
  await page.getByRole('menuitem', { name: 'All projects', exact: true }).click()
  await expect(page.getByTestId('projects-page')).toBeVisible()
}

test('Projects Open restores only this person and project selection without losing unsaved work', async ({ page }, testInfo) => {
  let person = 'alice'
  let availability: 'saved' | 'deleted' | 'moved' = 'saved'
  await page.routeWebSocket('**/api/events?*', () => {})
  await page.route('**/supervisor/**', route => {
    const path = new URL(route.request().url()).pathname
    return route.fulfill({ json: path.endsWith('/installations')
      ? { installations: [{ root: '/installs/test', frontend: { wire: 2, selected: null, available: true } }] }
      : path.includes('/setup') ? { activeJob: null }
        : { protocol: 1, role: 'home', state: 'ready', installations: 1, open: { root: '/installs/test', engine: 'main' } } })
  })
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/principals') return route.fulfill({ json: [{ principalId: person, kind: 'person', categories: {}, self: true }] })
    if (path === '/api/projects') return route.fulfill({ json: { items: projects, cursor: null } })
    const project = projects.find(candidate => path === `/api/projects/${candidate.id}`)
    if (project) return route.fulfill({ json: { project } })
    if (path === '/api/nodes') return route.fulfill({ json: {
      schemaVersion: 1, epoch: 1, dinkster: { version: 'project-opening-test', schemaWire: 2 }, nodes: {},
    } })
    if (path === '/api/library/chosen') return availability === 'deleted'
      ? route.fulfill({ status: 404 })
      : route.fulfill({ json: {
        id: 'chosen', scope: 'local', name: 'Selected saved workflow', digest: 'chosen-asset',
        mediaType: 'application/x-dinkster-workflow+json', labels: [], created: 1, modified: 1, revision: 1,
        project: availability === 'moved' ? 'mountains' : 'bookshop',
      } })
    if (path === '/api/assets/chosen-asset') return route.fulfill({ json: document('chosen-document', 'Saved contents') })
    return route.fulfill({ status: 404, json: { error: 'not-found' } })
  })
  await page.goto('/')
  await expect(page.getByTestId('projects-page')).toBeVisible()
  await page.evaluate(({ selected, background }) => {
    const prefix = 'dinkster.person.alice.p.bookshop.'
    localStorage.setItem(`${prefix}openTabs`, JSON.stringify({
      v: 1, active: selected.lineage,
      tabs: [
        { title: 'Old clean background', doc: background, unsaved: false, library: { recordId: 'background', revision: 3, baseUrl: '' } },
        { title: 'Old clean selected', doc: selected, unsaved: false, library: { recordId: 'chosen', revision: 1, baseUrl: '' } },
      ],
    }))
  }, { selected: document('chosen-document', 'Old selected contents'), background: document('background', 'Background contents') })

  await openProject(page, projects[0]!.name)
  await expect(page.locator('.tab')).toHaveCount(1)
  await expect(page.locator('.tab.active')).toContainText('Selected saved workflow')
  await expect.poll(() => page.evaluate(() => (window.__dinksterTest!.app.activeTab()!.store.doc as unknown as WorkflowDocument).meta?.description)).toBe('Saved contents')
  expect(await page.evaluate(() => 'status' in window.__dinksterTest!.app.activeTab()!.store)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('selected-saved.png') })

  await home(page)
  await openProject(page, projects[0]!.name)
  await expect(page.locator('.tab.active')).toContainText('Selected saved workflow')
  await home(page)
  await openProject(page, projects[1]!.name)
  await expect(page.locator('.tab')).toHaveCount(1)
  await expect(page.locator('.tab.active')).toContainText('Untitled')
  await page.screenshot({ path: testInfo.outputPath('blank-no-choice.png') })
  await home(page)
  person = 'bob'
  await openProject(page, projects[0]!.name)
  await expect(page.locator('.tab')).toHaveCount(1)
  await expect(page.locator('.tab.active')).toContainText('Untitled')
  await home(page)
  person = 'alice'
  await openProject(page, projects[0]!.name)
  await expect(page.locator('.tab.active')).toContainText('Selected saved workflow')
  await home(page)

  for (const missing of ['deleted', 'moved'] as const) {
    availability = missing
    await page.goto('/')
    await expect(page.getByTestId('projects-page')).toBeVisible()
    await page.evaluate(selected => {
      localStorage.setItem('dinkster.person.alice.p.bookshop.openTabs', JSON.stringify({
        v: 1, active: selected.lineage, tabs: [{
          title: 'Unavailable selected', doc: selected, unsaved: false,
          library: { recordId: 'chosen', revision: 1, baseUrl: '' },
        }],
      }))
    }, document('chosen-document', 'Unavailable saved contents'))
    await openProject(page, projects[0]!.name)
    await expect(page.locator('.tab')).toHaveCount(1)
    await expect(page.locator('.tab.active')).toContainText('Untitled')
    await home(page)
  }

  person = 'bob'
  await page.evaluate(({ selected, background, clean }) => {
    localStorage.setItem('dinkster.person.bob.p.mountains.openTabs', JSON.stringify({
      v: 1, active: selected.lineage, tabs: [
        { title: 'Unsaved background', doc: background, unsaved: true },
        { title: 'Omit clean background', doc: clean, unsaved: false },
        { title: 'Unsaved selected', doc: selected, unsaved: true, library: { recordId: 'chosen', revision: 1, baseUrl: '' } },
      ],
    }))
  }, {
    selected: document('chosen-document', 'Selected unsaved contents'),
    background: document('dirty-background', 'Background unsaved contents'),
    clean: document('clean-background', 'Clean contents'),
  })
  availability = 'deleted'
  await openProject(page, projects[1]!.name)
  await expect(page.locator('.tab')).toHaveCount(2)
  await expect(page.locator('.tab.active')).toContainText('Unsaved selected')
  await expect(page.locator('.tab')).toContainText(['Unsaved background', 'Unsaved selected'])
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.tabs.get().map(tab => (tab.store.doc as unknown as WorkflowDocument).meta?.description))).toEqual([
    'Background unsaved contents', 'Selected unsaved contents',
  ])
  await page.screenshot({ path: testInfo.outputPath('dirty-preserved.png') })
})
