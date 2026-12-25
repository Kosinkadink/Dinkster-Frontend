import type { SchemaRegistry } from '@dinkster/client'
import {
  isRowId,
  schemaForEditorRole,
  schemaForHostRole,
  type InputSpec,
  type NodeSchema,
  type OptionRow,
  type OutputSpec,
  type PackInfo,
  type WidgetSpec,
  widgetValueOf,
} from '@dinkster/core'

export interface PackLocalePort {
  readonly displayName?: string
  readonly doc?: string
}

export interface PackLocaleNode {
  readonly displayName?: string
  readonly description?: string
  readonly inputs?: Readonly<Record<string, PackLocalePort>>
  readonly outputs?: Readonly<Record<string, PackLocalePort>>
  readonly combos?: Readonly<Record<string, Readonly<Record<string, string>>>>
  readonly messages?: Readonly<Record<string, string>>
}

export interface PackLocaleCatalog {
  readonly nodes?: Readonly<Record<string, PackLocaleNode>>
  readonly blueprints?: Readonly<Record<string, { readonly name?: string; readonly description?: string }>>
  readonly guides?: Readonly<Record<string, { readonly title: string }>>
  readonly searchTerms?: Readonly<Record<string, readonly string[]>>
  /** Translated notes for the pack's removed node types, by node type. */
  readonly removed?: Readonly<Record<string, string>>
}

