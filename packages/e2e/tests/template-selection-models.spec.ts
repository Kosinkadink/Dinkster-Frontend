import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, nativeTest as test, mockProjectPacks, waitForWorkspaceReady } from './fixtures.js'

const models = [
  { name: 'minimax_h3_fl2va_int8_convrot.safetensors', kind: 'model/diffusion', selection: false },
  { name: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors', kind: 'model/text-encoder', selection: false },
  { name: 'minimax_h3_video_vae_int8_convrot.safetensors', kind: 'model/vae', selection: true },
  { name: 'minimax_h3_audio_vae.safetensors', kind: 'model/vae', selection: true },
].map((model, index) => ({ ...model, asset: {
  digest: `blake3:${String(index + 1).repeat(64)}`, name: model.name, size: 1000 + index,
  mediaType: 'application/octet-stream', virtualPath: `models/${model.name}`,
} }))

for (const missingIndices of [[0, 1, 2, 3], [2], [3]]) {
  test(`reviews selection-backed template models with missing indices ${missingIndices.join(',')}`, async ({ page }) => {
    const missing = models.filter((_, index) => missingIndices.includes(index))
    const plans: unknown[] = []
    const starts: string[] = []
    const proofDir = process.env['DINKSTER_TEMPLATE_PROOF_DIR']
    const capture = async (state: string) => {
      if (proofDir === undefined) return
      mkdirSync(proofDir, { recursive: true })
      await page.screenshot({ path: join(proofDir, `${missingIndices.join('-')}-${state}.png`), animations: 'disabled' })
    }
    await page.route(/\/api\//, (route) => route.fulfill({ status: 503 }))
    await page.route('/supervisor/status', (route) => route.fulfill({ status: 503 }))
    await page.route('/memory/status', (route) => route.fulfill({ status: 503 }))
    await page.routeWebSocket('**/api/events*', () => {})
    await mockProjectPacks(page)
    await page.route('/api/settings', (route) => route.fulfill({ json: {
      features: { templates: { enabled: true } }, categories: { granted: [], available: [] }, settings: {},
    } }))
    await page.route('/api/nodes*', (route) => route.fulfill({ json: {
      schemaVersion: 1, epoch: 1, dinkster: { version: 'selection-review-test', schemaWire: 2 }, packs: {}, nodes: {},
    } }))
    await page.route('**/index/templates*', (route) => route.fulfill({ json: { catalogVersion: 1, templates: [] } }))
    await page.route('/api/models/settings*', (route) => route.fulfill({ json: {
      settings: { version: 1, locations: [{ id: 'models', path: '/models', mode: 'readwrite', visibility: 'always-on' }], downloadLocation: 'models' },
      locations: [{ id: 'models', path: '/models', mode: 'readwrite', visibility: 'always-on', mounts: ['models'], enabled: true, active: true }],
      revision: 'r1', project: 'default', changesAllowed: true, restartRequired: false, pendingRemovals: [],
    } }))
    await page.route('/api/templates*', (route) => route.fulfill({ json: { templates: [{
      pack: 'demo', id: 'selection', name: 'Selection-backed model review', digest: 'sha256:test', models: models.map((model) => model.name),
    }] } }))
    await page.route('/api/packs/demo/templates/selection', (route) => route.fulfill({ json: {
      format: 'dinkster-workflow', formatVersion: 1, lineage: 'selection-template', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Models', nodes: Object.fromEntries(models.map((model, index) => [
        `loader${index}`, { id: `loader${index}`, type: `ReviewLoader${index}`, values: { model: model.asset, mode: 'ordinary-choice' } },
      ])), links: {}, nets: {}, reroutes: {}, nextOrdinal: 4 } },
      view: { graphs: { g0: { nodes: Object.fromEntries(models.map((_, index) => [
        `loader${index}`, { position: { x: 50 + (index % 2) * 350, y: 50 + Math.floor(index / 2) * 250 } },
      ])) } } },
    } }))
    await page.route('/api/assets/guess*', (route) => route.fulfill({ json: { matches: models.filter((model) => !missing.includes(model)).map((model) => ({
      query: model.name, candidates: [{ ...model.asset, confidence: 'name', held: true }],
    })) } }))
    await page.route('/api/models/presence', (route) => {
      const { models: wanted } = route.request().postDataJSON()
      return route.fulfill({ json: { models: wanted.map((model: { name: string }) => ({
        ...model, status: missing.some((item) => item.name === model.name) ? 'missing' : 'local', plannable: true,
      })) } })
    })
    await page.route('/api/assets/access', (route) => route.fulfill({ json: {
      assets: route.request().postDataJSON().digests.map((digest: string) => ({ digest, status: 'available' })),
    } }))
    await page.route('/api/assets/*/metadata*', (route) => route.fulfill({ json: {
      digest: decodeURIComponent(new URL(route.request().url()).pathname.split('/')[3]!), metadata: { facts: {} },
    } }))
    await page.route('/api/assets/availability*', (route) => {
      const digests = new URL(route.request().url()).searchParams.getAll('digest')
      return route.fulfill({ json: { assets: digests.map((digest: string) => ({
        digest, status: missing.some((model) => model.asset.digest === digest) ? 'missing' : 'available',
      })) } })
    })
    await page.route('/api/models/downloads?*', (route) => route.fulfill({ json: { instance: 'test', jobs: [] } }))
    await page.route('/api/models/downloads/plan*', (route) => {
      const requirement = route.request().postDataJSON()
      plans.push(requirement)
      if (!missing.some((model) => model.name === requirement.name))
        return route.fulfill({ json: { name: requirement.name, kind: requirement.kind, status: 'local' } })
      return route.fulfill({ json: {
        ...requirement, digest: requirement.asset.digest, status: 'consent-required', planId: requirement.name, provider: 'huggingface',
        source: `https://huggingface.co/example/models/resolve/main/${requirement.name}`, repo: 'example/models',
        revision: 'a'.repeat(40), file: requirement.name, sha256: 'b'.repeat(64), size: requirement.asset.size,
        license: 'test', destination: `/models/${requirement.name}`, mount: 'models',
      } })
    })
    await page.route('/api/models/downloads/start*', (route) => {
      starts.push(route.request().url())
      return route.abort('blockedbyclient')
    })
    await page.goto('/?dinksterTheme=dark')
    await expect(page.getByRole('button', { name: 'start from a template' })).toBeVisible()
    await page.evaluate((models) => window.__dinksterTest!.app.registerSchemas(models.map((model, index) => ({
      type: `ReviewLoader${index}`, displayName: model.selection ? 'Load VAE' : 'Load model', category: 'test', source: 'v3', isOutputNode: false,
      body: [
        { kind: 'input', id: 'model', optional: false,
          type: model.selection ? { kind: 'union', names: ['ASSET', 'COMBO'] } : { kind: 'concrete', name: 'ASSET' },
          widget: { widgetType: 'ASSET', kind: model.kind, options: {}, ...(model.selection ? { selection: true } : {}) } },
        { kind: 'input', id: 'mode', optional: false, type: { kind: 'concrete', name: 'COMBO' },
          widget: { widgetType: 'COMBO', options: { options: ['ordinary-choice', 'another-choice'] } } },
      ],
    }))), models)
    await page.getByRole('button', { name: 'start from a template' }).click()
    const gallery = page.getByTestId('templates-page')
    await expect(gallery).toContainText(`${4 - missing.length} of 4 on this computer`)
    await gallery.getByRole('button', { name: 'Use template', exact: true }).click()
    await expect(gallery).toBeHidden()
    await waitForWorkspaceReady(page)
    await page.getByTestId('dock-zone-right').locator('[role="tab"][data-tab-id="problems"]').click()
    const problems = page.getByTestId('problems-panel')
    await expect(problems).toBeVisible()
    await expect(problems).toContainText(missing[0]!.name)
    await capture('editor')
    await page.keyboard.press('Alt+t')
    await expect(gallery).toBeVisible()
    const downloadLabel = missing.length === 1 ? 'Download 1 model' : `Download ${missing.length} models`
    await gallery.getByRole('button', { name: downloadLabel, exact: true }).click()
    await capture('gallery-review')
    const dialog = page.getByRole('dialog', { name: 'Download models', exact: true })
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('.dinkster-model-download-row')).toHaveCount(4)
    await expect.poll(() => plans.length).toBe(4)
    expect(plans).toEqual(expect.arrayContaining(models.map((model) => ({
      name: model.name, kind: model.kind, asset: model.asset, project: 'default', scope: 'local',
    }))))
    await expect(dialog.getByRole('button', { name: downloadLabel, exact: true })).toBeEnabled()
    await capture('gallery-ready')
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
    await page.getByRole('button', { name: 'Close Templates', exact: true }).click()
    await page.getByRole('tab', { name: 'Selection-backed model review, unsaved changes', exact: true }).click()
    await expect(problems.getByRole('button', { name: 'Download', exact: true })).toHaveCount(missing.length)
    await expect(problems).not.toContainText('ordinary-choice')
    await expect(problems).not.toContainText('The engine could not read this file.')
    await capture('editor-ready')
    expect(starts).toEqual([])
    expect(await page.evaluate(() => window.__dinksterTest!.app.store.executions.get().size)).toBe(0)
  })
}
