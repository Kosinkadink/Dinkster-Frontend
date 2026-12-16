import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const dinksterSource = process.env.DINKSTER_SOURCE_ROOT ?? '../Dinkster'
const ceilingBaseRef = `origin/${process.env.GITHUB_BASE_REF || 'main'}`
for (const tool of [
  'tools/gen_extension_contribution_kinds.py',
  'tools/gen_http_routes.py',
])
  execFileSync(
    process.env.PYTHON ?? 'python3',
    [join(dinksterSource, tool), '--check', '--frontend-root', '.'],
    { stdio: 'inherit' },
  )

// The engine and the editor judge stored node shapes from one case file.
const nodeShapes = 'packages/core/fixtures/workflow-node-shapes.json'
if (
  !readFileSync(nodeShapes).equals(
    readFileSync(
      join(dinksterSource, 'tests/fixtures/workflow-node-shapes.json'),
    ),
  )
)
  throw new Error(
    `${nodeShapes} differs from Dinkster tests/fixtures/workflow-node-shapes.json; copy it`,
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
    'scripts/check-browser-controls.mjs',
    'scripts/check-network-boundaries.mjs',
    'scripts/check-main-thread-workflow-work.mjs',
    'scripts/check-browser-storage.mjs',
    'scripts/check-panel-declarations.mjs',
    'scripts/check-tab-kinds.mjs',
    'scripts/check-ci-sibling-pins.mjs',
    'scripts/check-module-size-ceilings.mjs',
    'scripts/check-data-reads.mjs',
    'scripts/check-engine-requests.mjs',
    'scripts/check-duplicate-code.mjs',
  ],
  ['exec', 'node', 'scripts/lucide-class-inventory.mjs'],
  ['check:uuid-calls'],
  ['check:extension-literals'],
  ['check:raw-controls'],
  ['check:browser-controls'],
  ['check:network-boundaries'],
  ['check:main-thread-workflow-work'],
  ['check:browser-storage'],
  ['check:panel-declarations'],
  ['check:tab-kinds'],
  ['check:ci-sibling-pins'],
  ['check:module-size-ceilings'],
  ['check:data-reads'],
  ['check:engine-requests'],
  ['check:duplicate-code'],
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
  env.DINKSTER_DUPLICATE_BASE_REF = ceilingBaseRef
  if (args[0] === 'check:extension-literals')
    env.DINKSTER_CEILING_BASE_REF = ceilingBaseRef
  else delete env.DINKSTER_CEILING_BASE_REF
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    env,
    stdio: 'inherit',
  })
}
