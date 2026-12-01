import { readFile } from 'node:fs/promises'
import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'
import { waitForProductFonts } from '../visual.js'
import type { BoardCardItem } from '@dinkster/core'
import type { DinksterConnection } from '@dinkster/client'

const backend = process.env['DINKSTER_NATIVE_BACKEND'] ?? 'http://127.0.0.1:8765'

test('Board asset quick lists browse, clear and undo without starting a Board gesture', async ({ page, request }) => {
  const response = await request.post(`${backend}/api/assets?scope=local&mount=output&name=picker-${Date.now()}.webm`, {
    data: await readFile(new URL('../fixtures/media-overlay/visible-2s.webm', import.meta.url)),
    headers: { 'Content-Type': 'video/webm' },
  })
  expect(response.ok(), await response.text()).toBe(true)
  const { asset } = await response.json()
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page)
  const cardId = await page.evaluate(async (asset) => {
    const app = window.__dinksterTest!.app
    const owner = app.backends.get()[0]!
    app.registerSchemas([{ type: 'BoardVideoPicker', displayName: 'Video picker', category: 'test', source: 'v3', isOutputNode: false,
      body: [{ kind: 'input', id: 'file', optional: false, type: { kind: 'concrete', name: 'ASSET' },
        widget: { widgetType: 'ASSET', kind: 'media/video', options: { accept: ['video/*'] }, allowUpload: true } }],
    }])
    const source = { format: 'dinkster-workflow', formatVersion: 1, lineage: 'board-picker', root: 'g0',
      graphs: { g0: { id: 'g0', name: 'Video', nodes: { n0: { id: 'n0', type: 'BoardVideoPicker', values: { file: asset } } },
        links: {}, nets: {}, reroutes: {}, nextOrdinal: 1 } }, view: { graphs: {} },
      ext: { 'dinkster.exposed': [{ graphId: 'g0', nodeId: 'n0', inputId: 'file' }] } }
    const connection = owner.connection as DinksterConnection
    const digest = await connection.uploadAsset(JSON.stringify(source))
    const record = await connection.createLibraryRecord({ scope: 'local', name: `Video picker ${Date.now()}`, digest,
      mediaType: 'application/x-dinkster-workflow+json', labels: ['workflow'] })
    app.settings.set('features.board.enabled', true)
    await (app.commands.get('board.new') as { run(): Promise<void> }).run()
    const board = app.boards.entries.get().at(-1)!
    const added = board.session.dispatch({ command: 'board.item.add', params: { items: [{ kind: 'workflow',
      source: { kind: 'library', recordId: record.id }, name: 'Video picker', values: {},
      rect: { x: 120, y: 100, width: 340, height: 220 } }] } })
    if (!added.ok) throw new Error(JSON.stringify(added.diagnostics))
    app.dock.setOpen('right', false)
    return added.created[0]!
  }, asset)
  const board = page.getByRole('region', { name: 'Board', exact: true })
  const field = board.locator('.dinkster-asset-field')
  await expect(field).toContainText(asset.name)
  await field.click()
  await page.getByRole('button', { name: 'Browse folders', exact: true }).click()
  const picker = page.getByTestId('asset-editor')
  await expect(picker).toBeVisible()
  await picker.locator('.dinkster-segment').filter({ has: page.getByRole('radio', { name: 'List', exact: true }) }).click()
  const selected = picker.getByRole('option').filter({ hasText: asset.name })
  await expect(selected).toHaveAttribute('aria-selected', 'true')
  const before = await page.evaluate(() => window.__dinksterTest!.app.boards.entries.get().at(-1)!.session.doc)
  await selected.click()
  await expect(page.getByTestId('asset-apply')).toHaveText('Use none')
  await page.getByTestId('asset-apply').click()
  await expect(picker).toHaveCount(0)
  await expect(field).toContainText('Choose video')
  expect(await page.evaluate((id) => {
    const item = window.__dinksterTest!.app.boards.entries.get().at(-1)!.session.doc.items[id] as BoardCardItem
    return item.values[JSON.stringify(['g0', 'n0', 'file'])]
  }, cardId)).toBeNull()
  await board.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(field).toContainText(asset.name)
  expect(await page.evaluate(() => window.__dinksterTest!.app.boards.entries.get().at(-1)!.session.doc)).toEqual(before)
  await field.click()
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-editor-surface="asset-quick-list"]')).toHaveCount(0)
  await field.click()
  await board.getByRole('button', { name: 'Select', exact: true }).click()
  await expect(page.locator('[data-editor-surface="asset-quick-list"]')).toHaveCount(0)
})

