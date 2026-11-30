import { readFile } from 'node:fs/promises'
import { expect, test } from '../../e2e/visual.js'
import type { DesktopChromeOptions } from '../src/desktop-chrome.js'

const distribution = new URL('../dist/', import.meta.url)

declare global {
  interface Window {
    DinksterDesktopChrome: {
      install(options: DesktopChromeOptions): void
    }
  }
}

test('portable Desktop chrome keeps host identity inside a shared toolbar', async ({
  page,
}) => {
  const artifact = JSON.parse(
    await readFile(new URL('desktop-chrome.json', distribution), 'utf8'),
  )
  const installer = await readFile(
    new URL(artifact.installer, distribution),
    'utf8',
  )
  const content =
    '<div class="dinkster-window-toolbar"><div class="dinkster-window-toolbar-brand"><button type="button" aria-label="Menu">M</button></div><div class="dinkster-window-toolbar-search"><button type="button" aria-label="Search">S</button></div><div class="dinkster-window-toolbar-actions"><button type="button" onclick="this.textContent=\'Clicked\'">Action</button></div><span class="dinkster-window-toolbar-service">QA services</span></div>'
  await page.route('**/*', (route) => route.abort())
  const requests: string[] = []
  page.on('request', (request) => requests.push(request.url()))
  await page.setContent(
    `<!doctype html><html><head><style>body {margin:0}</style></head><body><div id="application"><header class="dinkster-desktop-bar dinkster-window-toolbar-host" data-platform="linux" data-theme="light">${content}</header></div><main>Original content</main></body></html>`,
  )
  await page.addStyleTag({ content: artifact.css })
  await page.addStyleTag({
    content:
      '.dinkster-window-toolbar-host[data-platform="win32"] { padding-right:148px }',
  })
  await page.addScriptTag({ content: installer })
  const bar = page.locator('header')
  for (const platform of ['win32', 'linux', 'darwin'] as const) {
    for (const theme of ['dark', 'light'] as const) {
      for (const width of [1200, 1100, 390]) {
        const compact =
          width -
            (platform === 'win32' ? 160 : platform === 'darwin' ? 104 : 24) <
          940
        await page.setViewportSize({ width, height: 300 })
        await page.evaluate(
          ({ platform, theme }) =>
            window.DinksterDesktopChrome.install({
              title: 'Host toolbar',
              platform,
              theme,
              qa: true,
              development: true,
            }),
          { platform, theme },
        )
        await expect(page.locator('header')).toHaveCount(1)
        await expect(page.locator('.dinkster-window-fallback')).toHaveCount(0)
        await expect(bar.locator('.dinkster-window-identity')).toHaveCount(1)
        await expect(
          bar.locator(
            '.dinkster-window-toolbar .dinkster-window-identity-wide',
          ),
        ).toHaveText('[QA]Development')
        const bounds = (await bar.boundingBox())!
        expect(bounds.height).toBe(44)
        const identity = (await bar
          .locator('.dinkster-window-identity')
          .boundingBox())!
        const service = (await (
          compact
            ? bar.locator('.dinkster-window-identity-compact')
            : bar.getByText('QA services', { exact: true })
        ).boundingBox())!
        const action = (await bar
          .getByRole('button', { name: 'Action', exact: true })
          .boundingBox())!
        const left = platform === 'darwin' ? 92 : 12
        for (const rect of [identity, service, action]) {
          expect(rect.x).toBeGreaterThanOrEqual(left)
          expect(rect.x + rect.width).toBeLessThanOrEqual(
            width - (platform === 'win32' ? 148 : 12),
          )
          expect(rect.y).toBeGreaterThanOrEqual(bounds.y)
          expect(rect.y + rect.height).toBeLessThanOrEqual(bounds.y + 44)
        }
        if (compact) {
          await expect(
            bar.getByText('QA services', { exact: true }),
          ).toBeHidden()
          await expect(bar.getByRole('note')).toHaveAccessibleName(
            'QA services, Development project - unpublished sources',
          )
          expect(identity.y).toBeGreaterThanOrEqual(action.y)
          expect(identity.y + identity.height).toBeLessThanOrEqual(
            action.y + action.height,
          )
        } else {
          expect(service.x + service.width).toBeLessThanOrEqual(identity.x)
          expect(identity.y + identity.height).toBeGreaterThan(action.y)
        }
        await page.screenshot({
          path: `test-results/captures/chrome-toolbar-${platform}-${theme}-${width}.png`,
        })
        await bar.getByRole('button', { name: 'Action', exact: true }).click()
        await expect(bar.getByRole('button', { name: 'Clicked' })).toBeVisible()
        await bar
          .locator('.dinkster-window-toolbar')
          .evaluate((grid, content) => {
            grid.outerHTML = content
          }, content)
        await expect(
          bar.locator(
            '.dinkster-window-toolbar .dinkster-window-identity-wide',
          ),
        ).toHaveText('[QA]Development')
      }
    }
  }
  // Full screen hides the window buttons, so neither the traffic-light inset
  // nor the Windows overlay reservation stays.
  for (const platform of ['darwin', 'win32'] as const) {
    for (const fullScreen of [true, false]) {
      await page.evaluate(
        ({ platform, fullScreen }) =>
          window.DinksterDesktopChrome.install({
            title: 'Host toolbar',
            platform,
            theme: 'dark',
            qa: true,
            development: true,
            fullScreen,
          }),
        { platform, fullScreen },
      )
      await expect(bar).toHaveCSS(
        'padding-left',
        platform === 'darwin' && !fullScreen ? '92px' : '12px',
      )
      await expect(bar).toHaveCSS(
        'padding-right',
        platform === 'win32' && !fullScreen ? '148px' : '12px',
      )
    }
  }
  await bar.evaluate((node) => node.remove())
  await expect(page.locator('.dinkster-window-fallback')).toHaveCount(1)
  await page.evaluate((content) => {
    const replacement = document.createElement('header')
    replacement.className = 'dinkster-desktop-bar dinkster-window-toolbar-host'
    replacement.innerHTML = content
    document.body.append(replacement)
  }, content)
  await expect(page.locator('.dinkster-window-fallback')).toHaveCount(0)
  await expect(
    page.locator('.dinkster-window-toolbar .dinkster-window-identity-wide'),
  ).toHaveText('[QA]Development')
  await expect(page.locator('main')).toHaveText('Original content')
  expect(requests).toEqual([])
})

