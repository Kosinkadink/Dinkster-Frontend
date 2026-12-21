import { createHash } from 'node:crypto'
import { expect, test, type Page } from '../visual.js'
import { evidencePath } from './evidence-output.js'
import { mockProjectPacks, openRailPanel, waitForWorkspaceReady } from './fixtures.js'

const EN_DIGEST = `sha256:${'a'.repeat(64)}`
const ZH_DIGEST = `sha256:${'b'.repeat(64)}`

interface RegistryView {
  readonly hash: string
  readonly resolve: (type: string) => {
    readonly displayName: string
    readonly validate?: readonly { readonly message: string; readonly fixLabel?: string }[]
    readonly body: readonly {
      readonly kind: string
      readonly displayName?: string
      readonly widget?: { readonly options: Readonly<Record<string, unknown>> }
    }[]
  } | undefined
  readonly packs?: ReadonlyMap<string, {
    readonly blueprints?: readonly { readonly id: string; readonly name: string; readonly digest: string }[]
  }>
}

const catalogs: Readonly<Record<string, unknown>> = {
  [EN_DIGEST]: {
    nodes: {
      'proof.localized': {
        displayName: 'Localized Paint',
        description: 'English fallback description from the pack catalog.',
        inputs: { color: { displayName: 'Color', doc: 'English fallback port help.' } },
        outputs: { image: { displayName: 'Image' } },
        combos: { color: { red: 'Red', blue: 'Blue' } },
      },
    },
    blueprints: { starter: { name: 'Starter workflow' } },
    searchTerms: { 'proof.localized': ['paint'] },
  },
  [ZH_DIGEST]: {
    nodes: {
      'proof.localized': {
        displayName: '\u672c\u5730\u5316\u7ed8\u753b',
        messages: {
          'Choose red, not blue.': '\u8bf7\u9009\u62e9\u7ea2\u8272\uff0c\u800c\u4e0d\u662f\u84dd\u8272\u3002',
          'Use red': '\u4f7f\u7528\u7ea2\u8272',
        },
        inputs: { color: { displayName: '\u989c\u8272' } },
        outputs: { image: { displayName: '\u56fe\u50cf' } },
        combos: { color: { red: '\u7ea2\u8272' } },
      },
    },
    blueprints: { starter: { name: '\u5165\u95e8\u5de5\u4f5c\u6d41' } },
    searchTerms: { 'proof.localized': ['\u7ed8\u753b'] },
  },
}

async function openPalette(page: Page): Promise<void> {
  const canvas = page.getByTestId('graph-canvas')
  const box = (await canvas.boundingBox())!
  await canvas.dispatchEvent('dblclick', {
    bubbles: true,
    button: 0,
    clientX: box.x + box.width / 2,
    clientY: box.y + box.height / 2,
  })
  await expect(page.getByTestId('node-palette')).toBeVisible()
}

