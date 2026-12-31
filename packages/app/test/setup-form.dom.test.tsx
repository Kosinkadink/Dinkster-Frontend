// @vitest-environment happy-dom

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render } from 'solid-js/web'
import { afterEach, expect, it, vi } from 'vitest'
import { ProductCanvasHint } from '@dinkster/ui'
import { setLocale } from '@dinkster/core'
import '../src/locale.js'
import english from '../src/locales/en.json'
import chinese from '../src/locales/zh.json'
import { SetupForm } from '../src/SetupForm.js'
import { EditorFirstRunSetup } from '../src/EditorFirstRunSetup.js'
import { processSource } from '../src/projects-page/ProjectsPage.js'
import { InstallationsView } from '../src/projects-page/InstallationsPage.js'
import type { SetupJob, SetupPlan } from '../src/setup-job.js'
import type { WslJob } from '../src/desktop-bridge.js'
import { WslModelCopy } from '../src/wsl-job.js'

const plan: SetupPlan = {
  id: 'plan-1', root: '/install/nightly', channel: 'nightly', variant: 'linux-nvidia',
  buildLabel: 'NVIDIA graphics card build', buildReason: 'Supported graphics card',
  engineRelease: 'release-1', baseId: 'base-1', detectedCards: [], graphicsVendor: 'nvidia', choices: [
    { variant: 'linux-nvidia', vendor: 'nvidia', gpus: ['0'], label: 'NVIDIA graphics', reason: 'Needs NVIDIA driver 580 or newer.' },
    { variant: 'linux-cpu', vendor: null, gpus: [], label: 'CPU only', reason: 'Does not use the graphics card and is much slower.' },
  ], gpus: ['0'],
  downloadBytes: null, runtimeDownloadBytes: 2048, freeBytes: 9000, refusal: null,
}
const job: SetupJob = { id: 'job-1', root: plan.root, channel: plan.channel, variant: plan.variant!,
  state: 'running', progress: null, error: null, installation: null }
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const button = (label: string) => [...document.querySelectorAll('button')].find((node) => node.textContent === label)!
let dispose: (() => void) | undefined
afterEach(() => { dispose?.(); document.body.replaceChildren(); vi.unstubAllGlobals(); vi.useRealTimers(); setLocale('en') })

it.each(['browser', 'linux', 'darwin', 'win32'])('offers WSL only through capable Windows Desktop, not %s alone', async (platform) => {
  vi.useFakeTimers()
  const toolbar = document.createElement('div')
  toolbar.className = 'dinkster-window-toolbar-host'
  toolbar.dataset['platform'] = platform
  document.body.append(toolbar)
  if (platform !== 'browser') vi.stubGlobal('dinksterDesktop', {
    locale: async () => 'en', info: async () => ({}), wslStatus: async () => ({ available: false }),
    ...(platform === 'win32' ? {} : { prepareWsl: async () => {}, wslProjectRoot: async () => '', wslJob: async () => {}, cancelWslJob: async () => {} }),
  })
  vi.stubGlobal('fetch', async (url: string) => answer(url.endsWith('/folders/places') ? { places: [] } : { plan, activeJob: null }))
  dispose = render(() => <SetupForm surface="projects" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('[role="radiogroup"][aria-label="Engine host"]')).toBeNull()
  expect(button('Set up').disabled).toBe(false)
})

it('prepares WSL with cancel and starts only the plan for its native-owned folder, retaining the Windows choice', async () => {
  vi.useFakeTimers()
  const toolbar = document.createElement('div')
  toolbar.className = 'dinkster-window-toolbar-host'
  toolbar.dataset['platform'] = 'win32'
  document.body.append(toolbar)
  const root = '\\\\wsl.localhost\\private-dinkster\\home\\dinkster\\projects\\unique-installation'
  let status = { available: false, ready: false, distribution: 'private-dinkster', detail: 'Run wsl --install, then restart Windows.' }
  let statusReadFailed = true
  let nativeJob: WslJob = { id: 'native-preparation', operation: 'prepare', state: 'running', progress: { stage: 'downloading-distribution', completed: 1024, total: 4096 } }
  let releaseRoot: ((value: string) => void) | undefined
  const native = {
    locale: async () => 'en', info: async () => ({}),
    wslStatus: async () => { if (statusReadFailed) throw new Error('private native diagnostic'); return status },
    wslProjectRoot: () => new Promise<string>((resolve) => { releaseRoot = resolve }),
    prepareWsl: async () => nativeJob,
    wslJob: async () => nativeJob,
    cancelWslJob: async () => { nativeJob = { ...nativeJob, state: 'cancelled' }; return nativeJob },
  }
  vi.stubGlobal('dinksterDesktop', native)
  const started: unknown[] = []
  const roots: (string | null)[] = []
  let restored: SetupJob | null = null
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url.includes('/supervisor/folders')) return answer({ places: [] })
    if (init?.method === 'POST') { started.push(JSON.parse(String(init.body))); return answer({ ...job, root }, 202) }
    const requested = new URL(url, location.href).searchParams.get('root')
    roots.push(requested)
    return answer({ plan: { ...plan, root: requested ?? plan.root, id: requested === root ? 'wsl-plan' : 'windows-plan' }, activeJob: restored })
  })
  dispose = render(() => <SetupForm surface="projects" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  const choose = (value: string) => document.querySelector<HTMLInputElement>(`[role="radiogroup"] input[value="${value}"]`)!.click()
  choose('wsl')
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('Could not read the WSL2 status')
  expect(document.body.textContent).not.toContain('private native diagnostic')
  expect(document.body.textContent).not.toContain('A WSL2 operation may have started.')
  expect(button('Set up')).toBeUndefined()
  statusReadFailed = false
  button('Retry').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(document.body.textContent).toContain(status.detail)
  expect(button('Set up')).toBeUndefined()
  expect(document.querySelector('[aria-label="Install to"]')).toBeNull()
  status = { ...status, available: true }
  button('Check again').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(document.body.textContent).toContain("WSL2 is available. Dinkster's own private Linux environment there is not prepared yet.")
  expect(document.body.textContent).not.toContain('WSL2 is ready.')
  button('Prepare Linux environment').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(document.body.textContent).toContain('Downloading Linux environment')
  expect(button('Set up')).toBeUndefined()
  expect(document.querySelector('[role="radiogroup"][aria-label="Engine host"]')).toBeNull()
  expect(document.querySelector('.setup-form .dinkster-field')?.textContent).toBe('Engine hostWSL2')
  button('Cancel').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(document.body.textContent).toContain('Cancelled')
  nativeJob = { ...nativeJob, id: 'second-preparation', state: 'running' }
  button('Prepare Linux environment').click()
  await vi.advanceTimersByTimeAsync(0)
  status = { ...status, ready: true }
  nativeJob = { ...nativeJob, state: 'completed' }
  await vi.advanceTimersByTimeAsync(750)
  expect(button('Set up')).toBeUndefined()
  expect(roots).not.toContain(root)
  releaseRoot!(root)
  await vi.advanceTimersByTimeAsync(0)
  expect(document.body.textContent).toContain('WSL2 is ready. Dinkster keeps its own private Linux environment there.')
  expect(document.body.textContent).not.toContain('WSL2 is available.')
  expect(document.querySelector<HTMLInputElement>('input[aria-label="Install to"]')).toBeNull()
  expect(document.querySelector('.setup-facts .dinkster-path .dinkster-visually-hidden')?.textContent).toBe(root)
  expect(button('Choose another folder')).toBeUndefined()
  expect(button('Set up').disabled).toBe(false)
  choose('windows')
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector<HTMLInputElement>('[aria-label="Install to"]')!.value).toBe(plan.root)
  choose('wsl')
  await vi.advanceTimersByTimeAsync(0)
  expect(button('Set up')).toBeUndefined()
  releaseRoot!(root)
  await vi.advanceTimersByTimeAsync(0)
  const startButton = button('Set up')
  startButton.click()
  startButton.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(started).toEqual([{ planId: 'wsl-plan' }])
  expect(roots).toContain(plan.root)
  dispose()
  restored = { ...job, root, variant: 'linux-cpu' }
  document.body.append(toolbar)
  dispose = render(() => <SetupForm surface="editor" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('[role="radiogroup"][aria-label="Engine host"]')).toBeNull()
  expect(document.querySelector('.setup-form .dinkster-field')?.textContent).toBe('Engine hostWSL2')
  expect(document.querySelector<HTMLInputElement>('input[aria-label="Install to"]')).toBeNull()
  expect(document.querySelector('.setup-facts .dinkster-path .dinkster-visually-hidden')?.textContent).toBe(root)
  expect(button('Cancel').disabled).toBe(false)
  expect(started).toEqual([{ planId: 'wsl-plan' }])
})

