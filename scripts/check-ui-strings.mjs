// Displayed text uses locale keys or display-tokens constants. Scan app and UI
// .ts/.tsx sources, JSX display sinks, Diagnostic messages, status/failure calls
// and display contracts, following immutable aliases, tables and function returns.
// Count each source literal/template once, even when several displays use it.
// Known limit: this bounded walk does not substitute call arguments or follow
// external function bodies. Solid signal writes contribute through displayed reads.
// This is not proof that all displayed text is translated. Error prose is rejected
// at the display sinks below; technical Log/Details payloads remain ordinary data.
import { readFile, readdir } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repository = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(name)
  return index < 0 ? fallback : args[index + 1]
}
const roots = args.includes('--source')
  ? [resolve(option('--source'))]
  : ['packages/app/src', 'packages/ui/src'].map((path) =>
      resolve(repository, path),
    )

async function sourceFiles(directory) {
  const files = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await sourceFiles(path)))
    else if (/\.(?:ts|tsx)$/u.test(entry.name) && !entry.name.endsWith('.d.ts'))
      files.push(path)
  }
  return files
}

// These are display fields, not every string-valued prop (ids, URLs, state
// discriminants, code and editable values remain ordinary data).
const displayFields = new Set(
  `
  title subtitle description label labels labelContent name displayName text lines lineDetails alternatives
  message errorText error detail details accessibleName accessibleDescription
  aria-label aria-valuetext ariaLabel placeholder alt data-tooltip-label
  data-tooltip-detail tooltip fallback children heading body caption note notice
  hint help problem reason disabledReason unavailableReason consequence outcome
  actionLabel addLabel cancelLabel clearLabel clearSearchLabel closeLabel closedLabel
  copyDetailsLabel copyIdLabel defaultLabel defaultText detailsLabel dismissLabel
  downloadingLabel earlierLabel empty emptyLabel errorLabel fieldLabel groupsLabel
  hereLabel historyLabel inputLabel invalidMessage itemLabel limitLabel listLabel
  loadingLabel menuLabel menuName missingLabel moreLabel mountProblem mountText
  moveLabel newLabel noneLabel pendingLabel pendingMessage prefixProblem progressLabel
  readyLabel recentTitle recordingLabel removeLabel resetLabel resizeLabel roundLabel
  rowName savedLabel searchLabel selectedLabel shortLabel shortcutLabel showOnCanvasLabel
  stopLabel summary triggerName unknownLabel warning wireCountLabel
`
    .trim()
    .split(/\s+/u),
)

const appContracts = new Set([
  'AppCommand',
  'AppMenuAction',
  'SettingDefinition',
  'SettingOption',
  'PanelDescriptor',
  'PanelHeaderAction',
  'PanelIndicator',
  'WorkflowTabItem',
  'WorkflowTabsProps',
  'PageKind',
  'PageTabDescriptor',
  'CollectionPanelState',
])
const coreContracts = new Set([
  'CollectionEntry',
  'CollectionPage',
  'CollectionSource',
  'MenuItemBase',
  'MenuActionItem',
  'MenuSubmenuItem',
  'ExtensionCommand',
  'ExtensionPanel',
  'ExtensionPage',
  'SearchResult',
  'SearchProvider',
  'SearchFilter',
])

const files = (await Promise.all(roots.map(sourceFiles))).flat().sort()
const configFile = ts.readConfigFile(
  resolve(repository, 'packages/app/tsconfig.json'),
  ts.sys.readFile,
)
if (configFile.error)
  throw new Error(
    ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'),
  )
const config = ts.parseJsonConfigFileContent(
  configFile.config,
  ts.sys,
  resolve(repository, 'packages/app'),
)
const program = ts.createProgram(files, config.options)
const checker = program.getTypeChecker()
const stringsDeclaration = program
  .getSourceFile(resolve(repository, 'packages/ui/src/strings.tsx'))
  ?.statements.find(
    (node) =>
      (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) &&
      node.name.text === 'ProductStrings',
  )
const stringsContract =
  stringsDeclaration && checker.getTypeAtLocation(stringsDeclaration)
const scanned = new Set(files)
const found = new Map()
const rawDisplays = new Map()
const displayDeclarations = new Set()
const directDisplayDeclarations = new Set()
const nativeDisplayFields = new Set([
  'title',
  'aria-label',
  'aria-valuetext',
  'placeholder',
  'alt',
  'label',
  'data-tooltip-label',
  'data-tooltip-detail',
])

