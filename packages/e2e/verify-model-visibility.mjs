import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const frontend = process.env.DINKSTER_VISIBILITY_FRONTEND
const artifacts = process.env.DINKSTER_VISIBILITY_ARTIFACTS
assert.ok(frontend && artifacts)
assert.equal(new URL(frontend).hostname, '127.0.0.1')
assert.ok(!['3639', '5199', '8765'].includes(new URL(frontend).port))
await mkdir(artifacts, { recursive: true })
const model = {
  name: 'garden.safetensors',
  digest: `blake3:${'a'.repeat(64)}`,
  size: 1073741824,
  mediaType: 'application/x-safetensors',
  kind: 'model/checkpoint',
  virtualPath: 'mounts/studio/garden.safetensors',
}
const locations = [
  {
    id: 'studio',
    path: '/studio',
    mounts: ['studio'],
    enabled: true,
    active: true,
    mode: 'read',
    visibility: 'default-on',
  },
]
const report = {
  controlledHttpRecords: true,
  engineStarted: false,
  captures: [],
  writes: [],
  errors: [],
}
const browser = await chromium.launch({ headless: true })
try {
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    page.setDefaultTimeout(30_000)
    let hidden = false
    const state = () => ({
      settings: { version: 1, downloadLocation: null, locations },
      locations,
      revision: 'one',
      project: 'default',
      changesAllowed: true,
      restartRequired: false,
      pendingRemovals: [],
      hiddenModels: hidden
        ? [{ name: model.name, kind: model.kind, identities: [model.digest] }]
        : [],
    })
    page.on('pageerror', (error) => report.errors.push(error.message))
    await page.routeWebSocket('**/api/events*', () => {})
    await page.route('**/api/**', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.pathname === '/api/nodes')
        return route.fulfill({
          json: {
            schemaVersion: 1,
            epoch: 1,
            dinkster: { version: 'controlled-model-visibility', schemaWire: 2 },
            nodes: {},
          },
        })
      if (url.pathname === '/api/settings')
        return route.fulfill({
          json: {
            features: {},
            categories: { granted: [], available: [] },
            settings: {},
          },
        })
      if (url.pathname === '/api/models/settings')
        return route.fulfill({ json: state() })
      if (url.pathname.startsWith('/api/models/hidden/')) {
        report.writes.push({
          width,
          method: request.method(),
          path: url.pathname,
          body: request.postDataJSON(),
        })
        if (request.method() === 'PUT') {
          assert.equal(request.postDataJSON().asset.digest, model.digest)
          hidden = true
        } else {
          assert.equal(request.method(), 'DELETE')
          assert.equal(request.postDataJSON().identity, model.digest)
          hidden = false
        }
        return route.fulfill({ json: state() })
      }
      if (url.pathname.endsWith('/entries'))
        return route.fulfill({ json: { entries: hidden ? [] : [model] } })
      if (url.pathname === '/api/mounts')
        return route.fulfill({
          json: {
            mounts: [
              { id: 'studio', mode: 'read', state: 'ready', kind: model.kind },
            ],
            mountChangesAllowed: false,
          },
        })
      if (url.pathname === '/api/mounts/locations')
        return route.fulfill({
          json: {
            locations: [],
            mounts: [],
            activeMounts: [],
            importMount: null,
          },
        })
      if (url.pathname === '/api/assets/catalog')
        return route.fulfill({ json: { assets: [] } })
      if (url.pathname === '/api/models/downloads')
        return route.fulfill({ json: { instance: 'visibility', jobs: [] } })
      return route.fulfill({ json: {} })
    })
    const capture = async (name) => {
      await page.evaluate(() => document.fonts.ready)
      await page.evaluate(() =>
        Promise.all(
          document
            .getAnimations()
            .filter(
              (animation) =>
                animation.animationName !== 'dinkster-toast-drain' &&
                animation.effect?.getComputedTiming().iterations !== Infinity,
            )
            .map((animation) => animation.finished.catch(() => {})),
        ),
      )
      assert.equal(await page.locator('#root').evaluate((root) => getComputedStyle(root).opacity), '1')
      const path = join(artifacts, `${name}-${width}.png`)
      await page.screenshot({ path, animations: 'disabled' })
      report.captures.push(path)
    }
    try {
      await page.goto(`${frontend}/?dinksterTheme=dark`)
      await page.waitForFunction(
        () => window.__dinksterTest?.app.registry.get() !== undefined,
      )
      await page.evaluate(async () => {
        const app = window.__dinksterTest.app
        await app.openDocument(
          {
            format: 'dinkster-workflow',
            formatVersion: 1,
            lineage: 'model-visibility',
            root: 'g0',
            graphs: {
              g0: {
                id: 'g0',
                name: 'root',
                nodes: {},
                links: {},
                nets: {},
                reroutes: {},
                nextOrdinal: 1,
              },
            },
          },
          'Garden workflow',
        )
        app.dock.setOpen('right', false)
      })
      const needs = page.getByRole('dialog', {
        name: 'Project needs',
        exact: true,
      })
      if (await needs.isVisible())
        await needs.getByRole('button', { name: 'Close', exact: true }).click()
      await page.getByTestId('library-toggle').click()
      const library = page.getByTestId('library-overlay')
      const source = library.getByTestId('library-source-select')
      if (await source.isVisible()) {
        await source.click()
        await page.locator('[data-option-id="models"]').click()
      } else
        await library
          .locator('.library-source-segmented label')
          .filter({ hasText: /^Models$/ })
          .click()
      const list = library.locator('.library-models')
      await list.locator('.dinkster-row-main').click()
      await expect(list).toContainText(model.name)
      await capture('library-before-hide')
      const hide = list.getByRole('button', {
        name: 'Hide in this project',
        exact: true,
      })
      const style = await hide.evaluate((button) => ({
        role: button.getAttribute('data-intent'),
        color: getComputedStyle(button).color,
      }))
      assert.notEqual(style.role, 'remove')
      const hideBounds = await hide.boundingBox()
      const listBounds = await list.boundingBox()
      assert.ok(
        hideBounds &&
          listBounds &&
          hideBounds.x >= listBounds.x &&
          hideBounds.x + hideBounds.width <= listBounds.x + listBounds.width,
      )
      await hide.click()
      await expect(list.locator('.dinkster-confirmation')).toHaveCount(0)
      await expect(list.locator('.dinkster-toast')).toContainText(
        `Hidden from this project: ${model.name}`,
      )
      await expect(list.locator('.dinkster-models')).toHaveCount(0)
      const show = list.getByRole('button', { name: 'Show', exact: true })
      await expect(show).toBeVisible()
      await show.hover()
      const box = await show.boundingBox()
      assert.ok(box && box.x >= 0 && box.x + box.width <= width)
      await capture('library-hidden-toast')
      await show.click()
      await expect(list.locator('.dinkster-row-main')).toContainText(model.name)
      await capture('library-shown')
      assert.equal(hidden, false)
      await page.route('**/model-visibility-harness', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html lang="en" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Model visibility rail harness</title></head><body><div id="root"></div><script type="module" src="/test/fixtures/model-visibility-harness.tsx"></script></body></html>',
        }),
      )
      await page.goto(`${frontend}/model-visibility-harness`)
      const rail = page.getByTestId('asset-selection-summary')
      await expect(rail).toContainText(model.name)
      const railHide = rail.getByRole('button', {
        name: 'Hide in this project',
        exact: true,
      })
      await expect(railHide).toHaveAttribute('data-variant', 'secondary')
      await capture('rail-harness-before-hide')
      await railHide.click()
      await expect(rail.locator('.dinkster-confirmation')).toHaveCount(0)
      await expect(rail.locator('.dinkster-toast')).toContainText(
        `Hidden from this project: ${model.name}`,
      )
      const railShow = rail.getByRole('button', { name: 'Show', exact: true })
      await railShow.hover()
      await capture('rail-harness-hidden-toast')
      await railShow.click()
      await expect(
        rail.getByRole('button', { name: 'Hide in this project', exact: true }),
      ).toBeVisible()
      await expect(rail.locator('h3')).toContainText(model.name)
      await capture('rail-harness-shown')
      assert.equal(hidden, false)
    } catch (error) {
      await capture('failure').catch(() => {})
      throw error
    } finally {
      await page.close()
    }
  }
  assert.deepEqual(report.errors, [])
  assert.equal(report.writes.length, 8)
  console.log(
    'Library and labeled rail harness hide, toast and Show passed at 1280 and 390',
  )
} finally {
  await writeFile(
    join(artifacts, 'result.json'),
    JSON.stringify(report, null, 2),
  )
  await browser.close()
}
