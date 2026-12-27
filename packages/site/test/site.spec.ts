import { expect, test, type Page } from '../../e2e/visual.js'
import axe from 'axe-core'
import type { AccountModel } from '../src/account.js'
import type { AuthorizationConfig } from '../src/authorization.js'

const profile: AccountModel = {
  screen: {
    id: 'account.profile',
    layout: 'account',
    nav: 'profile',
    blocks: [
      { t: 'h1', text: 'Profile' },
      {
        t: 'facts',
        items: [
          { label: 'Username', value: 'alice' },
          { label: 'Email', value: 'alice@example.test', chip: 'Verified' },
        ],
      },
      { t: 'field', id: 'display-name', label: 'Display name', value: 'Alice' },
      {
        t: 'button',
        text: 'Save',
        role: 'neutral',
        press: 'commits',
        disabled: true,
        changed_fields: ['display-name'],
      },
    ],
  },
  state: { flags: {}, flash: null },
  navigation: [
    {
      id: 'profile',
      text: 'Profile',
      go: 'account.profile',
      href: '/account/profile',
    },
    {
      id: 'api-keys',
      text: 'API Keys',
      go: 'account.api-keys',
      href: '/account/api-keys',
    },
  ],
  username: 'Alice',
  email: 'alice@example.test',
  signOut: { text: 'Sign out', role: 'remove', press: 'aside' },
}

