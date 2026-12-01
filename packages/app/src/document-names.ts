import type { DinksterConnection, LibraryRecord } from '@dinkster/client'
import { activeProjectId } from './projects.js'

export const DUPLICATE_WORKFLOW_NAME = 'A workflow with this name already exists.'
export const DUPLICATE_BOARD_NAME = 'A board with this name already exists.'

export function lowestFreeName(base: string, names: Iterable<string>): string {
  const used = new Set(names)
  let name = base
  for (let ordinal = 2; used.has(name); ordinal++) name = `${base} ${ordinal}`
  return name
}

export async function savedDocumentNames(connection: Pick<DinksterConnection, 'listLibrary'>,
  mediaType: string): Promise<readonly LibraryRecord[]> {
  const records: LibraryRecord[] = []
  const project = activeProjectId()
  let cursor: string | undefined
  do {
    const page = await connection.listLibrary({ scope: 'local', project, mediaType,
      limit: 200, ...(cursor === undefined ? {} : { cursor }) })
    records.push(...page.records)
    cursor = page.cursor
  } while (cursor !== undefined)
  return records
}