it('keeps a cancelled model picker idle and observes copy progress, read recovery and cancellation without restarting it', async () => {
  vi.useFakeTimers()
  let copy: WslJob | undefined
  let lost = false
  let starts = 0
  const native = {
    copyWslModels: async () => { starts++; return copy },
    wslJob: async () => { if (lost) throw new Error('private native diagnostic'); return copy! },
    cancelWslJob: async () => ({ ...copy!, state: 'cancelling' as const }),
  }
  dispose = render(() => <WslModelCopy bridge={native} disabled={false} />, document.body)
  button('Copy Windows model folder').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('[role="progressbar"]')).toBeNull()
  expect(document.body.textContent).not.toContain('A WSL2 operation may have started. Its outcome is not known.')
  expect(button('Copy Windows model folder').disabled).toBe(false)
  copy = { id: 'copy-job', operation: 'copy-models', state: 'running', progress: { stage: 'copying-models', completed: 3072, total: 8192 } }
  button('Copy Windows model folder').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(document.body.textContent).toContain('Copying models')
  expect(document.body.textContent).toContain('3 KB / 8 KB')
  lost = true
  await vi.advanceTimersByTimeAsync(750)
  expect(document.body.textContent).toContain("Could not read the copy's progress")
  expect(document.body.textContent).not.toContain('private native diagnostic')
  lost = false
  button('Retry').click()
  await vi.advanceTimersByTimeAsync(750)
  button('Cancel').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(button('Cancel')).toBeUndefined()
  copy = { ...copy, state: 'cancelled' }
  await vi.advanceTimersByTimeAsync(750)
  expect(document.body.textContent).toContain('Cancelled')
  expect(starts).toBe(2)
})

it.each(['prepare', 'copy-models'] as const)('blocks another %s after its native start reply is lost', async (operation) => {
  vi.useFakeTimers()
  let starts = 0
  let rejectStart: (error: Error) => void = () => {}
  const start = () => {
    starts++
    return new Promise<WslJob>((_, reject) => { rejectStart = reject })
  }
  const native = {
    locale: async () => 'en', info: async () => ({}),
    wslStatus: async () => ({ available: true, ready: starts > 0 }),
    wslProjectRoot: async () => '\\\\wsl.localhost\\private-dinkster\\home\\dinkster\\projects\\install',
    prepareWsl: start, copyWslModels: start,
    wslJob: async (): Promise<WslJob> => { throw new Error('No job ID received') },
    cancelWslJob: async (): Promise<WslJob> => { throw new Error('No job ID received') },
  }
  const mount = () => render(() => operation === 'prepare'
    ? <SetupForm surface="projects" />
    : <InstallationsView source={{ installations: async () => ({ all: [
      { root: '/wsl', name: 'WSL', engine: 'main' }, { root: '/local', name: 'Local', engine: 'main' },
    ], engine: 'stopped' }) }} />, document.body)
  const remount = () => {
    const toolbar = document.querySelector('.dinkster-window-toolbar-host')
    dispose!()
    if (toolbar) document.body.append(toolbar)
    dispose = mount()
  }
  vi.stubGlobal('dinksterDesktop', native)
  const toolbar = document.createElement('div')
  toolbar.className = 'dinkster-window-toolbar-host'
  toolbar.dataset['platform'] = 'win32'
  document.body.append(toolbar)
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(String(input), 'http://localhost')
    if (url.pathname.endsWith('/active')) return answer({ activeJob: null })
    if (url.pathname.endsWith('/history')) return answer({ current: null, history: [] })
    if (url.pathname.endsWith('/usage')) return answer({ projects: 0 })
    if (url.pathname.endsWith('/space')) return answer({ space: { allocatedBytes: 0, store: null } })
    if (url.pathname.endsWith('/facts')) return answer({ host: { kind: url.searchParams.get('root') === '/wsl' ? 'wsl' : 'local' }, build: null })
    if (url.pathname.includes('/folders')) return answer({ places: [] })
    if (url.pathname.endsWith('/setup')) return answer({ plan: { ...plan, root: url.searchParams.get('root') ?? plan.root }, activeJob: null })
    return answer({ sandboxPacks: false, available: true, detail: '', packs: [] })
  })
  dispose = mount()
  await vi.advanceTimersByTimeAsync(0)
  if (operation === 'prepare') {
    document.querySelector<HTMLInputElement>('input[value="wsl"]')!.click()
    await vi.advanceTimersByTimeAsync(0)
  }
  const action = operation === 'prepare' ? 'Prepare Linux environment' : 'Copy Windows model folder'
  button(action).click()
  await vi.advanceTimersByTimeAsync(0)
  if (operation === 'prepare') expect(document.body.textContent).not.toContain('WSL2 is ready.')
  remount()
  await vi.advanceTimersByTimeAsync(0)
  expect(button(action)).toBeUndefined()
  expect(document.body.textContent).toContain('A WSL2 operation may have started. Its outcome is not known.')
  rejectStart(new Error('private native diagnostic'))
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(button('Check again')).toBeUndefined()
  expect(button('Retry')).toBeUndefined()
  expect(document.body.textContent).not.toContain('private native diagnostic')
  if (operation === 'prepare') {
    expect(document.body.textContent).not.toContain('WSL2 is ready.')
    expect(document.body.textContent).not.toContain('WSL2 is available.')
    expect(button('Set up')).toBeUndefined()
  }
  expect(button(action)).toBeUndefined()
  await vi.advanceTimersByTimeAsync(750)
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(button(operation === 'prepare' ? 'Set up' : action)).toBeUndefined()
  expect(document.body.textContent).toContain('A WSL2 operation may have started. Its outcome is not known.')
  if (operation === 'copy-models') {
    document.querySelectorAll<HTMLElement>('[data-project-selection]')[1]!.click()
    await vi.advanceTimersByTimeAsync(0)
    document.querySelectorAll<HTMLElement>('[data-project-selection]')[0]!.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(button(action)).toBeUndefined()
  }
  remount()
  await vi.advanceTimersByTimeAsync(0)
  if (operation === 'prepare') {
    expect(document.querySelector('[role="radiogroup"][aria-label="Engine host"]')).toBeNull()
    expect(document.querySelector('.setup-form .dinkster-field')?.textContent).toBe('Engine hostWSL2')
    expect(button(action)).toBeUndefined()
    expect(button('Set up')).toBeUndefined()
  } else {
    expect(button(action)).toBeUndefined()
  }
  expect(starts).toBe(1)
  if (operation === 'prepare') {
    dispose!()
    document.body.append(toolbar)
    dispose = render(() => <InstallationsView source={{ installations: async () => ({
      all: [{ root: '/wsl', name: 'WSL', engine: 'main' }], engine: 'stopped',
    }) }} />, document.body)
    await vi.advanceTimersByTimeAsync(0)
    expect(button('Copy Windows model folder')).toBeUndefined()
    expect(document.body.textContent).toContain('A WSL2 operation may have started. Its outcome is not known.')
  } else {
    button('Set up').click()
    await vi.advanceTimersByTimeAsync(0)
    expect(document.querySelector('[role="radiogroup"][aria-label="Engine host"]')).toBeNull()
    expect(document.querySelector('.setup-form .dinkster-field')?.textContent).toBe('Engine hostWSL2')
    expect(button('Prepare Linux environment')).toBeUndefined()
    expect(document.querySelector('.setup-actions button')).toBeNull()
    expect(document.body.textContent).toContain('A WSL2 operation may have started. Its outcome is not known.')
  }
  await vi.advanceTimersByTimeAsync(0)
  expect(starts).toBe(1)
})

