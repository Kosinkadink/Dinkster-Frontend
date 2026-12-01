import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { Page } from '@playwright/test'
import catalog from '../../core/fixtures/dinkster-nodes-comfy.json' with { type: 'json' }
import { expect, nativeTest as test } from './fixtures.js'

function preparedReview(result: unknown) {
  return { preparation: 'preparation-1', state: 'ready', progress: { sequence: 2, stage: 'retaining-review', completed: 1, total: 1 }, result }
}

for (const entryPoint of ['global', 'canvas'] as const) {
test(`${entryPoint} uninstalled search renders the same real preview as installed search and never places on selection`, async ({ page }) => {
  const wire = { ...catalog.nodes['comfy.EmptyImage'], pack: 'image-tools', displayName: 'Catalog Image', searchTerms: ['catalog-resample'] }
  const body = JSON.stringify({ packName: 'image-tools', version: '1.10.0', schemas: [{ nodeType: 'image.catalog', schemaVersion: 1, schemaWireVersion: 2, schemaSignature: 'catalog-image', role: 'compute', schema: wire }] })
  let installed = false
  let plans = 0
  let applies = 0
  await page.route(/\/api\/nodes(?:\?.*)?$/, (route) => route.fulfill({ json: { ...catalog, nodes: installed ? { 'image.catalog': wire } : {} } }))
  await page.route('**/api/packs/install/prepare', (route) => {
    expect(route.request().postDataJSON()).toEqual({ packs: [{ pack: 'image-tools', version: '1.10.0' }] })
    plans++
    return plans === 1 ? route.fulfill({ status: 404, json: { error: 'not-found' } }) : route.fulfill({ json: preparedReview({
      confirmation: 'server-confirmation', plan: { format: 'dinkster.plan/1' },
      review: 'Install image-tools 1.10.0\nAdd isolated image dependencies; keep existing packs unchanged.', expiresInSeconds: 900,
    }) })
  })
  await page.route('**/api/packs/install/apply', (route) => {
    expect(route.request().postDataJSON()).toEqual({ confirmation: 'server-confirmation' })
    applies++
    installed = true
    return route.fulfill({ json: { generation: 2, activation: { generation: 2, epoch: 3, added: ['image-tools'], removed: [], reloaded: [], unchanged: [], failed: {}, rolledBack: false } } })
  })
  await page.route('https://registry.dinkster.org/static/**', (route) => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: route.request().url().endsWith('index.json') ? JSON.stringify({ schemaVersion: 1, items: [{ name: 'image-tools', publisher: 'dinkster', version: '1.10.0', displayName: 'Image Tools', platforms: ['linux', 'darwin'], url: 'packs/image-tools/1.10.0/schemas.json', digest: `sha256:${createHash('sha256').update(body).digest('hex')}` }] }) : body,
    contentType: 'application/json',
  }))
  await page.goto('/')
  const openSearch = async () => {
    if (entryPoint === 'canvas') {
      const canvas = page.getByTestId('graph-canvas')
      await expect.poll(() => page.evaluate(() => window.__dinksterTest?.renderer !== undefined)).toBe(true)
      const box = (await canvas.boundingBox())!
      await canvas.dispatchEvent('dblclick', { bubbles: true, button: 0, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 })
      await page.getByTestId('palette-search').fill('catalog-resample')
    } else {
      await page.getByTestId('topbar-search').click()
      await page.getByTestId('universal-search-input').fill('@ catalog-resample')
    }
  }
  await openSearch()
  const firstRow = page.locator(entryPoint === 'canvas' ? '[data-key="entry:image.catalog"]' : '[data-group="core.nodes"] [role="option"]').first()
  await expect(firstRow).toContainText('Not installed')
  const preview = page.getByTestId('search-node-preview')
  await expect(preview).toHaveAttribute('data-preview-ready', 'image.catalog')
  const uninstalledPixels = await preview.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL())
  await page.evaluate(() => { document.documentElement.dataset['theme'] = 'light' })
  await expect.poll(() => preview.evaluate((element) => {
    const canvas = element as HTMLCanvasElement
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] === 79 && pixels[i + 1] === 142 && pixels[i + 2] === 193 && pixels[i + 3] === 255) return true
    }
    return false
  })).toBe(true)
  const uninstalledLightPixels = await preview.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL())
  expect(uninstalledLightPixels).not.toBe(uninstalledPixels)
  await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark' })
  await expect.poll(() => preview.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL())).toBe(uninstalledPixels)
  const proofRoot = process.env['DINKSTER_SEARCH_PROOF_DIR']
  const proof = proofRoot === undefined ? undefined : join(proofRoot, entryPoint)
  if (proof) { mkdirSync(proof, { recursive: true }); await page.screenshot({ path: join(proof, 'uninstalled-search.png') }) }
  await firstRow.click()
  const prompt = page.locator('[data-modal="node-install"]')
  await expect(prompt).toBeVisible()
  await expect(prompt).toContainText('linux, darwin')
  await expect(page.getByTestId('graph-canvas')).not.toHaveAttribute('data-placement-ghost', 'visible')
  if (proof) await page.screenshot({ path: join(proof, 'uninstalled-prompt.png') })
  expect(applies).toBe(0)
  await prompt.getByRole('button', { name: 'Review installation', exact: true }).click()
  await expect(prompt).toContainText('Pack installation is not available')
  if (proof) await page.screenshot({ path: join(proof, 'unavailable-prompt.png') })
  await prompt.getByRole('button', { name: 'Review installation', exact: true }).click()
  await expect(prompt).toContainText('keep existing packs unchanged')
  expect(applies).toBe(0)
  if (proof) await page.screenshot({ path: join(proof, 'review-prompt.png') })
  await prompt.getByRole('button', { name: 'Confirm installation', exact: true }).click()
  await expect(prompt).toContainText('Installed. Close this prompt')
  expect(applies).toBe(1)
  await expect(page.getByTestId('graph-canvas')).not.toHaveAttribute('data-placement-ghost', 'visible')
  if (proof) await page.screenshot({ path: join(proof, 'installed-prompt.png') })
  await prompt.getByRole('button', { name: 'Close', exact: true }).click()
  await openSearch()
  const row = firstRow
  await expect(row).not.toContainText('Not installed')
  await expect(preview).toHaveAttribute('data-preview-ready', 'image.catalog')
  expect(await preview.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL())).toBe(uninstalledPixels)
  await page.evaluate(() => { document.documentElement.dataset['theme'] = 'light' })
  await expect.poll(() => preview.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL())).toBe(uninstalledLightPixels)
  if (proof) await page.screenshot({ path: join(proof, 'installed-search.png') })
  await page.setViewportSize({ width: 620, height: 820 })
  if (entryPoint === 'global') await expect(preview).toBeHidden()
  else {
    await expect(preview).toBeVisible()
    await expect(page.getByTestId('search-preview')).toHaveAttribute('data-fits', 'true')
    await expect.poll(() => page.getByTestId('search-preview').evaluate((element) => {
      const box = element.getBoundingClientRect()
      return box.top >= 8 && box.bottom <= 812
    })).toBe(true)
  }
  await expect(row).toBeVisible()
  if (proof) await page.screenshot({ path: join(proof, 'installed-search-narrow.png') })
  await row.click()
  await page.getByTestId('graph-canvas').hover()
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-placement-ghost', 'visible')
  await page.keyboard.press('Escape')
  await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.mouse.dblclick(700, 600)
  await expect(page.getByTestId('node-palette')).toBeVisible()
  await page.getByTestId('palette-search').fill('catalog-resample')
  const palettePreview = page.getByTestId('search-node-preview')
  await expect(palettePreview).toHaveAttribute('data-preview-ready', 'image.catalog')
  const paletteDarkPixels = await palettePreview.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL())
  await page.evaluate(() => { document.documentElement.dataset['theme'] = 'light' })
  await expect.poll(() => palettePreview.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL())).not.toBe(paletteDarkPixels)
  const paletteLightPixels = await palettePreview.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL())
  await page.evaluate(() => { document.documentElement.dataset['theme'] = 'dark' })
  await expect.poll(() => palettePreview.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL())).toBe(paletteDarkPixels)
  await page.evaluate(() => { document.documentElement.dataset['theme'] = 'light' })
  await expect.poll(() => palettePreview.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL())).toBe(paletteLightPixels)
  if (proof) await page.screenshot({ path: join(proof, 'palette-search-light.png') })
})
}

