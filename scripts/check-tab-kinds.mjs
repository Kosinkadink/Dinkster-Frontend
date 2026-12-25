import { readdir, readFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

// A tab kind is a page descriptor registered with the page tab host, which
// owns tab identity, opening, closing, restore and save routing. Code that
// reads a tab's page id, builds a page tab id, or makes a page tab object
// is a tab kind going around that host.
const repository = fileURLToPath(new URL('../', import.meta.url))
const source = resolve(repository, 'packages/app/src')
const allowed = new Set([
  'page-tabs.tsx',
  // Viewer tabs register one page per result and keep their own record;
  // moving them onto document pages needs document tabs in pop-out windows.
  'ExecutedImageViewer.tsx',
])
let failures = 0

async function check(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) await check(path)
    else if (
      /\.[cm]?[jt]sx?$/.test(entry.name) &&
      !allowed.has(relative(source, path).replaceAll('\\', '/'))
    ) {
      const file = ts.createSourceFile(
        path,
        await readFile(path, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      )
      const report = (node, what) => {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart(file))
        console.error(
          `${relative(repository, path).replaceAll('\\', '/')}:${line + 1}: ${what}; register a page descriptor with the page tab host (page-tabs.tsx) instead`,
        )
        failures++
      }
      const visit = (node) => {
        if (ts.isPropertyAccessExpression(node) && node.name.text === 'pageId')
          report(node, 'reads a tab page id')
        else if (
          (ts.isStringLiteral(node) ||
            ts.isNoSubstitutionTemplateLiteral(node) ||
            ts.isTemplateHead(node)) &&
          node.text.startsWith('page:')
        )
          report(node, 'names a page tab id')
        else if (
          ts.isPropertyAssignment(node) &&
          node.name.getText(file).replace(/['"]/g, '') === 'editorKind' &&
          ts.isStringLiteral(node.initializer) &&
          node.initializer.text === 'page'
        )
          report(node, 'makes a page tab')
        ts.forEachChild(node, visit)
      }
      visit(file)
    }
  }
}

await check(source)

if (failures) process.exitCode = 1
else console.log('Tab kinds go through the page tab host')
