/**
 * Global search event cost with a 654-node catalog. Run against a fresh test-mode
 * app on an isolated port: SEARCH_URL=http://127.0.0.1:PORT node bench/search.mjs
 * from packages/e2e. API requests are refused locally; no engine state is used.
 * Compare cold/warm switch and pointer costs on the same machine/build mode.
 */
import { chromium } from '@playwright/test'

const browser = await chromium.launch({ args: ['--disable-gpu'] })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.route('**/api/**', route => route.fulfill({ status: 503, json: { error: 'isolated search benchmark' } }))
  await page.goto(process.env.SEARCH_URL ?? 'http://127.0.0.1:16575/')
  await page.getByTestId('topbar-search').waitFor()
  await page.evaluate(() => {
    const app = window.__dinksterTest.app
    const backend = app.backends.get()[0]
    backend.registry.set({ connection: backend.id, schemas: new Map(), diagnostics: [], hash: 'search-benchmark', resolve: () => undefined })
    app.registerSchemas(Array.from({ length: 654 }, (_, index) => ({
      type: `benchmark.node.${index}`, displayName: `Benchmark node ${String(index).padStart(3, '0')}`,
      category: 'Benchmark / Nodes', source: 'benchmark', isOutputNode: false, body: [],
    })))
  })
  await page.getByTestId('topbar-search').click()
  const result = await page.evaluate(async () => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    const intervals = []
    let previous = await frame()
    for (let index = 0; index < 10; index++) {
      const now = await frame()
      intervals.push(now - previous)
      previous = now
    }
    const frameBudgetMs = intervals.sort((a, b) => a - b)[Math.floor(intervals.length / 2)]
    const switches = []
    const pointers = []
    for (let repeat = 0; repeat < 5; repeat++) {
      document.querySelector('[role=tab][data-kind=all]').click()
      await frame()
      const start = performance.now()
      document.querySelector('[role=tab][data-kind="core.nodes"]').click()
      switches.push(performance.now() - start)
      await frame()
      for (let index = 1; index < 7; index++) {
        const row = document.querySelectorAll('[data-group="core.nodes"] [role=option]')[index]
        if (!row) throw new Error('Node catalog rows are missing')
        const key = row.dataset.key
        const start = performance.now()
        row.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
        pointers.push(performance.now() - start)
        if (document.querySelector('[data-group="core.nodes"] [aria-selected="true"]')?.dataset.key !== key) {
          throw new Error('Pointer did not select the row synchronously')
        }
        await frame()
      }
    }
    return { catalogSize: 654, frameBudgetMs, switchSyncMs: switches, pointerSyncMs: pointers }
  })
  console.log(JSON.stringify(result, null, 2))
  const input = page.getByTestId('universal-search-input')
  await page.locator('[data-group="core.nodes"] [role=option]').first().hover()
  await input.press('ArrowUp')
  const last = page.locator('[data-group="core.nodes"] [aria-selected=true]')
  await last.filter({ hasText: 'Benchmark node 653' }).waitFor({ state: 'visible' })
  await input.press('ArrowDown')
  await page.locator('[data-group="core.nodes"] [aria-selected=true]').filter({ hasText: 'Benchmark node 000' }).waitFor({ state: 'visible' })
  console.log('Keyboard wrap reaches the last result and returns to the first.')
  const list = page.getByRole('listbox', { name: 'Search Dinkster' })
  await page.mouse.move(10, 10)
  await input.press('ArrowUp')
  await last.filter({ hasText: 'Benchmark node 653' }).waitFor({ state: 'visible' })
  for (const viewport of [{ width: 900, height: 600 }, { width: 1440, height: 900 }]) {
    await page.mouse.move(10, 10)
    const selectedKey = await list.locator('[aria-selected=true]').getAttribute('data-key')
    await page.setViewportSize(viewport)
    await page.waitForFunction(key => {
      const list = document.querySelector('[role=listbox]')
      const row = list?.querySelector('[aria-selected=true]')
      if (row?.getAttribute('data-key') !== key) return false
      const bounds = row.getBoundingClientRect(), viewport = list.getBoundingClientRect()
      return bounds.top >= viewport.top && bounds.bottom <= viewport.bottom
    }, selectedKey)
    await list.evaluate(element => { element.scrollTop = element.scrollHeight })
    await page.locator('[data-group="core.nodes"] [role=option]').filter({ hasText: 'Benchmark node 653' }).waitFor({ state: 'visible' })
    const box = await list.boundingBox()
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await page.mouse.move(point.x, point.y)
    const position = await list.evaluate(element => element.scrollTop)
    await page.mouse.move(point.x + 1, point.y)
    const selectedUnderPointer = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[role=option]')?.getAttribute('aria-selected') === 'true', { x: point.x + 1, y: point.y })
    const nextPosition = await list.evaluate(element => element.scrollTop)
    if (!selectedUnderPointer || nextPosition !== position) {
      throw new Error(`Pointer highlight moved the scrolled list or missed its row: ${JSON.stringify({ viewport, position, nextPosition, selectedUnderPointer })}`)
    }
  }
  await input.fill('node 653')
  await page.locator('[data-group="core.nodes"] [role=option]').filter({ hasText: 'Benchmark node 653' }).waitFor({ state: 'visible' })
  await input.fill('')
  await page.locator('[data-group="core.nodes"] [role=option]').filter({ hasText: 'Benchmark node 000' }).waitFor({ state: 'visible' })
  console.log('Resizing, scrolling to the tail, pointer selection and filtering preserve reachable results.')
} finally {
  await browser.close()
}