it.each(['projects', 'editor'] as const)('shows only the reviewed build versions in Details on %s', async (surface) => {
  vi.useFakeTimers()
  let missing = false
  const builds = [
    { variant: 'linux-nvidia', vendor: 'nvidia', label: 'NVIDIA graphics', torch: '2.14.1+cu132', library: { name: 'CUDA', version: '13.2' } },
    { variant: 'linux-amd', vendor: 'amd', label: 'AMD graphics', torch: '2.14.0+rocm10.2.0', library: { name: 'ROCm', version: '10.2.0' } },
    { variant: 'linux-intel', vendor: 'intel', label: 'Intel graphics', torch: '2.14.1+xpu', library: { name: 'Intel oneAPI', version: '2026.1.0' } },
    { variant: 'linux-cpu', vendor: null, label: 'CPU only', torch: '2.14.0+cpu', library: null },
  ] as const
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/folders/places')) return answer({ places: [] })
    const selected = builds.find((build) => build.variant === new URL(url, location.href).searchParams.get('variant')) ?? builds[0]
    return answer({ plan: { ...plan, variant: selected.variant, choices: builds.map((build) => ({ ...build, reason: 'Available build.' })),
      buildLabel: selected.label, graphicsVendor: selected.vendor,
      buildDetails: missing ? null : {
        python: selected.vendor ? '3.13.8' : '3.14.1', pytorch: selected.torch,
        graphicsLibrary: selected.library, dinkster: '0.0.19.dev125',
      },
    }, activeJob: null })
  })
  dispose = render(() => <SetupForm surface={surface} />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  const details = document.querySelector('details')!
  expect(details.open).toBe(false)
  expect(details.querySelector('summary')?.textContent).toBe('Details')
  details.querySelector('summary')!.click()
  expect(details.open).toBe(true)
  const versions = () => [...document.querySelectorAll('[aria-label="Build versions"] .dinkster-fact')]
    .map((row) => [row.querySelector('dt')!.textContent, row.querySelector('dd')!.textContent])
  expect(versions()).toEqual([
    ['Python', '3.13.8'], ['PyTorch', '2.14.1+cu132'], ['CUDA', '13.2'], ['Dinkster', '0.0.19.dev125'],
  ])
  for (const build of builds.slice(1)) {
    button('Change build').click()
    document.querySelector<HTMLElement>(`[role="menuitemradio"][aria-label="${build.label}"]`)!.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(versions()).toEqual([
      ['Python', build.vendor ? '3.13.8' : '3.14.1'], ['PyTorch', build.torch],
      ...(build.library ? [[build.library.name, build.library.version]] : []),
      ['Dinkster', '0.0.19.dev125'],
    ])
    expect(document.querySelector('[aria-label="Build versions"]')?.textContent).not.toContain('Not used')
  }
  button('Change build').click()
  document.querySelector<HTMLElement>('[role="menuitemradio"][aria-label="NVIDIA graphics"]')!.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(versions()).toEqual([
    ['Python', '3.13.8'], ['PyTorch', '2.14.1+cu132'], ['CUDA', '13.2'], ['Dinkster', '0.0.19.dev125'],
  ])
  missing = true
  button('Change build').click()
  document.querySelector<HTMLElement>('[role="menuitemradio"][aria-label="CPU only"]')!.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('details')).toBeNull()
  expect(document.body.textContent).not.toContain('3.14.1')
  expect(button('Set up').disabled).toBe(false)
})

it.each([
  { source: 'kernel', minimum: '6.12', installed: '6.11', requirement: 'Linux kernel 6.12 or newer', update: 'Update Linux' },
  { source: 'kernel', minimum: undefined, installed: '6.11', requirement: 'a newer Linux kernel', update: 'Update Linux' },
  { source: 'module', minimum: undefined, installed: '99.2', requirement: 'a newer AMD driver', update: 'Update or repair the graphics driver' },
  { source: undefined, minimum: '32.0', installed: '31.2', requirement: 'AMD driver 32.0 or newer', update: 'Update or repair the graphics driver' },
] as const)('names the compared version in AMD warnings for $source with minimum $minimum', async ({ source, minimum, installed, requirement, update }) => {
  vi.useFakeTimers()
  const card = { id: '0', name: 'Radeon test board', vendor: 'amd' as const, reason: 'driver-too-old' as const, driver: installed,
    ...(source ? { driverSource: source } : {}), ...(minimum ? { minimumDriver: minimum } : {}) }
  let selected: string | null = null
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/folders/places')) return answer({ places: [] })
    selected = new URL(url, location.href).searchParams.get('variant')
    return answer({ plan: { ...plan, variant: selected, graphicsVendor: selected === 'linux-nvidia' ? 'nvidia' : null,
      buildLabel: selected === 'linux-nvidia' ? 'NVIDIA graphics' : selected ? 'CPU only' : null,
      unusableCards: [card] }, activeJob: null })
  })
  dispose = render(() => <SetupForm surface="projects" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('[role="note"]')?.textContent).toContain(`${card.name}: needs ${requirement}`)
  expect(document.querySelector('[role="note"]')?.textContent).toContain(`${update}, then check again.`)
  if (minimum) expect(document.body.textContent).toContain(`has ${installed}.`)
  else expect(document.body.textContent).not.toContain(installed)
  button('Use CPU only').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('[role="note"]')?.textContent).toContain(`${update} and check again to use the card.`)
  button('Change build').click()
  await vi.advanceTimersByTimeAsync(0)
  button('NVIDIA graphicsNeeds NVIDIA driver 580 or newer.').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(document.body.textContent).toContain(`Not used: ${card.name}. Needs ${requirement}.`)
})

it.each([
  { reason: 'driver-too-old', driver: '1.18.40195', minimum: '26.40.40196', warning: 'Needs Intel driver 26.40.40196 or newer.' },
  { reason: 'driver-too-old', driver: null, minimum: '26.40.40196', warning: 'Needs Intel driver 26.40.40196 or newer.' },
  { reason: 'driver-too-old', driver: '1.18.40195', minimum: undefined, warning: 'Needs a newer Intel driver.' },
  { reason: 'driver-too-old', driver: null, minimum: undefined, warning: 'Needs a newer Intel driver.' },
  { reason: 'detection-tool-failed', driver: null, minimum: '26.40.40196', warning: 'Intel Arc B570: its driver could not be checked.' },
] as const)('shows the Intel driver requirement for $reason with installed version $driver and minimum $minimum', async ({ reason, driver, minimum, warning }) => {
  vi.useFakeTimers()
  let otherGraphicsSelected = false
  vi.stubGlobal('fetch', async (url: string) => url.endsWith('/folders/places') ? answer({ places: [] }) : answer({ plan: {
    ...plan, variant: null, graphicsVendor: null, buildLabel: null, gpus: [],
    choices: [plan.choices![1]!], system: 'linux',
    unusableCards: [{ id: '0', name: 'Intel Arc B570', vendor: 'intel', reason, driver, ...(minimum ? { minimumDriver: minimum } : {}), tool: 'libze_intel_gpu' }],
    ...(otherGraphicsSelected ? { variant: plan.variant, graphicsVendor: plan.graphicsVendor, buildLabel: plan.buildLabel, choices: plan.choices, gpus: plan.gpus } : {}),
  }, activeJob: null }))
  dispose = render(() => <SetupForm surface="editor" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('[role="note"]')?.textContent).toContain(warning)
  expect(document.querySelector('.setup-facts')?.textContent).toContain('Not chosen')
  expect(button('Set up')).toBeUndefined()
  expect(button('Use CPU only').disabled).toBe(false)
  expect(document.body.textContent).not.toContain('1.18.')
  if (!minimum) {
    otherGraphicsSelected = true
    button('Check again').click()
    await vi.advanceTimersByTimeAsync(0)
    expect(document.querySelector('.setup-facts')?.textContent).toContain('Not used: Intel Arc B570. Needs a newer Intel driver.')
    expect(document.body.textContent).not.toContain('1.18.')
  }
})

