import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chooseRunScope, expect, openRailPanel, test, waitForWorkspaceReady, type Page } from './fixtures.js'

const proofDir = process.env['DINKSTER_ACTIVITY_PROOF_DIR']
if (proofDir) mkdirSync(proofDir, { recursive: true })

interface ProofLogEntry {
  readonly timestamp: number
  readonly severity: 'info' | 'warn' | 'error'
  readonly source: string
  readonly message: string
}

const entries = (count: number): readonly ProofLogEntry[] => Array.from({ length: count }, (_, index) => ({
  timestamp: Date.UTC(2026, 7, 16, 12, 30, index),
  severity: index === count - 1 || index % 13 === 0 ? 'error' : index % 7 === 0 ? 'warn' : 'info',
  source: index === count - 1
    ? 'Disconnected backend / GPU-87db989a-530b-1702-e17d-3edb75b378e6'
    : 'Local native backend',
  message: index === count - 1
    ? 'A deliberately long activity message with workflow/very-long-identifier/that-must-not-overlap-or-clip and enough text to wrap across the available panel width.'
    : `Fixture activity event ${index + 1}`,
}))

async function installFixture(page: Page): Promise<void> {
  await page.route('/api/auth/authority', route => route.fulfill({ json: {
    principalId: 'local', local: true, sessionId: null, grants: { local: ['history:read'] },
  } }))
  await page.route('/api/mounts*', route => route.fulfill({ json: { mounts: [], mountChangesAllowed: false } }))
  await page.route('/api/models/settings*', route => route.fulfill({ json: {
    settings: { version: 1, locations: [], downloadLocation: null }, locations: [], revision: 'one',
    project: 'default', changesAllowed: false, restartRequired: false, pendingRemovals: [],
  } }))
  await page.route('/api/nodes*', (route) => route.fulfill({ json: { schemaVersion: 1, epoch: 1, dinkster: { version: 'test', schemaWire: 2 }, packs: {}, nodes: {} } }))
  await page.route('/system_stats', (route) => route.fulfill({ json: { system: { os: 'e2e' }, devices: [] } }))
  await page.route('/object_info', (route) => route.fulfill({ json: {} }))
  await page.route('/supervisor/status', (route) => route.fulfill({ json: {} }))
  await page.route('/memory/status*', (route) => route.fulfill({ json: {
    devices: {}, queue: { queued: 0, running: [], maxRunningJobs: 1, paused: false },
    memoryGovernor: null, leases: null,
  } }))
}

async function setEntries(page: Page, value: readonly ProofLogEntry[]): Promise<void> {
  await page.waitForFunction(() => window.__dinksterTest !== undefined)
  await waitForWorkspaceReady(page)
  await page.evaluate((next) => {
    const app = window.__dinksterTest!.app as unknown as {
      connection: { disconnect(): void }
      registerSchemas(schemas: readonly unknown[]): void
      logs: { set(entries: readonly ProofLogEntry[]): void }
    }
    app.registerSchemas([
      {
        type: 'EmptyImage', displayName: 'Empty Image', category: 'e2e', source: 'e2e', isOutputNode: false,
        body: [
          ...['width', 'height', 'batch_size', 'color'].map((id) => ({
            kind: 'input', id, type: { kind: 'concrete', name: 'INT' }, optional: false,
          })),
          { kind: 'output', id: 'IMAGE', type: { kind: 'concrete', name: 'IMAGE' } },
        ],
      },
      {
        type: 'PreviewImage', displayName: 'Preview Image', category: 'e2e', source: 'e2e', isOutputNode: true,
        body: [{ kind: 'input', id: 'images', type: { kind: 'concrete', name: 'IMAGE' }, optional: false }],
      },
    ])
    app.connection.disconnect()
    app.logs.set(next)
  }, value)
}

async function appendEntry(page: Page, entry: ProofLogEntry): Promise<void> {
  await page.evaluate((next) => {
    const app = window.__dinksterTest!.app as unknown as {
      logs: {
        get(): readonly ProofLogEntry[]
        set(entries: readonly ProofLogEntry[]): void
      }
    }
    app.logs.set([...app.logs.get(), next])
  }, entry)
}

