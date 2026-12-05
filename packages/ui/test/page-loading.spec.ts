import { expect, test } from '../../e2e/visual.js'

test('returning to a list reserves its last answered height and changed lists grow without inner scrolling', async ({
  page,
}) => {
  const section = page.getByRole('region', { name: 'Remembered list height' })
  const place = section.locator('[data-reserve="list"]')
  const height = () =>
    place.evaluate((element) => element.getBoundingClientRect().height)
  const first = await height()
  await expect(
    section.getByRole('list', { name: 'Initial entries' }),
  ).toHaveCount(0)
  await page.clock.runFor(1000)
  await expect(
    section.getByRole('list', { name: 'Remembered entries' }),
  ).toBeVisible()
  const one = await height()
  expect(one).toBeLessThan(first)
  await section.getByRole('button', { name: 'Visit one entry' }).click()
  expect(await height()).toBe(one)
  await page.clock.runFor(1000)
  expect(await height()).toBe(one)
  await section.getByRole('button', { name: 'Visit eight entries' }).click()
  expect(await height()).toBe(one)
  await page.clock.runFor(1000)
  await expect(section.getByText('Entry 8', { exact: true })).toBeVisible()
  const eight = await height()
  expect(eight).toBeGreaterThan(first)
  expect(
    await place.evaluate(
      (element) => element.scrollHeight - element.clientHeight,
    ),
  ).toBeLessThanOrEqual(1)
  await section.getByRole('button', { name: 'Visit one entry' }).click()
  expect(await height()).toBe(eight)
  await page.clock.runFor(1000)
  expect(await height()).toBe(one)
  await section.getByRole('button', { name: 'Visit five entries' }).click()
  await page.clock.runFor(1000)
  expect(await height()).toBe(first)
  const following = section.getByText('Known content after the list', {
    exact: true,
  })
  const top = () =>
    following.evaluate((element) => element.getBoundingClientRect().y + scrollY)
  const beforeFailure = await top()
  await section.getByRole('button', { name: 'Fail remembered refresh' }).click()
  await page.clock.runFor(1000)
  await expect(section.getByRole('alert')).toContainText('Could not refresh')
  await expect(section.getByText('Entry 5', { exact: true })).toBeVisible()
  expect(await height()).toBe(first)
  expect(await top()).toBe(beforeFailure)
  await section.getByRole('button', { name: 'Try again' }).click()
  await page.clock.runFor(1000)
  await expect(section.getByRole('alert')).toHaveCount(0)
  expect(await top()).toBe(beforeFailure)
})

test('inline reads use quiet feedback and fit their known content without inner scrolling', async ({
  page,
}) => {
  const section = page.getByRole('region', { name: 'Reserved answers' })
  const inline = section.locator('[data-presentation="inline"]').last()
  const actions = section.locator(
    '.dinkster-reserved-control[data-layout="block"]',
  )
  const list = section.locator('[data-reserve="list"]')
  const listHeight = (await list.boundingBox())!.height
  const reserved = (await actions.boundingBox())!
  reserved.y += await page.evaluate(() => scrollY)
  await expect(
    section.getByRole('button', { name: 'Check entries', exact: true }),
  ).toHaveCount(0)
  await section
    .getByRole('button', { name: 'Read entries', exact: true })
    .click()
  await page.clock.runFor(220)
  const pending = inline.getByRole('status')
  await expect(pending).toHaveText('Reading section')
  expect((await pending.boundingBox())!.x).toBe((await inline.boundingBox())!.x)
  await expect(pending.locator('svg')).toHaveCount(0)
  await page.clock.runFor(780)
  await expect(inline.getByText('Image tools', { exact: true })).toBeVisible()
  const answered = (await actions.boundingBox())!
  answered.y += await page.evaluate(() => scrollY)
  reserved.y += (await list.boundingBox())!.height - listHeight
  expect(answered).toEqual(reserved)
  await expect(
    actions.getByRole('button', { name: 'Open entries', exact: true }),
  ).toBeVisible()
  const dimensions = await inline.evaluate((element) => ({
    viewport: element.clientHeight,
    full: element.scrollHeight,
    content: element
      .querySelector('.dinkster-page-load-content')!
      .getBoundingClientRect().height,
    height: element.getBoundingClientRect().height,
  }))
  expect(dimensions.viewport).toBe(dimensions.full)
  expect(dimensions.height).toBe(dimensions.content)
  await section.getByRole('button', { name: 'Fail to read entries' }).click()
  await page.clock.runFor(1000)
  await expect(inline.getByRole('alert')).toHaveText(
    'The entries could not be read.Try again',
  )
  await expect(inline.getByText('Image tools', { exact: true })).toBeVisible()
  await expect(inline.getByRole('button', { name: 'Try again' })).toBeVisible()
})

