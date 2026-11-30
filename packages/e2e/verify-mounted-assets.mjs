import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const origin = process.env.DINKSTER_ASSETS_FRONTEND
const artifacts = process.env.DINKSTER_ASSETS_ARTIFACTS
const remaining = process.env.DINKSTER_ASSETS_REMAINING
const errorsOnly = remaining === 'errors'
const unconfiguredProject = process.env.DINKSTER_ASSETS_UNCONFIGURED_PROJECT
assert.ok(origin && artifacts)
assert.ok(unconfiguredProject)
await mkdir(artifacts, { recursive: true })
const browser = await chromium.launch({ headless: true })
const result = { completed: false, pageErrors: [], captures: [], requests: [] }
const original = await (
  await fetch(new URL('/api/mounts?project=default', origin))
).json()
const settings = async (mounts, outputMount) => {
  const response = await fetch(
    new URL('/api/mounts/projects/default', origin),
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mounts, outputMount }),
    },
  )
  assert.equal(response.ok, true, await response.text())
}
const open = async (configure, width = 1440, project = 'default') => {
  const page = await browser.newPage({ viewport: { width, height: 950 } })
  page.on('pageerror', (error) => result.pageErrors.push(error.message))
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/entries'))
      result.requests.push(request.url())
  })
  await configure?.(page)
  const url = new URL('/?dinksterTheme=dark', origin)
  url.searchParams.set('dinksterProject', project)
  await page.goto(url.href)
  await page.getByTestId('assets-toggle').click({ timeout: 30_000 })
  return { page, panel: page.getByTestId('assets-overlay') }
}
const capture = async (page, name) => {
  await page.mouse.move(700, 40)
  await page.screenshot({ path: join(artifacts, `${name}.png`) })
  result.captures.push(name)
}
try {
  if (!remaining) {
    const { page, panel } = await open()
    const rows = panel.getByTestId('collection-entry')
    await expect(rows).toHaveCount(60)
    await expect(panel.getByTestId('collection-total')).toHaveText(
      'Showing 60 of 84',
    )
    await expect(panel.locator('.asset-entry-dimensions').first()).toHaveText(
      '640 x 480',
    )
    await capture(page, 'names')
    await rows.first().click()
    const selection = panel.getByTestId('asset-selection-summary')
    await expect(selection.getByTestId('asset-preview-caption')).toHaveText(
      '640 x 480',
    )
    await capture(page, 'names-selected')
    await selection.getByText('Details', { exact: true }).click()
    await expect(selection.locator('details')).toHaveAttribute('open', '')
    await capture(page, 'details')
    await selection.getByText('Details', { exact: true }).click()
    await panel.getByText('Pictures', { exact: true }).click()
    await expect(panel.getByTestId('collection-items')).toHaveAttribute(
      'data-mode',
      'grid',
    )
    await expect(selection.locator('.asset-preview')).toBeHidden()
    await capture(page, 'pictures-selected')
    await rows.first().click()
    await expect(selection).toHaveCount(0)
    await capture(page, 'pictures')
    await panel.getByTestId('collection-items').evaluate((element) => {
      element.scrollTop = element.scrollHeight
    })
    await expect(rows).toHaveCount(84)
    await expect(panel.getByTestId('collection-total')).toHaveCount(0)
    await capture(page, 'scrolled')
    await panel.getByText('Names', { exact: true }).click()
    const mount = panel.getByTestId('asset-source-select')
    await mount.click()
    await expect(page.locator('[data-option-id="mount:input"]')).toBeVisible()
    await capture(page, 'mount-menu')
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-option-id="mount:input"]')).toHaveCount(0)
    await mount.click()
    await page.mouse.click(700, 40)
    await expect(page.locator('[data-option-id="mount:input"]')).toHaveCount(0)
    await mount.click()
    await page.locator('[data-option-id="mount:renders"]').click()
    await expect(rows).toHaveCount(60)
    await panel.getByText('This folder', { exact: true }).click()
    await expect(rows).toHaveCount(26)
    const portraits = panel.locator('[data-entry="mount:renders:portraits"]')
    await expect(portraits).toContainText('50 items')
    await expect(panel.getByTestId('collection-total')).toHaveCount(0)
    await capture(page, 'mount-depth')
    await panel.getByText('Pictures', { exact: true }).click()
    await capture(page, 'mount-depth-pictures')
    await panel.getByText('Names', { exact: true }).click()
    await portraits.click()
    await panel
      .locator('[data-entry="mount:renders:portraits/studies"]')
      .click()
    await expect(panel.getByTestId('asset-scope')).toHaveText(
      'renders/portraits/studies, this folder only',
    )
    await expect(rows).toHaveCount(25)
    await capture(page, 'nested-path')
    await panel.getByRole('button', { name: 'portraits', exact: true }).click()
    await mount.click()
    await page.locator('[data-option-id="mount:renders"]').click()
    await expect(panel.getByTestId('asset-scope')).toHaveText(
      'renders, this folder only',
    )
    const query = panel.getByTestId('collection-search')
    await query.fill('output-study-001')
    await expect(
      panel.locator('[data-collection-state="no-match"]'),
    ).toBeVisible()
    await capture(page, 'no-match-shallow')
    await panel.getByText('Search with subfolders', { exact: true }).click()
    await expect(rows).toHaveCount(1)
    await expect(query).toHaveValue('output-study-001')
    await capture(page, 'search-subfolders')
    await query.fill('not-a-file-in-this-lane')
    await expect(
      panel.getByText('Search all mounts', { exact: true }),
    ).toBeVisible()
    await capture(page, 'no-match-recursive')
    await panel.getByText('Search all mounts', { exact: true }).click()
    await expect(panel.getByTestId('asset-scope')).toHaveText(
      'All mounts, with subfolders',
    )
    await expect(query).toHaveValue('not-a-file-in-this-lane')
    await capture(page, 'no-match-all')
    await query.fill('')
    await expect(rows).toHaveCount(60)
    await page.setViewportSize({ width: 900, height: 700 })
    await capture(page, 'names-narrow')
    await panel.getByText('Pictures', { exact: true }).click()
    await capture(page, 'pictures-narrow')
    await page.close()

    await settings(['renders'], 'renders')
    const single = await open()
    await expect(single.panel.getByTestId('collection-entry')).toHaveCount(60)
    await single.panel.getByTestId('asset-source-select').click()
    await expect(
      single.page.locator('[data-option-id="mount:input"]'),
    ).toHaveCount(0)
    await single.page.keyboard.press('Escape')
    await capture(single.page, 'single-mount')
    await single.page.close()
  }
  if (!errorsOnly) {
    await settings(['empty-output'], 'empty-output')
    const empty = await open()
    await expect(
      empty.panel.getByText('No assets yet', { exact: true }),
    ).toBeVisible()
    await expect(
      empty.panel.getByText('Loading assets', { exact: true }),
    ).toHaveCount(0)
    await capture(empty.page, 'empty')
    await empty.page.close()
    const unconfigured = await fetch(
      new URL(
        `/api/mounts?project=${encodeURIComponent(unconfiguredProject)}`,
        origin,
      ),
    )
    assert.equal(unconfigured.ok, true)
    assert.equal((await unconfigured.json()).outputMount, null)
    const noOutput = await open(undefined, 1440, unconfiguredProject)
    await expect(
      noOutput.panel.getByTestId('assets-output-unconfigured'),
    ).toBeVisible()
    await capture(noOutput.page, 'no-output')
    await noOutput.page.close()
    await settings(
      original.mounts.map((mount) => mount.id),
      original.outputMount,
    )

    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const loading = await open(async (page) =>
      page.route(/\/api\/mounts(?:\?|$)/, async (route) => {
        await gate
        await route.continue()
      }),
    )
    await expect(
      loading.panel.getByText('Loading assets', { exact: true }),
    ).toBeVisible()
    await capture(loading.page, 'loading')
    release()
    await expect(loading.panel.getByTestId('collection-entry')).toHaveCount(60)
    await loading.page.close()
  }
  const failed = await open(async (page) =>
    page.route(/\/api\/mounts(?:\/[^/]+)?\/entries\?/, (route) =>
      route.abort('failed'),
    ),
  )
  await expect(
    failed.panel.locator('[data-collection-state="error"]'),
  ).toBeVisible()
  await capture(failed.page, 'entries-failure')
  await failed.page.unrouteAll({ behavior: 'wait' })
  await failed.panel.getByTestId('collection-retry').click()
  await expect(failed.panel.getByTestId('collection-entry')).toHaveCount(60)
  await failed.page.close()
  const discovery = await open(async (page) =>
    page.route(/\/api\/mounts(?:\?|$)/, (route) => route.abort('failed')),
  )
  await expect(discovery.panel.getByTestId('assets-error')).toBeVisible()
  await capture(discovery.page, 'discovery-failure')
  await discovery.page.unrouteAll({ behavior: 'wait' })
  await discovery.panel.getByTestId('assets-retry').click()
  await expect(discovery.panel.getByTestId('collection-entry')).toHaveCount(60)
  await discovery.page.close()
  assert.deepEqual(result.pageErrors, [])
  result.completed = true
} catch (error) {
  result.failure = String(error)
  throw error
} finally {
  await settings(
    original.mounts.map((mount) => mount.id),
    original.outputMount,
  )
  await writeFile(
    join(artifacts, 'result.json'),
    JSON.stringify(result, null, 2),
  )
  await browser.close()
}