async function capture(page: Page, name: string): Promise<void> {
  if (!proofDir) return
  await page.mouse.move(1000, 80)
  await page.screenshot({ path: join(proofDir, `${name}.png`), animations: 'disabled' })
}

test.beforeEach(async ({ page }) => {
  await installFixture(page)
})

test('Log Copy writes the shown text without the async clipboard API and reports a refused copy', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.route(/\/api\/projects(?:\?.*)?$/, (route) => route.fulfill({ json: { items: [], cursor: null } }))
  await page.goto('/')
  await setEntries(page, [
    { timestamp: Date.UTC(2026, 11, 2, 12, 30), severity: 'info', source: 'Local', message: 'Connected to engine' },
    { timestamp: Date.UTC(2026, 11, 2, 12, 31), severity: 'warn', source: 'schema', message: 'First line\nSecond line' },
  ])
  await page.getByTestId('bottom-panel-toggle').click()
  const clipboard = await page.evaluateHandle(() => navigator.clipboard)
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }))
  const copy = page.getByTestId('log-copy').filter({ visible: true })
  await copy.click()
  await expect(copy).toHaveText('Copy')
  await expect(copy).toHaveAttribute('data-copy-result', 'copied')
  const text = await clipboard.evaluate((value) => value.readText())
  expect(text.split('\n')).toHaveLength(2)
  expect(text.split('\n')[0]).toMatch(/^\d\d:\d\d:\d\d \| Local \| Info \| Connected to engine$/)
  expect(text.split('\n')[1]).toMatch(/^\d\d:\d\d:\d\d \| schema \| Warning \| First line\\nSecond line$/)
  await capture(page, 'lan-copy-success')
  await page.evaluate(() => Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false }))
  await copy.click()
  await expect(copy).toHaveText('Copy')
  await expect(copy).toHaveAttribute('data-tooltip-label', 'Could not copy')
  expect(await clipboard.evaluate((value) => value.readText())).toBe(text)
  await capture(page, 'lan-copy-refused')
  await expect(copy).not.toHaveAttribute('data-copy-result', 'failed')
})

test('selected log, problem and failure text keeps its normal color on neutral fill', async ({ page }, testInfo) => {
  await page.route('**/api/history?*', (route) => route.fulfill({ status: 503, body: 'History unavailable' }))
  await page.goto('/')
  await setEntries(page, [{ timestamp: Date.UTC(2026, 10, 30), severity: 'info', source: 'Local', message: 'Connecting to the local engine' }])
  await page.evaluate(() => {
    const app = window.__dinksterTest!.app
    app.problems.report(app.activeTab()!.id, [{ severity: 'warning', origin: 'runtime', code: 'runtime.connection', message: 'Connection interrupted while loading the model' }])
  })
  await page.getByTestId('bottom-panel-toggle').click()
  const surfaces = [
    { name: 'log', selector: '.dinkster-log-message', word: 'Connecting' },
    { name: 'problem', selector: '.problem-box-text', word: 'interrupted' },
    { name: 'failure', selector: '[role="alert"] .dinkster-panel-message-copy', word: 'load' },
  ]
  for (const surface of surfaces) {
    if (surface.name !== 'log') {
      if (surface.name === 'failure') await page.evaluate(() => {
        const connection = window.__dinksterTest!.app.connection as unknown as { status: { set(value: string): void } }
        connection.status.set('connected')
      })
      await openRailPanel(page, surface.name === 'problem' ? 'Problems' : 'Runs')
      if (surface.name === 'problem') await page.getByTestId('problems-panel').locator('[data-group="run"] summary').click()
      if (surface.name === 'failure') await chooseRunScope(page, 'all')
    }
    const text = page.locator(surface.selector).filter({ hasText: surface.word }).first()
    await expect(text).toBeVisible()
    const point = await text.evaluate((element, word) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      let node: Node | null
      while ((node = walker.nextNode())) {
        const start = node.textContent!.indexOf(word)
        if (start < 0) continue
        const range = document.createRange()
        range.setStart(node, start)
        range.setEnd(node, start + word.length)
        const rect = range.getBoundingClientRect()
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      }
      throw new Error(`Missing word: ${word}`)
    }, surface.word)
    await page.mouse.dblclick(point.x, point.y)
    const colors = await text.evaluate((element) => {
      const style = getComputedStyle(element)
      const highlight = getComputedStyle(element, '::selection')
      return { selected: window.getSelection()!.toString(), background: highlight.backgroundColor, color: highlight.color, normal: style.color, selectable: style.userSelect }
    })
    expect(colors.selected).toBe(surface.word)
    expect(colors.selectable).not.toBe('none')
    await page.screenshot({ path: testInfo.outputPath(`${surface.name}-selection.png`), animations: 'disabled' })
    expect(colors.background).toBe('rgb(60, 69, 70)')
    expect(colors.color).toBe(colors.normal)
  }
})

