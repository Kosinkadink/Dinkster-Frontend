// Held reads and their invalidation go through packages/app/src/data-invalidation.ts,
// which lists every kind of held data and the events that make it old. This check
// counts direct uses of the store underneath it. The allowlist records the files that
// still bypass the seam; a count may only go down, and no file may be added.
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repository = fileURLToPath(new URL('../', import.meta.url))
const allowlistPath = resolve(repository, 'scripts/data-read-allowlist.json')
const write = process.argv.includes('--write')
const storeCalls = new Set([
  'retainedPageRead',
  'sharedPageRead',
  'versionedPageRead',
  'invalidatePageReads',
  'invalidateStoreKeys',
  'subscribeStoreKey',
])
// The seam itself, and the typed engine reads built directly on it.
const seamFiles = new Set([
  'packages/app/src/data-invalidation.ts',
  'packages/app/src/engine-reads.ts',
])
const roots = ['packages/app/src', 'packages/site/src', 'packages/widgets/src']

async function files(directory) {
  const found = []
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return found
  }
  for (const entry of entries) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) found.push(...(await files(path)))
    else if (/\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name))
      found.push(path)
  }
  return found
}

const counts = new Map()
for (const root of roots) {
  for (const path of await files(resolve(repository, root))) {
    const rel = relative(repository, path).replaceAll('\\', '/')
    if (seamFiles.has(rel)) continue
    const source = ts.createSourceFile(
      path,
      await readFile(path, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    )
    let count = 0
    const visit = (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        storeCalls.has(node.expression.text)
      ) {
        count += 1
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    if (count > 0) counts.set(rel, count)
  }
}

const sorted = Object.fromEntries(
  [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)),
)
if (write) {
  await writeFile(allowlistPath, `${JSON.stringify(sorted, null, 2)}\n`)
  console.log(`data reads: wrote ${counts.size} files`)
} else {
  const allowed = JSON.parse(await readFile(allowlistPath, 'utf8'))
  let failures = 0
  for (const [path, count] of counts) {
    const ceiling = allowed[path] ?? 0
    if (count > ceiling) {
      console.error(
        `${path}: ${count} direct store calls (allowed ${ceiling}). Use dataRead, dataChanged, or watchData from packages/app/src/data-invalidation.ts, and add a row to its table for a new kind of data.`,
      )
      failures += 1
    }
  }
  for (const [path, ceiling] of Object.entries(allowed)) {
    const count = counts.get(path) ?? 0
    if (count < ceiling) {
      console.error(
        `${path}: allowlist says ${ceiling}, found ${count}. Run pnpm check:data-reads:write to lower it.`,
      )
      failures += 1
    }
  }
  if (failures > 0) process.exit(1)
  console.log(
    `data reads: ${[...counts.values()].reduce((a, b) => a + b, 0)} direct store calls remain in ${counts.size} files`,
  )
}
