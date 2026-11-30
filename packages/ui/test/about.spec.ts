import { expect, test, type Page } from '../../e2e/visual.js'
import { chooseOption } from '../../e2e/choices.js'
import axe from 'axe-core'
import components from '@dinkster/branding/components' with { type: 'json' }

const toolbarChoices: Record<string, Record<string, string>> = {
  'Account state': {
    'signed-out': 'Signed out',
    'signing-in': 'Signing in',
    'signing-in-no-url': 'Signing in without local URL',
    'sign-in-unavailable': 'Sign in from engine machine',
    'signed-in': 'Signed in',
    'signed-in-email': 'Email only',
    'signed-in-empty': 'No profile',
  },
  'Brand presentation': { menu: 'Plain menu', wordmark: 'D symbol action' },
  'All-workflow activity': {
    idle: 'Idle',
    waiting: 'Queued only',
    running: 'One running, two queued',
    multiple: 'Three running, two queued',
  },
  'Right panel attention': { problem: 'Three problems', none: 'None' },
  'Search shortcut': { 'Alt+K': 'Alternate binding', '': 'No shortcut' },
}
const chooseToolbar = (page: Page, field: string, value: string) =>
  chooseOption(
    page.getByLabel(field, { exact: true }),
    toolbarChoices[field]?.[value] ?? value,
  )

// The narrowest Linux gallery viewport whose bar shows the full row: the bar pads 12px each side.
const fullRowViewport = components.layout.toolbarFullRowWidth + 24

