import { createServer } from 'node:http'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { chromium } from '../packages/e2e/node_modules/@playwright/test/index.mjs'

for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) {
  if (!process.env[key]) throw new Error(`${key} must name lane-local state`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('Capture requires CPU-only isolation')
const dist = resolve('packages/site/dist')
const identity = process.env.DINKSTER_IDENTITY_SOURCE
if (!identity) throw new Error('DINKSTER_IDENTITY_SOURCE must name the identity bootstrap source directory')
const delay = Number(process.argv[2] ?? 0)
const width = Number(process.argv[3] ?? 1280)
if (!Number.isFinite(delay) || delay < 0 || !Number.isInteger(width) || width < 1) throw new Error('Invalid resource delay or width')
if (!process.argv[4]) throw new Error('Usage: node scripts/capture-shell-first-paint.mjs <resource-delay-ms> <width> <new-output-directory>')
const out = resolve(process.argv[4])
await mkdir(out)
const requests = []
const model = {
  screen: { id: 'account.profile', layout: 'account', nav: 'profile', blocks: [{ t: 'h1', text: 'Profile' }, { t: 'facts', items: [{ label: 'Username', value: 'alice' }] }, { t: 'field', id: 'display-name', label: 'Display name', value: 'Alice' }] },
  state: { flags: {}, flash: null }, navigation: [{ id: 'profile', text: 'Profile', go: 'account.profile', href: '/account' }, { id: 'api-keys', text: 'API keys', go: 'account.api-keys', href: '/account/keys' }], username: 'Alice', email: 'alice@example.test', signOut: { text: 'Sign out', role: 'remove', press: 'aside' },
}
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname
  requests.push(path)
  try {
    let data, type = 'text/javascript'
    if (path === '/admin' || path === '/account') {
      data = await readFile(`${dist}/${path === '/admin' ? 'admin' : 'account'}.html`)
      type = 'text/html'
    } else if (path === '/admin.js') data = await readFile(`${identity}/admin.js`)
    else if (path.startsWith('/admin/api/')) { data = '[]'; type = 'application/json' }
    else if (path === '/account.js') data = `import {accountView} from '/site/account-view.js'; const model=${JSON.stringify(model)}; const view=accountView({root:document.getElementById('account-root'),config:{providers:[]},onNavigate:id=>{model.screen.id=id;model.screen.blocks[0].text='API keys';view.render(model)},onAction:async()=>{},onChange:()=>{}});view.render(model);`
    else if (path.startsWith('/site/')) {
      const file = resolve(dist, path.slice(6))
      if (!file.startsWith(dist + '/')) throw new Error('Invalid path')
      data = await readFile(file)
      if (delay && /\.(woff2|svg)$/.test(file)) await new Promise((done) => setTimeout(done, delay))
      type = { '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.js': 'text/javascript' }[extname(file)] ?? 'application/octet-stream'
    } else { response.writeHead(404); response.end(); return }
    response.writeHead(200, { 'Content-Type': type, 'Cache-Control': path.startsWith('/site/') ? 'public,max-age=3600' : 'no-store' })
    response.end(data)
  } catch { response.writeHead(500); response.end() }
})
await new Promise((done) => server.listen(15876, '0.0.0.0', done))
const browser = await chromium.launch({ args: ['--disable-gpu'] })
const results = []
try {
  for (const surface of ['admin', 'account']) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce', recordVideo: { dir: out } })
    await context.addInitScript(() => {
      window.shellFrames = []
      const frame = () => {
        const heading = document.querySelector('main h1')
        if (heading && getComputedStyle(document.querySelector('.dinkster-shell')).opacity !== '0' && window.shellFrames.length < 90) {
          const images = [...document.querySelectorAll('.dinkster-brand img')]
          const notices = [...document.querySelectorAll('[role="note"]')]
          window.shellFrames.push({ time: performance.now(), font: document.fonts.check('14px "Noto Sans"'), brand: Boolean(document.querySelector('.dinkster-brand .dinkster-wordmark svg')), fonts: [...document.fonts].filter((face) => face.family.includes('Noto')).map((face) => [face.family, face.status]), images: images.map((image) => ({ complete: image.complete, width: image.naturalWidth })), heading: heading.textContent, notices: notices.map((node) => ({ text: node.textContent, height: node.getBoundingClientRect().height })) })
        }
        if (window.shellFrames.length < 90) requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
    const page = await context.newPage()
    const url = `http://127.0.0.1:15876/${surface}`
    for (const visit of ['first', 'later', 'reload', 'section']) {
      const before = requests.length
      let navigations = 0
      const navigated = () => { navigations++ }
      page.on('framenavigated', navigated)
      if (visit === 'reload') await page.reload()
      else if (visit === 'section') {
        await page.evaluate(() => { window.shellFrames = [] })
        if (width < 700) await page.getByRole('button', { name: 'Toggle navigation' }).click()
        await page.getByRole('link', { name: surface === 'admin' ? 'Invitations' : 'API keys', exact: true }).click()
      } else {
        if (visit === 'later') await page.goto('about:blank')
        await page.goto(url)
      }
      await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' })
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.dinkster-shell')).opacity !== '0')
      await page.screenshot({ path: `${out}/${surface}-${visit}-first.png` })
      await page.waitForTimeout(500)
      await page.screenshot({ path: `${out}/${surface}-${visit}-settled.png` })
      page.off('framenavigated', navigated)
      const frames = await page.evaluate(() => window.shellFrames)
      results.push({ surface, visit, navigations, requests: requests.slice(before), frames })
    }
    await context.close()
  }
  await writeFile(`${out}/results.json`, JSON.stringify({ resourceDelay: delay, substitutions: 'Actual generated HTML and assets, real admin identity bootstrap with controlled JSON reads; real account renderer with controlled model/bootstrap. Browser HTTP cache enabled, no browser routing or CSS override. Font/logo resource delay is explicit. Not authenticated deployed QA.', results }, null, 2))
  for (const row of results) console.log(row.surface, row.visit, 'navigations', row.navigations, 'first', JSON.stringify(row.frames[0]), 'network-assets', row.requests.filter((path) => path.startsWith('/site/')).length)
} finally {
  await browser.close()
  await new Promise((done) => server.close(done))
}
