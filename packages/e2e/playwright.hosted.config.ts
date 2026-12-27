import { execFileSync } from 'node:child_process'
import { accessSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'
import baseConfig from './playwright.config.js'

const argumentProject = process.argv
  .find((arg) => arg.startsWith('--project='))
  ?.slice('--project='.length)
if (argumentProject) process.env['DINKSTER_E2E_PROJECT'] = argumentProject
const selectedProject = argumentProject ?? process.env['DINKSTER_E2E_PROJECT']
const nativeStartup = selectedProject === 'native-startup'

const requiredDirectory = (name: string): string => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} must point to a checkout`)
  const directory = resolve(value)
  accessSync(directory)
  return directory
}

const port = (name: string, fallback: number): number => {
  const value = Number(process.env[name] ?? fallback)
  if (
    !Number.isSafeInteger(value) ||
    value < 1024 ||
    value > 65535 ||
    value === 5199 ||
    value === 8765
  ) {
    throw new Error(`${name} must be a valid unprotected port`)
  }
  return value
}

const frontendRoot = resolve(import.meta.dirname, '../..')
const dinksterRoot = requiredDirectory('DINKSTER_E2E_DINKSTER_ROOT')
const generation = requiredDirectory('DINKSTER_E2E_GENERATION')
const generationPython = resolve(generation, 'python/bin/python')
accessSync(generationPython)
const nativeLibrary = resolve(frontendRoot, '.ci/native-library')
const nativeEngineState = resolve(frontendRoot, '.ci/native-engine-state')
const peerEngineState = resolve(frontendRoot, '.ci/peer-engine-state')
const nativeCheckpoints = resolve(nativeLibrary, 'checkpoints')
const homeRoot = resolve(frontendRoot, '.ci/routing-home')
if (argumentProject) {
  // Migration metadata and engine bindings must reset with their record database.
  for (const directory of [nativeLibrary, nativeEngineState, peerEngineState]) {
    rmSync(directory, { recursive: true, force: true })
  }
  mkdirSync(resolve(nativeLibrary, 'vault'), { recursive: true })
  mkdirSync(nativeCheckpoints, { recursive: true })
  writeFileSync(
    resolve(nativeCheckpoints, 'audit-local-checkpoint.safetensors'),
    'Dinkster hosted E2E checkpoint fixture\n',
  )
  // The engine adds output and imports to the library's initial grants.
  process.env['DINKSTER_E2E_ENVIRONMENT'] = execFileSync(
    generationPython,
    [
      '-c',
      [
        'import sys',
        'from pathlib import Path',
        'from dinkster_assets.mounts import MountConfiguration, MountDef',
        'from dinkster_library import LibraryClient',
        'from dinkster_store.library_lock import prepare_records',
        'library, state = map(Path, sys.argv[1:])',
        'environment, _ = prepare_records(library, state)',
        'print(environment)',
        'with LibraryClient(library) as helper:',
        '    checkpoint = MountDef("checkpoints", library / "checkpoints", kind="model/checkpoint")',
        '    MountConfiguration.load(helper).save([checkpoint])',
        '    settings = helper.call("settings.get", environment=environment)["settings"]',
        '    helper.call("settings.patch", environment=environment, revision=settings["revision"],',
        '                patch={"features": {"templates": {"enabled": True}}})',
      ].join('\n'),
      nativeLibrary,
      nativeEngineState,
    ],
    { stdio: 'pipe', encoding: 'utf8' },
  ).trim()
}
const frontendPort = port('DINKSTER_E2E_PORT', 5410)
const nativePort = port('DINKSTER_E2E_NATIVE_PORT', 5412)
const nativeFrontendPort = port(
  'DINKSTER_E2E_NATIVE_FRONTEND_PORT',
  frontendPort + 3,
)
const peerPort =
  selectedProject === 'backend-serial'
    ? port('DINKSTER_E2E_SHARED_LIBRARY_PEER_PORT', nativePort + 4)
    : undefined
const homePort = peerPort === undefined ? undefined : port('DINKSTER_E2E_HOME_PORT', nativePort + 5)
const ports = [
  frontendPort,
  nativePort,
  nativeFrontendPort,
  ...(peerPort === undefined ? [] : [peerPort]),
  ...(homePort === undefined ? [] : [homePort]),
]
if (new Set(ports).size !== ports.length)
  throw new Error('hosted E2E ports must differ')
const nativeBackend = `http://127.0.0.1:${nativePort}`
process.env['DINKSTER_NATIVE_BACKEND'] = nativeBackend
process.env['DINKSTER_E2E_NATIVE_FRONTEND'] =
  `http://127.0.0.1:${nativeFrontendPort}`