for (const width of [1280, 390]) {
  test(`About identity and bundled wordmarks at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/#desktop-about')
    for (const platform of ['win32', 'linux', 'darwin']) {
      const chrome = page.locator(
        `.dinkster-window-chrome[data-platform="${platform}"]`,
      )
      await expect(chrome.locator('.dinkster-brand-title')).toHaveText(
        'Dinkster Desktop',
      )
      await expect(chrome.locator('.dinkster-window-identity-wide')).toHaveText(
        '[QA]Development',
      )
      const preview = chrome.locator('..')
      const marking = chrome.locator('.dinkster-window-identity')
      await expect(marking).toBeVisible()
      const markBounds = (await marking.boundingBox())!
      const toastBounds = (await preview.getByRole('status').boundingBox())!
      expect(markBounds.y + markBounds.height).toBeLessThan(toastBounds.y)
      await expect(preview.getByRole('alert')).toBeVisible()
      expect((await chrome.boundingBox())?.height).toBe(44)
      await expect(chrome).toHaveCSS(
        'padding-left',
        platform === 'darwin' ? '92px' : '12px',
      )
    }
    for (const [theme, title] of [
      ['dark', 'Dinkster Desktop'],
      ['light', 'Dinkster Desktop [QA]'],
    ] as const) {
      const region = page.getByRole('region', { name: title, exact: true })
      await expect(region.getByRole('heading')).toHaveText(title)
      await expect(
        region.getByText('Version 0.2.8', { exact: true }),
      ).toBeVisible()
      const wordmark = region.getByRole('img', {
        name: 'Dinkster',
        exact: true,
      })
      await expect
        .poll(() =>
          wordmark.evaluate((image) => {
            const element = image as HTMLImageElement
            return element.complete && element.naturalWidth > 0
          }),
        )
        .toBe(true)
      await expect(wordmark).toHaveAttribute(
        'src',
        new RegExp(`color-${theme}`),
      )
      expect(await region.getByRole('button').count()).toBe(0)
      await region.screenshot({
        path: `test-results/captures/about-${theme}-${width}.png`,
      })
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
    await page.screenshot({
      path: `test-results/captures/desktop-gallery-${width}.png`,
      fullPage: true,
    })
    const firstPreview = page.locator('.dinkster-desktop-preview').first()
    await firstPreview.getByRole('button', { name: 'Dismiss error' }).click()
    await expect(firstPreview.getByRole('alert')).toHaveCount(0)
    await firstPreview
      .getByRole('button', { name: 'Dismiss notification' })
      .click()
    await expect(firstPreview.getByRole('status')).toBeEmpty()
    await page.addScriptTag({ content: axe.source })
    expect(
      await page.evaluate(
        async () =>
          (await (window as unknown as { axe: typeof axe }).axe.run())
            .violations,
      ),
    ).toEqual([])
  })
}

test('account menu identifies a session without a name or profile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 })
  await page.goto('/#window-toolbar')
  const bar = page
    .getByRole('region', { name: 'custom dark linux', exact: true })
    .locator('header')
  for (const [state, primary, secondary] of [
    ['signed-in', 'Alex Rivers', 'alex@example.test'],
    ['signed-in-email', 'alex@example.test', ''],
    ['signed-in-empty', 'Signed in', ''],
  ]) {
    await chooseToolbar(page, 'Account state', state!)
    const trigger = bar.getByRole('button', {
      name: `Account menu: ${primary}`,
      exact: true,
    })
    await trigger.scrollIntoViewIfNeeded()
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    )
    await bar.screenshot({
      path: `test-results/captures/toolbar-account-${state}.png`,
    })
    await trigger.click()
    const menu = bar.getByRole('menu', { name: 'Account menu', exact: true })
    await expect(menu).toHaveAccessibleDescription(
      secondary ? `${primary} ${secondary}` : primary!,
    )
    await menu.screenshot({
      path: `test-results/captures/toolbar-account-menu-${state}.png`,
    })
    await menu.getByRole('menuitem', { name: 'Sign out', exact: true }).click()
    await expect(menu).toHaveCount(0)
    await expect(page.getByRole('status')).toHaveText('Signed out')
    await expect(trigger).toBeFocused()
  }
})

test('phone toolbar uses D branding and an operable circular account control', async ({
  page,
}) => {
  await page.goto('/#window-toolbar')
  await chooseToolbar(page, 'Execution state', 'running')
  await chooseToolbar(page, 'Brand presentation', 'menu')
  const bar = page
    .getByRole('region', { name: 'custom dark linux', exact: true })
    .locator('header')
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await chooseToolbar(page, 'Account state', 'signed-out')
    const trigger = bar.getByRole('button', { name: 'Sign in', exact: true })
    await trigger.scrollIntoViewIfNeeded()
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    )
    const signInWidth = (await trigger.boundingBox())!.width
    expect(signInWidth).toBe(32)
    if (width === 390) {
      const symbol = bar
        .getByRole('button', { name: 'Dinkster menu', exact: true })
        .locator('img')
      await expect(symbol).toHaveAttribute('src', /symbol-color/)
      expect((await symbol.boundingBox())!.width).toBe(22)
      await expect(trigger.locator('.dinkster-sign-in-circle')).toHaveCSS(
        'width',
        '28px',
      )
      await expect(trigger).toHaveText('')
      await expect(
        bar.getByRole('button', { name: 'Search', exact: true }),
      ).not.toHaveCSS('border-color', 'rgba(0, 0, 0, 0)')
    }
    await page.mouse.move(0, 0)
    await bar.screenshot({
      path: `test-results/captures/toolbar-phone-signed-out-${width}.png`,
    })
    await trigger.click()
    const pending = bar.getByRole('button', {
      name: 'Signing in',
      exact: true,
    })
    await expect(pending).toBeFocused()
    await expect(pending).toBeEnabled()
    await expect(pending).toHaveAttribute('aria-busy', 'true')
    expect((await pending.boundingBox())!.width).toBe(signInWidth)
    await page.mouse.move(0, 0)
    await bar.screenshot({
      path: `test-results/captures/toolbar-phone-pending-${width}.png`,
    })
    await pending.click()
    const menu = bar.getByRole('menu', { name: 'Signing in', exact: true })
    await expect(menu.getByRole('menuitem')).toHaveText([
      'Open the sign-in page',
      'Cancel sign-in',
    ])
    await menu
      .getByRole('menuitem', { name: 'Open the sign-in page', exact: true })
      .click()
    await expect(page.getByRole('status')).toHaveText('Sign-in page opened')
    await pending.click()
    await menu
      .getByRole('menuitem', { name: 'Cancel sign-in', exact: true })
      .click()
    await expect(trigger).toBeFocused()
    await expect(menu).toHaveCount(0)
    await chooseToolbar(page, 'Account state', 'signing-in-no-url')
    await pending.scrollIntoViewIfNeeded()
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    await bar.getByRole('button', { name: 'Signing in', exact: true }).click()
    await expect(bar.getByRole('menuitem')).toHaveText(['Cancel sign-in'])
    await page.keyboard.press('Escape')
    await chooseToolbar(page, 'Account state', 'sign-in-unavailable')
    await trigger.scrollIntoViewIfNeeded()
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    await trigger.click()
    await expect(
      bar.getByRole('menu', { name: 'Sign in', exact: true }),
    ).toHaveAccessibleDescription(
      'Sign in from the computer that runs Dinkster.',
    )
    await page.keyboard.press('Escape')
    for (const state of ['signed-in', 'signed-in-empty']) {
      await chooseToolbar(page, 'Account state', state)
      const account = bar.getByRole('button', {
        name:
          state === 'signed-in'
            ? 'Account menu: Alex Rivers'
            : 'Account menu: Signed in',
        exact: true,
      })
      expect(
        (await account.locator('.dinkster-avatar').boundingBox())!.width,
      ).toBe(28)
      await page.mouse.move(0, 0)
      await bar.screenshot({
        path: `test-results/captures/toolbar-phone-${state}-${width}.png`,
      })
    }
  }
})

test('circular account toolbar fits its measured platform minimums', async ({
  page,
}) => {
  await page.goto('/#window-toolbar')
  await chooseToolbar(page, 'All-workflow activity', 'running')
  await page.addStyleTag({
    content:
      '.dinkster-window-toolbar-host[data-platform="win32"] { padding-right:148px }',
  })
  await page.evaluate(() => document.fonts.ready)
  for (const state of ['running', 'pending']) {
    await chooseToolbar(page, 'Execution state', state)
    for (const account of [
      'signed-out',
      'signing-in',
      'signed-in',
      'signed-in-empty',
    ]) {
      await chooseToolbar(page, 'Account state', account)
      for (const [platform, width] of [
        ['linux', 384],
        ['darwin', 464],
        ['win32', 520],
      ] as const) {
        const bar = page
          .getByRole('region', { name: `custom dark ${platform}`, exact: true })
          .locator('header')
        await page.setViewportSize({ width, height: 900 })
        await expect(bar.locator('button[aria-pressed]')).toHaveCount(0)
        const geometry = await bar.evaluate((bar) => {
          const rect = bar.getBoundingClientRect(),
            style = getComputedStyle(bar)
          const buttons = [...bar.querySelectorAll('button')].map((button) =>
            button.getBoundingClientRect(),
          )
          return {
            left: rect.left + parseFloat(style.paddingLeft),
            right: rect.right - parseFloat(style.paddingRight),
            first: Math.min(...buttons.map((rect) => rect.left)),
            last: Math.max(...buttons.map((rect) => rect.right)),
            name: bar
              .querySelector('.dinkster-project-name')!
              .getBoundingClientRect().width,
          }
        })
        // At the platform's minimum window every control fits, and the
        // project's name has given way no further than its 64px floor.
        expect(geometry.first).toBe(geometry.left)
        expect(geometry.last).toBeLessThanOrEqual(geometry.right)
        expect(geometry.name).toBeGreaterThanOrEqual(64)
      }
    }
  }
})

test('narrow toolbar keeps region switches in the checked layout menu', async ({
  page,
}) => {
  await page.goto('/#window-toolbar')
  await chooseToolbar(page, 'Account state', 'signed-out')
  const bar = page
    .getByRole('region', { name: 'custom dark linux', exact: true })
    .locator('header')
  for (const state of ['idle', 'running', 'pending']) {
    await chooseToolbar(page, 'Execution state', state)
    await page.setViewportSize({ width: fullRowViewport, height: 900 })
    for (const name of ['Left panel', 'Bottom panel', 'Right panel'])
      await expect(bar.getByRole('button', { name, exact: true })).toBeVisible()
    const layout = bar.getByRole('button', {
      name: 'Customize layout',
      exact: true,
    })
    await layout.scrollIntoViewIfNeeded()
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    )
    await layout.click()
    await expect(bar.getByRole('menuitemcheckbox')).toHaveText([
      'Left bar',
      'Status bar',
    ])
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: fullRowViewport - 1, height: 900 })
    for (const name of ['Left panel', 'Bottom panel', 'Right panel'])
      await expect(bar.getByRole('button', { name, exact: true })).toHaveCount(
        0,
      )
  }
  await page.setViewportSize({ width: 390, height: 900 })
  const trigger = bar.getByRole('button', {
    name: 'Customize layout',
    exact: true,
  })
  await trigger.scrollIntoViewIfNeeded()
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  )
  await trigger.focus()
  await page.keyboard.press('ArrowDown')
  const menu = bar.getByRole('menu', { name: 'Customize layout', exact: true })
  await expect(menu.getByRole('menuitemcheckbox')).toHaveText([
    'Left panel',
    'Bottom panel',
    'Right panel',
    'Left bar',
    'Status bar',
  ])
  await expect(
    menu.getByRole('menuitemcheckbox', { name: 'Left panel', exact: true }),
  ).toBeFocused()
  await page.keyboard.press('ArrowDown')
  const bottom = menu.getByRole('menuitemcheckbox', {
    name: 'Bottom panel',
    exact: true,
  })
  await expect(bottom).toBeFocused()
  await expect(bottom).not.toBeChecked()
  await page.keyboard.press('Enter')
  await expect(menu).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await trigger.click()
  await expect(bottom).toBeChecked()
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: fullRowViewport, height: 900 })
  await expect(
    bar.getByRole('button', { name: 'Bottom panel', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true')
  await page.setViewportSize({ width: 390, height: 900 })
  await trigger.scrollIntoViewIfNeeded()
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  )
  await trigger.click()
  await menu
    .getByRole('menuitem', { name: 'Reset layout', exact: true })
    .click()
  await trigger.click()
  await expect(bottom).not.toBeChecked()
  await page
    .getByRole('heading', { name: 'Window toolbar', exact: true })
    .click()
  await expect(menu).toHaveCount(0)
})

test('narrow layout menu carries the right panel attention on its trigger and item', async ({
  page,
}) => {
  await page.goto('/#window-toolbar')
  await chooseToolbar(page, 'Right panel attention', 'problem')
  const bar = page
    .getByRole('region', { name: 'production dark linux', exact: true })
    .locator('header')
  await page.setViewportSize({ width: fullRowViewport, height: 900 })
  const full = bar.getByRole('button', {
    name: 'Customize layout',
    exact: true,
  })
  await expect(full).toBeVisible()
  await expect(full.locator('.dinkster-attention')).toHaveCount(0)

  await page.setViewportSize({ width: 390, height: 900 })
  const trigger = bar.getByRole('button', {
    name: 'Customize layout, 3 problems',
    exact: true,
  })
  await trigger.scrollIntoViewIfNeeded()
  const badge = trigger.locator('.dinkster-attention')
  await expect(badge).toHaveText('3')
  await expect(badge).toHaveAttribute('data-tone', 'problem')
  const triggerBox = (await trigger.boundingBox())!
  const badgeBox = (await badge.boundingBox())!
  expect(badgeBox.y).toBeLessThan(triggerBox.y)
  expect(badgeBox.x + badgeBox.width).toBeGreaterThan(
    triggerBox.x + triggerBox.width,
  )

  await trigger.click()
  const menu = bar.getByRole('menu', { name: 'Customize layout', exact: true })
  const right = menu.getByRole('menuitemcheckbox', {
    name: 'Right panel, 3 problems',
    exact: true,
  })
  await expect(right.locator('.dinkster-attention')).toHaveText('3')
  await expect(menu.locator('.dinkster-attention')).toHaveCount(1)
  await page.keyboard.press('Escape')

  await chooseToolbar(page, 'Right panel attention', 'none')
  await expect(
    bar.getByRole('button', { name: 'Customize layout', exact: true }),
  ).toBeVisible()
  await expect(bar.locator('.dinkster-attention')).toHaveCount(0)
})

test('44px toolbar keeps account and full compact metadata in one row', async ({
  page,
}) => {
  await page.clock.install()
  await page.goto('/#window-toolbar')
  await chooseToolbar(page, 'Brand presentation', 'wordmark')
  await chooseToolbar(page, 'Account state', 'signed-in')
  const section = page.getByRole('region', {
    name: 'custom dark linux',
    exact: true,
  })
  const bar = section.locator('header')
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    for (const state of ['idle', 'pending']) {
      await chooseToolbar(page, 'Execution state', state)
      await expect(bar).toHaveCSS('height', '44px')
      const account = bar.getByRole('button', {
        name: 'Account menu: Alex Rivers',
        exact: true,
      })
      await expect(account).toHaveCSS('height', '32px')
      await expect(account).toHaveCSS('width', '32px')
      const symbol = bar
        .locator('.dinkster-window-toolbar-brand .dinkster-brand-mark')
        .first()
      await expect(symbol).toHaveCSS('height', '22px')
      await expect(bar.locator('.dinkster-wordmark')).toHaveCount(0)
      const marking = bar.locator('.dinkster-window-identity-compact')
      if (width === 390) {
        await expect(marking).toBeVisible()
        await expect(marking).toHaveText('Custom Dev')
        await expect(marking).toHaveAccessibleName(
          'Custom services, Development project - unpublished sources',
        )
      } else await expect(marking).toBeHidden()
      await expect(
        bar.locator('.dinkster-window-identity [title]'),
      ).toHaveCount(0)
      const help =
        width === 390
          ? ([
              [
                marking,
                'Custom services, Development project - unpublished sources',
              ],
            ] as const)
          : ([
              [
                bar
                  .locator('.dinkster-window-identity-wide')
                  .getByText('Development', { exact: true }),
                'Development project - unpublished sources',
              ],
            ] as const)
      for (const [target, label] of help) {
        await target.hover()
        await page.clock.fastForward(1000)
        await expect(page.getByRole('tooltip')).toHaveText(label)
        await page.keyboard.press('Escape')
        await expect(page.getByRole('tooltip')).toHaveCount(0)
      }
      const bounds = (await bar.boundingBox())!
      for (const button of await bar.getByRole('button').all()) {
        const rect = (await button.boundingBox())!
        expect(rect.x).toBeGreaterThanOrEqual(bounds.x + 12)
        expect(rect.x + rect.width).toBeLessThanOrEqual(
          bounds.x + bounds.width - 12,
        )
        // The slim X that cancels a run is 22 px, centred on the same row.
        if ((await button.getAttribute('data-cancel')) !== null) {
          expect(rect.height).toBe(22)
          expect(rect.y - bounds.y + rect.height / 2).toBe(22)
          continue
        }
        expect(rect.y - bounds.y).toBe(6)
        expect(rect.height).toBe(32)
      }
      await page.keyboard.press('Tab')
      await account.focus()
      await expect(account).toHaveCSS('outline-width', '1px')
      await expect(account).toHaveCSS('outline-offset', '2px')
    }
  }
  await bar
    .getByRole('button', { name: 'Account menu: Alex Rivers', exact: true })
    .click()
  await bar.getByRole('menuitem', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('status', { exact: true })).toHaveText(
    'Signed out',
  )
  await chooseToolbar(page, 'Account state', 'signed-out')
  await bar.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('status', { exact: true })).toHaveText(
    'Sign in opened',
  )
})

test('toolbar search is outlined, capped and centered with native reservations', async ({
  page,
}) => {
  await page.setViewportSize({ width: 2000, height: 900 })
  await page.goto('/#window-toolbar')
  await expect(page.getByRole('region', { name: 'Shortcut keys', exact: true }).locator('kbd')).toHaveText(['Ctrl+Shift+O', 'Cmd+,', 'Alt++', 'Ctrl+Shift+O', 'Ctrl+K', 'Ctrl+C', 'Ctrl+Wheel', 'Cmd+,'])
  for (const theme of ['dark', 'light']) {
    for (const platform of ['linux', 'darwin', 'win32']) {
      const bar = page
        .getByRole('region', { name: `qa ${theme} ${platform}`, exact: true })
        .locator('header')
      const search = bar.getByRole('button', { name: 'Search', exact: true })
      await expect(search).not.toHaveCSS('border-color', 'rgba(0, 0, 0, 0)')
      await expect(search).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      await expect
        .poll(async () => {
          const bounds = (await search.boundingBox())!
          return { width: bounds.width, center: bounds.x + bounds.width / 2 }
        })
        .toEqual({ width: 480, center: 1000 })
    }
  }
})

test('toolbar activity separates running and queued counts and disappears without running work', async ({
  page,
}) => {
  await page.goto('/#window-toolbar')
  await chooseToolbar(page, 'Execution state', 'running')
  await chooseToolbar(page, 'Account state', 'signed-out')
  const bar = page
    .getByRole('region', { name: 'custom dark linux', exact: true })
    .locator('header')
  await expect(bar.locator('.dinkster-run-activity')).toHaveCount(0)
  await chooseToolbar(page, 'All-workflow activity', 'waiting')
  await expect(bar.locator('.dinkster-run-activity')).toHaveCount(0)
  for (const [state, running] of [
    ['running', '1'],
    ['multiple', '3'],
  ] as const) {
    await chooseToolbar(page, 'All-workflow activity', state)
    await expect(
      bar.getByRole('img', { name: `${running} running, 2 queued` }),
    ).toBeVisible()
    await expect(bar.locator('.dinkster-run-activity-running')).toHaveText(
      running,
    )
    await expect(bar.locator('.dinkster-run-activity-waiting')).toHaveText('2')
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await expect
        .poll(async () => {
          const bounds = (await bar.boundingBox())!
          const activity = (await bar
            .locator('.dinkster-run-activity')
            .boundingBox())!
          return (
            activity.x >= bounds.x &&
            activity.x + activity.width <= bounds.x + bounds.width
          )
        })
        .toBe(true)
      for (const control of await bar
        .locator('button, .dinkster-run-activity, .dinkster-window-identity')
        .all()) {
        const bounds = (await control.boundingBox())!
        expect(bounds.x).toBeGreaterThanOrEqual(12)
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 12)
      }
      const search = (await bar
        .getByRole('button', { name: 'Search', exact: true })
        .boundingBox())!
      const activity = (await bar
        .locator('.dinkster-run-activity')
        .boundingBox())!
      expect(search.x + search.width).toBeLessThanOrEqual(activity.x)
      await bar.screenshot({
        path: `test-results/captures/toolbar-run-${state}-${width}.png`,
      })
    }
  }
  await chooseToolbar(page, 'All-workflow activity', 'idle')
  await expect(bar.locator('.dinkster-run-activity')).toHaveCount(0)
})

test('Rich toolbar labels preserve branding, compact geometry and pending focus', async ({
  page,
}) => {
  let release!: () => void
  const imagesReady = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/*symbol-color*.svg', async (route) => {
    await imagesReady
    await route.continue()
  })
  await page.goto('/#window-toolbar', { waitUntil: 'domcontentloaded' })
  await page.addStyleTag({
    content:
      '.dinkster-window-toolbar-host[data-platform="win32"] { padding-right:148px }',
  })
  await chooseToolbar(page, 'Brand presentation', 'wordmark')
  const sections = page.locator('section[aria-label]')
  for (const fixtureWidth of [1440, 929, 928, 873, 872, 793, 792, 390]) {
    for (const section of await sections.all()) {
      const bar = section.locator('header')
      const platform = await bar.getAttribute('data-platform')
      const width =
        fixtureWidth === 390
          ? platform === 'win32'
            ? 512
            : platform === 'darwin'
              ? 456
              : 390
          : fixtureWidth
      await page.setViewportSize({ width, height: 900 })
      const left = platform === 'darwin' ? 92 : 12
      const right = width - (platform === 'win32' ? 148 : 12)
      await expect(bar.locator('button[aria-pressed]')).toHaveCount(
        right - left < components.layout.toolbarFullRowWidth ? 0 : 3,
      )
      const action = bar.getByRole('button', {
        name: 'Dinkster menu',
        exact: true,
      })
      await expect(action).not.toHaveAttribute('title')
      const image = action.locator('.dinkster-window-action-label img')
      await expect(image).toHaveAttribute('src', /symbol-color/)
      expect(
        await image.evaluate((node: HTMLImageElement) => node.complete),
      ).toBe(false)
      await expect(action.locator('.dinkster-wordmark')).toHaveCount(0)
      await expect(action.locator('.dinkster-window-action-icon')).toBeHidden()
      await expect(action.locator('.dinkster-window-action-label')).toHaveCSS(
        'clip-path',
        'none',
      )
      // The D symbol alone, with no arrow.
      await expect(action.locator('svg')).toHaveCount(0)
      const geometry = (await image.boundingBox())!
      expect(geometry.width).toBe(22)
      expect(geometry.height).toBe(22)
      expect((await bar.boundingBox())!.height).toBe(44)
      for (const button of await bar.getByRole('button').all()) {
        const rect = (await button.boundingBox())!
        expect(rect.x).toBeGreaterThanOrEqual(left)
        expect(rect.x + rect.width).toBeLessThanOrEqual(right)
      }
    }
  }
  release()
  await expect
    .poll(() =>
      sections
        .first()
        .locator('.dinkster-window-action-label img')
        .evaluate((node: HTMLImageElement) => node.naturalWidth),
    )
    .toBeGreaterThan(0)
  for (const width of [1440, 512]) {
    await page.setViewportSize({ width, height: 900 })
    for (const theme of ['dark', 'light'])
      await page
        .getByRole('region', { name: `qa ${theme} win32`, exact: true })
        .locator('header')
        .screenshot({
          path: `test-results/captures/window-toolbar-wordmark-${theme}-${width}.png`,
        })
  }
  const action = sections
    .first()
    .getByRole('button', { name: 'Dinkster menu', exact: true })
  await action.click()
  await expect(page.getByRole('status')).toHaveText('Dinkster opened')
  await sections
    .first()
    .getByRole('button', { name: 'Search', exact: true })
    .click()
  await chooseToolbar(page, 'Execution state', 'pending')
  await action.focus()
  await expect(action).toBeFocused()
  await expect(action).toBeDisabled()
  await expect(action).toHaveAttribute('aria-busy', 'true')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Space')
  await expect(page.getByRole('status')).toHaveText('Search opened')
  await expect(action.locator('.dinkster-window-action-icon img')).toBeHidden()
  await sections.first().locator('header').screenshot({
    path: 'test-results/captures/window-toolbar-wordmark-pending-512.png',
  })
  await chooseToolbar(page, 'Execution state', 'idle')
  await expect(action).toBeEnabled()
  await chooseToolbar(page, 'Brand presentation', 'menu')
  await expect(
    sections
      .first()
      .getByRole('button', { name: 'Dinkster menu', exact: true })
      .locator('.dinkster-wordmark'),
  ).toHaveCount(0)
})

for (const state of ['running', 'pending'])
  test(`toolbar caps project text, keeps it at every width and gives spare width to Search when ${state}`, async ({
    page,
  }) => {
    await page.goto('/#window-toolbar')
    await page.addStyleTag({
      content:
        '.dinkster-window-toolbar-host[data-platform="win32"] { padding-right:148px }',
    })
    await chooseToolbar(page, 'Execution state', state)
    await chooseToolbar(page, 'Account state', 'signed-out')
    await chooseToolbar(page, 'Brand presentation', 'wordmark')
    const name = 'An exceptionally long project name beyond the visible limit'
    await page.getByLabel('Project name').fill(name)
    await page.evaluate(() => document.fonts.ready)
    for (const platform of ['linux', 'darwin', 'win32']) {
      const reservation =
        platform === 'win32' ? 160 : platform === 'darwin' ? 104 : 24
      const bar = page
        .getByRole('region', { name: `custom dark ${platform}`, exact: true })
        .locator('header')
      const search = bar.getByRole('button', { name: 'Search', exact: true })
      const project = bar.getByRole('button', { name, exact: true })
      for (const contentWidth of [1040, 940, 939.5, 939, 769]) {
        // A fractional container width must not leave a gap between the two forms.
        await page.setViewportSize({
          width: Math.ceil(contentWidth + reservation),
          height: 900,
        })
        await bar.evaluate((node, width) => {
          node.style.width = `${width}px`
        }, contentWidth + reservation)
        await page.evaluate(
          () =>
            new Promise<void>((resolve) => {
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              )
            }),
        )
        if (state === 'pending') {
          await chooseToolbar(page, 'Execution state', 'running')
          const before = await bar.getByRole('button').evaluateAll((nodes) =>
            nodes.map((node) => {
              const rect = node.getBoundingClientRect()
              return [rect.x, rect.width]
            }),
          )
          await chooseToolbar(page, 'Execution state', 'pending')
          expect(
            await bar.getByRole('button').evaluateAll((nodes) =>
              nodes.map((node) => {
                const rect = node.getBoundingClientRect()
                return [rect.x, rect.width]
              }),
            ),
          ).toEqual(before)
          for (const label of ['Dinkster menu', 'Cancel Long run']) {
            const action = bar.getByRole('button', {
              name: label,
              exact: true,
            })
            await expect(action).toBeDisabled()
            await expect(action).toHaveAttribute('aria-busy', 'true')
            const spinner = (await action
              .locator('.dinkster-spinner')
              .boundingBox())!
            const actionBounds = (await action.boundingBox())!
            expect(spinner.y + spinner.height / 2).toBe(
              actionBounds.y + actionBounds.height / 2,
            )
            if (label === 'Cancel Long run')
              expect(spinner.x + spinner.width / 2).toBe(
                actionBounds.x + actionBounds.width / 2,
              )
          }
        }
        await expect(project).not.toHaveAttribute('title')
        await expect(project).toHaveAttribute('data-tooltip-label', name)
        // The project keeps its folder and name in both rows.
        const text = project.locator('.dinkster-project-name')
        await expect(project.locator('svg').first()).toBeVisible()
        await expect(text).toHaveCSS('text-overflow', 'ellipsis')
        expect(
          await text.evaluate((node) => node.scrollWidth > node.clientWidth),
        ).toBe(true)
        if (contentWidth >= 940) {
          await expect(search.locator('.dinkster-shortcut')).toBeVisible()
          expect((await text.boundingBox())!.width).toBe(160)
          const projectBounds = (await project.boundingBox())!
          const searchBounds = (await search.boundingBox())!
          expect(searchBounds.width).toBeGreaterThanOrEqual(116)
          const actionsBounds = (await bar
            .locator('.dinkster-window-toolbar-actions')
            .boundingBox())!
          // Search fills the space between the project and the actions.
          expect(
            searchBounds.x - projectBounds.x - projectBounds.width,
          ).toBeGreaterThanOrEqual(4)
          expect(actionsBounds.x - searchBounds.x - searchBounds.width).toBe(4)
        } else {
          await expect(search.locator('.dinkster-shortcut')).toBeHidden()
          const width = (await text.boundingBox())!.width
          expect(width).toBeGreaterThanOrEqual(64)
          expect(width).toBeLessThanOrEqual(160)
        }
        const bounds = await bar.evaluate((node) => {
          const rect = node.getBoundingClientRect()
          const style = getComputedStyle(node)
          return {
            left: rect.left + parseFloat(style.paddingLeft),
            right: rect.right - parseFloat(style.paddingRight),
          }
        })
        const controls = await bar
          .locator(
            'button, .dinkster-window-identity, .dinkster-window-toolbar-service',
          )
          .evaluateAll((nodes) =>
            nodes
              .filter((node) => node.getClientRects().length)
              .map((node) => {
                const rect = node.getBoundingClientRect()
                return { left: rect.left, right: rect.right }
              }),
          )
        for (const [index, rect] of controls.entries()) {
          expect(rect.left).toBeGreaterThanOrEqual(bounds.left)
          expect(rect.right).toBeLessThanOrEqual(bounds.right)
          for (const previous of controls.slice(0, index))
            expect(
              rect.right <= previous.left || rect.left >= previous.right,
            ).toBe(true)
        }
        if (contentWidth === 940 || contentWidth === 769)
          await bar.screenshot({
            path: `test-results/captures/toolbar-expanded-${platform}-${contentWidth}-${state}.png`,
          })
      }
    }
  })

for (const state of ['idle', 'running', 'pending'])
  test(`Window toolbar keeps actions and identity inside native reservations when ${state}`, async ({
    page,
  }) => {
    await page.goto('/#window-toolbar')
    await page.addStyleTag({
      content:
        '.dinkster-window-toolbar-host[data-platform="win32"] { padding-right:148px }',
    })
    await chooseToolbar(page, 'Account state', 'signed-out')
    const sections = page.locator('section[aria-label]')
    await expect(sections).toHaveCount(18)
    await chooseToolbar(page, 'Execution state', state)
    for (const fixtureWidth of [1440, 929, 928, 873, 872, 793, 792, 390]) {
      for (const section of await sections.all()) {
        if (
          fixtureWidth !== 1440 &&
          fixtureWidth !== 390 &&
          !(await section.getAttribute('aria-label'))!.startsWith('qa dark ')
        )
          continue
        const bar = section.locator('header')
        const platform = await bar.getAttribute('data-platform')
        const width =
          fixtureWidth === 390
            ? platform === 'win32'
              ? 512
              : platform === 'darwin'
                ? 456
                : 390
            : fixtureWidth
        await page.setViewportSize({ width, height: 900 })
        const bounds = (await bar.boundingBox())!
        expect(bounds.height).toBe(44)
        const left = platform === 'darwin' ? 92 : 12
        const right = width - (platform === 'win32' ? 148 : 12)
        await expect(bar.locator('button[aria-pressed]')).toHaveCount(
          right - left < components.layout.toolbarFullRowWidth ? 0 : 3,
        )
        const search = bar.getByRole('button', { name: 'Search', exact: true })
        const compact = right - left < 940
        await expect(search).toHaveAttribute('data-tooltip-shortcut', 'Ctrl+K')
        await expect(search).toHaveAccessibleDescription('Ctrl+K')
        if (compact) {
          await expect(search.locator('svg')).toBeVisible()
          await expect(search.locator('.dinkster-shortcut')).toBeHidden()
        } else {
          await expect(search.locator('svg')).toBeHidden()
          await expect(search.locator('.dinkster-shortcut')).toBeVisible()
          const hint = (await search.locator('.dinkster-shortcut').boundingBox())!
          const action = (await search.boundingBox())!
          expect(hint.x + hint.width).toBeLessThanOrEqual(
            action.x + action.width,
          )
        }
        const serviceLabel = bar.locator('.dinkster-window-toolbar-service')
        if (compact) {
          await expect(serviceLabel).toBeHidden()
          for (const marking of await bar
            .locator('.dinkster-window-identity-compact')
            .all()) {
            await expect(marking).toBeVisible()
            const rect = (await marking.boundingBox())!
            const action = (await search.boundingBox())!
            expect(rect.y).toBeGreaterThanOrEqual(action.y)
            expect(rect.y + rect.height).toBeLessThanOrEqual(
              action.y + action.height,
            )
          }
        } else {
          for (const metadata of await bar
            .locator(
              '.dinkster-window-identity, .dinkster-window-toolbar-service',
            )
            .all()) {
            const rect = (await metadata.boundingBox())!
            expect(rect.y + rect.height).toBeGreaterThan(
              (await search.boundingBox())!.y,
            )
          }
        }
        const controls = bar.locator(
          'button, .dinkster-window-identity, .dinkster-window-toolbar-service',
        )
        const rectangles = await controls.evaluateAll((nodes) =>
          nodes
            .filter((node) => node.getClientRects().length > 0)
            .map((node) => {
              const rect = node.getBoundingClientRect()
              return {
                left: rect.left,
                right: rect.right,
                top: rect.top,
                bottom: rect.bottom,
              }
            }),
        )
        for (const [index, rect] of rectangles.entries()) {
          expect(rect.left).toBeGreaterThanOrEqual(left)
          expect(rect.right).toBeLessThanOrEqual(right)
          expect(rect.top).toBeGreaterThanOrEqual(bounds.y)
          expect(rect.bottom).toBeLessThanOrEqual(bounds.y + 44)
          for (const previous of rectangles.slice(0, index))
            expect(
              rect.right <= previous.left ||
                rect.left >= previous.right ||
                rect.bottom <= previous.top ||
                rect.top >= previous.bottom,
              JSON.stringify({ state, width, platform, rect, previous }),
            ).toBe(true)
        }
        if (fixtureWidth === 390 || width === 1440)
          for (const label of [
            'Dinkster menu',
            'Search',
            'Sample project',
            'Collaboration',
            'Customize layout',
          ])
            await expect(
              bar.getByRole('button', { name: label, exact: true }),
            ).toBeVisible()
        const cancel = bar.getByRole('button', {
          name: 'Cancel Long run',
          exact: true,
        })
        if (state === 'idle') await expect(cancel).toHaveCount(0)
        else if (state === 'pending') {
          await expect(cancel).toBeDisabled()
          await expect(cancel).toHaveAttribute('aria-busy', 'true')
        } else await expect(cancel).toBeEnabled()
      }
      if ((state === 'idle' && fixtureWidth === 1440) || fixtureWidth === 390) {
        const width = fixtureWidth === 390 ? 512 : fixtureWidth
        await page.setViewportSize({ width, height: 900 })
        const name =
          state === 'idle'
            ? 'production dark win32'
            : state === 'running'
              ? 'qa dark win32'
              : 'custom light win32'
        await page.getByRole('region', { name, exact: true }).screenshot({
          path: `test-results/captures/window-toolbar-${state}-${width}.png`,
        })
        if (fixtureWidth === 390 && state === 'pending') {
          await page.setViewportSize({ width: 456, height: 900 })
          await page
            .getByRole('region', { name: 'custom light darwin', exact: true })
            .screenshot({
              path: 'test-results/captures/window-toolbar-mac-pending-456.png',
            })
        }
      }
    }
    await chooseToolbar(page, 'Execution state', 'running')
    const first = sections.first()
    const search = first.getByRole('button', { name: 'Search', exact: true })
    await chooseToolbar(page, 'Search shortcut', 'Alt+K')
    await expect(search).toHaveAccessibleDescription('Alt+K')
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(search.locator('kbd')).toHaveText(['Alt+K'])
    await expect(search.locator('kbd').first()).toBeVisible()
    await chooseToolbar(page, 'Search shortcut', '')
    await expect(search.locator('kbd')).toHaveCount(0)
    await expect(search).not.toHaveAttribute('title')
    await page.setViewportSize({ width: 512, height: 900 })
    await page.clock.install()
    await search.hover()
    await page.clock.fastForward(1000)
    await expect(page.getByRole('tooltip')).toHaveText('Search')
    await search.click()
    await expect(page.getByRole('status')).toHaveText('Search opened')
    await first.getByRole('button', { name: 'Cancel Long run' }).click()
    await expect(page.getByRole('status')).toHaveText('Run cancelled')
    const trigger = first.getByRole('button', {
      name: 'Dinkster menu',
      exact: true,
    })
    await trigger.click()
    await expect(first.getByRole('menu')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(first.getByRole('menu')).toBeHidden()
    await trigger.click()
    await first.getByRole('menuitem', { name: 'Projects' }).click()
    await expect(first.getByRole('menu')).toBeHidden()
    await expect(page.getByRole('status')).toHaveText('Projects opened')
    await page.addScriptTag({ content: axe.source })
    expect(
      await page.evaluate(
        async () =>
          (await (window as unknown as { axe: typeof axe }).axe.run())
            .violations,
      ),
    ).toEqual([])
  })
