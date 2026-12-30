import { expect, test, type Page } from '../../e2e/shared-class-test.js'
import { fileURLToPath } from 'node:url'
import { readFile } from 'node:fs/promises'
import { chooseOption } from '../../e2e/choices.js'
import {
  canvasGalleryPages,
  galleryWidgetInputs,
} from '../../canvas/gallery/fixtures.js'

const sideList = (page: Page) =>
  page.getByRole('navigation', { name: 'Main navigation', exact: true })

const pageLink = (page: Page, id: string) =>
  sideList(page).locator(`a[href="?page=${id}#canvas"]`)

/** Opens a page the way a person does: its heading if closed, then the page. */
async function choosePage(page: Page, id: string) {
  const link = pageLink(page, id)
  if (!(await link.isVisible())) {
    const listId = await link.evaluate(
      (element) => element.closest('.dinkster-nav-pages')!.id,
    )
    await sideList(page).locator(`button[aria-controls="${listId}"]`).click()
  }
  await link.click()
  await expect(link).toHaveAttribute('aria-current', 'page')
}

/** Opens a page by its own link. */
const openPage = (page: Page, id: string, _theme: 'dark' = 'dark') =>
  page.goto(`/?page=${id}#canvas`)

test('the ruler zooms at the pointer and pans without seeking or editing', async ({ page }) => {
  await openPage(page, 'in-node-editors')
  const card = page.getByTestId('in-node-editor-trim-long').locator('..')
  const ruler = card.locator('.dinkster-trim-ruler')
  const overview = card.getByRole('slider', { name: 'Visible window', exact: true })
  const wheel = (deltaX: number, deltaY: number, shiftKey = false) => ruler.evaluate((element, input) => {
    const rect = element.getBoundingClientRect()
    return element.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, clientX: rect.left + rect.width / 4, ...input,
    }))
  }, { deltaX, deltaY, shiftKey })
  const offset = async () => Number(await overview.getAttribute('aria-valuenow'))
  expect(await wheel(0, 100)).toBe(false)
  expect(await wheel(0, -100)).toBe(false)
  const limit = Number(await overview.getAttribute('aria-valuemax'))
  expect(limit).toBeGreaterThan(0)
  expect(await offset()).toBeCloseTo(limit / 4, -1)
  await wheel(0, 20, true)
  expect(await offset()).toBeGreaterThan(limit / 4)
  await wheel(-20, 0)
  expect(await offset()).toBeCloseTo(limit / 4, -1)
  expect(Number(await overview.getAttribute('aria-valuemax'))).toBe(limit)
  await expect(ruler).toHaveAttribute('aria-valuenow', '750')
  await expect(card).toContainText('Keeps 12:30 to 12:40, 300 frames')
})

test('both grips remain reachable for one frame in a 25-minute video', async ({ page }) => {
  await openPage(page, 'in-node-editors')
  const card = page.getByTestId('in-node-editor-trim-long-frame').locator('..')
  const start = card.getByRole('slider', { name: 'Trim picture: start' })
  const end = card.getByRole('slider', { name: 'Trim picture: end' })
  const options = card.getByRole('button', { name: 'Timeline zoom' })
  await expect(card.getByText('Keeps 1 frame', { exact: true })).toBeVisible()
  for (const preset of ['Full video', 'Fit selection']) {
    await options.click()
    await page.getByRole('menuitem', { name: preset }).click()
    await expect(options).toHaveText(preset === 'Full video' ? '1\u00d7' : '30000\u00d7')
    await expect(card.locator('.dinkster-trim-zoom')).toContainText(preset === 'Full video' ? '25:00' : '0:00.050')
    await expect(start).toHaveAttribute('aria-valuetext', '22500 frames')
    await expect(end).toHaveAttribute('aria-valuetext', '22501 frames')
    await start.click()
    await end.click()
  }
  await start.press('ArrowLeft')
  await expect(start).toHaveAttribute('aria-valuetext', '22499 frames')
  await options.click()
  await page.getByRole('menuitem', { name: 'Full video' }).click()
  await end.press('Shift+ArrowRight')
  await expect(end).toHaveAttribute('aria-valuetext', '22511 frames')
  await end.press('Shift+ArrowLeft')
  await start.press('ArrowRight')
  const drag = async (selector: string, dx: number) => {
    const box = (await card.locator(selector).boundingBox())!
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y, { steps: 4 })
    await page.mouse.up()
  }
  await drag('[data-handle="start"]', -20)
  expect(Number(await start.getAttribute('aria-valuenow'))).toBeLessThan(22500)
  await expect(end).toHaveAttribute('aria-valuenow', '22501')
  await drag('[data-handle="start"]', 24)
  await expect(start).toHaveAttribute('aria-valuenow', '22500')
  await drag('[data-handle="end"]', 20)
  const expanded = Number(await end.getAttribute('aria-valuenow'))
  expect(expanded).toBeGreaterThan(22501)
  await drag('.dinkster-trim-knob', -10)
  const position = Number(await card.locator('.dinkster-trim-ruler').getAttribute('aria-valuenow'))
  expect(position).toBeGreaterThan(22500)
  expect(position).toBeLessThan(expanded - 1)
  await expect(start).toHaveAttribute('aria-valuenow', '22500')
  await expect(end).toHaveAttribute('aria-valuenow', String(expanded))
})

test('canvas list retries stay compact and warnings align with the first text line', async ({ page }) => {
  await openPage(page, 'row-lists')
  for (const id of ['stale', 'failed']) {
    const card = page.getByTestId(`row-list-${id}`)
    await card.scrollIntoViewIfNeeded()
    const status = card.locator('.dinkster-canvas-list-status')
    await status.locator('.dinkster-canvas-list-status-text').evaluate((element) => {
      element.textContent = 'Could not refresh options for the selected model. The previous answer is still available.'
    })
    const retry = status.getByRole('button', { name: 'Retry', exact: true })
    await expect(retry).toBeEnabled()
    await expect(retry).toHaveAttribute('data-tooltip-label', 'Retry')
    const geometry = await status.evaluate((element) => {
      const text = element.querySelector('.dinkster-canvas-list-status-text')!
      const icon = element.querySelector('svg')!.getBoundingClientRect()
      const button = element.querySelector('button')!.getBoundingClientRect()
      const box = text.getBoundingClientRect()
      const line = parseFloat(getComputedStyle(text).lineHeight)
      const padding = parseFloat(getComputedStyle(text).paddingTop)
      const firstLine = box.y + padding + line / 2
      return {
        width: button.width, height: button.height, lines: (box.height - padding * 2) / line,
        iconOffset: icon.y + icon.height / 2 - firstLine,
        buttonOffset: button.y + button.height / 2 - (box.y + box.height / 2),
        buttonTop: button.y - element.getBoundingClientRect().y,
      }
    })
    expect(geometry.lines).toBeGreaterThan(1)
    expect(geometry.width).toBe(24)
    expect(geometry.height).toBe(24)
    expect(Math.abs(geometry.iconOffset)).toBeLessThan(1)
    expect(Math.abs(geometry.buttonOffset)).toBeLessThan(1)
    expect(geometry.buttonTop).toBeGreaterThanOrEqual(0)
  }
})

test('project header failures align the icon with the first line and center retry on all lines', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-dinkster-app', '')
    document.documentElement.removeAttribute('data-density')
  })
  await page.evaluate(async () => {
    const fixtureUrl = '/warning-alignment.js'
    const fixture = await import(fixtureUrl) as typeof import('./fixtures/warning-alignment.js')
    fixture.mountProjectHeader()
  })
  await page.evaluate(() => document.fonts.ready)
  for (const width of [256, 700]) {
    await page.locator('main').evaluate((element, width) => { element.style.width = `${width}px` }, width)
    const measured = await page.locator('.dinkster-inline-problem').evaluate((element) => {
      const range = document.createRange()
      range.selectNodeContents(element.querySelector(':scope > span')!)
      const lines = [...range.getClientRects()]
      const first = lines[0]!
      const center = first.y + first.height / 2
      const icon = element.querySelector('svg')!.getBoundingClientRect()
      const retry = element.querySelector('button')!.getBoundingClientRect()
      const next = element.closest('header')!.nextElementSibling!.getBoundingClientRect()
      return { lines: lines.length, iconOffset: icon.y + icon.height / 2 - center,
        retryOffset: retry.y + retry.height / 2 - (first.y + lines.at(-1)!.bottom) / 2,
        bottom: Math.max(retry.bottom, lines.at(-1)!.bottom), next: next.top }
    })
    expect(measured.lines).toBe(width === 256 ? 2 : 1)
    expect(Math.abs(measured.iconOffset)).toBeLessThan(1)
    expect(Math.abs(measured.retryOffset)).toBeLessThan(1)
    expect(measured.bottom).toBeLessThanOrEqual(measured.next)
  }
})

