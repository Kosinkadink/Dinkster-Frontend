import { expect, test } from '../../e2e/shared-class-test.js'
import { build } from 'vite'
import solid from 'vite-plugin-solid'
import { fileURLToPath } from 'node:url'

test.use({ browserName: 'firefox', launchOptions: {} })

test('available tile pictures decode while missing files keep their fallback', async ({ page }) => {
  const bundle = await build({
    configFile: false,
    plugins: [solid()],
    build: {
      write: false,
      lib: {
        entry: fileURLToPath(new URL('./fixtures/tile-picture.tsx', import.meta.url)),
        name: 'tilePicture',
        formats: ['iife'],
      },
    },
  })
  const output = Array.isArray(bundle) ? bundle[0] : bundle
  if (!output || !('output' in output)) throw new Error('Missing tile bundle')
  const script = output.output.find((item) => item.type === 'chunk')
  if (!script) throw new Error('Missing tile script')
  await page.goto('/#projects')
  await page.addScriptTag({ content: script.code })
  await page.evaluate(() => {
    (window as typeof window & {
      tilePicture: typeof import('./fixtures/tile-picture.js')
    }).tilePicture.mount()
  })
  const present = page.getByRole('button', { name: 'Output 1', exact: true })
  const missing = page.getByRole('button', { name: 'Output 2', exact: true })
  await expect(present.locator('img')).toBeVisible()
  await expect.poll(() => present.locator('img').evaluateAll((images) =>
    images.length === 1 && (images[0] as HTMLImageElement).naturalWidth > 0,
  )).toBe(true)
  await expect(missing).toHaveText('File unavailable')
  await expect(present.locator('img')).toBeVisible()
})