test('conditional facts and actions keep known facts fixed and unavailable actions inaccessible', async ({
  page,
}) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const section = page.getByRole('region', { name: 'Reserved answers' })
    const toggle = section.getByRole('button', { name: 'Show or hide action' })
    await toggle.scrollIntoViewIfNeeded()
    const facts = section.getByRole('group', {
      name: 'Reserved project facts',
    })
    const before = await facts.boundingBox()
    const folder = await facts.getByText('/studio/models').boundingBox()
    const version = await facts.getByText('1.2', { exact: true }).boundingBox()
    await expect(
      facts.getByRole('button', { name: 'Copy models' }),
    ).toHaveCount(0)
    await expect(
      facts.getByRole('button', { name: 'Update to 2.0' }),
    ).toHaveCount(0)
    await toggle.click()
    await expect(
      facts.getByRole('button', { name: 'Copy models' }),
    ).toBeVisible()
    await expect(
      facts.getByRole('button', { name: 'Update to 2.0' }),
    ).toBeVisible()
    expect(await facts.boundingBox()).toEqual(before)
    expect(await facts.getByText('/studio/models').boundingBox()).toEqual(
      folder,
    )
    expect(await facts.getByText('1.2', { exact: true }).boundingBox()).toEqual(
      version,
    )
    await toggle.click()
    expect(await facts.boundingBox()).toEqual(before)
    await expect(
      facts.getByRole('button', { name: 'Copy models' }),
    ).toHaveCount(0)
  }
})

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
  await page.goto('/#page-loading')
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'))
})

test('a quick page waits for both reads without a loading sign and retains its answer during refresh', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const section = page.getByRole('region', { name: 'Page loading' })
  const summary = page.getByRole('region', { name: 'Account summary' })
  const loading = section.getByRole('status')
  await section.getByRole('button', { name: 'Load quickly' }).click()
  await page.clock.runFor(20)
  await expect(section.getByText('Alex Morgan', { exact: true })).toHaveCount(0)
  await expect(loading).toHaveCount(0)
  await expect(
    summary.getByText('Alex Morgan uses alex@example.test.'),
  ).toHaveCount(0)
  await page.clock.runFor(60)
  await expect(section.getByText('Alex Morgan', { exact: true })).toBeVisible()
  await expect(
    section.getByText('alex@example.test', { exact: true }),
  ).toBeVisible()
  await expect(
    summary.getByText('Alex Morgan uses alex@example.test.'),
  ).toBeVisible()
  await expect(section.locator('.dinkster-page-load-answer')).toHaveCSS(
    'animation-duration',
    '0.24s',
  )
  await expect(summary.locator('.dinkster-page-load-answer')).toHaveCSS(
    'animation-duration',
    '0.24s',
  )
  await page.clock.runFor(200)
  await expect(loading).toHaveCount(0)
  await section.getByRole('button', { name: 'Refresh account' }).click()
  await page.clock.runFor(500)
  await expect(
    section.getByText('alex@example.test', { exact: true }),
  ).toBeVisible()
  await expect(
    summary.getByText('Alex Morgan uses alex@example.test.'),
  ).toBeVisible()
  await expect(loading).toHaveCount(0)
  await page.clock.runFor(500)
  await expect(section.locator('[aria-busy]')).toHaveAttribute(
    'aria-busy',
    'false',
  )
  await expect(
    section.getByText('alex@example.test', { exact: true }),
  ).toHaveCount(0)
  await expect(
    section.getByText('alex@updated.example.test', { exact: true }),
  ).toBeVisible()
  await expect(
    summary.getByText('Alex Morgan uses alex@updated.example.test.'),
  ).toBeVisible()
  await expect(
    summary.getByText('Alex Morgan uses alex@example.test.'),
  ).toHaveCount(0)
  await expect(
    section.getByRole('button', { name: 'Refresh account' }),
  ).toBeFocused()
})