if (peerPort !== undefined) {
  process.env['DINKSTER_SHARED_LIBRARY_PEER'] = `http://127.0.0.1:${peerPort}`
  process.env['DINKSTER_E2E_HOME'] = `http://127.0.0.1:${homePort}`
}

export default defineConfig({
  ...baseConfig,
  globalSetup: nativeStartup
    ? './hosted-live-vitest-setup.ts'
    : './hosted-global-setup.ts',
  use: {
    ...baseConfig.use,
    baseURL: `http://127.0.0.1:${nativeStartup ? nativeFrontendPort : frontendPort}`,
  },
  webServer: [
    {
      command: [
        JSON.stringify(generationPython),
        '-m dinkster.serve',
        '--host 127.0.0.1',
        '--allow-host localhost',
        `--port ${nativePort}`,
        `--generation ${JSON.stringify(generation)}`,
        // Home forwards browser mutations with its engine listener's origin.
        ...(homePort ? [`--allow-origin ${nativeBackend}`] : []),
        `--allow-origin http://127.0.0.1:${frontendPort}`,
        `--allow-origin http://127.0.0.1:${nativeFrontendPort}`,
        `--trusted-upload-origin http://127.0.0.1:${frontendPort}`,
        `--trusted-upload-origin http://127.0.0.1:${nativeFrontendPort}`,
        `--library-root ${JSON.stringify(nativeLibrary)}`,
        `--engine-state-root ${JSON.stringify(nativeEngineState)}`,
        '--execution-cache-mode memory',
        '--allow-mount-changes',
        `--execution-python ${JSON.stringify(generationPython)}`,
      ].join(' '),
      cwd: dinksterRoot,
      env: { ...process.env, CUDA_VISIBLE_DEVICES: '', ...(homePort && {
        DINKSTER_HOME: homeRoot,
        DINKSTER_ENGINE_IDENTITY: JSON.stringify({ identityVersion: 1, environment: process.env['DINKSTER_E2E_ENVIRONMENT'], snapshot: '1' }),
      }) },
      url: `${nativeBackend}/api/health`,
      reuseExistingServer: false,
      timeout: 180_000,
    },
    ...(peerPort === undefined
      ? []
      : [
          {
            command: `${JSON.stringify(generationPython)} packages/e2e/fixtures/routing_home.py ${homePort} ${nativeBackend} http://127.0.0.1:${frontendPort}`,
            cwd: frontendRoot,
            env: { ...process.env, DINKSTER_HOME: homeRoot },
            url: `${process.env['DINKSTER_E2E_HOME']}/supervisor/status`,
            reuseExistingServer: false,
          },
          {
            command: [
              JSON.stringify(generationPython),
              '-m dinkster.serve',
              '--host 127.0.0.1',
              `--port ${peerPort}`,
              `--generation ${JSON.stringify(generation)}`,
              `--library-root ${JSON.stringify(nativeLibrary)}`,
              `--engine-state-root ${JSON.stringify(peerEngineState)}`,
              '--execution-cache-mode memory',
              `--execution-python ${JSON.stringify(generationPython)}`,
            ].join(' '),
            cwd: dinksterRoot,
            env: { ...process.env, CUDA_VISIBLE_DEVICES: '' },
            url: `${process.env['DINKSTER_SHARED_LIBRARY_PEER']}/api/health`,
            reuseExistingServer: false,
            timeout: 180_000,
          },
        ]),
    {
      command: `pnpm --filter @dinkster/app dev --mode test --host 127.0.0.1 --port ${frontendPort} --strictPort`,
      cwd: frontendRoot,
      env: {
        ...process.env,
        DINKSTER_NATIVE_BACKEND: nativeBackend,
        DINKSTER_TEST_CACHE_DIR: resolve(frontendRoot, `.ci/vite-${frontendPort}`),
      },
      url: `http://127.0.0.1:${frontendPort}`,
      reuseExistingServer: false,
      timeout: 180_000,
    },
    {
      command: `pnpm --filter @dinkster/app dev --mode test --host 127.0.0.1 --port ${nativeFrontendPort} --strictPort`,
      cwd: frontendRoot,
      env: {
        ...process.env,
        DINKSTER_NATIVE_BACKEND: nativeBackend,
        DINKSTER_TEST_CACHE_DIR: resolve(frontendRoot, `.ci/vite-${nativeFrontendPort}`),
      },
      url: `http://127.0.0.1:${nativeFrontendPort}`,
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ].map((server) => ({ ...server, stdout: 'pipe' as const })),
})
