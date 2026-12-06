import { readdir, readFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repository = fileURLToPath(new URL('../', import.meta.url))
const helper = resolve(repository, 'packages/core/src/ids.ts')
let failures = 0

async function check(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) await check(path)
    else if (/\.[cm]?[jt]sx?$/.test(entry.name) && path !== helper) {
      const source = ts.createSourceFile(
        path,
        await readFile(path, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      )
      const visit = (node) => {
        const name = ts.isPropertyAccessExpression(node)
          ? node.name
          : ts.isElementAccessExpression(node)
            ? node.argumentExpression
            : ts.isBindingElement(node)
              ? (node.propertyName ?? node.name)
              : undefined
        if (name?.text === 'randomUUID') {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart())
          console.error(
            `${relative(repository, path)}:${line + 1}: use uuidv4() from @dinkster/core; randomUUID is unavailable on HTTP LAN origins`,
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
else console.log('Product UUID generation uses the shared HTTP-safe helper')