test('a slow page waits 200ms to show loading and holds it until 500ms', async ({
  page,
}) => {
  const section = page.getByRole('region', { name: 'Page loading' })
  const summary = page.getByRole('region', { name: 'Account summary' })
  const heading = summary.getByRole('heading', { name: 'Account summary' })
  const headingBounds = await heading.boundingBox()
  const activity = page.getByText('No action yet', { exact: true })
  const activityBounds = await activity.boundingBox()
  await section.getByRole('button', { name: 'Load briefly' }).click()
  await page.clock.runFor(199)
  await expect(section.getByRole('status')).toHaveCount(0)
  await page.clock.runFor(1)
  await expect(section.getByRole('status')).toHaveText('Loading account')
  await expect(summary.getByRole('status')).toHaveCount(0)
  await expect(
    summary.getByText('Alex Morgan uses alex@example.test.'),
  ).toHaveCount(0)
  await page.clock.runFor(299)
  await expect(section.getByRole('status')).toBeVisible()
  await expect(section.getByText('Alex Morgan', { exact: true })).toHaveCount(0)
  await page.clock.runFor(1)
  await expect(section.getByRole('status')).toHaveCount(0)
  await expect(
    section.getByText('alex@example.test', { exact: true }),
  ).toBeVisible()
  expect(await heading.boundingBox()).toEqual(headingBounds)
  expect(await activity.boundingBox()).toEqual(activityBounds)
})

test('failure observes the same minimum and a superseded failure cannot replace a newer answer', async ({
  page,
}) => {
  const section = page.getByRole('region', { name: 'Page loading' })
  const summary = page.getByRole('region', { name: 'Account summary' })
  await section.getByRole('button', { name: 'Fail to load' }).click()
  await page.clock.runFor(499)
  await expect(section.getByRole('status')).toBeVisible()
  await expect(section.getByRole('alert')).toHaveCount(0)
  await page.clock.runFor(1)
  await expect(section.getByRole('status')).toHaveCount(0)
  await expect(section.getByRole('alert')).toHaveText(
    'The account could not be read. Try again',
  )
  await expect(summary.getByRole('alert')).toHaveCount(0)
  await expect(summary.getByRole('button', { name: 'Try again' })).toHaveCount(
    0,
  )
  await expect(
    summary.getByText('Alex Morgan uses alex@example.test.'),
  ).toHaveCount(0)
  await section.getByRole('button', { name: 'Try again' }).click()
  await page.clock.runFor(500)
  await expect(section.getByRole('alert')).toHaveCount(0)
  await expect(
    section.getByText('alex@example.test', { exact: true }),
  ).toBeVisible()
  await expect(
    summary.getByText('Alex Morgan uses alex@example.test.'),
  ).toBeVisible()
  await section.getByRole('button', { name: 'Fail to load' }).click()
  await page.clock.runFor(10)
  await section.getByRole('button', { name: 'Load quickly' }).click()
  await page.clock.runFor(80)
  await expect(
    section.getByText('alex@example.test', { exact: true }),
  ).toBeVisible()
  await page.clock.runFor(600)
  await expect(section.getByRole('alert')).toHaveCount(0)
  await expect(section.getByRole('status')).toHaveCount(0)
})

