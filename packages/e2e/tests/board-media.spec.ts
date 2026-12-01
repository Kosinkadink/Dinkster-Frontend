import { readFile } from 'node:fs/promises'
import { expect, nativeTest as test, waitForWorkspaceReady } from './fixtures.js'

const backend = process.env['DINKSTER_NATIVE_BACKEND'] ?? 'http://127.0.0.1:8765'

test('adds existing mixed media at the Board Add point as one undo step without a system dialog', async ({ page, request }, testInfo) => {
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
  await page.goto('/?dinksterTheme=dark')
  await waitForWorkspaceReady(page)
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.settings.set('features.board.enabled', true)
    ;(app.commands.get('board.new') as { id: string; run(): void }).run()
  })
  const board = page.locator('.dinkster-board')
  const picker = page.getByRole('dialog', { name: 'Add to board', exact: true })
  let fileDialogs = 0
  page.on('filechooser', () => { fileDialogs++ })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 950 })
    const before = await page.evaluate(() => window.__dinksterTest!.app.boards.entries.get().at(-1)!.session.doc)
    await board.getByRole('button', { name: 'Add', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Media', exact: true }).click()
    await expect(picker).toBeVisible()
    const entries = picker.getByTestId('collection-entry')
    await expect(entries.filter({ hasText: 'Board video.webm' })).toBeVisible()
    await expect(entries.filter({ hasText: 'Board chimes.wav' })).toBeVisible()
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
    await page.screenshot({ path: testInfo.outputPath(`board-${width}.png`) })
    await page.evaluate(() => window.__dinksterTest!.app.boards.entries.get().at(-1)!.session.undo())
    await expect.poll(() => page.evaluate(() => window.__dinksterTest!.app.boards.entries.get().at(-1)!.session.doc)).toEqual(before)
  }
})