test('warning messages keep their icons beside the first line with and without actions', async ({ page }) => {
  await page.goto('/')
  await page.addStyleTag({ content: await readFile(new URL('../app-styles/styles/activity.css', import.meta.url), 'utf8') })
  await page.addStyleTag({ content: 'main > section { width: 320px; } .problem-box, .button-box { position: static; } .dinkster-toast { position: static; width: 320px; }' })
  await page.evaluate(async () => {
    const fixtureUrl = '/warning-alignment.js'
    const fixture = await import(fixtureUrl) as typeof import('./fixtures/warning-alignment.js')
    fixture.mount()
  })
  await page.evaluate(() => document.fonts.ready)
  await expect.poll(() => page.locator('main > section [data-message-actions]').evaluateAll((actions) =>
    actions.filter((action) => !action.closest('[data-message-measuring]')).every((action) =>
      action.parentElement!.hasAttribute('data-actions-below') && action.parentElement!.hasAttribute('data-message-wrapped'),
    ),
  )).toBe(true)
  await expect(page.locator('#single-line-dismiss .dinkster-message:visible'))
    .toHaveAttribute('data-message-wrapped', 'false')
  const offsets = await page.locator('main > section').evaluateAll((sections) => sections.map((section) => {
    const icon = section.querySelector('svg')!.getBoundingClientRect()
    const text = section.querySelector('.dinkster-canvas-editor-note-summary, [data-message-copy], .dinkster-message-copy, .dinkster-panel-message-copy, .problem-box-text, .button-box-lines') ?? section.querySelector('svg')!.parentElement!
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      if (!walker.currentNode.textContent?.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(walker.currentNode)
      const line = range.getClientRects()[0]!
      return { id: section.id, offset: icon.y + icon.height / 2 - line.y - line.height / 2 }
    }
    throw new Error(`No warning text in ${section.id}`)
  }))
  expect(offsets).toHaveLength(12)
  for (const { id, offset } of offsets) expect(Math.abs(offset), id).toBeLessThan(1)
})

test('video editors draw and seek the browser rendition when the original cannot play', async ({ page }) => {
  await page.route('**/original.mkv', (route) => route.fulfill({ contentType: 'video/x-matroska', body: 'unplayable video' }))
  await page.route('**/browser-video', (route) => route.fulfill({
    contentType: 'video/mp4', path: fileURLToPath(new URL('./fixtures/media-picture.mp4', import.meta.url)),
  }))
  await openPage(page, 'row-states')
  await page.evaluate(async () => {
    const fixtureUrl = '/media-picture.js'
    const fixture = await import(fixtureUrl) as typeof import('./fixtures/media-picture.js')
    const browser = window as typeof window & {
      mediaPictureFixture: typeof import('./fixtures/media-picture.js')
      mediaPictureState?: ReturnType<typeof import('./fixtures/media-picture.js').mount>
    }
    browser.mediaPictureFixture = fixture
    browser.mediaPictureState = fixture.mount('/original.mkv', '/browser-video')
  })
  const pixel = () => page.locator('.dinkster-media-picture canvas').evaluate((element) => {
    const canvas = element as HTMLCanvasElement
    return Array.from(canvas.getContext('2d')!.getImageData(20, 20, 1, 1).data).slice(0, 3)
  })
  await expect.poll(async () => {
    const [red, green, blue] = await pixel()
    return red! > 240 && green! < 10 && blue! < 10
  }).toBe(true)
  await expect(page.locator('output')).toHaveText('10 thumbnails')
  await page.evaluate(() => (window as typeof window & {
    mediaPictureState: ReturnType<typeof import('./fixtures/media-picture.js').mount>
  }).mediaPictureState.setSeek(144))
  await expect.poll(async () => {
    const [red, green, blue] = await pixel()
    return red! < 10 && green! < 10 && blue! > 240
  }).toBe(true)
  // A remount must restore the strip before the new playback blob can load.
  expect(await page.evaluate(() => {
    const { mediaPictureFixture, mediaPictureState } = window as typeof window & {
      mediaPictureFixture: typeof import('./fixtures/media-picture.js')
      mediaPictureState: ReturnType<typeof import('./fixtures/media-picture.js').mount>
    }
    mediaPictureState.dispose()
    const warm = mediaPictureFixture.mount('/original.mkv', '/browser-video')
    const restored = warm.thumbnails()
    warm.dispose()
    const other = mediaPictureFixture.mount('/replacement.mkv', '/browser-video')
    const replacement = other.thumbnails()
    other.dispose()
    return { restored, replacement }
  })).toEqual({ restored: 10, replacement: 0 })
})