test('replacing a pending read keeps an already visible loading sign until its minimum expires', async ({
  page,
}) => {
  const section = page.getByRole('region', { name: 'Page loading' })
  await section.getByRole('button', { name: 'Load slowly' }).click()
  await page.clock.runFor(220)
  await expect(section.getByRole('status')).toBeVisible()
  await section.getByRole('button', { name: 'Load quickly' }).click()
  await expect(section.getByRole('status')).toBeVisible()
  await page.clock.runFor(279)
  await expect(section.getByRole('status')).toBeVisible()
  await page.clock.runFor(1)
  await expect(section.getByRole('status')).toHaveCount(0)
  await expect(
    section.getByText('alex@example.test', { exact: true }),
  ).toBeVisible()
})

test('the content frame stays fixed, centres loading, and retains the last answer below a failed refresh and retry', async ({
  page,
}) => {
  const section = page.getByRole('region', { name: 'Page loading' })
  const frame = section.locator('.dinkster-page-load-example')
  const summary = page.getByRole('region', { name: 'Account summary' })
  const bounds = await frame.boundingBox()
  expect(bounds).not.toBeNull()
  await section.getByRole('button', { name: 'Load slowly' }).click()
  await page.clock.runFor(200)
  const loading = await section.getByRole('status').boundingBox()
  expect(loading).not.toBeNull()
  expect(
    Math.abs(loading!.x + loading!.width / 2 - (bounds!.x + bounds!.width / 2)),
  ).toBeLessThan(1)
  expect(
    Math.abs(
      loading!.y + loading!.height / 2 - (bounds!.y + bounds!.height / 2),
    ),
  ).toBeLessThan(1)
  await page.clock.runFor(800)
  await expect(section.locator('.dinkster-page-load-answer')).toHaveCSS(
    'animation-name',
    'none',
  )
  await expect(summary.locator('.dinkster-page-load-answer')).toHaveCSS(
    'animation-name',
    'none',
  )
  await section.getByRole('button', { name: 'Fail to load' }).click()
  await page.clock.runFor(250)
  const alert = section.getByRole('alert')
  const retry = section.getByRole('button', { name: 'Try again' })
  const answer = section.getByText('alex@example.test', { exact: true })
  await expect(alert).toHaveText('The account could not be read. Try again')
  await expect(answer).toBeVisible()
  await expect(
    summary.getByText('Alex Morgan uses alex@example.test.'),
  ).toBeVisible()
  await expect(summary.getByRole('alert')).toHaveCount(0)
  await expect(section.getByRole('status')).toHaveCount(0)
  const alertBounds = await alert.boundingBox()
  const retryBounds = await retry.boundingBox()
  const answerBounds = await answer.boundingBox()
  expect(retryBounds!.y).toBeGreaterThanOrEqual(alertBounds!.y)
  expect(retryBounds!.y + retryBounds!.height).toBeLessThanOrEqual(
    alertBounds!.y + alertBounds!.height,
  )
  expect(alertBounds!.y + alertBounds!.height).toBeLessThan(answerBounds!.y)
  expect(await frame.boundingBox()).toEqual(bounds)
  await retry.click()
  await page.clock.runFor(200)
  await expect(answer).toBeVisible()
  await expect(section.getByRole('status')).toHaveCount(0)
  await page.clock.runFor(50)
  await expect(alert).toHaveCount(0)
  await expect(answer).toBeVisible()
  await expect(
    summary.getByText('Alex Morgan uses alex@example.test.'),
  ).toBeVisible()
  expect(await frame.boundingBox()).toEqual(bounds)
})