async function open(
  page: Page,
  model: AccountModel = structuredClone(profile),
) {
  await page.route('**/fixture', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Account test</title><link rel="stylesheet" href="/assets/style.css"></head><body class="dinkster-root" data-density="site" data-theme="dark"><div id="root"></div><script type="module">
    import { accountView } from '/account-view.js';
    window.model = ${JSON.stringify(model)};
    window.actions = [];
    window.view = accountView({root:document.getElementById('root'), config:{providers:['github','google']},
      onAction: async control => { window.actions.push(control.text); await new Promise(resolve => { window.finish = resolve }); },
      onNavigate: id => { window.navigated = id; window.model.screen.id = id; window.model.screen.nav = 'api-keys'; window.view.load(window.model, () => new Promise(resolve => { window.finishRead = () => resolve(window.model); })); },
      onChange: (id, value) => { window.changed = {id, value}; }
    }); window.view.render(window.model);
  </script></body></html>`,
    }),
  )
  await page.goto('/fixture')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
}

test('visible account choices send the selected ID and lock during checkout', async ({
  page,
}) => {
  const model = structuredClone(profile)
  model.screen.blocks = [
    { t: 'h1', text: 'Billing' },
    {
      t: 'select',
      kind: 'radio',
      id: 'credit-pack',
      label: 'Credit pack',
      options: ['$20 in credits for $19', '$5 in credits for $5'],
      values: ['credit_2000', 'credit_500'],
      value: 'credit_500',
    },
    { t: 'button', text: 'Buy credits', press: 'opens' },
  ]
  await open(page, model)
  const group = page.getByRole('radiogroup', { name: 'Credit pack' })
  const selected = group.getByRole('radio', { name: '$5 in credits for $5' })
  await expect(selected).toBeChecked()
  await selected.press('ArrowLeft')
  await expect(group.getByRole('radio').first()).toBeChecked()
  expect(await page.evaluate('window.changed')).toEqual({
    id: 'credit-pack',
    value: 'credit_2000',
  })
  await page.getByRole('button', { name: 'Buy credits' }).click()
  await expect(selected).toBeDisabled()
  await page.evaluate('window.finish()')
  await expect(selected).toBeEnabled()
})

test('the only sign-in method keeps Unlink disabled and aligned with Link', async ({
  page,
}) => {
  const model = structuredClone(profile)
  model.screen.id = 'account.security'
  model.screen.blocks = [
    { t: 'h1', text: 'Security' },
    {
      t: 'section',
      text: 'Sign-in methods',
      blocks: [
        {
          t: 'panel',
          blocks: [
            {
              t: 'rows',
              items: [
                {
                  label: 'Password',
                  detail: 'Not set',
                  actions: [{ text: 'Set by email' }],
                },
                {
                  label: 'Google',
                  detail: 'Linked',
                  actions: [
                    {
                      text: 'Unlink',
                      role: 'remove',
                      providerName: 'google',
                      disabled: 'Your only sign-in method',
                    },
                  ],
                },
                {
                  label: 'GitHub',
                  detail: 'Not linked',
                  actions: [
                    { text: 'Link', role: 'add', providerName: 'github' },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ]
  await open(page, model)
  const unlink = page.getByRole('button', { name: 'Unlink' })
  const link = page.getByRole('button', { name: 'Link', exact: true })
  await expect(unlink).toBeDisabled()
  await expect(link).toBeEnabled()
  await expect(page.getByText('Only method')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 720 })
    await page
      .locator('.dinkster-panel')
      .first()
      .screenshot({ path: `test-results/captures/methods-${width}.png` })
    const right = (element: Element) => element.getBoundingClientRect().right
    expect(await unlink.evaluate(right)).toBe(await link.evaluate(right))
    const heights = await page
      .locator('[data-account-row]')
      .evaluateAll((rows) => rows.map((row) => row.clientHeight))
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(2)
  }
})

test('administration waits for answers and retains controls while refreshing', async ({ page }, testInfo) => {
  await page.clock.install()
  await page.clock.pauseAt(new Date())
  await page.route('**/admin-fixture', (route) => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Administration test</title><link rel="stylesheet" href="/assets/style.css"></head><body class="dinkster-root" data-density="site" data-theme="dark"><div id="root"></div><script type="module">
      import { adminView } from '/admin.js';
      window.reads = []; window.frames = [];
      function frame() {
        const answer = document.querySelector('.dinkster-page-load-answer');
        if (answer) window.frames.push(answer.textContent);
        requestAnimationFrame(frame);
      } requestAnimationFrame(frame);
      window.dispose = adminView({root:document.getElementById('root'), request:path => new Promise((resolve,reject) => window.reads.push({path,resolve,reject}))});
    </script></body></html>`,
  }))
  await page.goto('/admin-fixture')
  await expect(page.getByRole('heading', { name: 'Accounts', exact: true })).toBeVisible()
  await expect(page.getByText('QA environment - test accounts and data.', { exact: true })).toBeVisible()
  await expect(page.getByText('No accounts yet')).toHaveCount(0)
  await page.clock.runFor(199)
  await expect(page.getByRole('status').filter({ hasText: 'Loading accounts' })).toHaveCount(0)
  await page.clock.runFor(1)
  await expect(page.getByText('Loading accounts...', { exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('administration-loading.png') })
  const account = {
    id: 'alice', kind: 'user', name: 'Alice', email: 'alice@example.test',
    admin: false, real_partner_access: true, daily_limit_mode: 'default', daily_limit_usd: null,
  }
  await page.evaluate((account) => {
    const state = window as unknown as { reads: { resolve(value: unknown): void }[] }
    state.reads[0]!.resolve([account])
  }, account)
  await page.clock.runFor(300)
  await expect(page.getByText('Alice', { exact: true })).toBeVisible()
  await page.clock.runFor(32)
  const frames = await page.evaluate(() => (window as unknown as { frames: string[] }).frames)
  expect(frames.length).toBeGreaterThan(0)
  expect([...new Set(frames)]).toHaveLength(1)
  expect(frames[0]).toContain('Alice')
  expect(frames[0]).not.toContain('No accounts yet')
  await page.screenshot({ path: testInfo.outputPath('administration-ready.png') })

  const search = page.getByRole('searchbox', { name: 'Search accounts' })
  const input = await search.elementHandle()
  await search.fill('Bob')
  const clear = page.getByRole('button', { name: 'Clear account search', exact: true })
  await clear.hover()
  await page.clock.runFor(500)
  await expect(page.getByRole('tooltip')).toHaveText('Clear account search')
  await page.mouse.move(0, 0)
  await page.clock.runFor(300)
  await search.focus()
  await page.keyboard.press('Tab')
  await expect(clear).toBeFocused()
  await expect(page.getByRole('tooltip')).toHaveText('Clear account search')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await page.clock.runFor(1000)
  await expect(search).toHaveValue('Bob')
  await expect(page.getByText('Alice', { exact: true })).toBeVisible()
  expect(await input!.evaluate((node) => node === document.querySelector('input[type="search"]'))).toBe(true)
  await page.evaluate(() => {
    const state = window as unknown as { reads: { path: string; resolve(value: unknown): void }[] }
    if (!state.reads[1]!.path.includes('search=Bob')) throw new Error('Search query was not sent')
    state.reads[1]!.resolve([])
  })
  await expect(page.getByText('No matching accounts')).toBeVisible()
  await expect(page.getByText('Alice', { exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('administration-empty.png') })
  expect(await input!.evaluate((node) => node === document.querySelector('input[type="search"]'))).toBe(true)
  await search.fill('')
  await expect(page.getByText('No matching accounts')).toBeVisible()
  await expect(page.getByText('No accounts yet')).toHaveCount(0)

  await page.getByRole('link', { name: 'Invitations', exact: true }).click()
  await expect(page.getByText('No invitations yet')).toHaveCount(0)
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.evaluate(() => {
    const state = window as unknown as { reads: { resolve(value: unknown): void; reject(reason: unknown): void }[] }
    state.reads[3]!.reject(Object.assign(new Error('Unavailable'), { status: 503 }))
    state.reads[2]!.resolve([{ email: 'stale@example.test', real_partner_access: true }])
  })
  await expect(page.getByRole('alert')).toContainText('Could not load settings')
  await expect(page.getByText('stale@example.test')).toHaveCount(0)
  await expect(page.getByRole('textbox')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('administration-failure.png') })
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await page.evaluate(() => {
    const state = window as unknown as { reads: { resolve(value: unknown): void }[] }
    state.reads[4]!.resolve({ default_daily_limit_usd: '3.25', daily_total_limit_usd: '81.50', monthly_total_limit_usd: null })
  })
  await expect(page.getByRole('textbox', { name: 'Default daily limit per account (USD)' })).toHaveValue('3.25')
  await expect(page.getByRole('textbox', { name: 'QA-wide daily total (USD)' })).toHaveValue('81.50')
  await expect(page.getByRole('textbox', { name: 'QA-wide daily total (USD)' })).toBeEnabled()
  await page.clock.runFor(1000)
  await page.screenshot({ path: testInfo.outputPath('administration-settings.png') })
  await page.getByRole('textbox', { name: 'QA-wide daily total (USD)' }).fill('91.75')
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: 'Undo changes', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'QA-wide daily total (USD)' })).toHaveValue('81.50')
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: 'History', exact: true }).click()
  await page.evaluate(() => {
    const state = window as unknown as { reads: { reject(reason: unknown): void }[] }
    state.reads[5]!.reject(Object.assign(new Error('Forbidden'), { status: 403 }))
  })
  await expect(page.getByRole('alert')).toHaveText('You do not have access to administration')
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
  await expect(page.getByText('No changes yet')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('administration-refusal.png') })

  await page.addInitScript(() => {
    const releases: (() => void)[] = []
    document.fonts.load = () => new Promise<FontFace[]>((resolve) => releases.push(() => resolve([])))
    ;(window as unknown as { releaseFonts(): void }).releaseFonts = () => releases.forEach((release) => release())
  })
  await page.goto('/admin-fixture')
  const shell = page.locator('.dinkster-shell')
  await expect(shell).toHaveCSS('opacity', '0')
  await page.clock.runFor(199)
  await expect(shell).toHaveCSS('opacity', '0')
  await page.clock.runFor(1)
  await expect(shell).toHaveCSS('opacity', '1')
  await expect(page.getByRole('img', { name: 'Dinkster', exact: true })).toBeVisible()

  await page.goto('/admin-fixture')
  await expect(shell).toHaveCSS('opacity', '0')
  await page.evaluate(() => (window as unknown as { releaseFonts(): void }).releaseFonts())
  await expect(shell).toHaveCSS('opacity', '1')
})