test('Field names use the unused room before their drawn values', async ({ page }) => {
  await openPage(page, 'row-states')
  await page.evaluate(() => document.fonts.ready)
  await page.evaluate(async () => {
    const fixtureUrl = '/row-labels.js'
    const browser = window as typeof window & {
      rowLabelsFixture: typeof import('./fixtures/row-labels.js')
    }
    browser.rowLabelsFixture = await import(fixtureUrl)
  })
  const { samples, policies, places, idle, edits } = await page.evaluate(() => (window as typeof window & {
    rowLabelsFixture: typeof import('./fixtures/row-labels.jsx')
  }).rowLabelsFixture.mount())
  const strength = samples.find((sample) => sample.width === 153 && sample.kind === 'Number' && sample.label === 'strength' && sample.value === 0.75)!
  expect(strength.draws.map((draw) => draw.text)).toContain('strength')
  expect(strength.draws.map((draw) => draw.text)).toContain('0.75')
  for (const sample of samples) {
    const name = sample.draws.find((draw) => draw.align === 'left')!
    const value = sample.draws.find((draw) => draw.align === 'right')!
    if (value.text !== '') expect(value.left - name.right, `${sample.kind}, ${sample.width}, ${sample.label}`).toBeGreaterThanOrEqual(5)
    if (name.text.endsWith('...')) expect(name.text.slice(0, -3).replace(/\s/g, '').length).toBeGreaterThanOrEqual(3)
  }
  for (const sample of [...samples, ...policies]) {
    for (const draw of sample.draws) expect(draw.text).not.toMatch(/\s\.\.\./)
  }
  for (const sample of policies.filter((sample) => sample.width === 220)) {
    const name = sample.draws.find((draw) => draw.align === 'left')!.text
    expect(name === sample.label).toBe(sample.label.length <= 6)
  }
  const wholeValue = policies.find((sample) => sample.label === 'choice' && sample.width === 130)!
  expect(wholeValue.draws.find((draw) => draw.align === 'right')!.text).toBe('abcdefghijk')
  expect(wholeValue.draws.find((draw) => draw.align === 'left')!.text).not.toBe('choice')
  const noRoom = policies.find((sample) => sample.label === 'choice' && sample.width === 95)!
  expect(noRoom.draws.find((draw) => draw.align === 'left')!.text).not.toBe('choice')
  for (const sample of policies.filter((sample) => sample.label === 'populated')) {
    expect(sample.draws.map((draw) => draw.text)).toContain('populated')
    const value = sample.width === 168 ? Array.isArray(sample.value) ? '3 selected' : '3 lines'
      : Array.isArray(sample.value) ? 'DPM++ 2M SDE, Euler, DPM++ 2M' : '# Heading (3 lines)'
    expect(sample.draws.find((draw) => draw.align === 'right')!.text).toBe(value)
  }
  const files = (width: number) => policies.find((sample) => sample.label === 'files' && sample.width === width)!.draws.map((draw) => draw.text)
  expect(files(150)).toContain('5 assets')
  expect(files(300)).toEqual(expect.arrayContaining(['files', 'a.png', 'clip.webm +3']))
  expect(files(600)).toEqual(expect.arrayContaining(['files', 'a.png', 'clip.webm', 'c.png', 'd.png', 'e.png']))
  for (const place of places) {
    const runs = [...place.draws].sort((a, b) => a.left - b.left)
    expect(runs[0]!.text).toMatch(/^Loading/)
    expect(runs[0]!.left, `Place at width ${place.width}`).toBeGreaterThanOrEqual(22 - 0.001)
    expect(Math.max(...runs.map((run) => run.right))).toBeLessThanOrEqual(place.width - 26 + 0.001)
    if (place.width > 124) expect(runs.map((run) => run.text).join('')).toMatch(/^Loading folders\.\.\.\//)
  }
  for (const name of edits) expect(name).toBe(idle)
  for (const [kind, name] of [['number', 'Width'], ['text', 'Caption'], ['multiline', 'Notes'], ['asset', 'Image']] as const) {
    await page.evaluate((kind) => (window as typeof window & {
      rowLabelsFixture: typeof import('./fixtures/row-labels.jsx')
    }).rowLabelsFixture.mountTyping(kind), kind)
    const input = page.getByRole('textbox', { name, exact: true })
    const label = page.locator('.dinkster-canvas-field-label')
    for (const value of ['1', '1234567890'.repeat(8), '1']) {
      await input.fill(value)
      await expect(label).toHaveText(name)
      await expect(input).toHaveValue(value)
      const geometry = await input.evaluate((element) => {
        const row = element.closest('.dinkster-canvas-field-row')!.getBoundingClientRect()
        const label = element.parentElement!.querySelector('.dinkster-canvas-field-label')!
        const name = label.getBoundingClientRect()
        const text = document.createRange()
        text.selectNodeContents(label)
        const value = element.getBoundingClientRect()
        return { nameLeft: name.left - row.left, gap: value.left - name.right, right: row.right - value.right,
          nameRoom: name.right - parseFloat(getComputedStyle(label).paddingRight) - text.getBoundingClientRect().right,
          scrolls: element.scrollWidth > element.clientWidth }
      })
      expect(geometry.nameLeft).toBeGreaterThanOrEqual(0)
      expect(geometry.nameRoom).toBeGreaterThanOrEqual(0)
      expect(geometry.gap).toBeGreaterThanOrEqual(0)
      expect(geometry.right).toBeGreaterThanOrEqual(0)
      expect(geometry.scrolls).toBe(value.length > 1)
    }
  }
})

test('import wording follows phase changes without resizing the node', async ({ page }) => {
  await openPage(page, 'row-file-previews')
  await page.evaluate(async () => {
    const fixtureUrl = '/file-copy.js'
    const fixture = await import(fixtureUrl) as typeof import('./fixtures/file-copy.js')
    const browser = window as typeof window & {
      fileCopyState?: ReturnType<typeof import('./fixtures/file-copy.js').mount>
    }
    browser.fileCopyState = fixture.mount()
  })
  const state = (phase: 'waiting' | 'checking') => page.evaluate((phase) => {
    (window as typeof window & { fileCopyState: ReturnType<typeof import('./fixtures/file-copy.js').mount> }).fileCopyState.setPhase(phase)
  }, phase)
  await expect(page.getByText('Checking the file', { exact: true })).toBeVisible()
  for (let transition = 0; transition < 2; transition++) {
    await state('waiting')
    await expect(page.getByText('Waiting', { exact: true })).toBeVisible()
    await expect(page.getByRole('progressbar')).toHaveAccessibleName('Waiting for another file')
    await expect(page.locator('[data-tooltip-label="Waiting for another file"]')).toBeVisible()
    await state('checking')
    await expect(page.getByText('Checking the file', { exact: true })).toBeVisible()
  }
  await state('waiting')
  await page.evaluate(() => {
    (window as typeof window & { fileCopyState: ReturnType<typeof import('./fixtures/file-copy.js').mount> }).fileCopyState.setWidth(176)
  })
  await expect(page.getByText('Waiting for another file', { exact: true })).toBeVisible()
})

test('copy amounts and Stop stay readable without widening the node', async ({ page }) => {
  await openPage(page, 'row-file-previews')
  let copyHeight = 0
  for (const title of ['Copying a video', 'Copying in a narrow node']) {
    const card = page.locator('figure').filter({ has: page.locator('figcaption', { hasText: title }) })
    const canvas = card.locator('canvas')
    await expect(canvas).toHaveAttribute('data-ready', /-dark$/)
    const before = await canvas.boundingBox()
    copyHeight = (await card.getByRole('status').boundingBox())!.height
    const amount = card.getByText('210 of 512 MB', { exact: true })
    const stop = card.getByRole('button', { name: 'Stop', exact: true })
    await expect(amount).toBeVisible()
    await expect(stop).toBeVisible()
    const heading = card.locator('.dinkster-canvas-file-copy-heading')
    await expect(heading).not.toHaveAttribute('title')
    await heading.hover()
    const help = page.getByRole('tooltip')
    await expect(help).toContainText('Copying to input, 210 of 512 MB')
    await page.keyboard.press('Escape')
    await expect(help).toHaveCount(0)
    expect(await amount.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    const amountBox = (await amount.boundingBox())!
    const stopBox = (await stop.boundingBox())!
    expect(stopBox.y).toBeGreaterThanOrEqual(amountBox.y + amountBox.height)
    expect(amountBox.x).toBeGreaterThanOrEqual(before!.x)
    expect(amountBox.x + amountBox.width).toBeLessThanOrEqual(before!.x + before!.width)
    await stop.click()
    await expect(card.getByRole('status')).toHaveCount(0)
    const after = (await canvas.boundingBox())!
    expect(after.width).toBe(before!.width)
    expect(after.height).toBeLessThan(before!.height)
  }
  for (const title of ['Waiting to publish a video', 'Waiting in a narrow node', 'Checking a video', 'Checking in a narrow node']) {
    const card = page.locator('figure').filter({ has: page.getByText(title, { exact: true }) })
    const canvas = card.locator('canvas')
    await expect(canvas).toHaveAttribute('data-ready', /-dark$/)
    const before = (await canvas.boundingBox())!
    const status = (await card.getByRole('status').boundingBox())!
    expect(status.height).toBe(copyHeight)
    const fullLabel = title.startsWith('Waiting') ? 'Waiting for another file' : 'Checking the file'
    const label = card.getByText(title === 'Waiting in a narrow node' ? 'Waiting' : fullLabel, { exact: true }).filter({ visible: true })
    await expect(label).toBeVisible()
    const labelBox = (await label.boundingBox())!
    expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(status.x + status.width)
    await expect(card.getByRole('progressbar')).toHaveAccessibleName(fullLabel)
    const progress = (await card.getByRole('progressbar').boundingBox())!
    expect(progress.y).toBeGreaterThanOrEqual(labelBox.y + labelBox.height)
    const stop = card.getByRole('button', { name: 'Stop', exact: true })
    if (title.startsWith('Checking')) {
      await expect(stop).toHaveCount(0)
      expect(progress.x).toBe(status.x)
      expect(progress.width).toBe(status.width)
    } else {
      await expect(stop).toBeVisible()
      const stopBox = (await stop.boundingBox())!
      expect(stopBox.x + stopBox.width).toBeLessThanOrEqual(status.x + status.width)
      expect(stopBox.y).toBeGreaterThanOrEqual(labelBox.y + labelBox.height)
      await stop.click()
      await expect(card.getByRole('status')).toHaveCount(0)
      const after = (await canvas.boundingBox())!
      expect(after.width).toBe(before.width)
      expect(after.height).toBeLessThan(before.height)
    }
  }
})

test('choosing a fixes Review entry selects its named example on the canvas', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await openPage(page, 'fixes-notice')
  const card = page.getByTestId('fixes-notice-per-node')
  await expect(card.locator('canvas')).toHaveAttribute('data-ready', /-dark$/)
  await expect(
    card.getByRole('button', {
      name: 'Open Automatic fixes settings',
      exact: true,
    }),
  ).toBeVisible()
  const removedChoices = page.getByTestId('fixes-notice-removed-choices')
  await expect(removedChoices.locator('canvas')).toHaveAttribute(
    'data-ready',
    /-dark$/,
  )
  await expect(
    removedChoices.getByRole('button', {
      name: 'Open Automatic fixes settings',
      exact: true,
    }),
  ).toHaveCount(0)
  await removedChoices.screenshot({
    path: testInfo.outputPath('review-without-settings-dark.png'),
  })
  let before = await card.locator('canvas').screenshot()
  for (const name of ['Sampler', 'Unpack frames', 'Resize image']) {
    await card
      .locator('.dinkster-fixes-review-row')
      .filter({ hasText: name })
      .click()
    await expect(card.getByRole('img')).toHaveAccessibleName(
      `Canvas with ${name} selected in dark theme`,
    )
    await expect(card.locator('canvas')).toHaveAttribute('data-ready', /-dark$/)
    await expect(card.locator('figcaption')).toHaveText(
      `Moves the canvas to ${name}.`,
    )
    const selected = await card.locator('canvas').screenshot()
    expect(selected).not.toEqual(before)
    before = selected
  }
  await expect(card).toHaveScreenshot('fixes-review-chosen-dark.png')
  await card.screenshot({
    path: testInfo.outputPath('review-chosen-canvas-dark.png'),
  })
})

test('Editor problem details open by keyboard, return focus and resolve through their action', async ({
  page,
}) => {
  await openPage(page, 'save-target-box')
  const warning = page
    .getByTestId('save-target-box-foldout-missing')
    .locator('..')
  const details = warning.getByRole('button', { name: 'Details', exact: true })
  await expect(warning.locator('.dinkster-canvas-editor-note')).toContainText(
    '"usb1" not found.',
  )
  await expect(
    warning.getByRole('button', { name: 'Use project default' }),
  ).toHaveCount(0)
  await details.focus()
  await details.press('Enter')
  const note = page.getByRole('dialog', {
    name: '"usb1" is not on this machine.',
    exact: true,
  })
  await expect(
    note.getByRole('button', { name: 'Use project default' }),
  ).toBeFocused()
  await expect(
    note.getByRole('button', { name: 'Use project default' }),
  ).toHaveCSS('outline-style', 'solid')
  await expect(note).toContainText('Runs save to this project')
  await page.keyboard.press('Escape')
  await expect(note).toHaveCount(0)
  await expect(details).toBeFocused()
  await details.press('Space')
  await expect(note).toBeVisible()
  await note.getByRole('button', { name: 'Use project default' }).click()
  await expect(note).toHaveCount(0)
  await expect(details).toHaveCount(0)
  await expect(warning.locator('.dinkster-canvas-target-choice')).toContainText(
    'output',
  )
  const error = page
    .getByTestId('save-target-box-foldout-missing-no-default')
    .locator('..')
  await expect(error.locator('.dinkster-canvas-editor-note')).toContainText(
    'No output mount.',
  )
  await error.getByRole('button', { name: 'Details', exact: true }).click()
  const errorNote = page.getByRole('dialog', {
    name: '"usb1" is missing and this project has no output mount.',
    exact: true,
  })
  await expect(errorNote).toBeVisible()
  await expect(
    errorNote.getByRole('button', { name: 'Open Storage' }),
  ).toBeVisible()
  await expect(
    errorNote.getByRole('button', { name: 'Open Storage' }),
  ).toBeFocused()
  await expect(
    errorNote.getByRole('button', { name: 'Open Storage' }),
  ).toHaveCSS('outline-style', 'none')
  await page
    .getByRole('heading', { name: 'Shared fold-out editor', exact: true })
    .click()
  await expect(errorNote).toHaveCount(0)
})

test('Controls inside an open row use ordinary borders and a secondary-text keyboard border', async ({
  page,
}) => {
  const tokenColor = async (token: string) =>
    page.evaluate((token) => {
      const probe = document.createElement('span')
      probe.style.color = `var(${token})`
      document.body.append(probe)
      const color = getComputedStyle(probe).color
      probe.remove()
      return color
    }, token)
  await openPage(page, 'save-target-box')
  const card = page.getByTestId('save-target-box-foldout-typing').locator('..')
  const mount = card.locator('.dinkster-canvas-target-choice')
  const prefix = card.getByRole('textbox', { name: 'Name' })
  await expect(mount).toBeVisible()
  await expect(mount).toHaveCSS(
    'border-color',
    await tokenColor('--dinkster-border-subtle'),
  )
  const resting = page
    .getByTestId('save-target-box-foldout-rest')
    .locator('..')
    .locator('.dinkster-canvas-field-outline-path')
  await expect(resting).toHaveCSS(
    'stroke',
    await tokenColor('--dinkster-border-subtle'),
  )
  await prefix.focus()
  await expect(prefix).toBeFocused()
  await expect(card.locator('.dinkster-canvas-field-outline-path').first()).toHaveCSS(
    'stroke',
    await tokenColor('--dinkster-accent-rest-border'),
  )
  await expect(prefix).toHaveCSS('outline-style', 'none')
  await expect(card).toHaveScreenshot('side-controls-prefix-focused-dark.png')
  const invalid = page
    .getByTestId('save-target-box-foldout-invalid')
    .locator('..')
  await invalid.getByRole('textbox', { name: 'Name' }).focus()
  await expect(invalid.locator('.dinkster-canvas-field-outline-path').first()).toHaveCSS(
    'stroke',
    await tokenColor('--dinkster-danger-foreground'),
  )
  for (const [id, token] of [
    ['foldout-missing', '--dinkster-warning-foreground'],
    ['foldout-no-default', '--dinkster-danger-foreground'],
  ]) {
    const warnedMount = page
      .getByTestId(`save-target-box-${id}`)
      .locator('..')
      .locator('.dinkster-canvas-target-choice')
    await warnedMount.focus()
    await expect(warnedMount).toHaveCSS(
      'outline-color',
      await tokenColor(token!),
    )
  }
  await openPage(page, 'row-editing')
  const seed = page.getByTestId('row-editing-seed-right').locator('..')
  for (const control of [
    seed.locator('.dinkster-canvas-side-mode').first(),
    seed.locator('.dinkster-canvas-side-link').first(),
  ]) {
    await control.focus()
    await expect(control).toBeFocused()
    await expect(control).toHaveCSS('outline-style', 'none')
    await expect(control).toHaveCSS('border-width', '1px')
    await expect(control).toHaveCSS(
      'border-color',
      await tokenColor('--dinkster-text-secondary'),
    )
  }
  await openPage(page, 'color-editing')
  const area = page
    .getByTestId('color-editing-open')
    .locator('..')
    .locator('.dinkster-canvas-color-area')
  await area.focus()
  await expect(area).toBeFocused()
  await expect(area).toHaveCSS('outline-style', 'none')
  await expect(area).toHaveCSS('border-width', '1px')
  await expect(area).toHaveCSS(
    'border-color',
    await tokenColor('--dinkster-text-secondary'),
  )
  const swatches = page
    .getByTestId('color-editing-eight')
    .locator('..')
    .locator('.dinkster-canvas-color-swatches')
  await swatches.focus()
  await expect(swatches).toBeFocused()
  await expect(swatches).toHaveCSS('outline-style', 'none')
  await expect(swatches.locator('[data-candidate="true"]')).toHaveCSS(
    'border-color',
    await tokenColor('--dinkster-text-secondary'),
  )
  await openPage(page, 'row-states')
  const stage = page.getByTestId('row-states-representation-open').locator('..')
  const filter = stage.getByRole('combobox', { name: 'Display', exact: true })
  const nestedOutline = stage.locator(
    '.dinkster-canvas-side-representation-list .dinkster-canvas-field-outline path',
  )
  await filter.focus()
  await expect(filter).toBeFocused()
  await expect(filter).toHaveCSS('outline-style', 'none')
  await expect(nestedOutline).toHaveCSS(
    'stroke',
    await tokenColor('--dinkster-text-secondary'),
  )
  await expect(nestedOutline).toHaveCSS('stroke-width', '1px')
  await filter.press('Escape')
  const trigger = stage.getByRole('button', {
    name: 'Display Number',
    exact: true,
  })
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveCSS('outline-style', 'none')
  await expect(trigger).toHaveCSS(
    'border-color',
    await tokenColor('--dinkster-text-secondary'),
  )
})

test('Save target shared fold-out distinguishes rest, typing and a reopened wired value', async ({
  playwright,
  baseURL,
  viewport,
  sharedClassMonitor,
}) => {
  // The tall comparison page otherwise switches between LCD and grayscale text on different raster backends.
  const browser = await playwright.chromium.launch({
    args: ['--disable-accelerated-2d-canvas', '--disable-lcd-text'],
  })
  const page = await browser.newPage({
    baseURL: baseURL!,
    viewport: viewport!,
    reducedMotion: 'reduce',
  })
  await sharedClassMonitor(page.context())
  try {
    for (const theme of ['dark'] as const) {
      await openPage(page, 'save-target-box', theme)
      const section = page
        .getByRole('heading', { name: 'Shared fold-out editor', exact: true })
        .locator('..')
      const stage = (id: string) =>
        page.getByTestId(`save-target-box-foldout-${id}`).locator('..')
      const typing = stage('typing').getByRole('textbox', { name: 'Name' })
      await expect(
        stage('folded').locator('.dinkster-canvas-editor'),
      ).toHaveCount(0)
      await expect(
        stage('rest').locator('.dinkster-canvas-editor'),
      ).toBeVisible()
      await expect(stage('wired').locator('input')).toHaveCount(0)
      const wiredName = stage('wired-open').locator('input')
      await expect(wiredName).toHaveValue('from/upstream')
      await expect(wiredName).toHaveAttribute('readonly', '')
      await expect(
        stage('wired-open').locator('.dinkster-canvas-target-choice'),
      ).toHaveCSS('opacity', '1')
      await expect(wiredName).toHaveCSS('opacity', '1')
      await expect(
        stage('invalid').getByText('Mount', { exact: true }),
      ).toBeVisible()
      const labels = await stage('rest')
        .locator(
          '.dinkster-canvas-target-label, .dinkster-canvas-field-label',
        )
        .evaluateAll((elements) =>
          elements.map((element) => {
            const text = document.createRange()
            text.selectNodeContents(element)
            return text.getBoundingClientRect().left
          }),
        )
      expect(labels[0]).toBe(labels[1])
      const restPadding = await stage('rest')
        .locator('.dinkster-canvas-editor')
        .evaluate(
          (element) =>
            element.clientHeight -
            element.querySelector<HTMLElement>('.dinkster-canvas-target-box')!
              .offsetHeight,
        )
      await expect
        .poll(() =>
          stage('invalid')
            .locator('.dinkster-canvas-editor')
            .evaluate(
              (element) =>
                element.clientHeight -
                element.querySelector<HTMLElement>(
                  '.dinkster-canvas-target-box',
                )!.offsetHeight,
            ),
        )
        .toBe(restPadding)
      // Capturing beyond the viewport can reflow the gallery underneath the
      // fixed Name popover. Fit the whole section before opening it.
      await page.setViewportSize({
        width: viewport!.width,
        height: await section.evaluate((element) =>
          Math.ceil(element.getBoundingClientRect().height),
        ),
      })
      await section.scrollIntoViewIfNeeded()
      await typing.focus()
      await expect(typing).toBeFocused()
      await expect(stage('typing').locator('.dinkster-canvas-field-side')).toContainText('.png')
      await expect(stage('rest').locator('.dinkster-canvas-field-side')).toHaveCount(0)
      const chrome = await page.addStyleTag({
        content: '.dinkster-topbar { visibility: hidden; }',
      })
      await expect(section).toHaveScreenshot(`save-target-foldout-${theme}.png`)
      await page.setViewportSize(viewport!)
      const missing = stage('missing')
      await expect(missing.locator('.dinkster-canvas-editor-note')).toHaveText(
        '"usb1" not found.Details',
      )
      await missing
        .getByRole('button', { name: 'Details', exact: true })
        .click()
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Use project default', exact: true })
        .click()
      await expect(missing.locator('.dinkster-canvas-editor-note')).toHaveCount(
        0,
      )
      await expect(
        missing.locator('.dinkster-canvas-target-value-text'),
      ).toHaveText('output')
      const changed = stage('changed')
      await changed.locator('canvas').click({ button: 'right' })
      await changed
        .getByRole('menuitem', { name: 'Reset to default', exact: true })
        .click()
      await expect(changed.locator('input')).toHaveValue('ComfyUI')
      await expect(
        changed.getByRole('button', { name: 'Reset to default', exact: true }),
      ).toHaveCount(0)

      const mapped = (id: string) =>
        page.getByTestId(`save-target-box-mapped-${id}`).locator('..')
      const inputs = page
        .getByRole('heading', { name: 'Ordinary Save inputs', exact: true })
        .locator('..')
      await expect(inputs).toHaveScreenshot(`save-target-mapped-${theme}.png`)
      await chrome.evaluate((element) =>
        element.parentNode?.removeChild(element),
      )
      const wiredMount = mapped('mount-wired')
      await expect(
        wiredMount.locator('.dinkster-canvas-target-mount'),
      ).toHaveAttribute('data-wired', 'true')
      await wiredMount.locator('input').fill('edited/name')
      await expect(wiredMount.locator('input')).toHaveValue('edited/name')
      await expect(
        wiredMount.locator('.dinkster-canvas-target-value-text'),
      ).toHaveText('archive')
      const mappedName = mapped('name-wired')
      await expect(mappedName.locator('input')).toHaveAttribute('readonly', '')
      await mappedName.locator('.dinkster-canvas-target-choice').click()
      await page.getByRole('option', { name: 'archive', exact: true }).click()
      await expect(
        mappedName.locator('.dinkster-canvas-target-value-text'),
      ).toHaveText('archive')
      await expect(mappedName.locator('input')).toHaveValue('from/upstream')
    }
  } finally {
    await browser.close()
  }
})

test('Shared-line fields keep their facts joined to the edited field', async ({
  page,
}) => {
  await openPage(page, 'row-states')
  for (const [id, value] of [
    ['middle-field', '12'],
    ['last-field', '24'],
    ['first-field', '8'],
  ]) {
    const card = page.getByTestId(`row-states-${id}`).locator('..')
    const side = card.locator('.dinkster-canvas-field-side')
    await expect(side).toHaveAttribute('data-place', 'right')
    await expect(card.locator('input')).toHaveValue(value!)
    const fieldBox = await card.locator('.dinkster-canvas-field-row').boundingBox()
    const sideBox = await side.boundingBox()
    expect(fieldBox).not.toBeNull()
    expect(sideBox).not.toBeNull()
    expect(sideBox!.x).toBeCloseTo(fieldBox!.x + fieldBox!.width, 0)
    expect(sideBox!.y).toBeCloseTo(fieldBox!.y, 0)
    await expect(card.locator('.dinkster-canvas-field-outline-path')).toHaveCount(1)
  }
})

test('Display filters declared looks and dismisses without changing the field', async ({
  page,
}) => {
  await openPage(page, 'row-states')
  const labels = page.locator(
    '.dinkster-canvas-side-representation-line .dinkster-canvas-field-label',
  )
  await expect(labels.first()).toBeVisible()
  await expect
    .poll(() =>
      labels.evaluateAll((elements) =>
        elements.every((element) => element.scrollWidth <= element.clientWidth),
      ),
    )
    .toBe(true)
  const stage = page.getByTestId('row-states-representation-open').locator('..')
  const popup = stage.locator('.dinkster-canvas-side-representation-list')
  const filter = popup.getByRole('combobox', { name: 'Display', exact: true })
  await expect(popup.locator('.dinkster-canvas-field')).toHaveAttribute(
    'data-panel',
    'below',
  )
  const above = page
    .getByTestId('row-states-representation-open-above')
    .locator('..')
  await expect(
    above.locator(
      '.dinkster-canvas-side-representation-list .dinkster-canvas-field',
    ),
  ).toHaveAttribute('data-panel', 'above')
  const draft = stage.locator('input:not([role="combobox"])')
  const trigger = stage.getByRole('button', {
    name: 'Display Number',
    exact: true,
  })
  await expect(draft).toHaveValue('0.65')
  await filter.press('Escape')
  await expect
    .poll(() =>
      trigger.evaluate((element) => {
        const style = getComputedStyle(element)
        return (
          style.borderTopLeftRadius !== '0px' &&
          [
            style.borderTopRightRadius,
            style.borderBottomLeftRadius,
            style.borderBottomRightRadius,
          ].every((radius) => radius === style.borderTopLeftRadius)
        )
      }),
    )
    .toBe(true)
  await draft.fill('0.73')
  await trigger.click()
  await expect(popup.getByRole('option')).toHaveText(['Number', 'Slider'])
  await filter.fill('sl')
  await expect(popup.getByRole('option')).toHaveText(['Slider'])
  await filter.press('Escape')
  await expect(popup).toHaveCount(0)
  await expect(trigger).toBeVisible()
  await trigger.press('Enter')
  await expect(popup.getByRole('option')).toHaveText(['Number', 'Slider'])
  await popup.getByRole('option').first().click()
  await expect(popup).toHaveCount(0)
  await expect(trigger).toBeVisible()
  await expect(draft).toHaveValue('0.73')
  await trigger.press('Enter')
  await page
    .getByRole('heading', {
      name: 'Declaration row states: Display, nothing and skipped',
      exact: true,
    })
    .click()
  await expect(popup).toHaveCount(0)
})

test('Curve and Save target choices escape clipped editors and stay inside the canvas', async ({
  page,
}) => {
  await openPage(page, 'editor-choice-placement')
  const stage = page.locator('.dinkster-canvas-choice-example')
  const popup = page.locator('.dinkster-canvas-editor-choice-list')
  const list = popup.getByRole('listbox')
  const checkBounds = async () => {
    await expect
      .poll(async () => {
        const bounds = (await stage.boundingBox())!
        const field = (await popup
          .locator('.dinkster-canvas-field')
          .boundingBox())!
        const panel = (await list.boundingBox())!
        return (
          field.x >= bounds.x &&
          field.y >= bounds.y &&
          field.x + field.width <= bounds.x + bounds.width + 0.1 &&
          field.y + field.height <= bounds.y + bounds.height + 0.1 &&
          panel.y >= bounds.y &&
          panel.y + panel.height <= bounds.y + bounds.height + 0.1
        )
      })
      .toBe(true)
    for (const option of await list.getByRole('option').all()) {
      expect(
        await option.evaluate((element) => {
          const rect = element.getBoundingClientRect()
          return element.contains(
            document.elementFromPoint(
              rect.x + rect.width / 2,
              rect.y + rect.height / 2,
            ),
          )
        }),
      ).toBe(true)
    }
  }
  const curve = stage.getByRole('button', {
    name: 'Interpolation Linear',
    exact: true,
  })
  const headingText = 'Field of the detailed sampling settings used for the final image'
  const longChoice = stage.getByRole('button', { name: `${headingText} Linear`, exact: true })
  const headingInput = popup.getByRole('combobox')
  for (const scale of [0.75, 1, 1.5]) {
    await longChoice.locator('..').evaluate((element, zoom) => {
      const editor = element.closest<HTMLElement>('.dinkster-canvas-editor')!
      editor.style.top = '330px'
      editor.style.transformOrigin = 'top left'
      editor.style.transform = `scale(${zoom})`
    }, scale)
    await longChoice.click()
    await checkBounds()
    await expect.poll(async () => popup.locator('.dinkster-canvas-field').evaluate((field, zoom) => {
      const label = field.querySelector<HTMLElement>('.dinkster-canvas-field-label')!
      const box = label.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(label)
      const lines = [...range.getClientRects()]
      return field.getBoundingClientRect().width <= 340.1 && lines.length >= 1 && (zoom < 1 || lines.length > 1) && lines.every((line) =>
        line.left >= box.left - 0.1 && line.right <= box.right + 0.1 && line.bottom <= box.bottom + 0.1)
    }, scale)).toBe(true)
    await expect(popup.locator('.dinkster-canvas-field-label')).toHaveText(headingText)
    await expect.poll(async () => headingInput.evaluate((input) => {
      const style = getComputedStyle(input)
      const measure = document.createElement('canvas').getContext('2d')!
      measure.font = `italic ${style.fontSize} ${style.fontFamily}`
      return input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) >= measure.measureText(input.getAttribute('placeholder')!).width
    })).toBe(true)
    await headingInput.fill('mono')
    await expect(list.getByRole('option')).toHaveCount(1)
    await headingInput.press('Escape')
    await expect(longChoice).toBeFocused()
  }
  await curve.click()
  await expect(list.getByRole('option')).toHaveCount(3)
  await checkBounds()
  const input = popup.getByRole('combobox')
  await input.fill('mono')
  await input.press('Enter')
  await expect(
    stage.getByRole('button', {
      name: 'Interpolation Monotone cubic',
      exact: true,
    }),
  ).toBeFocused()
  const mount = stage.getByRole('button', { name: 'Mount output', exact: true })
  await mount.click()
  await expect(list.getByRole('option')).toHaveCount(6)
  await checkBounds()
  const unavailable = list.getByRole('option', { name: 'usb1', exact: true })
  await expect(unavailable).toBeDisabled()
  const unavailableBox = (await unavailable.boundingBox())!
  await page.mouse.click(
    unavailableBox.x + unavailableBox.width / 2,
    unavailableBox.y + unavailableBox.height / 2,
  )
  await expect(list).toBeVisible()
  await expect(mount).toHaveText('Mountoutput')
  await popup.getByRole('combobox').fill('arch')
  await popup.getByRole('combobox').press('Enter')
  await expect(
    stage.getByRole('button', { name: 'Mount archive', exact: true }),
  ).toBeFocused()
  await stage
    .getByRole('button', { name: 'Interpolation Monotone cubic', exact: true })
    .click()
  await popup.getByRole('combobox').press('Escape')
  await expect(popup).toHaveCount(0)
  await stage
    .getByRole('button', { name: 'Mount archive', exact: true })
    .click()
  await page
    .getByRole('heading', { name: 'Choice lists stay on the canvas' })
    .click()
  await expect(popup).toHaveCount(0)
  // A below-opening list must budget its own filter height at canvas zoom.
  for (const scale of [0.75, 1.5]) {
    await stage.evaluate((element, zoom) => {
      element.style.height = '160px'
      const editor = element.querySelectorAll<HTMLElement>(
        '.dinkster-canvas-editor',
      )[2]!
      editor.style.top = '10px'
      editor.style.transformOrigin = 'top right'
      editor.style.transform = `scale(${zoom})`
    }, scale)
    await stage
      .getByRole('button', { name: 'Mount archive', exact: true })
      .click()
    await expect(popup.locator('.dinkster-canvas-field')).toHaveAttribute(
      'data-panel',
      'below',
    )
    await expect
      .poll(async () => {
        const bounds = (await stage.boundingBox())!
        const panel = (await list.boundingBox())!
        return panel.y + panel.height <= bounds.y + bounds.height + 0.1
      })
      .toBe(true)
    await popup.getByRole('combobox').press('Escape')
  }
})