it.each(['projects', 'editor'] as const)('requires an explicit CPU choice for repairable graphics and redetects repaired cards on %s', async (surface) => {
  vi.useFakeTimers()
  const unusable: SetupPlan['unusableCards'] = [
    { id: '0', name: 'NVIDIA Quadro P400', vendor: 'nvidia', reason: 'driver-too-old', minimumDriver: '580', driver: '535.12' },
    { id: '1', name: 'NVIDIA Quadro P400', vendor: 'nvidia', reason: 'driver-too-old', minimumDriver: '580', driver: '535.12' },
    { id: '0', name: 'Intel Arc A770', vendor: 'intel', reason: 'detection-tool-missing', tool: 'xpu-smi' },
    { id: '0', name: null, vendor: 'amd', reason: 'detection-tool-failed', tool: 'amd-smi' },
    { id: '3', name: 'NVIDIA Quadro P600', vendor: 'nvidia', reason: 'driver-too-old', minimumDriver: '580', driver: null },
    { id: '4', name: 'NVIDIA RTX 5070', vendor: 'nvidia', reason: 'detection-tool-missing', tool: 'nvidia-smi' },
  ]
  const cpu = { variant: 'linux-cpu', vendor: null, gpus: [], label: 'CPU only', reason: 'Does not use the graphics card and is much slower.' }
  const repairable: SetupPlan = { ...plan, variant: null, graphicsVendor: null, buildLabel: null, gpus: [], choices: [cpu],
    unusableCards: unusable, system: 'linux', runtimeDownloadBytes: null }
  let repaired = false
  let selectedPlan: SetupPlan = repairable
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/folders/places')) return answer({ places: [] })
    if (init?.method === 'POST') return answer({ ...job, variant: selectedPlan.variant! }, 202)
    const variant = new URL(url, location.href).searchParams.get('variant')
    selectedPlan = variant === cpu.variant ? { ...repairable, id: 'explicit-cpu', variant: cpu.variant, buildLabel: cpu.label }
      : repaired ? { ...plan, id: 'repaired', graphicsVendor: 'nvidia', system: 'linux',
        detectedCards: [
          { id: '0', vendor: 'nvidia', name: 'NVIDIA Quadro P400', driver: '580.95', computeCapability: '6.1', memoryMiB: 2048 },
          { id: '1', vendor: 'nvidia', name: 'NVIDIA Quadro P400', driver: '580.95', computeCapability: '6.1', memoryMiB: 2048 },
          { id: '0', vendor: 'intel', name: 'Intel Arc A770', driver: null, computeCapability: null, memoryMiB: null },
        ],
        choices: [{ ...plan.choices![0]!, vendor: 'nvidia', gpus: ['0', '1'] }, cpu], gpus: ['0', '1'],
        unusableCards: [unusable[2]!, unusable[3]!, unusable[4]!,
          { id: '4', name: 'NVIDIA GeForce GTX 580', vendor: 'nvidia', reason: 'card-too-old' },
          { id: '2', name: 'Built-in graphics', vendor: 'amd', reason: 'no-published-build' }] }
      : repairable
    return answer({ plan: selectedPlan, activeJob: null })
  })
  vi.stubGlobal('fetch', fetch)
  dispose = render(() => <SetupForm surface={surface} />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('.setup-facts')?.textContent).toContain('Not chosen')
  expect(button('Change build')).toBeUndefined()
  expect(button('Set up')).toBeUndefined()
  const notice = document.querySelector('[role="note"]')!
  expect(notice.textContent).toBe([
    'Update or repair the graphics driver, then check again. Or use CPU only, which is much slower.',
    '2 x NVIDIA Quadro P400: needs NVIDIA driver 580 or newer, has 535.12.',
    'Intel Arc A770: its driver could not be checked.',
    'AMD graphics card: its driver could not be checked.',
    'NVIDIA Quadro P600: needs NVIDIA driver 580 or newer.',
    'NVIDIA RTX 5070: needs the NVIDIA driver.',
  ].join(''))
  expect(document.querySelectorAll('[role="note"]')).toHaveLength(1)
  expect(notice.previousElementSibling).toBe(document.querySelector('.setup-facts'))
  expect(notice.nextElementSibling).toBe(document.querySelector('.setup-actions'))
  button('Use CPU only').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('.setup-facts')?.textContent).toContain('CPU only')
  expect(document.querySelector('[role="note"]')?.textContent).toContain('Dinkster will run on the CPU, which is much slower. Update or repair the graphics driver and check again to use the card.')
  expect(button('Use CPU only')).toBeUndefined()
  expect(button('Set up').disabled).toBe(false)
  repaired = true
  button('Check again').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('.setup-facts')?.textContent).toContain('NVIDIA graphics card build')
  expect(document.querySelector('[role="note"]')).toBeNull()
  expect([...document.querySelectorAll('.setup-facts p')].map((node) => node.textContent)).toEqual([
    '2 x NVIDIA Quadro P400', 'Not used: Intel Arc A770. Its driver could not be checked.',
    'Not used: AMD graphics card. Its driver could not be checked.',
    'Not used: NVIDIA Quadro P600. Needs NVIDIA driver 580 or newer.',
    'Not used: NVIDIA GeForce GTX 580. Too old for this build.',
  ])
  expect(document.body.textContent).not.toContain('Built-in graphics')
  button('Set up').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(fetch.mock.calls.find(([, init]) => init?.method === 'POST')?.[1]?.body).toBe('{"planId":"repaired"}')
})

it('keeps CPU selected for unfixable cards and explains grouped cards with unknown names', async () => {
  vi.useFakeTimers()
  const current: SetupPlan = { ...plan, variant: 'linux-cpu', graphicsVendor: null, buildLabel: 'CPU only', gpus: [], system: 'linux',
    choices: [plan.choices![1]!], unusableCards: [
      { id: '0', name: 'NVIDIA GeForce GTX 580', vendor: 'nvidia', reason: 'card-too-old' },
      { id: '0', name: null, vendor: 'intel', reason: 'no-published-build' },
      { id: '1', name: null, vendor: 'intel', reason: 'no-published-build' },
      { id: '2', name: null, vendor: null, reason: 'no-published-build' },
    ] }
  vi.stubGlobal('fetch', async (url: string) => answer(url.endsWith('/folders/places') ? { places: [] } : { plan: current, activeJob: null }))
  dispose = render(() => <SetupForm surface="projects" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('[role="note"]')?.textContent).toBe([
    'Dinkster will run on the CPU, which is much slower.',
    'NVIDIA GeForce GTX 580: too old for any build.',
    '2 x Intel graphics card: no build for Intel graphics on Linux yet.',
    'Graphics card: no build for it on Linux yet.',
  ].join(''))
  expect(button('Check again')).toBeUndefined()
  expect(button('Use CPU only')).toBeUndefined()
  expect(button('Set up').disabled).toBe(false)
})

