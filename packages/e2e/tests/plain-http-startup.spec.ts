import { writeFile } from 'node:fs/promises'
import { expect, nativeTest as test, mockProjectPacks } from './fixtures.js'

test('the editor opens with a fallback when a bundled font fails', async ({ page }) => {
  const errors: Error[] = []
  page.on('pageerror', (error) => errors.push(error))
  let aborted = false
  await page.route('**/NotoSansMono-Regular*.woff2', (route) => {
    aborted = true
    return route.abort()
  })
  await page.route(/\/(?:api|supervisor)\//, (route) => route.fulfill({ status: 503 }))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 404 }))
  await page.goto('/')
  await expect(page.getByTestId('graph-canvas')).toBeVisible()
  expect(aborted).toBe(true)
  expect(errors).toEqual([])
})

test('production app does not expose mutable test handles', async ({ page }) => {
  await page.route(/\/(?:api|supervisor)\//, (route) => route.fulfill({
    status: 503,
    json: { error: 'backend-unavailable' },
  }))
  await page.route('/supervisor/status', (route) => route.fulfill({ status: 404 }))
  await page.goto('/?mode=test&__dinksterTest=true')
  await expect(page.getByTestId('dinkster-menu-button')).toBeVisible()
  expect(
    await page.evaluate(() => Object.hasOwn(window, '__dinksterTest')),
  ).toBe(false)
  await page.getByTestId('settings-button').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(
    await page.evaluate(() => Object.hasOwn(window, '__dinksterTest')),
  ).toBe(false)
})

test('opens the editor on non-localhost plain HTTP without randomUUID', async ({
  page,
}, info) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.stack ?? error.message))
  await page.route('**/api/**', (route) => route.fulfill({ status: 404 }))
  await mockProjectPacks(page)
  await page.route('**/api/nodes*', (route) =>
    route.fulfill({
      json: {
        schemaVersion: 1,
        epoch: 1,
        dinkster: { version: 'e2e', schemaWire: 2 },
        packs: {},
        nodes: {},
      },
    }),
  )
  await page.route('**/memory/**', (route) => route.fulfill({ status: 404 }))
  await page.route('**/cache/**', (route) => route.fulfill({ status: 404 }))
  await page.route('/supervisor/**', (route) => route.fulfill({ status: 404 }))
  await page.routeWebSocket('**/api/events?*', () => {})
  try {
    await page.goto('/')
    const environment = await page.evaluate(() => ({
      origin: location.origin,
      secureContext: isSecureContext,
      randomUUID: typeof globalThis.crypto?.randomUUID,
      getRandomValues: typeof globalThis.crypto?.getRandomValues,
    }))
    const environmentPath = info.outputPath('browser-environment.json')
    await writeFile(environmentPath, JSON.stringify(environment, null, 2))
    await info.attach('browser-environment', {
      path: environmentPath,
      contentType: 'application/json',
    })
    expect(new URL(environment.origin).hostname).toBe('dinkster-http.test')
    expect(new URL(environment.origin).protocol).toBe('http:')
    expect(environment.secureContext).toBe(false)
    expect(environment.randomUUID).toBe('undefined')
    expect(environment.getRandomValues).toBe('function')
    await expect(page.getByTestId('graph-canvas')).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    await page.screenshot({ path: info.outputPath('plain-http-dark.png') })
    const errorsPath = info.outputPath('page-errors.json')
    await writeFile(errorsPath, JSON.stringify(errors, null, 2))
    await info.attach('page-errors', {
      path: errorsPath,
      contentType: 'application/json',
    })
  }
})
