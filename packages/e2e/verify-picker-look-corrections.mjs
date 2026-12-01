import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { chromium, expect } from '@playwright/test'

const frontend = process.env.DINKSTER_LOOKS_FRONTEND
const backend = process.env.DINKSTER_LOOKS_BACKEND
const root = process.env.DINKSTER_LOOKS_ROOT
const artifacts = process.env.DINKSTER_LOOKS_ARTIFACTS
assert.ok(frontend && backend && root && artifacts)
assert.ok(root.includes('/lanes/'))
for (const url of [frontend, backend]) {
  assert.equal(new URL(url).hostname, '127.0.0.1')
  assert.ok(!['3639', '5199'].includes(new URL(url).port))
}
await mkdir(artifacts, { recursive: true })
const mount = 'photography-studio-numbered-render-library'
const long = 'looks-renders-photography-study-000074.png'
const tall = 'looks-renders-portrait-study-000075.png'
const request = async (path, body, method = 'GET') => {
  const response = await fetch(new URL(path, backend), {
    method,
    signal: AbortSignal.timeout(30000),
    ...(body === undefined
      ? {}
      : {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
  })
  const text = await response.text()
  assert.ok(response.ok, `${method} ${path}: ${response.status} ${text}`)
  return JSON.parse(text)
}
const chunk = (kind, data) => {
  const payload = Buffer.concat([Buffer.from(kind), data])
  let crc = 0xffffffff
  for (const byte of payload) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  const size = Buffer.alloc(4),
    checksum = Buffer.alloc(4)
  size.writeUInt32BE(data.length)
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
  return Buffer.concat([size, payload, checksum])
}
const png = (width, height) => {
  const pixels = Buffer.alloc(height * (1 + width * 3))
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const offset = y * (1 + width * 3) + 1 + x * 3
      pixels[offset] = 40 + Math.round((x / width) * 130)
      pixels[offset + 1] = 65 + Math.round((y / height) * 100)
      pixels[offset + 2] = 110
    }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
if (process.env.DINKSTER_LOOKS_STAGE === 'seed') {
  const path = join(root, 'pictures')
  await mkdir(join(path, 'portraits'), { recursive: true })
  for (const [name, width, height] of [
    [long, 320, 180],
    [tall, 180, 420],
    ['tiny.png', 320, 180],
  ]) {
    await writeFile(join(path, 'portraits', name), png(width, height))
  }
  await request(
    '/api/mounts',
    { id: mount, path, mode: 'readwrite', kind: 'media/image' },
    'POST',
  )
  await request(
    '/api/mounts/projects/default',
    { mounts: [mount], inputMount: mount, outputMount: mount },
    'PUT',
  )
  process.exit(0)
}
const result = {
  completed: false,
  realMounts: true,
  registeredTestNode: true,
  captures: [],
  geometry: [],
  pageErrors: [],
}
const browser = await chromium.launch({ headless: true })
try {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 390, height: 667 },
    { width: 1440, height: 950 },
  ]) {
    const page = await browser.newPage({ viewport })
    page.setDefaultTimeout(30000)
    page.on('pageerror', (error) => result.pageErrors.push(error.message))
    const capture = async (name) => {
      await page.evaluate(() => document.fonts.ready)
      await page.mouse.move(0, 0)
      const dialog = page.locator('[data-modal="widget-asset"]')
      if (await dialog.isVisible()) {
        const geometry = await dialog.evaluate((element) => ({
          width: element.clientWidth,
          scrollWidth: element.scrollWidth,
          left: element.scrollLeft,
        }))
        assert.ok(
          geometry.scrollWidth <= geometry.width + 1,
          `${name}: horizontal overflow ${JSON.stringify(geometry)}`,
        )
        assert.equal(geometry.left, 0, `${name}: dialog scrolled sideways`)
      }
      const dock = page.getByTestId('assets-overlay')
      if (await dock.isVisible()) {
        const bounds = await dock.boundingBox()
        for (const control of [
          dock.locator('.asset-source-name'),
          dock.locator('.search-input-shell svg').first(),
        ]) {
          const box = await control.boundingBox()
          assert.ok(
            box &&
              box.x >= bounds.x &&
              box.x + box.width <= bounds.x + bounds.width,
            `${name}: mount label or search icon outside Assets dock`,
          )
        }
        assert.equal(
          await dock
            .getByTestId('collection-panel')
            .evaluate((element) => element.scrollLeft),
          0,
          `${name}: Assets dock scrolled sideways`,
        )
      }
      await page.screenshot({
        path: join(
          artifacts,
          `${name}-${viewport.width}-${viewport.height}.png`,
        ),
        animations: 'disabled',
      })
      result.captures.push(`${name}-${viewport.width}-${viewport.height}`)
    }
    try {
      await page.goto(new URL('/?dinksterTheme=dark', frontend).href)
      await page.waitForFunction(
        () => window.__dinksterTest?.app.registry.get() !== undefined,
      )
      await page.evaluate(async () => {
        const app = window.__dinksterTest.app
        app.registerSchemas([
          {
            type: 'PickerLookPictures',
            displayName: 'Pictures',
            category: 'test',
            source: 'v3',
            isOutputNode: false,
            body: [
              {
                kind: 'input',
                id: 'picture',
                type: { kind: 'concrete', name: 'ASSET' },
                optional: false,
                widget: {
                  widgetType: 'ASSET',
                  kind: 'media/image',
                  options: { accept: ['image/png'] },
                },
              },
            ],
          },
        ])
        await app.openDocument(
          {
            format: 'dinkster-workflow',
            formatVersion: 1,
            lineage: 'picker-look-pictures',
            root: 'g0',
            graphs: {
              g0: {
                id: 'g0',
                name: 'root',
                nodes: {
                  picture: {
                    id: 'picture',
                    type: 'PickerLookPictures',
                    values: { picture: null },
                  },
                },
                links: {},
                nets: {},
                reroutes: {},
                nextOrdinal: 2,
              },
            },
            view: {
              graphs: {
                g0: { nodes: { picture: { position: { x: 100, y: 100 } } } },
              },
            },
          },
          'Mounted picture choices',
        )
        app.dock.setOpen('right', false)
      })
      const needs = page.getByRole('dialog', {
        name: 'Project needs',
        exact: true,
      })
      if (await needs.isVisible())
        await needs.getByRole('button', { name: 'Close', exact: true }).click()
      const open = async () => {
        const point = await page.waitForFunction(() => {
          const renderer = window.__dinksterTest.renderer
          const node = renderer
            ?.getScene()
            .nodes.find((item) => item.id === 'picture')
          const row = node?.layout.rows.find(
            (item) => item.kind === 'widget' && item.inputId === 'picture',
          )
          const bounds = document
            .querySelector('[data-testid="graph-canvas"]')
            ?.getBoundingClientRect()
          if (!row || !bounds?.width || !bounds.height) return undefined
          renderer.setViewport({
            x: bounds.width / 2 - (node.x + node.layout.width / 2),
            y: bounds.height / 2 - (node.y + row.y + row.height / 2),
            scale: 1,
          })
          return {
            x: bounds.left + bounds.width / 2 + node.layout.width / 4,
            y: bounds.top + bounds.height / 2,
          }
        })
        const { x, y } = await point.jsonValue()
        await page.waitForFunction(
          ({ x, y }) =>
            document
              .elementFromPoint(x, y)
              ?.closest('[data-testid="graph-canvas"]'),
          { x, y },
        )
        await page.mouse.click(x, y)
        const quick = page.locator('[data-editor-surface="asset-quick-list"]')
        await expect(quick.getByTestId('collection-entry')).toHaveCount(3)
        return quick
      }
      const quick = await open()
      await expect(quick.locator('.collection-thumb').first()).toBeVisible()
      await capture('quick-long-names')
      await quick.getByRole('combobox').fill('no-picture-matches')
      await expect(quick.locator('.collection-state')).toBeVisible()
      const emptyAtStart = async (surface) => {
        const list = await surface
          .locator('.collection-state-list')
          .boundingBox()
        const block = await surface.locator('.collection-state').boundingBox()
        assert.ok(
          Math.abs(list.x - block.x) < 1 && Math.abs(list.y - block.y) < 1,
        )
      }
      await emptyAtStart(quick)
      await capture('quick-no-match')
      await quick.getByRole('combobox').fill('')
      await expect(quick.getByTestId('collection-entry')).toHaveCount(3)
      await quick
        .getByRole('button', { name: 'Browse folders', exact: true })
        .click()
      const editor = page.getByTestId('asset-editor')
      const dialog = page.locator('[data-modal="widget-asset"]')
      await expect(editor.getByTestId('collection-entry')).toHaveCount(3)
      await expect(editor.getByTestId('asset-apply')).toHaveCount(0)
      const initialHeight = (await dialog.boundingBox()).height
      await capture('opened-empty-field')
      const search = editor.getByTestId('collection-search')
      await search.fill('study')
      await search.focus()
      await expect(editor.getByTestId('collection-entry')).toHaveCount(2)
      assert.equal(
        await search.evaluate((input) => getComputedStyle(input).outlineStyle),
        'none',
      )
      await capture('focused-search')
      await search.fill('no-picture-matches')
      await expect(
        editor.getByText('No matching images', { exact: true }),
      ).toBeVisible()
      await emptyAtStart(editor)
      await capture('no-match')
      await search.fill('')
      const select = async (id, value) => {
        await editor.getByTestId(id).click()
        await page.locator(`[data-option-id="${value}"]`).click()
      }
      await select('asset-source-select', `mount:${mount}`)
      await editor
        .getByRole('radiogroup', { name: 'Folder depth' })
        .getByText('This folder', { exact: true })
        .click()
      await editor
        .getByTestId('collection-entry')
        .filter({ hasText: 'portraits' })
        .click()
      await expect(editor.getByTestId('collection-entry')).toHaveCount(3)
      await capture('long-mount-folder-opened')
      await select('asset-source-select', 'all-mounts')
      await expect(editor.getByTestId('collection-entry')).toHaveCount(3)
      const longTile = editor
        .getByTestId('collection-entry')
        .filter({ has: page.locator(`[data-tooltip-label="${long}"]`) })
      await expect(longTile).toHaveCount(1)
      const title = longTile.locator('.collection-title')
      await expect(title).toHaveText(/\.\.\.000074\.png$/)
      await expect(
        editor.locator('.collection-title').filter({ hasText: 'tiny.png' }),
      ).toHaveText('tiny.png')
      const recordListSpace = async (name) => {
        if (viewport.width < 560) {
          await expect
            .poll(async () =>
              editor.getByTestId('collection-items').evaluate((list) => {
                const bounds = list.getBoundingClientRect()
                const rows = [
                  ...list.querySelectorAll('[data-testid="collection-entry"]'),
                ].map((row) => row.getBoundingClientRect())
                const required = list.classList.contains('grid')
                  ? Math.max(...rows.map((row) => row.height))
                  : rows[Math.min(3, rows.length) - 1].bottom - rows[0].top
                return bounds.height >= required
              }),
            )
            .toBe(true)
        }
        await editor.getByTestId('collection-items').evaluate((list) => {
          list.scrollTop = 0
        })
        result.geometry.push({
          name,
          viewport,
          list: await editor.getByTestId('collection-items').boundingBox(),
          rows: await editor
            .getByTestId('collection-entry')
            .evaluateAll((rows) =>
              rows.map((row) => ({
                top: row.getBoundingClientRect().top,
                bottom: row.getBoundingClientRect().bottom,
              })),
            ),
          card: await editor
            .getByTestId('asset-selection-summary')
            .boundingBox(),
          image: await editor.locator('img.asset-preview').boundingBox(),
        })
        await capture(name)
        if (viewport.height === 667) {
          await editor
            .getByTestId('asset-selection-remove')
            .scrollIntoViewIfNeeded()
          await expect(
            editor.getByTestId('asset-selection-remove'),
          ).toBeInViewport()
          await expect(
            editor.getByTestId('asset-preview-caption'),
          ).toBeInViewport()
          await capture(`${name}-card`)
          await editor.locator('.asset-editor-scroll').evaluate((scroll) => {
            scroll.scrollTop = 0
          })
        }
      }
      await longTile.click()
      await expect(editor.getByTestId('asset-preview-caption')).toHaveText(
        '320 x 180',
      )
      await recordListSpace('selected-wide-picture')
      const selectedHeight = (await dialog.boundingBox()).height
      if (viewport.width < 560) assert.equal(selectedHeight, initialHeight)
      result.geometry.push({
        width: viewport.width,
        initialHeight,
        selectedHeight,
        card: await editor.getByTestId('asset-selection-summary').boundingBox(),
        image: await editor.locator('img.asset-preview').boundingBox(),
      })
      await editor
        .getByTestId('collection-entry')
        .filter({ has: page.locator(`[data-tooltip-label="${tall}"]`) })
        .click()
      await expect(editor.getByTestId('asset-preview-caption')).toHaveText(
        '180 x 420',
      )
      await recordListSpace('selected-tall-picture')
      await editor
        .getByRole('radiogroup', { name: 'File view' })
        .getByText('Names', { exact: true })
        .click()
      await recordListSpace('names-tall-picture')
      await editor
        .getByTestId('collection-entry')
        .filter({ hasText: '000074.png' })
        .click()
      await expect(editor.getByTestId('asset-preview-caption')).toHaveText(
        '320 x 180',
      )
      await recordListSpace('names-wide-picture')
      await editor.getByTestId('asset-apply').click()
      await expect(dialog).toBeHidden()
      const reopened = await open()
      await reopened
        .getByRole('button', { name: 'Browse folders', exact: true })
        .click()
      await expect(editor.getByTestId('collection-entry')).toHaveCount(3)
      await editor.getByTestId('asset-selection-remove').click()
      await expect(editor.getByTestId('asset-apply')).toHaveText('Use none')
      await expect(editor.getByTestId('asset-apply')).toBeEnabled()
      await capture('empty-selection-stored-field')
      await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
      if (process.env.DINKSTER_LOOKS_PICKER_ONLY === '1') continue
      await page.getByTestId('assets-toggle').click()
      const assets = page.getByTestId('assets-overlay')
      await assets.getByTestId('collection-search').fill('png')
      await expect(assets.getByTestId('collection-entry')).toHaveCount(3)
      await assets
        .getByRole('button', { name: 'Pictures', exact: true })
        .click()
      await capture('assets-pictures')
      await assets
        .getByTestId('collection-entry')
        .filter({ hasText: '000074.png' })
        .click()
      await capture('assets-selected')
      await assets.getByRole('button', { name: 'Names', exact: true }).click()
      await capture('assets-names')
    } catch (error) {
      await capture('failed')
      throw error
    } finally {
      await page.close()
    }
  }
  assert.deepEqual(result.pageErrors, [])
  result.completed = true
} finally {
  await writeFile(
    join(artifacts, 'picker-look-result.json'),
    JSON.stringify(result, null, 2),
  )
  await browser.close()
}