test('semantic rows and immediate Clear preserve activity facts', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 })
  await page.goto('/')
  const seeded = entries(3)
  await setEntries(page, seeded)
  await page.getByTestId('bottom-panel-toggle').click()

  const log = page.getByRole('log', { name: 'Activity events' })
  const rows = log.locator('.dinkster-log-row')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(2).locator('time')).toHaveAttribute('datetime', '2026-08-16T12:30:02.000Z')
  await expect(rows.nth(2).locator('time')).toHaveText(/\d{2}:\d{2}:\d{2}/)
  await expect(rows.nth(2).locator('.dinkster-log-severity')).toHaveText('Error')
  const source = rows.nth(2).locator('.dinkster-log-source')
  await expect(source).toHaveText(seeded[2]!.source)
  await page.mouse.move(1000, 80)
  await expect(rows.nth(2).locator('.dinkster-log-message')).toHaveText(`Error${seeded[2]!.message}`)
  await capture(page, 'after-normal-1600x950')

  const clear = page.getByTestId('logs-clear')
  await clear.click()
  await expect(log).toHaveCount(1)
  await expect(rows).toHaveCount(0)
  await expect(page.getByTestId('activity-log-empty')).toContainText('No activity yet')
  await expect(clear).toBeFocused()
  await capture(page, 'after-empty-1600x950')

  await setEntries(page, entries(30))
  await expect(rows).toHaveCount(30)
  await expect.poll(() => log.evaluate((element) =>
    Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop),
  )).toBeLessThanOrEqual(1)
  await page.setViewportSize({ width: 1366, height: 768 })
  await expect.poll(() => log.evaluate((element) =>
    Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop),
  )).toBeLessThanOrEqual(1)
})

test('narrow log rows wrap messages below local time and source without overlap', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 })
  await page.goto('/')
  await setEntries(page, [
    { timestamp: Date.UTC(2026, 10, 27, 6, 48, 47), severity: 'info', source: 'Local', message: 'Connected' },
    { timestamp: Date.UTC(2026, 10, 27, 6, 48, 48), severity: 'warn', source: 'Local', message: 'Connection interrupted' },
    { timestamp: Date.UTC(2026, 10, 27, 6, 48, 49), severity: 'error', source: 'Local', message: 'A long message with workflow/very-long-identifier/that-must-not-overlap and enough text to wrap.' },
  ])
  await page.getByTestId('bottom-panel-toggle').click()
  const panel = page.getByTestId('log-panel')
  await page.evaluate(() => document.fonts.ready)

  for (const width of [200, 240, 280, 320, 700, 701, 900]) {
    await panel.evaluate((element, width) => {
      element.style.width = `${width}px`
      element.style.flex = 'none'
    }, width)
    await expect.poll(() => panel.locator('.dinkster-log-row').evaluateAll((rows) => rows.every((row) => {
      const time = row.querySelector('time')!
      const source = row.querySelector('.dinkster-log-source')!
      const message = row.querySelector('.dinkster-log-message')!
      const range = document.createRange()
      range.selectNodeContents(time)
      const textRight = Math.max(...Array.from(range.getClientRects(), (rect) => rect.right))
      const fields = [time, source, message].map((field) => field.getBoundingClientRect())
      return textRight <= source.getBoundingClientRect().left && fields.every((a, index) =>
        fields.slice(index + 1).every((b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top),
      )
    }))).toBe(true)
    const time = panel.locator('.dinkster-log-row').first().locator('time')
    await expect(time).toHaveAttribute('datetime', '2026-11-27T06:48:47.000Z')
    await expect(time).toHaveText(/\d{2}:\d{2}:\d{2}/)
  }
})

