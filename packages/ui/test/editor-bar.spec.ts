import { expect, test } from '../../e2e/shared-class-test.js'
import { chooseOption } from '../../e2e/choices.js'

test('project menu lists the current project, at most eight others, and its actions', async ({
  page,
}) => {
  await page.goto('/#editor-bar')
  const bar = page.getByRole('region', { name: 'Editor' }).locator('header')
  const trigger = bar.getByRole('button', {
    name: 'Film grain tests',
    exact: true,
  })
  const menu = page.getByRole('menu', { name: 'Projects', exact: true })
  const status = page.getByRole('status')
  const tooltip = page.getByRole('tooltip')
  await page.clock.install()

  await chooseOption(page.getByLabel('Other projects'), 'More than 8 projects')
  await trigger.click()
  await expect(
    menu.getByRole('menuitemradio', { name: 'Film grain tests' }),
  ).toHaveAttribute('aria-checked', 'true')
  // Twelve other projects exist; the menu lists the first eight in order.
  await expect(
    menu.locator('[role^="menuitem"]:not(.dinkster-menu-row-action):not([aria-checked="true"])'),
  ).toHaveText([
    'Teapot product shots',
    'Valley matte paintings',
    'Bookshop diorama',
    'Audio experiments',
    'Storyboard frames',
    'Character turnarounds',
    'Lighting studies',
    'Texture library',
    'All projects',
    'New project',
  ])
  const open = menu.getByRole('menuitem', {
    name: 'Open in a new window: Valley matte paintings',
  })
  await expect(open).toHaveCSS('opacity', '0')
  await menu
    .getByRole('menuitemradio', { name: 'Valley matte paintings', exact: true })
    .hover()
  await expect(open).toHaveCSS('opacity', '1')
  await open.hover()
  await page.clock.fastForward(1000)
  await expect(open).not.toHaveAttribute('title')
  await expect(tooltip).toHaveText('Open in a new window')
  await open.click()
  await expect(menu).toBeHidden()
  await expect(tooltip).toHaveCount(0)
  await expect(status).toHaveText('Opened p-1 in a window')

  // The row's action is reached with the arrow keys and shows while focused.
  await page.mouse.move(0, 0)
  await trigger.focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect(
    menu.getByRole('menuitemradio', { name: 'Teapot product shots', exact: true }),
  ).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(
    menu.getByRole('menuitem', {
      name: 'Open in a new window: Teapot product shots',
    }),
  ).toBeFocused()
  await expect(
    menu.getByRole('menuitem', {
      name: 'Open in a new window: Teapot product shots',
    }),
  ).toHaveCSS('opacity', '1')
  await expect(tooltip).toHaveText('Open in a new window')
  await page.keyboard.press('ArrowUp')
  await expect(tooltip).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(status).toHaveText('Switched to p-0')

  await chooseOption(page.getByLabel('Other projects'), 'Loading')
  await trigger.click()
  await expect(menu.getByRole('menuitem')).toHaveText([
    'All projects',
    'New project',
  ])
  await page.keyboard.press('Escape')

  await chooseOption(page.getByLabel('Other projects'), 'Could not be loaded')
  await trigger.click()
  await expect(menu).toContainText('Projects could not be loaded')
  await menu.getByRole('menuitem', { name: 'All projects' }).click()
  await expect(status).toHaveText('All projects opened')
})

test('a long project name ends in an ellipsis at 160 px and keeps its full name', async ({
  page,
}) => {
  await page.goto('/#editor-bar')
  await page.clock.install()
  const tooltip = page.getByRole('tooltip')
  const short = page.getByRole('region', { name: 'Editor' }).getByRole('button', { name: 'Film grain tests', exact: true })
  await short.hover()
  await page.clock.fastForward(1000)
  await expect(tooltip).toHaveCount(0)
  const name = 'An exceptionally long project name beyond the visible limit'
  await page.getByLabel('Project name').fill(name)
  const trigger = page
    .getByRole('region', { name: 'Editor' })
    .getByRole('button', { name, exact: true })
  await expect(trigger).not.toHaveAttribute('title')
  const text = trigger.locator('.dinkster-project-name')
  await expect(text).toHaveCSS('text-overflow', 'ellipsis')
  expect((await text.boundingBox())!.width).toBe(160)
  await page.mouse.move(0, 0)
  await trigger.hover()
  await page.clock.fastForward(1000)
  await expect(tooltip).toHaveText(name)
  await page.keyboard.press('Escape')
  await expect(tooltip).toHaveCount(0)
  await trigger.click()
  await trigger.hover()
  await page.clock.fastForward(1000)
  await expect(tooltip).toHaveCount(0)
  const menu = page.getByRole('menu', { name: 'Projects', exact: true })
  await menu.getByRole('menuitemradio', { name: 'Teapot product shots', exact: true }).hover()
  await page.clock.fastForward(1000)
  await expect(tooltip).toHaveCount(0)
  const row = menu.getByRole('menuitemradio', { name, exact: true })
  await row.hover()
  await page.clock.fastForward(1000)
  await expect(tooltip).toHaveText(name)
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(tooltip).toHaveCount(0)
})