test('the default arrival moves only the new answer six pixels over 240ms', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const section = page.getByRole('region', { name: 'Page loading' })
  const heading = section.getByRole('heading', { name: 'Page loading' })
  const bounds = await heading.boundingBox()
  await section.getByRole('button', { name: 'Load quickly' }).click()
  await page.clock.runFor(80)
  const answer = section.locator('.dinkster-page-load-answer')
  await expect(answer).toHaveCSS('animation-duration', '0.24s')
  await expect(answer).toHaveCSS(
    'animation-timing-function',
    'cubic-bezier(0.2, 0.7, 0.2, 1)',
  )
  const frames = await answer.evaluate((element) => {
    const animation = element.getAnimations()[0]
    if (!animation) throw new Error('The answer has no arrival animation')
    animation.pause()
    animation.currentTime = 0
    const start = {
      opacity: getComputedStyle(element).opacity,
      transform: getComputedStyle(element).transform,
    }
    animation.currentTime = 240
    return {
      start,
      end: {
        opacity: getComputedStyle(element).opacity,
        transform: getComputedStyle(element).transform,
      },
    }
  })
  expect(frames.start).toEqual({
    opacity: '0',
    transform: 'matrix(1, 0, 0, 1, 0, 6)',
  })
  expect(frames.end).toEqual({ opacity: '1', transform: 'none' })
  expect(await heading.boundingBox()).toEqual(bounds)
})

test('project headings and actions stay mounted while rows and facts arrive and refresh', async ({
  page,
}) => {
  await page.goto('/#project-loading')
  const section = page.getByRole('region', { name: 'Project loading' })
  const heading = section.getByRole('heading', {
    name: 'Projects',
    exact: true,
  })
  const headingBounds = await heading.boundingBox()
  const owner = section.getByRole('term').filter({ hasText: 'Owner' })
  const ownerBounds = await owner.boundingBox()
  const list = section.getByRole('listbox', { name: 'Projects' })
  const create = section.getByRole('button', { name: 'New', exact: true })
  const read = section.getByRole('button', { name: 'Read projects' })
  await expect(list).toHaveCount(0)
  await read.click()
  await page.clock.runFor(200)
  await expect(
    section.getByRole('status').filter({ hasText: 'Loading projects' }),
  ).toBeVisible()
  await expect(
    section.getByRole('status').filter({ hasText: 'Reading' }),
  ).toHaveCount(2)
  await create.click()
  await expect(
    section.getByText('New project opened', { exact: true }),
  ).toBeVisible()
  await page.clock.runFor(800)
  await expect(list).toBeVisible()
  await expect(create).toBeFocused()
  expect(await heading.boundingBox()).toEqual(headingBounds)
  expect(await owner.boundingBox()).toEqual(ownerBounds)
  await expect(
    section.getByRole('definition').filter({ hasText: 'Alex Morgan' }),
  ).toBeVisible()
  await list.getByRole('option', { name: /Film grain tests/ }).click()
  await page.keyboard.press('End')
  await expect(
    list.getByRole('option', { name: /Settings audit/ }),
  ).toBeFocused()
  await read.evaluate((button: HTMLButtonElement) => button.click())
  await page.clock.runFor(500)
  await expect(
    list.getByRole('option', { name: /Settings audit/ }),
  ).toBeFocused()
  await page.clock.runFor(500)
  await expect(
    list.getByRole('option', { name: /Settings audit/ }),
  ).toBeFocused()
  await page.keyboard.press('Home')
  await expect(
    list.getByRole('option', { name: /Film grain tests/ }),
  ).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('End')
  await read.click()
  await page.clock.runFor(500)
  await expect(
    list.getByRole('option', { name: /Settings audit/ }),
  ).toHaveAttribute('aria-selected', 'true')
  await expect(section.getByRole('status')).toHaveCount(0)
  await create.click()
  await page.clock.runFor(500)
  await expect(create).toBeFocused()
  await expect(
    list.getByRole('option', { name: /Settings audit/ }),
  ).toHaveAttribute('aria-selected', 'true')
  expect(await heading.boundingBox()).toEqual(headingBounds)
  expect(await owner.boundingBox()).toEqual(ownerBounds)
  await page.setViewportSize({ width: 390, height: 900 })
  const values = section.locator('.dinkster-project-fact-value')
  expect(
    await values.evaluateAll((elements) =>
      elements.every((element) => element.scrollWidth <= element.clientWidth),
    ),
  ).toBe(true)
  await expect(
    section.getByRole('group', { name: 'Loaded project facts' }),
  ).toHaveScreenshot('project-answer-facts-narrow.png')
})