const signalValues = new Map()
const signalWrites = new Map()
for (const file of files) {
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isArrayBindingPattern(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer)
    ) {
      const factory = checker.getResolvedSignature(
        node.initializer,
      )?.declaration
      if (
        factory?.name?.getText() === 'createSignal' &&
        factory.getSourceFile().fileName.includes('/solid-js/')
      ) {
        const [getter, setter] = node.name.elements
        if (getter && ts.isBindingElement(getter)) {
          const values = [node.initializer.arguments[0]]
          signalValues.set(checker.getSymbolAtLocation(getter.name), values)
          if (setter && ts.isBindingElement(setter))
            signalWrites.set(checker.getSymbolAtLocation(setter.name), values)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(program.getSourceFile(file))
}
for (const file of files) {
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      let expression = node.expression
      const seen = new Set()
      while (ts.isIdentifier(expression) && !seen.has(expression)) {
        seen.add(expression)
        const values = signalWrites.get(checker.getSymbolAtLocation(expression))
        if (values) {
          values.push(node.arguments[0])
          break
        }
        expression = localInitializer(expression)
        if (!expression) break
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(program.getSourceFile(file))
}

function discoveredDisplay(node) {
  return (
    checker
      .getSymbolAtLocation(node)
      ?.declarations?.some((declaration) =>
        displayDeclarations.has(declaration),
      ) ?? false
  )
}

function hasStringsContract(type, seen = new Set()) {
  if (type === stringsContract) return true
  if (seen.has(type)) return false
  seen = new Set(seen).add(type)
  return (
    type.aliasTypeArguments?.some((argument) =>
      hasStringsContract(argument, seen),
    ) ?? false
  )
}

// The characters a literal or template always shows, without its substitutions.
function fixedText(node) {
  if (ts.isTemplateExpression(node))
    return [node.head, ...node.templateSpans.map((span) => span.literal)]
      .map((part) => part.text)
      .join('')
  return ts.isStringLiteralLike(node) || ts.isJsxText(node)
    ? node.text
    : node.getText()
}

// Text has a letter. Punctuation, separators, number and clock formats and
// hex colors read the same in every locale, so they stay inline.
function isText(text) {
  return (
    /\p{L}/u.test(text) &&
    !/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu.test(text.trim())
  )
}

function record(node) {
  if (!node.getText().trim() || !scanned.has(node.getSourceFile().fileName))
    return
  if (!isText(fixedText(node))) return
  const path = relative(repository, node.getSourceFile().fileName).replaceAll(
    '\\',
    '/',
  )
  if (!found.has(path)) found.set(path, new Map())
  found.get(path).set(node.pos, node)
}

function rawDisplay(node) {
  if (!scanned.has(node.getSourceFile().fileName)) return
  for (
    let parent = node.parent;
    parent && !ts.isFunctionLike(parent);
    parent = parent.parent
  )
    if (
      ts.isPropertyAssignment(parent) &&
      ['data', 'detail', 'cause'].includes(parent.name.getText())
    )
      return
  const visit = (part) => {
    if (ts.isFunctionLike(part)) return
    if (
      ts.isPropertyAssignment(part) &&
      ['data', 'detail', 'cause'].includes(part.name.getText())
    )
      return
    const field = ts.isPropertyAccessExpression(part)
      ? part.name.text
      : ts.isElementAccessExpression(part) &&
          ts.isStringLiteralLike(part.argumentExpression)
        ? part.argumentExpression.text
        : undefined
    if (['message', 'serverMessage', 'serverError'].includes(field)) {
      const type = checker.getTypeAtLocation(part.expression)
      const members = type.isUnion() ? type.types : [type]
      const value = ts.isAsExpression(part.expression)
        ? part.expression.expression
        : part.expression
      const declaration = checker.getSymbolAtLocation(value)?.valueDeclaration
      const caught =
        declaration &&
        (ts.isCatchClause(declaration.parent) ||
          (ts.isParameter(declaration) &&
            (declaration.type !== undefined ||
              (ts.isCallExpression(declaration.parent.parent) &&
                ts.isPropertyAccessExpression(
                  declaration.parent.parent.expression,
                ) &&
                declaration.parent.parent.expression.name.text === 'catch'))))
      const error =
        (caught && members.some((member) => member.getProperty('stack'))) ||
        (ts.isPropertyAccessExpression(part.expression) &&
          checker
            .getSymbolAtLocation(part.expression.name)
            ?.declarations?.some(
              (declaration) =>
                enclosingContract(declaration) === 'HistoryRunRecord',
            ))
      if (error) rawDisplays.set(part, part)
    }
    if (
      ts.isCallExpression(part) &&
      part.expression.getText() === 'String' &&
      part.arguments.some((argument) => {
        const declaration =
          checker.getSymbolAtLocation(argument)?.valueDeclaration
        return declaration && ts.isCatchClause(declaration.parent)
      })
    )
      rawDisplays.set(part, part)
    ts.forEachChild(part, visit)
  }
  visit(node)
}

function enclosingContract(declaration) {
  for (let node = declaration.parent; node; node = node.parent) {
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node))
      return node.name.text
  }
}

const declarationFields = new Map()

function displayDeclaration(declaration, field, forwarded = true) {
  if (forwarded && displayDeclarations.has(declaration)) return true
  const fields = declarationFields.get(declaration) ?? new Map()
  if (fields.has(field)) return fields.get(field)
  const path = declaration.getSourceFile().fileName.replaceAll('\\', '/')
  const contract = enclosingContract(declaration)
  const display =
    path.endsWith('/packages/ui/src/strings.tsx') ||
    (path.endsWith('/packages/core/src/diagnostics.ts') &&
      contract === 'Diagnostic' &&
      field === 'message') ||
    (path.includes('/packages/ui/src/') && displayFields.has(field)) ||
    (path.includes('/packages/app/src/') &&
      appContracts.has(contract) &&
      displayFields.has(field)) ||
    (path.includes('/packages/core/src/') &&
      coreContracts.has(contract) &&
      [
        'label',
        'description',
        'title',
        'subtitle',
        'detail',
        'text',
        'hint',
        'disabledReason',
        'name',
        'loadingLabel',
        'error',
        'badges',
        'kind',
      ].includes(field))
  fields.set(field, display)
  declarationFields.set(declaration, fields)
  return display
}

function localInitializer(identifier) {
  const symbol = ts.isShorthandPropertyAssignment(identifier.parent)
    ? checker.getShorthandAssignmentValueSymbol(identifier.parent)
    : checker.getSymbolAtLocation(identifier)
  const declaration = symbol?.valueDeclaration
  if (!declaration || !scanned.has(declaration.getSourceFile().fileName)) return
  // Show's child receives its truthy value, as an accessor unless keyed.
  // Trace when only if the child parameter itself reaches a text sink.
  if (ts.isParameter(declaration) && ts.isArrowFunction(declaration.parent)) {
    const expression = declaration.parent.parent
    const element = expression.parent
    if (
      ts.isJsxExpression(expression) &&
      ts.isJsxElement(element) &&
      element.openingElement.tagName.getText() === 'Show'
    ) {
      const when = element.openingElement.attributes.properties.find(
        (attribute) =>
          ts.isJsxAttribute(attribute) && attribute.name.text === 'when',
      )?.initializer
      if (when && ts.isJsxExpression(when)) return when.expression
    }
  }
  if (
    ts.isVariableDeclaration(declaration) &&
    ts.isVariableDeclarationList(declaration.parent) &&
    declaration.parent.flags & ts.NodeFlags.Const
  )
    return declaration.initializer
}

// References must lead to a local const or a literal container to contribute
// source text through displayed(); other contextual types do no useful work.
function traceableReference(node) {
  if (ts.isIdentifier(node)) return localInitializer(node) !== undefined
  if (ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node))
    return true
  if (
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  )
    return traceableReference(node.expression)
  if (ts.isConditionalExpression(node))
    return (
      traceableReference(node.whenTrue) || traceableReference(node.whenFalse)
    )
  if (ts.isBinaryExpression(node))
    return traceableReference(node.left) || traceableReference(node.right)
  return false
}

