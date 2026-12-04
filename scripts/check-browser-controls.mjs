import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import ts from 'typescript'

const files = execFileSync(
  'git',
  [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    'packages',
    'branding',
  ],
  { encoding: 'utf8' },
)
  .trim()
  .split('\n')
  .filter((file) => !/\/(?:test|tests|__tests__|fixtures|e2e)\//.test(file))
const sources = files.filter((file) => /\.[cm]?[jt]sx?$/.test(file))
const program = ts.createProgram(sources, {
  jsx: ts.JsxEmit.Preserve,
  jsxImportSource: 'solid-js',
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  allowJs: true,
  resolveJsonModule: true,
  skipLibCheck: true,
})
const checker = program.getTypeChecker()
const dialogs = new Set(['alert', 'confirm', 'prompt'])
const forbiddenTags = new Set(['select', 'progress', 'title'])
const browserInputs = new Set([
  'color',
  'range',
  'number',
  'date',
  'datetime-local',
  'month',
  'week',
  'time',
  'button',
  'submit',
  'reset',
  'image',
])
const disclosures = new Map([
  ['packages/ui/src/account.tsx', 'dinkster-disclosure'],
  ['packages/ui/src/canvas-editor.tsx', 'dinkster-canvas-editor-section'],
  ['packages/app/src/RuntimeSettingsPanel.tsx', 'runtime-setting-category'],
])
// These primitive forwarders receive HTML attributes checked at their callers.
const forwarders = new Map([
  [
    'packages/app/src/ProductControls.tsx',
    [
      'ProductChoiceField',
      'ProductButton',
      'ProductFileInput',
      'ProductTextInput',
      'ProductTextArea',
    ],
  ],
  ['packages/ui/src/byte-size.tsx', ['ProductByteSizeInput']],
  ['packages/ui/src/color-input.tsx', ['ProductColorInput']],
  [
    'packages/ui/src/controls.tsx',
    [
      'Button',
      'ProductButton',
      'ProductProviderButton',
      'ProductTextButton',
      'ProductLink',
      'ProductTextInput',
      'ProductSearchInput',
      'ProductTextArea',
      'ProductCheckbox',
      'ProductRadio',
    ],
  ],
  ['packages/ui/src/messages.tsx', ['ProductProgress']],
  ['packages/ui/src/projects.tsx', ['ProductPathInput']],
  ['packages/ui/src/select.tsx', ['ProductAssetField', 'ProductSelect']],
  ['packages/ui/src/settings.tsx', ['ProductShortcutCapture']],
])
let failures = 0
const summaryStyles = new Map()
let hiddenStyles
const nativeMarkup =
  /<(?:select|progress|details)\b|\stitle\s*=|<svg\b[\s\S]*<title\b|<input\b[^>]*\btype\s*=\s*["']?(?:color|checkbox|radio|range|date|number)\b/i

for (const file of files) {
  if (file.endsWith('.css')) {
    const css = postcss.parse(readFileSync(file, 'utf8'), { from: file })
    css.walkRules((rule) => {
      const declarations = new Map(
        rule.nodes
          .filter((node) => node.type === 'decl')
          .map((node) => [node.prop, node.value]),
      )
      if (/\.dinkster-visually-hidden(?![\w-])/.test(rule.selector)) {
        if (rule.selectors.includes('.dinkster-visually-hidden'))
          hiddenStyles = declarations
        if (
          declarations.has('all') ||
          (declarations.has('clip-path') &&
            declarations.get('clip-path') !== 'inset(50%)') ||
          (declarations.has('position') &&
            declarations.get('position') !== 'absolute')
        ) {
          console.error(
            `${file}:${rule.source.start.line}: Do not expose the shared visually-hidden class`,
          )
          failures++
        }
      }
      for (const name of disclosures.values()) {
        if (rule.selectors.includes(`.${name} > summary`)) {
          summaryStyles.set(
            name,
            new Map([...(summaryStyles.get(name) ?? []), ...declarations]),
          )
        }
      }
      if (
        /(?:^|[\s>+~,(])summary(?![\w-])/i.test(rule.selector) &&
        (declarations.has('all') ||
          (declarations.has('display') &&
            ![
              'flex',
              'grid',
              'none',
              'block',
              'inline',
              'inline-block',
              'inline-flex',
              'inline-grid',
              'contents',
              'flow-root',
            ].includes(declarations.get('display').toLowerCase())) ||
          (declarations.has('list-style') &&
            !/^(?:none(?:\s+(?:inside|outside))?|(?:inside|outside)\s+none)$/i.test(
              declarations.get('list-style'),
            )) ||
          (declarations.has('list-style-type') &&
            declarations.get('list-style-type').toLowerCase() !== 'none'))
      ) {
        console.error(
          `${file}:${rule.source.start.line}: Do not restore browser disclosure markers`,
        )
        failures++
      }
    })
  } else if (/\.(?:svg|html)$/.test(file)) {
    const markup = readFileSync(file, 'utf8')
    if (nativeMarkup.test(markup)) {
      console.error(
        `${file}: Native controls or hover titles in embedded markup are forbidden`,
      )
      failures++
    }
  }
}
for (const name of disclosures.values()) {
  const style = summaryStyles.get(name)
  if (
    !['flex', 'grid', 'none'].includes(style?.get('display')) &&
    style?.get('list-style') !== 'none'
  ) {
    console.error(`.${name} > summary must suppress its browser marker`)
    failures++
  }
}
if (
  hiddenStyles?.get('clip-path') !== 'inset(50%)' ||
  hiddenStyles?.get('position') !== 'absolute'
) {
  console.error(
    'The shared visually-hidden class must hide native checkbox/radio painting',
  )
  failures++
}

function browserDeclaration(symbol) {
  return symbol?.declarations?.some((declaration) =>
    /(?:lib\.dom\.d\.ts|solid-js\/types\/jsx\.d\.ts)$/.test(
      declaration.getSourceFile().fileName.replaceAll('\\', '/'),
    ),
  )
}

for (const file of sources) {
  const source = program.getSourceFile(file)
  if (!source) continue
  const report = (node, message) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
    console.error(`${file}:${line + 1}: ${message}`)
    failures++
  }
  const text = (node) => {
    if (!node) return undefined
    if (ts.isStringLiteralLike(node)) return node.text
    if (ts.isJsxExpression(node)) return text(node.expression)
    const type = checker.getTypeAtLocation(node)
    return type.isStringLiteral() ? type.value : undefined
  }
  const property = (node) =>
    ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isElementAccessExpression(node)
        ? text(node.argumentExpression)
        : undefined
  const inputTypes = (node) => {
    if (node && ts.isJsxExpression(node)) node = node.expression
    if (!node) return []
    const literal = text(node)
    if (literal !== undefined) return [literal]
    const type = checker.getTypeAtLocation(node)
    return (type.isUnion() ? type.types : [type]).map((candidate) =>
      candidate.isStringLiteral() ? candidate.value : undefined,
    )
  }
  const symbol = (node) =>
    ts.isPropertyAccessExpression(node)
      ? checker.getSymbolAtLocation(node.name)
      : ts.isElementAccessExpression(node)
        ? checker
            .getTypeAtLocation(node.expression)
            .getProperty(property(node) ?? '')
        : checker.getSymbolAtLocation(node)
  const visit = (node) => {
    const markup = ts.isTemplateExpression(node)
      ? [
          node.head.text,
          ...node.templateSpans.map((span) => span.literal.text),
        ].join('')
      : ts.isStringLiteralLike(node)
        ? node.text
        : undefined
    if (markup !== undefined && nativeMarkup.test(markup))
      report(
        node,
        'Do not embed browser controls or hover titles in markup strings',
      )
    if (
      ts.isBindingElement(node) &&
      ts.isObjectBindingPattern(node.parent) &&
      ts.isVariableDeclaration(node.parent.parent) &&
      node.parent.parent.initializer
    ) {
      const name = node.propertyName
        ? ts.isIdentifier(node.propertyName)
          ? node.propertyName.text
          : text(node.propertyName)
        : ts.isIdentifier(node.name)
          ? node.name.text
          : undefined
      if (
        dialogs.has(name) &&
        browserDeclaration(
          checker
            .getTypeAtLocation(node.parent.parent.initializer)
            .getProperty(name),
        )
      )
        report(
          node,
          'Use product messages or dialogs instead of browser dialogs',
        )
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = text(node.tagName) ?? node.tagName.getText(source)
      const attributes = new Map(
        node.attributes.properties
          .filter(ts.isJsxAttribute)
          .map((attribute) => [attribute.name.getText(source), attribute]),
      )
      const value = (name) => text(attributes.get(name)?.initializer)
      const dynamic = checker
        .getSignaturesOfType(
          checker.getTypeAtLocation(node.tagName),
          ts.SignatureKind.Call,
        )
        .some(
          ({ declaration }) =>
            declaration &&
            declaration.name?.getText() === 'Dynamic' &&
            /\/solid-js\/web\/types\//.test(
              declaration.getSourceFile().fileName.replaceAll('\\', '/'),
            ),
        )
      let componentTypes = []
      let tags = [tag]
      if (dynamic) {
        tags = []
        for (const attribute of node.attributes.properties) {
          if (
            ts.isJsxAttribute(attribute) &&
            attribute.name.getText(source) === 'component'
          ) {
            const initializer = attribute.initializer
            const expression =
              initializer && ts.isJsxExpression(initializer)
                ? initializer.expression
                : initializer
            const literal = text(initializer)
            componentTypes =
              literal !== undefined
                ? [checker.getStringLiteralType(literal)]
                : expression
                  ? [checker.getTypeAtLocation(expression)]
                  : []
          } else if (ts.isJsxSpreadAttribute(attribute)) {
            const spread = checker.getTypeAtLocation(attribute.expression)
            const candidates = spread.isUnion() ? spread.types : [spread]
            const components = candidates.map((candidate) =>
              candidate.getProperty('component'),
            )
            if (components.some(Boolean)) {
              componentTypes = [
                ...components
                  .filter(Boolean)
                  .map((component) =>
                    checker.getTypeOfSymbolAtLocation(
                      component,
                      attribute.expression,
                    ),
                  ),
                ...(components.includes(undefined) ? componentTypes : []),
              ]
            }
          }
        }
        if (componentTypes.length) {
          const candidates = componentTypes.flatMap((type) =>
            type.isUnion() ? type.types : [type],
          )
          tags = candidates
            .filter((candidate) => candidate.isStringLiteral())
            .map((candidate) => candidate.value)
          if (
            candidates.some(
              (candidate) =>
                candidate.flags &
                (ts.TypeFlags.String | ts.TypeFlags.Any | ts.TypeFlags.Unknown),
            )
          )
            report(node, 'Dynamic intrinsic targets must be statically known')
        }
      }
      const intrinsic = tags.some((tag) => /^[a-z]/.test(tag))
      if (tags.some((tag) => forbiddenTags.has(tag)))
        report(
          node,
          'Use a shared product component instead of browser-drawn elements',
        )
      if (
        tags.includes('details') &&
        (!disclosures.has(file) || value('class') !== disclosures.get(file))
      )
        report(
          node,
          'Use ProductDisclosure; native disclosure markers are forbidden',
        )
      const media = tags.some((tag) => ['audio', 'video'].includes(tag))
      if (media && attributes.has('controls'))
        report(node, 'Use product media controls instead of browser controls')
      if (tags.includes('input')) {
        const types = inputTypes(attributes.get('type')?.initializer)
        if (types.some((type) => type === undefined || browserInputs.has(type)))
          report(node, 'Browser-drawn input types are forbidden')
        if (
          types.some((type) => ['checkbox', 'radio'].includes(type)) &&
          !(
            file === 'packages/ui/src/controls.tsx' &&
            value('class')?.split(/\s+/).includes('dinkster-visually-hidden')
          )
        )
          report(node, 'Use ProductCheckbox, ProductRadio or ProductSegmented')
        const hidden = attributes.get('hidden')
        if (
          types.includes('file') &&
          (!hidden ||
            (hidden.initializer &&
              hidden.initializer.getText(source) !== '{true}'))
        )
          report(
            node,
            'Only hidden inputs may open the operating system file picker',
          )
      }
      const titles = (
        dynamic ? componentTypes : [checker.getTypeAtLocation(node.tagName)]
      )
        .flatMap((type) => (type.isUnion() ? type.types : [type]))
        .flatMap((type) => {
          const signature = checker.getSignaturesOfType(
            checker.getNonNullableType(type),
            ts.SignatureKind.Call,
          )[0]
          const parameter = signature?.parameters[0]
          if (!parameter) return []
          const props = checker.getTypeOfSymbolAtLocation(
            parameter,
            node.tagName,
          )
          return (props.isUnion() ? props.types : [props])
            .map((candidate) => candidate.getProperty('title'))
            .filter(Boolean)
        })
      const nativeTitle = intrinsic || titles.some(browserDeclaration)
      if (attributes.has('title') && (nativeTitle || titles.length === 0))
        report(
          attributes.get('title'),
          'Use product help instead of a browser title tooltip',
        )
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxSpreadAttribute(attribute)) continue
        const spreadType = checker.getTypeAtLocation(attribute.expression)
        for (const spread of spreadType.isUnion()
          ? spreadType.types
          : [spreadType]) {
          if (media && spread.getProperty('controls'))
            report(attribute, 'This spread enables browser media controls')
          const title = spread.getProperty('title')
          let owner = node.parent
          while (owner && !ts.isFunctionDeclaration(owner)) owner = owner.parent
          const forwarding =
            browserDeclaration(title) &&
            forwarders.get(file)?.includes(owner?.name?.text)
          if (
            nativeTitle &&
            !forwarding &&
            (title ||
              spread.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) ||
              spread.getStringIndexType())
          )
            report(
              attribute,
              'This spread forwards a browser title; use product help',
            )
          const inputType = spread.getProperty('type')
          const overriddenType =
            attributes.get('type')?.getStart(source) >
            attribute.getStart(source)
          if (tags.includes('input') && inputType && !overriddenType) {
            const type = checker.getTypeOfSymbolAtLocation(
              inputType,
              attribute.expression,
            )
            const candidates = type.isUnion() ? type.types : [type]
            if (
              candidates.some(
                (candidate) =>
                  candidate.flags &
                    (ts.TypeFlags.String |
                      ts.TypeFlags.Any |
                      ts.TypeFlags.Unknown) ||
                  (candidate.isStringLiteral() &&
                    (browserInputs.has(candidate.value) ||
                      ['checkbox', 'radio', 'file'].includes(candidate.value))),
              )
            )
              report(attribute, 'This spread can enable a browser-drawn input')
          }
        }
      }
    }
    if (ts.isCallExpression(node)) {
      const name = property(node.expression)
      if (['createElement', 'createElementNS'].includes(name)) {
        const tag = text(node.arguments[name === 'createElementNS' ? 1 : 0])
        if (forbiddenTags.has(tag) || ['details', 'summary'].includes(tag))
          report(node, `Do not create browser-drawn <${tag}> controls`)
        if (tag === 'input') {
          let owner = node.parent
          while (owner && !ts.isMethodDeclaration(owner)) owner = owner.parent
          const variable = ts.isVariableDeclaration(node.parent)
            ? node.parent.name.getText(source)
            : undefined
          const hidden = owner?.body?.statements.some(
            (statement) =>
              ts.isExpressionStatement(statement) &&
              ts.isBinaryExpression(statement.expression) &&
              statement.expression.left.getText(source) ===
                `${variable}.hidden` &&
              statement.expression.right.kind === ts.SyntaxKind.TrueKeyword,
          )
          if (
            file !== 'packages/app/src/app-state.ts' ||
            owner?.name.getText(source) !== 'openWorkflowFilePicker' ||
            !hidden
          )
            report(
              node,
              'Use shared input components; only the hidden workflow file picker creates an input directly',
            )
        }
      }
      if (name === 'setAttribute') {
        const attribute = text(node.arguments[0])
        const value = text(node.arguments[1])
        if (
          attribute === 'title' ||
          attribute === 'controls' ||
          (attribute === 'type' &&
            (browserInputs.has(value) || ['checkbox', 'radio'].includes(value)))
        )
          report(node, `Do not enable native ${attribute} through setAttribute`)
      }
    }
    if (ts.isObjectLiteralExpression(node)) {
      const context = checker.getContextualType(node)
      for (const member of node.properties) {
        if (
          member.name?.getText(source).replaceAll(/["']/g, '') === 'title' &&
          browserDeclaration(context?.getProperty('title'))
        )
          report(
            member,
            'Do not put browser titles in forwarded HTML attributes',
          )
      }
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const name = property(node.left)
      if (
        browserDeclaration(symbol(node.left)) &&
        ((name === 'title' &&
          checker.typeToString(
            checker.getTypeAtLocation(node.left.expression),
          ) !== 'Document') ||
          name === 'controls' ||
          (name === 'type' &&
            (browserInputs.has(text(node.right)) ||
              ['checkbox', 'radio'].includes(text(node.right)))))
      )
        report(node, `Do not assign browser-drawn ${name}`)
    }
    if (
      (ts.isIdentifier(node) ||
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node)) &&
      dialogs.has(ts.isIdentifier(node) ? node.text : property(node)) &&
      browserDeclaration(symbol(node))
    )
      report(node, 'Use product messages or dialogs instead of browser dialogs')
    ts.forEachChild(node, visit)
  }
  visit(source)
}

if (failures) process.exitCode = 1
else
  console.log(
    `No browser-drawn controls in ${sources.length} production source files and their styles/markup`,
  )