const asRecord = (value: unknown, where: string): Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${where} must be an object`)
  }
  return value as Record<string, unknown>
}

const rejectUnknownFields = (
  value: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
  where: string,
): void => {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key)).sort()
  if (unknown.length > 0) throw new Error(`${where} has unknown fields: ${unknown.join(', ')}`)
}

const text = (value: unknown, where: string): string => {
  if (typeof value !== 'string' || value === '') throw new Error(`${where} must be a non-empty string`)
  return value
}

const optionalText = (value: unknown, where: string): string | undefined =>
  value === undefined ? undefined : text(value, where)

const PACK_LOCALE_NAME = /^[a-z][a-z0-9]*(?:[-_.][a-z0-9]+)*$/

const decodeTable = <T>(
  value: unknown,
  where: string,
  decode: (entry: unknown, where: string) => T,
  validKey: (key: string) => boolean = (key) => key.length <= 64 && PACK_LOCALE_NAME.test(key),
): Readonly<Record<string, T>> | undefined => {
  if (value === undefined) return undefined
  const entries = Object.entries(asRecord(value, where))
  return Object.fromEntries(entries.map(([key, entry]) => {
    if (!validKey(key)) {
      throw new Error(`${where} key ${key} is not a valid name`)
    }
    return [key, decode(entry, `${where}.${key}`)]
  }))
}

/** Strictly decode the closed pack catalog vocabulary. */
export function decodePackLocaleCatalog(value: unknown): PackLocaleCatalog {
  const root = asRecord(value, 'catalog')
  rejectUnknownFields(root, ['nodes', 'blueprints', 'guides', 'searchTerms', 'removed'], 'catalog')

  const decodePort = (value: unknown, where: string): PackLocalePort => {
    const port = asRecord(value, where)
    rejectUnknownFields(port, ['displayName', 'doc'], where)
    if (Object.keys(port).length === 0) throw new Error(`${where} must translate displayName or doc`)
    const displayName = optionalText(port['displayName'], `${where}.displayName`)
    const doc = optionalText(port['doc'], `${where}.doc`)
    return {
      ...(displayName !== undefined ? { displayName } : {}),
      ...(doc !== undefined ? { doc } : {}),
    }
  }

  const nodes = decodeTable(root['nodes'], 'catalog.nodes', (value, where): PackLocaleNode => {
    const node = asRecord(value, where)
    rejectUnknownFields(node, ['displayName', 'description', 'inputs', 'outputs', 'combos', 'messages'], where)
    if (Object.keys(node).length === 0) throw new Error(`${where} must be non-empty`)
    const displayName = optionalText(node['displayName'], `${where}.displayName`)
    const description = optionalText(node['description'], `${where}.description`)
    const inputs = decodeTable(node['inputs'], `${where}.inputs`, decodePort, isRowId)
    const outputs = decodeTable(node['outputs'], `${where}.outputs`, decodePort, isRowId)
    const messages = node['messages'] === undefined ? undefined : Object.fromEntries(
      Object.entries(asRecord(node['messages'], `${where}.messages`)).map(([source, translation]) => {
        text(source, `${where}.messages key`)
        return [source, text(translation, `${where}.messages.${source}`)]
      }),
    )
    const combos = decodeTable(node['combos'], `${where}.combos`, (value, comboWhere) => {
      const options = asRecord(value, comboWhere)
      if (Object.keys(options).length === 0) throw new Error(`${comboWhere} must be non-empty`)
      return Object.fromEntries(Object.entries(options).map(([option, label]) => {
        if (option === '') throw new Error(`${comboWhere} keys must be non-empty strings`)
        return [option, text(label, `${comboWhere}.${option}`)]
      }))
    }, isRowId)
    return {
      ...(displayName !== undefined ? { displayName } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(inputs !== undefined ? { inputs } : {}),
      ...(outputs !== undefined ? { outputs } : {}),
      ...(combos !== undefined ? { combos } : {}),
      ...(messages !== undefined ? { messages } : {}),
    }
  })

  const blueprints = decodeTable(root['blueprints'], 'catalog.blueprints', (value, where) => {
    const blueprint = asRecord(value, where)
    rejectUnknownFields(blueprint, ['name', 'description'], where)
    if (Object.keys(blueprint).length === 0) throw new Error(`${where} must be non-empty`)
    const name = optionalText(blueprint['name'], `${where}.name`)
    const description = optionalText(blueprint['description'], `${where}.description`)
    return {
      ...(name !== undefined ? { name } : {}),
      ...(description !== undefined ? { description } : {}),
    }
  })

  const guides = decodeTable(root['guides'], 'catalog.guides', (value, where) => {
    const guide = asRecord(value, where)
    if (Object.keys(guide).length !== 1 || !Object.hasOwn(guide, 'title')) {
      throw new Error(`${where} must contain only title`)
    }
    return { title: text(guide['title'], `${where}.title`) }
  })

  const searchTerms = decodeTable(root['searchTerms'], 'catalog.searchTerms', (value, where) => {
    if (!Array.isArray(value) || value.length === 0) throw new Error(`${where} must be a non-empty array`)
    return value.map((entry, index) => text(entry, `${where}[${index}]`))
  })

  const removed = root['removed'] === undefined ? undefined : Object.fromEntries(
    Object.entries(asRecord(root['removed'], 'catalog.removed')).map(([nodeType, note]) => {
      text(nodeType, 'catalog.removed key')
      return [nodeType, text(note, `catalog.removed.${nodeType}`)]
    }),
  )

  return {
    ...(nodes !== undefined ? { nodes } : {}),
    ...(blueprints !== undefined ? { blueprints } : {}),
    ...(guides !== undefined ? { guides } : {}),
    ...(searchTerms !== undefined ? { searchTerms } : {}),
    ...(removed !== undefined ? { removed } : {}),
  }
}

const normalizedLocale = (locale: string): string => locale.replaceAll('_', '-').toLowerCase()

/** Available wire keys from highest to lowest preference. */
export function preferredPackLocaleKeys(
  activeLocale: string,
  available: Iterable<string>,
): readonly string[] {
  const keys = [...available].filter((key) => key === normalizedLocale(key))
  const active = normalizedLocale(activeLocale)
  const base = active.split('-', 1)[0]!
  const candidates = [
    active,
    base,
    ...keys.filter((key) => key.startsWith(`${base}-`) && key !== active).sort(),
    'en',
  ]
  return [...new Set(candidates)].filter((key) => keys.includes(key))
}

const first = <T>(
  catalogs: readonly PackLocaleCatalog[],
  pick: (catalog: PackLocaleCatalog) => T | undefined,
): T | undefined => {
  for (const catalog of catalogs) {
    const value = pick(catalog)
    if (value !== undefined) return value
  }
  return undefined
}

const translatedWidget = (
  widget: WidgetSpec | undefined,
  labelsFor: (value: string) => string | undefined,
): WidgetSpec | undefined => {
  const stored = widgetValueOf(widget)
  if (widget === undefined || (stored !== 'choice' && stored !== 'choices')) return widget
  const options = widget.options['options']
  if (!Array.isArray(options)) return widget
  let changed = false
  const translated = options.map((option) => {
    if (typeof option === 'string') {
      const label = labelsFor(option)
      if (label === undefined) return option
      changed = true
      return { value: option, label }
    }
    if (option !== null && typeof option === 'object' && !Array.isArray(option) && 'value' in option) {
      const value = (option as { value: unknown }).value
      if (typeof value !== 'string') return option
      const label = labelsFor(value)
      if (label === undefined) return option
      changed = true
      return { ...option, label }
    }
    return option
  })
  return changed ? { ...widget, options: { ...widget.options, options: translated } } : widget
}

const translatedInput = (
  input: InputSpec,
  portFor: (id: string) => PackLocalePort | undefined,
  comboLabelFor: (id: string, value: string) => string | undefined,
): InputSpec => {
  const port = portFor(input.id)
  const widget = translatedWidget(input.widget, (value) => comboLabelFor(input.id, value))
  return {
    ...input,
    ...(port?.displayName !== undefined ? { displayName: port.displayName } : {}),
    ...(port?.doc !== undefined ? { tooltip: port.doc } : {}),
    ...(widget === undefined ? {} : { widget }),
  }
}

const translateSchema = (
  schema: NodeSchema,
  catalogs: readonly PackLocaleCatalog[],
): NodeSchema => {
  const nodeFor = (catalog: PackLocaleCatalog) => catalog.nodes?.[schema.type]
  const messageFor = (source: string): string => first(catalogs, (catalog) => {
    const messages = nodeFor(catalog)?.messages
    return messages !== undefined && Object.hasOwn(messages, source) ? messages[source] : undefined
  }) ?? source
  const portFor = (direction: 'inputs' | 'outputs', id: string): PackLocalePort | undefined => {
    const displayName = first(catalogs, (catalog) => nodeFor(catalog)?.[direction]?.[id]?.displayName)
    const doc = first(catalogs, (catalog) => nodeFor(catalog)?.[direction]?.[id]?.doc)
    return displayName === undefined && doc === undefined
      ? undefined
      : {
          ...(displayName !== undefined ? { displayName } : {}),
          ...(doc !== undefined ? { doc } : {}),
        }
  }
  const comboLabelFor = (id: string, value: string): string | undefined =>
    first(catalogs, (catalog) => nodeFor(catalog)?.combos?.[id]?.[value])
  const translatedOutput = (output: OutputSpec): OutputSpec => {
    const port = portFor('outputs', output.id)
    return {
      ...output,
      ...(port?.displayName !== undefined ? { displayName: port.displayName } : {}),
      ...(port?.doc !== undefined ? { tooltip: port.doc } : {}),
    }
  }
  const translatedPort = <T extends InputSpec | OutputSpec>(row: T): T =>
    (row.kind === 'input' ? translatedInput(row, (id) => portFor('inputs', id), comboLabelFor) : translatedOutput(row as OutputSpec)) as T
  // Ports are looked up by their own id at any depth of the body.
  const translatedRows = <T extends OptionRow>(rows: readonly T[]): T[] => rows.map((row): T => {
    switch (row.kind) {
      case 'input':
      case 'output':
        return translatedPort(row) as T
      case 'section':
        return { ...row, rows: translatedRows(row.rows) }
      case 'row':
        return { ...row, rows: translatedRows(row.rows) }
      case 'group':
        return {
          ...row,
          ...(row.value !== undefined ? { value: translatedPort(row.value) } : {}),
          ...(row.member !== undefined ? { member: translatedRows(row.member) } : {}),
        }
      case 'choice':
        return {
          ...row,
          shared: translatedRows(row.shared),
          options: row.options.map((option) => ({ ...option, rows: translatedRows(option.rows) })),
        }
      case 'typeChoice':
        return {
          ...row,
          rows: translatedRows(row.rows),
          ...(row.variants !== undefined
            ? { variants: row.variants.map((variant) => ({ ...variant, rows: translatedRows(variant.rows) })) }
            : {}),
        }
      case 'described':
        return { ...row, kinds: row.kinds.map(translatedPort) }
      default:
        return row
    }
  })
  const description = first(catalogs, (catalog) => nodeFor(catalog)?.description)
  const translatedTerms = first(catalogs, (catalog) => catalog.searchTerms?.[schema.type]) ?? []
  const searchTerms = [...new Set([...translatedTerms, ...(schema.searchTerms ?? [])])]
  return {
    ...schema,
    displayName: first(catalogs, (catalog) => nodeFor(catalog)?.displayName) ?? schema.displayName,
    ...(description !== undefined ? { description } : {}),
    body: translatedRows(schema.body),
    ...(schema.validate === undefined ? {} : { validate: schema.validate.map((rule) => ({
      ...rule,
      message: typeof rule.message === 'string' ? messageFor(rule.message) : {
        ...rule.message,
        ...(rule.message.fallback === undefined ? {} : { fallback: messageFor(rule.message.fallback) }),
      },
      ...(rule.fixLabel === undefined ? {} : { fixLabel: messageFor(rule.fixLabel) }),
    })) }),
    ...(searchTerms.length > 0 ? { searchTerms } : {}),
  }
}

/** A removed node type's note from the first catalog that translates it, else the pack's own note. */
export const removedNoteIn = (
  catalogs: readonly PackLocaleCatalog[] | undefined,
  nodeType: string,
  note: string,
): string => first(catalogs ?? [], (catalog) => catalog.removed?.[nodeType]) ?? note

/** Overlay presentation only; registry and document identity remain unchanged. */
export function overlayPackLocales(
  registry: SchemaRegistry,
  catalogsByPack: ReadonlyMap<string, readonly PackLocaleCatalog[]>,
): SchemaRegistry {
  const schemas = new Map([...registry.schemas].map(([type, schema]): [string, NodeSchema] => {
    const catalogs = schema.pack === undefined ? undefined : catalogsByPack.get(schema.pack)
    return [type, catalogs === undefined ? schema : translateSchema(schema, catalogs)]
  }))
  const packs = registry.packs === undefined
    ? undefined
    : new Map([...registry.packs].map(([packId, pack]): [string, PackInfo] => {
        const catalogs = catalogsByPack.get(packId)
        if (catalogs === undefined || pack.blueprints === undefined) return [packId, pack]
        return [packId, {
          ...pack,
          blueprints: pack.blueprints.map((blueprint) => {
            const description = first(catalogs, (catalog) => catalog.blueprints?.[blueprint.id]?.description)
            return {
              ...blueprint,
              name: first(catalogs, (catalog) => catalog.blueprints?.[blueprint.id]?.name) ?? blueprint.name,
              ...(description !== undefined ? { description } : {}),
            }
          }),
        }]
      }))
  return {
    ...registry,
    schemas,
    ...(packs === undefined ? {} : { packs }),
    resolve: Object.assign((type: string) => {
      const canonical = schemas.get(type)
      if (canonical !== undefined) return canonical
      const resolved = registry.resolve(type)
      return resolved === undefined ? undefined : schemas.get(resolved.type)
    }, {
      typeAcceptance: () => registry.resolve.typeAcceptance?.(),
      forEditorRole: (role: string) => schemaForEditorRole(schemas.values(), role),
      forHostRole: (name: string) => schemaForHostRole(schemas.values(), name),
      ...(registry.typeDisplayNames === undefined ? {} : { typeDisplayNames: registry.typeDisplayNames }),
    }),
  }
}