it.each(['build', 'no-published-build', 'driver-too-old'] as const)('shows card names without driver legal marks in %s', async (state) => {
  vi.useFakeTimers()
  const cpu = plan.choices![1]!
  for (const [reported, displayed] of [
    ['Intel graphics', 'Intel graphics'],
    ['Intel(R) Arc(TM) B570 Graphics', 'Intel Arc B570 Graphics'],
    ['Intel (R) Arc (TM) B570 (C) Graphics', 'Intel Arc B570 Graphics'],
    ['(C) Intel(R)(TM) Arc  B570 Graphics (R)', 'Intel Arc  B570 Graphics'],
    ['AMD Radeon RX 7600', 'AMD Radeon RX 7600'],
    ['Card (revision C)  with spaces', 'Card (revision C)  with spaces'],
  ] as const) {
    const current: SetupPlan = { ...plan, variant: state === 'build' ? 'win-intel' : cpu.variant,
      buildLabel: state === 'build' ? 'Intel graphics' : cpu.label, system: 'windows',
      graphicsVendor: state === 'build' ? 'intel' : null,
      choices: state === 'build' ? [{ variant: 'win-intel', vendor: 'intel', gpus: ['0'], label: 'Intel graphics', reason: '' }, cpu] : [cpu],
      gpus: state === 'build' ? ['0'] : [],
      detectedCards: [{ id: '0', vendor: 'intel', name: reported, driver: '32.0.101.6257', computeCapability: null, memoryMiB: 8192 }],
      unusableCards: state === 'build' ? [] : [{ id: '0', vendor: 'intel', name: reported, reason: state, driver: '32.0.101.6257', minimumDriver: '32.0.101.8801' }],
    }
    vi.stubGlobal('fetch', async (url: string) => answer(url.endsWith('/folders/places') ? { places: [] } : { plan: current, activeJob: null }))
    dispose = render(() => <SetupForm surface="projects" />, document.body)
    await vi.advanceTimersByTimeAsync(0)
    if (state === 'build') expect([...document.querySelectorAll('.setup-facts p')].map((node) => node.textContent)).toEqual(displayed === 'Intel graphics' ? [] : [displayed])
    else expect(document.querySelector('[role="note"]')?.textContent).toContain(state === 'no-published-build'
      ? `${displayed}: no build for Intel graphics on Windows yet.`
      : `${displayed}: needs Intel driver 32.0.101.8801 or newer, has 32.0.101.6257.`)
    expect(current.detectedCards![0]!.name).toBe(reported)
    if (state !== 'build') expect(current.unusableCards![0]!.name).toBe(reported)
    dispose!()
  }
})

it.each(['projects', 'editor'] as const)('starts the same process-owned job from the %s form and waits for cancellation cleanup', async (surface) => {
  vi.useFakeTimers()
  let current = job
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (_url.endsWith('/folders/places')) return answer({ places: [] })
    if (init?.method === 'POST') return answer(current, 202)
    if (init?.method === 'DELETE') { current = { ...job, state: 'cancelling' }; return answer(current, 202) }
    return answer(_url.includes('/job-1') ? current : { plan, activeJob: null })
  })
  vi.stubGlobal('fetch', fetch)
  dispose = render(() => <SetupForm surface={surface} />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  expect(document.body.textContent).toContain('NVIDIA graphics card build')
  expect(document.body.textContent).toContain('At least 2 KB - 8.8 KB free')
  expect(button('Change build').disabled).toBe(false)
  expect(document.body.textContent).not.toContain('Supported graphics card')
  button('Set up').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(fetch.mock.calls.find(([, init]) => init?.method === 'POST')?.[1]?.body).toBe('{"planId":"plan-1"}')
  expect(document.body.textContent).toContain('Setting up Dinkster')
  expect([...document.querySelectorAll('button')].some((node) => node.textContent === 'Choose another folder')).toBe(false)
  expect(document.querySelector('input[aria-label="Install to"]')).toBeNull()
  expect(document.querySelector('.setup-facts .dinkster-path .dinkster-visually-hidden')?.textContent).toBe(job.root)
  button('Cancel').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(document.body.textContent).toContain('Cancelling and cleaning up')
  expect(button('Cancel')).toBeUndefined()
  expect([...document.querySelectorAll('button')].some((node) => node.textContent === 'Set up')).toBe(false)
  current = { ...job, state: 'cancelled' }
  await vi.advanceTimersByTimeAsync(750)
  expect(document.body.textContent).toContain('Setup cancelled')
  expect(button('Set up').disabled).toBe(false)
})

