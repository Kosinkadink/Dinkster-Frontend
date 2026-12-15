import { readdir, readFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repository = fileURLToPath(new URL('../', import.meta.url))
let failures = 0

const isExported = (node) =>
  node.modifiers?.some(
    (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
  )

function hasJsx(node) {
  return (
    ts.isJsxElement(node) ||
    ts.isJsxSelfClosingElement(node) ||
    ts.isJsxFragment(node) ||
    ts.forEachChild(node, hasJsx)
  )
}

function ownsComponent(source) {
  return source.statements.some((statement) => {
    if (!isExported(statement)) return false
    if (ts.isFunctionDeclaration(statement))
      return /^[A-Z]/.test(statement.name?.text ?? '') && hasJsx(statement)
    return (
      ts.isVariableStatement(statement) &&
      statement.declarationList.declarations.some(
        (declaration) =>
          ts.isIdentifier(declaration.name) &&
          /^[A-Z]/.test(declaration.name.text) &&
          declaration.initializer &&
          hasJsx(declaration.initializer),
      )
    )
  })
}

function isDeclaration(node) {
  // A descriptor factory is a top-level export, never a component's local object.
  let parent = node.parent
  while (parent && !ts.isFunctionLike(parent)) parent = parent.parent
  return (
    parent &&
    ts.isFunctionDeclaration(parent) &&
    /^[a-z]/.test(parent.name?.text ?? '') &&
    isExported(parent)
  )
}

async function check(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) {
      await check(path)
    } else if (/\.[cm]?[jt]sx?$/.test(entry.name)) {
      const source = ts.createSourceFile(
        path,
        await readFile(path, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      )
      const panelModule = entry.name !== 'App.tsx' && ownsComponent(source)
      const visit = (node) => {
        // Dock layout projects placement metadata without declaring a body.
        // Inspect object literals, including untyped declarations.
        if (
          ts.isObjectLiteralExpression(node) &&
          node.properties.some(
            (property) =>
              ts.isSpreadAssignment(property) ||
              property.name?.getText(source) === 'component',
          ) &&
          node.properties.some((property) => {
            const name = property.name
            return (
              name &&
              (((ts.isIdentifier(name) || ts.isStringLiteral(name)) &&
                name.text === 'allowedPlacements') ||
                (ts.isComputedPropertyName(name) &&
                  ts.isStringLiteral(name.expression) &&
                  name.expression.text === 'allowedPlacements'))
            )
          })
        ) {
          if (panelModule && isDeclaration(node)) {
            ts.forEachChild(node, visit)
            return
          }
          const { line } = source.getLineAndCharacterOfPosition(
            node.getStart(source),
          )
          console.error(
            `${relative(repository, path).replaceAll('\\', '/')}:${line + 1}: export a panel descriptor factory from the module that exports its component; App.tsx only lists factories`,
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
  try {
    await check(resolve(repository, 'packages', entry.name, 'src'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

if (failures) process.exitCode = 1
else
  console.log(
    'Panel descriptor factories share their component modules; App.tsx only lists them',
  )
