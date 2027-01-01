import { asLineageId, uuidv4 } from '@dinkster/core'
import { RequestFailure, supervisorApi, type ProjectRecoveryScope, type ProjectRecoveryState } from '@dinkster/client'
import { parsePersistedTabs, persistedTabId, type PersistedTabs } from './app-state-persistence.js'
import { WorkflowPersistenceCodec } from './workflow-persistence-codec.js'
import { persistenceJson, persistedWorkflowDocument } from './workflow-persistence-value.js'

interface RecoveryHead {
  readonly writer: string
  readonly clock: Readonly<Record<string, number>>
  readonly draft: string
}

function readHeads(raw: string | null): readonly RecoveryHead[] {
  if (raw === null) return []
  const value = JSON.parse(raw) as { v?: unknown; heads?: unknown }
  if (value?.v !== 1 || !Array.isArray(value.heads)) throw new Error('Unsupported Home workflow recovery')
  for (const head of value.heads as Partial<RecoveryHead>[]) {
    if (head === null || typeof head.writer !== 'string' || !head.writer ||
      typeof head.draft !== 'string' || head.clock === null || typeof head.clock !== 'object' ||
      Array.isArray(head.clock) || !Object.hasOwn(head.clock, head.writer) ||
      !Object.entries(head.clock).every(([writer, sequence]) => writer !== '' && Number.isSafeInteger(sequence) && sequence > 0)) {
      throw new Error('Malformed Home workflow recovery')
    }
  }
  return value.heads as RecoveryHead[]
}

/** A later editor may retire only drafts it actually restored, never unseen edits. */
function mergeHeads(heads: readonly RecoveryHead[]): readonly RecoveryHead[] {
  const unique = new Map<string, RecoveryHead>()
  for (const head of heads) {
    const id = `${head.writer}:${head.clock[head.writer]}`
    const previous = unique.get(id)
    if (previous && persistenceJson(previous) !== persistenceJson(head)) throw new Error('Conflicting Home recovery identity')
    unique.set(id, head)
  }
  return [...unique.values()].filter(head => ![...unique.values()].some(other =>
    other !== head && Object.entries(head.clock).every(([writer, sequence]) => (other.clock[writer] ?? 0) >= sequence) &&
    Object.entries(other.clock).some(([writer, sequence]) => sequence > (head.clock[writer] ?? 0))))
}

/** Home is a durable recovery journal, not a cross-origin live document authority. */
export class HomeWorkflowRecovery {
  private readonly writer = uuidv4()
  private readonly observed: Record<string, number> = Object.create(null) as Record<string, number>
  private sequence = 0
  private pending: Promise<void> = Promise.resolve()
  private readonly codec = new WorkflowPersistenceCodec()
  private heads: readonly RecoveryHead[]
  private acknowledged: { readonly identity: string; readonly head: RecoveryHead } | undefined

  constructor(readonly projectId: string, private current: ProjectRecoveryState) {
    this.heads = mergeHeads(readHeads(current.draft))
  }

  static async open(projectId: string, scope: ProjectRecoveryScope): Promise<HomeWorkflowRecovery> {
    return new HomeWorkflowRecovery(projectId, await supervisorApi('').home.readRecovery(projectId, scope))
  }

  get bindingId(): string { return this.current.bindingId }

  private async readWorkspace(raw: string): Promise<PersistedTabs> {
    const decoded = await this.codec.parse(raw) as { tabs?: unknown } | null
    const workspace = parsePersistedTabs(raw)
    if (!workspace || !Array.isArray(decoded?.tabs) || workspace.tabs.length !== decoded.tabs.length) {
      throw new Error('Home workflow recovery cannot be opened completely')
    }
    return workspace
  }

  private async draftIdentity(raw: string): Promise<string> {
    const workspace = await this.readWorkspace(raw)
    // Local authority revisions and view positions can change during replay.
    // They are not new document edits and must not resurrect a closed workflow.
    return persistenceJson(workspace.tabs.map(tab => ({ title: tab.title, doc: tab.doc,
      unsaved: tab.unsaved, savedWorkflow: tab.savedWorkflow, library: tab.library, editorKind: tab.editorKind })), true)
  }