test('the left bar account menu opens beside the bar, upward from its trigger', async ({
  page,
}) => {
  await page.goto('/#editor-bar')
  const rail = page
    .getByRole('region', { name: 'Editor' })
    .getByRole('navigation', { name: 'Primary navigation' })
  for (const [state, name, menuName] of [
    ['signed-in', 'Account menu: Alex Rivers', 'Account menu'],
    ['signing-in', 'Signing in', 'Signing in'],
  ] as const) {
    await chooseOption(
      page.getByLabel('Account', { exact: true }),
      state === 'signed-in' ? 'Signed in' : 'Signing in',
    )
    const trigger = rail.getByRole('button', { name, exact: true })
    await trigger.scrollIntoViewIfNeeded()
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    )
    await trigger.click()
    const menu = page.getByRole('menu', { name: menuName, exact: true })
    await expect(menu).toBeVisible()
    const anchor = (await trigger.boundingBox())!
    const surface = (await menu.boundingBox())!
    expect(surface.x).toBeGreaterThanOrEqual(anchor.x + anchor.width)
    expect(surface.y + surface.height).toBeCloseTo(anchor.y + anchor.height, 0)
    // The account is a 32 px circle, its open highlight included.
    expect(anchor.width).toBe(32)
    expect(anchor.height).toBe(32)
    await expect(trigger).toHaveCSS('border-radius', '999px')
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    for (const key of ['ArrowDown', 'ArrowUp']) {
      const before = await page.evaluate(() => [window.scrollX, window.scrollY])
      await trigger.press(key)
      const items = menu.getByRole('menuitem')
      await expect(key === 'ArrowDown' ? items.first() : items.last()).toBeFocused()
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      await expect(menu).toBeVisible()
      expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual(before)
      await page.keyboard.press('Escape')
      await expect(trigger).toBeFocused()
    }
  }
})

test('the logo sits over the left bar and the panel switches sit at the right end', async ({
  page,
}) => {
  await page.goto('/#editor-bar')
  const editor = page.getByRole('region', { name: 'Editor' })
  const bar = editor.locator('header')
  // One Dinkster menu exists at a time, in the bar or in the left bar.
  const logo = editor.getByRole('button', {
    name: 'Dinkster menu',
    exact: true,
  })
  const project = bar.getByRole('button', {
    name: 'Film grain tests',
    exact: true,
  })
  const rail = (await editor
    .getByRole('navigation', { name: 'Primary navigation' })
    .boundingBox())!
  // The logo draws only the D symbol; the project keeps its arrow.
  await expect(logo.locator('svg')).toHaveCount(0)
  await expect(project.locator('svg')).toHaveCount(2)
  for (const platform of ['browser', 'win32', 'linux', 'darwin']) {
    await chooseOption(
      page.getByLabel('Platform', { exact: true }),
      { browser: 'Browser', win32: 'Windows', linux: 'Linux', darwin: 'macOS' }[
        platform
      ]!,
    )
    const mark = (await logo.boundingBox())!
    const start = (await project.boundingBox())!.x
    if (platform === 'darwin') {
      // macOS: the logo heads the left bar, below the bar's row.
      const row = (await bar.boundingBox())!
      expect(mark.x + mark.width / 2).toBeCloseTo(rail.x + rail.width / 2, 0)
      expect(mark.y).toBeGreaterThanOrEqual(row.y + row.height)
      expect(start).toBeGreaterThan(rail.x + rail.width)
    } else {
      expect(mark.x + mark.width / 2).toBeCloseTo(rail.x + rail.width / 2, 0)
      expect(start).toBeCloseTo(rail.x + rail.width, 0)
    }
    expect(
      await bar
        .locator('.dinkster-window-toolbar-actions button')
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute('aria-label')),
        ),
    ).toEqual([
      'Updates',
      'Collaboration',
      'Customize layout',
      'Left panel',
      'Bottom panel',
      'Right panel',
    ])
  }
  // With the left bar hidden, the macOS logo follows the window buttons.
  await page.getByText('Left bar', { exact: true }).click()
  await expect(page.getByLabel('Left bar', { exact: true })).not.toBeChecked()
  await expect(bar.getByRole('button', { name: 'Dinkster menu' })).toBeVisible()
  expect((await project.boundingBox())!.x).toBeGreaterThan(
    (await logo.boundingBox())!.x,
  )
  await page.getByText('Left bar', { exact: true }).click()
  await expect(page.getByLabel('Left bar', { exact: true })).toBeChecked()
  await chooseOption(page.getByLabel('Platform', { exact: true }), 'Linux')
  const arrow = project.locator('svg').last()
  const rest = await arrow.evaluate((node) => getComputedStyle(node).color)
  await project.hover()
  await expect(arrow).not.toHaveCSS('color', rest)
})

test('the active workflow tab fades into the canvas and curves out at its feet', async ({
  page,
}) => {
  await page.goto('/#editor-bar')
  const rows = page.locator('.dinkster-workflow-tabs-preview')
  await expect(rows).toHaveCount(4)
  // The tint and the feet differ from the frame by a few levels, below the
  // default per-pixel threshold. The first tab's left foot shows although the
  // tab row clips its content.
  await expect(rows.first().locator('..')).toHaveScreenshot(
    'workflow-tabs.png',
    { threshold: 0 },
  )
})