test('Node title and widget capitals are within half a pixel of their row center', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const measurements: { text: string; error: number; widget: boolean }[] = []
    Object.assign(window, { headerCapitalMeasurements: measurements })
    for (const prototype of [
      CanvasRenderingContext2D.prototype,
      OffscreenCanvasRenderingContext2D.prototype,
    ]) {
      const headers = new WeakMap<object, { top: number; height: number }>()
      const rows = new WeakMap<object, { top: number; height: number }>()
      const roundRect = prototype.roundRect
      prototype.roundRect = function (x, y, width, height, radii) {
        if (Array.isArray(radii) && radii[2] === 0 && radii[3] === 0)
          headers.set(this, { top: y, height })
        else if (width > 100 && height >= 20 && height <= 26)
          rows.set(this, { top: y, height })
        return roundRect.call(this, x, y, width, height, radii)
      }
      const fillText = prototype.fillText
      prototype.fillText = function (text, x, y, maxWidth) {
        const widget = !this.font.startsWith('600 ')
        const header = widget ? rows.get(this) : headers.get(this)
        if (
          header &&
          (!widget ||
            ['seed', '42', 'steps', '20', 'cfg', '7.5'].includes(text)) &&
          y > header.top &&
          y < header.top + header.height
        ) {
          const capitals = this.measureText('H')
          measurements.push({
            text,
            widget,
            error:
              y +
              (capitals.actualBoundingBoxDescent -
                capitals.actualBoundingBoxAscent) /
                2 -
              (header.top + header.height / 2),
          })
        }
        if (maxWidth === undefined) return fillText.call(this, text, x, y)
        return fillText.call(this, text, x, y, maxWidth)
      }
    }
  })
  await openPage(page, 'boxes')
  await cardsReady(page, 'boxes', 'dark')
  const measurements = await page.evaluate(
    () =>
      (
        window as unknown as {
          headerCapitalMeasurements: {
            text: string
            error: number
            widget: boolean
          }[]
        }
      ).headerCapitalMeasurements,
  )
  expect(measurements.some(({ text }) => text === 'Sampler')).toBe(true)
  expect(
    measurements.some(({ text, widget }) => widget && text === 'seed'),
  ).toBe(true)
  expect(measurements.some(({ text, widget }) => widget && text === '42')).toBe(
    true,
  )
  for (const { text, error } of measurements)
    expect(Math.abs(error), text).toBeLessThanOrEqual(0.5)
})

