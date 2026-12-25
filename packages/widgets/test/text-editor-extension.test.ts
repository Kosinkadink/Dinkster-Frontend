import { describe, expect, it, vi } from 'vitest'
import {
  SchemaTextCompletionProvider,
  TextWidgetEditorExtensionRegistry,
  type TextWidgetEditorContext,
  type TextWidgetEditorExtension,
} from '../src/text-editor-extension.js'

const context = (): TextWidgetEditorContext => ({
  graphId: 'g0', nodeId: 'n0', inputId: 'text', nodeType: 'example.prompt',
  spec: { widgetType: 'STRING', options: { multiline: true } },
})
const extension = (id: string, supports = true): TextWidgetEditorExtension => ({
  id, supports: () => supports, complete: () => [],
})

describe('TextWidgetEditorExtensionRegistry', () => {
  it('refuses duplicate ids without replacing the registered provider', () => {
    const registry = new TextWidgetEditorExtensionRegistry()
    const first = extension('pack.complete')
    registry.register(first)
    expect(() => registry.register(extension('pack.complete'))).toThrow("text editor extension 'pack.complete' already registered")
    expect(registry.providersFor(context())).toEqual([first])
  })

  it('uses provider identity for disposal and makes stale disposers no-ops', () => {
    const registry = new TextWidgetEditorExtensionRegistry()
    const first = extension('pack.complete')
    const disposeFirst = registry.register(first)
    disposeFirst()
    const second = extension('pack.complete')
    registry.register(second)
    disposeFirst()
    expect(registry.providersFor(context())).toEqual([second])
  })

  it('returns supporting providers in stable registration order', () => {
    const registry = new TextWidgetEditorExtensionRegistry()
    const first = extension('pack.first')
    const second = extension('pack.second')
    registry.register(first)
    registry.register(extension('pack.hidden', false))
    registry.register(second)
    expect(registry.providersFor(context())).toEqual([first, second])
  })

  it('isolates a provider whose supports check throws', () => {
    const registry = new TextWidgetEditorExtensionRegistry()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    registry.register({ ...extension('pack.failure'), supports: () => { throw new Error('supports failed') } })
    const healthy = extension('pack.healthy')
    registry.register(healthy)
    expect(registry.providersFor(context())).toEqual([healthy])
    expect(error).toHaveBeenCalledOnce()
    error.mockRestore()
  })
})

describe('SchemaTextCompletionProvider', () => {
  const provider = new SchemaTextCompletionProvider()
  const schemaContext: TextWidgetEditorContext = {
    ...context(),
    spec: {
      widgetType: 'STRING', options: { multiline: false },
      completionSources: [{ opening: '', prefix: '', suffix: '', detail: '', items: [
        { value: 'sin', label: 'sin()', insertText: 'sin()', detail: 'Function', kind: 'identifier' },
        { value: '**', label: '**', insertText: '**', detail: 'Operator', kind: 'operator' },
      ] }],
    },
  }
  const complete = (text: string, caret = text.length, ctx = schemaContext) => provider.complete({
    ...ctx, text, caret, trigger: '', signal: new AbortController().signal,
  })

  it('replaces the complete identifier token around a middle caret', () => {
    expect(complete('siSuffix + a', 2)).toEqual([{
      id: 'schema:0:identifier:sin:0', label: 'sin()', detail: 'Function',
      replacement: { start: 0, end: 8, text: 'sin()' },
    }])
  })

  it('filters operators by their token range', () => {
    expect(complete('a *+ b', 3)).toEqual([{
      id: 'schema:0:operator:**:1', label: '**', detail: 'Operator',
      replacement: { start: 2, end: 4, text: '**' },
    }])
  })

  it('uses the longest declared opening and its insertion syntax without changing trailing text', () => {
    const item = { value: 'Image 1', label: 'Image one', insertText: 'Image 1', detail: '', kind: 'identifier' as const }
    const ctx = { ...context(), spec: { widgetType: 'STRING', options: {}, completionSources: [
      { opening: '', prefix: '', suffix: '', detail: '', items: [{ ...item, value: 'fallback' }] },
      { opening: '<', prefix: '<', suffix: '>', detail: 'Slot', items: [item] },
      { opening: '<Image ', prefix: '<', suffix: '>', detail: 'Image slot', items: [{ ...item, value: '1' }] },
    ] } }
    expect(complete('use <Image 1 trailing', 12, ctx)).toEqual([{
      id: 'schema:2:identifier:1:0', label: '<Image one>', detail: 'Image slot',
      replacement: { start: 4, end: 12, text: '<Image 1>' },
    }])
    expect(complete('use <I', 6, ctx)[0]?.replacement).toEqual({ start: 4, end: 6, text: '<Image 1>' })
  })

  it('normalizes only the query and offers no built-in tokens on undeclared fields', () => {
    const item = { value: 'castle', label: 'Castle', insertText: 'castle', detail: '', kind: 'identifier' as const }
    const ctx = { ...context(), spec: { widgetType: 'STRING', options: {}, completionSources: [
      { opening: 'embedding:', prefix: 'embedding:', suffix: '', detail: 'Embedding', items: [item] },
    ] } }
    expect(complete('embedding:\uff23A', 12, ctx)[0]?.replacement).toEqual({ start: 0, end: 12, text: 'embedding:castle' })
    expect(provider.supports(context())).toBe(false)
    expect(complete('embedding:ca', 12, context())).toEqual([])
    const signal = AbortSignal.abort()
    expect(provider.complete({ ...ctx, text: 'embedding:ca', caret: 12, trigger: '', signal })).toEqual([])
  })
})
