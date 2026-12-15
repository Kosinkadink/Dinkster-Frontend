import { readdir, readFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repository = fileURLToPath(new URL('../', import.meta.url))
const clientSrc = resolve(repository, 'packages/client/src')
const forbiddenConstructors = new Set([
  'WebSocket',
  'XMLHttpRequest',
  'EventSource',
])
const forbiddenTransportImports = new Set(['fetchRequest', 'requestFetch'])
let failures = 0

function isGlobalFetchCallee(node) {
  if (ts.isIdentifier(node) && node.text === 'fetch') return true
  if (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === 'fetch' &&
    ts.isIdentifier(node.expression) &&
    (node.expression.text === 'globalThis' ||
      node.expression.text === 'window' ||
      node.expression.text === 'self')
  ) {
    return true
  }
  return false
}

async function check(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (path === clientSrc || path.startsWith(`${clientSrc}/`)) continue
    if (entry.isDirectory()) {
      await check(path)
    } else if (/\.[cm]?[jt]sx?$/.test(entry.name)) {
      const source = ts.createSourceFile(
        path,
        await readFile(path, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      )
      const rel = relative(repository, path).replaceAll('\\', '/')
      const visit = (node) => {
        if (ts.isCallExpression(node) && isGlobalFetchCallee(node.expression)) {
          const { line } = source.getLineAndCharacterOfPosition(
            node.getStart(source),
          )
          console.error(
            `${rel}:${line + 1}: direct fetch() is forbidden outside packages/client/src; route transport through @dinkster/client`,
          )
          failures++
        } else if (ts.isNewExpression(node)) {
          const target = ts.isIdentifier(node.expression)
            ? node.expression.text
            : ts.isPropertyAccessExpression(node.expression)
              ? node.expression.name.text
              : undefined
          if (target && forbiddenConstructors.has(target)) {
            const { line } = source.getLineAndCharacterOfPosition(
              node.getStart(source),
            )
            console.error(
              `${rel}:${line + 1}: direct new ${target}() is forbidden outside packages/client/src`,
            )
            failures++
          }
        } else if (ts.isImportDeclaration(node)) {
          const spec = ts.isStringLiteral(node.moduleSpecifier)
            ? node.moduleSpecifier.text
            : ''
          if (
            spec.includes('request-failure') &&
            !rel.startsWith('packages/app/src/')
          ) {
            const { line } = source.getLineAndCharacterOfPosition(
              node.getStart(source),
            )
            console.error(
              `${rel}:${line + 1}: forbidden internal transport import '${spec}'`,
            )
            failures++
          }
          const bindings = node.importClause?.namedBindings
          if (bindings && ts.isNamedImports(bindings)) {
            for (const element of bindings.elements) {
              const imported = (element.propertyName ?? element.name).text
              if (forbiddenTransportImports.has(imported)) {
                const { line } = source.getLineAndCharacterOfPosition(
                  element.getStart(source),
                )
                console.error(
                  `${rel}:${line + 1}: '${imported}' is internal to @dinkster/client`,
                )
                failures++
              }
            }
          }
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
else
  console.log(
    'Network transport boundaries verified (all HTTP/WebSocket calls reside in @dinkster/client)',
  )