test('Step curves draw exact horizontal holds and vertical jumps without a histogram', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  for (const theme of ['dark'] as const) {
    await page.setViewportSize({ width: 1280, height: 1000 })
    await openPage(page, 'in-node-editors', theme)
    const canvas = page.getByTestId('in-node-editor-hook-keyframes-curve')
    await expect(canvas).toHaveAttribute(
      'data-ready',
      `hook-keyframes-curve-${theme}`,
    )
    const stage = canvas.locator('..')
    await expect(stage).not.toContainText('Interpolation')
    await expect(
      page.getByTestId('in-node-editor-sample-curve').locator('..'),
    ).toContainText('Step')
    await expect(stage).not.toContainText('Histogram')
    await expect(stage.locator('.dinkster-canvas-curve-point')).toHaveCount(4)
    const points = await stage
      .locator('.dinkster-canvas-curve-line[data-held="false"]')
      .getAttribute('points')
    const vertices = points!
      .split(' ')
      .map((pair) => pair.split(',').map(Number))
    let jumps = 0
    for (let index = 1; index < vertices.length; index++) {
      const [x, y] = vertices[index]!
      const [beforeX, beforeY] = vertices[index - 1]!
      expect(x === beforeX || y === beforeY).toBe(true)
      if (y !== beforeY) {
        expect(x).toBe(beforeX)
        jumps++
      }
    }
    expect(jumps).toBe(3)
    await page.setViewportSize({ width: 390, height: 1000 })
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(390)
  }
  expect(errors).toEqual([])
})