test('portable Desktop chrome shows reactive host service metadata without option flags', async ({
  page,
}) => {
  await page.clock.install()
  const artifact = JSON.parse(
    await readFile(new URL('desktop-chrome.json', distribution), 'utf8'),
  )
  await page.route('**/*', (route) => route.abort())
  await page.setContent(
    '<header class="dinkster-desktop-bar dinkster-window-toolbar-host"><div class="dinkster-window-toolbar"><div class="dinkster-window-toolbar-brand">Dinkster</div><div class="dinkster-window-toolbar-search"></div><div class="dinkster-window-toolbar-actions"></div></div></header>',
  )
  await page.addStyleTag({ content: artifact.css })
  await page.addScriptTag({
    content: await readFile(new URL(artifact.installer, distribution), 'utf8'),
  })
  const bar = page.locator('header')
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((theme) => {
      window.DinksterDesktopChrome.install({
        title: 'Host toolbar',
        platform: 'linux',
        theme,
      })
    }, theme)
    for (const width of [1200, 390]) {
      await page.setViewportSize({ width, height: 160 })
      for (const kind of ['qa', 'custom'] as const) {
        await bar.evaluate((node, kind) => {
          node.dataset.serviceKind = kind
        }, kind)
        const marking = bar.locator(
          width === 1200
            ? '.dinkster-window-identity-wide'
            : '.dinkster-window-identity-compact',
        )
        await expect(marking).toHaveText(
          kind === 'qa' ? (width === 1200 ? '[QA]' : 'QA') : 'Custom',
        )
        await expect(marking).toBeVisible()
        const bounds = (await marking.boundingBox())!
        expect(bounds.width).toBeGreaterThan(0)
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 12)
        await expect(
          bar.locator('.dinkster-window-identity [title]'),
        ).toHaveCount(0)
        if (width === 390 || kind === 'custom') {
          await page.mouse.move(0, 150)
          // The right edge stays fixed when Custom shrinks to QA; its center
          // does not, and a pointer outside the label should dismiss the tip.
          if (width === 390)
            await marking.hover({
              position: { x: bounds.width - 1, y: bounds.height / 2 },
            })
          else await marking.locator('span').hover()
          await page.clock.fastForward(1000)
          await expect(page.getByRole('tooltip')).toHaveText(
            kind === 'qa' ? 'QA services' : 'Custom services',
          )
          if (width === 390 && kind === 'custom') {
            await bar.evaluate((node) => {
              node.dataset.serviceKind = 'qa'
            })
            await expect(page.getByRole('tooltip')).toHaveText('QA services')
            await bar.evaluate((node) => {
              node.dataset.serviceKind = 'custom'
            })
            await expect(page.getByRole('tooltip')).toHaveText(
              'Custom services',
            )
          }
        }
        await page.screenshot({
          path: `test-results/captures/chrome-metadata-${kind}-${theme}-${width}.png`,
        })
        await page.keyboard.press('Escape')
        await expect(page.getByRole('tooltip')).toHaveCount(0)
      }
      if (width === 1200) {
        await bar.locator('.dinkster-window-toolbar').evaluate((grid) => {
          const label = document.createElement('span')
          label.className = 'dinkster-window-toolbar-service'
          label.textContent = 'Custom services'
          grid.append(label)
        })
        await expect(
          bar.getByText('Custom services', { exact: true }),
        ).toBeVisible()
        await expect(
          bar
            .locator('.dinkster-window-identity-wide')
            .getByText('Custom', { exact: true }),
        ).toBeHidden()
        await bar
          .locator('.dinkster-window-toolbar-service')
          .evaluate((node) => node.remove())
        await expect(bar.locator('.dinkster-window-identity-wide')).toHaveText(
          'Custom',
        )
        await expect(
          bar.locator('.dinkster-window-identity-wide'),
        ).toBeVisible()
      }
      await bar.evaluate((node) => delete node.dataset.serviceKind)
      await expect(bar.locator('.dinkster-window-identity')).toHaveCount(0)
      await expect(page.getByRole('tooltip')).toHaveCount(0)
    }
  }
})

