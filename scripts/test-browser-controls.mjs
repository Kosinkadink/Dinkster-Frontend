import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

for (const [name, markup, status] of [
  [
    'native select in an interpolated template',
    '<select><option>${label}</option></select>',
    1,
  ],
  [
    'product markup in an interpolated template',
    '<div><span>${label}</span></div>',
    0,
  ],
]) {
  test(name, () => {
    const root = mkdtempSync(join(tmpdir(), 'browser-controls-'))
    try {
      assert.equal(spawnSync('git', ['init', '--quiet', root]).status, 0)
      for (const file of [
        'packages/ui/styles.css',
        'packages/app/src/styles/backends.css',
      ]) {
        mkdirSync(join(root, file, '..'), { recursive: true })
        copyFileSync(new URL(`../${file}`, import.meta.url), join(root, file))
      }
      const file = 'packages/ui/template.ts'
      writeFileSync(
        join(root, file),
        `export const choice = (label: string) => {
  const host = document.createElement('div')
  host.innerHTML = \`${markup}\`
  return host
}
`,
      )
      const result = spawnSync(
        process.execPath,
        [
          fileURLToPath(
            new URL('./check-browser-controls.mjs', import.meta.url),
          ),
        ],
        { cwd: root, encoding: 'utf8' },
      )
      assert.equal(result.status, status, result.stdout + result.stderr)
      if (status === 1)
        assert.match(
          result.stderr,
          /packages\/ui\/template\.ts:3: Do not embed browser controls/,
        )
      else assert.match(result.stdout, /No browser-drawn controls/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
}
