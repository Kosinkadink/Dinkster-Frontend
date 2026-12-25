import { isImportRule, isSameTypeMigration, type ComfyTranslation, type NodeSchema } from '@dinkster/core'
import type { SchemaRegistry } from '@dinkster/client'

/** The selected engine's installed rules take precedence over registry suggestions. */
export function importTranslations(registry: SchemaRegistry, schemas: ReadonlyMap<string, NodeSchema>,
  translations: readonly ComfyTranslation[] = []): readonly ComfyTranslation[] {
  const installed = [...schemas.values()].flatMap((schema): ComfyTranslation[] => {
    const version = schema.pack === undefined ? undefined : registry.packs?.get(schema.pack)?.version
    return [
      ...(schema.replacements ?? []).filter(rule => !isSameTypeMigration(rule)),
      ...(schema.importRules ?? []),
    ].map(rule => ({
      schema, rule, deferReplacement: !isImportRule(rule),
      ...(schema.pack !== undefined ? { pack: schema.pack } : {}),
      ...(version !== undefined ? { version } : {}),
    }))
  })
  const sources = new Set([...(registry.replacements?.sources ?? []), ...installed.map(record => record.rule.from)])
  return [...translations.filter(record => !sources.has(record.source ?? record.rule.from)), ...installed]
}