test('wire 44 pack presentation updates live with exact fallback and no schema refetch', async ({ page }) => {
  await mockProjectPacks(page, ['proof'])
  const directoryBody = JSON.stringify({ packName: 'dinkster-image', version: '1.0.0', schemas: [{
    nodeType: 'dinkster.image.painter', schemaVersion: 1, schemaWireVersion: 2, schemaSignature: 'painter',
    schema: { displayName: 'Painter', category: 'image', body: [
      { kind: 'output', id: 'image', type: { kind: 'concrete', types: ['IMAGE'] } },
    ] },
  }] })
  let releaseDirectory!: () => void
  const directoryHeld = new Promise<void>((resolve) => { releaseDirectory = resolve })
  await page.route('https://registry.dinkster.org/static/schemas/index.json', async (route) => {
    await directoryHeld
    await route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { schemaVersion: 1, items: [{
      name: 'dinkster-image', publisher: 'dinkster', version: '1.0.0', displayName: 'Dinkster Image',
      platforms: ['linux'], url: 'packs/dinkster-image/1.0.0/schemas.json',
      digest: `sha256:${createHash('sha256').update(directoryBody).digest('hex')}`,
    }] } })
  })
  await page.route('https://registry.dinkster.org/static/packs/dinkster-image/1.0.0/schemas.json', (route) => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: directoryBody,
  }))
  let nodeRequests = 0
  let englishCatalogAvailable = true
  const localeRequests: string[] = []
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 502, body: 'isolated proof' }))
  await page.route('/api/nodes*', (route) => {
    nodeRequests += 1
    return route.fulfill({ json: {
      schemaVersion: 1,
      epoch: 1,
      dinkster: { version: 'wire44-proof', schemaWire: 2 },
      packs: {
        proof: {
          displayName: 'RAW proof pack',
          locales: { ...(englishCatalogAvailable ? { en: EN_DIGEST } : {}), zh: ZH_DIGEST },
          blueprints: [{ id: 'starter', name: 'RAW starter', digest: `sha256:${'c'.repeat(64)}` }],
        },
      },
      nodes: {
        'proof.localized': {
          schemaVersion: 2,
          displayName: 'RAW untranslated node',
          description: 'RAW untranslated description',
          category: 'proof',
          pack: 'proof',
          validate: [{ check: { formula: 'color == "red"' }, message: 'Choose red, not blue.', fixLabel: 'Use red',
            fix: [{ step: 'set', field: 'color', value: { value: 'red' } }] }],
          body: [
            {
              kind: 'input', id: 'color', label: 'RAW color', required: true,
              type: { kind: 'concrete', types: ['COMBO'] },
              widget: { type: 'COMBO', options: ['red', 'blue'] },
            },
            {
              kind: 'output', id: 'image', label: 'RAW image',
              type: { kind: 'concrete', types: ['IMAGE'] },
            },
          ],
        },
      },
    } })
  })
  await page.route('**/api/packs/proof/locales/**', (route) => {
    const digest = decodeURIComponent(route.request().url().slice(route.request().url().lastIndexOf('/') + 1))
    localeRequests.push(digest)
    return route.fulfill({ json: catalogs[digest] })
  })
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => {
    const registry = window.__dinksterTest?.app.backends.get()[0]?.registry.get() as unknown as RegistryView
    return registry?.resolve('proof.localized')?.displayName
  })).toBe('Localized Paint')
  const registryHash = await page.evaluate(() =>
    (window.__dinksterTest!.app.backends.get()[0]!.registry.get() as unknown as RegistryView).hash,
  )

  await openPalette(page)
  const search = page.getByTestId('palette-search')
  await search.fill('paint')
  const result = page.locator('[data-key="entry:proof.localized"]')
  await expect(result).toContainText('Localized Paint')
  await result.hover()
  // A later, higher-ranked catalog result must not take the hovered row's preview.
  releaseDirectory()
  await expect(page.locator('[data-key="entry:dinkster.image.painter"]')).toBeVisible()
  await expect(result).toHaveAttribute('aria-selected', 'true')
  const preview = page.getByTestId('search-preview')
  await expect(preview).toContainText('English fallback description from the pack catalog.')
  const drawing = preview.getByTestId('search-node-preview')
  await expect(drawing).toHaveAttribute('data-preview-ready', 'proof.localized')
  const englishDrawing = await drawing.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())
  await page.screenshot({ path: evidencePath('issue-457', 'pack-locale-overlay-en.png'), fullPage: true })
  const nodeRequestsBeforeLocaleChange = nodeRequests

  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as { readonly settings: { set(id: string, value: string): void } }
    app.settings.set('dinkster.locale', 'zh')
  })

  await search.fill('\u7ed8\u753b')
  await expect(result).toContainText('\u672c\u5730\u5316\u7ed8\u753b')
  await result.hover()
  await expect(preview).toContainText('English fallback description from the pack catalog.')
  await expect(preview.getByRole('heading')).toHaveText('\u672c\u5730\u5316\u7ed8\u753b')
  await expect.poll(() => drawing.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())).not.toBe(englishDrawing)
  const registryFacts = await page.evaluate(() => {
    const registry = window.__dinksterTest!.app.backends.get()[0]!.registry.get() as unknown as RegistryView
    const node = registry.resolve('proof.localized')!
    const input = node.body.find((item) => item.kind === 'input')
    return {
      hash: registry.hash,
      options: input?.kind === 'input' ? input.widget?.options['options'] : undefined,
      inputLabel: input?.displayName,
      outputLabel: node.body.find((item) => item.kind === 'output')?.displayName,
      blueprint: registry.packs?.get('proof')?.blueprints?.[0],
    }
  })
  expect(registryFacts.inputLabel).toBe('\u989c\u8272')
  expect(registryFacts.outputLabel).toBe('\u56fe\u50cf')
  expect(registryFacts.options).toEqual([
    { value: 'red', label: '\u7ea2\u8272' },
    { value: 'blue', label: 'Blue' },
  ])
  expect(registryFacts.blueprint).toMatchObject({
    id: 'starter', name: '\u5165\u95e8\u5de5\u4f5c\u6d41', digest: `sha256:${'c'.repeat(64)}`,
  })
  expect(registryFacts.hash).toBe(registryHash)
  expect(nodeRequests).toBe(nodeRequestsBeforeLocaleChange)
  expect(localeRequests).toEqual([EN_DIGEST, ZH_DIGEST])
  await page.screenshot({ path: evidencePath('issue-457', 'pack-locale-overlay-zh.png'), fullPage: true })

  await page.keyboard.press('Escape')
  const language = async (locale: string, englishName = 'Localized Paint') => {
    await page.evaluate((locale) => {
      const app = window.__dinksterTest!.app as unknown as { settings: { set(id: string, value: string): void } }
      app.settings.set('dinkster.locale', locale)
    }, locale)
    await expect.poll(() => page.evaluate(() => (window.__dinksterTest!.app.backends.get()[0]!.registry.get() as unknown as RegistryView | undefined)
      ?.resolve('proof.localized')?.displayName)).toBe(locale === 'en' ? englishName : '\u672c\u5730\u5316\u7ed8\u753b')
  }
  await language('en')
  expect(await page.evaluate(async () => window.__dinksterTest!.app.openDocument({
    format: 'dinkster-workflow', formatVersion: 1, lineage: 'translated-rule', root: 'g0',
    graphs: { g0: { id: 'g0', name: 'Translated rule', nextOrdinal: 2, nets: {}, reroutes: {}, links: {}, nodes: {
      paint: { id: 'paint', type: 'proof.localized', values: { color: 'blue' } },
    } } },
    view: { graphs: { g0: { nodes: { paint: { position: { x: 160, y: 120 } } } } } },
  }, 'Translated rule'))).toEqual([])
  await openRailPanel(page, 'Problems')
  const panel = page.getByTestId('problems-panel')
  const button = panel.getByTestId('problem-box-apply-problem-fix')
  await expect(panel).toContainText('Choose red, not blue.')
  await expect(button).toHaveText('Use red')
  await expect.poll(() => page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    const node = renderer.getScene().nodes.find((node) => node.id === 'paint')
    return node !== undefined && renderer.getNodeBadgeLayout(node).some((entry) => entry.badge.id === 'core.problem.warning')
  })).toBe(true)
  const point = await page.evaluate(() => {
    const renderer = window.__dinksterTest!.renderer!
    renderer.setViewport({ x: 0, y: 0, scale: 1 })
    const node = renderer.getScene().nodes.find((node) => node.id === 'paint')!
    const badge = renderer.getNodeBadgeLayout(node).find((entry) => entry.badge.id === 'core.problem.warning')!
    const canvas = document.querySelector('[data-testid=graph-canvas]')!.getBoundingClientRect()
    return { x: canvas.left + badge.x + badge.width / 2, y: canvas.top + badge.y + badge.height / 2 }
  })
  await page.mouse.click(point.x, point.y)
  await page.mouse.move(0, 0)
  const box = page.getByTestId('problem-box')
  await expect(box).toContainText('Choose red, not blue.')
  await expect(box.getByTestId('problem-box-apply-problem-fix')).toHaveText('Use red')
  await page.screenshot({ path: evidencePath('issue-1484', 'rule-message-fix-en.png'), fullPage: true })
  await language('zh')
  for (const surface of [panel, box]) {
    await expect(surface).toContainText('\u8bf7\u9009\u62e9\u7ea2\u8272\uff0c\u800c\u4e0d\u662f\u84dd\u8272\u3002')
    await expect(surface.getByTestId('problem-box-apply-problem-fix')).toHaveText('\u4f7f\u7528\u7ea2\u8272')
  }
  await page.screenshot({ path: evidencePath('issue-1484', 'rule-message-fix-zh.png'), fullPage: true })
  await button.click()
  const color = () => page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.doc.graphs.g0!.nodes.paint!.values.color)
  await expect.poll(color).toBe('red')
  expect(await page.evaluate(() => window.__dinksterTest!.app.activeTab()!.store.undo())).toBe(true)
  await expect.poll(color).toBe('blue')
  await expect(button).toHaveText('\u4f7f\u7528\u7ea2\u8272')
  // A locale change may refresh text, but cannot make an edited offer current again.
  await page.evaluate(() => window.__dinksterTest!.app.dispatchTo(window.__dinksterTest!.app.activeTab()!, {
    command: 'node.setValue', params: { graphId: 'g0', nodeId: 'paint', inputId: 'color', value: 'green' },
  }))
  await language('en')
  await expect(button).toHaveText('Use red')
  await button.click()
  await expect.poll(color).toBe('green')
  await expect(panel).toContainText('The workflow changed.')
  await expect(button).toHaveText('Check again')
  await button.click()
  await expect(button).toHaveText('Use red')
  await button.click()
  await expect.poll(color).toBe('red')

  // Without any matching catalog, switching away must remove the previous overlay.
  await language('zh')
  englishCatalogAvailable = false
  await page.reload()
  await waitForWorkspaceReady(page)
  await language('zh')
  await language('en', 'RAW untranslated node')
  expect(await page.evaluate(() => (window.__dinksterTest!.app.backends.get()[0]!.registry.get() as unknown as RegistryView)
    .resolve('proof.localized')!.validate![0])).toMatchObject({ message: 'Choose red, not blue.', fixLabel: 'Use red' })
})