test('administration only offers paging to existing account rows', async ({ page }) => {
  await page.route('**/paging-fixture', (route) => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html><head><link rel="stylesheet" href="/assets/style.css"></head><body class="dinkster-root" data-density="site"><div id="root"></div><script type="module">
      import { adminView } from '/admin.js';
      window.count = 50;
      adminView({root:document.getElementById('root'), request:async path => {
        const query = new URL(path, location.origin).searchParams;
        const offset = Number(query.get('offset'));
        const rows = Array.from({length:window.count}, (_,i) => ({id:String(i),kind:'user',name:'Account '+i,email:null,admin:false,real_partner_access:false,daily_limit_mode:'default',daily_limit_usd:null})).slice(offset, offset+Number(query.get('limit')));
        if (window.hold) return new Promise(resolve => window.release = () => resolve(rows));
        return rows;
      }});
    </script></body></html>`,
  }))
  await page.goto('/paging-fixture')
  const previous = page.getByRole('button', { name: 'Previous', exact: true })
  const next = page.getByRole('button', { name: 'Next', exact: true })
  await expect(page.getByText('Account 49', { exact: true })).toBeVisible()
  await expect(previous).toHaveCount(0)
  await expect(next).toHaveCount(0)
  await page.evaluate(() => { (window as unknown as {count:number}).count = 101 })
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(next).toBeVisible()
  await expect(page.getByText('Account 50', { exact: true })).toHaveCount(0)
  await page.evaluate(() => { (window as unknown as {hold:boolean}).hold = true })
  await next.click()
  await expect(previous).toHaveCount(0)
  await expect(page.getByText('Account 49', { exact: true })).toBeVisible()
  await page.evaluate(() => {
    const state = window as unknown as {hold:boolean;release():void}
    state.hold = false
    state.release()
  })
  await expect(page.getByText('Account 50', { exact: true })).toBeVisible()
  await expect(previous).toBeVisible()
  await expect(next).toBeVisible()
  const nextBounds = await next.boundingBox()
  expect(nextBounds).not.toBeNull()
  await next.click({ position: { x: nextBounds!.width - 2, y: nextBounds!.height / 2 } })
  await expect(page.getByText('Account 100', { exact: true })).toBeVisible()
  await expect(next).toHaveCount(0)
  await previous.click()
  await expect(page.getByText('Account 50', { exact: true })).toBeVisible()
})

test('administration draws search and New invitation before lists answer and keeps them in place', async ({ page }) => {
  await page.route('**/admin-controls-fixture', (route) => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Administration controls</title><link rel="stylesheet" href="/assets/style.css"></head><body class="dinkster-root" data-density="site" data-theme="dark"><div id="root"></div><script type="module">
      import { adminView } from '/admin.js';
      window.reads = [];
      window.dispose = adminView({root:document.getElementById('root'), request:path => new Promise((resolve,reject) => window.reads.push({path,resolve,reject}))});
    </script></body></html>`,
  }))
  await page.goto('/admin-controls-fixture')

  const searchBox = page.getByRole('searchbox', { name: 'Search accounts' })
  const searchButton = page.getByRole('button', { name: 'Search', exact: true })
  await expect(searchBox).toBeVisible()
  await expect(searchBox).toBeDisabled()
  await expect(searchButton).toBeVisible()
  await expect(searchButton).toBeDisabled()
  const pendingSearchRect = await searchBox.boundingBox()

  await page.evaluate(() => {
    const state = window as unknown as { reads: { reject(reason: unknown): void }[] }
    state.reads[0]!.reject(Object.assign(new Error('Unavailable'), { status: 503 }))
  })
  await expect(page.getByRole('alert')).toContainText('Could not load accounts')
  await expect(searchBox).toBeVisible()
  await expect(searchBox).toBeDisabled()
  await expect(searchButton).toBeDisabled()
  expect(await searchBox.boundingBox()).toEqual(pendingSearchRect)

  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await page.evaluate(() => {
    const state = window as unknown as { reads: { resolve(value: unknown): void }[] }
    state.reads[1]!.resolve([{
      id: 'alice', kind: 'user', name: 'Alice', email: 'alice@example.test',
      admin: false, real_partner_access: true, daily_limit_mode: 'default', daily_limit_usd: null,
    }])
  })
  await expect(page.getByText('Alice', { exact: true })).toBeVisible()
  await expect(searchBox).toBeEnabled()
  await expect(searchButton).toBeEnabled()
  expect(await searchBox.boundingBox()).toEqual(pendingSearchRect)

  await page.getByRole('link', { name: 'Invitations', exact: true }).click()
  const newInvitation = page.getByRole('button', { name: 'New invitation', exact: true })
  await expect(newInvitation).toBeVisible()
  await expect(newInvitation).toBeDisabled()
  const pendingInviteRect = await newInvitation.boundingBox()
  await expect(page.getByRole('textbox', { name: 'Email' })).toHaveCount(0)

  await page.evaluate(() => {
    const state = window as unknown as { reads: { reject(reason: unknown): void }[] }
    state.reads[2]!.reject(Object.assign(new Error('Unavailable'), { status: 503 }))
  })
  await expect(page.getByRole('alert')).toContainText('Could not load invitations')
  await expect(newInvitation).toBeVisible()
  await expect(newInvitation).toBeDisabled()
  expect(await newInvitation.boundingBox()).toEqual(pendingInviteRect)

  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await page.evaluate(() => {
    const state = window as unknown as { reads: { resolve(value: unknown): void }[] }
    state.reads[3]!.resolve([{ email: 'guest@example.test', real_partner_access: false }])
  })
  await expect(page.getByText('guest@example.test', { exact: true })).toBeVisible()
  await expect(newInvitation).toBeEnabled()
  expect(await newInvitation.boundingBox()).toEqual(pendingInviteRect)
})

test('account load failures keep the previous answer and only offer usable retries', async ({ page }, testInfo) => {
  await open(page)
  const fail = async (status = 503) => page.evaluate(async (status) => {
    const current = window as unknown as { model: AccountModel; view: { load(model: AccountModel, read: () => Promise<AccountModel>): Promise<void> } }
    await current.view.load(current.model, async () => { throw Object.assign(new Error('Server details'), { status }) })
  }, status)
  await fail()
  await expect(page.getByRole('alert')).toHaveText('Could not load account Retry')
  await expect(page.getByLabel('Display name')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('account-first-failure.png') })
  await page.evaluate(async () => {
    const current = window as unknown as { model: AccountModel; view: { load(model: AccountModel, read: () => Promise<AccountModel>): Promise<void> } }
    await current.view.load(current.model, async () => current.model)
  })
  await expect(page.getByLabel('Display name')).toHaveValue('Alice')
  await fail()
  await expect(page.getByRole('alert')).toHaveText('Could not load account Retry')
  await expect(page.getByLabel('Display name')).toHaveValue('Alice')
  await page.screenshot({ path: testInfo.outputPath('account-refresh-failure.png') })
  await fail(403)
  await expect(page.getByRole('alert')).toHaveText('Could not load account. You do not have access.')
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0)
})