it.each([false, true])('shows completed setup without changes or a note about setup running (CPU warning: %s)', async (cpuWarning) => {
  vi.useFakeTimers()
  const current: SetupPlan = cpuWarning ? { ...plan, variant: null, graphicsVendor: null, buildLabel: null, gpus: [],
    unusableCards: [{ id: '0', name: 'NVIDIA Quadro P400', vendor: 'nvidia', reason: 'driver-too-old', minimumDriver: '580', driver: '535.12' }] } : plan
  vi.stubGlobal('fetch', async () => answer({ plan: current, activeJob: { ...job, variant: cpuWarning ? 'linux-cpu' : job.variant,
    state: 'completed', installation: { root: plan.root, engine: 'main' } } }))
  dispose = render(() => <SetupForm surface="editor" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  expect(document.body.textContent).toContain('Dinkster is ready')
  expect(document.body.textContent).not.toContain('You can build a workflow while setup runs.')
  expect([...document.querySelectorAll('button')].map((node) => node.textContent)).not.toContain('Change build')
  expect([...document.querySelectorAll('button')].map((node) => node.textContent)).not.toContain('Choose another folder')
  expect(button('Check again')).toBeUndefined()
  expect(button('Use CPU only')).toBeUndefined()
  expect(button('Set up')).toBeUndefined()
})

it.each(['amd', 'intel', 'nvidia'] as const)('shows only product names below the %s build', async (vendor) => {
  vi.useFakeTimers()
  const brand = { amd: 'AMD', intel: 'Intel', nvidia: 'NVIDIA' }[vendor]
  let name = ''
  vi.stubGlobal('fetch', async (url: string) => answer(url.endsWith('/folders/places') ? { places: [] } : { plan: {
    ...plan, graphicsVendor: vendor, buildLabel: `${brand} graphics`,
    detectedCards: [{ id: '0', vendor, name, driver: '31.2', computeCapability: null, memoryMiB: 8192 }],
    choices: [{ ...plan.choices![0]!, vendor }],
  }, activeJob: null }))
  const mount = async () => {
    dispose = render(() => <SetupForm surface="projects" />, document.body)
    await vi.advanceTimersByTimeAsync(0)
    return document.querySelector('.setup-facts')!
  }
  const unnamed = await mount()
  expect(unnamed.textContent).toContain(`${brand} graphics`)
  expect(unnamed.querySelectorAll('p')).toHaveLength(0)
  dispose!()
  name = 'Test product'
  const named = await mount()
  expect([...named.querySelectorAll('p')].map((node) => node.textContent)).toEqual([name])
})

it.each(['win-nvidia-cu126', 'linux-cpu', 'unlisted-build'])('labels a running %s job without exposing identifiers and groups matching cards', async (variant) => {
  vi.useFakeTimers()
  const card = { id: '0', name: 'NVIDIA GeForce RTX 4090', driver: '595.84', computeCapability: '8.9', memoryMiB: 24564 }
  const current = { ...plan, detectedCards: [card, { ...card, id: '1', name: 'NVIDIA GeForce RTX 3090' }, { ...card, id: '2' }],
    choices: [...plan.choices!, { variant: 'win-nvidia-cu126', vendor: 'nvidia', gpus: ['0', '1', '2'], label: 'NVIDIA graphics, older drivers', reason: 'Needs NVIDIA driver 525 or newer.' }] }
  vi.stubGlobal('fetch', async () => answer({ plan: current, activeJob: { ...job, variant } }))
  dispose = render(() => <SetupForm surface="projects" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  const facts = document.querySelector('.setup-facts')!
  expect([...facts.querySelectorAll('p')].map((node) => node.textContent)).toEqual(variant === 'win-nvidia-cu126' ? ['2 x NVIDIA GeForce RTX 4090', 'NVIDIA GeForce RTX 3090'] : [])
  expect(facts.textContent).not.toContain(variant)
  expect(facts.textContent).not.toContain(plan.buildLabel)
  expect(facts.textContent?.includes('NVIDIA graphics, older drivers')).toBe(variant === 'win-nvidia-cu126')
})

it.each([
  ['win-nvidia-cu126', 'NVIDIA graphics, older drivers'],
  ['win-cpu', 'CPU only'],
])('selects %s explicitly without changing the recommended default', async (variant, label) => {
  vi.useFakeTimers()
  const choices = [
    { variant: 'win-nvidia', label: 'NVIDIA graphics', reason: 'Needs NVIDIA driver 580 or newer.' },
    { variant: 'win-nvidia-cu126', label: 'NVIDIA graphics, older drivers', reason: 'Needs NVIDIA driver 525 or newer.' },
    { variant: 'win-cpu', label: 'CPU only', reason: 'Does not use the graphics card and is much slower.' },
  ]
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/folders/places')) return answer({ places: [] })
    if (init?.method === 'POST') return answer({ ...job, variant }, 202)
    const selected = choices.find((choice) => choice.variant === new URL(url, location.href).searchParams.get('variant')) ?? choices[0]!
    return answer({ plan: { ...plan, id: selected.variant, variant: selected.variant, buildLabel: selected.label, choices,
      detectedCards: [{ id: '0', name: 'NVIDIA GeForce RTX 4090', driver: '595.84', computeCapability: '8.9', memoryMiB: 24564 }],
      gpus: selected.variant === 'win-cpu' ? [] : ['0'] }, activeJob: null })
  })
  vi.stubGlobal('fetch', fetch)
  dispose = render(() => <SetupForm surface="projects" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  button('Change build').click()
  expect([...document.querySelectorAll('[role="menuitemradio"]')].map((node) => [node.getAttribute('aria-label'), node.getAttribute('aria-checked')])).toEqual([
    ['NVIDIA graphics', 'true'], ['NVIDIA graphics, older drivers', 'false'], ['CPU only', 'false'],
  ])
  for (const entry of document.querySelectorAll('[role="menuitemradio"]')) {
    expect(document.getElementById(entry.getAttribute('aria-describedby')!)?.textContent).toBe(choices.find((choice) => choice.label === entry.getAttribute('aria-label'))?.reason)
  }
  expect(document.querySelector('select')).toBeNull()
  const alternate = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((node) => node.getAttribute('aria-label') === label)!
  alternate.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(fetch.mock.calls.at(-1)?.[0]).toContain(`variant=${variant}`)
  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(document.querySelector('.setup-facts')?.textContent).toContain(label)
  expect(document.querySelector('.setup-facts')?.textContent?.includes('NVIDIA GeForce RTX 4090')).toBe(variant !== 'win-cpu')
  button('Change build').click()
  expect(document.querySelector('[role="menuitemradio"][aria-checked="true"]')?.getAttribute('aria-label')).toBe(label)
  document.querySelector('[role="menu"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(document.querySelector('[role="menu"]')).toBeNull()
  button('Set up').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(fetch.mock.calls.find(([, init]) => init?.method === 'POST')?.[1]?.body).toBe(JSON.stringify({ planId: variant }))
})

it.each(['projects', 'editor'] as const)('keeps exact, estimated and minimum downloads distinct on %s', async (surface) => {
  vi.useFakeTimers()
  let current: SetupPlan = { ...plan, downloadEstimate: { kind: 'upper-bound', bytes: 7000000000, reason: 'Includes wheel alternatives' }, freeBytes: 5000000000 }
  vi.stubGlobal('fetch', async (url: string) => answer(url.endsWith('/folders/places') ? { places: [] } : { plan: current, activeJob: null }))
  dispose = render(() => <SetupForm surface={surface} />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  expect(document.body.textContent).toContain('About 6.5 GB - 4.7 GB free')
  expect(document.querySelector('[role="note"]')?.textContent).toBe('This needs about 6.5 GB and the disk has 4.7 GB free.')
  expect(button('Set up').disabled).toBe(false)
  for (const [update, expected] of [
    [{ freeBytes: 7000000000 }, 'About 6.5 GB - 6.5 GB free'],
    [{ downloadBytes: 3000000000 }, '2.8 GB - 6.5 GB free'],
    [{ downloadBytes: null, downloadEstimate: null }, 'At least 2 KB - 6.5 GB free'],
  ] as const) {
    current = { ...current, ...update }
    dispose!()
    document.body.replaceChildren()
    dispose = render(() => <SetupForm surface={surface} />, document.body)
    await vi.advanceTimersByTimeAsync(0)
    expect(document.body.textContent).toContain(expected)
    expect(document.querySelector('[role="note"]')).toBeNull()
    expect(button('Set up').disabled).toBe(false)
  }
})

it.each([false, true])('refuses a held library while preserving only known facts (metadata available: %s)', async (known) => {
  vi.useFakeTimers()
  const fetch = vi.fn(async (url: string) => url.includes('/folders/places') ? answer({ places: [] }) : answer({ plan: { ...plan, ...(known ? {} : { variant: null, buildLabel: null,
    buildReason: null, detectedCards: null, choices: null, runtimeDownloadBytes: null }),
    refusal: { code: 'library-held', message: 'The shared library is held.' } }, activeJob: null }))
  vi.stubGlobal('fetch', fetch)
  dispose = render(() => <SetupForm surface="projects" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  if (known) {
    expect(document.body.textContent).toContain('NVIDIA graphics card build')
    expect(document.body.textContent).toContain('At least 2 KB - 8.8 KB free')
  } else expect(document.body.textContent).not.toContain('Download')
  expect(document.body.textContent).not.toContain('0 B')
  expect(document.querySelector('[role="note"]')?.textContent).toBe('Another Dinkster installation is running.Stop it, then check again.')
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(button('Set up')).toBeUndefined()
  expect(button('Check again').disabled).toBe(false)
  expect(document.querySelector('dialog')).toBeNull()
})

it.each([
  ['downloading', 'bytes', 0, 4096, 'Downloading Dinkster - 0 B of 4 KB'],
  ['downloading', 'bytes', 2048, 4096, 'Downloading Dinkster - 2 KB of 4 KB'],
  ['checking-reviewed-inputs', 'items', 3, 12, 'Installing the standard node packs'],
  ['future-stage', 'bytes', 2048, null, 'Setting up - 2 KB'],
] as const)('shows plain progress for %s without raw stages or item counts', async (stage, unit, completed, total, expected) => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', async () => answer({ plan, activeJob: { ...job, progress: { stage, unit, completed, total } } }))
  dispose = render(() => <SetupForm surface="projects" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('[role="status"]')?.textContent).toContain(expected)
  expect(document.body.textContent).not.toContain(stage)
  expect(document.body.textContent).not.toContain('3 of 12')
  expect(document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe(unit === 'bytes' && total !== null ? String(completed / total) : null)
})

it('keeps a failed setup error visible without a dismiss action and removes active progress', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', async (url: string) => url.endsWith('/folders/places') ? answer({ places: [] }) : answer({ plan, activeJob: { ...job, state: 'failed', progress: { stage: 'downloading', completed: 200, total: 1000, unit: 'bytes' }, error: { code: 'download-failed', message: 'The download stopped. Try again.' } } }))
  dispose = render(() => <SetupForm surface="projects" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('The download stopped. Try again.')
  expect(document.querySelector('[role="alert"] button')).toBeNull()
  expect(document.querySelector('[role="alert"]')?.nextElementSibling).toBe(document.querySelector('.setup-actions'))
  expect(document.querySelector('[role="progressbar"]')).toBeNull()
  expect(document.querySelector('[data-testid="setup-job"]')?.textContent).toBe('Setup could not finish')
  expect(button('Set up').disabled).toBe(false)
})

it('makes the location and build editable before an estimate can authorize setup', async () => {
  vi.useFakeTimers()
  let resolve!: (response: Response) => void
  const posts: string[] = []
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (url.includes('/folders/places')) return Promise.resolve(answer({ places: [] }))
    if (init?.method === 'POST') posts.push(String(init.body))
    return new Promise<Response>((done) => { resolve = done })
  })
  dispose = render(() => <SetupForm surface="projects" />, document.body)
  resolve(answer({ location: { root: plan.root, channel: plan.channel }, activeJob: null }))
  await vi.advanceTimersByTimeAsync(200)
  expect(document.querySelector<HTMLInputElement>('input[aria-label="Install to"]')?.value).toBe(plan.root)
  resolve(answer({ preview: 'first', build: { ...plan, id: undefined }, activeJob: null }))
  await vi.advanceTimersByTimeAsync(300)
  expect(document.body.textContent).toContain('Estimating download size')
  expect(button('Set up').disabled).toBe(true)
  const late = resolve
  button('Change build').click()
  document.querySelector<HTMLElement>('[role="menuitemradio"][aria-label="CPU only"]')!.click()
  late(answer({ plan, activeJob: null }))
  await vi.advanceTimersByTimeAsync(0)
  expect(button('Set up').disabled).toBe(true)
  expect(document.body.textContent).not.toContain('NVIDIA graphics card build')
  resolve(answer({ plan: { ...plan, buildLabel: 'CPU only', variant: 'cpu' }, activeJob: null }))
  await vi.advanceTimersByTimeAsync(500)
  expect(button('Set up').disabled).toBe(false)
  expect(document.body.textContent).toContain('CPU only')
  expect(posts).toEqual([])
})

it.each(['browser', 'win32'])('keeps known setup boxes through delayed answers, local failure and retry without authorizing an unknown plan on %s', async (platform) => {
  vi.useFakeTimers()
  const toolbar = document.createElement('div')
  toolbar.className = 'dinkster-window-toolbar-host'
  toolbar.dataset['platform'] = platform
  document.body.append(toolbar)
  if (platform === 'win32') vi.stubGlobal('dinksterDesktop', {
    locale: async () => 'en', info: async () => ({}), wslStatus: async () => ({ available: false }),
    prepareWsl: async () => {}, wslProjectRoot: async () => '', wslJob: async () => {}, cancelWslJob: async () => {},
  })
  let resolve!: (response: Response) => void
  const starts: string[] = []
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (url.includes('/folders/places')) return Promise.resolve(answer({ places: [] }))
    if (init?.method === 'POST') starts.push(String(init.body))
    return new Promise<Response>((done) => { resolve = done })
  })
  dispose = render(() => <SetupForm surface="projects" />, document.body)
  const title = document.querySelector('h2')!
  const panels = [...document.querySelectorAll('.setup-facts .dinkster-panel')]
  const folder = [...panels[0]!.querySelectorAll('label')].find((label) => label.textContent === 'Install to')!
  const hostLabel = [...document.querySelectorAll('.setup-form label')].find((label) => label.textContent === 'Engine host')
  const build = panels[1]!.querySelector('dt')!
  const start = button('Set up')
  expect(title.textContent).toBe('Set up Dinkster')
  expect(folder.textContent).toBe('Install to')
  expect(Boolean(hostLabel)).toBe(platform === 'win32')
  expect(document.querySelector('[role="radiogroup"][aria-label="Engine host"]')).toBeNull()
  expect(build.textContent).toBe('Build')
  expect(start.disabled).toBe(true)
  await vi.advanceTimersByTimeAsync(199)
  expect(document.querySelector('[role="status"]')).toBeNull()
  await vi.advanceTimersByTimeAsync(1)
  expect([...document.querySelectorAll('[role="status"]')].map((node) => node.textContent)).toEqual(['Finding the installation folder...', 'Checking compatible builds...'])
  expect(document.body.textContent).not.toContain(plan.root)
  expect(document.body.textContent).not.toContain('NVIDIA graphics card build')
  resolve(answer({ plan, activeJob: null }))
  await vi.advanceTimersByTimeAsync(299)
  expect(start.disabled).toBe(true)
  expect(document.body.textContent).not.toContain('NVIDIA graphics card build')
  await vi.advanceTimersByTimeAsync(1)
  expect(document.querySelector('h2')).toBe(title)
  expect([...document.querySelectorAll('.setup-facts .dinkster-panel')]).toEqual(panels)
  expect(folder.isConnected).toBe(true)
  if (hostLabel) {
    expect(hostLabel.isConnected).toBe(true)
    expect(document.querySelector('[role="radiogroup"][aria-label="Engine host"]')).not.toBeNull()
  }
  expect(panels[1]!.querySelector('dt')).toBe(build)
  expect(button('Set up')).toBe(start)
  expect(start.disabled).toBe(false)
  expect(document.querySelector('[role="status"]')).toBeNull()
  expect(document.body.textContent).toContain('NVIDIA graphics card build')
  button('Change build').click()
  document.querySelector<HTMLElement>('[role="menuitemradio"][aria-label="CPU only"]')!.click()
  await vi.advanceTimersByTimeAsync(200)
  expect(button('Set up')).toBe(start)
  expect(start.disabled).toBe(true)
  expect(document.body.textContent).toContain('NVIDIA graphics card build')
  expect(document.querySelector('[role="status"]')).toBeNull()
  resolve(answer({ error: 'unavailable' }, 503))
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('.setup-folder-value [role="alert"]')?.textContent).toBe('Could not checkRetry')
  expect(document.body.textContent).toContain('NVIDIA graphics card build')
  expect(start.disabled).toBe(true)
  start.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  expect(starts).toEqual([])
  button('Retry').click()
  resolve(answer({ plan, activeJob: null }))
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(button('Set up')).toBe(start)
  expect(start.disabled).toBe(false)

  dispose()
  document.body.replaceChildren()
  dispose = render(() => <SetupForm surface="projects" />, document.body)
  resolve(answer({ error: 'unavailable' }, 503))
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelectorAll('.setup-facts [role="alert"]')).toHaveLength(2)
  expect(document.querySelectorAll('.setup-facts .dinkster-panel')).toHaveLength(2)
  expect(document.body.textContent).not.toContain('NVIDIA graphics card build')
  expect(button('Set up').disabled).toBe(true)
  button('Retry').click()
  resolve(answer({ plan, activeJob: null }))
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(button('Set up').disabled).toBe(false)
})

