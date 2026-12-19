import { readFile, readdir } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse } from 'parse5'
import postcss from 'postcss'
import ts from 'typescript'

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const stylesheet = resolve(repository, 'packages/ui/styles.css')
const primitiveTags = new Map(
  [
    ['controls.tsx', new Set(['button', 'input', 'textarea'])],
    ['number-input.tsx', new Set(['button', 'input'])],
    ['color-input.tsx', new Set(['button'])],
    ['select.tsx', new Set(['button', 'input'])],
    ['canvas-field.tsx', new Set(['button', 'input'])],
    ['canvas-list.tsx', new Set(['button', 'input'])],
    ['fixes-notice.tsx', new Set(['button'])],
    ['canvas-save-target.tsx', new Set(['button', 'input'])],
    ['problem-box.tsx', new Set(['button'])],
    ['layout.tsx', new Set(['button'])],
    ['menu.tsx', new Set(['button'])],
    ['dock-tabs.tsx', new Set(['button'])],
    ['resize.tsx', new Set(['button'])],
    ['messages.tsx', new Set(['dialog'])],
    ['modal-surface.tsx', new Set(['dialog', 'button'])],
    ['search.tsx', new Set(['button', 'input'])],
  ].map(([file, tags]) => [resolve(repository, 'packages/ui/src', file), tags]),
)
const controls = new Set(['button', 'input', 'textarea', 'select', 'dialog'])
const colorLiteral =
  /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\s*\(/iu
const colorProperty =
  /^(?:color|background(?:-color)?|(?:border|outline)(?:-(?:top|right|bottom|left|block|inline|start|end|color|width|style))*|fill|stroke|(?:box|text)-shadow|accent-color|caret-color|text-decoration-color)$/u
// Navigation and exclusive choices are selections, not independent toggles.
const pressedSelections = new Set([
  ":is(.left-sidebar, .left-sidebar .sidebar-toggle-group) > .dinkster-button[aria-pressed='true']",
  ".dinkster-editor-preview[data-page='projects'] .dinkster-editor-preview-rail .dinkster-button[data-icon-only][aria-pressed='true']",
  ".dinkster-canvas-side-mode[aria-pressed='true']",
  ".dinkster-problem-group .dinkster-button[aria-pressed='true']",
  ".dinkster-problem-group .dinkster-button[aria-pressed='true']:is(:hover, :active)",
  ".region-control button[aria-pressed='true']",
  ".region-role-controls button[aria-pressed='true']",
  ".execution-log-level-toggle[aria-pressed='true']",
  ".asset-view-switch [aria-pressed='true']",
  ".asset-models .dinkster-models .dinkster-row:has(> .dinkster-row-heading > .dinkster-row-main[aria-pressed='true'])",
  ".asset-models .dinkster-models .dinkster-row-details .dinkster-row:has(> .dinkster-row-heading > .dinkster-row-main[aria-pressed='true'])",
])
const sharedFontShorthand =
  /^(?:(?:normal|italic|var\(--dinkster-weight-(?:regular|bold)\))\s+)?var\(--dinkster-type-[\w-]+-size\)(?:\s*\/\s*(?:var\(--dinkster-type-[\w-]+-line\)|(?:\d*\.)?\d+))?\s+var\(--dinkster-font-(?:family|mono)\)$/u
// #1026 excludes the node/widget inventory, not host selectors in these files.
const nodeWidgetFonts = new Map([
  ['packages/ui/app-styles/styles/canvas.css', /^\.node-(?:output-|model3d-)/u],
  ['packages/ui/app-styles/styles/editors.css', /^\.(?:curve-|glsl-)/u],
  ['packages/ui/app-styles/video-preview.css', /^\.video-preview\b/u],
])
const memberName = (node) =>
  ts.isPropertyAccessExpression(node)
    ? node.name.text
    : ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression)
      ? node.argumentExpression.text
      : undefined
const geometry = new Set([
  'zIndex',
  'left',
  'top',
  'right',
  'bottom',
  'width',
  'height',
  'maxWidth',
  'maxHeight',
  'minWidth',
  'minHeight',
  'scale',
  'webkitLineClamp',
])

