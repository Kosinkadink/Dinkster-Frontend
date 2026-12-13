import {
  chromium,
  expect,
} from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, extname } from 'node:path'
import { execFileSync } from 'node:child_process'

const [build, output, selection, platform] = process.argv.slice(2)
const before = process.env.DINKSTER_CAPTURE_BEFORE === '1'
const dismissOnly = selection === 'listing-dismiss'
const listingOnly = selection === 'listing' || dismissOnly
if (!build || !output)
  throw new Error(
    'Usage: node scripts/capture-folder-capability.mjs <built-app-directory> <new-output-directory> [home|setup|project|move|development|listing|listing-dismiss] [windows]',
  )
for (const key of [
  'HOME',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'DINKSTER_HOME',
  'XDG_DATA_HOME',
  'TMPDIR',
]) {
  if (!process.env[key]) throw new Error(`${key} must name lane-local state`)
}
if (
  process.env.CUDA_VISIBLE_DEVICES !== '' ||
  process.env.DINKSTER_ACCELERATOR !== 'cpu'
)
  throw new Error('CPU isolation required')
const dist = resolve(build)
const out = resolve(output)
mkdirSync(out)
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname
  const file = resolve(dist, `.${path === '/' ? '/index.html' : path}`)
  try {
    if (!file.startsWith(`${dist}/`)) throw new Error('Invalid path')
    const types = {
      '.html': 'text/html',
      '.js': 'text/javascript',
      '.css': 'text/css',
      '.woff2': 'font/woff2',
      '.svg': 'image/svg+xml',
    }
    response.writeHead(200, {
      'Content-Type': types[extname(file)] ?? 'application/octet-stream',
    })
    response.end(readFileSync(file))
  } catch {
    response.writeHead(404)
    response.end()
  }
})
await new Promise((done) => server.listen(0, '0.0.0.0', done))
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (const target of selection === 'home'
    ? ['setup', 'project', 'move', 'development']
    : [listingOnly ? 'storage' : (selection ?? 'storage')]) {
    for (const [width, delay] of before || dismissOnly
      ? [[1440, 1000]]
      : [
          [1440, 0],
          [1440, 1000],
          [listingOnly ? 390 : 700, 1000],
        ]) {
      for (const state of before
        ? ['available']
        : dismissOnly
          ? [
              'opening-cancel',
              'opening-close',
              'navigation-cancel',
              'navigation-close',
            ]
          : listingOnly
            ? ['available', 'empty', 'failure']
            : ['available', 'unavailable', 'failure', 'refusal']) {
        const name = `${target !== 'storage' ? `${target}-` : ''}${width}-${delay}-${state}`
        const context = await browser.newContext({
          viewport: { width, height: 1000 },
          colorScheme: 'dark',
          recordVideo: { dir: out },
        })
        const page = await context.newPage()
        const errors = []
        let retry = false
        let releaseBefore
        let releaseListing
        let navigation = false
        page.on('pageerror', (error) => errors.push(error.message))
        if (platform === 'windows')
          await page.addInitScript(() => {
            window.dinksterDesktop = {
              locale: async () => 'en',
              info: async () => ({}),
              windowContext: async () => ({ id: 'primary', kind: 'primary' }),
              windowLayout: async () => ({ windows: [] }),
              fileCapabilities: async () => ({ nativeFolderChoice: false }),
              wslStatus: async () => ({
                available: false,
                ready: false,
                detail: 'WSL2 is not installed.',
                distribution: 'private-dinkster',
              }),
              prepareWsl: async () => {},
              wslProjectRoot: async () => '',
              wslJob: async () => {},
              cancelWslJob: async () => {},
            }
            const toolbar = document.createElement('div')
            toolbar.className = 'dinkster-window-toolbar-host'
            toolbar.dataset.platform = 'win32'
            toolbar.hidden = true
            document.addEventListener(
              'DOMContentLoaded',
              () => document.body.append(toolbar),
              { once: true },
            )
          })
        await page.routeWebSocket('**/api/events*', () => {})
        await page.route('**/*', async (route) => {
          const path = new URL(route.request().url()).pathname
          if (!/^\/(supervisor|api|memory)\//.test(path))
            return route.continue()
          const json = (body, status = 200) =>
            route.fulfill({
              status,
              contentType: 'application/json',
              body: JSON.stringify(body),
            })
          if (path.endsWith('/folders/places')) {
            if (before && !listingOnly)
              await new Promise((done) => {
                releaseBefore = done
              })
            else if (delay && !listingOnly)
              await new Promise((done) => setTimeout(done, delay))
            if (
              !listingOnly &&
              !retry &&
              (state === 'failure' || state === 'refusal')
            )
              return json(
                { message: '/private/folder/detail' },
                state === 'refusal' ? 403 : 503,
              )
            return json({
              places:
                state === 'unavailable'
                  ? []
                  : [
                      {
                        kind: 'home',
                        name: 'Home',
                        path: '/studio',
                        freeBytes: null,
                      },
                    ],
            })
          }
          if (listingOnly && path === '/supervisor/folders') {
            const requested = new URL(route.request().url()).searchParams.get(
              'path',
            )
            const delayed = new Promise((done) => setTimeout(done, delay))
            if (delay || navigation)
              await new Promise((done) => {
                releaseListing = done
              })
            await delayed
            if (!retry && state === 'failure') return json({}, 503)
            return json({
              path: requested || '/studio',
              parent: '/',
              folders:
                state === 'empty' || navigation
                  ? []
                  : [{ name: 'models', path: '/studio/models' }],
            })
          }
          if (target !== 'storage') {
            const root = '/install/studio'
            if (path === '/supervisor/status')
              return json({
                role: 'home',
                state: 'stopped',
                ...(target === 'setup'
                  ? {}
                  : { open: { root, engine: 'main', name: 'Studio' } }),
                projectsFolder: '/projects',
                openFolder: false,
              })
            if (path === '/supervisor/installations')
              return json({
                installations:
                  target === 'setup' ? [] : [{ root, name: 'Studio' }],
              })
            if (path.endsWith('/usage')) return json({ root, projects: 23 })
            if (path.endsWith('/space'))
              return json({
                root,
                space: { allocatedBytes: 3 * 1024 ** 3, store: null },
              })
            if (path.endsWith('/facts'))
              return json({
                root,
                host: { kind: 'local' },
                build: {
                  version: '0.3.7',
                  variant: 'linux-cpu',
                  label: 'CPU only',
                  source: 'development',
                },
                engines: [],
              })
            if (path.endsWith('/history'))
              return json({ current: 2, history: [] })
            if (path.endsWith('/readiness'))
              return json({ sandboxPacks: false, available: true, detail: '' })
            if (path.endsWith('/packs'))
              return json({ available: true, packs: [] })
            if (path === '/supervisor/setup/active')
              return json({ activeJob: null })
            if (path === '/supervisor/setup')
              return json({
                plan: {
                  id: 'plan-1',
                  root,
                  channel: 'stable',
                  variant: 'linux-cpu',
                  buildLabel: 'CPU only',
                  buildReason: 'No graphics card selected',
                  engineRelease: 'release-1',
                  baseId: 'base-1',
                  detectedCards: [],
                  graphicsVendor: null,
                  choices: [
                    {
                      variant: 'linux-cpu',
                      vendor: null,
                      gpus: [],
                      label: 'CPU only',
                      reason: 'Does not use the graphics card.',
                    },
                  ],
                  gpus: [],
                  downloadBytes: 2048,
                  runtimeDownloadBytes: 2048,
                  freeBytes: 9000,
                  refusal: null,
                },
                activeJob: null,
              })
            if (path === '/api/projects')
              return json({ items: [], cursor: null })
          }
          if (path.startsWith('/supervisor/')) return json({}, 404)
          if (path.startsWith('/memory/'))
            return json({
              devices: {},
              queue: {
                queued: 0,
                running: [],
                maxRunningJobs: 1,
                paused: false,
              },
              memoryGovernor: null,
              leases: null,
            })
          if (path === '/api/settings')
            return json({
              features: { templates: { enabled: true } },
              categories: { granted: [], available: [] },
              settings: {},
            })
          if (path === '/api/nodes')
            return json({
              schemaVersion: 1,
              epoch: 1,
              dinkster: { version: 'loading-proof', schemaWire: 2 },
              packs: {},
              nodes: {},
            })
          if (path === '/api/models/settings')
            return json({
              settings: { version: 1, locations: [], downloadLocation: null },
              locations: [],
              revision: 'r1',
              project: 'default',
              changesAllowed: true,
              restartRequired: false,
              pendingRemovals: [],
            })
          if (path === '/api/mounts' || path === '/api/mounts/locations')
            return json({ mounts: [], mountChangesAllowed: true })
          if (path === '/api/models/downloads')
            return json({ instance: 'proof', jobs: [] })
          if (path === '/api/templates') return json({ templates: [] })
          return json({})
        })
        const query =
          target === 'project'
            ? '?newProject='
            : target !== 'storage'
              ? '?installation=%2Finstall%2Fstudio'
              : ''
        await page.goto(`http://127.0.0.1:${server.address().port}/${query}`)
        let panel
        if (target === 'storage') {
          await page
            .getByTestId('storage-sidebar-toggle')
            .evaluate((node) => node.click())
          panel = page.getByTestId('storage-panel')
          await panel.getByRole('button', { name: 'Add', exact: true }).click()
          await page
            .getByRole('menuitem', { name: 'Add a mount', exact: true })
            .click()
        } else {
          panel = page.getByTestId('projects-page')
          if (target === 'move' || target === 'development') {
            await panel
              .getByRole('button', {
                name: 'Installation actions',
                exact: true,
              })
              .click()
            await page
              .getByRole('menuitem', {
                name:
                  target === 'move'
                    ? 'Move to another folder'
                    : 'Use development sources',
                exact: true,
              })
              .click()
          }
          panel =
            target === 'move'
              ? page.getByRole('dialog')
              : panel.locator('.dinkster-projects-detail')
        }
        if (listingOnly) {
          await panel
            .getByRole('button', { name: 'Choose folder', exact: true })
            .click()
          const dialog = page.getByRole('dialog', {
            name: 'Choose folder',
            exact: true,
          })
          await expect(dialog).toBeVisible()
          await page.evaluate(() => document.fonts.ready)
          if (dismissOnly) {
            await expect.poll(() => Boolean(releaseListing)).toBe(true)
            if (state.startsWith('navigation')) {
              releaseListing()
              await expect(
                dialog.getByRole('button', { name: 'models', exact: true }),
              ).toBeVisible()
              navigation = true
              releaseListing = undefined
              await dialog
                .getByRole('button', { name: 'models', exact: true })
                .click()
              await expect.poll(() => Boolean(releaseListing)).toBe(true)
            } else
              await expect(dialog.getByRole('status')).toContainText('Loading')
            await expect(
              dialog.getByRole('button', { name: 'Cancel', exact: true }),
            ).toBeEnabled()
            await expect(
              dialog.getByRole('button', { name: 'Close', exact: true }),
            ).toBeVisible()
            await expect(
              dialog.getByRole('button', { name: 'Close', exact: true }),
            ).toBeEnabled()
            await page.screenshot({
              path: `${out}/${name}-dismissible.png`,
              fullPage: true,
            })
            await dialog
              .getByRole('button', {
                name: state.endsWith('cancel') ? 'Cancel' : 'Close',
                exact: true,
              })
              .click()
            await expect(dialog).toHaveCount(0)
            releaseListing()
            await page.waitForTimeout(1100)
            await expect(page.getByRole('dialog')).toHaveCount(0)
            await expect(
              panel.getByRole('textbox', { name: 'Folder', exact: true }),
            ).toHaveValue('')
            expect(errors).toEqual([])
            await context.close()
            await page.video().saveAs(`${out}/${name}.webm`)
            results.push({ name, errors, dismissed: true })
            continue
          }
          if (delay) {
            await expect.poll(() => Boolean(releaseListing)).toBe(true)
            if (before) {
              await page.waitForTimeout(500)
              await expect(dialog.getByRole('status')).toHaveCount(0)
            } else
              await expect(dialog.getByRole('status')).toContainText('Loading')
            await expect(dialog).not.toContainText('No folders here.')
            await page.screenshot({
              path: `${out}/${name}-loading.png`,
              fullPage: true,
            })
            releaseListing()
          }
          const path = dialog.getByRole('textbox', {
            name: 'Folder path',
            exact: true,
          })
          if (state === 'failure') {
            await expect(dialog.getByRole('alert')).toContainText(
              'Cannot open this folder.',
            )
          } else if (state === 'empty') {
            await expect(dialog).toContainText('No folders here.')
          } else
            await expect(
              dialog.getByRole('button', { name: 'models', exact: true }),
            ).toBeVisible()
          await expect(dialog.getByRole('status')).toHaveCount(0)
          await page.waitForTimeout(250)
          await page.screenshot({
            path: `${out}/${name}-answer.png`,
            fullPage: true,
          })
          await page.waitForTimeout(1000)
          if (state === 'failure' || state === 'available') {
            retry = true
            navigation = true
            releaseListing = undefined
            await path.fill('/studio/models')
            await path.press('Enter')
            await expect.poll(() => Boolean(releaseListing)).toBe(true)
            if (state === 'available')
              await expect(
                dialog.getByRole('button', { name: 'models', exact: true }),
              ).toBeVisible()
            await expect(dialog.getByRole('status')).toHaveCount(0)
            await page.screenshot({
              path: `${out}/${name}-navigation.png`,
              fullPage: true,
            })
            releaseListing()
            await expect(dialog).toContainText('No folders here.')
            await expect(dialog.getByRole('alert')).toHaveCount(0)
            await expect(path).toHaveValue('/studio/models')
            await page.screenshot({
              path: `${out}/${name}-recovered.png`,
              fullPage: true,
            })
            await page.waitForTimeout(1000)
          }
          expect(errors).toEqual([])
          await context.close()
          await page.video().saveAs(`${out}/${name}.webm`)
          results.push({ name, errors, listing: true })
          continue
        }
        const inputs =
          target === 'setup'
            ? panel.getByRole('textbox', { name: 'Install to', exact: true })
            : panel.locator('input:visible')
        const folderAction =
          target === 'project'
            ? 'Change'
            : target === 'setup'
              ? 'Choose another folder'
              : 'Choose folder'
        if (before) {
          await expect(inputs.first()).toBeVisible()
          await expect.poll(() => Boolean(releaseBefore)).toBe(true)
          await page.evaluate(() => document.fonts.ready)
          await page.waitForTimeout(500)
          await expect(
            panel.getByRole('button', { name: folderAction, exact: true }),
          ).toHaveCount(0)
          await page.screenshot({
            path: `${out}/${name}-pending.png`,
            fullPage: true,
          })
          releaseBefore()
          await expect(
            panel.getByRole('button', { name: folderAction, exact: true }),
          ).toBeVisible()
          await page.evaluate(() => document.fonts.ready)
          await page.screenshot({
            path: `${out}/${name}-answer.png`,
            fullPage: true,
          })
          expect(errors).toEqual([])
          await context.close()
          await page.video().saveAs(`${out}/${name}.webm`)
          results.push({ name, errors, prematureControls: true })
          continue
        }
        if (platform === 'windows') {
          await page.getByTestId('setup-form').waitFor()
          await page.evaluate(() => {
            document.querySelector(
              '.dinkster-window-toolbar-host',
            ).dataset.platform = 'win32'
          })
          await expect(
            panel.getByRole('radiogroup', { name: 'Engine host' }),
          ).toBeVisible()
        }
        if (delay) {
          await expect(
            panel.getByText('Loading folder choice', { exact: true }),
          ).toBeVisible()
          await expect(inputs).toHaveCount(0)
          if (target === 'setup')
            await expect(panel.locator('dt')).toHaveCount(0)
          await page.screenshot({
            path: `${out}/${name}-loading.png`,
            fullPage: true,
          })
        }
        if (state === 'failure' || state === 'refusal') {
          await expect(panel.getByRole('alert')).toContainText(
            state === 'refusal'
              ? 'You do not have access'
              : 'Could not load folder choice',
          )
          await expect(inputs).toHaveCount(0)
          await expect(panel).not.toContainText('/private/folder/detail')
        } else {
          await expect(inputs.first()).toBeVisible()
          await expect(
            panel.getByRole('button', { name: folderAction, exact: true }),
          ).toHaveCount(state === 'available' ? 1 : 0)
        }
        await page.evaluate(() => document.fonts.ready)
        await page.waitForTimeout(500)
        await page.screenshot({
          path: `${out}/${name}-answer.png`,
          fullPage: true,
        })
        if (state === 'failure') {
          retry = true
          await panel
            .getByRole('button', { name: 'Try again', exact: true })
            .click()
          await expect(
            panel.getByRole('button', { name: folderAction, exact: true }),
          ).toBeVisible()
          await page.waitForTimeout(500)
          await page.screenshot({
            path: `${out}/${name}-recovered.png`,
            fullPage: true,
          })
        } else if (state === 'refusal')
          await expect(
            panel.getByRole('button', { name: 'Try again', exact: true }),
          ).toHaveCount(0)
        expect(errors).toEqual([])
        await context.close()
        await page.video().saveAs(`${out}/${name}.webm`)
        results.push({ name, errors })
      }
    }
  }
} finally {
  await browser.close()
  await new Promise((done) => server.close(done))
}
writeFileSync(
  `${out}/results.json`,
  JSON.stringify(
    {
      head: execFileSync('git', ['rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).trim(),
      ...(before
        ? { originalCallers: '9892c6b133bc205532538ab4f7df94ea4d78ca15' }
        : {}),
      substitution: `Built App ${selection ? 'home shell' : 'storage dock'}, controlled HTTP${platform === 'windows' ? ' and simulated Windows bridge/chrome capability marker' : ''}, no native host or engine`,
      cases: results,
    },
    null,
    2,
  ),
)
console.log(results)
