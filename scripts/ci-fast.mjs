import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const dinksterSource = process.env.DINKSTER_SOURCE_ROOT ?? '../Dinkster'
const ceilingBaseRef = `origin/${process.env.GITHUB_BASE_REF || 'main'}`
execFileSync(
  process.env.PYTHON ?? 'python3',
  [
    join(dinksterSource, 'tools/gen_extension_contribution_kinds.py'),
    '--check',
    '--frontend-root',
    '.',
  ],
  { stdio: 'inherit' },
)

for (const args of [
  [
    'exec',
    'prettier',
    '--check',
    '--single-quote',
    '--no-semi',
    'scripts/ci-fast.mjs',
    'scripts/check-canvas-literals.mjs',
    'scripts/check-uuid-calls.mjs',
    'scripts/check-overlay-position.mjs',
    'scripts/check-per-node-memory.mjs',
    'scripts/check-browser-controls.mjs',
    'scripts/test-browser-controls.mjs',
  ],
  ['check:uuid-calls'],
  ['exec', 'node', 'scripts/check-overlay-position.mjs'],
  ['exec', 'node', 'scripts/check-per-node-memory.mjs'],
  ['check:extension-literals'],
  ['check:raw-controls'],
  ['check:browser-controls'],
  ['exec', 'node', '--test', 'scripts/test-browser-controls.mjs'],
  ['check:design-system'],
  ['check:canvas-literals'],
  ['check:ui-strings'],
  ['typecheck'],
  ['--filter', '@dinkster/ui', 'build:assets'],
  [
    '--filter',
    '@dinkster/app',
    'exec',
    'vitest',
    'run',
    'test/partial-execution.test.ts',
    'test/size-counts.test.ts',
    'test/tab-persistence.test.ts',
  ],
]) {
  const env = { ...process.env }
  if (args[0] === 'check:extension-literals')
    env.DINKSTER_CEILING_BASE_REF = ceilingBaseRef
  else delete env.DINKSTER_CEILING_BASE_REF
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    env,
    stdio: 'inherit',
  })
}