test('known project detail stays fixed while loading is centered without covering it', async ({
  page,
}, testInfo) => {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({
      reducedMotion: width === 390 ? 'reduce' : 'no-preference',
    })
    await page.goto('/#page-loading')
    await expect(
      page.getByRole('region', { name: 'Page loading', exact: true }),
    ).toBeVisible()
    await page.goto('/#project-loading')
    const section = page.getByRole('region', {
      name: 'Project detail loading',
      exact: true,
    })
    await section.scrollIntoViewIfNeeded()
    const panel = section.locator('.dinkster-projects-detail')
    const known = section.locator('.dinkster-page-load-known')
    const before = await known.boundingBox()
    const content = await section
      .locator('.dinkster-page-load')
      .evaluate((host) => {
        const box = host.getBoundingClientRect()
        const style = getComputedStyle(host)
        return {
          left: box.left + parseFloat(style.paddingLeft),
          right: box.right - parseFloat(style.paddingRight),
          top: box.top + parseFloat(style.paddingTop),
          bottom: box.bottom - parseFloat(style.paddingBottom),
        }
      })
    await section.getByRole('button', { name: 'Read project detail' }).click()
    await page.clock.runFor(220)
    const sign = section.getByRole('status')
    await expect(sign).toHaveCount(1)
    const knownBottom = before!.y + before!.height
    const middle = (content.top + content.bottom) / 2
    expect(width === 1280 ? knownBottom < middle : knownBottom > middle).toBe(
      true,
    )
    const expectedY =
      width === 1280 ? middle : (knownBottom + content.bottom) / 2
    await expect
      .poll(async () => {
        const box = (await sign.boundingBox())!
        return Math.abs(box.y + box.height / 2 - expectedY)
      })
      .toBeLessThan(1)
    const box = (await sign.boundingBox())!
    expect(
      Math.abs(box.x + box.width / 2 - (content.left + content.right) / 2),
    ).toBeLessThan(1)
    expect(box.y).toBeGreaterThanOrEqual(knownBottom)
    expect(await known.boundingBox()).toEqual(before)
    await panel.screenshot({
      path: testInfo.outputPath(`${width}-waiting.png`),
    })
    await page.clock.runFor(780)
    await expect(sign).toHaveCount(0)
    await expect(
      section.getByText('Three workflows are ready to open.'),
    ).toBeVisible()
    expect(await known.boundingBox()).toEqual(before)
    await expect(known).toHaveCSS('animation-name', 'none')
    const answer = section.locator('.dinkster-page-load-answer')
    await expect(answer).toHaveCSS(
      'animation-name',
      width === 390 ? 'none' : 'dinkster-page-rise',
    )
    await answer.evaluate((element) => {
      for (const animation of element.getAnimations()) animation.finish()
    })
    await panel.screenshot({
      path: testInfo.outputPath(`${width}-answer.png`),
    })
    const answerBox = (await answer.boundingBox())!
    expect.soft(answerBox.y - knownBottom).toBe(12)
    await section.getByRole('button', { name: 'Read project detail' }).click()
    await page.clock.runFor(220)
    await expect(sign).toHaveCount(0)
    await expect(
      section.getByText('Three workflows are ready to open.'),
    ).toBeVisible()
    await page.clock.runFor(780)
  }
})
