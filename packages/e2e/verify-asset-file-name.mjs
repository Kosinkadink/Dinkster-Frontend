import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const frontend = process.env.DINKSTER_PREVIEW_FRONTEND
const artifacts = process.env.DINKSTER_PREVIEW_ARTIFACTS
assert.ok(frontend && artifacts, 'Set DINKSTER_PREVIEW_FRONTEND and ARTIFACTS')
await mkdir(artifacts, { recursive: true })
const result = {
  surface: 'production canvas gallery fixture',
  states: [],
  pageErrors: [],
}
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
page.on('pageerror', (error) => result.pageErrors.push(error.message))
await page.addInitScript(() => {
  window.__fileNameDraws = []
  const fill = CanvasRenderingContext2D.prototype.fillText
  CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
    if (text.endsWith('.wav'))
      window.__fileNameDraws.push({ canvas: this.canvas, text })
    return fill.call(this, text, ...args)
  }
})
try {
  await page.goto(new URL('/?page=row-file-previews#canvas', frontend).href)
  for (const title of [
    'Long sound name',
    'Short sound name',
    'Narrow sound name',
  ]) {
    const card = page
      .locator('figure')
      .filter({ has: page.locator('figcaption', { hasText: title }) })
    const canvas = card.locator('canvas')
    await expect(canvas).toHaveAttribute('data-ready', 'file-preview-dark')
    const text = await canvas.evaluate(
      (canvas) =>
        window.__fileNameDraws.filter((draw) => draw.canvas === canvas).at(-1)
          ?.text,
    )
    assert.ok(text, `No sound name drawn for ${title}`)
    if (title === 'Short sound name') assert.equal(text, 'tone.wav')
    else {
      const [beginning, ending] = text.split('...')
      assert.ok(beginning?.length && ending?.endsWith('.wav'), text)
      assert.ok('design-test-tone-2s.wav'.startsWith(beginning), text)
      assert.ok('design-test-tone-2s.wav'.endsWith(ending), text)
      assert.notEqual(text, 'design-test-tone-2s.wav')
    }
    result.states.push({ title, text, bounds: await canvas.boundingBox() })
    await card.screenshot({
      path: join(artifacts, `${title.toLowerCase().replaceAll(' ', '-')}.png`),
    })
  }
  assert.deepEqual(result.pageErrors, [])
  result.completed = true
} catch (error) {
  result.failure = String(error)
  await page
    .screenshot({ path: join(artifacts, 'file-name-failed.png') })
    .catch(() => {})
  throw error
} finally {
  await writeFile(
    join(artifacts, 'file-name-result.json'),
    JSON.stringify(result, null, 2),
  )
  await browser.close()
}
