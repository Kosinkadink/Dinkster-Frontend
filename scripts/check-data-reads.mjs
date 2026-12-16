// Held reads and their invalidation go through packages/app/src/data-invalidation.ts,
// which lists every kind of held data and the events that make it old. This check
// rejects direct uses of the store outside the two seam files.
import { readdir, readFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repository = fileURLToPath(new URL('../', import.meta.url))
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

for (const [path, count] of counts) {
  console.error(
    `${path}: ${count} direct store calls. Use dataRead, dataChanged, or watchData from packages/app/src/data-invalidation.ts, and add a row to its table for a new kind of data.`,
  )
}
if (counts.size > 0) process.exit(1)
console.log('data reads: no direct store calls outside the seam')
