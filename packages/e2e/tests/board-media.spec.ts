import { readFile } from 'node:fs/promises'
import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'
import { waitForProductFonts } from '../visual.js'

const backend = process.env['DINKSTER_NATIVE_BACKEND'] ?? 'http://127.0.0.1:8765'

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
