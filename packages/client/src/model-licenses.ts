export type ModelLicenseCategory = 'commercial' | 'non-commercial' | 'unknown'
export type ModelLicenseAction = 'allow' | 'warn' | 'refuse'

export interface ModelLicenseDecision {
  readonly name?: string
  readonly category: ModelLicenseCategory
  readonly action: ModelLicenseAction
  readonly evidence: string
  readonly source: Readonly<{
    provider: string; repo: string; revision: string; file: string; reportedLicense: string
  }> | null
  readonly token: string
  readonly acknowledged: boolean
  readonly permitted: boolean
}

export interface ModelLicenseSettings {
  readonly revision: number
  readonly rules: Readonly<Record<ModelLicenseCategory, ModelLicenseAction>>
  readonly sourceListVersion: string
}

function record(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('Malformed model license response')
  return raw as Record<string, unknown>
}

function action(raw: unknown): ModelLicenseAction {
  if (raw !== 'allow' && raw !== 'warn' && raw !== 'refuse') throw new Error('Malformed model license action')
  return raw
}

export function decodeModelLicenseDecision(raw: unknown): ModelLicenseDecision {
  const row = record(raw)
  const category = row['category']
  if (category !== 'commercial' && category !== 'non-commercial' && category !== 'unknown') throw new Error('Malformed model license category')
  if (typeof row['evidence'] !== 'string' || typeof row['token'] !== 'string' || !/^[a-f0-9]{64}$/.test(row['token']) ||
    typeof row['acknowledged'] !== 'boolean' || typeof row['permitted'] !== 'boolean' ||
    (row['name'] !== undefined && typeof row['name'] !== 'string')) throw new Error('Malformed model license decision')
  const source = row['source'] === null ? null : record(row['source'])
  if (source !== null && ['provider', 'repo', 'revision', 'file', 'reportedLicense'].some((key) => typeof source[key] !== 'string'))
    throw new Error('Malformed model license source')
  return {
    category, action: action(row['action']), evidence: row['evidence'], token: row['token'],
    acknowledged: row['acknowledged'], permitted: row['permitted'],
    source: source as ModelLicenseDecision['source'],
    ...(row['name'] === undefined ? {} : { name: row['name'] }),
  }
}

export function decodeModelLicenseSettings(raw: unknown): ModelLicenseSettings {
  const row = record(raw)
  const rules = record(row['rules'])
  if (typeof row['revision'] !== 'number' || !Number.isSafeInteger(row['revision']) || row['revision'] < 0 ||
    typeof row['sourceListVersion'] !== 'string') throw new Error('Malformed model license settings')
  return { revision: row['revision'], sourceListVersion: row['sourceListVersion'], rules: {
    commercial: action(rules['commercial']), 'non-commercial': action(rules['non-commercial']), unknown: action(rules['unknown']),
  } }
}