async function openInstallPrompt(page: Page, nativeProject = false) {
  const state = { installed: false }
  const wire = { ...catalog.nodes['comfy.EmptyImage'], pack: 'image-tools', displayName: 'Catalog Image', searchTerms: ['catalog-resample'] }
  const body = JSON.stringify({ packName: 'image-tools', version: '1.10.0', schemas: [{ nodeType: 'image.catalog', schemaVersion: 1, schemaWireVersion: 2, schemaSignature: 'catalog-image', role: 'executing', schema: wire }] })
  await page.route(/\/api\/nodes(?:\?.*)?$/, (route) => route.fulfill({ json: { ...catalog, nodes: state.installed ? { 'image.catalog': wire } : {} } }))
  await page.route('https://catalog.example/static/**', (route) => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json',
    body: route.request().url().endsWith('index.json') ? JSON.stringify({ schemaVersion: 1, items: [{ name: 'image-tools', publisher: 'dinkster', version: '1.10.0', displayName: 'Image Tools', platforms: ['linux'], url: 'packs/image-tools/1.10.0/schemas.json', digest: `sha256:${createHash('sha256').update(body).digest('hex')}` }] }) : body,
  }))
  await page.addInitScript(() => localStorage.setItem('dinkster.settings', JSON.stringify({ v: 1, values: { 'search.registryUrl': 'https://catalog.example/static' } })))
  if (nativeProject) await page.addInitScript(() => {
    Object.assign(window, { dinksterDesktop: { fileCapabilities: async () => ({ nativeFolderChoice: true, reveal: true }) } })
  })
  await page.goto(nativeProject ? '/?dinksterProject=default' : '/')
  const open = async () => {
    await page.getByTestId('topbar-search').click()
    await page.getByTestId('universal-search-input').fill('@ catalog-resample')
    await page.locator('[data-group="core.nodes"] [role="option"]').first().click()
    await expect(page.locator('[data-modal="node-install"]')).toBeVisible()
  }
  await open()
  return { state, open, prompt: page.locator('[data-modal="node-install"]') }
}