for (const existing of [false, true]) {
  test(`portable Desktop chrome preserves content with ${existing ? 'an existing' : 'a fallback'} bar`, async ({
    page,
  }) => {
    const artifact = JSON.parse(
      await readFile(new URL('desktop-chrome.json', distribution), 'utf8'),
    )
    const installer = await readFile(
      new URL(artifact.installer, distribution),
      'utf8',
    )
    expect(artifact.format).toBe('dinkster.desktop-chrome/1')
    expect(artifact.native).toEqual({
      minimumWidth: { linux: 384, darwin: 464, win32: 520 },
      overlay: {
        dark: { color: '#090D0D', symbolColor: '#F0F5F5', height: 44 },
        light: { color: '#EDEFF2', symbolColor: '#20252A', height: 44 },
      },
      trafficLightPosition: { x: 14, y: 14 },
    })
    const requests: string[] = []
    page.on('request', (request) => requests.push(request.url()))
    await page.route('**/*', (route) => route.abort())
    await page.setContent(
      `<!doctype html><html><head><style>body {margin:0} main {font:31px serif} header {display:flex} button {margin-left:auto}</style></head><body>${existing ? '<header data-engine-bar><span>Engine title</span><button type="button" onclick="this.textContent=\'Clicked\'">Existing control</button></header>' : ''}<main>Original content</main></body></html>`,
    )
    await page.addStyleTag({ content: artifact.css })
    await page.addScriptTag({ content: installer })
    for (const platform of ['win32', 'linux', 'darwin'] as const) {
      for (const theme of ['dark', 'light'] as const) {
        for (const width of [1100, 390]) {
          await page.setViewportSize({ width, height: 700 })
          await page.evaluate(
            ({ platform, theme }) =>
              window.DinksterDesktopChrome.install({
                title: 'Dinkster <Desktop>',
                platform,
                theme,
                qa: true,
                development: true,
              }),
            { platform, theme },
          )
          const bar = page.locator('[data-desktop-chrome]')
          await expect(bar).toHaveCount(1)
          await expect(bar).toHaveCSS('min-height', '44px')
          await expect(bar).toHaveCSS(
            'background-color',
            theme === 'dark' ? 'rgb(9, 13, 13)' : 'rgb(237, 239, 242)',
          )
          await expect(bar).toHaveCSS('font-family', '"Noto Sans", sans-serif')
          await expect(bar).toHaveCSS('-webkit-app-region', 'drag')
          await expect(bar).toHaveCSS(
            'padding-left',
            platform === 'darwin' ? '92px' : '12px',
          )
          await expect(
            bar.locator('.dinkster-window-identity-wide'),
          ).toHaveText('[QA]Development')
          await expect(
            bar.locator('.dinkster-window-identity-compact'),
          ).toBeHidden()
          const bounds = (await bar.boundingBox())!
          const identity = (await bar
            .locator('.dinkster-window-identity')
            .boundingBox())!
          expect(identity.x).toBeGreaterThanOrEqual(bounds.x)
          expect(identity.x + identity.width).toBeLessThanOrEqual(
            bounds.x + bounds.width,
          )
          expect(identity.y + identity.height).toBeLessThanOrEqual(
            bounds.y + bounds.height,
          )
          await expect(page.locator('main')).toHaveCSS('font-size', '31px')
          if (existing) {
            await expect(page.getByText('Engine title')).toBeVisible()
            const control = page.getByRole('button')
            await control.click()
            await expect(control).toHaveText('Clicked')
          } else {
            await expect(bar.locator('.dinkster-brand-title')).toHaveText(
              'Dinkster <Desktop>',
            )
            await expect
              .poll(() =>
                bar
                  .locator('img')
                  .evaluate(
                    (image) => (image as HTMLImageElement).naturalWidth,
                  ),
              )
              .toBeGreaterThan(0)
          }
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true)
          if (platform === 'darwin')
            await page.screenshot({
              path: `test-results/captures/chrome-${existing ? 'existing' : 'fallback'}-${theme}-${width}.png`,
            })
        }
      }
    }
    await page.evaluate(() => {
      document.querySelector('[data-engine-bar]')?.remove()
      const late = document.createElement('header')
      late.setAttribute('data-engine-bar', '')
      late.textContent = 'Late application bar'
      document.body.prepend(late)
    })
    await expect(
      page.locator('[data-engine-bar][data-desktop-chrome]'),
    ).toHaveCount(1)
    await expect(page.locator('.dinkster-window-fallback')).toHaveCount(0)
    await page.locator('[data-engine-bar]').evaluate((bar) => {
      bar.textContent = 'Updated application bar'
    })
    await expect(
      page.locator('[data-engine-bar] .dinkster-window-identity-wide'),
    ).toHaveText('[QA]Development')
    await expect(
      page.locator('[data-engine-bar] .dinkster-window-identity-compact'),
    ).toBeHidden()
    await page.screenshot({
      path: `test-results/captures/chrome-late-${existing ? 'existing' : 'fallback'}.png`,
    })
    await page.locator('[data-engine-bar]').evaluate((bar) => bar.remove())
    await expect(page.locator('.dinkster-window-fallback')).toHaveCount(1)
    await page.evaluate(() =>
      window.DinksterDesktopChrome.install({
        title: 'Production',
        platform: 'linux',
        theme: 'dark',
      }),
    )
    await expect(page.locator('.dinkster-window-identity')).toHaveCount(0)
    await expect(page.locator('[data-desktop-chrome]')).toHaveCount(1)
    expect(requests).toEqual([])
  })
}
