import { widgetValueOf, type TextCompletionItemSpec, type TextCompletionSourceSpec, type WidgetSpec } from '@dinkster/core'

export interface TextWidgetEditorContext {
  readonly graphId: string
  readonly nodeId: string
  readonly inputId: string
  readonly nodeType: string
  readonly spec: WidgetSpec
}

export interface TextCompletionRequest extends TextWidgetEditorContext {
  readonly text: string
  readonly caret: number
  readonly trigger: string
  readonly signal: AbortSignal
}

export interface TextCompletion {
  readonly id: string
  readonly label: string
  readonly replacement: {
    readonly start: number
    readonly end: number
    readonly text: string
  }
  readonly detail?: string
}

export interface TextWidgetEditorExtension {
  readonly id: string
  supports(context: TextWidgetEditorContext): boolean
  complete(request: TextCompletionRequest): readonly TextCompletion[] | Promise<readonly TextCompletion[]>
}

export class TextWidgetEditorExtensionRegistry {
  private readonly extensions = new Map<string, TextWidgetEditorExtension>()

  register(extension: TextWidgetEditorExtension): () => void {
    if (this.extensions.has(extension.id)) {
      throw new Error(`text editor extension '${extension.id}' already registered`)
    }
    this.extensions.set(extension.id, extension)
    return () => {
      if (this.extensions.get(extension.id) === extension) this.extensions.delete(extension.id)
    }
  }

  providersFor(context: TextWidgetEditorContext): readonly TextWidgetEditorExtension[] {
    const supported: TextWidgetEditorExtension[] = []
    for (const extension of this.extensions.values()) {
      try {
        if (extension.supports(context)) supported.push(extension)
      } catch (error) {
        console.error(`text editor extension '${extension.id}' supports check failed`, error)
      }
    }
    return supported
  }
}

export function createTextWidgetEditorExtensionRegistry(): TextWidgetEditorExtensionRegistry {
  return new TextWidgetEditorExtensionRegistry()
}

const completionTokenRange = (
  text: string,
  caret: number,
  kind: 'identifier' | 'operator',
): { readonly start: number; readonly end: number; readonly query: string } => {
  const at = Math.max(0, Math.min(caret, text.length))
  const matches = kind === 'identifier'
    ? (character: string): boolean => /[A-Za-z0-9_]/.test(character)
    : (character: string): boolean => /[+\-*/%<>=!&|^~]/.test(character)
  let start = at
  let end = at
  while (start > 0 && matches(text[start - 1]!)) start -= 1
  while (end < text.length && matches(text[end]!)) end += 1
  return { start, end, query: text.slice(start, at).normalize('NFKC').toLowerCase() }
}

const completionTokenKindAt = (
  text: string,
  caret: number,
): 'identifier' | 'operator' | undefined => {
  const at = Math.max(0, Math.min(caret, text.length))
  const adjacent = [text[at - 1], text[at]]
  if (adjacent.some((character) => character !== undefined && /[A-Za-z0-9_]/.test(character))) {
    return 'identifier'
  }
  if (adjacent.some((character) => character !== undefined && /[+\-*/%<>=!&|^~]/.test(character))) {
    return 'operator'
  }
  return undefined
}

/** The most specific declared opening at the caret; an empty opening is the fallback. */
export function textCompletionSourceAt(request: Pick<TextCompletionRequest, 'spec' | 'text' | 'caret'>): {
  readonly source: TextCompletionSourceSpec
  readonly index: number
  readonly start: number
  readonly query: string
} | undefined {
  const caret = Math.max(0, Math.min(request.caret, request.text.length))
  const before = request.text.slice(0, caret)
  let match: ReturnType<typeof textCompletionSourceAt>
  for (const [index, source] of (request.spec.completionSources ?? []).entries()) {
    const start = source.opening === '' ? caret : before.lastIndexOf(source.opening)
    if (start < 0 || (source.opening !== '' && start > 0 && !/\s/.test(before[start - 1]!))) continue
    const query = before.slice(start + source.opening.length)
    if (/\s/.test(query)) continue
    if (match !== undefined && match.source.opening.length >= source.opening.length) continue
    match = { source, index, start, query: query.normalize('NFKC').toLowerCase() }
  }
  return match
}

/** Completion candidates and insertion syntax come only from the field's declaration. */
export class SchemaTextCompletionProvider implements TextWidgetEditorExtension {
  readonly id = 'core.schema-text-completions'

  supports(context: TextWidgetEditorContext): boolean {
    return widgetValueOf(context.spec) === 'text' && (context.spec.completionSources?.length ?? 0) > 0
  }

  complete(request: TextCompletionRequest): readonly TextCompletion[] {
    if (request.signal.aborted) return []
    const match = textCompletionSourceAt(request)
    if (match === undefined || !Array.isArray(match.source.items)) return []
    const { source, index: sourceIndex } = match
    const tokenKind = completionTokenKindAt(request.text, request.caret)
    return (source.items as readonly TextCompletionItemSpec[]).flatMap((item, index) => {
      if (source.opening === '' && tokenKind !== undefined && item.kind !== tokenKind) return []
      const range = source.opening === '' ? completionTokenRange(request.text, request.caret, item.kind)
        : { start: match.start, end: Math.max(0, Math.min(request.caret, request.text.length)), query: match.query }
      if (!item.value.normalize('NFKC').toLowerCase().startsWith(range.query)) return []
      const detail = item.detail || source.detail
      return [{
        id: `schema:${sourceIndex}:${item.kind}:${item.value}:${index}`,
        label: `${source.prefix}${item.label}${source.suffix}`,
        replacement: { start: range.start, end: range.end, text: `${source.prefix}${item.insertText}${source.suffix}` },
        ...(detail === '' ? {} : { detail }),
      }]
    })
  }
}