it.each([true, false])('keeps the empty canvas hint, with no loading sign, until a slow first-run check offers setup (eligible %s)', async (eligible) => {
  vi.useFakeTimers()
  const styles = document.createElement('style')
  styles.textContent = readFileSync(resolve('../ui/styles.css'), 'utf8')
  document.head.append(styles)
  let release!: (response: Response) => void
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/supervisor/status') return new Promise<Response>((resolve) => { release = resolve })
    if (url === '/supervisor/installations') return answer({ installations: eligible ? [] : [{ root: '/existing' }] })
    if (url.endsWith('/folders/places')) return answer({ places: [] })
    return answer({ plan, activeJob: null })
  })
  dispose = render(() => <div>
    <EditorFirstRunSetup backendUrl="" />
    <ProductCanvasHint hint="Double-click to add a node" or="or" />
  </div>, document.body)
  const hint = () => getComputedStyle(document.querySelector('.dinkster-canvas-hint')!).visibility
  try {
    await vi.advanceTimersByTimeAsync(1000)
    expect(document.querySelector('.editor-first-run-setup')).toBeNull()
    expect(document.body.textContent).toBe('Double-click to add a node')
    expect(hint()).not.toBe('hidden')
    release(answer({ role: 'home', state: 'stopped' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(Boolean(document.querySelector('[data-testid="setup-form"]'))).toBe(eligible)
    expect(hint() === 'hidden').toBe(eligible)
  } finally { styles.remove() }
})

it.each(['unavailable', 'installed', 'remote', 'unknown', 'standalone'] as const)('does not offer local setup for an %s editor backend', async (state) => {
  vi.useFakeTimers()
  const fetch = vi.fn(async (url: string) => answer(url.startsWith('/supervisor/setup')
    ? { plan, activeJob: null }
    : url.includes('installations')
    ? state === 'unknown' ? {} : { installations: state === 'standalone' ? [] : [{ root: '/existing' }] }
    : { state: 'ready', ...(state === 'standalone' ? {} : { role: 'home' }) }, state === 'unavailable' ? 404 : 200))
  vi.stubGlobal('fetch', fetch)
  dispose = render(() => <EditorFirstRunSetup backendUrl={state === 'remote' ? 'https://elsewhere.invalid/' : ''} />, document.body)
  await vi.advanceTimersByTimeAsync(1000)
  expect(document.body.textContent).toBe('')
  if (state !== 'installed') expect(fetch.mock.calls.some(([url]) => url.startsWith('/supervisor/setup'))).toBe(false)
})

it.each(['running', 'cancelling'] as const)('rediscovers a %s job after its installation was registered but before completion', async (state) => {
  vi.useFakeTimers()
  const current = { ...job, state }
  const fetch = vi.fn(async (url: string) => {
    if (url.startsWith('/supervisor/setup')) return answer({ plan, activeJob: current })
    return answer(url.includes('installations') ? { installations: [{ root: job.root }] } : { role: 'home', state: 'stopped' })
  })
  vi.stubGlobal('fetch', fetch)
  dispose = render(() => <EditorFirstRunSetup backendUrl="" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  expect(document.body.textContent).toContain(state === 'running' ? 'Setting up Dinkster' : 'Cancelling and cleaning up')
  if (state === 'cancelling') expect(button('Cancel')).toBeUndefined()
  else expect(button('Cancel').disabled).toBe(false)
  const installations = await processSource().installations()
  expect(installations.all.map((row) => row.root)).toEqual([job.root])
  expect(installations.settingUp).toBe(true)
})

it('offers the editor form only after a confirmed empty supervisor and leaves it after completion', async () => {
  vi.useFakeTimers()
  const completed = { ...job, state: 'completed', installation: { root: job.root, engine: 'main' } }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/folders/places')) return answer({ places: [] })
    if (init?.method === 'POST') return answer(completed, 202)
    if (url.startsWith('/supervisor/setup')) return answer({ plan, activeJob: null })
    return answer(url.includes('installations') ? { installations: [] } : { role: 'home', state: 'stopped' })
  }))
  dispose = render(() => <EditorFirstRunSetup backendUrl="" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('.dinkster-title')?.textContent).toBe('Set up Dinkster')
  button('Set up').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('[data-testid="setup-form"]')).toBeNull()
})

