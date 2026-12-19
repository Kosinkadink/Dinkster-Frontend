import { readdir, readFile, writeFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repository = fileURLToPath(new URL('../', import.meta.url))
const ceilingsPath = resolve(repository, 'scripts/module-size-ceilings.json')
// A backstop against multi-thousand-line modules, not a style target: cohesive
// code is not split to satisfy it. A larger module is recorded with a ceiling a
// little above its size, so a small fix passes and a feature-sized addition
// fails. When a module is right at a larger size, raise its entry and say why
// in the pull request; run --write after a split so the gain is kept.
const DEFAULT_MAX_LINES = 3000
const CEILING_STEP = 100
const ceilingFor = (lines) =>
  Math.ceil((lines + CEILING_STEP / 2) / CEILING_STEP) * CEILING_STEP
const writeMode = process.argv.includes('--write')

async function collectSourceFiles(directory) {
  const found = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) found.push(...(await collectSourceFiles(path)))
    else if (/\.(?:ts|tsx)$/.test(entry.name)) found.push(path)
  }
  return found
}

const lineCounts = new Map()
for (const entry of await readdir(resolve(repository, 'packages'), {
  withFileTypes: true,
})) {
  if (!entry.isDirectory()) continue
  const srcDir = resolve(repository, 'packages', entry.name, 'src')
  let files = []
  try {
    files = await collectSourceFiles(srcDir)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  for (const file of files) {
    const rel = relative(repository, file).replaceAll('\\', '/')
    const lines = (await readFile(file, 'utf8')).split('\n').length
    lineCounts.set(rel, lines)
  }
}

if (writeMode) {
  const previous = JSON.parse(await readFile(ceilingsPath, 'utf8')).files ?? {}
  const recorded = {}
  for (const [rel, lines] of [...lineCounts.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    // Only lowers: adding or raising an entry is a hand edit a reviewer sees.
    if (lines > DEFAULT_MAX_LINES && previous[rel] !== undefined) {
      recorded[rel] = Math.min(ceilingFor(lines), previous[rel])
    }
  }
  await writeFile(
    ceilingsPath,
    `${JSON.stringify({ defaultMaxLines: DEFAULT_MAX_LINES, files: recorded }, null, 2)}\n`,
  )
  console.log(
    `Wrote module size ceilings (${Object.keys(recorded).length} recorded files)`,
  )
} else {
  const config = JSON.parse(await readFile(ceilingsPath, 'utf8'))
  const maxDefault = config.defaultMaxLines ?? DEFAULT_MAX_LINES
  const allow = config.files ?? {}
  let failures = 0
  for (const [rel, lines] of [...lineCounts.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const limit = Object.hasOwn(allow, rel) ? allow[rel] : maxDefault
    if (lines > limit) {
      console.error(
        `${rel}: ${lines} lines exceeds ceiling ${limit}; put the addition in the module it belongs to, or raise the entry in scripts/module-size-ceilings.json if this module is right at this size`,
      )
      failures++
    }
  }
  if (failures) process.exitCode = 1
  else
    console.log('Module size ceilings satisfied across all workspace packages')
}
