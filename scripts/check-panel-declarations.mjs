import { readdir, readFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repository = fileURLToPath(new URL('../', import.meta.url))
let failures = 0

async function check(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) {
      await check(path)
    } else if (
      /\.[cm]?[jt]sx?$/.test(entry.name) &&
      !/\.declaration\.tsx?$/.test(entry.name)
    ) {
      const source = ts.createSourceFile(
        path,
        await readFile(path, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      )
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
          const { line } = source.getLineAndCharacterOfPosition(
            node.getStart(source),
          )
          console.error(
            `${relative(repository, path).replaceAll('\\', '/')}:${line + 1}: panel descriptors belong in a *.declaration.ts or *.declaration.tsx module beside the panel`,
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
    'Panel descriptors live beside their panels in declaration modules',
  )