let displayPathCache = new Map()
const contextualTypes = new Map()

function displayPaths(type, seen = new Set()) {
  if (type.flags & ts.TypeFlags.Primitive) return []
  const cached = seen.size === 0 && displayPathCache.get(type)
  if (cached) return cached
  const root = seen.size === 0
  if (seen.has(type)) return []
  seen = new Set(seen).add(type)
  let paths
  if (hasStringsContract(type))
    paths = checker.getPropertiesOfType(type).map((property) => [property.name])
  else if (type.isUnion())
    paths = type.types.flatMap((member) => displayPaths(member, seen))
  else
    paths = checker
      .getPropertiesOfType(type)
      .flatMap((property) =>
        property.declarations?.some((declaration) =>
          displayDeclaration(declaration, property.name),
        )
          ? [[property.name]]
          : [],
      )
  if (!hasStringsContract(type) && !type.isUnion()) {
    for (const kind of [ts.IndexKind.Number, ts.IndexKind.String]) {
      const indexed = checker.getIndexTypeOfType(type, kind)
      if (indexed)
        paths.push(
          ...displayPaths(indexed, seen).map((path) => [undefined, ...path]),
        )
    }
  }
  if (root) displayPathCache.set(type, paths)
  return paths
}

// `path` selects a display member through an alias or table. An unknown table
// index visits each value, never the keys or unrelated members of those values.
function displayed(node, path = [], seen = new Set(), contract = false) {
  if (!node || seen.has(node)) return
  seen = new Set(seen).add(node)
  if (
    path.length === 0 &&
    (ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node) ||
      ts.isCallExpression(node) ||
      ts.isTemplateExpression(node))
  )
    rawDisplay(node)
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSpreadElement(node)
  ) {
    displayed(node.expression, path, seen, contract)
  } else if (ts.isIdentifier(node)) {
    const values = signalValues.get(checker.getSymbolAtLocation(node))
    if (values)
      for (const value of values) displayed(value, path, seen, contract)
    else displayed(localInitializer(node), path, seen, contract)
  } else if (ts.isCallExpression(node)) {
    const values = signalValues.get(
      checker.getSymbolAtLocation(node.expression),
    )
    if (values) {
      for (const value of values) displayed(value, path, seen, contract)
      return
    }
    if (ts.isIdentifier(node.expression)) {
      const initializer = localInitializer(node.expression)
      if (initializer && ts.isCallExpression(initializer)) {
        const factory = checker.getResolvedSignature(initializer)?.declaration
        if (
          factory?.name?.getText() === 'createMemo' &&
          factory.getSourceFile().fileName.includes('/solid-js/')
        ) {
          displayed(initializer.arguments[0], path, seen, contract)
          return
        }
      }
      displayed(initializer, path, seen, contract)
    }
    const declaration = checker.getResolvedSignature(node)?.declaration
    if (declaration && scanned.has(declaration.getSourceFile().fileName))
      displayed(declaration, path, seen, contract)
  } else if (ts.isPropertyAccessExpression(node)) {
    if (path.length === 0) {
      for (const declaration of checker.getSymbolAtLocation(node.name)
        ?.declarations ?? [])
        if (
          declaration
            .getSourceFile()
            .fileName.replaceAll('\\', '/')
            .includes('/packages/ui/src/')
        ) {
          displayDeclarations.add(declaration)
          if (seen.size === 1) directDisplayDeclarations.add(declaration)
        }
    }
    displayed(
      node.expression,
      [node.name.text, ...path],
      seen,
      path.length > 0 && contract,
    )
  } else if (ts.isElementAccessExpression(node)) {
    const index = node.argumentExpression
    displayed(
      node.expression,
      [
        ts.isStringLiteralLike(index) || ts.isNumericLiteral(index)
          ? index.text
          : undefined,
        ...path,
      ],
      seen,
      path.length > 0 && contract,
    )
  } else if (ts.isConditionalExpression(node)) {
    displayed(node.whenTrue, path, seen, contract)
    displayed(node.whenFalse, path, seen, contract)
  } else if (
    ts.isBinaryExpression(node) &&
    [
      ts.SyntaxKind.QuestionQuestionToken,
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.AmpersandAmpersandToken,
      ts.SyntaxKind.PlusToken,
    ].includes(node.operatorToken.kind)
  ) {
    if (node.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken)
      displayed(node.left, path, seen, contract)
    displayed(node.right, path, seen, contract)
  } else if (ts.isArrayLiteralExpression(node)) {
    const [index, ...rest] = path
    for (const [offset, value] of node.elements.entries())
      if (index === undefined || String(offset) === index)
        displayed(value, path.length ? rest : [], seen, contract)
  } else if (ts.isObjectLiteralExpression(node)) {
    const [field, ...rest] = path
    const type =
      checker.getContextualType(node) ?? checker.getTypeAtLocation(node)
    // Keyed failures carry a locale key and retry policy, not structured prose.
    // Keep their display fields (such as detail), never their key or cause.
    const displayMembers =
      node.properties.some(
        (property) => property.name && displayFields.has(property.name.text),
      ) ||
      (checker.getTypeAtLocation(node).getProperty('key') !== undefined &&
        checker.getTypeAtLocation(node).getProperty('retryable') !== undefined)
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property))
        displayed(property.expression, path, seen, contract)
      else if (
        ts.isPropertyAssignment(property) ||
        ts.isShorthandPropertyAssignment(property) ||
        ts.isGetAccessor(property)
      ) {
        const name = property.name.text
        if (field !== undefined && name !== field) continue
        // Inferred contracts and whole objects contribute display members,
        // not identifiers. Explicit field reads still follow the named field.
        // Other objects can be structured text such as a preview heading.
        if (
          (path.length === 0 || contract) &&
          displayMembers &&
          !displayFields.has(name) &&
          !checker
            .getPropertyOfType(type, name)
            ?.declarations?.some(
              (declaration) =>
                directDisplayDeclarations.has(declaration) ||
                displayDeclaration(declaration, name, false),
            )
        )
          continue
        if (ts.isGetAccessor(property)) {
          for (const statement of property.body?.statements ?? [])
            if (ts.isReturnStatement(statement))
              displayed(
                statement.expression,
                path.length ? rest : [],
                seen,
                contract,
              )
        } else
          displayed(
            ts.isShorthandPropertyAssignment(property)
              ? property.name
              : property.initializer,
            path.length ? rest : [],
            seen,
            contract,
          )
      }
    }
  } else if (
    path.length === 0 &&
    (ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node)) &&
    node.body
  ) {
    if (ts.isBlock(node.body)) {
      const returned = (statement) => {
        // A nested function contributes only when a displayed call reaches it.
        if (ts.isFunctionLike(statement)) return
        if (ts.isReturnStatement(statement))
          displayed(statement.expression, [], seen, contract)
        else ts.forEachChild(statement, returned)
      }
      for (const statement of node.body.statements) returned(statement)
    } else displayed(node.body, [], seen, contract)
  } else if (
    path.length === 0 &&
    (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node))
  ) {
    record(node)
  }
}

