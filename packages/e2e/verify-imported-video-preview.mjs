import assert from 'node:assert/strict'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const frontend = process.env.DINKSTER_PREVIEW_FRONTEND
const retained = process.env.DINKSTER_PREVIEW_RESULT
const artifacts = process.env.DINKSTER_PREVIEW_ARTIFACTS
assert.ok(
  frontend && retained && artifacts,
  'Set DINKSTER_PREVIEW_FRONTEND, RESULT and ARTIFACTS',
)
const transfer = JSON.parse(await readFile(retained, 'utf8'))
assert.equal(transfer.completed, true)
assert.equal(transfer.refused, false)
assert.equal(transfer.surfaces.length, 1)
const surface = process.env.DINKSTER_PREVIEW_SURFACE ?? transfer.surfaces[0]
assert.ok(['field', 'canvas'].includes(surface))
const requestedWidth = process.env.DINKSTER_PREVIEW_WIDTH
assert.ok(!requestedWidth || ['1440', '390'].includes(requestedWidth))
const requestedHeight = process.env.DINKSTER_PREVIEW_HEIGHT
assert.ok(!requestedHeight || ['600', '480'].includes(requestedHeight))
const layoutOnly = process.env.DINKSTER_PREVIEW_LAYOUT === '1'
const controlsOnly = process.env.DINKSTER_PREVIEW_CONTROLS === '1'
const copyOnly = process.env.DINKSTER_PREVIEW_COPY === '1'
const locationsOnly = process.env.DINKSTER_PREVIEW_LOCATIONS === '1'
const wordingOnly = process.env.DINKSTER_PREVIEW_WORDING === '1'
const filtersOnly = process.env.DINKSTER_PREVIEW_FILTERS === '1'
const presentationOnly = process.env.DINKSTER_PREVIEW_PRESENTATION === '1'
const tileRowOnly = process.env.DINKSTER_PREVIEW_TILE_ROW === '1'
assert.ok(!tileRowOnly || (presentationOnly && requestedHeight === '600'))
assert.ok(!requestedHeight || (presentationOnly && requestedWidth === '390'))
assert.ok(
  !presentationOnly ||
    (surface === 'field' &&
      !filtersOnly &&
      !copyOnly &&
      !layoutOnly &&
      !controlsOnly),
)
assert.ok(
  !filtersOnly ||
    (surface === 'field' && !copyOnly && !layoutOnly && !controlsOnly),
)
assert.ok(!copyOnly || (surface === 'field' && !layoutOnly && !controlsOnly))
assert.ok(
  !locationsOnly ||
    (surface === 'field' &&
      requestedWidth === '390' &&
      !requestedHeight &&
      !presentationOnly &&
      !filtersOnly &&
      !copyOnly &&
      !layoutOnly &&
      !controlsOnly),
)
assert.ok(!controlsOnly || (surface === 'field' && !layoutOnly))
assert.ok(
  !wordingOnly ||
    (surface === 'field' &&
      requestedWidth === '390' &&
      !requestedHeight &&
      !locationsOnly &&
      !presentationOnly &&
      !filtersOnly &&
      !copyOnly &&
      !layoutOnly &&
      !controlsOnly),
)
assert.ok(!layoutOnly || (surface === 'field' && requestedWidth === '390'))
const viewports = (
  presentationOnly
    ? [
        [1440, 950],
        [560, 844],
        [559, 844],
        [390, 844],
        [390, 600],
        ...(requestedHeight === '480' ? [[390, 480]] : []),
      ]
    : [
        [1440, 950],
        [390, 844],
      ]
).filter(
  ([width, height]) =>
    !layoutOnly &&
    (!requestedWidth || width === Number(requestedWidth)) &&
    (!requestedHeight || height === Number(requestedHeight)),
)
const document = transfer.attempts.at(-1).browser.document
assert.equal(document.lineage, `video-transfer-${transfer.surfaces[0]}`)
const nodes = Object.values(document.graphs[document.root].nodes)
assert.equal(nodes.length, 1)
const [node] = nodes
assert.equal(node.type, 'dev.automatic.video_rate')
assert.equal(node.values.video.size, transfer.size)
assert.equal(node.values.video.mediaType, 'video/mp4')
await mkdir(artifacts, { recursive: true })
const result = {
  surface,
  source: transfer.source,
  sourceSha256: transfer.sha256,
  descriptor: node.values.video,
  uploads: [],
  assetRequests: [],
  pageErrors: [],
  states: [],
}
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } })
page.setDefaultTimeout(30_000)
page.on('pageerror', (error) => result.pageErrors.push(error.message))
page.on('request', (request) => {
  const url = new URL(request.url())
  if (request.method() === 'GET' && url.pathname.startsWith('/api/assets/'))
    result.assetRequests.push({ origin: url.origin, path: url.pathname })
  if (request.method() === 'POST' && /^\/api\/assets\//.test(url.pathname))
    result.uploads.push({
      method: request.method(),
      path: new URL(request.url()).pathname,
    })
})

try {
  if (locationsOnly || wordingOnly)
    await page.addInitScript(() => {
      window.__locationRevealCalls = []
      window.dinksterDesktop = {
        fileCapabilities: async () => ({
          nativeFolderChoice: false,
          reveal: true,
        }),
        revealFile: async (...args) => {
          window.__locationRevealCalls.push(args)
          return { mode: 'selected' }
        },
      }
    })
  if (copyOnly || locationsOnly)
    await page
      .context()
      .grantPermissions(['clipboard-read', 'clipboard-write'], {
        origin: new URL(frontend).origin,
      })
  await page.goto(new URL('/?dinksterTheme=dark', frontend).href)
  await page.waitForFunction(() =>
    window.__dinksterTest?.app?.backends
      .get()[0]
      ?.registry.get()
      ?.schemas.has('dev.automatic.video_rate'),
  )
  await page.evaluate(async (doc) => {
    await window.__dinksterTest.app.openDocument(doc, 'Imported video preview')
  }, document)
  await page.waitForFunction((lineage) => {
    const tab = window.__dinksterTest.app.activeTab()
    return tab?.store.doc.lineage === lineage && 'status' in tab.store
  }, document.lineage)
  // Closing the dock and fitting the view leave the imported graph and asset unchanged.
  await page.evaluate(() => {
    window.__dinksterTest.app.dock.setOpen('right', false)
    window.__dinksterTest.renderer.fitToScene()
  })
  const canvas = page.getByTestId('graph-canvas')
  await expect(canvas).toBeVisible()
  if (surface === 'field') {
    const point = await page.waitForFunction((id) => {
      const renderer = window.__dinksterTest.renderer
      const node = renderer.getScene().nodes.find((entry) => entry.id === id)
      const row = node?.layout.rows.find(
        (entry) => entry.kind === 'widget' && entry.inputId === 'video',
      )
      if (!row) return undefined
      const view = renderer.getViewport()
      const rect = document
        .querySelector('[data-testid=graph-canvas]')
        .getBoundingClientRect()
      return {
        x: rect.left + (node.x + node.layout.width / 2) * view.scale + view.x,
        y: rect.top + (node.y + row.y + row.height / 2) * view.scale + view.y,
      }
    }, node.id)
    const position = await point.jsonValue()
    await page.mouse.click(position.x, position.y)
    await page
      .locator('[data-editor-surface="asset-quick-list"]')
      .getByRole('button', { name: 'Browse folders', exact: true })
      .click()
    await expect(page.getByTestId('asset-editor')).toBeVisible()
  }
  if (layoutOnly) {
    const editor = page.getByTestId('asset-editor')
    const card = editor.getByTestId('asset-selection-summary')
    const files = editor.locator('.collection-items')
    const capture = async (name) => {
      const state = { name }
      result.states.push(state)
      state.geometry = await editor.evaluate((element) => {
        const rect = (selector) =>
          element.querySelector(selector)?.getBoundingClientRect().toJSON()
        const list = element.querySelector('.collection-items')
        const ancestors = []
        for (let current = list; current; current = current.parentElement) {
          const style = getComputedStyle(current)
          ancestors.push({
            className: current.className,
            bounds: current.getBoundingClientRect().toJSON(),
            minHeight: style.minHeight,
            flex: style.flex,
            overflow: style.overflow,
            contain: style.contain,
          })
        }
        return {
          ancestors,
          files: rect('.collection-items'),
          firstFile: rect('.collection-entry'),
          card: rect('.asset-selection-summary'),
          header: rect('.asset-selection-summary .asset-section-heading'),
          picture: rect('.video-preview-picture'),
          preview: rect('.asset-video-preview'),
          footer: rect('.product-action-footer'),
          dialog: element.closest('dialog').getBoundingClientRect().toJSON(),
          scrollTop: list?.scrollTop ?? null,
          scrollHeight: list?.scrollHeight ?? null,
          clientHeight: list?.clientHeight ?? null,
        }
      })
      state.graphs = await page.evaluate(
        () => window.__dinksterTest.app.activeTab().store.doc.graphs,
      )
      await page.screenshot({ path: join(artifacts, `${name}.png`) })
      assert.deepEqual(state.graphs, document.graphs)
      assert.deepEqual(result.uploads, [])
      return state.geometry
    }
    await page.setViewportSize({ width: 390, height: 844 })
    try {
      await expect(files).toBeVisible()
      await expect(
        files.getByTestId('collection-entry').filter({
          hasText: node.values.video.name,
        }),
      ).toBeVisible()
    } finally {
      await capture('picker-selected-before-clear-390')
    }
    await editor.getByTestId('asset-selection-remove').click()
    await expect(card).toBeHidden()
    await capture('picker-empty-390')
    await files
      .getByTestId('collection-entry')
      .filter({ hasText: node.values.video.name })
      .click()
    await expect(card).toBeVisible()
    await expect
      .poll(() =>
        card.locator('video').evaluate((element) => element.readyState),
      )
      .toBeGreaterThanOrEqual(2)
    const selected = await capture('picker-video-390')
    assert.ok(selected.files.bottom <= selected.card.top)
    assert.ok(selected.card.bottom <= selected.footer.top)
    assert.ok(selected.card.height <= selected.dialog.height / 2)
    assert.ok(selected.files.height >= selected.firstFile.height)
    assert.ok(selected.picture.height > 0)
    assert.ok(selected.preview.height >= selected.picture.height)
    await files.evaluate((element) => {
      element.scrollTop = element.scrollHeight
    })
    const scrolled = await capture('picker-files-scrolled-390')
    assert.ok(scrolled.scrollTop > 0, 'Files must actually scroll')
    assert.deepEqual(scrolled.card, selected.card)
    assert.deepEqual(scrolled.footer, selected.footer)
  }
  const controls =
    surface === 'field'
      ? page
          .getByTestId('asset-video-preview')
          .getByRole('group', { name: 'Video preview controls', exact: true })
      : page
          .locator('.node-media-overlay[data-media-kind="video"]')
          .getByRole('group', { name: 'Video preview controls', exact: true })
  await expect(controls).toHaveCount(1)
  const video = controls.locator('video')
  for (const [width, height] of viewports) {
    const state = { width, height, completed: false }
    result.states.push(state)
    await page.setViewportSize({ width, height })
    if (filtersOnly || presentationOnly) {
      const editor = page.getByTestId('asset-editor')
      await editor
        .locator(
          '.asset-editor-scroll, .collection-panel, .asset-selection-content',
        )
        .evaluateAll((elements) => {
          for (const element of elements) element.scrollTop = 0
        })
      await expect(editor.getByTestId('collection-search')).toBeVisible()
      const inspect = () =>
        editor.evaluate((element) => {
          const nodes = [
            '.collection-toolbar',
            '.asset-browser-navigation',
            '.collection-items',
            '.asset-selection-summary',
            '.asset-selection-summary > .asset-section-heading',
            '.asset-selection-content',
            '.product-action-footer',
          ]
          return nodes.map((selector) => {
            const target = element.querySelector(selector)
            const ancestors = []
            for (
              let current = target;
              current;
              current = current.parentElement
            ) {
              const style = getComputedStyle(current)
              ancestors.push({
                className: current.className,
                bounds: current.getBoundingClientRect().toJSON(),
                scrollTop: current.scrollTop,
                scrollHeight: current.scrollHeight,
                clientHeight: current.clientHeight,
                scrollLeft: current.scrollLeft,
                scrollWidth: current.scrollWidth,
                clientWidth: current.clientWidth,
                offsetWidth: current.offsetWidth,
                overflow: style.overflow,
                display: style.display,
                flex: style.flex,
                minHeight: style.minHeight,
              })
            }
            return { selector, ancestors }
          })
        })
      state.initial = await inspect()
      await page.screenshot({
        path: join(artifacts, `filters-initial-${width}-${height}.png`),
      })
      if (tileRowOnly) {
        const panel = editor.getByTestId('collection-panel')
        const row = panel.locator('[data-entry]').first()
        const panelBounds = await panel.boundingBox()
        const rowBounds = await row.boundingBox()
        await panel.hover()
        await page.mouse.wheel(0, Math.ceil(rowBounds.y - panelBounds.y))
        await expect
          .poll(async () => (await row.boundingBox()).y)
          .toBeLessThanOrEqual(panelBounds.y + 1)
        const exposed = await row.boundingBox()
        assert.ok(exposed.y >= panelBounds.y - 1)
        assert.ok(
          exposed.y + exposed.height <= panelBounds.y + panelBounds.height + 1,
        )
        state.tile = { panel: panelBounds, row: exposed }
        state.afterScroll = await inspect()
        for (const selector of [
          '.asset-selection-summary',
          '.product-action-footer',
        ]) {
          const bounds = (measurements) =>
            measurements.find((item) => item.selector === selector).ancestors[0]
              .bounds
          assert.deepEqual(bounds(state.afterScroll), bounds(state.initial))
        }
        await page.screenshot({
          path: join(artifacts, `presentation-tile-row-${width}-${height}.png`),
        })
        state.graphs = await page.evaluate(
          () => window.__dinksterTest.app.activeTab().store.doc.graphs,
        )
        assert.deepEqual(state.graphs, document.graphs)
        assert.deepEqual(result.uploads, [])
        state.completed = true
        continue
      }
      const location = editor.getByTestId('asset-file-location')
      const action = location.getByRole('button', {
        name: 'Copy path',
        exact: true,
      })
      await action.scrollIntoViewIfNeeded()
      state.afterScroll = await inspect()
      await page.screenshot({
        path: join(artifacts, `filters-after-scroll-${width}-${height}.png`),
      })
      await action.click()
      const descriptions = location.locator('.dinkster-menu-item-description')
      await expect(descriptions.first()).toBeVisible()
      state.fonts = await descriptions.evaluateAll((elements) =>
        elements.map((element) => ({
          text: element.textContent,
          font: getComputedStyle(element).fontFamily,
          mono: getComputedStyle(element).getPropertyValue(
            '--dinkster-font-mono',
          ),
          attribute: element.closest('[data-description-mono]') !== null,
        })),
      )
      if (presentationOnly) {
        for (const font of state.fonts)
          assert.match(font.font, /Noto Sans Mono/)
        state.actions = await editor
          .locator('.asset-selection-actions')
          .evaluate((element) => {
            const copy = [...element.querySelectorAll('button')].find(
              (button) => button.textContent === 'Copy path',
            )
            const clear = element.querySelector(
              '[data-testid="asset-selection-remove"]',
            )
            return {
              copy: copy.getBoundingClientRect().toJSON(),
              clear: clear.getBoundingClientRect().toJSON(),
              shared:
                copy.classList.contains('dinkster-text-button') &&
                clear.classList.contains('dinkster-text-button'),
            }
          })
        assert.equal(state.actions.shared, true)
        assert.ok(state.actions.copy.right < state.actions.clear.left)
        assert.ok(Math.abs(state.actions.copy.y - state.actions.clear.y) < 1)
        await page.screenshot({
          path: join(artifacts, `presentation-menu-${width}-${height}.png`),
        })
      }
      await page.keyboard.press('Escape')
      const wholeBody =
        (await editor
          .locator('.asset-editor-body')
          .getAttribute('data-scroll-body')) === 'true'
      state.wholeBody = wholeBody
      if (presentationOnly && requestedHeight) {
        assert.equal(wholeBody, height === 480)
        const body = editor.locator('.asset-editor-scroll')
        const card = editor.getByTestId('asset-selection-summary')
        const content = card.locator('.asset-selection-content')
        const header = card.locator('.asset-section-heading')
        const footer = editor.locator('.product-action-footer')
        const footerBounds = await footer.boundingBox()
        if (!wholeBody) {
          const panelBounds = await editor
            .getByTestId('collection-panel')
            .boundingBox()
          const cardBounds = await card.boundingBox()
          const tileBounds = await editor
            .locator('[data-entry]')
            .first()
            .boundingBox()
          assert.ok(cardBounds.y + cardBounds.height <= footerBounds.y)
          assert.ok(panelBounds.height >= tileBounds.height)
          assert.ok(
            (await content.evaluate((element) => element.clientHeight)) >= 96,
          )
          await content.evaluate((element) => {
            element.scrollTop = 0
          })
          const before = await header.boundingBox()
          await content.evaluate((element) => {
            element.scrollTop = element.scrollHeight
          })
          assert.deepEqual(await header.boundingBox(), before)
          assert.ok(
            (await content.evaluate((element) => element.scrollTop)) > 0,
          )
          assert.equal(await body.evaluate((element) => element.scrollTop), 0)
        } else {
          await body.evaluate((element) => {
            element.scrollTop = 0
          })
          await expect(editor.getByTestId('collection-search')).toBeInViewport()
          await body.evaluate((element) => {
            element.scrollTop = element.scrollHeight
          })
          assert.ok((await body.evaluate((element) => element.scrollTop)) > 0)
          assert.equal(
            await content.evaluate(
              (element) => getComputedStyle(element).overflowY,
            ),
            'visible',
          )
        }
        await expect(action).toBeInViewport()
        await expect(
          editor.getByTestId('asset-selection-remove'),
        ).toBeInViewport()
        assert.deepEqual(await footer.boundingBox(), footerBounds)
        state.final = await inspect()
        await page.screenshot({
          path: join(
            artifacts,
            `presentation-card-scrolled-${width}-${height}.png`,
          ),
        })
      }
      if (presentationOnly && width < 560 && !requestedHeight) {
        const panel = editor.getByTestId('collection-panel')
        const capture = () =>
          panel.evaluate((element) => ({
            panel: element.getBoundingClientRect().toJSON(),
            scrollTop: element.scrollTop,
            toolbar: element
              .querySelector('.collection-toolbar')
              .getBoundingClientRect()
              .toJSON(),
            row: element
              .querySelector('[data-entry]')
              .getBoundingClientRect()
              .toJSON(),
            card: document
              .querySelector('[data-testid="asset-selection-summary"]')
              .getBoundingClientRect()
              .toJSON(),
            footer: document
              .querySelector('.asset-editor > .product-action-footer')
              .getBoundingClientRect()
              .toJSON(),
            bodyScroll: document.querySelector('.asset-editor-body').scrollTop,
          }))
        await panel.evaluate((element) => {
          element.scrollTop = 0
        })
        const start = await capture()
        assert.equal(start.bodyScroll, 0)
        assert.ok(start.toolbar.top >= start.panel.top)
        await page.screenshot({
          path: join(artifacts, `presentation-top-${width}-${height}.png`),
        })
        await panel.evaluate((element) => {
          element.scrollTop +=
            element.querySelector('[data-entry]').getBoundingClientRect().top -
            element.getBoundingClientRect().top
        })
        const scrolled = await capture()
        assert.ok(scrolled.scrollTop > 0)
        assert.ok(scrolled.toolbar.bottom <= scrolled.panel.top)
        assert.ok(scrolled.row.top >= scrolled.panel.top - 1)
        assert.ok(scrolled.row.bottom <= scrolled.panel.bottom + 1)
        assert.deepEqual(scrolled.card, start.card)
        assert.deepEqual(scrolled.footer, start.footer)
        assert.equal(scrolled.bodyScroll, 0)
        await page.screenshot({
          path: join(artifacts, `presentation-scrolled-${width}-${height}.png`),
        })
        await panel.evaluate((element) => {
          element.scrollTop = 0
        })
        const restored = await capture()
        assert.equal(restored.toolbar.top, start.toolbar.top)
        state.scrolling = { start, scrolled, restored }
        if (width === 390 && height === 844) {
          await editor.getByText('Names', { exact: true }).click()
          await expect(
            editor.getByRole('radio', { name: 'Names', exact: true }),
          ).toBeChecked()
          await expect(editor.locator('.collection-items.list')).toBeVisible()
          state.names = await capture()
          await page.screenshot({
            path: join(artifacts, 'presentation-names-390.png'),
          })
          await editor.getByText('Pictures', { exact: true }).click()
          await expect(
            editor.getByRole('radio', { name: 'Pictures', exact: true }),
          ).toBeChecked()
        }
      }
      if (presentationOnly) {
        state.graphs = await page.evaluate(
          () => window.__dinksterTest.app.activeTab().store.doc.graphs,
        )
        assert.deepEqual(state.graphs, document.graphs)
        assert.deepEqual(result.uploads, [])
      }
      state.completed = true
      continue
    }
    if (wordingOnly) {
      const location = page
        .getByTestId('asset-editor')
        .getByTestId('asset-file-location')
      const reveal = location.getByRole('button', {
        name: 'Show in folder',
        exact: true,
      })
      await expect(reveal).toBeVisible()
      await expect(location).not.toContainText('Show on this computer')
      await reveal.scrollIntoViewIfNeeded()
      await page.screenshot({
        path: join(artifacts, 'location-wording-390.png'),
      })
      state.graphs = await page.evaluate(
        () => window.__dinksterTest.app.activeTab().store.doc.graphs,
      )
      assert.deepEqual(state.graphs, document.graphs)
      assert.deepEqual(result.uploads, [])
      state.nativeShellExecuted = false
      state.completed = true
      continue
    }
    if (locationsOnly) {
      const query = new URLSearchParams({
        digest: node.values.video.digest,
        scope: 'local',
        project: 'default',
      })
      const response = await page.request.get(
        new URL(`/api/mounts/locations?${query}`, frontend).href,
      )
      assert.equal(response.status(), 200)
      state.availableLocations = (await response.json()).locations
      assert.ok(
        state.availableLocations.some((entry) => entry.storage === 'vault'),
      )
      assert.ok(
        state.availableLocations.some(
          (entry) =>
            entry.storage === 'mount' && entry.virtualPath.length > 160,
        ),
        'Include a real long Mount-relative path',
      )
      const editor = page.getByTestId('asset-editor')
      const location = editor.getByTestId('asset-file-location')
      const copy = location.getByRole('button', {
        name: 'Copy path',
        exact: true,
      })
      const reveal = location.getByRole('button', {
        name: 'Show in folder',
        exact: true,
      })
      await expect(copy).toHaveCount(1)
      await expect(reveal).toHaveCount(1)
      await reveal.scrollIntoViewIfNeeded()
      await page.screenshot({
        path: join(artifacts, 'locations-closed-390.png'),
      })
      state.entries = []
      for (const [label, action] of [
        ['Copy path', copy],
        ['Show in folder', reveal],
      ]) {
        await action.click()
        const menu = location.getByRole('menu', { name: label, exact: true })
        await expect(menu).toBeVisible()
        for (const [index, entry] of state.availableLocations.entries()) {
          const item = menu.getByRole('menuitem').nth(index)
          await expect(item).toHaveAccessibleName(
            entry.storage === 'mount' ? entry.mount : node.values.video.name,
          )
          await expect(
            item.locator('.dinkster-menu-item-description'),
          ).toHaveText(
            entry.storage === 'mount'
              ? entry.virtualPath.split('/').slice(2).join('/')
              : entry.path,
          )
          await item.scrollIntoViewIfNeeded()
          const geometry = await item.evaluate((element) => {
            const description = element.querySelector(
              '.dinkster-menu-item-description',
            )
            const menu = element.closest('[role="menu"]')
            const editor = element.closest('[data-testid="asset-editor"]')
            return {
              item: element.getBoundingClientRect().toJSON(),
              menu: menu.getBoundingClientRect().toJSON(),
              footer: editor
                .querySelector('.product-action-footer')
                .getBoundingClientRect()
                .toJSON(),
              contentWidth: description.clientWidth,
              scrollWidth: description.scrollWidth,
            }
          })
          assert.ok(geometry.scrollWidth <= geometry.contentWidth + 1)
          assert.ok(geometry.menu.bottom <= geometry.footer.top)
          state.entries.push({ label, index, geometry })
          await page.screenshot({
            path: join(
              artifacts,
              `locations-${label === 'Copy path' ? 'copy' : 'reveal'}-${index}-390.png`,
            ),
          })
        }
        await page.keyboard.press('Escape')
        await expect(menu).toHaveCount(0)
        for (const [index, entry] of state.availableLocations.entries()) {
          await action.click()
          await menu.getByRole('menuitem').nth(index).click()
          await expect(menu).toHaveCount(0)
          if (label === 'Copy path')
            await expect
              .poll(() => page.evaluate(() => navigator.clipboard.readText()))
              .toBe(entry.path)
          else {
            const calls = await page.evaluate(
              () => window.__locationRevealCalls,
            )
            assert.deepEqual(calls.at(-1), [
              new URL(frontend).href,
              {
                digest: node.values.video.digest,
                scope: 'local',
                project: 'default',
              },
              entry.storage === 'mount'
                ? { storage: 'mount', virtualPath: entry.virtualPath }
                : { storage: 'vault' },
            ])
          }
        }
      }
      state.revealCalls = await page.evaluate(
        () => window.__locationRevealCalls,
      )
      state.nativeShellExecuted = false
      state.graphs = await page.evaluate(
        () => window.__dinksterTest.app.activeTab().store.doc.graphs,
      )
      assert.deepEqual(state.graphs, document.graphs)
      assert.deepEqual(result.uploads, [])
      state.completed = true
      continue
    }
    if (copyOnly) {
      const query = new URLSearchParams({
        digest: node.values.video.digest,
        scope: 'local',
        project: 'default',
      })
      const response = await page.request.get(
        new URL(`/api/mounts/locations?${query}`, frontend).href,
      )
      assert.equal(response.status(), 200)
      state.availableLocations = (await response.json()).locations
      const location = page
        .getByTestId('asset-editor')
        .getByTestId('asset-file-location')
      const action = location.getByRole('button', {
        name: 'Copy path',
        exact: true,
      })
      await expect(action).toHaveCount(1)
      await expect(action).toHaveAttribute('aria-haspopup', 'menu')
      await action.scrollIntoViewIfNeeded()
      await page.screenshot({
        path: join(artifacts, `copy-closed-${width}.png`),
      })
      const menu = location.getByRole('menu', {
        name: 'Copy path',
        exact: true,
      })
      await action.click()
      await expect(menu).toBeVisible()
      state.locations = await menu.getByRole('menuitem').allTextContents()
      assert.ok(
        state.locations.length > 1,
        'Use actual multiple retained locations',
      )
      for (const [index, entry] of state.availableLocations.entries()) {
        const item = menu.getByRole('menuitem').nth(index)
        await expect(item).toHaveAccessibleName(
          entry.storage === 'mount' ? entry.mount : node.values.video.name,
        )
        await expect(
          item.locator('.dinkster-menu-item-description'),
        ).toHaveText(
          entry.storage === 'mount'
            ? entry.virtualPath.split('/').slice(2).join('/')
            : entry.path,
        )
      }
      state.geometry = await page
        .getByTestId('asset-editor')
        .evaluate((element) => {
          const rect = (selector) =>
            element.querySelector(selector).getBoundingClientRect().toJSON()
          return {
            card: rect('.asset-selection-summary'),
            picture: rect('.video-preview-picture'),
            footer: rect('.product-action-footer'),
            menu: rect('[role="menu"]'),
            dialog: element.closest('dialog').getBoundingClientRect().toJSON(),
          }
        })
      assert.equal(state.geometry.picture.height, 128)
      assert.equal(state.geometry.menu.width, state.geometry.card.width)
      assert.ok(state.geometry.menu.bottom <= state.geometry.footer.top)
      assert.ok(state.geometry.card.height <= state.geometry.dialog.height / 2)
      await page.screenshot({
        path: join(artifacts, `copy-open-${width}.png`),
      })
      await action.click()
      await expect(menu).toHaveCount(0)
      await action.click()
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
      await action.click()
      const anchor = await action.boundingBox()
      await page.mouse.click(anchor.x - 2, anchor.y + 5)
      await expect(menu).toHaveCount(0)
      await action.click()
      await menu.getByRole('menuitem').nth(1).click()
      await expect(menu).toHaveCount(0)
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(state.availableLocations[1].path)
      state.copied = await page.evaluate(() => navigator.clipboard.readText())
      for (const entry of state.availableLocations)
        await expect(location).not.toContainText(entry.path)
      state.graphs = await page.evaluate(
        () => window.__dinksterTest.app.activeTab().store.doc.graphs,
      )
      assert.deepEqual(state.graphs, document.graphs)
      assert.deepEqual(result.uploads, [])
      state.completed = true
      continue
    }
    if (controlsOnly) {
      await expect(controls).toBeVisible()
      await expect(
        page.getByTestId('asset-editor').locator('.collection-items'),
      ).toBeVisible()
      for (const [label, shortcut] of [
        ['Previous frame', ','],
        ['Next frame', '.'],
      ]) {
        const button = controls.getByRole('button', {
          name: label,
          exact: true,
        })
        await expect(button).toBeVisible()
        await expect(button.locator('svg')).toHaveCount(1)
        await expect(button).toHaveAttribute('data-tooltip-label', label)
        await expect(button).toHaveAttribute('data-tooltip-shortcut', shortcut)
      }
      state.geometry = await controls
        .locator('.video-preview-buttons')
        .evaluate((element) => ({
          bounds: element.getBoundingClientRect().toJSON(),
          buttons: [...element.querySelectorAll('button')].map((button) => ({
            label: button.getAttribute('aria-label'),
            bounds: button.getBoundingClientRect().toJSON(),
            disabled: button.disabled,
            ariaDisabled: button.getAttribute('aria-disabled'),
          })),
        }))
      state.graphs = await page.evaluate(
        () => window.__dinksterTest.app.activeTab().store.doc.graphs,
      )
      assert.deepEqual(state.graphs, document.graphs)
      assert.deepEqual(result.uploads, [])
      await page.screenshot({
        path: join(artifacts, `field-icons-${width}.png`),
      })
      state.completed = true
      continue
    }
    if (surface === 'canvas')
      await page.evaluate(() => window.__dinksterTest.renderer.fitToScene())
    await expect(controls).toBeVisible()
    state.geometry = await controls.evaluate((element) => {
      const picture = element.querySelector('.video-preview-picture')
      const ancestors = []
      for (let current = picture; current; current = current.parentElement) {
        const style = getComputedStyle(current)
        ancestors.push({
          className: current.className,
          bounds: current.getBoundingClientRect().toJSON(),
          display: style.display,
          height: style.height,
          minHeight: style.minHeight,
          flex: style.flex,
          overflow: style.overflow,
        })
      }
      return { bounds: element.getBoundingClientRect().toJSON(), ancestors }
    })
    await expect
      .poll(() => video.evaluate((element) => element.readyState))
      .toBeGreaterThanOrEqual(2)
    state.initiallyPaused = await video.evaluate((element) => element.paused)
    if (!state.initiallyPaused) {
      await controls
        .getByRole('button', { name: 'Pause video', exact: true })
        .click()
      await expect(video).toHaveJSProperty('paused', true)
    }
    const before = await video.evaluate((element) => ({
      time: element.currentTime,
      decodedFrames: element.getVideoPlaybackQuality().totalVideoFrames,
      width: element.videoWidth,
      height: element.videoHeight,
      duration: element.duration,
      source: element.currentSrc,
      error: element.error?.message ?? null,
    }))
    state.before = before
    assert.equal(before.width, 640)
    assert.equal(before.height, 360)
    assert.ok(Number.isFinite(before.duration) && before.duration > 0)
    assert.equal(before.error, null)
    assert.ok(
      new URL(before.source).protocol === 'blob:' ||
        new URL(before.source).origin === new URL(frontend).origin,
    )
    const play = controls.getByRole('button', {
      name: 'Play video',
      exact: true,
    })
    await expect(play).toBeVisible()
    await expect(play).toBeEnabled()
    await play.click()
    await expect(video).toHaveJSProperty('paused', false)
    await expect
      .poll(() =>
        video.evaluate(
          (element, time) =>
            (element.currentTime - time + element.duration) % element.duration,
          before.time,
        ),
      )
      .toBeGreaterThan(0.1)
    await expect
      .poll(() =>
        video.evaluate(
          (element) => element.getVideoPlaybackQuality().totalVideoFrames,
        ),
      )
      .toBeGreaterThan(before.decodedFrames)
    await controls
      .getByRole('button', { name: 'Pause video', exact: true })
      .click()
    await expect(video).toHaveJSProperty('paused', true)
    const after = await video.evaluate((element) => ({
      time: element.currentTime,
      width: element.videoWidth,
      height: element.videoHeight,
      decodedFrames: element.getVideoPlaybackQuality().totalVideoFrames,
      error: element.error?.message ?? null,
    }))
    state.after = after
    assert.ok(after.decodedFrames > before.decodedFrames)
    assert.equal(after.error, null)
    const bounds = await controls.boundingBox()
    state.bounds = bounds
    state.readout = await controls.getByTestId('video-timing').innerText()
    state.graphs = await page.evaluate(
      () => window.__dinksterTest.app.activeTab().store.doc.graphs,
    )
    assert.ok(
      bounds &&
        bounds.x >= 0 &&
        bounds.y >= 0 &&
        bounds.x + bounds.width <= width &&
        bounds.y + bounds.height <= height,
      'Preview controls must fit in the viewport',
    )
    assert.deepEqual(state.graphs, document.graphs)
    assert.deepEqual(result.uploads, [], 'Preview must not repeat asset upload')
    state.completed = true
    await page.screenshot({
      path: join(artifacts, `${surface}-preview-${width}.png`),
    })
  }
  assert.deepEqual(result.pageErrors, [])
  result.completed = true
} catch (error) {
  result.failure = String(error)
  try {
    await page.screenshot({
      path: join(artifacts, `${surface}-preview-failed.png`),
      timeout: 5000,
    })
  } catch {}
  throw error
} finally {
  await writeFile(
    join(artifacts, 'preview-result.json'),
    JSON.stringify(result, null, 2),
  )
  await browser.close()
}