/** Every example card on the page has painted its canvas. */
async function cardsReady(page: Page, id: string, theme: string) {
  // Editors may draw decorative canvases of their own (aria-hidden) inside a card.
  const cards = page.locator('figure.dinkster-canvas-example canvas:not([aria-hidden="true"])')
  if (id === 'editor-choice-placement') {
    await expect(
      page.getByRole('button', { name: 'Interpolation Linear', exact: true }),
    ).toBeVisible()
    return cards
  }
  await expect(cards.first()).toBeVisible()
  for (const card of await cards.all())
    await expect(card).toHaveAttribute('data-ready', new RegExp(`-${theme}$`))
  return cards
}

test('Canvas waits for the bundled italic face before publishing title paint', async ({
  page,
}) => {
  let release!: () => void
  let requested!: () => void
  const fontRequested = new Promise<void>((resolve) => {
    requested = resolve
  })
  const fontReleased = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/NotoSans-Italic-*.woff2', async (route) => {
    requested()
    await fontReleased
    await route.continue()
  })
  try {
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.goto('/#canvas', { waitUntil: 'domcontentloaded' })
    await choosePage(page, 'titles')
    await fontRequested
    await expect(page.locator('figure.dinkster-canvas-example')).toHaveCount(0)
    await choosePage(page, 'anatomy')
    await expect(page.locator('figure.dinkster-canvas-example')).toHaveCount(0)
    release()
    await cardsReady(page, 'anatomy', 'dark')
    await choosePage(page, 'titles')
    await cardsReady(page, 'titles', 'dark')
    await expect(page.getByTestId('canvas-titles-1-ellipsis')).toHaveScreenshot(
      'titles-long-ordinary-ellipsis-dark.png',
    )
  } finally {
    release()
  }
})

test('Canvas page groups reveal links that open their page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/#canvas')
  await expect(pageLink(page, 'anatomy')).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(
    sideList(page).getByRole('link', { name: 'Canvas', exact: true }),
  ).toHaveAttribute('aria-current', 'true')
  const rows = sideList(page).getByRole('button', { name: 'Rows', exact: true })
  await expect(rows).toHaveAttribute('aria-expanded', 'false')
  await expect(pageLink(page, 'row-editing')).toBeHidden()
  await rows.click()
  await expect(rows).toHaveAttribute('aria-expanded', 'true')
  await expect(pageLink(page, 'row-editing')).toBeVisible()
  await rows.click()
  await expect(rows).toHaveAttribute('aria-expanded', 'false')
  await expect(pageLink(page, 'row-editing')).toBeHidden()
  await choosePage(page, 'row-editing')
  await expect(rows).toHaveAttribute('aria-expanded', 'true')
  await expect(
    page.getByRole('heading', { name: 'Editing in the row proposal', exact: true }),
  ).toBeVisible()
  expect(new URL(page.url()).searchParams.get('page')).toBe('row-editing')
})

test('A page link opens its heading, and the foot steps in list order', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await openPage(page, 'types')
  const wires = sideList(page).getByRole('button', { name: 'Wires' })
  await expect(wires).toHaveAttribute('aria-expanded', 'true')
  await expect(
    sideList(page).getByRole('button', { name: 'Nodes', exact: true }),
  ).toHaveAttribute('aria-expanded', 'false')
  await expect(pageLink(page, 'types')).toHaveAttribute('aria-current', 'page')
  const steps = page.getByRole('navigation', { name: 'Canvas pages' })
  const previous = steps.locator('a[rel="prev"]')
  const next = steps.locator('a[rel="next"]')
  // Each names the page it leads to.
  await expect(previous).toHaveText(/^Previous page\s*Text box heights$/)
  await expect(next).toHaveText(/^Next page\s*Structural parts$/)
  await next.click()
  expect(new URL(page.url()).searchParams.get('page')).toBe('structure')
  await expect(pageLink(page, 'structure')).toHaveAttribute(
    'aria-current',
    'page',
  )
  await next.click()
  expect(new URL(page.url()).searchParams.get('page')).toBe('wire-looks')
  // Stepping into the next heading opens it.
  await next.click()
  expect(new URL(page.url()).searchParams.get('page')).toBe('boundary')
  await expect(
    sideList(page).getByRole('button', { name: 'Subgraphs' }),
  ).toHaveAttribute('aria-expanded', 'true')
  await previous.click()
  await page.reload()
  await expect(pageLink(page, 'wire-looks')).toHaveAttribute(
    'aria-current',
    'page',
  )
  await openPage(page, 'anatomy')
  await expect(previous).toHaveCount(0)
  await expect(next).toHaveCount(1)
  await openPage(page, 'minimap')
  await expect(next).toHaveCount(0)
  // An unknown page falls back to the first page instead of a blank view.
  await page.goto('/?page=nope#canvas')
  await expect(pageLink(page, 'anatomy')).toHaveAttribute(
    'aria-current',
    'page',
  )
})

test('The side list works from the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/#canvas')
  await sideList(page)
    .getByRole('link', { name: 'Canvas', exact: true })
    .focus()
  const focused = () =>
    page.evaluate(() => document.activeElement?.textContent?.trim())
  // Tab moves through headings and the open heading's pages, in order.
  for (let i = 0; i < 20 && (await focused()) !== 'Rows'; i++)
    await page.keyboard.press('Tab')
  const rows = sideList(page).getByRole('button', { name: 'Rows' })
  await expect(rows).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(rows).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Space')
  await expect(rows).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await expect(pageLink(page, 'widgets')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(pageLink(page, 'core-rows')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(
    page.getByRole('heading', { name: 'Core widget rows', exact: true }),
  ).toBeVisible()
  await expect(pageLink(page, 'core-rows')).toHaveAttribute(
    'aria-current',
    'page',
  )
})

test('The content column is centered beside the sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/#canvas')
  const gaps = await page.evaluate(() => {
    const main = document.querySelector('.dinkster-page')!
    const content = document.querySelector('.dinkster-content')!
    const style = getComputedStyle(main)
    const area = main.getBoundingClientRect()
    const column = content.getBoundingClientRect()
    return {
      left: column.left - area.left - parseFloat(style.paddingLeft),
      right: area.right - parseFloat(style.paddingRight) - column.right,
    }
  })
  // 1440 - 240 sidebar - 2 * 32 padding leaves 1136 for a 960 column.
  expect(gaps.left).toBe(88)
  expect(Math.abs(gaps.left - gaps.right)).toBeLessThanOrEqual(1)
})