test('managed host commands copy exactly without HTTP apply and refresh permits installed placement', async ({ page }) => {
  const { state, prompt } = await openInstallPrompt(page)
  const commands = [
    "dinkster-env --root '/srv/projects/image work' packs-plan image-tools@1.10.0 --output '/tmp/image review.json'",
    "dinkster-env --root '/srv/projects/image work' packs-apply --input '/tmp/image review.json' --approval '<NEW_PLAN_DIGEST>'",
  ]
  let applies = 0
  await page.route('**/api/packs/install/prepare', (route) => {
    expect(route.request().postDataJSON()).toEqual({ packs: [{ pack: 'image-tools', version: '1.10.0' }] })
    return route.fulfill({ json: preparedReview({ commands, plan: { format: 'dinkster.project-pack-plan/1' },
      review: 'Add image-tools 1.10.0; keep existing packs unchanged.', expiresInSeconds: 900 }) })
  })
  await page.route('**/api/packs/install/apply', (route) => { applies++; return route.abort() })
  await page.evaluate(() => {
    let attempts = 0
    Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async (text: string) => {
      if (attempts++ === 0) throw new Error('Clipboard denied')
      ;(window as unknown as { copiedCommands: string }).copiedCommands = text
    } })
  })
  await prompt.getByRole('button', { name: 'Review installation', exact: true }).click()
  await expect(prompt.getByTestId('node-install-commands')).toHaveText(commands.join('\n'))
  await expect(prompt).toContainText('Use the approval digest printed by the new plan')
  await expect(prompt.getByRole('button', { name: 'Confirm installation', exact: true })).toHaveCount(0)
  const proof = process.env['DINKSTER_SEARCH_PROOF_DIR']
  if (proof) { mkdirSync(proof, { recursive: true }); await page.screenshot({ path: join(proof, 'terminal-review.png') }) }
  await prompt.getByRole('button', { name: 'Copy commands', exact: true }).click()
  await expect(prompt).toContainText('Clipboard unavailable')
  await expect(prompt.getByTestId('node-install-commands')).toHaveText(commands.join('\n'))
  if (proof) await page.screenshot({ path: join(proof, 'terminal-copy-failed.png') })
  await prompt.getByRole('button', { name: 'Copy commands', exact: true }).click()
  await expect(prompt.getByRole('button', { name: 'Commands copied', exact: true })).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { copiedCommands: string }).copiedCommands)).toBe(commands.join('\n'))
  await expect(prompt).not.toContainText('Clipboard unavailable')
  await page.setViewportSize({ width: 620, height: 820 })
  await expect(prompt.getByTestId('node-install-commands')).toBeInViewport({ ratio: 1 })
  await expect(prompt.getByRole('button', { name: 'Commands copied', exact: true })).toBeInViewport({ ratio: 1 })
  await expect(prompt.getByRole('button', { name: 'Refresh installed catalog', exact: true })).toBeInViewport({ ratio: 1 })
  expect(await prompt.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  if (proof) await page.screenshot({ path: join(proof, 'terminal-review-narrow.png') })
  state.installed = true
  await prompt.getByRole('button', { name: 'Refresh installed catalog', exact: true }).click()
  await expect(prompt).toContainText('Installed. Close this prompt')
  await expect(prompt.getByTestId('node-install-commands')).toHaveCount(0)
  await expect(page.getByTestId('graph-canvas')).not.toHaveAttribute('data-placement-ghost', 'visible')
  await prompt.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByTestId('topbar-search').click()
  await page.getByTestId('universal-search-input').fill('@ catalog-resample')
  const row = page.locator('[data-group="core.nodes"] [role="option"]')
  await expect(row).toHaveCount(1)
  await expect(row).not.toContainText('Not installed')
  await row.click()
  await page.getByTestId('graph-canvas').hover()
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-placement-ghost', 'visible')
  expect(applies).toBe(0)
})

