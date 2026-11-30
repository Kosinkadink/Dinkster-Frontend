import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'

const directory = dirname(fileURLToPath(import.meta.url))
const css = postcss.parse(
  readFileSync(resolve(directory, '../ui/dist/dinkster.css'), 'utf8'),
)
const classes = new Set<string>()
css.walkRules((rule) => {
  for (const match of rule.selector.matchAll(/\.([a-zA-Z_][\w-]*)/gu))
    classes.add(match[1]!)
})
const lucide = JSON.parse(
  readFileSync(resolve(directory, 'lucide-classes.json'), 'utf8'),
) as { version: string; classes: string[] }
const dependency = JSON.parse(
  readFileSync(
    resolve(directory, '../ui/node_modules/lucide-solid/package.json'),
    'utf8',
  ),
) as { version: string }
if (lucide.version !== dependency.version)
  throw new Error(
    'Lucide class inventory is stale; run node scripts/lucide-class-inventory.mjs --write',
  )
export const sharedClasses = [...classes, ...lucide.classes]

export function watchSharedClasses(
  allowed: readonly string[],
  doc: Document = document,
  report?: (errors: string[]) => void,
) {
  const declared = new Set(allowed)
  const errors = new Set<string>()
  const internals = new WeakMap<Element, ElementInternals>()
  const check = (value: string | null) => {
    for (const name of value?.split(/\s+/u).filter(Boolean) ?? [])
      if (!declared.has(name))
        errors.add(`Class ${name} is not in the shared stylesheet`)
  }
  const scan = (node: Node) => {
    const elements = Array.from(
      (node as ParentNode).querySelectorAll?.('*') ?? [],
    )
    if (node.nodeType === 1) elements.unshift(node as Element)
    for (const element of elements) {
      check(element.getAttribute('class'))
      if (element instanceof HTMLTemplateElement) observe(element.content)
      const shadow = internals.get(element)?.shadowRoot ?? element.shadowRoot
      if (shadow) observe(shadow)
    }
  }
  const receive = (records: MutationRecord[]) => {
    for (const record of records) {
      if (record.type === 'attributes') {
        check(record.oldValue)
        check((record.target as Element).getAttribute('class'))
      }
      for (const node of Array.from(record.addedNodes)) scan(node)
    }
    if (errors.size) report?.([...errors])
  }
  const observer = new MutationObserver(receive)
  const observed = new WeakSet<Node>()
  const observe = (node: Node) => {
    if (!observed.has(node)) {
      observed.add(node)
      observer.observe(node, {
        attributes: true,
        attributeFilter: ['class'],
        attributeOldValue: true,
        childList: true,
        subtree: true,
      })
    }
    scan(node)
  }
  observe(doc)
  const restore: (() => void)[] = []
  // Native constructors and custom elements need not use Document factories.
  // Attribute access must enroll those elements before an indirect mutation.
  for (const property of ['className', 'classList', 'attributes'] as const) {
    for (const prototype of [Element.prototype, SVGElement.prototype]) {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, property)
      if (!descriptor) continue
      Object.defineProperty(prototype, property, {
        ...descriptor,
        ...(descriptor.get && {
          get(this: Element) {
            observe(this)
            return descriptor.get!.call(this)
          },
        }),
        ...(descriptor.set && {
          set(this: Element, value: unknown) {
            observe(this)
            descriptor.set!.call(this, value)
          },
        }),
      })
      restore.push(() => Object.defineProperty(prototype, property, descriptor))
    }
  }
  for (const method of [
    'setAttribute',
    'setAttributeNS',
    'setAttributeNode',
    'setAttributeNodeNS',
    'getAttributeNode',
    'getAttributeNodeNS',
    'removeAttribute',
    'removeAttributeNS',
    'removeAttributeNode',
  ] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(
      Element.prototype,
      method,
    )!
    Object.defineProperty(Element.prototype, method, {
      ...descriptor,
      value: function (this: Element, ...args: unknown[]) {
        observe(this)
        return Reflect.apply(descriptor.value, this, args)
      },
    })
    restore.push(() =>
      Object.defineProperty(Element.prototype, method, descriptor),
    )
  }
  for (const method of [
    'createElement',
    'createElementNS',
    'createDocumentFragment',
    'importNode',
  ] as const) {
    let prototype = Object.getPrototypeOf(doc)
    while (!Object.hasOwn(prototype, method))
      prototype = Object.getPrototypeOf(prototype)
    const descriptor = Object.getOwnPropertyDescriptor(prototype, method)!
    const original = descriptor.value
    Object.defineProperty(prototype, method, {
      ...descriptor,
      value: function (this: Document, ...args: unknown[]) {
        const node = Reflect.apply(original, this, args) as Node
        observe(node)
        return node
      },
    })
    restore.push(() => {
      Object.defineProperty(prototype, method, descriptor)
    })
  }
  for (const method of ['write', 'writeln'] as const) {
    if (typeof doc[method] !== 'function') continue
    let prototype = Object.getPrototypeOf(doc)
    while (!Object.hasOwn(prototype, method))
      prototype = Object.getPrototypeOf(prototype)
    const descriptor = Object.getOwnPropertyDescriptor(prototype, method)!
    Object.defineProperty(prototype, method, {
      ...descriptor,
      value: function (this: Document, ...args: string[]) {
        observe(this)
        const result = Reflect.apply(descriptor.value, this, args)
        scan(this)
        return result
      },
    })
    restore.push(() => Object.defineProperty(prototype, method, descriptor))
  }
  const cloneNode = Node.prototype.cloneNode
  Node.prototype.cloneNode = function (deep?: boolean) {
    const node = cloneNode.call(this, deep)
    observe(node)
    return node
  }
  restore.push(() => {
    Node.prototype.cloneNode = cloneNode
  })
  const attachShadow = Element.prototype.attachShadow
  Element.prototype.attachShadow = function (options: ShadowRootInit) {
    const root = attachShadow.call(this, options)
    observe(root)
    return root
  }
  restore.push(() => {
    Element.prototype.attachShadow = attachShadow
  })
  const attachInternals = HTMLElement.prototype.attachInternals
  if (attachInternals) {
    HTMLElement.prototype.attachInternals = function () {
      const value = attachInternals.call(this)
      internals.set(this, value)
      if (value.shadowRoot) observe(value.shadowRoot)
      return value
    }
    restore.push(() => {
      HTMLElement.prototype.attachInternals = attachInternals
    })
  }
  // Template contents are not descendants of their host for mutation observation.
  // Observe parser results before callers can mutate and clear detached children.
  for (const prototype of [Element.prototype, ShadowRoot.prototype]) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'innerHTML')!
    Object.defineProperty(prototype, 'innerHTML', {
      ...descriptor,
      set(this: Element | ShadowRoot, value: string) {
        scan(this)
        descriptor.set!.call(this, value)
        scan(this)
      },
    })
    restore.push(() =>
      Object.defineProperty(prototype, 'innerHTML', descriptor),
    )
    for (const method of ['setHTML', 'setHTMLUnsafe']) {
      const parser = Object.getOwnPropertyDescriptor(prototype, method)
      if (!parser) continue
      Object.defineProperty(prototype, method, {
        ...parser,
        value: function (this: Element | ShadowRoot, ...args: unknown[]) {
          scan(this)
          const result = Reflect.apply(parser.value, this, args)
          scan(this)
          return result
        },
      })
      restore.push(() => Object.defineProperty(prototype, method, parser))
    }
  }
  for (const method of ['parseHTML', 'parseHTMLUnsafe']) {
    const parser = Object.getOwnPropertyDescriptor(Document, method)
    if (!parser) continue
    Object.defineProperty(Document, method, {
      ...parser,
      value: function (this: typeof Document, ...args: unknown[]) {
        const parsed = Reflect.apply(parser.value, this, args) as Document
        observe(parsed)
        return parsed
      },
    })
    restore.push(() => Object.defineProperty(Document, method, parser))
  }
  const outerHTML = Object.getOwnPropertyDescriptor(
    Element.prototype,
    'outerHTML',
  )!
  Object.defineProperty(Element.prototype, 'outerHTML', {
    ...outerHTML,
    set(this: Element, value: string) {
      scan(this)
      const parent = this.parentNode
      outerHTML.set!.call(this, value)
      if (parent) scan(parent)
    },
  })
  restore.push(() =>
    Object.defineProperty(Element.prototype, 'outerHTML', outerHTML),
  )
  const insertAdjacentHTML = Element.prototype.insertAdjacentHTML
  Element.prototype.insertAdjacentHTML = function (
    ...args: Parameters<typeof insertAdjacentHTML>
  ) {
    insertAdjacentHTML.apply(this, args)
    scan(this.parentNode ?? this)
  }
  restore.push(() => {
    Element.prototype.insertAdjacentHTML = insertAdjacentHTML
  })
  for (const method of [
    'createContextualFragment',
    'cloneContents',
    'extractContents',
  ] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(Range.prototype, method)
    const original = Range.prototype[method]
    Object.defineProperty(Range.prototype, method, {
      configurable: true,
      writable: true,
      value: function (this: Range, ...args: unknown[]) {
        const fragment = Reflect.apply(original, this, args) as DocumentFragment
        observe(fragment)
        return fragment
      },
    })
    restore.push(() => {
      if (descriptor) Object.defineProperty(Range.prototype, method, descriptor)
      else
        delete (Range.prototype as unknown as Record<string, unknown>)[method]
    })
  }
  const parseFromString = DOMParser.prototype.parseFromString
  DOMParser.prototype.parseFromString = function (
    ...args: Parameters<typeof parseFromString>
  ) {
    const parsed = parseFromString.apply(this, args)
    observe(parsed)
    return parsed
  }
  restore.push(() => {
    DOMParser.prototype.parseFromString = parseFromString
  })
  return {
    flush() {
      receive(observer.takeRecords())
      const result = [...errors]
      errors.clear()
      return result
    },
    dispose() {
      observer.disconnect()
      restore.forEach((reset) => reset())
    },
  }
}