test('Color picker handles stay wholly inside every control', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await openPage(page, 'color-editing')
  await cardsReady(page, 'color-editing', 'dark')
  const handlesOf = (id: string) =>
    page
      .locator('figure.dinkster-canvas-example', {
        has: page.getByTestId(`color-editing-${id}`),
      })
      .locator('svg:has(> .dinkster-canvas-color-handle)')
      .evaluateAll((controls) =>
        controls.map((svg) => {
          const handle = svg.querySelector<SVGGElement>(
            '.dinkster-canvas-color-handle',
          )!
          const box = handle.getBBox()
          const at = (value: number) => Math.round(value * 100) / 100
          return {
            shape: handle.getAttribute('data-shape'),
            x: Number(handle.getAttribute('data-x')),
            y: Number(handle.getAttribute('data-y')),
            box: {
              left: at(box.x),
              top: at(box.y),
              right: at(box.x + box.width),
              bottom: at(box.y + box.height),
            },
            width: Number(svg.getAttribute('width')),
            height: Number(svg.getAttribute('height')),
          }
        }),
      )
  // Every open example draws a ring on the square and an upright bar on the
  // hue strip, and on the opacity strip when the field has one. Each stays
  // inside its control; a bar spans its strip's full height.
  for (const id of [
    'open',
    'pick',
    'invalid',
    'empty',
    'alpha',
    'clear',
    'black',
    'white',
  ]) {
    const handles = await handlesOf(id)
    expect(
      handles.map((handle) => handle.shape),
      id,
    ).toEqual(
      id === 'alpha' || id === 'clear'
        ? ['ring', 'bar', 'bar']
        : ['ring', 'bar'],
    )
    for (const handle of handles) {
      expect(handle.width, id).toBeGreaterThan(12)
      expect(handle.box.left, id).toBeGreaterThanOrEqual(0)
      expect(handle.box.top, id).toBeGreaterThanOrEqual(0)
      expect(handle.box.right, id).toBeLessThanOrEqual(handle.width)
      expect(handle.box.bottom, id).toBeLessThanOrEqual(handle.height)
      if (handle.shape === 'bar') {
        expect([handle.box.top, handle.box.bottom], id).toEqual([
          0,
          handle.height,
        ])
        expect(handle.box.right - handle.box.left, id).toBeCloseTo(6, 2)
      }
    }
  }
  // Black sits in the bottom-left corner, white in the top-left with the hue
  // at the red end, and full transparency at the clear end.
  const [blackSquare] = await handlesOf('black')
  expect([blackSquare!.x, blackSquare!.y]).toEqual([6, blackSquare!.height - 6])
  const [whiteSquare, whiteHue] = await handlesOf('white')
  expect([whiteSquare!.x, whiteSquare!.y, whiteHue!.x]).toEqual([6, 6, 3])
  const clear = await handlesOf('clear')
  expect(clear[2]!.x).toBe(3)
  // Just opened, the handles already mark the stored color.
  const [square, hue] = await handlesOf('open')
  expect(square!.x).toBeCloseTo(0.75 * square!.width, 0)
  expect(square!.y).toBeCloseTo(0.2 * square!.height, 0)
  expect(hue!.x).toBeCloseTo((220 / 360) * hue!.width, 0)
})

test('Open rows use a quiet outline and preserve keyboard focus and side-part colors', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await openPage(page, 'row-editing')
  await cardsReady(page, 'row-editing', 'dark')
  const palette = (name: string) =>
    page.evaluate((name) => {
      const probe = document.createElement('span')
      probe.style.color = `var(${name})`
      document.body.append(probe)
      const color = getComputedStyle(probe).color
      probe.remove()
      return color
    }, name)
  const help = page.locator('.dinkster-canvas-side-help').first()
  const key = page.locator('.dinkster-canvas-side-fact dt').first()
  expect(
    await help.evaluate((element) => getComputedStyle(element).borderTopColor),
  ).toBe(await palette('--dinkster-border-divider'))
  expect(await key.evaluate((element) => getComputedStyle(element).color)).toBe(
    await palette('--dinkster-text-secondary'),
  )
  for (const theme of ['dark'] as const) {
    await openPage(page, 'row-editing', theme)
    await cardsReady(page, 'row-editing', theme)
    for (const id of ['number-right', 'text-right', 'focus-number']) {
      const outline = page
        .getByTestId(`row-editing-${id}`)
        .locator('..')
        .locator('.dinkster-canvas-field-outline path')
      await expect(outline.first()).toBeAttached()
      for (const path of await outline.all()) {
        await expect(path).toHaveCSS(
          'stroke',
          await palette(
            id === 'focus-number'
              ? '--dinkster-border-keyboard-focus'
              : '--dinkster-accent-rest-border',
          ),
        )
        await expect(path).toHaveCSS(
          'stroke-width',
          id === 'focus-number' ? '1px' : '2px',
        )
      }
    }
    await openPage(page, 'color-editing', theme)
    await cardsReady(page, 'color-editing', theme)
    const neutral = page
      .getByTestId('color-editing-wired')
      .locator('..')
      .locator('.dinkster-canvas-field-outline path')
    await expect(neutral.first()).toBeAttached()
    for (const path of await neutral.all()) {
      await expect(path).toHaveCSS(
        'stroke',
        await palette('--dinkster-border-subtle'),
      )
      await expect(path).toHaveCSS('stroke-width', '1px')
    }
    await openPage(page, 'row-states', theme)
    await cardsReady(page, 'row-states', theme)
    const form = page.getByTestId('button-ask-form')
    const formOutline = form
      .locator('..')
      .locator('..')
      .locator('.dinkster-canvas-field-outline path')
    const start = form.getByTestId('button-ask-start')
    await start.focus()
    await page.keyboard.press('Tab')
    const end = form.getByTestId('button-ask-end')
    await expect(end).toBeFocused()
    await expect(end.locator('..')).toHaveCSS(
      'border-color',
      await palette('--dinkster-border-keyboard-focus'),
    )
    await expect(end.locator('..')).toHaveCSS('border-width', '1px')
    await expect(formOutline.first()).toBeAttached()
    for (const path of await formOutline.all()) {
      await expect(path).toHaveCSS(
        'stroke',
        await palette('--dinkster-accent-rest-border'),
      )
      await expect(path).toHaveCSS('stroke-width', '2px')
    }
  }
})

test('Problems blocks keep repairs separate from canvas navigation and expose details through their menu', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await openPage(page, 'problem-box')
  const sample = page.getByTestId('problems-fixable-compact')
  await sample.scrollIntoViewIfNeeded()
  const sampler = sample.getByRole('group', { name: 'Sampler', exact: true })
  await expect(sampler.getByText('Sampler', { exact: true })).toHaveCount(1)
  await expect(sampler.getByText('in Upscale stage', { exact: true })).toHaveCount(1)
  await expect(sampler.getByText('Stored value 12000 is outside 1 to 10000.')).toBeVisible()
  await expect(sampler.getByText('Stored value 40 is outside 0 to 30.')).toBeVisible()
  await sampler.click({ position: { x: 30, y: 15 } })
  await expect(sample.getByRole('status')).toHaveText('Showing Sampler')
  await sample.getByRole('group', { name: 'Get item', exact: true }).click({ position: { x: 30, y: 15 } })
  await expect(sample.getByRole('status')).toHaveText('Showing Get item')
  const remainingFix = sample.getByRole('button', { name: 'Use 30', exact: true })
  await remainingFix.focus()
  await sample.getByRole('button', { name: 'Use 10000', exact: true }).evaluate((button) => (button as HTMLButtonElement).click())
  await expect(sample.getByText('Stored value 12000 is outside 1 to 10000.')).toHaveCount(0)
  await expect(remainingFix).toBeFocused()
  await expect(sample.getByRole('status')).toHaveText('Showing Get item')
  await sampler.click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Sampler', exact: true })
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(sampler).toBeFocused()
  await page.keyboard.press('Shift+F10')
  await expect(menu).toBeVisible()
  await page.getByRole('menuitem', { name: 'Copy details', exact: true }).click()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(JSON.parse(copied)).toMatchObject({ key: 'sampler', lines: [{ key: 'cfg' }] })
  await expect(menu).toHaveCount(0)
  await sampler.click({ button: 'right' })
  await sample.getByText('300 px.', { exact: false }).click()
  await expect(menu).toHaveCount(0)
  await sample.getByRole('button', { name: 'Fix all', exact: true }).click()
  await expect(sample.getByText('No problems in this workflow', { exact: true })).toBeVisible()
  await expect(sample.getByRole('group', { name: 'Get item', exact: true })).toHaveCount(0)
  await expect(sample.getByRole('group', { name: 'Sampler', exact: true })).toHaveCount(0)
  await expect(page.getByTestId('problems-mixed-compact').getByRole('button', { name: 'Fix all', exact: true })).toHaveCount(0)
})

test('Problems keeps later repairs reachable inside a folding group while mounting only visible lines', async ({ page }) => {
  await openPage(page, 'problem-box')
  const sample = page.getByTestId('problems-many-compact')
  await sample.scrollIntoViewIfNeeded()
  await expect(sample.getByRole('group', { name: 'Sampler 1', exact: true })).toBeVisible()
  await expect(sample.getByRole('group', { name: 'Sampler 86', exact: true })).toHaveCount(0)
  expect(await sample.locator('.dinkster-problem-block').count()).toBeLessThan(20)
  await sample.locator('.dinkster-problem-card').last().scrollIntoViewIfNeeded()
  const last = sample.getByRole('group', { name: 'Sampler 86', exact: true })
  await expect(last).toBeVisible()
  await last.getByRole('button', { name: 'Use 10000', exact: true }).click()
  await expect(last).toHaveCount(0)
  await sample.getByRole('group', { name: 'Sampler 85', exact: true }).click({ position: { x: 30, y: 15 } })
  await expect(sample.getByRole('status')).toHaveText('Showing Sampler 85')
  await sample.locator('summary').click()
  await expect(sample.getByRole('group', { name: 'Sampler 85', exact: true })).not.toBeVisible()
  await sample.locator('summary').click()
  await sample.locator('.dinkster-problem-card').last().scrollIntoViewIfNeeded()
  await expect(sample.getByRole('group', { name: 'Sampler 85', exact: true })).toBeVisible()
})

