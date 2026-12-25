import { readdir, readFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repository = fileURLToPath(new URL('../', import.meta.url))
const forbiddenCalls = new Set([
  'buildScene',
  'elaborateInterface',
  'solveGraphTypes',
  'workflowModelOccurrences',
])

const guardedPaths = [
  'packages/app/src/TemplatesPage.tsx',
  'packages/app/src/LibraryPanel.tsx',
  'packages/app/src/CollectionPanel.tsx',
  'packages/app/src/Shell.tsx',
  'packages/app/src/projects-page',
]

let failures = 0

async function collectFiles(target) {
  const full = resolve(repository, target)
  let entries
  try {
    entries = await readdir(full, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOTDIR') return [full]
    throw error
  }
  const files = []
  for (const entry of entries) {
    const next = resolve(full, entry.name)
    if (entry.isDirectory()) files.push(...(await collectFiles(next)))
    else if (/\.[cm]?[jt]sx?$/.test(entry.name)) files.push(next)
  }
  return files
}

for (const target of guardedPaths) {
  for (const path of await collectFiles(target)) {
    const source = ts.createSourceFile(
      path,
      await readFile(path, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    )
    const rel = relative(repository, path).replaceAll('\\', '/')
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const fn = node.expression.text
        if (forbiddenCalls.has(fn)) {
          const { line } = source.getLineAndCharacterOfPosition(
            node.getStart(source),
          )
          console.error(
            `${rel}:${line + 1}: synchronous '${fn}()' is forbidden on browsing/shell surfaces; delegate to WorkflowSummaryWorker or WorkflowThreadPool`,
          )
          failures++
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
}

if (failures) process.exitCode = 1
else
  console.log(
    'Browsing and shell surfaces run zero main-thread scene or elaboration passes',
  )