// Discover forwarded UI props before resolving their consumers' contracts.
for (const contracts of [false, true]) {
  let previousDeclarations
  do {
    previousDeclarations =
      displayDeclarations.size + directDisplayDeclarations.size
    displayPathCache = new Map()
    for (const file of files) {
      const source = program.getSourceFile(file)
      const visit = (node) => {
        if (
          contracts &&
          (ts.isObjectLiteralExpression(node) ||
            ts.isArrayLiteralExpression(node) ||
            ((ts.isIdentifier(node) ||
              ts.isPropertyAccessExpression(node) ||
              ts.isElementAccessExpression(node)) &&
              (node.parent.name !== node ||
                ts.isShorthandPropertyAssignment(node.parent)) &&
              traceableReference(node)))
        ) {
          if (!contextualTypes.has(node))
            contextualTypes.set(node, checker.getContextualType(node))
          const type = contextualTypes.get(node)
          if (type)
            for (const path of displayPaths(type))
              displayed(node, path, new Set(), true)
        }
        if (
          ts.isCallExpression(node) &&
          checker
            .getResolvedSignature(node)
            ?.declaration?.getSourceFile()
            .fileName.replaceAll('\\', '/')
            .endsWith('/packages/core/src/diagnostics.ts')
        )
          displayed(node.arguments[3])
        if (ts.isJsxText(node)) record(node)
        if (ts.isCallExpression(node)) {
          const name = ts.isPropertyAccessExpression(node.expression)
            ? node.expression.name.text
            : ts.isIdentifier(node.expression)
              ? node.expression.text
              : undefined
          if (name === 'showTransientStatus') displayed(node.arguments[0])
          if (
            /^set.*(?:Error|Failure|Refusal)$/.test(name ?? '') ||
            name === 'refuse'
          )
            for (const argument of node.arguments) rawDisplay(argument)
          if (name === 'message' || name === 't' || name === 'tNames')
            for (const argument of node.arguments.slice(1)) rawDisplay(argument)
          if (name === 'dropRefused') displayed(node.arguments[1])
          if (
            name === 'show' &&
            checker
              .getResolvedSignature(node)
              ?.declaration?.getSourceFile()
              .fileName.replaceAll('\\', '/')
              .endsWith('/packages/ui/src/messages.tsx')
          )
            displayed(node.arguments[1])
          if (name === 'failureMessage' || name === 'pageLoadFailure')
            displayed(node.arguments[1])
          if (name === 'pageLoadFailure') displayed(node.arguments[2])
        }
        if (
          ts.isJsxAttribute(node) &&
          (nativeDisplayFields.has(node.name.text) ||
            (node.parent.parent.tagName.getText().match(/^[A-Z]/u) &&
              (displayFields.has(node.name.text) ||
                discoveredDisplay(node.name)))) &&
          node.initializer
        ) {
          displayed(
            ts.isJsxExpression(node.initializer)
              ? node.initializer.expression
              : node.initializer,
          )
        }
        if (
          ts.isJsxExpression(node) &&
          (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))
        )
          displayed(node.expression)
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
  } while (
    displayDeclarations.size + directDisplayDeclarations.size !==
    previousDeclarations
  )
}

const tokens =
  program.getSourceFile(
    resolve(repository, 'packages/core/src/ui/display-tokens.ts'),
  ) ??
  ts.createSourceFile(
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
if (missingKeys.length)
  throw new Error(
    `Locale catalogs must have the same keys:\n${missingKeys.join('\n')}`,
  )

// Shared summary boundaries classify codes/statuses; remote prose belongs in
// technical Details or Log, never in the sentence returned by these helpers.
const failureBoundaries = new Set([
  'failureMessage',
  'failureReason',
  'requestFailureReason',
])
const failureSources = new Set([
  ...files,
  resolve(repository, 'packages/client/src/request-failure.ts'),
])
const rawFailures = new Map()
for (const source of program.getSourceFiles()) {
  if (!failureSources.has(source.fileName)) continue
  for (const declaration of source.statements) {
    if (
      !ts.isFunctionDeclaration(declaration) ||
      !failureBoundaries.has(declaration.name?.text) ||
      !declaration.body
    )
      continue
    const inspect = (node) => {
      const field = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : ts.isElementAccessExpression(node) &&
            ts.isStringLiteralLike(node.argumentExpression)
          ? node.argumentExpression.text
          : undefined
      if (['message', 'serverMessage', 'serverError', 'body'].includes(field)) {
        const path = relative(repository, source.fileName).replaceAll('\\', '/')
        const line =
          source.getLineAndCharacterOfPosition(node.getStart()).line + 1
        rawFailures.set(declaration, `${path}:${line} ${declaration.name.text}`)
      }
      ts.forEachChild(node, inspect)
    }
    inspect(declaration.body)
  }
}
if (rawFailures.size) {
  console.error(
    `UI failure boundaries: ${rawFailures.size} helpers read raw error prose. Use declared codes/statuses and locale keys.`,
  )
  for (const site of rawFailures.values()) console.error(`  ${site}`)
  process.exit(1)
}

if (rawDisplays.size) {
  console.error(
    `UI failure summaries: ${rawDisplays.size} raw error projections. Use keyed summaries; keep technical prose in Details or Log.`,
  )
  for (const node of rawDisplays.values()) {
    const source = node.getSourceFile()
    const path = relative(repository, source.fileName).replaceAll('\\', '/')
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
    console.error(`  ${path}:${line} ${node.getText()}`)
  }
  process.exit(1)
}

const counts = Object.fromEntries(
  [...found]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, nodes]) => [path, nodes.size]),
)
if (found.size) {
  for (const [path, count] of Object.entries(counts)) {
    console.error(
      `${path}: ${count} displayed literals/templates. Use locale catalog keys.`,
    )
    for (const node of found.get(path).values()) {
      const line =
        node.getSourceFile().getLineAndCharacterOfPosition(node.getStart())
          .line + 1
      console.error(
        `  ${line}: ${node.getText().replace(/\s+/gu, ' ').slice(0, 160)}`,
      )
    }
  }
  process.exit(1)
}
console.log('UI strings: no displayed literals/templates')