for (const theme of ['dark'] as const) {
  test(`Solver problems name their node once on each surface, ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 })
    await openPage(page, 'problem-box', theme)
    await cardsReady(page, 'problem-box', theme)
    for (const [id, title, sentence, kind] of [
      [
        'type-warning',
        'Decode',
        'samples needs latent data, but Load image sends an image.',
        'warning',
      ],
      [
        'type-list-error',
        'Blur image',
        'Image needs one value, but Load images sends a list.',
        'error',
      ],
      [
        'type-list-needed',
        'Combine images',
        'Images needs a list, but Load image sends one value.',
        'error',
      ],
      [
        'type-group-position',
        'Pick value',
        'Position 3 was chosen, but the group has 2 values.',
        'error',
      ],
      [
        'type-selected',
        'Choose model',
        'source is set to image, but Load latent sends latent data.',
        'warning',
      ],
      [
        'type-switch-stored',
        'Switch',
        'The inputs must be the same type, but branch 1 is an image and branch 2 is latent data.',
        'warning',
      ],
      [
        'type-switch-runtime',
        'Switch',
        'The inputs must be the same type, but branch 1 is an image and branch 2 is latent data.',
        'error',
      ],
    ] as const) {
      const card = page.locator('figure.dinkster-canvas-example', {
        has: page.getByTestId(`problem-box-${id}`),
      })
      const box = card.getByRole('dialog', {
        name: `Problems of ${title}`,
        exact: true,
      })
      await expect(box.locator('.problem-box-text')).toHaveText(sentence)
      await expect(box).toHaveAttribute('data-kind', kind)
      const panel = card.getByRole('group', { name: title, exact: true })
      await expect(panel.getByText(title, { exact: true })).toHaveCount(1)
      await expect(panel.locator('.problem-box-message')).toHaveText(sentence)
      await expect(panel.locator('.problem-box-line')).toHaveAttribute('data-kind', kind)
    }
  })

  test(`Canvas text input preserves shared behavior at compact density, ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 })
    await openPage(page, 'core-rows', theme)
    const sample = page.getByRole('region', {
      name: 'Canvas text input',
      exact: true,
    })
    const seed = sample.getByRole('textbox', {
      name: 'Canvas seed',
      exact: true,
    })
    const ordinary = sample.getByRole('textbox', {
      name: 'Default field',
      exact: true,
    })
    for (const density of ['app', 'site']) {
      await page.evaluate((density) => {
        document.documentElement.dataset.density = density
      }, density)
      expect(
        await ordinary.evaluate(
          (element) => element.getBoundingClientRect().height,
        ),
      ).toBe(density === 'app' ? 32 : 36)
      expect(
        await seed.evaluate((element) => ({
          height: element.getBoundingClientRect().height,
          fontSize: getComputedStyle(element).fontSize,
        })),
      ).toEqual({ height: 24, fontSize: '12px' })
    }
    await expect(seed).toHaveValue('18446744073709551615')
    await expect(seed).toHaveAttribute('inputmode', 'numeric')
    await seed.fill('9007199254740993')
    await expect(seed).toHaveValue('9007199254740993')
    const decimal = sample.getByRole('textbox', {
      name: 'Canvas decimal',
      exact: true,
    })
    await expect(decimal).toHaveAttribute('inputmode', 'decimal')
    await decimal.fill('-0.000125')
    await expect(decimal).toHaveValue('-0.000125')
    await expect(
      sample.getByRole('textbox', {
        name: 'Unavailable canvas field',
        exact: true,
      }),
    ).toBeDisabled()
    await expect(
      sample.getByRole('textbox', {
        name: 'Read-only canvas field',
        exact: true,
      }),
    ).not.toBeEditable()
    const invalid = sample.getByRole('textbox', {
      name: 'Invalid canvas field',
      exact: true,
    })
    await expect(invalid).toHaveAttribute('aria-invalid', 'true')
    await expect(invalid).toHaveAccessibleDescription('Enter a numeric value.')
    await seed.focus()
    await page.keyboard.press('End')
    await expect(seed).toBeFocused()
    expect(
      await seed.evaluate((element) => getComputedStyle(element).outlineStyle),
    ).toBe('solid')
    await expect(sample).toHaveScreenshot(`canvas-text-input-${theme}.png`)
    await page.setViewportSize({ width: 390, height: 1000 })
    expect(
      await sample.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        return [...element.querySelectorAll('input')].every((input) => {
          const field = input.getBoundingClientRect()
          return field.left >= bounds.left && field.right <= bounds.right
        })
      }),
    ).toBe(true)
    await expect(sample).toHaveScreenshot(
      `canvas-text-input-narrow-${theme}.png`,
    )
  })

  test(`Tab overflow and hover, ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 })
    await openPage(page, 'tabs', theme)
    await cardsReady(page, 'tabs', theme)
    // The rightmost strip groups the details that do not fit the measured node.
    const canvas = page.getByTestId('canvas-tabs-14')
    const overflow = { x: (await canvas.boundingBox())!.width - 18, y: 159 }
    await page.clock.install()
    await canvas.hover({ position: { x: 16, y: 159 } })
    await page.clock.fastForward(1000)
    await expect(canvas).not.toHaveAttribute('title')
    await expect(page.getByRole('tooltip')).toHaveCount(0)
    await page.mouse.move(0, 0)
    await expect(canvas).not.toHaveAttribute('title', /.+/)
    await canvas.click({ position: overflow })
    const dialog = page.getByRole('dialog', { name: 'Node details' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('Detail 7', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Detail 9', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Detail 6', { exact: true })).toHaveCount(0)
    await page.mouse.click(0, 0)
    await expect(dialog).toBeVisible()
    await dialog
      .getByRole('button', { name: 'Close', exact: true })
      .last()
      .click()
    await expect(dialog).toHaveCount(0)
    await canvas.click({ position: overflow })
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })

  for (const [id, label] of canvasGalleryPages.filter(
    ([id]) => !['tabs', 'tabs-content', 'exposure-rows', 'row-summaries', 'types'].includes(id),
  )) {
    for (const input of id === 'widget-states'
      ? galleryWidgetInputs
      : [undefined]) {
      test(`${label}${input ? `: ${input.id}` : ''}, ${theme}`, async ({
        page,
      }) => {
        const errors: string[] = []
        page.on('pageerror', (error) => errors.push(error.message))
        await page.setViewportSize({ width: 1440, height: 1000 })
        await openPage(page, id, theme)
        await expect(
          page.getByRole('heading', { name: label, exact: true }),
        ).toBeVisible()
        if (input) {
          await chooseOption(
            page.getByRole('combobox', { name: 'Widget kind', exact: true }),
            input.id,
          )
          await expect(
            page.locator('figure.dinkster-canvas-example canvas').first(),
          ).toHaveAttribute('data-ready', `${id}-${theme}`)
        }
        const cards = await cardsReady(page, id, theme)
        const comparisons = page.locator('.dinkster-canvas-comparison')
        if (
          [
            'idle-outline',
            'titles',
            'titles-content',
            'types',
            'boundary-names',
            'widgets',
            'core-rows',
            'collection-rows',
            'editor-rows',
            'row-summaries',
            'widget-driven',
            'widget-offered',
            'widget-companions',
            'widget-states',
          ].includes(id)
        ) {
          await expect(cards).toHaveCount((await comparisons.count()) * 2)
          for (const comparison of await comparisons.all())
            await expect(comparison.locator('figcaption')).toHaveText([
              'Before',
              'After',
            ])
        } else await expect(comparisons).toHaveCount(0)
        const section = page.getByRole('region', { name: label, exact: true })
        if (id === 'problem-box') {
          const messageBox = section.locator('figure').filter({
            has: page.getByTestId('problem-box-run-message'),
          })
          const text = await messageBox
            .locator('.problem-box-text')
            .boundingBox()
          const actions = await messageBox
            .locator('.problem-box-actions')
            .boundingBox()
          expect(actions!.y).toBe(text!.y)
        }
        // Full-section captures exclude sticky navigation, which can cover
        // content depending on the scroll position when the capture starts.
        const chrome = await page.addStyleTag({
          content: '.dinkster-topbar { visibility: hidden; }',
        })
        await expect(section).toHaveScreenshot(
          `${id}${input && input.id !== 'float' ? `-${input.id}` : ''}-${theme}.png`,
        )
        await chrome.evaluate((element) =>
          element.parentNode?.removeChild(element),
        )
        if (id === 'run-editable' || id === 'run-frozen') {
          const running = page.getByTestId(`canvas-${id}-1`)
          await page.clock.install()
          await running.hover({ position: { x: 45, y: 185 } })
          await page.clock.fastForward(1000)
          await expect(page.getByRole('tooltip')).toHaveCount(0)
          await expect(running).not.toHaveAttribute('title')
        }
        if (id === 'badges') {
          await page.clock.install()
          await page.getByTestId('canvas-badges-0').hover({ position: { x: 39, y: 280 } })
          await page.clock.fastForward(1000)
          await expect(page.getByRole('tooltip')).toHaveCount(0)
        }
        await page.setViewportSize({ width: 390, height: 1000 })
        await cardsReady(page, id, theme)
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
        expect(errors).toEqual([])
      })
    }
  }
}
