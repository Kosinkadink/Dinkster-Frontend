import { chromium, expect } from '../packages/e2e/node_modules/@playwright/test/index.mjs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const [url, destination, widthText = '1440', delayText = '1000', reducedMotion = 'no-preference'] = process.argv.slice(2)
if (!url || !destination || !['no-preference', 'reduce'].includes(reducedMotion)) throw new Error('Usage: node scripts/capture-administration-loading.mjs <site-url> <new-output-directory> [width] [response-delay-ms] [no-preference|reduce]')
for (const key of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DINKSTER_HOME', 'XDG_DATA_HOME', 'TMPDIR']) {
  if (!process.env[key]) throw new Error(`${key} must name a lane-local directory`)
}
if (process.env.CUDA_VISIBLE_DEVICES !== '' || process.env.DINKSTER_ACCELERATOR !== 'cpu') throw new Error('Capture requires CPU-only isolation')
const width = Number(widthText)
const delay = Number(delayText)
if (!Number.isInteger(width) || width < 1 || !Number.isFinite(delay) || delay < 0) throw new Error('Invalid width or delay')
const root = fileURLToPath(new URL('../', import.meta.url))
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const out = resolve(destination)
mkdirSync(out)
const result = {
  head: git('rev-parse', 'HEAD'), trackedPorcelain: git('status', '--porcelain'),
  scriptSha256: createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex'),
  url, width, delay, reducedMotion,
  substitutions: 'Real built QA administration with controlled request responses. No identity authorization, live backend or CSS override claim.',
  cases: [],
}
const account = { id: 'alice', kind: 'user', name: 'Alice', email: 'alice@example.test', admin: false, real_partner_access: true, daily_limit_mode: 'default', daily_limit_usd: null }
const values = {
  accounts: [account],
  invitations: [{ email: 'guest@example.test', real_partner_access: false }],
  settings: { default_daily_limit_usd: '3.25', daily_total_limit_usd: '81.50', monthly_total_limit_usd: null },
  history: [{ id: 'change', at: '2026-11-30T12:00:00Z', who: 'Alice', what: 'qa.settings_updated', target: 'limits', old: { daily_total_limit_usd: '70.25' }, new: { daily_total_limit_usd: '81.50' } }],
}
const browser = await chromium.launch({ args: ['--disable-gpu'] })
try {
  for (const [section, state] of [
    ['accounts', 'ready'], ['accounts', 'empty'], ['invitations', 'ready'],
    ['invitations', 'empty'], ['settings', 'ready'], ['history', 'ready'],
    ['history', 'empty'], ['settings', 'failure'], ['history', 'denied'],
  ]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion, recordVideo: { dir: out }, timezoneId: 'America/Los_Angeles' })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    let answer = state
    let release
    let gate
    await page.route('**/admin/api/**', async (route) => {
      if (gate) await gate
      if (delay) await new Promise((done) => setTimeout(done, delay))
      const status = answer === 'failure' ? 503 : answer === 'denied' ? 403 : 200
      await route.fulfill({ status, json: status !== 200 ? {} : answer === 'empty' ? [] : values[section] })
    })
    await page.route('**/admin-fixture?*', (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>QA administration</title><link rel="stylesheet" href="/assets/style.css"></head><body class="dinkster-root" data-density="site" data-theme="dark"><div id="root"></div><script type="module">
      import { adminView } from '/admin.js';
      window.frames = []; window.loadingFrames = 0; window.stopFrames = false;
      function frame() { const answer = document.querySelector('.dinkster-page-load-answer'); if (answer) window.frames.push(answer.textContent); if (document.querySelector('.dinkster-page-load-loading')) window.loadingFrames++; if (!window.stopFrames) requestAnimationFrame(frame); } requestAnimationFrame(frame);
      window.dispose = adminView({root:document.getElementById('root'), request:async(path,method,body) => { const response = await fetch(path,{method:method ?? 'GET',body:body === undefined ? undefined : JSON.stringify(body)}); if (!response.ok) throw Object.assign(new Error('Unavailable'),{status:response.status}); return response.json(); }});
    </script></body></html>` }))
    await page.goto(new URL(`/admin-fixture?view=${section}`, url).href)
    const name = `${section}-${state}`
    if (delay) {
      await expect(page.getByText('Loading administration...', { exact: true })).toBeVisible()
      await expect(page.locator('.dinkster-page-load-answer')).toHaveCount(0)
      await page.screenshot({ path: `${out}/${name}-loading.png` })
    }
    if (state === 'failure' || state === 'denied') {
      await expect(page.getByRole('alert')).toContainText(state === 'denied' ? 'You do not have access to administration' : 'Could not load administration')
      await expect(page.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(state === 'denied' ? 0 : 1)
    } else {
      await expect(page.locator('.dinkster-page-load-answer')).toBeVisible()
      if (state === 'empty') await expect(page.getByText(section === 'accounts' ? 'No accounts found.' : section === 'invitations' ? 'No invitations yet.' : 'No changes yet.')).toBeVisible()
      else if (section === 'settings') {
        await expect(page.getByRole('textbox', { name: 'QA-wide daily total (USD)' })).toHaveValue('81.50')
        await expect(page.getByRole('textbox', { name: 'QA-wide daily total (USD)' })).toBeEnabled()
      } else await expect(page.getByText(section === 'invitations' ? 'guest@example.test' : 'Alice', { exact: true })).toBeVisible()
      await page.locator('.dinkster-page-load-answer').evaluate(async (node) => { await Promise.all(node.getAnimations().map((animation) => animation.finished)) })
      if (reducedMotion === 'reduce') expect(await page.locator('.dinkster-page-load-answer').evaluate((node) => getComputedStyle(node).animationName)).toBe('none')
    }
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: `${out}/${name}-answer.png` })
    await page.waitForTimeout(350)
    const frames = await page.evaluate(() => { window.stopFrames = true; return { answers: window.frames, loading: window.loadingFrames } })
    if (state !== 'failure' && state !== 'denied') {
      expect(frames.answers.length).toBeGreaterThan(0)
      expect([...new Set(frames.answers)]).toHaveLength(1)
    } else expect(frames.answers).toHaveLength(0)
    if (!delay) expect(frames.loading).toBe(0)
    if (section === 'accounts' && state === 'ready') {
      const input = await page.getByRole('searchbox', { name: 'Search accounts' }).elementHandle()
      await page.getByRole('searchbox', { name: 'Search accounts' }).fill('Bob')
      gate = new Promise((done) => { release = done })
      await page.getByRole('button', { name: 'Search', exact: true }).click()
      await expect(page.locator('.dinkster-page-load')).toHaveAttribute('aria-busy', 'true')
      await page.waitForTimeout(250)
      await expect(page.getByText('Alice', { exact: true })).toBeVisible()
      expect(await input.evaluate((node) => node === document.querySelector('input[type="search"]'))).toBe(true)
      await page.screenshot({ path: `${out}/accounts-refresh-retained.png` })
      answer = 'empty'
      release()
      await expect(page.getByText('No accounts found.')).toBeVisible()
      expect(await input.evaluate((node) => node === document.querySelector('input[type="search"]'))).toBe(true)
    }
    if (state === 'failure') {
      answer = 'ready'
      await page.getByRole('button', { name: 'Try again', exact: true }).click()
      if (delay) await expect(page.getByText('Loading administration...', { exact: true })).toBeVisible()
      await expect(page.getByRole('textbox', { name: 'QA-wide daily total (USD)' })).toHaveValue('81.50')
    }
    await page.locator('.dinkster-page-load-answer').evaluateAll(async (nodes) => {
      await Promise.all(nodes.flatMap((node) => node.getAnimations().map((animation) => animation.finished)))
    })
    await page.waitForTimeout(500)
    expect(errors).toEqual([])
    const video = page.video()
    await context.close()
    result.cases.push({ section, state, frames, recording: await video.path() })
    writeFileSync(`${out}/results.json`, JSON.stringify(result, null, 2))
    console.log(`${name}: PASS`)
  }
} finally {
  await browser.close()
}
