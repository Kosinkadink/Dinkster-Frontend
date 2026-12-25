/**
 * Messages that name parts of a workflow. A message is text with its names
 * marked, so every surface draws a node name, an input, an output, a subgraph
 * or a workflow the same way, and no word such as "node" or "input" has to say
 * what a name is. The plain text is the same sentence with each name as its
 * visible text.
 */

export type MessageNameKind = 'node' | 'input' | 'output' | 'subgraph' | 'workflow'

export interface MessageName {
  readonly kind: MessageNameKind
  /** The name as the workflow shows it: a node's title, a row's label. */
  readonly text: string
  /** Canonical type id of an input or output, which colors its pin dot. */
  readonly type?: string
  /** A field the node draws without a pin, whose name has no pin dot. */
  readonly pinless?: true
}

export type MessagePart = string | MessageName

export type MessageParts = readonly MessagePart[]

export const messageName = (kind: MessageNameKind, text: string, type?: string): MessageName =>
  type === undefined ? { kind, text } : { kind, text, type }

export const isMessageName = (part: unknown): part is MessageName =>
  typeof part === 'object' && part !== null && !Array.isArray(part) &&
  typeof (part as MessageName).kind === 'string' && typeof (part as MessageName).text === 'string'

/** Adjacent text is joined so equal messages have equal parts. */
export function messageParts(...items: readonly (string | number | MessageName | MessageParts)[]): MessageParts {
  const parts: MessagePart[] = []
  const push = (part: MessagePart): void => {
    if (typeof part !== 'string') parts.push(part)
    else if (part === '') return
    else if (typeof parts.at(-1) === 'string') parts[parts.length - 1] = `${parts.at(-1) as string}${part}`
    else parts.push(part)
  }
  for (const item of items) {
    if (Array.isArray(item)) for (const part of item as MessageParts) push(part)
    else push(typeof item === 'number' ? String(item) : item as string | MessageName)
  }
  return parts
}

/** A message as a template literal: `names\`${input} needs a value.\``. */
export const names = (strings: TemplateStringsArray, ...values: readonly (string | number | MessageName | MessageParts)[]): MessageParts =>
  messageParts(...strings.flatMap((text, index) => index < values.length ? [text, values[index]!] : [text]))

export const messagePlainText = (parts: string | MessageParts): string =>
  typeof parts === 'string' ? parts : parts.map((part) => typeof part === 'string' ? part : part.text).join('')