for (const timing of ['before-copy', 'during-copy'] as const) {
  test(`terminal review is retired when backend changes ${timing}`, async ({ page }) => {
    const { prompt } = await openInstallPrompt(page)
    await page.route('**/api/packs/install/prepare', (route) => route.fulfill({ json: preparedReview({
      commands: ['dinkster-env --root /original packs-plan image-tools@1.10.0'],
      plan: {}, review: 'Original backend review', expiresInSeconds: 900,
    }) }))
    await prompt.getByRole('button', { name: 'Review installation', exact: true }).click()
    await expect(prompt.getByTestId('node-install-commands')).toBeVisible()
    await page.evaluate((when) => {
      const app = window.__dinksterTest!.app
      const other = app.addBackend('http://other-backend.test', 'Other backend', false)!
      const change = () => app.setTabTarget(app.activeTab()!.id, other.id)
      const state = window as unknown as { clipboardWrites: number }
      state.clipboardWrites = 0
      Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async () => {
        state.clipboardWrites++
        await Promise.resolve()
        change()
      } })
      if (when === 'before-copy') change()
    }, timing)
    await prompt.getByRole('button', { name: 'Copy commands', exact: true }).click()
    await expect(prompt).toContainText('The selected backend changed')
    await expect(prompt).not.toContainText('Clipboard unavailable')
    await expect(prompt.getByTestId('node-install-commands')).toHaveCount(0)
    await expect(prompt.getByRole('button', { name: 'Commands copied', exact: true })).toHaveCount(0)
    expect(await page.evaluate(() => (window as unknown as { clipboardWrites: number }).clipboardWrites)).toBe(timing === 'before-copy' ? 0 : 1)
    const proof = process.env['DINKSTER_SEARCH_PROOF_DIR']
    if (proof) await page.screenshot({ path: join(proof, `terminal-${timing}.png`) })
  })
}

test('installation review explains changed project needs without preparing or placing a node', async ({ page }, testInfo) => {
  let changed = false
  let preparations = 0
  await page.route('**/api/projects/default', (route) => route.fulfill({ json: { project: {
    id: 'default', uid: '48bb018e-5b17-4e68-bd81-c6412c4bcd72', name: 'Film',
    created: '2026-01-01T00:00:00Z', revision: 1, deleted: false, packs: { extra: [] }, accountProject: null,
  } } }))
  await page.route('**/api/projects/default/needs', (route) => route.fulfill(changed
    ? { status: 404, json: { error: 'project-not-found' } }
    : { json: { packs: [], extra: [], unknown: [], installed: [] } }))
  await page.route('**/api/packs/install/prepare', (route) => { preparations++; return route.abort() })
  const { prompt } = await openInstallPrompt(page, true)
  await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.backends.get()[0]?.connection.status.get())).toBe('connected')
  changed = true
  await prompt.getByRole('button', { name: 'Review installation', exact: true }).click()
  await expect(prompt.getByRole('status')).toHaveText('Project or installed packs changed. Review its needs again.')
  await expect(prompt.getByRole('button', { name: 'Confirm installation', exact: true })).toHaveCount(0)
  await expect(page.getByTestId('graph-canvas')).not.toHaveAttribute('data-placement-ghost', 'visible')
  expect(preparations).toBe(0)
  await prompt.screenshot({ path: testInfo.outputPath('project-needs-changed.png') })
})

