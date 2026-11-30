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
      if (element.localName === 'template')
        observe((element as HTMLTemplateElement).content)
      if (element.shadowRoot) observe(element.shadowRoot)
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
    if (observed.has(node)) return
    observed.add(node)
    observer.observe(node, {
      attributes: true,
      attributeFilter: ['class'],
      attributeOldValue: true,
      childList: true,
      subtree: true,
    })
    scan(node)
  }
  observe(doc)
  const restore: (() => void)[] = []
  for (const method of [
    'createElement',
    'createElementNS',
    'createDocumentFragment',
    'importNode',
  ] as const) {
    const own = Object.getOwnPropertyDescriptor(doc, method)
    const original = doc[method]
    Object.defineProperty(doc, method, {
      configurable: true,
      value: function (this: Document, ...args: unknown[]) {
        const node = Reflect.apply(original, this, args) as Node
        observe(node)
        return node
      },
    })
    restore.push(() => {
      if (own) Object.defineProperty(doc, method, own)
      else delete (doc as unknown as Record<string, unknown>)[method]
    })
  }
  const cloneNode = Node.prototype.cloneNode
  Node.prototype.cloneNode = function (deep?: boolean) {
    const node = cloneNode.call(this, deep)
    if (this.ownerDocument === doc) observe(node)
    return node
  }
  restore.push(() => {
    Node.prototype.cloneNode = cloneNode
  })
  const attachShadow = Element.prototype.attachShadow
  Element.prototype.attachShadow = function (options: ShadowRootInit) {
    const root = attachShadow.call(this, options)
    if (this.ownerDocument === doc) observe(root)
    return root
  }
  restore.push(() => {
    Element.prototype.attachShadow = attachShadow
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