test('adds existing mixed media at the Board Add point as one undo step without a system dialog', async ({ browser, request }, testInfo) => {
  for (const [name, mediaType, path] of [
    ['Board landscape.png', 'image/png', 'fixtures/media-overlay/with_metadata.png'],
    ['Board video.webm', 'video/webm', 'fixtures/media-overlay/visible-2s.webm'],
    ['Board chimes.wav', 'audio/wav', '../ui/gallery/public/board/chimes.wav'],
  ]) {
    const response = await request.post(`${backend}/api/assets?scope=local&mount=output&name=${encodeURIComponent(name!)}`, {
      data: await readFile(new URL(`../${path!}`, import.meta.url)), headers: { 'Content-Type': mediaType! },
    })
    expect(response.ok(), await response.text()).toBe(true)
  }
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 950 }, baseURL: testInfo.project.use.baseURL! })
    const board = page.locator('.dinkster-board')
    const picker = page.getByRole('dialog', { name: 'Add to board', exact: true })
    let fileDialogs = 0
    page.on('filechooser', () => { fileDialogs++ })
    await page.goto('/?dinksterTheme=dark')
    await waitForWorkspaceReady(page)
    await page.getByRole('button', { name: 'Close Inspector panels', exact: true }).click()
    await expect(page.getByRole('complementary', { name: 'Inspector panels', exact: true })).toHaveCount(0)
    await page.evaluate(() => {
      const app = window.__dinksterTest!.app
      app.settings.set('features.board.enabled', true)
      ;(app.commands.get('board.new') as { id: string; run(): void }).run()
    })
    const before = await page.evaluate(() => window.__dinksterTest!.app.boards.entries.get().at(-1)!.session.doc)
    const insertion = await board.evaluate((element) => {
      const bounds = element.getBoundingClientRect()
      const world = element.querySelector<SVGGElement>('.dinkster-board-world > g')!
      const point = new DOMPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2)
        .matrixTransform(world.getScreenCTM()!.inverse())
      return { x: point.x, y: point.y }
    })
    await board.getByRole('button', { name: 'Add media', exact: true }).click()
    await expect(picker).toBeVisible()
    await expect(picker.getByTestId('collection-entry').filter({ hasText: 'Board chimes.wav' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(picker).toHaveCount(0)
    await board.getByRole('button', { name: 'Add', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Media', exact: true }).click()
    await expect(picker).toBeVisible()
    const entries = picker.getByTestId('collection-entry')
    await expect(entries.filter({ hasText: 'Board video.webm' })).toBeVisible()
    await expect(entries.filter({ hasText: 'Board chimes.wav' })).toBeVisible()
    await waitForProductFonts(page)
    await page.screenshot({ path: testInfo.outputPath(`chooser-${width}.png`) })
    await entries.filter({ hasText: 'Board landscape.png' }).click()
    await entries.filter({ hasText: 'Board chimes.wav' }).click()
    await picker.getByRole('button', { name: 'Use 2 files', exact: true }).click()
    await expect(picker).toHaveCount(0)
    await expect(board.locator('[data-board-item]')).toHaveCount(2)
    expect(fileDialogs).toBe(0)
    const items = await page.evaluate(() => Object.values(window.__dinksterTest!.app.boards.entries.get().at(-1)!.session.doc.items))
    expect(items.map((item) => item.kind).sort()).toEqual(['picture', 'sound'])
    expect(items.flatMap((item) => 'asset' in item ? [item.asset.name] : []).sort()).toEqual(['Board chimes.wav', 'Board landscape.png'])
    expect(items[0]!.rect.x).toBeCloseTo(insertion.x)
    expect(items[0]!.rect.y).toBeCloseTo(insertion.y)
    await page.getByTestId('canvas-fit-view').click()
    await expect.poll(() => board.locator('img').evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true)
    await expect.poll(() => board.locator('audio').evaluate((audio: HTMLAudioElement) => audio.readyState >= 1)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`board-${width}.png`) })
    await page.evaluate(() => window.__dinksterTest!.app.boards.entries.get().at(-1)!.session.undo())
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.boards.entries.get().at(-1)!.session.doc)).toEqual(before)
    await page.close()
  }
})