const reviewPlan = { confirmation: 'review-token', plan: { format: 'dinkster.plan/1' }, review: 'Install Image Tools 1.10.0', expiresInSeconds: 900 }

for (const outcome of ['lost-response', 'malformed-success', 'cancel-waiting'] as const) {
  test(`installation ${outcome} cannot be retried and reconciles through the installed catalog`, async ({ page }) => {
    const { state, open, prompt } = await openInstallPrompt(page)
    let applies = 0
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    await page.route('**/api/packs/install/prepare', (route) => route.fulfill({ json: preparedReview(reviewPlan) }))
    await page.route('**/api/packs/install/apply', async (route) => {
      applies++
      if (outcome === 'cancel-waiting') { await gate; return }
      state.installed = true
      if (outcome === 'lost-response') await route.abort('failed')
      else await route.fulfill({ json: { generation: 2, activation: null } })
    })
    await prompt.getByRole('button', { name: 'Review installation', exact: true }).click()
    await prompt.getByRole('button', { name: 'Confirm installation', exact: true }).click()
    if (outcome === 'cancel-waiting') {
      await expect.poll(() => applies).toBe(1)
      await expect(prompt).toContainText('Installation may continue')
      const proof = process.env['DINKSTER_SEARCH_PROOF_DIR']
      if (proof) await page.screenshot({ path: join(proof, 'cancel-waiting-prompt.png') })
      await prompt.getByRole('button', { name: 'Cancel waiting', exact: true }).click()
      release()
      await expect(prompt).not.toBeVisible()
      await open()
      state.installed = true
    }
    await expect(prompt).toContainText('Do not install again')
    await expect(prompt.getByRole('button', { name: 'Review installation', exact: true })).toHaveCount(0)
    await expect(prompt.getByRole('button', { name: 'Confirm installation', exact: true })).toHaveCount(0)
    if (outcome !== 'cancel-waiting') {
      const proof = process.env['DINKSTER_SEARCH_PROOF_DIR']
      if (proof) await page.screenshot({ path: join(proof, `unknown-${outcome}.png`) })
    }
    await prompt.getByRole('button', { name: 'Refresh installed catalog', exact: true }).click()
    await expect(prompt).toContainText('Installed. Close this prompt')
    expect(applies).toBe(1)
    await expect(page.getByTestId('graph-canvas')).not.toHaveAttribute('data-placement-ghost', 'visible')
  })
}

test('hanging installation planning can be dismissed and expired review cannot be confirmed', async ({ page }) => {
  const { open, prompt } = await openInstallPrompt(page)
  let release = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/packs/install/prepare', async (route) => { await gate; await route.fulfill({ json: preparedReview(reviewPlan) }) })
  const request = page.waitForRequest('**/api/packs/install/prepare')
  await prompt.getByRole('button', { name: 'Review installation', exact: true }).click()
  await request
  await prompt.getByRole('button', { name: 'Cancel waiting', exact: true }).click()
  release()
  await expect(prompt).not.toBeVisible()
  await page.unroute('**/api/packs/install/prepare')
  await page.route('**/api/packs/install/prepare', (route) => route.fulfill({ json: preparedReview({ ...reviewPlan, expiresInSeconds: 2 }) }))
  await open()
  await page.clock.install()
  await prompt.getByRole('button', { name: 'Review installation', exact: true }).click()
  await expect(prompt.getByRole('button', { name: 'Confirm installation', exact: true })).toBeVisible()
  await page.clock.fastForward(2_001)
  await expect(prompt).toContainText('This installation review expired')
  await expect(prompt.getByRole('button', { name: 'Confirm installation', exact: true })).toHaveCount(0)
  await expect(prompt.getByRole('button', { name: 'Review installation', exact: true })).toBeEnabled()
  const proof = process.env['DINKSTER_SEARCH_PROOF_DIR']
  if (proof) await page.screenshot({ path: join(proof, 'expired-prompt.png') })
})

