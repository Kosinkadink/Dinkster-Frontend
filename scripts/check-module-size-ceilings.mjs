import { readdir, readFile, writeFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repository = fileURLToPath(new URL('../', import.meta.url))
const ceilingsPath = resolve(repository, 'scripts/module-size-ceilings.json')
const DEFAULT_MAX_LINES = 1800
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
  const recorded = {}
  for (const [rel, lines] of [...lineCounts.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (lines > DEFAULT_MAX_LINES) {
      recorded[rel] = lines
    }
  }
  await writeFile(
    ceilingsPath,
    `${JSON.stringify({ defaultMaxLines: DEFAULT_MAX_LINES, files: recorded }, null, 2)}\n`,
  )
  console.log(
    `Wrote module size ceilings (${Object.keys(recorded).length} ratcheted files)`,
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
        `${rel}: ${lines} lines exceeds ceiling ${limit}; extract a focused domain module instead of growing monoliths`,
      )
      failures++
    }
  }
  if (failures) process.exitCode = 1
  else
    console.log('Module size ceilings satisfied across all workspace packages')
}
