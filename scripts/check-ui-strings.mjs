import { readFile, readdir } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import ts from 'typescript'

const args = process.argv.slice(2)
let sourceRoot = resolve('packages/app/src')
for (let index = 0; index < args.length; index += 1) {
  if (args[index] !== '--source' || !args[index + 1])
    throw new Error('Usage: check-ui-strings.mjs [--source <directory>]')
  sourceRoot = resolve(args[++index])
}

async function sourceFiles(directory) {
  const files = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await sourceFiles(path)))
    else if (
      entry.isFile() &&
      (entry.name.endsWith('.tsx') || entry.name === 'tooltips.ts')
    )
      files.push(path)
  }
  return files
}

function normalized(value) {
  return value.replace(/\s+/gu, ' ').trim()
}

const tokens = ts.createSourceFile(
  'display-tokens.ts',
  await readFile(
    new URL('../packages/core/src/ui/display-tokens.ts', import.meta.url),
    'utf8',
  ),
  ts.ScriptTarget.Latest,
  true,
)
for (const statement of tokens.statements) {
  if (
    !ts.isVariableStatement(statement) ||
    !statement.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    ) ||
    !(statement.declarationList.flags & ts.NodeFlags.Const) ||
    statement.declarationList.declarations.some(
      (declaration) =>
        !ts.isIdentifier(declaration.name) ||
        !declaration.initializer ||
        !ts.isStringLiteral(declaration.initializer),
    )
  )
    throw new Error(
      'display-tokens.ts must contain only exported string constants, never helpers',
    )
}

function literals(sourceText, canvasHover = false) {
  const found = []
  const source = ts.createSourceFile(
    'screen.tsx',
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  const attributes = new Set([
    'title',
    'aria-label',
    'placeholder',
    'label',
    'alt',
    'data-tooltip-label',
    'data-tooltip-detail',
    'fallback',
  ])
  const displayed = (node) => {
    if (!node) return
    if (ts.isStringLiteralLike(node)) {
      const value = normalized(node.text)
      if (/[A-Za-z]/u.test(value)) found.push(`expression:${value}`)
    } else if (ts.isConditionalExpression(node)) {
      displayed(node.whenTrue)
      displayed(node.whenFalse)
    } else if (
      ts.isBinaryExpression(node) &&
      [
        ts.SyntaxKind.QuestionQuestionToken,
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.AmpersandAmpersandToken,
      ].includes(node.operatorToken.kind)
    ) {
      if (node.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken)
        displayed(node.left)
      displayed(node.right)
    } else if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node)
    ) {
      displayed(node.expression)
    }
  }
  const visit = (node) => {
    if (
      canvasHover &&
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node))
    ) {
      const parent = node.parent
      const technical =
        ts.isImportDeclaration(parent) ||
        ts.isExportDeclaration(parent) ||
        ts.isLiteralTypeNode(parent) ||
        /^(?:canvas\.|widgetSummary\.|saveTargetWidget\.|nodeHelp\.)[\w.]*$/u.test(
          node.text,
        ) ||
        (ts.isBinaryExpression(parent) &&
          [
            ts.SyntaxKind.EqualsEqualsEqualsToken,
            ts.SyntaxKind.ExclamationEqualsEqualsToken,
          ].includes(parent.operatorToken.kind))
      // Single-token discriminants and field ids are protocol data, not prose.
      const identifiers = new Set([
        'min',
        'max',
        'step',
        'fixed',
        'increment',
        'decrement',
        'randomize',
        'zip',
        'input',
        'output',
        'skip',
        'omit',
        'accept',
        'fail',
        'stale',
        'expected',
        'core.saveTarget',
        'suffix',
      ])
      if (
        !technical &&
        /[A-Za-z]/u.test(node.text) &&
        !identifiers.has(node.text)
      )
        found.push(`hover:${node.text}`)
    }
    if (ts.isJsxText(node)) {
      const value = normalized(node.text)
      if (/[A-Za-z]/u.test(value)) found.push(`text:${value}`)
    } else if (
      ts.isJsxAttribute(node) &&
      attributes.has(node.name.text) &&
      node.initializer &&
      ts.isStringLiteral(node.initializer)
    ) {
      const value = normalized(node.initializer.text)
      if (/[A-Za-z]/u.test(value))
        found.push(`attribute:${node.name.text}:${value}`)
    }
    if (
      ts.isJsxExpression(node) &&
      (ts.isJsxElement(node.parent) ||
        ts.isJsxFragment(node.parent) ||
        (ts.isJsxAttribute(node.parent) &&
          attributes.has(node.parent.name.text)))
    )
      displayed(node.expression)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found.sort()
}

const catalogs = await Promise.all(
  ['en', 'zh'].map(async (locale) => [
    locale,
    JSON.parse(
      await readFile(
        new URL(`../packages/app/src/locales/${locale}.json`, import.meta.url),
        'utf8',
      ),
    ),
  ]),
)
const keys = new Set(catalogs.flatMap(([, catalog]) => Object.keys(catalog)))
const missingKeys = catalogs.flatMap(([locale, catalog]) =>
  [...keys]
    .filter((key) => !Object.hasOwn(catalog, key))
    .map((key) => `  ${locale}: ${key}`),
)
if (missingKeys.length > 0) {
  console.error(
    `Locale catalogs must have the same keys:\n${missingKeys.join('\n')}`,
  )
  process.exit(1)
}

const snapshot = {}
for (const file of (await sourceFiles(sourceRoot)).sort()) {
  const found = literals(
    await readFile(file, 'utf8'),
    file.endsWith('/tooltips.ts'),
  )
  if (found.length > 0)
    snapshot[relative(sourceRoot, file).replaceAll('\\', '/')] = found
}

const unlisted = Object.entries(snapshot).flatMap(([path, current]) =>
  current.map((literal) => `  ${path}: ${literal}`),
)
if (unlisted.length > 0) {
  console.error('Hardcoded UI strings must use locale catalog keys:')
  for (const literal of unlisted) console.error(literal)
  console.error('Migrate literals to catalog keys.')
  process.exit(1)
}