it.each([false, true])('opens project setup only when explicitly requested: %s', async (requested) => {
  vi.useFakeTimers()
  const previous = location.href
  history.replaceState(null, '', '/?dinksterProject=default')
  const fetch = vi.fn(async () => answer({ plan, activeJob: null }))
  vi.stubGlobal('fetch', fetch)
  try {
    dispose = render(() => <EditorFirstRunSetup backendUrl="" requested={requested} />, document.body)
    await vi.advanceTimersByTimeAsync(0)
    expect(Boolean(document.querySelector('[data-testid="setup-form"]'))).toBe(requested)
    if (!requested) expect(fetch).not.toHaveBeenCalled()
  } finally { history.replaceState(null, '', previous) }
})

it('uses the Desktop native picker and reviews the returned folder before starting', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('dinksterDesktop', {
    fileCapabilities: async () => ({ nativeFolderChoice: true }),
    chooseDirectory: async () => '/native/selected folder',
  })
  const fetch = vi.fn(async (url: string) => {
    const root = new URL(url, location.href).searchParams.get('root') ?? plan.root
    return answer({ plan: { ...plan, root, id: root === plan.root ? 'plan-1' : 'plan-2' }, activeJob: null })
  })
  vi.stubGlobal('fetch', fetch)
  dispose = render(() => <SetupForm surface="projects" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  button('Choose another folder').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('dialog')).toBeNull()
  expect(document.body.textContent).toContain('/native/selected folder')
  expect(fetch.mock.calls.some(([url]) => url.includes('root=%2Fnative%2Fselected+folder'))).toBe(true)
  expect(fetch).toHaveBeenCalledTimes(2)
})

it.each([true, false])('reviews a browser folder choice or a typed root when places are available: %s', async (available) => {
  vi.useFakeTimers()
  let finishRecovery: ((response: Response) => void) | undefined
  let recoverNext = false
  const started: unknown[] = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { started.push(JSON.parse(String(init.body))); return answer(job, 202) }
    if (url.endsWith('/folders/places')) return answer({ places: available ? [{ kind: 'home', name: 'Home', path: '/home/user', freeBytes: null }] : [] })
    const root = new URL(url, location.href).searchParams.get('root') ?? plan.root
    if (root === 'relative') return Response.json({ error: 'invalid-root', message: 'PRIVATE_ROOT_PROSE' }, { status: 400 })
    if (url.includes('/folders?')) return answer({ path: '/home/user/selected', parent: '/home/user', folders: [] })
    if (recoverNext) { recoverNext = false; return new Promise<Response>((resolve) => { finishRecovery = resolve }) }
    return answer({ plan: { ...plan, root }, activeJob: null })
  })
  dispose = render(() => <SetupForm surface="projects" />, document.body)
  await vi.advanceTimersByTimeAsync(0)
  if (available) {
    button('Choose another folder').click()
    await vi.advanceTimersByTimeAsync(0)
    button('Choose this folder').click()
  } else {
    expect(button('Choose another folder')).toBeUndefined()
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Install to"]')!
    input.value = ''
    input.dispatchEvent(new Event('input', { bubbles: true }))
    expect(button('Set up')).toBeUndefined()
    input.value = '/home/user/selected'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    expect(button('Set up')).toBeUndefined()
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }
  await vi.advanceTimersByTimeAsync(0)
  expect(document.querySelector('dialog')).toBeNull()
  if (available) expect(document.querySelector('.setup-facts')?.textContent).toContain('/home/user/selected')
  else expect(document.querySelector<HTMLInputElement>('input[aria-label="Install to"]')!.value).toBe('/home/user/selected')
  expect(button('Set up').disabled).toBe(false)
  if (!available) {
    for (const locale of ['en', 'zh'] as const) {
      setLocale(locale)
      const strings = locale === 'en' ? english : chinese
      const input = () => document.querySelector<HTMLInputElement>(`input[aria-label="${strings['setup.folder']}"]`)!
      input().value = 'relative'
      input().dispatchEvent(new Event('input', { bubbles: true }))
      input().dispatchEvent(new Event('change', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(0)
      expect(document.querySelector('.setup-form .dinkster-field-error')?.textContent).toBe(strings['setup.invalidRoot'])
      expect(document.body.textContent).not.toContain('PRIVATE_ROOT_PROSE')
      expect(input().getAttribute('aria-invalid')).toBe('true')
      const errorDescription = input().getAttribute('aria-describedby')
      expect(button(strings['setup.start']).disabled).toBe(true)

      recoverNext = true
      finishRecovery = undefined
      input().value = '/home/user/selected'
      input().dispatchEvent(new Event('input', { bubbles: true }))
      input().dispatchEvent(new Event('change', { bubbles: true }))
      expect(finishRecovery).toBeTypeOf('function')
      expect(button(strings['setup.start']).disabled).toBe(true)
      button(strings['setup.start']).click()
      expect(started).toEqual([])
      finishRecovery!(answer({ plan: { ...plan, id: `recovered-${locale}`, root: '/home/user/selected' }, activeJob: null }))
      await vi.advanceTimersByTimeAsync(0)
      expect(document.querySelector('.setup-form .dinkster-field-error')).toBeNull()
      expect(input().hasAttribute('aria-invalid')).toBe(false)
      expect(input().getAttribute('aria-describedby')).not.toBe(errorDescription)
      expect(button(strings['setup.start']).disabled).toBe(false)
    }
    button(chinese['setup.start']).click()
    await vi.advanceTimersByTimeAsync(0)
    expect(started).toEqual([{ planId: 'recovered-zh' }])
  }
})
