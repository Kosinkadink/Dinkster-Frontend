import { readdir, readFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repository = fileURLToPath(new URL('../', import.meta.url))
const storageGlobals = new Set(['localStorage', 'sessionStorage', 'indexedDB'])

const allowedFiles = new Set([
  'packages/app/src/app-state.ts',
  'packages/app/src/app-state-persistence.ts',
  'packages/app/src/app-state-workspace-events.ts',
  'packages/app/src/collab.ts',
  'packages/app/src/collections.ts',
  'packages/app/src/connection-profiles.ts',
  'packages/app/src/execution-result-persistence.ts',
  'packages/app/src/kept-schemas.ts',
  'packages/app/src/panels.ts',
  'packages/app/src/project-needs.ts',
  'packages/app/src/projects.ts',
  'packages/app/src/recent-documents.ts',
  'packages/app/src/scoped-browser-storage.ts',
  'packages/app/src/settings.ts',
  'packages/app/src/shell-session.ts',
  'packages/app/src/upload-destination.ts',
  'packages/app/src/workflow-recovery-database.ts',
  'packages/app/src/workflow-recovery-storage.ts',
  'packages/client/src/node-catalog.ts',
  'packages/client/src/template-catalog.ts',
  'packages/site/src/authorization.tsx',
])

let failures = 0

async function check(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) {
      await check(path)
    } else if (/\.[cm]?[jt]sx?$/.test(entry.name)) {
      const rel = relative(repository, path).replaceAll('\\', '/')
      if (allowedFiles.has(rel)) continue
      const source = ts.createSourceFile(
        path,
        await readFile(path, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      )
      const visit = (node) => {
        if (ts.isTypeNode(node)) return
        if (
          ts.isPropertyAccessExpression(node) &&
          storageGlobals.has(node.name.text)
        ) {
          const { line } = source.getLineAndCharacterOfPosition(
            node.getStart(source),
          )
          console.error(
            `${rel}:${line + 1}: direct '${node.name.text}' access is forbidden outside approved storage modules`,
          )
          failures++
          return
        }
        if (
          ts.isIdentifier(node) &&
          storageGlobals.has(node.text) &&
          !(ts.isPropertySignature(node.parent) && node.parent.name === node) &&
          !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)
        ) {
          const { line } = source.getLineAndCharacterOfPosition(
            node.getStart(source),
          )
          console.error(
            `${rel}:${line + 1}: direct '${node.text}' access is forbidden outside approved storage modules`,
          )
          failures++
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
  }
}

for (const entry of await readdir(resolve(repository, 'packages'), {
  withFileTypes: true,
})) {
  if (!entry.isDirectory()) continue
  const source = resolve(repository, 'packages', entry.name, 'src')
  try {
    await check(source)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

if (failures) process.exitCode = 1
else console.log('Browser storage accesses use approved project-scoped modules')