test('captures reject missing product fonts rather than saving fallback pixels', async ({
  page,
}) => {
  await page.route('**/missing.woff2', (route) =>
    route.fulfill({ status: 404 }),
  )
  await page.goto('/account.html')
  await page.setContent(
    '<style>@font-face {font-family:"Noto Sans Missing";src:url("/missing.woff2")}body {font-family:"Noto Sans Missing"}</style><p>Product text</p>',
  )
  await expect(page.screenshot()).rejects.toThrow()
  await expect(page.getByText('Product text').screenshot()).rejects.toThrow()
})

test('templates fetch renderer dependencies before service controllers run', async ({
  page,
}) => {
  await page.route('**/site/**', (route) =>
    route.continue({ url: route.request().url().replace('/site/', '/') }),
  )
  await page.route('**/account.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: '' }),
  )
  await page.route('**/site/authorization.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: '' }),
  )
  for (const [template, renderer] of [
    ['account', 'account-view.js'],
    ['authorization', 'authorization.js'],
  ]) {
    await page.goto(`/${template}.html`)
    await expect
      .poll(() =>
        page.evaluate(() =>
          performance
            .getEntriesByType('resource')
            .map((entry) => new URL(entry.name).pathname),
        ),
      )
      .toEqual(
        expect.arrayContaining([
          `/site/${renderer}`,
          expect.stringMatching(/^\/site\/assets\/[^/]+\.js$/),
        ]),
      )
  }
})

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`Save stays readable while enabling and disabling (${reducedMotion})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion })
    await open(page)
    await expect(
      page.getByRole('button', { name: 'Save', exact: true }),
    ).toBeDisabled()
    const contrasts = await page
      .getByLabel('Display name')
      .evaluate(async (input: HTMLInputElement) => {
        const save = document.querySelector<HTMLButtonElement>(
          'button[type="submit"]',
        )!
        const ratios: number[] = []
        const sample = () => {
          const style = getComputedStyle(save)
          const layers: string[] = []
          for (let node: Element | null = save; node; node = node.parentElement)
            layers.unshift(getComputedStyle(node).backgroundColor)
          let background = [255, 255, 255]
          for (const layer of layers) {
            const channels = layer.match(/[\d.]+/g)!.map(Number)
            const alpha = channels[3] ?? 1
            background = background.map((behind, index) =>
              channels[index]! * alpha + behind * (1 - alpha),
            )
          }
          const foreground = style.color.match(/[\d.]+/g)!.slice(0, 3).map(Number)
          const luminances = [foreground, background].map((channels) =>
            channels
              .map((channel) => channel / 255)
              .map((channel) =>
                channel <= 0.04045
                  ? channel / 12.92
                  : ((channel + 0.055) / 1.055) ** 2.4,
              )
              .reduce(
                (sum, channel, index) =>
                  sum + channel * [0.2126, 0.7152, 0.0722][index]!,
                0,
              ),
          )
          ratios.push(
            (Math.max(...luminances) + 0.05) / (Math.min(...luminances) + 0.05),
          )
        }
        sample()
        for (const value of ['Alice Example', 'Alice']) {
          input.value = value
          input.dispatchEvent(new Event('input', { bubbles: true }))
          sample()
          for (let frame = 0; frame < 12; frame++) {
            await new Promise(requestAnimationFrame)
            sample()
          }
        }
        return ratios
      })
    expect(Math.min(...contrasts)).toBeGreaterThanOrEqual(4.5)
    await expect(
      page.getByRole('button', { name: 'Save', exact: true }),
    ).toBeDisabled()
  })
}

for (const width of [1280, 1440, 1920, 390]) {
  test(`profile shared shell and keyboard labels at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const grouped = structuredClone(profile)
    const [title, facts, field, save] = grouped.screen.blocks
    grouped.screen.blocks = [
      title!,
      { t: 'panel', blocks: [field!] },
      save!,
      { t: 'panel', blocks: [facts!] },
    ]
    await open(page, grouped)
    await expect(page.getByLabel('Display name')).toHaveValue('Alice')
    await expect(
      page.getByRole('button', { name: 'Save', exact: true }),
    ).toBeDisabled()
    await page.getByLabel('Display name').fill('Alice Example')
    await expect(
      page.getByRole('button', { name: 'Save', exact: true }),
    ).toBeEnabled()
    await page
      .getByRole('button', { name: 'Save', exact: true })
      .evaluate(async (button) => {
        await Promise.all(
          button.getAnimations().map((animation) => animation.finished),
        )
      })
    await page.addScriptTag({ content: axe.source })
    expect(
      await page.evaluate(
        async () =>
          (await (window as unknown as { axe: typeof axe }).axe.run())
            .violations,
      ),
    ).toEqual([])
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await page.screenshot({
      path: `test-results/captures/profile-${width}.png`,
      fullPage: true,
    })
  })
}