for (const outcome of ['ready', 'stalled', 'expired', 'failed', 'host-cancelled', 'malformed', 'access-denied', 'unavailable', 'cancelled', 'status-lost'] as const) {
  test(`slow progressing preparation ends as ${outcome} without reconnect advice`, async ({ page }, testInfo) => {
    const { prompt } = await openInstallPrompt(page)
    await page.clock.install()
    let finish = false
    let sequence = 0
    let starts = 0
    let cancels = 0
    let applies = 0
    const snapshot = () => ({ preparation: 'slow-review', state: 'preparing',
      progress: { sequence: sequence++, stage: 'checking-software', completed: sequence * 128, total: 1024 } })
    await page.route('**/api/packs/install/prepare', (route) => { starts++; return route.fulfill({ status: 202, json: snapshot() }) })
    await page.route('**/api/packs/install/preparation/status', (route) => {
      expect(route.request().postDataJSON()).toEqual({ preparation: 'slow-review' })
      if (!finish) return route.fulfill({ json: snapshot() })
      if (outcome === 'status-lost') return new Promise<void>(() => {})
      if (outcome === 'access-denied') return route.fulfill({ status: 403, json: { error: 'access-denied' } })
      if (outcome === 'unavailable') return route.fulfill({ status: 404, json: { error: 'not-found' } })
      if (outcome === 'malformed') return route.fulfill({ json: { ...snapshot(), progress: null } })
      if (outcome === 'host-cancelled') return route.fulfill({ json: { ...snapshot(), state: 'cancelled' } })
      if (outcome === 'expired' || outcome === 'failed') return route.fulfill({ json: {
        ...snapshot(), state: 'failed', error: outcome === 'expired' ? 'preparation-expired' : 'unknown-host-diagnostic',
      } })
      return route.fulfill({ json: outcome === 'stalled' ? { ...snapshot(), state: 'failed', error: 'preparation-stalled' }
        : { ...snapshot(), state: 'ready', result: reviewPlan } })
    })
    await page.route('**/api/packs/install/preparation/cancel', (route) => { cancels++; return route.fulfill({ json: { ...snapshot(), state: 'cancelled' } }) })
    await page.route('**/api/packs/install/apply', (route) => { applies++; return route.fulfill({ status: 500 }) })
    await prompt.getByRole('button', { name: 'Review installation', exact: true }).click()
    await expect(prompt).toContainText('Checking installed software...')
    await page.clock.fastForward(45_000)
    await expect.poll(() => sequence).toBeGreaterThan(1)
    await expect(prompt.getByRole('button', { name: 'Confirm installation', exact: true })).toHaveCount(0)
    await expect(prompt).not.toContainText('Retry to reconnect')
    await prompt.screenshot({ path: testInfo.outputPath('preparation-progress.png') })
    if (outcome === 'ready') {
      await page.setViewportSize({ width: 780, height: 900 })
      await prompt.screenshot({ path: testInfo.outputPath('preparation-progress-narrow.png') })
      await page.setViewportSize({ width: 1440, height: 900 })
    }
    if (outcome === 'cancelled') {
      await prompt.getByRole('button', { name: 'Cancel waiting', exact: true }).click()
      await expect(prompt).not.toBeVisible()
      await expect.poll(() => cancels).toBe(1)
      finish = true
      await page.clock.runFor(1000)
      await expect(prompt).not.toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('preparation-cancelled.png') })
    } else {
      finish = true
      await page.clock.runFor(1000)
      if (outcome === 'ready') await expect(prompt.getByRole('button', { name: 'Confirm installation', exact: true })).toBeVisible()
      else if (outcome === 'stalled') await expect(prompt).toContainText('no progress for 120 seconds')
      else if (outcome === 'expired') await expect(prompt).toContainText('Pack preparation exceeded 30 minutes. No installation was confirmed.')
      else if (outcome === 'failed') await expect(prompt).toContainText('Pack preparation failed. No installation was confirmed. Request a new review after checking the host diagnostics.')
      else if (outcome === 'host-cancelled') await expect(prompt).toContainText('Pack preparation was cancelled. No installation was confirmed.')
      else if (outcome === 'malformed') {
        await expect(prompt.getByRole('status')).toHaveText('The action could not be completed.')
        await expect(prompt).not.toContainText('Malformed pack preparation')
      }
      else if (outcome === 'access-denied') await expect(prompt.getByRole('status')).toHaveText('You do not have access.')
      else if (outcome === 'unavailable') await expect(prompt).toContainText('Pack installation is not available from this backend. No node has been placed.')
      else {
        await page.clock.runFor(30_000)
        await expect(prompt.getByRole('status')).toHaveText('The engine did not answer.')
      }
      await expect(prompt).not.toContainText('Retry to reconnect')
      await prompt.screenshot({ path: testInfo.outputPath(`preparation-${outcome}.png`) })
    }
    expect(starts).toBe(1)
    expect(applies).toBe(0)
  })
}