  /** The local journal is already partitioned by this server-verified binding. */
  async restore(journal: string | null, localDraft?: string, arriving?: HomeWorkflowRecovery): Promise<PersistedTabs | undefined> {
    let localHead: RecoveryHead | undefined
    let incomingHead: RecoveryHead | undefined
    if (journal !== null) {
      const local = JSON.parse(journal) as { bindingId?: unknown; head?: unknown }
      if (local.bindingId !== this.bindingId) throw new Error('Workflow recovery library changed')
      const [head] = readHeads(JSON.stringify({ v: 1, heads: [local.head] }))
      localHead = head
      this.heads = mergeHeads([...this.heads, head!])
    }
    // A crash can leave an admitted origin-local snapshot newer than its Home
    // journal. It descends only from that journal, never from unseen server work.
    if (localDraft !== undefined) {
      const identity = await this.draftIdentity(localDraft)
      const journalIdentity = localHead && await this.draftIdentity(localHead.draft)
      const serverIdentities = await Promise.all(this.heads.map(head => this.draftIdentity(head.draft)))
      if (identity !== journalIdentity && !serverIdentities.includes(identity)) {
        incomingHead = { writer: this.writer,
          clock: { ...localHead?.clock, [this.writer]: ++this.sequence }, draft: localDraft }
        this.heads = mergeHeads([...this.heads, incomingHead])
      }
    }
    if (arriving) {
      // The caller verified the arriving journal's person/project/library binding.
      // Carry ancestry across slots so a closed workflow stays closed on return.
      incomingHead = arriving.heads[0]
      this.heads = mergeHeads([...this.heads, ...arriving.heads])
    }
    for (const head of this.heads) for (const [writer, sequence] of Object.entries(head.clock)) {
      this.observed[writer] = Math.max(this.observed[writer] ?? 0, sequence)
    }
    const tabs: PersistedTabs['tabs'][number][] = []
    let active = ''
    // Preserve the first branch's identities; differing concurrent documents get
    // deterministic recovered identities so two restoring tabs cannot duplicate them.
    for (const head of this.heads) {
      const workspace = await this.readWorkspace(head.draft)
      if (!active || head === incomingHead) active = workspace.active
      for (const tab of workspace.tabs) {
        const document = persistedWorkflowDocument(tab.doc)
        if (!document || tab.importPending) throw new Error('Home workflow recovery is incomplete')
        const existing = tabs.find(candidate => persistedTabId(candidate) === document.lineage)
        if (!existing) tabs.push(tab)
        else if (persistenceJson(existing.doc) !== persistenceJson(tab.doc)) {
          const id = asLineageId(`recovered:${head.writer}:${document.lineage}`)
          if (tabs.some(candidate => persistedTabId(candidate) === id)) continue
          tabs.push({ ...tab, doc: { ...document, lineage: id }, title: `${tab.title} (recovered)`,
            unsaved: true, savedWorkflow: { token: uuidv4() }, recoveredFrom: { title: tab.title, ...(tab.recoveredAt === undefined ? {} : { time: tab.recoveredAt }) } })
          if (head === incomingHead && workspace.active === document.lineage) active = id
        }
      }
    }
    // A fresh authority must acknowledge saves after the retained ownership
    // revisions, or persistence would prefer an older saved-document digest.
    const workspaceRevision = tabs.reduce((revision, tab) => Math.max(revision, tab.savedWorkflowRevision ?? 0), 0)
    return this.heads.length === 0 ? undefined : { v: 1, active, tabs, workspaceRevision }
  }

  /** Journal before submitting; a departing or crashed page leaves a replayable source. */
  write(draft: string, journal: (value: string) => Promise<void>): Promise<void> {
    const head: RecoveryHead = { writer: this.writer, clock: { ...this.observed, [this.writer]: ++this.sequence }, draft }
    this.observed[this.writer] = this.sequence
    const write = this.pending.catch(() => undefined).then(async () => {
      const identity = await this.draftIdentity(draft)
      // A final guard can run after Home selected another library. Unchanged
      // content is already durable; only new edits require another Home write.
      if (this.acknowledged?.identity === identity) {
        await journal(JSON.stringify({ bindingId: this.bindingId, head: this.acknowledged.head }))
        return
      }
      await journal(JSON.stringify({ bindingId: this.bindingId, head }))
      for (let attempt = 0; attempt < 4; attempt++) {
        const heads = mergeHeads([...this.heads, head])
        try {
          const answer = await supervisorApi('').home.writeRecovery(this.projectId, {
            ...this.current, draft: JSON.stringify({ v: 1, heads }),
          })
          this.current = answer
          this.heads = readHeads(answer.draft)
          this.acknowledged = { identity, head }
          return
        } catch (error) {
          if (!(error instanceof RequestFailure) || error.status !== 409 || error.code === 'recovery-binding-changed') throw error
          const current = await supervisorApi('').home.readRecovery(this.projectId, this.current)
          if (current.bindingId !== this.bindingId) throw new Error('Workflow recovery library changed')
          this.current = current
          // Rereading protects unseen branches; it never authorizes retiring them.
          this.heads = mergeHeads(readHeads(current.draft))
        }
      }
      throw new Error('Workflow recovery changed while saving')
    })
    this.pending = write
    return write
  }

  async flush(): Promise<void> { await this.pending }
  dispose(): void { this.codec.dispose() }
}