for (const width of [1280, 1440, 1920, 390, 320]) {
  test(`service card adopts the approved sign-in layout at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width <= 390 ? 568 : 640 })
    await open(page, {
      ...structuredClone(profile),
      screen: {
        id: 'sign-in',
        layout: 'card',
        blocks: [
          { t: 'h1', text: 'Sign in' },
          {
            t: 'provider',
            text: 'Continue with Google',
            provider: 'google',
            press: 'opens',
          },
          {
            t: 'provider',
            text: 'Continue with GitHub',
            provider: 'github',
            press: 'opens',
          },
          { t: 'or', text: 'or' },
          { t: 'field', id: 'username', label: 'Username or email' },
          {
            t: 'field',
            id: 'password',
            kind: 'password',
            label: 'Password',
            aside: { text: 'Forgot password?', go: 'reset.request' },
          },
          { t: 'button', text: 'Sign in', press: 'commits' },
        ],
        footer: {
          text: 'New to Dinkster?',
          action: { text: 'Create an account', go: 'sign-up', press: 'opens' },
        },
      },
    })
    await page.screenshot({
      path: `test-results/captures/sign-in-${width}.png`,
      fullPage: true,
    })
    await expect(page.locator('.dinkster-topbar')).toHaveCount(0)
    const card = page.locator('.dinkster-auth-card')
    await expect(card).toBeVisible()
    await expect(page.locator('.dinkster-wordmark')).toBeInViewport({
      ratio: 1,
    })
    await expect(
      page.getByRole('button', { name: 'Create an account' }),
    ).toBeInViewport({ ratio: 1 })
    expect(
      await card.evaluate((element) => element.getBoundingClientRect().width),
    ).toBe(Math.min(440, width - 32))
    await expect(page.locator('.dinkster-auth-footer')).toContainText(
      'New to Dinkster?',
    )
    await expect(card.getByRole('button')).toHaveText([
      'Continue with Google',
      'Continue with GitHub',
      'Sign in',
    ])
    for (const button of await card
      .locator('.dinkster-provider button')
      .all()) {
      expect(
        await button
          .locator('img')
          .evaluate(
            (image: HTMLImageElement) =>
              image.complete && image.naturalWidth > 0,
          ),
      ).toBe(true)
      expect(
        await button.evaluate(
          (element) => element.getBoundingClientRect().width,
        ),
      ).toBe(
        (await page.getByLabel('Password', { exact: true }).boundingBox())!
          .width,
      )
    }
    const password = page.getByLabel('Password', { exact: true })
    const forgot = page.getByRole('link', { name: 'Forgot password?' })
    const label = (await card
      .getByText('Password', { exact: true })
      .boundingBox())!
    const link = (await forgot.boundingBox())!
    expect(link.y).toBeCloseTo(label.y, 0)
    expect(link.x).toBeGreaterThan(label.x + label.width)
    await page.getByLabel('Username or email').press('Tab')
    await expect(password).toBeFocused()
    await password.press('Tab')
    await expect(forgot).toBeFocused()
    await password.fill('test-only-password')
    await password.press('Enter')
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { actions: string[] }).actions,
        ),
      )
      .toEqual(['Sign in'])
    await expect(
      page.getByRole('button', { name: 'Sign in', exact: true }),
    ).toBeDisabled()
  })
}

for (const motion of ['no-preference', 'reduce'] as const) {
  test(`sign-in card stays anchored and grows downward with ${motion} motion`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: motion })
    await page.setViewportSize({ width: 390, height: 220 })
    const model: AccountModel = {
      ...structuredClone(profile),
      screen: {
        id: 'sign-in',
        layout: 'card',
        blocks: [{ t: 'h1', text: 'Sign in' }],
      },
    }
    await open(page, model)
    const before = await page.locator('.dinkster-auth-card').boundingBox()
    expect(before).not.toBeNull()
    expect(
      await page
        .locator('.dinkster-wordmark')
        .evaluate((element) => element.getBoundingClientRect().top),
    ).toBe(12)
    const samples = await page.evaluate(async () => {
      const current = window as unknown as {
        model: AccountModel
        view: {
          load(
            model: AccountModel,
            read: () => Promise<AccountModel>,
          ): Promise<void>
        }
      }
      const next = structuredClone(current.model)
      next.screen.blocks.push(
        { t: 'p', text: 'Enter your account details.' },
        { t: 'field', id: 'username', label: 'Username or email' },
        { t: 'field', id: 'password', kind: 'password', label: 'Password' },
        { t: 'button', text: 'Sign in', press: 'commits' },
      )
      void current.view.load(current.model, async () => next)
      const frames: {
        top: number
        bottom: number
        heading: number
        logo: number
      }[] = []
      const start = performance.now()
      while (performance.now() - start < 350) {
        await new Promise(requestAnimationFrame)
        const card = document
          .querySelector('.dinkster-auth-card')!
          .getBoundingClientRect()
        frames.push({
          top: card.top,
          bottom: card.bottom,
          heading: document.querySelector('h1')!.getBoundingClientRect().top,
          logo: document
            .querySelector('.dinkster-wordmark')!
            .getBoundingClientRect().top,
        })
      }
      return frames
    })
    expect(new Set(samples.map((frame) => frame.top)).size).toBe(1)
    expect(new Set(samples.map((frame) => frame.heading)).size).toBe(1)
    expect(new Set(samples.map((frame) => frame.logo)).size).toBe(1)
    const final = samples.at(-1)!.bottom
    expect(final).toBeGreaterThan(before!.y + before!.height + 100)
    if (motion === 'no-preference') {
      expect(
        samples.some(
          (frame) =>
            frame.bottom > before!.y + before!.height + 1 &&
            frame.bottom < final - 1,
        ),
      ).toBe(true)
    } else {
      expect(
        samples.every(
          (frame) =>
            frame.bottom === before!.y + before!.height ||
            frame.bottom === final,
        ),
      ).toBe(true)
    }
    await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
    const paragraph = page.getByText('Enter your account details.', {
      exact: true,
    })
    await expect(paragraph).toHaveCSS('margin-top', '0px')
    await expect(paragraph).toHaveCSS('margin-bottom', '0px')
    expect(
      await page.evaluate(
        () => document.documentElement.scrollHeight > innerHeight,
      ),
    ).toBe(true)
  })
}

test('Cancel leaves a form without committing and Enter submits the main action once', async ({
  page,
}) => {
  const model = structuredClone(profile)
  model.screen = {
    id: 'account.api-keys.new',
    layout: 'task',
    blocks: [
      { t: 'h1', text: 'New API key' },
      { t: 'field', id: 'key-name', label: 'Name', value: 'render-farm' },
      { t: 'button', text: 'Create key', press: 'commits', role: 'add' },
      { t: 'link', text: 'Cancel', go: 'account.api-keys' },
    ],
  }
  await open(page, model)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(
    await page.evaluate(() => (window as unknown as { actions: string[] }).actions),
  ).toEqual(['Cancel'])
  await open(page, model)
  await page.getByLabel('Name', { exact: true }).press('Enter')
  await expect.poll(() =>
    page.evaluate(() => (window as unknown as { actions: string[] }).actions),
  ).toEqual(['Create key'])
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled()

  const providerOnly = structuredClone(model)
  providerOnly.screen.blocks = [
    { t: 'h1', text: 'Confirm your identity' },
    { t: 'p', text: 'Continue with a provider to confirm your identity.' },
    {
      t: 'provider', provider: 'google', text: 'Continue with Google',
      href: '/auth/google',
    },
    { t: 'link', text: 'Cancel', href: '/account/api-keys' },
  ]
  await open(page, providerOnly)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(
    await page.evaluate(() => (window as unknown as { actions: string[] }).actions),
  ).toEqual(['Cancel'])
  await open(page, providerOnly)
  await page.getByRole('button', { name: 'Continue with Google' }).click()
  expect(
    await page.evaluate(() => (window as unknown as { actions: string[] }).actions),
  ).toEqual(['Continue with Google'])
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled()
})

test('nested fields keep their baseline and focus; submitting ignores a hidden parent group', async ({
  page,
}) => {
  const grouped = structuredClone(profile)
  grouped.screen.blocks = [
    { t: 'h1', text: 'Profile' },
    {
      t: 'section',
      text: 'Hidden section',
      when: 'hidden',
      blocks: [{ t: 'button', text: 'Wrong action', press: 'commits' }],
    },
    {
      t: 'panel',
      blocks: [
        {
          t: 'field',
          id: 'display-name',
          label: 'Display name',
          value: 'Alice',
        },
      ],
    },
    {
      t: 'button',
      text: 'Save',
      press: 'commits',
      disabled: true,
      changed_fields: ['display-name'],
    },
  ]
  await open(page, grouped)
  const field = page.getByLabel('Display name')
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await expect(save).toBeDisabled()
  await field.fill('Changed name')
  await save.focus()
  await page
    .locator('form')
    .evaluate((form: HTMLFormElement) => form.requestSubmit())
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { actions: string[] }).actions),
    )
    .toEqual(['Save'])
  await page.evaluate(() => {
    const current = window as unknown as {
      model: AccountModel
      view: { render(model: AccountModel): void }
      finish(): void
    }
    Object.assign(current.model.screen.blocks[2]!.blocks![0]!, {
      value: 'Changed name',
      error: 'Try another name.',
    })
    current.model.screen.blocks[3]!.disabled = false
    current.view.render(current.model)
    current.finish()
  })
  await expect(save).toBeFocused()
  await expect(field).toHaveValue('Changed name')
  await expect(page.getByRole('alert')).toContainText('Try another name.')
  await field.fill('Alice')
  await expect(save).toBeDisabled()
})

test('account caller forwards guarded pictures and resets to the initial on failed or absent images', async ({
  page,
}) => {
  await page.route('**/avatar.svg', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="blue"/></svg>',
    }),
  )
  await page.route('**/missing-avatar', (route) =>
    route.fulfill({ status: 404, body: '' }),
  )
  await open(page, { ...structuredClone(profile), pictureSrc: '/avatar.svg' })
  const avatar = page.locator('.dinkster-avatar')
  await expect(avatar.locator('img')).toBeVisible()
  await expect(avatar).toHaveAttribute('data-picture', 'true')
  await page.screenshot({
    path: 'test-results/captures/profile-picture.png',
    fullPage: true,
  })
  for (const pictureSrc of [
    '/missing-avatar',
    null,
    'https://untrusted.invalid/avatar.svg',
  ]) {
    await page.evaluate((pictureSrc) => {
      const current = window as unknown as {
        model: AccountModel
        view: { render(model: AccountModel): void }
      }
      current.model.pictureSrc = pictureSrc
      current.view.render(current.model)
    }, pictureSrc)
    await expect(avatar.locator('img')).toHaveCount(0)
    await expect(avatar).toHaveAttribute('data-picture', 'false')
    await expect(avatar).toHaveAttribute('data-initial', 'A')
  }
})

test('pending actions keep focus and cannot repeat; service refusal keeps entered text', async ({
  page,
}) => {
  await open(page)
  await page.getByLabel('Display name').fill('Rejected name')
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await save.click()
  await expect(save).toHaveAttribute('aria-busy', 'true')
  await expect(save).toBeFocused()
  await save.press('Enter')
  expect(
    await page.evaluate(
      () => (window as unknown as { actions: string[] }).actions,
    ),
  ).toEqual(['Save'])
  await page.evaluate(() => {
    const app = window as unknown as {
      model: AccountModel
      view: { render: (model: AccountModel) => void }
      finish: () => void
    }
    app.model.screen.blocks = app.model.screen.blocks.map((block) =>
      block.t === 'field'
        ? { ...block, value: 'Rejected name', error: 'Use another name.' }
        : block,
    )
    app.model.screen.blocks = app.model.screen.blocks.map((block) =>
      block.t === 'button' ? { ...block, disabled: false } : block,
    )
    app.model.state.flash = { tone: 'error', text: 'Save was refused.' }
    app.view.render(app.model)
    app.finish()
  })
  await expect(save).toBeFocused()
  await expect(page.getByLabel('Display name')).toHaveValue('Rejected name')
  await expect(page.getByText('Use another name.')).toBeVisible()
  await expect(
    page.getByRole('alert').filter({ hasText: 'Save was refused.' }),
  ).toBeVisible()
  await page.screenshot({
    path: 'test-results/captures/profile-refused.png',
    fullPage: true,
  })
  await expect(save).toBeEnabled()
  await page.getByLabel('Display name').fill('Alice')
  await expect(save).toBeDisabled()
  await page.getByLabel('Display name').fill('Corrected name')
  await expect(save).toBeEnabled()
  await page.getByRole('button', { name: 'Dismiss error' }).click()
  expect(
    await page.evaluate(
      () => (window as unknown as { model: AccountModel }).model.state.flash,
    ),
  ).toBeNull()
  await save.focus()
  await save.press('Enter')
  await expect(save).toBeFocused()
  await page.evaluate(() => {
    const app = window as unknown as {
      model: AccountModel
      view: { render: (model: AccountModel) => void }
      finish: () => void
    }
    app.model.screen.blocks = app.model.screen.blocks.map((block) =>
      block.t === 'field'
        ? { ...block, value: 'Corrected name', error: '' }
        : block.t === 'button'
          ? { ...block, disabled: true }
          : block,
    )
    app.model.state.flash = { tone: 'success', text: 'Saved.' }
    app.view.render(app.model)
    app.finish()
  })
  await expect(save).toBeFocused()
  await expect(save).toHaveAttribute('aria-disabled', 'true')
  await page.screenshot({
    path: 'test-results/captures/profile-saved.png',
    fullPage: true,
  })
  await save.press('Enter')
  expect(
    await page.evaluate(
      () => (window as unknown as { actions: string[] }).actions,
    ),
  ).toEqual(['Save', 'Save'])
  await page.getByLabel('Display name').focus()
  await expect(save).toBeDisabled()
  await expect(page.getByRole('status')).toContainText('Saved.')
  await page.getByRole('button', { name: 'Dismiss notification' }).click()
  await expect.poll(
    () => page.evaluate(
      () => (window as unknown as { model: AccountModel }).model.state.flash,
    ),
  ).toBeNull()
  await page.getByLabel('Display name').fill('Another name')
  await expect(save).toBeEnabled()
  await page.getByLabel('Display name').fill('Corrected name')
  await expect(save).toBeDisabled()
})

test('service updates move tokens to history and refresh conditional controls', async ({
  page,
}) => {
  const model = structuredClone(profile)
  model.screen = {
    id: 'account.publishing',
    layout: 'account',
    nav: 'publishing',
    blocks: [
      { t: 'h1', text: 'Publishing' },
      {
        t: 'rows',
        history_label: 'Inactive tokens',
        items: [
          { label: 'Release token', detail: 'Active', actions: [] },
          {
            label: 'Old token',
            detail: 'Expired',
            inactive: true,
            actions: [],
          },
        ],
      },
      { t: 'p', text: 'Confirm identity before changes.', when: 'stale' },
      { t: 'field', id: 'code', label: 'Verification code', when: 'stale' },
    ],
  }
  await open(page, model)
  await expect(page.getByRole('list', { name: 'Active tokens' })).toContainText(
    'Release token',
  )
  await expect(page.getByText('Old token', { exact: true })).toBeHidden()
  await expect(page.getByLabel('Verification code')).toHaveCount(0)
  await page.evaluate(() => {
    const app = window as unknown as {
      model: AccountModel
      view: { render: (model: AccountModel) => void }
    }
    app.model.screen.blocks[1]!.items = [
      {
        label: 'Release token',
        detail: 'Revoked',
        inactive: true,
        actions: [],
      },
      { label: 'Old token', detail: 'Expired', inactive: true, actions: [] },
    ]
    app.model.state.flags.stale = true
    app.view.render(app.model)
  })
  await expect(page.getByText('No active tokens.')).toBeVisible()
  await expect(page.getByLabel('Verification code')).toBeVisible()
  await expect(page.getByText('Confirm identity before changes.')).toBeVisible()
  await page.getByText('Inactive tokens (2)', { exact: true }).click()
  const history = page.getByRole('list', {
    name: 'Inactive tokens',
    exact: true,
  })
  await expect(history).toContainText('Release tokenRevoked')
  await expect(history).toContainText('Old tokenExpired')
  await page.setViewportSize({ width: 390, height: 900 })
  await page.screenshot({
    path: 'test-results/captures/publishing-history-390.png',
    fullPage: true,
  })
})

test('navigation marks current immediately during loading', async ({
  page,
}) => {
  await open(page)
  await page.getByRole('link', { name: 'API keys' }).click()
  await expect(page.getByRole('link', { name: 'API keys' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(
    page.getByRole('status').filter({ hasText: 'Loading account...' }),
  ).toBeVisible()
  await expect(page.getByLabel('Display name')).toHaveCount(0)
})

test('account menu has name and email; sign out acts without confirmation', async ({
  page,
}) => {
  await open(page)
  await page.getByRole('button', { name: 'Account menu: Alice' }).click()
  await expect(page.getByRole('menu')).toContainText('alice@example.test')
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  expect(
    await page.evaluate(
      () => (window as unknown as { actions: string[] }).actions,
    ),
  ).toEqual(['Sign out'])
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('clearing a show-once page removes secret DOM and permits a clean restored page', async ({
  page,
}) => {
  const model = structuredClone(profile)
  model.screen = {
    id: 'account.api-keys.created',
    layout: 'task',
    blocks: [
      { t: 'h1', text: 'API key created' },
      {
        t: 'key',
        label: 'Copy this key now',
        value: 'test-only-show-once-secret',
        copy: 'Copy',
      },
      { t: 'codes', items: ['test-only-recovery-code'] },
      { t: 'qr', src: '/favicon.svg', alt: 'Setup QR' },
    ],
  }
  await open(page, model)
  await expect(
    page.getByText('test-only-show-once-secret', { exact: true }),
  ).toBeVisible()
  await page.evaluate(() =>
    (window as unknown as { view: { clear: () => void } }).view.clear(),
  )
  await expect(page.getByRole('main')).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText(
    'test-only-show-once-secret',
  )
  await expect(page.locator('body')).not.toContainText(
    'test-only-recovery-code',
  )
  await expect(page.getByAltText('Setup QR')).toHaveCount(0)
  await page.evaluate(
    (restored) =>
      (
        window as unknown as { view: { render: (model: AccountModel) => void } }
      ).view.render(restored),
    profile,
  )
  await expect(
    page.getByRole('heading', { name: 'Profile', exact: true }),
  ).toBeVisible()
  await expect(page.locator('body')).not.toContainText(
    'test-only-show-once-secret',
  )
})

for (const width of [1280, 1440, 1920, 390])
  for (const choice of ['Allow', 'Deny'])
    test(`authorization preserves POST form fields and escapes client labels for ${choice} at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.route('**/fixture', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Authorization test</title><link rel="stylesheet" href="/assets/style.css"></head><body class="dinkster-root" data-density="site" data-theme="dark"><div id="root"></div><script type="module">import {authorizationView} from '/authorization.js'; authorizationView(document.getElementById('root'), {clientName:'Example <script> app',scopes:['email','offline_access','openid','profile','projects:gateway','machines:manage','api:read'],consentToken:'test-consent-only'});</script></body></html>`,
        }),
      )
      await page.goto('/fixture')
      await expect(
        page.getByRole('heading', {
          name: 'Let "Example <script> app" use your account?',
        }),
      ).toBeVisible()
      await expect(
        page.getByText('It will be able to:', { exact: true }),
      ).toHaveCount(1)
      for (const sentence of [
        'See your name, picture and email address.',
        'Stay signed in between visits.',
        'Trust machines with your account and stop trusting them. A trusted machine can receive your secrets.',
        "See your projects and use Dinkster's online services with the access you have in each project.",
        'Use the permission api:read.',
      ])
        await expect(page.getByText(sentence, { exact: true })).toBeVisible()
      for (const scope of [
        'email',
        'offline_access',
        'openid',
        'profile',
        'projects:gateway',
        'machines:manage',
      ])
        await expect(page.getByText(scope, { exact: true })).toHaveCount(0)
      await expect(page.locator('pre')).toHaveCount(0)
      await expect(page.locator('.dinkster-topbar')).toHaveCount(0)
      await expect(page.locator('.dinkster-auth-card')).toBeVisible()
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true)
      await expect(page.locator('form')).toHaveAttribute('method', 'post')
      await expect(page.locator('input[name="consent_token"]')).toHaveValue(
        'test-consent-only',
      )
      await expect(page.getByRole('textbox')).toHaveCount(0)
      const requests: string[] = []
      await page.route('**/authorize', async (route) => {
        requests.push(route.request().postData() ?? '')
        await route.fulfill({ body: 'Authorized' })
      })
      await page.screenshot({
        path: `test-results/captures/authorization-${width}.png`,
        fullPage: true,
      })
      await page.getByRole('button', { name: choice, exact: true }).click()
      await expect.poll(() => requests.length).toBe(1)
      expect(requests[0]).toBe(
        `consent_token=test-consent-only&action=${choice === 'Allow' ? 'approve' : 'deny'}`,
      )
    })

function authorizationPage(config: Partial<AuthorizationConfig>) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Authorization test</title><link rel="stylesheet" href="/assets/style.css"></head><body class="dinkster-root" data-density="site" data-theme="dark"><div id="root"></div><script type="module">import {authorizationView} from '/authorization.js'; authorizationView(document.getElementById('root'), ${JSON.stringify(
    {
      clientName: 'Dinkster',
      scopes: [
        'openid',
        'profile',
        'email',
        'offline_access',
        'machines:manage',
      ],
      consentToken: 'test-consent-only',
      ...config,
    },
  )});</script></body></html>`
}

for (const width of [1280, 390])
  test(`machine sign-in requires the code Dinkster shows and keeps a wrong one at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.route('**/fixture', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: authorizationPage({ machineCode: true }),
      }),
    )
    const requests: string[] = []
    await page.route('**/authorize', async (route) => {
      requests.push(route.request().postData() ?? '')
      await route.fulfill({
        contentType: 'text/html',
        body: authorizationPage({
          machineCode: true,
          machineCodeError: 'code-wrong',
        }),
      })
    })
    await page.goto('/fixture')
    const code = page.getByLabel(
      'Code shown by Dinkster on the computer you are signing in',
    )
    await expect(code).toBeFocused()
    await expect(code).toHaveValue('')
    await expect(code).toHaveAttribute('autocomplete', 'off')
    await expect(
      page.getByText(
        'If someone sent you a code or a link to this page, choose Deny.',
      ),
    ).toBeVisible()
    await page.screenshot({
      path: `test-results/captures/authorization-machine-${width}.png`,
      fullPage: true,
    })
    const allow = page.getByRole('button', { name: 'Allow', exact: true })
    await expect(allow).toBeEnabled()
    await allow.click()
    await expect(page.getByRole('alert')).toHaveText(
      'Enter the code Dinkster is showing.',
    )
    await expect(code).toBeFocused()
    expect(requests).toEqual([])
    await page.screenshot({
      path: `test-results/captures/authorization-machine-empty-${width}.png`,
      fullPage: true,
    })
    await code.pressSequentially('kq7m 2xp')
    await code.press('ArrowLeft')
    await code.pressSequentially('d')
    await expect(code).toHaveValue('KQ7M-2XDP')
    await code.press('Enter')
    await expect
      .poll(() => requests)
      .toEqual([
        'user_code=KQ7M-2XDP&consent_token=test-consent-only&action=approve',
      ])
    await expect(page.getByRole('alert')).toHaveText(
      'That is not the code Dinkster is showing.',
    )
    await expect(code).toHaveValue('KQ7M-2XDP')
    await expect(code).toBeFocused()
    await page.addScriptTag({ content: axe.source })
    expect(
      await page.evaluate(
        async () =>
          (await (window as unknown as { axe: typeof axe }).axe.run())
            .violations,
      ),
    ).toEqual([])
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await page.screenshot({
      path: `test-results/captures/authorization-machine-wrong-${width}.png`,
      fullPage: true,
    })
    await page.reload()
    await expect(code).toHaveValue('')
  })

test('machine sign-in can be denied without a code', async ({ page }) => {
  await page.route('**/fixture', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: authorizationPage({ machineCode: true }),
    }),
  )
  const requests: string[] = []
  await page.route('**/authorize', async (route) => {
    requests.push(route.request().postData() ?? '')
    await route.fulfill({ body: 'Denied' })
  })
  await page.goto('/fixture')
  await page.getByRole('button', { name: 'Deny', exact: true }).click()
  await expect
    .poll(() => requests)
    .toEqual(['user_code=&consent_token=test-consent-only&action=deny'])
})

for (const width of [1280, 390])
  test(`a stopped machine sign-in offers nothing to allow at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.route('**/fixture', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: authorizationPage({ machineCode: true, machineStopped: true }),
      }),
    )
    await page.goto('/fixture')
    await expect(
      page.getByRole('heading', { name: 'This sign-in was stopped' }),
    ).toBeVisible()
    await expect(
      page.getByText(
        'Nothing was allowed. To sign in, start again from Dinkster on your computer.',
      ),
    ).toBeVisible()
    await expect(page.getByRole('textbox')).toHaveCount(0)
    await expect(page.getByRole('button')).toHaveCount(0)
    await page.screenshot({
      path: `test-results/captures/authorization-machine-stopped-${width}.png`,
      fullPage: true,
    })
  })