export async function checkDesignSystem(args = []) {
  const sources = []
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== '--source' || !args[index + 1])
      throw new Error(
        'Usage: check-design-system.mjs [--source <directory>]...',
      )
    sources.push(resolve(args[++index]))
  }
  if (!sources.length)
    sources.push(
      resolve(repository, 'packages/ui/src'),
      resolve(repository, 'packages/ui/gallery'),
      resolve(repository, 'packages/site/src'),
    )

  let appProgram
  function appSource(path) {
    if (!appProgram) {
      const directory = resolve(repository, 'packages/app')
      const config = ts.readConfigFile(
        resolve(directory, 'tsconfig.json'),
        ts.sys.readFile,
      )
      const parsed = ts.parseJsonConfigFileContent(
        config.config,
        ts.sys,
        directory,
      )
      appProgram = ts.createProgram(parsed.fileNames, parsed.options)
      appProgram.getTypeChecker()
    }
    return appProgram.getSourceFile(path)
  }
  const problems = []
  const report = (path, line, message) =>
    problems.push(`${relative(repository, path)}:${line}: ${message}`)
  const css = postcss.parse(await readFile(stylesheet, 'utf8'), {
    from: stylesheet,
  })
  const classes = new Set()
  css.walkRules((rule) => {
    for (const match of rule.selector.matchAll(/\.([a-zA-Z_][\w-]*)/gu))
      classes.add(match[1])
  })
  const appStylesRoot = resolve(repository, 'packages/ui/app-styles')
  const appStyles = new Map()
  const appClasses = new Set(classes)
  async function readAppStyles(path) {
    if (appStyles.has(path)) return
    const tree = postcss.parse(await readFile(path, 'utf8'), { from: path })
    appStyles.set(path, tree)
    tree.walkRules((rule) => {
      for (const match of rule.selector.matchAll(/\.([a-zA-Z_][\w-]*)/gu))
        appClasses.add(match[1])
    })
    const imports = []
    tree.walkAtRules('import', (rule) => {
      const specifier = /^['"](.+\.css)['"]$/u.exec(rule.params)?.[1]
      const target = specifier && resolve(dirname(path), specifier)
      if (
        !target ||
        !ts
          .normalizePath(target)
          .startsWith(`${ts.normalizePath(appStylesRoot)}/`)
      )
        report(
          path,
          rule.source.start.line,
          'App stylesheet imports must stay in packages/ui/app-styles',
        )
      else imports.push(target)
    })
    for (const target of imports) await readAppStyles(target)
  }
  await readAppStyles(resolve(appStylesRoot, 'app.css'))
  const filledSurfaces = new Set()
  for (const tree of [css, ...appStyles.values()]) {
    tree.walkRules((rule) => {
      if (
        !rule.nodes.some(
          (node) =>
            node.type === 'decl' &&
            /^(?:background|background-color)$/u.test(node.prop) &&
            /^var\(--dinkster-surface-[\w-]+\)$/u.test(node.value),
        )
      )
        return
      for (const selector of rule.selectors) {
        if (/^\.[\w-]+(?:\[[^\]]+\])*$/u.test(selector))
          filledSurfaces.add(selector)
      }
    })
  }
  const checkDeclarations = (tree, path, fontsOnly = false) => {
    const nodeWidget =
      fontsOnly &&
      nodeWidgetFonts.get(ts.normalizePath(relative(repository, path)))
    tree.walkAtRules(
      'import',
      (rule) =>
        !fontsOnly &&
        report(
          path,
          rule.source.start.line,
          'Stylesheet imports are outside the shared stylesheet',
        ),
    )
    tree.walkDecls((declaration) => {
      const property = declaration.prop.toLowerCase()
      const value = declaration.value
      const line = declaration.source.start.line
      if (
        /^(?:border|outline)$/u.test(property) &&
        !/^(?:none|0(?:px)?(?:\s.*)?)$/u.test(value) &&
        !/\b(?:transparent|none|hidden)\b/u.test(value) &&
        declaration.parent.type === 'rule' &&
        declaration.parent.selectors.some(
          (selector) =>
            /[\s>]fieldset(?:\[[^\]]+\])?$/u.test(selector) &&
            [...filledSurfaces].some((surface) =>
              selector.startsWith(`${surface} `),
            ),
        )
      )
        report(
          path,
          line,
          'Fieldsets inside filled surfaces must be borderless; use a heading and plain rows',
        )
      if (
        colorProperty.test(property) &&
        !/-(?:width|style)$/u.test(property) &&
        declaration.parent.type === 'rule' &&
        declaration.parent.selectors.some(
          (selector) =>
            /\[aria-pressed\s*=\s*(['"]?)true\1\s*\]/u.test(selector) &&
            !pressedSelections.has(selector.replaceAll('"', "'").trim()),
        )
      ) {
        const rest = value
          .replace(/var\(--dinkster-accent-[\w-]+\)/gu, '')
          .replace(/[+-]?(?:\d*\.)?\d+(?:px|em|rem|%)?/gu, '')
          .replace(
            /\b(?:transparent|currentcolor|none|solid|dashed|dotted|inset)\b/giu,
            '',
          )
        if (
          /[a-z#]/iu.test(rest) ||
          (property === 'color' &&
            value !== 'var(--dinkster-accent-foreground)')
        )
          report(
            path,
            line,
            'Pressed toggle colors must use cyan accent tokens',
          )
      }
      if (
        nodeWidget &&
        declaration.parent.type === 'rule' &&
        declaration.parent.selector
          .split(',')
          .every((selector) => nodeWidget.test(selector.trim()))
      )
        return
      if (!fontsOnly && property.startsWith('--'))
        report(
          path,
          line,
          'Define tokens in branding/tokens, not the component stylesheet',
        )
      if (!fontsOnly && colorLiteral.test(value))
        report(path, line, 'Literal color; use a shared token')
      if (property === 'font-size' || property === 'font') {
        if (
          !/^(?:var\(--dinkster-[\w-]+\)|inherit|initial|unset|revert)$/u.test(
            value,
          ) &&
          !(property === 'font' && sharedFontShorthand.test(value))
        )
          report(path, line, 'Literal font size; use a shared type token')
      }
      if (!fontsOnly && colorProperty.test(property)) {
        // After token references, only color-independent CSS grammar remains.
        const rest = value
          .replace(/var\(--dinkster-[\w-]+\)/gu, '')
          .replace(/[+-]?(?:\d*\.)?\d+(?:px|em|rem|vh|vw|%)?/gu, '')
          .replace(
            /\b(?:transparent|currentcolor|inherit|initial|unset|revert|none|solid|dashed|dotted|double|inset|outset|hidden)\b/giu,
            '',
          )
        if (/[a-z#]/iu.test(rest))
          report(path, line, 'Literal color or fallback; use a shared token')
      }
    })
  }
  checkDeclarations(css, stylesheet)

  async function visitDirectory(directory, shortcutsOnly = false) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.git'].includes(entry.name)) continue
      const path = resolve(directory, entry.name)
      if (entry.isDirectory()) await visitDirectory(path, shortcutsOnly)
      else if (/\.(?:[cm]?[jt]sx?|css|html|json)$/u.test(entry.name))
        await checkFile(path, shortcutsOnly)
    }
  }

  function checkParserReferences(source, path, lineOffset = 0) {
    const visit = (node) => {
      // Ban named references as well as calls to unenrolled parser APIs.
      if (
        (ts.isIdentifier(node) ||
          ts.isStringLiteralLike(node) ||
          ts.isTemplateLiteralToken(node)) &&
        /\b(?:parseHTMLUnsafe|setHTMLUnsafe|shadowrootmode)\b/iu.test(node.text)
      )
        report(
          path,
          source.getLineAndCharacterOfPosition(node.getStart(source)).line +
            lineOffset +
            1,
          'Unsafe HTML parsers and declarative shadow roots are outside runtime class validation; use enrolled DOM APIs',
        )
      ts.forEachChild(node, visit)
    }
    visit(source)
  }

  async function checkFile(path, shortcutsOnly) {
    const text = await readFile(path, 'utf8')
    if (path.endsWith('.json')) {
      // #1383 excludes the old consent dialog; #1345 owns the storage redraw.
      const deferred = new Set([
        'modelConsent.bytes',
        'storageSettings.bytes',
        'storageSettings.cleared',
      ])
      const appCatalog = /^packages\/app\/src\/locales\/(?:en|zh)\.json$/u.test(
        ts.normalizePath(relative(repository, path)),
      )
      for (const [key, value] of Object.entries(JSON.parse(text)))
        if (
          typeof value === 'string' &&
          /\{[^{}]+\}\s*(?:bytes\b|\u5b57\u8282)/iu.test(value) &&
          !(appCatalog && deferred.has(key))
        )
          report(
            path,
            1,
            'Byte sizes must use formatByteSize from @dinkster/core',
          )
      return
    }
    if (shortcutsOnly && path.endsWith('.css')) {
      const sourcePath = ts.normalizePath(relative(repository, path))
      if (
        sourcePath.startsWith('packages/app/src/') &&
        sourcePath !== 'packages/app/src/fonts.css'
      )
        report(path, 1, 'App styles belong in packages/ui/app-styles')
      if (
        ts
          .normalizePath(relative(repository, path))
          .startsWith('packages/ui/app-styles/')
      ) {
        if (!appStyles.has(path))
          report(
            path,
            1,
            'App styles must be imported by packages/ui/app-styles/app.css',
          )
        checkDeclarations(postcss.parse(text, { from: path }), path, true)
      }
      return
    }
    if (shortcutsOnly && !/\.[cm]?[jt]sx?$|\.html$/u.test(path)) return
    if (path.endsWith('.css')) {
      if (path !== stylesheet)
        report(path, 1, 'Styles belong in packages/ui/styles.css')
      checkDeclarations(postcss.parse(text, { from: path }), path)
      return
    }
    if (path.endsWith('.html')) {
      if (!shortcutsOnly && /<style\b|\bstyle\s*=/iu.test(text))
        report(path, 1, 'Inline styles are outside the shared stylesheet')
      const nodes = [parse(text, { sourceCodeLocationInfo: true })]
      while (nodes.length) {
        const node = nodes.pop()
        if (node.tagName === 'script')
          for (const child of node.childNodes ?? [])
            if (child.nodeName === '#text')
              checkParserReferences(
                ts.createSourceFile(
                  path,
                  child.value,
                  ts.ScriptTarget.Latest,
                  true,
                ),
                path,
                (child.sourceCodeLocation?.startLine ?? 1) - 1,
              )
        for (const attribute of node.attrs ?? []) {
          checkParserReferences(
            ts.createSourceFile(
              path,
              attribute.value,
              ts.ScriptTarget.Latest,
              true,
            ),
            path,
            (node.sourceCodeLocation?.attrs?.[attribute.name]?.startLine ?? 1) -
              1,
          )
          if (attribute.name === 'shadowrootmode')
            report(
              path,
              node.sourceCodeLocation?.attrs?.shadowrootmode?.startLine ?? 1,
              'Declarative shadow roots are outside runtime class validation',
            )
          if (attribute.name === 'class')
            checkClasses(
              attribute.value,
              path,
              node.sourceCodeLocation?.attrs?.class?.startLine ?? 1,
            )
        }
        nodes.push(...(node.childNodes ?? []))
        if (node.content) nodes.push(node.content)
      }
      if (
        !shortcutsOnly &&
        /<(?:button|input|textarea|select|dialog)\b/iu.test(text)
      )
        report(path, 1, 'Raw control; use a shared Product component')
      return
    }
    const app =
      shortcutsOnly &&
      ts
        .normalizePath(relative(repository, path))
        .startsWith('packages/app/src/')
    const source =
      (app && appSource(path)) ||
      ts.createSourceFile(
        path,
        text,
        ts.ScriptTarget.Latest,
        true,
        path.endsWith('.tsx') || path.endsWith('.jsx')
          ? ts.ScriptKind.TSX
          : ts.ScriptKind.TS,
      )
    const line = (node) =>
      source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
    const geometryNames = new Set(['productGeometry'])
    const geometryDeclarations = new Map()
    const collectGeometryDeclarations = (node) => {
      if (
        ts.isImportSpecifier(node) &&
        (node.propertyName ?? node.name).text === 'productGeometry'
      )
        geometryNames.add(node.name.text)
      if (
        (ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) &&
        node.name &&
        ts.isIdentifier(node.name)
      )
        geometryDeclarations.set(node.name.text, node)
      ts.forEachChild(node, collectGeometryDeclarations)
    }
    collectGeometryDeclarations(source)
    const checkedGeometry = new Set()
    const checkGeometry = (node) => {
      if (!node || checkedGeometry.has(node)) return
      checkedGeometry.add(node)
      if (ts.isObjectLiteralExpression(node)) {
        for (const property of node.properties) {
          if (ts.isSpreadAssignment(property))
            checkGeometry(property.expression)
          else if (ts.isPropertyAssignment(property)) {
            let value = property.initializer
            while (
              ts.isParenthesizedExpression(value) ||
              ts.isAsExpression(value) ||
              ts.isSatisfiesExpression(value)
            )
              value = value.expression
            if (
              ts.isStringLiteralLike(value) ||
              ts.isNumericLiteral(value) ||
              (ts.isPrefixUnaryExpression(value) &&
                ts.isNumericLiteral(value.operand))
            )
              report(
                path,
                line(property),
                'Fixed geometry value; use the shared stylesheet instead of productGeometry',
              )
          }
        }
      } else if (ts.isIdentifier(node)) {
        const declarations = app
          ? (appProgram.getTypeChecker().getSymbolAtLocation(node)
              ?.declarations ?? [])
          : [geometryDeclarations.get(node.text)]
        for (const declaration of declarations) checkGeometry(declaration)
      } else if (ts.isCallExpression(node)) {
        checkGeometry(node.expression)
      } else if (ts.isVariableDeclaration(node)) {
        checkGeometry(node.initializer)
      } else if (
        ts.isArrowFunction(node) ||
        ts.isFunctionExpression(node) ||
        ts.isFunctionDeclaration(node)
      ) {
        checkGeometry(node.body)
      } else if (ts.isBlock(node)) {
        const returns = (child) => {
          if (ts.isReturnStatement(child)) checkGeometry(child.expression)
          else if (!ts.isFunctionLike(child)) ts.forEachChild(child, returns)
        }
        ts.forEachChild(node, returns)
      } else if (ts.isConditionalExpression(node)) {
        checkGeometry(node.whenTrue)
        checkGeometry(node.whenFalse)
      } else if (
        ts.isParenthesizedExpression(node) ||
        ts.isAsExpression(node) ||
        ts.isSatisfiesExpression(node)
      ) {
        checkGeometry(node.expression)
      }
    }
    const visitGeometry = (node) => {
      if (
        ts.isJsxAttribute(node) &&
        geometryNames.has(node.name.getText(source).replace(/^use:/u, '')) &&
        node.initializer &&
        ts.isJsxExpression(node.initializer)
      )
        checkGeometry(node.initializer.expression)
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        geometryNames.has(node.expression.text)
      )
        checkGeometry(node.arguments[1])
      ts.forEachChild(node, visitGeometry)
    }
    visitGeometry(source)
    checkParserReferences(source, path)
    const shortcutSource = resolve(repository, 'packages/ui/src/shortcut.tsx')
    const checkRenderedShortcut = (node) => {
      if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) {
        if (/\b(?:Ctrl|Cmd|Alt|Shift|Meta)\+/iu.test(node.text))
          report(path, line(node), 'Shortcut text must use ProductShortcut')
      } else if (ts.isConditionalExpression(node)) {
        checkRenderedShortcut(node.whenTrue)
        checkRenderedShortcut(node.whenFalse)
      } else if (ts.isParenthesizedExpression(node)) {
        checkRenderedShortcut(node.expression)
      } else if (
        ts.isBinaryExpression(node) &&
        [
          ts.SyntaxKind.AmpersandAmpersandToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
          ts.SyntaxKind.PlusToken,
        ].includes(node.operatorToken.kind)
      ) {
        if (node.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken)
          checkRenderedShortcut(node.left)
        checkRenderedShortcut(node.right)
      }
    }
    const visitShortcut = (node) => {
      if (
        ts.isStringLiteralLike(node) &&
        (![
          'ContextMenu',
          'ProductSlider',
          'ProductNumberInput',
          'ModalSurface',
        ].includes(node.text) ||
          ts.isImportDeclaration(node.parent) ||
          ts.isExportDeclaration(node.parent) ||
          ts.isCallExpression(node.parent)) &&
        /(?:^|\/)(?:SuggestionSurface|ProductTabs|SearchSurface|ContextMenu|ProductSlider|ProductNumberInput|ModalSurface)(?:\.[cm]?[jt]sx?)?(?:[?#].*)?$/u.test(
          node.text,
        )
      )
        report(
          path,
          line(node),
          'App-local SuggestionSurface, ProductTabs, SearchSurface, ContextMenu, ProductSlider, ProductNumberInput and ModalSurface were removed; use ProductSuggestions, ProductTabs, ProductSearchInput, ProductCascadingMenu, ProductSlider, ProductNumberInput or ProductModalSurface from @dinkster/ui',
        )
      if (
        shortcutsOnly &&
        ts
          .normalizePath(relative(repository, path))
          .startsWith('packages/app/src/')
      ) {
        if (
          ts.isImportDeclaration(node) &&
          ts.isStringLiteralLike(node.moduleSpecifier)
        )
          checkStylesheetImport(node.moduleSpecifier.text, node)
        if (
          ts.isCallExpression(node) &&
          node.expression.kind === ts.SyntaxKind.ImportKeyword &&
          node.arguments[0] &&
          ts.isStringLiteralLike(node.arguments[0])
        )
          checkStylesheetImport(node.arguments[0].text, node)
      }
      if (path !== resolve(repository, 'packages/core/src/byte-size.ts')) {
        const unit = /^(?:[KMGT]i?B|B)$/u
        const unitTable =
          ts.isArrayLiteralExpression(node) &&
          node.elements.filter(
            (element) =>
              ts.isStringLiteralLike(element) && unit.test(element.text),
          ).length > 1
        const calculatedSize =
          ts.isTemplateExpression(node) &&
          node.templateSpans.some(
            (span) =>
              /^\s*(?:[KMGT]i?B|B)\b/u.test(span.literal.text) ||
              (path.endsWith('.tsx') && /^\s*bytes\b/u.test(span.literal.text)),
          )
        const concatenatedSize =
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
          ts.isStringLiteralLike(node.right) &&
          /^(?:[KMGT]i?B|B|bytes)$/u.test(node.right.text.trim())
        const renderedBytes =
          ts.isJsxText(node) &&
          /^\s*bytes\b/u.test(node.text) &&
          node.parent.children.some(
            (child, index, children) =>
              child === node &&
              index > 0 &&
              ts.isJsxExpression(children[index - 1]),
          )
        const localizedBytes =
          ts.isStringLiteralLike(node) &&
          /\{[^{}]+\}\s*bytes\b/iu.test(node.text)
        const localFormatter =
          (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) &&
          node.name &&
          /^(?:formatByteSize|formatBytes|formatScanBytes|formatSize)$/u.test(
            node.name.getText(source),
          ) &&
          (ts.isFunctionDeclaration(node) ||
            (node.initializer &&
              (ts.isArrowFunction(node.initializer) ||
                ts.isFunctionExpression(node.initializer))))
        if (
          unitTable ||
          calculatedSize ||
          concatenatedSize ||
          localFormatter ||
          renderedBytes ||
          localizedBytes
        )
          report(
            path,
            line(node),
            'Byte sizes must use formatByteSize from @dinkster/core',
          )
      }
      if (path !== shortcutSource) {
        if (
          (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
          node.tagName.getText(source) === 'kbd'
        )
          report(path, line(node), 'Shortcut keys must use ProductShortcut')
        if (
          ts.isStringLiteralLike(node) &&
          /\bdinkster-(?:key|window-action-shortcut)\b/u.test(node.text)
        )
          report(path, line(node), 'Shortcut chips belong to ProductShortcut')
        if (ts.isJsxText(node)) checkRenderedShortcut(node)
        else if (
          ts.isJsxExpression(node) &&
          (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)) &&
          node.expression
        )
          checkRenderedShortcut(node.expression)
      }
      ts.forEachChild(node, visitShortcut)
    }
    visitShortcut(source)
    if (shortcutsOnly) {
      if (app) checkAppClasses()
      return
    }
    function checkAppClasses() {
      const checker = appProgram.getTypeChecker()
      const forwarded = '\0'
      const componentParameter = (declaration) => {
        if (
          !ts.isParameter(declaration) ||
          declaration.parent.parameters?.[0] !== declaration
        )
          return false
        const owner = declaration.parent
        const name =
          owner.name ??
          (ts.isVariableDeclaration(owner.parent)
            ? owner.parent.name
            : undefined)
        return name && ts.isIdentifier(name) && /^[A-Z]/u.test(name.text)
      }
      const componentProps = (node) => {
        if (!ts.isIdentifier(node)) return false
        const declarations =
          checker.getSymbolAtLocation(node)?.declarations ?? []
        return declarations.some((declaration) => {
          if (componentParameter(declaration)) return true
          if (
            !ts.isBindingElement(declaration) ||
            !ts.isArrayBindingPattern(declaration.parent)
          )
            return false
          const binding = declaration.parent.parent
          const call = ts.isVariableDeclaration(binding) && binding.initializer
          if (!call || !ts.isCallExpression(call) || !call.arguments[0])
            return false
          const imported = checker.getSymbolAtLocation(call.expression)
            ?.declarations?.[0]
          if (
            !imported ||
            !ts.isImportSpecifier(imported) ||
            (imported.propertyName ?? imported.name).text !== 'splitProps'
          )
            return false
          const module = imported.parent.parent.parent.moduleSpecifier
          if (!ts.isStringLiteralLike(module) || module.text !== 'solid-js')
            return false
          return checker
            .getSymbolAtLocation(call.arguments[0])
            ?.declarations?.some(componentParameter)
        })
      }
      const combine = (left, right) =>
        left && right && left.flatMap((a) => right.map((b) => a + b))
      const values = (node) => {
        if (ts.isStringLiteralLike(node)) return [node.text]
        if (ts.isJsxExpression(node))
          return node.expression ? values(node.expression) : ['']
        if (
          ts.isParenthesizedExpression(node) ||
          ts.isAsExpression(node) ||
          ts.isNonNullExpression(node)
        )
          return values(node.expression)
        if (ts.isConditionalExpression(node)) {
          const yes = values(node.whenTrue),
            no = values(node.whenFalse)
          return yes && no && [...yes, ...no]
        }
        if (ts.isBinaryExpression(node)) {
          if (node.operatorToken.kind === ts.SyntaxKind.PlusToken)
            return combine(values(node.left), values(node.right))
          if (
            [
              ts.SyntaxKind.AmpersandAmpersandToken,
              ts.SyntaxKind.QuestionQuestionToken,
              ts.SyntaxKind.BarBarToken,
            ].includes(node.operatorToken.kind)
          ) {
            const left = values(node.left)
            if (!left) return undefined
            const result = []
            for (const value of left) {
              const takeRight =
                node.operatorToken.kind ===
                ts.SyntaxKind.AmpersandAmpersandToken
                  ? Boolean(value)
                  : node.operatorToken.kind ===
                      ts.SyntaxKind.QuestionQuestionToken
                    ? value == null
                    : !value
              if (takeRight) {
                const right = values(node.right)
                if (!right) return undefined
                result.push(...right)
              } else result.push(value)
            }
            return result
          }
        }
        if (ts.isTemplateExpression(node)) {
          let result = [node.head.text]
          for (const span of node.templateSpans)
            result = combine(combine(result, values(span.expression)), [
              span.literal.text,
            ])
          return result
        }
        if (
          (ts.isPropertyAccessExpression(node) ||
            ts.isElementAccessExpression(node)) &&
          memberName(node) === 'class' &&
          componentProps(node.expression)
        ) {
          const type = checker.getTypeAtLocation(node)
          if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))
            return undefined
          const result = [forwarded, '']
          for (const variant of type.isUnion() ? type.types : [type]) {
            if (variant.flags & ts.TypeFlags.Undefined) result.push(undefined)
            if (variant.flags & ts.TypeFlags.Null) result.push(null)
          }
          return result
        }
        const type = checker.getTypeAtLocation(node)
        const result = []
        for (const variant of type.isUnion() ? type.types : [type]) {
          if (variant.flags & ts.TypeFlags.StringLiteral)
            result.push(variant.value)
          else if (variant.flags & ts.TypeFlags.Undefined)
            result.push(undefined)
          else if (variant.flags & ts.TypeFlags.Null) result.push(null)
          else if (variant.flags & ts.TypeFlags.Never) continue
          else if (variant.flags & ts.TypeFlags.BooleanLiteral)
            result.push(variant.intrinsicName === 'true')
          else return undefined
        }
        return result
      }
      const hasMember = (node, name) =>
        node &&
        (memberName(node) === name ||
          (ts.isElementAccessExpression(node) &&
            values(node.argumentExpression)?.includes(name)))
      const check = (node, coerce = false) => {
        const choices = values(node)
        if (!choices)
          report(
            path,
            line(node),
            'Class names must resolve to shared stylesheet classes or a component class prop',
          )
        else
          for (const value of new Set(choices))
            for (const name of String(!coerce && value == null ? '' : value)
              .split(/\s+/u)
              .filter(Boolean))
              if (name !== forwarded) checkClasses(name, path, line(node))
      }
      const visit = (node) => {
        if (ts.isJsxSpreadAttribute(node)) {
          const type = checker.getTypeAtLocation(node.expression)
          if (
            !componentProps(node.expression) &&
            (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) ||
              checker.getIndexInfoOfType(type, ts.IndexKind.String) ||
              ['class', 'className', 'classList'].some((name) =>
                checker.getPropertyOfType(type, name),
              ))
          )
            report(
              path,
              line(node),
              'Pass class names explicitly instead of spreading class attributes',
            )
        }
        if (ts.isJsxAttribute(node)) {
          if (['class', 'className'].includes(node.name.text)) {
            if (node.initializer) check(node.initializer)
            else
              report(path, line(node), 'Class names require an explicit value')
          }
          if (node.name.text === 'classList') {
            const object =
              node.initializer &&
              ts.isJsxExpression(node.initializer) &&
              node.initializer.expression
            if (!object || !ts.isObjectLiteralExpression(object))
              report(
                path,
                line(node),
                'classList must declare its shared class keys explicitly',
              )
            else
              for (const property of object.properties) {
                if (
                  !ts.isPropertyAssignment(property) &&
                  !ts.isShorthandPropertyAssignment(property)
                )
                  report(
                    path,
                    line(property),
                    'classList must declare its shared class keys explicitly',
                  )
                else if (ts.isComputedPropertyName(property.name))
                  check(property.name.expression, true)
                else checkClasses(property.name.text, path, line(property))
              }
          }
        }
        if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        ) {
          if (
            ts.isElementAccessExpression(node.left) &&
            !values(node.left.argumentExpression) &&
            checker.getPropertyOfType(
              checker.getTypeAtLocation(node.left.expression),
              'className',
            )
          )
            report(
              path,
              line(node),
              'DOM property names must be statically declared',
            )
          if (
            hasMember(node.left, 'className') ||
            (hasMember(node.left, 'baseVal') &&
              hasMember(node.left.expression, 'className')) ||
            (hasMember(node.left, 'value') &&
              hasMember(node.left.expression, 'classList'))
          )
            if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
              check(node.right, true)
            else
              report(
                path,
                line(node),
                'Assign complete shared class names instead of appending to class strings',
              )
        }
        if (ts.isCallExpression(node)) {
          const [first, second] = node.arguments
          if (
            hasMember(node.expression, 'assign') &&
            first &&
            checker.getPropertyOfType(
              checker.getTypeAtLocation(first),
              'className',
            ) &&
            checker.getPropertyOfType(
              checker.getTypeAtLocation(first),
              'setAttribute',
            )
          )
            for (const properties of node.arguments.slice(1)) {
              if (!ts.isObjectLiteralExpression(properties)) {
                report(
                  path,
                  line(properties),
                  'Declare copied DOM properties explicitly',
                )
                continue
              }
              for (const property of properties.properties) {
                const names =
                  property.name &&
                  (ts.isComputedPropertyName(property.name)
                    ? values(property.name.expression)
                    : [property.name.text])
                if (!names)
                  report(
                    path,
                    line(property),
                    'Declare copied DOM properties explicitly',
                  )
                else if (names.includes('className')) {
                  if (ts.isPropertyAssignment(property))
                    check(property.initializer, true)
                  else if (ts.isShorthandPropertyAssignment(property))
                    check(property.name, true)
                  else
                    report(
                      path,
                      line(property),
                      'Assign shared class names explicitly',
                    )
                }
              }
            }
          const namespaced = hasMember(node.expression, 'setAttributeNS')
          const attribute = namespaced ? second : first
          const value = namespaced ? node.arguments[2] : second
          if (
            (namespaced || hasMember(node.expression, 'setAttribute')) &&
            attribute &&
            value
          ) {
            const attributes = values(attribute)
            if (!attributes)
              report(
                path,
                line(node),
                'DOM attribute names must be statically declared',
              )
            else if (
              attributes.some(
                (attribute) => String(attribute).toLowerCase() === 'class',
              )
            )
              check(value, true)
          }
          if (
            node.expression.expression &&
            hasMember(node.expression.expression, 'classList')
          ) {
            if (
              ['add', 'remove'].some((method) =>
                hasMember(node.expression, method),
              )
            )
              node.arguments.forEach((argument) => check(argument, true))
            else if (
              ['toggle', 'contains', 'replace'].some((method) =>
                hasMember(node.expression, method),
              )
            ) {
              if (first) check(first, true)
              if (hasMember(node.expression, 'replace') && second)
                check(second, true)
            } else
              report(path, line(node), 'Use explicit shared classList names')
          }
        }
        if (hasMember(node, 'classList')) {
          const access = node.parent
          const operation = access.parent
          if (
            !(
              (ts.isCallExpression(operation) &&
                operation.expression === access) ||
              (hasMember(access, 'value') &&
                ts.isBinaryExpression(operation) &&
                operation.left === access)
            )
          )
            report(path, line(node), 'Use explicit shared classList names')
        }
        if (
          ['setAttribute', 'setAttributeNS'].some((method) =>
            hasMember(node, method),
          ) &&
          !(ts.isCallExpression(node.parent) && node.parent.expression === node)
        )
          report(path, line(node), 'Call DOM attribute methods directly')
        if (
          hasMember(node, 'className') &&
          checker.getPropertyOfType(
            checker.getTypeAtLocation(node),
            'baseVal',
          ) &&
          !(
            hasMember(node.parent, 'baseVal') &&
            ts.isBinaryExpression(node.parent.parent) &&
            node.parent.parent.left === node.parent
          )
        )
          report(
            path,
            line(node),
            'Assign SVG class names explicitly through baseVal',
          )
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
    const classExpression = (node) => {
      if (ts.isStringLiteralLike(node))
        checkClasses(node.text, path, line(node))
      else if (ts.isJsxExpression(node) && node.expression)
        classExpression(node.expression)
      else if (ts.isConditionalExpression(node)) {
        classExpression(node.whenTrue)
        classExpression(node.whenFalse)
      } else if (
        node.kind !== ts.SyntaxKind.FalseKeyword &&
        node.kind !== ts.SyntaxKind.NullKeyword
      )
        report(
          path,
          line(node),
          'Class names must be statically declared in the shared stylesheet',
        )
    }
    function checkStylesheetImport(specifier, node) {
      if (
        /\.(?:css|scss|sass|less)(?:[?#]|$)/iu.test(specifier) &&
        specifier !== '@dinkster/ui/styles.css' &&
        resolve(dirname(path), specifier) !==
          resolve(repository, 'packages/ui/dist/dinkster.css')
      )
        report(
          path,
          line(node),
          'Stylesheet imports must use @dinkster/ui/styles.css',
        )
    }
    const visit = (node) => {
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteralLike(node.moduleSpecifier)
      )
        checkStylesheetImport(node.moduleSpecifier.text, node)
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(source)
        if (tag === 'style')
          report(
            path,
            line(node),
            'Embedded styles are outside the shared stylesheet',
          )
        if (
          tag === 'link' &&
          node.attributes.properties.some(
            (attribute) =>
              ts.isJsxAttribute(attribute) &&
              attribute.name.text === 'rel' &&
              attribute.initializer?.getText(source).includes('stylesheet'),
          )
        )
          report(
            path,
            line(node),
            'Use the shared stylesheet import instead of a stylesheet link',
          )
        if (controls.has(tag) && !primitiveTags.get(path)?.has(tag))
          report(path, line(node), `Raw ${tag}; use a shared Product component`)
        if (
          /^[a-z]/u.test(tag) &&
          !primitiveTags.has(path) &&
          node.attributes.properties.some(ts.isJsxSpreadAttribute)
        )
          report(
            path,
            line(node),
            'Native element spreads can bypass shared styles; pass attributes explicitly',
          )
      }
      if (ts.isJsxAttribute(node)) {
        if (node.name.text === 'style')
          report(
            path,
            line(node),
            'Inline styles are outside the shared stylesheet',
          )
        if (node.name.text === 'class' || node.name.text === 'className') {
          if (node.initializer) classExpression(node.initializer)
        }
        if (node.name.text === 'classList')
          report(
            path,
            line(node),
            'Use static shared classes and semantic data attributes',
          )
      }
      if (memberName(node) === 'classList')
        report(
          path,
          line(node),
          'Use static shared classes and semantic data attributes',
        )
      if (
        (ts.isPropertyAccessExpression(node) ||
          ts.isElementAccessExpression(node)) &&
        memberName(node.expression) === 'style'
      ) {
        const name = memberName(node)
        // Scrollbar anchors and the measured refusal pointer are not typed DOM properties.
        const anchorLink =
          ['setProperty', 'removeProperty'].includes(name) &&
          ts.isCallExpression(node.parent) &&
          node.parent.expression === node &&
          ts.isStringLiteralLike(node.parent.arguments[0]) &&
          [
            'anchor-name',
            'position-anchor',
            '--dinkster-refusal-anchor-x',
          ].includes(node.parent.arguments[0].text)
        // This seam validates every key against its measured-layout contract.
        const productGeometry =
          path === resolve(repository, 'packages/ui/src/geometry.ts') &&
          ['setProperty', 'removeProperty'].includes(name)
        if (!geometry.has(name) && !anchorLink && !productGeometry)
          report(
            path,
            line(node),
            'Only measured geometry may use imperative inline styles',
          )
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        if (memberName(node.left) === 'className') classExpression(node.right)
        if (memberName(node.left) === 'style')
          report(
            path,
            line(node),
            'Inline styles are outside the shared stylesheet',
          )
      }
      if (ts.isCallExpression(node)) {
        const method = memberName(node.expression)
        const [first, second] = node.arguments
        if (
          node.expression.kind === ts.SyntaxKind.ImportKeyword &&
          first &&
          ts.isStringLiteralLike(first)
        )
          checkStylesheetImport(first.text, node)
        if (
          method === 'createElement' &&
          first &&
          ts.isStringLiteralLike(first) &&
          controls.has(first.text)
        )
          report(
            path,
            line(node),
            `Raw ${first.text}; use a shared Product component`,
          )
        const attribute = method === 'setAttributeNS' ? second : first
        const value = method === 'setAttributeNS' ? node.arguments[2] : second
        if (
          ['setAttribute', 'setAttributeNS'].includes(method) &&
          attribute &&
          ts.isStringLiteralLike(attribute)
        ) {
          const name = attribute.text.toLowerCase()
          if (name === 'style')
            report(
              path,
              line(node),
              'Inline styles are outside the shared stylesheet',
            )
          if (name === 'class' && value) classExpression(value)
        }
      }
      if (ts.isStringLiteralLike(node) && colorLiteral.test(node.text))
        report(path, line(node), 'Literal color; use a shared token')
      ts.forEachChild(node, visit)
    }
    visit(source)
  }

  function checkClasses(value, path, line) {
    const declared = ts
      .normalizePath(relative(repository, path))
      .startsWith('packages/app/')
      ? appClasses
      : classes
    for (const name of value.split(/\s+/u).filter(Boolean))
      if (!declared.has(name))
        report(path, line, `Class ${name} is not in the shared stylesheet`)
  }
  for (const directory of sources) await visitDirectory(directory)
  if (!args.length)
    await visitDirectory(resolve(repository, 'packages/ui/app-styles'), true)
  if (!args.length)
    for (const name of ['app', 'canvas', 'client', 'core', 'widgets'])
      await visitDirectory(resolve(repository, `packages/${name}/src`), true)
  if (!args.length)
    await checkFile(resolve(repository, 'packages/app/index.html'), true)
  if (problems.length) throw new Error(problems.join('\n'))
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    await checkDesignSystem(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