test('overflow, reader position, long content, narrow layout, and zoom remain contained', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.goto('/')
  const seeded = entries(45)
  await setEntries(page, seeded)
  await page.getByTestId('bottom-panel-toggle').click()

  const log = page.getByRole('log', { name: 'Activity events' })
  const rows = log.locator('.dinkster-log-row')
  await expect(rows).toHaveCount(45)
  await expect.poll(() => log.evaluate((element) => {
    const panel = element.closest('.product-tabpanel')!.getBoundingClientRect()
    const list = element.getBoundingClientRect()
    const last = element.lastElementChild!.getBoundingClientRect()
    const bottomPadding = parseFloat(getComputedStyle(element).paddingBottom)
    return list.bottom <= panel.bottom + 1 && last.bottom <= list.bottom - bottomPadding + 1
      && element.scrollHeight > element.clientHeight
  })).toBe(true)
  await expect.poll(() => log.evaluate((element) =>
    Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop),
  )).toBeLessThanOrEqual(1)
  await log.focus()
  await expect(log).toBeFocused()
  await expect(log).toHaveCSS('touch-action', 'pan-y')

  await log.evaluate((element) => {
    element.scrollTop = 0
    element.dispatchEvent(new Event('scroll'))
  })
  await appendEntry(page, {
    timestamp: Date.UTC(2026, 7, 16, 13, 0, 0),
    severity: 'info',
    source: 'Tail source',
    message: 'This append must not steal a reader who scrolled upward.',
  })
  await expect(rows).toHaveCount(46)
  expect(await log.evaluate((element) => element.scrollTop)).toBe(0)

  await log.evaluate((element) => {
    element.scrollTop = element.scrollHeight
    element.dispatchEvent(new Event('scroll'))
  })
  await appendEntry(page, {
    timestamp: Date.UTC(2026, 7, 16, 13, 0, 1),
    severity: 'warn',
    source: 'Disconnected backend / retained-provenance-with-a-very-long-owner-identifier',
    message: 'Tail-following readers see this deliberately long append without clipping or losing the disconnected source identity.',
  })
  await expect(rows).toHaveCount(47)
  await expect.poll(() => log.evaluate((element) =>
    Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop),
  )).toBeLessThanOrEqual(1)

  await page.evaluate(() => {
    const message = document.querySelector('.dinkster-log-row:last-child .dinkster-log-message')!
    const selection = document.getSelection()!
    const range = document.createRange()
    range.selectNodeContents(message)
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await capture(page, 'after-overflow-focus-selection-1366x768')

  await page.setViewportSize({ width: 1600, height: 950 })
  await capture(page, 'after-overflow-1600x950')

  await page.evaluate(() => {
    const app = window.__dinksterTest!.app as unknown as {
      dock: { setOpen(zone: 'right', open: boolean): void }
    }
    app.dock.setOpen('right', false)
  })
  await page.setViewportSize({ width: 360, height: 640 })
  await expect(page.getByTestId('bottom-panel')).toBeVisible()
  await expect(rows.last().locator('.dinkster-log-source')).toBeVisible()
  await expect(rows.last().locator('.dinkster-log-message')).toBeVisible()
  await expect.poll(() => log.evaluate((element) =>
    Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop),
  )).toBeLessThanOrEqual(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await capture(page, 'after-overflow-360x640')

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 800, height: 475 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(800)
  await capture(page, 'after-overflow-200pct-layout-equivalent')
})
